#!/usr/bin/env python3
"""End-to-end tests for the PPI Irlandia link pages (apps/tree).

Runs the real pieces together: PostgreSQL 17 with the schema tree and the
role ppi_tree (apps/sso/sql/tree.sql, run as the admin session runs it), the
pinned Logto image the way the SSO deploys it (apps/sso/scripts/render_env.sh),
and the tree image built from apps/tree with the settings from
deploy/env.yaml, the one secret TREE_CONFIG and TREE_APP_ID (what the admin
sets on Cloud Run, docs/setup.md). Logto gets the API resource "PPI Platform
apps", its permissions and the five roles exactly as
apps/sso/config/logto.yaml lists them, and the Single page app "PPI Tree".

Member tokens for the API calls come from Logto's token exchange (a
test-only switch on the test apps). The token is issued by the same code path
and carries the same claims and role-filtered permissions. Production keeps
token exchange off (logto.yaml). The design checks (test_66) sign made-up
members in through Logto's own sign-in page in headless Chrome
(tests/e2e/screens.mjs); on a computer without Chrome that test is skipped
(CI has one).

What the IT panel does (reserve a name, hide a page) and the passing of time
(the 30-day and 90-day rules) are done here with SQL as role logto, the owner
of the tables; the IT panel's own tests (apps/it) cover its role.

Every value here is made up: *.test host names, example.test links, fake
user and page names, random passwords made for this run. Run with
tests/run.sh (needs docker, yq or PyYAML and Python 3.10+). Tests run in
order and share one set of containers.
"""

from __future__ import annotations

import base64
import http.client
import json
import os
import secrets
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.parse
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP_DIR = HERE.parent.parent
SSO_DIR = APP_DIR.parent / "sso"
ASSETS_DIR = APP_DIR.parent.parent / "assets"
SCREENS_TOOL = HERE / "screens.mjs"

PG_IMAGE = "docker.io/library/postgres:17.12-alpine3.25@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325"
TREE_IMAGE = os.environ.get("TREE_IMAGE", "ppi-tree:ci")


def _logto_image() -> str:
    for line in (SSO_DIR / "deploy" / "image.txt").read_text().splitlines():
        if line.strip() and not line.startswith("#"):
            return line.strip()
    raise AssertionError("apps/sso/deploy/image.txt has no image")


LOGTO_IMAGE = _logto_image()

NET = "ppitr-net"
DB = "ppitr-db"
SSO = "ppitr-sso"
WEB = "ppitr-web"
SSO_PORT = 18480
WEB_PORT = 18490
# Inside the docker network the containers reach each other by these names,
# on the container port 8080 (the database on 5432). From the host we connect
# to 127.0.0.1 and send the same Host header.
SSO_HOST = "sso.test:8080"
WEB_HOST = "tree.test:8080"
DB_HOST = "db.test"  # settings.js allows sslmode=disable only on *.test
ENDPOINT = f"http://{SSO_HOST}"
PUBLIC_URL = f"http://{WEB_HOST}"
PLATFORM_URL = "http://platform.test:8080"
MGMT_RESOURCE = "https://default.logto.app/api"
TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange"
START_TIMEOUT = 300
READY = '"event":"ready"'
ROLES = ("student", "alumni", "alumni-network", "board", "it")
# The approved 404 page (web/not-found.html) and words of web/labels.js.
NOT_FOUND = "Halaman tidak ditemukan."
OFFICIAL = "Halaman resmi PPI Irlandia"
CONSENT_VERSION = "1.8"
PUBLIC_CSP = "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
# The design foundation (assets/ui, docs/design.md): the page background and
# the focus ring in the light and the dark theme, and the theme button label,
# which names the theme it switches to (approved wording).
LOGO_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"
BG = {"light": "rgb(255, 239, 224)", "dark": "rgb(31, 29, 21)"}
FOCUS = {"light": "rgb(52, 74, 0)", "dark": "rgb(229, 193, 96)"}
THEME_LABEL = {"light": "Mode gelap", "dark": "Mode terang"}
WIDTHS = (360, 768, 1280)
THEMES = ("light", "dark")
LOGOS = ("coral", "tangerine", "sunshine", "lime", "mint", "teal", "indigo", "violet", "magenta", "pink")
PAGE_KEYS = sorted(["id", "name", "kind", "displayName", "bio", "logo", "consentVersion", "consentAt", "handleChangedAt",
                    "createdAt", "updatedAt", "hidden", "hiddenAt", "hiddenReason", "links"])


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
    links: dict[str, int] = {}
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


def member_token(user: str, client_id: str | None = None, scopes: str = "app:tree") -> str:
    """An access token for a fake member, as the editor would get it."""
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


def api(user_or_token: str | None, path: str = "/api/me", payload: object | None = None, method: str | None = None,
        headers: dict | None = None, raw: bytes | None = None) -> tuple[int, dict, object]:
    """A call to the API as the editor makes it (JSON with the editor's
    Origin on PUT, POST and DELETE)."""
    h: dict[str, str] = {}
    if user_or_token:
        jwt = token(user_or_token) if user_or_token in S.users else user_or_token
        h["Authorization"] = f"Bearer {jwt}"
    body = raw
    if payload is not None:
        h["Content-Type"] = "application/json"
        body = json.dumps(payload).encode()
    verb = method or ("PUT" if body is not None else "GET")
    if verb in ("PUT", "POST", "DELETE"):
        h["Origin"] = PUBLIC_URL
    h.update(headers or {})
    status, res_headers, data = request(WEB_PORT, WEB_HOST, path, verb, h, body)
    return status, res_headers, (json.loads(data) if data[:1] in (b"{", b"[") else data)


def page(display_name: str, links: list[dict], bio: str = "", logo: str = "teal", consent: bool | None = None) -> dict:
    body: dict[str, object] = {"displayName": display_name, "bio": bio, "logo": logo, "links": links}
    if consent is not None:
        body["consent"] = consent
    return body


def save(user: str, name: str, body: dict) -> tuple[int, object]:
    status, _, answer = api(user, f"/api/pages/{name}", body, method="PUT")
    return status, answer


def mine(user: str) -> dict:
    status, _, body = api(user)
    assert status == 200, (status, body)
    return body  # type: ignore[return-value]


def handle(user: str, name: str) -> tuple[int, object]:
    status, _, body = api(user, "/api/handle", {"name": name}, method="POST")
    return status, body


