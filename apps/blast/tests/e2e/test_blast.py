#!/usr/bin/env python3
"""End-to-end tests for Blast Mail (apps/blast).

Runs the real pieces together: PostgreSQL 17 with the schema blast and the
role ppi_blast (apps/sso/sql/blast.sql, run as the admin session runs it),
the pinned Logto image the way the SSO deploys it
(apps/sso/scripts/render_env.sh), the blast image built from apps/blast with
the settings from deploy/env.yaml, the one secret BLAST_CONFIG and
BLAST_APP_ID (what the admin sets on Cloud Run, docs/setup.md), and a fake
Brevo SMTP relay (tests/e2e/fake-smtp.mjs, in the blast image's Node, on the
test host smtp.test) that keeps every message in memory. No email ever leaves
the computer. Logto gets the API resource "PPI Platform apps", its
permissions and the five roles exactly as apps/sso/config/logto.yaml lists
them (app:blast for board and it only), and the Single page app "PPI Blast".

Member tokens for the API calls come from Logto's token exchange (a
test-only switch on the test apps). The token is issued by the same code path
and carries the same claims and role-filtered permissions. Production keeps
token exchange off (logto.yaml). The design checks (test_66) sign made-up
members in through Logto's own sign-in page in headless Chrome
(tests/e2e/screens.mjs); on a computer without Chrome that test is skipped
(CI has one).

The member list ("Pilih dari Anggota Aktif", privacy notice v1.13) reads
ppi.members (apps/sso/sql/ppi-members.sql) with made-up members: verified,
waiting, ended, suspended, without a role, without a name, on the stop list.

The passing of time (today's limit, a batch that never reported, the 30-day
and 1-year rules of purge-role.sql) is set here with SQL as role logto, the
owner of the tables.

Every value here is made up: *.test host names, example.test addresses, fake
user names, random passwords and keys made for this run. Run with
tests/run.sh (needs docker, yq or PyYAML and Python 3.10+). Tests run in
order and share one set of containers.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import http.client
import json
import os
import re
import secrets
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
from email import message_from_string
from email import policy as email_policy
from email.message import EmailMessage
from html import escape as html_escape
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP_DIR = HERE.parent.parent
SSO_DIR = APP_DIR.parent / "sso"
ASSETS_DIR = APP_DIR.parent.parent / "assets"
SCREENS_TOOL = HERE / "screens.mjs"
FAKE_SMTP = HERE / "fake-smtp.mjs"

PG_IMAGE = "docker.io/library/postgres:17.12-alpine3.25@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325"
BLAST_IMAGE = os.environ.get("BLAST_IMAGE", "ppi-blast:ci")


def _logto_image() -> str:
    for line in (SSO_DIR / "deploy" / "image.txt").read_text().splitlines():
        if line.strip() and not line.startswith("#"):
            return line.strip()
    raise AssertionError("apps/sso/deploy/image.txt has no image")


LOGTO_IMAGE = _logto_image()

NET = "ppibl-net"
DB = "ppibl-db"
SSO = "ppibl-sso"
WEB = "ppibl-web"
SMTP = "ppibl-smtp"
SSO_PORT = 18580
WEB_PORT = 18590
SMTP_HTTP_PORT = 18595
# Inside the docker network the containers reach each other by these names,
# on the container port 8080 (the database on 5432, the fake SMTP relay on
# 2525). From the host we connect to 127.0.0.1 and send the same Host header.
SSO_HOST = "sso.test:8080"
WEB_HOST = "blast.test:8080"
DB_HOST = "db.test"  # settings.js allows sslmode=disable only on *.test
SMTP_HOST = "smtp.test"  # settings.js allows SMTP_HOST only on *.test
SMTP_PORT = "2525"
ENDPOINT = f"http://{SSO_HOST}"
PUBLIC_URL = f"http://{WEB_HOST}"
PLATFORM_URL = "http://platform.test:8080"
MGMT_RESOURCE = "https://default.logto.app/api"
TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange"
START_TIMEOUT = 300
READY = '"event":"ready"'
ROLES = ("student", "alumni", "alumni-network", "board", "it")
ALLOWED = ("board", "it")
REFUSED = ("student", "alumni", "alumni-network")
DAILY_LIMIT = 200
# What every email says and carries (server/email.js, server/mailer.js;
# approved footer, privacy notice v1.9).
FROM = "PPI Irlandia <noreply@ppiirlandia.com>"
FROM_ADDRESS = "noreply@ppiirlandia.com"
REPLY_TO = "ppi.irlandia@ppi.id"
LIST_UNSUBSCRIBE = "<mailto:ppi.irlandia@ppi.id?subject=BERHENTI>"
PRIVACY_URL = "https://sso.ppiirlandia.com/ppi/privacy"
FOOTER_WHY = ("Anda menerima email ini karena alamat Anda ada dalam daftar penerima pengumuman PPI Irlandia "
              "(anggota, alumni, atau kontak acara PPI).")
FOOTER_STOP = ("Tidak ingin menerima email seperti ini lagi? Balas email ini dengan kata BERHENTI, "
               "dan alamat Anda tidak akan kami kirimi lagi.")
FOOTER_PRIVACY = f"Cara kami memakai data Anda: Pemberitahuan Privasi: {PRIVACY_URL}"
EMAIL_LOGO = f"{PUBLIC_URL}/email/ppi-logo.png"
# Approved wording (task #blastmail, decision 6), under the editor.
ATTACH_NOTE = ("Blast Mail tidak mendukung lampiran. Unggah file ke Google Drive, atur akses ke 'Siapa saja yang memiliki "
               "link', lalu tempel link-nya di sini. Agar lebih rapi, pendekkan dulu dengan Link Pendek.")
ATTACH_LINK = '<a href="https://s.ppiirlandia.com" target="_blank" rel="noopener noreferrer">Link Pendek</a>'
PAGE_CSP = ("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; frame-src 'self'; "
            f"connect-src 'self' {ENDPOINT}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
PREVIEW_CSP = ("default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; "
               "frame-ancestors 'self'; sandbox allow-popups allow-popups-to-escape-sandbox")
LOGO_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"
EMAIL_LOGO_CSP = "default-src 'none'; frame-ancestors 'none'"
# The design foundation (assets/ui, docs/design.md): the page background and
# the focus ring in the light and the dark theme, and the theme button label,
# which names the theme it switches to (approved wording).
BG = {"light": "rgb(255, 239, 224)", "dark": "rgb(31, 29, 21)"}
FOCUS = {"light": "rgb(52, 74, 0)", "dark": "rgb(229, 193, 96)"}
THEME_LABEL = {"light": "Mode gelap", "dark": "Mode terang"}
WIDTHS = (360, 768, 1280)
THEMES = ("light", "dark")
LOGOS = ("coral", "tangerine", "sunshine", "lime", "mint", "teal", "indigo", "violet", "magenta", "pink")
SUMMARY_KEYS = sorted(["id", "status", "version", "subject", "template", "senderName", "createdAt", "updatedAt", "startedAt",
                       "lastSentAt", "finishedAt", "addressesDeletedAt", "counts"])
COUNT_KEYS = sorted(["total", "waiting", "sending", "sent", "failed", "uncertain", "skipped", "stopped"])
# Made-up content in the editor's blocks (web/blocks.js).
CONTENT = [
    {"type": "h", "content": [{"text": "Fake judul"}]},
    {"type": "p", "content": [{"text": "Isi palsu, "}, {"text": "tebal", "b": True}, {"text": " dan link", "href": "https://example.test/info"}]},
    {"type": "ul", "items": [[{"text": "Satu"}], [{"text": "Dua"}]]},
]


class S:
    """Shared state for the whole run (made-up values only)."""

    db_password = secrets.token_hex(16)
    pg_password = secrets.token_hex(16)
    app_db_password = secrets.token_hex(16)
    m2m_id = "ppitestm2m" + secrets.token_hex(4)
    m2m_secret = secrets.token_hex(24)
    smtp_login = f"fake-login-{secrets.token_hex(4)}@example.test"
    smtp_key = "fake-" + secrets.token_hex(20)
    stop_key = base64.b64encode(secrets.token_bytes(32)).decode()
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
    blasts: dict[str, int] = {}
    listed: list[dict] = []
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


def member_token(user: str, client_id: str | None = None, scopes: str = "app:blast") -> str:
    """An access token for a fake member, as the page would get it."""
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
        headers: dict | None = None, raw: bytes | None = None, timeout: int = 30) -> tuple[int, dict, object]:
    """A call to the API as the page makes it (JSON with the page's Origin
    on PUT, POST and DELETE)."""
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
    status, res_headers, data = request(WEB_PORT, WEB_HOST, path, verb, h, body, timeout)
    return status, res_headers, (json.loads(data) if data[:1] in (b"{", b"[") else data)


def call(user: str, path: str, payload: object | None = None, method: str | None = None, timeout: int = 30) -> tuple[int, object]:
    status, _, body = api(user, path, payload, method, timeout=timeout)
    return status, body


def email_body(subject: str, content: list | None = None, template: str = "announcement") -> dict:
    return {"subject": subject, "template": template, "content": CONTENT if content is None else content}


def draft(subject: str, recipients: list, user: str = "fake-board", content: list | None = None) -> dict:
    status, body = call(user, "/api/blasts", {**email_body(subject, content), "recipients": recipients}, method="POST")
    assert status == 201, (status, body)
    return body  # type: ignore[return-value]


def confirm(blast_id: int, version: int, count: object, agree: object = True, user: str = "fake-board") -> tuple[int, object]:
    return call(user, f"/api/blasts/{blast_id}/confirm", {"version": version, "count": count, "agree": agree}, method="POST")


def sending(subject: str, recipients: list[str]) -> int:
    """A confirmed blast (draft, then the typed count), ready for batches."""
    saved = draft(subject, recipients)
    status, body = confirm(saved["id"], saved["version"], len(recipients) - saved["stopped"])
    assert status == 200, (status, body)
    return saved["id"]


def batch(blast_id: int, user: str = "fake-board") -> tuple[int, dict]:
    # A batch may wait up to 15 s for a silent SMTP server (mailer.js).
    status, body = call(user, f"/api/blasts/{blast_id}/batch", method="POST", timeout=90)
    return status, body  # type: ignore[return-value]


def ok_batch(blast_id: int) -> dict:
    status, body = batch(blast_id)
    assert status == 200, (status, body)
    return body


def get_blast(blast_id: int) -> dict:
    status, body = call("fake-board", f"/api/blasts/{blast_id}")
    assert status == 200, (status, body)
    return body  # type: ignore[return-value]


def counts(**values: int) -> dict:
    out = {k: 0 for k in COUNT_KEYS}
    out.update(values)
    return out


def mail() -> list[dict]:
    """Every message the fake SMTP relay accepted: [{from, to, data}]."""
    status, _, body = request(SMTP_HTTP_PORT, f"127.0.0.1:{SMTP_HTTP_PORT}", "/messages")
    assert status == 200, status
    return json.loads(body)


def clear_mail() -> None:
    status, _, _ = request(SMTP_HTTP_PORT, f"127.0.0.1:{SMTP_HTTP_PORT}", "/messages", "DELETE")
    assert status == 200, status


def parse(message: dict) -> EmailMessage:
    return message_from_string(message["data"], policy=email_policy.default)  # type: ignore[return-value]


def to_counts(messages: list[dict]) -> dict[str, int]:
    seen: dict[str, int] = {}
    for m in messages:
        for to in m["to"]:
            seen[to] = seen.get(to, 0) + 1
    return seen


def fp(address: str) -> str:
    """The stop list fingerprint the server must store (HMAC-SHA256 with stopKey)."""
    return hmac.new(base64.b64decode(S.stop_key), address.encode(), hashlib.sha256).hexdigest()


def reset_quota() -> None:
    psql("delete from blast.daily_usage;\n")


def used_today() -> int:
    return rows("select coalesce(sum(used), 0)::int as n from blast.daily_usage where day = blast.dublin_day(now())")[0]["n"]


def statuses(blast_id: int) -> dict[str, list]:
    found = rows("select address, status, error from blast.recipients where blast_id = :'b' order by address", {"b": str(blast_id)})
    return {r["address"]: [r["status"], r["error"]] for r in found}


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
                    extra: list[str] | None = None, command: list[str] | None = None, container_port: int = 8080) -> None:
    args = ["run", "-d", "--name", name, "--network", NET, "--network-alias", alias, "-p", f"127.0.0.1:{port}:{container_port}"]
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
    service (BLAST_APP_ID) and the secret (BLAST_CONFIG), and the fake SMTP
    relay (SMTP_HOST and SMTP_PORT exist for test hosts only)."""
    env = yaml_to_dict((APP_DIR / "deploy" / "env.yaml").read_text())
    env.update(LOGTO_ENDPOINT=ENDPOINT, PUBLIC_URL=PUBLIC_URL, PLATFORM_URL=PLATFORM_URL, BLAST_APP_ID=S.app_id,
               SMTP_HOST=SMTP_HOST, SMTP_PORT=SMTP_PORT)
    env["BLAST_CONFIG"] = json.dumps({
        "dbUrl": f"postgresql://ppi_blast:{S.app_db_password}@{DB_HOST}:5432/logto?sslmode=disable",
        "smtpLogin": S.smtp_login,
        "smtpKey": S.smtp_key,
        "stopKey": S.stop_key,
    })
    env.update(overrides)
    return {k: v for k, v in env.items() if v is not None}


