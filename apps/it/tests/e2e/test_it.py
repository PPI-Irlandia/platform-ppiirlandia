#!/usr/bin/env python3
"""End-to-end tests for the PPI Irlandia IT panel (apps/it).

Runs the real pieces together: PostgreSQL 17 with the ppi tables, the short
links, the tree pages and the role ppi_it_panel (apps/sso/sql/ppi-members.sql,
shortlink.sql, tree.sql, it-panel.sql), the pinned
Logto image the way the SSO deploys it (apps/sso/scripts/render_env.sh), and
the panel image built from apps/it with the settings from deploy/env.yaml
plus the one secret IT_PANEL_SECRET, a fake Discord (a few lines of Node
in the panel image) that records the sign-up alert's posts, a fake Brevo
(apps/blast/tests/e2e/fake-smtp.mjs) that keeps the approval emails, and the daily
lifecycle job as it is on main (apps/sso/tools/lifecycle), run against the
same Logto and database.

Logto is set up through its Management API as apps/sso/config/logto.yaml
describes it: the API resource with the permission it:panel, the roles, the
single page app "PPI IT", a machine-to-machine app for the panel, and the
authenticator app (TOTP) as a sign-in factor. IT members sign in the way the
panel page does (web/main.js): authorization code with PKCE and
acr_values=urn:logto:acr:mfa, through Logto's Experience API (the calls its
sign-in pages make), then the refresh token for the panel's API resource,
as the Logto browser SDK does. No token exchange: the acr claim is only
carried by real sign-ins.

Every value is made up: *.test host names, fake names, example.test
addresses, random passwords and secrets made for this run. Run with
tests/run.sh (needs docker, Node 20+, yq or PyYAML and Python 3.10+). Tests run in
order and share one set of containers.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import http.client
import json
import os
import secrets
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from email import message_from_string, policy
from email.message import EmailMessage
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP_DIR = HERE.parent.parent
SSO_DIR = APP_DIR.parent / "sso"

PG_IMAGE = "docker.io/library/postgres:17.12-alpine3.25@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325"
IT_IMAGE = os.environ.get("IT_IMAGE", "ppi-it:ci")


def _logto_image() -> str:
    for line in (SSO_DIR / "deploy" / "image.txt").read_text().splitlines():
        if line.strip() and not line.startswith("#"):
            return line.strip()
    raise AssertionError("apps/sso/deploy/image.txt has no image")


LOGTO_IMAGE = _logto_image()

NET = "ppiit-net"
DB = "ppiit-db"
SSO = "ppiit-sso"
WEB = "ppiit-web"
BAD = "ppiit-bad"
DISCORD = "ppiit-discord"
SMTP = "ppiit-smtp"
NOKEY = "ppiit-nokey"
SSO_PORT = 18280
WEB_PORT = 18290
DISCORD_PORT = 18295
SMTP_VIEW_PORT = 18296
NOKEY_PORT = 18297
# Inside the docker network the containers reach each other by these names,
# on the container port 8080 (the database on 5432). From the host we connect
# to 127.0.0.1 and send the same Host header.
SSO_HOST = "sso.test:8080"
WEB_HOST = "it.test:8080"
DB_HOST = "db.test"  # settings.js allows sslmode=disable only on *.test
DISCORD_HOST = "discord.test:8080"  # settings.js allows http:// only on *.test
FAKE_SMTP = APP_DIR.parent / "blast" / "tests" / "e2e" / "fake-smtp.mjs"
VERIFIER_ROLE = "1585396008182091857"  # apps/it/server/discord.json
# The fake Discord: records each webhook post, GET /posts lists them.
FAKE_DISCORD_JS = (
    "const posts = [];"
    "process.getBuiltinModule('node:http').createServer((req, res) => {"
    " let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => {"
    "  if (req.method === 'POST' && req.url.startsWith('/api/webhooks/')) {"
    "   posts.push({ path: req.url, type: req.headers['content-type'], body }); res.writeHead(204); return res.end(); }"
    "  if (req.url === '/posts') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(posts)); }"
    "  res.writeHead(404); res.end(); }); })"
    ".listen(8080, () => console.log('fake discord ready'));"
)
ENDPOINT = f"http://{SSO_HOST}"
PUBLIC_URL = f"http://{WEB_HOST}"
PLATFORM_URL = "http://platform.test:8080"
REDIRECT_URI = f"{PUBLIC_URL}/callback"
MGMT_RESOURCE = "https://default.logto.app/api"
ACR_MFA = "urn:logto:acr:mfa"
START_TIMEOUT = 300
READY = '"event":"ready"'


class S:
    """Shared state for the whole run (made-up values only)."""

    db_password = secrets.token_hex(16)
    pg_password = secrets.token_hex(16)
    panel_db_password = secrets.token_hex(16)
    lifecycle_db_password = secrets.token_hex(16)
    m2m_id = "ppitestm2m" + secrets.token_hex(4)
    m2m_secret = secrets.token_hex(24)
    panel_m2m_id = "ppitestit" + secrets.token_hex(4)
    panel_m2m_secret = secrets.token_hex(24)
    # The Logto webhook's signing key and the Discord webhook token.
    hook_key = secrets.token_urlsafe(24)
    discord_token = secrets.token_urlsafe(51)
    # Brevo's SMTP login and key.
    smtp_login = "fake-login@brevo.test"
    smtp_key = secrets.token_urlsafe(24)
    mgmt_token = ""
    env: dict[str, str] = {}
    resource = ""
    resource_id = ""
    scope_panel = ""
    roles: dict[str, str] = {}
    # key -> {"id", "username", "password", "name", "email", "secret", "last_step"}
    users: dict[str, dict] = {}
    spa_id = ""
    tokens: dict[str, dict] = {}
    corrections: dict[str, int] = {}
    notes: list[str] = []
    job_output = ""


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


def request_raw(port: int, host: str, path: str, method: str = "GET", headers: dict | None = None,
                body: bytes | None = None, timeout: int = 60) -> tuple[int, list[tuple[str, str]], bytes]:
    """One HTTP request to 127.0.0.1 with a Host header; every header line
    (Set-Cookie can come more than once)."""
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
        return res.status, [(k.lower(), v) for k, v in res.getheaders()], res.read()
    finally:
        conn.close()


def request(port: int, host: str, path: str, method: str = "GET", headers: dict | None = None,
            body: bytes | None = None, timeout: int = 60) -> tuple[int, dict, bytes]:
    status, lines, raw = request_raw(port, host, path, method, headers, body, timeout)
    return status, dict(lines), raw


def sso(path: str, method: str = "GET", headers: dict | None = None, body: bytes | None = None):
    return request(SSO_PORT, SSO_HOST, path, method, headers, body)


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


def role_names(user: str) -> set[str]:
    return {r["name"] for r in mgmt("GET", f"/users/{S.users[user]['id']}/roles")}  # type: ignore[union-attr,index]


def claims(token: str) -> dict:
    part = token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))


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


def psql(sql: str, variables: dict[str, str] | None = None, user: str = "logto") -> str:
    """SQL in the database container as the owner of Logto's tables (role
    logto, as the admin session runs the apps/sso/sql files)."""
    args = ["exec", "-i", DB, "psql", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-U", user, "-d", "logto"]
    for key, value in (variables or {}).items():
        args += ["-v", f"{key}={value}"]
    args += ["-f", "-"]
    return docker(*args, input_text=sql).stdout


def psql_as_panel(sql: str) -> subprocess.CompletedProcess:
    """One statement as the role ppi_it_panel (local socket, no password),
    allowed to fail: for the checks of what the role may not do."""
    return docker("exec", "-i", DB, "psql", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-U", "ppi_it_panel", "-d", "logto",
                  "-f", "-", input_text=sql, check=False)


def rows(sql: str, variables: dict[str, str] | None = None) -> list[dict]:
    """Rows of one select as dicts."""
    out = psql(f"select coalesce(json_agg(t), '[]'::json) from ({sql}) t;\n", variables)
    return json.loads(out.strip())


def ids() -> dict[str, str]:
    """psql variables: each fake user's Logto ID by key."""
    return {key: u["id"] for key, u in S.users.items()}


def panel_env(**overrides: str) -> dict[str, str]:
    """deploy/env.yaml plus what the deploy adds, with test addresses."""
    env = yaml_to_dict((APP_DIR / "deploy" / "env.yaml").read_text())
    env.update(LOGTO_ENDPOINT=ENDPOINT, PUBLIC_URL=PUBLIC_URL, PLATFORM_URL=PLATFORM_URL, LOGTO_APP_ID=S.spa_id)
    env["IT_PANEL_SECRET"] = json.dumps({
        "logtoAppId": S.panel_m2m_id,
        "logtoAppSecret": S.panel_m2m_secret,
        "databaseUrl": f"postgresql://ppi_it_panel:{S.panel_db_password}@{DB_HOST}:5432/logto?sslmode=disable",
        "discordWebhookUrl": f"http://{DISCORD_HOST}/api/webhooks/123456789012345678/{S.discord_token}",
        "logtoHookSigningKey": S.hook_key,
        "smtpLogin": S.smtp_login,
        "smtpKey": S.smtp_key,
    })
    # The fake Brevo; settings.js takes only a *.test host here.
    env.update(SMTP_HOST="smtp.test", SMTP_PORT="2525")
    env.update(overrides)
    return env


def api(token: str | None, path: str, payload: object | None = None, headers: dict | None = None,
        method: str | None = None, port: int = WEB_PORT) -> tuple[int, dict, object]:
    """A call to the panel's API as the page makes it (POST with JSON and
    the page's Origin)."""
    h: dict[str, str] = {}
    if token:
        h["Authorization"] = f"Bearer {token}"
    body = None
    if payload is not None:
        h["Content-Type"] = "application/json"
        h["Origin"] = PUBLIC_URL
        body = json.dumps(payload).encode()
    h.update(headers or {})
    status, res_headers, raw = request(port, WEB_HOST, path, method or ("POST" if body is not None else "GET"), h, body)
    return status, res_headers, (json.loads(raw) if raw[:1] in (b"{", b"[") else raw)


def discord_posts() -> list[dict]:
    status, _, raw = request(DISCORD_PORT, DISCORD_HOST, "/posts")
    assert status == 200, status
    return json.loads(raw)


def emails() -> list[dict]:
    """Every email the fake Brevo accepted since clear_emails(): the envelope
    and the message."""
    status, _, raw = request(SMTP_VIEW_PORT, "smtp.test:8080", "/messages")
    assert status == 200, status
    return [{**m, "message": message_from_string(m["data"], policy=policy.default)} for m in json.loads(raw)]


def clear_emails() -> None:
    assert request(SMTP_VIEW_PORT, "smtp.test:8080", "/messages", "DELETE")[0] == 200


def email_part(message: EmailMessage, kind: str) -> str:
    return message.get_body((kind,)).get_content().replace("\r\n", "\n")  # type: ignore[union-attr]


def approve_new(key: str, name: str, email: str, role: str = "student", port: int = WEB_PORT) -> dict:
    """A fake sign-up that finished pendataan, approved; its result."""
    token = token_for("it_totp")
    who = new_sign_up(key, name, email)
    activate(key)
    version = waiting_list(token)[who]["version"]
    status, _, body = api(token, "/api/approve", {"role": role, "items": [{"userId": who, "version": version}]}, port=port)
    assert status == 200, status
    return body["results"][0]  # type: ignore[index]


def resend(key: str, by: str = "it_totp", **more: bool) -> dict:
    return ok(token_for(by), "/api/resend-email", {"items": [{"userId": S.users[key]["id"], **more}]})["results"][0]


def email_shown(key: str) -> str | None:
    """The email's state in the tab "Anggota"."""
    who = S.users[key]
    return next(m["approvalEmail"] for m in ok(token_for("it_totp"), "/api/members")["members"] if m["userId"] == who["id"])


def set_email_row(key: str, status: str, minutes: int) -> None:
    psql("update ppi.approval_emails set status = :'status', at = now() - make_interval(mins => :minutes) where user_id = :'who';\n",
         {"status": status, "minutes": str(minutes), "who": S.users[key]["id"]})


def logto_hook(user: str, event: str = "User.Data.Updated", key: str | None = None) -> int:
    """Logto's webhook request for one account, as Logto 1.47 sends it: the
    whole account in "data", signed with HMAC-SHA256 of the body. (The test's
    Logto cannot send it itself: it refuses private addresses.)"""
    account = mgmt("GET", f"/users/{S.users[user]['id']}")
    body = json.dumps({
        "event": event, "createdAt": "2026-12-01T10:00:00.000Z", "hookId": "fakehook0001",
        "deliveryId": secrets.token_hex(8), "path": "/my-account", "method": "PATCH", "status": 200, "params": {},
        "userAgent": "fake browser", "data": account,
    }).encode()
    signature = hmac.new((key or S.hook_key).encode(), body, hashlib.sha256).hexdigest()
    status, _, _ = request(WEB_PORT, WEB_HOST, "/hooks/logto", "POST", {
        "Content-Type": "application/json", "User-Agent": "Logto (https://logto.io/)", "logto-signature-sha-256": signature,
    }, body)
    return status


