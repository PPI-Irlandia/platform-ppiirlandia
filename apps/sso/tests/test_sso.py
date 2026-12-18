#!/usr/bin/env python3
"""End-to-end tests for the PPI Irlandia SSO package (apps/sso).

Runs the pinned Logto image the way Cloud Run does (scripts/render_env.sh
settings, `sh -c 'exec node -e "$PPI_RUN_JS"'`), as two containers: the member
sign-in (core) and the admin console (admin), plus PostgreSQL 17. Every value
is made up: fake host names (*.test), fake accounts (example.com), random
passwords made for this run.

Run with tests/run.sh. Needs docker, yq (or PyYAML) and Python 3.10+. Tests
run in order and share one set of containers.
"""

from __future__ import annotations

import http.client
import json
import os
import re
import secrets
import subprocess
import sys
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP_DIR = HERE.parent

PG_IMAGE = "docker.io/library/postgres:17.12-alpine3.25@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325"


def _image() -> str:
    for line in (APP_DIR / "deploy" / "image.txt").read_text().splitlines():
        if line.strip() and not line.startswith("#"):
            return line.strip()
    raise AssertionError("deploy/image.txt has no image")


LOGTO_IMAGE = _image()

NET = "ppisso-net"
DB = "ppisso-db"
CORE = "ppisso-core"
ADMIN = "ppisso-admin"
CORE_PORT = 18080
ADMIN_PORT = 18081
CORE_HOST = f"sso.test:{CORE_PORT}"
ADMIN_HOST = f"super-sso.test:{ADMIN_PORT}"
ENDPOINT = f"http://{CORE_HOST}"
ADMIN_ENDPOINT = f"http://{ADMIN_HOST}"
PRIVACY_URL = f"{ENDPOINT}/ppi/privacy"
FAKE_EMAIL = "fake-member-" + secrets.token_hex(3) + "@example.com"
START_TIMEOUT = 300


class S:
    """Shared state for the whole run (made-up values only)."""

    db_password = secrets.token_hex(16)
    pg_password = secrets.token_hex(16)
    notes: list[str] = []


# ---------------------------------------------------------------- helpers --
def run(*args: str, check: bool = True, timeout: int = 300, input_text: str | None = None, env: dict | None = None) -> subprocess.CompletedProcess:
    proc = subprocess.run(list(args), capture_output=True, text=True, timeout=timeout, input=input_text, env=env)
    if check and proc.returncode != 0:
        # Command name and stderr tail only: arguments may hold (fake) secrets.
        raise AssertionError(f"`{args[0]} {args[1] if len(args) > 1 else ''}` failed ({proc.returncode}): {proc.stderr[-2000:]}")
    return proc


def docker(*args: str, **kw) -> subprocess.CompletedProcess:
    return run("docker", *args, **kw)


