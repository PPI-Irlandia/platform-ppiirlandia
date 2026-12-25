#!/usr/bin/env python3
"""End-to-end tests for the PPI Irlandia link shortener (apps/shortlink).

Runs the real pieces together: PostgreSQL 17 with the table shortlink.links
and the role ppi_shortlink (apps/sso/sql/shortlink.sql, run as the admin
session runs it), the pinned Logto image the way the SSO deploys it
(apps/sso/scripts/render_env.sh), and the shortlink image built from
apps/shortlink with the settings from deploy/env.yaml, the one secret
SHORTLINK_CONFIG and SHORTLINK_APP_ID (what the admin sets on Cloud Run,
docs/setup.md). Logto gets the API resource "PPI Platform apps", its
permissions and the five roles exactly as apps/sso/config/logto.yaml lists
them, and the Single page app "PPI Shortlink".

Member tokens come from Logto's token exchange (a test-only switch on the
test apps), because a browser sign-in cannot run here. The token is issued by
the same code path and carries the same claims and role-filtered permissions.
Production keeps token exchange off (logto.yaml).

Every value here is made up: *.test host names, example.test links, fake
user names, random passwords made for this run. Run with tests/run.sh (needs
docker, yq or PyYAML and Python 3.10+). Tests run in order and share one set
of containers.
"""

from __future__ import annotations

import base64
import http.client
import json
import os
import secrets
import subprocess
import sys
import time
import unittest
import urllib.parse
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP_DIR = HERE.parent.parent
SSO_DIR = APP_DIR.parent / "sso"

PG_IMAGE = "docker.io/library/postgres:17.12-alpine3.25@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325"
SHORTLINK_IMAGE = os.environ.get("SHORTLINK_IMAGE", "ppi-shortlink:ci")


def _logto_image() -> str:
    for line in (SSO_DIR / "deploy" / "image.txt").read_text().splitlines():
        if line.strip() and not line.startswith("#"):
            return line.strip()
    raise AssertionError("apps/sso/deploy/image.txt has no image")


LOGTO_IMAGE = _logto_image()

NET = "ppisl-net"
DB = "ppisl-db"
SSO = "ppisl-sso"
WEB = "ppisl-web"
SSO_PORT = 18380
WEB_PORT = 18390
# Inside the docker network the containers reach each other by these names,
# on the container port 8080 (the database on 5432). From the host we connect
# to 127.0.0.1 and send the same Host header.
SSO_HOST = "sso.test:8080"
WEB_HOST = "s.test:8080"
DB_HOST = "db.test"  # settings.js allows sslmode=disable only on *.test
ENDPOINT = f"http://{SSO_HOST}"
PUBLIC_URL = f"http://{WEB_HOST}"
PLATFORM_URL = "http://platform.test:8080"
MGMT_RESOURCE = "https://default.logto.app/api"
TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange"
START_TIMEOUT = 300
READY = '"event":"ready"'
ROLES = ("student", "alumni", "alumni-network", "board", "it")
NOT_FOUND = "Link tidak ditemukan."


class S:
    """Shared state for the whole run (made-up values only)."""

    db_password = secrets.token_hex(16)
    pg_password = secrets.token_hex(16)
    app_db_password = secrets.token_hex(16)
    m2m_id = "ppitestm2m" + secrets.token_hex(4)
    m2m_secret = secrets.token_hex(24)
    mgmt_token = ""
    env: dict[str, str] = {}
    resource = ""
    resource_id = ""
    scopes: dict[str, str] = {}
    roles: dict[str, str] = {}
    users: dict[str, str] = {}
    app_id = ""
    other_spa_id = ""
    tokens: dict[str, str] = {}
    targets: list[str] = []
    notes: list[str] = []


# ---------------------------------------------------------------- helpers --
def run(*args: str, check: bool = True, timeout: int = 600, input_text: str | None = None, env: dict | None = None) -> subprocess.CompletedProcess:
    proc = subprocess.run(list(args), capture_output=True, text=True, timeout=timeout, input=input_text, env=env)
    if check and proc.returncode != 0:
        # Command name and stderr tail only: arguments may hold (fake) secrets.
        raise AssertionError(f"`{args[0]} {args[1] if len(args) > 1 else ''}` failed ({proc.returncode}): {proc.stderr[-2000:]}")
    return proc


def docker(*args: str, **kw) -> subprocess.CompletedProcess:
    return run("docker", *args, **kw)


def yaml_load(text: str) -> dict:
    try:
        return json.loads(run("yq", "-o=json", ".", input_text=text).stdout)
    except FileNotFoundError:
        import yaml  # type: ignore[import-not-found]

        return yaml.safe_load(text)


def yaml_to_dict(text: str) -> dict[str, str]:
    data = yaml_load(text)
    assert all(isinstance(v, str) for v in data.values()), "every setting must be a string"
    return data


def request(port: int, host: str, path: str, method: str = "GET", headers: dict | None = None, body: bytes | None = None,
            timeout: int = 30) -> tuple[int, dict, bytes]:
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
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


