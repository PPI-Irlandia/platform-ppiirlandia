#!/usr/bin/env python3
"""End-to-end tests for Jastip Market (apps/jastip).

Runs the real pieces together: PostgreSQL 17 with Logto's tables and the
schema jastip with the role ppi_jastip (apps/sso/sql/jastip.sql, run as the
admin session runs it), the pinned Logto image the way the SSO deploys it
(apps/sso/scripts/render_env.sh), the jastip image built from apps/jastip with
the settings from deploy/env.yaml, the one secret JASTIP_CONFIG and
JASTIP_APP_ID (what the admin sets on Cloud Run, docs/setup.md), and one fake
process (tests/e2e/fakes.mjs, in the jastip image's Node) that stands in for
the board's Discord webhook on the made-up test host discord.test. Nothing
ever leaves the computer.

Logto gets the two API resources, their permissions and the five roles
exactly as apps/sso/config/logto.yaml lists them ("PPI Platform apps" with
app:jastip for every member role, "PPI Jastip review" with jastip:review for
the board only), and the Single page app "PPI Jastip". Member tokens for the
API calls come from Logto's token exchange (a test-only switch on the test
apps): the same code path, claims and role-filtered permissions as a
sign-in. Production keeps token exchange off (logto.yaml). The design checks
(test_66) sign made-up members in through Logto's own sign-in page in
headless Chrome (tests/e2e/screens.mjs) and fill in and change every field
on a phone-sized screen; on a computer without Chrome that test is skipped
(CI has one).

Every value here is made up: *.test host names, fake user names, phone
numbers and email addresses, random passwords and keys made for this run.
Run with tests/run.sh (needs docker, yq or PyYAML and Python 3.10+). Tests
run in order and share one set of containers.
"""

from __future__ import annotations

import base64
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
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

HERE = Path(__file__).resolve().parent
APP_DIR = HERE.parent.parent
SSO_DIR = APP_DIR.parent / "sso"
ASSETS_DIR = APP_DIR.parent.parent / "assets"
SCREENS_TOOL = HERE / "screens.mjs"
FAKES_TOOL = HERE / "fakes.mjs"

PG_IMAGE = "docker.io/library/postgres:17.12-alpine3.25@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325"
JASTIP_IMAGE = os.environ.get("JASTIP_IMAGE", "ppi-jastip:ci")


def _logto_image() -> str:
    for line in (SSO_DIR / "deploy" / "image.txt").read_text().splitlines():
        if line.strip() and not line.startswith("#"):
            return line.strip()
    raise AssertionError("apps/sso/deploy/image.txt has no image")


LOGTO_IMAGE = _logto_image()

NET = "ppija-net"
DB = "ppija-db"
SSO = "ppija-sso"
WEB = "ppija-web"
FAKES = "ppija-fakes"
SSO_PORT = 18780
WEB_PORT = 18790
FAKES_PORT = 18795  # the fakes' control port (8025 in the container)
# Inside the docker network the containers reach each other by these names,
# on the container port 8080 (the database on 5432). From the host we connect
# to 127.0.0.1 and send the same Host header.
SSO_HOST = "sso.test:8080"
WEB_HOST = "jastip.test:8080"
DB_HOST = "db.test"  # settings.js allows sslmode=disable only on test hosts
ENDPOINT = f"http://{SSO_HOST}"
PUBLIC_URL = f"http://{WEB_HOST}"
PLATFORM_URL = "http://platform.test:8080"
MGMT_RESOURCE = "https://default.logto.app/api"
TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange"
START_TIMEOUT = 300
READY = '"event":"ready"'
ROLES = ("student", "alumni", "alumni-network", "board", "it")
WRITE = "app:jastip"
REVIEW = "jastip:review"
LOGO_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"
# The design foundation (assets/ui, docs/design.md): the page background and
# the focus ring in the light and the dark theme, and the theme button label,
# which names the theme it switches to (approved wording).
BG = {"light": "rgb(255, 239, 224)", "dark": "rgb(31, 29, 21)"}
FOCUS = {"light": "rgb(52, 74, 0)", "dark": "rgb(229, 193, 96)"}
THEME_LABEL = {"light": "Mode gelap", "dark": "Mode terang"}
WIDTHS = (360, 768, 1280)
THEMES = ("light", "dark")
LOGOS = ("coral", "tangerine", "sunshine", "lime", "mint", "teal", "indigo", "violet", "magenta", "pink")

# Cities from the GeoNames list in the image (data/cities.tsv).
DUBLIN = {"id": 2964574, "name": "Dublin", "country": "IE"}
CORK = {"id": 2965140, "name": "Cork", "country": "IE"}
JAKARTA = {"id": 1642911, "name": "Jakarta", "country": "ID"}
SURABAYA = {"id": 1625822, "name": "Surabaya", "country": "ID"}

# The approved texts the tests read back (web/rules.js, web/labels.js).
M = {
    "from": "Pilih kota asal dari daftar.",
    "to": "Pilih kota tujuan dari daftar.",
    "route": "Salah satu kota harus di Irlandia dan yang lain di luar Irlandia.",
    "receiveBy": "Isi tanggal terima barang.",
    "handover": "Isi tanggal barang diserahkan.",
    "past": "Tanggal tidak boleh sebelum hari ini.",
    "tooLate": "Paling lambat 12 bulan dari hari ini.",
    "order": "Tidak boleh sebelum tanggal terima barang.",
    "fee": "Isi biaya.",
    "feeEur": "Tulis biaya dalam euro, misalnya 12,50 (paling banyak 10.000).",
    "feeIdr": "Tulis biaya dalam rupiah tanpa sen, misalnya 150.000 (paling banyak 100.000.000).",
    "maxKg": "Isi berat 0,5 sampai 100 kg, kelipatan 0,5.",
    "leftKg": "Isi sisa berat 0 sampai berat maksimum, kelipatan 0,5.",
    "details": "Keterangan paling banyak 1000 karakter.",
    "whatsapp": "Tulis nomor dengan kode negara, misalnya +353871234567.",
    "email": "Tulis alamat email yang benar.",
    "contact": "Isi nomor WhatsApp atau email, minimal salah satu.",
    "reason": "Tulis alasan 10 sampai 1000 karakter.",
    "note": "Catatan paling banyak 500 karakter.",
    "reportReason": "Pilih alasan laporan.",
    "ticks": "Centang kedua pernyataan untuk mengirim.",
}
SAFETY = ("Jastip adalah kesepakatan langsung antara Anda dan pembuka jastip. PPI Irlandia hanya meninjau postingan saat "
          "pertama kali dibuat dan tidak menjamin barang, pembayaran, atau pengiriman.")
CUSTOMS = "Saya mengerti dan mengikuti aturan bea cukai dan maskapai yang berlaku."
CONSENT = "Saya setuju nama dan kontak saya ditampilkan kepada anggota PPI Irlandia yang sudah masuk."
CLOSE_CONFIRM = "Tutup jastip ini? Kontak Anda langsung dihapus dan jastip tidak bisa dibuka lagi."
MONTHS = ("Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November",
          "Desember")

CARD_KEYS = ["changedAt", "fee", "from", "handover", "id", "leftKg", "leftUpdatedAt", "maxKg", "receiveBy", "status", "to"]
OWN_KEYS = sorted(CARD_KEYS + ["rev", "details", "whatsapp", "email", "authorName", "submittedAt", "decidedAt", "closedAt",
                               "updatedAt", "trimmed", "decisions"])
MARKET_KEYS = sorted(CARD_KEYS + ["details", "authorName", "own", "reported"])

# Made-up members: key, Logto role (None: no role at all), Logto name.
PEOPLE = [
    ("fake-student", "student", "Fake Pembuka Siswa"),
    ("fake-alumni", "alumni", "Fake Pembuka Alumni"),
    ("fake-alumni-network", "alumni-network", "Fake Jaringan Alumni"),
    ("fake-it", "it", "Fake Tim IT"),
    ("fake-board-1", "board", "Fake Pengurus Satu"),
    ("fake-board-2", "board", "Fake Pengurus Dua"),
    # A poster without a name in Logto: cannot send for review.
    ("fake-tanpa-nama", "student", None),
    # Signed in, but no role: no app:jastip.
    ("fake-tanpa-peran", None, "Fake Tanpa Peran"),
    # Deletes their account in test_30.
    ("fake-pergi", "student", "Fake Akan Pergi"),
    # Loses their role in test_31.
    ("fake-lepas", "student", "Fake Lepas Peran"),
    # Posters and seekers for the limits (3 open posts each, 5 drafts).
    ("fake-pembuka-a", "student", "Fake Pembuka A"),
    ("fake-pembuka-b", "alumni", "Fake Pembuka B"),
    ("fake-pencari", "alumni", "Fake Pencari Kontak"),
    ("fake-pelapor", "student", "Fake Pelapor"),
]
WRITERS = ("fake-student", "fake-alumni", "fake-alumni-network", "fake-it", "fake-board-1")
NAMES = [name for _, _, name in PEOPLE if name]
DETAILS = "Fake keterangan: bisa bawa makanan kering dan buku."
PHONE = "+353871234567"
EMAIL = "fake.pembuka@example.test"


class S:
    """Shared state for the whole run (made-up values only)."""

    db_password = secrets.token_hex(16)
    pg_password = secrets.token_hex(16)
    app_db_password = secrets.token_hex(16)
    m2m_id = "ppitestm2m" + secrets.token_hex(4)
    m2m_secret = secrets.token_hex(24)
    discord_url = f"http://discord.test:8080/api/webhooks/123456789/fake-webhook-{secrets.token_hex(12)}"
    mgmt_token = ""
    env: dict[str, str] = {}
    apps_resource = ""
    review_resource = ""
    resource_ids: dict[str, str] = {}
    scopes: dict[str, str] = {}
    roles: dict[str, str] = {}
    users: dict[str, str] = {}
    app_id = ""
    other_spa_id = ""
    tokens: dict[tuple[str, bool], str] = {}
    posts: dict[str, int] = {}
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
        try:
            conn.endheaders(body)
        except (BrokenPipeError, ConnectionResetError):
            # A refused body (413) closes the connection before the whole
            # body is sent; the answer is already there to read.
            pass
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


def member_token(user: str, scopes: str = WRITE, resource: str | None = None, client_id: str | None = None) -> str:
    """An access token for a fake member, as the page would get it: for the
    writing API (APPS_RESOURCE) or the review API (REVIEW_RESOURCE)."""
    subject = mgmt("POST", "/subject-tokens", {"userId": S.users[user]})["subjectToken"]  # type: ignore[index]
    return token_request({
        "grant_type": TOKEN_EXCHANGE,
        "client_id": client_id or S.app_id,
        "subject_token": subject,
        "subject_token_type": "urn:ietf:params:oauth:token-type:access_token",
        "scope": scopes,
        "resource": resource or S.apps_resource,
    })["access_token"]


def token(user: str, review: bool = False) -> str:
    key = (user, review)
    if key not in S.tokens:
        S.tokens[key] = member_token(user, REVIEW, S.review_resource) if review else member_token(user)
    return S.tokens[key]


def claims(jwt: str) -> dict:
    part = jwt.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))


def api(who: str | None, path: str = "/api/me", payload: object | None = None, method: str | None = None,
        headers: dict | None = None, raw: bytes | None = None, timeout: int = 30, review: bool = False) -> tuple[int, dict, object]:
    """A call to the API as the page makes it (JSON with the page's Origin
    on PUT, POST and DELETE). `who` is a fake member (their writing token, or
    their review token with review=True) or a raw token. A header set to
    None is left out."""
    h: dict[str, str | None] = {}
    if who:
        jwt = token(who, review) if who in S.users else who
        h["Authorization"] = f"Bearer {jwt}"
    body = raw
    if payload is not None:
        h["Content-Type"] = "application/json"
        body = json.dumps(payload).encode()
    verb = method or ("PUT" if body is not None else "GET")
    if verb in ("PUT", "POST", "DELETE"):
        h["Origin"] = PUBLIC_URL
    h.update(headers or {})
    sent = {k: v for k, v in h.items() if v is not None}
    status, res_headers, data = request(WEB_PORT, WEB_HOST, path, verb, sent, body, timeout)
    if res_headers.get("content-type", "").startswith("application/json"):
        return status, res_headers, json.loads(data)
    return status, res_headers, data


def call(who: str | None, path: str, payload: object | None = None, method: str | None = None) -> tuple[int, object]:
    status, _, body = api(who, path, payload, method)
    return status, body