def psql(sql: str, user: str = "postgres", check: bool = True, variables: dict[str, str] | None = None) -> subprocess.CompletedProcess:
    """Run SQL (or a whole .sql file's text) in the test database with psql."""
    args = ["exec", "-i", DB, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", user, "-d", "logto", "-tA"]
    for name, value in (variables or {}).items():
        args += ["-v", f"{name}={value}"]
    args += ["-f", "-"]
    return docker(*args, input_text=sql, check=check)


def query(sql: str, user: str = "postgres") -> str:
    return psql(sql, user=user).stdout.strip()


def sql_file(name: str) -> str:
    return (APP_DIR / "sql" / name).read_text()


def request(port: int, path: str, host: str, method: str = "GET", headers: dict | None = None, body: bytes | None = None) -> tuple[int, dict, bytes]:
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
    try:
        conn.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
        conn.putheader("Host", host)
        for name, value in (headers or {}).items():
            conn.putheader(name, value)
        if body is not None:
            conn.putheader("Content-Length", str(len(body)))
        conn.endheaders(body)
        res = conn.getresponse()
        return res.status, {k.lower(): v for k, v in res.getheaders()}, res.read()
    finally:
        conn.close()


def get_json(port: int, path: str, host: str, headers: dict | None = None) -> dict:
    status, _, body = request(port, path, host, headers=headers)
    if status != 200:
        raise AssertionError(f"GET {path} on {host}: {status} {body[:300]!r}")
    return json.loads(body)


def is_admin_console(port: int, host: str, headers: dict | None = None) -> bool:
    """Before the first admin exists, the admin tenant (and only it) sends
    /console to /console/welcome."""
    status, res_headers, _ = request(port, "/console", host, headers=headers)
    return status in (301, 302) and res_headers.get("location", "").endswith("/console/welcome")


def rendered_env(role: str) -> dict[str, str]:
    """The settings Cloud Run gets, from scripts/render_env.sh, with the test
    addresses in place of the real ones."""
    text = run("bash", str(APP_DIR / "scripts" / "render_env.sh"), role).stdout
    try:
        data = json.loads(run("yq", "-o=json", ".", input_text=text).stdout)
    except FileNotFoundError:
        import yaml  # type: ignore[import-not-found]

        data = yaml.safe_load(text)
    assert all(isinstance(v, str) for v in data.values()), "every setting must be a string"
    data.update(ENDPOINT=ENDPOINT, ADMIN_ENDPOINT=ADMIN_ENDPOINT)
    data["DB_URL"] = f"postgresql://logto:{S.db_password}@{DB}:5432/logto"
    return data


def start_logto(name: str, role: str, port: int) -> None:
    env = rendered_env(role)
    args = ["run", "-d", "--name", name, "--network", NET, "-p", f"127.0.0.1:{port}:8080", "--memory", "1g"]
    for key in env:
        args += ["-e", key]  # value comes from the environment, not the command line
    args += ["--entrypoint", "sh", LOGTO_IMAGE, "-c", 'exec node -e "$PPI_RUN_JS"']
    docker(*args, env={**os.environ, **env})


def logs(name: str) -> str:
    out = docker("logs", name, check=False)
    return out.stdout + out.stderr


def wait_ready(name: str, role: str) -> float:
    started = time.time()
    marker = f"ppi-run: {role} ready on port 8080"
    while time.time() - started < START_TIMEOUT:
        text = logs(name)
        if marker in text:
            return time.time() - started
        state = docker("inspect", "-f", "{{.State.Running}}", name, check=False).stdout.strip()
        if state != "true":
            raise AssertionError(f"{name} stopped while starting:\n{text[-3000:]}")
        time.sleep(2)
    raise AssertionError(f"{name} not ready after {START_TIMEOUT}s:\n{logs(name)[-3000:]}")


def cleanup() -> None:
    for name in (CORE, ADMIN, DB):
        run("docker", "rm", "-f", "-v", name, check=False)
    run("docker", "network", "rm", NET, check=False)


# ------------------------------------------------------------------ tests --
class SsoTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cleanup()
        docker("network", "create", NET)
        docker(
            "run", "-d", "--name", DB, "--network", NET,
            "-e", "POSTGRES_PASSWORD", PG_IMAGE,
            env={**os.environ, "POSTGRES_PASSWORD": S.pg_password},
        )
        for _ in range(60):
            if docker("exec", DB, "pg_isready", "-U", "postgres", check=False).returncode == 0:
                break
            time.sleep(1)
        time.sleep(2)  # the image restarts postgres once after init
        for _ in range(60):
            if docker("exec", DB, "pg_isready", "-U", "postgres", check=False).returncode == 0:
                break
            time.sleep(1)
        # Like the Neon role: owns its database, may create roles, not a superuser.
        docker(
            "exec", "-i", DB, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-f", "-",
            input_text=(
                f"create role logto login createrole password '{S.db_password}';\n"
                "create database logto owner logto;\n"
            ),
        )

    @classmethod
    def tearDownClass(cls) -> None:
        if os.environ.get("KEEP_CONTAINERS") != "1":
            cleanup()

    # ---------------------------------------------------------- start-up --
    def test_01_core_first_start_seeds_database(self) -> None:
        start_logto(CORE, "core", CORE_PORT)
        seconds = wait_ready(CORE, "core")
        S.notes.append(f"core first start: {seconds:.0f}s")
        text = logs(CORE)
        self.assertIn("base role password: [hidden]", text)
        self.assertNotRegex(text, r"base role password:?\s+(?!\[hidden\])\S")
        tables = query("select count(*) from pg_tables where schemaname = 'public' and tableowner = 'logto'")
        self.assertGreater(int(tables), 20)

    def test_02_admin_starts(self) -> None:
        start_logto(ADMIN, "admin", ADMIN_PORT)
        seconds = wait_ready(ADMIN, "admin")
        S.notes.append(f"admin start: {seconds:.0f}s")
        self.assertNotIn("Seeding", logs(ADMIN), "the admin service must not seed")

    # --------------------------------------------------------- addresses --
    def test_10_issuers_follow_the_host(self) -> None:
        core = get_json(CORE_PORT, "/oidc/.well-known/openid-configuration", CORE_HOST)
        self.assertEqual(core["issuer"], f"{ENDPOINT}/oidc")
        admin = get_json(ADMIN_PORT, "/oidc/.well-known/openid-configuration", ADMIN_HOST)
        self.assertEqual(admin["issuer"], f"{ADMIN_ENDPOINT}/oidc")

    def test_11_console_only_on_admin(self) -> None:
        self.assertTrue(is_admin_console(ADMIN_PORT, ADMIN_HOST))
        self.assertFalse(is_admin_console(CORE_PORT, CORE_HOST))

    def test_12_core_refuses_admin_host(self) -> None:
        for host in (ADMIN_HOST, ADMIN_HOST.upper(), "super-sso.test", "super-sso.test.:80"):
            status, _, _ = request(CORE_PORT, "/console", host)
            self.assertEqual(status, 421, host)

    def test_13_forged_forwarded_host_gets_no_admin(self) -> None:
        for headers in (
            {"X-Forwarded-Host": ADMIN_HOST},
            {"Forwarded": f"host={ADMIN_HOST};proto=http"},
            {"X-Forwarded-Host": ADMIN_HOST, "Connection": "keep-alive"},
        ):
            core = get_json(CORE_PORT, "/oidc/.well-known/openid-configuration", CORE_HOST, headers=headers)
            self.assertEqual(core["issuer"], f"{ENDPOINT}/oidc", headers)
            self.assertFalse(is_admin_console(CORE_PORT, CORE_HOST, headers=headers), headers)

    def test_14_control_without_front_the_header_is_trusted(self) -> None:
        """Shows why the front exists: straight to Logto, the same forged
        header reaches the admin tenant."""
        script = (
            "require('http').get({host:'127.0.0.1',port:3001,path:'/oidc/.well-known/openid-configuration',"
            f"headers:{{host:'{CORE_HOST}','x-forwarded-host':'{ADMIN_HOST}'}}}},"
            "r=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>console.log(JSON.parse(b).issuer))})"
        )
        out = docker("exec", CORE, "node", "-e", script).stdout.strip()
        self.assertEqual(out, f"{ADMIN_ENDPOINT}/oidc")

    def test_15_admin_refuses_other_hosts(self) -> None:
        for host in (CORE_HOST, "127.0.0.1:18081", "ppi-ie-sso-admin.example.run.app"):
            status, _, _ = request(ADMIN_PORT, "/console", host)
            self.assertEqual(status, 421, host)

    # ------------------------------------------------------------ privacy --
    def test_20_privacy_page(self) -> None:
        status, headers, body = request(CORE_PORT, "/ppi/privacy", CORE_HOST)
        self.assertEqual(status, 200)
        self.assertIn(b"Privacy notice", body)
        self.assertIn("default-src 'none'", headers["content-security-policy"])
        self.assertEqual(headers["x-content-type-options"], "nosniff")
        status, _, body = request(CORE_PORT, "/ppi/privacy?x=1", CORE_HOST, method="HEAD")
        self.assertEqual(status, 200)
        status, _, _ = request(CORE_PORT, "/ppi/privacy", CORE_HOST, method="POST", body=b"x")
        self.assertEqual(status, 405)

    # -------------------------------------------------------------- setup --
    def test_30_setup_sql_needs_a_valid_address(self) -> None:
        self.assertNotEqual(psql(sql_file("setup.sql"), user="logto", check=False).returncode, 0)
        bad = psql(sql_file("setup.sql"), user="logto", check=False, variables={"privacy_url": "https://evil.test/x"})
        self.assertNotEqual(bad.returncode, 0)
        self.assertEqual(query("select sign_in_mode from sign_in_experiences where tenant_id = 'default'"), "SignInAndRegister")

    def test_31_setup_sql_locks_registration(self) -> None:
        for _ in range(2):  # safe to run again
            psql(sql_file("setup.sql"), user="logto", variables={"privacy_url": PRIVACY_URL})
        sie = get_json(CORE_PORT, "/api/.well-known/sign-in-exp", CORE_HOST)
        self.assertEqual(sie["signInMode"], "SignIn")
        self.assertEqual(sie["privacyPolicyUrl"], PRIVACY_URL)

    def test_32_admin_mfa_needs_an_admin(self) -> None:
        res = psql(sql_file("admin-mfa.sql"), user="logto", check=False)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("no admin account yet", res.stderr)

    def test_33_admin_mfa_makes_mfa_mandatory(self) -> None:
        query("insert into users (tenant_id, id, username) values ('admin', 'fake-admin-1', 'fake-admin')")
        for _ in range(2):
            psql(sql_file("admin-mfa.sql"), user="logto")
        mfa = json.loads(query("select mfa from sign_in_experiences where tenant_id = 'admin'"))
        self.assertEqual(mfa["policy"], "Mandatory")
        self.assertEqual(mfa["factors"], ["Totp", "WebAuthn", "BackupCode"])
        member = json.loads(query("select mfa from sign_in_experiences where tenant_id = 'default'"))
        self.assertNotEqual(member.get("policy"), "Mandatory", "members are not affected")
        sie = get_json(ADMIN_PORT, "/api/.well-known/sign-in-exp", ADMIN_HOST)
        if "mfa" in sie:
            self.assertEqual(sie["mfa"]["policy"], "Mandatory")

    # -------------------------------------------------------------- purge --
    def test_40_purge_role(self) -> None:
        for _ in range(2):  # safe to run again
            psql(sql_file("purge-role.sql"), user="logto")
        self.assertEqual(query("select rolcanlogin::text || rolsuper::text || rolbypassrls::text from pg_roles where rolname = 'logto_purge'"), "truefalsefalse")
        query(
            """
            insert into logs (tenant_id, id, key, created_at) values
              ('default', 'ppi-old-log', 'Test.Old', now() - interval '91 days'),
              ('default', 'ppi-new-log', 'Test.New', now() - interval '89 days'),
              ('admin',   'ppi-old-alog', 'Test.Old', now() - interval '200 days');
            insert into passcodes (tenant_id, id, email, type, code, created_at) values
              ('default', 'ppi-old-code', 'old@example.com', 'SignIn', '123456', now() - interval '2 days'),
              ('default', 'ppi-new-code', 'new@example.com', 'SignIn', '654321', now() - interval '1 hour');
            insert into oidc_model_instances (tenant_id, model_name, id, payload, expires_at) values
              ('default', 'Session', 'ppi-old-session', '{}', now() - interval '2 days'),
              ('default', 'Session', 'ppi-live-session', '{}', now() + interval '1 day'),
              ('default', 'Session', 'ppi-just-expired', '{}', now() - interval '1 hour'),
              ('default', 'Session', 'ppi-live-uid-session', '{"uid": "ppi-live-uid"}', now() + interval '1 day');
            insert into oidc_session_extensions (tenant_id, session_uid, account_id, updated_at) values
              ('default', 'ppi-gone-uid', 'fake-admin-1', now() - interval '2 days'),
              ('default', 'ppi-live-uid', 'fake-admin-1', now() - interval '2 days');
            insert into verification_records (tenant_id, id, expires_at) values
              ('default', 'ppi-old-vr', now() - interval '2 days'),
              ('default', 'ppi-new-vr', now() + interval '1 hour');
            insert into one_time_tokens (tenant_id, id, email, token, expires_at) values
              ('default', 'ppi-old-ott', 'old@example.com', 'x', now() - interval '2 days'),
              ('default', 'ppi-new-ott', 'new@example.com', 'y', now() + interval '1 hour');
            insert into sentinel_activities (tenant_id, id, target_type, target_hash, action, action_result, payload, decision, decision_expires_at, created_at) values
              ('default', 'ppi-old-sa', 'User', 'h1', 'Test', 'Failed', '{}', 'Allowed', now() - interval '2 days', now() - interval '2 days'),
              ('default', 'ppi-locked-sa', 'User', 'h2', 'Test', 'Failed', '{}', 'Blocked', now() + interval '1 hour', now() - interval '2 days'),
              ('default', 'ppi-new-sa', 'User', 'h3', 'Test', 'Failed', '{}', 'Allowed', now(), now());
            insert into daily_active_users (id, tenant_id, user_id, date) values
              ('ppi-old-dau', 'default', 'fake-admin-1', now() - interval '91 days'),
              ('ppi-new-dau', 'default', 'fake-admin-1', now() - interval '1 day');
            """
        )
        out = query("select logs_deleted || ',' || codes_deleted || ',' || sessions_deleted || ',' || other_deleted from ppi.purge_expired()", user="logto_purge")
        logs_deleted, codes_deleted, sessions_deleted, other_deleted = (int(x) for x in out.split(","))
        self.assertGreaterEqual(logs_deleted, 2)
        self.assertGreaterEqual(codes_deleted, 1)
        self.assertGreaterEqual(sessions_deleted, 1)
        self.assertGreaterEqual(other_deleted, 5)
        left = query(
            "select string_agg(id, ',' order by id collate \"C\") from ("
            " select id from logs where id like 'ppi-%' union all"
            " select id from passcodes where id like 'ppi-%' union all"
            " select id from oidc_model_instances where id like 'ppi-%' union all"
            " select session_uid from oidc_session_extensions where session_uid like 'ppi-%' union all"
            " select id from verification_records where id like 'ppi-%' union all"
            " select id from one_time_tokens where id like 'ppi-%' union all"
            " select id from sentinel_activities where id like 'ppi-%' union all"
            " select id from daily_active_users where id like 'ppi-%') x"
        )
        self.assertEqual(
            left,
            "ppi-just-expired,ppi-live-session,ppi-live-uid,ppi-live-uid-session,ppi-locked-sa,"
            "ppi-new-code,ppi-new-dau,ppi-new-log,ppi-new-ott,ppi-new-sa,ppi-new-vr",
        )

    def test_41_purge_role_cannot_touch_tables(self) -> None:
        for sql in (
            "select count(*) from public.users",
            "select count(*) from public.logs",
            "delete from public.logs",
            "delete from public.passcodes",
            "create table ppi.x (id int)",
            "create table public.x (id int)",
        ):
            res = psql(sql, user="logto_purge", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)

    # ------------------------------------------------------------ logging --
    def test_50_no_email_or_request_lines_in_logs(self) -> None:
        request(CORE_PORT, f"/sign-in?login_hint={FAKE_EMAIL}", CORE_HOST)
        request(CORE_PORT, f"/oidc/auth?client_id=nope&login_hint={FAKE_EMAIL}", CORE_HOST)
        request(CORE_PORT, "/api/experience", CORE_HOST, method="PUT", headers={"Content-Type": "application/json"}, body=json.dumps({"email": FAKE_EMAIL}).encode())
        time.sleep(1)
        for name in (CORE, ADMIN):
            text = logs(name)
            self.assertNotIn(FAKE_EMAIL, text, name)
            self.assertNotRegex(text, r"(?:<--|-->) [A-Z]+ /", name)

    def test_51_post_passes_through(self) -> None:
        status, headers, body = request(
            CORE_PORT, "/oidc/token", CORE_HOST, method="POST",
            headers={"Content-Type": "application/x-www-form-urlencoded"}, body=b"grant_type=nope",
        )
        self.assertIn(status, (400, 401), body[:300])
        self.assertIn("json", headers.get("content-type", ""))

    def test_52_logto_security_headers_kept(self) -> None:
        status, headers, _ = request(CORE_PORT, "/sign-in", CORE_HOST)
        self.assertLess(status, 500)
        self.assertEqual(headers.get("x-content-type-options"), "nosniff")
        self.assertIn("content-security-policy", headers)
        self.assertNotIn("survey", headers["content-security-policy"])
        status, headers, _ = request(ADMIN_PORT, "/console", ADMIN_HOST)
        csp = headers.get("content-security-policy", "")
        self.assertNotIn("svhd.workers.dev", csp)

    # ----------------------------------------------------------- restarts --
    def test_60_core_restart_skips_seeding(self) -> None:
        started = time.time()
        docker("stop", "-t", "15", CORE)
        stop_seconds = time.time() - started
        self.assertLess(stop_seconds, 11, "must stop within Cloud Run's 10 s")
        exit_code = docker("inspect", "-f", "{{.State.ExitCode}}", CORE).stdout.strip()
        self.assertEqual(exit_code, "0", logs(CORE)[-2000:])
        docker("rm", CORE)
        start_logto(CORE, "core", CORE_PORT)
        seconds = wait_ready(CORE, "core")
        S.notes.append(f"core restart: {seconds:.0f}s")
        text = logs(CORE)
        self.assertIn("Seeding skipped", text)
        self.assertNotIn("base role password", text)
        sie = get_json(CORE_PORT, "/api/.well-known/sign-in-exp", CORE_HOST)
        self.assertEqual(sie["signInMode"], "SignIn", "settings survive a restart")

    def test_61_bad_settings_refuse_to_start(self) -> None:
        env = rendered_env("core")
        env["ADMIN_DISABLE_LOCALHOST"] = "0"
        args = ["run", "--rm"]
        for key in env:
            args += ["-e", key]
        args += ["--entrypoint", "sh", LOGTO_IMAGE, "-c", 'exec node -e "$PPI_RUN_JS"']
        res = docker(*args, env={**os.environ, **env}, check=False, timeout=60)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("ADMIN_DISABLE_LOCALHOST must be 1", res.stderr)


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2, failfast=True).result
    for note in S.notes:
        print("note:", note)
    sys.exit(0 if result.wasSuccessful() else 1)