def sso(path: str, method: str = "GET", headers: dict | None = None, body: bytes | None = None):
    return request(SSO_PORT, SSO_HOST, path, method, headers, body)


def web(path: str, method: str = "GET", headers: dict | None = None):
    return request(WEB_PORT, WEB_HOST, path, method, headers)


def form(data: dict[str, str]) -> bytes:
    return urllib.parse.urlencode(data).encode()


def token_request(data: dict[str, str], basic: tuple[str, str] | None = None) -> dict:
    headers = {"Content-Type": "application/x-www-form-urlencoded"}
    if basic:
        headers["Authorization"] = "Basic " + base64.b64encode(f"{basic[0]}:{basic[1]}".encode()).decode()
    status, _, body = sso("/oidc/token", "POST", headers, form(data))
    if status != 200:
        raise AssertionError(f"token request failed: {status} {body[:400]!r}")
    return json.loads(body)


def mgmt(method: str, path: str, payload: object | None = None, expect: tuple[int, ...] = (200, 201, 204)) -> object:
    headers = {"Authorization": f"Bearer {S.mgmt_token}"}
    body = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(payload).encode()
    status, _, raw = sso(f"/api{path}", method, headers, body)
    if status not in expect:
        raise AssertionError(f"{method} /api{path}: {status} {raw[:400]!r}")
    return json.loads(raw) if raw else None


def member_token(user: str, client_id: str | None = None, scopes: str = "app:shortlink") -> str:
    """An access token for a fake member, as the shortlink page would get it."""
    subject = mgmt("POST", "/subject-tokens", {"userId": S.users[user]})["subjectToken"]  # type: ignore[index]
    return token_request({
        "grant_type": TOKEN_EXCHANGE,
        "client_id": client_id or S.app_id,
        "subject_token": subject,
        "subject_token_type": "urn:ietf:params:oauth:token-type:access_token",
        "scope": scopes,
        "resource": S.resource,
    })["access_token"]


def token(user: str) -> str:
    if user not in S.tokens:
        S.tokens[user] = member_token(user)
    return S.tokens[user]


def claims(jwt: str) -> dict:
    part = jwt.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))


def api(user_or_token: str | None, path: str = "/api/links", payload: object | None = None, method: str | None = None,
        headers: dict | None = None) -> tuple[int, dict, object]:
    """A call to the API as the page makes it (JSON with the page's Origin)."""
    h: dict[str, str] = {}
    if user_or_token:
        jwt = token(user_or_token) if user_or_token in S.users else user_or_token
        h["Authorization"] = f"Bearer {jwt}"
    body = None
    if payload is not None:
        h["Content-Type"] = "application/json"
        body = json.dumps(payload).encode()
    if (method or ("POST" if payload is not None else "GET")) in ("POST", "DELETE"):
        h["Origin"] = PUBLIC_URL
    h.update(headers or {})
    status, res_headers, raw = request(WEB_PORT, WEB_HOST, path, method or ("POST" if body is not None else "GET"), h, body)
    return status, res_headers, (json.loads(raw) if raw[:1] in (b"{", b"[") else raw)


def create(user: str, target: str, code: str | None = None) -> tuple[int, object]:
    payload: dict[str, str] = {"target": target}
    if code is not None:
        payload["code"] = code
    status, _, body = api(user, payload=payload)
    if status == 201:
        S.targets.append(target)
    return status, body


def logs(name: str) -> str:
    out = docker("logs", name, check=False)
    return out.stdout + out.stderr


def wait_for(name: str, marker: str, since: int = 0) -> float:
    started = time.time()
    while time.time() - started < START_TIMEOUT:
        text = logs(name)
        if text.count(marker) > since:
            return time.time() - started
        state = docker("inspect", "-f", "{{.State.Running}}", name, check=False).stdout.strip()
        if state != "true":
            raise AssertionError(f"{name} stopped while starting:\n{text[-3000:]}")
        time.sleep(1)
    raise AssertionError(f"{name} not ready after {START_TIMEOUT}s:\n{logs(name)[-3000:]}")


def start_container(name: str, image: str, env: dict[str, str], port: int, alias: str,
                    extra: list[str] | None = None, command: list[str] | None = None) -> None:
    args = ["run", "-d", "--name", name, "--network", NET, "--network-alias", alias, "-p", f"127.0.0.1:{port}:8080"]
    for key in env:
        args += ["-e", key]  # value comes from the environment, not the command line
    args += extra or []
    args.append(image)
    args += command or []
    docker(*args, env={**os.environ, **env})