def board(who: str, path: str, payload: object | None = None, method: str | None = None) -> tuple[int, object]:
    """A call to the review API with the member's review token."""
    status, _, body = api(who, path, payload, method, review=True)
    return status, body


def paced(who: str, path: str, payload: object | None = None, method: str | None = None) -> tuple[int, object]:
    """A save (create, save, sisa berat): 3 at once, then one every 3 s per
    account (server/jastip.js), so wait out "too_fast" like a person would."""
    for _ in range(8):
        status, body = call(who, path, payload, method)
        if (status, body) != (429, {"error": "too_fast"}):
            return status, body
        time.sleep(3.2)
    raise AssertionError(f"{path}: still too_fast")


def fake(path: str, method: str = "GET", payload: object | None = None) -> object:
    """The fakes' control port (tests/e2e/fakes.mjs)."""
    body = None if payload is None else json.dumps(payload).encode()
    headers = {"Content-Type": "application/json"} if body is not None else {}
    status, _, data = request(FAKES_PORT, f"127.0.0.1:{FAKES_PORT}", path, method, headers, body)
    assert status == 200, (path, status, data[:300])
    return json.loads(data)


def alerts() -> list[dict]:
    """What the fake Discord webhook received."""
    return fake("/discord")  # type: ignore[return-value]


def clear_alerts() -> None:
    fake("/discord", "DELETE")


def alert_line(kind: str) -> str:
    """The two approved lines (server/discord.js): the review page only, no
    name, contact or route."""
    if kind == "submitted":
        return f"\U0001F9F3 Ada jastip baru yang menunggu tinjauan: {PUBLIC_URL}/tinjauan"
    return f"\U0001F6A9 Ada laporan baru tentang jastip: {PUBLIC_URL}/tinjauan"


def wait_until(check, what: str, timeout: float = 15) -> None:
    started = time.time()
    while time.time() - started < timeout:
        if check():
            return
        time.sleep(0.2)
    raise AssertionError(f"timed out waiting for {what}")


def today_ie() -> date:
    return datetime.now(ZoneInfo("Europe/Dublin")).date()


def day(n: int) -> str:
    """A date n days from today in Ireland, as the API takes it."""
    return (today_ie() + timedelta(days=n)).isoformat()


def day_text(n: int) -> str:
    """The same date as the page shows it ("5 Februari 2027")."""
    d = today_ie() + timedelta(days=n)
    return f"{d.day} {MONTHS[d.month - 1]} {d.year}"


def fields(**changes: object) -> dict:
    """A complete post (made up): Dublin to Jakarta."""
    value: dict[str, object] = {
        "from": DUBLIN["id"], "to": JAKARTA["id"], "receiveBy": day(10), "handover": day(20),
        "fee": {"amount": "12,50", "currency": "EUR", "unit": "kg"}, "maxKg": "20", "leftKg": "",
        "details": DETAILS, "whatsapp": PHONE, "email": EMAIL,
    }
    value.update(changes)
    return value


def create(who: str, value: dict | None = None) -> int:
    status, body = paced(who, "/api/posts", {"fields": fields() if value is None else value}, "POST")
    assert status == 201, (who, status, body)
    return body["id"]  # type: ignore[index]


def mine(who: str, post: int) -> dict:
    status, body = call(who, f"/api/posts/{post}")
    assert status == 200, (who, post, status, body)
    return body  # type: ignore[return-value]


def save(who: str, post: int, value: dict, rev: int | None = None) -> tuple[int, object]:
    return paced(who, f"/api/posts/{post}", {"rev": mine(who, post)["rev"] if rev is None else rev, "fields": value}, "PUT")


def submit(who: str, post: int, customs: bool = True, consent: bool = True) -> tuple[int, object]:
    return call(who, f"/api/posts/{post}/submit", {"rev": mine(who, post)["rev"], "customs": customs, "consent": consent}, "POST")


def decide(who: str, post: int, decision: str, reason: str | None = None) -> tuple[int, object]:
    payload: dict[str, object] = {"decision": decision}
    if reason is not None:
        payload["reason"] = reason
    return board(who, f"/api/review/{post}/decide", payload, "POST")


def sent(who: str, value: dict | None = None) -> int:
    """A post sent for review."""
    post = create(who, value)
    status, body = submit(who, post)
    assert status == 200, (who, post, status, body)
    return post


def live(who: str, value: dict | None = None, by: str = "fake-board-1") -> int:
    """A post in the market: made, sent and approved."""
    post = sent(who, value)
    status, body = decide(by, post, "approved")
    assert (status, body) == (200, {"ok": True}), (post, status, body)
    return post


def review_list(who: str = "fake-board-1") -> dict:
    status, body = board(who, "/api/review")
    assert status == 200, (status, body)
    return body  # type: ignore[return-value]


def ids(posts: list[dict]) -> list[int]:
    return [p["id"] for p in posts]


def market_ids(who: str = "fake-pencari") -> list[int]:
    status, body = call(who, "/api/market")
    assert status == 200, (status, body)
    return ids(body["posts"])  # type: ignore[index]


def encode(text: str) -> str:
    """JavaScript's encodeURIComponent."""
    return urllib.parse.quote(text, safe="!*'()")


def delete_account(user: str) -> None:
    """The member deletes their account (Logto removes the user row)."""
    try:
        mgmt("DELETE", f"/users/{S.users[user]}")
    except AssertionError as err:
        # Show why: the database's and Logto's last error lines (fake data only).
        def tail(name: str) -> str:
            lines = [l for l in logs(name).splitlines() if re.search(r"ERROR|DETAIL|CONTEXT|STATEMENT|error", l)]
            return "\n".join(lines[-30:])
        raise AssertionError(f"{err}\n--- {DB} ---\n{tail(DB)}\n--- {SSO} ---\n{tail(SSO)}") from err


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


def count(sql: str, variables: dict[str, str] | None = None) -> int:
    return rows(f"select count(*)::int as n from ({sql}) c", variables)[0]["n"]


def contacts(post: int) -> int:
    return count("select 1 from jastip.contacts where post_id = :'p'", {"p": str(post)})


def app_env(**overrides: str) -> dict[str, str]:
    """deploy/env.yaml with test addresses, plus what the admin sets on the
    service (JASTIP_APP_ID) and the secret (JASTIP_CONFIG)."""
    env = yaml_to_dict((APP_DIR / "deploy" / "env.yaml").read_text())
    env.update(LOGTO_ENDPOINT=ENDPOINT, PUBLIC_URL=PUBLIC_URL, PLATFORM_URL=PLATFORM_URL, JASTIP_APP_ID=S.app_id)
    env["JASTIP_CONFIG"] = json.dumps({
        "dbUrl": f"postgresql://ppi_jastip:{S.app_db_password}@{DB_HOST}:5432/logto?sslmode=disable",
        "discordUrl": S.discord_url,
    })
    env.update(overrides)
    return {k: v for k, v in env.items() if v is not None}


def start_app(**overrides: str) -> None:
    run("docker", "rm", "-f", "-v", WEB, check=False)
    S.env = app_env(**overrides)
    start_container(WEB, JASTIP_IMAGE, S.env, WEB_PORT, "jastip.test")
    wait_for(WEB, READY)


def logto_config() -> dict:
    return yaml_load((SSO_DIR / "config" / "logto.yaml").read_text())


def cleanup() -> None:
    for name in (WEB, FAKES, SSO, DB):
        run("docker", "rm", "-f", "-v", name, check=False)
    run("docker", "network", "rm", NET, check=False)


# ------------------------------------------------------- the browser run --
ROUTE = "Cork (Irlandia) → Surabaya (Indonesia)"
FIRST_DETAILS = "Fake keterangan pertama: bisa bawa makanan kering."
NEW_DETAILS = "Fake keterangan baru: bisa bawa makanan kering dan buku."
LIVE_DETAILS = "Fake keterangan setelah tayang: tidak bisa bawa cairan."
FIRST_EMAIL = "fake.desain.pertama@example.test"
NEW_EMAIL = "fake.desain.baru@example.test"
REPORT_NOTE = "Fake catatan laporan: tanggalnya sepertinya salah."


