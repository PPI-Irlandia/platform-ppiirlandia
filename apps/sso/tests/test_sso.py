#!/usr/bin/env python3
"""End-to-end tests for the PPI Irlandia SSO package (apps/sso).

Runs the pinned Logto image the way Cloud Run does (scripts/render_env.sh
settings, `sh -c 'exec node -e "$PPI_RUN_JS"'`), as two containers: the member
sign-in (core) and the admin console (admin), plus PostgreSQL 17. Every value
is made up: fake host names (*.test), fake accounts (example.com), random
passwords made for this run.

Run with tests/run.sh. Needs docker, yq (or PyYAML), Python 3.10+ and Node 22+
(tests 80+ run tools/import/kpu-import.mjs on this computer). Tests
run in order and share one set of containers.
"""

from __future__ import annotations

import base64
import email
import email.message
import email.policy
import hashlib
import http.client
import json
import os
import re
import secrets
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.parse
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
# Built from backup/Dockerfile by the CI workflow (or by test 91).
BACKUP_IMAGE = "ppisso-backup:ci"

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
    # The machine-to-machine app for config/sync.mjs (tests 70+).
    config_app_id = "e2ecfg" + secrets.token_hex(6)
    config_secret = secrets.token_hex(16)
    sync_output = ""
    # The limited role for the ppi tables and the KPU import tool (tests 42+, 80+).
    member_db_password = secrets.token_hex(16)
    import_output = ""
    # The lifecycle job's role (tests 44, 85+).
    lifecycle_db_password = secrets.token_hex(16)
    lifecycle_output = ""
    # The backup job's read-only role (tests 45, 91).
    backup_db_password = secrets.token_hex(16)


# ---------------------------------------------------------------- helpers --
def run(*args: str, check: bool = True, timeout: int = 300, input_text: str | None = None, env: dict | None = None) -> subprocess.CompletedProcess:
    proc = subprocess.run(list(args), capture_output=True, text=True, timeout=timeout, input=input_text, env=env)
    if check and proc.returncode != 0:
        # Command name and stderr tail only: arguments may hold (fake) secrets.
        raise AssertionError(f"`{args[0]} {args[1] if len(args) > 1 else ''}` failed ({proc.returncode}): {proc.stderr[-2000:]}")
    return proc


def docker(*args: str, **kw) -> subprocess.CompletedProcess:
    return run("docker", *args, **kw)


