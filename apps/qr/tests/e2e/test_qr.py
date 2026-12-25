#!/usr/bin/env python3
"""End-to-end tests for the PPI Irlandia QR app (apps/qr).

Runs the real pieces together: PostgreSQL 17, the pinned Logto image the way
the SSO deploys it (apps/sso/scripts/render_env.sh), and the QR image built
from apps/qr with the settings from deploy/env.yaml plus QR_APP_ID (what the
admin sets on Cloud Run, docs/setup.md). Logto gets the API resource "PPI
Platform apps", its permissions and the five roles exactly as
apps/sso/config/logto.yaml lists them, and the Single page app "PPI QR".

Member tokens come from Logto's token exchange (a test-only switch on the
test apps), because a browser sign-in cannot run here. The token is issued by
the same code path and carries the same claims and role-filtered permissions.
Production keeps token exchange off (logto.yaml).

The QR codes themselves are made in the browser and never reach the server;
tests/unit and tests/decode cover them. Every value here is made up: *.test
host names, fake user names, random secrets made for this run. Run with
tests/run.sh (needs docker, yq or PyYAML and Python 3.10+). Tests run in order
and share one set of containers.
"""

from __future__ import annotations

import base64
import hashlib
import http.client
import json
import os
import secrets
import subprocess
import sys
import threading
import time
import unittest
import urllib.parse
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP_DIR = HERE.parent.parent
SSO_DIR = APP_DIR.parent / "sso"
ASSETS_DIR = APP_DIR.parent.parent / "assets"

PG_IMAGE = "docker.io/library/postgres:17.12-alpine3.25@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325"
QR_IMAGE = os.environ.get("QR_IMAGE", "ppi-qr:ci")


def _logto_image() -> str:
    for line in (SSO_DIR / "deploy" / "image.txt").read_text().splitlines():
        if line.strip() and not line.startswith("#"):
            return line.strip()
    raise AssertionError("apps/sso/deploy/image.txt has no image")


LOGTO_IMAGE = _logto_image()

NET = "ppiqr-net"
DB = "ppiqr-db"
SSO = "ppiqr-sso"
WEB = "ppiqr-web"
COLD = "ppiqr-web-cold"
SSO_PORT = 18280
WEB_PORT = 18290
COLD_PORT = 18291
# Inside the docker network the containers reach each other by these names,
# on the container port 8080. From the host we connect to 127.0.0.1 and send
# the same Host header.
SSO_HOST = "sso.test:8080"
WEB_HOST = "qr.test:8080"
ENDPOINT = f"http://{SSO_HOST}"
PUBLIC_URL = f"http://{WEB_HOST}"
PLATFORM_URL = "http://platform.test:8080"
MGMT_RESOURCE = "https://default.logto.app/api"
TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange"
START_TIMEOUT = 300
READY = '"event":"ready"'
ROLES = ("student", "alumni", "alumni-network", "board", "it")
COLOURS = ("coral", "tangerine", "sunshine", "lime", "mint", "teal", "indigo", "violet", "magenta", "pink")


class S:
    """Shared state for the whole run (made-up values only)."""

    db_password = secrets.token_hex(16)
    pg_password = secrets.token_hex(16)
    m2m_id = "ppitestm2m" + secrets.token_hex(4)
    m2m_secret = secrets.token_hex(24)
    mgmt_token = ""
    env: dict[str, str] = {}
    resource = ""
    resource_id = ""
    scopes: dict[str, str] = {}
    roles: dict[str, str] = {}
    users: dict[str, str] = {}
    qr_id = ""
    other_spa_id = ""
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


def member_token(user: str, client_id: str | None = None, scopes: str = "app:qr") -> str:
    """An access token for a fake member, as the QR page would get it."""
    subject = mgmt("POST", "/subject-tokens", {"userId": S.users[user]})["subjectToken"]  # type: ignore[index]
    return token_request({
        "grant_type": TOKEN_EXCHANGE,
        "client_id": client_id or S.qr_id,
        "subject_token": subject,
        "subject_token_type": "urn:ietf:params:oauth:token-type:access_token",
        "scope": scopes,
        "resource": S.resource,
    })["access_token"]