def start_app(**overrides: str) -> None:
    run("docker", "rm", "-f", "-v", WEB, check=False)
    S.env = app_env(**overrides)
    start_container(WEB, BLAST_IMAGE, S.env, WEB_PORT, "blast.test")
    wait_for(WEB, READY)


def logto_config() -> dict:
    return yaml_load((SSO_DIR / "config" / "logto.yaml").read_text())


def cleanup() -> None:
    for name in (WEB, SMTP, SSO, DB):
        run("docker", "rm", "-f", "-v", name, check=False)
    run("docker", "network", "rm", NET, check=False)


# ------------------------------------------------------------------ tests --
class BlastTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cleanup()
        docker("network", "create", NET)
        docker("run", "-d", "--name", DB, "--network", NET, "--network-alias", DB_HOST, "-e", "POSTGRES_PASSWORD", PG_IMAGE,
               env={**os.environ, "POSTGRES_PASSWORD": S.pg_password})
        # The fake Brevo relay: fake-smtp.mjs in the blast image's own Node
        # (no packages), SMTP on smtp.test:2525, its message list on the host.
        start_container(SMTP, BLAST_IMAGE, {"FAKE_SMTP_USER": S.smtp_login, "FAKE_SMTP_PASS": S.smtp_key},
                        SMTP_HTTP_PORT, SMTP_HOST, container_port=8025,
                        extra=["-v", f"{FAKE_SMTP}:/fake/fake-smtp.mjs:ro", "--entrypoint", "node"],
                        command=["/fake/fake-smtp.mjs"])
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
        wait_for(SMTP, "fake smtp on 2525")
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
        self.assertIn("app:blast", names)
        for name in names:
            scope = mgmt("POST", f"/resources/{S.resource_id}/scopes", {"name": name, "description": f"Test {name}"})
            S.scopes[name] = scope["id"]  # type: ignore[index]

    def test_03_roles_as_in_logto_yaml(self) -> None:
        """Only board and it get the app (task #blastmail); the other three
        roles do not."""
        roles = {r["name"]: r for r in logto_config()["roles"]}
        self.assertEqual(sorted(roles), sorted(ROLES))
        for name in ROLES:
            perms = roles[name].get("permissions", {}).get(S.resource, [])
            if name in ALLOWED:
                self.assertIn("app:blast", perms, f"{name} must get Blast Mail")
            else:
                self.assertNotIn("app:blast", perms, f"{name} must not get Blast Mail")
            role = mgmt("POST", "/roles", {"name": name, "description": f"Fake {name} role", "type": "User",
                                           "scopeIds": [S.scopes[p] for p in perms]})
            S.roles[name] = role["id"]  # type: ignore[index]

    def test_04_single_page_apps(self) -> None:
        wanted = next(a for a in logto_config()["applications"] if a["name"] == "PPI Blast")
        self.assertEqual(wanted["type"], "SPA")
        self.assertEqual(wanted["redirectUris"], ["https://blast.ppiirlandia.com/callback"])
        self.assertEqual(wanted["postLogoutRedirectUris"], ["https://blast.ppiirlandia.com/"])

        def spa(name: str) -> str:
            app = mgmt("POST", "/applications", {
                "name": name,
                "type": "SPA",
                "oidcClientMetadata": {"redirectUris": [f"{PUBLIC_URL}/callback"], "postLogoutRedirectUris": [f"{PUBLIC_URL}/"]},
                # Test only (see module docstring). Off in production.
                "customClientMetadata": {"allowTokenExchange": True, "alwaysIssueRefreshToken": True},
            })
            return app["id"]  # type: ignore[index,return-value]

        S.app_id = spa("PPI Blast")
        S.other_spa_id = spa("Some other app")

    def test_05_fake_members(self) -> None:
        # fake-<role>: a made-up sign-in email; the test email goes there.
        # fake-board-tanpa-email: a board member without an email (no test email).
        people = [(f"fake-{r}", r, f"fake-{r}@example.test") for r in ROLES] + [("fake-board-tanpa-email", "board", None)]
        for user, role, address in people:
            profile = {"username": user.replace("-", "_") + secrets.token_hex(2), "name": user.replace("-", " ").title()}
            if address:
                profile["primaryEmail"] = address
            created = mgmt("POST", "/users", profile)
            S.users[user] = created["id"]  # type: ignore[index]
            mgmt("POST", f"/users/{S.users[user]}/roles", {"roleIds": [S.roles[role]]})

    def test_06_database_as_the_admin_session_sets_it_up(self) -> None:
        """apps/sso/sql/blast.sql as role logto, twice (safe to run again),
        then the password the admin would reset in the Neon console. The
        member tables exist already, as in production."""
        psql((SSO_DIR / "sql" / "ppi-members.sql").read_text())
        for i in range(2):
            res = psql((SSO_DIR / "sql" / "blast.sql").read_text())
            self.assertIn("Done: the blast tables are ready", res.stdout)
            if i == 1:
                self.assertIn("Role ppi_blast exists; keeping its password.", res.stderr)
        psql("alter role ppi_blast password :'pw';\n", {"pw": S.app_db_password})
        role = rows("select rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolinherit, rolreplication, rolconnlimit "
                    "from pg_roles where rolname = 'ppi_blast'")
        self.assertEqual(role, [{"rolsuper": False, "rolcreatedb": False, "rolcreaterole": False, "rolbypassrls": False,
                                 "rolinherit": False, "rolreplication": False, "rolconnlimit": 3}])
        self.assertEqual(rows("select roleid::regrole::text from pg_auth_members where member = 'ppi_blast'::regrole"), [])
        self.assertEqual(rows("select table_name from information_schema.tables where table_schema = 'blast' order by 1"),
                         [{"table_name": t} for t in ("blasts", "daily_usage", "member_list_opens", "recipients", "stop_list")])

    # ------------------------------------------- first deploy, no app ID --
    def test_07_before_the_app_id_is_set_the_api_is_not_ready(self) -> None:
        """The first Release run deploys before the admin sets BLAST_APP_ID:
        the page loads and says so, the API answers not_ready."""
        start_app(BLAST_APP_ID=None)  # type: ignore[arg-type]
        self.assertIn('"signIn":false', logs(WEB))
        status, _, body = web("/")
        self.assertEqual(status, 200)
        self.assertIn(b'<script type="module" src="/app.js">', body)
        for path, method in (("/api/me", "GET"), ("/api/blasts", "GET"), ("/api/blasts", "POST"), ("/api/members", "POST"),
                             ("/api/test", "POST")):
            status, _, answer = api(None, path, method=method)
            self.assertEqual((status, answer), (503, {"error": "not_ready"}), path)
        status, _, body = web("/config.json")
        self.assertIsNone(json.loads(body)["appId"])

    def test_08_app_starts_with_sign_in(self) -> None:
        start_app()
        self.assertIn('"signIn":true', logs(WEB))

    # ------------------------------------------------------ access rules --
    def test_10_board_and_it_may_use_the_app(self) -> None:
        for role in ALLOWED:
            jwt = member_token(f"fake-{role}")
            self.assertIn("app:blast", claims(jwt)["scope"].split(), role)
            status, _, body = api(jwt)
            self.assertEqual(status, 200, role)
            self.assertEqual(sorted(body), ["hasEmail", "name", "quota", "stopCount"], role)  # type: ignore[arg-type]
            self.assertEqual((body["name"], body["hasEmail"], body["stopCount"]), (f"Fake {role.title()}", True, 0))  # type: ignore[index]
            self.assertEqual(body["quota"]["limit"], DAILY_LIMIT)  # type: ignore[index]
            self.assertEqual(body["quota"]["used"], 0)  # type: ignore[index]
        status, body = call("fake-board-tanpa-email", "/api/me")
        self.assertEqual((status, body["hasEmail"]), (200, False))  # type: ignore[index]
        status, body = call("fake-board", "/api/blasts")
        self.assertEqual((status, body), (200, {"blasts": []}))

    def test_11_other_roles_are_refused_on_the_server(self) -> None:
        """Students, alumni and alumni network members: no app:blast in their
        token, 403 on every route; nothing is stored."""
        for role in REFUSED:
            jwt = member_token(f"fake-{role}")
            self.assertNotIn("app:blast", claims(jwt).get("scope", "").split(), role)
            for path, method, payload in (("/api/me", "GET", None), ("/api/blasts", "GET", None),
                                          ("/api/blasts", "POST", {**email_body("Fake"), "recipients": ["fake-a@example.test"]}),
                                          ("/api/test", "POST", email_body("Fake")), ("/api/stop", "GET", None),
                                          ("/api/stop", "POST", {"action": "add", "address": "fake-a@example.test"}),
                                          ("/api/members", "POST", None),
                                          ("/api/preview", "POST", email_body("Fake"))):
                status, _, body = api(jwt, path, payload, method=method)
                self.assertEqual((status, body), (403, {"error": "forbidden"}), f"{role} {method} {path}")
        self.assertEqual(rows("select count(*)::int as n from blast.blasts"), [{"n": 0}])
        self.assertEqual(rows("select count(*)::int as n from blast.stop_list"), [{"n": 0}])
        self.assertEqual(rows("select count(*)::int as n from blast.member_list_opens"), [{"n": 0}])
        self.assertEqual(mail(), [])

    def test_12_tokens_for_other_apps_and_no_token_are_refused(self) -> None:
        other = member_token("fake-board", client_id=S.other_spa_id)
        self.assertIn("app:blast", claims(other)["scope"].split())
        self.assertEqual(api(other)[0], 401)
        self.assertEqual(api(S.mgmt_token)[0], 401)
        self.assertEqual(api("not.a.token")[0], 401)
        status, headers, body = api(None)
        self.assertEqual((status, body), (401, {"error": "unauthorized"}))
        self.assertEqual(headers.get("www-authenticate"), "Bearer")
        self.assertEqual(api(None, "/api/blasts", {**email_body("Fake"), "recipients": []}, method="POST")[0], 401)
        self.assertEqual(api(None, "/api/test", email_body("Fake"), method="POST")[0], 401)
        self.assertEqual(api(None, "/api/stop", {"action": "check", "address": "fake-a@example.test"}, method="POST")[0], 401)
        self.assertEqual(api(None, "/api/blasts/1/batch", method="POST")[0], 401)
        self.assertEqual(api(None, "/api/members", method="POST")[0], 401)
        self.assertEqual(api(other, "/api/members", method="POST")[0], 401)
        self.assertEqual(api(None, headers={"Cookie": "token=fake"})[0], 401, "cookies are never read")

    def test_13_another_site_cannot_write(self) -> None:
        for path, method, payload in (("/api/blasts", "POST", {**email_body("Fake"), "recipients": []}),
                                      ("/api/blasts/1", "PUT", {**email_body("Fake"), "recipients": [], "version": 1}),
                                      ("/api/blasts/1", "DELETE", {"version": 1}),
                                      ("/api/blasts/1/batch", "POST", None),
                                      ("/api/members", "POST", None),
                                      ("/api/test", "POST", email_body("Fake")),
                                      ("/api/stop", "POST", {"action": "add", "address": "fake-a@example.test"})):
            status, _, body = api("fake-board", path, payload, method=method, headers={"Origin": "http://evil.test"})
            self.assertEqual((status, body), (403, {"error": "wrong_origin"}), path)
        self.assertEqual(rows("select count(*)::int as n from blast.blasts"), [{"n": 0}])
        self.assertEqual(mail(), [])

    # ---------------------------------------------------------- drafts --
    def test_20_drafts_save_with_a_version(self) -> None:
        recipients = ["fake-b@example.test", "fake-a@example.test"]
        status, body = call("fake-board", "/api/blasts", {**email_body("Fake draf"), "recipients": recipients}, method="POST")
        self.assertEqual(status, 201, body)
        self.assertEqual(sorted(body), ["id", "stopped", "version"])  # type: ignore[arg-type]
        self.assertEqual((body["version"], body["stopped"]), (1, 0))  # type: ignore[index]
        blast_id = body["id"]  # type: ignore[index]
        got = get_blast(blast_id)
        self.assertEqual(sorted(got), sorted(SUMMARY_KEYS + ["content", "recipients", "stopped"]))
        self.assertEqual((got["status"], got["version"], got["subject"], got["template"], got["senderName"], got["startedAt"]),
                         ("draft", 1, "Fake draf", "announcement", None, None))
        self.assertEqual(got["recipients"], [{"address": "fake-a@example.test", "name": None},
                                             {"address": "fake-b@example.test", "name": None}],
                         "sorted by address")
        self.assertEqual(got["content"], CONTENT)
        self.assertEqual(got["counts"], counts(total=2, waiting=2))

        # The "it" role edits the same draft; the server tidies the subject
        # and the blocks (web/blocks.js).
        changed = {"subject": "  Fake   draf  baru ", "template": "plain", "version": 1,
                   "recipients": [{"address": "fake-c@example.test", "name": "Fake Cici"}],
                   "content": [{"type": "p", "content": [{"text": "Satu "}, {"text": "dua"}, {"text": ""}]}, {"type": "p", "content": []}]}
        status, body = call("fake-it", f"/api/blasts/{blast_id}", changed, method="PUT")
        self.assertEqual((status, body), (200, {"id": blast_id, "version": 2, "stopped": 0}))
        got = get_blast(blast_id)
        self.assertEqual((got["subject"], got["template"], got["recipients"], got["version"]),
                         ("Fake draf baru", "plain", [{"address": "fake-c@example.test", "name": "Fake Cici"}], 2))
        self.assertEqual(got["content"], [{"type": "p", "content": [{"text": "Satu dua"}]}])

        # Two tabs: the older version is refused (changed), nothing is lost.
        status, body = call("fake-board", f"/api/blasts/{blast_id}", {**changed, "subject": "Fake basi"}, method="PUT")
        self.assertEqual((status, body), (409, {"error": "changed"}))
        status, body = call("fake-board", f"/api/blasts/{blast_id}", {"version": 1}, method="DELETE")
        self.assertEqual((status, body), (409, {"error": "changed"}))
        self.assertEqual(get_blast(blast_id)["subject"], "Fake draf baru")

        listed = call("fake-board", "/api/blasts")[1]["blasts"]  # type: ignore[index]
        self.assertEqual([(b["id"], b["status"]) for b in listed], [(blast_id, "draft")])
        self.assertEqual(sorted(listed[0]), SUMMARY_KEYS)
        self.assertNotIn("recipients", listed[0])

        stored = rows("select b.created_by, b.updated_by, r.address, r.name, r.status, encode(r.fp, 'hex') as fp"
                      " from blast.blasts b join blast.recipients r on r.blast_id = b.id where b.id = :'b'", {"b": str(blast_id)})
        self.assertEqual(stored, [{"created_by": S.users["fake-board"], "updated_by": S.users["fake-it"],
                                   "address": "fake-c@example.test", "name": "Fake Cici", "status": "waiting", "fp": fp("fake-c@example.test")}])

        status, body = call("fake-it", f"/api/blasts/{blast_id}", {"version": 2}, method="DELETE")
        self.assertEqual((status, body), (200, {"deleted": True}))
        self.assertEqual(call("fake-board", f"/api/blasts/{blast_id}"), (404, {"error": "not_found"}))
        self.assertEqual(rows("select count(*)::int as n from blast.recipients where blast_id = :'b'", {"b": str(blast_id)}), [{"n": 0}])

    def test_21_refused_input(self) -> None:
        good = {**email_body("Fake uji"), "recipients": ["fake-a@example.test"]}
        for recipients in ("fake-a@example.test", ["Fake-A@example.test"], [" fake-a@example.test"],
                           ["fake-a@example.test", "fake-a@example.test"], ["bukan-alamat"], ["fake@localhost"], [1],
                           [f"fake-{n}@example.test" for n in range(2001)]):
            status, body = call("fake-board", "/api/blasts", {**good, "recipients": recipients}, method="POST")
            self.assertEqual((status, body), (400, {"error": "bad_recipients"}), str(recipients)[:60])
        # Names (privacy notice v1.13): clean text of at most 128 characters.
        for name in ("", "x" * 129, " Fake", "Fake\nBaris", "Fake\u202eabir", "Fake\u0000", 5, ["Fake"], {"a": 1}):
            status, body = call("fake-board", "/api/blasts", {**good, "recipients": [{"address": "fake-a@example.test", "name": name}]},
                                method="POST")
            self.assertEqual((status, body), (400, {"error": "bad_recipients", "reason": "name"}), repr(name)[:40])
        for domain in ("example.com", "example.org", "example.net", "mail.example.com"):
            status, body = call("fake-board", "/api/blasts", {**good, "recipients": [f"budi@{domain}"]}, method="POST")
            self.assertEqual((status, body), (400, {"error": "bad_recipients", "reason": "example"}), domain)
        for change, reason in (({"subject": ""}, "subject"), ({"subject": "x" * 151}, "subject"), ({"subject": "a\u0007b"}, "subject"),
                               ({"subject": None}, "subject"), ({"template": "fancy"}, "template"), ({"content": "teks"}, "blocks"),
                               ({"content": [{"type": "script", "content": []}]}, "block"),
                               ({"content": [{"type": "p", "content": [], "style": "x"}]}, "block"),
                               ({"content": [{"type": "p", "content": [{"text": "x", "u": True}]}]}, "inline"),
                               ({"content": [{"type": "p", "content": [{"text": "x\u0000"}]}]}, "control"),
                               ({"content": [{"type": "p", "content": [{"text": "x", "href": "javascript:alert(1)"}]}]}, "link"),
                               ({"content": [{"type": "p", "content": [{"text": "x", "href": "https://u:p@example.test/"}]}]}, "link"),
                               ({"content": [{"type": "p", "content": [{"text": "x" * 20_001}]}]}, "too_long")):
            status, body = call("fake-board", "/api/blasts", {**good, **change}, method="POST")
            self.assertEqual((status, body), (400, {"error": "bad_content", "reason": reason}), change)
        status, body = call("fake-board", "/api/blasts", [good], method="POST")
        self.assertEqual((status, body), (400, {"error": "bad_request"}))
        saved = draft("Fake uji", ["fake-a@example.test"])
        for version in (None, "1", 0, 1.5, 10**10):
            status, body = call("fake-board", f"/api/blasts/{saved['id']}", {**good, "version": version}, method="PUT")
            self.assertEqual((status, body), (400, {"error": "bad_request", "reason": "version"}), version)
        status, _, _ = api("fake-board", "/api/blasts", method="POST", raw=b"{}", headers={"Content-Type": "text/plain"})
        self.assertEqual(status, 415)
        status, _, body = api("fake-board", "/api/blasts", method="POST", raw=b"{not json", headers={"Content-Type": "application/json"})
        self.assertEqual((status, body), (400, {"error": "bad_request"}))
        big = json.dumps({**email_body("Fake"), "filler": "x" * 170_000}).encode()
        status, headers, body = api("fake-board", "/api/test", method="POST", raw=big, headers={"Content-Type": "application/json"})
        self.assertEqual((status, body), (413, {"error": "too_large"}))
        self.assertEqual(headers.get("connection"), "close")
        huge = json.dumps({**good, "filler": "x" * 2_100_000}).encode()
        status, _, body = api("fake-board", "/api/blasts", method="POST", raw=huge, headers={"Content-Type": "application/json"})
        self.assertEqual((status, body), (413, {"error": "too_large"}))
        for path in ("/api/blasts/abc", "/api/blasts/0", "/api/blasts/01", "/api/blasts/99999999"):
            self.assertEqual(call("fake-board", path), (404, {"error": "not_found"}), path)
        status, body = call("fake-board", "/api/blasts/99999999", {**good, "version": 1}, method="PUT")
        self.assertEqual((status, body), (409, {"error": "wrong_state"}))
        for path, method, allow in (("/api/test", "GET", "POST"), ("/api/preview", "PUT", "POST"), ("/api/members", "GET", "POST"),
                                    ("/api/me", "DELETE", "GET, HEAD"),
                                    ("/api/blasts", "DELETE", "GET, HEAD, POST"), ("/api/stop", "PUT", "GET, HEAD, POST"),
                                    (f"/api/blasts/{saved['id']}/batch", "GET", "POST"),
                                    (f"/api/blasts/{saved['id']}", "POST", "GET, HEAD, PUT, DELETE")):
            status, headers, body = api("fake-board", path, method=method)
            self.assertEqual((status, body), (405, {"error": "method_not_allowed"}), path)
            self.assertEqual(headers.get("allow"), allow, path)
        for path in ("/api/nothing", "/api", f"/api/blasts/{saved['id']}/send", "/api/blasts/1/2/batch"):
            self.assertEqual(call("fake-board", path), (404, {"error": "not_found"}), path)
        self.assertEqual(rows("select count(*)::int as n from blast.blasts"), [{"n": 1}])
        status, body = call("fake-board", f"/api/blasts/{saved['id']}", {"version": saved["version"]}, method="DELETE")
        self.assertEqual((status, body), (200, {"deleted": True}))

    def test_22_preview_is_built_on_the_server(self) -> None:
        """The preview is the server's HTML (built from the blocks, so no HTML
        from the browser reaches an email), for 5 minutes, in a sandboxed
        frame with no script."""
        hostile = [{"type": "p", "content": [{"text": '<script>alert(1)</script> "><img src=x onerror=alert(1)>'}]}] + CONTENT
        status, body = call("fake-board", "/api/preview", email_body("Fake <b>pratinjau</b>", hostile), method="POST")
        self.assertEqual(status, 200, body)
        self.assertEqual(sorted(body), ["text", "url"])  # type: ignore[arg-type]
        self.assertRegex(body["url"], r"^/preview/[A-Za-z0-9_-]{22}$")  # type: ignore[index]
        text = body["text"]  # type: ignore[index]
        # Headings are upper case in the plain-text part (server/email.js).
        for part in ("FAKE JUDUL", "Satu", FOOTER_WHY, FOOTER_STOP, FOOTER_PRIVACY):
            self.assertIn(part, text)
        status, headers, html = web(body["url"])  # type: ignore[index]
        self.assertEqual(status, 200)
        self.assertEqual(headers["content-type"], "text/html; charset=utf-8")
        self.assertEqual(headers["content-security-policy"], PREVIEW_CSP)
        self.assertEqual(headers["x-frame-options"], "SAMEORIGIN")
        self.assertEqual(headers["cache-control"], "no-store")
        page = html.decode()
        self.assertIn(EMAIL_LOGO, page)
        self.assertIn(PRIVACY_URL, page)
        self.assertIn("&lt;script&gt;", page)
        self.assertNotIn("<script", page)
        self.assertNotIn("<img src=x", page)
        self.assertNotIn("<b>pratinjau</b>", page)
        status, body2 = call("fake-board", "/api/preview", {**email_body("Fake"), "dark": True}, method="POST")
        self.assertEqual(status, 200)
        self.assertNotEqual(body2["url"], body["url"])  # type: ignore[index]
        status, body3 = call("fake-board", "/api/preview", email_body("Fake kosong", []), method="POST")
        self.assertEqual(status, 200, "an empty draft can be previewed")
        # {nama} in the preview: the first recipient, "Sahabat PPI" without a
        # name, and as written when the page asks for nobody.
        greeting = [{"type": "p", "content": [{"text": "Halo {nama}, apa kabar?"}]}]
        for change, text, html in (({"name": "Budi <b>Fake</b>"}, "Halo Budi <b>Fake</b>, apa", "Halo Budi &lt;b&gt;Fake&lt;/b&gt;, apa"),
                                   ({"name": None}, "Halo Sahabat PPI, apa", "Halo Sahabat PPI, apa"),
                                   ({}, "Halo {nama}, apa", "Halo {nama}, apa")):
            status, named = call("fake-board", "/api/preview", {**email_body("Fake", greeting), **change}, method="POST")
            self.assertEqual(status, 200, named)
            self.assertIn(text, named["text"])  # type: ignore[index]
            self.assertIn(html, web(named["url"])[2].decode())  # type: ignore[index]
        status, named = call("fake-board", "/api/preview", {**email_body("Fake", greeting), "name": "x" * 129}, method="POST")
        self.assertEqual((status, named), (400, {"error": "bad_recipients", "reason": "name"}))
        for path in ("/preview/" + "A" * 22, "/preview/" + "a" * 41, "/preview/", "/preview/x/y"):
            status, _, answer = web(path)
            self.assertEqual((status, answer), (404, b"Not found\n"), path)
        status, body = call("fake-board", "/api/preview", email_body("Fake", [{"type": "p"}]), method="POST")
        self.assertEqual((status, body), (400, {"error": "bad_content", "reason": "inline"}))

        # The logo in the emails: the approved PNG, which webmail loads from
        # another site.
        status, headers, png = web("/email/ppi-logo.png")
        self.assertEqual(status, 200)
        self.assertEqual(png, (ASSETS_DIR / "brand" / "ppi-logo-main-email.png").read_bytes())
        self.assertEqual((headers["content-type"], headers["cache-control"]), ("image/png", "public, max-age=86400"))
        self.assertEqual(headers["content-security-policy"], EMAIL_LOGO_CSP)
        self.assertEqual(headers["cross-origin-resource-policy"], "cross-origin")

    # ------------------------------------------------------- stop list --
    def test_25_the_stop_list_keeps_fingerprints_only(self) -> None:
        """BERHENTI by reply: the board adds the address; only its keyed
        fingerprint (HMAC-SHA256 with stopKey) is stored, never the address."""
        self.assertEqual(call("fake-board", "/api/stop"), (200, {"count": 0}))
        stop = lambda action, address, user="fake-board": call(user, "/api/stop", {"action": action, "address": address}, method="POST")  # noqa: E731
        self.assertEqual(stop("add", "  Fake-Berhenti@Example.TEST "), (200, {"listed": True, "changed": True, "count": 1}))
        self.assertEqual(stop("add", "fake-berhenti@example.test", "fake-it"), (200, {"listed": True, "changed": False, "count": 1}))
        self.assertEqual(stop("check", "FAKE-BERHENTI@example.test"), (200, {"listed": True}))
        self.assertEqual(stop("check", "fake-lain@example.test"), (200, {"listed": False}))
        self.assertEqual(stop("add", "fake-sementara@example.test"), (200, {"listed": True, "changed": True, "count": 2}))
        self.assertEqual(stop("remove", "fake-sementara@example.test"), (200, {"listed": False, "changed": True, "count": 1}))
        self.assertEqual(stop("remove", "fake-lain@example.test"), (200, {"listed": False, "changed": False, "count": 1}))
        for address in ("bukan alamat", "", None, "a@b", "x" * 300 + "@example.test"):
            self.assertEqual(stop("add", address), (400, {"error": "bad_address"}), address)
        for action in ("list", None, "ADD"):
            self.assertEqual(stop(action, "fake-a@example.test"), (400, {"error": "bad_request"}), action)
        self.assertEqual(call("fake-board", "/api/me")[1]["stopCount"], 1)  # type: ignore[index]

        columns = rows("select column_name from information_schema.columns where table_schema = 'blast' and table_name = 'stop_list'"
                       " order by 1")
        self.assertEqual([c["column_name"] for c in columns], ["added_at", "added_by", "fp"])
        stored = rows("select encode(fp, 'hex') as fp, added_by from blast.stop_list")
        self.assertEqual(stored, [{"fp": fp("fake-berhenti@example.test"), "added_by": S.users["fake-board"]}])
        self.assertNotEqual(stored[0]["fp"], hashlib.sha256(b"fake-berhenti@example.test").hexdigest(), "keyed, not a plain hash")
        dump = psql("select row_to_json(s)::text from blast.stop_list s;\n").stdout
        self.assertNotIn("example", dump)
        self.assertNotIn("berhenti", dump.lower())

    # ---------------------------------------- member list (notice v1.13) --
    def test_26_the_member_list_shows_active_members_only(self) -> None:
        """"Pilih dari Anggota Aktif": verified by IT, status active, with a
        role, not suspended, not on the stop list; only name, sign-in email
        and student or alumni. Every opening is written to the database with
        the account ID and the time, nothing about the people shown."""
        month = "now() - interval '1 month'"
        people = [
            # user, name, role, verified_at, status
            ("fake-m-html", 'Budi <b>Fake</b> "Bob", Jr', "student", month, "active"),
            ("fake-m-alumni", "Siti Fake", "alumni", month, "active"),
            ("fake-m-pengurus", "Wati Fake", "board", month, "active"),
            ("fake-m-tanpa-nama", None, "student", month, "active"),
            ("fake-m-menunggu", "Menunggu Fake", None, None, "active"),
            ("fake-m-belum-terverifikasi", "Belum Fake", "student", None, "active"),
            ("fake-m-tanpa-peran", "Tanpa Peran Fake", None, month, "active"),
            ("fake-m-selesai", "Selesai Fake", "student", month, "ended"),
            ("fake-m-jaringan", "Jaringan Fake", "alumni-network", month, "alumni_network"),
            ("fake-m-dihapus", "Dihapus Fake", "student", month, "deleting"),
            ("fake-m-ditangguhkan", "Ditangguhkan Fake", "student", month, "active"),
            ("fake-berhenti", "Berhenti Fake", "alumni", month, "active"),
        ]
        for user, name, role, verified, member_status in people:
            profile = {"username": user.replace("-", "_") + secrets.token_hex(2), "primaryEmail": f"{user}@example.test"}
            created = mgmt("POST", "/users", {**profile, "name": name} if name else profile)
            S.users[user] = created["id"]  # type: ignore[index]
            if role:
                mgmt("POST", f"/users/{S.users[user]}/roles", {"roleIds": [S.roles[role]]})
            psql(f"insert into ppi.members (user_id, source, verified_at, status) values (:'u', 'self_signup', {verified or 'null'}, :'s');\n",
                 {"u": S.users[user], "s": member_status})
        psql("update public.users set is_suspended = true where id = :'u';\n", {"u": S.users["fake-m-ditangguhkan"]})
        # The other made-up accounts have a role but no row in ppi.members.

        status, body = call("fake-board", "/api/members", method="POST")
        self.assertEqual(status, 200, body)
        self.assertEqual(body, {"members": [
            {"address": "fake-m-html@example.test", "name": 'Budi <b>Fake</b> "Bob", Jr', "kind": "student"},
            {"address": "fake-m-alumni@example.test", "name": "Siti Fake", "kind": "alumni"},
            {"address": "fake-m-pengurus@example.test", "name": "Wati Fake", "kind": None},
            {"address": "fake-m-tanpa-nama@example.test", "name": None, "kind": "student"},
        ]}, "nobody else and nothing else, by name")
        S.listed = body["members"]  # type: ignore[index]
        self.assertEqual(call("fake-it", "/api/members", method="POST"), (200, body))

        opens = rows("select * from blast.member_list_opens order by id")
        self.assertEqual([sorted(o) for o in opens], [["account_id", "id", "opened_at"]] * 2)
        self.assertEqual([o["account_id"] for o in opens], [S.users["fake-board"], S.users["fake-it"]])
        self.assertIn('"event":"member_list","members":4', logs(WEB))

    def test_27_a_former_board_member_gets_no_list(self) -> None:
        """A token lasts up to 1 hour: the database checks the role again, so
        an account that just lost it gets nothing. An account that is deleted
        leaves only the time in the log."""
        created = mgmt("POST", "/users", {"username": "fake_mantan" + secrets.token_hex(2), "name": "Fake Mantan"})
        S.users["fake-mantan"] = created["id"]  # type: ignore[index]
        mgmt("POST", f"/users/{S.users['fake-mantan']}/roles", {"roleIds": [S.roles["board"]]})
        jwt = member_token("fake-mantan")
        self.assertEqual(api(jwt, "/api/members", method="POST")[0], 200)
        mgmt("DELETE", f"/users/{S.users['fake-mantan']}/roles/{S.roles['board']}")
        status, _, body = api(jwt, "/api/members", method="POST")
        self.assertEqual((status, body), (403, {"error": "forbidden"}))
        self.assertEqual(rows("select count(*)::int as n from blast.member_list_opens"), [{"n": 3}], "a refused try shows nothing")
        mgmt("DELETE", f"/users/{S.users['fake-mantan']}")
        self.assertEqual(rows("select account_id from blast.member_list_opens order by id desc limit 1"), [{"account_id": None}])

    # ------------------------------------------------------ test email --
    def test_30_the_test_email_goes_to_the_own_sign_in_email_only(self) -> None:
        reset_quota()
        clear_mail()
        status, body = call("fake-board", "/api/test", email_body("Fake pengumuman"), method="POST")
        self.assertEqual((status, body), (200, {"sent": True, "to": "fake-board@example.test", "quotaLeft": DAILY_LIMIT - 1}))
        messages = mail()
        self.assertEqual(len(messages), 1)
        self.assertEqual((messages[0]["from"], messages[0]["to"]), (FROM_ADDRESS, ["fake-board@example.test"]))
        msg = parse(messages[0])
        self.assertEqual(msg.get_all("To"), ["fake-board@example.test"], "exactly one To")
        self.assertIsNone(msg["Cc"])
        self.assertIsNone(msg["Bcc"])
        self.assertEqual(str(msg["Subject"]), "[TES] Fake pengumuman")
        self.assertEqual(str(msg["From"]), FROM)
        self.assertEqual(str(msg["Reply-To"]), REPLY_TO)
        self.assertEqual(str(msg["List-Unsubscribe"]), LIST_UNSUBSCRIBE)
        self.assertEqual(list(msg.iter_attachments()), [], "no attachments")
        text = msg.get_body(("plain",)).get_content()  # type: ignore[union-attr]
        for part in ("FAKE JUDUL", FOOTER_WHY, FOOTER_STOP, FOOTER_PRIVACY):
            self.assertIn(part, text)
        html = msg.get_body(("html",)).get_content()  # type: ignore[union-attr]
        self.assertIn(EMAIL_LOGO, html)
        self.assertIn(PRIVACY_URL, html)
        self.assertNotIn("<script", html)
        self.assertEqual(rows("select used from blast.daily_usage"), [{"used": 1}], "the test email counts against today's limit")

        # {nama} in the test email: the sender's own name.
        clear_mail()
        status, body = call("fake-it", "/api/test", email_body("Fake", [{"type": "p", "content": [{"text": "Halo {nama}."}]}]), method="POST")
        self.assertEqual(status, 200, body)
        self.assertIn("Halo Fake It.", parse(mail()[0]).get_body(("plain",)).get_content())  # type: ignore[union-attr]
        reset_quota()
        psql("insert into blast.daily_usage (day, used) values (blast.dublin_day(now()), 1);\n")

        for content in ([], [{"type": "p", "content": [{"text": "   "}]}]):
            status, body = call("fake-board", "/api/test", email_body("Fake", content), method="POST")
            self.assertEqual((status, body), (400, {"error": "bad_content", "reason": "empty"}))
        status, body = call("fake-board-tanpa-email", "/api/test", email_body("Fake"), method="POST")
        self.assertEqual((status, body), (409, {"error": "no_email"}))
        self.assertEqual(len(mail()), 1)
        self.assertEqual(used_today(), 1)
        self.assertEqual(call("fake-board", "/api/me")[1]["quota"]["used"], 1)  # type: ignore[index]

    # ----------------------------------------------------------- sending --
    def test_31_sending_starts_only_with_the_right_count(self) -> None:
        saved = draft("Fake konfirmasi", ["fake-k1@example.test", "fake-k2@example.test", "fake-berhenti@example.test"])
        self.assertEqual(saved["stopped"], 1, "one address is on the stop list")
        blast_id, version = saved["id"], saved["version"]
        self.assertEqual(get_blast(blast_id)["stopped"], 1)
        self.assertEqual(batch(blast_id), (409, {"error": "wrong_state"}), "a draft sends nothing")
        for agree in (False, None, "ya"):
            self.assertEqual(confirm(blast_id, version, 2, agree), (400, {"error": "bad_request", "reason": "agree"}), agree)
        for count in (3, 1, 0, "2", 2.5, None, 2001):
            self.assertEqual(confirm(blast_id, version, count), (409, {"error": "count_mismatch"}), count)
        self.assertEqual(confirm(blast_id, version + 1, 2), (409, {"error": "changed"}))
        self.assertEqual(get_blast(blast_id)["status"], "draft")
        status, body = confirm(blast_id, version, 2)
        self.assertEqual(status, 200, body)
        self.assertEqual(body, {"counts": {**counts(total=3, waiting=2, stopped=1), "finished": False}})
        self.assertEqual(confirm(blast_id, version, 2), (409, {"error": "wrong_state"}))
        self.assertEqual(call("fake-board", f"/api/blasts/{blast_id}", {**email_body("Fake"), "recipients": [], "version": version},
                              method="PUT"), (409, {"error": "wrong_state"}))
        self.assertEqual(call("fake-board", f"/api/blasts/{blast_id}", {"version": version}, method="DELETE"),
                         (409, {"error": "wrong_state"}))
        got = get_blast(blast_id)
        self.assertEqual((got["status"], got["senderName"], got["finishedAt"], got["problems"]), ("confirmed", "Fake Board", None, []))
        self.assertIsNotNone(got["startedAt"])
        self.assertNotIn("recipients", got, "a confirmed blast lists only its problems")
        self.assertEqual(statuses(blast_id)["fake-berhenti@example.test"], ["stopped", None])
        S.blasts["confirm"] = blast_id

    def test_32_batches_send_one_email_per_person_once(self) -> None:
        reset_quota()
        clear_mail()
        people = [f"fake-{n:02d}@example.test" for n in range(1, 24)]
        blast_id = sending("Fake kiriman", people + ["fake-berhenti@example.test"])
        S.blasts["batch"] = blast_id
        results = [ok_batch(blast_id) for _ in range(3)]
        self.assertEqual([r["sent"] for r in results], [10, 10, 3], "10 per batch")
        self.assertEqual([r["reason"] for r in results], ["ok", "ok", "ok"])
        self.assertEqual([r["quotaLeft"] for r in results], [190, 180, 177])
        self.assertEqual(results[-1]["counts"], {**counts(total=24, sent=23, stopped=1), "finished": True})
        self.assertEqual(batch(blast_id), (409, {"error": "wrong_state"}), "a finished blast sends nothing more")
        self.assertEqual(call("fake-board", f"/api/blasts/{blast_id}/retry", method="POST"), (409, {"error": "wrong_state"}))

        messages = mail()
        self.assertEqual(len(messages), 23)
        self.assertEqual(to_counts(messages), {p: 1 for p in people}, "one email per person, never the stopped address")
        for m in messages:
            msg = parse(m)
            self.assertEqual(len(m["to"]), 1)
            self.assertEqual(msg.get_all("To"), m["to"], "the To header is the one recipient")
            self.assertIsNone(msg["Cc"])
            self.assertIsNone(msg["Bcc"])
            self.assertEqual(str(msg["Subject"]), "Fake kiriman")
            self.assertEqual(str(msg["List-Unsubscribe"]), LIST_UNSUBSCRIBE)
            self.assertIn(FOOTER_STOP, msg.get_body(("plain",)).get_content())  # type: ignore[union-attr]
        self.assertEqual(used_today(), 23)
        got = get_blast(blast_id)
        self.assertIsNotNone(got["finishedAt"])
        self.assertIsNotNone(got["lastSentAt"])
        self.assertEqual(set(map(tuple, statuses(blast_id).values())), {("sent", None), ("stopped", None)})
        self.assertEqual(rows("select count(*)::int as n from blast.recipients where blast_id = :'b' and status = 'sent'",
                              {"b": str(blast_id)}), [{"n": 23}])

    def test_33_a_refused_address_fails_and_can_be_tried_again(self) -> None:
        reset_quota()
        clear_mail()
        blast_id = sending("Fake ditolak", ["fake-ok-b@example.test", "fake-ok-c@example.test", "refuse550-a@example.test"])
        S.blasts["refuse550"] = blast_id
        first = ok_batch(blast_id)
        self.assertEqual((first["sent"], first["reason"]), (2, "ok"))
        self.assertEqual(first["counts"], {**counts(total=3, sent=2, failed=1), "finished": False})
        self.assertEqual(get_blast(blast_id)["problems"], [{"address": "refuse550-a@example.test", "status": "failed", "error": "smtp-550"}])
        again = ok_batch(blast_id)
        self.assertEqual((again["sent"], again["reason"]), (0, "done"), "failed people are not tried again by themselves")
        status, body = call("fake-board", f"/api/blasts/{blast_id}/retry", method="POST")
        self.assertEqual((status, body), (200, {"counts": {**counts(total=3, sent=2, waiting=1), "finished": False}}))
        retried = ok_batch(blast_id)
        self.assertEqual((retried["sent"], retried["counts"]["failed"]), (0, 1))
        self.assertEqual(to_counts(mail()), {"fake-ok-b@example.test": 1, "fake-ok-c@example.test": 1})
        self.assertEqual(used_today(), 4, "a refused email still counts (Brevo saw it)")
        self.assertEqual(call("fake-board", f"/api/blasts/{blast_id}/skip", {"status": "sent"}, method="POST"),
                         (400, {"error": "bad_request"}))
        status, body = call("fake-board", f"/api/blasts/{blast_id}/skip", {"status": "failed"}, method="POST")
        self.assertEqual((status, body), (200, {"counts": {**counts(total=3, sent=2, skipped=1), "finished": True}}))
        self.assertEqual(statuses(blast_id)["refuse550-a@example.test"], ["skipped", "smtp-550"])

    def test_34_a_421_stops_the_batch_and_the_rest_waits(self) -> None:
        reset_quota()
        clear_mail()
        people = ["fake-a@example.test", "refuse421-x@example.test", "zz-fake-1@example.test", "zz-fake-2@example.test"]
        blast_id = sending("Fake 421", people)
        S.blasts["refuse421"] = blast_id
        first = ok_batch(blast_id)
        self.assertEqual(first["sent"], 1)
        self.assertEqual(first["counts"], {**counts(total=4, sent=1, failed=1, waiting=2), "finished": False})
        self.assertEqual(first["quotaLeft"], DAILY_LIMIT - 2, "the 2 released people give today's limit back")
        self.assertEqual(used_today(), 2)
        self.assertEqual(statuses(blast_id)["refuse421-x@example.test"], ["failed", "smtp-421"])
        second = ok_batch(blast_id)
        self.assertEqual(second["sent"], 2)
        self.assertEqual(second["counts"], {**counts(total=4, sent=3, failed=1), "finished": False})
        self.assertEqual(to_counts(mail()), {"fake-a@example.test": 1, "zz-fake-1@example.test": 1, "zz-fake-2@example.test": 1})
        self.assertEqual(used_today(), 4)

    def test_35_no_answer_is_uncertain_and_never_sent_again(self) -> None:
        reset_quota()
        clear_mail()
        blast_id = sending("Fake diam", ["fake-a@example.test", "silent-x@example.test", "zz-fake@example.test"])
        S.blasts["silent"] = blast_id
        answer: dict[str, object] = {}

        def first_batch() -> None:
            answer["started"] = time.time()
            answer["result"] = batch(blast_id)
            answer["took"] = time.time() - answer["started"]  # type: ignore[operator]

        worker = threading.Thread(target=first_batch)
        worker.start()
        time.sleep(3)
        self.assertEqual(batch(blast_id), (409, {"error": "busy"}), "one batch of a blast at a time")
        worker.join(120)
        self.assertFalse(worker.is_alive())
        status, first = answer["result"]  # type: ignore[misc]
        self.assertEqual(status, 200, first)
        self.assertGreaterEqual(answer["took"], 10, "waited for the SMTP server's answer")  # type: ignore[arg-type]
        self.assertEqual(first["sent"], 1)
        self.assertEqual(first["counts"], {**counts(total=3, sent=1, uncertain=1, waiting=1), "finished": False})
        self.assertEqual(statuses(blast_id)["silent-x@example.test"], ["uncertain", "timeout"])
        self.assertEqual(get_blast(blast_id)["problems"], [{"address": "silent-x@example.test", "status": "uncertain", "error": "timeout"}])
        self.assertEqual(ok_batch(blast_id)["sent"], 1)
        status, body = call("fake-board", f"/api/blasts/{blast_id}/retry", method="POST")
        self.assertEqual((status, body), (200, {"counts": {**counts(total=3, sent=2, uncertain=1), "finished": False}}),
                         "retry leaves uncertain people alone")
        last = ok_batch(blast_id)
        self.assertEqual((last["sent"], last["reason"]), (0, "done"))
        self.assertEqual(to_counts(mail()), {"fake-a@example.test": 1, "zz-fake@example.test": 1})
        status, body = call("fake-board", f"/api/blasts/{blast_id}/skip", {"status": "uncertain"}, method="POST")
        self.assertEqual((status, body), (200, {"counts": {**counts(total=3, sent=2, skipped=1), "finished": True}}))

    def test_37_the_daily_limit_of_200_is_kept_in_the_database(self) -> None:
        """200 blast emails a day for everyone together (Brevo allows 300;
        100 stay for sign-in codes), counted in SQL in the same transaction
        as the claim."""
        reset_quota()
        clear_mail()
        people = [f"fake-kuota-{n:02d}@example.test" for n in range(1, 11)]
        blast_id = sending("Fake kuota", people)
        psql("insert into blast.daily_usage (day, used) values (blast.dublin_day(now()), 200);\n")
        self.assertEqual(call("fake-board", "/api/me")[1]["quota"]["used"], 200)  # type: ignore[index]
        self.assertEqual(call("fake-board", "/api/test", email_body("Fake"), method="POST"), (429, {"error": "quota"}))
        full = ok_batch(blast_id)
        self.assertEqual((full["sent"], full["reason"], full["quotaLeft"]), (0, "quota", 0))
        res = psql("\\set VERBOSITY verbose\nselect blast.use_quota(:'u');\n", {"u": S.users["fake-board"]}, user="ppi_blast", check=False)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("BL005", res.stderr)
        res = psql("update blast.daily_usage set used = 201;\n", check=False)
        self.assertNotEqual(res.returncode, 0, "the table refuses more than 200")
        psql("update blast.daily_usage set used = 195;\n")
        part = ok_batch(blast_id)
        self.assertEqual((part["sent"], part["reason"], part["quotaLeft"]), (5, "ok", 0))
        self.assertEqual(used_today(), 200)
        self.assertEqual(ok_batch(blast_id)["reason"], "quota", "the rest waits for the next day")
        reset_quota()  # the next Dublin day
        rest = ok_batch(blast_id)
        self.assertEqual(rest["sent"], 5)
        self.assertEqual(rest["counts"], {**counts(total=10, sent=10), "finished": True})
        self.assertEqual(to_counts(mail()), {p: 1 for p in people})

    def test_38_a_batch_that_never_reported_becomes_uncertain(self) -> None:
        """A tab closed in the middle of a batch: after 5 minutes its people
        are uncertain ("no-report") at the next claim, never sent again."""
        reset_quota()
        clear_mail()
        people = ["fake-st-1@example.test", "fake-st-2@example.test", "fake-st-3@example.test"]
        blast_id = sending("Fake macet", people)
        S.blasts["stale"] = blast_id
        for address, minutes in (("fake-st-1@example.test", "6"), ("fake-st-2@example.test", "1")):
            psql("update blast.recipients set status = 'sending', claim = gen_random_uuid(), claimed_at = now() - make_interval(mins => :m),"
                 " claim_day = blast.dublin_day(now()) where blast_id = :'b' and address = :'a';\n",
                 {"b": str(blast_id), "a": address, "m": minutes})
        result = ok_batch(blast_id)
        self.assertEqual(result["sent"], 1)
        self.assertEqual(result["counts"], {**counts(total=3, sent=1, sending=1, uncertain=1), "finished": False})
        self.assertEqual(statuses(blast_id), {"fake-st-1@example.test": ["uncertain", "no-report"],
                                              "fake-st-2@example.test": ["sending", None],
                                              "fake-st-3@example.test": ["sent", None]})
        self.assertEqual(to_counts(mail()), {"fake-st-3@example.test": 1})

    def test_39_each_person_gets_their_own_name_also_after_a_stop(self) -> None:
        """{nama} in the body becomes the name of the person who gets the
        email, as plain text; "Sahabat PPI" without a name; the subject and
        links stay as written. The app stops between two batches: the names
        come from the database with the addresses, so nobody gets another
        person's name."""
        reset_quota()
        clear_mail()
        people = [{"address": f"fake-n{n:02d}@example.test", "name": f"Fake Orang {n:02d}"} for n in range(1, 9)]
        people += [{"address": p["address"], "name": p["name"]} for p in S.listed] + [
            {"address": "fake-berhenti@example.test", "name": "Berhenti Fake"},
            {"address": "zz-fake-koma@example.test", "name": "Santoso, Fake"},
            {"address": "zz-fake-irlandia@example.test", "name": "Siobhán Ní Fake"},
            {"address": "zz-fake-kurung@example.test", "name": "Fake {nama}"},
        ]
        content = [
            {"type": "p", "content": [{"text": "Halo {na"}, {"text": "ma}", "b": True}, {"text": ", datang ke {acara}?"}]},
            {"type": "p", "content": [{"text": "Daftar {nama}", "href": "https://example.test/daftar"}]},
        ]
        saved = draft("Fake untuk {nama}", people, content=content)
        self.assertEqual(saved["stopped"], 1)
        self.assertEqual(get_blast(saved["id"])["recipients"], sorted(people, key=lambda p: p["address"]))
        status, body = confirm(saved["id"], saved["version"], 15)
        self.assertEqual(status, 200, body)
        self.assertEqual(ok_batch(saved["id"])["sent"], 10)
        starts = logs(WEB).count(READY)
        docker("restart", "-t", "15", WEB)
        wait_for(WEB, READY, since=starts)
        rest = ok_batch(saved["id"])
        self.assertEqual((rest["sent"], rest["counts"]), (5, {**counts(total=16, sent=15, stopped=1), "finished": True}))

        messages = mail()
        names = {p["address"]: p["name"] or "Sahabat PPI" for p in people if p["address"] != "fake-berhenti@example.test"}
        self.assertEqual(to_counts(messages), {address: 1 for address in names})
        for m in messages:
            msg, name = parse(m), names[m["to"][0]]
            text = msg.get_body(("plain",)).get_content()  # type: ignore[union-attr]
            html = msg.get_body(("html",)).get_content()  # type: ignore[union-attr]
            self.assertIn(f"Halo {name}, datang ke {{acara}}?", " ".join(text.split()), m["to"])
            shown = re.sub(r"</?(?:b|strong|span)\b[^>]*>", "", html)
            self.assertIn(f"Halo {html_escape(name)}, datang ke {{acara}}?", shown.replace("&#34;", "&quot;"), m["to"])
            self.assertIn("Daftar {nama}", html, "the words of a link stay as written")
            self.assertEqual(str(msg["Subject"]), "Fake untuk {nama}")
            self.assertEqual(msg.get_all("To"), m["to"], "the address only, no name")
            for other in set(names.values()) - {name, "Sahabat PPI"}:
                self.assertNotIn(other, text, f"{m['to']}: another person's name")
        self.assertNotIn("name", get_blast(saved["id"]))
        S.blasts["names"] = saved["id"]

    # -------------------------------------------- retention (purge-role.sql) --
    def test_40_addresses_go_after_30_days_and_blasts_after_a_year(self) -> None:
        """The daily clean-up (apps/sso/sql/purge-role.sql, privacy notice
        v1.13 section 6): addresses with their names 30 days after the last
        sending, unsent drafts 30 days after the last change, blasts after 1
        year, the daily counts after 30 days, the log of the member list after 1 year. The
        stop list stays."""
        purge = (SSO_DIR / "sql" / "purge-role.sql").read_text()
        if "blast." not in purge:
            self.skipTest("purge-role.sql has no Blast Mail rules yet")
        old_draft = draft("Fake draf lama", ["fake-lama@example.test"])["id"]
        new_draft = draft("Fake draf baru", ["fake-baru@example.test"])["id"]
        month, year, fresh = S.blasts["batch"], S.blasts["refuse550"], S.blasts["refuse421"]
        psql("update blast.blasts set updated_at = now() - interval '31 days' where id = :'d';\n"
             "update blast.blasts set started_at = now() - interval '32 days', last_sent_at = now() - interval '31 days' where id = :'m';\n"
             "update blast.blasts set created_at = now() - interval '367 days', started_at = now() - interval '366 days',"
             " last_sent_at = now() - interval '366 days' where id = :'y';\n"
             "insert into blast.daily_usage (day, used) values (current_date - 40, 5);\n"
             "insert into blast.member_list_opens (account_id, opened_at) values (null, now() - interval '366 days'),"
             " (null, now() - interval '364 days');\n"
             "update blast.blasts set started_at = now() - interval '32 days', last_sent_at = now() - interval '31 days'"
             f" where id = {int(S.blasts['names'])};\n",
             {"d": str(old_draft), "m": str(month), "y": str(year)})
        self.assertEqual(rows("select count(*)::int as n from blast.recipients where name = 'Santoso, Fake'"), [{"n": 1}])
        stop_before = rows("select encode(fp, 'hex') as fp from blast.stop_list order by 1")
        res = psql(purge)
        self.assertIn("Done: logto_purge can run ppi.purge_expired() and nothing else.", res.stdout)
        psql("select * from ppi.purge_expired();\n", user="logto_purge")

        ids = {r["id"] for r in rows("select id from blast.blasts")}
        self.assertNotIn(old_draft, ids, "unsent draft after 30 days")
        self.assertNotIn(year, ids, "blast after 1 year")
        self.assertTrue({new_draft, month, fresh, S.blasts["silent"], S.blasts["stale"]} <= ids)
        self.assertEqual(rows("select count(*)::int as n from blast.recipients where blast_id in (:'d', :'m', :'y')",
                              {"d": str(old_draft), "m": str(month), "y": str(year)}), [{"n": 0}])
        got = get_blast(month)
        self.assertIsNotNone(got["addressesDeletedAt"])
        self.assertIsNotNone(got["finishedAt"])
        self.assertEqual((got["subject"], got["problems"]), ("Fake kiriman", []))
        self.assertEqual(got["counts"], counts(total=24, sent=23, stopped=1), "the totals stay")
        self.assertEqual(rows("select count(*)::int as n from blast.recipients where blast_id = :'f'", {"f": str(fresh)}), [{"n": 4}])
        self.assertIsNone(get_blast(fresh)["addressesDeletedAt"])
        self.assertEqual(get_blast(new_draft)["recipients"], [{"address": "fake-baru@example.test", "name": None}])
        self.assertEqual(rows("select count(*)::int as n from blast.recipients where name is not null"), [{"n": 0}],
                         "names go with their addresses")
        self.assertEqual(rows("select count(*)::int as n, bool_and(opened_at > now() - interval '1 year') as fresh"
                              " from blast.member_list_opens"), [{"n": 4, "fresh": True}], "the log of the member list: 1 year")
        self.assertEqual(rows("select count(*)::int as n from blast.daily_usage where day < current_date - 30"), [{"n": 0}])
        self.assertEqual(rows("select encode(fp, 'hex') as fp from blast.stop_list order by 1"), stop_before, "the stop list stays")
        self.assertEqual(batch(month), (409, {"error": "wrong_state"}))

    # ----------------------------------------------- the database role --
    def test_55_the_app_role_cannot_write_tables_or_read_logto(self) -> None:
        refused = [
            "insert into blast.blasts (subject, template, content) values ('x', 'plain', '[]');",
            "update blast.blasts set subject = 'Diubah';",
            "update blast.blasts set status = 'confirmed', started_at = now();",
            "delete from blast.blasts;",
            "insert into blast.recipients (blast_id, address, fp) select id, 'fake-x@example.test', decode(repeat('00', 32), 'hex') from blast.blasts limit 1;",
            "update blast.recipients set status = 'waiting';",
            "delete from blast.recipients;",
            "truncate blast.recipients;",
            "select * from blast.stop_list;",
            "insert into blast.stop_list (fp) values (decode(repeat('00', 32), 'hex'));",
            "delete from blast.stop_list;",
            "select * from blast.daily_usage;",
            "update blast.daily_usage set used = 0;",
            "select * from blast.member_list_opens;",
            "insert into blast.member_list_opens (account_id) values (null);",
            "delete from blast.member_list_opens;",
            "select blast.recount(1);",
            "select blast.lock_quota();",
            "select blast.check_account('x');",
            "select id from public.users limit 1;",
            "select name, primary_email from public.users limit 1;",
            "select * from public.users_roles limit 1;",
            "select * from ppi.members limit 1;",
            "select user_id from ppi.members limit 1;",
            "select * from ppi.member_emails limit 1;",
            "select * from ppi.member_consents limit 1;",
            "select * from public.oidc_model_instances limit 1;",
            "select * from public.passcodes limit 1;",
            "select * from public.applications limit 1;",
            "select * from ppi.purge_expired();",
            "create table blast.extra (x int);",
            "create table public.extra (x int);",
            "create schema extra;",
        ]
        for sql in refused:
            res = psql(sql, user="ppi_blast", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn("permission denied", res.stderr, sql)
        self.assertNotEqual(psql("select count(*) from blast.blasts;\n", user="ppi_blast").stdout.strip(), "")
        self.assertEqual(rows("select count(*)::int as n from blast.stop_list"), [{"n": 1}])
        self.assertEqual(rows("select count(*)::int as n from blast.blasts where subject = 'Diubah'"), [{"n": 0}])

    def test_56_the_functions_check_their_input(self) -> None:
        board = {"u": S.users["fake-board"], "b": str(S.blasts["stale"])}
        res = psql("\\set VERBOSITY verbose\nselect blast.use_quota('fakenoaccount1');\n", user="ppi_blast", check=False)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("BL003", res.stderr)
        res = psql("\\set VERBOSITY verbose\nselect blast.claim(:'u', :b, 11);\n", board, user="ppi_blast", check=False)
        self.assertIn("BL006", res.stderr, "at most 10 per batch")
        # A report for someone else's claim changes nothing: the person in
        # the other (still open) batch stays "sending".
        psql("select blast.report(:'u', :b, gen_random_uuid(), '[{\"a\": \"fake-st-2@example.test\", \"s\": \"sent\", \"e\": null}]'::jsonb);\n",
             board, user="ppi_blast")
        self.assertEqual(statuses(S.blasts["stale"])["fake-st-2@example.test"], ["sending", None])
        res = psql("\\set VERBOSITY verbose\nselect blast.stop_add(:'u', '\\x00'::bytea);\n", board, user="ppi_blast", check=False)
        self.assertIn("BL006", res.stderr, "a fingerprint is 32 bytes")
        for sql, code in (("select blast.stops_among(:'u', array['abc']);", "BL006"),
                          ("select blast.stops_among('fakenoaccount1', array[]::text[]);", "BL003"),
                          ("select * from blast.active_members('fakenoaccount1');", "BL003"),
                          ("select * from blast.active_members(null);", "BL003")):
            res = psql(f"\\set VERBOSITY verbose\n{sql}\n", board, user="ppi_blast", check=False)
            self.assertNotEqual(res.returncode, 0, sql)
            self.assertIn(code, res.stderr, sql)
        student = {"u": S.users["fake-student"]}
        res = psql("\\set VERBOSITY verbose\nselect * from blast.active_members(:'u');\n", student, user="ppi_blast", check=False)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("BL007", res.stderr, "the database refuses a member without app:blast too")

    # ------------------------------------------------ design (docs/design.md) --
    def test_65_design_files_and_headers(self) -> None:
        """The design foundation from assets/ui and the official logo, served
        by the image exactly as in the repo (server/assets.js), and the page
        that uses them."""
        for path, kind, cache, source in (
            ("/ui/ppi.css", "text/css; charset=utf-8", "no-cache", "ui/ppi.css"),
            ("/ui/theme.js", "text/javascript; charset=utf-8", "no-cache", "ui/theme.js"),
            ("/ui/fonts/inter-400.woff2", "font/woff2", "public, max-age=3600", "ui/fonts/inter-400.woff2"),
            ("/ui/fonts/dm-sans-700.woff2", "font/woff2", "public, max-age=3600", "ui/fonts/dm-sans-700.woff2"),
            ("/ui/fonts/courier-prime-400.woff2", "font/woff2", "public, max-age=3600", "ui/fonts/courier-prime-400.woff2"),
            ("/ui/icons/moon.svg", "image/svg+xml", "public, max-age=3600", "ui/icons/moon.svg"),
            ("/ui/icons/triangle-alert.svg", "image/svg+xml", "public, max-age=3600", "ui/icons/triangle-alert.svg"),
            ("/brand/ppi-logo-main.svg", "image/svg+xml", "public, max-age=3600", "brand/ppi-logo-main.svg"),
            ("/email/ppi-logo.png", "image/png", "public, max-age=86400", "brand/ppi-logo-main-email.png"),
        ):
            status, headers, body = web(path)
            self.assertEqual((status, headers["content-type"], headers["cache-control"]), (200, kind, cache), path)
            self.assertEqual(body, (ASSETS_DIR / source).read_bytes(), path)
            self.assertEqual(headers["x-content-type-options"], "nosniff", path)
        self.assertEqual(web("/brand/ppi-logo-main.svg")[1]["content-security-policy"], LOGO_CSP)
        for path in ("/ui/README.md", "/ui/fonts/SHA256SUMS", "/ui/icons/LICENSE-lucide.txt", "/ui/", "/ui/../web/index.html",
                     "/assets/ui/ppi.css", "/ui/fonts/inter-400.woff", "/brand/ppi-logo-main-email.png", "/email/",
                     "/web/blocks.js", "/server/index.js", "/package.json"):
            self.assertEqual(web(path)[0], 404, path)

        # The page: theme first (no flash), the foundation, then its own CSS.
        status, headers, body = web("/")
        html = body.decode()
        self.assertEqual(status, 200)
        self.assertIn("font-src 'self'", headers["content-security-policy"])
        order = [html.index(s) for s in ('<script src="/ui/theme.js">', '<link rel="stylesheet" href="/ui/ppi.css">',
                                         '<link rel="stylesheet" href="/style.css">')]
        self.assertEqual(order, sorted(order))
        self.assertIn('<a class="brand" href="/"><img src="/brand/ppi-logo-main.svg" alt="PPI Irlandia" width="27" height="40"></a>', html)
        self.assertIn('<span class="theme-label">Mode gelap</span>', html)
        # No attachments at all (decision 6): the approved note, its link in
        # a new tab, and no file field for attachments.
        note = re.search(r'<p id="attach-note"[^>]*>(.*?)</p>', html, re.S)
        self.assertTrue(note)
        self.assertIn(ATTACH_LINK, note.group(1))  # type: ignore[union-attr]
        self.assertEqual(re.sub(r"<[^>]+>", "", note.group(1)), ATTACH_NOTE)  # type: ignore[union-attr]
        self.assertNotIn("lampiran ditambahkan", html.lower())
        self.assertEqual(len(re.findall(r'<input[^>]*type="file"', html)), 1, "the one file field reads a CSV of addresses")
        self.assertIn('accept=".csv', html)

    def test_66_every_screen_in_chrome_both_themes(self) -> None:
        """Every screen of Blast Mail in headless Chrome (screens.mjs) at 360,
        768 and 1280 px, with the device set to light and to dark, checked as
        docs/design.md section 10 can be measured (the same checks as the
        other apps): the page background, no sideways scrolling, the official
        logo loaded (at least 40 px, alt text), the fonts from /ui/fonts, a
        visible 2 px focus ring in the theme's colour, the theme button.
        Made-up members sign in through Logto's own sign-in page. Screenshots
        go to $SCREENSHOTS (the CI run keeps them)."""
        found = subprocess.run(["node", str(SCREENS_TOOL), "--chrome"], capture_output=True, text=True, timeout=60)
        if found.returncode == 3 and os.environ.get("CI") != "true":
            self.skipTest("no Chrome on this computer (CI has one)")
        self.assertEqual(found.returncode, 0, found.stderr)

        # Made-up members with a password for Logto's sign-in page.
        people = {}
        for user, role in (("fake-desain", "board"), ("fake-desain-siswa", "student")):
            login = {"username": user.replace("-", "_") + "_" + secrets.token_hex(2), "password": secrets.token_urlsafe(18)}
            created = mgmt("POST", "/users", {**login, "name": user.replace("-", " ").title(),
                                              "primaryEmail": f"{user}@example.test"})
            S.users[user] = created["id"]  # type: ignore[index]
            mgmt("POST", f"/users/{S.users[user]}/roles", {"roleIds": [S.roles[role]]})
            people[user] = login
        # A blast with one refused address (the progress screen and its
        # problem list).
        reset_quota()
        shown = sending("Fake desain terkirim", ["fake-desain-1@example.test", "fake-desain-2@example.test", "refuse550-desain@example.test"])
        self.assertEqual(ok_batch(shown)["counts"]["failed"], 1)

        by_id = lambda element: f"document.getElementById('{element}')"  # noqa: E731
        app = f"!{by_id('app')}.hidden"
        home = f"{app} && !{by_id('home')}.hidden && {by_id('blasts')}.children.length > 0"
        compose = f"{app} && !{by_id('compose')}.hidden"
        fill = (
            "(() => {"
            f" const s = {by_id('subject')}; s.value = 'Fake desain'; s.dispatchEvent(new Event('input', {{ bubbles: true }}));"
            f" {by_id('editor')}.innerHTML = '<h2>Fake judul</h2><p>Isi palsu dengan <b>tebal</b> dan"
            " <a href=\"https://example.test/info\">link</a>.</p><ul><li>Satu</li><li>Dua</li></ul>';"
            f" const r = {by_id('recipients')}; r.value = 'fake-x@example.test\\nfake-y@example.test\\nfake-x@example.test\\nbukan-alamat';"
            " r.dispatchEvent(new Event('input', { bubbles: true }));"
            "})()"
        )
        open_compose = f"{by_id('new-blast')}.click()"
        # Not a recipient ("Santoso" without quotes, an example address), and
        # {...} that will be sent as written.
        warn = (
            "(() => {"
            f" const s = {by_id('subject')}; s.value = 'Fake {{nama}}'; s.dispatchEvent(new Event('input', {{ bubbles: true }}));"
            f" const e = {by_id('editor')}; e.innerHTML = '<p>Halo {{nama}}, ini {{acara}}.</p>';"
            " e.dispatchEvent(new Event('input', { bubbles: true }));"
            f" const r = {by_id('recipients')}; r.value = 'Santoso, Fake <fake-x@example.test>, siti@example.com';"
            " r.dispatchEvent(new Event('input', { bubbles: true }));"
            "})()"
        )
        open_shown = ("[...document.querySelectorAll('#blasts li')].find((li) => li.querySelector('.blast-subject').textContent"
                      " === 'Fake desain terkirim').querySelector('button').click()")

        def screen(name: str, path: str, ready: str, action: str | None = None, after: str | None = None) -> dict:
            return {"name": name, "path": path, "ready": ready, "logo": ".site-header .brand img", "action": action, "after": after}

        plan = {
            "proxy": {WEB_HOST: WEB_PORT, SSO_HOST: SSO_PORT},
            "app": PUBLIC_URL,
            "sso": ENDPOINT,
            "widths": list(WIDTHS),
            "themes": list(THEMES),
            "people": [
                {"user": people["fake-desain"], "toggle": {"path": "/", "ready": home}, "screens": [
                    screen("home", "/", home),
                    screen("compose", "/", home, action=open_compose, after=compose),
                    screen("compose-error", "/", home, action=f"({open_compose}, {by_id('save')}.click())",
                           after=f"{compose} && !{by_id('compose-error')}.hidden"),
                    screen("compose-recipients", "/", home, action=f"({open_compose}, {fill})",
                           after=f"{compose} && !!document.querySelector('#recipients-result .invalid')"),
                    screen("compose-warnings", "/", home, action=f"({open_compose}, {warn})",
                           after=f"{compose} && !{by_id('tag-warning')}.hidden"
                                 " && document.querySelectorAll('#recipients-result .invalid li').length === 2"),
                    screen("compose-picker", "/", home, action=f"({open_compose}, {by_id('pick-members')}.click())",
                           after=f"{compose} && !{by_id('picker-body')}.hidden && {by_id('picker-list')}.children.length === 4"),
                    screen("compose-preview", "/", home, action=f"({open_compose}, {fill}, {by_id('show-preview')}.click())",
                           after=f"!{by_id('preview')}.hidden && {by_id('preview-text')}.textContent.includes('BERHENTI')"),
                    screen("confirm", "/", home, action=f"({open_compose}, {fill}, {by_id('go-confirm')}.click())",
                           after=f"{by_id('confirm-dialog')}.open"),
                    screen("progress", "/", home, action=open_shown,
                           after=f"!{by_id('progress')}.hidden && !{by_id('problems-card')}.hidden"),
                    screen("stop", "/", home, action=f"{by_id('open-stop')}.click()", after=f"!{by_id('stop')}.hidden"),
                    # The stop view loads its count first; the check waits for it.
                    screen("stop-result", "/", home,
                           action=f"(async () => {{ {by_id('open-stop')}.click();"
                                  f" while ({by_id('stop')}.hidden) await new Promise((r) => setTimeout(r, 50));"
                                  f" {by_id('stop-address')}.value = 'fake-z@example.test';"
                                  " document.querySelector('#stop-form [data-action=\"check\"]').click(); })()",
                           after=f"!{by_id('stop')}.hidden && !{by_id('stop-result')}.hidden"),
                ]},
                # Signed in, but the role has no app:blast.
                {"user": people["fake-desain-siswa"], "toggle": None, "screens": [
                    screen("denied", "/", f"!{by_id('gate')}.hidden && !!document.querySelector('#gate .alert-warning')"
                                          " && !!document.querySelector('#gate a[href]')"),
                    # A sign-in that failed on the way back from Logto.
                    screen("sign-in-failed", "/callback?code=fake&state=fake",
                           "!!document.querySelector('#gate .alert-danger') && !!document.querySelector('#gate button')"),
                ]},
            ],
        }
        fonts = ["Inter 400", "DM Sans 700"]
        shots = Path(os.environ.get("SCREENSHOTS") or tempfile.mkdtemp(prefix="blast-screenshots-"))
        plan["dir"] = str(shots)
        with tempfile.TemporaryDirectory(prefix="blast-plan-") as tmp:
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
                self.assertEqual(m["logo"]["link"], f"{PUBLIC_URL}/", where)
                self.assertEqual(m["theme"], theme, f"{where}: follows the device setting")
                self.assertEqual(m["toggle"], THEME_LABEL[theme], f"{where}: theme button label")
                for font in fonts:
                    self.assertIn(font, m["fonts"], f"{where}: {font} from /ui/fonts")
                if name.startswith("compose"):
                    self.assertEqual(m["attachNote"], {"text": ATTACH_NOTE, "href": "https://s.ppiirlandia.com/", "target": "_blank"},
                                     f"{where}: the note under the editor")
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
        # The screens sent nothing (the confirm screen stops at the dialog).
        self.assertEqual(rows("select count(*)::int as n from blast.blasts where subject = 'Fake desain' and status = 'confirmed'"),
                         [{"n": 0}])

    # ------------------------------------------------------------ the app --
    def test_70_page_config_and_headers(self) -> None:
        for path in ("/", "/callback?code=fake&state=fake"):
            status, headers, body = web(path)
            self.assertEqual(status, 200, path)
            self.assertIn(b'<script type="module" src="/app.js">', body)
            self.assertIn(b'<link rel="icon" type="image/svg+xml" href="/brand/ppi-8bit-sky-blue.svg">', body)
            self.assertIn(b"Kembali ke platform", body)
            self.assertEqual(headers["content-security-policy"], PAGE_CSP)
            self.assertEqual(headers["x-frame-options"], "DENY")
            self.assertEqual(headers["strict-transport-security"], "max-age=31536000")
            self.assertEqual(headers["referrer-policy"], "no-referrer")
            self.assertEqual(headers["cross-origin-opener-policy"], "same-origin")
            self.assertEqual(headers["permissions-policy"], "camera=(), microphone=(), geolocation=(), payment=(), usb=()")
            self.assertNotIn("set-cookie", headers)
        status, headers, body = web("/config.json")
        self.assertEqual(json.loads(body), {"endpoint": ENDPOINT, "appId": S.app_id, "resource": S.resource, "platformUrl": PLATFORM_URL})
        status, headers, body = web("/app.js")
        self.assertEqual((status, headers["cache-control"]), (200, "no-cache"))
        self.assertGreater(len(body), 10_000)
        self.assertEqual(web("/style.css")[0], 200)
        status, headers, _ = api("fake-board")
        self.assertEqual(headers["cache-control"], "no-store")
        self.assertEqual(headers["content-type"], "application/json; charset=utf-8")
        for colour in ("sky-blue",) + LOGOS:
            status, headers, body = web(f"/brand/ppi-8bit-{colour}.svg")
            self.assertEqual((status, headers["content-type"]), (200, "image/svg+xml"), colour)
            self.assertTrue(body.startswith(b"<svg"), colour)
        self.assertEqual(web("/brand/ppi-8bit-red.svg")[0], 404)
        status, headers, _ = web("/", "POST")
        self.assertEqual((status, headers.get("allow")), (405, "GET, HEAD"))
        self.assertEqual(web("/" + "a" * 2100)[0], 400)
        status, headers, _ = web("/", headers={"X-Forwarded-Proto": "http"})
        self.assertEqual(status, 301)
        self.assertEqual(headers["location"], f"{PUBLIC_URL}/")

    def test_71_sign_in_redirect_is_registered(self) -> None:
        query = urllib.parse.urlencode({
            "client_id": S.app_id, "redirect_uri": "http://evil.test/callback", "response_type": "code",
            "scope": "openid profile app:blast", "resource": S.resource,
            "code_challenge": "x" * 43, "code_challenge_method": "S256", "state": "fake-state",
        })
        _, headers, _ = sso(f"/oidc/auth?{query}")
        self.assertNotIn("evil.test", headers.get("location", ""))
        _, headers, _ = sso("/oidc/token", "POST", {"Origin": PUBLIC_URL, "Content-Type": "application/x-www-form-urlencoded"},
                            form({"grant_type": "refresh_token", "client_id": S.app_id, "refresh_token": "fake-refresh-token"}))
        self.assertEqual(headers.get("access-control-allow-origin"), PUBLIC_URL)

    def test_72_runs_as_non_root_with_read_only_code(self) -> None:
        self.assertNotEqual(docker("exec", WEB, "id", "-u").stdout.strip(), "0")
        for path in ("/app/server/index.js", "/app/server/mailer.js", "/app/dist/app.js", "/app/web/index.html", "/app/web/address.js",
                     "/app/web/blocks.js", "/app/web/nama.js", "/app/package.json", "/app/node_modules", "/assets/brand/ppi-8bit-teal.svg",
                     "/assets/brand/ppi-logo-main.svg", "/assets/brand/ppi-logo-main-email.png", "/assets/ui/ppi.css",
                     "/assets/ui/theme.js", "/assets/ui/fonts/inter-400.woff2", "/assets/ui/icons/moon.svg"):
            self.assertNotEqual(docker("exec", WEB, "test", "-w", path, check=False).returncode, 0, path)
        self.assertNotEqual(docker("exec", WEB, "sh", "-c", "command -v npm", check=False).returncode, 0, "npm is in the image")

    def test_73_no_addresses_subjects_or_tokens_in_logs(self) -> None:
        """Blast numbers, counts and error codes only: no address, subject,
        content, account ID, token or key (GDPR-07; Cloud Run's request log is
        excluded by the admin)."""
        text = logs(WEB)
        for user_id in S.users.values():
            self.assertNotIn(user_id, text)
        for value in ("example.test", "@", "fake-", "Fake", "refuse550", "silent", "Isi palsu", "alert(1)", "[TES]", "Halo",
                      "Santoso", "Sahabat", "{nama}"):
            self.assertNotIn(value, text)
        self.assertNotIn("eyJ", text)  # no JWT
        for secret in (S.app_db_password, S.smtp_key, S.stop_key, S.smtp_login):
            self.assertNotIn(secret, text)
        for event in ("draft_saved", "draft_deleted", "refused", "test_email", "blast_confirmed", "batch", "stop_added", "stop_removed",
                      "member_list", "token_rejected"):
            self.assertIn(f'"event":"{event}"', text)
        self.assertNotIn('"event":"server_error"', text)
        # The fake relay's own output: nothing but its start line.
        self.assertEqual(logs(SMTP).strip(), "fake smtp on 2525")

    def test_74_stops_quickly(self) -> None:
        started = time.time()
        docker("stop", "-t", "15", WEB)
        self.assertLess(time.time() - started, 11, "must stop within Cloud Run's 10 s")
        self.assertEqual(docker("inspect", "-f", "{{.State.ExitCode}}", WEB).stdout.strip(), "0", logs(WEB)[-2000:])

    def test_75_bad_settings_refuse_to_start(self) -> None:
        secret = json.loads(S.env["BLAST_CONFIG"])
        wrong_role = json.dumps({**secret, "dbUrl": f"postgresql://logto:{S.db_password}@{DB_HOST}:5432/logto?sslmode=disable"})
        for change, message in (({"BLAST_APP_ID": "Not An Id"}, "BLAST_APP_ID must be the Logto application ID"),
                                ({"LOGTO_ENDPOINT": "http://sso.example.com"}, "LOGTO_ENDPOINT must use https://"),
                                ({"BLAST_CONFIG": wrong_role}, "BLAST_CONFIG.dbUrl must use the role ppi_blast"),
                                ({"BLAST_CONFIG": ""}, "BLAST_CONFIG is not set or is not JSON"),
                                ({"BLAST_CONFIG": json.dumps({**secret, "brevoKey": "x"})}, "BLAST_CONFIG has unknown keys: brevoKey"),
                                ({"BLAST_CONFIG": json.dumps({**secret, "stopKey": "bukan base64!"})}, "BLAST_CONFIG.stopKey must be base64"),
                                ({"BLAST_CONFIG": json.dumps({**secret, "stopKey": "c2hvcnQ="})}, "BLAST_CONFIG.stopKey must be 32 to 64 random bytes"),
                                ({"BLAST_CONFIG": json.dumps({**secret, "smtpKey": "dua kata"})},
                                 "BLAST_CONFIG.smtpKey must be printable characters without spaces"),
                                ({"SMTP_HOST": "smtp.example.com"}, "SMTP_HOST may only name a test host"),
                                ({"SMTP_PORT": "smtp"}, "SMTP_PORT must be a port number")):
            env = {**S.env, **change}
            args = ["run", "--rm"]
            for key in env:
                args += ["-e", key]
            res = docker(*args, BLAST_IMAGE, env={**os.environ, **env}, check=False, timeout=60)
            self.assertNotEqual(res.returncode, 0, change)
            self.assertIn(f"ppi-blast: cannot start: {message}", res.stderr)
            for value in (S.db_password, S.app_db_password, S.smtp_key, S.stop_key):
                self.assertNotIn(value, res.stdout + res.stderr)


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2, failfast=True).result
    for note in S.notes:
        print("note:", note)
    sys.exit(0 if result.wasSuccessful() else 1)