def link(n: int) -> dict:
    return {"title": f"Fake link {n}", "url": f"https://example.test/link/{n}"}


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
    service (TREE_APP_ID) and the secret (TREE_CONFIG)."""
    env = yaml_to_dict((APP_DIR / "deploy" / "env.yaml").read_text())
    env.update(LOGTO_ENDPOINT=ENDPOINT, PUBLIC_URL=PUBLIC_URL, PLATFORM_URL=PLATFORM_URL, TREE_APP_ID=S.app_id)
    env["TREE_CONFIG"] = json.dumps({
        "dbUrl": f"postgresql://ppi_tree:{S.app_db_password}@{DB_HOST}:5432/logto?sslmode=disable",
    })
    env.update(overrides)
    return {k: v for k, v in env.items() if v is not None}


def start_app(**overrides: str) -> None:
    run("docker", "rm", "-f", "-v", WEB, check=False)
    S.env = app_env(**overrides)
    start_container(WEB, TREE_IMAGE, S.env, WEB_PORT, "tree.test")
    wait_for(WEB, READY)


def logto_config() -> dict:
    return yaml_load((SSO_DIR / "config" / "logto.yaml").read_text())


def cleanup() -> None:
    for name in (WEB, SSO, DB):
        run("docker", "rm", "-f", "-v", name, check=False)
    run("docker", "network", "rm", NET, check=False)


# ------------------------------------------------------------------ tests --
class TreeTests(unittest.TestCase):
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
        self.assertIn("app:tree", names)
        for name in names:
            scope = mgmt("POST", f"/resources/{S.resource_id}/scopes", {"name": name, "description": f"Test {name}"})
            S.scopes[name] = scope["id"]  # type: ignore[index]

    def test_03_roles_as_in_logto_yaml(self) -> None:
        """All five roles get the app (task #tree); unverified accounts have
        no role and so no tile."""
        roles = {r["name"]: r for r in logto_config()["roles"]}
        self.assertEqual(sorted(roles), sorted(ROLES))
        for name in ROLES:
            perms = roles[name].get("permissions", {}).get(S.resource, [])
            self.assertIn("app:tree", perms, f"{name} must get the link pages")
            role = mgmt("POST", "/roles", {"name": name, "description": f"Fake {name} role", "type": "User",
                                           "scopeIds": [S.scopes[p] for p in perms]})
            S.roles[name] = role["id"]  # type: ignore[index]

    def test_04_single_page_apps(self) -> None:
        wanted = next(a for a in logto_config()["applications"] if a["name"] == "PPI Tree")
        self.assertEqual(wanted["type"], "SPA")
        self.assertEqual(wanted["redirectUris"], ["https://tree.ppiirlandia.com/callback"])
        self.assertEqual(wanted["postLogoutRedirectUris"], ["https://tree.ppiirlandia.com/"])

        def spa(name: str) -> str:
            app = mgmt("POST", "/applications", {
                "name": name,
                "type": "SPA",
                "oidcClientMetadata": {"redirectUris": [f"{PUBLIC_URL}/callback"], "postLogoutRedirectUris": [f"{PUBLIC_URL}/"]},
                # Test only (see module docstring). Off in production.
                "customClientMetadata": {"allowTokenExchange": True, "alwaysIssueRefreshToken": True},
            })
            return app["id"]  # type: ignore[index,return-value]

        S.app_id = spa("PPI Tree")
        S.other_spa_id = spa("Some other app")

    def test_05_fake_members(self) -> None:
        # fake-waiting: an account waiting for verification has no role yet.
        # fake-leaver: has a personal page and manages an organisation page;
        #   deleted later (test_60).
        # fake-newcomer: takes a freed handle (test_43).
        people = [(f"fake-{r}", r) for r in ROLES] + [("fake-waiting", None), ("fake-leaver", "student"),
                                                     ("fake-newcomer", "alumni")]
        for user, role in people:
            created = mgmt("POST", "/users", {"username": user.replace("-", "_") + secrets.token_hex(2)})
            S.users[user] = created["id"]  # type: ignore[index]
            if role:
                mgmt("POST", f"/users/{S.users[user]}/roles", {"roleIds": [S.roles[role]]})

    def test_06_database_as_the_admin_session_sets_it_up(self) -> None:
        """apps/sso/sql/tree.sql as role logto, twice (safe to run again),
        then the password the admin would reset in the Neon console. The
        IT panel, backup and clean-up files are not part of this app's test
        (apps/sso test_47 and apps/it run them after tree.sql)."""
        for i in range(2):
            res = psql((SSO_DIR / "sql" / "tree.sql").read_text())
            self.assertIn("Done: the tree tables are ready", res.stdout)
            if i == 1:
                self.assertIn("Role ppi_tree exists; keeping its password.", res.stderr)
        psql("alter role ppi_tree password :'pw';\n", {"pw": S.app_db_password})
        role = rows("select rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolinherit, rolreplication, rolconnlimit "
                    "from pg_roles where rolname = 'ppi_tree'")
        self.assertEqual(role, [{"rolsuper": False, "rolcreatedb": False, "rolcreaterole": False, "rolbypassrls": False,
                                 "rolinherit": False, "rolreplication": False, "rolconnlimit": 3}])
        self.assertEqual(rows("select roleid::regrole::text from pg_auth_members where member = 'ppi_tree'::regrole"), [])
        self.assertEqual(rows("select count(*)::int as n from tree.names where kind = 'system'"), [{"n": 38}])

    # ------------------------------------------- first deploy, no app ID --
    def test_07_before_the_app_id_is_set_pages_work(self) -> None:
        """The first Release run deploys before the admin sets TREE_APP_ID:
        public pages work, the API answers not_ready. Unknown names get the
        approved 404 page, with no script allowed."""
        psql(
            "insert into tree.names (name, kind, owner_id) values ('fake-awal', 'handle', :'u');\n"
            "insert into tree.pages (name, kind, owner_id, display_name, logo, consent_version, consent_at)"
            " values ('fake-awal', 'personal', :'u', 'Fake Awal', 'coral', '1.8', now());\n"
            "insert into tree.links (page_id, position, title, url)"
            " select id, 1, 'Fake awal', 'https://example.test/awal' from tree.pages where name = 'fake-awal';\n",
            {"u": S.users["fake-board"]})
        start_app(TREE_APP_ID=None)  # type: ignore[arg-type]
        self.assertIn('"signIn":false', logs(WEB))
        status, headers, body = web("/fake-awal")
        self.assertEqual(status, 200)
        self.assertIn(b"Fake Awal", body)
        self.assertEqual(headers["content-security-policy"], PUBLIC_CSP)
        for path in ("/tidak-ada", "/zz", "/admin", "/api-x/y", "/go/abc", "/go/0"):
            status, headers, body = web(path)
            self.assertEqual(status, 404, path)
            self.assertIn(NOT_FOUND.encode(), body, path)
            self.assertTrue(headers["content-type"].startswith("text/html"), path)
            self.assertEqual(headers["content-security-policy"], PUBLIC_CSP, path)
            self.assertNotIn(b"<script", body, path)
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
            self.assertIn("app:tree", claims(jwt)["scope"].split(), role)
            status, _, body = api(jwt)
            self.assertEqual(status, 200, role)
            self.assertEqual(sorted(body), ["oldHandles", "org", "personal"], role)  # type: ignore[arg-type]
        self.assertEqual(mine("fake-student"), {"personal": None, "org": [], "oldHandles": []})
        self.assertEqual(mine("fake-board")["personal"]["name"], "fake-awal")

    def test_11_waiting_accounts_are_refused(self) -> None:
        jwt = member_token("fake-waiting")
        self.assertNotIn("app:tree", claims(jwt).get("scope", "").split())
        self.assertEqual(api(jwt)[:3:2], (403, {"error": "forbidden"}))
        self.assertEqual(api(jwt, "/api/pages/fake-tunggu", page("Fake", [], consent=True))[0], 403)
        self.assertEqual(rows("select count(*)::int as n from tree.names where name = 'fake-tunggu'"), [{"n": 0}])

    def test_12_tokens_for_other_apps_and_no_token_are_refused(self) -> None:
        other = member_token("fake-student", client_id=S.other_spa_id)
        self.assertIn("app:tree", claims(other)["scope"].split())
        self.assertEqual(api(other)[0], 401)
        self.assertEqual(api(S.mgmt_token)[0], 401)
        self.assertEqual(api("not.a.token")[0], 401)
        status, headers, _ = api(None)
        self.assertEqual(status, 401)
        self.assertEqual(headers.get("www-authenticate"), "Bearer")
        self.assertEqual(api(None, "/api/pages/fake-siswa", page("Fake", [], consent=True))[0], 401)
        self.assertEqual(api(None, "/api/pages/fake-awal", method="DELETE")[0], 401)
        self.assertEqual(api(None, "/api/handle", {"name": "fake-awal"}, method="POST")[0], 401)
        self.assertEqual(api(None, "/api/export")[0], 401)
        self.assertEqual(api(None, headers={"Cookie": "token=fake"})[0], 401, "cookies are never read")

    def test_13_another_site_cannot_write(self) -> None:
        for path, method, payload in (("/api/pages/fake-siswa", "PUT", page("Fake", [], consent=True)),
                                      ("/api/pages/fake-awal", "DELETE", None),
                                      ("/api/handle", "POST", {"name": "fake-lain"})):
            status, _, body = api("fake-board", path, payload, method=method, headers={"Origin": "http://evil.test"})
            self.assertEqual((status, body), (403, {"error": "wrong_origin"}), path)
        self.assertEqual(mine("fake-board")["personal"]["name"], "fake-awal")

    # -------------------------------------------------- making a page --
    def test_20_a_personal_page_needs_consent(self) -> None:
        body = page("Fake Siswa", [{"title": "Fake agenda", "url": "https://example.test/agenda"},
                                   {"title": "Fake blog", "url": "https://example.test/blog"}],
                    bio="Baris satu\nBaris dua")
        self.assertEqual(save("fake-student", "fake-siswa", body), (400, {"error": "consent_missing"}))
        self.assertEqual(save("fake-student", "fake-siswa", {**body, "consent": False}), (400, {"error": "consent_missing"}))
        self.assertEqual(rows("select count(*)::int as n from tree.names where owner_id = :'u'", {"u": S.users["fake-student"]}),
                         [{"n": 0}])
        status, answer = save("fake-student", "fake-siswa", {**body, "consent": True})
        self.assertEqual(status, 200, answer)
        mine_now = answer  # the answer is the new "mine"
        personal = mine_now["personal"]  # type: ignore[index]
        self.assertEqual(sorted(personal), PAGE_KEYS)
        self.assertEqual((personal["name"], personal["kind"], personal["displayName"], personal["bio"], personal["logo"]),
                         ("fake-siswa", "personal", "Fake Siswa", "Baris satu\nBaris dua", "teal"))
        self.assertEqual(personal["consentVersion"], CONSENT_VERSION)
        self.assertIsNotNone(personal["consentAt"])
        self.assertIsNone(personal["handleChangedAt"])
        self.assertFalse(personal["hidden"])
        self.assertEqual([(l["title"], l["url"], l["clicks"]) for l in personal["links"]],
                         [("Fake agenda", "https://example.test/agenda", 0), ("Fake blog", "https://example.test/blog", 0)])
        S.links["agenda"], S.links["blog"] = (l["id"] for l in personal["links"])
        stored = rows("select p.kind, p.owner_id, p.consent_version, p.consent_at is not null as consented, p.handle_changed_at,"
                      " n.kind as name_kind from tree.pages p join tree.names n using (name) where p.name = 'fake-siswa'")
        self.assertEqual(stored, [{"kind": "personal", "owner_id": S.users["fake-student"], "consent_version": CONSENT_VERSION,
                                   "consented": True, "handle_changed_at": None, "name_kind": "handle"}])

    def test_21_refused_input(self) -> None:
        good = page("Fake Alumni", [link(1)], consent=True)
        own = f"{PUBLIC_URL}/fake-siswa"
        cases = [
            ({**good, "displayName": "  "}, {"field": "displayName", "reason": "displayNameEmpty"}),
            ({**good, "displayName": "x" * 51}, {"field": "displayName", "reason": "displayNameTooLong"}),
            ({**good, "bio": "x" * 161}, {"field": "bio", "reason": "bioTooLong"}),
            ({**good, "logo": "sky-blue"}, {"field": "logo", "reason": "logo"}),
            ({**good, "links": [link(n) for n in range(21)]}, {"field": "links", "reason": "tooManyLinks"}),
            ({**good, "links": [{"title": "", "url": "https://example.test/"}]}, {"field": "link-0-title", "reason": "titleEmpty"}),
            ({**good, "links": [link(1), {"title": "x", "url": "javascript:alert(1)"}]}, {"field": "link-1-url", "reason": "scheme"}),
            ({**good, "links": [{"title": "x", "url": "ftp://example.test/x"}]}, {"field": "link-0-url", "reason": "scheme"}),
            ({**good, "links": [{"title": "x", "url": "https://user:pw@example.test/"}]}, {"field": "link-0-url", "reason": "credentials"}),
            ({**good, "links": [{"title": "x", "url": "https://example.test/" + "a" * 500}]}, {"field": "link-0-url", "reason": "tooLong"}),
            ({**good, "links": [{"title": "x", "url": own}]}, {"field": "link-0-url", "reason": "ownDomain"}),
        ]
        for body, extra in cases:
            self.assertEqual(save("fake-alumni", "fake-uji", body), (400, {"error": "invalid_page", **extra}), extra)
        for body in ({**good, "ownerId": "someone"}, {**good, "consent": "ya"}, [good]):
            status, _, answer = api("fake-alumni", "/api/pages/fake-uji", body, method="PUT")
            self.assertEqual((status, answer), (400, {"error": "bad_request"}), body)
        for name in ("ab", "-ab", "ab-", "a_b", "Fake-Uji", "x" * 31, "fake%2Duji"):
            self.assertEqual(save("fake-alumni", name, good), (400, {"error": "invalid_name"}), name)
        for name in ("admin", "api", "callback", "brand", "tree"):
            self.assertEqual(save("fake-alumni", name, good), (409, {"error": "name_system"}), name)
        status, _, _ = api("fake-alumni", "/api/pages/fake-uji", method="PUT", raw=b"{}", headers={"Content-Type": "text/plain"})
        self.assertEqual(status, 415)
        status, _, _ = api("fake-alumni", "/api/pages/fake-uji", method="PUT", raw=b"{not json",
                           headers={"Content-Type": "application/json"})
        self.assertEqual(status, 400)
        big = json.dumps({**good, "bio": "x" * 40_000}).encode()
        status, _, answer = api("fake-alumni", "/api/pages/fake-uji", method="PUT", raw=big, headers={"Content-Type": "application/json"})
        self.assertEqual((status, answer), (413, {"error": "too_large"}))
        self.assertEqual(rows("select count(*)::int as n from tree.names where owner_id = :'u'", {"u": S.users["fake-alumni"]}),
                         [{"n": 0}])

    def test_22_the_public_page_is_escaped_and_runs_no_script(self) -> None:
        body = page("<script>alert(1)</script>", [{"title": "<b>tebal</b>", "url": 'https://example.test/?a=1&b="2"'}],
                    bio='"><img src=x onerror=alert(1)>', logo="violet", consent=True)
        status, answer = save("fake-alumni", "fake-uji", body)
        self.assertEqual(status, 200, answer)
        S.links["uji"] = answer["personal"]["links"][0]["id"]  # type: ignore[index]
        status, headers, html = web("/fake-uji")
        self.assertEqual(status, 200)
        self.assertEqual(headers["content-type"], "text/html; charset=utf-8")
        self.assertEqual(headers["content-security-policy"], PUBLIC_CSP)
        self.assertEqual(headers["cache-control"], "no-cache")
        self.assertNotIn("set-cookie", headers)
        self.assertNotIn(b"<script", html)
        self.assertNotIn(b"<img src=x", html)
        self.assertNotIn(b"<b>", html)
        self.assertIn(b"&lt;script&gt;alert(1)&lt;/script&gt;", html)
        self.assertIn(b"&quot;&gt;&lt;img src=x onerror=alert(1)&gt;", html)
        self.assertIn(f'<a href="/go/{S.links["uji"]}" rel="nofollow noopener noreferrer">&lt;b&gt;tebal&lt;/b&gt;</a>'.encode(), html)
        self.assertNotIn(b"example.test", html, "links go through /go/<id>, never straight to the target")
        self.assertIn(b'src="/brand/ppi-8bit-violet.svg"', html)
        self.assertIn(b'<meta name="robots" content="noindex">', html)
        self.assertNotIn(OFFICIAL.encode(), html)
        self.assertIn(b"mailto:", html)  # "Laporkan"
        # A bio keeps its line breaks; a name in capitals opens the same page.
        status, _, html = web("/FAKE-SISWA")
        self.assertEqual(status, 200)
        self.assertIn(b"Baris satu<br>Baris dua", html)
        self.assertEqual(web("/fake-uji", "HEAD")[0], 200)

    def test_23_go_forwards_and_counts_clicks_only(self) -> None:
        agenda, blog = S.links["agenda"], S.links["blog"]
        for _ in range(2):
            status, headers, body = web(f"/go/{agenda}", headers={"Cookie": "x=y"})
            self.assertEqual(status, 302)
            self.assertEqual(headers["location"], "https://example.test/agenda")
            self.assertEqual(headers["cache-control"], "no-store")
            self.assertEqual(headers["referrer-policy"], "no-referrer")
            self.assertNotIn("set-cookie", headers)
            self.assertEqual(body, b"")
        status, headers, _ = web(f"/go/{agenda}", "HEAD")
        self.assertEqual((status, headers["location"]), (302, "https://example.test/agenda"))
        self.assertEqual(web(f"/go/{blog}")[0], 302)
        self.assertEqual(rows("select id, clicks from tree.links where id in (:a, :b) order by position",
                              {"a": str(agenda), "b": str(blog)}),
                         [{"id": agenda, "clicks": 2}, {"id": blog, "clicks": 1}])
        self.assertEqual([l["clicks"] for l in mine("fake-student")["personal"]["links"]], [2, 1])
        for path in ("/go/999999999", "/go/1x"):
            status, _, body = web(path)
            self.assertEqual(status, 404, path)
            self.assertIn(NOT_FOUND.encode(), body)

    def test_24_editing_keeps_link_ids_and_their_clicks(self) -> None:
        agenda, blog, other = S.links["agenda"], S.links["blog"], S.links["uji"]
        before = rows("select consent_at, updated_at from tree.pages where name = 'fake-siswa'")[0]
        body = page("Fake Siswa", [
            {"id": blog, "title": "Fake blog baru", "url": "https://example.test/blog-baru"},  # new link: clicks back to 0
            {"id": agenda, "title": "Fake acara", "url": "https://example.test/agenda"},  # same link: keeps its clicks
            {"id": other, "title": "Fake bukan milik saya", "url": "https://example.test/curang"},  # someone else's id: a new link
        ], bio="Baris satu\nBaris dua")
        status, answer = save("fake-student", "fake-siswa", body)
        self.assertEqual(status, 200, answer)
        got = answer["personal"]["links"]  # type: ignore[index]
        self.assertEqual([(l["id"], l["title"], l["clicks"]) for l in got[:2]], [(blog, "Fake blog baru", 0), (agenda, "Fake acara", 2)])
        self.assertNotIn(got[2]["id"], (agenda, blog, other))
        self.assertEqual(got[2]["clicks"], 0)
        # The other member's link is untouched.
        self.assertEqual(rows("select p.name, l.title, l.url from tree.links l join tree.pages p on p.id = l.page_id where l.id = :i",
                              {"i": str(other)}),
                         [{"name": "fake-uji", "title": "<b>tebal</b>", "url": "https://example.test/?a=1&b=%222%22"}])
        after = rows("select consent_at, updated_at from tree.pages where name = 'fake-siswa'")[0]
        self.assertEqual(after["consent_at"], before["consent_at"], "a save without consent keeps the first consent")
        self.assertNotEqual(after["updated_at"], before["updated_at"])
        # The public page shows the change at once (its cache entry is dropped).
        _, _, html = web("/fake-siswa")
        self.assertLess(html.index(b"Fake blog baru"), html.index(b"Fake acara"))

    def test_25_names_are_first_come_first_served(self) -> None:
        good = page("Fake Lain", [link(1)], consent=True)
        # Someone else's page.
        self.assertEqual(save("fake-newcomer", "fake-siswa", good), (409, {"error": "name_taken"}))
        self.assertEqual(save("fake-newcomer", "fake-awal", good), (409, {"error": "name_taken"}))
        # One personal page per member.
        self.assertEqual(save("fake-student", "fake-siswa-dua", good), (409, {"error": "has_page"}))
        self.assertEqual(mine("fake-student")["personal"]["displayName"], "Fake Siswa")
        self.assertEqual(rows("select count(*)::int as n from tree.names where name in ('fake-siswa-dua')"), [{"n": 0}])

    # ------------------------------------------------- changing a handle --
    def test_30_handle_change_forwards_the_old_handle(self) -> None:
        status, answer = handle("fake-student", "fake-siswa-baru")
        self.assertEqual(status, 200, answer)
        self.assertEqual(answer["personal"]["name"], "fake-siswa-baru")  # type: ignore[index]
        self.assertIsNotNone(answer["personal"]["handleChangedAt"])  # type: ignore[index]
        self.assertEqual([o["name"] for o in answer["oldHandles"]], ["fake-siswa"])  # type: ignore[index]
        self.assertEqual(rows("select kind, owner_id, blocked_until - now() between interval '89 days' and interval '90 days' as ninety"
                              " from tree.names where name = 'fake-siswa'"),
                         [{"kind": "old", "owner_id": S.users["fake-student"], "ninety": True}])
        status, headers, body = web("/fake-siswa")
        self.assertEqual((status, headers["location"], body), (302, "/fake-siswa-baru", b""))
        status, _, html = web("/fake-siswa-baru")
        self.assertEqual(status, 200)
        self.assertIn(b"Fake Siswa", html)
        # The link ids and clicks stay with the page.
        self.assertEqual(mine("fake-student")["personal"]["links"][1]["clicks"], 2)

    def test_31_handle_rules(self) -> None:
        # Once in 30 days.
        self.assertEqual(handle("fake-student", "fake-siswa-lagi"), (409, {"error": "too_soon"}))
        # The old handle is blocked for everybody else for 90 days.
        self.assertEqual(handle("fake-alumni", "fake-siswa"), (409, {"error": "name_taken"}))
        self.assertEqual(save("fake-newcomer", "fake-siswa", page("Fake", [], consent=True)), (409, {"error": "name_taken"}))
        self.assertEqual(handle("fake-alumni", "fake-awal"), (409, {"error": "name_taken"}))
        self.assertEqual(handle("fake-alumni", "login"), (409, {"error": "name_system"}))
        self.assertEqual(handle("fake-alumni", "A"), (400, {"error": "invalid_name"}))
        status, _, body = api("fake-alumni", "/api/handle", {"name": "fake-x", "owner": "y"}, method="POST")
        self.assertEqual((status, body), (400, {"error": "bad_request"}))
        # No page, no handle.
        self.assertEqual(handle("fake-alumni-network", "fake-jaringan"), (404, {"error": "no_page"}))
        self.assertEqual(mine("fake-alumni")["personal"]["name"], "fake-uji")

    def test_32_taking_an_old_handle_back_and_its_end(self) -> None:
        # 31 days later (time moved with SQL as the tables' owner).
        psql("update tree.pages set handle_changed_at = now() - interval '31 days' where name = 'fake-siswa-baru';\n")
        status, answer = handle("fake-student", "fake-siswa")
        self.assertEqual(status, 200, answer)
        self.assertEqual(answer["personal"]["name"], "fake-siswa")  # type: ignore[index]
        self.assertEqual([o["name"] for o in answer["oldHandles"]], ["fake-siswa-baru"])  # type: ignore[index]
        self.assertEqual(web("/fake-siswa")[0], 200)
        # 90 days later: the old handle no longer forwards and is free at once,
        # before the daily clean-up deletes it.
        psql("update tree.names set blocked_until = now() - interval '1 second' where name = 'fake-siswa-baru';\n")
        self.assertEqual(mine("fake-student")["oldHandles"], [])
        status, answer = save("fake-alumni-network", "fake-siswa-baru", page("Fake Jaringan", [link(2)], consent=True))
        self.assertEqual(status, 200, answer)
        self.assertEqual(rows("select kind, owner_id from tree.names where name = 'fake-siswa-baru'"),
                         [{"kind": "handle", "owner_id": S.users["fake-alumni-network"]}])
        status, _, html = web("/fake-siswa-baru")
        self.assertEqual(status, 200)
        self.assertIn(b"Fake Jaringan", html)

    # -------------------------------------------- organisation pages --
    def test_40_an_organisation_page_on_a_reserved_name(self) -> None:
        """IT reserves names (IT panel "Nama dicadangkan"); here as logto."""
        psql("insert into tree.names (name, assignee_id) values ('fake-ppi-galway', :'leaver'), ('fake-ppi-cork', :'board'),"
             " ('fake-ppi-sligo', null);\n", {"leaver": S.users["fake-leaver"], "board": S.users["fake-board"]})
        self.assertEqual(mine("fake-leaver"), {"personal": None, "org": [{"name": "fake-ppi-galway", "page": None}], "oldHandles": []})
        self.assertEqual(web("/fake-ppi-galway")[0], 404)
        # Only the assignee may make it; nobody may take a reserved name.
        good = page("Fake PPI Galway", [link(3)], logo="mint", consent=True)
        self.assertEqual(save("fake-alumni-network", "fake-ppi-galway", good), (409, {"error": "name_taken"}))
        self.assertEqual(save("fake-newcomer", "fake-ppi-sligo", good), (409, {"error": "name_taken"}))
        self.assertEqual(handle("fake-alumni", "fake-ppi-sligo"), (409, {"error": "name_taken"}))
        status, answer = save("fake-leaver", "fake-ppi-galway", good)
        self.assertEqual(status, 200, answer)
        org = answer["org"][0]["page"]  # type: ignore[index]
        self.assertEqual((org["kind"], org["consentVersion"], org["consentAt"]), ("org", None, None),
                         "organisation pages are PPI's: no consent is stored")
        self.assertIsNone(answer["personal"])  # type: ignore[index]
        status, _, html = web("/fake-ppi-galway")
        self.assertEqual(status, 200)
        self.assertIn(OFFICIAL.encode(), html)
        # Someone else cannot change or delete it.
        self.assertEqual(save("fake-alumni", "fake-ppi-galway", good), (409, {"error": "name_taken"}))
        status, _, body = api("fake-alumni", "/api/pages/fake-ppi-galway", method="DELETE")
        self.assertEqual((status, body), (404, {"error": "not_found"}))
        # The assignee may also have a personal page (never visited before test_60).
        status, answer = save("fake-leaver", "fake-pergi", page("Fake Pergi", [link(4)], consent=True))
        self.assertEqual(status, 200, answer)
        self.assertEqual(answer["personal"]["name"], "fake-pergi")  # type: ignore[index]
        self.assertEqual(rows("select owner_id, assignee_id from tree.names where name = 'fake-ppi-galway'"),
                         [{"owner_id": None, "assignee_id": S.users["fake-leaver"]}])

    def test_41_the_assignee_deletes_the_content_it_deletes_the_name(self) -> None:
        self.assertEqual(save("fake-board", "fake-ppi-cork", page("Fake PPI Cork", [link(5)]))[0], 200)
        self.assertEqual(web("/fake-ppi-cork")[0], 200)
        status, _, body = api("fake-board", "/api/pages/fake-ppi-cork", method="DELETE")
        self.assertEqual(status, 200, body)
        self.assertEqual(body["org"], [{"name": "fake-ppi-cork", "page": None}])  # type: ignore[index]
        self.assertEqual(body["personal"]["name"], "fake-awal", "the personal page stays")  # type: ignore[index]
        self.assertEqual(rows("select n.kind, p.id from tree.names n left join tree.pages p using (name) where n.name = 'fake-ppi-cork'"),
                         [{"kind": "reserved", "id": None}])
        self.assertEqual(web("/fake-ppi-cork")[0], 404)
        # A reserved name with a page cannot be deleted; without one IT can.
        res = psql("delete from tree.names where name = 'fake-ppi-galway';\n", check=False)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("a reserved name with a page cannot be deleted", res.stderr)
        psql("delete from tree.names where name in ('fake-ppi-cork', 'fake-ppi-sligo');\n")
        self.assertEqual(mine("fake-board")["org"], [])

    # ---------------------------------------------- hidden by the IT team --
    def test_45_a_hidden_page_and_its_links_stop_working(self) -> None:
        """What the IT panel does (apps/it, role ppi_it_panel): here as
        logto, on a page never visited (an IT change shows within the 60 s
        page cache of a running instance)."""
        status, answer = save("fake-it", "fake-tim-it", page("Fake Tim IT", [link(6)], consent=True))
        self.assertEqual(status, 200, answer)
        S.links["it"] = answer["personal"]["links"][0]["id"]  # type: ignore[index]
        psql("update tree.pages set hidden_at = now(), hidden_reason = 'Penyalahgunaan (contoh)' where name = 'fake-tim-it';\n")
        status, _, body = web("/fake-tim-it")
        self.assertEqual(status, 404)
        self.assertIn(NOT_FOUND.encode(), body)
        self.assertEqual(web(f"/go/{S.links['it']}")[0], 404)
        self.assertEqual(web(f"/go/{S.links['it']}", "HEAD")[0], 404)
        self.assertEqual(rows("select clicks from tree.links where id = :i", {"i": str(S.links["it"])}), [{"clicks": 0}])
        personal = mine("fake-it")["personal"]
        self.assertEqual((personal["hidden"], personal["hiddenReason"]), (True, "Penyalahgunaan (contoh)"))
        # The owner cannot undo it by saving.
        self.assertEqual(save("fake-it", "fake-tim-it", page("Fake Tim IT baru", [link(6)]))[0], 200)
        self.assertEqual(web("/fake-tim-it")[0], 404)
        self.assertTrue(mine("fake-it")["personal"]["hidden"])

    # ------------------------------------------------ export and delete --
    def test_50_export(self) -> None:
        status, headers, body = api("fake-student", "/api/export")
        self.assertEqual(status, 200)
        self.assertEqual(headers["content-disposition"], 'attachment; filename="ppi-tree-data.json"')
        self.assertEqual(headers["content-type"], "application/json; charset=utf-8")
        self.assertEqual(headers["cache-control"], "no-store")
        self.assertEqual(sorted(body), ["accountId", "exportedAt", "oldHandles", "organisationPages", "personalPage", "service"])  # type: ignore[arg-type]
        self.assertEqual((body["service"], body["accountId"]), ("tree.ppiirlandia.com", S.users["fake-student"]))  # type: ignore[index]
        self.assertEqual(body["personalPage"]["name"], "fake-siswa")  # type: ignore[index]
        self.assertEqual(body["personalPage"]["consentVersion"], CONSENT_VERSION)  # type: ignore[index]
        self.assertEqual(len(body["personalPage"]["links"]), 3)  # type: ignore[index]
        org = api("fake-leaver", "/api/export")[2]
        self.assertEqual([o["name"] for o in org["organisationPages"]], ["fake-ppi-galway"])  # type: ignore[index]
        status, _, body = api("fake-student", "/api/export", method="HEAD")
        self.assertEqual((status, body), (200, b""))

    def test_51_deleting_the_page_frees_its_handles_at_once(self) -> None:
        # One more change first, so there is an old handle too.
        psql("update tree.pages set handle_changed_at = now() - interval '31 days' where name = 'fake-siswa';\n")
        self.assertEqual(handle("fake-student", "fake-siswa-akhir")[0], 200)
        page_id = mine("fake-student")["personal"]["id"]
        # Not someone else's page, and not an old handle.
        self.assertEqual(api("fake-alumni", "/api/pages/fake-siswa-akhir", method="DELETE")[:3:2], (404, {"error": "not_found"}))
        self.assertEqual(api("fake-student", "/api/pages/fake-siswa", method="DELETE")[:3:2], (404, {"error": "not_found"}))
        self.assertEqual(api("fake-student", "/api/pages/admin", method="DELETE")[:3:2], (404, {"error": "not_found"}))
        status, _, body = api("fake-student", "/api/pages/fake-siswa-akhir", method="DELETE")
        self.assertEqual((status, body), (200, {"personal": None, "org": [], "oldHandles": []}))
        self.assertEqual(rows("select count(*)::int as n from tree.names where owner_id = :'u'", {"u": S.users["fake-student"]}), [{"n": 0}])
        self.assertEqual(rows("select count(*)::int as n from tree.pages where owner_id = :'u'", {"u": S.users["fake-student"]}), [{"n": 0}])
        self.assertEqual(rows("select count(*)::int as n from tree.links where page_id = :p", {"p": str(page_id)}), [{"n": 0}])
        for name in ("fake-siswa-akhir", "fake-siswa"):
            self.assertEqual(web(f"/{name}")[0], 404, name)
        self.assertEqual(web(f"/go/{S.links['agenda']}")[0], 404)
        self.assertEqual(api("fake-student", "/api/pages/fake-siswa-akhir", method="DELETE")[0], 404)
        # Free at once: another member takes the old handle.
        status, answer = save("fake-newcomer", "fake-siswa", page("Fake Pendatang", [link(7)], consent=True))
        self.assertEqual(status, 200, answer)
        status, _, html = web("/fake-siswa")
        self.assertEqual(status, 200)
        self.assertIn(b"Fake Pendatang", html)
        self.assertNotIn(b"Fake Siswa", html)

    # ---------------------------------------- what the app role may not do --
    def test_55_the_app_role_cannot_write_tables(self) -> None:
        refused = [
            "insert into tree.names (name, kind, owner_id) values ('fake-curang', 'handle', 'x');",
            "insert into tree.names (name) values ('fake-curang');",
            "update tree.names set assignee_id = null where name = 'fake-ppi-galway';",
            "delete from tree.names where kind = 'system';",
            "update tree.pages set hidden_at = null, hidden_reason = null where name = 'fake-tim-it';",
            "update tree.pages set display_name = 'Diubah' where name = 'fake-uji';",
            "delete from tree.pages where name = 'fake-uji';",
            "insert into tree.links (page_id, position, title, url) select id, 9, 'x', 'https://example.test/' from tree.pages limit 1;",
            "update tree.links set clicks = 999;",
            "truncate tree.links;",
            "select tree.lock_account('x');",
            "select id from public.users limit 1;",
            "select * from public.oidc_model_instances limit 1;",
            "create table tree.extra (x int);",
            "create table public.extra (x int);",
        ]
        for sql in refused:
            res = psql(sql, user="ppi_tree", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
        self.assertEqual(rows("select display_name, hidden_at is not null as hidden from tree.pages where name in ('fake-uji', 'fake-tim-it')"
                              " order by name"),
                         [{"display_name": "Fake Tim IT baru", "hidden": True}, {"display_name": "<script>alert(1)</script>", "hidden": False}])
        self.assertEqual(rows("select 1 from tree.names where name = 'fake-curang'"), [])

    def test_56_the_functions_check_the_account(self) -> None:
        alumni = {"u": S.users["fake-alumni"]}
        # Someone else's page, through the function itself (not the app).
        res = psql("\\set VERBOSITY verbose\nselect tree.save_page(:'u', 'fake-siswa', 'Diubah', '', 'coral', '[]'::jsonb, '1.8');\n",
                   alumni, user="ppi_tree", check=False)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("TR001", res.stderr)
        self.assertEqual(psql("select tree.delete_page(:'u', 'fake-siswa');\n", alumni, user="ppi_tree").stdout.strip(), "f")
        self.assertEqual(psql("select tree.delete_page(:'u', 'fake-ppi-galway');\n", alumni, user="ppi_tree").stdout.strip(), "f")
        res = psql("\\set VERBOSITY verbose\nselect tree.change_handle('not an id!', 'fake-lain');\n", user="ppi_tree", check=False)
        self.assertIn("TR003", res.stderr)
        # A hidden page's link is not counted.
        self.assertEqual(psql("select coalesce(tree.count_click(:i), 'none');\n", {"i": str(S.links["it"])}, user="ppi_tree").stdout.strip(),
                         "none")
        self.assertEqual(web("/fake-siswa")[0], 200)
        self.assertEqual(rows("select display_name from tree.pages where name = 'fake-siswa'"), [{"display_name": "Fake Pendatang"}])

    # ------------------------------------------------- account deleted --
    def test_60_account_deletion_removes_the_page_and_keeps_the_org_page(self) -> None:
        leaver = S.users["fake-leaver"]
        mgmt("DELETE", f"/users/{leaver}")
        self.assertEqual(rows("select count(*)::int as n from tree.pages where owner_id = :'u'", {"u": leaver}), [{"n": 0}])
        self.assertEqual(rows("select count(*)::int as n from tree.names where owner_id = :'u' or assignee_id = :'u'", {"u": leaver}),
                         [{"n": 0}])
        self.assertEqual(rows("select 1 from tree.names where name = 'fake-pergi'"), [], "the handle is free at once")
        self.assertEqual(rows("select n.kind, n.assignee_id, p.kind as page_kind from tree.names n join tree.pages p using (name)"
                              " where n.name = 'fake-ppi-galway'"),
                         [{"kind": "reserved", "assignee_id": None, "page_kind": "org"}])
        self.assertEqual(web("/fake-pergi")[0], 404)
        status, _, html = web("/fake-ppi-galway")
        self.assertEqual(status, 200)
        self.assertIn(OFFICIAL.encode(), html)

    # ------------------------------------------------ design (docs/design.md) --
    def test_65_design_files_and_headers(self) -> None:
        """The design foundation from assets/ui and the official logo, served
        by the image exactly as in the repo (server/assets.js), and the pages
        that use them."""
        for path, kind, cache, source in (
            ("/ui/ppi.css", "text/css; charset=utf-8", "no-cache", "ui/ppi.css"),
            ("/ui/theme.js", "text/javascript; charset=utf-8", "no-cache", "ui/theme.js"),
            ("/ui/fonts/inter-400.woff2", "font/woff2", "public, max-age=3600", "ui/fonts/inter-400.woff2"),
            ("/ui/fonts/dm-sans-800.woff2", "font/woff2", "public, max-age=3600", "ui/fonts/dm-sans-800.woff2"),
            ("/ui/icons/moon.svg", "image/svg+xml", "public, max-age=3600", "ui/icons/moon.svg"),
            ("/brand/ppi-logo-main.svg", "image/svg+xml", "public, max-age=3600", "brand/ppi-logo-main.svg"),
        ):
            status, headers, body = web(path)
            self.assertEqual((status, headers["content-type"], headers["cache-control"]), (200, kind, cache), path)
            self.assertEqual(body, (ASSETS_DIR / source).read_bytes(), path)
            self.assertEqual(headers["x-content-type-options"], "nosniff", path)
        self.assertEqual(web("/brand/ppi-logo-main.svg")[1]["content-security-policy"], LOGO_CSP)
        for path in ("/ui/README.md", "/ui/fonts/SHA256SUMS", "/ui/icons/LICENSE-lucide.txt", "/ui/", "/ui/../web/index.html",
                     "/assets/ui/ppi.css", "/ui/fonts/inter-400.woff"):
            self.assertEqual(web(path)[0], 404, path)

        # The editor: theme first (no flash), the foundation, then its own CSS.
        status, headers, body = web("/")
        html = body.decode()
        self.assertEqual(status, 200)
        self.assertIn("font-src 'self'", headers["content-security-policy"])
        order = [html.index(s) for s in ('<script src="/ui/theme.js">', '<link rel="stylesheet" href="/ui/ppi.css">',
                                         '<link rel="stylesheet" href="/style.css">')]
        self.assertEqual(order, sorted(order))
        self.assertIn('<a class="brand" href="/"><img src="/brand/ppi-logo-main.svg" alt="PPI Irlandia" width="27" height="40"></a>', html)
        self.assertIn('<span class="theme-label">Mode gelap</span>', html)

        # The public pages: no script, the device theme, the logo to the platform.
        home = f'<a class="ppi-home" href="{PLATFORM_URL}/"><img src="/brand/ppi-logo-main.svg" alt="PPI Irlandia"'
        for path, expected in (("/fake-awal", 200), ("/fake-tidak-ada", 404)):
            status, headers, body = web(path)
            html = body.decode()
            self.assertEqual(status, expected, path)
            self.assertEqual(headers["content-security-policy"], PUBLIC_CSP, path)
            self.assertIn('<html lang="id" data-theme="auto">', html, path)
            self.assertLess(html.index("/ui/ppi.css"), html.index("/page.css"), path)
            self.assertIn(home, html, path)
            self.assertNotIn("<script", html, path)
            self.assertNotIn("platform.ppiirlandia.com", html, f"{path}: the platform address comes from PLATFORM_URL")

    def test_66_every_screen_in_chrome_both_themes(self) -> None:
        """Every screen of the editor and the public pages in headless
        Chrome (screens.mjs) at 360, 768 and 1280 px, with the device set to
        light and to dark, checked as docs/design.md section 10 can be
        measured (the same checks as tests/signin test E): the page
        background, no sideways scrolling, the official logo loaded (at least
        40 px, alt text), the fonts from /ui/fonts, a visible 2 px focus ring
        in the theme's colour. The editor follows the device theme and its
        button names the other theme; the public pages, which run no script,
        follow the device setting with CSS only. Made-up members sign in
        through Logto's own sign-in page. Screenshots go to $SCREENSHOTS (the
        CI run keeps them)."""
        found = subprocess.run(["node", str(SCREENS_TOOL), "--chrome"], capture_output=True, text=True, timeout=60)
        if found.returncode == 3 and os.environ.get("CI") != "true":
            self.skipTest("no Chrome on this computer (CI has one)")
        self.assertEqual(found.returncode, 0, found.stderr)

        # Made-up members with a password for Logto's sign-in page.
        people = {}
        for user, role in (("fake-desain-baru", "student"), ("fake-desain", "alumni"), ("fake-desain-sembunyi", "board"),
                           ("fake-desain-tanpa-peran", None)):
            login = {"username": user.replace("-", "_") + "_" + secrets.token_hex(2), "password": secrets.token_urlsafe(18)}
            created = mgmt("POST", "/users", {**login, "name": user.replace("-", " ").title()})
            S.users[user] = created["id"]  # type: ignore[index]
            if role:
                mgmt("POST", f"/users/{S.users[user]}/roles", {"roleIds": [S.roles[role]]})
            people[user] = login
        links = [{"title": f"Fake desain {n}", "url": f"https://example.test/desain/{n}"} for n in (1, 2, 3)]
        # A page under an old handle (the "old handles" card), and an
        # organisation page on a name reserved for the member.
        status, answer = save("fake-desain", "fake-desain-lama", page("Fake Desain", links, bio="Baris satu\nBaris dua",
                                                                       logo="lime", consent=True))
        self.assertEqual(status, 200, answer)
        self.assertEqual(handle("fake-desain", "fake-desain")[0], 200)
        psql("insert into tree.names (name, assignee_id) values ('fake-ppi-desain', :'u');\n", {"u": S.users["fake-desain"]})
        status, answer = save("fake-desain", "fake-ppi-desain", page("Fake PPI Desain", links[:2], bio="Fake organisasi", logo="indigo"))
        self.assertEqual(status, 200, answer)
        # A page hidden by the IT team.
        status, answer = save("fake-desain-sembunyi", "fake-desain-sembunyi", page("Fake Sembunyi", [links[0]], consent=True))
        self.assertEqual(status, 200, answer)
        psql("update tree.pages set hidden_at = now(), hidden_reason = 'Contoh (palsu)' where name = 'fake-desain-sembunyi';\n")

        app = "!document.getElementById('app').hidden"
        by_id = lambda element: f"document.getElementById('{element}')"  # noqa: E731
        editor = ".site-header .brand img"
        public = ".ppi-home img"
        has_page = f"{app} && {by_id('links')}.children.length === 3 && !{by_id('old-card')}.hidden"
        is_new = f"{app} && !{by_id('consent-field')}.hidden"
        is_hidden = f"{app} && !{by_id('hidden-notice')}.hidden"

        def screen(name: str, path: str, ready: str, logo: str = editor, action: str | None = None, after: str | None = None) -> dict:
            return {"name": name, "path": path, "ready": ready, "logo": logo, "action": action, "after": after}

        plan = {
            "proxy": {WEB_HOST: WEB_PORT, SSO_HOST: SSO_PORT},
            "app": PUBLIC_URL,
            "sso": ENDPOINT,
            "widths": list(WIDTHS),
            "themes": list(THEMES),
            "people": [
                {"user": people["fake-desain-baru"], "toggle": None, "screens": [
                    screen("editor-new", "/", is_new),
                    screen("editor-error", "/", is_new, action=f"{by_id('editor')}.querySelector('button[type=submit]').click()",
                           after=f"!{by_id('form-error')}.hidden"),
                    # A sign-in that failed on the way back from Logto.
                    screen("editor-sign-in-failed", "/callback?code=fake&state=fake",
                           "!!document.querySelector('#gate p[data-kind=\"error\"]') && !!document.querySelector('#gate button')"),
                ]},
                {"user": people["fake-desain"], "toggle": {"path": "/", "ready": has_page}, "screens": [
                    screen("editor-page", "/", has_page),
                    screen("editor-saved", "/", has_page, action=f"{by_id('editor')}.querySelector('button[type=submit]').click()",
                           after=f"{by_id('status')}.dataset.kind === 'success'"),
                    screen("editor-org", "/", has_page,
                           action=f"(() => {{ const s = {by_id('which')}; s.value = 'fake-ppi-desain'; "
                                  "s.dispatchEvent(new Event('change', { bubbles: true })); })()",
                           after=f"!{by_id('org-note')}.hidden"),
                    screen("editor-confirm", "/", has_page, action=f"{by_id('delete')}.click()", after=f"{by_id('confirm')}.open"),
                ]},
                {"user": people["fake-desain-sembunyi"], "toggle": None, "screens": [
                    screen("editor-hidden", "/", is_hidden),
                    screen("editor-handle-dialog", "/", is_hidden, action=f"{by_id('change-handle')}.click()",
                           after=f"{by_id('handle-dialog')}.open"),
                ]},
                # Signed in, but no role yet: the app is not for this account.
                {"user": people["fake-desain-tanpa-peran"], "toggle": None, "screens": [
                    screen("editor-denied", "/", f"!{by_id('gate')}.hidden && !!document.querySelector('#gate p[data-kind=\"info\"]')"
                                                 " && !!document.querySelector('#gate a[href]')"),
                ]},
                {"user": None, "toggle": None, "screens": [
                    screen("public-page", "/fake-desain", "!!document.querySelector('.links a')", public),
                    screen("public-org", "/fake-ppi-desain", "!!document.querySelector('.official')", public),
                    screen("not-found", "/fake-tidak-ada", "!!document.querySelector('.missing')", public),
                ]},
            ],
        }
        fonts = {"editor": ["Inter 400", "DM Sans 700"], "public-page": ["DM Sans 800", "Inter 400", "Inter 600"],
                 "public-org": ["DM Sans 800", "Inter 400", "Inter 600", "Courier Prime 700"], "not-found": ["DM Sans 800", "Inter 400"]}
        shots = Path(os.environ.get("SCREENSHOTS") or tempfile.mkdtemp(prefix="tree-screenshots-"))
        plan["dir"] = str(shots)
        with tempfile.TemporaryDirectory(prefix="tree-plan-") as tmp:
            plan_file = Path(tmp) / "plan.json"
            plan_file.write_text(json.dumps(plan))  # made-up logins of this run only
            res = subprocess.run(["node", str(SCREENS_TOOL), str(plan_file)], capture_output=True, text=True, timeout=1800)
        print(f"\n  screenshots: {shots}", file=sys.stderr)
        self.assertEqual(res.returncode, 0, res.stderr[-3000:])
        result = json.loads(res.stdout)

        names = [s["name"] for p in plan["people"] for s in p["screens"]]  # type: ignore[index,union-attr]
        self.assertEqual(sorted(result["screens"]), sorted(names))
        for name in names:
            shots_of = result["screens"][name]
            self.assertEqual(len(shots_of), len(WIDTHS) * len(THEMES), name)
            is_public = name.startswith("public-") or name == "not-found"
            for shot in shots_of:
                m, f, theme = shot["measure"], shot["focus"], shot["theme"]
                where = f"{name} {shot['width']}px {theme}"
                self.assertTrue((shots / shot["file"]).is_file(), where)
                self.assertEqual(m["bg"], BG[theme], f"{where}: page background token")
                self.assertLessEqual(m["sideways"], 0, f"{where}: sideways scrolling")
                self.assertTrue(m["logo"], f"{where}: the official logo")
                self.assertEqual((m["logo"]["src"], m["logo"]["alt"]), ("/brand/ppi-logo-main.svg", "PPI Irlandia"), where)
                self.assertTrue(m["logo"]["loaded"], f"{where}: the logo loads (CSP, route)")
                self.assertGreaterEqual(m["logo"]["height"], 40, f"{where}: logo height")
                if is_public:
                    # No script and no button: the device setting, with CSS only.
                    self.assertEqual((m["theme"], m["toggle"], m["scripts"]), ("auto", None, 0), where)
                    self.assertEqual(m["logo"]["link"], f"{PLATFORM_URL}/", where)
                else:
                    self.assertEqual(m["theme"], theme, f"{where}: follows the device setting")
                    self.assertEqual(m["toggle"], THEME_LABEL[theme], f"{where}: theme button label")
                    self.assertEqual(m["logo"]["link"], f"{PUBLIC_URL}/", where)
                for font in fonts.get(name, fonts["editor"]):
                    self.assertIn(font, m["fonts"], f"{where}: {font} from /ui/fonts")
                self.assertTrue(f, f"{where}: the Tab key reaches the page")
                self.assertTrue(f["visible"] and f["style"] != "none" and f["width"] >= 2, f"{where}: visible focus on {f}")
                self.assertEqual(f["color"], FOCUS[theme], f"{where}: focus ring colour token")

        # The theme button: dark on a light device, kept after a reload.
        toggle = result["toggle"]
        self.assertEqual(toggle["before"], {"theme": "light", "stored": None, "label": THEME_LABEL["light"]})
        self.assertEqual(toggle["clicked"], {"theme": "dark", "stored": "dark", "label": THEME_LABEL["dark"]})
        self.assertEqual(toggle["reloaded"], toggle["clicked"])
        self.assertEqual(toggle["measure"]["bg"], BG["dark"])
        self.assertTrue((shots / toggle["file"]).is_file())

    # ------------------------------------------------------------ the app --
    def test_70_editor_config_and_headers(self) -> None:
        consent = "Saya setuju nama tampilan, bio, dan link yang saya isi ditampilkan untuk publik di tree.ppiirlandia.com/&lt;handle&gt;."
        for path in ("/", "/callback?code=fake&state=fake"):
            status, headers, body = web(path)
            self.assertEqual(status, 200, path)
            self.assertIn(b'<script type="module" src="/app.js">', body)
            self.assertIn(b'<link rel="icon" type="image/svg+xml" href="/brand/ppi-8bit-sky-blue.svg">', body)
            self.assertIn(b"Kembali ke platform", body)
            self.assertIn(consent.encode(), body)
            self.assertIn(b'<input id="consent" type="checkbox">', body, "the consent box starts unticked")
            csp = headers["content-security-policy"]
            self.assertIn("default-src 'none'", csp)
            self.assertIn("script-src 'self';", csp)
            self.assertIn(f"connect-src 'self' {ENDPOINT};", csp)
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
        self.assertEqual(web("/page.css")[0], 200)
        for colour in ("sky-blue",) + LOGOS:
            status, headers, body = web(f"/brand/ppi-8bit-{colour}.svg")
            self.assertEqual((status, headers["content-type"]), (200, "image/svg+xml"), colour)
            self.assertTrue(body.startswith(b"<svg"), colour)
        self.assertEqual(web("/brand/ppi-8bit-red.svg")[0], 404)
        self.assertEqual(web("/", "POST")[0], 405)
        self.assertEqual(api("fake-board", "/api/handle")[0], 405)
        self.assertEqual(api("fake-board", "/api/nothing")[:3:2], (404, {"error": "not_found"}))
        status, headers, _ = web("/", headers={"X-Forwarded-Proto": "http"})
        self.assertEqual(status, 301)
        self.assertEqual(headers["location"], f"{PUBLIC_URL}/")

    def test_71_sign_in_redirect_is_registered(self) -> None:
        query = urllib.parse.urlencode({
            "client_id": S.app_id, "redirect_uri": "http://evil.test/callback", "response_type": "code",
            "scope": "openid profile app:tree", "resource": S.resource,
            "code_challenge": "x" * 43, "code_challenge_method": "S256", "state": "fake-state",
        })
        _, headers, _ = sso(f"/oidc/auth?{query}")
        self.assertNotIn("evil.test", headers.get("location", ""))
        _, headers, _ = sso("/oidc/token", "POST", {"Origin": PUBLIC_URL, "Content-Type": "application/x-www-form-urlencoded"},
                            form({"grant_type": "refresh_token", "client_id": S.app_id, "refresh_token": "fake-refresh-token"}))
        self.assertEqual(headers.get("access-control-allow-origin"), PUBLIC_URL)

    def test_72_runs_as_non_root_with_read_only_code(self) -> None:
        self.assertNotEqual(docker("exec", WEB, "id", "-u").stdout.strip(), "0")
        for path in ("/app/server/index.js", "/app/dist/app.js", "/app/web/index.html", "/app/web/not-found.html",
                     "/app/web/rules.js", "/app/web/labels.js", "/assets/brand/ppi-8bit-teal.svg",
                     "/assets/brand/ppi-logo-main.svg", "/assets/ui/ppi.css", "/assets/ui/theme.js", "/assets/ui/fonts/inter-400.woff2",
                     "/assets/ui/icons/moon.svg"):
            self.assertNotEqual(docker("exec", WEB, "test", "-w", path, check=False).returncode, 0, path)
        self.assertNotEqual(docker("exec", WEB, "sh", "-c", "command -v npm", check=False).returncode, 0, "npm is in the image")

    def test_73_no_pages_links_accounts_or_tokens_in_logs(self) -> None:
        """No page names, texts, links, account IDs or visitor addresses
        (notice v1.8, GDPR-07; Cloud Run's request log is excluded by the
        admin)."""
        text = logs(WEB)
        for user_id in S.users.values():
            self.assertNotIn(user_id, text)
        for value in ("example.test", "fake-", "Fake", "alert(1)", "Baris", "Penyalahgunaan", "/go/"):
            self.assertNotIn(value, text)
        self.assertNotIn("eyJ", text)  # no JWT
        self.assertNotIn(S.app_db_password, text)
        for event in ("page_saved", "page_refused", "handle_changed", "page_deleted", "token_rejected"):
            self.assertIn(f'"event":"{event}"', text)
        self.assertNotIn('"event":"server_error"', text)

    def test_74_stops_quickly(self) -> None:
        started = time.time()
        docker("stop", "-t", "15", WEB)
        self.assertLess(time.time() - started, 11, "must stop within Cloud Run's 10 s")
        self.assertEqual(docker("inspect", "-f", "{{.State.ExitCode}}", WEB).stdout.strip(), "0", logs(WEB)[-2000:])

    def test_75_bad_settings_refuse_to_start(self) -> None:
        wrong_role = json.dumps({"dbUrl": f"postgresql://logto:{S.db_password}@{DB_HOST}:5432/logto?sslmode=disable"})
        for change, message in (({"TREE_APP_ID": "Not An Id"}, "TREE_APP_ID must be the Logto application ID"),
                                ({"LOGTO_ENDPOINT": "http://sso.example.com"}, "LOGTO_ENDPOINT must use https://"),
                                ({"TREE_CONFIG": wrong_role}, "TREE_CONFIG.dbUrl must use the role ppi_tree"),
                                ({"TREE_CONFIG": ""}, "TREE_CONFIG is not set or is not JSON")):
            env = {**S.env, **change}
            args = ["run", "--rm"]
            for key in env:
                args += ["-e", key]
            res = docker(*args, TREE_IMAGE, env={**os.environ, **env}, check=False, timeout=60)
            self.assertNotEqual(res.returncode, 0, change)
            self.assertIn(message, res.stderr)
            self.assertNotIn(S.db_password, res.stdout + res.stderr)


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2, failfast=True).result
    for note in S.notes:
        print("note:", note)
    sys.exit(0 if result.wasSuccessful() else 1)