def psql(sql: str, variables: dict[str, str] | None = None, user: str = "logto", check: bool = True) -> subprocess.CompletedProcess:
    """SQL in the database container (local socket), by default as the owner
    of Logto's tables (role logto, as the admin session runs the
    apps/sso/sql files)."""
    args = ["exec", "-i", DB, "psql", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-U", user, "-d", "logto"]
    for key, value in (variables or {}).items():
        args += ["-v", f"{key}={value}"]
    args += ["-f", "-"]
    return docker(*args, input_text=sql, check=check)


def rows(sql: str, variables: dict[str, str] | None = None) -> list[dict]:
    out = psql(f"select coalesce(json_agg(t), '[]'::json) from ({sql}) t;\n", variables).stdout
    return json.loads(out.strip())


def app_env(**overrides: str) -> dict[str, str]:
    """deploy/env.yaml with test addresses, plus what the admin sets on the
    service (SHORTLINK_APP_ID) and the secret (SHORTLINK_CONFIG)."""
    env = yaml_to_dict((APP_DIR / "deploy" / "env.yaml").read_text())
    env.update(LOGTO_ENDPOINT=ENDPOINT, PUBLIC_URL=PUBLIC_URL, PLATFORM_URL=PLATFORM_URL, SHORTLINK_APP_ID=S.app_id)
    env["SHORTLINK_CONFIG"] = json.dumps({
        "dbUrl": f"postgresql://ppi_shortlink:{S.app_db_password}@{DB_HOST}:5432/logto?sslmode=disable",
    })
    env.update(overrides)
    return {k: v for k, v in env.items() if v is not None}


def start_app(**overrides: str) -> None:
    run("docker", "rm", "-f", "-v", WEB, check=False)
    S.env = app_env(**overrides)
    start_container(WEB, SHORTLINK_IMAGE, S.env, WEB_PORT, "s.test")
    wait_for(WEB, READY)


def logto_config() -> dict:
    return yaml_load((SSO_DIR / "config" / "logto.yaml").read_text())


def cleanup() -> None:
    for name in (WEB, SSO, DB):
        run("docker", "rm", "-f", "-v", name, check=False)
    run("docker", "network", "rm", NET, check=False)


# ------------------------------------------------------------------ tests --
class ShortlinkTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cleanup()
        docker("network", "create", NET)
        docker("run", "-d", "--name", DB, "--network", NET, "--network-alias", DB_HOST, "-e", "POSTGRES_PASSWORD", PG_IMAGE,
               env={**os.environ, "POSTGRES_PASSWORD": S.pg_password})
        for _ in range(2):  # the image restarts postgres once after init
            for _ in range(60):
                if docker("exec", DB, "pg_isready", "-U", "postgres", check=False).returncode == 0:
                    break
                time.sleep(1)
            time.sleep(2)
        docker("exec", "-i", DB, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-f", "-", input_text=(
            f"create role logto login createrole password '{S.db_password}';\n"
            "create database logto owner logto;\n"
        ))
        sso_env = yaml_to_dict(run("bash", str(SSO_DIR / "scripts" / "render_env.sh"), "core").stdout)
        sso_env.update(ENDPOINT=ENDPOINT, ADMIN_ENDPOINT="http://super-sso.test:8081")
        sso_env["DB_URL"] = f"postgresql://logto:{S.db_password}@{DB}:5432/logto"
        start_container(SSO, LOGTO_IMAGE, sso_env, SSO_PORT, "sso.test",
                        extra=["--memory", "1g", "--entrypoint", "sh"],
                        command=["-c", 'exec node -e "$PPI_RUN_JS"'])
        S.notes.append(f"logto start: {wait_for(SSO, 'ppi-run: core ready on port 8080'):.0f}s")

    @classmethod
    def tearDownClass(cls) -> None:
        if os.environ.get("KEEP_CONTAINERS") != "1":
            cleanup()

    # --------------------------------- Logto set-up (as in logto.yaml) --
    def test_01_management_access_for_the_test(self) -> None:
        """A test-only machine app with the seeded Management API role. In
        production the sso-config workflow applies logto.yaml instead."""
        sql = (
            "insert into applications (tenant_id, id, name, secret, type, oidc_client_metadata) values "
            "('default', :'id', 'Test only M2M', :'secret', 'MachineToMachine', '{\"redirectUris\":[],\"postLogoutRedirectUris\":[]}');\n"
            "insert into application_secrets (tenant_id, application_id, name, value) values ('default', :'id', 'test', :'secret');\n"
            "insert into applications_roles (tenant_id, id, application_id, role_id) "
            "select 'default', 'ppitestm2mrole', :'id', id from roles where tenant_id = 'default' and name = 'Logto Management API access';\n"
        )
        docker("exec", "-i", DB, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "logto",
               "-v", f"id={S.m2m_id}", "-v", f"secret={S.m2m_secret}", "-f", "-", input_text=sql)
        result = token_request({"grant_type": "client_credentials", "resource": MGMT_RESOURCE, "scope": "all"},
                               basic=(S.m2m_id, S.m2m_secret))
        S.mgmt_token = result["access_token"]
        self.assertIn("all", result.get("scope", ""))

    def test_02_api_resource_and_permissions(self) -> None:
        env = yaml_to_dict((APP_DIR / "deploy" / "env.yaml").read_text())
        S.resource = env["APPS_RESOURCE"]
        wanted = next(r for r in logto_config()["resources"] if r["indicator"] == S.resource)
        resource = mgmt("POST", "/resources", {"name": wanted["name"], "indicator": S.resource})
        S.resource_id = resource["id"]  # type: ignore[index]
        names = [p["name"] for p in wanted["permissions"]]
        self.assertIn("app:shortlink", names)
        for name in names:
            scope = mgmt("POST", f"/resources/{S.resource_id}/scopes", {"name": name, "description": f"Test {name}"})
            S.scopes[name] = scope["id"]  # type: ignore[index]

    def test_03_roles_as_in_logto_yaml(self) -> None:
        """All five roles get the app (task #shortlink); unverified accounts
        have no role and so no tile."""
        roles = {r["name"]: r for r in logto_config()["roles"]}
        self.assertEqual(sorted(roles), sorted(ROLES))
        for name in ROLES:
            perms = roles[name].get("permissions", {}).get(S.resource, [])
            self.assertIn("app:shortlink", perms, f"{name} must get the link shortener")
            role = mgmt("POST", "/roles", {"name": name, "description": f"Fake {name} role", "type": "User",
                                           "scopeIds": [S.scopes[p] for p in perms]})
            S.roles[name] = role["id"]  # type: ignore[index]

    def test_04_single_page_apps(self) -> None:
        wanted = next(a for a in logto_config()["applications"] if a["name"] == "PPI Shortlink")
        self.assertEqual(wanted["type"], "SPA")
        self.assertEqual(wanted["redirectUris"], ["https://s.ppiirlandia.com/callback"])
        self.assertEqual(wanted["postLogoutRedirectUris"], ["https://s.ppiirlandia.com/"])

        def spa(name: str) -> str:
            app = mgmt("POST", "/applications", {
                "name": name,
                "type": "SPA",
                "oidcClientMetadata": {"redirectUris": [f"{PUBLIC_URL}/callback"], "postLogoutRedirectUris": [f"{PUBLIC_URL}/"]},
                # Test only (see module docstring). Off in production.
                "customClientMetadata": {"allowTokenExchange": True, "alwaysIssueRefreshToken": True},
            })
            return app["id"]  # type: ignore[index,return-value]

        S.app_id = spa("PPI Shortlink")
        S.other_spa_id = spa("Some other app")

    def test_05_fake_members(self) -> None:
        # fake-waiting: an account waiting for verification has no role yet.
        # fake-leaver: deleted later (test_60).
        people = [(f"fake-{r}", r) for r in ROLES] + [("fake-waiting", None), ("fake-leaver", "student")]
        for user, role in people:
            created = mgmt("POST", "/users", {"username": user.replace("-", "_") + secrets.token_hex(2)})
            S.users[user] = created["id"]  # type: ignore[index]
            if role:
                mgmt("POST", f"/users/{S.users[user]}/roles", {"roleIds": [S.roles[role]]})

    def test_06_database_as_the_admin_session_sets_it_up(self) -> None:
        """apps/sso/sql/shortlink.sql as role logto, twice (safe to run
        again), then the password the admin would reset in the Neon console."""
        for _ in range(2):
            psql((SSO_DIR / "sql" / "shortlink.sql").read_text())
        psql("alter role ppi_shortlink password :'pw';\n", {"pw": S.app_db_password})
        role = rows("select rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolinherit, rolconnlimit "
                    "from pg_roles where rolname = 'ppi_shortlink'")
        self.assertEqual(role, [{"rolsuper": False, "rolcreatedb": False, "rolcreaterole": False, "rolbypassrls": False,
                                 "rolinherit": False, "rolconnlimit": 3}])
        self.assertEqual(rows("select roleid::regrole::text from pg_auth_members where member = 'ppi_shortlink'::regrole"), [])

    # ------------------------------------------- first deploy, no app ID --
    def test_07_before_the_app_id_is_set_redirects_work(self) -> None:
        """The first Release run deploys before the admin sets
        SHORTLINK_APP_ID: redirects work, the API answers not_ready."""
        psql("insert into shortlink.links (code, target, creator_id) values ('awal', 'https://example.test/awal', :'u');\n",
             {"u": S.users["fake-board"]})
        start_app(SHORTLINK_APP_ID=None)  # type: ignore[arg-type]
        self.assertIn('"signIn":false', logs(WEB))
        status, headers, _ = web("/awal")
        self.assertEqual(status, 302)
        self.assertEqual(headers["location"], "https://example.test/awal")
        status, _, body = api(None)
        self.assertEqual((status, body), (503, {"error": "not_ready"}))
        status, _, body = web("/config.json")
        self.assertIsNone(json.loads(body)["appId"])

    def test_08_app_starts_with_sign_in(self) -> None:
        start_app()
        self.assertIn('"signIn":true', logs(WEB))

    # ------------------------------------------------------ access rules --
    def test_10_every_role_may_use_the_app(self) -> None:
        for role in ROLES:
            jwt = member_token(f"fake-{role}")
            self.assertIn("app:shortlink", claims(jwt)["scope"].split(), role)
            status, _, _ = api(jwt)
            self.assertEqual(status, 200, role)

    def test_11_waiting_accounts_are_refused(self) -> None:
        jwt = member_token("fake-waiting")
        self.assertNotIn("app:shortlink", claims(jwt).get("scope", "").split())
        self.assertEqual(api(jwt)[0], 403)
        self.assertEqual(api(jwt, payload={"target": "https://example.test/"})[0], 403)

    def test_12_tokens_for_other_apps_and_no_token_are_refused(self) -> None:
        other = member_token("fake-student", client_id=S.other_spa_id)
        self.assertIn("app:shortlink", claims(other)["scope"].split())
        self.assertEqual(api(other)[0], 401)
        self.assertEqual(api(S.mgmt_token)[0], 401)
        self.assertEqual(api("not.a.token")[0], 401)
        status, headers, _ = api(None)
        self.assertEqual(status, 401)
        self.assertEqual(headers.get("www-authenticate"), "Bearer")
        self.assertEqual(api(None, payload={"target": "https://example.test/"})[0], 401)
        self.assertEqual(api(None, "/api/links/awal", method="DELETE")[0], 401)
        self.assertEqual(api(None, headers={"Cookie": "token=fake"})[0], 401, "cookies are never read")

    def test_13_another_site_cannot_post(self) -> None:
        status, _, body = api("fake-student", payload={"target": "https://example.test/"}, headers={"Origin": "http://evil.test"})
        self.assertEqual((status, body), (403, {"error": "wrong_origin"}))

    # ------------------------------------------------------ making links --
    def test_20_random_and_custom_codes(self) -> None:
        status, body = create("fake-student", "https://example.test/acara?id=1")
        self.assertEqual(status, 201, body)
        link = body["link"]  # type: ignore[index]
        self.assertRegex(link["code"], r"^[a-z0-9]{6}$")
        self.assertEqual(link["target"], "https://example.test/acara?id=1")
        self.assertEqual(link["clicks"], 0)
        self.assertFalse(link["disabled"])
        status, body = create("fake-student", "https://example.test/rapat", "rapat-umum")
        self.assertEqual(status, 201, body)
        self.assertEqual(body["link"]["code"], "rapat-umum")  # type: ignore[index]
        stored = rows("select creator_id, clicks, disabled_at from shortlink.links where code = 'rapat-umum'")
        self.assertEqual(stored, [{"creator_id": S.users["fake-student"], "clicks": 0, "disabled_at": None}])

    def test_21_first_come_first_served(self) -> None:
        status, body = create("fake-alumni", "https://example.test/lain", "rapat-umum")
        self.assertEqual((status, body), (409, {"error": "taken"}))

    def test_22_refused_input(self) -> None:
        cases = [
            ({"target": "ftp://example.test/x"}, 400, {"error": "invalid_link", "reason": "scheme"}),
            ({"target": "javascript:alert(1)"}, 400, {"error": "invalid_link", "reason": "scheme"}),
            ({"target": "https://user:pw@example.test/"}, 400, {"error": "invalid_link", "reason": "credentials"}),
            ({"target": "https://example.test/" + "a" * 500}, 400, {"error": "invalid_link", "reason": "tooLong"}),
            ({"target": f"{PUBLIC_URL}/rapat-umum"}, 400, {"error": "invalid_link", "reason": "ownDomain"}),
            ({"target": "https://example.test/", "code": "ab"}, 400, {"error": "invalid_code"}),
            ({"target": "https://example.test/", "code": "-ab"}, 400, {"error": "invalid_code"}),
            ({"target": "https://example.test/", "code": "a_b"}, 400, {"error": "invalid_code"}),
            # The page turns codes into lower case before sending them.
            ({"target": "https://example.test/", "code": "Rapat"}, 400, {"error": "invalid_code"}),
            ({"target": "https://example.test/", "code": "admin"}, 400, {"error": "reserved"}),
            ({"target": "https://example.test/", "code": "api"}, 400, {"error": "reserved"}),
            ({"target": "https://example.test/", "creator_id": "someone"}, 400, {"error": "bad_request"}),
        ]
        for payload, want_status, want_body in cases:
            status, _, body = api("fake-alumni", payload=payload)
            self.assertEqual((status, body), (want_status, want_body), payload)
        status, _, body = api("fake-alumni", payload=None, method="POST", headers={"Content-Type": "text/plain"})
        self.assertEqual(status, 415)
        self.assertEqual(rows("select count(*)::int as n from shortlink.links where creator_id = :'u'", {"u": S.users["fake-alumni"]}),
                         [{"n": 0}])

    def test_23_twenty_new_links_a_day(self) -> None:
        for i in range(20):
            status, body = create("fake-alumni-network", f"https://example.test/batas/{i}")
            self.assertEqual(status, 201, (i, body))
        status, body = create("fake-alumni-network", "https://example.test/batas/21")
        self.assertEqual((status, body), (429, {"error": "limit"}))
        self.assertEqual(rows("select count(*)::int as n from shortlink.links where creator_id = :'u'",
                              {"u": S.users["fake-alumni-network"]}), [{"n": 20}])
        # Another member is not affected.
        self.assertEqual(create("fake-board", "https://example.test/papan")[0], 201)

    def test_24_my_links_lists_only_my_own(self) -> None:
        status, _, body = api("fake-student")
        self.assertEqual(status, 200)
        codes = sorted(link["code"] for link in body["links"])  # type: ignore[index]
        self.assertEqual(len(codes), 2)
        self.assertIn("rapat-umum", codes)
        for link in body["links"]:  # type: ignore[index]
            self.assertEqual(sorted(link), ["clicks", "code", "createdAt", "disabled", "target"])

    # ---------------------------------------------------------- visiting --
    def test_30_redirect_counts_clicks_only(self) -> None:
        for path in ("/rapat-umum", "/RAPAT-UMUM", "/rapat-umum?utm=x"):
            status, headers, body = web(path)
            self.assertEqual(status, 302, path)
            self.assertEqual(headers["location"], "https://example.test/rapat")
            self.assertEqual(headers["cache-control"], "no-store")
            self.assertEqual(body, b"")
        status, headers, _ = web("/rapat-umum", "HEAD")
        self.assertEqual(status, 302)
        self.assertEqual(rows("select clicks from shortlink.links where code = 'rapat-umum'"), [{"clicks": 3}])
        status, _, body = api("fake-student")
        self.assertIn({"code": "rapat-umum", "clicks": 3}, [{"code": l["code"], "clicks": l["clicks"]} for l in body["links"]])  # type: ignore[index]

    def test_31_unknown_codes_get_the_404_page(self) -> None:
        for path in ("/tidak-ada", "/zz", "/admin", "/a/b", "/%00"):
            status, headers, body = web(path)
            self.assertIn(status, (404, 400), path)
            if status == 404:
                self.assertIn(NOT_FOUND.encode(), body, path)
                self.assertTrue(headers["content-type"].startswith("text/html"), path)

    def test_32_visits_need_no_sign_in_and_set_no_cookie(self) -> None:
        status, headers, _ = web("/rapat-umum", headers={"Cookie": "x=y"})
        self.assertEqual(status, 302)
        self.assertNotIn("set-cookie", headers)

    # ---------------------------------------------------------- deleting --
    def test_40_only_the_creator_can_delete(self) -> None:
        status, _, body = api("fake-alumni", "/api/links/rapat-umum", method="DELETE")
        self.assertEqual((status, body), (404, {"error": "not_found"}))
        self.assertEqual(web("/rapat-umum")[0], 302)
        status, _, _ = api("fake-student", "/api/links/rapat-umum", method="DELETE")
        self.assertEqual(status, 204)

    def test_41_a_deleted_link_keeps_only_its_code(self) -> None:
        self.assertEqual(rows("select code, target, creator_id, created_at, clicks, disabled_at, disabled_reason "
                              "from shortlink.links where code = 'rapat-umum'"),
                         [{"code": "rapat-umum", "target": None, "creator_id": None, "created_at": None, "clicks": None,
                           "disabled_at": None, "disabled_reason": None}])
        status, _, body = web("/rapat-umum")
        self.assertEqual(status, 404)
        self.assertIn(NOT_FOUND.encode(), body)
        self.assertEqual(create("fake-alumni", "https://example.test/baru", "rapat-umum"), (409, {"error": "taken"}))
        self.assertEqual(create("fake-student", "https://example.test/baru", "rapat-umum"), (409, {"error": "taken"}))
        status, _, body = api("fake-student", "/api/links/rapat-umum", method="DELETE")
        self.assertEqual(status, 404)
        status, _, body = api("fake-student")
        self.assertNotIn("rapat-umum", [link["code"] for link in body["links"]])  # type: ignore[index]

    # ----------------------------------------------- disabled by the IT team --
    def test_50_a_disabled_link_stops_working(self) -> None:
        """What the IT panel does (apps/it, role ppi_it_panel): here as logto."""
        self.assertEqual(create("fake-student", "https://example.test/spam", "spam-link")[0], 201)
        psql("update shortlink.links set disabled_at = now(), disabled_reason = 'Tautan penipuan (contoh)' where code = 'spam-link';\n")
        status, _, body = web("/spam-link")
        self.assertEqual(status, 404)
        self.assertIn(NOT_FOUND.encode(), body)
        self.assertEqual(rows("select clicks from shortlink.links where code = 'spam-link'"), [{"clicks": 0}])
        status, _, body = api("fake-student")
        mine = {link["code"]: link for link in body["links"]}  # type: ignore[index]
        self.assertTrue(mine["spam-link"]["disabled"])
        self.assertNotIn("reason", json.dumps(mine["spam-link"]))

    def test_51_the_creator_cannot_undo_it(self) -> None:
        # Deleting is allowed (it keeps only the code, so it stays dead).
        status, _, _ = api("fake-student", "/api/links/spam-link", method="DELETE")
        self.assertEqual(status, 204)
        self.assertEqual(rows("select target, disabled_at from shortlink.links where code = 'spam-link'"),
                         [{"target": None, "disabled_at": None}])
        self.assertEqual(web("/spam-link")[0], 404)

    def test_52_re_enabled_link_works_again(self) -> None:
        self.assertEqual(create("fake-board", "https://example.test/kembali", "kembali")[0], 201)
        psql("update shortlink.links set disabled_at = now(), disabled_reason = 'Salah (contoh)' where code = 'kembali';\n")
        self.assertEqual(web("/kembali")[0], 404)
        psql("update shortlink.links set disabled_at = null, disabled_reason = null where code = 'kembali';\n")
        self.assertEqual(web("/kembali")[0], 302)

    # ---------------------------------------- what the app role may not do --
    def test_55_the_app_role_has_only_its_rights(self) -> None:
        refused = [
            "delete from shortlink.links where code = 'kembali';",
            "update shortlink.links set target = 'https://example.test/lain' where code = 'kembali';",
            "update shortlink.links set disabled_at = null, disabled_reason = null where code = 'kembali';",
            "update shortlink.links set creator_id = null where code = 'kembali';",
            "update shortlink.links set clicks = 0 where code = 'kembali';",
            "insert into shortlink.links (code, target, creator_id, clicks) values ('curang', 'https://example.test/', null, 99);",
            "insert into shortlink.links (code, target, created_at) values ('curang', 'https://example.test/', now() - interval '2 days');",
            "truncate shortlink.links;",
            "select id from public.users limit 1;",
            "select * from public.oidc_model_instances limit 1;",
            "create table shortlink.extra (x int);",
            "create table public.extra (x int);",
        ]
        for sql in refused:
            res = psql(sql, user="ppi_shortlink", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
        self.assertEqual(rows("select clicks, target from shortlink.links where code = 'kembali'"),
                         [{"clicks": 1, "target": "https://example.test/kembali"}])
        self.assertEqual(rows("select 1 from shortlink.links where code = 'curang'"), [])
        # delete_link only deletes the caller's own link.
        res = psql("select shortlink.delete_link('kembali', :'u');\n", {"u": S.users["fake-student"]}, user="ppi_shortlink")
        self.assertEqual(res.stdout.strip(), "f")
        self.assertEqual(web("/kembali")[0], 302)

    # ------------------------------------------------- account deleted --
    def test_60_links_keep_working_when_the_account_is_deleted(self) -> None:
        self.assertEqual(create("fake-leaver", "https://example.test/warisan", "warisan")[0], 201)
        mgmt("DELETE", f"/users/{S.users['fake-leaver']}")
        self.assertEqual(rows("select creator_id, target from shortlink.links where code = 'warisan'"),
                         [{"creator_id": None, "target": "https://example.test/warisan"}])
        self.assertEqual(web("/warisan")[0], 302)

    # ------------------------------------------------------------ the app --
    def test_70_page_config_and_headers(self) -> None:
        for path in ("/", "/callback?code=fake&state=fake"):
            status, headers, body = web(path)
            self.assertEqual(status, 200, path)
            self.assertIn(b'<script type="module" src="/app.js">', body)
            self.assertIn(b'<link rel="icon" type="image/svg+xml" href="/brand/ppi-8bit-sky-blue.svg">', body)
            # The design foundation: theme first, then ppi.css, then the app's
            # styles; the official logo in the header (docs/design.md).
            self.assertIn(b'<script src="/ui/theme.js"></script>', body)
            self.assertLess(body.index(b"/ui/theme.js"), body.index(b"/ui/ppi.css"))
            self.assertLess(body.index(b"/ui/ppi.css"), body.index(b"/style.css"))
            self.assertIn(b'<img src="/brand/ppi-logo-main.svg" alt="PPI Irlandia" width="27" height="40">', body)
            self.assertIn(b"Kembali ke platform", body)
            self.assertIn("Link pendek bersifat publik".encode(), body)
            csp = headers["content-security-policy"]
            self.assertIn("default-src 'none'", csp)
            self.assertIn("script-src 'self';", csp)
            self.assertIn(f"connect-src 'self' {ENDPOINT};", csp)
            self.assertIn("font-src 'self'", csp)
            self.assertNotIn("unsafe", csp)
            self.assertEqual(headers["x-frame-options"], "DENY")
            self.assertNotIn("set-cookie", headers)
        status, _, body = web("/config.json")
        self.assertEqual(json.loads(body), {"endpoint": ENDPOINT, "appId": S.app_id, "resource": S.resource,
                                            "platformUrl": PLATFORM_URL})
        status, _, body = web("/app.js")
        self.assertEqual(status, 200)
        self.assertGreater(len(body), 10_000)
        self.assertEqual(web("/style.css")[0], 200)
        status, headers, body = web("/brand/ppi-8bit-sky-blue.svg")
        self.assertEqual((status, headers["content-type"]), (200, "image/svg+xml"))
        self.assertTrue(body.startswith(b"<svg"))
        # The design files come from the image (assets/ui), checked at start.
        for path, kind in (("/ui/ppi.css", "text/css"), ("/ui/theme.js", "text/javascript"),
                           ("/ui/fonts/inter-400.woff2", "font/woff2"), ("/ui/icons/info.svg", "image/svg+xml")):
            status, headers, body = web(path)
            self.assertEqual(status, 200, path)
            self.assertTrue(headers["content-type"].startswith(kind), path)
            self.assertGreater(len(body), 100, path)
        status, headers, body = web("/brand/ppi-logo-main.svg")
        self.assertEqual((status, headers["content-type"]), (200, "image/svg+xml"))
        self.assertEqual(headers["content-security-policy"],
                         "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
        self.assertTrue(body.lstrip().startswith(b"<"))
        # Only the listed files: no notes, checksums or image paths.
        for path in ("/ui/README.md", "/ui/fonts/SHA256SUMS", "/ui/fonts/OFL-inter.txt",
                     "/assets/ui/ppi.css"):
            self.assertEqual(web(path)[0], 404, path)
        status, headers, body = web("/tidak-ada-kode")
        self.assertEqual(status, 404)
        self.assertIn(b'<html lang="id" data-theme="auto">', body)
        self.assertIn(b'src="/brand/ppi-logo-main.svg"', body)
        self.assertNotIn(b"<script", body)
        self.assertIn("font-src 'self'", headers["content-security-policy"])
        self.assertEqual(web("/", "POST")[0], 405)
        status, headers, _ = web("/", headers={"X-Forwarded-Proto": "http"})
        self.assertEqual(status, 301)
        self.assertEqual(headers["location"], f"{PUBLIC_URL}/")

    def test_71_sign_in_redirect_is_registered(self) -> None:
        query = urllib.parse.urlencode({
            "client_id": S.app_id, "redirect_uri": "http://evil.test/callback", "response_type": "code",
            "scope": "openid profile app:shortlink", "resource": S.resource,
            "code_challenge": "x" * 43, "code_challenge_method": "S256", "state": "fake-state",
        })
        _, headers, _ = sso(f"/oidc/auth?{query}")
        self.assertNotIn("evil.test", headers.get("location", ""))
        _, headers, _ = sso("/oidc/token", "POST", {"Origin": PUBLIC_URL, "Content-Type": "application/x-www-form-urlencoded"},
                            form({"grant_type": "refresh_token", "client_id": S.app_id, "refresh_token": "fake-refresh-token"}))
        self.assertEqual(headers.get("access-control-allow-origin"), PUBLIC_URL)

    def test_72_runs_as_non_root_with_read_only_code(self) -> None:
        self.assertNotEqual(docker("exec", WEB, "id", "-u").stdout.strip(), "0")
        for path in ("/app/server/index.js", "/app/dist/app.js", "/app/web/index.html", "/app/web/link.js",
                     "/assets/brand/ppi-8bit-sky-blue.svg", "/assets/brand/ppi-logo-main.svg",
                     "/assets/ui/ppi.css", "/assets/ui/theme.js", "/assets/ui/fonts/inter-400.woff2",
                     "/assets/ui/icons/info.svg"):
            self.assertNotEqual(docker("exec", WEB, "test", "-w", path, check=False).returncode, 0, path)
        self.assertNotEqual(docker("exec", WEB, "sh", "-c", "command -v npm", check=False).returncode, 0, "npm is in the image")

    def test_73_no_links_accounts_or_tokens_in_logs(self) -> None:
        """No targets, codes, account IDs or visitor addresses (notice v1.7
        section 5; Cloud Run's request log is excluded by the admin)."""
        text = logs(WEB)
        for user_id in S.users.values():
            self.assertNotIn(user_id, text)
        for target in S.targets + ["example.test"]:
            self.assertNotIn(target, text)
        for code in ("rapat-umum", "spam-link", "kembali", "warisan", "awal"):
            self.assertNotIn(code, text)
        self.assertNotIn("eyJ", text)  # no JWT
        self.assertNotIn(S.app_db_password, text)
        for event in ("link_created", "link_deleted", "link_refused", "token_rejected"):
            self.assertIn(f'"event":"{event}"', text)

    def test_74_stops_quickly(self) -> None:
        started = time.time()
        docker("stop", "-t", "15", WEB)
        self.assertLess(time.time() - started, 11, "must stop within Cloud Run's 10 s")
        self.assertEqual(docker("inspect", "-f", "{{.State.ExitCode}}", WEB).stdout.strip(), "0", logs(WEB)[-2000:])

    def test_75_bad_settings_refuse_to_start(self) -> None:
        wrong_role = json.dumps({"dbUrl": f"postgresql://logto:{S.db_password}@{DB_HOST}:5432/logto?sslmode=disable"})
        for change, message in (({"SHORTLINK_APP_ID": "Not An Id"}, "SHORTLINK_APP_ID must be the Logto application ID"),
                                ({"LOGTO_ENDPOINT": "http://sso.example.com"}, "LOGTO_ENDPOINT must use https://"),
                                ({"SHORTLINK_CONFIG": wrong_role}, "SHORTLINK_CONFIG.dbUrl must use the role ppi_shortlink"),
                                ({"SHORTLINK_CONFIG": ""}, "SHORTLINK_CONFIG is not set")):
            env = {**S.env, **change}
            args = ["run", "--rm"]
            for key in env:
                args += ["-e", key]
            res = docker(*args, SHORTLINK_IMAGE, env={**os.environ, **env}, check=False, timeout=60)
            self.assertNotEqual(res.returncode, 0, change)
            self.assertIn(message, res.stderr)
            self.assertNotIn(S.db_password, res.stdout + res.stderr)


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2, failfast=True).result
    for note in S.notes:
        print("note:", note)
    sys.exit(0 if result.wasSuccessful() else 1)