def activate(user: str, **more: object) -> None:
    """What B1 ("Simpan dan aktifkan akun") saves through the Account API;
    `more`: other customData keys of the form."""
    mgmt("PATCH", f"/users/{S.users[user]['id']}/custom-data",
         {"customData": {"noticeRead": {"version": "1.5", "at": "2026-12-01T10:00:00.000Z"}, **more}})


def new_sign_up(key: str, name: str, email: str) -> str:
    """A fake self sign-up: an account without a role, form not filled in."""
    u = {"username": f"fake_{key}_{secrets.token_hex(3)}", "password": secrets.token_urlsafe(18), "name": name, "email": email}
    u["id"] = mgmt("POST", "/users", {"username": u["username"], "password": u["password"], "name": name, "primaryEmail": email})["id"]  # type: ignore[index]
    S.users[key] = u
    return u["id"]


def waiting_list(token: str) -> dict[str, dict]:
    """The tab "Menunggu verifikasi", by account ID."""
    return {p["userId"]: p for p in ok(token, "/api/pending")["pending"]}


def lifecycle_job() -> str:
    """One run of the daily lifecycle job in apply mode, as the workflow
    sso-lifecycle does it, with psql inside the database container."""
    with tempfile.TemporaryDirectory(prefix="ppiit-psql-") as tmp:
        wrapper = Path(tmp) / "psql"
        wrapper.write_text(
            "#!/bin/sh\nexec docker exec -i -e PGHOST -e PGPORT -e PGUSER -e PGPASSWORD -e PGDATABASE"
            f" -e PGSSLMODE -e PGAPPNAME {DB} psql \"$@\"\n"
        )
        wrapper.chmod(0o700)
        res = run("node", str(SSO_DIR / "tools" / "lifecycle" / "lifecycle.mjs"), check=False, timeout=180, env={
            **{k: v for k, v in os.environ.items() if not k.startswith("PG")},
            "LOGTO_ENDPOINT": f"http://127.0.0.1:{SSO_PORT}",
            "PPI_LIFECYCLE_APP_ID": S.m2m_id,
            "PPI_LIFECYCLE_APP_SECRET": S.m2m_secret,
            "PPI_LIFECYCLE_DB_URL": f"postgresql://ppi_lifecycle:{S.lifecycle_db_password}@127.0.0.1:5432/logto?sslmode=disable",
            "PPI_LIFECYCLE_MODE": "apply",
            "PPI_PSQL": str(wrapper),
        })
    assert res.returncode == 0, f"lifecycle job: {res.returncode}\n{res.stdout[-3000:]}{res.stderr[-1000:]}"
    return res.stdout + res.stderr


def member_records(key: str) -> dict:
    """Everything the database and Logto keep about one member, without the
    times and with the account's own ID and address left out."""
    u = S.users[key]
    who = {"who": u["id"], "email": u["email"], "alternative": u["alternative"]}
    addresses = {u["email"]: "SIGN-IN", u["alternative"]: "ALTERNATIVE"}
    return {
        "member": rows("select to_jsonb(m) - 'user_id' - 'created_at' - 'updated_at' - 'verified_at' as m, verified_at is not null as verified"
                       " from ppi.members m where user_id = :'who'", who),
        "emails": rows("select replace(replace(email, :'email', 'SIGN-IN'), :'alternative', 'ALTERNATIVE') as email, kind, source, verified_at is not null as verified"
                       " from ppi.member_emails where user_id = :'who' order by kind", who),
        "consents": rows("select choice, given, version, device_at from ppi.member_consents where user_id = :'who' order by choice", who),
        "corrections": rows("select field, proposed, decided_at from ppi.member_corrections where user_id = :'who' order by field", who),
        "customData": without_times(mgmt("GET", f"/users/{who['who']}/custom-data"), addresses),
        "roles": sorted(role_names(key)),
    }


def without_times(value: object, addresses: dict[str, str]) -> object:
    if isinstance(value, dict):
        return {k: without_times(v, addresses) for k, v in value.items() if k != "at"}
    return addresses.get(value, value) if isinstance(value, str) else value


def ok(token: str, path: str, payload: object | None = None) -> dict:
    status, _, body = api(token, path, payload)
    if status != 200:
        raise AssertionError(f"{path}: {status} {body!r:.400}")
    return body  # type: ignore[return-value]


def results(token: str, path: str, payload: object) -> list[str]:
    return [r["result"] for r in ok(token, path, payload)["results"]]


def totp(secret_b32: str, at: int, period: int = 30, digits: int = 6) -> str:
    """RFC 6238, as an authenticator app computes it."""
    key = base64.b32decode(secret_b32.upper() + "=" * (-len(secret_b32) % 8))
    digest = hmac.new(key, struct.pack(">Q", at // period), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code = (struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF) % (10 ** digits)
    return str(code).zfill(digits)


def next_code(user: dict) -> str:
    """A code from a time step not used before: Logto refuses a code whose
    step it has already seen for the account (replay protection), so a
    second sign-in in the same 30 seconds waits for the next step."""
    while True:
        step = int(time.time()) // 30
        if step > user.get("last_step", -1):
            break
        time.sleep(30 - time.time() % 30 + 0.5)
    user["last_step"] = step
    return totp(user["secret"], step * 30)


def member_mfa_types(user: str) -> list[str]:
    return [v["type"] for v in mgmt("GET", f"/users/{S.users[user]['id']}/mfa-verifications")]  # type: ignore[union-attr,index]


class Browser:
    """A person's browser on Logto: keeps cookies, follows nothing by itself."""

    def __init__(self) -> None:
        self.cookies: dict[str, str] = {}

    def call(self, path: str, method: str = "GET", payload: object | None = None, form_data: dict | None = None) -> tuple[int, dict, bytes]:
        headers = {}
        body = None
        if self.cookies:
            headers["Cookie"] = "; ".join(f"{k}={v}" for k, v in self.cookies.items())
        if payload is not None:
            headers["Content-Type"] = "application/json"
            body = json.dumps(payload).encode()
        elif form_data is not None:
            headers["Content-Type"] = "application/x-www-form-urlencoded"
            body = urllib.parse.urlencode(form_data).encode()
        elif method in ("POST", "PUT", "PATCH"):
            body = b""
        status, lines, raw = request_raw(SSO_PORT, SSO_HOST, path, method, headers, body)
        for name, value in lines:
            if name == "set-cookie":
                cookie_name, _, cookie_value = value.split(";", 1)[0].partition("=")
                if cookie_value and "expires=thu, 01 jan 1970" not in value.lower():
                    self.cookies[cookie_name.strip()] = cookie_value.strip()
                else:
                    self.cookies.pop(cookie_name.strip(), None)
        return status, dict(lines), raw

    def expect(self, path: str, method: str, payload: object | None, status: int) -> dict:
        got, _, raw = self.call(path, method, payload)
        if got != status:
            raise AssertionError(f"{method} {path}: {got} {raw[:400]!r}")
        return json.loads(raw) if raw else {}


class SignInRefused(AssertionError):
    def __init__(self, status: int, code: str, raw: bytes) -> None:
        super().__init__(f"submit refused: {status} {code} {raw[:400]!r}")
        self.status = status
        self.code = code


def sign_in(user: str, acr: bool = True, allow_enrol: bool = False) -> dict:
    """Signs a fake person in to "PPI IT" as the panel page does and returns
    {"access": token for IT_API_RESOURCE, "claims": its claims, "steps":
    what Logto asked for}. With allow_enrol, a person without an
    authenticator app sets one up when Logto asks for it."""
    u = S.users[user]
    steps: list[str] = []
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    state = secrets.token_hex(8)
    params = {
        "client_id": S.spa_id, "redirect_uri": REDIRECT_URI, "response_type": "code",
        "scope": "openid profile it:panel", "resource": S.resource,
        "state": state, "code_challenge": challenge, "code_challenge_method": "S256",
        # The Logto browser SDK asks with prompt=consent by default.
        "prompt": "consent",
    }
    if acr:
        params["acr_values"] = ACR_MFA
    b = Browser()
    status, headers, raw = b.call("/oidc/auth?" + urllib.parse.urlencode(params))
    if status not in (302, 303) or "/sign-in" not in headers.get("location", ""):
        raise AssertionError(f"/oidc/auth: {status} {headers.get('location')} {raw[:300]!r}")

    b.expect("/api/experience", "PUT", {"interactionEvent": "SignIn"}, 204)
    verification_id = b.expect("/api/experience/verification/password", "POST",
                               {"identifier": {"type": "username", "value": u["username"]}, "password": u["password"]}, 200)["verificationId"]
    b.expect("/api/experience/identification", "POST", {"verificationId": verification_id}, 204)

    location = ""
    for _ in range(6):
        status, _, raw = b.call("/api/experience/submit", "POST")
        if status == 200:
            location = json.loads(raw)["redirectTo"]
            break
        body = json.loads(raw) if raw[:1] == b"{" else {}
        code = body.get("code", "")
        data = body.get("data") or {}
        if status == 403 and code == "session.mfa.require_mfa_verification" and u.get("secret"):
            # The authenticator app the account already has.
            b.expect("/api/experience/verification/totp/verify", "POST", {"code": next_code(u)}, 200)
            steps.append("totp")
        elif status == 422 and code == "user.missing_mfa" and allow_enrol and "Totp" in data.get("availableFactors", []):
            # Setting up the authenticator app during this sign-in: a new
            # secret, a code from it, then bind it to the account.
            created = b.expect("/api/experience/verification/totp/secret", "POST", None, 200)
            u["secret"] = created["secret"]
            b.expect("/api/experience/verification/totp/verify", "POST",
                     {"code": next_code(u), "verificationId": created["verificationId"]}, 200)
            b.expect("/api/experience/profile/mfa", "POST", {"type": "Totp", "verificationId": created["verificationId"]}, 204)
            steps.append("enrol")
        elif status == 422 and code == "user.missing_mfa" and data.get("skippable"):
            b.expect("/api/experience/profile/mfa/mfa-skipped", "POST", None, 204)
            steps.append("skip")
        elif status == 422 and code == "session.mfa.suggest_additional_mfa":
            b.expect("/api/experience/profile/mfa/mfa-suggestion-skipped", "POST", None, 204)
            steps.append("skip_suggestion")
        else:
            raise SignInRefused(status, code, raw)
    else:
        raise AssertionError(f"sign-in did not finish: {steps}")

    for _ in range(10):
        if location.startswith(REDIRECT_URI):
            break
        target = urllib.parse.urlsplit(location)
        if target.netloc not in ("", SSO_HOST):
            raise AssertionError(f"left the sign-in service before the app: {location[:200]}")
        status, headers, raw = b.call(target.path + (f"?{target.query}" if target.query else ""))
        if status not in (302, 303):
            if target.path.startswith("/consent"):
                # Logto passes /consent straight on for first-party apps
                # (its auto-consent); a page here means it asks the person.
                raise AssertionError("Logto shows a consent page to the first-party app PPI IT")
            raise AssertionError(f"{target.path}: {status} {raw[:300]!r}")
        location = headers["location"]
    back = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(location).query))
    if back.get("state") != state or "code" not in back:
        raise AssertionError(f"back at the app without a code: {sorted(back)} {back.get('error')} {back.get('error_description')}")

    # The code for tokens, then the refresh token for the API resource: what
    # the Logto browser SDK does (handleSignInCallback, getAccessToken).
    status, _, raw = b.call("/oidc/token", "POST", form_data={
        "grant_type": "authorization_code", "code": back["code"], "redirect_uri": REDIRECT_URI,
        "client_id": S.spa_id, "code_verifier": verifier,
    })
    if status != 200:
        raise AssertionError(f"code exchange: {status} {raw[:300]!r}")
    tokens = json.loads(raw)
    if "refresh_token" not in tokens:
        raise AssertionError(f"no refresh token without offline_access (scope {tokens.get('scope')!r})")
    status, _, raw = b.call("/oidc/token", "POST", form_data={
        "grant_type": "refresh_token", "refresh_token": tokens["refresh_token"], "client_id": S.spa_id, "resource": S.resource,
    })
    if status != 200:
        raise AssertionError(f"refresh for the resource: {status} {raw[:300]!r}")
    access = json.loads(raw)["access_token"]
    if access.count(".") != 2 or claims(access).get("aud") != S.resource:
        raise AssertionError("the access token is not a JWT for IT_API_RESOURCE")
    return {"access": access, "claims": claims(access), "steps": steps}


def token_for(user: str) -> str:
    """The IT member's panel token, signed in again shortly before it ends
    (the resource's tokens last 10 minutes)."""
    cached = S.tokens.get(user)
    if not cached or cached["claims"]["exp"] - time.time() < 90:
        S.tokens[user] = sign_in(user)
    return S.tokens[user]["access"]