def screens_plan(logins: dict[str, dict], shots: Path, names: dict[str, str]) -> dict:
    """The design run for screens.mjs, on a phone-sized screen for the
    poster and the seeker: the poster fills in every field (two cities from
    the list, both dates, the fee, both weights, the details and both
    contacts), saves, checks every value after a reload, changes every field
    and checks them again, then sends with the two ticks; the board finds it
    first with "Segera" and real dates, refuses a decision without a choice
    or a reason, then approves; the seeker reads the card's real dates and
    fee, filters, opens the contact (counted) and reports; the poster sees
    the dates, sets "Sisa berat" (one refused), changes a live field and
    closes the post after the question."""
    by_id = lambda element: f"document.getElementById('{element}')"  # noqa: E731
    value = lambda element, text: f"{by_id(element)}.value === {json.dumps(text)}"  # noqa: E731

    def said(box: str, text: str) -> str:
        """The message next to the button (say() in main.js)."""
        return (f"(() => {{ const el = {by_id(box)}; return !!el && !el.hidden"
                f" && el.querySelector('.alert-body').textContent === {json.dumps(text)}; }})()")

    def field_error(box: str, text: str) -> str:
        return (f"(() => {{ const el = {by_id(box)}; return !el.hidden"
                f" && el.querySelector('span:last-child').textContent === {json.dumps(text)}; }})()")

    def replace(element: str, text: str) -> list[dict]:
        return [{"run": f"{by_id(element)}.focus()"}, {"key": "selectAll"}, {"type": f"#{element}", "text": text}]

    def option(end: str, text: str) -> str:
        return f"({by_id(f'f-{end}-option-0')} || {{}}).textContent === {json.dumps(text)}"

    def mark(list_id: str, item: str, title: str, mark_id: str) -> str:
        """Gives the item of this run's post an id (the list may hold others)."""
        return (f"(() => {{ const li = [...document.querySelectorAll('#{list_id} {item}')]"
                f".find((el) => el.querySelector('{title}').textContent === {json.dumps(ROUTE)});"
                f" if (!li) return false; li.id = '{mark_id}'; return true; }})()")

    year = today_ie().year
    when = f"\\d{{1,2}} [A-Z][a-z]{{2}} {year}, \\d{{2}}\\.\\d{{2}}"
    dates = f"Terima barang sampai {day_text(2)} · Barang diserahkan {day_text(6)}"
    app = f"!{by_id('app')}.hidden"
    market = f"{app} && !{by_id('market')}.hidden"
    edit = f"{app} && !{by_id('edit')}.hidden"
    mine_ready = f"{app} && !{by_id('mine')}.hidden && {by_id('hello')}.textContent.length > 0"
    first_values = " && ".join([
        value("f-from", "Dublin (Irlandia)"), value("f-to", "Jakarta (Indonesia)"),
        value("f-receiveBy", day(10)), value("f-handover", day(20)),
        value("f-amount", "12,50"), value("f-currency", "EUR"), value("f-unit", "kg"),
        value("f-maxKg", "20"), value("f-leftKg", ""), value("f-details", FIRST_DETAILS),
        value("f-whatsapp", PHONE), value("f-email", FIRST_EMAIL),
    ])
    new_values = " && ".join([
        value("f-from", "Cork (Irlandia)"), value("f-to", "Surabaya (Indonesia)"),
        value("f-receiveBy", day(2)), value("f-handover", day(6)),
        value("f-amount", "150.000"), value("f-currency", "IDR"), value("f-unit", "item"),
        value("f-maxKg", "23,5"), value("f-leftKg", "10"), value("f-details", NEW_DETAILS),
        value("f-whatsapp", "+353877654321"), value("f-email", NEW_EMAIL),
    ])
    poster = [
        {"wait": market, "what": "the market"},
        {"click": "#tab-mine"},
        {"wait": f"{mine_ready} && location.pathname === '/saya'", "what": "Jastip saya"},
        {"click": "#new-post"},
        {"wait": f"{edit} && location.pathname === '/buka'", "what": "the empty form"},
        # Saving with nothing filled in: the two dates, next to the fields;
        # the summary next to the button.
        {"click": "#save"},
        {"wait": f"{field_error('f-receiveBy-error', M['receiveBy'])} && {field_error('f-handover-error', M['handover'])}"
                 f" && {said('edit-msg', 'Ada isian yang belum benar. Periksa pesan di bawah setiap isian.')}",
         "what": "the date errors"},
        # Every field: cities from the list (keyboard, then a tap).
        {"type": "#f-from", "text": "Dublin"},
        {"wait": option("from", "Dublin, Leinster, Irlandia"), "what": "Dublin in the city list"},
        {"key": "arrowDown"},
        {"key": "enter"},
        {"expect": f"{value('f-from', 'Dublin (Irlandia)')} && {by_id('f-from-chosen')}.textContent === 'Dipilih: Dublin, Leinster, Irlandia'",
         "what": "Dublin chosen with the keyboard"},
        {"type": "#f-to", "text": "Jakarta"},
        {"wait": option("to", "Jakarta, Jakarta, Indonesia"), "what": "Jakarta in the city list"},
        {"click": "#f-to-option-0"},
        {"expect": value("f-to", "Jakarta (Indonesia)"), "what": "Jakarta chosen with a tap"},
        {"set": "#f-receiveBy", "value": day(10)},
        {"set": "#f-handover", "value": day(20)},
        {"type": "#f-amount", "text": "12,50"},
        {"set": "#f-currency", "value": "EUR"},
        {"set": "#f-unit", "value": "kg"},
        {"type": "#f-maxKg", "text": "20"},
        {"type": "#f-details", "text": FIRST_DETAILS},
        {"type": "#f-whatsapp", "text": PHONE},
        {"type": "#f-email", "text": FIRST_EMAIL},
        {"click": "#save"},
        {"wait": f"/^\\/saya\\/\\d+$/.test(location.pathname) && {said('edit-msg', 'Tersimpan.')}", "what": "saved as a draft"},
        {"record": "postId", "value": "location.pathname.split('/')[2]"},
        {"reload": f"{edit} && {value('f-from', 'Dublin (Irlandia)')}", "what": "the form after a reload"},
        {"expect": first_values, "what": "every saved value after a reload"},
        # Change every field.
        *replace("f-from", "Cork"),
        {"wait": option("from", "Cork, Munster, Irlandia"), "what": "Cork in the city list"},
        {"click": "#f-from-option-0"},
        *replace("f-to", "Surabaya"),
        {"wait": option("to", "Surabaya, East Java, Indonesia"), "what": "Surabaya in the city list"},
        {"click": "#f-to-option-0"},
        {"set": "#f-receiveBy", "value": day(2)},
        {"set": "#f-handover", "value": day(6)},
        {"set": "#f-currency", "value": "IDR"},
        *replace("f-amount", "150.000"),
        {"set": "#f-unit", "value": "item"},
        *replace("f-maxKg", "23,5"),
        {"type": "#f-leftKg", "text": "10"},
        *replace("f-details", NEW_DETAILS),
        *replace("f-whatsapp", "+353 87 765 4321"),
        *replace("f-email", NEW_EMAIL),
        {"click": "#save"},
        {"wait": f"{value('f-whatsapp', '+353877654321')} && {said('edit-msg', 'Tersimpan.')}", "what": "the changes saved"},
        {"reload": f"{edit} && {value('f-from', 'Cork (Irlandia)')}", "what": "the form after a reload"},
        {"expect": new_values, "what": "every changed value after a reload"},
        {"shoot": "edit-form", "widths": [360, 1280]},
        {"click": "#submit-open"},
        {"wait": f"{by_id('submit-dialog')}.open && {by_id('submit-name')}.textContent === "
                 f"{json.dumps('Nama yang ditampilkan: ' + names['poster'])}", "what": "the submit dialog with the name"},
        {"click": "#submit-send"},
        {"wait": f"{field_error('ticks-error', M['ticks'])} && document.activeElement.id === 'tick-customs'",
         "what": "the ticks are needed"},
        {"shoot": "submit-dialog", "widths": [360, 1280]},
        {"click": "#tick-customs"},
        {"click": "#tick-consent"},
        {"click": "#submit-send"},
        {"wait": f"!{by_id('submit-dialog')}.open && {said('edit-msg', 'Jastip terkirim untuk ditinjau.')}", "what": "sent for review"},
    ]
    waiting_item = ("(() => { const li = document.getElementById('shot-item'); if (!li) return false;"
                    " const badges = [...li.querySelectorAll('.item-badges .badge')].map((b) => b.textContent);"
                    " const meta = [...li.querySelectorAll('.item-meta')].map((m) => m.textContent);"
                    f" return badges[0] === 'Segera' && badges[1] === 'Menunggu tinjauan' && meta[0] === {json.dumps(dates)}"
                    " && meta[1] === '2 hari lagi sampai terima barang'"
                    f" && new RegExp({json.dumps('^Dikirim ' + when + '$')}).test(meta[2]); }})()")
    reviewer = [
        {"wait": f"{market} && !{by_id('tab-review')}.hidden", "what": "the market with the board tab"},
        {"go": "/tinjauan", "ready": f"{app} && !{by_id('review-list')}.hidden"},
        {"wait": mark("waiting-list", "li.item", "a.item-title", "shot-item"), "what": "this run's post waiting"},
        {"expect": waiting_item, "what": "Segera first, the real dates, the days left and when it was sent"},
        {"shoot": "review-list", "widths": [360, 1280]},
        {"click": "#shot-item a.item-title"},
        {"wait": f"!{by_id('review')}.hidden && !{by_id('decide-card')}.hidden", "what": "the review page"},
        {"expect": f"{by_id('review-poster')}.textContent === {json.dumps('Pembuka: ' + names['poster'])}", "what": "the poster's name"},
        {"shoot": "review", "widths": [360, 1280]},
        {"click": "#decide-send"},
        {"wait": field_error("decide-error", "Pilih keputusan dulu."), "what": "a decision is needed"},
        {"click": "#decide-revision"},
        {"click": "#decide-send"},
        {"wait": field_error("decide-reason-error", M["reason"]), "what": "a reason is needed"},
        {"click": "#decide-approved"},
        {"click": "#decide-send"},
        {"wait": said("decide-msg", "Keputusan disimpan."), "what": "approved"},
    ]
    card = ("(() => { const t = [...document.querySelectorAll('#shot-card p.post-line > span:last-child')].map((s) => s.textContent);"
            f" return t[0] === {json.dumps('Terima barang sampai ' + day_text(2))}"
            f" && t[1] === {json.dumps('Barang diserahkan ' + day_text(6))}"
            f" && new RegExp({json.dumps('^Sisa 10 kg dari 23,5 kg · diperbarui ' + when + '$')}).test(t[2])"
            " && t[3] === 'Biaya: Rp150.000 per barang'; })()")
    has_card = (f"[...document.querySelectorAll('#market-list li.post-card h3')].some((h) => h.textContent === {json.dumps(ROUTE)})")
    message = (f"Halo {names['poster']}, saya melihat jastip Anda di Jastip Market PPI Irlandia: Cork (Irlandia) ke Surabaya "
               f"(Indonesia), barang diserahkan {day_text(6)}. Apakah masih ada tempat untuk sekitar ... kg? Barang saya: ...")
    links = [f"https://wa.me/353877654321?text={encode(message)}",
             f"mailto:{encode(NEW_EMAIL).replace('%40', '@')}?subject={encode('Jastip Market PPI Irlandia')}&body={encode(message)}"]
    seeker = [
        {"wait": f"{market} && {has_card}", "what": "the post in the market"},
        {"wait": mark("market-list", "li.post-card", "h3", "shot-card"), "what": "the card"},
        {"expect": card, "what": "the card's real dates, weight and fee"},
        {"shoot": "market"},
        {"set": "#m-direction", "value": "to"},
        {"expect": f"!{has_card}", "what": "hidden when only posts to Ireland are shown"},
        {"set": "#m-direction", "value": "from"},
        {"expect": has_card, "what": "shown with posts from Ireland"},
        {"set": "#m-city", "value": str(SURABAYA["id"])},
        {"expect": has_card, "what": "shown for Surabaya"},
        {"set": "#m-direction", "value": "to"},
        {"expect": f"!{has_card}", "what": "hidden again"},
        {"set": "#m-direction", "value": "all"},
        {"set": "#m-city", "value": ""},
        {"wait": mark("market-list", "li.post-card", "h3", "shot-card"), "what": "the card again"},
        {"click": "#shot-card h3 a"},
        {"wait": f"!{by_id('post')}.hidden && {by_id('post-title')}.textContent === {json.dumps(ROUTE)}", "what": "the post"},
        {"expect": f"{by_id('post-author')}.textContent === {json.dumps('Dibuka oleh ' + names['poster'])}"
                   f" && !{by_id('post-safety')}.hidden && {by_id('post-safety')}.textContent.includes({json.dumps(SAFETY)})",
         "what": "the poster's name and the safety text"},
        {"click": "#contact-open"},
        {"wait": f"{by_id('contact-dialog')}.open", "what": "the contact dialog"},
        {"shoot": "contact-dialog", "widths": [360]},
        {"click": "#contact-show"},
        {"wait": f"!{by_id('contact-dialog')}.open && !{by_id('contact-card')}.hidden"
                 f" && {by_id('contact-left')}.textContent === 'Sisa 19 kontak hari ini.'", "what": "the contact"},
        {"expect": f"JSON.stringify([...document.querySelectorAll('#contact-list a.btn')].map((a) => a.getAttribute('href')))"
                   f" === {json.dumps(json.dumps(links, separators=(',', ':')))}", "what": "WhatsApp and email with the message"},
        {"shoot": "post-contact", "widths": [360, 1280]},
        {"click": "#report-open"},
        {"wait": f"!{by_id('report-card')}.hidden", "what": "the report form"},
        {"click": "#report-send"},
        {"wait": field_error("report-reason-error", M["reportReason"]), "what": "a reason is needed"},
        {"click": "#report-wrong"},
        {"type": "#report-note", "text": REPORT_NOTE},
        {"click": "#report-send"},
        {"wait": f"{said('report-msg', 'Laporan terkirim. Terima kasih, pengurus akan memeriksanya.')} && {by_id('report-send')}.disabled",
         "what": "reported"},
    ]
    mine_item = ("(() => { const li = document.getElementById('shot-mine'); if (!li) return false;"
                 " const meta = [...li.querySelectorAll('.item-meta')].map((m) => m.textContent);"
                 f" return li.querySelector('.badge').textContent === 'Disetujui' && meta[0] === {json.dumps(dates)}"
                 f" && new RegExp({json.dumps('^Diubah ' + when + '$')}).test(meta[1]); }})()")
    author = [
        {"go": "/saya", "ready": mine_ready},
        {"wait": mark("open-list", "li.item", "a.item-title", "shot-mine"), "what": "the post in Jastip saya"},
        {"expect": mine_item, "what": "approved, with the real dates and when it changed"},
        {"click": "#shot-mine a.item-title"},
        {"wait": f"{edit} && !{by_id('left-card')}.hidden && {by_id('f-leftKg')}.closest('.field').hidden",
         "what": "the live post with Sisa berat"},
        *replace("left-kg", "30"),
        {"click": "#left-save"},
        {"wait": field_error("left-kg-error", M["leftKg"]), "what": "more than the maximum is refused"},
        *replace("left-kg", "5"),
        {"click": "#left-save"},
        {"wait": f"{said('left-msg', 'Sisa berat disimpan.')} && {by_id('left-now')}.textContent.startsWith('Sisa 5 kg dari 23,5 kg')",
         "what": "Sisa berat saved"},
        *replace("f-details", LIVE_DETAILS),
        {"click": "#save"},
        {"wait": said("edit-msg", "Perubahan tersimpan dan langsung tampil."), "what": "a live change saved"},
        {"click": "#close-open"},
        {"wait": f"{by_id('confirm-dialog')}.open && {by_id('confirm-text')}.textContent === {json.dumps(CLOSE_CONFIRM)}"
                 f" && {by_id('confirm-yes')}.textContent === 'Tutup jastip'", "what": "the question before closing"},
        {"shoot": "close-confirm", "widths": [360]},
        {"click": "#confirm-yes"},
        {"wait": f"!{by_id('confirm-dialog')}.open && {said('edit-msg', 'Jastip ditutup. Kontak Anda sudah dihapus.')}",
         "what": "closed"},
        {"toggle": {"path": "/saya", "ready": mine_ready}},
    ]
    return {
        "proxy": {WEB_HOST: WEB_PORT, SSO_HOST: SSO_PORT},
        "app": PUBLIC_URL,
        "sso": ENDPOINT,
        "dir": str(shots),
        "widths": list(WIDTHS),
        "themes": list(THEMES),
        # A member's page asks for the review list once; only the board may.
        # "Sisa berat" over the maximum is refused by the server (400).
        "allow": ["^/api/review 403$", "^/api/posts/\\d+/left 400$"],
        "people": [
            {"user": logins["poster"], "width": 360, "steps": poster},
            {"user": logins["board"], "steps": reviewer},
            {"user": logins["seeker"], "width": 360, "steps": seeker},
            {"user": logins["poster"], "width": 360, "steps": author},
        ],
    }