def claims(token: str) -> dict:
    part = token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))


def access(token: str | None, port: int = WEB_PORT, timeout: int = 30) -> int:
    headers = {"Authorization": f"Bearer {token}"} if token is not None else {}
    status, _, _ = request(port, WEB_HOST, "/api/access", headers=headers, timeout=timeout)
    return status


def logs(name: str) -> str:
    out = docker("logs", name, check=False)
    return out.stdout + out.stderr


def wait_for(name: str, marker: str) -> float:
    started = time.time()
    while time.time() - started < START_TIMEOUT:
        text = logs(name)
        if marker in text:
            return time.time() - started
        state = docker("inspect", "-f", "{{.State.Running}}", name, check=False).stdout.strip()
        if state != "true":
            raise AssertionError(f"{name} stopped while starting:\n{text[-3000:]}")
        time.sleep(2)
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


def qr_env() -> dict[str, str]:
    """deploy/env.yaml with test addresses, plus QR_APP_ID as the admin sets it."""
    env = yaml_to_dict((APP_DIR / "deploy" / "env.yaml").read_text())
    env.update(LOGTO_ENDPOINT=ENDPOINT, PUBLIC_URL=PUBLIC_URL, PLATFORM_URL=PLATFORM_URL, QR_APP_ID=S.qr_id)
    return env


def logto_config() -> dict:
    return yaml_load((SSO_DIR / "config" / "logto.yaml").read_text())


def cleanup() -> None:
    for name in (COLD, WEB, SSO, DB):
        run("docker", "rm", "-f", "-v", name, check=False)
    run("docker", "network", "rm", NET, check=False)