def psql(sql: str, user: str = "postgres", check: bool = True, variables: dict[str, str] | None = None, db: str = "logto") -> subprocess.CompletedProcess:
    """Run SQL (or a whole .sql file's text) in the test database with psql."""
    args = ["exec", "-i", DB, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", user, "-d", db, "-tA"]
    for name, value in (variables or {}).items():
        args += ["-v", f"{name}={value}"]
    args += ["-f", "-"]
    return docker(*args, input_text=sql, check=check)


def query(sql: str, user: str = "postgres", db: str = "logto") -> str:
    return psql(sql, user=user, db=db).stdout.strip()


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


def request_raw(port: int, path: str, host: str, method: str = "GET", headers: dict | None = None, body: bytes | None = None) -> tuple[int, list[tuple[str, str]], bytes]:
    """Like request(), with every header line (Set-Cookie can come more than once)."""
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
        return res.status, [(k.lower(), v) for k, v in res.getheaders()], res.read()
    finally:
        conn.close()


class Browser:
    """A member's browser on the core service: keeps cookies, follows nothing by itself."""

    def __init__(self) -> None:
        self.cookies: dict[str, str] = {}

    def call(self, path: str, method: str = "GET", payload: object | None = None, form: dict | None = None) -> tuple[int, dict, bytes]:
        headers = {}
        body = None
        if self.cookies:
            headers["Cookie"] = "; ".join(f"{k}={v}" for k, v in self.cookies.items())
        if payload is not None:
            headers["Content-Type"] = "application/json"
            body = json.dumps(payload).encode()
        elif form is not None:
            headers["Content-Type"] = "application/x-www-form-urlencoded"
            body = urllib.parse.urlencode(form).encode()
        elif method in ("POST", "PUT", "PATCH"):
            body = b""
        status, lines, raw = request_raw(CORE_PORT, path, CORE_HOST, method, headers, body)
        for name, value in lines:
            if name == "set-cookie":
                cookie_name, _, cookie_value = value.split(";", 1)[0].partition("=")
                if cookie_value and "expires=thu, 01 jan 1970" not in value.lower():
                    self.cookies[cookie_name.strip()] = cookie_value.strip()
                else:
                    self.cookies.pop(cookie_name.strip(), None)
        return status, dict(lines), raw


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
        # Like the Neon role: owns its database, may create roles, not a
        # superuser, has BYPASSRLS (checked on Neon 2026-12-22; needed to give
        # it to the backup role, sql/backup-role.sql).
        docker(
            "exec", "-i", DB, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-f", "-",
            input_text=(
                f"create role logto login createrole bypassrls password '{S.db_password}';\n"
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
        self.assertIn("Pemberitahuan Privasi".encode(), body)
        self.assertIn("EU–US".encode(), body, "UTF-8 text survives the env var")
        self.assertEqual(headers["content-type"], "text/html; charset=utf-8")
        self.assertIn("default-src 'none'", headers["content-security-policy"])
        self.assertEqual(headers["x-content-type-options"], "nosniff")
        status, _, body = request(CORE_PORT, "/ppi/privacy?x=1", CORE_HOST, method="HEAD")
        self.assertEqual(status, 200)
        status, _, _ = request(CORE_PORT, "/ppi/privacy", CORE_HOST, method="POST", body=b"x")
        self.assertEqual(status, 405)

    def test_21_privacy_versions(self) -> None:
        banner = "Ini versi lama Pemberitahuan Privasi.".encode()
        manifest = json.loads((APP_DIR / "docs" / "privacy-notice" / "versions.json").read_text())
        versions = [entry["version"] for entry in manifest]
        newest = versions[-1]
        _, _, current = request(CORE_PORT, "/ppi/privacy", CORE_HOST)
        self.assertIn(f"Versi {newest}".encode(), current)
        self.assertIn("Riwayat versi".encode(), current)
        self.assertNotIn(banner, current)
        for version in versions:
            status, headers, body = request(CORE_PORT, f"/ppi/privacy/v{version}", CORE_HOST)
            self.assertEqual(status, 200, version)
            self.assertIn("default-src 'none'", headers["content-security-policy"])
            page = (APP_DIR / "runtime" / "privacy" / f"v{version}.html").read_bytes()
            if version == newest:
                self.assertEqual(body, page)
                self.assertEqual(body, current)
            else:
                self.assertIn(banner, body, version)
                self.assertIn(b'<a href="/ppi/privacy">Lihat versi terbaru</a>', body)
                self.assertEqual(body.replace(re.search(rb"\n<p role=\"note\"[^\n]*</p>", body).group(0), b"", 1), page)
        for path in ("/ppi/privacy/v9.9", "/ppi/privacy/"):
            status, _, _ = request(CORE_PORT, path, CORE_HOST)
            self.assertEqual(status, 404, path)

    def test_22_brand_logo(self) -> None:
        # The sign-in page logo and favicon (config/logto.yaml branding), from
        # our own host: assets/brand via render_env.sh and PPI_BRAND_LOGO.
        svg = (APP_DIR.parent.parent / "assets" / "brand" / "ppi-8bit-sky-blue.svg").read_bytes()
        status, headers, body = request(CORE_PORT, "/ppi/brand/ppi-8bit-sky-blue.svg", CORE_HOST)
        self.assertEqual(status, 200)
        self.assertEqual(body.rstrip(b"\n"), svg.rstrip(b"\n"))
        self.assertEqual(headers["content-type"], "image/svg+xml")
        self.assertEqual(headers["x-content-type-options"], "nosniff")
        self.assertIn("default-src 'none'", headers["content-security-policy"])
        status, _, body = request(CORE_PORT, "/ppi/brand/ppi-8bit-sky-blue.svg", CORE_HOST, method="HEAD")
        self.assertEqual((status, body), (200, b""))
        status, _, _ = request(CORE_PORT, "/ppi/brand/ppi-8bit-sky-blue.svg", CORE_HOST, method="POST", body=b"x")
        self.assertEqual(status, 405)
        # The official logo and the four fonts of the sign-in page, joined from
        # their base64 parts (PPI_BRAND_LOGO_MAIN_n, PPI_FONT_*_n) and checked
        # against the SHA-256 pinned in run.js: byte for byte the repo files.
        repo = APP_DIR.parent.parent / "assets"
        files = {
            "/ppi/brand/ppi-logo-main.svg": (repo / "brand" / "ppi-logo-main.svg", "image/svg+xml", "max-age=3600"),
            # The code emails' logo (config/email-templates.mjs, PPI_BRAND_LOGO_EMAIL_n).
            "/ppi/brand/ppi-logo-main-email.png": (repo / "brand" / "ppi-logo-main-email.png", "image/png", "max-age=3600"),
        }
        for font in ("dm-sans-700", "dm-sans-800", "inter-400", "inter-600"):
            files[f"/ppi/fonts/{font}.woff2"] = (repo / "ui" / "fonts" / f"{font}.woff2", "font/woff2", "max-age=2592000")
        for path, (file, content_type, cache) in files.items():
            with self.subTest(path=path):
                status, headers, body = request(CORE_PORT, path, CORE_HOST)
                self.assertEqual(status, 200)
                self.assertEqual(body, file.read_bytes())
                self.assertEqual(headers["content-type"], content_type)
                self.assertIn(cache, headers["cache-control"])
                self.assertEqual(headers["x-content-type-options"], "nosniff")
                self.assertIn("default-src 'none'", headers["content-security-policy"])
                status, _, body = request(CORE_PORT, path, CORE_HOST, method="HEAD")
                self.assertEqual((status, body), (200, b""))
                status, _, _ = request(CORE_PORT, path, CORE_HOST, method="POST", body=b"x")
                self.assertEqual(status, 405)
        # Logto's own sign-in page allows images and fonts from its own host.
        _, headers, _ = request(CORE_PORT, "/sign-in", CORE_HOST)
        for directive in ("img-src", "font-src"):
            found = re.search(rf"(?:^|;)\s*{directive} ([^;]*)", headers.get("content-security-policy", ""))
            self.assertIsNotNone(found, headers.get("content-security-policy"))
            self.assertIn("'self'", found.group(1).split(), directive)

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

    # -------------------------------------------------------------- purge --
    def test_40_purge_role(self) -> None:
        for _ in range(2):  # safe to run again
            psql(sql_file("purge-role.sql"), user="logto")
        self.assertEqual(query("select rolcanlogin::text || rolsuper::text || rolbypassrls::text from pg_roles where rolname = 'logto_purge'"), "truefalsefalse")
        query(
            """
            insert into users (tenant_id, id, primary_email) values ('default', 'fake-member-1', 'member@example.com');
            insert into logs (tenant_id, id, key, created_at) values
              ('default', 'ppi-old-log', 'Test.Old', now() - interval '31 days'),
              ('default', 'ppi-new-log', 'Test.New', now() - interval '29 days'),
              ('admin',   'ppi-old-alog', 'Test.Old', now() - interval '200 days'),
              ('default', 'ppi-hook-log', 'TriggerHook.User.Data.Updated', now() - interval '1 hour'),
              ('default', 'ppi-hook-old', 'TriggerHook.User.Data.Updated', now() - interval '2 days'),
              ('default', 'ppi-hooklike-log', 'Test.TriggerHook.X', now() - interval '1 hour');
            insert into passcodes (tenant_id, id, email, type, code, created_at) values
              ('default', 'ppi-old-code', 'old@example.com', 'SignIn', '123456', now() - interval '2 days'),
              ('default', 'ppi-new-code', 'new@example.com', 'SignIn', '654321', now() - interval '1 hour');
            insert into oidc_model_instances (tenant_id, model_name, id, payload, expires_at) values
              ('default', 'Session', 'ppi-old-session', '{}', now() - interval '2 days'),
              ('default', 'Session', 'ppi-live-session', '{}', now() + interval '1 day'),
              ('default', 'Session', 'ppi-just-expired', '{}', now() - interval '1 hour'),
              ('default', 'Session', 'ppi-live-uid-session', '{"uid": "ppi-live-uid"}', now() + interval '1 day');
            insert into oidc_session_extensions (tenant_id, session_uid, account_id, updated_at) values
              ('default', 'ppi-gone-uid', 'fake-member-1', now() - interval '2 days'),
              ('default', 'ppi-live-uid', 'fake-member-1', now() - interval '2 days');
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
              ('ppi-old-dau', 'default', 'fake-member-1', now() - interval '91 days'),
              ('ppi-new-dau', 'default', 'fake-member-1', now() - interval '1 day');
            """
        )
        out = query("select logs_deleted || ',' || codes_deleted || ',' || sessions_deleted || ',' || other_deleted from ppi.purge_expired()", user="logto_purge")
        logs_deleted, codes_deleted, sessions_deleted, other_deleted = (int(x) for x in out.split(","))
        self.assertGreaterEqual(logs_deleted, 4)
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
            "ppi-hooklike-log,ppi-just-expired,ppi-live-session,ppi-live-uid,ppi-live-uid-session,ppi-locked-sa,"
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

    # ----------------------------------------------- member tables (ppi) --
    def test_42_member_tables(self) -> None:
        for _ in range(2):  # safe to run again
            psql(sql_file("ppi-members.sql"), user="logto")
        self.assertEqual(
            query(
                "select rolcanlogin::text || rolsuper::text || rolinherit::text || rolcreaterole::text"
                " || rolbypassrls::text || rolconnlimit from pg_roles where rolname = 'ppi_member_data'"
            ),
            "truefalsefalsefalsefalse3",
        )
        self.assertEqual(
            query("select string_agg(tablename, ',' order by tablename) from pg_tables where schemaname = 'ppi' and tablename like 'member%'"),
            "member_consents,member_corrections,member_emails,member_stats,members",
        )
        self.assertEqual(
            query("select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'ppi.member_emails'::regclass and conname = 'member_emails_kind_check'"),
            "CHECK ((kind = ANY (ARRAY['campus'::text, 'alternative'::text, 'personal'::text])))",
        )
        # What the admin session does in Neon (reset the password), here as postgres.
        psql(f"alter role ppi_member_data password '{S.member_db_password}';")
        # The image trusts every connection from 127.0.0.1; this role must give
        # its password there too (as in Neon), so tests 80+ check it.
        hba = query("show hba_file")
        assert re.fullmatch(r"/[\w/.-]+", hba), hba
        docker(
            "exec", "-u", "postgres", DB, "sh", "-c",
            'f="$1"; { echo "host all ppi_member_data 127.0.0.1/32 scram-sha-256"; cat "$f"; } > "$f.new" && cat "$f.new" > "$f" && rm "$f.new"',
            "sh", hba,
        )
        self.assertEqual(query("select pg_reload_conf()"), "t")
        self.assertEqual(
            query("select auth_method from pg_hba_file_rules where 'ppi_member_data' = any(user_name) order by rule_number limit 1"),
            "scram-sha-256",
        )
        query("insert into users (tenant_id, id, primary_email) values ('default', 'fake-member-2', 'fake-two@example.com');")
        out = query(
            "select row_to_json(r) from ppi.import_verified('[{\"user_id\":\"fake-member-2\",\"email\":\"Fake-Two@Example.com\","
            "\"university\":\"Fake University\",\"study_level\":\"master\",\"expected_graduation\":\"2030-09-01\"}]') r",
            user="ppi_member_data",
        )
        self.assertEqual(json.loads(out), {"members_added": 1, "members_updated": 0, "emails_added": 1, "emails_verified": 0})
        self.assertEqual(query("select email || ' ' || kind from ppi.member_emails where user_id = 'fake-member-2'"), "fake-two@example.com campus")
        # A university name not on docs/institutions.json comes as null: the
        # recorded university stays.
        out = query(
            "select row_to_json(r) from ppi.import_verified('[{\"user_id\":\"fake-member-2\",\"email\":\"fake-two@example.com\","
            "\"university\":null,\"study_level\":\"phd\",\"expected_graduation\":\"2031-09-01\"}]') r",
            user="ppi_member_data",
        )
        self.assertEqual(json.loads(out), {"members_added": 0, "members_updated": 1, "emails_added": 0, "emails_verified": 0})
        self.assertEqual(
            query("select university || ' ' || study_level from ppi.members where user_id = 'fake-member-2'", user="ppi_member_data"),
            "Fake University phd",
        )
        query("insert into ppi.member_consents (user_id, choice, given, version, recorded_at) values ('fake-member-2', 'notice', true, '1.1', now())", user="ppi_member_data")
        # Deleting the Logto account deletes its rows (cascade).
        query("delete from users where id = 'fake-member-2'")
        self.assertEqual(
            query("select (select count(*) from ppi.members) + (select count(*) from ppi.member_emails) + (select count(*) from ppi.member_consents)"),
            "0",
        )

    def test_42a_programme_name(self) -> None:
        """Program studi (privacy notice v1.14): the column is added to the
        tables as they were, twice is safe, and the database refuses no name
        the pages, the IT panel and the lifecycle job accept (one refused
        name would stop the whole daily job)."""
        column = ("select data_type || ' ' || is_nullable from information_schema.columns"
                  " where table_schema = 'ppi' and table_name = 'members' and column_name = 'programme_name'")
        query("insert into users (tenant_id, id, primary_email) values ('default', 'fake-pn', 'fake-pn@example.com');"
              "insert into ppi.members (user_id, source, study_level) values ('fake-pn', 'self_signup', 'master');"
              "alter table ppi.members drop column programme_name;", user="logto")
        for _ in range(2):  # the live tables have members and no such column
            psql(sql_file("ppi-members.sql"), user="logto")
            self.assertEqual(query(column), "text YES")
            self.assertEqual(query("select (programme_name is null) || study_level from ppi.members where user_id = 'fake-pn'"), "truemaster")
        self.assertEqual(
            query("select count(*) from pg_constraint where conrelid = 'ppi.members'::regclass and conname like '%programme_name%'"), "1")

        typed = ["Computer Science", "  Computer   Science ", "AI", "B.Sc. Nursing", "B.Com", "M.Sc/B.Sc", "Law & <b>Politics</b>", "O'Neill's \"Law\" \\ 100%",
                 "Gaeilge agus B\u00e9aloideas", "\u6cd5\u5b66", "\U0001f393\U0001f393", "x" * 100, "\U0001f393" * 100, "xwww.y", "\u00e9www.y", "_www.y", "1www.y",
                 "Law\u00a0Politics", "Law: Politics", "Law // Politics", " Law", "Law\u3000",
                 "", "A", "x" * 101, "Law\tPolitics", "Law\nPolitics", "La\u0007w", "Law\u0085x", "La\u200bw", "www.example.com", "see WWW.example.com",
                 "https://example.com", "example.com", "fake@example.com", "a @ b"]
        script = ("const { normalizeProgrammeName: n } = await import(process.argv[1]);"
                  "let t = ''; for await (const c of process.stdin) t += c;"
                  "console.log(JSON.stringify(JSON.parse(t).map(n)));")
        res = run("node", "--input-type=module", "-e", script, (APP_DIR / "tools" / "lifecycle" / "lib.mjs").as_uri(), input_text=json.dumps(typed))
        saved = json.loads(res.stdout)
        accepted = [n for n in saved if n is not None]
        self.assertEqual(saved[:3], ["Computer Science", "Computer Science", "AI"])
        self.assertGreaterEqual(len(accepted), 15)
        for name in accepted:
            psql("update ppi.members set programme_name = :'name' where user_id = 'fake-pn'", variables={"name": name})
        for name in ("", "A", " Law", "Law ", "Law  Politics", "Law\tPolitics", "Law\nPolitics", "Law\u0085x", "x" * 101, "www.example.com", "a WWW.b", "https://x", "fake@example.com"):
            res = psql("update ppi.members set programme_name = :'name' where user_id = 'fake-pn'", variables={"name": name}, check=False)
            self.assertNotEqual(res.returncode, 0, repr(name))
            self.assertIn("members_programme_name_check", res.stderr, repr(name))
        # The import leaves it as it is (the member is asked at the first sign-in).
        psql("update ppi.members set programme_name = 'Law' where user_id = 'fake-pn'")
        query(
            "select row_to_json(r) from ppi.import_verified('[{\"user_id\":\"fake-pn\",\"email\":\"fake-pn@example.com\","
            "\"university\":null,\"study_level\":\"phd\",\"expected_graduation\":\"2031-09-01\"}]') r",
            user="ppi_member_data",
        )
        self.assertEqual(query("select programme_name || ' ' || study_level from ppi.members where user_id = 'fake-pn'"), "Law phd")
        # Never in the statistics kept after deletion; gone with the account.
        self.assertEqual(query("select count(*) from information_schema.columns where table_schema = 'ppi' and table_name = 'member_stats' and column_name like 'programme%'"), "0")
        query("delete from users where id = 'fake-pn'")
        self.assertEqual(query("select count(*) from ppi.members where user_id = 'fake-pn'"), "0")

    def test_43_member_role_stays_small(self) -> None:
        for sql in (
            "select count(*) from public.users",
            "select count(*) from public.logs",
            "update ppi.member_consents set given = false",
            "delete from ppi.member_consents",
            "delete from ppi.members",
            "truncate ppi.member_emails",
            "create table ppi.x (id int)",
            "create table public.x (id int)",
            "select * from ppi.purge_expired()",
            "set role logto",
        ):
            res = psql(sql, user="ppi_member_data", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)
        # The file's own checks stop it when the role could reach a Logto table.
        psql("grant select on public.logs to public;", user="logto")
        try:
            res = psql(sql_file("ppi-members.sql"), user="logto", check=False)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("can reach Logto tables directly", res.stderr)
        finally:
            psql("revoke select on public.logs from public;", user="logto")
        psql(sql_file("ppi-members.sql"), user="logto")

    def test_44_lifecycle_role(self) -> None:
        for _ in range(2):  # safe to run again
            res = psql(sql_file("lifecycle-role.sql"), user="logto")
            self.assertIn("Done: ppi_lifecycle can use the ppi member tables", res.stdout)
        self.assertEqual(
            query(
                "select rolcanlogin::text || rolsuper::text || rolinherit::text || rolcreaterole::text"
                " || rolbypassrls::text || rolconnlimit from pg_roles where rolname = 'ppi_lifecycle'"
            ),
            "truefalsefalsefalsefalse2",
        )
        # Rerunning ppi-members.sql keeps the lifecycle role's rights.
        psql(sql_file("ppi-members.sql"), user="logto")
        self.assertEqual(query("select count(*) from ppi.members", user="ppi_lifecycle"), "0")
        psql(f"alter role ppi_lifecycle password '{S.lifecycle_db_password}';")
        hba = query("show hba_file")
        assert re.fullmatch(r"/[\w/.-]+", hba), hba
        docker(
            "exec", "-u", "postgres", DB, "sh", "-c",
            'f="$1"; { echo "host all ppi_lifecycle 127.0.0.1/32 scram-sha-256"; cat "$f"; } > "$f.new" && cat "$f.new" > "$f" && rm "$f.new"',
            "sh", hba,
        )
        self.assertEqual(query("select pg_reload_conf()"), "t")
        for sql in (
            "select count(*) from public.users",
            "delete from public.logs",
            "delete from ppi.members",
            "update ppi.member_consents set given = false",
            "delete from ppi.member_consents",
            "select count(*) from ppi.member_stats",
            "truncate ppi.member_emails",
            "create table ppi.x (id int)",
            "select * from ppi.purge_expired()",
            "select ppi.import_lookup('{}')",
            "set role logto",
        ):
            res = psql(sql, user="ppi_lifecycle", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)
        # The file's own checks stop it when the role could reach a Logto table.
        psql("grant select on public.logs to public;", user="logto")
        try:
            res = psql(sql_file("lifecycle-role.sql"), user="logto", check=False)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("can reach Logto tables directly", res.stderr)
        finally:
            psql("revoke select on public.logs from public;", user="logto")
        psql(sql_file("lifecycle-role.sql"), user="logto")

    # --------------------------------- IT panel: change log and its role --
    def test_44a_it_panel_role(self) -> None:
        # Before it-panel.sql the lifecycle role has no right on the log.
        self.assertEqual(query("select to_regclass('ppi.it_changes') is null"), "t")
        # The sign-up alert list starts with the accounts that already
        # activated in the pendataan form (customData.noticeRead).
        query(
            "insert into users (tenant_id, id, primary_email, custom_data) values"
            " ('default', 'fake-sa-old', 'fake-sa-old@example.com', '{\"noticeRead\": {\"version\": \"1.5\", \"at\": \"2026-11-01T10:00:00Z\"}}'),"
            " ('default', 'fake-sa-new', 'fake-sa-new@example.com', '{}');",
            user="logto",
        )
        for _ in range(2):  # safe to run again
            res = psql(sql_file("it-panel.sql"), user="logto")
            self.assertIn("Done: ppi.it_changes, ppi.signup_alerts and ppi.approval_emails ready; ppi_it_panel can use", res.stdout)
            self.assertIn("Now run lifecycle-role.sql again", res.stderr)
            # No short links yet (test 46 runs shortlink.sql): no right on them.
            self.assertIn("shortlink.links is missing: the IT panel gets no right on short links", res.stderr)
            # Nor tree pages (test 47 runs tree.sql).
            self.assertIn("tree.names is missing: the IT panel gets no right on tree pages", res.stderr)
            # Filled only when made: later activations are the panel's.
            query("update users set custom_data = '{\"noticeRead\": {\"version\": \"1.5\"}}' where id = 'fake-sa-new'", user="logto")
        self.assertEqual(query("select string_agg(user_id, ',' order by user_id) from ppi.signup_alerts where user_id like 'fake-sa-%'"), "fake-sa-old")
        psql(sql_file("lifecycle-role.sql"), user="logto")
        res = psql(sql_file("it-panel.sql"), user="logto")
        self.assertNotIn("Now run lifecycle-role.sql again", res.stderr)
        self.assertEqual(
            query(
                "select rolcanlogin::text || rolsuper::text || rolinherit::text || rolcreaterole::text"
                " || rolbypassrls::text || rolconnlimit from pg_roles where rolname = 'ppi_it_panel'"
            ),
            "truefalsefalsefalsefalse3",
        )
        # Reruns of the other role files keep every role's rights.
        psql(sql_file("ppi-members.sql"), user="logto")
        psql(sql_file("lifecycle-role.sql"), user="logto")
        self.assertEqual(
            query(
                "select string_agg(grantee || ' ' || table_name || '.' || column_name || ' ' || privilege_type, ','"
                " order by grantee, column_name, privilege_type) from information_schema.column_privileges"
                " where table_schema = 'ppi' and table_name = 'it_changes' and grantee in ('ppi_it_panel', 'ppi_lifecycle', 'ppi_member_data')"
                " and privilege_type <> 'SELECT' or (table_name = 'it_changes' and grantee = 'ppi_lifecycle')"
            ),
            "ppi_it_panel it_changes.action INSERT,ppi_it_panel it_changes.actor_id INSERT,ppi_it_panel it_changes.field INSERT,"
            "ppi_it_panel it_changes.link_code INSERT,ppi_it_panel it_changes.new_value INSERT,ppi_it_panel it_changes.old_value INSERT,ppi_it_panel it_changes.tree_name INSERT,ppi_it_panel it_changes.user_id INSERT,"
            "ppi_lifecycle it_changes.action INSERT,ppi_lifecycle it_changes.at SELECT,"
            "ppi_lifecycle it_changes.field INSERT,ppi_lifecycle it_changes.field SELECT,ppi_lifecycle it_changes.id SELECT,"
            "ppi_lifecycle it_changes.new_value INSERT,ppi_lifecycle it_changes.new_value SELECT,"
            "ppi_lifecycle it_changes.old_value INSERT,ppi_lifecycle it_changes.old_value SELECT,"
            "ppi_lifecycle it_changes.user_id INSERT,ppi_lifecycle it_changes.user_id SELECT",
        )
        self.assertEqual(
            query("select string_agg(grantee || ' ' || privilege_type, ',' order by grantee, privilege_type) from information_schema.role_table_grants"
                  " where table_schema = 'ppi' and table_name = 'it_changes' and grantee in ('ppi_it_panel', 'ppi_lifecycle', 'ppi_member_data', 'PUBLIC')"),
            "ppi_it_panel SELECT,ppi_lifecycle DELETE",
        )
        # ppi.signup_alerts: the panel may only add an account ID.
        self.assertEqual(
            query(
                "select string_agg(grantee || ' ' || column_name || ' ' || privilege_type, ',' order by grantee, column_name, privilege_type)"
                " from information_schema.column_privileges where table_schema = 'ppi' and table_name = 'signup_alerts'"
                " and grantee in ('ppi_it_panel', 'ppi_lifecycle', 'ppi_member_data', 'PUBLIC')"
            ),
            "ppi_it_panel user_id INSERT",
        )
        self.assertEqual(
            query("select count(*) from information_schema.role_table_grants where table_schema = 'ppi' and table_name = 'signup_alerts'"
                  " and grantee in ('ppi_it_panel', 'ppi_lifecycle', 'ppi_member_data', 'PUBLIC')"),
            "0",
        )
        # The panel's claim (apps/it/server/store.js): once, then nothing.
        for _ in range(2):
            psql("insert into ppi.signup_alerts (user_id) values ('fake-sa-new') on conflict do nothing", user="ppi_it_panel")
        self.assertEqual(query("select count(*) from ppi.signup_alerts where user_id = 'fake-sa-new'"), "1")
        for sql in (
            "select count(*) from ppi.signup_alerts",
            "insert into ppi.signup_alerts (user_id) values ('fake-sa-x') returning at",
            "insert into ppi.signup_alerts (user_id, at) values ('fake-sa-x', now() - interval '1 year')",
            "update ppi.signup_alerts set at = now()",
            "delete from ppi.signup_alerts",
            "truncate ppi.signup_alerts",
        ):
            res = psql(sql, user="ppi_it_panel", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)
        # ppi.approval_emails: read, add an account ID, change the state and its time.
        self.assertEqual(
            query(
                "select string_agg(grantee || ' ' || column_name || ' ' || privilege_type, ',' order by grantee, column_name, privilege_type)"
                " from information_schema.column_privileges where table_schema = 'ppi' and table_name = 'approval_emails'"
                " and grantee in ('ppi_it_panel', 'ppi_lifecycle', 'ppi_member_data', 'PUBLIC')"
            ),
            "ppi_it_panel at SELECT,ppi_it_panel at UPDATE,ppi_it_panel status SELECT,ppi_it_panel status UPDATE,"
            "ppi_it_panel user_id INSERT,ppi_it_panel user_id SELECT",
        )
        # No column for a name or an email address.
        self.assertEqual(
            query("select string_agg(column_name || ' ' || data_type, ',' order by column_name) from information_schema.columns"
                  " where table_schema = 'ppi' and table_name = 'approval_emails'"),
            "at timestamp with time zone,status text,user_id text",
        )
        for _ in range(2):
            psql("insert into ppi.approval_emails (user_id) values ('fake-sa-new') on conflict do nothing", user="ppi_it_panel")
        self.assertEqual(query("select string_agg(user_id || ' ' || status, ',') from ppi.approval_emails"), "fake-sa-new pending")
        psql("update ppi.approval_emails set status = 'sending', at = clock_timestamp() where user_id = 'fake-sa-new'", user="ppi_it_panel")
        psql(sql_file("it-panel.sql"), user="logto")  # run again: the state stays
        self.assertEqual(query("select status from ppi.approval_emails"), "sending")
        for sql in (
            "insert into ppi.approval_emails (user_id, status) values ('fake-sa-old', 'sent')",
            "update ppi.approval_emails set user_id = 'fake-sa-old'",
            "delete from ppi.approval_emails",
            "truncate ppi.approval_emails",
        ):
            res = psql(sql, user="ppi_it_panel", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)
        for sql, check in (
            ("update ppi.approval_emails set status = 'fake@example.com'", "approval_emails_status_check"),
            ("insert into ppi.approval_emails (user_id) values ('fake-sa-none')", "approval_emails_user_id_fkey"),
        ):
            res = psql(sql, user="ppi_it_panel", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn(check, res.stderr, sql)
        for role in ("ppi_member_data", "ppi_lifecycle"):
            res = psql("select count(*) from ppi.approval_emails", user=role, check=False)
            self.assertIn("permission denied", res.stderr, role)
        # Only Logto accounts: an unknown ID is refused.
        res = psql("insert into ppi.signup_alerts (user_id) values ('fake-sa-none') on conflict do nothing", user="ppi_it_panel", check=False)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("signup_alerts_user_id_fkey", res.stderr)
        # The row goes with the account.
        query("delete from users where id in ('fake-sa-old', 'fake-sa-new')", user="logto")
        self.assertEqual(query("select count(*) from ppi.signup_alerts where user_id like 'fake-sa-%'"), "0")
        self.assertEqual(query("select count(*) from ppi.approval_emails"), "0")
        query(
            "insert into users (tenant_id, id, primary_email) values ('default', 'fake-it-a', 'fake-it-a@example.com');"
            "insert into ppi.members (user_id, source) values ('fake-it-a', 'self_signup');"
            "insert into ppi.member_corrections (user_id, field, proposed) values ('fake-it-a', 'university', 'Fake University');"
            "insert into ppi.member_consents (user_id, choice, given, version, recorded_at) values ('fake-it-a', 'notice', true, '1.4', now());",
            user="logto",
        )
        # What the panel does: read, change the allowed columns, log it.
        for sql in (
            "select count(*) from ppi.members",
            "select count(*) from ppi.member_emails",
            "select count(*) from ppi.member_corrections",
            "select count(*) from ppi.it_changes",
            "select id, user_id, choice, given, recorded_at from ppi.member_consents",
            "update ppi.members set verified_at = now(), eligible = true, membership_type = 'biasa', status_override = true,"
            " university = 'Fake University', study_level = 'master', expected_graduation = '2030-09-01', programme_length = '1_year_or_more',"
            " updated_at = now() where user_id = 'fake-it-a'",
            "update ppi.member_corrections set decided_at = now(), accepted = true where user_id = 'fake-it-a'",
            "insert into ppi.it_changes (actor_id, user_id, action, field, old_value, new_value)"
            " values ('fake-it-lead', 'fake-it-a', 'set_membership_type', 'membership_type', null, 'biasa')",
        ):
            psql(sql, user="ppi_it_panel")
        self.assertEqual(query("select eligible::text || ' ' || membership_type from ppi.members where user_id = 'fake-it-a'"), "true biasa")
        for sql in (
            # No delete anywhere, no changing the log.
            "delete from ppi.it_changes",
            "delete from ppi.members",
            "delete from ppi.member_emails",
            "delete from ppi.member_corrections",
            "delete from ppi.member_consents",
            "update ppi.it_changes set new_value = 'x'",
            "truncate ppi.it_changes",
            "insert into ppi.it_changes (at, actor_id, action) values (now() - interval '2 years', 'fake-it-lead', 'set_role')",
            "insert into ppi.it_changes (id, actor_id, action) overriding system value values (99999, 'fake-it-lead', 'set_role')",
            # No statistics, no consents written, only the listed consent columns.
            "select count(*) from ppi.member_stats",
            "insert into ppi.member_stats default values",
            "insert into ppi.member_consents (user_id, choice, given, version, recorded_at) values ('fake-it-a', 'notice', false, '1.4', now())",
            "update ppi.member_consents set given = false",
            "select version from ppi.member_consents",
            "select device_at from ppi.member_consents",
            # Only the listed columns change.
            "update ppi.members set status = 'ended'",
            "update ppi.members set source = 'imported'",
            "update ppi.members set delete_after = now()",
            "update ppi.member_corrections set proposed = 'x'",
            "update ppi.member_emails set kind = 'campus'",
            "insert into ppi.members (user_id, source) values ('fake-it-b', 'self_signup')",
            "insert into ppi.member_emails (email, user_id, kind, source) values ('fake-it-x@example.com', 'fake-it-a', 'alternative', 'member')",
            # Never Logto's tables, functions or roles.
            "select count(*) from public.users",
            "update public.users set name = 'x'",
            "delete from public.logs",
            "select ppi.it_changes_strip()",
            "select * from ppi.purge_expired()",
            "select ppi.import_lookup('{}')",
            "create table ppi.x (id int)",
            "set role logto",
        ):
            res = psql(sql, user="ppi_it_panel", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)
        for sql in ("select count(*) from ppi.it_changes", "delete from ppi.it_changes"):
            res = psql(sql, user="ppi_member_data", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)
        self.it_panel_adds_member()
        # A value without a member, and an unknown action, are refused.
        for sql, check in (
            ("insert into ppi.it_changes (actor_id, action, old_value) values ('fake-it-lead', 'set_role', 'x')", "it_changes_check"),
            ("insert into ppi.it_changes (actor_id, user_id, action) values ('fake-it-lead', 'fake-it-a', 'delete_account')", "it_changes_action_check"),
        ):
            res = psql(sql, user="ppi_it_panel", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn(check, res.stderr, sql)
        # The file's own checks stop it when the role could do more.
        for widen, message in (
            ("grant select on public.logs to public;", "can reach Logto tables directly"),
            ("grant delete on ppi.member_stats to public;", "can delete or write where it must not: member_stats"),
            ("grant select (version) on ppi.member_consents to public;", "can use a column it must not: member_consents.version SELECT"),
            ("grant update (status) on ppi.members to public;", "can use a column it must not: members.status UPDATE"),
            ("grant insert (source) on ppi.members to public;", "can use a column it must not: members.source INSERT"),
            ("grant insert (verified_at) on ppi.members to public;", "can use a column it must not: members.verified_at INSERT"),
            ("grant insert on ppi.members to public;", "can use a column it must not: members.source INSERT"),
        ):
            psql(widen, user="logto")
            try:
                res = psql(sql_file("it-panel.sql"), user="logto", check=False)
                self.assertNotEqual(res.returncode, 0, widen)
                self.assertIn(message, res.stderr, widen)
            finally:
                psql(widen.replace("grant", "revoke", 1).replace(" to public", " from public"), user="logto")
        # A right given to everyone on the alert list is taken back by the file
        # (it revokes all from PUBLIC there), so the panel never gets it.
        psql("grant insert (at), select on ppi.signup_alerts to public;", user="logto")
        try:
            psql(sql_file("it-panel.sql"), user="logto")
            for view in ("column_privileges", "table_privileges"):
                self.assertEqual(query(
                    f"select count(*) from information_schema.{view}"
                    " where table_schema = 'ppi' and table_name = 'signup_alerts' and grantee = 'PUBLIC'"), "0", view)
            for sql in ("select count(*) from ppi.signup_alerts",
                        "insert into ppi.signup_alerts (user_id, at) values ('fake-sa-x', now())"):
                res = psql(sql, user="ppi_it_panel", check=False)
                self.assertNotEqual(res.returncode, 0, sql)
                self.assertIn("permission denied", res.stderr, sql)
        finally:
            psql("revoke all on ppi.signup_alerts from public;", user="logto")
        # The same on the approval emails.
        psql("grant delete, insert (status) on ppi.approval_emails to public;", user="logto")
        try:
            psql(sql_file("it-panel.sql"), user="logto")
            for view in ("column_privileges", "table_privileges"):
                self.assertEqual(query(
                    f"select count(*) from information_schema.{view}"
                    " where table_schema = 'ppi' and table_name = 'approval_emails' and grantee = 'PUBLIC'"), "0", view)
        finally:
            psql("revoke all on ppi.approval_emails from public;", user="logto")
        psql("grant select (actor_id) on ppi.it_changes to public;", user="logto")
        try:
            res = psql(sql_file("lifecycle-role.sql"), user="logto", check=False)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("ppi_lifecycle has a right on a column of ppi.it_changes it must not have", res.stderr)
        finally:
            psql("revoke select (actor_id) on ppi.it_changes from public;", user="logto")
        # A log made before privacy notice v1.12 does not know "sistem": the
        # lifecycle file stops until it-panel.sql has run, which adds it.
        for old in (
            "alter table ppi.it_changes alter column actor_id drop default;",
            "alter table ppi.it_changes drop constraint it_changes_sistem_check;",
        ):
            psql(old, user="logto")
            res = psql(sql_file("lifecycle-role.sql"), user="logto", check=False)
            self.assertNotEqual(res.returncode, 0, old)
            self.assertIn('Run it-panel.sql first: ppi.it_changes does not know "sistem" yet', res.stderr, old)
            psql(sql_file("it-panel.sql"), user="logto")
        psql(sql_file("it-panel.sql"), user="logto")
        psql(sql_file("lifecycle-role.sql"), user="logto")

    def it_panel_adds_member(self) -> None:
        """Approving a sign-up before the lifecycle job recorded it: the panel
        adds the member row with the account ID alone (called by test 44a)."""
        query(
            "insert into users (tenant_id, id, primary_email) values ('default', 'fake-it-new', 'fake-it-new@example.com');",
            user="logto",
        )
        # The two statements of apps/it/server/store.js; twice is one row.
        for _ in range(2):
            psql("insert into ppi.members (user_id) values ('fake-it-new') on conflict do nothing", user="ppi_it_panel")
        row = "select source || '|' || coalesce(verified_at::text, '') || '|' || eligible || '|' || status || '|' || num_nulls(membership_type, university, study_level, programme_name, expected_graduation, programme_length, delete_after) from ppi.members where user_id = 'fake-it-new'"
        self.assertEqual(query(row), "self_signup||false|active|7")
        # Then the study details that are still empty, Program studi too (v1.14).
        psql("update ppi.members set programme_name = 'Computer Science', updated_at = now() where user_id = 'fake-it-new'", user="ppi_it_panel")
        # The daily job's own insert (tools/lifecycle/lib.mjs) then adds nothing.
        psql("insert into ppi.members (user_id, source) values ('fake-it-new', 'self_signup') on conflict do nothing", user="ppi_lifecycle")
        self.assertEqual(query("select count(*) from ppi.members where user_id = 'fake-it-new'"), "1")
        # Only the account ID: nothing else can be chosen at the insert.
        self.assertEqual(
            query(
                "select string_agg(column_name, ',') from information_schema.column_privileges"
                " where table_schema = 'ppi' and table_name = 'members' and grantee in ('ppi_it_panel', 'PUBLIC') and privilege_type = 'INSERT'"
            ),
            "user_id",
        )
        for column, value in (
            ("source", "'self_signup'"), ("source", "'imported'"), ("verified_at", "now()"), ("eligible", "true"),
            ("status_override", "true"), ("status", "'active'"), ("created_at", "now()"), ("delete_after", "null"),
        ):
            sql = f"insert into ppi.members (user_id, {column}) values ('fake-it-b', {value})"
            res = psql(sql, user="ppi_it_panel", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)
        # Only an account that exists in Logto.
        res = psql("insert into ppi.members (user_id) values ('fake-it-none') on conflict do nothing", user="ppi_it_panel", check=False)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("members_user_id_fkey", res.stderr)
        # An existing row is not overwritten through "on conflict".
        res = psql(
            "insert into ppi.members (user_id) values ('fake-it-new') on conflict (user_id) do update set source = 'imported'",
            user="ppi_it_panel", check=False,
        )
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("permission denied", res.stderr)
        # The row goes with the account.
        query("delete from users where id = 'fake-it-new'", user="logto")
        self.assertEqual(query("select count(*) from ppi.members where user_id = 'fake-it-new'"), "0")

    def test_44b_it_changes_strip_and_clean_up(self) -> None:
        query(
            "insert into ppi.it_changes (actor_id, user_id, action, field, old_value, new_value) values"
            " ('fake-it-lead', 'fake-it-a', 'accept_correction', 'university', 'Old Fake University', 'Fake University'),"
            " ('fake-it-lead', 'fake-it-a', 'approve_signup', null, null, null);",
            user="ppi_it_panel",
        )
        # Deleting the Logto account (cascade, as Logto does it) keeps the log
        # rows but takes the member out: no member ID, no old or new value.
        query("delete from users where id = 'fake-it-a'", user="logto")
        self.assertEqual(query("select count(*) from ppi.members where user_id = 'fake-it-a'"), "0")
        self.assertEqual(
            query(
                "select string_agg(coalesce(user_id, '-') || ' ' || actor_id || ' ' || action || ' ' || coalesce(field, '-')"
                " || ' ' || coalesce(old_value, '-') || ' ' || coalesce(new_value, '-') || ' ' || (at is not null), '|' order by id)"
                " from ppi.it_changes"
            ),
            "- fake-it-lead set_membership_type membership_type - - true"
            "|- fake-it-lead accept_correction university - - true"
            "|- fake-it-lead approve_signup - - - true",
        )
        # The lifecycle role deletes rows older than 1 year (the job's
        # statement) and can do nothing else with the log.
        query("update ppi.it_changes set at = now() - interval '13 months' where action = 'approve_signup'")
        self.assertEqual(
            query(
                "with done as (delete from ppi.it_changes where at < now() - interval '1 year' returning 1)"
                " select 'changes_purged=' || count(*) from done",
                user="ppi_lifecycle",
            ),
            "changes_purged=1",
        )
        self.assertEqual(query("select count(*) from ppi.it_changes"), "2")
        for sql in (
            "select actor_id from ppi.it_changes",
            "select * from ppi.it_changes",
            "select action from ppi.it_changes",
            "insert into ppi.it_changes (actor_id, action) values ('fake-it-lead', 'set_role')",
            "insert into ppi.it_changes (at, action) values (now(), 'set_role')",
            "update ppi.it_changes set at = now()",
            "truncate ppi.it_changes",
        ):
            res = psql(sql, user="ppi_lifecycle", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)
        # It may add one thing: a student became alumni, by "sistem".
        query(
            "insert into users (tenant_id, id) values ('default', 'fake-it-s');"
            "insert into ppi.members (user_id, source) values ('fake-it-s', 'self_signup');",
            user="logto",
        )
        add = "insert into ppi.it_changes (user_id, action, field, old_value, new_value) values "
        for values in (
            "('fake-it-s', 'set_role', 'role', 'student', 'board')",
            "('fake-it-s', 'set_role', 'role', 'alumni', 'student')",
            "('fake-it-s', 'set_role', 'role', null, 'alumni')",
            "('fake-it-s', 'set_role', null, null, null)",
            "('fake-it-s', 'approve_signup', null, null, null)",
            "('fake-it-s', 'set_membership_type', 'membership_type', 'student', 'alumni')",
        ):
            res = psql(add + values, user="ppi_lifecycle", check=False)
            self.assertNotEqual(res.returncode, 0, values)
            self.assertIn("it_changes_sistem_check", res.stderr, values)
        psql(add + "('fake-it-s', 'set_role', 'role', 'student', 'alumni')", user="ppi_lifecycle")
        last = "select actor_id || ' ' || coalesce(user_id, '-') || ' ' || coalesce(old_value, '-') || ' ' || coalesce(new_value, '-') from ppi.it_changes order by id desc limit 1"
        self.assertEqual(query(last), "sistem fake-it-s student alumni")
        query("delete from users where id = 'fake-it-s'", user="logto")
        self.assertEqual(query(last), "sistem - - -", "the member goes, the row stays")
        # Leaves no log rows for the lifecycle job tests (85+).
        query("delete from ppi.it_changes")

    def test_44c_programme_length_migration(self) -> None:
        """Privacy notice v1.5: programme-length-step1.sql before the merge,
        the role files again after the deploy (member-data.md section 3)."""
        def columns() -> str:
            return query(
                "select string_agg(column_name, ',' order by column_name) from information_schema.columns"
                " where table_schema = 'ppi' and table_name = 'members' and column_name like 'programme%'"
                " and column_name <> 'programme_name'"  # notice v1.14, test 42a
            )

        def fails(sql: str, message: str) -> None:
            res = psql(sql, user="logto", check=False)
            self.assertNotEqual(res.returncode, 0, message)
            self.assertIn(message, res.stderr)

        # The tables as they were before v1.5.
        query(
            "alter table ppi.members drop column programme_length,"
            " add column programme_start date check (extract(day from programme_start) = 1),"
            " add column programme_months smallint check (programme_months between 1 and 120);"
            "alter table ppi.member_corrections drop constraint member_corrections_field_check;"
            "alter table ppi.member_corrections add constraint member_corrections_field_check check (field in"
            " ('university', 'study_level', 'expected_graduation', 'programme_months', 'campus_email'));"
            "alter table ppi.it_changes drop constraint it_changes_field_check;"
            "alter table ppi.it_changes add constraint it_changes_field_check check (field in"
            " ('role', 'membership_type', 'university', 'study_level', 'expected_graduation', 'programme_months', 'campus_email'));"
            "grant update (programme_months) on ppi.members to ppi_it_panel;"
            "insert into users (tenant_id, id, primary_email) values ('default', 'fake-pl-a', 'fake-pl-a@example.com');"
            "insert into ppi.members (user_id, source, programme_months) values ('fake-pl-a', 'self_signup', 12);",
            user="logto",
        )
        self.assertEqual(columns(), "programme_months,programme_start")

        # Step 1 stops, changing nothing, while an old field holds anything.
        fails(sql_file("programme-length-step1.sql"), "Stopped: 1 ppi.members rows have programme_start or programme_months")
        self.assertEqual(columns(), "programme_months,programme_start")
        query("update ppi.members set programme_months = null", user="logto")
        query("insert into ppi.it_changes (actor_id, user_id, action, field) values ('fake-it-lead', 'fake-pl-a', 'refuse_correction', 'programme_months')", user="logto")
        fails(sql_file("programme-length-step1.sql"), "Stopped: 1 ppi.it_changes rows are for programme_months")
        query("delete from ppi.it_changes", user="logto")

        # Step 1 only adds: the old fields and the new one work side by side.
        for _ in range(2):  # safe to run again
            res = psql(sql_file("programme-length-step1.sql"), user="logto")
            self.assertIn("Done: step 1.", res.stdout)
        self.assertEqual(columns(), "programme_length,programme_months,programme_start")
        for sql, user in (
            ("update ppi.members set programme_length = 'under_1_year', updated_at = now() where user_id = 'fake-pl-a'", "ppi_it_panel"),
            ("update ppi.members set programme_months = null where user_id = 'fake-pl-a'", "ppi_it_panel"),
            ("insert into ppi.it_changes (actor_id, user_id, action, field, old_value, new_value)"
             " values ('fake-it-lead', 'fake-pl-a', 'accept_correction', 'programme_length', null, 'under_1_year')", "ppi_it_panel"),
            ("insert into ppi.member_corrections (user_id, field, proposed) values ('fake-pl-a', 'programme_length', '1_year_or_more')", "ppi_lifecycle"),
            ("insert into ppi.member_corrections (user_id, field, proposed) values ('fake-pl-a', 'programme_months', '12')", "ppi_lifecycle"),
        ):
            psql(sql, user=user)
        res = psql("update ppi.members set programme_length = '12'", user="ppi_it_panel", check=False)
        self.assertIn("members_programme_length_check", res.stderr)

        # Step 2 stops while a correction or log row names programme_months.
        fails(sql_file("ppi-members.sql"), "ppi.member_corrections has programme_months corrections")
        query("delete from ppi.member_corrections where field = 'programme_months'", user="logto")
        query("insert into ppi.it_changes (actor_id, user_id, action, field) values ('fake-it-lead', 'fake-pl-a', 'refuse_correction', 'programme_months')", user="logto")
        psql(sql_file("ppi-members.sql"), user="logto")
        fails(sql_file("it-panel.sql"), "ppi.it_changes has programme_months rows")
        query("delete from ppi.it_changes where field = 'programme_months'", user="logto")

        # Step 2: the old fields are gone, only programme_length is allowed.
        for _ in range(2):
            for name in ("ppi-members.sql", "it-panel.sql", "lifecycle-role.sql"):
                psql(sql_file(name), user="logto")
        self.assertEqual(columns(), "programme_length")
        self.assertEqual(query("select programme_length from ppi.members where user_id = 'fake-pl-a'"), "under_1_year")
        for sql, user, check in (
            ("insert into ppi.member_corrections (user_id, field, proposed) values ('fake-pl-a', 'programme_months', '12')",
             "ppi_lifecycle", "member_corrections_field_check"),
            ("insert into ppi.it_changes (actor_id, user_id, action, field) values ('fake-it-lead', 'fake-pl-a', 'refuse_correction', 'programme_months')",
             "ppi_it_panel", "it_changes_field_check"),
        ):
            res = psql(sql, user=user, check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn(check, res.stderr, sql)
        psql("update ppi.members set programme_length = '1_year_or_more' where user_id = 'fake-pl-a'", user="ppi_it_panel")
        self.assertIn("Nothing to do: step 2 is done", psql(sql_file("programme-length-step1.sql"), user="logto").stdout)

        # Leaves no member or log rows for the tests after it.
        query("delete from users where id = 'fake-pl-a'; delete from ppi.it_changes;", user="logto")

    def test_45_backup_role(self) -> None:
        for _ in range(2):  # safe to run again
            res = psql(sql_file("backup-role.sql"), user="logto")
            self.assertIn("Done: ppi_sso_backup can read every table", res.stdout)
        self.assertEqual(
            query(
                "select rolcanlogin::text || rolsuper::text || rolinherit::text || rolcreaterole::text"
                " || rolcreatedb::text || rolreplication::text || rolbypassrls::text || rolconnlimit"
                " from pg_roles where rolname = 'ppi_sso_backup'"
            ),
            "truefalsefalsefalsefalsefalsetrue2",
        )
        psql(f"alter role ppi_sso_backup password '{S.backup_db_password}';")
        # Sees every row of both tenants, as the owner does: Logto's row-level
        # security would show a plain read-only role nothing.
        self.assertEqual(query("select count(*) from public.tenants", user="ppi_sso_backup"), "2")
        for table in ("public.users", "public.applications", "public.logs", "ppi.members"):
            self.assertEqual(
                query(f"select count(*) from {table}", user="ppi_sso_backup"),
                query(f"select count(*) from {table}", user="logto"),
                table,
            )
        # Reruns of the other role files keep its rights.
        psql(sql_file("ppi-members.sql"), user="logto")
        psql(sql_file("lifecycle-role.sql"), user="logto")
        self.assertEqual(query("select count(*) from public.tenants", user="ppi_sso_backup"), "2")
        # Every transaction starts read-only, and even when it asks for read
        # write, the role has no right to change anything.
        writes = (
            "delete from public.logs",
            "update public.users set name = 'x'",
            "insert into ppi.member_stats default values",
            "delete from ppi.members",
            "truncate ppi.member_emails",
            "create table ppi.x (id int)",
            "create table public.x (id int)",
        )
        for sql in writes:
            res = psql(sql, user="ppi_sso_backup", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("read-only transaction", res.stderr, sql)
        for sql in (
            *writes,
            "select * from ppi.purge_expired()",
            "select ppi.import_lookup('{}')",
            "set role logto",
        ):
            res = psql(f"begin read write; {sql}; rollback;", user="ppi_sso_backup", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)
        self.assertEqual(query("select count(*) from public.tenants"), "2")
        # The file's own checks stop it when the role could write or is a
        # member of a role.
        psql("grant delete on public.logs to public;", user="logto")
        try:
            res = psql(sql_file("backup-role.sql"), user="logto", check=False)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("ppi_sso_backup can change these tables: public.logs", res.stderr)
        finally:
            psql("revoke delete on public.logs from public;", user="logto")
        psql("grant pg_read_all_settings to ppi_sso_backup;")
        try:
            res = psql(sql_file("backup-role.sql"), user="logto", check=False)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("must not be a member of any role", res.stderr)
        finally:
            psql("revoke pg_read_all_settings from ppi_sso_backup;")
        psql(sql_file("backup-role.sql"), user="logto")

    def test_46_shortlink_role(self) -> None:
        """sql/shortlink.sql (apps/shortlink, privacy notice v1.7), then
        it-panel.sql and backup-role.sql again, in the documented order."""
        self.assertEqual(query("select to_regclass('shortlink.links') is null"), "t")
        for i in range(2):  # safe to run again
            res = psql(sql_file("shortlink.sql"), user="logto")
            self.assertIn("Done: shortlink.links ready; ppi_shortlink can read links", res.stdout)
            if i == 0:
                self.assertIn("Now run it-panel.sql again", res.stderr)
                self.assertIn("Now run backup-role.sql again", res.stderr)
            else:
                self.assertIn("Role ppi_shortlink exists; keeping its password.", res.stderr)
        res = psql(sql_file("it-panel.sql"), user="logto")
        self.assertIn("Done: ppi.it_changes, ppi.signup_alerts and ppi.approval_emails ready; ppi_it_panel can use", res.stdout)
        self.assertNotIn("shortlink.links is missing", res.stderr)
        psql(sql_file("backup-role.sql"), user="logto")
        res = psql(sql_file("shortlink.sql"), user="logto")
        self.assertNotIn("Now run it-panel.sql again", res.stderr)
        self.assertNotIn("Now run backup-role.sql again", res.stderr)
        # Reruns of the other role files keep every role's rights.
        psql(sql_file("ppi-members.sql"), user="logto")
        psql(sql_file("lifecycle-role.sql"), user="logto")

        self.assertEqual(
            query(
                "select rolcanlogin::text || rolsuper::text || rolinherit::text || rolcreaterole::text"
                " || rolcreatedb::text || rolreplication::text || rolbypassrls::text || rolconnlimit"
                " from pg_roles where rolname = 'ppi_shortlink'"
            ),
            "truefalsefalsefalsefalsefalsefalse3",
        )
        self.assertEqual(query("select count(*) from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname = 'ppi_shortlink'"), "0")
        self.assertEqual(query("show search_path", user="ppi_shortlink"), "pg_catalog")
        self.assertEqual(query("show statement_timeout", user="ppi_shortlink"), "30s")
        # Exactly these rights on the table (and the backup's read).
        self.assertEqual(
            query("select string_agg(grantee || ' ' || privilege_type, ',' order by grantee, privilege_type) from information_schema.role_table_grants"
                  " where table_schema = 'shortlink' and table_name = 'links'"
                  " and grantee in ('ppi_shortlink', 'ppi_it_panel', 'ppi_sso_backup', 'ppi_lifecycle', 'ppi_member_data', 'PUBLIC')"),
            "ppi_it_panel SELECT,ppi_shortlink SELECT,ppi_sso_backup SELECT",
        )
        self.assertEqual(
            query(
                "select string_agg(grantee || ' ' || column_name || ' ' || privilege_type, ',' order by grantee, column_name, privilege_type)"
                " from information_schema.column_privileges where table_schema = 'shortlink' and table_name = 'links'"
                " and grantee in ('ppi_shortlink', 'ppi_it_panel', 'ppi_sso_backup', 'ppi_lifecycle', 'ppi_member_data', 'PUBLIC')"
                " and privilege_type <> 'SELECT'"
            ),
            "ppi_it_panel disabled_at UPDATE,ppi_it_panel disabled_reason UPDATE,ppi_shortlink clicks UPDATE,"
            "ppi_shortlink code INSERT,ppi_shortlink creator_id INSERT,ppi_shortlink target INSERT",
        )

        # The app's own steps (apps/shortlink), with made-up accounts.
        query(
            "insert into users (tenant_id, id, primary_email) values"
            " ('default', 'fake-sl-a', 'fake-sl-a@example.com'), ('default', 'fake-sl-b', 'fake-sl-b@example.com');",
            user="logto",
        )
        # (A CTE, so psql prints the result and no command tag.)
        self.assertEqual(
            query(
                "with added as (insert into shortlink.links (code, target, creator_id) values"
                " ('fake-sl-one', 'https://example.org/one', 'fake-sl-a'),"
                " ('fake-sl-two', 'https://example.org/two', 'fake-sl-a'),"
                " ('fake-sl-three', 'https://example.org/three', 'fake-sl-b')"
                " returning clicks, created_at, disabled_at, disabled_reason)"
                " select count(*) from added where clicks = 0 and created_at > now() - interval '1 minute'"
                " and disabled_at is null and disabled_reason is null",
                user="ppi_shortlink",
            ),
            "3",
        )
        for _ in range(3):
            self.assertEqual(
                query(
                    "with hit as (update shortlink.links set clicks = clicks + 1"
                    " where code = 'fake-sl-one' and target is not null and disabled_at is null returning target)"
                    " select target from hit",
                    user="ppi_shortlink",
                ),
                "https://example.org/one",
            )
        self.assertEqual(
            query("select string_agg(code || ' ' || clicks, ',' order by code) from shortlink.links where creator_id = 'fake-sl-a'", user="ppi_shortlink"),
            "fake-sl-one 3,fake-sl-two 0",
        )
        # A used code is refused, and so is a code outside a-z, 0-9 and "-",
        # a target that is too long, or an unknown account.
        for sql, error in (
            ("insert into shortlink.links (code, target, creator_id) values ('fake-sl-one', 'https://example.org/x', 'fake-sl-a')", "links_pkey"),
            ("insert into shortlink.links (code, target, creator_id) values ('Fake-SL', 'https://example.org/x', 'fake-sl-a')", "links_code_check"),
            ("insert into shortlink.links (code, target, creator_id) values ('ab', 'https://example.org/x', 'fake-sl-a')", "links_code_check"),
            ("insert into shortlink.links (code, target, creator_id) values ('fake-sl-', 'https://example.org/x', 'fake-sl-a')", "links_code_check"),
            ("insert into shortlink.links (code, target, creator_id) values ('fake-sl-long', 'https://example.org/' || repeat('x', 500), 'fake-sl-a')", "links_target_check"),
            ("insert into shortlink.links (code, target, creator_id) values ('fake-sl-none', 'https://example.org/x', 'fake-sl-none')", "links_creator_id_fkey"),
            # Clicks only go up, and never become empty.
            ("update shortlink.links set clicks = clicks - 1 where code = 'fake-sl-one'", "the click count only goes up"),
            ("update shortlink.links set clicks = 0 where code = 'fake-sl-one'", "the click count only goes up"),
            ("update shortlink.links set clicks = null where code = 'fake-sl-one'", "links_tombstone"),
        ):
            res = psql(sql, user="ppi_shortlink", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn(error, res.stderr, sql)
        # Nothing else: no other column, no delete, no IT-panel columns, no
        # Logto or member tables.
        for sql in (
            "update shortlink.links set target = 'https://example.org/x' where code = 'fake-sl-one'",
            "update shortlink.links set creator_id = null where code = 'fake-sl-one'",
            "update shortlink.links set created_at = now() where code = 'fake-sl-one'",
            "update shortlink.links set disabled_at = null, disabled_reason = null where code = 'fake-sl-one'",
            "update shortlink.links set disabled_at = now(), disabled_reason = 'x' where code = 'fake-sl-one'",
            "insert into shortlink.links (code, target, creator_id, clicks) values ('fake-sl-x', 'https://example.org/x', 'fake-sl-a', 99)",
            "insert into shortlink.links (code, target, creator_id, created_at) values ('fake-sl-x', 'https://example.org/x', 'fake-sl-a', now() - interval '2 days')",
            "insert into shortlink.links (code, target, creator_id, disabled_at, disabled_reason) values ('fake-sl-x', 'https://example.org/x', 'fake-sl-a', now(), 'x')",
            "delete from shortlink.links where code = 'fake-sl-one'",
            "truncate shortlink.links",
            "create table shortlink.x (id int)",
            "select shortlink.links_guard()",
            "select count(*) from public.users",
            "select count(*) from ppi.members",
            "select count(*) from ppi.it_changes",
            "set role logto",
        ):
            res = psql(sql, user="ppi_shortlink", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)

        # Delete: only the member's own live link, and only the code stays.
        self.assertEqual(query("select shortlink.delete_link('fake-sl-one', 'fake-sl-b')", user="ppi_shortlink"), "f")
        self.assertEqual(query("select shortlink.delete_link('fake-sl-nope', 'fake-sl-a')", user="ppi_shortlink"), "f")
        self.assertEqual(query("select shortlink.delete_link('fake-sl-one', 'fake-sl-a')", user="ppi_shortlink"), "t")
        self.assertEqual(query("select shortlink.delete_link('fake-sl-one', 'fake-sl-a')", user="ppi_shortlink"), "f")
        self.assertEqual(
            query(
                "select row(target, creator_id, created_at, clicks, disabled_at, disabled_reason) is null"
                " from shortlink.links where code = 'fake-sl-one'"
            ),
            "t",
        )
        # The tombstone keeps the code: it cannot be taken again, even by the
        # same account, and counting a click on it changes nothing.
        res = psql("insert into shortlink.links (code, target, creator_id) values ('fake-sl-one', 'https://example.org/new', 'fake-sl-a')", user="ppi_shortlink", check=False)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("links_pkey", res.stderr)
        self.assertEqual(
            query(
                "with hit as (update shortlink.links set clicks = clicks + 1 where code = 'fake-sl-one' and target is not null returning 1)"
                " select count(*) from hit",
                user="ppi_shortlink",
            ),
            "0",
        )
        res = psql("update shortlink.links set clicks = 1 where code = 'fake-sl-one'", user="ppi_shortlink", check=False)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("links_tombstone", res.stderr)

        # The guard stops even the owner (and so a wrong SQL fix).
        for sql, error in (
            ("update shortlink.links set target = 'https://example.org/other' where code = 'fake-sl-two'", "the target and the time of a link never change"),
            ("update shortlink.links set created_at = now() - interval '1 day' where code = 'fake-sl-two'", "the target and the time of a link never change"),
            ("update shortlink.links set code = 'fake-sl-moved' where code = 'fake-sl-two'", "a code never changes"),
            ("update shortlink.links set creator_id = 'fake-sl-b' where code = 'fake-sl-two'", "the creator of a link never changes"),
            ("update shortlink.links set clicks = 0 where code = 'fake-sl-three'", None),  # still 0: allowed
            ("update shortlink.links set target = 'https://example.org/back', created_at = now(), clicks = 0 where code = 'fake-sl-one'", "a deleted link never comes back"),
            ("update shortlink.links set target = null where code = 'fake-sl-two'", "links_tombstone"),
        ):
            res = psql(sql, user="logto", check=False)
            if error is None:
                self.assertEqual(res.returncode, 0, res.stderr[-500:])
                continue
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn(error, res.stderr, sql)

        # The IT panel: lists every link, disables with a reason (logged),
        # enables again; nothing else.
        self.assertEqual(query("select count(*) from shortlink.links where code like 'fake-sl-%'", user="ppi_it_panel"), "3")
        psql(
            "update shortlink.links set disabled_at = now(), disabled_reason = 'Fake reason: spam test' where code = 'fake-sl-three';"
            " insert into ppi.it_changes (actor_id, action, link_code) values ('fake-it-actor', 'disable_link', 'fake-sl-three');",
            user="ppi_it_panel",
        )
        self.assertEqual(
            query("select disabled_reason || ' ' || target from shortlink.links where code = 'fake-sl-three'", user="ppi_shortlink"),
            "Fake reason: spam test https://example.org/three",
        )
        # The app cannot undo it (no right on those columns, nor through
        # delete_link: a deleted link only keeps its code).
        res = psql("update shortlink.links set disabled_at = null, disabled_reason = null where code = 'fake-sl-three'", user="ppi_shortlink", check=False)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("permission denied", res.stderr)
        psql(
            "update shortlink.links set disabled_at = null, disabled_reason = null where code = 'fake-sl-three';"
            " insert into ppi.it_changes (actor_id, action, link_code) values ('fake-it-actor', 'enable_link', 'fake-sl-three');",
            user="ppi_it_panel",
        )
        self.assertEqual(
            query("select string_agg(action || ' ' || link_code || ' ' || (user_id is null and field is null and old_value is null and new_value is null)::text, ','"
                  " order by id) from ppi.it_changes where link_code like 'fake-sl-%'"),
            "disable_link fake-sl-three true,enable_link fake-sl-three true",
        )
        for sql, error in (
            ("update shortlink.links set disabled_at = now() where code = 'fake-sl-three'", "links_disabled"),
            ("update shortlink.links set disabled_at = now(), disabled_reason = '' where code = 'fake-sl-three'", "links_disabled_reason_check"),
            ("update shortlink.links set disabled_at = now(), disabled_reason = 'Fake' where code = 'fake-sl-one'", "links_tombstone"),
            # A link row names a link and nothing else; other rows no link.
            ("insert into ppi.it_changes (actor_id, action, link_code, field) values ('fake-it-actor', 'disable_link', 'fake-sl-three', 'role')", "it_changes_link_check"),
            ("insert into ppi.it_changes (actor_id, action) values ('fake-it-actor', 'enable_link')", "it_changes_link_check"),
            ("insert into ppi.it_changes (actor_id, action, link_code) values ('fake-it-actor', 'set_automatic', 'fake-sl-three')", "it_changes_link_check"),
            ("insert into ppi.it_changes (actor_id, action, link_code) values ('fake-it-actor', 'disable_link', 'Fake SL')", "it_changes_link_code_check"),
        ):
            res = psql(sql, user="ppi_it_panel", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn(error, res.stderr, sql)
        for sql in (
            "update shortlink.links set target = 'https://example.org/x' where code = 'fake-sl-three'",
            "update shortlink.links set clicks = clicks + 1 where code = 'fake-sl-three'",
            "update shortlink.links set creator_id = null where code = 'fake-sl-three'",
            "insert into shortlink.links (code, target) values ('fake-sl-it', 'https://example.org/x')",
            "delete from shortlink.links where code = 'fake-sl-three'",
            "truncate shortlink.links",
            "select shortlink.delete_link('fake-sl-three', 'fake-sl-b')",
            "create table shortlink.x (id int)",
        ):
            res = psql(sql, user="ppi_it_panel", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)

        # The daily backup reads every link and changes none.
        self.assertEqual(
            query("select count(*) from shortlink.links", user="ppi_sso_backup"),
            query("select count(*) from shortlink.links", user="logto"),
        )
        for sql in (
            "update shortlink.links set clicks = clicks + 1",
            "select shortlink.delete_link('fake-sl-two', 'fake-sl-a')",
        ):
            res = psql(f"begin read write; {sql}; rollback;", user="ppi_sso_backup", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)

        # A deleted account: its ID goes at once, the link keeps working.
        query("delete from users where id = 'fake-sl-b'", user="logto")
        self.assertEqual(
            query("select coalesce(creator_id, 'none') || ' ' || target || ' ' || clicks from shortlink.links where code = 'fake-sl-three'"),
            "none https://example.org/three 0",
        )
        self.assertEqual(query("select shortlink.delete_link('fake-sl-three', 'fake-sl-b')", user="ppi_shortlink"), "f")

        # The file's own checks stop it when the role could do more.
        for widen, undo, message in (
            ("grant select (id) on public.users to ppi_shortlink;", "revoke select (id) on public.users from ppi_shortlink;",
             "ppi_shortlink can use a column it must not: public.users.id SELECT"),
            ("grant delete on ppi.it_changes to ppi_shortlink;", "revoke delete on ppi.it_changes from ppi_shortlink;",
             "ppi_shortlink can delete or empty tables: ppi.it_changes"),
            ("grant create on schema ppi to ppi_shortlink;", "revoke create on schema ppi from ppi_shortlink;",
             "ppi_shortlink can create objects in: ppi"),
        ):
            psql(widen, user="logto")
            try:
                res = psql(sql_file("shortlink.sql"), user="logto", check=False)
                self.assertNotEqual(res.returncode, 0, message)
                self.assertIn(message, res.stderr)
            finally:
                psql(undo, user="logto")
        psql("grant pg_read_all_settings to ppi_shortlink;")
        try:
            res = psql(sql_file("shortlink.sql"), user="logto", check=False)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("ppi_shortlink must not be a member of any role", res.stderr)
        finally:
            psql("revoke pg_read_all_settings from ppi_shortlink;")
        # The IT panel's checks too (through PUBLIC: it-panel.sql resets the
        # panel's own grants first).
        psql("grant update (target) on shortlink.links to public;", user="logto")
        try:
            res = psql(sql_file("it-panel.sql"), user="logto", check=False)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("ppi_it_panel can change a short link column it must not: links.target UPDATE", res.stderr)
        finally:
            psql("revoke update (target) on shortlink.links from public;", user="logto")
        for name in ("shortlink.sql", "it-panel.sql", "backup-role.sql"):
            psql(sql_file(name), user="logto")

        # Leaves no log rows for the tests after it; the links (live, deleted
        # and without a creator) stay for the backup test (91).
        query("delete from users where id = 'fake-sl-a'; delete from ppi.it_changes;", user="logto")
        self.assertEqual(query("select count(*) from shortlink.links where code like 'fake-sl-%' and target is not null"), "2")

    def test_47_tree_role(self) -> None:
        """sql/tree.sql (apps/tree, privacy notice v1.8), then it-panel.sql,
        backup-role.sql and purge-role.sql again, in the documented order."""
        self.assertEqual(query("select to_regclass('tree.names') is null"), "t")
        for i in range(2):  # safe to run again
            res = psql(sql_file("tree.sql"), user="logto")
            self.assertIn("Done: the tree tables are ready; ppi_tree can read them", res.stdout)
            if i == 0:
                self.assertIn("Now run it-panel.sql again", res.stderr)
                self.assertIn("Now run backup-role.sql again", res.stderr)
                # Test 40 already ran the new purge-role.sql.
                self.assertNotIn("Now run purge-role.sql again", res.stderr)
            else:
                self.assertIn("Role ppi_tree exists; keeping its password.", res.stderr)
        res = psql(sql_file("it-panel.sql"), user="logto")
        self.assertNotIn("tree.names is missing", res.stderr)
        psql(sql_file("backup-role.sql"), user="logto")
        psql(sql_file("purge-role.sql"), user="logto")
        res = psql(sql_file("tree.sql"), user="logto")
        for step in ("it-panel.sql", "backup-role.sql", "purge-role.sql"):
            self.assertNotIn(f"Now run {step} again", res.stderr)
        # Reruns of the other role files keep every role's rights.
        psql(sql_file("ppi-members.sql"), user="logto")
        psql(sql_file("lifecycle-role.sql"), user="logto")
        psql(sql_file("shortlink.sql"), user="logto")

        self.assertEqual(
            query(
                "select rolcanlogin::text || rolsuper::text || rolinherit::text || rolcreaterole::text"
                " || rolcreatedb::text || rolreplication::text || rolbypassrls::text || rolconnlimit"
                " from pg_roles where rolname = 'ppi_tree'"
            ),
            "truefalsefalsefalsefalsefalsefalse3",
        )
        self.assertEqual(query("select count(*) from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname = 'ppi_tree'"), "0")
        self.assertEqual(query("show search_path", user="ppi_tree"), "pg_catalog")
        self.assertEqual(query("show statement_timeout", user="ppi_tree"), "30s")
        # Exactly these rights on the tables (and the backup's read).
        roles = "('ppi_tree', 'ppi_it_panel', 'ppi_sso_backup', 'ppi_lifecycle', 'ppi_member_data', 'ppi_shortlink', 'logto_purge', 'PUBLIC')"
        self.assertEqual(
            query("select string_agg(table_name || ' ' || grantee || ' ' || privilege_type, ',' order by table_name, grantee, privilege_type)"
                  f" from information_schema.role_table_grants where table_schema = 'tree' and grantee in {roles}"),
            "links ppi_sso_backup SELECT,links ppi_tree SELECT,"
            "names ppi_it_panel DELETE,names ppi_sso_backup SELECT,names ppi_tree SELECT,"
            "pages ppi_sso_backup SELECT,pages ppi_tree SELECT",
        )
        # The IT panel reads only the columns its two tabs show: no bio,
        # logo, links, click counts, consent or owner of a handle.
        self.assertEqual(
            query(
                "select string_agg(table_name || '.' || column_name, ',' order by table_name, column_name)"
                " from information_schema.column_privileges where table_schema = 'tree'"
                " and grantee = 'ppi_it_panel' and privilege_type = 'SELECT'"
            ),
            "links.page_id,names.assignee_id,names.created_at,names.kind,names.name,"
            "pages.created_at,pages.display_name,pages.hidden_at,pages.hidden_reason,pages.id,pages.kind,pages.name,pages.owner_id",
        )
        self.assertEqual(
            query(
                "select string_agg(table_name || ' ' || column_name || ' ' || grantee || ' ' || privilege_type, ','"
                " order by table_name, column_name, grantee, privilege_type)"
                f" from information_schema.column_privileges where table_schema = 'tree' and grantee in {roles}"
                " and privilege_type <> 'SELECT'"
            ),
            "names assignee_id ppi_it_panel INSERT,names assignee_id ppi_it_panel UPDATE,names name ppi_it_panel INSERT,"
            "pages hidden_at ppi_it_panel UPDATE,pages hidden_reason ppi_it_panel UPDATE",
        )
        self.assertEqual(
            query("select string_agg(routine_name || ' ' || grantee, ',' order by routine_name, grantee)"
                  f" from information_schema.routine_privileges where routine_schema = 'tree' and grantee in {roles}"),
            "change_handle ppi_tree,count_click ppi_tree,delete_page ppi_tree,save_page ppi_tree",
        )
        # The system names are in, and stay in step with the file.
        self.assertEqual(query("select count(*) from tree.names where kind = 'system' and name in ('api', 'callback', 'brand', 'admin')"), "4")
        query("insert into tree.names (name, kind) values ('fake-tr-sys', 'system')", user="logto")
        psql(sql_file("tree.sql"), user="logto")
        self.assertEqual(query("select count(*) from tree.names where name = 'fake-tr-sys'"), "0")

        # The app's own steps (apps/tree), with made-up accounts.
        query(
            "insert into users (tenant_id, id, primary_email) values"
            " ('default', 'fake-tr-a', 'fake-tr-a@example.com'), ('default', 'fake-tr-b', 'fake-tr-b@example.com'),"
            " ('default', 'fake-tr-c', 'fake-tr-c@example.com'), ('default', 'fake-tr-d', 'fake-tr-d@example.com');",
            user="logto",
        )

        def save(account: str, name: str, links: str = "[]", consent: str = "'1.8'", display: str = "Fake Name",
                 bio: str = "Fake bio", logo: str = "coral") -> str:
            return f"select tree.save_page('{account}', '{name}', '{display}', '{bio}', '{logo}', '{links}', {consent})"

        def refused(sql: str, user: str, error: str) -> None:
            # VERBOSITY verbose: the error code (TR001 ...) is printed too.
            res = psql(f"\\set VERBOSITY verbose\n{sql};", user=user, check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn(error, res.stderr, sql)

        two = '[{"title": "One", "url": "https://example.org/one"}, {"title": "Two", "url": "http://example.org/two"}]'
        page_a = query(save("fake-tr-a", "fake-tr-ana", two), user="ppi_tree")
        self.assertEqual(
            query(f"select name || ' ' || kind || ' ' || owner_id || ' ' || consent_version || ' ' || (consent_at > now() - interval '1 minute')::text"
                  f" from tree.pages where id = {page_a}", user="ppi_tree"),
            "fake-tr-ana personal fake-tr-a 1.8 true",
        )
        self.assertEqual(query("select string_agg(name || ' ' || kind, ',') from tree.names where owner_id = 'fake-tr-a'", user="ppi_tree"), "fake-tr-ana handle")
        for sql, error in (
            (save("fake-tr-b", "fake-tr-ana"), "TR001"),                      # someone else's page
            (save("fake-tr-b", "fake-tr-bob", consent="null"), "TR004"),      # no consent
            (save("fake-tr-b", "admin"), "TR001"),                            # a system name
            (save("fake-tr-a", "fake-tr-ana-two"), "TR005"),                  # a second page
            (save("fake-tr-a", "fake-tr-ana", "[" + ",".join(['{"title": "x", "url": "https://example.org/"}'] * 21) + "]"), "TR006"),
            (save("fake-tr-a", "fake-tr-ana", '["https://example.org/"]'), "TR006"),
            (save("fake-tr-a", "fake-tr-ana", consent="null", display=""), "pages_display_name_check"),
            (save("fake-tr-a", "fake-tr-ana", consent="null", bio="x" * 161), "pages_bio_check"),
            (save("fake-tr-a", "fake-tr-ana", consent="null", logo="sky-blue"), "pages_logo_check"),
            (save("fake-tr-a", "fake-tr-ana", '[{"title": "x", "url": "javascript:alert(1)"}]', consent="null"), "links_url_check"),
            (save("fake-tr-a", "fake-tr-ana", '[{"title": "", "url": "https://example.org/"}]', consent="null"), "links_title_check"),
            (save("fake-tr-b", "Fake-Bob"), "names_name_check"),
            (save("fake-tr-b", "fb"), "names_name_check"),
            (save("bad id!", "fake-tr-bad"), "TR003"),
        ):
            refused(sql, "ppi_tree", error)
        self.assertEqual(query("select count(*) from tree.pages where owner_id = 'fake-tr-b'"), "0")

        # Clicks: a number only, kept when the list is reordered, reset when a
        # link changes; links not in the list go.
        one, second = query(f"select string_agg(id::text, ',' order by position) from tree.links where page_id = {page_a}").split(",")
        for _ in range(2):
            self.assertEqual(query(f"select tree.count_click({one})", user="ppi_tree"), "https://example.org/one")
        query(f"select tree.count_click({second})", user="ppi_tree")
        self.assertEqual(query("select tree.count_click(-1) is null", user="ppi_tree"), "t")
        query(save("fake-tr-a", "fake-tr-ana",
                   f'[{{"id": {second}, "title": "Two", "url": "https://example.org/changed"}}, {{"id": {one}, "title": "One!", "url": "https://example.org/one"}},'
                   ' {"title": "Three", "url": "https://example.org/three"}]', consent="null"), user="ppi_tree")
        self.assertEqual(
            query(f"select string_agg(position || ' ' || title || ' ' || clicks, ',' order by position) from tree.links where page_id = {page_a}"),
            "1 Two 0,2 One! 2,3 Three 0",
        )
        query(save("fake-tr-a", "fake-tr-ana", f'[{{"id": {one}, "title": "One", "url": "https://example.org/one"}}]', consent="null"), user="ppi_tree")
        self.assertEqual(query(f"select string_agg(id || ' ' || clicks, ',') from tree.links where page_id = {page_a}"), f"{one} 2")
        # Another page's link id adds a new link instead of taking it.
        query(save("fake-tr-b", "fake-tr-bob", f'[{{"id": {one}, "title": "Mine", "url": "https://example.org/bob"}}]'), user="ppi_tree")
        self.assertEqual(query(f"select title || ' ' || clicks from tree.links where id = {one}"), "One 2")

        # The handle: once in 30 days; the old one blocked 90 days, and its
        # owner may take it back.
        self.assertEqual(query("select tree.change_handle('fake-tr-a', 'fake-tr-anna')", user="ppi_tree"), "fake-tr-anna")
        self.assertEqual(
            query("select string_agg(name || ' ' || kind || ' ' || coalesce((blocked_until between now() + interval '89 days' and now() + interval '91 days')::text, '-'), ','"
                  " order by name) from tree.names where owner_id = 'fake-tr-a'"),
            "fake-tr-ana old true,fake-tr-anna handle -",
        )
        self.assertEqual(query(f"select name from tree.pages where id = {page_a}"), "fake-tr-anna")
        refused("select tree.change_handle('fake-tr-a', 'fake-tr-ana')", "ppi_tree", "TR002")
        refused("select tree.change_handle('fake-tr-b', 'fake-tr-ana')", "ppi_tree", "TR001")
        refused("select tree.change_handle('fake-tr-b', 'admin')", "ppi_tree", "TR001")
        refused("select tree.change_handle('fake-tr-c', 'fake-tr-cc')", "ppi_tree", "TR007")
        refused(save("fake-tr-c", "fake-tr-ana"), "ppi_tree", "TR001")
        query("update tree.pages set handle_changed_at = now() - interval '31 days' where id = " + page_a, user="logto")
        self.assertEqual(query("select tree.change_handle('fake-tr-a', 'fake-tr-ana')", user="ppi_tree"), "fake-tr-ana")
        self.assertEqual(
            query("select string_agg(name || ' ' || kind, ',' order by name) from tree.names where owner_id = 'fake-tr-a'"),
            "fake-tr-ana handle,fake-tr-anna old",
        )
        # After the 90 days the old handle is free at once, and the daily
        # clean-up deletes it.
        query("update tree.names set blocked_until = now() - interval '1 minute' where name = 'fake-tr-anna'", user="logto")
        query(save("fake-tr-c", "fake-tr-anna"), user="ppi_tree")
        self.assertEqual(query("select owner_id from tree.names where name = 'fake-tr-anna'"), "fake-tr-c")
        query("delete from tree.names where owner_id = 'fake-tr-c'; ", user="logto")
        query("update tree.pages set handle_changed_at = null where id = " + page_a, user="logto")
        query("select tree.change_handle('fake-tr-a', 'fake-tr-ann')", user="ppi_tree")
        query("update tree.names set blocked_until = now() - interval '1 minute' where name = 'fake-tr-ana'", user="logto")
        query("select * from ppi.purge_expired()", user="logto_purge")
        self.assertEqual(query("select string_agg(name || ' ' || kind, ',') from tree.names where owner_id = 'fake-tr-a'"), "fake-tr-ann handle")

        # Nothing else: no table writes, no helper, no Logto or member tables.
        for sql in (
            "insert into tree.names (name, kind, owner_id) values ('fake-tr-x', 'handle', 'fake-tr-b')",
            "insert into tree.pages (name, kind, display_name, logo) values ('fake-tr-x', 'org', 'x', 'coral')",
            "insert into tree.links (page_id, position, title, url) values (1, 1, 'x', 'https://example.org/')",
            "update tree.pages set hidden_at = null, hidden_reason = null",
            "update tree.pages set display_name = 'x'",
            "update tree.links set clicks = clicks + 1",
            "update tree.names set assignee_id = 'fake-tr-b'",
            "delete from tree.links",
            "delete from tree.pages",
            "delete from tree.names where name = 'fake-tr-ann'",
            "truncate tree.links",
            "create table tree.x (id int)",
            "select tree.lock_account('fake-tr-a')",
            "select tree.names_guard()",
            "select count(*) from public.users",
            "select count(*) from ppi.members",
            "select count(*) from ppi.it_changes",
            "select count(*) from shortlink.links",
            "set role logto",
        ):
            res = psql(sql, user="ppi_tree", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)
        # The guards stop even the owner (and so a wrong SQL fix).
        for sql, error in (
            ("update tree.names set name = 'fake-tr-moved' where name = 'fake-tr-ann'", "the name, its owner and its time never change"),
            ("update tree.names set owner_id = 'fake-tr-b' where name = 'fake-tr-ann'", "the name, its owner and its time never change"),
            ("update tree.names set kind = 'system', owner_id = null where name = 'fake-tr-ann'", "the name, its owner and its time never change"),
            ("update tree.names set kind = 'handle' where name = 'admin'", "only a handle and an old handle can turn into each other"),
            ("update tree.pages set kind = 'org', owner_id = null where id = " + page_a, "the kind, owner and time of a page never change"),
            ("update tree.pages set owner_id = 'fake-tr-b' where id = " + page_a, "the kind, owner and time of a page never change"),
            ("update tree.pages set hidden_at = now() where id = " + page_a, "pages_hidden"),
            ("insert into tree.links (page_id, position, title, url) values (" + page_a + ", 21, 'x', 'https://example.org/')", "links_position_check"),
        ):
            refused(sql, "logto", error)

        # The IT panel: reserved names (assign, change, delete when no page),
        # hide and show pages; every change in the log.
        psql(
            "insert into tree.names (name, assignee_id) values ('fake-tr-org', 'fake-tr-c'), ('fake-tr-org-two', null);"
            " insert into ppi.it_changes (actor_id, action, tree_name) values ('fake-it-actor', 'reserve_name', 'fake-tr-org'),"
            " ('fake-it-actor', 'reserve_name', 'fake-tr-org-two');",
            user="ppi_it_panel",
        )
        self.assertEqual(query("select string_agg(name || ' ' || kind || ' ' || coalesce(assignee_id, '-'), ',' order by name) from tree.names where name like 'fake-tr-org%'"),
                         "fake-tr-org reserved fake-tr-c,fake-tr-org-two reserved -")
        refused(save("fake-tr-d", "fake-tr-org"), "ppi_tree", "TR001")
        refused(save("fake-tr-d", "fake-tr-org-two"), "ppi_tree", "TR001")
        org = query(save("fake-tr-c", "fake-tr-org", '[{"title": "Web", "url": "https://example.org/ppi"}]', consent="null", display="Fake Org"), user="ppi_tree")
        self.assertEqual(query(f"select kind || ' ' || coalesce(owner_id, '-') || ' ' || coalesce(consent_version, '-') from tree.pages where id = {org}"), "org - -")
        refused("select tree.change_handle('fake-tr-c', 'fake-tr-org-new')", "ppi_tree", "TR007")
        refused("delete from tree.names where name = 'fake-tr-org'", "ppi_it_panel", "a reserved name with a page cannot be deleted")
        link = query(f"select id from tree.links where page_id = {org}")
        psql(
            f"update tree.pages set hidden_at = now(), hidden_reason = 'Fake reason: impersonation test' where id = {org};"
            " insert into ppi.it_changes (actor_id, action, tree_name) values ('fake-it-actor', 'hide_page', 'fake-tr-org');",
            user="ppi_it_panel",
        )
        self.assertEqual(query(f"select tree.count_click({link}) is null", user="ppi_tree"), "t")
        self.assertEqual(query(f"select hidden_reason from tree.pages where id = {org}", user="ppi_tree"), "Fake reason: impersonation test")
        # Editing does not show it again.
        query(save("fake-tr-c", "fake-tr-org", consent="null", display="Fake Org 2"), user="ppi_tree")
        self.assertEqual(query(f"select hidden_at is not null from tree.pages where id = {org}"), "t")
        psql(
            f"update tree.pages set hidden_at = null, hidden_reason = null where id = {org};"
            " insert into ppi.it_changes (actor_id, action, tree_name) values ('fake-it-actor', 'unhide_page', 'fake-tr-org');"
            " update tree.names set assignee_id = 'fake-tr-d' where name = 'fake-tr-org';"
            " insert into ppi.it_changes (actor_id, action, tree_name) values ('fake-it-actor', 'assign_name', 'fake-tr-org');",
            user="ppi_it_panel",
        )
        refused(save("fake-tr-c", "fake-tr-org", consent="null"), "ppi_tree", "TR001")
        self.assertEqual(query("select tree.delete_page('fake-tr-c', 'fake-tr-org')", user="ppi_tree"), "f")
        query(save("fake-tr-d", "fake-tr-org", consent="null", display="Fake Org 3"), user="ppi_tree")
        # The assignee deletes the content; the name stays reserved, and only
        # then can IT delete it.
        self.assertEqual(query("select tree.delete_page('fake-tr-d', 'fake-tr-org')", user="ppi_tree"), "t")
        self.assertEqual(query("select kind || ' ' || assignee_id from tree.names where name = 'fake-tr-org'"), "reserved fake-tr-d")
        psql(
            "delete from tree.names where name = 'fake-tr-org-two';"
            " insert into ppi.it_changes (actor_id, action, tree_name) values ('fake-it-actor', 'unreserve_name', 'fake-tr-org-two');",
            user="ppi_it_panel",
        )
        self.assertEqual(
            query("select string_agg(action || ' ' || tree_name || ' ' || (link_code is null and field is null and old_value is null and new_value is null)::text, ','"
                  " order by id) from ppi.it_changes where tree_name like 'fake-tr-%'"),
            "reserve_name fake-tr-org true,reserve_name fake-tr-org-two true,hide_page fake-tr-org true,unhide_page fake-tr-org true,"
            "assign_name fake-tr-org true,unreserve_name fake-tr-org-two true",
        )
        for sql, error in (
            ("delete from tree.names where name = 'fake-tr-ann'", "only reserved names can be deleted here (this is a handle name)"),
            ("delete from tree.names where name = 'admin'", "only reserved names can be deleted here (this is a system name)"),
            ("insert into tree.names (name) values ('admin')", "names_pkey"),
            ("insert into tree.names (name) values ('Fake Org')", "names_name_check"),
            ("update tree.names set assignee_id = 'fake-tr-b' where name = 'fake-tr-ann'", "names_kind"),
            (f"update tree.pages set hidden_at = now() where id = {page_a}", "pages_hidden"),
            (f"update tree.pages set hidden_at = now(), hidden_reason = '' where id = {page_a}", "pages_hidden_reason_check"),
            # A tree row names a tree name and no field or values; other rows no tree name.
            ("insert into ppi.it_changes (actor_id, action, tree_name, field) values ('fake-it-actor', 'hide_page', 'fake-tr-org', 'role')", "it_changes_tree_check"),
            ("insert into ppi.it_changes (actor_id, action) values ('fake-it-actor', 'assign_name')", "it_changes_tree_check"),
            ("insert into ppi.it_changes (actor_id, action, link_code, tree_name) values ('fake-it-actor', 'disable_link', 'fake-sl-two', 'fake-tr-org')", "it_changes_tree_check"),
            ("insert into ppi.it_changes (actor_id, action, tree_name) values ('fake-it-actor', 'hide_page', 'Fake Org')", "it_changes_tree_name_check"),
        ):
            refused(sql, "ppi_it_panel", error)
        for sql in (
            "insert into tree.names (name, kind) values ('fake-tr-sys2', 'system')",
            "insert into tree.names (name, owner_id) values ('fake-tr-x', 'fake-tr-b')",
            "update tree.names set kind = 'old' where name = 'fake-tr-ann'",
            "update tree.pages set display_name = 'x'",
            "update tree.links set url = 'https://example.org/x'",
            "update tree.links set clicks = 0",
            "delete from tree.pages",
            "delete from tree.links",
            "truncate tree.names",
            "select tree.save_page('fake-tr-d', 'fake-tr-org', 'x', '', 'coral', '[]', null)",
            "select tree.delete_page('fake-tr-a', 'fake-tr-ann')",
            "select tree.count_click(1)",
            "create table tree.x (id int)",
        ):
            res = psql(sql, user="ppi_it_panel", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)

        # The daily backup reads every row and changes none.
        for table in ("tree.names", "tree.pages", "tree.links"):
            self.assertEqual(query(f"select count(*) from {table}", user="ppi_sso_backup"), query(f"select count(*) from {table}"), table)
        for sql in (
            "update tree.links set clicks = clicks + 1",
            "select tree.count_click(1)",
            "select tree.delete_page('fake-tr-a', 'fake-tr-ann')",
        ):
            res = psql(f"begin read write; {sql}; rollback;", user="ppi_sso_backup", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)

        # Deleting a page frees its handles at once (and withdraws consent).
        self.assertEqual(query("select tree.delete_page('fake-tr-b', 'fake-tr-ann')", user="ppi_tree"), "f")
        self.assertEqual(query("select tree.delete_page('fake-tr-b', 'fake-tr-bob')", user="ppi_tree"), "t")
        self.assertEqual(query("select count(*) from tree.names where owner_id = 'fake-tr-b'"), "0")
        self.assertEqual(query("select count(*) from tree.pages where name = 'fake-tr-bob'"), "0")
        # A deleted account: its personal page, links and handles go at once;
        # an organisation page stays, without its assignee.
        query(save("fake-tr-d", "fake-tr-org", '[{"title": "Web", "url": "https://example.org/ppi"}]', consent="null", display="Fake Org"), user="ppi_tree")
        query("delete from users where id in ('fake-tr-a', 'fake-tr-d')", user="logto")
        self.assertEqual(query("select count(*) from tree.names where owner_id = 'fake-tr-a' or name = 'fake-tr-ann'"), "0")
        self.assertEqual(query(f"select count(*) from tree.pages where id = {page_a}"), "0")
        self.assertEqual(query(f"select count(*) from tree.links where page_id = {page_a}"), "0")
        self.assertEqual(
            query("select n.kind || ' ' || coalesce(n.assignee_id, 'none') || ' ' || p.display_name from tree.names n join tree.pages p on p.name = n.name where n.name = 'fake-tr-org'"),
            "reserved none Fake Org",
        )

        # The files' own checks stop them when a role could do more.
        for widen, undo, sql, message in (
            ("grant delete on ppi.it_changes to ppi_tree;", "revoke delete on ppi.it_changes from ppi_tree;",
             "tree.sql", "ppi_tree can delete or empty tables: ppi.it_changes"),
            ("grant create on schema ppi to ppi_tree;", "revoke create on schema ppi from ppi_tree;",
             "tree.sql", "ppi_tree can create objects in: ppi"),
            ("grant select (id) on public.users to ppi_tree;", "revoke select (id) on public.users from ppi_tree;",
             "tree.sql", "ppi_tree can use a column it must not: public.users.id SELECT"),
            ("grant update (display_name) on tree.pages to public;", "revoke update (display_name) on tree.pages from public;",
             "it-panel.sql", "ppi_it_panel can change a tree column it must not: pages.display_name UPDATE"),
            ("grant delete on tree.pages to public;", "revoke delete on tree.pages from public;",
             "it-panel.sql", "ppi_it_panel must not delete or empty these tree tables: pages"),
        ):
            psql(widen, user="logto")
            try:
                res = psql(sql_file(sql), user="logto", check=False)
                self.assertNotEqual(res.returncode, 0, message)
                self.assertIn(message, res.stderr)
            finally:
                psql(undo, user="logto")
        # Extra rights on the tree tables themselves are taken back by a rerun.
        psql("grant insert (title) on tree.links to ppi_tree; grant delete on tree.pages to public;", user="logto")
        psql(sql_file("tree.sql"), user="logto")
        self.assertEqual(query("select has_column_privilege('ppi_tree', 'tree.links', 'title', 'insert')::text"
                               " || has_table_privilege('ppi_tree', 'tree.pages', 'delete')::text"), "falsefalse")
        for name in ("tree.sql", "it-panel.sql", "backup-role.sql"):
            psql(sql_file(name), user="logto")

        # Leaves no log rows for the tests after it; the organisation page
        # stays for the backup test (91).
        query("delete from users where id in ('fake-tr-b', 'fake-tr-c'); delete from ppi.it_changes;", user="logto")
        self.assertEqual(query("select count(*) from tree.pages where name like 'fake-tr-%'"), "1")

    def test_48_blast_sql_backup_and_retention(self) -> None:
        """sql/blast.sql (apps/blast, privacy notice v1.9), then backup-role.sql
        again, in the documented order; the daily clean-up deletes Blast Mail
        addresses and unsent drafts after 30 days and blasts after 1 year.
        The role's own rights are tested with the app (apps/blast/tests/e2e)."""
        self.assertEqual(query("select to_regclass('blast.blasts') is null"), "t")
        for i in range(2):  # safe to run again
            res = psql(sql_file("blast.sql"), user="logto")
            self.assertIn("Done: the blast tables are ready", res.stdout)
            if i == 0:
                self.assertIn("Now run backup-role.sql again", res.stderr)
                # Test 40 already ran the new purge-role.sql.
                self.assertNotIn("Now run purge-role.sql again", res.stderr)
            else:
                self.assertIn("Role ppi_blast exists; keeping its password.", res.stderr)
        res = psql(sql_file("backup-role.sql"), user="logto")
        self.assertIn("the ppi, shortlink, tree, blast, artikel and jastip schemas", res.stdout)
        res = psql(sql_file("blast.sql"), user="logto")
        for step in ("backup-role.sql", "purge-role.sql"):
            self.assertNotIn(f"Now run {step} again", res.stderr)
        self.assertEqual(
            query(
                "select rolcanlogin::text || rolsuper::text || rolinherit::text || rolcreaterole::text"
                " || rolcreatedb::text || rolreplication::text || rolbypassrls::text || rolconnlimit"
                " from pg_roles where rolname = 'ppi_blast'"
            ),
            "truefalsefalsefalsefalsefalsefalse3",
        )
        # The backup reads every blast table, the stop list too, and changes nothing.
        self.assertEqual(
            query("select bool_and(has_table_privilege('ppi_sso_backup', format('blast.%I', tablename), 'select'))::text"
                  " || bool_or(has_table_privilege('ppi_sso_backup', format('blast.%I', tablename), 'insert, update, delete'))::text"
                  " from pg_tables where schemaname = 'blast'"),
            "truefalse",
        )
        # The clean-up cannot read the blast tables either; it only runs the function.
        self.assertEqual(query("select has_table_privilege('logto_purge', 'blast.recipients', 'select')::text"), "false")

        query(
            """
            insert into blast.blasts (status, subject, template, content, created_at, updated_at, started_at, last_sent_at,
                                      total_count, sent_count, waiting_count, sender_name) values
              ('draft', 'fake-bl old draft', 'plain', '[]', now() - interval '40 days', now() - interval '31 days', null, null, 2, 0, 2, null),
              ('draft', 'fake-bl new draft', 'plain', '[]', now() - interval '40 days', now() - interval '29 days', null, null, 2, 0, 2, null),
              ('confirmed', 'fake-bl sent 31 days ago', 'plain', '[]', now() - interval '60 days', now() - interval '60 days',
               now() - interval '40 days', now() - interval '31 days', 2, 1, 1, 'Fake Sender'),
              ('confirmed', 'fake-bl sent 29 days ago', 'plain', '[]', now() - interval '60 days', now() - interval '60 days',
               now() - interval '40 days', now() - interval '29 days', 2, 2, 0, 'Fake Sender'),
              ('confirmed', 'fake-bl started 31 days ago, nothing sent', 'plain', '[]', now() - interval '60 days', now() - interval '60 days',
               now() - interval '31 days', null, 2, 0, 2, 'Fake Sender'),
              ('confirmed', 'fake-bl a year old', 'plain', '[]', now() - interval '400 days', now() - interval '400 days',
               now() - interval '366 days', now() - interval '366 days', 2, 2, 0, 'Fake Sender');
            insert into blast.recipients (blast_id, address, fp, status)
              select b.id, v.a, decode(repeat('ab', 32), 'hex'), 'waiting'
                from blast.blasts b cross join (values ('one@example.com'), ('two@example.com')) v(a)
               where b.subject like 'fake-bl %';
            insert into blast.daily_usage values (current_date - 31, 5), (current_date - 30, 6), (current_date, 7);
            insert into blast.stop_list (fp, added_at) values (decode(repeat('cd', 32), 'hex'), now() - interval '2 years');
            """,
            user="logto",
        )
        # 2 blasts, 4 addresses, 1 daily count.
        self.assertEqual(query("select other_deleted from ppi.purge_expired()", user="logto_purge"), "7")
        self.assertEqual(
            query("select string_agg(subject || ' ' || (addresses_deleted_at is not null) || ' ' || (finished_at is not null)"
                  " || ' ' || sent_count || '/' || total_count || ' ' || (select count(*) from blast.recipients r where r.blast_id = b.id), ','"
                  " order by id) from blast.blasts b where subject like 'fake-bl %'"),
            "fake-bl new draft false false 0/2 2,"
            "fake-bl sent 31 days ago true true 1/2 0,"
            "fake-bl sent 29 days ago false false 2/2 2,"
            "fake-bl started 31 days ago, nothing sent true true 0/2 0",
        )
        # The totals stay after the addresses are gone, even if counted again.
        query("select blast.recount(id) from blast.blasts where subject = 'fake-bl sent 31 days ago'", user="logto")
        self.assertEqual(query("select sent_count || '/' || total_count from blast.blasts where subject = 'fake-bl sent 31 days ago'"), "1/2")
        self.assertEqual(query("select string_agg(used::text, ',' order by day) from blast.daily_usage"), "6,7")
        # The stop list is kept (fingerprints only).
        self.assertEqual(query("select count(*) from blast.stop_list"), "1")
        self.assertEqual(query("select other_deleted from ppi.purge_expired()", user="logto_purge"), "0")

        query("delete from blast.blasts; delete from blast.daily_usage; delete from blast.stop_list;", user="logto")

    def test_49_artikel_sql_backup_and_retention(self) -> None:
        """sql/artikel.sql (apps/artikel, privacy notice v1.10), then
        backup-role.sql again, in the documented order; the daily clean-up
        deletes drafts after 12 months, rejected articles after 90 days,
        replaced versions after 90 days and unused photos after 7 days, and a
        deleted account takes its unpublished articles with it. The app's own
        flow is tested in apps/artikel/tests/db."""
        self.assertEqual(query("select to_regclass('artikel.articles') is null"), "t")
        for i in range(2):  # safe to run again
            res = psql(sql_file("artikel.sql"), user="logto")
            self.assertIn("Done: the artikel tables are ready", res.stdout)
            if i == 0:
                self.assertIn("Now run backup-role.sql again", res.stderr)
                # Test 40 already ran the new purge-role.sql.
                self.assertNotIn("Now run purge-role.sql again", res.stderr)
            else:
                self.assertIn("Role ppi_artikel exists; keeping its password.", res.stderr)
        res = psql(sql_file("backup-role.sql"), user="logto")
        self.assertIn("the ppi, shortlink, tree, blast, artikel and jastip schemas", res.stdout)
        res = psql(sql_file("artikel.sql"), user="logto")
        for step in ("backup-role.sql", "purge-role.sql"):
            self.assertNotIn(f"Now run {step} again", res.stderr)
        self.assertEqual(
            query(
                "select rolcanlogin::text || rolsuper::text || rolinherit::text || rolcreaterole::text"
                " || rolcreatedb::text || rolreplication::text || rolbypassrls::text || rolconnlimit"
                " from pg_roles where rolname = 'ppi_artikel'"
            ),
            "truefalsefalsefalsefalsefalsefalse3",
        )
        # The backup reads every artikel table and the feed, and changes nothing.
        self.assertEqual(
            query("select bool_and(has_table_privilege('ppi_sso_backup', format('artikel.%I', tablename), 'select'))::text"
                  " || bool_or(has_table_privilege('ppi_sso_backup', format('artikel.%I', tablename), 'insert, update, delete'))::text"
                  " from pg_tables where schemaname = 'artikel'"),
            "truefalse",
        )
        # Neither the clean-up nor the app's role can read the feed or the trash.
        self.assertEqual(
            query("select has_table_privilege('logto_purge', 'artikel.articles', 'select')::text"
                  " || has_table_privilege('ppi_artikel', 'artikel.feed', 'select')::text"
                  " || has_table_privilege('ppi_artikel', 'artikel.image_trash', 'select')::text"),
            "falsefalsefalse",
        )

        query(
            """
            insert into users (tenant_id, id, primary_email) values
              ('default', 'fake-ar-1', 'fake-ar-1@example.com'), ('default', 'fake-ar-2', 'fake-ar-2@example.com');
            do $$
            declare
              d jsonb := '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Isi artikel contoh."}]}]}';
              s text := 'Ringkasan artikel contoh yang cukup panjang.';
              a bigint;
              r integer;
            begin
              a := artikel.create_article('fake-ar-1', 'id');
              perform artikel.save_article('fake-ar-1', a, 1, 'fake-ar old draft', s, 'opini', 'id', null, d);
              update artikel.articles set updated_at = now() - interval '13 months' where id = a;

              a := artikel.create_article('fake-ar-1', 'id');
              perform artikel.save_article('fake-ar-1', a, 1, 'fake-ar draft 11 months', s, 'opini', 'id', null, d);
              update artikel.articles set updated_at = now() - interval '11 months' where id = a;

              a := artikel.create_article('fake-ar-1', 'id');
              r := artikel.save_article('fake-ar-1', a, 1, 'fake-ar rejected 91 days ago', s, 'opini', 'id', null, d);
              perform artikel.submit('fake-ar-1', a, r, 'anon', false, true, true, true);
              update artikel.articles set state = 'rejected', decided_at = now() - interval '91 days' where id = a;

              a := artikel.create_article('fake-ar-1', 'id');
              r := artikel.save_article('fake-ar-1', a, 1, 'fake-ar sent twice', s, 'opini', 'id', null, d);
              perform artikel.submit('fake-ar-1', a, r, 'anon', false, true, true, true);
              perform artikel.withdraw('fake-ar-1', a);
              select rev into r from artikel.articles where id = a;
              perform artikel.submit('fake-ar-1', a, r, 'anon', false, true, true, true);
              update artikel.versions set replaced_at = now() - interval '91 days' where article_id = a and replaced_at is not null;

              a := artikel.create_article('fake-ar-1', 'id');
              perform artikel.save_article('fake-ar-1', a, 1, 'fake-ar unused photo', s, 'opini', 'id', null, d);
              perform artikel.add_image('fake-ar-1', a, repeat('ab', 16), 'image/jpeg', 1000, 800, 600);
              update artikel.images set unused_since = now() - interval '8 days' where article_id = a;

              a := artikel.create_article('fake-ar-2', 'id');
              perform artikel.add_image('fake-ar-2', a, repeat('cd', 16), 'image/png', 1000, 800, 600);
            end $$;
            """,
            user="logto",
        )
        # A deleted account takes its unpublished article and photo at once;
        # the photo file waits in the trash for the app to delete it.
        query("delete from users where id = 'fake-ar-2'", user="logto")
        self.assertEqual(query("select count(*) from artikel.articles where author_id is null"), "0")
        self.assertEqual(query("select string_agg(id, ',') from artikel.image_trash"), "cd" * 16)
        # 1 old draft, 1 rejected article, 1 replaced version, 1 photo.
        self.assertEqual(query("select other_deleted from ppi.purge_expired()", user="logto_purge"), "4")
        self.assertEqual(
            query("select string_agg(a.title || ' ' || a.state || ' ' || (select count(*) from artikel.versions v where v.article_id = a.id), ','"
                  " order by a.id) from artikel.articles a"),
            "fake-ar draft 11 months draft 0,fake-ar sent twice submitted 1,fake-ar unused photo draft 0",
        )
        self.assertEqual(query("select string_agg(id, ',' order by id) from artikel.image_trash"), ",".join(["ab" * 16, "cd" * 16]))
        self.assertEqual(query("select other_deleted from ppi.purge_expired()", user="logto_purge"), "0")

        query("delete from artikel.articles; delete from artikel.image_trash; delete from users where id = 'fake-ar-1';", user="logto")

    def test_49b_jastip_sql_backup_and_retention(self) -> None:
        """sql/jastip.sql (apps/jastip, privacy notice v1.11), then
        backup-role.sql again, in the documented order; the daily clean-up
        deletes unsent drafts after their receive date, the contact and the
        name 30 days after handover, and the details, fee and logs 6 months
        after handover, and a deleted account takes all its posts with it.
        The app's own flow is tested in apps/jastip/tests/db."""
        self.assertEqual(query("select to_regclass('jastip.posts') is null"), "t")
        for i in range(2):  # safe to run again
            res = psql(sql_file("jastip.sql"), user="logto")
            self.assertIn("Done: the jastip tables are ready", res.stdout)
            if i == 0:
                self.assertIn("Now run backup-role.sql again", res.stderr)
                # Test 40 already ran the new purge-role.sql.
                self.assertNotIn("Now run purge-role.sql again", res.stderr)
            else:
                self.assertIn("Role ppi_jastip exists; keeping its password.", res.stderr)
        res = psql(sql_file("backup-role.sql"), user="logto")
        self.assertIn("the ppi, shortlink, tree, blast, artikel and jastip schemas", res.stdout)
        res = psql(sql_file("jastip.sql"), user="logto")
        for step in ("backup-role.sql", "purge-role.sql"):
            self.assertNotIn(f"Now run {step} again", res.stderr)
        self.assertEqual(
            query(
                "select rolcanlogin::text || rolsuper::text || rolinherit::text || rolcreaterole::text"
                " || rolcreatedb::text || rolreplication::text || rolbypassrls::text || rolconnlimit"
                " from pg_roles where rolname = 'ppi_jastip'"
            ),
            "truefalsefalsefalsefalsefalsefalse3",
        )
        # The backup reads every jastip table, and changes nothing.
        self.assertEqual(
            query("select bool_and(has_table_privilege('ppi_sso_backup', format('jastip.%I', tablename), 'select'))::text"
                  " || bool_or(has_table_privilege('ppi_sso_backup', format('jastip.%I', tablename), 'insert, update, delete'))::text"
                  " from pg_tables where schemaname = 'jastip'"),
            "truefalse",
        )
        # Neither the clean-up nor the app's role reads a table directly.
        self.assertEqual(
            query("select has_table_privilege('logto_purge', 'jastip.posts', 'select')::text"
                  " || has_table_privilege('ppi_jastip', 'jastip.posts', 'select')::text"
                  " || has_table_privilege('ppi_jastip', 'jastip.contacts', 'select')::text"),
            "falsefalsefalse",
        )

        # Fake posts written straight into the tables (as their owner), with
        # dates relative to today in Ireland.
        query(
            """
            insert into users (tenant_id, id, primary_email) values
              ('default', 'fake-js-1', 'fake-js-1@example.com'), ('default', 'fake-js-2', 'fake-js-2@example.com');
            do $$
            declare
              t date := jastip.today();
              p bigint;
            begin
              -- An unsent draft whose receive date passed: deleted.
              insert into jastip.posts (author_id, receive_by, handover, details)
                values ('fake-js-1', t - 1, t + 1, 'fake-js old draft');
              -- A draft due today: kept.
              insert into jastip.posts (author_id, receive_by, handover, details)
                values ('fake-js-1', t, t, 'fake-js draft today');
              -- Handed over 31 days ago: the contact and the name go.
              insert into jastip.posts (author_id, state, from_city, from_name, from_country, to_city, to_name, to_country,
                  receive_by, handover, fee_amount, fee_currency, fee_unit, max_kg, left_kg, details, author_name,
                  customs_ack_at, contact_consent_at, notice_version, submitted_at, decided_at)
                values ('fake-js-1', 'approved', 2964574, 'Dublin', 'IE', 1642911, 'Jakarta', 'ID',
                  t - 40, t - 31, 10, 'EUR', 'kg', 5, 5, 'fake-js 31 days', 'Fake Poster',
                  now(), now(), '1.11', now(), now())
                returning id into p;
              insert into jastip.contacts (post_id, whatsapp) values (p, '+353870000001');
              insert into jastip.decisions (post_id, decision, decided_by) values (p, 'approved', 'fake-js-2');
              -- Handed over 7 months ago: also the details, fee and logs.
              insert into jastip.posts (author_id, state, from_city, from_name, from_country, to_city, to_name, to_country,
                  receive_by, handover, fee_amount, fee_currency, fee_unit, max_kg, left_kg, details, author_name,
                  customs_ack_at, contact_consent_at, notice_version, submitted_at, decided_at)
                values ('fake-js-1', 'approved', 1642911, 'Jakarta', 'ID', 2964574, 'Dublin', 'IE',
                  (t - interval '7 months')::date, (t - interval '7 months')::date, 150000, 'IDR', 'total', 10, 0,
                  'fake-js 7 months', 'Fake Poster', now(), now(), '1.11', now(), now())
                returning id into p;
              insert into jastip.contacts (post_id, email) values (p, 'fake-js-1@example.com');
              insert into jastip.decisions (post_id, decision) values (p, 'submitted');
              insert into jastip.changes (post_id, field, old_value, new_value) values (p, 'max_kg', '12', '10');
              insert into jastip.reports (post_id, reporter_id, reason) values (p, 'fake-js-2', 'wrong');
              insert into jastip.contact_counts (account_id, day, n) values ('fake-js-2', t - 1, 3), ('fake-js-2', t, 1);
            end $$;
            """,
            user="logto",
        )
        # 1 draft, 1 old count, 2 contacts + 2 names, then 1 change, 1
        # decision, 1 report and 1 trimmed post.
        self.assertEqual(query("select other_deleted from ppi.purge_expired()", user="logto_purge"), "10")
        self.assertEqual(
            query("select string_agg(concat_ws(' ', p.details, p.state, p.author_name is not null, p.fee_amount is not null,"
                  " p.trimmed_at is not null, (select count(*) from jastip.contacts c where c.post_id = p.id),"
                  " (select count(*) from jastip.decisions d where d.post_id = p.id)), ',' order by p.id) from jastip.posts p"),
            "fake-js draft today draft f f f 0 0,fake-js 31 days approved f t f 0 1,approved f f t 0 0",
        )
        self.assertEqual(query("select count(*)::text || (select count(*) from jastip.changes) from jastip.reports"), "00")
        self.assertEqual(query("select string_agg(n::text, ',') from jastip.contact_counts"), "1")
        self.assertEqual(query("select other_deleted from ppi.purge_expired()", user="logto_purge"), "0")
        # A deleted account takes all its posts at once, and its counts.
        query("delete from users where id in ('fake-js-1', 'fake-js-2')", user="logto")
        self.assertEqual(query("select (select count(*) from jastip.posts)::text || (select count(*) from jastip.contact_counts)"), "00")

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

    def test_53_deep_huge_and_malformed_bodies_refused(self) -> None:
        """SEC-15 exception for CVE-2026-143945: run.js refuses JSON that is
        too deep or too large before Logto's Node parses it (runtime/run.js,
        "Request guard"). Generic answers, no body in the logs."""
        marker = "marker" + secrets.token_hex(4)
        deep = ("[" * 33 + "]" * 33).encode()
        cases = [
            (CORE_PORT, CORE_HOST, "PUT", "/api/experience", "application/json", f'{{"{marker}":'.encode() + deep + b"}", 400),
            (CORE_PORT, CORE_HOST, "PUT", "/api/experience", "application/json", b"[" * 100000, 400),
            (CORE_PORT, CORE_HOST, "PUT", "/api/experience", "application/json", f'{{"interactionEvent":"{marker}'.encode(), 400),
            (CORE_PORT, CORE_HOST, "PUT", "/api/experience", "application/json", b'"' + b"a" * (600 * 1024) + b'"', 413),
            (CORE_PORT, CORE_HOST, "POST", "/oidc/token", "application/x-www-form-urlencoded",
             b"grant_type=authorization_code&claims=" + urllib.parse.quote(deep).encode(), 400),
            (ADMIN_PORT, ADMIN_HOST, "PATCH", "/api/sign-in-exp", "application/json", deep, 400),
        ]
        for port, host, method, path, ctype, body, expected in cases:
            status, headers, raw = request(port, path, host, method=method, headers={"Content-Type": ctype}, body=body)
            self.assertEqual(status, expected, f"{method} {path} ({len(body)} bytes)")
            self.assertEqual(raw, b"Bad request\n" if expected == 400 else b"Payload too large\n")
            self.assertEqual(headers.get("content-type"), "text/plain; charset=utf-8")
        status, _, _ = request(CORE_PORT, "/oidc/auth?client_id=x&claims=" + urllib.parse.quote(deep.decode()), CORE_HOST)
        self.assertEqual(status, 400, "deep claims in the query")
        # A well-formed body still reaches Logto (its own error, as JSON).
        status, headers, _ = request(CORE_PORT, "/api/experience", CORE_HOST, method="PUT",
                                     headers={"Content-Type": "application/json"}, body=b'{"interactionEvent":"SignIn"}')
        self.assertNotEqual(status, 413)
        self.assertIn("json", headers.get("content-type", ""))
        time.sleep(1)
        for name in (CORE, ADMIN):
            text = logs(name)
            self.assertIn("ppi-run: request refused (deep)", text, name)
            self.assertNotIn(marker, text, name)
        self.assertIn("ppi-run: request refused (malformed)", logs(CORE))
        self.assertIn("ppi-run: request refused (large)", logs(CORE))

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

    # ------------------------------------------- settings as code (config/) --
    def sync_ok(self, *args: str, file: str = "/tests/logto-e2e.yaml") -> str:
        res = sync_cli(*args, "--file", file)
        self.assertEqual(res.returncode, 0, res.stdout[-2000:] + res.stderr[-2000:])
        return res.stdout

    def test_70_config_repo_file_is_valid(self) -> None:
        res = sync_cli("--validate")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("valid", res.stdout)

    def test_71_config_app_bootstrap(self) -> None:
        # The machine-to-machine app IT makes once in the console, made here with SQL.
        assert re.fullmatch(r"[0-9a-f]{32}", S.config_secret) and re.fullmatch(r"[a-z0-9]+", S.config_app_id)
        # Values go in through stdin, not the command line (hex only, checked above).
        psql(
            "insert into applications (tenant_id, id, name, secret, description, type, oidc_client_metadata, custom_client_metadata)\n"
            f"  values ('default', '{S.config_app_id}', 'ppi-config-ci', '{S.config_secret}', 'e2e', 'MachineToMachine',\n"
            "          '{\"redirectUris\":[],\"postLogoutRedirectUris\":[]}', '{}');\n"
            "insert into applications_roles (tenant_id, id, application_id, role_id)\n"
            f"  select 'default', 'e2elink{S.config_app_id[:8]}', '{S.config_app_id}', id from roles\n"
            "  where tenant_id = 'default' and name = 'Logto Management API access' and type = 'MachineToMachine';\n"
        )
        self.assertEqual(query(f"select count(*) from applications_roles where application_id = '{S.config_app_id}'"), "1")

    def test_72_config_apply_creates_everything(self) -> None:
        out = self.sync_ok("--apply")
        self.assertRegex(out, r"Applied \d+ change\(s\)\.")
        self.assertIn('+ application "E2E dashboard" (SPA)', out)
        self.assertEqual(query("select type from applications where tenant_id = 'default' and name = 'E2E dashboard'"), "SPA")
        self.assertEqual(
            json.loads(query("select oidc_client_metadata->'redirectUris' from applications where tenant_id = 'default' and name = 'E2E dashboard'")),
            ["https://dash.sso.test/callback"],
        )
        self.assertEqual(
            query("select custom_client_metadata->>'alwaysIssueRefreshToken' from applications where tenant_id = 'default' and name = 'E2E dashboard'"),
            "true",
        )
        self.assertEqual(query("select type from applications where tenant_id = 'default' and name = 'E2E server app'"), "Traditional")
        self.assertEqual(
            query("select string_agg(s.name, ',' order by s.name) from scopes s join resources r on r.id = s.resource_id where r.tenant_id = 'default' and r.indicator = 'https://apps.sso.test/api'"),
            "app:one,app:two",
        )
        self.assertEqual(query("select type || ' ' || is_default from roles where tenant_id = 'default' and name = 'e2e-student'"), "User false")
        self.assertEqual(
            query("select string_agg(s.name, ',') from roles_scopes rs join roles r on r.id = rs.role_id join scopes s on s.id = rs.scope_id where r.tenant_id = 'default' and r.name = 'e2e-student'"),
            "app:one",
        )
        self.assertEqual(query("select color->>'primaryColor' from sign_in_experiences where tenant_id = 'default'"), "#0A5C36")
        self.assertEqual(query("select terms_of_use_url from sign_in_experiences where tenant_id = 'default'"), "https://sso.test/ppi/terms")
        sie = get_json(CORE_PORT, "/api/.well-known/sign-in-exp", CORE_HOST)
        self.assertEqual(sie["signInMode"], "SignIn", "sign-in stays locked")
        self.assertEqual(sie["privacyPolicyUrl"], PRIVACY_URL, "settings not in the file stay")
        self.assertIn("customCss", out)
        self.assertEqual(sie["branding"]["logoUrl"], "https://sso.test/ppi/brand/ppi-8bit-sky-blue.svg")
        self.assertEqual(sie["branding"]["favicon"], "https://sso.test/ppi/brand/ppi-8bit-sky-blue.svg")
        self.assertEqual(sie["customCss"], ".logto_signature::after { content: \"E2E\"; }")
        self.assertIn("~ account API: turn on; fields customData Edit, email Edit, name Edit", out)
        fields = json.loads(query("select fields::text from account_centers where tenant_id = 'default' and id = 'default'"))
        self.assertEqual(fields.pop("customData"), "Edit")
        self.assertEqual(fields.pop("email"), "Edit", "members may change their own sign-in email (part D)")
        self.assertEqual(fields.pop("name"), "Edit", "members may change their own name (MEM-02)")
        self.assertTrue(fields and all(v == "Off" for v in fields.values()), fields)
        self.assertEqual(query("select enabled from account_centers where tenant_id = 'default' and id = 'default'"), "t")
        self.assertEqual(query("select enabled from account_centers where tenant_id = 'admin'"), "t", "the console's own account center is untouched")
        # Sign-in page texts: both languages added whole, texts never printed.
        self.assertIn("+ sign-in page texts en: description.enter_passcode, step_up.verify_your_identity, step_up.enter_verification_code_description", out)
        self.assertIn("+ sign-in page texts id-ID: description.enter_passcode, step_up.verify_your_identity, step_up.enter_verification_code_description", out)
        self.assertNotIn("Kode E2E", out)
        self.assertNotIn("E2E verify", out)
        # Webhook: made by name, off (never delivered here); Logto made its key.
        self.assertIn('+ webhook "E2E hook" (User.Data.Updated to https://it.sso.test/hooks/logto, off)', out)
        self.assertEqual(
            query("select events::text || ' ' || (config->>'url') || ' ' || enabled || ' ' || (length(signing_key) > 20) from hooks where tenant_id = 'default' and name = 'E2E hook'"),
            '["User.Data.Updated"] https://it.sso.test/hooks/logto false true',
        )
        for lng, tag, text, title in (
            ("id-ID", "id-ID", "Kode E2E dikirim ke {{address}} {{target}}.", "Verifikasi E2E"),
            ("id", "id-ID", "Kode E2E dikirim ke {{address}} {{target}}.", "Verifikasi E2E"),  # a browser that says only "id"
            ("en", "en", "E2E code sent to {{address}} {{target}}.", "E2E verify"),
        ):
            status, headers, body = request(CORE_PORT, f"/api/.well-known/phrases?lng={lng}", CORE_HOST)
            self.assertEqual(status, 200, lng)
            self.assertEqual(headers.get("content-language"), tag, lng)
            phrases = json.loads(body)["translation"]
            self.assertEqual(phrases["description"]["enter_passcode"], text, lng)
            # The IT panel's step-up code screen (Logto 1.47 group step_up).
            self.assertEqual(phrases["step_up"]["verify_your_identity"], title, lng)
            self.assertEqual(phrases["step_up"]["enter_verification_code_description"],
                             text.replace("{{address}} {{target}}", "{{identifier}}"), lng)
            self.assertEqual(phrases["step_up"]["password"], "Password", lng)
            # every other text stays Logto's English
            self.assertEqual(phrases["action"]["enter_passcode"], "Enter verification code", lng)
        # The code emails (config/email-templates.mjs): three templates under
        # the sign-in page's fallback language (Logto's own "en" here), exactly
        # as rendered from the file; their texts are never printed.
        self.assertEqual(get_json(CORE_PORT, "/api/.well-known/sign-in-exp", CORE_HOST)["languageInfo"]["fallbackLanguage"], "en")
        for kind in ("SignIn", "Register", "Generic"):
            self.assertIn(f"+ code email {kind} (en)", out)
        self.assertNotIn("Kode OTP", out)
        stored = management(management_token(), "GET", "/api/email-templates")
        self.assertEqual(
            {(t["languageTag"], t["templateType"]): t["details"] for t in stored},
            {("en", kind): details for kind, details in code_emails(HERE / "logto-e2e.yaml").items()},
        )

    def test_73_config_second_run_changes_nothing(self) -> None:
        self.assertIn("No changes: Logto matches logto.yaml.", self.sync_ok("--apply"))
        self.assertIn("No changes: Logto matches logto.yaml.", self.sync_ok("--check"))
        self.assertEqual(query("select count(*) from applications where tenant_id = 'default' and name like 'E2E %'"), "2")

    def test_74_config_bad_file_changes_nothing(self) -> None:
        bad = (HERE / "logto-e2e.yaml").read_text().replace("type: SPA", "type: MachineToMachine")
        snapshot = config_snapshot()
        with extra_file("bad.yaml", bad) as mount:
            res = sync_cli("--apply", "--file", "/extra/bad.yaml", mount=mount)
        self.assertEqual(res.returncode, 2, res.stdout + res.stderr)
        self.assertIn("type: must be one of SPA, Traditional, Native", res.stderr)
        self.assertEqual(config_snapshot(), snapshot)

    def test_75_config_wrong_secret_fails_quietly(self) -> None:
        wrong = secrets.token_hex(16)
        res = sync_cli("--check", "--file", "/tests/logto-e2e.yaml", secret=wrong)
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        self.assertIn("refused the config app's sign-in: 401", res.stderr)
        self.assertNotIn(wrong, res.stdout + res.stderr)

    def test_76_config_check_with_the_real_file(self) -> None:
        snapshot = config_snapshot()
        out = self.sync_ok("--check", file="/cfg/logto.yaml")
        self.assertIn("Check only: nothing was changed.", out)
        self.assertIn('+ application "PPI Platform" (SPA)', out)
        self.assertIn('+ application "PPI Akun" (SPA)', out)
        self.assertIn('+ application "PPI QR" (SPA)', out)
        self.assertIn('+ application "PPI Shortlink" (SPA)', out)
        self.assertIn('+ application "PPI PDF" (SPA)', out)
        self.assertIn('+ application "PPI Blast" (SPA)', out)
        self.assertIn('+ application "PPI Artikel" (SPA)', out)
        self.assertIn("+ API resource https://artikel.ppiirlandia.com/api", out)
        self.assertIn('+ application "PPI Jastip" (SPA)', out)
        self.assertIn("+ API resource https://jastip.ppiirlandia.com/api", out)
        self.assertIn("Not in logto.yaml, left as they are:", out)
        self.assertIn('application "E2E dashboard"', out)
        self.assertIn('+ role "alumni-network"', out)
        # test_72 turned it on with customData, email and name Edit, as the real file does.
        self.assertNotIn("account API", out)
        # The real file opens sign-up (e2e keeps it closed: no email connector here).
        self.assertRegex(out, r"~ sign-in experience: [^\n]*signInMode[^\n]*signUp")
        self.assertIn("~ sign-in page texts en: description.create_your_account, description.enter_passcode", out)
        self.assertIn("~ sign-in page texts id-ID: description.create_your_account, description.enter_passcode", out)
        self.assertIn("step_up.verify_your_identity, step_up.enter_verification_code_description", out)
        self.assertIn('+ webhook "IT panel sign-up alert" (User.Data.Updated to https://it.ppiirlandia.com/hooks/logto)', out)
        self.assertIn('webhook "E2E hook"', out)
        # The same emails, with the logo from sso.ppiirlandia.com instead of sso.test.
        for kind in ("SignIn", "Register", "Generic"):
            self.assertIn(f"~ code email {kind} (en): content", out)
        self.assertNotIn("Kode OTP", out)
        self.assertNotIn("Example of a university email", out)
        self.assertNotIn("Verifikasi tambahan", out)
        self.assertNotIn("Active students", out)
        self.assertEqual(config_snapshot(), snapshot)

    def test_77_config_remove_only_what_is_named(self) -> None:
        text = (HERE / "logto-e2e.yaml").read_text()
        text = text.replace("  - name: e2e-alumni\n    description: E2E alumni\n", "")
        text = text.replace("      - name: app:two\n        description: Show app two\n", "")
        text += "\nremove:\n  roles: [e2e-alumni]\n  permissions:\n    https://apps.sso.test/api: [app:two]\n"
        with extra_file("remove.yaml", text) as mount:
            res = sync_cli("--apply", "--file", "/extra/remove.yaml", mount=mount)
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn('- role "e2e-alumni"', res.stdout)
            self.assertIn("- permission app:two of https://apps.sso.test/api", res.stdout)
            again = sync_cli("--check", "--file", "/extra/remove.yaml", mount=mount)
        self.assertIn("No changes", again.stdout)
        self.assertEqual(query("select count(*) from roles where tenant_id = 'default' and name = 'e2e-alumni'"), "0")
        self.assertEqual(
            query("select string_agg(s.name, ',') from scopes s join resources r on r.id = s.resource_id where r.indicator = 'https://apps.sso.test/api'"),
            "app:one",
        )
        self.assertEqual(query("select count(*) from roles where tenant_id = 'default' and name = 'e2e-student'"), "1")
        self.assertEqual(query(f"select count(*) from applications where id = '{S.config_app_id}'"), "1", "the config app stays")

    def test_78_config_secret_never_printed(self) -> None:
        self.assertTrue(S.sync_output, "the config tests ran")
        self.assertNotIn(S.config_secret, S.sync_output)
        key = query("select signing_key from hooks where tenant_id = 'default' and name = 'E2E hook'")
        self.assertTrue(len(key) > 20)
        self.assertNotIn(key, S.sync_output, "the webhook signing key is never printed")
        self.assertNotRegex(S.sync_output, r"eyJ[A-Za-z0-9_-]{10,}\.", "no access token")

    # ------------------------------------------ KPU import tool (tools/import) --
    # ------------------------------------------- the sign-in page in Chrome --
    def test_79_sign_in_pages_render(self) -> None:
        """The real logto.yaml branding, colours, CSS and register hint in a
        real Logto 1.47, measured in headless Chrome (render_check.mjs) at the
        guideline's 360, 768 and 1280 px, in the light and the dark theme,
        against Logto's own look: the official logo comes from our own host,
        96 px high in its own shape, centred and unaltered; the fonts come from
        /ppi/fonts; the page background and the main button have the
        guideline's colours; the form keeps its width and place sideways and
        nothing overlaps it; the hint shows under the register title in both
        languages and never on the sign-in page. The error page
        (/unknown-session) shows the official logo in place of Logto's
        drawing, in the guideline's colours and fonts. For this test only, sign-up
        and sign-in are by email code as in production, with an SMTP connector
        that points nowhere (no form is filled in, no email is sent).
        Everything is put back afterwards. Screenshots go to $SSO_SCREENSHOTS
        (the CI run keeps them, docs/branding.md)."""
        found = subprocess.run(["node", str(RENDER_TOOL), "--chrome"], capture_output=True, text=True, timeout=60)
        if found.returncode == 3 and os.environ.get("CI") != "true":
            self.skipTest("no Chrome on this computer (CI has one)")
        self.assertEqual(found.returncode, 0, found.stderr)

        real = real_sign_in_texts()
        # The same files as https://sso.ppiirlandia.com/ppi/brand/..., from run.js on the test host.
        branding = {k: v.replace("https://sso.ppiirlandia.com", ENDPOINT) for k, v in real["branding"].items()}
        svg = (APP_DIR.parent.parent / "assets" / "brand" / "ppi-logo-main.svg").read_text()
        _, _, vb_width, vb_height = map(float, re.search(r'viewBox="([^"]+)"', svg).group(1).split())
        token = management_token()
        before_sie = management(token, "GET", "/api/sign-in-exp")
        before_phrases = management(token, "GET", "/api/custom-phrases")
        connector = management(token, "POST", "/api/connectors", {"connectorId": "simple-mail-transfer-protocol", "config": SMTP_NOWHERE})
        shots = Path(os.environ.get("SSO_SCREENSHOTS") or tempfile.mkdtemp(prefix="sso-screenshots-"))
        try:
            management(token, "PATCH", "/api/sign-in-exp", {
                "signInMode": "SignInAndRegister",
                "signUp": {"identifiers": ["email"], "password": False, "verify": True},
                "signIn": {"methods": [{"identifier": "email", "password": False, "verificationCode": True, "isPasswordPrimary": False}]},
                "branding": {**before_sie["branding"], **branding},
                "customCss": None,
            })
            # Logto's own look, light only: the base for the layout checks.
            base = render_pages(shots / "logto-default", [p for p in RENDER_PAGES if p["theme"] == "light"])
            management(token, "PATCH", "/api/sign-in-exp", {"customCss": real["customCss"], "color": real["color"]})
            for tag, translation in real["customPhrases"].items():
                management(token, "PUT", f"/api/custom-phrases/{urllib.parse.quote(tag)}", translation)
            self.assertEqual(get_json(CORE_PORT, "/api/.well-known/sign-in-exp", CORE_HOST)["customCss"], real["customCss"])
            ours = render_pages(shots, RENDER_PAGES + ERROR_PAGES)
        finally:
            management(token, "PATCH", "/api/sign-in-exp", {k: before_sie[k] for k in ("signInMode", "signUp", "signIn", "branding", "color", "customCss")})
            for p in before_phrases:
                management(token, "PUT", f"/api/custom-phrases/{urllib.parse.quote(p['languageTag'])}", p["translation"])
            for tag in set(real["customPhrases"]) - {p["languageTag"] for p in before_phrases}:
                management(token, "DELETE", f"/api/custom-phrases/{urllib.parse.quote(tag)}")
            management(token, "DELETE", f"/api/connectors/{connector['id']}")
        print(f"\n  screenshots: {shots}", file=sys.stderr)

        hints = {"en": "Active students: use your university email. Alumni: use a personal email you still use.", "id-ID": "Mahasiswa aktif: gunakan email kampus. Alumni: gunakan email pribadi yang aktif."}
        register_titles = {"en": "Create your account", "id-ID": "Buat akun"}
        centre = lambda r: r["x"] + r["width"] / 2
        for page in RENDER_PAGES:
            name, o = page["name"], ours[page["name"]]
            b = base[name.replace(f"-{page['theme']}", "-light")]
            colours = THEME_COLOURS[page["theme"]]
            print(f"  {name}: logo {o['logo']['width']:.1f}x{o['logo']['height']:.0f} (Logto's own {b['logo']['width']:.1f}x{b['logo']['height']:.0f}),"
                  f" form at x={o['input']['x']:.0f} w={o['input']['width']:.0f}, {o['input']['y'] - b['input']['y']:+.0f}px down,"
                  f" body {o['bodyBackground']}, button {o['button']['background']} / {o['button']['color']}", file=sys.stderr)
            with self.subTest(page=name):
                for m in (o, b):
                    self.assertEqual(m["path"], page["path"])
                    self.assertEqual(m["platform"], page["device"])
                    self.assertEqual(m["width"], page["width"])
                    self.assertTrue(m["logoLoaded"], "the logo loads from our own host (CSP img-src 'self')")
                # The official logo, unaltered: its own shape, 96 px high, no rounding or pixel look.
                self.assertAlmostEqual(b["logo"]["height"], 40, delta=0.5, msg="Logto's own logo height, as the CSS assumes")
                self.assertAlmostEqual(o["logo"]["height"], 96, delta=0.5)
                # Its natural shape is the file's viewBox (the SVG has no width
                # or height of its own, so Chrome's naturalWidth is no measure).
                self.assertAlmostEqual(o["logo"]["width"] / o["logo"]["height"], vb_width / vb_height, delta=0.01, msg="the logo keeps its shape")
                self.assertEqual(o["logoRadius"], "0px")
                self.assertEqual(o["logoRendering"], "auto")
                self.assertAlmostEqual(centre(o["logo"]), centre(o["input"]), delta=1, msg="the logo is centred over the form")
                # Theme, colours and fonts (context/design-guideline.md 3.2 and 4).
                self.assertEqual(o["theme"], page["theme"], "Logto follows the device's theme")
                self.assertEqual(o["bodyBackground"], colours["bg"])
                self.assertEqual(o["button"]["background"], colours["primary"])
                self.assertEqual(o["button"]["color"], colours["on_primary"])
                self.assertEqual(o["fontsLoaded"], {"dmSans700": True, "dmSans800": True, "inter400": True, "inter600": True}, "the fonts load from /ppi/fonts")
                for used in ("DM Sans 700", "Inter 400", "Inter 600"):
                    self.assertIn(used, o["usedFonts"], "the title, text and button use the guideline's fonts")
                self.assertEqual(o["inputFont"], "Inter")
                self.assertEqual(o["button"]["font"], "Inter")
                # Layout against Logto's own.
                self.assertAlmostEqual(o["input"]["x"], b["input"]["x"], delta=0.5, msg="the form keeps its place sideways")
                self.assertAlmostEqual(o["input"]["width"], b["input"]["width"], delta=0.5, msg="the form keeps its width")
                self.assertGreaterEqual(o["input"]["y"], o["header"]["bottom"] - 0.5, "nothing overlaps the form")
                self.assertFalse(o["headerOverflows"], "the logo and title fit in their box")
                self.assertFalse(o["headlineClipped"], "the title and hint are never cut")
                grown = (o["logo"]["height"] - b["logo"]["height"]) + (o["headline"]["height"] - b["headline"]["height"])
                self.assertLessEqual(o["input"]["y"] - b["input"]["y"], grown + 1, "the form moves down at most by what the logo and hint add")
                for hint in hints.values():
                    self.assertNotIn(hint, b["bodyText"])
                if page["path"] == "/sign-in":
                    self.assertEqual(o["headlineText"], "Sign in to your account")
                    self.assertAlmostEqual(o["headline"]["height"], b["headline"]["height"], delta=1, msg="the sign-in title takes as many lines as before")
                    for hint in hints.values():
                        self.assertNotIn(hint, o["bodyText"], "no hint on the sign-in page")
                else:
                    self.assertEqual(o["inputName"], b["inputName"])
                    self.assertEqual(o["headlineText"], f"{register_titles[page['language']]}\n{hints[page['language']]}")
                    self.assertGreater(o["headline"]["height"], b["headline"]["height"], "the hint takes its own line")
                    self.assertLess(o["headline"]["bottom"], o["input"]["y"], "the hint is above the email field")

        for page in ERROR_PAGES:
            o, colours = ours[page["name"]], THEME_COLOURS[page["theme"]]
            with self.subTest(page=page["name"]):
                self.assertEqual(o["path"], page["path"])
                self.assertEqual(o["platform"], page["device"])
                self.assertEqual(o["theme"], page["theme"])
                self.assertEqual(o["bodyBackground"], colours["bg"])
                self.assertEqual(o["drawingShown"], 0, "Logto's own drawing is hidden")
                self.assertEqual(o["pictureImage"], f'url("{ENDPOINT}/ppi/brand/ppi-logo-main.svg")')
                self.assertIn(200, o["logoStatus"], "the logo loads from our own host")
                self.assertAlmostEqual(o["picture"]["height"], 96, delta=0.5)
                self.assertAlmostEqual(o["picture"]["width"], 64, delta=0.5)
                self.assertAlmostEqual(centre(o["picture"]), page["width"] / 2, delta=1, msg="the logo is centred")
                self.assertGreater(o["title"]["y"], o["picture"]["bottom"], "nothing overlaps the logo")
                self.assertGreaterEqual(o["message"]["y"], o["title"]["bottom"])
                self.assertLessEqual(o["scrollWidth"], page["width"], "no sideways scrolling")
                self.assertEqual((o["title"]["text"], o["title"]["font"], o["title"]["weight"]), ("404 Not Found", "DM Sans", "800"))
                self.assertEqual((o["message"]["text"], o["message"]["font"]), ("Session not found. Please go back and sign in again.", "Inter"))
                self.assertEqual({o["title"]["color"], o["message"]["color"]}, {colours["text"]})
                self.assertIn("Powered by IT PPI Irlandia", (o["signature"] or ""))

    # ------------------------------------------------- the code emails sent --
    def test_79a_code_emails_sent(self) -> None:
        """Logto 1.47 sends the templates of test_72, not the connector's own:
        a sign-in code (asked for in Indonesian, so it comes from the fallback
        language) and a Generic code (Management API). For this test only, an
        SMTP connector points at a small mail catcher inside the core container
        (127.0.0.1, nothing leaves it), and one made-up account exists. The
        connector's own templates say "E2E {{code}}" in plain text, so an email
        that used them would fail. Everything is removed afterwards."""
        address = "fake-code-" + secrets.token_hex(3) + "@example.com"
        expected = code_emails(HERE / "logto-e2e.yaml")
        token = management_token()
        docker("exec", "-d", CORE, "node", "-e", SMTP_CATCHER)
        for _ in range(50):
            if docker("exec", CORE, "test", "-e", f"{CATCHER_DIR}/ready", check=False).returncode == 0:
                break
            time.sleep(0.2)
        else:
            self.fail("the mail catcher did not start")
        connector = user = None
        try:
            connector = management(token, "POST", "/api/connectors", {
                "connectorId": "simple-mail-transfer-protocol",
                "config": {**SMTP_NOWHERE, "host": "127.0.0.1", "port": CATCHER_PORT,
                           "auth": {"user": "e2e-catcher", "pass": secrets.token_hex(8)}},
            })
            user = management(token, "POST", "/api/users", {"primaryEmail": address})
            # A sign-in code, as the sign-in page asks for it (sign-up is closed
            # here, so Logto sends only to an existing account).
            client_id = query("select id from applications where tenant_id = 'default' and name = 'E2E dashboard'")
            browser = Browser()
            status, headers, _ = browser.call("/oidc/auth?" + urllib.parse.urlencode({
                "client_id": client_id, "redirect_uri": "https://dash.sso.test/callback", "response_type": "code",
                "scope": "openid profile", "state": secrets.token_hex(8), "ui_locales": "id-ID",
                "code_challenge": base64.urlsafe_b64encode(hashlib.sha256(secrets.token_bytes(32)).digest()).rstrip(b"=").decode(),
                "code_challenge_method": "S256",
            }))
            self.assertIn(status, (302, 303), headers)
            status, _, raw = browser.call("/api/experience", "PUT", {"interactionEvent": "SignIn"})
            self.assertEqual(status, 204, raw[:300])
            status, _, raw = browser.call("/api/experience/verification/verification-code", "POST", {
                "identifier": {"type": "email", "value": address}, "interactionEvent": "SignIn",
            })
            self.assertEqual(status, 200, raw[:300])
            sign_in = caught_email(1)
            # A Generic code (adding or changing an email uses the same template).
            management(token, "POST", "/api/verification-codes", {"email": address})
            generic = caught_email(2)
        finally:
            if user:
                management(token, "DELETE", f"/api/users/{user['id']}")
            if connector:
                management(token, "DELETE", f"/api/connectors/{connector['id']}")
            docker("exec", CORE, "sh", "-c", f"kill $(cat {CATCHER_DIR}/pid); rm -rf {CATCHER_DIR}", check=False)

        for kind, mail in (("SignIn", sign_in), ("Generic", generic)):
            with self.subTest(kind=kind):
                details = expected[kind]
                self.assertEqual(mail["To"], address)
                self.assertEqual(mail["From"], "no-reply@sso.test")
                self.assertEqual(mail["Subject"], "Kode OTP PPI Irlandia Anda")
                self.assertFalse(mail.is_multipart(), "HTML only: no plain-text part")
                self.assertEqual(mail.get_content_type(), "text/html")
                # Line ends as the template's; the last line end is the mail's own.
                html = mail.get_content().replace("\r\n", "\n").rstrip("\n")
                template = details["content"].replace("\r\n", "\n").rstrip("\n")
                # One code box in the Indonesian section, one in the English.
                self.assertEqual(template.count("{{code}}"), 2)
                code = query(f"select code from passcodes where tenant_id = 'default' and email = '{address}' and type = '{kind}'")
                self.assertRegex(code, r"^\d{6}$")
                # The stored template, not the connector's, with the code Logto
                # keeps for this account in both places.
                self.assertEqual(html, template.replace("{{code}}", code))
                self.assertIn('src="https://sso.test/ppi/brand/ppi-logo-main-email.png"', html)
                self.assertNotIn("E2E", html)
        self.assertNotEqual(expected["SignIn"]["content"], expected["Generic"]["content"], "each email has its own template")

    def test_80_import_dry_run_changes_nothing(self) -> None:
        # The member roles from logto.yaml, and one account that already exists
        # (its email in other letter case in the file).
        query(
            "insert into roles (tenant_id, id, name, description, type) values"
            " ('default', 'e2erolestudent', 'student', 'E2E student', 'User'),"
            " ('default', 'e2erolealumni', 'alumni', 'E2E alumni', 'User');"
            "insert into users (tenant_id, id, primary_email, name) values"
            " ('default', 'fake-member-3', 'fake-ppi-test-02@ucdconnect.ie', 'Old Fake Name');"
        )
        before = import_snapshot()
        res = import_cli("--file", str(IMPORT_CSV))
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("KPU import (dry run): 3 row(s) in the file", res.stdout)
        self.assertRegex(res.stdout, r"New accounts: +2\n")
        self.assertRegex(res.stdout, r"Existing accounts updated: +1\n")
        self.assertRegex(res.stdout, r"name changed: +1\n")
        self.assertIn("Role given: student 2, alumni 1", res.stdout)
        self.assertIn("Dry run: nothing was changed.", res.stdout)
        self.assertEqual(import_snapshot(), before)

    def test_81_import_apply(self) -> None:
        stopped = import_cli("--file", str(IMPORT_CSV), "--apply", answer="no\n")
        self.assertEqual(stopped.returncode, 1, stopped.stdout + stopped.stderr)
        self.assertIn("Stopped: nothing was changed.", stopped.stdout)
        res = import_cli("--file", str(IMPORT_CSV), "--apply", answer="IMPORT 3\n")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("Logto: 2 account(s) created, 1 updated.", res.stdout)
        self.assertIn("Neon: 3 member row(s) added, 0 updated; 3 campus email(s) added, 0 marked verified.", res.stdout)
        rows = query(
            "select string_agg(u.primary_email || ' ' || coalesce(u.name, '') || ' ' || r.name || ' ' || m.source || ' '"
            " || m.eligible || ' ' || (m.verified_at is not null) || ' ' || e.kind || ' ' || (e.verified_at is not null), '|' order by u.primary_email)"
            " from users u join users_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id"
            " join ppi.members m on m.user_id = u.id join ppi.member_emails e on e.user_id = u.id and e.email = u.primary_email"
            " where u.tenant_id = 'default' and u.primary_email like 'fake-ppi-test-%'"
        )
        self.assertEqual(
            rows.split("|"),
            [
                "fake-ppi-test-01@tcd.ie Fake Member Satu student imported true true campus true",
                "fake-ppi-test-02@ucdconnect.ie Fake Member, Dua student imported true true campus true",
                "fake-ppi-test-03@example.com Fake Member Tiga alumni imported true true campus true",
            ],
        )
        self.assertEqual(query("select id from users where primary_email = 'fake-ppi-test-02@ucdconnect.ie'"), "fake-member-3", "matched, not made twice")

    def test_82_import_again_makes_no_duplicates(self) -> None:
        before = query("select count(*) || ' ' || (select count(*) from users_roles) || ' ' || (select count(*) from ppi.member_emails) from users")
        res = import_cli("--file", str(IMPORT_CSV), "--apply", answer="IMPORT 3\n")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("Logto: 0 account(s) created, 3 updated.", res.stdout)
        self.assertIn("Role given: student 0, alumni 0", res.stdout)
        self.assertIn("Neon: 0 member row(s) added, 3 updated; 0 campus email(s) added, 0 marked verified.", res.stdout)
        self.assertEqual(query("select count(*) || ' ' || (select count(*) from users_roles) || ' ' || (select count(*) from ppi.member_emails) from users"), before)

    def test_83_import_wrong_database_password_fails_quietly(self) -> None:
        wrong = secrets.token_hex(16)
        res = import_cli("--file", str(IMPORT_CSV), db_password=wrong)
        self.assertNotEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("password authentication failed for user (the import role)", res.stdout + res.stderr)
        self.assertNotIn(wrong, res.stdout + res.stderr)

    def test_84_import_prints_no_member_data_or_secrets(self) -> None:
        self.assertTrue(S.import_output, "the import tests ran")
        for value in (S.config_secret, S.member_db_password, "fake-ppi-test", "FAKE-PPI-TEST", "Fake Member", "Trinity", "ucdconnect", "2027-09"):
            self.assertNotIn(value, S.import_output)
        self.assertNotRegex(S.import_output, r"eyJ[A-Za-z0-9_-]{10,}\.", "no access token")

    # -------------------------------------- lifecycle job (tools/lifecycle) --
    def test_85_lifecycle_dry_run_changes_nothing(self) -> None:
        # Made-up accounts: one sign-up older than 3 months that IT never
        # verified, one new member IT gave a role, and one student with a
        # personal email whose graduation month is over.
        old = {
            "consents": {"county": {"given": True, "version": "1.2", "at": "2026-08-01T10:00:00.000Z"}},
            "county": "Galway",
            "display": {"studyLevel": "bachelor", "programmeName": "Rare Fake Studies", "expectedGraduation": "2027-06", "at": "2026-08-01T10:00:00.000Z"},
        }
        new = {
            "noticeRead": {"version": "1.2", "at": "2026-12-20T10:00:00.000Z"},
            "consents": {"phone": {"given": False, "version": "1.2", "at": "2026-12-20T10:00:00.000Z"}},
            "phone": "+353871234567",
            "display": {"university": "Trinity College Dublin", "studyLevel": "master", "programmeName": "Computer Science", "expectedGraduation": "2027-09", "at": "2026-12-20T10:00:00.000Z"},
        }
        graduate = {"display": {"studyLevel": "master", "programmeName": "www.example.com", "expectedGraduation": "2026-09", "at": "2026-10-20T10:00:00.000Z"}}
        psql(
            "insert into users (tenant_id, id, primary_email, custom_data, created_at) values"
            " ('default', 'fake-life-gr', 'fake-ppi-test-52@example.com', :'graduate'::jsonb, now() - interval '2 days'),"
            " ('default', 'fake-life-old', 'fake-ppi-test-50@example.com', :'old'::jsonb, now() - interval '4 months'),"
            " ('default', 'fake-life-new', 'fake-ppi-test-51@tcd.ie', :'new'::jsonb, now() - interval '2 days');"
            "insert into users_roles (tenant_id, id, user_id, role_id) values ('default', 'e2elifeur1', 'fake-life-new', 'e2erolestudent'),"
            " ('default', 'e2elifeur2', 'fake-life-gr', 'e2erolestudent');",
            variables={"old": json.dumps(old), "new": json.dumps(new), "graduate": json.dumps(graduate)},
        )
        before = lifecycle_snapshot()
        res = lifecycle_cli()
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("PPI lifecycle job (dry run)", res.stdout)
        self.assertRegex(res.stdout, r"Unverified sign-ups older than 3 months: +1\n")
        self.assertRegex(res.stdout, r"Anonymous statistics rows: +1\n")
        self.assertRegex(res.stdout, r"Student to alumni \(graduation month over\): +1\n")
        self.assertIn("Neon: the changes were checked inside a transaction and rolled back.", res.stdout)
        self.assertIn("Dry run: nothing was changed.", res.stdout)
        self.assertEqual(lifecycle_snapshot(), before)

    def test_86_lifecycle_apply(self) -> None:
        res = lifecycle_cli(mode="apply")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("Accounts deleted: 1.", res.stdout)
        self.assertEqual(query("select count(*) from users where id = 'fake-life-old'"), "0")
        self.assertEqual(query("select count(*) from ppi.members where user_id = 'fake-life-old'"), "0", "rows go with the account")
        self.assertEqual(query("select string_agg(coalesce(university, '-') || ' ' || study_level || ' ' || year || ' ' || county, '|') from ppi.member_stats"), "- bachelor 2027 Galway")
        self.assertEqual(
            query(
                "select source || ' ' || (verified_at is not null) || ' ' || university || ' ' || study_level || ' ' || programme_name || ' ' || expected_graduation"
                " from ppi.members where user_id = 'fake-life-new'"
            ),
            "self_signup true Trinity College Dublin master Computer Science 2027-09-01",
        )
        self.assertEqual(query("select kind || ' ' || (verified_at is not null) from ppi.member_emails where user_id = 'fake-life-new'"), "campus true")
        self.assertEqual(
            query("select string_agg(choice || ' ' || given, ',' order by choice) from ppi.member_consents where user_id = 'fake-life-new'"),
            "notice true,phone false",
        )
        cd = json.loads(query("select custom_data from users where id = 'fake-life-new'"))
        self.assertNotIn("phone", cd, "no phone without consent")
        self.assertEqual(cd["schema"], 1)
        self.assertEqual((cd["display"]["campusEmail"], cd["display"]["programmeName"]), ("fake-ppi-test-51@tcd.ie", "Computer Science"))
        # A name that breaks the rule is not recorded and taken out of the
        # member's copy, so the form asks again (notice v1.14).
        self.assertEqual(query("select programme_name is null from ppi.members where user_id = 'fake-life-gr'"), "t")
        self.assertNotIn("programmeName", query("select custom_data->'display' from users where id = 'fake-life-gr'"))
        self.assertNotIn("Fake Studies", query("select coalesce(string_agg(s::text, ' '), '') from ppi.member_stats s"))
        # The imported member whose graduation month is over (test 81) is now luar biasa.
        self.assertEqual(
            query("select m.membership_type from ppi.members m join users u on u.id = m.user_id where u.primary_email = 'fake-ppi-test-03@example.com'"),
            "luar_biasa",
        )
        # The student whose graduation month is over is alumni now, logged as
        # "sistem"; the personal sign-in email is not a campus email.
        self.assertIn("Student to alumni: 1 changed.", res.stdout)
        self.assertEqual(self.graduate_state(), "alumni | sistem set_role role student alumni | personal true")
        self.assertNotIn("campusEmail", query("select custom_data->'display' from users where id = 'fake-life-gr'"))

    @staticmethod
    def graduate_state() -> str:
        return query(
            "select (select string_agg(r.name, ',' order by r.name) from users_roles ur join roles r on r.id = ur.role_id where ur.user_id = 'fake-life-gr')"
            " || ' | ' || (select string_agg(actor_id || ' ' || action || ' ' || field || ' ' || old_value || ' ' || new_value, ',') from ppi.it_changes where user_id = 'fake-life-gr')"
            " || ' | ' || (select string_agg(kind || ' ' || (verified_at is not null), ',') from ppi.member_emails where user_id = 'fake-life-gr')"
        )

    def test_87_lifecycle_again_changes_nothing(self) -> None:
        before = lifecycle_snapshot()
        res = lifecycle_cli(mode="apply")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("customData written: 0 account(s).", res.stdout)
        self.assertIn("Accounts deleted: 0.", res.stdout)
        self.assertEqual(lifecycle_snapshot(), before)

    def test_87a_lifecycle_finishes_a_stopped_role_change(self) -> None:
        # As if the last run stopped between the log row and taking the
        # student role away: both roles, one log row.
        query("insert into users_roles (tenant_id, id, user_id, role_id) values ('default', 'e2elifeur3', 'fake-life-gr', 'e2erolestudent')")
        self.assertRegex(self.graduate_state(), r"^alumni,student \| ")
        res = lifecycle_cli(mode="apply")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("Student to alumni: 1 changed.", res.stdout)
        self.assertEqual(self.graduate_state(), "alumni | sistem set_role role student alumni | personal true", "no second log row")
        query("delete from users where id = 'fake-life-gr'; delete from ppi.it_changes;", user="logto")

    def test_88_lifecycle_brake(self) -> None:
        query(
            "insert into users (tenant_id, id, created_at) select 'default', 'fake-life-b' || n, now() - interval '4 months'"
            " from generate_series(1, 6) n"
        )
        before = lifecycle_snapshot()
        for confirm in ("", "5"):
            res = lifecycle_cli(mode="apply", confirm=confirm)
            self.assertEqual(res.returncode, 3, res.stdout + res.stderr)
            self.assertIn("Stopped by the brake: 6 account(s) would be deleted, more than 5", res.stdout)
            self.assertIn("confirm_deletions = 6", res.stdout)
            self.assertEqual(lifecycle_snapshot(), before)
        res = lifecycle_cli(mode="apply", confirm="6")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("Accounts deleted: 6.", res.stdout)
        self.assertRegex(res.stdout, r"Anonymous statistics rows: +6\n")
        self.assertRegex(res.stdout, r"of which without a graduation year: +6\n")
        self.assertEqual(query("select count(*) from ppi.member_stats where year is null"), "6")
        self.assertEqual(query("select count(*) from users where id like 'fake-life-b%'"), "0")

    def test_89_lifecycle_prints_no_member_data_or_secrets(self) -> None:
        wrong = secrets.token_hex(16)
        res = lifecycle_cli(db_password=wrong)
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        self.assertIn("password authentication failed for user (the lifecycle role)", res.stdout)
        self.assertTrue(S.lifecycle_output, "the lifecycle tests ran")
        for value in (wrong, S.config_secret, S.lifecycle_db_password, "fake-ppi-test", "fake-life", "fake-member", "example.com", "tcd.ie", "Trinity", "Galway", "+353", "Computer Science", "Fake Studies"):
            self.assertNotIn(value, S.lifecycle_output)
        self.assertNotRegex(S.lifecycle_output, r"eyJ[A-Za-z0-9_-]{10,}\.", "no access token")

    # ------------------------------------------------- a member signs in --
    def test_90_member_signs_in_end_to_end(self) -> None:
        """A whole sign-in through run.js, as a browser and a single-page app
        do it: /oidc/auth, the sign-in page's Experience API calls (JSON
        bodies), back to the app with a code, the code for tokens (form body).
        A made-up account with a username and a random password."""
        sie = get_json(CORE_PORT, "/api/.well-known/sign-in-exp", CORE_HOST)
        self.assertTrue(
            any(m.get("identifier") == "username" and m.get("password") for m in sie["signIn"]["methods"]),
            "Logto's default username and password sign-in is on in the e2e database",
        )
        mgmt = management_token()
        username = "e2e_fake_" + secrets.token_hex(4)
        password = secrets.token_urlsafe(18)
        status, _, raw = request(
            CORE_PORT, "/api/users", CORE_HOST, method="POST",
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {mgmt}"},
            body=json.dumps({"username": username, "password": password}).encode(),
        )
        self.assertIn(status, (200, 201), raw[:300])
        user_id = json.loads(raw)["id"]

        client_id = query("select id from applications where tenant_id = 'default' and name = 'E2E dashboard'")
        redirect_uri = "https://dash.sso.test/callback"
        verifier = secrets.token_urlsafe(48)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        state = secrets.token_hex(8)
        browser = Browser()
        status, headers, _ = browser.call("/oidc/auth?" + urllib.parse.urlencode({
            "client_id": client_id, "redirect_uri": redirect_uri, "response_type": "code", "scope": "openid profile",
            "state": state, "code_challenge": challenge, "code_challenge_method": "S256",
        }))
        self.assertIn(status, (302, 303), headers)
        self.assertIn("/sign-in", headers.get("location", ""))

        status, _, raw = browser.call("/api/experience", "PUT", {"interactionEvent": "SignIn"})
        self.assertEqual(status, 204, raw[:300])
        status, _, raw = browser.call("/api/experience/verification/password", "POST",
                                      {"identifier": {"type": "username", "value": username}, "password": password})
        self.assertEqual(status, 200, raw[:300])
        verification_id = json.loads(raw)["verificationId"]
        status, _, raw = browser.call("/api/experience/identification", "POST", {"verificationId": verification_id})
        self.assertEqual(status, 204, raw[:300])
        status, _, raw = browser.call("/api/experience/submit", "POST")
        self.assertEqual(status, 200, raw[:300])
        location = json.loads(raw)["redirectTo"]

        for _ in range(10):
            if location.startswith(redirect_uri):
                break
            target = urllib.parse.urlsplit(location)
            self.assertIn(target.netloc, ("", CORE_HOST), "stays on the sign-in service until the app")
            status, headers, raw = browser.call(target.path + (f"?{target.query}" if target.query else ""))
            self.assertIn(status, (302, 303), raw[:300])
            location = headers["location"]
        params = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(location).query))
        self.assertEqual(params.get("state"), state)
        self.assertIn("code", params, "back at the app with a code, not an error")

        status, _, raw = browser.call("/oidc/token", "POST", form={
            "grant_type": "authorization_code", "code": params["code"], "redirect_uri": redirect_uri,
            "client_id": client_id, "code_verifier": verifier,
        })
        self.assertEqual(status, 200, raw[:300])
        tokens = json.loads(raw)
        payload = tokens["id_token"].split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        self.assertEqual(claims["sub"], user_id)
        self.assertEqual(claims["iss"], f"{ENDPOINT}/oidc")
        self.assertNotIn(password, logs(CORE))

    # ------------------------------------------------------------ backup --
    def test_91_backup_and_restore(self) -> None:
        """backup/backup.sh and restore.sh in the backup image, as the
        sso-backup workflow and docs/backup-restore.md run them."""
        import tempfile

        if docker("image", "inspect", BACKUP_IMAGE, check=False).returncode != 0:
            docker("build", "--quiet", "--tag", BACKUP_IMAGE, str(APP_DIR / "backup"), timeout=1200)
        # Nothing changes the data while the copies are compared.
        for name in (CORE, ADMIN):
            docker("stop", "-t", "15", name, check=False)

        keygen = docker("run", "--rm", "--entrypoint", "age-keygen", BACKUP_IMAGE)
        identity = keygen.stdout
        recipient = keygen.stderr.strip().removeprefix("Public key: ")
        self.assertTrue(recipient.startswith("age1pq1"), "age-keygen makes a post-quantum key")
        self.assertIn("AGE-SECRET-KEY-PQ-", identity)
        logto_version = re.fullmatch(r"docker\.io/svhd/logto:(\d+\.\d+\.\d+)@sha256:[0-9a-f]{64}", LOGTO_IMAGE)
        assert logto_version, LOGTO_IMAGE

        def db_url(user: str, password: str, database: str = "logto") -> str:
            return f"postgresql://{user}:{password}@{DB}:5432/{database}?sslmode=disable"

        backup_url = db_url("ppi_sso_backup", S.backup_db_password)

        # As on Neon: its own role cloud_admin has 2 default privileges in
        # the database (public tables and sequences), which logto may not
        # change. The restore must skip only those, and keep logto's.
        psql(
            "create role cloud_admin nologin; create role neon_superuser nologin;\n"
            "alter default privileges for role cloud_admin in schema public"
            " grant all on tables to neon_superuser with grant option;\n"
            "alter default privileges for role cloud_admin in schema public"
            " grant all on sequences to neon_superuser with grant option;"
        )
        self.addCleanup(psql, "drop owned by cloud_admin; drop role cloud_admin; drop role neon_superuser;", check=False)
        self.assertEqual(
            query("select rolsuper::text || pg_has_role('logto', 'cloud_admin', 'MEMBER')::text from pg_roles where rolname = 'logto'"),
            "falsefalse", "logto cannot change cloud_admin's default privileges",
        )

        def default_acls(db: str, owner: str) -> list[str]:
            return query(
                "select format('%s %s %s %s', pg_get_userbyid(d.defaclrole), coalesce(n.nspname, '-'), d.defaclobjtype, d.defaclacl)"
                " from pg_default_acl d left join pg_namespace n on n.oid = d.defaclnamespace"
                f" where pg_get_userbyid(d.defaclrole) = '{owner}' order by 1",
                db=db,
            ).splitlines()

        self.assertEqual(len(default_acls("logto", "cloud_admin")), 2)
        logto_acls = default_acls("logto", "logto")
        self.assertGreater(len(logto_acls), 0, "sql/backup-role.sql gave logto default privileges")

        with tempfile.TemporaryDirectory(prefix="ppisso-backup-") as tmp:
            out = Path(tmp) / "out"
            out.mkdir(mode=0o700)
            (Path(tmp) / "key.txt").write_text(identity)
            (Path(tmp) / "key.txt").chmod(0o600)

            def backup(url: str, key: str = recipient) -> subprocess.CompletedProcess:
                return docker(
                    "run", "--rm", "--network", NET, "--read-only", "--tmpfs", "/tmp:rw,size=512m",
                    "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
                    "--user", f"{os.getuid()}:{os.getgid()}",
                    "--env", "PGURL", "--env", "AGE_RECIPIENT", "--env", "LOGTO_VERSION",
                    "--env", "BACKUP_DIR=/out", "--volume", f"{out}:/out", BACKUP_IMAGE,
                    check=False, timeout=600,
                    env={**os.environ, "PGURL": url, "AGE_RECIPIENT": key, "LOGTO_VERSION": logto_version.group(1)},
                )

            # Refusals, before anything is written.
            refusals = (
                (db_url("logto", S.db_password), recipient, "can change data"),
                (backup_url, "age1" + "q" * 58, "post-quantum"),
            )
            for url, key, message in refusals:
                res = backup(url, key)
                self.assertNotEqual(res.returncode, 0, message)
                self.assertIn(message, res.stderr)
            psql("alter role ppi_sso_backup nobypassrls;")
            try:
                res = backup(backup_url)
                self.assertNotEqual(res.returncode, 0)
                self.assertIn("no BYPASSRLS", res.stderr)
            finally:
                psql("alter role ppi_sso_backup bypassrls;")
            self.assertEqual(list(out.iterdir()), [])

            res = backup(backup_url)
            self.assertEqual(res.returncode, 0, res.stderr[-2000:])
            done = re.fullmatch(
                r"ppi-sso-backup: wrote (sso-\d{8}T\d{6}Z-logto-" + re.escape(logto_version.group(1))
                + r"\.dump\.age) \((\d+) bytes\)\n",
                res.stdout,
            )
            self.assertIsNotNone(done, res.stdout)
            assert done
            secret_key = next(line for line in identity.splitlines() if line.startswith("AGE-SECRET-KEY-"))
            for secret in (S.backup_db_password, S.db_password, secret_key):
                self.assertNotIn(secret, res.stdout + res.stderr)
            files = list(out.iterdir())
            self.assertEqual([f.name for f in files], [done.group(1)])
            data = files[0].read_bytes()
            self.assertEqual(len(data), int(done.group(2)))
            self.assertTrue(data.startswith(b"age-encryption.org/v1\n-> mlkem768x25519 "), data[:80])
            for plain in (b"PGDMP", b"example.com", b"sign_in_experiences", FAKE_EMAIL.encode()):
                self.assertNotIn(plain, data)

            # Restore into a new, empty database, as logto (as on a Neon branch).
            psql("create database ppi_restore owner logto;")
            restore_args = (
                "run", "--rm", "--network", NET, "--read-only", "--tmpfs", "/tmp:rw,size=512m",
                "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
                "--user", f"{os.getuid()}:{os.getgid()}", "--env", "TARGET_PGURL",
                "--volume", f"{tmp}:/work:ro", "--entrypoint", "ppi-sso-restore.sh", BACKUP_IMAGE,
                f"/work/out/{done.group(1)}", "/work/key.txt",
            )
            restore_env = {**os.environ, "TARGET_PGURL": db_url("logto", S.db_password, "ppi_restore")}
            res = docker(*restore_args, check=False, timeout=600, env=restore_env)
            self.assertEqual(res.returncode, 0, res.stderr[-2000:])
            tables = query(
                "select format('%I.%I', schemaname, tablename) from pg_tables"
                " where schemaname in ('public', 'ppi', 'shortlink', 'tree', 'blast', 'artikel', 'jastip') order by 1"
            ).splitlines()
            self.assertGreater(len(tables), 40)
            self.assertIn("ppi.members", tables)
            self.assertIn("shortlink.links", tables)
            self.assertIn("tree.pages", tables)
            self.assertIn("blast.blasts", tables)
            self.assertEqual(
                res.stdout,
                "ppi-sso-restore: skipped 2 default privilege entries of Neon's role cloud_admin\n"
                f"ppi-sso-restore: restore finished ({len(tables)} tables)\n",
            )
            # Only cloud_admin's default privileges are left out; logto's
            # come back exactly.
            self.assertEqual(default_acls("ppi_restore", "cloud_admin"), [])
            self.assertEqual(default_acls("ppi_restore", "logto"), logto_acls)

            # Every row of every table, the row-level security rules and the
            # grants come back the same (compared as the superuser).
            rows = " union all ".join(
                f"select '{t} ' || count(*) || ' ' || coalesce(md5(string_agg(x::text, '|' order by x::text)), '') from {t} x"
                for t in tables
            ) + " order by 1"
            rules = (
                "select string_agg(x, '|' order by x) from ("
                " select format('%s.%s %s %s', n.nspname, c.relname, c.relrowsecurity, c.relacl) as x"
                " from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'ppi', 'shortlink', 'tree', 'blast', 'artikel', 'jastip')"
                " union all select format('%s.%s %s %s %s %s', schemaname, tablename, policyname, permissive, cmd, qual)"
                " from pg_policies where schemaname in ('public', 'ppi', 'shortlink', 'tree', 'blast', 'artikel', 'jastip')) t"
            )
            for sql in (rows, rules):
                self.assertEqual(query(sql, db="ppi_restore"), query(sql))
            self.assertEqual(query("select count(*) from public.tenants", db="ppi_restore"), "2")

            # It never restores over data.
            res = docker(*restore_args, check=False, timeout=600, env=restore_env)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("the target database is not empty", res.stderr)
            # A wrong key does not decrypt.
            other = docker("run", "--rm", "--entrypoint", "age-keygen", BACKUP_IMAGE).stdout
            (Path(tmp) / "key.txt").write_text(other)
            psql("drop database ppi_restore; create database ppi_restore owner logto;")
            res = docker(*restore_args, check=False, timeout=600, env=restore_env)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("decryption failed", res.stderr)
            self.assertEqual(query("select count(*) from pg_tables where schemaname in ('public', 'ppi', 'shortlink', 'tree', 'blast', 'artikel', 'jastip')", db="ppi_restore"), "0")

            # RESTORE_NO_PRIVILEGES=1 leaves out EVERY grant and default
            # privilege, logto's too (then the sql/ role files are run again).
            (Path(tmp) / "key.txt").write_text(identity)
            res = docker(
                restore_args[0], "--env", "RESTORE_NO_PRIVILEGES=1", *restore_args[1:],
                check=False, timeout=600, env=restore_env,
            )
            self.assertEqual(res.returncode, 0, res.stderr[-2000:])
            self.assertIn("RESTORE_NO_PRIVILEGES=1: no grants or default privileges were restored", res.stdout)
            self.assertEqual(default_acls("ppi_restore", "logto"), [])
            self.assertEqual(query(
                "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace"
                " where n.nspname in ('public', 'ppi', 'shortlink', 'tree', 'blast', 'artikel', 'jastip') and c.relacl is not null",
                db="ppi_restore",
            ), "0")


# ------------------------------------------------ Management API helpers --
def management_token() -> str:
    """An access token for Logto's Management API, for the config app of test_71."""
    basic = base64.b64encode(f"{S.config_app_id}:{S.config_secret}".encode()).decode()
    status, _, raw = request(
        CORE_PORT, "/oidc/token", CORE_HOST, method="POST",
        headers={"Content-Type": "application/x-www-form-urlencoded", "Authorization": f"Basic {basic}"},
        body=urllib.parse.urlencode({"grant_type": "client_credentials", "resource": "https://default.logto.app/api", "scope": "all"}).encode(),
    )
    assert status == 200, raw[:300]
    return json.loads(raw)["access_token"]


def management(token: str, method: str, path: str, payload: object | None = None) -> object:
    headers = {"Authorization": f"Bearer {token}"}
    body = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(payload).encode()
    status, _, raw = request(CORE_PORT, path, CORE_HOST, method=method, headers=headers, body=body)
    assert 200 <= status < 300, f"{method} {path}: {status} {raw[:300]!r}"
    return json.loads(raw) if raw else None


# ------------------------------------------------ sign-in page in Chrome --
RENDER_TOOL = HERE / "render_check.mjs"
# An email connector for test_79 only, so that Logto accepts sign-up by email
# code. It points at a host that does not exist (.invalid), and no test asks
# for a code, so it never sends anything.
SMTP_NOWHERE = {
    "host": "smtp.invalid", "port": 587, "auth": {}, "fromEmail": "no-reply@sso.test",
    "templates": [
        {"usageType": usage, "contentType": "text/plain", "subject": "E2E", "content": "E2E {{code}}"}
        for usage in ("Register", "SignIn", "ForgotPassword", "Generic")
    ],
}
# test_79a: a mail catcher that speaks just enough SMTP for Logto's connector
# (nodemailer, no TLS offered, any AUTH PLAIN login accepted: Logto drops an
# empty `auth: {}` when it saves a connector), run with `node -e` inside the core
# container on 127.0.0.1. Each email lands whole in CATCHER_DIR/<n>.eml. It
# stops by itself after three minutes if the test cannot stop it.
CATCHER_DIR = "/tmp/ppi-mail-catcher"
CATCHER_PORT = 2525
SMTP_CATCHER = """
const net = require('net'), fs = require('fs');
const dir = %(dir)r;
fs.mkdirSync(dir, { recursive: true });
let n = 0;
net.createServer((s) => {
  let buf = '', inData = false, authPending = false;
  s.write('220 catcher\\r\\n');
  s.on('data', (d) => {
    buf += d.toString('latin1');
    for (;;) {
      if (inData) {
        const end = buf.indexOf('\\r\\n.\\r\\n');
        if (end < 0) return;
        const mail = buf.slice(0, end + 2).replace(/\\r\\n\\.\\./g, '\\r\\n.');
        buf = buf.slice(end + 5);
        inData = false;
        n += 1;
        fs.writeFileSync(dir + '/' + n + '.tmp', mail, 'latin1');
        fs.renameSync(dir + '/' + n + '.tmp', dir + '/' + n + '.eml');
        s.write('250 ok\\r\\n');
        continue;
      }
      const eol = buf.indexOf('\\r\\n');
      if (eol < 0) return;
      const line = buf.slice(0, eol), verb = line.slice(0, 4).toUpperCase();
      buf = buf.slice(eol + 2);
      if (authPending) { authPending = false; s.write('235 ok\\r\\n'); }
      else if (verb === 'EHLO') s.write('250-catcher\\r\\n250 AUTH PLAIN\\r\\n');
      else if (verb === 'HELO') s.write('250 catcher\\r\\n');
      else if (verb === 'AUTH') {
        if (line.trim().split(/\\s+/).length > 2) s.write('235 ok\\r\\n');
        else { authPending = true; s.write('334 \\r\\n'); }
      }
      else if (verb === 'DATA') { inData = true; s.write('354 go on\\r\\n'); }
      else if (verb === 'QUIT') { s.end('221 bye\\r\\n'); return; }
      else s.write('250 ok\\r\\n');
    }
  });
  s.on('error', () => {});
}).listen(%(port)d, '127.0.0.1', () => {
  fs.writeFileSync(dir + '/pid', String(process.pid));
  fs.writeFileSync(dir + '/ready', '');
});
setTimeout(() => process.exit(0), 180000);
""" % {"dir": CATCHER_DIR, "port": CATCHER_PORT}


def caught_email(n: int) -> email.message.EmailMessage:
    """The n-th email the catcher of test_79a received."""
    path = f"{CATCHER_DIR}/{n}.eml"
    for _ in range(50):
        res = docker("exec", CORE, "cat", path, check=False)
        if res.returncode == 0:
            return email.message_from_string(res.stdout, policy=email.policy.default)
        time.sleep(0.2)
    raise AssertionError(f"no email number {n} arrived")


def code_emails(yaml_file: Path) -> dict:
    """The three code emails as sync.mjs puts them in Logto for this file
    (config/email-templates.mjs), by kind: {subject, content, contentType}."""
    script = (
        "import { loadConfig } from './sync.mjs';"
        "import { CODE_EMAIL_TYPES, renderCodeEmail } from './email-templates.mjs';"
        "import { readFile } from 'node:fs/promises';"
        "const c = loadConfig(await readFile(process.argv[1], 'utf8'));"
        "process.stdout.write(JSON.stringify(Object.fromEntries(CODE_EMAIL_TYPES.map((t) => [t, renderCodeEmail(t, c.emailTemplates)]))));"
    )
    res = subprocess.run(["node", "--input-type=module", "-e", script, str(yaml_file)], cwd=APP_DIR / "config", capture_output=True, text=True, timeout=60, check=True)
    return json.loads(res.stdout)


# The section 10 widths of the board's design guideline, in both themes. Logto
# picks its mobile layout from the device, not the width: 360 is a phone,
# 768 and 1280 get the desktop layout.
RENDER_PAGES = [
    {"name": f"{path}-{width}-{language}-{theme}", "path": f"/{path}", "width": width,
     "device": "mobile" if width < 600 else "desktop", "language": language, "theme": theme}
    for theme in ("light", "dark")
    for width in (360, 768, 1280)
    for path, languages in (("sign-in", ("en",)), ("register", ("en", "id-ID")))
    for language in languages
]
# Logto's error page: it needs no sign-in request, only its address.
ERROR_PAGES = [
    {"name": f"error-{width}-en-{theme}", "path": "/unknown-session", "kind": "error", "width": width,
     "device": "mobile" if width < 600 else "desktop", "language": "en", "theme": theme}
    for theme in ("light", "dark")
    for width in (360, 768, 1280)
]
# The guideline's colours (context/design-guideline.md 3.2) as Chrome reports them.
THEME_COLOURS = {
    "light": {"bg": "rgb(255, 239, 224)", "primary": "rgb(52, 74, 0)", "on_primary": "rgb(255, 239, 224)", "text": "rgb(69, 48, 0)"},
    "dark": {"bg": "rgb(31, 29, 21)", "primary": "rgb(229, 193, 96)", "on_primary": "rgb(69, 48, 0)", "text": "rgb(255, 239, 224)"},
}


def real_sign_in_texts() -> dict:
    """customCss and customPhrases of the real config/logto.yaml, read by sync.mjs itself."""
    script = (
        "import { loadConfig, DEFAULT_FILE } from './sync.mjs';"
        "import { readFile } from 'node:fs/promises';"
        "const c = loadConfig(await readFile(DEFAULT_FILE, 'utf8'));"
        "const { customCss, color, branding } = c.signInExperience;"
        "process.stdout.write(JSON.stringify({ customCss, color, branding, customPhrases: c.customPhrases }));"
    )
    res = subprocess.run(["node", "--input-type=module", "-e", script], cwd=APP_DIR / "config", capture_output=True, text=True, timeout=60, check=True)
    return json.loads(res.stdout)


def render_pages(out_dir: Path, wanted: list[dict]) -> dict:
    """Opens each page through a real sign-in request of the E2E dashboard app
    (as a member's browser would) and returns the measurements."""
    client_id = query("select id from applications where tenant_id = 'default' and name = 'E2E dashboard'")
    pages = []
    for page in wanted:
        if page.get("kind") == "error":
            pages.append({**page, "url": f"{ENDPOINT}{page['path']}"})
            continue
        params = {
            "client_id": client_id, "redirect_uri": "https://dash.sso.test/callback", "response_type": "code",
            "scope": "openid profile", "state": secrets.token_hex(8), "prompt": "login",
            "code_challenge": base64.urlsafe_b64encode(hashlib.sha256(secrets.token_bytes(32)).digest()).rstrip(b"=").decode(),
            "code_challenge_method": "S256", "ui_locales": page["language"],
        }
        if page["path"] == "/register":
            params["first_screen"] = "register"
        pages.append({**page, "url": f"{ENDPOINT}/oidc/auth?{urllib.parse.urlencode(params)}"})
    with tempfile.TemporaryDirectory() as tmp:
        plan = Path(tmp) / "plan.json"
        plan.write_text(json.dumps({"hostRules": "MAP sso.test 127.0.0.1", "outDir": str(out_dir), "pages": pages}))
        res = subprocess.run(["node", str(RENDER_TOOL), str(plan)], capture_output=True, text=True, timeout=600)
    assert res.returncode == 0, res.stderr[-2000:]
    return json.loads(res.stdout)


# ------------------------------------------------- settings-as-code helpers --
def sync_cli(*args: str, secret: str | None = None, mount: str | None = None) -> subprocess.CompletedProcess:
    """Runs config/sync.mjs with the Node of the Logto image, on the host
    network so that sso.test:18080 reaches the core container. Needs
    `npm ci` in config/ first (tests/run.sh checks)."""
    env = {
        **os.environ,
        "LOGTO_ENDPOINT": ENDPOINT,
        "LOGTO_CONFIG_APP_ID": S.config_app_id,
        "LOGTO_CONFIG_APP_SECRET": secret or S.config_secret,
    }
    cmd = [
        "run", "--rm", "--network", "host", "--add-host", "sso.test:127.0.0.1",
        "-v", f"{APP_DIR / 'config'}:/cfg:ro", "-v", f"{HERE}:/tests:ro",
    ]
    if mount:
        cmd += ["-v", f"{mount}:/extra:ro"]
    cmd += ["-w", "/cfg", "-e", "LOGTO_ENDPOINT", "-e", "LOGTO_CONFIG_APP_ID", "-e", "LOGTO_CONFIG_APP_SECRET"]
    cmd += ["--entrypoint", "node", LOGTO_IMAGE, "sync.mjs", *args]
    res = docker(*cmd, env=env, check=False, timeout=180)
    S.sync_output += res.stdout + res.stderr
    return res


class extra_file:
    """A temporary file the sync container can read at /extra/<name>."""

    def __init__(self, name: str, text: str) -> None:
        import tempfile

        self.dir = tempfile.mkdtemp(prefix="ppisso-cfg-")
        os.chmod(self.dir, 0o755)
        path = Path(self.dir) / name
        path.write_text(text)
        os.chmod(path, 0o644)

    def __enter__(self) -> str:
        return self.dir

    def __exit__(self, *exc: object) -> None:
        import shutil

        shutil.rmtree(self.dir, ignore_errors=True)


IMPORT_TOOL = APP_DIR / "tools" / "import" / "kpu-import.mjs"
IMPORT_CSV = APP_DIR / "tools" / "import" / "test" / "fake-kpu.csv"


def import_cli(*args: str, answer: str = "", db_password: str | None = None) -> subprocess.CompletedProcess:
    """Runs tools/import/kpu-import.mjs as the IT lead would, with the Node on
    this computer (CI: setup-node). Logto is the core container on
    127.0.0.1:18080 (the config app stands in for the temporary import app);
    psql runs inside the database container through a small PPI_PSQL script,
    with the connection settings passed as PG* variables, never as arguments."""
    import tempfile

    with tempfile.TemporaryDirectory(prefix="ppisso-psql-") as tmp:
        wrapper = Path(tmp) / "psql"
        wrapper.write_text(
            "#!/bin/sh\nexec docker exec -i -e PGHOST -e PGPORT -e PGUSER -e PGPASSWORD -e PGDATABASE"
            f" -e PGSSLMODE -e PGAPPNAME {DB} psql \"$@\"\n"
        )
        wrapper.chmod(0o700)
        env = {
            **{k: v for k, v in os.environ.items() if not k.startswith("PG")},
            "LOGTO_ENDPOINT": f"http://127.0.0.1:{CORE_PORT}",
            "PPI_IMPORT_APP_ID": S.config_app_id,
            "PPI_IMPORT_APP_SECRET": S.config_secret,
            "PPI_IMPORT_DB_URL": f"postgresql://ppi_member_data:{db_password or S.member_db_password}@127.0.0.1:5432/logto?sslmode=disable",
            "PPI_PSQL": str(wrapper),
        }
        res = run("node", str(IMPORT_TOOL), *args, check=False, timeout=180, input_text=answer, env=env)
    S.import_output += res.stdout + res.stderr
    return res


def import_snapshot() -> str:
    """What the import may change, to show that a dry run changed nothing."""
    return query(
        "select md5(string_agg(x, '|' order by x)) from ("
        " select 'u ' || id || ' ' || coalesce(primary_email, '') || ' ' || coalesce(name, '') as x from users where tenant_id = 'default'"
        " union all select 'ur ' || user_id || ' ' || role_id from users_roles where tenant_id = 'default'"
        " union all select 'm ' || user_id || ' ' || coalesce(verified_at::text, '') from ppi.members"
        " union all select 'e ' || email || ' ' || coalesce(verified_at::text, '') from ppi.member_emails"
        ") t"
    )


LIFECYCLE_TOOL = APP_DIR / "tools" / "lifecycle" / "lifecycle.mjs"


def lifecycle_cli(mode: str = "", confirm: str = "", db_password: str | None = None) -> subprocess.CompletedProcess:
    """Runs tools/lifecycle/lifecycle.mjs as the workflow does, with the Node
    on this computer. Logto and psql as in import_cli (the config app stands in
    for ppi-lifecycle-ci)."""
    import tempfile

    with tempfile.TemporaryDirectory(prefix="ppisso-psql-") as tmp:
        wrapper = Path(tmp) / "psql"
        wrapper.write_text(
            "#!/bin/sh\nexec docker exec -i -e PGHOST -e PGPORT -e PGUSER -e PGPASSWORD -e PGDATABASE"
            f" -e PGSSLMODE -e PGAPPNAME {DB} psql \"$@\"\n"
        )
        wrapper.chmod(0o700)
        env = {
            **{k: v for k, v in os.environ.items() if not k.startswith("PG")},
            "LOGTO_ENDPOINT": f"http://127.0.0.1:{CORE_PORT}",
            "PPI_LIFECYCLE_APP_ID": S.config_app_id,
            "PPI_LIFECYCLE_APP_SECRET": S.config_secret,
            "PPI_LIFECYCLE_DB_URL": f"postgresql://ppi_lifecycle:{db_password or S.lifecycle_db_password}@127.0.0.1:5432/logto?sslmode=disable",
            "PPI_LIFECYCLE_MODE": mode,
            "PPI_LIFECYCLE_CONFIRM_DELETIONS": confirm,
            "PPI_PSQL": str(wrapper),
        }
        res = run("node", str(LIFECYCLE_TOOL), check=False, timeout=180, env=env)
    S.lifecycle_output += res.stdout + res.stderr
    return res


def lifecycle_snapshot() -> str:
    """What the lifecycle job may change, to show that a run changed nothing."""
    return query(
        "select md5(string_agg(x, '|' order by x)) from ("
        " select 'u ' || id || ' ' || custom_data::text as x from users where tenant_id = 'default'"
        " union all select 'm ' || row_to_json(m)::text from ppi.members m"
        " union all select 'e ' || row_to_json(e)::text from ppi.member_emails e"
        " union all select 'c ' || row_to_json(c)::text from ppi.member_corrections c"
        " union all select 'k ' || row_to_json(k)::text from ppi.member_consents k"
        " union all select 's ' || count(*) from ppi.member_stats"
        " union all select 'r ' || user_id || ' ' || role_id from users_roles where tenant_id = 'default'"
        " union all select 'l ' || row_to_json(l)::text from ppi.it_changes l"
        ") t"
    )


def config_snapshot() -> str:
    """What the sync may change, to show that a run changed nothing."""
    return query(
        "select md5(string_agg(x, '|' order by x)) from ("
        " select 'a ' || name || ' ' || type || ' ' || oidc_client_metadata::text || custom_client_metadata::text || coalesce(description, '') as x from applications where tenant_id = 'default'"
        " union all select 'r ' || name || ' ' || description || ' ' || is_default from roles where tenant_id = 'default'"
        " union all select 'p ' || indicator || ' ' || name || ' ' || access_token_ttl from resources where tenant_id = 'default'"
        " union all select 's ' || resource_id || ' ' || name || ' ' || coalesce(description, '') from scopes where tenant_id = 'default'"
        " union all select 'rs ' || role_id || ' ' || scope_id from roles_scopes where tenant_id = 'default'"
        " union all select 'e ' || color::text || coalesce(terms_of_use_url, '') || sign_in_mode from sign_in_experiences where tenant_id = 'default'"
        " union all select 'c ' || tenant_id || ' ' || enabled || ' ' || fields::text from account_centers"
        " union all select 'cp ' || language_tag || ' ' || translation::text from custom_phrases where tenant_id = 'default'"
        " union all select 'h ' || name || ' ' || events::text || config::text || enabled || signing_key from hooks where tenant_id = 'default'"
        " union all select 'm ' || language_tag || ' ' || template_type || ' ' || details::text from email_templates where tenant_id = 'default'"
        ") t"
    )


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2, failfast=True).result
    for note in S.notes:
        print("note:", note)
    sys.exit(0 if result.wasSuccessful() else 1)