# ------------------------------------------------------------------ tests --
class JastipTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cleanup()
        docker("network", "create", NET)
        docker("run", "-d", "--name", DB, "--network", NET, "--network-alias", DB_HOST, "-e", "POSTGRES_PASSWORD", PG_IMAGE,
               env={**os.environ, "POSTGRES_PASSWORD": S.pg_password})
        # The fake Discord webhook: fakes.mjs in the jastip image's own Node
        # (no packages), the service on 8080 as discord.test, the control
        # port on the host.
        start_container(FAKES, JASTIP_IMAGE, {"FAKES_PORT": "8080", "FAKES_CONTROL_PORT": "8025"}, FAKES_PORT, "discord.test",
                        container_port=8025, extra=["-v", f"{FAKES_TOOL}:/fake/fakes.mjs:ro", "--entrypoint", "node"],
                        command=["/fake/fakes.mjs"])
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
        wait_for(FAKES, "fakes ready on 8080 and 8025")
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

    def test_02_api_resources_and_permissions(self) -> None:
        """Both resources the app uses, with every permission logto.yaml
        lists for them."""
        env = yaml_to_dict((APP_DIR / "deploy" / "env.yaml").read_text())
        S.apps_resource, S.review_resource = env["APPS_RESOURCE"], env["REVIEW_RESOURCE"]
        self.assertNotEqual(S.apps_resource, S.review_resource)
        wanted = {r["indicator"]: r for r in logto_config()["resources"]}
        self.assertIn(WRITE, [p["name"] for p in wanted[S.apps_resource]["permissions"]])
        self.assertEqual(wanted[S.review_resource]["name"], "PPI Jastip review")
        self.assertEqual([p["name"] for p in wanted[S.review_resource]["permissions"]], [REVIEW])
        for indicator in (S.apps_resource, S.review_resource):
            resource = mgmt("POST", "/resources", {"name": wanted[indicator]["name"], "indicator": indicator})
            S.resource_ids[indicator] = resource["id"]  # type: ignore[index]
            for permission in wanted[indicator]["permissions"]:
                scope = mgmt("POST", f"/resources/{resource['id']}/scopes",  # type: ignore[index]
                             {"name": permission["name"], "description": f"Test {permission['name']}"})
                S.scopes[f"{indicator} {permission['name']}"] = scope["id"]  # type: ignore[index]

    def test_03_roles_as_in_logto_yaml(self) -> None:
        """Every member role may use the app (app:jastip); only the board
        may review (jastip:review)."""
        roles = {r["name"]: r for r in logto_config()["roles"]}
        self.assertEqual(sorted(roles), sorted(ROLES))
        for name in ROLES:
            perms = roles[name].get("permissions", {})
            self.assertIn(WRITE, perms.get(S.apps_resource, []), f"{name} must be able to use Jastip Market")
            if name == "board":
                self.assertEqual(perms.get(S.review_resource), [REVIEW])
            else:
                self.assertFalse(perms.get(S.review_resource), f"{name} must not review")
            scope_ids = [S.scopes[f"{indicator} {p}"] for indicator in (S.apps_resource, S.review_resource)
                         for p in perms.get(indicator, [])]
            role = mgmt("POST", "/roles", {"name": name, "description": f"Fake {name} role", "type": "User", "scopeIds": scope_ids})
            S.roles[name] = role["id"]  # type: ignore[index]

    def test_04_single_page_apps(self) -> None:
        wanted = next(a for a in logto_config()["applications"] if a["name"] == "PPI Jastip")
        self.assertEqual(wanted["type"], "SPA")
        self.assertEqual(wanted["redirectUris"], ["https://jastip.ppiirlandia.com/callback"])
        self.assertEqual(wanted["postLogoutRedirectUris"], ["https://jastip.ppiirlandia.com/"])

        def spa(name: str) -> str:
            app = mgmt("POST", "/applications", {
                "name": name,
                "type": "SPA",
                "oidcClientMetadata": {"redirectUris": [f"{PUBLIC_URL}/callback"], "postLogoutRedirectUris": [f"{PUBLIC_URL}/"]},
                # Test only (see module docstring). Off in production.
                "customClientMetadata": {"allowTokenExchange": True, "alwaysIssueRefreshToken": True},
            })
            return app["id"]  # type: ignore[index,return-value]

        S.app_id = spa("PPI Jastip")
        S.other_spa_id = spa("Some other app")

    def test_05_fake_members(self) -> None:
        for user, role, name in PEOPLE:
            profile = {"username": user.replace("-", "_") + "_" + secrets.token_hex(2)}
            if name:
                profile["name"] = name
            created = mgmt("POST", "/users", profile)
            S.users[user] = created["id"]  # type: ignore[index]
            if role:
                mgmt("POST", f"/users/{S.users[user]}/roles", {"roleIds": [S.roles[role]]})

    def test_06_database_as_the_admin_session_sets_it_up(self) -> None:
        """jastip.sql as role logto, twice (safe to run again), then the
        password the admin would reset in the Neon console."""
        for i in range(2):
            res = psql((SSO_DIR / "sql" / "jastip.sql").read_text())
            self.assertIn("Done: the jastip tables are ready", res.stdout)
            if i == 1:
                self.assertIn("Role ppi_jastip exists; keeping its password.", res.stderr)
        psql("alter role ppi_jastip password :'pw';\n", {"pw": S.app_db_password})
        role = rows("select rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolinherit, rolreplication, rolconnlimit "
                    "from pg_roles where rolname = 'ppi_jastip'")
        self.assertEqual(role, [{"rolsuper": False, "rolcreatedb": False, "rolcreaterole": False, "rolbypassrls": False,
                                 "rolinherit": False, "rolreplication": False, "rolconnlimit": 3}])
        self.assertEqual(rows("select roleid::regrole::text from pg_auth_members where member = 'ppi_jastip'::regrole"), [])
        self.assertEqual(rows("select table_name from information_schema.tables "
                              "where table_schema = 'jastip' and table_type = 'BASE TABLE' order by 1"),
                         [{"table_name": t} for t in ("changes", "contact_counts", "contacts", "decisions", "posts", "reports")])
        # The app's role never reads a table directly, not even the contacts.
        denied = psql("set role ppi_jastip; select count(*) from jastip.contacts;\n", user="postgres", check=False)
        self.assertNotEqual(denied.returncode, 0)
        self.assertIn("permission denied", denied.stderr)

    # ------------------------------------------- first deploy, no app ID --
    def test_07_before_the_app_id_is_set_the_api_is_not_ready(self) -> None:
        """The first Release run deploys before the admin sets
        JASTIP_APP_ID: the page loads, the API answers not_ready."""
        start_app(JASTIP_APP_ID=None)  # type: ignore[arg-type]
        self.assertIn('"signIn":false', logs(WEB))
        status, _, body = web("/")
        self.assertEqual(status, 200)
        self.assertIn(b'<script type="module" src="/app.js">', body)
        for path, method in (("/api/me", "GET"), ("/api/posts", "GET"), ("/api/posts", "POST"), ("/api/review", "GET"),
                             ("/api/posts/1/submit", "POST"), ("/api/review/1/decide", "POST"), ("/api/market", "GET"),
                             ("/api/market/1/contact", "POST"), ("/api/cities?q=Dub", "GET")):
            status, _, answer = api(None, path, method=method)
            self.assertEqual((status, answer), (503, {"error": "not_ready"}), path)
        status, _, body = web("/config.json")
        self.assertIsNone(json.loads(body)["appId"])

    def test_08_app_starts_with_sign_in(self) -> None:
        start_app()
        self.assertIn('"signIn":true', logs(WEB))

    # ------------------------------------------------------ access rules --
    def test_10_every_member_role_may_use_it(self) -> None:
        for user in WRITERS:
            jwt = token(user)
            self.assertIn(WRITE, claims(jwt)["scope"].split(), user)
            self.assertNotIn(REVIEW, claims(jwt)["scope"].split(), user)
            status, _, body = api(jwt)
            self.assertEqual((status, sorted(body)), (200, ["name"]), user)  # type: ignore[arg-type]
        self.assertEqual(call("fake-student", "/api/me"), (200, {"name": "Fake Pembuka Siswa"}))
        self.assertEqual(call("fake-tanpa-nama", "/api/me"), (200, {"name": None}))
        self.assertEqual(call("fake-student", "/api/posts"), (200, {"posts": []}))
        self.assertEqual(call("fake-student", "/api/market"), (200, {"posts": []}))

    def test_11_no_app_permission_is_refused(self) -> None:
        """Signed in without a role: no app:jastip in the token, 403 on every
        route; nothing is stored."""
        jwt = member_token("fake-tanpa-peran")
        self.assertNotIn(WRITE, claims(jwt).get("scope", "").split())
        for path, method, payload in (("/api/me", "GET", None), ("/api/posts", "GET", None),
                                      ("/api/posts", "POST", {"fields": fields()}), ("/api/posts/1", "GET", None),
                                      ("/api/posts/1", "PUT", {"rev": 1, "fields": fields()}), ("/api/posts/1", "DELETE", None),
                                      ("/api/posts/1/submit", "POST", {"rev": 1, "customs": True, "consent": True}),
                                      ("/api/posts/1/left", "POST", {"leftKg": "1"}), ("/api/posts/1/close", "POST", None),
                                      ("/api/market", "GET", None), ("/api/market/1", "GET", None),
                                      ("/api/market/1/contact", "POST", None), ("/api/market/1/report", "POST", {"reason": "scam"}),
                                      ("/api/cities?q=Dub", "GET", None)):
            status, _, body = api(jwt, path, payload, method=method)
            self.assertEqual((status, body), (403, {"error": "forbidden"}), f"{method} {path}")
        self.assertEqual(count("select 1 from jastip.posts"), 0)

    def test_12_review_needs_jastip_review(self) -> None:
        """The review API takes only a token for REVIEW_RESOURCE with
        jastip:review: the board's. Other members' review tokens carry no
        permission (403); a writing token is for another audience (401)."""
        jwt = token("fake-board-1", review=True)
        self.assertEqual(claims(jwt)["aud"], S.review_resource)
        self.assertIn(REVIEW, claims(jwt)["scope"].split())
        self.assertEqual(board("fake-board-1", "/api/review"), (200, {"waiting": [], "reported": [], "changed": []}))
        routes = (("/api/review", "GET", None), ("/api/review/1", "GET", None),
                  ("/api/review/1/decide", "POST", {"decision": "approved"}),
                  ("/api/review/1/takedown", "POST", {"reason": "Fake alasan yang cukup panjang"}),
                  ("/api/review/1/handled", "POST", None), ("/api/review/1/seen", "POST", None))
        for user in ("fake-student", "fake-alumni", "fake-alumni-network", "fake-it"):
            member_review = token(user, review=True)
            self.assertNotIn(REVIEW, claims(member_review).get("scope", "").split(), user)
            for path, method, payload in routes:
                status, _, body = api(member_review, path, payload, method=method)
                self.assertEqual((status, body), (403, {"error": "forbidden"}), f"{user} {method} {path}")
        for path, method, payload in routes:
            status, _, body = api(token("fake-board-1"), path, payload, method=method)
            self.assertEqual((status, body), (401, {"error": "unauthorized"}), f"writing token on {path}")
        # And the review token is not a writing token.
        self.assertEqual(api(jwt, "/api/me")[0], 401)
        self.assertEqual(api(jwt, "/api/posts", {"fields": fields()}, method="POST")[0], 401)

    def test_13_tokens_for_other_apps_and_no_token_are_refused(self) -> None:
        other = member_token("fake-student", client_id=S.other_spa_id)
        self.assertIn(WRITE, claims(other)["scope"].split())
        self.assertEqual(api(other)[0], 401)
        other_review = member_token("fake-board-1", REVIEW, S.review_resource, client_id=S.other_spa_id)
        self.assertEqual(api(other_review, "/api/review")[0], 401)
        self.assertEqual(api(S.mgmt_token)[0], 401)
        self.assertEqual(api("not.a.token")[0], 401)
        status, headers, body = api(None)
        self.assertEqual((status, body), (401, {"error": "unauthorized"}))
        self.assertEqual(headers.get("www-authenticate"), "Bearer")
        for path, method in (("/api/posts", "POST"), ("/api/review", "GET"), ("/api/market", "GET"),
                             ("/api/market/1/contact", "POST"), ("/api/cities?q=Dub", "GET")):
            self.assertEqual(api(None, path, method=method)[0], 401, path)
        self.assertEqual(api(None, headers={"Cookie": "token=fake"})[0], 401, "cookies are never read")
        self.assertEqual(api(None, headers={"Authorization": f"Basic {base64.b64encode(b'a:b').decode()}"})[0], 401)

    def test_14_another_site_cannot_write(self) -> None:
        for path, method, payload, review_token in (("/api/posts", "POST", {"fields": fields()}, False),
                                                    ("/api/posts/1", "PUT", {"rev": 1, "fields": fields()}, False),
                                                    ("/api/posts/1", "DELETE", None, False),
                                                    ("/api/posts/1/submit", "POST", {"rev": 1}, False),
                                                    ("/api/posts/1/left", "POST", {"leftKg": "1"}, False),
                                                    ("/api/posts/1/close", "POST", None, False),
                                                    ("/api/market/1/contact", "POST", None, False),
                                                    ("/api/market/1/report", "POST", {"reason": "scam"}, False),
                                                    ("/api/review/1/decide", "POST", {"decision": "approved"}, True),
                                                    ("/api/review/1/takedown", "POST", {"reason": "Fake alasan panjang"}, True)):
            status, _, body = api("fake-board-1", path, payload, method=method, headers={"Origin": "http://evil.test"},
                                  review=review_token)
            self.assertEqual((status, body), (403, {"error": "wrong_origin"}), path)
        self.assertEqual(count("select 1 from jastip.posts"), 0)

    def test_15_routes_and_methods(self) -> None:
        for path in ("/api/nope", "/api", "/api/posts/1/publish", "/api/review/1/submit", "/api/market/1/close"):
            self.assertEqual(call("fake-student", path), (404, {"error": "not_found"}), path)
        for path, method, allow in (("/api/posts", "PATCH", "GET, HEAD, POST"), ("/api/me", "POST", "GET, HEAD"),
                                    ("/api/posts/1/submit", "GET", "POST"), ("/api/posts/1", "POST", "GET, HEAD, PUT, DELETE"),
                                    ("/api/review/1/decide", "GET", "POST"), ("/api/review", "DELETE", "GET, HEAD"),
                                    ("/api/market/1", "POST", "GET, HEAD"), ("/api/market/1/contact", "GET", "POST"),
                                    ("/api/cities", "POST", "GET, HEAD")):
            status, headers, body = api("fake-student", path, method=method)
            self.assertEqual((status, body, headers.get("allow")), (405, {"error": "method_not_allowed"}, allow), f"{method} {path}")
        for path in ("/api/posts/abc", "/api/posts/0", "/api/posts/999999", "/api/market/999999", "/api/market/abc"):
            self.assertEqual(call("fake-student", path), (404, {"error": "not_found"}), path)
        self.assertEqual(board("fake-board-1", "/api/review/999999"), (404, {"error": "not_found"}))

    # ------------------------------------------------- posts and checks --
    def test_20_city_search(self) -> None:
        """The city list (GeoNames in the image): from 2 letters, at most 10."""
        for q in ("", "x", "%20"):
            self.assertEqual(call("fake-student", f"/api/cities?q={q}"), (200, {"cities": []}), q)
        self.assertEqual(call("fake-student", "/api/cities"), (200, {"cities": []}))
        status, body = call("fake-student", "/api/cities?q=Cork")
        self.assertEqual((status, body), (200, {"cities": [{**CORK, "region": "Munster"}]}))
        self.assertIn(CORK["id"], ids(call("fake-student", "/api/cities?q=Cor")[1]["cities"]))  # type: ignore[index]
        self.assertEqual(len(call("fake-student", "/api/cities?q=Co")[1]["cities"]), 10)  # type: ignore[index]
        self.assertEqual(ids(call("fake-student", "/api/cities?q=dublin")[1]["cities"])[0], DUBLIN["id"])  # type: ignore[index]
        self.assertEqual(call("fake-student", "/api/cities?q=" + "a" * 61), (400, {"error": "bad_request", "reason": "q"}))

    def test_21_drafts_and_input_checks(self) -> None:
        # A draft needs only the two dates.
        status, body = paced("fake-student", "/api/posts", {"fields": {"receiveBy": day(10), "handover": day(20)}}, "POST")
        self.assertEqual(status, 201, body)
        draft = body["id"]  # type: ignore[index]
        got = mine("fake-student", draft)
        self.assertEqual(sorted(got), OWN_KEYS)
        self.assertEqual((got["status"], got["rev"], got["from"], got["to"], got["fee"], got["maxKg"], got["leftKg"],
                          got["whatsapp"], got["email"], got["authorName"], got["receiveBy"], got["handover"]),
                         ("draft", 1, None, None, None, None, None, None, None, None, day(10), day(20)))
        # Every field, with a phone number written with spaces.
        self.assertEqual(save("fake-student", draft, fields(whatsapp="+353 87 123 4567")), (200, {"rev": 2}))
        got = mine("fake-student", draft)
        self.assertEqual((got["from"], got["to"], got["fee"], got["maxKg"], got["leftKg"], got["details"], got["whatsapp"],
                          got["email"], got["changedAt"]),
                         (DUBLIN, JAKARTA, {"amount": 12.5, "currency": "EUR", "unit": "kg"}, 20, 20, DETAILS, PHONE, EMAIL, None))
        self.assertEqual(save("fake-student", draft, fields(fee={"amount": "150.000", "currency": "IDR", "unit": "item"},
                                                            maxKg="23,5", leftKg="10")), (200, {"rev": 3}))
        got = mine("fake-student", draft)
        self.assertEqual((got["fee"], got["maxKg"], got["leftKg"]), ({"amount": 150000, "currency": "IDR", "unit": "item"}, 23.5, 10))
        status, body = call("fake-student", "/api/posts")
        self.assertEqual(status, 200)
        self.assertEqual(ids(body["posts"]), [draft])  # type: ignore[index]
        self.assertEqual(sorted(body["posts"][0]), sorted(CARD_KEYS + ["updatedAt", "trimmed"]))  # type: ignore[index]

        # Wrong values: each refused with the page's own message, nothing saved.
        for change, wrong in (
            ({"to": CORK["id"]}, {"to": M["route"]}),
            ({"from": JAKARTA["id"]}, {"to": M["route"]}),
            ({"from": 999999999}, {"from": M["from"]}),
            ({"to": "Jakarta"}, {"to": M["to"]}),
            ({"receiveBy": day(-1)}, {"receiveBy": M["past"]}),
            ({"receiveBy": "kemarin"}, {"receiveBy": M["receiveBy"]}),
            ({"receiveBy": "", "handover": ""}, {"receiveBy": M["receiveBy"], "handover": M["handover"]}),
            ({"handover": day(5)}, {"handover": M["order"]}),
            ({"handover": day(400)}, {"handover": M["tooLate"]}),
            ({"fee": {"amount": "12,555", "currency": "EUR", "unit": "kg"}}, {"fee": M["feeEur"]}),
            ({"fee": {"amount": "150.000,50", "currency": "IDR", "unit": "kg"}}, {"fee": M["feeIdr"]}),
            ({"fee": {"amount": "10", "currency": "USD", "unit": "kg"}}, {"fee": M["feeEur"]}),
            ({"fee": {"amount": "10", "currency": "EUR", "unit": "box"}}, {"fee": M["feeEur"]}),
            ({"maxKg": "0,3"}, {"maxKg": M["maxKg"]}),
            ({"maxKg": "101"}, {"maxKg": M["maxKg"]}),
            ({"leftKg": "21"}, {"leftKg": M["leftKg"]}),
            ({"details": "x" * 1001}, {"details": M["details"]}),
            ({"whatsapp": "0871234567"}, {"whatsapp": M["whatsapp"]}),
            ({"email": "bukan-email"}, {"email": M["email"]}),
        ):
            status, body = save("fake-student", draft, fields(**change))
            self.assertEqual((status, body), (400, {"error": "invalid", "fields": wrong}), change)
        self.assertEqual(mine("fake-student", draft)["rev"], 3)

        # The shape of a request.
        for raw, kind, answer in ((b"{}", "text/plain", (415, {"error": "json_only"})),
                                  (b"{nope", "application/json", (400, {"error": "bad_request"})),
                                  (b'{"rev":1,"fields":"' + b"x" * 17000 + b'"}', "application/json", (413, {"error": "too_large"}))):
            status, _, body = api("fake-student", f"/api/posts/{draft}", method="PUT", raw=raw, headers={"Content-Type": kind})
            self.assertEqual((status, body), answer, kind)
        self.assertEqual(call("fake-student", f"/api/posts/{draft}", [], "PUT"), (400, {"error": "bad_request"}))
        self.assertEqual(call("fake-student", f"/api/posts/{draft}", {"rev": "x", "fields": fields()}, "PUT"),
                         (400, {"error": "bad_request", "reason": "rev"}))
        self.assertEqual(save("fake-student", draft, fields(), rev=1), (409, {"error": "changed"}))

        # Only the poster sees or changes a draft; it is not in the market.
        self.assertEqual(call("fake-alumni", f"/api/posts/{draft}"), (404, {"error": "not_found"}))
        self.assertEqual(call("fake-alumni", f"/api/posts/{draft}", {"rev": 3, "fields": fields()}, "PUT"), (404, {"error": "not_found"}))
        self.assertEqual(call("fake-alumni", f"/api/posts/{draft}", method="DELETE"), (404, {"error": "not_found"}))
        self.assertEqual(call("fake-alumni", f"/api/market/{draft}"), (404, {"error": "not_found"}))
        self.assertEqual(board("fake-board-1", f"/api/review/{draft}"), (404, {"error": "not_found"}))

        # At most 5 drafts.
        extra = [create("fake-student", {"receiveBy": day(10), "handover": day(20)}) for _ in range(4)]
        self.assertEqual(paced("fake-student", "/api/posts", {"fields": fields()}, "POST"), (429, {"error": "draft_limit"}))
        for post in extra:
            self.assertEqual(call("fake-student", f"/api/posts/{post}", method="DELETE"), (200, {"ok": True}))
        self.assertEqual(call("fake-student", f"/api/posts/{extra[0]}"), (404, {"error": "not_found"}))
        S.posts["draft"] = draft

    def test_22_send_withdraw_and_limits(self) -> None:
        # Sending needs both ticks and every field.
        incomplete = create("fake-alumni", {"receiveBy": day(10), "handover": day(20)})
        self.assertEqual(submit("fake-alumni", incomplete), (400, {"error": "invalid", "fields": {
            "from": M["from"], "to": M["to"], "fee": M["fee"], "maxKg": M["maxKg"], "contact": M["contact"]}}))
        self.assertEqual(call("fake-alumni", f"/api/posts/{incomplete}", method="DELETE"), (200, {"ok": True}))
        post = create("fake-alumni")
        for customs, consent in ((False, True), (True, False), (False, False)):
            self.assertEqual(submit("fake-alumni", post, customs, consent), (400, {"error": "invalid", "fields": {"ticks": M["ticks"]}}))
        self.assertEqual(call("fake-alumni", f"/api/posts/{post}/submit", {"rev": 1, "customs": "true", "consent": 1}, "POST"),
                         (400, {"error": "invalid", "fields": {"ticks": M["ticks"]}}))
        self.assertEqual(call("fake-alumni", f"/api/posts/{post}/submit", {"rev": 99, "customs": True, "consent": True}, "POST"),
                         (409, {"error": "changed"}))

        clear_alerts()
        status, body = submit("fake-alumni", post)
        self.assertEqual(status, 200, body)
        got = alerts()
        self.assertEqual(len(got), 1)
        self.assertEqual(got[0]["path"], urllib.parse.urlsplit(S.discord_url).path)
        self.assertTrue(got[0]["contentType"].startswith("application/json"))
        self.assertEqual(json.loads(got[0]["body"]), {"content": alert_line("submitted"), "allowed_mentions": {"parse": []}})
        got = mine("fake-alumni", post)
        self.assertEqual((got["status"], got["authorName"]), ("submitted", "Fake Pembuka Alumni"))
        self.assertIsNotNone(got["submittedAt"])
        self.assertEqual(rows("select notice_version, customs_ack_at is not null as customs, contact_consent_at is not null as consent "
                              "from jastip.posts where id = :'p'", {"p": str(post)}),
                         [{"notice_version": "1.11", "customs": True, "consent": True}])
        self.assertEqual(submit("fake-alumni", post), (409, {"error": "wrong_state"}))
        self.assertEqual(save("fake-alumni", post, fields(details="Fake keterangan diubah")), (409, {"error": "wrong_state"}))
        self.assertEqual(call("fake-alumni", f"/api/posts/{post}", method="DELETE"), (409, {"error": "wrong_state"}))
        self.assertNotIn(post, market_ids())
        self.assertEqual(call("fake-pencari", f"/api/market/{post}"), (404, {"error": "not_found"}))
        waiting = review_list()["waiting"]
        self.assertEqual(ids(waiting), [post])
        self.assertEqual((waiting[0]["daysLeft"], waiting[0]["own"], waiting[0]["status"]), (10, False, "submitted"))
        self.assertNotIn("authorName", waiting[0])

        # "Tarik kembali": a draft again, without the name and the ticks.
        status, body = call("fake-alumni", f"/api/posts/{post}/withdraw", method="POST")
        self.assertEqual(status, 200, body)
        got = mine("fake-alumni", post)
        self.assertEqual((got["status"], got["authorName"], [d["decision"] for d in got["decisions"]]),
                         ("draft", None, ["submitted", "withdrawn"]))
        self.assertEqual(call("fake-alumni", f"/api/posts/{post}/withdraw", method="POST"), (409, {"error": "wrong_state"}))
        self.assertEqual(review_list()["waiting"], [])

        # At most 3 open posts (sent or in the market) per member.
        open_posts = [post, create("fake-alumni"), create("fake-alumni")]
        for p in open_posts:
            self.assertEqual(submit("fake-alumni", p)[0], 200)
        fourth = create("fake-alumni")
        self.assertEqual(submit("fake-alumni", fourth), (429, {"error": "open_limit"}))
        for p in open_posts[1:]:
            self.assertEqual(call("fake-alumni", f"/api/posts/{p}/withdraw", method="POST")[0], 200)
            self.assertEqual(call("fake-alumni", f"/api/posts/{p}", method="DELETE"), (200, {"ok": True}))
        self.assertEqual(call("fake-alumni", f"/api/posts/{fourth}", method="DELETE"), (200, {"ok": True}))

        # A member without a name cannot be shown, so cannot send.
        nameless = create("fake-tanpa-nama")
        self.assertEqual(submit("fake-tanpa-nama", nameless), (409, {"error": "no_name"}))
        S.posts["waiting"] = post

    def test_23_board_decisions(self) -> None:
        post = S.posts["waiting"]
        # Never on one's own post (the board may read it).
        own = sent("fake-board-1")
        self.assertEqual(decide("fake-board-1", own, "approved"), (403, {"error": "own_post"}))
        status, body = board("fake-board-1", f"/api/review/{own}")
        self.assertEqual((status, body["own"]), (200, True))  # type: ignore[index]
        self.assertEqual(decide("fake-board-1", post, "maybe"), (400, {"error": "bad_request", "reason": "decision"}))
        for reason in (None, "", "pendek", "x" * 1001):
            self.assertEqual(decide("fake-board-1", post, "revision", reason), (400, {"error": "invalid", "fields": {"reason": M["reason"]}}))
        self.assertEqual(decide("fake-board-1", post, "rejected"), (400, {"error": "invalid", "fields": {"reason": M["reason"]}}))

        # "Perlu revisi": the poster changes and sends again (ticks again).
        why = "Fake alasan: tanggal serah perlu dicek lagi."
        self.assertEqual(decide("fake-board-1", post, "revision", why), (200, {"ok": True}))
        got = mine("fake-alumni", post)
        self.assertEqual((got["status"], got["authorName"], got["decisions"][-1]["decision"], got["decisions"][-1]["reason"]),
                         ("revision", None, "revision", why))
        self.assertNotIn("by", got["decisions"][-1])
        self.assertEqual(decide("fake-board-2", post, "approved"), (409, {"error": "wrong_state"}))
        self.assertEqual(save("fake-alumni", post, fields(handover=day(21)))[0], 200)
        self.assertEqual(submit("fake-alumni", post)[0], 200)
        self.assertEqual(decide("fake-board-2", post, "approved"), (200, {"ok": True}))
        self.assertEqual(decide("fake-board-1", post, "approved"), (409, {"error": "wrong_state"}))

        # In the market at once: the card, the details and the name, never
        # the contact.
        self.assertIn(post, market_ids())
        status, body = call("fake-pencari", f"/api/market/{post}")
        self.assertEqual(status, 200)
        self.assertEqual(sorted(body), MARKET_KEYS)  # type: ignore[arg-type]
        self.assertEqual((body["authorName"], body["own"], body["reported"], body["details"], body["status"]),  # type: ignore[index]
                         ("Fake Pembuka Alumni", False, False, DETAILS, "approved"))
        status, body = call("fake-alumni", f"/api/market/{post}")
        self.assertEqual((status, body["own"]), (200, True))  # type: ignore[index]
        status, body = board("fake-board-1", f"/api/review/{post}")
        self.assertEqual(status, 200)
        self.assertNotIn("whatsapp", body)
        self.assertNotIn("email", body)
        self.assertEqual((body["hasWhatsapp"], body["hasEmail"], body["inMarket"], body["posterActive"]),  # type: ignore[index]
                         (True, True, True, True))
        self.assertEqual([(d["decision"], d["by"]) for d in body["decisions"]],  # type: ignore[index]
                         [("submitted", "poster"), ("withdrawn", "poster"), ("submitted", "poster"),
                          ("revision", "Fake Pengurus Satu"), ("submitted", "poster"), ("approved", "Fake Pengurus Dua")])

        # "Ditolak": never shown, so the contact goes at once.
        self.assertEqual(decide("fake-board-2", own, "rejected", "Fake alasan: barang ini tidak boleh dibawa."), (200, {"ok": True}))
        self.assertEqual(contacts(own), 0)
        got = mine("fake-board-1", own)
        self.assertEqual((got["status"], got["whatsapp"], got["email"], got["authorName"]), ("rejected", None, None, None))
        self.assertNotIn(own, market_ids())
        S.posts["live"] = post

    def test_24_live_changes_and_sisa_berat(self) -> None:
        post = S.posts["live"]
        for left in ("25", "abc", "1,25", "-1", ""):
            self.assertEqual(paced("fake-alumni", f"/api/posts/{post}/left", {"leftKg": left}, "POST"),
                             (400, {"error": "invalid", "fields": {"leftKg": M["leftKg"]}}), left)
        status, body = paced("fake-alumni", f"/api/posts/{post}/left", {"leftKg": "7,5"}, "POST")
        self.assertEqual(status, 200, body)
        card = next(p for p in call("fake-pencari", "/api/market")[1]["posts"] if p["id"] == post)  # type: ignore[index]
        self.assertEqual((card["leftKg"], card["maxKg"]), (7.5, 20))
        self.assertIsNotNone(card["leftUpdatedAt"])
        self.assertEqual(paced("fake-pencari", f"/api/posts/{post}/left", {"leftKg": "1"}, "POST"), (404, {"error": "not_found"}))

        # A live post must stay complete: a contact is needed.
        self.assertEqual(save("fake-alumni", post, fields(handover=day(21), leftKg="7,5", whatsapp="", email="")),
                         (400, {"error": "invalid", "fields": {"contact": M["contact"]}}))
        self.assertEqual(save("fake-alumni", post, fields(handover=day(21), leftKg="7,5", maxKg="")),
                         (400, {"error": "invalid", "fields": {"maxKg": M["maxKg"]}}))
        # A change after approval shows at once and is marked for the board.
        self.assertEqual(save("fake-alumni", post, fields(handover=day(22), leftKg="7,5", details="Fake keterangan setelah tayang.",
                                                          whatsapp="+353870000001"))[0], 200)
        got = mine("fake-alumni", post)
        self.assertEqual((got["status"], got["handover"], got["whatsapp"], got["leftKg"]), ("approved", day(22), "+353870000001", 7.5))
        self.assertIsNotNone(got["changedAt"])
        self.assertIn(post, ids(review_list()["changed"]))
        status, body = board("fake-board-1", f"/api/review/{post}")
        changes = {c["field"]: c for c in body["changes"]}  # type: ignore[index]
        self.assertEqual(sorted(changes), ["contact", "details", "handover"])
        self.assertEqual((changes["handover"]["old"], changes["handover"]["new"]), (day(21), day(22)))
        self.assertEqual((changes["contact"]["old"], changes["contact"]["new"]), (None, None), "contacts are never copied")
        self.assertEqual(board("fake-board-1", f"/api/review/{post}/seen", method="POST"), (200, {"ok": True}))
        self.assertNotIn(post, ids(review_list()["changed"]))

    def test_25_reports_and_takedown(self) -> None:
        post = S.posts["live"]
        self.assertEqual(call("fake-alumni", f"/api/market/{post}/report", {"reason": "scam"}, "POST"), (403, {"error": "own_post"}))
        self.assertEqual(call("fake-pelapor", f"/api/market/{post}/report", {"reason": "nope"}, "POST"),
                         (400, {"error": "invalid", "fields": {"reason": M["reportReason"]}}))
        self.assertEqual(call("fake-pelapor", f"/api/market/{post}/report", {"reason": "scam", "note": "x" * 501}, "POST"),
                         (400, {"error": "invalid", "fields": {"note": M["note"]}}))
        clear_alerts()
        note = "Fake catatan laporan: minta bayar di muka."
        self.assertEqual(call("fake-pelapor", f"/api/market/{post}/report", {"reason": "scam", "note": note}, "POST"), (200, {"ok": True}))
        self.assertEqual([json.loads(a["body"]) for a in alerts()], [{"content": alert_line("report"), "allowed_mentions": {"parse": []}}])
        self.assertEqual(call("fake-pelapor", f"/api/market/{post}/report", {"reason": "other"}, "POST"), (409, {"error": "already_reported"}))
        self.assertTrue(call("fake-pelapor", f"/api/market/{post}")[1]["reported"])  # type: ignore[index]
        reported = review_list()["reported"]
        self.assertEqual([(p["id"], p["reports"]) for p in reported], [(post, 1)])
        status, body = board("fake-board-1", f"/api/review/{post}")
        self.assertEqual([(r["reason"], r["note"], r["handled"]) for r in body["reports"]], [("scam", note, False)])  # type: ignore[index]
        self.assertNotIn(S.users["fake-pelapor"], json.dumps(body), "never who reported")
        self.assertEqual(board("fake-board-1", f"/api/review/{post}/handled", method="POST"), (200, {"handled": 1}))
        self.assertEqual(board("fake-board-1", f"/api/review/{post}/handled", method="POST"), (200, {"handled": 0}))
        self.assertEqual(review_list()["reported"], [])

        # "Turunkan": final, with a reason; the contact goes at once.
        for reason in (None, "pendek"):
            payload = {} if reason is None else {"reason": reason}
            self.assertEqual(board("fake-board-1", f"/api/review/{post}/takedown", payload, "POST"),
                             (400, {"error": "invalid", "fields": {"reason": M["reason"]}}))
        why = "Fake alasan: dilaporkan meminta pembayaran di muka."
        self.assertEqual(board("fake-board-1", f"/api/review/{post}/takedown", {"reason": why}, "POST"), (200, {"ok": True}))
        self.assertEqual(contacts(post), 0)
        self.assertEqual(rows("select state, author_name from jastip.posts where id = :'p'", {"p": str(post)}),
                         [{"state": "removed", "author_name": None}])
        self.assertNotIn(post, market_ids())
        self.assertEqual(call("fake-pencari", f"/api/market/{post}"), (404, {"error": "not_found"}))
        self.assertEqual(call("fake-pencari", f"/api/market/{post}/contact", method="POST"), (404, {"error": "not_found"}))
        got = mine("fake-alumni", post)
        self.assertEqual((got["status"], got["whatsapp"], got["email"], got["decisions"][-1]["reason"]), ("removed", None, None, why))
        self.assertEqual(board("fake-board-2", f"/api/review/{post}/takedown", {"reason": why}, "POST"), (409, {"error": "wrong_state"}))
        self.assertEqual(call("fake-alumni", f"/api/posts/{post}/close", method="POST"), (409, {"error": "wrong_state"}))

    def test_26_daily_limits_and_closing(self) -> None:
        """20 contacts and 5 reports a day per member; "Tutup jastip" deletes
        the contact at once."""
        posts = [live("fake-pembuka-a", fields(receiveBy=day(12 + i), handover=day(25))) for i in range(3)]
        posts += [live("fake-pembuka-b", fields(receiveBy=day(15 + i), handover=day(25)), by="fake-board-2") for i in range(2)]
        first = posts[0]
        status, body = call("fake-pembuka-a", f"/api/market/{first}/contact", method="POST")
        self.assertEqual((status, body), (200, {"name": "Fake Pembuka A", "whatsapp": PHONE, "email": EMAIL, "left": None}),
                         "one's own post is not counted")
        for n in range(20):
            status, body = call("fake-pencari", f"/api/market/{first}/contact", method="POST")
            self.assertEqual((status, body), (200, {"name": "Fake Pembuka A", "whatsapp": PHONE, "email": EMAIL, "left": 19 - n}))
        self.assertEqual(call("fake-pencari", f"/api/market/{posts[1]}/contact", method="POST"), (429, {"error": "contact_limit"}))
        self.assertEqual(rows("select n from jastip.contact_counts where account_id = :'u'", {"u": S.users["fake-pencari"]}), [{"n": 20}])

        # fake-pelapor reported once in test_25: 4 more today, then no more.
        for post in posts[:4]:
            self.assertEqual(call("fake-pelapor", f"/api/market/{post}/report", {"reason": "wrong"}, "POST"), (200, {"ok": True}))
        self.assertEqual(call("fake-pelapor", f"/api/market/{posts[4]}/report", {"reason": "wrong"}, "POST"), (429, {"error": "report_limit"}))
        for post in posts[:4]:
            self.assertEqual(board("fake-board-1", f"/api/review/{post}/handled", method="POST"), (200, {"handled": 1}))

        # "Tutup jastip": only by the poster, final.
        self.assertEqual(call("fake-pembuka-b", f"/api/posts/{first}/close", method="POST"), (404, {"error": "not_found"}))
        for who, post in [("fake-pembuka-a", p) for p in posts[:3]] + [("fake-pembuka-b", p) for p in posts[3:]]:
            self.assertEqual(call(who, f"/api/posts/{post}/close", method="POST"), (200, {"ok": True}))
            self.assertEqual(contacts(post), 0)
            self.assertNotIn(post, market_ids())
        got = mine("fake-pembuka-a", first)
        self.assertEqual((got["status"], got["whatsapp"], got["authorName"]), ("closed", None, None))
        self.assertIsNotNone(got["closedAt"])
        self.assertEqual(call("fake-pembuka-a", f"/api/posts/{first}/close", method="POST"), (409, {"error": "wrong_state"}))
        self.assertEqual(save("fake-pembuka-a", first, fields()), (409, {"error": "wrong_state"}))
        self.assertEqual(paced("fake-pembuka-a", f"/api/posts/{first}/left", {"leftKg": "1"}, "POST"), (409, {"error": "wrong_state"}))
        # A closed post may be deleted from the history.
        self.assertEqual(call("fake-pembuka-a", f"/api/posts/{first}", method="DELETE"), (200, {"ok": True}))

    def test_27_soonest_first_and_a_failed_alert(self) -> None:
        """Waiting posts by the nearest "Terima barang sampai" first, with
        the days left; an alert Discord refuses is logged, the post is sent."""
        later = sent("fake-pembuka-b", fields(receiveBy=day(8), handover=day(9)))
        fake("/discord/fail", "POST", {"count": 1})
        clear_alerts()
        soon = create("fake-pembuka-b", fields(receiveBy=day(2), handover=day(4)))
        self.assertEqual(submit("fake-pembuka-b", soon)[0], 200)
        self.assertEqual(alerts(), [])
        wait_until(lambda: '"event":"alert_failed"' in logs(WEB), "alert_failed in the log")
        waiting = review_list()["waiting"]
        self.assertEqual([(p["id"], p["daysLeft"]) for p in waiting if p["id"] in (soon, later)], [(soon, 2), (later, 8)])
        self.assertLess(ids(waiting).index(soon), ids(waiting).index(later))
        for post in (soon, later):
            self.assertEqual(call("fake-pembuka-b", f"/api/posts/{post}/withdraw", method="POST")[0], 200)
            self.assertEqual(call("fake-pembuka-b", f"/api/posts/{post}", method="DELETE"), (200, {"ok": True}))

    def test_30_deleting_an_account(self) -> None:
        """Logto deletes the user row: every post of the account, its
        contacts and history go with it (privacy notice v1.11)."""
        post = live("fake-pergi")
        draft = create("fake-pergi")
        status, body = call("fake-pelapor", f"/api/market/{post}/contact", method="POST")
        self.assertEqual((status, body["name"]), (200, "Fake Akan Pergi"))  # type: ignore[index]
        self.assertEqual(contacts(post), 1)
        delete_account("fake-pergi")
        for table, column in (("posts", "id"), ("contacts", "post_id"), ("decisions", "post_id"), ("changes", "post_id")):
            self.assertEqual(count(f"select 1 from jastip.{table} where {column} in (:'a', :'b')", {"a": str(post), "b": str(draft)}), 0, table)
        self.assertNotIn(post, market_ids())
        self.assertEqual(call("fake-pencari", f"/api/market/{post}"), (404, {"error": "not_found"}))
        # The old token still verifies, but the account is gone.
        self.assertEqual(call("fake-pergi", "/api/me"), (403, {"error": "no_account"}))
        self.assertEqual(paced("fake-pergi", "/api/posts", {"fields": fields()}, "POST"), (403, {"error": "no_account"}))
        self.assertEqual(call("fake-pergi", "/api/market"), (403, {"error": "no_account"}))

    def test_31_losing_the_role_leaves_the_market_at_once(self) -> None:
        post = live("fake-lepas", fields(receiveBy=day(11)))
        waiting = sent("fake-lepas", fields(receiveBy=day(13)))
        self.assertIn(post, market_ids())
        self.assertIn(waiting, ids(review_list()["waiting"]))
        mgmt("DELETE", f"/users/{S.users['fake-lepas']}/roles/{S.roles['student']}")
        self.assertNotIn(post, market_ids())
        self.assertEqual(call("fake-pencari", f"/api/market/{post}"), (404, {"error": "not_found"}))
        self.assertEqual(call("fake-pencari", f"/api/market/{post}/contact", method="POST"), (404, {"error": "not_found"}))
        self.assertNotIn(waiting, ids(review_list()["waiting"]))
        self.assertEqual(decide("fake-board-1", waiting, "approved"), (409, {"error": "wrong_state"}))
        status, body = board("fake-board-1", f"/api/review/{post}")
        self.assertEqual((status, body["inMarket"], body["posterActive"]), (200, False, False))  # type: ignore[index]
        # With the role back, the post is in the market again.
        mgmt("POST", f"/users/{S.users['fake-lepas']}/roles", {"roleIds": [S.roles["student"]]})
        self.assertIn(post, market_ids())

    # ----------------------------------------------------------- design --
    def test_65_design_files(self) -> None:
        """The design foundation from assets/ui, the official logo and the
        Lucide icons, served by the image exactly as in the repo."""
        for path, kind, source in (
            ("/ui/ppi.css", "text/css; charset=utf-8", ASSETS_DIR / "ui" / "ppi.css"),
            ("/ui/theme.js", "text/javascript; charset=utf-8", ASSETS_DIR / "ui" / "theme.js"),
            ("/ui/fonts/inter-400.woff2", "font/woff2", ASSETS_DIR / "ui" / "fonts" / "inter-400.woff2"),
            ("/ui/fonts/dm-sans-700.woff2", "font/woff2", ASSETS_DIR / "ui" / "fonts" / "dm-sans-700.woff2"),
            ("/brand/ppi-logo-main.svg", "image/svg+xml", ASSETS_DIR / "brand" / "ppi-logo-main.svg"),
            ("/icons/plane.svg", "image/svg+xml", APP_DIR / "web" / "icons" / "plane.svg"),
            ("/icons/luggage.svg", "image/svg+xml", APP_DIR / "web" / "icons" / "luggage.svg"),
        ):
            status, headers, body = web(path)
            self.assertEqual((status, headers["content-type"]), (200, kind), path)
            self.assertEqual(body, source.read_bytes(), path)
            self.assertEqual(headers["x-content-type-options"], "nosniff", path)
        self.assertEqual(web("/brand/ppi-logo-main.svg")[1]["content-security-policy"], LOGO_CSP)
        for path in ("/ui/README.md", "/ui/fonts/SHA256SUMS", "/ui/", "/ui/../web/index.html", "/icons/LICENSE-lucide.txt",
                     "/icons/../server/index.js", "/web/rules.js", "/rules.js", "/server/index.js", "/package.json",
                     "/dist/app.js", "/data/cities.tsv", "/cities.tsv", "/brand/ppi-logo-main-email.png"):
            self.assertEqual(web(path)[0], 404, path)
        status, headers, body = web("/")
        html = body.decode()
        order = [html.index(s) for s in ('<script src="/ui/theme.js">', '<link rel="stylesheet" href="/ui/ppi.css">',
                                         '<link rel="stylesheet" href="/style.css">')]
        self.assertEqual(order, sorted(order))
        self.assertIn('<a class="brand" href="/"><img src="/brand/ppi-logo-main.svg" alt="PPI Irlandia" width="27" height="40"></a>', html)
        self.assertIn('<meta name="robots" content="noindex">', html)
        # The approved texts (board decision, 27 Dec 2026): the two ticks,
        # the safety text and the GeoNames credit; no rules page, no photos.
        self.assertIn(f'<label for="tick-customs">{CUSTOMS}</label>', html)
        self.assertIn(f'<label for="tick-consent">{CONSENT}</label>', html)
        self.assertIn(SAFETY, html)
        self.assertIn('<p class="container credit">Daftar kota: <a href="https://www.geonames.org/" rel="noopener noreferrer">GeoNames</a>, '
                      '<a href="https://creativecommons.org/licenses/by/4.0/" rel="noopener noreferrer">CC BY 4.0</a></p>', html)
        self.assertNotIn('type="file"', html)

    def test_66_every_screen_in_chrome_both_themes(self) -> None:
        """Jastip Market in headless Chrome (screens.mjs): made-up members
        sign in through Logto's own page and post, review, find, contact,
        report and close as people would, the poster and the seeker on a
        phone-sized screen. The run fails on any CSP violation, console error
        or failed request on the app's origin; every screen is measured as
        docs/design.md section 10 can be measured. Screenshots go to
        $SCREENSHOTS (CI keeps them)."""
        found = subprocess.run(["node", str(SCREENS_TOOL), "--chrome"], capture_output=True, text=True, timeout=60)
        if found.returncode == 3 and os.environ.get("CI") != "true":
            self.skipTest("no Chrome on this computer (CI has one)")
        self.assertEqual(found.returncode, 0, found.stderr)

        logins, names = {}, {}
        for key, user, role in (("poster", "fake-desain-pembuka", "student"), ("board", "fake-desain-pengurus", "board"),
                                ("seeker", "fake-desain-pencari", "alumni")):
            login = {"username": user.replace("-", "_") + "_" + secrets.token_hex(2), "password": secrets.token_urlsafe(18)}
            names[key] = user.replace("-", " ").title()
            created = mgmt("POST", "/users", {**login, "name": names[key]})
            S.users[user] = created["id"]  # type: ignore[index]
            mgmt("POST", f"/users/{S.users[user]}/roles", {"roleIds": [S.roles[role]]})
            logins[key] = login
        NAMES.extend(names.values())
        clear_alerts()
        shots = Path(os.environ.get("SCREENSHOTS") or tempfile.mkdtemp(prefix="jastip-screenshots-"))
        with tempfile.TemporaryDirectory(prefix="jastip-plan-") as tmp:
            plan_file = Path(tmp) / "plan.json"
            plan_file.write_text(json.dumps(screens_plan(logins, shots, names)))  # made-up logins of this run only
            res = subprocess.run(["node", str(SCREENS_TOOL), str(plan_file)], capture_output=True, text=True, timeout=1800)
        print(f"\n  screenshots: {shots}", file=sys.stderr)
        self.assertEqual(res.returncode, 0, res.stderr[-3000:])
        result = json.loads(res.stdout)
        self.assertIsNone(result["failure"])
        self.assertEqual(result["problems"], [], "no CSP violation, console error or failed request")
        post = int(result["values"]["postId"])
        self.assertTrue(all(re.match(r"^/api/review 403", a) for a in result["allowed"] if "/left" not in a), result["allowed"])
        self.assertEqual([a for a in result["allowed"] if "/left" in a], [f"/api/posts/{post}/left 400"], "one refused Sisa berat")

        expected = {"edit-form": 4, "submit-dialog": 4, "review-list": 4, "review": 4, "market": len(WIDTHS) * 2,
                    "contact-dialog": 2, "post-contact": 4, "close-confirm": 2}
        self.assertEqual({k: len(v) for k, v in result["screens"].items()}, expected)
        dialogs = {"submit-dialog": ("submit-dialog", ("tick-", "submit-")), "contact-dialog": ("contact-dialog", ("contact-",)),
                   "close-confirm": ("confirm-dialog", ("confirm-",))}
        for name, shots_of in result["screens"].items():
            for shot in shots_of:
                m, f, theme = shot["measure"], shot["focus"], shot["theme"]
                where = f"{name} {shot['width']}px {theme}"
                self.assertTrue((shots / shot["file"]).is_file(), where)
                self.assertEqual(m["bg"], BG[theme], f"{where}: page background token")
                self.assertLessEqual(m["sideways"], 0, f"{where}: sideways scrolling")
                self.assertEqual(m["viewport"], shot["width"], f"{where}: the page fits the screen (no zoomed-out phone page)")
                self.assertTrue(m["logo"], f"{where}: the official logo")
                self.assertEqual((m["logo"]["src"], m["logo"]["alt"]), ("/brand/ppi-logo-main.svg", "PPI Irlandia"), where)
                self.assertTrue(m["logo"]["loaded"], f"{where}: the logo loads (CSP, route)")
                self.assertGreaterEqual(m["logo"]["height"], 40, f"{where}: logo height")
                self.assertEqual(m["logo"]["link"], f"{PUBLIC_URL}/", where)
                self.assertEqual(m["theme"], theme, f"{where}: follows the device setting")
                self.assertEqual(m["toggle"], THEME_LABEL[theme], f"{where}: theme button label")
                self.assertEqual(m["styles"], 0, f"{where}: no <style> element (strict CSP)")
                for font in ("Inter 400", "DM Sans 700"):
                    self.assertIn(font, m["fonts"], f"{where}: {font} from /ui/fonts")
                self.assertTrue(f, f"{where}: the Tab key reaches the page")
                if name in dialogs:
                    # A dialog opened by a click focuses its first choice
                    # (no ring for a mouse user); the focus stays inside it.
                    dialog, prefixes = dialogs[name]
                    self.assertEqual(m["dialogs"], [dialog], where)
                    self.assertTrue(f["id"].startswith(prefixes), f"{where}: focus inside the dialog, not on {f['id']}")
                else:
                    self.assertEqual(m["dialogs"], [], where)
                    self.assertTrue(f["visible"] and f["style"] != "none" and f["width"] >= 2, f"{where}: visible focus on {f}")
                    self.assertEqual(f["color"], FOCUS[theme], f"{where}: focus ring colour token")
        toggle = result["toggle"]
        self.assertEqual(toggle["before"], {"theme": "light", "stored": None, "label": THEME_LABEL["light"]})
        self.assertEqual(toggle["clicked"], {"theme": "dark", "stored": "dark", "label": THEME_LABEL["dark"]})
        self.assertEqual(toggle["reloaded"], toggle["clicked"])
        self.assertEqual(toggle["measure"]["bg"], BG["dark"])

        # What the screens stored: every changed field, sent, approved, a
        # counted contact, a report, Sisa berat, a live change, then closed.
        self.assertEqual(rows("select state, from_city, to_city, receive_by::text, handover::text, fee_amount::float as fee, "
                              "fee_currency, fee_unit, max_kg::float as max_kg, left_kg::float as left_kg, details, author_name, "
                              "notice_version from jastip.posts where id = :'p'", {"p": str(post)}),
                         [{"state": "closed", "from_city": CORK["id"], "to_city": SURABAYA["id"], "receive_by": day(2),
                           "handover": day(6), "fee": 150000, "fee_currency": "IDR", "fee_unit": "item", "max_kg": 23.5,
                           "left_kg": 5, "details": LIVE_DETAILS, "author_name": None, "notice_version": "1.11"}])
        self.assertEqual(contacts(post), 0)
        self.assertEqual(rows("select decision from jastip.decisions where post_id = :'p' order by decided_at, id", {"p": str(post)}),
                         [{"decision": d} for d in ("submitted", "approved", "closed")])
        self.assertEqual(rows("select reason, note from jastip.reports where post_id = :'p'", {"p": str(post)}),
                         [{"reason": "wrong", "note": REPORT_NOTE}])
        self.assertEqual(rows("select field from jastip.changes where post_id = :'p'", {"p": str(post)}), [{"field": "details"}])
        self.assertEqual(rows("select n from jastip.contact_counts where account_id = :'u'", {"u": S.users["fake-desain-pencari"]}),
                         [{"n": 1}])
        self.assertEqual(sorted(json.loads(a["body"])["content"] for a in alerts()),
                         sorted([alert_line("submitted"), alert_line("report")]))

    # ------------------------------------------------------------ the app --
    def test_70_page_config_and_headers(self) -> None:
        page_csp = ("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; "
                    f"connect-src 'self' {ENDPOINT}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
        for path in ("/", "/callback?code=fake&state=fake", "/saya", "/buka", "/tinjauan", "/jastip/1", "/saya/1", "/tinjauan/12"):
            status, headers, body = web(path)
            self.assertEqual(status, 200, path)
            self.assertIn(b'<script type="module" src="/app.js">', body)
            self.assertIn(b'<link rel="icon" type="image/svg+xml" href="/brand/ppi-8bit-sky-blue.svg">', body)
            self.assertIn(b"Kembali ke platform", body)
            self.assertEqual(headers["content-security-policy"], page_csp)
            self.assertEqual(headers["x-frame-options"], "DENY")
            self.assertEqual(headers["strict-transport-security"], "max-age=31536000")
            self.assertEqual(headers["referrer-policy"], "no-referrer")
            self.assertEqual(headers["cross-origin-opener-policy"], "same-origin")
            self.assertEqual(headers["cross-origin-resource-policy"], "same-origin")
            self.assertEqual(headers["permissions-policy"], "camera=(), microphone=(), geolocation=(), payment=(), usb=()")
            self.assertEqual(headers["cache-control"], "no-store")
            self.assertNotIn("set-cookie", headers)
        for path in ("/jastip", "/saya/abc", "/tinjauan/0", "/buka/1", "/index.html"):
            self.assertEqual(web(path)[0], 404, path)
        status, headers, body = web("/config.json")
        self.assertEqual(json.loads(body), {"endpoint": ENDPOINT, "appId": S.app_id, "resource": S.apps_resource,
                                            "reviewResource": S.review_resource, "platformUrl": PLATFORM_URL})
        status, headers, body = web("/app.js")
        self.assertEqual((status, headers["cache-control"]), (200, "no-cache"))
        self.assertGreater(len(body), 10_000)
        status, headers, _ = web("/style.css")
        self.assertEqual((status, headers["cache-control"]), (200, "no-cache"))
        status, headers, _ = api("fake-student")
        self.assertEqual(headers["cache-control"], "no-store")
        self.assertEqual(headers["content-type"], "application/json; charset=utf-8")
        self.assertNotIn("set-cookie", headers)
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
            "scope": f"openid profile {WRITE}", "resource": S.apps_resource,
            "code_challenge": "x" * 43, "code_challenge_method": "S256", "state": "fake-state",
        })
        _, headers, _ = sso(f"/oidc/auth?{query}")
        self.assertNotIn("evil.test", headers.get("location", ""))
        _, headers, _ = sso("/oidc/token", "POST", {"Origin": PUBLIC_URL, "Content-Type": "application/x-www-form-urlencoded"},
                            form({"grant_type": "refresh_token", "client_id": S.app_id, "refresh_token": "fake-refresh-token"}))
        self.assertEqual(headers.get("access-control-allow-origin"), PUBLIC_URL)

    def test_72_runs_as_non_root_with_read_only_code(self) -> None:
        self.assertNotEqual(docker("exec", WEB, "id", "-u").stdout.strip(), "0")
        for path in ("/app/server/index.js", "/app/server/jastip.js", "/app/server", "/app/dist/app.js", "/app/web/index.html",
                     "/app/web/style.css", "/app/web/rules.js", "/app/web/icons/plane.svg", "/app/data/cities.tsv",
                     "/app/package.json", "/app/node_modules", "/assets/brand/ppi-logo-main.svg", "/assets/brand/ppi-8bit-teal.svg",
                     "/assets/ui/ppi.css", "/assets/ui/theme.js", "/assets/ui/fonts/inter-400.woff2", "/assets/ui/icons/moon.svg"):
            self.assertNotEqual(docker("exec", WEB, "test", "-w", path, check=False).returncode, 0, path)
        for tool in ("npm", "npx", "corepack"):
            self.assertNotEqual(docker("exec", WEB, "sh", "-c", f"command -v {tool}", check=False).returncode, 0, f"{tool} is in the image")

    def test_73_no_names_contacts_or_tokens_in_logs(self) -> None:
        """Post numbers and error codes only: no name, contact, text,
        account ID, token or secret (GDPR-07)."""
        text = logs(WEB)
        for user_id in S.users.values():
            self.assertNotIn(user_id, text)
        for value in [*NAMES, "Fake keterangan", "Fake catatan", "Fake alasan", "+353", "example.test", "Surabaya", "Jakarta",
                      "Dublin", "Cork"]:
            self.assertNotIn(value, text)
        self.assertNotIn("eyJ", text)  # no JWT
        for secret in (S.app_db_password, S.db_password, urllib.parse.urlsplit(S.discord_url).path, "discord.test"):
            self.assertNotIn(secret, text)
        for event in ("created", "deleted", "refused", "token_rejected", "submitted", "decided", "taken_down", "contact",
                      "reported", "closed", "alert_failed"):
            self.assertIn(f'"event":"{event}"', text)
        self.assertNotIn('"event":"server_error"', text)
        # The fakes' own output: nothing but the start line.
        self.assertRegex(logs(FAKES).strip(), r"^fakes ready on [0-9]+ and [0-9]+$")
        refused = fake("/seen")["refused"]  # type: ignore[index]
        self.assertEqual(refused, [{"kind": "discord", "status": 503, "why": "made-up outage"}],
                         "only the one outage of test_27; the app never called the fake wrongly")

    def test_74_stops_quickly(self) -> None:
        started = time.time()
        docker("stop", "-t", "15", WEB)
        self.assertLess(time.time() - started, 11, "must stop within Cloud Run's 10 s")
        self.assertEqual(docker("inspect", "-f", "{{.State.ExitCode}}", WEB).stdout.strip(), "0", logs(WEB)[-2000:])

    def test_75_bad_settings_refuse_to_start(self) -> None:
        secret = json.loads(S.env["JASTIP_CONFIG"])
        wrong_role = json.dumps({**secret, "dbUrl": f"postgresql://logto:{S.db_password}@{DB_HOST}:5432/logto?sslmode=disable"})
        for change, message in (
            ({"JASTIP_APP_ID": "Not An Id"}, 'JASTIP_APP_ID must be the Logto application ID of "PPI Jastip"'),
            ({"LOGTO_ENDPOINT": "http://sso.example.com"}, "LOGTO_ENDPOINT must use https://"),
            ({"JASTIP_CONFIG": wrong_role}, "JASTIP_CONFIG.dbUrl must use the role ppi_jastip"),
            ({"JASTIP_CONFIG": ""}, "JASTIP_CONFIG is not set or is not JSON"),
            ({"JASTIP_CONFIG": json.dumps({**secret, "githubToken": "x"})}, "JASTIP_CONFIG has unknown keys: githubToken"),
            ({"JASTIP_CONFIG": json.dumps({**secret, "discordUrl": "https://discord.example.com/api/webhooks/1/x"})},
             "JASTIP_CONFIG.discordUrl must be a Discord webhook URL"),
            ({"REVIEW_RESOURCE": S.env["APPS_RESOURCE"]}, "REVIEW_RESOURCE must differ from APPS_RESOURCE"),
            ({"PORT": "http"}, "PORT must be a port number"),
        ):
            env = {**S.env, **change}
            args = ["run", "--rm"]
            for key in env:
                args += ["-e", key]
            res = docker(*args, JASTIP_IMAGE, env={**os.environ, **env}, check=False, timeout=60)
            self.assertNotEqual(res.returncode, 0, change)
            self.assertIn(f"ppi-jastip: cannot start: {message}", res.stderr)
            for value in (S.db_password, S.app_db_password, urllib.parse.urlsplit(S.discord_url).path):
                self.assertNotIn(value, res.stdout + res.stderr)


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2, failfast=True).result
    for note in S.notes:
        print("note:", note)
    sys.exit(0 if result.wasSuccessful() else 1)