# ------------------------------------------------------------------ tests --
class QrTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cleanup()
        docker("network", "create", NET)
        docker("run", "-d", "--name", DB, "--network", NET, "-e", "POSTGRES_PASSWORD", PG_IMAGE,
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
        self.assertIn("app:qr", names)
        for name in names:
            scope = mgmt("POST", f"/resources/{S.resource_id}/scopes", {"name": name, "description": f"Test {name}"})
            S.scopes[name] = scope["id"]  # type: ignore[index]

    def test_03_roles_as_in_logto_yaml(self) -> None:
        """Each role with the permissions logto.yaml gives it on this resource."""
        roles = {r["name"]: r for r in logto_config()["roles"]}
        self.assertEqual(sorted(roles), sorted(ROLES))
        for name in ROLES:
            perms = roles[name].get("permissions", {}).get(S.resource, [])
            self.assertIn("app:qr", perms, f"{name} must get the QR app")
            role = mgmt("POST", "/roles", {"name": name, "description": f"Fake {name} role", "type": "User",
                                           "scopeIds": [S.scopes[p] for p in perms]})
            S.roles[name] = role["id"]  # type: ignore[index]

    def test_04_single_page_apps(self) -> None:
        wanted = next(a for a in logto_config()["applications"] if a["name"] == "PPI QR")
        self.assertEqual(wanted["type"], "SPA")
        self.assertEqual(wanted["redirectUris"], ["https://qr.ppiirlandia.com/callback"])
        self.assertEqual(wanted["postLogoutRedirectUris"], ["https://qr.ppiirlandia.com/"])

        def spa(name: str) -> str:
            app = mgmt("POST", "/applications", {
                "name": name,
                "type": "SPA",
                "oidcClientMetadata": {"redirectUris": [f"{PUBLIC_URL}/callback"], "postLogoutRedirectUris": [f"{PUBLIC_URL}/"]},
                # Test only (see module docstring). Off in production.
                "customClientMetadata": {"allowTokenExchange": True, "alwaysIssueRefreshToken": True},
            })
            self.assertEqual(app["type"], "SPA")  # type: ignore[index]
            return app["id"]  # type: ignore[index,return-value]

        S.qr_id = spa("PPI QR")
        S.other_spa_id = spa("Some other app")

    def test_05_fake_members(self) -> None:
        # fake-waiting: an account waiting for verification has no role yet.
        for user, role in [(f"fake-{r}", r) for r in ROLES] + [("fake-waiting", None)]:
            created = mgmt("POST", "/users", {"username": user.replace("-", "_") + secrets.token_hex(2)})
            S.users[user] = created["id"]  # type: ignore[index]
            if role:
                mgmt("POST", f"/users/{S.users[user]}/roles", {"roleIds": [S.roles[role]]})

    def test_06_qr_app_starts(self) -> None:
        S.env = qr_env()
        start_container(WEB, QR_IMAGE, S.env, WEB_PORT, "qr.test")
        S.notes.append(f"qr start: {wait_for(WEB, READY):.1f}s")
        self.assertIn('"logos":11', logs(WEB))

    # ------------------------------------------------------ access rules --
    def test_10_every_role_may_use_the_app(self) -> None:
        for role in ROLES:
            token = member_token(f"fake-{role}")
            self.assertIn("app:qr", claims(token)["scope"].split(), role)
            self.assertEqual(access(token), 204, role)

    def test_11_waiting_accounts_are_refused(self) -> None:
        token = member_token("fake-waiting")
        self.assertNotIn("app:qr", claims(token).get("scope", "").split())
        self.assertEqual(access(token), 403)

    def test_12_removing_the_permission_closes_the_app(self) -> None:
        """What happens if IT unticks app:qr for a role."""
        mgmt("DELETE", f"/roles/{S.roles['alumni']}/scopes/{S.scopes['app:qr']}")
        self.assertEqual(access(member_token("fake-alumni")), 403)
        mgmt("POST", f"/roles/{S.roles['alumni']}/scopes", {"scopeIds": [S.scopes["app:qr"]]})
        self.assertEqual(access(member_token("fake-alumni")), 204)

    def test_13_other_permissions_do_not_open_it(self) -> None:
        """A board token asked only for app:2fauth carries no app:qr."""
        token = member_token("fake-board", scopes="app:2fauth")
        self.assertNotIn("app:qr", claims(token)["scope"].split())
        self.assertEqual(access(token), 403)

    # ------------------------------------------------------ token checks --
    def test_20_token_format(self) -> None:
        token = member_token("fake-student")
        header = json.loads(base64.urlsafe_b64decode(token.split(".")[0] + "=="))
        S.notes.append(f"access token alg={header.get('alg')} typ={header.get('typ')}")
        self.assertIn(header["alg"], ("ES384", "RS256"))
        self.assertEqual(header["typ"], "at+jwt")
        body = claims(token)
        self.assertEqual(body["iss"], f"{ENDPOINT}/oidc")
        self.assertEqual(body["aud"], S.resource)
        self.assertEqual(body["client_id"], S.qr_id)
        self.assertEqual(body["sub"], S.users["fake-student"])

    def test_21_token_for_another_app_is_refused(self) -> None:
        """The dashboard's token carries app:qr too, but is not for this app."""
        token = member_token("fake-student", client_id=S.other_spa_id)
        self.assertIn("app:qr", claims(token)["scope"].split())
        self.assertEqual(access(token), 401)

    def test_22_other_logto_tokens_are_refused(self) -> None:
        self.assertEqual(access(S.mgmt_token), 401)
        machine = token_request({"grant_type": "client_credentials", "resource": MGMT_RESOURCE, "scope": "all"},
                                basic=(S.m2m_id, S.m2m_secret))["access_token"]
        self.assertEqual(access(machine), 401)
        self.assertEqual(access("not.a.token"), 401)
        status, headers, _ = web("/api/access")
        self.assertEqual(status, 401)
        self.assertEqual(headers.get("www-authenticate"), "Bearer")
        status, _, _ = web("/api/access", headers={"Cookie": "token=fake"})
        self.assertEqual(status, 401, "cookies are never read")

    # ------------------------------------------- sign-in set-up in Logto --
    def test_30_sign_in_redirect_is_registered(self) -> None:
        verifier = secrets.token_urlsafe(48)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()

        def authorize(redirect_uri: str) -> str:
            query = urllib.parse.urlencode({
                "client_id": S.qr_id, "redirect_uri": redirect_uri, "response_type": "code",
                "scope": "openid profile app:qr", "resource": S.resource,
                "code_challenge": challenge, "code_challenge_method": "S256", "state": "fake-state",
                "prompt": "consent",
            })
            _, headers, _ = sso(f"/oidc/auth?{query}")
            return headers.get("location", "")

        self.assertIn("/sign-in", authorize(f"{PUBLIC_URL}/callback"))
        location = authorize("http://evil.test/callback")
        self.assertNotIn("/sign-in", location)
        self.assertNotIn("evil.test", location)

    def test_31_logto_allows_the_qr_origin(self) -> None:
        """The page calls Logto's token endpoint from the browser (CORS)."""
        _, headers, _ = sso("/oidc/token", "POST", {"Origin": PUBLIC_URL, "Content-Type": "application/x-www-form-urlencoded"},
                            form({"grant_type": "refresh_token", "client_id": S.qr_id, "refresh_token": "fake-refresh-token"}))
        self.assertEqual(headers.get("access-control-allow-origin"), PUBLIC_URL)

    # ------------------------------------------------------------ the app --
    def test_40_page_config_and_headers(self) -> None:
        for path in ("/", "/callback?code=fake&state=fake"):
            status, headers, body = web(path)
            self.assertEqual(status, 200, path)
            self.assertIn(b'<script type="module" src="/app.js">', body)
            self.assertIn(b'<link rel="icon" type="image/svg+xml" href="/brand/ppi-8bit-sky-blue.svg">', body)
            self.assertIn(b"Kembali ke platform", body)
            csp = headers["content-security-policy"]
            self.assertIn("default-src 'none'", csp)
            self.assertIn("script-src 'self';", csp)
            self.assertIn("font-src 'self';", csp)
            self.assertIn(b'<script src="/ui/theme.js"></script>', body)
            self.assertIn(b'<img src="/brand/ppi-logo-main.svg" alt="PPI Irlandia" width="27" height="40">', body)
            self.assertIn(f"connect-src 'self' {ENDPOINT};", csp)
            self.assertNotIn("unsafe", csp)
            self.assertEqual(headers["x-frame-options"], "DENY")
            self.assertNotIn("set-cookie", headers)
        status, _, body = web("/config.json")
        self.assertEqual(json.loads(body), {"endpoint": ENDPOINT, "appId": S.qr_id, "resource": S.resource,
                                            "platformUrl": PLATFORM_URL})
        status, _, body = web("/app.js")
        self.assertEqual(status, 200)
        self.assertGreater(len(body), 10_000)
        self.assertEqual(web("/style.css")[0], 200)
        status, _, _ = web("/", "POST")
        self.assertEqual(status, 405)
        status, headers, _ = web("/", headers={"X-Forwarded-Proto": "http"})
        self.assertEqual(status, 301)
        self.assertEqual(headers["location"], f"{PUBLIC_URL}/")

    def test_41_logo_files(self) -> None:
        """The favicon and 10 logo colours come in through the "brand" build
        context; nothing else from assets/brand is served."""
        for name in ("sky-blue",) + COLOURS:
            status, headers, body = web(f"/brand/ppi-8bit-{name}.svg")
            self.assertEqual(status, 200, name)
            self.assertEqual(headers["content-type"], "image/svg+xml", name)
            self.assertTrue(body.startswith(b"<svg"), name)
        for name in ("ppi-8bit-transparent", "README", "../server/index"):
            self.assertEqual(web(f"/brand/{name}.svg")[0], 404, name)

    def test_41b_design_files(self) -> None:
        """The design foundation (assets/ui) and the official logo come in
        through the "ui" and "brand" build contexts, byte for byte; the logo
        has its own policy; nothing else from assets/ui is served."""
        for path, local, kind in (("/ui/ppi.css", "ui/ppi.css", "text/css; charset=utf-8"),
                                  ("/ui/theme.js", "ui/theme.js", "text/javascript; charset=utf-8"),
                                  ("/ui/fonts/inter-400.woff2", "ui/fonts/inter-400.woff2", "font/woff2"),
                                  ("/ui/fonts/dm-sans-700.woff2", "ui/fonts/dm-sans-700.woff2", "font/woff2"),
                                  ("/ui/icons/circle-x.svg", "ui/icons/circle-x.svg", "image/svg+xml"),
                                  ("/brand/ppi-logo-main.svg", "brand/ppi-logo-main.svg", "image/svg+xml")):
            status, headers, body = web(path)
            self.assertEqual(status, 200, path)
            self.assertEqual(headers["content-type"], kind, path)
            self.assertEqual(hashlib.sha256(body).hexdigest(), hashlib.sha256((ASSETS_DIR / local).read_bytes()).hexdigest(), path)
        _, headers, body = web("/brand/ppi-logo-main.svg")
        self.assertEqual(headers["content-security-policy"], "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
        self.assertEqual(hashlib.sha256(body).hexdigest(), "e1dd0c715436922435a5dbc2583bcdbebb83369dd2236b590c731838debf7fca")
        for path in ("/ui/README.md", "/ui/fonts/SHA256SUMS", "/ui/icons/LICENSE-lucide.txt", "/ui/", "/assets/ui/ppi.css"):
            self.assertEqual(web(path)[0], 404, path)

    def test_42_runs_as_non_root_with_read_only_code(self) -> None:
        self.assertNotEqual(docker("exec", WEB, "id", "-u").stdout.strip(), "0")
        for path in ("/app/server/index.js", "/app/dist/app.js", "/app/web/index.html", "/app/web/logo.js",
                     "/assets/brand/ppi-8bit-coral.svg", "/assets/brand/ppi-logo-main.svg", "/assets/ui/ppi.css",
                     "/assets/ui/fonts/inter-400.woff2"):
            self.assertNotEqual(docker("exec", WEB, "test", "-w", path, check=False).returncode, 0, path)
        self.assertNotEqual(docker("exec", WEB, "sh", "-c", "command -v npm", check=False).returncode, 0, "npm is in the image")

    def test_43_no_member_data_in_logs(self) -> None:
        text = logs(WEB)
        for user_id in S.users.values():
            self.assertNotIn(user_id, text)
        self.assertNotIn("eyJ", text)  # no JWT
        self.assertIn('"event":"token_rejected"', text)

    def test_44_stops_quickly(self) -> None:
        started = time.time()
        docker("stop", "-t", "15", WEB)
        self.assertLess(time.time() - started, 11, "must stop within Cloud Run's 10 s")
        self.assertEqual(docker("inspect", "-f", "{{.State.ExitCode}}", WEB).stdout.strip(), "0", logs(WEB)[-2000:])

    def test_45_bad_settings_refuse_to_start(self) -> None:
        for change, message in (({"QR_APP_ID": ""}, "QR_APP_ID must be the Logto application ID"),
                                ({"LOGTO_ENDPOINT": "http://sso.example.com"}, "LOGTO_ENDPOINT must use https://")):
            env = {**S.env, **change}
            args = ["run", "--rm"]
            for key in env:
                args += ["-e", key]
            res = docker(*args, QR_IMAGE, env={**os.environ, **env}, check=False, timeout=60)
            self.assertNotEqual(res.returncode, 0, change)
            self.assertIn(message, res.stderr)

    def test_46_waits_for_a_cold_sso(self) -> None:
        """The SSO scales to zero: a fresh QR instance (no keys cached)
        waits for Logto to start instead of answering 503."""
        token = member_token("fake-student")
        docker("stop", "-t", "10", SSO)
        start_container(COLD, QR_IMAGE, S.env, COLD_PORT, "qr-cold.test")
        wait_for(COLD, READY)
        waking = threading.Timer(3, lambda: docker("start", SSO))
        started = time.time()
        waking.start()
        try:
            status = access(token, port=COLD_PORT, timeout=70)
        finally:
            waking.join()
        waited = time.time() - started
        self.assertEqual(status, 204)
        self.assertGreater(waited, 3, "answered before Logto was started")
        self.assertLess(waited, 46)
        S.notes.append(f"cold SSO: access after {waited:.0f}s")


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2, failfast=True).result
    for note in S.notes:
        print("note:", note)
    sys.exit(0 if result.wasSuccessful() else 1)
