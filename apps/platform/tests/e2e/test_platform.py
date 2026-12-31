#!/usr/bin/env python3
"""End-to-end tests for the PPI Irlandia platform dashboard (apps/platform).

Runs the real pieces together: PostgreSQL 17, the pinned Logto image the way
the SSO deploys it (apps/sso/scripts/render_env.sh), and the platform image
built from apps/platform with the settings from deploy/env.yaml. Logto is set
up through its Management API exactly as docs/setup.md tells the admin
(API resource, permission app:2fauth, roles, the two Single page apps "PPI
Platform" and "PPI Akun", the Account API as in apps/sso/config/logto.yaml),
with fake users.

Member tokens come from Logto's token exchange (a test-only switch on the
test app), because a browser sign-in cannot run here. The token is issued by
the same code path and carries the same claims and role-filtered permissions.
Production keeps token exchange off (docs/setup.md).

Every value is made up: *.test host names, fake user names, random secrets
made for this run. Run with tests/run.sh (needs docker, yq or PyYAML and
Python 3.10+). Tests run in order and share one set of containers.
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

PG_IMAGE = "docker.io/library/postgres:17.12-alpine3.25@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325"
PLATFORM_IMAGE = os.environ.get("PLATFORM_IMAGE", "ppi-platform:ci")


def _logto_image() -> str:
    for line in (SSO_DIR / "deploy" / "image.txt").read_text().splitlines():
        if line.strip() and not line.startswith("#"):
            return line.strip()
    raise AssertionError("apps/sso/deploy/image.txt has no image")


LOGTO_IMAGE = _logto_image()

NET = "ppiplat-net"
DB = "ppiplat-db"
SSO = "ppiplat-sso"
WEB = "ppiplat-web"
COLD = "ppiplat-web-cold"
SSO_PORT = 18180
WEB_PORT = 18190
COLD_PORT = 18191
# Inside the docker network the containers reach each other by these names,
# on the container port 8080. From the host we connect to 127.0.0.1 and send
# the same Host header.
SSO_HOST = "sso.test:8080"
WEB_HOST = "platform.test:8080"
ENDPOINT = f"http://{SSO_HOST}"
PUBLIC_URL = f"http://{WEB_HOST}"
MGMT_RESOURCE = "https://default.logto.app/api"
TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange"
START_TIMEOUT = 300
READY = '"event":"ready"'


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
    scope_2fauth = ""
    roles: dict[str, str] = {}
    users: dict[str, str] = {}
    spa_id = ""
    akun_id = ""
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


def member_token(user: str, client_id: str | None = None, scopes: str = "app:2fauth", resource: str | None = None) -> str:
    """An access token for a fake member, as the dashboard would get it.
    resource="" asks for no API resource: Logto then issues the opaque token
    that its Account API takes, as the account pages get it."""
    subject = mgmt("POST", "/subject-tokens", {"userId": S.users[user]})["subjectToken"]  # type: ignore[index]
    data = {
        "grant_type": TOKEN_EXCHANGE,
        "client_id": client_id or S.spa_id,
        "subject_token": subject,
        "subject_token_type": "urn:ietf:params:oauth:token-type:access_token",
        "scope": scopes,
    }
    if resource != "":
        data["resource"] = resource or S.resource
    return token_request(data)["access_token"]


def account_token(user: str, client_id: str | None = None, scopes: str = "openid profile custom_data") -> str:
    """The token the account pages (app "PPI Akun") use at the Account API."""
    return member_token(user, client_id=client_id or S.akun_id, scopes=scopes, resource="")


def my_account(token: str, method: str = "GET", payload: object | None = None, origin: str | None = None):
    headers = {"Authorization": f"Bearer {token}"}
    if origin:
        headers["Origin"] = origin
    body = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(payload).encode()
    status, res_headers, raw = sso("/api/my-account", method, headers, body)
    return status, res_headers, (json.loads(raw) if raw and raw[:1] == b"{" else raw)


def claims(token: str) -> dict:
    part = token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))


def apps_for(token: str) -> tuple[int, list[str] | None]:
    status, _, body = web("/api/apps", headers={"Authorization": f"Bearer {token}"})
    if status != 200:
        return status, None
    return status, [app["id"] for app in json.loads(body)["apps"]]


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


def platform_env() -> dict[str, str]:
    """deploy/env.yaml plus what the deploy adds, with test addresses."""
    env = yaml_to_dict((APP_DIR / "deploy" / "env.yaml").read_text())
    env.update(LOGTO_ENDPOINT=ENDPOINT, PUBLIC_URL=PUBLIC_URL, LOGTO_APP_ID=S.spa_id, ACCOUNT_APP_ID=S.akun_id)
    return env


def cleanup() -> None:
    for name in (COLD, WEB, SSO, DB):
        run("docker", "rm", "-f", "-v", name, check=False)
    run("docker", "network", "rm", NET, check=False)


# ------------------------------------------------------------------ tests --
class PlatformTests(unittest.TestCase):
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

    # -------------------------------------------- Logto set-up (setup.md) --
    def test_01_management_access_for_the_test(self) -> None:
        """A test-only machine app with the seeded Management API role. The
        real admin uses the Logto console instead."""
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

    def test_02_api_resource_and_permission(self) -> None:
        S.env = platform_env()
        S.resource = S.env["APPS_RESOURCE"]
        resource = mgmt("POST", "/resources", {"name": "PPI Platform apps", "indicator": S.resource})
        S.resource_id = resource["id"]  # type: ignore[index]
        self.assertEqual(resource["accessTokenTtl"], 3600)  # type: ignore[index]
        scope = mgmt("POST", f"/resources/{S.resource_id}/scopes", {"name": "app:2fauth", "description": "Show 2FAuth on the dashboard"})
        S.scope_2fauth = scope["id"]  # type: ignore[index]

    def test_03_roles(self) -> None:
        for name, scope_ids in (("student", [S.scope_2fauth]), ("alumni", []), ("board", [S.scope_2fauth])):
            role = mgmt("POST", "/roles", {"name": name, "description": f"Fake {name} role", "type": "User", **({"scopeIds": scope_ids} if scope_ids else {})})
            S.roles[name] = role["id"]  # type: ignore[index]
            self.assertFalse(role.get("isDefault", False))  # type: ignore[union-attr]

    def test_04_single_page_apps(self) -> None:
        def spa(name: str, callback: str = "/callback") -> str:
            app = mgmt("POST", "/applications", {
                "name": name,
                "type": "SPA",
                "oidcClientMetadata": {"redirectUris": [f"{PUBLIC_URL}{callback}"], "postLogoutRedirectUris": [f"{PUBLIC_URL}/"]},
                # Test only (see module docstring). Off in production.
                "customClientMetadata": {"allowTokenExchange": True, "alwaysIssueRefreshToken": True},
            })
            self.assertEqual(app["type"], "SPA")  # type: ignore[index]
            return app["id"]  # type: ignore[index,return-value]

        S.spa_id = spa("PPI Platform")
        S.akun_id = spa("PPI Akun", "/akun/callback")
        S.other_spa_id = spa("Some other app")

    def test_05_fake_members(self) -> None:
        for user, role in (("fake-student", "student"), ("fake-alumni", "alumni"), ("fake-board", "board"), ("fake-norole", None)):
            created = mgmt("POST", "/users", {"username": user.replace("-", "_") + secrets.token_hex(2)})
            S.users[user] = created["id"]  # type: ignore[index]
            if role:
                mgmt("POST", f"/users/{S.users[user]}/roles", {"roleIds": [S.roles[role]]})

    def test_06_platform_starts(self) -> None:
        S.env = platform_env()  # now with the app ID from test_04
        start_container(WEB, PLATFORM_IMAGE, S.env, WEB_PORT, "platform.test")
        S.notes.append(f"platform start: {wait_for(WEB, READY):.1f}s")

    # ------------------------------------------------------ access rules --
    def test_10_student_and_board_see_2fauth(self) -> None:
        for user in ("fake-student", "fake-board"):
            token = member_token(user)
            self.assertIn("app:2fauth", claims(token)["scope"].split(), user)
            self.assertEqual(apps_for(token), (200, ["2fauth"]), user)

    def test_11_alumni_and_members_without_role_see_nothing(self) -> None:
        for user in ("fake-alumni", "fake-norole"):
            token = member_token(user)
            self.assertNotIn("app:2fauth", claims(token).get("scope", "").split(), user)
            self.assertEqual(apps_for(token), (200, []), user)

    def test_12_ticking_a_permission_in_logto_shows_the_app(self) -> None:
        """What IT does in the console (Roles > alumni > Permissions)."""
        mgmt("POST", f"/roles/{S.roles['alumni']}/scopes", {"scopeIds": [S.scope_2fauth]})
        self.assertEqual(apps_for(member_token("fake-alumni")), (200, ["2fauth"]))
        mgmt("DELETE", f"/roles/{S.roles['alumni']}/scopes/{S.scope_2fauth}")
        self.assertEqual(apps_for(member_token("fake-alumni")), (200, []))

    def test_13_removing_a_role_from_a_member(self) -> None:
        mgmt("DELETE", f"/users/{S.users['fake-board']}/roles/{S.roles['board']}")
        self.assertEqual(apps_for(member_token("fake-board")), (200, []))

    def test_14_permission_not_yet_in_logto(self) -> None:
        """apps.json lists an app before IT created its permission."""
        try:
            token = member_token("fake-student", scopes="app:2fauth app:not-created-yet")
        except AssertionError as error:
            S.notes.append(f"unknown permission refused by Logto: {str(error)[:200]}")
            return
        self.assertNotIn("app:not-created-yet", claims(token)["scope"].split())
        self.assertEqual(apps_for(token), (200, ["2fauth"]))

    def test_15_role_names_for_the_no_apps_messages(self) -> None:
        """web/main.js asks the userinfo endpoint for role names when a member
        has no apps: none -> message E1, some -> E2 (notice v1.2 part E)."""
        for user, want in (("fake-norole", []), ("fake-alumni", ["alumni"])):
            token = member_token(user, scopes="openid roles", resource="")
            status, headers, raw = sso("/oidc/me", "GET", {"Authorization": f"Bearer {token}", "Origin": PUBLIC_URL})
            self.assertEqual(status, 200, raw[:300])
            self.assertIn(headers.get("access-control-allow-origin"), (PUBLIC_URL, "*"))
            info = json.loads(raw)
            self.assertEqual(info.get("roles"), want, user)
            self.assertEqual(info["sub"], S.users[user])
            for other in ("email", "phone_number", "custom_data"):
                self.assertNotIn(other, info, "roles only (MEM-06)")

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
        self.assertEqual(body["client_id"], S.spa_id)
        self.assertEqual(body["sub"], S.users["fake-student"])
        self.assertLessEqual(body["exp"] - body["iat"], 3600)

    def test_21_token_for_another_app_is_refused(self) -> None:
        token = member_token("fake-student", client_id=S.other_spa_id)
        self.assertIn("app:2fauth", claims(token)["scope"].split())
        self.assertEqual(apps_for(token), (401, None))

    def test_22_other_logto_tokens_are_refused(self) -> None:
        self.assertEqual(apps_for(S.mgmt_token), (401, None))
        machine = token_request({"grant_type": "client_credentials", "resource": MGMT_RESOURCE, "scope": "all"},
                                basic=(S.m2m_id, S.m2m_secret))["access_token"]
        self.assertEqual(apps_for(machine), (401, None))
        self.assertEqual(apps_for("not.a.token"), (401, None))
        status, headers, _ = web("/api/apps")
        self.assertEqual(status, 401)
        self.assertEqual(headers.get("www-authenticate"), "Bearer")

    # ------------------------------------------- sign-in set-up in Logto --
    def test_30_sign_in_redirect_is_registered(self) -> None:
        verifier = secrets.token_urlsafe(48)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()

        def authorize(redirect_uri: str) -> tuple[int, str]:
            query = urllib.parse.urlencode({
                "client_id": S.spa_id, "redirect_uri": redirect_uri, "response_type": "code",
                "scope": "openid profile app:2fauth", "resource": S.resource,
                "code_challenge": challenge, "code_challenge_method": "S256", "state": "fake-state",
                "prompt": "consent",
            })
            status, headers, _ = sso(f"/oidc/auth?{query}")
            return status, headers.get("location", "")

        status, location = authorize(f"{PUBLIC_URL}/callback")
        self.assertIn(status, (302, 303))
        self.assertIn("/sign-in", location)
        # The dashboard app cannot send members to the account pages' callback.
        status, location = authorize(f"{PUBLIC_URL}/akun/callback")
        self.assertNotIn("/sign-in", location)
        status, location = authorize("http://evil.test/callback")
        self.assertNotIn("/sign-in", location)
        self.assertNotIn("evil.test", location)

    def test_31_logto_allows_the_dashboard_origin_only(self) -> None:
        """The page calls Logto's token endpoint from the browser (CORS)."""
        def token_call(origin: str) -> tuple[str | None, bytes]:
            _, headers, body = sso("/oidc/token", "POST", {"Origin": origin, "Content-Type": "application/x-www-form-urlencoded"},
                                   form({"grant_type": "refresh_token", "client_id": S.spa_id, "refresh_token": "fake-refresh-token"}))
            return headers.get("access-control-allow-origin"), body

        allowed, _ = token_call(PUBLIC_URL)
        self.assertEqual(allowed, PUBLIC_URL)
        other, body = token_call("http://evil.test")
        self.assertTrue(other != "http://evil.test" or b"origin" in body.lower(), body[:300])

    # ------------------------- Account API (pendataan form and settings) ---
    def test_33_account_api_as_in_logto_yaml(self) -> None:
        """Turned on exactly as apps/sso/config/logto.yaml says (sso-config
        does this in production)."""
        want = yaml_load((SSO_DIR / "config" / "logto.yaml").read_text())["accountCenter"]
        self.assertTrue(want["enabled"])
        self.assertEqual(want["fields"], {"customData": "Edit", "email": "Edit", "name": "Edit"})
        current = mgmt("GET", "/account-center")
        fields = {k: "Off" for k in current.get("fields", {})}  # type: ignore[union-attr]
        fields.update(want["fields"])
        mgmt("PATCH", "/account-center", {"enabled": True, "fields": fields})

    def test_34_member_gives_changes_and_withdraws(self) -> None:
        """What web/akun.js sends (web/notice.js applyChanges), made-up values."""
        token = account_token("fake-student")
        status, _, me = my_account(token)
        self.assertEqual(status, 200, me)
        self.assertEqual(me["id"], S.users["fake-student"])
        self.assertEqual(me.get("customData"), {})
        for hidden in ("primaryEmail", "primaryPhone", "username", "profile", "avatar"):
            self.assertNotIn(hidden, me, "the Account API shows customData and the name only")
        self.assertIn("name", me, "the member sees and changes their own name (MEM-02)")

        device = "2026-12-21T10:00:00.000Z"
        # The pendataan form (B1, notice v1.14): name, display copy with the
        # programme name and length, a later graduation and a different programme
        # length waiting for IT, the alternative email, phone and county, all
        # in one save (apps/sso/docs/member-data.md, sections 1b and 2).
        given = {
            "schema": 1,
            "noticeRead": {"version": "1.14", "at": device},
            "consents": {"phone": {"given": True, "version": "1.14", "at": device},
                         "county": {"given": True, "version": "1.14", "at": device}},
            "phone": "+353870000000",
            "county": "Cork",
            "alternativeEmail": {"address": "fake.student@example.test", "at": device},
            "display": {"campusEmail": "fake.student@example.test", "university": "Fake University Dublin",
                        "studyLevel": "master", "programmeName": "Computer Science",
                        "expectedGraduation": "2027-09", "programmeLength": "1_year_or_more", "at": device},
            "requests": {"expectedGraduation": {"value": "2028-06", "at": device},
                         "programmeLength": {"value": "under_1_year", "at": device}},
        }
        before_ms = time.time() * 1000
        status, _, saved = my_account(token, "PATCH", {"customData": given, "name": "Fake Student Renamed"}, origin=PUBLIC_URL)
        self.assertEqual(status, 200, saved)
        self.assertEqual(saved["customData"], given)
        self.assertEqual(saved["name"], "Fake Student Renamed")
        # Logto's own server time of the save: what the lifecycle job copies
        # as the official consent time (apps/sso/docs/member-data.md).
        user = mgmt("GET", f"/users/{S.users['fake-student']}")
        self.assertEqual(user["customData"], given)  # type: ignore[index]
        self.assertGreaterEqual(user["updatedAt"], before_ms - 5_000)  # type: ignore[index]
        self.assertLessEqual(user["updatedAt"], time.time() * 1000 + 5_000)  # type: ignore[index]

        withdrawn = json.loads(json.dumps(given))
        del withdrawn["phone"]
        withdrawn["consents"]["phone"] = {"given": False, "version": "1.14", "at": "2026-12-22T10:00:00.000Z"}
        status, _, saved = my_account(token, "PATCH", {"customData": withdrawn})
        self.assertEqual(status, 200, saved)
        user = mgmt("GET", f"/users/{S.users['fake-student']}")
        self.assertNotIn("phone", user["customData"], "withdrawing deletes the value (MEM-10)")  # type: ignore[index]
        self.assertEqual(user["customData"]["county"], "Cork")  # type: ignore[index]
        # Only this member changed.
        self.assertEqual(mgmt("GET", f"/users/{S.users['fake-board']}")["customData"], {})  # type: ignore[index]

    def test_35_only_custom_data_email_and_name_can_be_changed(self) -> None:
        """Name straight away (MEM-02); email (part D, switcher) only with the
        email scope and a code to both addresses; nothing else at all."""
        token = account_token("fake-alumni")
        status, _, body = my_account(token, "PATCH", {"name": "Fake Alumni Renamed"})
        self.assertEqual(status, 200, body)
        self.assertEqual(mgmt("GET", f"/users/{S.users['fake-alumni']}")["name"], "Fake Alumni Renamed")  # type: ignore[index]
        for payload in ({"username": "fake_rename"}, {"avatar": "https://example.test/a.png"}):
            status, _, body = my_account(token, "PATCH", payload)
            self.assertIn(status, (400, 403), (payload, body))
        status, _, body = sso("/api/my-account/primary-email", "POST",
                              {"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
                              json.dumps({"email": "fake@example.test", "newIdentifierVerificationRecordId": "x"}).encode())
        self.assertIn(status, (400, 401, 403, 422), body[:300])
        # With the email scope: still no change without both codes.
        with_email = account_token("fake-alumni", scopes="openid profile custom_data email")
        status, _, me = my_account(with_email)
        self.assertEqual(status, 200, me)
        self.assertIn("primaryEmail", me, "the email scope shows the sign-in email")
        for extra in ({}, {"logto-verification-id": "not-a-record"}):
            status, _, raw = sso("/api/my-account/primary-email", "POST",
                                 {"Authorization": f"Bearer {with_email}", "Content-Type": "application/json", **extra},
                                 json.dumps({"email": "fake.new@example.test", "newIdentifierVerificationRecordId": "not-a-record"}).encode())
            self.assertIn(status, (400, 401), raw[:300])
            self.assertIn(json.loads(raw).get("code"), ("verification_record.permission_denied", "verification_record.not_found"), raw[:300])
        self.assertIsNone(mgmt("GET", f"/users/{S.users['fake-alumni']}").get("primaryEmail"))  # type: ignore[union-attr]
        status, _, raw = sso("/api/my-account/primary-phone", "POST",
                             {"Authorization": f"Bearer {with_email}", "Content-Type": "application/json"},
                             json.dumps({"phone": "353870000002", "newIdentifierVerificationRecordId": "x"}).encode())
        self.assertIn(status, (400, 401, 403), raw[:300])

    def test_36_dashboard_tokens_cannot_use_it(self) -> None:
        """The dashboard asks for roles only (MEM-06): its API token is not
        an Account API token, and without custom_data nothing is shown or saved."""
        status, _, _ = my_account(member_token("fake-alumni"))
        self.assertEqual(status, 401)
        plain = account_token("fake-alumni", client_id=S.spa_id, scopes="openid profile")
        status, _, me = my_account(plain)
        self.assertEqual(status, 200, me)
        self.assertNotIn("customData", me)
        status, _, body = my_account(plain, "PATCH", {"customData": {"phone": "+353870000001"}})
        # Logto 1.47 answers a missing custom_data scope with 400 auth.unauthorized.
        self.assertIn(status, (400, 401, 403), body)
        self.assertEqual(body.get("code"), "auth.unauthorized", body)
        self.assertEqual(mgmt("GET", f"/users/{S.users['fake-alumni']}")["customData"], {})  # type: ignore[index]
        status, _, _ = my_account("not-a-token")
        self.assertEqual(status, 401)

    def test_37_browser_may_call_it_from_the_platform(self) -> None:
        """CORS preflight of the PATCH the account pages send."""
        status, headers, _ = sso("/api/my-account", "OPTIONS", {
            "Origin": PUBLIC_URL,
            "Access-Control-Request-Method": "PATCH",
            "Access-Control-Request-Headers": "authorization,content-type",
        })
        self.assertIn(status, (200, 204))
        self.assertIn(headers.get("access-control-allow-origin"), (PUBLIC_URL, "*"))
        self.assertIn("PATCH", headers.get("access-control-allow-methods", "").upper())
        # The switcher (notice part D) sends the identity check as a header,
        # and the codes through the verification API.
        for path, wanted in (("/api/my-account/primary-email", "authorization,content-type,logto-verification-id"),
                             ("/api/verifications/verification-code", "authorization,content-type"),
                             ("/api/verifications/verification-code/verify", "authorization,content-type")):
            status, headers, _ = sso(path, "OPTIONS", {
                "Origin": PUBLIC_URL,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": wanted,
            })
            self.assertIn(status, (200, 204), path)
            self.assertIn(headers.get("access-control-allow-origin"), (PUBLIC_URL, "*"), path)
            allowed = headers.get("access-control-allow-headers", "").lower()
            for header in wanted.split(","):
                self.assertIn(header, allowed, (path, header))

    def test_38_no_member_data_in_platform_logs(self) -> None:
        text = logs(WEB)
        for value in ("+353870000000", "Cork", "Computer Science", "custom_data", "customData"):
            self.assertNotIn(value, text)

    # ---------------------------------------------------------- platform --
    def test_40_page_config_and_headers(self) -> None:
        status, headers, body = web("/")
        self.assertEqual(status, 200)
        self.assertIn(b'<script type="module" src="/app.js">', body)
        self.assertIn(f"connect-src 'self' {ENDPOINT}", headers["content-security-policy"])
        status, _, body = web("/config.json")
        self.assertEqual(json.loads(body), {"endpoint": ENDPOINT, "appId": S.spa_id, "accountAppId": S.akun_id,
                                            "resource": S.resource, "scopes": ["app:2fauth", "app:artikel", "app:blast", "app:it", "app:jastip", "app:pdf", "app:qr", "app:shortlink", "app:tree"]})
        status, headers, body = web("/app.js")
        self.assertEqual(status, 200)
        self.assertGreater(len(body), 10_000)
        for path in ("/akun/", "/akun/pengaturan", "/akun/callback?code=fake&state=fake"):
            status, headers, body = web(path)
            self.assertEqual(status, 200, path)
            self.assertIn(b'<script type="module" src="/akun.js">', body, path)
            self.assertIn(b"Pendataan Anggota PPI Irlandia", body, path)
            self.assertIn(f"connect-src 'self' {ENDPOINT}", headers["content-security-policy"])
        status, _, body = web("/akun.js")
        self.assertEqual(status, 200)
        self.assertGreater(len(body), 10_000)
        for icon in ("2fauth", "shortlink", "tree", "pdf", "blast", "artikel", "jastip"):
            status, _, _ = web(f"/icons/{icon}.svg")
            self.assertEqual(status, 200, icon)
        # The PPI logo files reach the image through the "brand" build context.
        for name in ("sky-blue", "coral", "tangerine", "sunshine", "lime", "mint", "teal", "indigo", "violet", "magenta", "pink"):
            status, headers, body = web(f"/brand/ppi-8bit-{name}.svg")
            self.assertEqual(status, 200, name)
            self.assertEqual(headers["content-type"], "image/svg+xml", name)
            self.assertTrue(body.startswith(b"<svg"), name)
        status, headers, body = web("/")
        self.assertIn(b'<link rel="icon" type="image/svg+xml" href="/brand/ppi-8bit-sky-blue.svg">', body)
        # The design foundation and the official logo reach the image through
        # the "ui" and "brand" build contexts (server/assets.js checks them).
        self.assertIn(b'<script src="/ui/theme.js"></script>', body)
        self.assertIn(b'<img src="/brand/ppi-logo-main.svg" alt="PPI Irlandia" width="27" height="40">', body)
        self.assertIn("font-src 'self'", headers["content-security-policy"])
        for path, kind in (("/ui/ppi.css", "text/css; charset=utf-8"), ("/ui/theme.js", "text/javascript; charset=utf-8"),
                           ("/ui/fonts/inter-400.woff2", "font/woff2"), ("/ui/fonts/courier-prime-700.woff2", "font/woff2"),
                           ("/ui/icons/sun.svg", "image/svg+xml"), ("/brand/ppi-logo-main.svg", "image/svg+xml")):
            status, ui_headers, ui_body = web(path)
            self.assertEqual(status, 200, path)
            self.assertEqual(ui_headers["content-type"], kind, path)
            self.assertGreater(len(ui_body), 300, path)
        status, ui_headers, _ = web("/brand/ppi-logo-main.svg")
        self.assertEqual(ui_headers["content-security-policy"], "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
        for path in ("/ui/README.md", "/ui/fonts/SHA256SUMS", "/assets/ui/ppi.css"):
            self.assertEqual(web(path)[0], 404, path)

    def test_41_runs_as_non_root_with_read_only_code(self) -> None:
        self.assertNotEqual(docker("exec", WEB, "id", "-u").stdout.strip(), "0")
        for path in ("/app/server/index.js", "/app/config/apps.json", "/app/dist/app.js", "/app/dist/akun.js", "/app/web/akun.html",
                     "/app/web/tiles.js", "/assets/brand/ppi-8bit-sky-blue.svg", "/assets/brand/ppi-logo-main.svg",
                     "/assets/ui/ppi.css", "/assets/ui/fonts/inter-400.woff2"):
            self.assertNotEqual(docker("exec", WEB, "test", "-w", path, check=False).returncode, 0, path)
        self.assertNotEqual(docker("exec", WEB, "sh", "-c", "command -v npm", check=False).returncode, 0, "npm is in the image")

    def test_42_no_member_data_in_logs(self) -> None:
        text = logs(WEB)
        for user_id in S.users.values():
            self.assertNotIn(user_id, text)
        self.assertNotIn("eyJ", text)  # no JWT
        self.assertIn('"event":"token_rejected"', text)

    def test_43_stops_quickly(self) -> None:
        started = time.time()
        docker("stop", "-t", "15", WEB)
        self.assertLess(time.time() - started, 11, "must stop within Cloud Run's 10 s")
        self.assertEqual(docker("inspect", "-f", "{{.State.ExitCode}}", WEB).stdout.strip(), "0", logs(WEB)[-2000:])

    def test_44_bad_settings_refuse_to_start(self) -> None:
        env = {**S.env, "LOGTO_ENDPOINT": "http://sso.example.com"}
        args = ["run", "--rm"]
        for key in env:
            args += ["-e", key]
        res = docker(*args, PLATFORM_IMAGE, env={**os.environ, **env}, check=False, timeout=60)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("LOGTO_ENDPOINT must use https://", res.stderr)

    def test_45_waits_for_a_cold_sso(self) -> None:
        """The SSO scales to zero: a fresh platform instance (no keys cached)
        waits for Logto to start instead of answering 503."""
        token = member_token("fake-student")
        docker("stop", "-t", "10", SSO)
        start_container(COLD, PLATFORM_IMAGE, S.env, COLD_PORT, "platform-cold.test")
        wait_for(COLD, READY)
        waking = threading.Timer(3, lambda: docker("start", SSO))
        started = time.time()
        waking.start()
        try:
            status, _, body = request(COLD_PORT, WEB_HOST, "/api/apps",
                                      headers={"Authorization": f"Bearer {token}"}, timeout=70)
        finally:
            waking.join()
        waited = time.time() - started
        self.assertEqual(status, 200, body[:300])
        self.assertIn("2fauth", [app["id"] for app in json.loads(body)["apps"]])
        self.assertGreater(waited, 3, "answered before Logto was started")
        self.assertLess(waited, 46)
        S.notes.append(f"cold SSO: apps after {waited:.0f}s")


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2, failfast=True).result
    for note in S.notes:
        print("note:", note)
    sys.exit(0 if result.wasSuccessful() else 1)