def cleanup() -> None:
    for name in (BAD, NOKEY, WEB, SMTP, DISCORD, SSO, DB):
        run("docker", "rm", "-f", "-v", name, check=False)
    run("docker", "network", "rm", NET, check=False)


# ------------------------------------------------------------------ tests --
class ItPanelTests(unittest.TestCase):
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
        start_container(DISCORD, IT_IMAGE, {}, DISCORD_PORT, "discord.test",
                        extra=["--entrypoint", "node"], command=["-e", FAKE_DISCORD_JS])
        wait_for(DISCORD, "fake discord ready")
        start_container(SMTP, IT_IMAGE, {"FAKE_SMTP_USER": S.smtp_login, "FAKE_SMTP_PASS": S.smtp_key, "FAKE_HTTP_PORT": "8080"},
                        SMTP_VIEW_PORT, "smtp.test", extra=["--entrypoint", "node", "-v", f"{FAKE_SMTP}:/fake/fake-smtp.mjs:ro"],
                        command=["/fake/fake-smtp.mjs"])
        wait_for(SMTP, "fake smtp on")

    @classmethod
    def tearDownClass(cls) -> None:
        if os.environ.get("KEEP_CONTAINERS") != "1":
            cleanup()

    # ------------------------------------------------------ Logto set-up --
    def test_01_management_access_for_the_test(self) -> None:
        """Two machine apps with the seeded Management API role: one for this
        test, one for the panel (the key in IT_PANEL_SECRET). The real admin
        makes the panel's in the Logto console (docs/setup.md)."""
        sql = (
            "insert into applications (tenant_id, id, name, secret, type, oidc_client_metadata) values "
            "('default', :'id', :'name', :'secret', 'MachineToMachine', '{\"redirectUris\":[],\"postLogoutRedirectUris\":[]}');\n"
            "insert into application_secrets (tenant_id, application_id, name, value) values ('default', :'id', 'test', :'secret');\n"
            "insert into applications_roles (tenant_id, id, application_id, role_id) "
            # Logto IDs are at most 21 characters: "r" + the 18-character app ID.
            "select 'default', 'r' || :'id', :'id', id from roles where tenant_id = 'default' "
            "and name = 'Logto Management API access' and type = 'MachineToMachine';\n"
        )
        for app_id, secret, name in ((S.m2m_id, S.m2m_secret, "Test only M2M"), (S.panel_m2m_id, S.panel_m2m_secret, "PPI IT panel (test)")):
            psql(sql, {"id": app_id, "secret": secret, "name": name}, user="postgres")
        result = token_request({"grant_type": "client_credentials", "resource": MGMT_RESOURCE, "scope": "all"},
                               basic=(S.m2m_id, S.m2m_secret))
        S.mgmt_token = result["access_token"]
        self.assertIn("all", result.get("scope", ""))

    def test_02_api_resource_and_permission(self) -> None:
        S.resource = yaml_to_dict((APP_DIR / "deploy" / "env.yaml").read_text())["IT_API_RESOURCE"]
        want = next(r for r in yaml_load((SSO_DIR / "config" / "logto.yaml").read_text())["resources"] if r["indicator"] == S.resource)
        resource = mgmt("POST", "/resources", {"name": want["name"], "indicator": S.resource, "accessTokenTtl": want["accessTokenTtl"]})
        S.resource_id = resource["id"]  # type: ignore[index]
        scope = mgmt("POST", f"/resources/{S.resource_id}/scopes", {"name": "it:panel", "description": "Use the IT panel"})
        S.scope_panel = scope["id"]  # type: ignore[index]

    def test_03_roles(self) -> None:
        for name in ("student", "alumni", "alumni-network", "it", "board"):
            body = {"name": name, "description": f"Fake {name} role", "type": "User"}
            if name == "it":
                body["scopeIds"] = [S.scope_panel]  # type: ignore[assignment]
            S.roles[name] = mgmt("POST", "/roles", body)["id"]  # type: ignore[index]

    def test_04_single_page_app(self) -> None:
        app = mgmt("POST", "/applications", {
            "name": "PPI IT",
            "type": "SPA",
            "oidcClientMetadata": {"redirectUris": [REDIRECT_URI], "postLogoutRedirectUris": [f"{PUBLIC_URL}/"]},
            # As in logto.yaml: a refresh token without offline_access, which
            # ends with the Logto session (web/signin.js).
            "customClientMetadata": {"alwaysIssueRefreshToken": True},
        })
        self.assertEqual(app["type"], "SPA")  # type: ignore[index]
        S.spa_id = app["id"]  # type: ignore[index]

    def test_05_authenticator_app_as_a_sign_in_factor(self) -> None:
        """Logto offers and checks only the factors turned on here, also for
        acr_values=urn:logto:acr:mfa. NoPrompt: members are never asked to
        set one up; accounts with one are asked for a code."""
        sie = mgmt("GET", "/sign-in-exp")
        self.assertTrue(
            any(m.get("identifier") == "username" and m.get("password") for m in sie["signIn"]["methods"]),  # type: ignore[index]
            "Logto's default username and password sign-in is on in a fresh database",
        )
        mgmt("PATCH", "/sign-in-exp", {"mfa": {"factors": ["Totp"], "policy": "NoPrompt"}})
        self.assertEqual(mgmt("GET", "/sign-in-exp")["mfa"]["factors"], ["Totp"])  # type: ignore[index]

    def test_06_ppi_tables_and_panel_role(self) -> None:
        """As the admin session does it (apps/sso/sql/it-panel.sql header),
        then the password the admin would reset in the Neon console."""
        for name in ("ppi-members.sql", "shortlink.sql", "tree.sql", "it-panel.sql", "lifecycle-role.sql"):
            psql((SSO_DIR / "sql" / name).read_text())
        psql("alter role ppi_it_panel password :'pw';\n", {"pw": S.panel_db_password})
        psql("alter role ppi_lifecycle password :'pw';\n", {"pw": S.lifecycle_db_password})

    def test_07_fake_people(self) -> None:
        in_list = json.loads((SSO_DIR / "docs" / "institutions.json").read_text())["institutions"][0]["domains"][0]["domain"]
        people = (
            # key, name, email, roles, authenticator app
            ("it_totp", "Fake IT Satu", None, ["it"], True),
            ("it_nototp", "Fake IT Dua", None, ["it"], False),
            ("it_optout", "Fake IT Tiga", None, ["it"], True),
            ("no_it", "Fake Bukan IT", None, ["student"], True),
            ("waiting", "Fake Menunggu Satu", "fake.waiting@example.test", [], False),
            ("waiting_in_list", "Fake Menunggu Dua", f"ppi-it-e2e-fake@{in_list}", [], False),
            ("student", "Fake Mahasiswa", "fake.student@example.test", ["student"], False),
            ("alumni", "Fake Alumni Pengurus", "fake.alumni@example.test", ["alumni", "board"], False),
        )
        for key, name, email, role_list, with_totp in people:
            u = {"username": f"fake_{key}_{secrets.token_hex(3)}", "password": secrets.token_urlsafe(18), "name": name, "email": email}
            body = {"username": u["username"], "password": u["password"], "name": name}
            if email:
                body["primaryEmail"] = email
            u["id"] = mgmt("POST", "/users", body)["id"]  # type: ignore[index]
            if role_list:
                mgmt("POST", f"/users/{u['id']}/roles", {"roleIds": [S.roles[r] for r in role_list]})
            if with_totp:
                created = mgmt("POST", f"/users/{u['id']}/mfa-verifications", {"type": "Totp"})
                self.assertEqual(created["type"], "Totp")  # type: ignore[index]
                u["secret"] = created["secret"]  # type: ignore[index]
            S.users[key] = u
        # Asked for no code at sign-in (the person's own choice in Logto);
        # an acr_values request still asks for it.
        mgmt("PATCH", f"/users/{S.users['it_optout']['id']}/logto-configs", {"mfa": {"skipMfaOnSignIn": True}})
        self.assertEqual(member_mfa_types("it_totp"), ["Totp"])
        self.assertEqual(member_mfa_types("it_nototp"), [])

    def test_08_fake_member_rows(self) -> None:
        """What the lifecycle job and the import would have written
        (apps/sso/docs/member-data.md). After the Logto accounts: ppi.members
        refers to public.users."""
        psql(
            "insert into ppi.members (user_id, source, verified_at, eligible) values"
            " (:'waiting', 'self_signup', null, false), (:'waiting_in_list', 'self_signup', null, false);\n"
            "update ppi.members set expected_graduation = '2020-06-01' where user_id = :'waiting_in_list';\n"
            "insert into ppi.members (user_id, source, verified_at, eligible, membership_type, university, study_level,"
            " programme_name, expected_graduation, programme_length) values"
            " (:'student', 'imported', now(), true, 'biasa', 'Fake University Dublin', 'master', 'Law & <b>Fake</b>', '2027-09-01', '1_year_or_more'),"
            " (:'alumni', 'imported', now(), true, 'biasa', 'Fake University Cork', 'bachelor', null, '2024-06-01', '1_year_or_more'),"
            " (:'it_totp', 'imported', now(), true, 'biasa', 'Fake University Galway', 'phd', 'Fake Studies', '2028-09-01', '1_year_or_more');\n"
            "insert into ppi.member_emails (email, user_id, kind, source, verified_at) values"
            " ('fake.alumni@example.test', :'alumni', 'campus', 'imported', now());\n"
            "insert into ppi.member_consents (user_id, choice, given, version, recorded_at) values"
            " (:'alumni', 'alumniNetwork', true, '1.4', now());\n"
            "insert into ppi.member_corrections (user_id, field, proposed) values"
            " (:'student', 'expected_graduation', '2028-06'),"
            " (:'student', 'programme_length', 'under_1_year'),"
            " (:'alumni', 'campus_email', 'fake.alumni.new@example.test'),"
            " (:'it_totp', 'university', 'Fake University Limerick');\n",
            ids(),
        )
        for row in rows("select id, user_id, field from ppi.member_corrections"):
            key = next(k for k, u in S.users.items() if u["id"] == row["user_id"])
            S.corrections[f"{key}:{row['field']}"] = row["id"]
        # Finished pendataan; "waiting" does that in test_25.
        activate("waiting_in_list")
        # Short links as the shortlink app would have written them (made-up
        # codes and targets), and one its creator deleted (only the code).
        psql(
            "insert into shortlink.links (code, target, creator_id, created_at, clicks) values"
            " ('rapat-umum', 'https://example.test/agenda-rapat', :'student', now() - interval '2 days', 7),"
            " ('daftar-ulang', 'https://example.test/formulir?id=1', :'waiting_in_list', now() - interval '1 day', 0),"
            " ('abc123', 'https://example.test/Info', :'it_totp', now(), 3);\n"
            "insert into shortlink.links (code, target, creator_id) values ('dihapus', 'https://example.test/lama', :'student');\n"
            "select shortlink.delete_link('dihapus', :'student');\n",
            ids(),
        )
        self.assertEqual(rows("select code from shortlink.links where target is null"), [{"code": "dihapus"}])
        # Tree pages as the tree app would have written them (made-up names,
        # titles and links): two personal pages (one of an account without a
        # members row), an organisation page with an assignee, and a reserved
        # name without assignee or page.
        psql(
            "insert into tree.names (name, kind, owner_id) values"
            " ('fake-mahasiswa', 'handle', :'student'), ('fake-bukan-it', 'handle', :'no_it');\n"
            "insert into tree.names (name, assignee_id) values ('fake-ppi-dublin', :'alumni'), ('fake-ppi-cork', null);\n"
            "insert into tree.pages (name, kind, owner_id, display_name, logo, consent_version, consent_at, created_at) values"
            " ('fake-mahasiswa', 'personal', :'student', 'Fake Mahasiswa', 'coral', '1.8', now(), now() - interval '2 days'),"
            " ('fake-bukan-it', 'personal', :'no_it', 'Fake Bukan IT', 'mint', '1.8', now(), now() - interval '1 day');\n"
            "insert into tree.pages (name, kind, display_name, logo) values ('fake-ppi-dublin', 'org', 'Fake PPI Dublin', 'teal');\n"
            "insert into tree.links (page_id, position, title, url)"
            " select id, 1, 'Fake agenda', 'https://example.test/agenda' from tree.pages where name in ('fake-mahasiswa', 'fake-ppi-dublin');\n"
            "insert into tree.links (page_id, position, title, url)"
            " select id, 2, 'Fake blog', 'https://example.test/blog' from tree.pages where name = 'fake-mahasiswa';\n",
            ids(),
        )
        self.assertEqual(rows("select name, kind from tree.names where name like 'fake-%' order by name"), [
            {"name": "fake-bukan-it", "kind": "handle"}, {"name": "fake-mahasiswa", "kind": "handle"},
            {"name": "fake-ppi-cork", "kind": "reserved"}, {"name": "fake-ppi-dublin", "kind": "reserved"}])

    # ------------------------------------------------------------ panel --
    def test_10_panel_starts_as_non_root(self) -> None:
        S.env = panel_env()
        start_container(WEB, IT_IMAGE, S.env, WEB_PORT, "it.test")
        S.notes.append(f"panel start: {wait_for(WEB, READY):.1f}s")
        self.assertNotEqual(docker("exec", WEB, "id", "-u").stdout.strip(), "0")
        for path in ("/app/server/index.js", "/app/config/institutions.json", "/app/dist/app.js", "/assets/brand/ppi-8bit-sky-blue.svg",
                     "/assets/brand/ppi-logo-main.svg", "/assets/ui/ppi.css", "/assets/ui/fonts/inter-400.woff2"):
            self.assertNotEqual(docker("exec", WEB, "test", "-w", path, check=False).returncode, 0, path)
        # The favicon reaches the image through the "brand" build context.
        status, headers, body = request(WEB_PORT, WEB_HOST, "/brand/ppi-8bit-sky-blue.svg")
        self.assertEqual(status, 200)
        self.assertEqual(headers["content-type"], "image/svg+xml")
        self.assertTrue(body.startswith(b"<svg"))
        self.assertIn("img-src 'self'", headers["content-security-policy"])
        # The design foundation and the official logo reach the image through
        # the "ui" and "brand" build contexts (server/assets.js checks them).
        status, headers, body = request(WEB_PORT, WEB_HOST, "/")
        self.assertEqual(status, 200)
        self.assertIn(b'<script src="/ui/theme.js"></script>', body)
        self.assertIn(b'<img src="/brand/ppi-logo-main.svg" alt="PPI Irlandia" width="27" height="40">', body)
        self.assertIn("font-src 'self'", headers["content-security-policy"])
        for path, kind in (("/ui/ppi.css", "text/css; charset=utf-8"), ("/ui/theme.js", "text/javascript; charset=utf-8"),
                           ("/ui/fonts/inter-400.woff2", "font/woff2"), ("/ui/fonts/courier-prime-700.woff2", "font/woff2"),
                           ("/ui/icons/circle-x.svg", "image/svg+xml"), ("/brand/ppi-logo-main.svg", "image/svg+xml")):
            status, ui_headers, ui_body = request(WEB_PORT, WEB_HOST, path)
            self.assertEqual(status, 200, path)
            self.assertEqual(ui_headers["content-type"], kind, path)
            self.assertGreater(len(ui_body), 300, path)
        status, ui_headers, _ = request(WEB_PORT, WEB_HOST, "/brand/ppi-logo-main.svg")
        self.assertEqual(ui_headers["content-security-policy"], "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
        for path in ("/ui/README.md", "/ui/fonts/SHA256SUMS", "/assets/ui/ppi.css"):
            self.assertEqual(request(WEB_PORT, WEB_HOST, path)[0], 404, path)
        status, _, body = request(WEB_PORT, WEB_HOST, "/config.json")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {"endpoint": ENDPOINT, "appId": S.spa_id, "resource": S.resource, "platformUrl": PLATFORM_URL})
        status, headers, _ = api(None, "/api/session")
        self.assertEqual(status, 401)
        self.assertEqual(headers.get("www-authenticate"), "Bearer")

    def test_20_it_member_with_authenticator(self) -> None:
        signed = sign_in("it_totp")
        S.tokens["it_totp"] = signed
        S.notes.append(f"it_totp sign-in steps: {signed['steps']}, acr={signed['claims'].get('acr')}, amr={signed['claims'].get('amr')}")
        self.assertEqual(signed["claims"].get("acr"), ACR_MFA)
        self.assertIn("it:panel", signed["claims"]["scope"].split())
        self.assertEqual(signed["claims"]["client_id"], S.spa_id)
        token = signed["access"]

        session = ok(token, "/api/session")
        self.assertEqual(session, {"id": S.users["it_totp"]["id"], "name": "Fake IT Satu"})

        # "waiting" has a row but has not finished pendataan: hidden.
        pending = waiting_list(token)
        self.assertEqual(set(pending), {S.users["waiting_in_list"]["id"]})
        item = pending[S.users["waiting_in_list"]["id"]]
        self.assertFalse(item["outsideList"])
        self.assertEqual(item["status"], "alumni")  # from the graduation month
        self.assertTrue(item["version"] and item["deadline"] > item["signedUpAt"])

        members = {m["userId"]: m for m in ok(token, "/api/members")["members"]}
        student = members[S.users["student"]["id"]]
        self.assertEqual((student["role"], student["roles"], student["verified"], student["membershipType"], student["override"]),
                         ("student", ["student"], True, "biasa", False))
        self.assertEqual((student["expectedGraduation"], student["programmeLength"]), ("2027-09", "1_year_or_more"))
        # As typed: the page writes it as text, never as HTML (SEC-03).
        self.assertEqual((student["programmeName"], members[S.users["alumni"]["id"]]["programmeName"]), ("Law & <b>Fake</b>", None))
        alumni = members[S.users["alumni"]["id"]]
        self.assertEqual((alumni["role"], sorted(alumni["roles"]), alumni["alumniConsent"]), ("alumni", ["alumni", "board"], True))
        self.assertFalse(student["alumniConsent"])
        self.assertFalse(members[S.users["waiting"]["id"]]["verified"])
        found = ok(token, "/api/members?q=mahasiswa")["members"]
        self.assertEqual([m["userId"] for m in found], [S.users["student"]["id"]])

        corrections = {c["id"]: c for c in ok(token, "/api/corrections")["corrections"]}
        grad = corrections[S.corrections["student:expected_graduation"]]
        self.assertEqual((grad["current"], grad["proposed"], grad["panel"]), ("2027-09", "2028-06", True))
        campus = corrections[S.corrections["alumni:campus_email"]]
        self.assertEqual((campus["current"], campus["panel"]), ("fake.alumni@example.test", False))
        length = corrections[S.corrections["student:programme_length"]]
        self.assertEqual((length["current"], length["proposed"], length["panel"]), ("1_year_or_more", "under_1_year", True))
        self.assertEqual(ok(token, "/api/changes")["changes"], [])

    def test_21_token_without_the_authenticator_code_is_refused(self) -> None:
        """A sign-in without acr_values: the account has an authenticator app
        but chose not to be asked for it, so Logto signs it in with the
        password alone (acr 1fa). The panel refuses that token."""
        try:
            signed = sign_in("it_optout", acr=False)
        except SignInRefused as error:
            if error.code == "session.mfa.require_mfa_verification":
                self.skipTest("Logto asks every account with an authenticator app for a code; no 1fa token to test")
            raise
        S.notes.append(f"it_optout without acr_values: steps {signed['steps']}, acr={signed['claims'].get('acr')}")
        self.assertNotEqual(signed["claims"].get("acr"), ACR_MFA)
        self.assertIn("it:panel", signed["claims"]["scope"].split())
        status, _, body = api(signed["access"], "/api/session")
        self.assertEqual((status, body), (403, {"error": "mfa_required", "enrolled": True}))
        # The same account with acr_values: Logto asks for the code anyway.
        again = sign_in("it_optout")
        self.assertIn("totp", again["steps"])
        self.assertEqual(again["claims"].get("acr"), ACR_MFA)
        self.assertEqual(api(again["access"], "/api/session")[0], 200)

    def test_22_it_member_sets_up_the_authenticator_while_signing_in(self) -> None:
        """Key finding for the panel's design: with acr_values=mfa, Logto
        itself makes an IT member without an authenticator app set one up
        during sign-in. Calls needed (Logto 1.47, recorded in the notes):
        submit -> 422 user.missing_mfa {availableFactors: [Totp]},
        POST /api/experience/verification/totp/secret {verificationId, secret},
        POST /api/experience/verification/totp/verify {code, verificationId},
        POST /api/experience/profile/mfa {type: Totp, verificationId},
        submit -> 200."""
        # First without acr_values: no factor, NoPrompt, so a password-only token.
        plain = sign_in("it_nototp", acr=False)
        S.notes.append(f"it_nototp without acr_values: steps {plain['steps']}, acr={plain['claims'].get('acr')}")
        status, _, body = api(plain["access"], "/api/session")
        self.assertEqual((status, body), (403, {"error": "mfa_required", "enrolled": False}))
        self.assertEqual(member_mfa_types("it_nototp"), [])

        signed = sign_in("it_nototp", allow_enrol=True)
        S.notes.append(f"it_nototp with acr_values: steps {signed['steps']}, acr={signed['claims'].get('acr')}, amr={signed['claims'].get('amr')}")
        self.assertIn("enrol", signed["steps"])
        self.assertEqual(signed["claims"].get("acr"), ACR_MFA)
        self.assertEqual(member_mfa_types("it_nototp"), ["Totp"])
        self.assertEqual(api(signed["access"], "/api/session")[0], 200)
        S.tokens["it_nototp"] = signed

    def test_23_people_without_the_role_it_are_refused(self) -> None:
        signed = sign_in("no_it")
        self.assertNotIn("it:panel", signed["claims"].get("scope", "").split())
        status, _, body = api(signed["access"], "/api/session")
        self.assertEqual((status, body), (403, {"error": "not_it"}))
        # The role is checked live: removed in the console, the token that
        # still carries it:panel stops working at once.
        token = S.tokens["it_nototp"]["access"]
        mgmt("DELETE", f"/users/{S.users['it_nototp']['id']}/roles/{S.roles['it']}")
        status, _, body = api(token, "/api/session")
        self.assertEqual((status, body), (403, {"error": "not_it"}))
        status, _, _ = api("not.a.token", "/api/session")
        self.assertEqual(status, 401)

    # ---------------------------------------------------------- changes --
    # ------------------------------------------------- sign-up alert --
    def test_25_signup_alert_once_per_account_waiting(self) -> None:
        """apps/it/docs/signup-alert.md: one Discord post when an account
        without a role activates in the pendataan form, never again."""
        self.assertIn('"signupAlert":true', logs(WEB))
        self.assertEqual(discord_posts(), [])
        # Not activated yet, wrong signature, another event: nothing.
        self.assertEqual(logto_hook("waiting"), 204)
        activate("waiting")
        self.assertEqual(logto_hook("waiting", key="wrong-key-0123456789"), 401)
        self.assertEqual(logto_hook("waiting", event="User.Created"), 204)
        self.assertEqual(discord_posts(), [])
        # First activation: one post, no personal data, only the verifiers' role.
        self.assertEqual(logto_hook("waiting"), 204)
        posts = discord_posts()
        self.assertEqual(len(posts), 1)
        self.assertEqual(posts[0]["path"], f"/api/webhooks/123456789012345678/{S.discord_token}")
        self.assertEqual(posts[0]["type"], "application/json")
        self.assertEqual(json.loads(posts[0]["body"]), {
            "content": f"<@&{VERIFIER_ROLE}> \U0001f195 **Pendaftar baru menunggu verifikasi**\nLihat di Panel IT: {PUBLIC_URL}",
            "allowed_mentions": {"parse": [], "roles": [VERIFIER_ROLE]},
        })
        u = S.users["waiting"]
        for value in (u["id"], u["username"], u["name"], u["email"]):
            self.assertNotIn(value, posts[0]["body"])
        # In "Menunggu verifikasi" at once. Mahasiswa or Alumni comes from the
        # graduation month; none given: null ("—").
        item = waiting_list(token_for("it_totp"))[u["id"]]
        self.assertEqual((item["name"], item["email"], item["status"], item["outsideList"]),
                         ("Fake Menunggu Satu", "fake.waiting@example.test", None, True))
        # Saving again (and Logto sending again): no second post.
        self.assertEqual(logto_hook("waiting"), 204)
        self.assertEqual(logto_hook("waiting"), 204)
        # An account with a role (already verified or imported): no post.
        activate("student")
        self.assertEqual(logto_hook("student"), 204)
        self.assertEqual(len(discord_posts()), 1)
        self.assertEqual(rows("select user_id, at is not null as at from ppi.signup_alerts"), [{"user_id": u["id"], "at": True}])

    def test_30_approve_a_self_sign_up_as_student(self) -> None:
        token = token_for("it_totp")
        waiting = S.users["waiting"]["id"]
        version = next(p["version"] for p in ok(token, "/api/pending")["pending"] if p["userId"] == waiting)
        self.assertEqual(results(token, "/api/approve", {"role": "student", "items": [{"userId": waiting, "version": version}]}), ["ok"])
        self.assertEqual(role_names("waiting"), {"student"})
        # One email, to the sign-in address; its state holds no address.
        self.assertEqual([m["to"] for m in emails()], [[S.users["waiting"]["email"]]])
        self.assertEqual(rows("select status from ppi.approval_emails where user_id = :'waiting'", ids()), [{"status": "sent"}])
        row = rows("select verified_at is not null as verified, eligible from ppi.members where user_id = :'waiting'", ids())
        self.assertEqual(row, [{"verified": True, "eligible": True}])
        log = rows("select actor_id, user_id, action, field, old_value, new_value from ppi.it_changes where user_id = :'waiting'", ids())
        self.assertEqual(log, [{"actor_id": S.users["it_totp"]["id"], "user_id": waiting, "action": "approve_signup",
                                "field": "role", "old_value": None, "new_value": "student"}])
        self.assertNotIn(waiting, [p["userId"] for p in ok(token, "/api/pending")["pending"]])
        # The same page again: the version is old now.
        self.assertEqual(results(token, "/api/approve", {"role": "student", "items": [{"userId": waiting, "version": version}]}), ["changed"])
        changes = ok(token, f"/api/changes?user={waiting}")["changes"]
        self.assertEqual([(c["action"], c["actor"], c["member"]) for c in changes], [("approve_signup", "Fake IT Satu", "Fake Menunggu Satu")])

    def test_31_alumni_network_only_with_consent(self) -> None:
        token = token_for("it_totp")
        student, alumni = S.users["student"]["id"], S.users["alumni"]["id"]
        got = results(token, "/api/role", {"role": "alumni-network", "items": [
            {"userId": student, "from": "student"}, {"userId": alumni, "from": "alumni"}]})
        self.assertEqual(got, ["no_consent", "ok"])
        self.assertEqual(role_names("student"), {"student"})
        self.assertEqual(role_names("alumni"), {"alumni-network", "board"})
        log = rows("select action, field, old_value, new_value from ppi.it_changes where user_id = :'alumni'", ids())
        self.assertEqual(log, [{"action": "set_role", "field": "role", "old_value": "alumni", "new_value": "alumni-network"}])
        self.assertEqual(rows("select 1 from ppi.it_changes where user_id = :'student'", ids()), [])

    def test_32_membership_type_and_override(self) -> None:
        token = token_for("it_totp")
        student = S.users["student"]["id"]

        def version() -> str:
            return next(m["version"] for m in ok(token, "/api/members")["members"] if m["userId"] == student)

        old = version()
        self.assertEqual(results(token, "/api/type", {"type": "luar_biasa", "items": [{"userId": student, "version": old}]}), ["ok"])
        self.assertEqual(rows("select membership_type, status_override from ppi.members where user_id = :'student'", ids()),
                         [{"membership_type": "luar_biasa", "status_override": True}])
        self.assertEqual(results(token, "/api/type", {"type": "auto", "items": [{"userId": student, "version": old}]}), ["changed"])
        self.assertEqual(results(token, "/api/type", {"type": "auto", "items": [{"userId": student, "version": version()}]}), ["ok"])
        self.assertEqual(rows("select membership_type, status_override from ppi.members where user_id = :'student'", ids()),
                         [{"membership_type": "luar_biasa", "status_override": False}])
        log = rows("select action, field, old_value, new_value from ppi.it_changes where user_id = :'student' order by id", ids())
        self.assertEqual(log, [
            {"action": "set_membership_type", "field": "membership_type", "old_value": "biasa", "new_value": "luar_biasa"},
            {"action": "set_automatic", "field": "membership_type", "old_value": "luar_biasa", "new_value": None},
        ])

    def test_33_corrections(self) -> None:
        token = token_for("it_totp")
        grad, campus = S.corrections["student:expected_graduation"], S.corrections["alumni:campus_email"]
        self.assertEqual(results(token, "/api/decide", {"accept": True, "items": [{"id": grad}, {"id": campus}]}), ["ok", "admin_session"])
        self.assertEqual(rows("select to_char(expected_graduation, 'YYYY-MM') as g from ppi.members where user_id = :'student'", ids()), [{"g": "2028-06"}])
        decided = {r["id"]: r for r in rows("select id, decided_at is not null as decided, accepted from ppi.member_corrections")}
        self.assertEqual((decided[grad]["decided"], decided[grad]["accepted"]), (True, True))
        self.assertEqual((decided[campus]["decided"], decided[campus]["accepted"]), (False, None))
        self.assertEqual(results(token, "/api/decide", {"accept": False, "items": [{"id": grad}]}), ["changed"])
        # Programme length (privacy notice v1.5): refused, then a new one accepted.
        length = S.corrections["student:programme_length"]
        self.assertEqual(results(token, "/api/decide", {"accept": False, "items": [{"id": length}]}), ["ok"])
        self.assertEqual(rows("select programme_length from ppi.members where user_id = :'student'", ids()), [{"programme_length": "1_year_or_more"}])
        psql("insert into ppi.member_corrections (user_id, field, proposed) values (:'student', 'programme_length', 'under_1_year');\n", ids())
        again = rows("select id from ppi.member_corrections where user_id = :'student' and field = 'programme_length' and decided_at is null", ids())[0]["id"]
        self.assertEqual(results(token, "/api/decide", {"accept": True, "items": [{"id": again}]}), ["ok"])
        self.assertEqual(rows("select programme_length from ppi.members where user_id = :'student'", ids()), [{"programme_length": "under_1_year"}])
        log = rows("select action, field, old_value, new_value from ppi.it_changes where user_id = :'student' and action like '%correction' order by id", ids())
        self.assertEqual(log, [
            {"action": "accept_correction", "field": "expected_graduation", "old_value": "2027-09", "new_value": "2028-06"},
            {"action": "refuse_correction", "field": "programme_length", "old_value": "1_year_or_more", "new_value": "under_1_year"},
            {"action": "accept_correction", "field": "programme_length", "old_value": "1_year_or_more", "new_value": "under_1_year"},
        ])

    def test_34_it_and_board_are_out_of_reach(self) -> None:
        token = token_for("it_totp")
        alumni = S.users["alumni"]["id"]
        for path, payload in (("/api/role", {"role": "it", "items": [{"userId": alumni, "from": "alumni-network"}]}),
                              ("/api/role", {"role": "board", "items": [{"userId": alumni, "from": "alumni-network"}]}),
                              ("/api/approve", {"role": "it", "items": [{"userId": alumni, "version": "x"}]})):
            status, _, body = api(token, path, payload)
            self.assertEqual((status, body), (400, {"error": "bad_request"}), payload)
        self.assertEqual(results(token, "/api/role", {"role": "student", "items": [{"userId": alumni, "from": "alumni-network"}]}), ["ok"])
        self.assertEqual(role_names("alumni"), {"student", "board"})

    def test_35_own_account_is_refused(self) -> None:
        token = token_for("it_totp")
        me = S.users["it_totp"]["id"]
        version = next(m["version"] for m in ok(token, "/api/members")["members"] if m["userId"] == me)
        for path, payload in (("/api/approve", {"role": "student", "items": [{"userId": me, "version": version}]}),
                              ("/api/role", {"role": "student", "items": [{"userId": me, "from": None}]}),
                              ("/api/type", {"type": "luar_biasa", "items": [{"userId": me, "version": version}]}),
                              ("/api/decide", {"accept": True, "items": [{"id": S.corrections["it_totp:university"]}]})):
            self.assertEqual(results(token, path, payload), ["own_account"], path)
        self.assertEqual(role_names("it_totp"), {"it"})
        self.assertEqual(rows("select 1 from ppi.it_changes where user_id = :'it_totp'", ids()), [])
        self.assertEqual(rows("select university, status_override from ppi.members where user_id = :'it_totp'", ids()),
                         [{"university": "Fake University Galway", "status_override": False}])

    def test_36_bulk_limit_and_request_checks(self) -> None:
        token = token_for("it_totp")
        student = S.users["student"]["id"]
        status, _, body = api(token, "/api/type", {"type": "biasa", "items": [{"userId": student, "version": "x"}] * 11})
        self.assertEqual((status, body), (400, {"error": "too_many"}))
        status, _, body = api(token, "/api/type", {"type": "biasa", "items": [{"userId": student, "version": "x"}]},
                              headers={"Origin": "http://evil.test"})
        self.assertEqual((status, body), (403, {"error": "wrong_origin"}))
        status, _, _ = api(token, "/api/type", {"type": "biasa", "items": []}, headers={"Content-Type": "text/plain"})
        self.assertEqual(status, 415)
        status, _, _ = api(token, "/api/type")
        self.assertEqual(status, 405)
        self.assertEqual(rows("select count(*)::int as n from ppi.it_changes where user_id = :'student'", ids()), [{"n": 5}])  # 3 + the programme length refused and accepted (test_33)

    # ------------------------------------------------------ short links --
    def test_37_short_links_list_disable_enable(self) -> None:
        token = token_for("it_totp")
        links = ok(token, "/api/links")["links"]
        self.assertEqual([link["code"] for link in links], ["abc123", "daftar-ulang", "rapat-umum"])  # newest first, no deleted link
        rapat = next(link for link in links if link["code"] == "rapat-umum")
        self.assertEqual((rapat["target"], rapat["clicks"], rapat["creatorName"], rapat["creatorEmail"], rapat["creatorDeleted"], rapat["disabled"]),
                         ("https://example.test/agenda-rapat", 7, "Fake Mahasiswa", "fake.student@example.test", False, False))
        self.assertNotIn("creatorId", rapat)
        self.assertEqual([link["code"] for link in ok(token, "/api/links?q=AGENDA")["links"]], ["rapat-umum"])
        self.assertEqual([link["code"] for link in ok(token, "/api/links?q=dihapus")["links"]], [])

        self.assertEqual(results(token, "/api/link-status", {"disable": True, "reason": " Penipuan berhadiah ", "items": [{"code": "rapat-umum"}]}), ["ok"])
        self.assertEqual(rows("select target, disabled_at is not null as off, disabled_reason, clicks from shortlink.links where code = 'rapat-umum'"),
                         [{"target": "https://example.test/agenda-rapat", "off": True, "disabled_reason": "Penipuan berhadiah", "clicks": 7}])
        self.assertEqual(results(token, "/api/link-status", {"disable": True, "reason": "Lagi", "items": [{"code": "rapat-umum"}]}), ["unchanged"])
        self.assertEqual(results(token, "/api/link-status", {"disable": False, "items": [{"code": "rapat-umum"}]}), ["ok"])
        self.assertEqual(rows("select disabled_at, disabled_reason from shortlink.links where code = 'rapat-umum'"),
                         [{"disabled_at": None, "disabled_reason": None}])
        # A deleted link stays deleted; a bad reason or code changes nothing.
        self.assertEqual(results(token, "/api/link-status", {"disable": True, "reason": "Spam", "items": [{"code": "dihapus"}, {"code": "BAD"}]}),
                         ["not_found", "bad_request"])
        for reason in ("", "x" * 201, "baris\nkedua"):
            status, _, body = api(token, "/api/link-status", {"disable": True, "reason": reason, "items": [{"code": "abc123"}]})
            self.assertEqual((status, body), (400, {"error": "bad_reason"}))
        status, _, _ = api(token_for("no_it"), "/api/links")
        self.assertEqual(status, 403)

        log = rows("select actor_id, user_id, action, field, old_value, new_value, link_code from ppi.it_changes where link_code is not null order by id")
        me = S.users["it_totp"]["id"]
        self.assertEqual(log, [
            {"actor_id": me, "user_id": None, "action": "disable_link", "field": None, "old_value": None, "new_value": None, "link_code": "rapat-umum"},
            {"actor_id": me, "user_id": None, "action": "enable_link", "field": None, "old_value": None, "new_value": None, "link_code": "rapat-umum"},
        ])
        changes = [c for c in ok(token, "/api/changes")["changes"] if c["linkCode"]]
        self.assertEqual([(c["action"], c["linkCode"], c["member"], c["actor"]) for c in changes],
                         [("enable_link", "rapat-umum", None, "Fake IT Satu"), ("disable_link", "rapat-umum", None, "Fake IT Satu")])

    def test_38_panel_role_cannot_create_delete_or_retarget_links(self) -> None:
        for sql in ("delete from shortlink.links where code = 'abc123';",
                    "insert into shortlink.links (code, target) values ('baru-sekali', 'https://example.test/baru');",
                    "update shortlink.links set target = 'https://example.test/lain' where code = 'abc123';",
                    "update shortlink.links set clicks = 0 where code = 'abc123';",
                    "update shortlink.links set creator_id = null where code = 'abc123';",
                    "truncate shortlink.links;",
                    "select shortlink.delete_link('abc123', 'x');"):
            res = psql_as_panel(sql + "\n")
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)
        self.assertEqual(rows("select code, target, clicks from shortlink.links where code = 'abc123'"),
                         [{"code": "abc123", "target": "https://example.test/Info", "clicks": 3}])
        self.assertEqual(rows("select 1 from shortlink.links where code = 'baru-sekali'"), [])
        # A link row in the change log names no member (it-panel.sql check).
        res = psql_as_panel("insert into ppi.it_changes (actor_id, user_id, action, link_code) values ('x', 'y', 'disable_link', 'abc123');\n")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("it_changes_link_check", res.stderr)

    def test_39_deleted_creator_link_keeps_working(self) -> None:
        """Deleting the creator's account in Logto sets creator_id null
        (foreign key, shortlink.sql); the link stays, the panel shows the
        creator as deleted."""
        mgmt("DELETE", f"/users/{S.users['waiting_in_list']['id']}")
        self.assertEqual(rows("select target, creator_id from shortlink.links where code = 'daftar-ulang'"),
                         [{"target": "https://example.test/formulir?id=1", "creator_id": None}])
        link = next(x for x in ok(token_for("it_totp"), "/api/links")["links"] if x["code"] == "daftar-ulang")
        self.assertEqual((link["creatorDeleted"], link["creatorName"], link["creatorEmail"]), (True, None, None))

    # ----------------------------------------------------------- tree --
    def test_39a_tree_pages_list_hide_show(self) -> None:
        token = token_for("it_totp")
        pages = ok(token, "/api/tree-pages")["pages"]
        self.assertEqual([p["name"] for p in pages], ["fake-ppi-dublin", "fake-bukan-it", "fake-mahasiswa"])  # newest first
        by = {p["name"]: p for p in pages}
        self.assertEqual({k: by["fake-mahasiswa"][k] for k in ("kind", "displayName", "links", "hidden", "hiddenReason", "personName", "personEmail", "personMissing")},
                         {"kind": "personal", "displayName": "Fake Mahasiswa", "links": 2, "hidden": False, "hiddenReason": None,
                          "personName": "Fake Mahasiswa", "personEmail": "fake.student@example.test", "personMissing": False})
        self.assertEqual((by["fake-ppi-dublin"]["kind"], by["fake-ppi-dublin"]["links"], by["fake-ppi-dublin"]["personName"], by["fake-ppi-dublin"]["personEmail"]),
                         ("org", 1, "Fake Alumni Pengurus", "fake.alumni@example.test"))
        for p in pages:
            self.assertNotIn("ownerId", p)
            self.assertNotIn("assigneeId", p)
        self.assertEqual([p["name"] for p in ok(token, "/api/tree-pages?q=DUBLIN")["pages"]], ["fake-ppi-dublin"])  # display name
        self.assertEqual([p["name"] for p in ok(token, "/api/tree-pages?q=bukan")["pages"]], ["fake-bukan-it"])
        self.assertEqual(ok(token, "/api/tree-pages?q=tidak-ada")["pages"], [])

        self.assertEqual(results(token, "/api/page-status", {"hide": True, "reason": " Ujaran kebencian ", "items": [{"name": "fake-mahasiswa"}]}), ["ok"])
        self.assertEqual(rows("select hidden_at is not null as hidden, hidden_reason, display_name from tree.pages where name = 'fake-mahasiswa'"),
                         [{"hidden": True, "hidden_reason": "Ujaran kebencian", "display_name": "Fake Mahasiswa"}])
        self.assertEqual(results(token, "/api/page-status", {"hide": True, "reason": "Lagi", "items": [{"name": "fake-mahasiswa"}]}), ["unchanged"])
        self.assertEqual(results(token, "/api/page-status", {"hide": True, "reason": "Spam", "items": [{"name": "fake-bukan-it"}]}), ["ok"])
        self.assertEqual(results(token, "/api/page-status", {"hide": False, "items": [{"name": "fake-mahasiswa"}]}), ["ok"])
        self.assertEqual(rows("select hidden_at, hidden_reason from tree.pages where name = 'fake-mahasiswa'"),
                         [{"hidden_at": None, "hidden_reason": None}])
        # A missing page or a bad name changes nothing.
        self.assertEqual(results(token, "/api/page-status", {"hide": True, "reason": "Penipuan", "items": [{"name": "fake-ppi-dublin"}, {"name": "fake-tidak-ada"}, {"name": "BAD"}]}),
                         ["ok", "page_not_found", "bad_request"])
        for reason in ("", "x" * 201, "baris\nkedua"):
            status, _, body = api(token, "/api/page-status", {"hide": True, "reason": reason, "items": [{"name": "fake-mahasiswa"}]})
            self.assertEqual((status, body), (400, {"error": "bad_reason"}))
        status, _, body = api(token, "/api/page-status", {"hide": False, "reason": "Spam", "items": [{"name": "fake-bukan-it"}]})
        self.assertEqual((status, body), (400, {"error": "bad_request"}))
        status, _, body = api(token, "/api/page-status", {"hide": True, "reason": "Spam", "items": [{"name": "fake-mahasiswa"}] * 11})
        self.assertEqual((status, body), (400, {"error": "too_many"}))
        for path in ("/api/tree-pages", "/api/tree-names", "/api/assignees"):
            status, _, _ = api(token_for("no_it"), path)
            self.assertEqual(status, 403, path)
        dublin = next(p for p in ok(token, "/api/tree-pages")["pages"] if p["name"] == "fake-ppi-dublin")
        self.assertEqual((dublin["hidden"], dublin["hiddenReason"]), (True, "Penipuan"))

        # The member is named only when the account has a members row
        # (no_it has none); no field, no values, never the reason.
        log = rows("select actor_id, user_id, action, field, old_value, new_value, tree_name from ppi.it_changes"
                   " where action in ('hide_page', 'unhide_page') order by id")
        me, student, alumni = (S.users[k]["id"] for k in ("it_totp", "student", "alumni"))
        row = {"actor_id": me, "field": None, "old_value": None, "new_value": None}
        self.assertEqual(log, [
            {**row, "user_id": student, "action": "hide_page", "tree_name": "fake-mahasiswa"},
            {**row, "user_id": None, "action": "hide_page", "tree_name": "fake-bukan-it"},
            {**row, "user_id": student, "action": "unhide_page", "tree_name": "fake-mahasiswa"},
            {**row, "user_id": alumni, "action": "hide_page", "tree_name": "fake-ppi-dublin"},
        ])
        changes = [c for c in ok(token, "/api/changes")["changes"] if c["treeName"]]
        self.assertEqual([(c["action"], c["treeName"], c["member"], c["actor"]) for c in changes], [
            ("hide_page", "fake-ppi-dublin", "Fake Alumni Pengurus", "Fake IT Satu"),
            ("unhide_page", "fake-mahasiswa", "Fake Mahasiswa", "Fake IT Satu"),
            ("hide_page", "fake-bukan-it", None, "Fake IT Satu"),
            ("hide_page", "fake-mahasiswa", "Fake Mahasiswa", "Fake IT Satu"),
        ])

    def test_39b_reserved_names_reserve_assign_delete(self) -> None:
        token = token_for("it_totp")
        # An account without any role (waiting got student in test_30).
        none = {"username": f"fake_no_role_{secrets.token_hex(3)}", "password": secrets.token_urlsafe(18), "name": "Fake Tanpa Peran"}
        none["id"] = mgmt("POST", "/users", {"username": none["username"], "password": none["password"], "name": none["name"]})["id"]  # type: ignore[index]
        S.users["no_role"] = none
        u = {k: S.users[k]["id"] for k in ("student", "alumni", "it_optout", "no_role")}
        names = ok(token, "/api/tree-names")["names"]
        self.assertEqual([(n["name"], n["system"], n["assigned"], n["assigneeName"], n["assigneeEmail"], n["hasPage"]) for n in names[:2]], [
            ("fake-ppi-cork", False, False, None, None, False),
            ("fake-ppi-dublin", False, True, "Fake Alumni Pengurus", "fake.alumni@example.test", True),
        ])
        self.assertTrue(all(n["system"] and not n["assigned"] for n in names[2:]))
        self.assertIn("admin", [n["name"] for n in names[2:]])
        self.assertNotIn("fake-mahasiswa", [n["name"] for n in names])  # handles are not listed
        for n in names:
            self.assertNotIn("assigneeId", n)
        self.assertEqual([n["name"] for n in ok(token, "/api/tree-names?q=DUBLIN")["names"]], ["fake-ppi-dublin"])

        # Only accounts with one of the five member roles can be chosen.
        assignees = ok(token, "/api/assignees?q=fake")["assignees"]
        by = {a["name"]: a for a in assignees}
        # Not Fake Tanpa Peran, and not Fake IT Dua: test_23 removed its role.
        self.assertEqual(sorted(by), sorted(["Fake IT Satu", "Fake IT Tiga", "Fake Bukan IT", "Fake Mahasiswa",
                                             "Fake Alumni Pengurus", "Fake Menunggu Satu"]))
        self.assertEqual(sorted(by["Fake Alumni Pengurus"]["roles"]), ["board", "student"])  # test_34
        self.assertEqual((by["Fake Mahasiswa"]["userId"], by["Fake Mahasiswa"]["email"]), (u["student"], "fake.student@example.test"))
        self.assertEqual([a["name"] for a in ok(token, "/api/assignees?q=FAKE.ALUMNI")["assignees"]], ["Fake Alumni Pengurus"])

        self.assertEqual(results(token, "/api/reserve-name", {"items": [
            {"name": "fake-ppi-galway", "assigneeId": u["student"]}, {"name": "fake-ppi-limerick"}, {"name": "admin"},
            {"name": "fake-mahasiswa"}, {"name": "Bad_Name"}, {"name": "fake-ppi-sligo", "assigneeId": u["no_role"]},
        ]}), ["ok", "ok", "system_name", "taken", "bad_request", "no_role"])
        self.assertEqual(rows("select name, kind, assignee_id from tree.names where name in ('fake-ppi-galway', 'fake-ppi-limerick', 'fake-ppi-sligo') order by name"), [
            {"name": "fake-ppi-galway", "kind": "reserved", "assignee_id": u["student"]},
            {"name": "fake-ppi-limerick", "kind": "reserved", "assignee_id": None},
        ])
        self.assertEqual(results(token, "/api/assign-name", {"items": [
            {"name": "fake-ppi-cork", "assigneeId": u["it_optout"]}, {"name": "fake-ppi-galway", "assigneeId": u["student"]},
            {"name": "admin", "assigneeId": u["student"]}, {"name": "fake-mahasiswa", "assigneeId": u["student"]},
            {"name": "fake-ppi-limerick", "assigneeId": u["no_role"]},
        ]}), ["ok", "unchanged", "system_name", "name_not_found", "no_role"])
        self.assertEqual(results(token, "/api/assign-name", {"items": [{"name": "fake-ppi-galway", "assigneeId": None}]}), ["ok"])
        self.assertEqual(results(token, "/api/unreserve-name", {"items": [{"name": "fake-ppi-galway", "assigneeId": u["student"]}]}), ["bad_request"])
        self.assertEqual(results(token, "/api/unreserve-name", {"items": [
            {"name": "fake-ppi-dublin"}, {"name": "admin"}, {"name": "fake-mahasiswa"}, {"name": "fake-ppi-galway"}, {"name": "fake-ppi-limerick"},
        ]}), ["has_page", "system_name", "name_not_found", "ok", "ok"])
        self.assertEqual(rows("select name, kind, assignee_id from tree.names where name like 'fake-ppi-%' order by name"), [
            {"name": "fake-ppi-cork", "kind": "reserved", "assignee_id": u["it_optout"]},
            {"name": "fake-ppi-dublin", "kind": "reserved", "assignee_id": u["alumni"]},
        ])
        self.assertEqual(rows("select kind from tree.names where name = 'admin'"), [{"kind": "system"}])
        status, _, body = api(token, "/api/reserve-name", {"items": [{"name": f"fake-ppi-{i:02d}"} for i in range(11)]})
        self.assertEqual((status, body), (400, {"error": "too_many"}))

        # user_id: the new assignee when they have a members row (it_optout
        # has none); a deleted name names nobody.
        log = rows("select actor_id, user_id, action, field, old_value, new_value, tree_name from ppi.it_changes"
                   " where action in ('reserve_name', 'assign_name', 'unreserve_name') order by id")
        row = {"actor_id": S.users["it_totp"]["id"], "field": None, "old_value": None, "new_value": None}
        self.assertEqual(log, [
            {**row, "user_id": u["student"], "action": "reserve_name", "tree_name": "fake-ppi-galway"},
            {**row, "user_id": None, "action": "reserve_name", "tree_name": "fake-ppi-limerick"},
            {**row, "user_id": None, "action": "assign_name", "tree_name": "fake-ppi-cork"},
            {**row, "user_id": None, "action": "assign_name", "tree_name": "fake-ppi-galway"},
            {**row, "user_id": None, "action": "unreserve_name", "tree_name": "fake-ppi-galway"},
            {**row, "user_id": None, "action": "unreserve_name", "tree_name": "fake-ppi-limerick"},
        ])
        newest = ok(token, "/api/changes")["changes"][0]
        self.assertEqual((newest["action"], newest["treeName"], newest["member"], newest["actor"]),
                         ("unreserve_name", "fake-ppi-limerick", None, "Fake IT Satu"))

    def test_39c_panel_role_tree_limits(self) -> None:
        """What ppi_it_panel may not do on the tree tables (it-panel.sql
        grants and tree.sql guards)."""
        for sql in ("update tree.pages set display_name = 'Lain' where name = 'fake-mahasiswa';",
                    "update tree.pages set bio = 'Lain' where name = 'fake-mahasiswa';",
                    "delete from tree.pages where name = 'fake-mahasiswa';",
                    "insert into tree.names (name, kind) values ('fake-sistem-baru', 'system');",
                    "update tree.names set owner_id = null where name = 'fake-mahasiswa';",
                    "update tree.links set url = 'https://example.test/lain';",
                    "delete from tree.links;",
                    "truncate tree.names;"):
            res = psql_as_panel(sql + "\n")
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)
        # Allowed columns, refused by the guard or the checks.
        for sql, message in (
            ("delete from tree.names where name = 'fake-mahasiswa';", "only reserved names can be deleted here"),
            ("delete from tree.names where name = 'admin';", "only reserved names can be deleted here"),
            ("delete from tree.names where name = 'fake-ppi-dublin';", "a reserved name with a page cannot be deleted"),
            (f"update tree.names set assignee_id = '{S.users['alumni']['id']}' where name = 'admin';", "names_kind"),
            ("update tree.pages set hidden_at = now() where name = 'fake-mahasiswa';", "pages_hidden"),
            ("insert into ppi.it_changes (actor_id, action) values ('x', 'reserve_name');", "it_changes_tree_check"),
            ("insert into ppi.it_changes (actor_id, action, tree_name, field) values ('x', 'hide_page', 'fake-mahasiswa', 'role');", "it_changes_tree_check"),
        ):
            res = psql_as_panel(sql + "\n")
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn(message, res.stderr, sql)
        self.assertEqual(rows("select n.name, p.display_name, p.hidden_at, (select count(*)::int from tree.links k where k.page_id = p.id) as links"
                              " from tree.names n join tree.pages p on p.name = n.name where n.name = 'fake-mahasiswa'"),
                         [{"name": "fake-mahasiswa", "display_name": "Fake Mahasiswa", "hidden_at": None, "links": 2}])
        self.assertEqual(rows("select 1 from tree.names where name = 'fake-sistem-baru'"), [])
        # No page content, reason or tree name reaches the panel's log.
        text = logs(WEB)
        for value in ("Ujaran kebencian", "Penipuan", "Fake PPI Dublin", "fake-mahasiswa", "fake-ppi-", "example.test/agenda"):
            self.assertNotIn(value, text)

    # --------------------------------------------------- deletion, logs --
    def test_40_deleting_an_account_strips_its_log_rows(self) -> None:
        """Approved in test_30. Deleting the account in Logto cascades to
        ppi.members; the trigger keeps who, what and when (it-panel.sql)."""
        before = rows("select id from ppi.it_changes where user_id = :'waiting'", ids())
        self.assertEqual(len(before), 1)
        mgmt("DELETE", f"/users/{S.users['waiting']['id']}")
        self.assertEqual(rows("select 1 from ppi.members where user_id = :'waiting'", ids()), [])
        self.assertEqual(rows("select 1 from ppi.signup_alerts where user_id = :'waiting'", ids()), [])
        self.assertEqual(rows("select 1 from ppi.approval_emails where user_id = :'waiting'", ids()), [])
        after = rows(f"select actor_id, user_id, action, field, old_value, new_value, at is not null as at from ppi.it_changes where id = {int(before[0]['id'])}")
        self.assertEqual(after, [{"actor_id": S.users["it_totp"]["id"], "user_id": None, "action": "approve_signup",
                                  "field": "role", "old_value": None, "new_value": None, "at": True}])
        # Other members' rows keep their values.
        self.assertEqual(rows("select count(*)::int as n from ppi.it_changes where user_id = :'alumni' and new_value is not null", ids()), [{"n": 2}])
        changes = ok(token_for("it_totp"), "/api/changes")["changes"]
        stripped = next(c for c in changes if c["id"] == before[0]["id"])
        self.assertEqual((stripped["userId"], stripped["member"], stripped["oldValue"], stripped["newValue"]), (None, None, None, None))

    # --------------------------------- new sign-ups and the daily job --
    def test_40a_new_sign_up_before_the_daily_job(self) -> None:
        """The list needs no ppi.members row, only finished pendataan and no
        role (the alert's rule). The daily job has not run yet."""
        token, other = token_for("it_totp"), token_for("it_optout")
        university = json.loads((SSO_DIR / "docs" / "institutions.json").read_text())["institutions"][0]["name"]
        good = {"university": university, "studyLevel": "master", "programmeName": "Computer Science", "expectedGraduation": f"{time.gmtime().tm_year + 1}-09", "programmeLength": "1_year_or_more"}

        def approve(who: str, version: str, by: str = token) -> list[str]:
            return results(by, "/api/approve", {"role": "student", "items": [{"userId": who, "version": version}]})

        def left(who: str) -> list[dict]:
            return rows("select (select count(*)::int from ppi.members where user_id = :'who') as member,"
                        " (select count(*)::int from ppi.it_changes where user_id = :'who') as log,"
                        " (select count(*)::int from users_roles where user_id = :'who') as roles", {"who": who})

        nothing = [{"member": 0, "log": 0, "roles": 0}]
        # Not finished: hidden and refused.
        unfinished = new_sign_up("unfinished", "Fake Belum Selesai", "fake.unfinished@example.test")
        mgmt("PATCH", f"/users/{unfinished}/custom-data", {"customData": {"display": good}})
        self.assertNotIn(unfinished, waiting_list(token))
        self.assertEqual(approve(unfinished, "x"), ["changed"])
        self.assertEqual(left(unfinished), nothing)

        # Finished, but nothing typed passes the checks: listed with "—" and
        # approved without the bad values.
        invalid = new_sign_up("invalid", "Fake Data Salah", "fake.invalid@example.test")
        activate("invalid", display={"university": "Universitas <b>Palsu</b>", "studyLevel": "penyihir", "programmeName": "www.example.com", "expectedGraduation": "2027-13", "programmeLength": 12})
        item = waiting_list(token)[invalid]
        self.assertIsNone(item["status"])
        self.assertIsNone(item["programmeName"])
        self.assertEqual(approve(invalid, item["version"]), ["ok"])
        self.assertEqual(rows("select source, verified_at is not null as verified, eligible, university, study_level, programme_name, expected_graduation, programme_length"
                              " from ppi.members where user_id = :'who'", {"who": invalid}),
                         [{"source": "self_signup", "verified": True, "eligible": True, "university": None, "study_level": None,
                           "programme_name": None, "expected_graduation": None, "programme_length": None}])

        # The member saves something else after IT opened the list: refused,
        # and nothing is left; with the new list it works.
        edited = new_sign_up("edited", "Fake Ganti Data", "fake.edited@example.test")
        activate("edited", display=good)
        seen = waiting_list(token)[edited]
        self.assertEqual((seen["status"], seen["programmeName"]), ("student", "Computer Science"))
        for value in (university, "master", good["expectedGraduation"]):
            self.assertNotIn(value, json.dumps(seen))
        activate("edited", display={**good, "expectedGraduation": "2020-06"})
        self.assertEqual(approve(edited, seen["version"]), ["changed"])
        self.assertEqual(left(edited), nothing)
        now = waiting_list(token)[edited]
        self.assertEqual(now["status"], "alumni")
        # Two IT members approve at the same moment: one role, one log row.
        with ThreadPoolExecutor(2) as pool:
            both = list(pool.map(lambda by: approve(edited, now["version"], by), (token, other)))
        self.assertEqual(sorted(both), [["changed"], ["ok"]])
        self.assertEqual(left(edited), [{"member": 1, "log": 1, "roles": 1}])

        # The account is deleted while waiting: refused, nothing left behind.
        gone = new_sign_up("gone", "Fake Hapus Akun", "fake.gone@example.test")
        activate("gone", display=good)
        self.assertEqual(logto_hook("gone"), 204)
        seen = waiting_list(token)[gone]
        mgmt("DELETE", f"/users/{gone}")
        self.assertEqual(approve(gone, seen["version"]), ["changed"])
        self.assertNotIn(gone, waiting_list(token))
        self.assertEqual(left(gone), nothing)
        self.assertEqual(rows("select 1 from ppi.signup_alerts where user_id = :'who'", {"who": gone}), [])

    def test_40b_approved_before_or_after_the_daily_job_is_the_same(self) -> None:
        """Two members type the same. The first is approved before the job
        sees the account, the second after it: every record ends up equal,
        and more job runs change nothing."""
        token = token_for("it_totp")
        first_in_list = json.loads((SSO_DIR / "docs" / "institutions.json").read_text())["institutions"][0]
        year = time.gmtime().tm_year
        at = "2026-12-01T10:00:00.000Z"
        keys = ("early", "late")
        for n, key in enumerate(keys):
            email = f"ppi-it-e2e-{key}@{first_in_list['domains'][0]['domain']}"
            new_sign_up(key, f"Fake Kembar {n + 1}", email)
            S.users[key]["alternative"] = f"fake.{key}.lain@example.test"
            activate(
                key, schema=1, alternativeEmail={"address": S.users[key]["alternative"], "at": at}, phone="+353870000000", county="Dublin",
                consents={"phone": {"given": True, "version": "1.5", "at": at}, "county": {"given": True, "version": "1.5", "at": at}},
                display={"campusEmail": email, "university": first_in_list["name"], "studyLevel": "master",
                         "programmeName": "Computer Science", "expectedGraduation": f"{year + 1}-09", "programmeLength": "1_year_or_more", "at": at},
                # Later than shown: waits for IT either way (MEM-02).
                requests={"expectedGraduation": {"value": f"{year + 2}-09", "at": at}},
            )
        early, late = (S.users[k]["id"] for k in keys)

        # Logto sends the webhook twice for the first: one alert. For the
        # second it is lost: no alert. Both are listed, once, without a row.
        posts = len(discord_posts())
        self.assertEqual([logto_hook("early"), logto_hook("early")], [204, 204])
        self.assertEqual(len(discord_posts()), posts + 1)
        listed = [p["userId"] for p in ok(token, "/api/pending")["pending"]]
        self.assertEqual((listed.count(early), listed.count(late)), (1, 1))
        self.assertEqual(rows("select 1 from ppi.members where user_id in (:'early', :'late')", ids()), [])
        before = waiting_list(token)

        # Approve the first now.
        saved = {k: mgmt("GET", f"/users/{S.users[k]['id']}")["updatedAt"] for k in keys}  # type: ignore[index]
        self.assertEqual(results(token, "/api/approve", {"role": "student", "items": [{"userId": early, "version": before[early]["version"]}]}), ["ok"])
        self.assertEqual(role_names("early"), {"student"})
        self.assertEqual(rows("select verified_at = updated_at as same, now() - verified_at < interval '1 minute' as recent from ppi.members where user_id = :'early'", ids()),
                         [{"same": True, "recent": True}])
        verified = rows("select verified_at from ppi.members where user_id = :'early'", ids())

        # The job, then the second approval. The list opened before the job
        # ran still counts: the job recorded what IT saw.
        S.job_output += lifecycle_job()
        self.assertEqual(waiting_list(token)[late], before[late])
        self.assertEqual(results(token, "/api/approve", {"role": "student", "items": [{"userId": late, "version": before[late]["version"]}]}), ["ok"])
        # The official consent time is Logto's, not moved by the approval.
        for key in keys:
            self.assertEqual(rows("select distinct (extract(epoch from recorded_at) * 1000)::bigint as at from ppi.member_consents where user_id = :'who'",
                                  {"who": S.users[key]["id"]}), [{"at": saved[key]}], key)

        S.job_output += lifecycle_job()
        a, b = (member_records(k) for k in keys)
        self.assertEqual(a, b)
        self.assertEqual(len(a["member"]), 1)
        member = a["member"][0]
        self.assertTrue(member["verified"])
        self.assertEqual({k: member["m"][k] for k in ("source", "eligible", "membership_type", "university", "study_level", "programme_name", "expected_graduation", "programme_length", "status")},
                         {"source": "self_signup", "eligible": True, "membership_type": "biasa", "university": first_in_list["name"], "study_level": "master",
                          "programme_name": "Computer Science", "expected_graduation": f"{year + 1}-09-01", "programme_length": "1_year_or_more", "status": "active"})
        self.assertEqual(a["emails"], [
            {"email": "ALTERNATIVE", "kind": "alternative", "source": "member", "verified": False},
            {"email": "SIGN-IN", "kind": "campus", "source": "self_signup", "verified": True}])
        self.assertEqual([(c["choice"], c["given"]) for c in a["consents"]], [("county", True), ("notice", True), ("phone", True)])
        self.assertEqual([(c["field"], c["proposed"], c["decided_at"]) for c in a["corrections"]], [("expected_graduation", f"{year + 2}-09", None)])
        self.assertEqual(a["roles"], ["student"])
        # Once more: nothing changes, nothing doubles, the approval time stays.
        S.job_output += lifecycle_job()
        self.assertEqual([member_records(k) for k in keys], [a, a])
        self.assertEqual(rows("select verified_at from ppi.members where user_id = :'early'", ids()), verified)
        self.assertEqual(rows("select action, count(*)::int as n from ppi.it_changes where user_id in (:'early', :'late') group by action", ids()),
                         [{"action": "approve_signup", "n": 2}])
        # The bad values of test_40a stay out after the job, too.
        self.assertEqual(rows("select university, study_level, programme_name, expected_graduation, programme_length, eligible from ppi.members where user_id = :'invalid'", ids()),
                         [{"university": None, "study_level": None, "programme_name": None, "expected_graduation": None, "programme_length": None, "eligible": True}])

    # ------------------------------------- the email after an approval --
    def test_40c_approval_email_for_both_roles(self) -> None:
        clear_emails()
        people = (("mail_student", "Fake <b>Nama</b> & Sons", "fake.mail.student@example.test", "student"),
                  ("mail_alumni", "Fake Email Alumni", "fake.mail.alumni@example.test", "alumni"))
        for key, name, email, role in people:
            self.assertEqual(approve_new(key, name, email, role), {"userId": S.users[key]["id"], "result": "ok", "email": "sent"})
            self.assertEqual(role_names(key), {role})
            self.assertEqual(email_shown(key), "sent")
        got = emails()
        self.assertEqual([(m["from"], m["to"]) for m in got], [("noreply@ppiirlandia.com", [p[2]]) for p in people])
        for (_, name, email, _), sent in zip(people, got):
            message = sent["message"]
            self.assertEqual({h: str(message[h]) for h in ("From", "To", "Subject")}, {
                "From": "PPI Irlandia <noreply@ppiirlandia.com>", "To": email,
                "Subject": "Akun PPI Irlandia Anda sudah aktif"})
            # The exact address: tests/unit/mailer.test.js.
            self.assertTrue(str(message["Reply-To"]).endswith("@ppi.id"))
            for absent in ("Cc", "Bcc", "List-Unsubscribe"):
                self.assertIsNone(message[absent], absent)
            text = email_part(message, "plain")
            self.assertTrue(text.startswith(f"Halo {name},\n\nAkun Anda sudah diverifikasi oleh tim PPI Irlandia."), text)
            self.assertIn(f"Masuk dengan email ini: {email}. Kami akan mengirim kode masuk ke email tersebut.", text)
            html = email_part(message, "html")
            self.assertIn('href="https://platform.ppiirlandia.com"', html)
            self.assertNotIn("<b>", html)
        self.assertIn("Halo Fake &lt;b&gt;Nama&lt;/b&gt; &amp; Sons,", email_part(got[0]["message"], "html"))
        # Not for a later role change or the daily job, and never twice.
        token = token_for("it_totp")
        self.assertEqual(results(token, "/api/role", {"role": "alumni", "items": [{"userId": S.users["mail_student"]["id"], "from": "student"}]}), ["ok"])
        S.job_output += lifecycle_job()
        self.assertEqual(resend("mail_student", confirmed=True)["email"], "already")
        self.assertEqual(len(emails()), 2)
        # Accounts approved before this email existed: no state, no button.
        self.assertIsNone(email_shown("alumni"))
        self.assertEqual(resend("alumni")["result"], "changed")

    def test_40d_refused_then_sent_again_by_two_it_members_at_once(self) -> None:
        clear_emails()
        res = approve_new("mail_refused", "Fake Email Ditolak", "refuse550.fake@example.test")
        self.assertEqual((res["result"], res["email"]), ("ok", "failed"))
        who = S.users["mail_refused"]["id"]
        # The approval stays, whatever the email does.
        self.assertEqual(role_names("mail_refused"), {"student"})
        self.assertEqual(rows("select m.verified_at is not null as verified, m.eligible, e.status from ppi.members m"
                              " join ppi.approval_emails e using (user_id) where user_id = :'who'", {"who": who}),
                         [{"verified": True, "eligible": True, "status": "failed"}])
        self.assertEqual(email_shown("mail_refused"), "failed")
        self.assertEqual(emails(), [])
        # The address is corrected in Logto; four clicks by two people.
        S.users["mail_refused"]["email"] = "fake.mail.corrected@example.test"
        mgmt("PATCH", f"/users/{who}", {"primaryEmail": S.users["mail_refused"]["email"]})
        for by in ("it_totp", "it_optout"):
            token_for(by)
        with ThreadPoolExecutor(4) as pool:
            clicks = list(pool.map(lambda by: resend("mail_refused", by)["email"], ("it_totp", "it_totp", "it_optout", "it_optout")))
        self.assertEqual(sorted(clicks), ["already", "already", "already", "sent"])
        self.assertEqual([m["to"] for m in emails()], [[S.users["mail_refused"]["email"]]])
        self.assertEqual(email_shown("mail_refused"), "sent")
        self.assertEqual(rows("select count(*)::int as n from ppi.it_changes where user_id = :'who'", {"who": who}), [{"n": 1}])

    def test_40e_uncertain_and_a_panel_that_stops_while_sending(self) -> None:
        clear_emails()
        # Brevo never answers after the message.
        self.assertEqual(approve_new("mail_silent", "Fake Email Sunyi", "silent.fake@example.test")["email"], "uncertain")
        self.assertEqual(role_names("mail_silent"), {"student"})
        self.assertEqual(resend("mail_silent")["email"], "uncertain", "not without IT's confirmation")
        S.users["mail_silent"]["email"] = "fake.mail.heard@example.test"
        mgmt("PATCH", f"/users/{S.users['mail_silent']['id']}", {"primaryEmail": S.users["mail_silent"]["email"]})
        self.assertEqual(emails(), [])
        self.assertEqual(resend("mail_silent", confirmed=True)["email"], "sent")
        self.assertEqual(len(emails()), 1)

        # The panel is killed while it waits for Brevo's answer.
        def approve_and_lose_the_answer() -> None:
            try:
                approve_new("mail_killed", "Fake Panel Mati", "silent.killed@example.test")
            except (OSError, http.client.HTTPException):
                pass

        token_for("it_totp")
        click = threading.Thread(target=approve_and_lose_the_answer)
        click.start()
        for _ in range(100):
            if rows("select 1 from ppi.approval_emails where status = 'sending'"):
                break
            time.sleep(0.1)
        docker("kill", WEB)
        click.join(60)
        docker("start", WEB)
        for _ in range(60):
            try:
                if api(None, "/api/session")[0] == 401:
                    break
            except (OSError, http.client.HTTPException):
                pass
            time.sleep(0.5)
        self.assertEqual(role_names("mail_killed"), {"student"}, "the approval was saved before the email")
        self.assertEqual(email_shown("mail_killed"), "sending")
        self.assertEqual(resend("mail_killed", confirmed=True)["email"], "already")
        S.users["mail_killed"]["email"] = "fake.mail.restarted@example.test"
        mgmt("PATCH", f"/users/{S.users['mail_killed']['id']}", {"primaryEmail": S.users["mail_killed"]["email"]})
        # A few minutes later (the database's clock): not "sending" forever.
        set_email_row("mail_killed", "sending", 4)
        self.assertEqual(email_shown("mail_killed"), "sending")
        set_email_row("mail_killed", "sending", 6)
        self.assertEqual(email_shown("mail_killed"), "uncertain")
        self.assertEqual(resend("mail_killed")["email"], "uncertain")
        self.assertEqual(len(emails()), 1)
        self.assertEqual(resend("mail_killed", confirmed=True)["email"], "sent")
        self.assertEqual(emails()[-1]["to"], ["fake.mail.restarted@example.test"])
        # Stopped before sending anything: certainly not sent.
        set_email_row("mail_killed", "pending", 6)
        self.assertEqual(email_shown("mail_killed"), "failed")

    def test_40f_email_row_goes_with_the_account_and_holds_no_name_or_address(self) -> None:
        self.assertEqual([r["c"] for r in rows("select column_name as c from information_schema.columns"
                                               " where table_schema = 'ppi' and table_name = 'approval_emails' order by 1")], ["at", "status", "user_id"])
        table = json.dumps(rows("select * from ppi.approval_emails"))
        self.assertIn(S.users["mail_alumni"]["id"], table)
        for u in S.users.values():
            for value in (u["name"], u.get("email")):
                if value:
                    self.assertNotIn(value, table)
        self.assertNotIn("@", table)
        who = {"who": S.users["mail_alumni"]["id"]}
        mgmt("DELETE", f"/users/{who['who']}")
        self.assertEqual(rows("select 1 from ppi.approval_emails where user_id = :'who'", who), [])
        self.assertEqual(resend("mail_alumni")["result"], "changed")

    def test_40g_without_the_smtp_key_the_panel_starts_and_approves(self) -> None:
        clear_emails()
        env = panel_env()
        secret = json.loads(env["IT_PANEL_SECRET"])
        del secret["smtpLogin"], secret["smtpKey"]
        start_container(NOKEY, IT_IMAGE, {**env, "IT_PANEL_SECRET": json.dumps(secret)}, NOKEY_PORT, "nokey.test")
        wait_for(NOKEY, READY)
        res = approve_new("mail_nokey", "Fake Tanpa Kunci", "fake.mail.nokey@example.test", port=NOKEY_PORT)
        self.assertEqual((res["result"], res["email"]), ("ok", "failed"))
        self.assertEqual(role_names("mail_nokey"), {"student"})
        text = logs(NOKEY)
        self.assertIn('"approvalEmail":false', text)
        self.assertIn('"reason":"no_smtp_key"', text)
        for value in (S.users["mail_nokey"]["id"], "Fake Tanpa Kunci", "example.test"):
            self.assertNotIn(value, text)
        self.assertEqual(emails(), [])
        # The key is there now: the same button sends it.
        self.assertEqual(resend("mail_nokey")["email"], "sent")
        self.assertEqual(len(emails()), 1)

    def test_41_no_member_data_in_logs(self) -> None:
        text = logs(WEB)
        self.assertIn('"event":"panel_change"', text)
        self.assertIn('"event":"panel_refused"', text)
        self.assertIn('"event":"signup_alert_sent"', text)
        self.assertIn('"event":"approval_email"', text)
        self.assertIn('"codes":["smtp-550"]', text)
        for u in S.users.values():
            for value in (u["id"], u["username"], u["password"], u["name"], u.get("email"), u.get("secret")):
                if value:
                    self.assertNotIn(value, text)
        for u in S.users.values():
            for value in (u["id"], u["name"], u.get("email"), u.get("alternative")):
                if value:
                    self.assertNotIn(value, S.job_output)
        for value in ("+353870000000", "penyihir", "Palsu", "eyJ", S.panel_db_password, S.panel_m2m_secret, S.hook_key, S.discord_token, S.smtp_login, S.smtp_key, "discord.test", "smtp.test", "refuse550", "silent", "example.test", "Fake University"):
            self.assertNotIn(value, text)

    def test_42_bad_settings_refuse_to_start(self) -> None:
        cases = (
            # Another database role, with a working password.
            ({"IT_PANEL_SECRET": json.dumps({"logtoAppId": S.panel_m2m_id, "logtoAppSecret": S.panel_m2m_secret,
                                             "databaseUrl": f"postgresql://logto:{S.db_password}@{DB_HOST}:5432/logto?sslmode=disable"})},
             "must use the role ppi_it_panel"),
            ({"LOGTO_ENDPOINT": "http://sso.example.com"}, "LOGTO_ENDPOINT must use https://"),
            ({"IT_PANEL_SECRET": json.dumps({"logtoAppId": S.spa_id, "logtoAppSecret": S.panel_m2m_secret,
                                             "databaseUrl": f"postgresql://ppi_it_panel:{S.panel_db_password}@{DB_HOST}:5432/logto?sslmode=disable"})},
             "must be the machine-to-machine app"),
            # The Discord webhook without the Logto signing key.
            ({"IT_PANEL_SECRET": json.dumps({"logtoAppId": S.panel_m2m_id, "logtoAppSecret": S.panel_m2m_secret,
                                             "databaseUrl": f"postgresql://ppi_it_panel:{S.panel_db_password}@{DB_HOST}:5432/logto?sslmode=disable",
                                             "discordWebhookUrl": f"https://discord.com/api/webhooks/123456789012345678/{S.discord_token}"})},
             "discordWebhookUrl and logtoHookSigningKey go together"),
            # The SMTP key without its login, and a real mail host.
            ({"IT_PANEL_SECRET": json.dumps({"logtoAppId": S.panel_m2m_id, "logtoAppSecret": S.panel_m2m_secret,
                                             "databaseUrl": f"postgresql://ppi_it_panel:{S.panel_db_password}@{DB_HOST}:5432/logto?sslmode=disable",
                                             "smtpKey": S.smtp_key})},
             "smtpLogin and smtpKey go together"),
            ({"SMTP_HOST": "smtp.example.com"}, "SMTP_HOST may only name a test host"),
        )
        for overrides, message in cases:
            env = panel_env(**overrides)
            args = ["run", "--rm", "--name", BAD, "--network", NET]
            for key in env:
                args += ["-e", key]
            res = docker(*args, IT_IMAGE, env={**os.environ, **env}, check=False, timeout=60)
            out = res.stdout + res.stderr
            self.assertNotEqual(res.returncode, 0, message)
            self.assertIn(message, out)
            for secret in (S.db_password, S.panel_db_password, S.panel_m2m_secret, S.discord_token, S.hook_key, S.smtp_key):
                self.assertNotIn(secret, out)


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2, failfast=True).result
    for note in S.notes:
        print("note:", note)
    sys.exit(0 if result.wasSuccessful() else 1)
