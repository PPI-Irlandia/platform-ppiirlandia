#!/usr/bin/env python3
"""End-to-end tests for Tulis Artikel (apps/artikel).

Runs the real pieces together: PostgreSQL 17 with Logto's tables, the member
tables (apps/sso/sql/ppi-members.sql) and the schema artikel with the role
ppi_artikel (apps/sso/sql/artikel.sql, run as the admin session runs it), the
pinned Logto image the way the SSO deploys it (apps/sso/scripts/render_env.sh),
the artikel image built from apps/artikel with the settings from
deploy/env.yaml, the one secret ARTIKEL_CONFIG and ARTIKEL_APP_ID (what the
admin sets on Cloud Run, docs/setup.md), and one fake process
(tests/e2e/fakes.mjs, in the artikel image's Node) that stands in for Google
Cloud Storage, the metadata server's token, the board's Discord webhook and
GitHub's OIDC key set, on the made-up test hosts gcs.test, metadata.test,
discord.test and github.test. Nothing ever leaves the computer.

Logto gets the two API resources, their permissions and the five roles
exactly as apps/sso/config/logto.yaml lists them ("PPI Platform apps" with
app:artikel for every member role, "PPI Artikel review" with artikel:review
for the board only), and the Single page app "PPI Artikel". Member tokens for
the API calls come from Logto's token exchange (a test-only switch on the
test apps): the same code path, claims and role-filtered permissions as a
sign-in. Production keeps token exchange off (logto.yaml). The design checks
(test_66) sign made-up members in through Logto's own sign-in page in
headless Chrome (tests/e2e/screens.mjs); on a computer without Chrome that
test is skipped (CI has one).

"Tayang" (going live on the website) is refused while WEBSITE_LIVE is
"false"; a live article for the account deletion test is made with
artikel.publish() as role logto, the way the website's switch will do it.

Every value here is made up: *.test host names, fake user names, random
passwords and keys made for this run. Run with tests/run.sh (needs docker, yq
or PyYAML and Python 3.10+). Tests run in order and share one set of
containers.
"""

from __future__ import annotations

import base64
import hashlib
import http.client
import json
import os
import re
import secrets
import struct
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.parse
import zlib
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP_DIR = HERE.parent.parent
SSO_DIR = APP_DIR.parent / "sso"
ASSETS_DIR = APP_DIR.parent.parent / "assets"
SCREENS_TOOL = HERE / "screens.mjs"
FAKES_TOOL = HERE / "fakes.mjs"

PG_IMAGE = "docker.io/library/postgres:17.12-alpine3.25@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325"
ARTIKEL_IMAGE = os.environ.get("ARTIKEL_IMAGE", "ppi-artikel:ci")


def _logto_image() -> str:
    for line in (SSO_DIR / "deploy" / "image.txt").read_text().splitlines():
        if line.strip() and not line.startswith("#"):
            return line.strip()
    raise AssertionError("apps/sso/deploy/image.txt has no image")


LOGTO_IMAGE = _logto_image()

NET = "ppiar-net"
DB = "ppiar-db"
SSO = "ppiar-sso"
WEB = "ppiar-web"
FAKES = "ppiar-fakes"
SSO_PORT = 18680
WEB_PORT = 18690
FAKES_PORT = 18695  # the fakes' control port (8025 in the container)
# Inside the docker network the containers reach each other by these names,
# on the container port 8080 (the database on 5432). From the host we connect
# to 127.0.0.1 and send the same Host header.
SSO_HOST = "sso.test:8080"
WEB_HOST = "artikel.test:8080"
DB_HOST = "db.test"  # settings.js allows sslmode=disable only on test hosts
ENDPOINT = f"http://{SSO_HOST}"
PUBLIC_URL = f"http://{WEB_HOST}"
PLATFORM_URL = "http://platform.test:8080"
# The fakes (settings.js allows these settings only on test hosts).
FAKE_HOSTS = ("gcs.test", "metadata.test", "discord.test", "github.test")
GCS_API_URL = "http://gcs.test:8080"
METADATA_URL = "http://metadata.test:8080"
GITHUB_JWKS_URL = "http://github.test:8080/jwks"
MGMT_RESOURCE = "https://default.logto.app/api"
TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange"
START_TIMEOUT = 300
READY = '"event":"ready"'
ROLES = ("student", "alumni", "alumni-network", "board", "it")
WRITE = "app:artikel"
REVIEW = "artikel:review"
IMAGE_CSP = "default-src 'none'; sandbox; frame-ancestors 'none'"
LOGO_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"
# The daily clean-up's GitHub Actions token (server/auth.js); aud is the app.
GITHUB_ISSUER = "https://token.actions.githubusercontent.com"
REPOSITORY = "PPI-Irlandia/platform-ppiirlandia"
CLEANUP_WORKFLOW = f"{REPOSITORY}/.github/workflows/artikel-cleanup.yml@refs/heads/main"
# The design foundation (assets/ui, docs/design.md): the page background and
# the focus ring in the light and the dark theme, and the theme button label,
# which names the theme it switches to (approved wording).
BG = {"light": "rgb(255, 239, 224)", "dark": "rgb(31, 29, 21)"}
FOCUS = {"light": "rgb(52, 74, 0)", "dark": "rgb(229, 193, 96)"}
THEME_LABEL = {"light": "Mode gelap", "dark": "Mode terang"}
WIDTHS = (360, 768, 1280)
THEMES = ("light", "dark")
LOGOS = ("coral", "tangerine", "sunshine", "lime", "mint", "teal", "indigo", "violet", "magenta", "pink")
OWN_KEYS = sorted(["id", "state", "rev", "title", "category", "language", "updatedAt", "decidedAt", "live", "liveAt", "byline",
                   "sent", "summary", "cover", "content", "reviewVersion", "liveTitle", "bylineName", "bylineUniversity",
                   "bylineLevel", "createdAt", "publishedAt", "log", "fixes", "images", "deleteOn"])
REVIEW_KEYS = sorted(["id", "state", "own", "live", "liveAt", "decidedAt", "updatedAt", "writer", "byline", "review",
                      "liveVersion", "log", "fixes"])

# Made-up members: key, Logto role (None: no role at all), Logto name, and
# their ppi.members row (university, study_level) or None.
PEOPLE = [
    ("fake-student", "student", "Fake Penulis Siswa", ("Fake University Dublin", "master")),
    ("fake-alumni", "alumni", "Fake Penulis Alumni", ("Fake University Cork", "bachelor")),
    ("fake-alumni-network", "alumni-network", "Fake Jaringan Alumni", None),
    ("fake-it", "it", "Fake Tim IT", ("Fake University Galway", "phd")),
    ("fake-board-1", "board", "Fake Pengurus Satu", ("Fake University Limerick", "phd")),
    ("fake-board-2", "board", "Fake Pengurus Dua", None),
    # A writer without university or study level ("full" is not offered).
    ("fake-tanpa-data", "student", "Fake Tanpa Data", None),
    # A writer without a name in Logto (only "Anggota PPI Irlandia").
    ("fake-tanpa-nama", "student", None, None),
    # Signed in, but no role: no app:artikel.
    ("fake-tanpa-peran", None, "Fake Tanpa Peran", None),
    # Deletes their account in test_30.
    ("fake-pergi", "student", "Fake Akan Pergi", ("Fake University Maynooth", "master")),
]
WRITERS = ("fake-student", "fake-alumni", "fake-alumni-network", "fake-it", "fake-board-1")
NAMES = [name for _, _, name, _ in PEOPLE if name]
# A 24 x 16 px JPEG as a browser's canvas writes it (JFIF, no metadata).
JPEG = base64.b64decode(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0o"
    "MCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAQABgDASIA"
    "AhEBAxEB/8QAFwABAQEBAAAAAAAAAAAAAAAAAAUGB//EACcQAAEBBgMJAAAAAAAAAAAAABIUAAECBhETBRUxBAcWIyRDUWKh/8QAFgEBAQEAAAAAAAAA"
    "AAAAAAAAAAQG/8QAHREAAQMFAQAAAAAAAAAAAAAAAAITIRIiMTJRgf/aAAwDAQACEQMRAD8A1U+zjwmh6FWqud62Ij6vrUvjSZU3k5/j+y4ZlSe+fMUm"
    "IwPi0B3imrVp9k7ixD1yRLc7NwiH2dSg/Wkypu2yDH9lxPNVFg+WmAigfDqb/NdGxCWqJz6U1vu26xw6GxjGOLP/2Q=="
)
FAKE_EXIF_TEXT = b"Fake camera, fake GPS 53.34N 6.26W"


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
    articles: dict[str, int] = {}
    photos: dict[str, str] = {}
    titles: list[str] = []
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
            # A refused upload (413) closes the connection before the whole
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


def alert_line() -> str:
    """The one approved line (server/discord.js): the review page only."""
    return f"\U0001F4DD Ada artikel baru yang menunggu tinjauan: {PUBLIC_URL}/tinjauan"


def gcs() -> dict[str, dict]:
    """The fake bucket: object name -> {contentType, size, sha256}."""
    return {o["name"]: o for o in fake("/gcs")}  # type: ignore[union-attr]


def wait_until(check, what: str, timeout: float = 15) -> None:
    started = time.time()
    while time.time() - started < timeout:
        if check():
            return
        time.sleep(0.2)
    raise AssertionError(f"timed out waiting for {what}")


def paragraphs(*texts: str) -> list[dict]:
    return [{"type": "paragraph", "content": [{"type": "text", "text": t}]} for t in texts]


def doc(*texts: str, figures: tuple[tuple[str, str], ...] = ()) -> dict:
    """An editor document: paragraphs, then photos (id, alt)."""
    content = paragraphs(*texts) or [{"type": "paragraph"}]
    for photo, alt in figures:
        content.append({"type": "figure", "attrs": {"id": photo, "alt": alt, "caption": "Fake keterangan foto"}})
    return {"type": "doc", "content": content}


def complete(title: str, **fields: object) -> dict:
    """A working copy ready to send for review (made-up text)."""
    if title not in S.titles:
        S.titles.append(title)
    return {"title": title, "summary": "Fake ringkasan yang cukup panjang untuk dikirim ke tinjauan.",
            "category": "pengalaman-studi", "language": "id", "cover": None,
            "content": doc("Fake isi artikel: kalimat pertama yang dibuat-buat.", "Fake paragraf kedua."), **fields}


def new_article(who: str, language: str = "id") -> int:
    status, body = call(who, "/api/articles", {"language": language}, "POST")
    assert status == 201, (status, body)
    return body["id"]  # type: ignore[index]


def own(who: str, article: int) -> dict:
    status, body = call(who, f"/api/articles/{article}")
    assert status == 200, (status, body)
    return body  # type: ignore[return-value]


def save(who: str, article: int, fields: dict, rev: int | None = None) -> tuple[int, object]:
    """Autosave; waits out the save rate limit (429 too_fast, Retry-After 3)."""
    payload = {"title": "", "summary": "", "category": None, "language": "id", "cover": None, "content": doc(), **fields}
    payload["rev"] = own(who, article)["rev"] if rev is None else rev
    for _ in range(6):
        status, body = call(who, f"/api/articles/{article}", payload, "PUT")
        if status != 429:
            return status, body
        time.sleep(3.2)
    return status, body


def saved(who: str, article: int, fields: dict) -> int:
    status, body = save(who, article, fields)
    assert status == 200, (status, body)
    return body["rev"]  # type: ignore[index]


def submit(who: str, article: int, byline: str = "full", consent: bool = True, ticks: bool = True,
           rev: int | None = None) -> tuple[int, object]:
    return call(who, f"/api/articles/{article}/submit", {
        "rev": own(who, article)["rev"] if rev is None else rev, "byline": byline, "nameConsent": consent,
        "ownWork": ticks, "photoRights": ticks, "peopleAgree": ticks,
    }, "POST")


def written(who: str, title: str, byline: str = "full", **fields: object) -> int:
    """A new article, filled in and sent for review."""
    article = new_article(who)
    saved(who, article, complete(title, **fields))
    status, body = submit(who, article, byline, consent=byline != "anon")
    assert status == 200, (status, body)
    return article


def review(who: str, article: int) -> dict:
    status, body = board(who, f"/api/review/{article}")
    assert status == 200, (status, body)
    return body  # type: ignore[return-value]


def decide(who: str, article: int, decision: str, reason: str | None = None, version: int | None = None) -> tuple[int, object]:
    payload: dict[str, object] = {"version": review(who, article)["review"]["id"] if version is None else version, "decision": decision}
    if reason is not None:
        payload["reason"] = reason
    return board(who, f"/api/review/{article}/decide", payload, "POST")


def png(width: int = 4, height: int = 3, before_data: tuple[tuple[bytes, bytes], ...] = (), trailing: bytes = b"") -> bytes:
    """A small RGB PNG with random pixels (so every file differs)."""
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    pixels = b"".join(b"\x00" + secrets.token_bytes(3 * width) for _ in range(height))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + b"".join(chunk(k, d) for k, d in before_data) + chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b"")
            + trailing)


def with_exif(jpeg: bytes) -> bytes:
    """The JPEG with an APP1 Exif block after JFIF, as a phone camera writes
    it (made-up camera and place)."""
    tiff = b"II*\x00\x08\x00\x00\x00" + b"\x00\x00" + b"\x00\x00\x00\x00" + FAKE_EXIF_TEXT
    segment = b"Exif\x00\x00" + tiff
    app1 = b"\xff\xe1" + struct.pack(">H", len(segment) + 2) + segment
    assert jpeg[2:4] == b"\xff\xe0"
    end_app0 = 4 + struct.unpack(">H", jpeg[4:6])[0]
    return jpeg[:end_app0] + app1 + jpeg[end_app0:]


def upload(who: str, article: int, body: bytes, kind: str = "image/png") -> tuple[int, object]:
    status, _, data = api(who, f"/api/articles/{article}/images", method="POST", raw=body, headers={"Content-Type": kind})
    return status, data


def uploaded(who: str, article: int, body: bytes, kind: str = "image/png") -> str:
    status, data = upload(who, article, body, kind)
    assert status == 201, (status, data)
    return data["id"]  # type: ignore[index]


def job_token(other_key: bool = False, **changes: object) -> str:
    """A GitHub Actions OIDC token from the fakes' key (or another key); a
    claim set to None is left out."""
    base = {"iss": GITHUB_ISSUER, "aud": PUBLIC_URL, "sub": f"repo:{REPOSITORY}:ref:refs/heads/main",
            "repository": REPOSITORY, "ref": "refs/heads/main", "workflow_ref": CLEANUP_WORKFLOW, "event_name": "schedule"}
    return fake("/github/token", "POST", {"claims": {**base, **changes}, "otherKey": other_key})["token"]  # type: ignore[index]


def job(jwt: str | None, method: str = "POST", headers: dict | None = None) -> tuple[int, dict, object]:
    h = {"Authorization": f"Bearer {jwt}"} if jwt else {}
    h.update(headers or {})
    status, res_headers, data = request(WEB_PORT, WEB_HOST, "/jobs/cleanup", method, h, b"" if method == "POST" else None)
    return status, res_headers, (json.loads(data) if res_headers.get("content-type", "").startswith("application/json") else data)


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


def trash() -> set[str]:
    return {r["id"] for r in rows("select id from artikel.image_trash")}


def app_env(**overrides: str) -> dict[str, str]:
    """deploy/env.yaml with test addresses, plus what the admin sets on the
    service (ARTIKEL_APP_ID) and the secret (ARTIKEL_CONFIG), and the fakes
    (GCS_API_URL, METADATA_URL and GITHUB_JWKS_URL exist for test hosts
    only)."""
    env = yaml_to_dict((APP_DIR / "deploy" / "env.yaml").read_text())
    env.update(LOGTO_ENDPOINT=ENDPOINT, PUBLIC_URL=PUBLIC_URL, PLATFORM_URL=PLATFORM_URL, ARTIKEL_APP_ID=S.app_id,
               GCS_API_URL=GCS_API_URL, METADATA_URL=METADATA_URL, GITHUB_JWKS_URL=GITHUB_JWKS_URL)
    env["ARTIKEL_CONFIG"] = json.dumps({
        "dbUrl": f"postgresql://ppi_artikel:{S.app_db_password}@{DB_HOST}:5432/logto?sslmode=disable",
        "discordUrl": S.discord_url,
    })
    env.update(overrides)
    return {k: v for k, v in env.items() if v is not None}


def start_app(**overrides: str) -> None:
    run("docker", "rm", "-f", "-v", WEB, check=False)
    S.env = app_env(**overrides)
    start_container(WEB, ARTIKEL_IMAGE, S.env, WEB_PORT, "artikel.test")
    wait_for(WEB, READY)


def logto_config() -> dict:
    return yaml_load((SSO_DIR / "config" / "logto.yaml").read_text())


def cleanup() -> None:
    for name in (WEB, FAKES, SSO, DB):
        run("docker", "rm", "-f", "-v", name, check=False)
    run("docker", "network", "rm", NET, check=False)


# The article the board fixes in the browser (made up): a paragraph, a list,
# a table and a photo, sent for review by another member.
FIX_PARAGRAPH = "Fake tulisan dengan salah ket di sini."
FIX_ITEM = "Fake poin pert"
FIX_CELLS = ("Fake sel satu", "Fake sel dua")


def fix_target_content(photo: str) -> dict:
    # The cells as the editor writes them (a typo fix compares every attribute).
    cell = lambda text: {"type": "tableCell", "attrs": {"colspan": 1, "rowspan": 1, "colwidth": None}, "content": paragraphs(text)}  # noqa: E731
    return {"type": "doc", "content": [
        *paragraphs(FIX_PARAGRAPH),
        {"type": "bulletList", "content": [{"type": "listItem", "content": paragraphs(FIX_ITEM)}]},
        {"type": "table", "content": [{"type": "tableRow", "content": [cell(t) for t in FIX_CELLS]},
                                      {"type": "tableRow", "content": [cell("Fake sel tiga"), cell("Fake sel empat")]}]},
        {"type": "figure", "attrs": {"id": photo, "alt": "Fake foto untuk perbaikan", "caption": None}},
    ]}


def fix_steps(target: str) -> list[dict]:
    """The board's typo-fix form on `target`, as a board member uses it: one
    letter, one word, a list item and a table cell are saved (the photo
    stays); a new line (Enter), bold (Ctrl+B) and more than 200 characters
    show the warning and turn "Simpan perbaikan" off, until undone; "Kirim
    kembali ke penulis" closes the form for a revision; a refusal shows next
    to the save button. The page is wider while the form is open."""
    by_id = lambda element: f"document.getElementById('{element}')"  # noqa: E731
    editor = "#fix-editor .ProseMirror"
    photo = ("[...document.querySelectorAll('#review-article img')].some((i) => i.src.startsWith('blob:') && i.complete"
             " && i.naturalWidth > 0)")

    def cursor(selector: str, find: str, select: bool = False) -> list[dict]:
        """The cursor after `find` (or `find` selected) in the first text of
        `selector` that has it, as a click or a drag would put it."""
        start = "i" if select else f"i + {len(find)}"
        return [{"run": f"""(() => {{
          for (const el of document.querySelectorAll({json.dumps(selector)})) {{
            el.closest('.ProseMirror').focus();
            const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            for (let n = walk.nextNode(); n; n = walk.nextNode()) {{
              const i = n.data.indexOf({json.dumps(find)});
              if (i < 0) continue;
              const r = document.createRange();
              r.setStart(n, {start});
              r.setEnd(n, i + {len(find)});
              const s = getSelection();
              s.removeAllRanges();
              s.addRange(r);
              return true;
            }}
          }}
          throw new Error('no text ' + {json.dumps(find)});
        }})()""", "what": f"cursor at {find}"}, {"sleep": 200}]

    open_form = [
        {"click": "#fix-open"},
        {"wait": f"!{by_id('fix-card')}.hidden && !!document.querySelector('{editor}')"
                 " && !!document.querySelector('#fix-editor figure img')", "what": "fix form with the photo"},
    ]
    allowed = (f"{by_id('fix-warning')}.hidden && !{by_id('fix-save')}.disabled"
               f" && /^\\d+ dari 200 karakter diubah\\.$/.test({by_id('fix-count')}.textContent)"
               f" && {by_id('fix-save')}.getAttribute('aria-describedby') === 'fix-count'")
    warned = (f"!{by_id('fix-warning')}.hidden && {by_id('fix-save')}.disabled && {by_id('fix-count')}.textContent === ''"
              f" && {by_id('fix-save')}.getAttribute('aria-describedby') === 'fix-warning-text'")

    def saves(shown: str) -> list[dict]:
        return [
            {"wait": allowed, "what": "a small fix: no warning, save on", "timeoutMs": 5000},
            {"click": "#fix-save"},
            {"wait": f"{by_id('fix-card')}.hidden && !{by_id('fix-status')}.hidden"
                     f" && {by_id('fix-status')}.textContent.includes('Perbaikan disimpan')"
                     f" && {by_id('review-article')}.textContent.includes({json.dumps(shown)})",
             "what": f"saved, shown next to the form: {shown}"},
            {"wait": photo, "what": "the photo is still there after the fix"},
            {"expect": "document.activeElement.id === 'fix-open'", "what": "focus back on Perbaiki salah ketik"},
        ]

    def refused_until_undone() -> list[dict]:
        return [
            {"click": "#fix-save"},
            {"sleep": 300},
            {"expect": f"!{by_id('fix-card')}.hidden && {by_id('fix-status')}.hidden && {by_id('fix-error')}.hidden",
             "what": "the switched-off save button sends nothing"},
        ]

    undone = [
        # A click on the switched-off button may take the focus away.
        {"run": "document.querySelector('#fix-editor .ProseMirror').focus(), true"},
        {"key": "undo"},
        {"wait": f"{by_id('fix-warning')}.hidden && !{by_id('fix-save')}.disabled", "what": "the warning goes after undo",
         "timeoutMs": 5000},
        {"click": "#fix-cancel"},
        {"wait": f"{by_id('fix-card')}.hidden", "what": "form closed"},
    ]
    return [
        {"go": "/tinjauan", "ready": f"!{by_id('app')}.hidden && !{by_id('review-list')}.hidden"
                                     " && !!document.querySelector('#review-articles a.item-title')"},
        {"run": "[...document.querySelectorAll('#review-articles a.item-title')]"
                f".find((a) => a.textContent === {json.dumps(target)}).id = 'fix-target'"},
        # "Dikirim" with the real day (it once said 1 Jan 1970).
        {"expect": "(() => { const meta = document.getElementById('fix-target').closest('li').querySelector('.item-meta').textContent;"
                   " return meta.startsWith('Dikirim ') && meta.includes(String(new Date().getFullYear())) && !meta.includes('1970'); })()",
         "what": "the list shows when it was sent"},
        {"click": "#fix-target"},
        {"wait": f"!{by_id('review')}.hidden && !{by_id('decide-card')}.hidden && {photo}", "what": "review page with the photo"},
        # One letter.
        *open_form,
        # From 1024 px: a wider page and a text box of at least 60% of the screen.
        {"expect": "Math.abs(document.querySelector('main.container').getBoundingClientRect().width - 1100) < 1"
                   " && document.getElementById('fix-editor').getBoundingClientRect().height >= Math.floor(innerHeight * 0.6) - 1"
                   " && getComputedStyle(document.getElementById('fix-editor')).resize === 'vertical'",
         "what": "wide page and a tall, resizable text box at 1280 px"},
        *cursor(f"{editor} > p", "salah ket"),
        {"insert": "ik"},
        *saves("salah ketik di sini."),
        {"expect": "document.querySelector('main.container').getBoundingClientRect().width <= 720",
         "what": "the reading page is 720 px again once the form is closed"},
        # One word.
        *open_form,
        *cursor(f"{editor} > p", "tulisan", select=True),
        {"insert": "catatan"},
        *saves("Fake catatan dengan"),
        # A list item.
        *open_form,
        *cursor(f"{editor} li p", "pert"),
        {"insert": "ama"},
        *saves("Fake poin pertama"),
        # A table cell.
        *open_form,
        *cursor(f"{editor} td", "dua", select=True),
        {"insert": "kedua"},
        *saves("Fake sel kedua"),
        # Pasted as plain text, and no automatic links (pasted or typed).
        *open_form,
        *cursor(f"{editor} > p", "Fake "),
        {"run": "(() => { const dt = new DataTransfer();"
                " dt.setData('text/html', '<b>kuat</b> <a href=\"https://example.org\">https://example.org</a> ');"
                " dt.setData('text/plain', 'kuat https://example.org ');"
                " document.querySelector('#fix-editor .ProseMirror').dispatchEvent("
                "new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()"},
        {"insert": "www.example.org "},
        {"wait": f"{allowed} && document.querySelector('{editor} > p').textContent.startsWith('Fake kuat https://example.org www.example.org ')",
         "what": "pasted and typed", "timeoutMs": 5000},
        {"expect": f"!document.querySelector('{editor} strong') && !document.querySelector('{editor} a')",
         "what": "no bold and no link from a paste or a typed address"},
        {"click": "#fix-cancel"},
        {"wait": f"{by_id('fix-card')}.hidden", "what": "form closed"},
        # Refused by the server (a title too short): the error shows next to
        # the save button too, and the form stays open.
        *open_form,
        {"run": f"{by_id('fix-title-input')}.focus()"},
        {"key": "selectAll"},
        {"type": "#fix-title-input", "text": "abc"},
        {"wait": allowed, "what": "a short title is a small change", "timeoutMs": 5000},
        {"click": "#fix-save"},
        {"wait": f"!{by_id('fix-error')}.hidden && {by_id('fix-error')}.textContent.trim().length > 0"
                 f" && !{by_id('fix-card')}.hidden && {by_id('fix-status')}.hidden && !{by_id('fix-save')}.disabled",
         "what": "the refusal next to the save button"},
        {"click": "#fix-cancel"},
        {"wait": f"{by_id('fix-card')}.hidden && {by_id('fix-error')}.hidden", "what": "form closed, error gone"},
        # A new line: warning, no save, gone after undo.
        *open_form,
        *cursor(f"{editor} > p", "di sini."),
        {"key": "enter"},
        {"wait": warned, "what": "warning after a new line", "timeoutMs": 5000},
        *refused_until_undone(),
        {"shoot": "fix-warning", "widths": [360, 1280]},
        *cursor(f"{editor} > p", "di sini."),
        *undone,
        # Bold (Ctrl+B): warning, no save, gone after undo.
        *open_form,
        *cursor(f"{editor} > p", "catatan", select=True),
        {"key": "bold"},
        {"wait": f"{warned} && !!document.querySelector('{editor} strong')", "what": "warning after Ctrl+B", "timeoutMs": 5000},
        *refused_until_undone(),
        *undone,
        # 200 characters may change; 201 may not.
        *open_form,
        *cursor(f"{editor} > p", "di sini."),
        {"insert": " " + "x" * 199},
        {"wait": f"{allowed} && {by_id('fix-count')}.textContent === '200 dari 200 karakter diubah.'", "what": "200 characters: allowed",
         "timeoutMs": 5000},
        {"insert": "x"},
        {"wait": warned, "what": "201 characters: warning", "timeoutMs": 5000},
        *refused_until_undone(),
        # "Kirim kembali ke penulis": the form closes, "Perlu revisi" is
        # chosen, the cursor is in the reason box; nothing is sent.
        {"click": "#fix-send-back"},
        {"wait": f"{by_id('fix-card')}.hidden && {by_id('decide-revision')}.checked"
                 f" && document.activeElement === {by_id('decide-reason')} && {by_id('decide-reason')}.value === ''"
                 f" && {by_id('review-status')}.hidden", "what": "back to the decision: Perlu revisi, cursor in the reason"},
    ]


def screens_plan(logins: dict[str, dict], shots: Path, photo: Path, fix_target: str) -> dict:
    """The design run for screens.mjs: a writer writes (autosave, the
    toolbar, a cover photo with camera data, a wide page with a toolbar that
    stays in sight), sends it for review through the name dialog; a writer
    without study level sees "full" switched off; a board member fixes a
    typo, then works through the typo-fix form on `fix_target` (fix_steps);
    the writer sees the change."""
    by_id = lambda element: f"document.getElementById('{element}')"  # noqa: E731
    title = "Belajar di Irlandia: catatan pertama"
    fixed = "Belajar di Irlandia: Catatan Pertama"
    text = "Hari pertama di kampus terasa dingin tetapi menyenangkan."
    home = f"!{by_id('app')}.hidden && !{by_id('home')}.hidden && {by_id('hello')}.textContent.length > 0"
    edit = f"!{by_id('app')}.hidden && !{by_id('edit')}.hidden && !!document.querySelector('#editor .ProseMirror')"
    status = f"{by_id('save-status')}.textContent"
    diff = ("((id) => { const c = document.getElementById(id); return !c.hidden && !!c.querySelector('p.diff del')"
            " && !!c.querySelector('p.diff ins'); })")
    writer = [
        {"wait": home, "what": "home"},
        {"shoot": "home"},
        {"click": "#new-article"},
        {"wait": f"{edit} && /^\\/tulis\\/\\d+$/.test(location.pathname)", "what": "new article in the editor"},
        {"type": "#title", "text": title},
        {"expect": f"{status} === 'Belum tersimpan'", "what": "unsaved shown after typing"},
        {"wait": f"{status} === 'Tersimpan'", "what": "autosave", "timeoutMs": 20000},
        {"type": "#summary", "text": "Ringkasan singkat tentang pengalaman pertama kuliah di Irlandia."},
        {"set": "#category", "value": "opini"},
        {"type": "#editor .ProseMirror", "text": text},
        {"key": "selectAll"},
        {"click": "#toolbar [data-command='bold']"},
        {"expect": f"(document.querySelector('#editor .ProseMirror strong') || {{}}).textContent === {json.dumps(text)}",
         "what": "bold from the toolbar (under the strict CSP)"},
        {"expect": "document.querySelector(\"#toolbar [data-command='bold']\").getAttribute('aria-pressed') === 'true'",
         "what": "bold button pressed"},
        {"expect": "document.querySelectorAll('style').length === 0", "what": "no <style> added (injectCSS false)"},
        {"wait": f"{status} === 'Tersimpan'", "what": "autosave after the editor change", "timeoutMs": 20000},
        {"upload": "#cover-file", "file": str(photo)},
        {"wait": f"!{by_id('cover-box')}.hidden && {by_id('cover-img')}.complete && {by_id('cover-img')}.naturalWidth === 24",
         "what": "cover photo shown after the upload"},
        {"wait": f"{status} === 'Tersimpan'", "what": "autosave with the cover", "timeoutMs": 20000},
        {"reload": edit, "what": "editor after a reload"},
        {"expect": f"{by_id('title')}.value === {json.dumps(title)} && {by_id('category')}.value === 'opini'"
                   " && !!document.querySelector('#editor .ProseMirror strong')", "what": "the autosaved article after a reload"},
        # From 1024 px: a wider page, the text box at least 60% of the screen
        # and resizable, and the toolbar stays in sight while the page scrolls.
        {"expect": "Math.abs(document.querySelector('main.container').getBoundingClientRect().width - 1100) < 1"
                   " && document.getElementById('editor').getBoundingClientRect().height >= Math.floor(innerHeight * 0.6) - 1"
                   " && getComputedStyle(document.getElementById('editor')).resize === 'vertical'",
         "what": "wide page and a tall, resizable text box at 1280 px"},
        {"run": "document.body.style.paddingBottom = '100vh';"
                " window.scrollTo(0, scrollY + document.querySelector('#edit .editor-frame').getBoundingClientRect().top + 200); true"},
        {"expect": "Math.abs(document.querySelector('#edit .editor-bar').getBoundingClientRect().top) < 1",
         "what": "the toolbar stays at the top while the page scrolls"},
        {"run": "document.body.style.paddingBottom = ''; window.scrollTo(0, 0); true"},
        {"shoot": "editor", "widths": [360, 1280]},
        {"click": "#submit-open"},
        {"wait": f"{by_id('byline-dialog')}.open", "what": "submit dialog"},
        {"expect": f"['name', 'full', 'anon'].every((o) => !document.getElementById('byline-' + o).disabled)"
                   f" && !{by_id('byline-full-preview')}.hidden", "what": "three name options"},
        {"shoot": "submit-dialog", "widths": [360, 1280]},
        {"click": "#byline-full"},
        {"click": "#name-consent"},
        {"click": "#tick-own"}, {"click": "#tick-photos"}, {"click": "#tick-people"},
        {"click": "#byline-send"},
        {"wait": f"!{by_id('byline-dialog')}.open && {by_id('edit-state')}.textContent === 'Menunggu tinjauan'", "what": "sent for review"},
        {"record": "submittedId", "value": "location.pathname.split('/')[2]"},
    ]
    no_level = [
        {"wait": home, "what": "home"},
        {"click": "#new-article"},
        {"wait": edit, "what": "editor"},
        {"click": "#submit-open"},
        {"wait": f"{by_id('byline-dialog')}.open", "what": "submit dialog"},
        {"expect": f"{by_id('byline-full')}.disabled && !{by_id('byline-full-off')}.hidden && !{by_id('byline-name')}.disabled",
         "what": "full name option off without study level"},
        {"shoot": "submit-dialog-no-level", "widths": [360], "themes": ["light"]},
        {"click": "#byline-cancel"},
    ]
    reviewer = [
        {"wait": f"{home} && !{by_id('tabs')}.hidden", "what": "home with the board tab"},
        {"go": "/tinjauan", "ready": f"!{by_id('app')}.hidden && !{by_id('review-list')}.hidden"
                                     " && !!document.querySelector('#review-articles a.item-title')"},
        # The article of this run (the list may hold others).
        {"run": "[...document.querySelectorAll('#review-articles a.item-title')]"
                f".find((a) => a.textContent.includes({json.dumps(title)})).id = 'shot-target'"},
        {"click": "#shot-target"},
        {"wait": f"!{by_id('review')}.hidden && !{by_id('decide-card')}.hidden", "what": "review page"},
        {"wait": "[...document.querySelectorAll('#review img')].some((i) => i.src.startsWith('blob:') && i.complete"
                 " && i.naturalWidth === 24)", "what": "the board sees the cover photo"},
        {"click": "#fix-open"},
        {"wait": f"!{by_id('fix-card')}.hidden && !!document.querySelector('#fix-editor .ProseMirror')", "what": "fix form"},
        {"run": f"{by_id('fix-title-input')}.focus()"},
        {"key": "selectAll"},
        {"type": "#fix-title-input", "text": fixed},
        {"click": "#fix-save"},
        {"wait": f"{diff}('review-fixes-card')", "what": "the fix shown as a change on the review page"},
        {"shoot": "review-diff", "widths": [360, 1280]},
        *fix_steps(fix_target),
    ]
    author = [
        {"wait": home, "what": "home"},
        {"click": "#articles a.item-title"},
        {"wait": f"{edit} && {diff}('fixes-card')", "what": "the writer sees the board's change"},
        {"expect": f"{by_id('title')}.value === {json.dumps(fixed)}", "what": "the fixed title in the writer's copy"},
        {"shoot": "author-diff", "widths": [360, 1280]},
        {"toggle": {"path": "/", "ready": home}},
    ]
    return {
        "proxy": {WEB_HOST: WEB_PORT, SSO_HOST: SSO_PORT},
        "app": PUBLIC_URL,
        "sso": ENDPOINT,
        "dir": str(shots),
        "widths": list(WIDTHS),
        "themes": list(THEMES),
        # A writer's page asks for the review list once; only the board may.
        # The typo-fix form's refusal test gets one 400 (a title too short).
        "allow": ["^/api/review 403$", "^/api/review/\\d+/fix 400$"],
        "people": [
            {"user": logins["writer"], "steps": writer},
            {"user": logins["no-level"], "steps": no_level},
            {"user": logins["board"], "steps": reviewer},
            {"user": logins["writer"], "steps": author},
        ],
        "titles": [title, fixed],
    }


# ------------------------------------------------------------------ tests --
class ArtikelTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cleanup()
        docker("network", "create", NET)
        docker("run", "-d", "--name", DB, "--network", NET, "--network-alias", DB_HOST, "-e", "POSTGRES_PASSWORD", PG_IMAGE,
               env={**os.environ, "POSTGRES_PASSWORD": S.pg_password})
        # The fakes: fakes.mjs in the artikel image's own Node (no packages),
        # the services on 8080 under four test host names, the control port
        # on the host.
        aliases = []
        for host in FAKE_HOSTS[1:]:
            aliases += ["--network-alias", host]
        start_container(FAKES, ARTIKEL_IMAGE, {"FAKES_PORT": "8080", "FAKES_CONTROL_PORT": "8025"}, FAKES_PORT, FAKE_HOSTS[0],
                        container_port=8025, extra=[*aliases, "-v", f"{FAKES_TOOL}:/fake/fakes.mjs:ro", "--entrypoint", "node"],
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
        self.assertEqual(wanted[S.review_resource]["name"], "PPI Artikel review")
        self.assertEqual([p["name"] for p in wanted[S.review_resource]["permissions"]], [REVIEW])
        for indicator in (S.apps_resource, S.review_resource):
            resource = mgmt("POST", "/resources", {"name": wanted[indicator]["name"], "indicator": indicator})
            S.resource_ids[indicator] = resource["id"]  # type: ignore[index]
            for permission in wanted[indicator]["permissions"]:
                scope = mgmt("POST", f"/resources/{resource['id']}/scopes",  # type: ignore[index]
                             {"name": permission["name"], "description": f"Test {permission['name']}"})
                S.scopes[f"{indicator} {permission['name']}"] = scope["id"]  # type: ignore[index]

    def test_03_roles_as_in_logto_yaml(self) -> None:
        """Every member role may write (app:artikel); only the board may
        review (artikel:review)."""
        roles = {r["name"]: r for r in logto_config()["roles"]}
        self.assertEqual(sorted(roles), sorted(ROLES))
        for name in ROLES:
            perms = roles[name].get("permissions", {})
            self.assertIn(WRITE, perms.get(S.apps_resource, []), f"{name} must be able to write")
            if name == "board":
                self.assertEqual(perms.get(S.review_resource), [REVIEW])
            else:
                self.assertFalse(perms.get(S.review_resource), f"{name} must not review")
            scope_ids = [S.scopes[f"{indicator} {p}"] for indicator in (S.apps_resource, S.review_resource)
                         for p in perms.get(indicator, [])]
            role = mgmt("POST", "/roles", {"name": name, "description": f"Fake {name} role", "type": "User", "scopeIds": scope_ids})
            S.roles[name] = role["id"]  # type: ignore[index]

    def test_04_single_page_apps(self) -> None:
        wanted = next(a for a in logto_config()["applications"] if a["name"] == "PPI Artikel")
        self.assertEqual(wanted["type"], "SPA")
        self.assertEqual(wanted["redirectUris"], ["https://artikel.ppiirlandia.com/callback"])
        self.assertEqual(wanted["postLogoutRedirectUris"], ["https://artikel.ppiirlandia.com/"])

        def spa(name: str) -> str:
            app = mgmt("POST", "/applications", {
                "name": name,
                "type": "SPA",
                "oidcClientMetadata": {"redirectUris": [f"{PUBLIC_URL}/callback"], "postLogoutRedirectUris": [f"{PUBLIC_URL}/"]},
                # Test only (see module docstring). Off in production.
                "customClientMetadata": {"allowTokenExchange": True, "alwaysIssueRefreshToken": True},
            })
            return app["id"]  # type: ignore[index,return-value]

        S.app_id = spa("PPI Artikel")
        S.other_spa_id = spa("Some other app")

    def test_05_fake_members(self) -> None:
        for user, role, name, _ in PEOPLE:
            profile = {"username": user.replace("-", "_") + "_" + secrets.token_hex(2)}
            if name:
                profile["name"] = name
            created = mgmt("POST", "/users", profile)
            S.users[user] = created["id"]  # type: ignore[index]
            if role:
                mgmt("POST", f"/users/{S.users[user]}/roles", {"roleIds": [S.roles[role]]})

    def test_06_database_as_the_admin_session_sets_it_up(self) -> None:
        """ppi-members.sql, then artikel.sql as role logto, twice (safe to
        run again), then the password the admin would reset in the Neon
        console; the made-up members' university and study level."""
        psql((SSO_DIR / "sql" / "ppi-members.sql").read_text())
        for i in range(2):
            res = psql((SSO_DIR / "sql" / "artikel.sql").read_text())
            self.assertIn("Done: the artikel tables are ready", res.stdout)
            if i == 1:
                self.assertIn("Role ppi_artikel exists; keeping its password.", res.stderr)
        psql("alter role ppi_artikel password :'pw';\n", {"pw": S.app_db_password})
        role = rows("select rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolinherit, rolreplication, rolconnlimit "
                    "from pg_roles where rolname = 'ppi_artikel'")
        self.assertEqual(role, [{"rolsuper": False, "rolcreatedb": False, "rolcreaterole": False, "rolbypassrls": False,
                                 "rolinherit": False, "rolreplication": False, "rolconnlimit": 3}])
        self.assertEqual(rows("select roleid::regrole::text from pg_auth_members where member = 'ppi_artikel'::regrole"), [])
        self.assertEqual(rows("select table_name from information_schema.tables "
                              "where table_schema = 'artikel' and table_type = 'BASE TABLE' order by 1"),
                         [{"table_name": t} for t in ("articles", "decisions", "image_trash", "images", "versions")])
        for user, _, _, member in PEOPLE:
            if member:
                psql("insert into ppi.members (user_id, source, university, study_level) values (:'u', 'imported', :'uni', :'lvl');\n",
                     {"u": S.users[user], "uni": member[0], "lvl": member[1]})

    # ------------------------------------------- first deploy, no app ID --
    def test_07_before_the_app_id_is_set_the_api_is_not_ready(self) -> None:
        """The first Release run deploys before the admin sets
        ARTIKEL_APP_ID: the page loads, the API answers not_ready."""
        start_app(ARTIKEL_APP_ID=None)  # type: ignore[arg-type]
        self.assertIn('"signIn":false', logs(WEB))
        status, _, body = web("/")
        self.assertEqual(status, 200)
        self.assertIn(b'<script type="module" src="/app.js">', body)
        for path, method in (("/api/me", "GET"), ("/api/articles", "GET"), ("/api/articles", "POST"), ("/api/review", "GET"),
                             ("/api/articles/1/submit", "POST"), ("/api/review/1/decide", "POST")):
            status, _, answer = api(None, path, method=method)
            self.assertEqual((status, answer), (503, {"error": "not_ready"}), path)
        status, _, body = web("/config.json")
        self.assertIsNone(json.loads(body)["appId"])

    def test_08_app_starts_with_sign_in(self) -> None:
        start_app()
        self.assertIn('"signIn":true', logs(WEB))
        self.assertIn('"websiteLive":false', logs(WEB))

    # ------------------------------------------------------ access rules --
    def test_10_every_member_role_may_write(self) -> None:
        for user in WRITERS:
            jwt = token(user)
            self.assertIn(WRITE, claims(jwt)["scope"].split(), user)
            self.assertNotIn(REVIEW, claims(jwt)["scope"].split(), user)
            status, _, body = api(jwt)
            self.assertEqual(status, 200, user)
            self.assertEqual(sorted(body), ["level", "name", "options", "university", "websiteLive"], user)  # type: ignore[arg-type]
            self.assertIs(body["websiteLive"], False)  # type: ignore[index]
        # Name options from the member's own data (Logto name, ppi.members).
        self.assertEqual(call("fake-student", "/api/me"), (200, {
            "name": "Fake Penulis Siswa", "university": "Fake University Dublin", "level": "S2",
            "options": {"name": True, "full": True}, "websiteLive": False}))
        self.assertEqual(call("fake-tanpa-data", "/api/me"), (200, {
            "name": "Fake Tanpa Data", "university": None, "level": None, "options": {"name": True, "full": False}, "websiteLive": False}))
        self.assertEqual(call("fake-tanpa-nama", "/api/me"), (200, {
            "name": None, "university": None, "level": None, "options": {"name": False, "full": False}, "websiteLive": False}))
        self.assertEqual(call("fake-student", "/api/articles"), (200, {"articles": []}))

    def test_11_no_app_permission_is_refused(self) -> None:
        """Signed in without a role: no app:artikel in the token, 403 on
        every writing route; nothing is stored."""
        jwt = member_token("fake-tanpa-peran")
        self.assertNotIn(WRITE, claims(jwt).get("scope", "").split())
        for path, method, payload in (("/api/me", "GET", None), ("/api/articles", "GET", None),
                                      ("/api/articles", "POST", {"language": "id"}), ("/api/articles/1", "GET", None),
                                      ("/api/articles/1", "PUT", {"rev": 1}), ("/api/articles/1", "DELETE", None),
                                      ("/api/articles/1/submit", "POST", {"rev": 1}), ("/api/articles/1/byline", "POST", {"byline": "anon"}),
                                      ("/api/images/" + "0" * 32, "GET", None)):
            status, _, body = api(jwt, path, payload, method=method)
            self.assertEqual((status, body), (403, {"error": "forbidden"}), f"{method} {path}")
        status, _, body = api(jwt, "/api/articles/1/images", method="POST", raw=png(), headers={"Content-Type": "image/png"})
        self.assertEqual((status, body), (403, {"error": "forbidden"}))
        self.assertEqual(count("select 1 from artikel.articles"), 0)
        self.assertEqual(gcs(), {})

    def test_12_review_needs_artikel_review(self) -> None:
        """The review API takes only a token for REVIEW_RESOURCE with
        artikel:review: the board's. Writers' review tokens carry no
        permission (403); a writing token is for another audience (401)."""
        jwt = token("fake-board-1", review=True)
        self.assertEqual(claims(jwt)["aud"], S.review_resource)
        self.assertIn(REVIEW, claims(jwt)["scope"].split())
        self.assertEqual(board("fake-board-1", "/api/review"), (200, {"articles": []}))
        routes = (("/api/review", "GET", None), ("/api/review/1", "GET", None),
                  ("/api/review/1/decide", "POST", {"version": 1, "decision": "approved"}),
                  ("/api/review/1/fix", "POST", {"version": 1}), ("/api/review/1/publish", "POST", None),
                  ("/api/review/1/takedown", "POST", {"reason": "Fake alasan panjang"}), ("/api/review/images/" + "0" * 32, "GET", None))
        for user in ("fake-student", "fake-alumni", "fake-alumni-network", "fake-it"):
            writer_review = token(user, review=True)
            self.assertNotIn(REVIEW, claims(writer_review).get("scope", "").split(), user)
            for path, method, payload in routes:
                status, _, body = api(writer_review, path, payload, method=method)
                self.assertEqual((status, body), (403, {"error": "forbidden"}), f"{user} {method} {path}")
        for path, method, payload in routes:
            status, _, body = api(token("fake-board-1"), path, payload, method=method)
            self.assertEqual((status, body), (401, {"error": "unauthorized"}), f"writing token on {path}")
        # And the review token is not a writing token.
        self.assertEqual(api(jwt, "/api/me")[0], 401)
        self.assertEqual(api(jwt, "/api/articles", {"language": "id"}, method="POST")[0], 401)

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
        for path, method in (("/api/articles", "POST"), ("/api/review", "GET"), ("/api/articles/1/images", "POST"),
                             ("/api/images/" + "0" * 32, "GET")):
            self.assertEqual(api(None, path, method=method)[0], 401, path)
        self.assertEqual(api(None, headers={"Cookie": "token=fake"})[0], 401, "cookies are never read")
        self.assertEqual(api(None, headers={"Authorization": f"Basic {base64.b64encode(b'a:b').decode()}"})[0], 401)

    def test_14_another_site_cannot_write(self) -> None:
        for path, method, payload, review_token in (("/api/articles", "POST", {"language": "id"}, False),
                                                    ("/api/articles/1", "PUT", {"rev": 1}, False),
                                                    ("/api/articles/1", "DELETE", None, False),
                                                    ("/api/articles/1/submit", "POST", {"rev": 1}, False),
                                                    ("/api/articles/1/images", "POST", None, False),
                                                    ("/api/review/1/decide", "POST", {"version": 1, "decision": "approved"}, True),
                                                    ("/api/review/1/fix", "POST", {"version": 1}, True)):
            status, _, body = api("fake-board-1", path, payload, method=method, headers={"Origin": "http://evil.test"},
                                  review=review_token)
            self.assertEqual((status, body), (403, {"error": "wrong_origin"}), path)
        self.assertEqual(count("select 1 from artikel.articles"), 0)

    def test_15_routes_and_methods(self) -> None:
        for path in ("/api/nope", "/api", "/api/articles/1/publish", "/api/review/1/submit"):
            self.assertEqual(call("fake-student", path), (404, {"error": "not_found"}), path)
        for path, method, allow in (("/api/articles", "PATCH", "GET, HEAD, POST"), ("/api/me", "POST", "GET, HEAD"),
                                    ("/api/articles/1/submit", "GET", "POST"), ("/api/articles/1", "POST", "GET, HEAD, PUT, DELETE"),
                                    ("/api/review/1/decide", "GET", "POST"), ("/api/review", "DELETE", "GET, HEAD")):
            status, headers, body = api("fake-student", path, method=method)
            self.assertEqual((status, body, headers.get("allow")), (405, {"error": "method_not_allowed"}, allow), f"{method} {path}")
        for path in ("/api/articles/abc", "/api/articles/0", "/api/articles/999999", "/api/images/bukan-foto",
                     "/api/images/" + "a" * 32):
            self.assertEqual(call("fake-student", path), (404, {"error": "not_found"}), path)
        self.assertEqual(board("fake-board-1", "/api/review/999999"), (404, {"error": "not_found"}))

    # ------------------------------------------------- writing, checks --
    def test_20_drafts_and_input_checks(self) -> None:
        self.assertEqual(call("fake-student", "/api/articles", {"language": "fr"}, "POST"),
                         (400, {"error": "bad_request", "reason": "language"}))
        status, _, body = api("fake-student", "/api/articles", method="POST", raw=b'{"language":"id"}', headers={"Content-Type": "text/plain"})
        self.assertEqual((status, body), (415, {"error": "json_only"}))
        status, _, body = api("fake-student", "/api/articles", method="POST", raw=b'{"language":', headers={"Content-Type": "application/json"})
        self.assertEqual((status, body), (400, {"error": "bad_request"}))

        article = new_article("fake-student")
        S.articles["checks"] = article
        got = own("fake-student", article)
        self.assertEqual(sorted(got), OWN_KEYS)
        self.assertEqual((got["state"], got["title"], got["language"], got["sent"], got["live"], got["log"], got["fixes"], got["images"]),
                         ("draft", "", "id", None, False, [], [], []))
        self.assertFalse(got["deleteOn"]["warn"])
        listed = call("fake-student", "/api/articles")[1]["articles"]  # type: ignore[index]
        self.assertEqual([a["id"] for a in listed], [article])

        bad = [
            ({"content": {"type": "doc", "content": []}}, "doc"),
            ({"content": {"type": "doc", "content": [{"type": "script", "content": []}]}}, "node"),
            ({"content": {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Fake\u0007"}]}]}}, "text"),
            ({"content": {"type": "doc", "content": [{"type": "paragraph", "content": [
                {"type": "text", "text": "Fake", "marks": [{"type": "strike"}]}]}]}}, "mark"),
            ({"content": {"type": "doc", "content": [{"type": "paragraph", "content": [
                {"type": "text", "text": "Fake", "marks": [{"type": "link", "attrs": {"href": "javascript:alert(1)"}}]}]}]}}, "link"),
            ({"content": {"type": "doc", "content": [{"type": "heading", "attrs": {"level": 1}, "content": [{"type": "text", "text": "Fake"}]}]}},
             "heading"),
            ({"content": {"type": "doc", "content": [{"type": "paragraph", "attrs": {"align": "justify"}}]}}, "align"),
            ({"content": {"type": "doc", "content": [{"type": "figure", "attrs": {"id": "bukan-id", "alt": "Fake"}}]}}, "figure"),
            ({"content": {"type": "doc", "content": [{"type": "figure", "attrs": {"id": "0" * 32, "alt": ""}}]}}, "alt"),
            ({"content": {"type": "doc", "content": [{"type": "paragraph", "onclick": "alert(1)"}]}}, "node"),
            ({"title": " Fake judul"}, "title"),
            ({"title": "x" * 121}, "title"),
            ({"summary": "x" * 301}, "summary"),
            ({"category": "politik"}, "category"),
            ({"language": "fr"}, "language"),
            ({"cover": "bukan-id"}, "cover"),
        ]
        rev = got["rev"]
        for change, reason in bad:
            status, body = save("fake-student", article, change, rev=rev)
            self.assertEqual((status, body), (400, {"error": "bad_content", "reason": reason}), change)
        self.assertEqual(save("fake-student", article, {}, rev="1"),  # type: ignore[arg-type]
                         (400, {"error": "bad_request", "reason": "rev"}))
        # HTML in the text is only text: stored as typed, never as markup.
        html = doc("<img src=x onerror=alert(1)> <script>alert(1)</script>")
        status, body = save("fake-student", article, {"title": "Fake <b>judul</b>", "content": html}, rev=rev)
        self.assertEqual(status, 200, body)
        self.assertEqual(body, {"rev": rev + 1})
        self.assertEqual((own("fake-student", article)["content"], own("fake-student", article)["title"]), (html, "Fake <b>judul</b>"))
        # A save from an older copy (another tab) is refused.
        self.assertEqual(save("fake-student", article, {"title": "Fake dari tab lain"}, rev=rev), (409, {"error": "changed"}))
        # A photo that is not this article's.
        self.assertEqual(save("fake-student", article, {"content": doc("Fake", figures=(("0" * 32, "Fake foto"),))})[0], 400)
        self.assertEqual(save("fake-student", article, {"cover": "f" * 32})[0], 400)
        # Too big: 413 before the body is read, the connection closes.
        big = {"rev": rev + 1, "title": "", "summary": "", "category": None, "language": "id", "cover": None,
               "content": doc(*["Fake " * 2000] * 30)}
        status, headers, body = api("fake-student", f"/api/articles/{article}", big, "PUT")
        self.assertEqual((status, body, headers.get("connection")), (413, {"error": "too_large"}, "close"))
        # Not ready to send: the server checks what the page checks.
        status, body = submit("fake-student", article)
        self.assertEqual((status, body), (400, {"error": "bad_content", "reason": "summary"}))
        saved("fake-student", article, complete("Fake", content=html))
        self.assertEqual(submit("fake-student", article), (400, {"error": "bad_content", "reason": "title"}))
        saved("fake-student", article, complete("Fake judul cek", category=None))
        self.assertEqual(submit("fake-student", article), (400, {"error": "bad_content", "reason": "category"}))
        saved("fake-student", article, complete("Fake judul cek", content=doc()))
        self.assertEqual(submit("fake-student", article), (400, {"error": "bad_content", "reason": "empty"}))
        saved("fake-student", article, complete("Fake judul cek", summary="Terlalu pendek"))
        self.assertEqual(submit("fake-student", article), (400, {"error": "bad_content", "reason": "summary"}))
        saved("fake-student", article, complete("Fake judul cek"))
        self.assertEqual(submit("fake-student", article, ticks=False), (400, {"error": "bad_request", "reason": "ticks"}))
        self.assertEqual(submit("fake-student", article, byline="nickname"), (400, {"error": "bad_request", "reason": "byline"}))
        self.assertEqual(submit("fake-student", article, byline="name", consent=False), (400, {"error": "bad_request", "reason": "consent"}))
        self.assertEqual(submit("fake-student", article, rev=1), (409, {"error": "changed"}))
        # Another writer's article does not exist for them.
        for method, payload in (("GET", None), ("PUT", {"rev": 1, "title": "", "summary": "", "category": None, "language": "id",
                                                        "cover": None, "content": doc()}), ("DELETE", None)):
            self.assertEqual(call("fake-alumni", f"/api/articles/{article}", payload, method), (404, {"error": "not_found"}), method)
        self.assertEqual(call("fake-alumni", f"/api/articles/{article}/withdraw", method="POST"), (404, {"error": "not_found"}))
        # The board does not see drafts.
        self.assertEqual(board("fake-board-1", f"/api/review/{article}"), (404, {"error": "not_found"}))
        self.assertEqual(board("fake-board-1", "/api/review"), (200, {"articles": []}))
        self.assertEqual(alerts(), [])

    def test_21_photos_through_the_bucket(self) -> None:
        """Photos go to the (fake) bucket under a random name, are checked
        on the server (type, size, no metadata) and are served only to the
        writer, and to the board once sent for review."""
        article = S.articles["checks"]
        first = png()
        photo = uploaded("fake-student", article, first)
        self.assertRegex(photo, r"^[0-9a-f]{32}$")
        stored = gcs()
        self.assertEqual(set(stored), {photo}, "the object is named by the random id, nothing else")
        self.assertEqual(stored[photo]["contentType"], "image/png")
        self.assertEqual(stored[photo]["sha256"], hashlib.sha256(first).hexdigest())
        status, headers, body = api("fake-student", f"/api/images/{photo}")
        self.assertEqual((status, body), (200, first))
        self.assertEqual(headers["content-type"], "image/png")
        self.assertEqual(headers["cache-control"], "private, max-age=600")
        self.assertEqual(headers["content-security-policy"], IMAGE_CSP)
        self.assertEqual(headers["x-content-type-options"], "nosniff")
        self.assertEqual(call("fake-alumni", f"/api/images/{photo}"), (404, {"error": "not_found"}))
        self.assertEqual(board("fake-board-1", f"/api/review/images/{photo}"), (404, {"error": "not_found"}))
        # The same file again: another random name.
        again = uploaded("fake-student", article, first)
        self.assertNotEqual(again, photo)
        status, body = upload("fake-student", article, JPEG, "image/jpeg")
        self.assertEqual(status, 201, body)
        self.assertEqual({k: v for k, v in body.items() if k != "id"}, {"mime": "image/jpeg", "width": 24, "height": 16})  # type: ignore[union-attr]
        S.photos["jpeg"] = body["id"]  # type: ignore[index]
        self.assertEqual(sorted(i["id"] for i in own("fake-student", article)["images"]), sorted([photo, again, body["id"]]))  # type: ignore[index]

        before = set(gcs())
        rows_before = count("select 1 from artikel.images")
        for data, kind, answer in (
            (with_exif(JPEG), "image/jpeg", (400, {"error": "bad_image", "reason": "metadata"})),
            (png(before_data=((b"tEXt", b"Comment\x00Fake camera"),)), "image/png", (400, {"error": "bad_image", "reason": "metadata"})),
            (png(before_data=((b"eXIf", b"MM\x00*" + b"\x00" * 8),)), "image/png", (400, {"error": "bad_image", "reason": "metadata"})),
            (png(trailing=b"<?php echo 1; ?>"), "image/png", (400, {"error": "bad_image", "reason": "png_trailing"})),
            (JPEG + b"trailing", "image/jpeg", (400, {"error": "bad_image", "reason": "jpeg_trailing"})),
            (png(), "image/jpeg", (400, {"error": "bad_image", "reason": "type"})),
            (b"GIF89a\x01\x00\x01\x00\x00\x00\x00;", "image/gif", (400, {"error": "bad_image", "reason": "type"})),
            (b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "image/svg+xml",
             (400, {"error": "bad_image", "reason": "type"})),
            (b"", "image/png", (400, {"error": "bad_image", "reason": "empty"})),
            (b"Fake teks, bukan foto", "text/plain", (415, {"error": "image_only"})),
            (png(), "application/octet-stream", (415, {"error": "image_only"})),
        ):
            self.assertEqual(upload("fake-student", article, data, kind), answer, (kind, data[:12]))
        status, headers, body = api("fake-student", f"/api/articles/{article}/images", method="POST",
                                    raw=b"\xff" * (2 * 1024 * 1024 + 1), headers={"Content-Type": "image/jpeg"})
        self.assertEqual((status, body), (413, {"error": "too_large"}))
        self.assertEqual(upload("fake-alumni", article, png()), (404, {"error": "not_found"}))
        # The bucket is down: the photo is refused and no row is left.
        fake("/gcs/fail", "POST", {"count": 1})
        self.assertEqual(upload("fake-student", article, png()), (503, {"error": "storage_unavailable"}))
        self.assertEqual(count("select 1 from artikel.images"), rows_before)
        self.assertEqual(set(gcs()), before)
        S.photos["figure"], S.photos["spare"] = photo, again

    def test_22_full_flow_review_fix_approve(self) -> None:
        """Draf > Kirim (three ticks, name choice) > Perlu revisi with a
        reason > Kirim lagi > typo fix (the writer sees it) > Disetujui;
        "Tayang" is refused while the website does not exist; the byline
        changes to Anonim without a new review. Discord gets one fixed line
        per submission and nothing else."""
        clear_alerts()
        article = S.articles["checks"]
        figure, cover = S.photos["figure"], S.photos["jpeg"]
        title = "Fake judul artikel pertama"
        saved("fake-student", article, complete(title, cover=cover, content=doc(
            "Fake isi artikel: kalimat pertama yang dibuat-buat.", "Fake paragraf kedua.", figures=((figure, "Fake foto kampus"),))))
        status, got = submit("fake-student", article, "full")
        self.assertEqual(status, 200, got)
        self.assertEqual((got["state"], got["byline"], got["bylineName"], got["bylineUniversity"], got["bylineLevel"]),  # type: ignore[index]
                         ("submitted", "full", "Fake Penulis Siswa", "Fake University Dublin", "S2"))
        # When it was sent: a real time (the list once showed 1 Jan 1970).
        sent_at = datetime.fromisoformat(got["sent"].replace("Z", "+00:00"))  # type: ignore[index]
        self.assertLess(abs((datetime.now(timezone.utc) - sent_at).total_seconds()), 300, got["sent"])  # type: ignore[index]
        first_version = got["reviewVersion"]  # type: ignore[index]
        self.assertIsInstance(first_version, int)

        # The writer cannot change it while it waits (author lock).
        self.assertEqual(save("fake-student", article, complete(title, cover=cover)), (409, {"error": "wrong_state"}))
        self.assertEqual(upload("fake-student", article, png()), (409, {"error": "wrong_state"}))
        self.assertEqual(submit("fake-student", article), (409, {"error": "wrong_state"}))
        self.assertEqual(call("fake-student", f"/api/articles/{article}/reopen", method="POST"), (409, {"error": "wrong_state"}))

        # The board sees it, with the real writer, and its photos.
        status, listed = board("fake-board-1", "/api/review")
        self.assertEqual(status, 200)
        item = next(a for a in listed["articles"] if a["id"] == article)  # type: ignore[index]
        self.assertEqual((item["state"], item["own"], item["title"]), ("submitted", False, title))
        seen = review("fake-board-1", article)
        self.assertEqual(sorted(seen), REVIEW_KEYS)
        self.assertEqual(seen["writer"], {"name": "Fake Penulis Siswa", "gone": False, "writer": True, "you": False})
        self.assertEqual(seen["byline"], {"mode": "full", "name": "Fake Penulis Siswa", "university": "Fake University Dublin", "level": "S2"})
        self.assertEqual((seen["review"]["id"], seen["review"]["kind"], seen["review"]["cover"]), (first_version, "submission", cover))
        self.assertEqual(sorted(seen["review"]["images"]), sorted([figure, cover]))
        status, headers, body = api("fake-board-1", f"/api/review/images/{cover}", review=True)
        self.assertEqual((status, body, headers["content-security-policy"]), (200, JPEG, IMAGE_CSP))
        # A photo uploaded but not in the version under review stays private.
        self.assertEqual(board("fake-board-1", f"/api/review/images/{S.photos['spare']}"), (404, {"error": "not_found"}))
        # Writers cannot decide, even on an article that waits.
        status, _, body = api(token("fake-alumni", review=True), f"/api/review/{article}/decide",
                              {"version": first_version, "decision": "approved"}, "POST")
        self.assertEqual((status, body), (403, {"error": "forbidden"}))

        # Decisions are checked.
        self.assertEqual(decide("fake-board-1", article, "revision"), (400, {"error": "bad_content", "reason": "reason"}))
        self.assertEqual(decide("fake-board-1", article, "revision", "Pendek"), (400, {"error": "bad_content", "reason": "reason"}))
        self.assertEqual(decide("fake-board-1", article, "approved", "Alasan tidak boleh ada"),
                         (400, {"error": "bad_request", "reason": "reason"}))
        self.assertEqual(decide("fake-board-1", article, "maybe"), (400, {"error": "bad_request", "reason": "decision"}))
        self.assertEqual(decide("fake-board-1", article, "approved", version=first_version + 999), (409, {"error": "wrong_state"}))

        reason = "Fake alasan: tolong lengkapi ringkasan dan sumber."
        status, decided = decide("fake-board-1", article, "revision", reason)
        self.assertEqual(status, 200, decided)
        self.assertEqual(decided["state"], "revision")  # type: ignore[index]
        self.assertEqual([(e["decision"], e["by"]["name"]) for e in decided["log"]],  # type: ignore[index]
                         [("submitted", "Fake Penulis Siswa"), ("revision", "Fake Pengurus Satu")])
        mine = own("fake-student", article)
        self.assertEqual(mine["state"], "revision")
        self.assertEqual([(e["decision"], e["reason"], e["byWriter"]) for e in mine["log"]],
                         [("submitted", None, True), ("revision", reason, False)])
        self.assertTrue(all(sorted(e) == ["at", "byWriter", "decision", "reason"] for e in mine["log"]))
        for hidden in ("Fake Pengurus Satu", S.users["fake-board-1"]):
            self.assertNotIn(hidden, json.dumps(mine), "the writer never sees who decided")

        # The writer revises and sends it again.
        saved("fake-student", article, complete(title, cover=cover, summary="Fake ringkasan yang sudah dilengkapi dengan sumber.",
                                                content=doc("Fake isi artikel: kalimat pertama yang dibuat-buat.", "Fake paragraf kedua.",
                                                            figures=((figure, "Fake foto kampus"),))))
        status, got = submit("fake-student", article, "full")
        self.assertEqual((status, got["state"]), (200, "submitted"))  # type: ignore[index]
        version = got["reviewVersion"]  # type: ignore[index]
        self.assertNotEqual(version, first_version)

        # A typo fix by another board member: saved as a new version, both
        # kept, the writer sees before and after.
        seen = review("fake-board-2", article)
        fixed_title = "Fake judul artikel Pertama"
        fix = {"version": version, "title": fixed_title, "summary": seen["review"]["summary"], "content": seen["review"]["content"]}
        status, after = board("fake-board-2", f"/api/review/{article}/fix", fix, "POST")
        self.assertEqual(status, 200, after)
        self.assertEqual((after["review"]["kind"], after["review"]["parent"], after["review"]["title"]),  # type: ignore[index]
                         ("typo_fix", version, fixed_title))
        self.assertEqual([(f["before"]["title"], f["after"]["title"]) for f in after["fixes"]], [(title, fixed_title)])  # type: ignore[index]
        fixed_version = after["review"]["id"]  # type: ignore[index]
        # A typo fix is not a new submission: the list keeps the sent time.
        listed = [a for a in board("fake-board-2", "/api/review")[1]["articles"] if a["id"] == article]  # type: ignore[index]
        self.assertEqual([a["sent"] for a in listed], [own("fake-student", article)["sent"]])
        self.assertIsNotNone(listed[0]["sent"])
        # The old version is no longer the one under review.
        self.assertEqual(board("fake-board-2", f"/api/review/{article}/fix", {**fix, "title": "Fake judul artikel lain"}, "POST"),
                         (409, {"error": "wrong_state"}))
        fix["version"] = fixed_version
        fix["title"] = fixed_title
        self.assertEqual(board("fake-board-2", f"/api/review/{article}/fix", fix, "POST"),
                         (400, {"error": "bad_request", "reason": "no_change"}))
        self.assertEqual(board("fake-board-2", f"/api/review/{article}/fix", {**fix, "summary": ("Fake " + "ringkasan baru " * 18).strip()}, "POST"),
                         (400, {"error": "fix_too_big", "limit": 200, "reason": "size"}))
        self.assertEqual(board("fake-board-2", f"/api/review/{article}/fix", {**fix, "content": doc("Fake tanpa foto")}, "POST"),
                         (400, {"error": "fix_too_big", "limit": 200, "reason": "structure"}), "a fix never removes a photo")
        mine = own("fake-student", article)
        self.assertEqual((mine["title"], mine["state"], mine["reviewVersion"]), (fixed_title, "submitted", fixed_version))
        self.assertEqual(len(mine["fixes"]), 1)
        self.assertEqual(sorted(mine["fixes"][0]), ["after", "at", "before", "version"])
        self.assertEqual((mine["fixes"][0]["before"]["title"], mine["fixes"][0]["after"]["title"]), (title, fixed_title))
        self.assertEqual(mine["fixes"][0]["version"], fixed_version)

        # Approve: only the version now under review.
        self.assertEqual(decide("fake-board-2", article, "approved", version=version), (409, {"error": "wrong_state"}))
        status, decided = decide("fake-board-2", article, "approved")
        self.assertEqual((status, decided["state"], decided["live"]), (200, "approved", False))  # type: ignore[index]
        self.assertEqual(decide("fake-board-1", article, "approved", version=fixed_version), (409, {"error": "wrong_state"}))

        # "Tayang" is off until the website exists (WEBSITE_LIVE=false).
        self.assertEqual(board("fake-board-1", f"/api/review/{article}/publish", method="POST"), (409, {"error": "website_not_live"}))
        self.assertEqual(rows("select live_version_id from artikel.articles where id = :'a'", {"a": str(article)}),
                         [{"live_version_id": None}])

        # The writer switches to Anonim: at once, no new review.
        versions = count("select 1 from artikel.versions where article_id = :'a'", {"a": str(article)})
        decisions = count("select 1 from artikel.decisions where article_id = :'a'", {"a": str(article)})
        self.assertEqual(call("fake-student", f"/api/articles/{article}/byline", {"byline": "name"}, "POST"),
                         (400, {"error": "bad_request", "reason": "consent"}))
        status, mine = call("fake-student", f"/api/articles/{article}/byline", {"byline": "anon", "nameConsent": False}, "POST")
        self.assertEqual(status, 200, mine)
        self.assertEqual((mine["byline"], mine["bylineName"], mine["bylineUniversity"], mine["bylineLevel"], mine["state"],  # type: ignore[index]
                          mine["reviewVersion"]), ("anon", None, None, None, "approved", fixed_version))  # type: ignore[index]
        self.assertEqual(rows("select byline_mode, byline_name, byline_university, byline_level, byline_consent_at "
                              "from artikel.articles where id = :'a'", {"a": str(article)}),
                         [{"byline_mode": "anon", "byline_name": None, "byline_university": None, "byline_level": None,
                           "byline_consent_at": None}])
        self.assertEqual(count("select 1 from artikel.versions where article_id = :'a'", {"a": str(article)}), versions)
        self.assertEqual(count("select 1 from artikel.decisions where article_id = :'a'", {"a": str(article)}), decisions)
        seen = review("fake-board-1", article)
        self.assertEqual(seen["byline"], {"mode": "anon", "name": None, "university": None, "level": None})
        self.assertEqual(seen["state"], "approved")
        status, mine = call("fake-student", f"/api/articles/{article}/byline", {"byline": "name", "nameConsent": True}, "POST")
        self.assertEqual((status, mine["byline"], mine["bylineName"], mine["bylineUniversity"]),  # type: ignore[index]
                         (200, "name", "Fake Penulis Siswa", None))

        # Discord: the fixed line, once per submission; no name, no title.
        sent = alerts()
        self.assertEqual(len(sent), 2, sent)
        for message in sent:
            self.assertEqual(message["path"], urllib.parse.urlsplit(S.discord_url).path)
            self.assertEqual(message["query"], "")
            self.assertEqual(message["contentType"], "application/json")
            self.assertEqual(json.loads(message["body"]), {"content": alert_line(), "allowed_mentions": {"parse": []}})
            for secret_word in [*NAMES, title, fixed_title, "Fake ringkasan", "Fake University", *S.users.values()]:
                self.assertNotIn(secret_word, message["body"])
        S.articles["flow"] = article

    def test_23_withdraw_and_reopen(self) -> None:
        clear_alerts()
        article = written("fake-alumni", "Fake judul untuk ditarik", "name")
        self.assertEqual(len(alerts()), 1)
        status, mine = call("fake-alumni", f"/api/articles/{article}/withdraw", method="POST")
        self.assertEqual((status, mine["state"]), (200, "draft"))  # type: ignore[index]
        self.assertEqual([e["decision"] for e in mine["log"]], ["submitted", "withdrawn"])  # type: ignore[index]
        self.assertEqual(call("fake-alumni", f"/api/articles/{article}/withdraw", method="POST"), (409, {"error": "wrong_state"}))
        self.assertEqual(call("fake-alumni", f"/api/articles/{article}/reopen", method="POST"), (409, {"error": "wrong_state"}))
        # Editable again; a draft that never went live is gone from the
        # board's view.
        version = mine["reviewVersion"]  # type: ignore[index]
        saved("fake-alumni", article, complete("Fake judul untuk ditarik, diperbaiki"))
        self.assertEqual(board("fake-board-1", f"/api/review/{article}"), (404, {"error": "not_found"}))
        self.assertEqual(board("fake-board-1", f"/api/review/{article}/decide", {"version": version, "decision": "approved"}, "POST"),
                         (404, {"error": "not_found"}))
        # An approved article: edit again (a new review is needed).
        flow = S.articles["flow"]
        status, mine = call("fake-student", f"/api/articles/{flow}/reopen", method="POST")
        self.assertEqual((status, mine["state"]), (200, "draft"))  # type: ignore[index]
        self.assertEqual([e["decision"] for e in mine["log"]][-1], "approved", "the approval stays in the log")
        self.assertEqual(call("fake-student", f"/api/articles/{flow}/unpublish", method="POST"), (409, {"error": "wrong_state"}))
        self.assertEqual(len(alerts()), 1)

    def test_24_board_cannot_review_their_own_article(self) -> None:
        clear_alerts()
        article = written("fake-board-1", "Fake judul tulisan pengurus", "full")
        status, listed = board("fake-board-1", "/api/review")
        self.assertEqual(next(a["own"] for a in listed["articles"] if a["id"] == article), True)  # type: ignore[index]
        seen = review("fake-board-1", article)
        self.assertEqual((seen["own"], seen["writer"]["you"]), (True, True))
        self.assertEqual(decide("fake-board-1", article, "approved"), (403, {"error": "own_article"}))
        self.assertEqual(decide("fake-board-1", article, "rejected", "Fake alasan menolak tulisan sendiri"), (403, {"error": "own_article"}))
        fix = {"version": seen["review"]["id"], "title": "Fake judul tulisan Pengurus", "summary": seen["review"]["summary"],
               "content": seen["review"]["content"]}
        self.assertEqual(board("fake-board-1", f"/api/review/{article}/fix", fix, "POST"), (403, {"error": "own_article"}))
        self.assertEqual(review("fake-board-1", article)["state"], "submitted")
        # Another board member decides.
        status, decided = decide("fake-board-2", article, "rejected", "Fake alasan: topik sudah pernah dimuat.")
        self.assertEqual((status, decided["state"]), (200, "rejected"))  # type: ignore[index]
        self.assertEqual(own("fake-board-1", article)["state"], "rejected")
        self.assertEqual(len(alerts()), 1)

    def test_25_name_options_need_the_members_data(self) -> None:
        clear_alerts()
        article = new_article("fake-tanpa-data")
        saved("fake-tanpa-data", article, complete("Fake judul tanpa data"))
        self.assertEqual(submit("fake-tanpa-data", article, "full"), (409, {"error": "byline_unavailable"}))
        status, mine = submit("fake-tanpa-data", article, "name")
        self.assertEqual((status, mine["bylineName"], mine["bylineUniversity"], mine["bylineLevel"]),  # type: ignore[index]
                         (200, "Fake Tanpa Data", None, None))
        self.assertEqual(call("fake-tanpa-data", f"/api/articles/{article}/byline", {"byline": "full", "nameConsent": True}, "POST"),
                         (409, {"error": "byline_unavailable"}))
        # No name in Logto: only Anonim. At most 3 articles wait at a time.
        waiting = []
        for i in range(4):
            article = new_article("fake-tanpa-nama")
            saved("fake-tanpa-nama", article, complete(f"Fake judul tanpa nama {i + 1}"))
            if i == 0:
                self.assertEqual(submit("fake-tanpa-nama", article, "name"), (409, {"error": "byline_unavailable"}))
            status, body = submit("fake-tanpa-nama", article, "anon", consent=False)
            if i < 3:
                self.assertEqual((status, body["byline"], body["bylineName"]), (200, "anon", None))  # type: ignore[index]
                waiting.append(article)
            else:
                self.assertEqual((status, body), (429, {"error": "limit"}))
        self.assertEqual(review("fake-board-1", waiting[0])["writer"]["name"], None)
        self.assertEqual(len(alerts()), 4)

    def test_26_deleting_an_article_deletes_its_photos(self) -> None:
        article = new_article("fake-it")
        photo = uploaded("fake-it", article, png())
        self.assertIn(photo, gcs())
        self.assertEqual(call("fake-it", f"/api/articles/{article}", method="DELETE"), (200, {"deleted": True}))
        wait_until(lambda: photo not in gcs(), "the photo to leave the bucket")
        wait_until(lambda: photo not in trash(), "the trash to empty")
        self.assertEqual(call("fake-it", f"/api/articles/{article}"), (404, {"error": "not_found"}))
        self.assertEqual(call("fake-it", f"/api/images/{photo}"), (404, {"error": "not_found"}))

    # --------------------------------------------- account deletion, job --
    def test_30_deleting_an_account(self) -> None:
        """Logto deletes the user row: drafts go; a live article stays as
        "Anggota PPI Irlandia" with only its live version and photos; the
        photos no copy uses wait in the trash for the bucket clean-up."""
        draft = new_article("fake-pergi")
        draft_photo = uploaded("fake-pergi", draft, png())
        saved("fake-pergi", draft, complete("Fake judul draf yang pergi", content=doc("Fake isi.", figures=((draft_photo, "Fake foto"),))))
        live = new_article("fake-pergi")
        live_photo = uploaded("fake-pergi", live, png())
        live_title = "Fake judul yang sudah tayang"
        saved("fake-pergi", live, complete(live_title, cover=live_photo))
        self.assertEqual(submit("fake-pergi", live, "full")[0], 200)
        self.assertEqual(decide("fake-board-1", live, "approved")[0], 200)
        # The website's switch (later "Tayang"): live as the board decided.
        psql("select artikel.publish(:'b', :'a');\n", {"b": S.users["fake-board-1"], "a": str(live)})
        self.assertTrue(own("fake-pergi", live)["live"])
        # An edit that was never reviewed, with a new photo.
        self.assertEqual(call("fake-pergi", f"/api/articles/{live}/reopen", method="POST")[0], 200)
        edit_photo = uploaded("fake-pergi", live, png())
        saved("fake-pergi", live, complete("Fake judul baru belum ditinjau", cover=edit_photo))
        stored = set(gcs())
        self.assertTrue({draft_photo, live_photo, edit_photo} <= stored)

        delete_account("fake-pergi")
        self.assertEqual(count("select 1 from artikel.articles where id = :'a'", {"a": str(draft)}), 0)
        self.assertEqual(rows("select author_id, state, title, byline_mode, byline_name, byline_university, byline_level, "
                              "live_version_id is not null as live, cover_image from artikel.articles where id = :'a'", {"a": str(live)}),
                         [{"author_id": None, "state": "approved", "title": live_title, "byline_mode": "anon", "byline_name": None,
                           "byline_university": None, "byline_level": None, "live": True, "cover_image": live_photo}])
        self.assertEqual(rows("select id from artikel.images where article_id = :'a'", {"a": str(live)}), [{"id": live_photo}])
        self.assertEqual(count("select 1 from artikel.versions where article_id = :'a'", {"a": str(live)}), 1)
        self.assertEqual(count("select 1 from ppi.members where user_id = :'u'", {"u": S.users["fake-pergi"]}), 0)
        self.assertTrue({draft_photo, edit_photo} <= trash())
        self.assertNotIn(live_photo, trash())
        seen = review("fake-board-1", live)
        self.assertEqual((seen["writer"], seen["byline"]["mode"], seen["live"]), ({"name": None, "gone": True}, "anon", True))
        # The old token still verifies, but the account is gone.
        self.assertEqual(call("fake-pergi", "/api/me"), (403, {"error": "no_account"}))
        self.assertEqual(call("fake-pergi", "/api/articles", {"language": "id"}, "POST"), (403, {"error": "no_account"}))
        S.photos.update(draft_gone=draft_photo, edit_gone=edit_photo, live=live_photo)

    def test_31_daily_clean_up_with_a_github_token(self) -> None:
        """POST /jobs/cleanup takes only a GitHub Actions OIDC token of
        artikel-cleanup.yml on main (scheduled or started by hand) for this
        app, and deletes the trashed photos from the bucket."""
        # A delete while the bucket is down: the photos wait in the trash
        # (the background clean-up after a delete takes the whole trash).
        article = new_article("fake-it")
        photo = uploaded("fake-it", article, png())
        failed = logs(WEB).count('"event":"trash_incomplete"')
        fake("/gcs/fail", "POST", {"count": 50})
        self.assertEqual(call("fake-it", f"/api/articles/{article}", method="DELETE"), (200, {"deleted": True}))
        wait_until(lambda: logs(WEB).count('"event":"trash_incomplete"') > failed, "the failed bucket delete")
        fake("/gcs/fail", "POST", {"count": 0})
        self.assertIn(photo, gcs())
        waiting = trash()
        self.assertTrue({photo, S.photos["draft_gone"], S.photos["edit_gone"]} <= waiting)

        now = int(time.time())
        for jwt, answer in (
            (None, 401),
            ("not.a.token", 401),
            (job_token(other_key=True), 401),
            (job_token(aud="https://artikel.ppiirlandia.com"), 401),
            (job_token(aud=f"{PUBLIC_URL}/jobs/cleanup"), 401),
            (job_token(iss="https://token.actions.example.test"), 401),
            (job_token(iat=now - 900, nbf=now - 900, exp=now - 600), 401),
            (job_token(iat=now - 1200, nbf=now - 1200, exp=now + 300), 401),
            (job_token(sub=None), 401),
            (job_token(repository="someone/platform-ppiirlandia"), 403),
            (job_token(ref="refs/heads/feat/x"), 403),
            (job_token(workflow_ref=f"{REPOSITORY}/.github/workflows/artikel-ci.yml@refs/heads/main"), 403),
            (job_token(workflow_ref=f"{REPOSITORY}/.github/workflows/artikel-cleanup.yml@refs/heads/feat/x"), 403),
            (job_token(event_name="push"), 403),
            (job_token(event_name="pull_request"), 403),
            (job_token(event_name=None), 403),
            (token("fake-board-1"), 401),
            (token("fake-board-1", review=True), 401),
        ):
            status, headers, body = job(jwt)
            self.assertEqual(status, answer, body)
            if answer == 401:
                self.assertEqual((body, headers.get("www-authenticate")), ({"error": "unauthorized"}, "Bearer"))
            else:
                self.assertEqual(body, {"error": "forbidden"})
        good = job_token()
        status, headers, body = job(good, headers={"Origin": PUBLIC_URL})
        self.assertEqual((status, body), (403, {"error": "wrong_origin"}), "the job never comes from a browser")
        status, headers, body = job(good, method="GET")
        self.assertEqual((status, body, headers.get("allow")), (405, {"error": "method_not_allowed"}, "POST"))
        self.assertEqual(trash(), waiting, "nothing deleted by refused calls")
        self.assertIn(photo, gcs())

        status, _, body = job(good)
        self.assertEqual((status, body), (200, {"deleted": len(waiting)}))
        self.assertEqual(trash(), set())
        left = set(gcs())
        for gone in (photo, S.photos["draft_gone"], S.photos["edit_gone"]):
            self.assertNotIn(gone, left)
        self.assertIn(S.photos["live"], left, "the live article's photo stays")
        self.assertIn(S.photos["jpeg"], left)
        status, _, body = job(job_token(event_name="workflow_dispatch"))
        self.assertEqual((status, body), (200, {"deleted": 0}))

    # ------------------------------------------------------------ design --
    def test_65_design_files(self) -> None:
        """The design foundation from assets/ui, the official logo and the
        toolbar icons, served by the image exactly as in the repo."""
        for path, kind, source in (
            ("/ui/ppi.css", "text/css; charset=utf-8", ASSETS_DIR / "ui" / "ppi.css"),
            ("/ui/theme.js", "text/javascript; charset=utf-8", ASSETS_DIR / "ui" / "theme.js"),
            ("/ui/fonts/inter-400.woff2", "font/woff2", ASSETS_DIR / "ui" / "fonts" / "inter-400.woff2"),
            ("/ui/fonts/dm-sans-700.woff2", "font/woff2", ASSETS_DIR / "ui" / "fonts" / "dm-sans-700.woff2"),
            ("/brand/ppi-logo-main.svg", "image/svg+xml", ASSETS_DIR / "brand" / "ppi-logo-main.svg"),
            ("/icons/bold.svg", "image/svg+xml", APP_DIR / "web" / "icons" / "bold.svg"),
            ("/icons/table.svg", "image/svg+xml", APP_DIR / "web" / "icons" / "table.svg"),
        ):
            status, headers, body = web(path)
            self.assertEqual((status, headers["content-type"]), (200, kind), path)
            self.assertEqual(body, source.read_bytes(), path)
            self.assertEqual(headers["x-content-type-options"], "nosniff", path)
        self.assertEqual(web("/brand/ppi-logo-main.svg")[1]["content-security-policy"], LOGO_CSP)
        for path in ("/ui/README.md", "/ui/fonts/SHA256SUMS", "/ui/", "/ui/../web/index.html", "/icons/LICENSE-lucide.txt",
                     "/icons/../server/index.js", "/web/content.js", "/server/index.js", "/package.json", "/dist/app.js",
                     "/brand/ppi-logo-main-email.png"):
            self.assertEqual(web(path)[0], 404, path)
        status, headers, body = web("/")
        html = body.decode()
        order = [html.index(s) for s in ('<script src="/ui/theme.js">', '<link rel="stylesheet" href="/ui/ppi.css">',
                                         '<link rel="stylesheet" href="/style.css">')]
        self.assertEqual(order, sorted(order))
        self.assertIn('<a class="brand" href="/"><img src="/brand/ppi-logo-main.svg" alt="PPI Irlandia" width="27" height="40"></a>', html)
        self.assertIn('<meta name="robots" content="noindex">', html)
        # One file field: photos only (the server checks them again).
        self.assertTrue(all('accept="image/jpeg,image/png,image/webp"' in f for f in re.findall(r'<input[^>]*type="file"[^>]*>', html)))

    def test_66_every_screen_in_chrome_both_themes(self) -> None:
        """Tulis Artikel in headless Chrome (screens.mjs): made-up members
        sign in through Logto's own page and write, send, fix and read the
        change as people would. The run fails on any CSP violation, console
        error or failed request on the app's origin; the toolbar works under
        the strict CSP; every screen is measured as docs/design.md section
        10 can be measured. Screenshots go to $SCREENSHOTS (CI keeps them)."""
        found = subprocess.run(["node", str(SCREENS_TOOL), "--chrome"], capture_output=True, text=True, timeout=60)
        if found.returncode == 3 and os.environ.get("CI") != "true":
            self.skipTest("no Chrome on this computer (CI has one)")
        self.assertEqual(found.returncode, 0, found.stderr)

        logins = {}
        for key, user, role, member in (("writer", "fake-desain-penulis", "student", ("Fake University Dublin", "master")),
                                        ("no-level", "fake-desain-tanpa-jenjang", "alumni", ("Fake University Cork", "")),
                                        ("board", "fake-desain-pengurus", "board", None)):
            login = {"username": user.replace("-", "_") + "_" + secrets.token_hex(2), "password": secrets.token_urlsafe(18)}
            created = mgmt("POST", "/users", {**login, "name": user.replace("-", " ").title()})
            S.users[user] = created["id"]  # type: ignore[index]
            mgmt("POST", f"/users/{S.users[user]}/roles", {"roleIds": [S.roles[role]]})
            if member:
                psql("insert into ppi.members (user_id, source, university, study_level) "
                     "values (:'u', 'imported', :'uni', nullif(:'lvl', ''));\n", {"u": S.users[user], "uni": member[0], "lvl": member[1]})
            logins[key] = login
        shots = Path(os.environ.get("SCREENSHOTS") or tempfile.mkdtemp(prefix="artikel-screenshots-"))
        with tempfile.TemporaryDirectory(prefix="artikel-plan-") as tmp:
            photo = Path(tmp) / "kamera.jpg"
            photo.write_bytes(with_exif(JPEG))  # camera data the page must drop
            # The article for the typo-fix form: a list, a table and a photo,
            # sent by another member (the board cannot fix their own).
            fixer = new_article("fake-desain-tanpa-jenjang")
            fix_photo = uploaded("fake-desain-tanpa-jenjang", fixer, png())
            fix_title = "Fake artikel untuk perbaikan kecil"
            saved("fake-desain-tanpa-jenjang", fixer, complete(fix_title, content=fix_target_content(fix_photo)))
            status, body = submit("fake-desain-tanpa-jenjang", fixer, "anon", consent=False)
            self.assertEqual(status, 200, body)
            plan = screens_plan(logins, shots, photo, fix_title)
            S.titles += plan.pop("titles")
            plan_file = Path(tmp) / "plan.json"
            plan_file.write_text(json.dumps(plan))  # made-up logins of this run only
            res = subprocess.run(["node", str(SCREENS_TOOL), str(plan_file)], capture_output=True, text=True, timeout=1800)
        print(f"\n  screenshots: {shots}", file=sys.stderr)
        self.assertEqual(res.returncode, 0, res.stderr[-3000:])
        result = json.loads(res.stdout)
        self.assertIsNone(result["failure"])
        self.assertEqual(result["problems"], [], "no CSP violation, console error or failed request")
        self.assertTrue(all(re.match(r"^/api/review 403", a) for a in result["allowed"] if "/fix" not in a), result["allowed"])
        self.assertEqual([a for a in result["allowed"] if "/fix" in a], [f"/api/review/{fixer}/fix 400"], "one refused fix")

        expected = {"home": len(WIDTHS) * 2, "editor": 4, "submit-dialog": 4, "submit-dialog-no-level": 1, "review-diff": 4,
                    "fix-warning": 4, "author-diff": 4}
        self.assertEqual({k: len(v) for k, v in result["screens"].items()}, expected)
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
                if m["dialogs"]:
                    # A dialog opened by a click focuses its first choice
                    # (no ring for a mouse user); the focus stays inside it.
                    self.assertEqual(m["dialogs"], ["byline-dialog"], where)
                    self.assertTrue(f["id"].startswith("byline-"), f"{where}: focus inside the dialog")
                else:
                    self.assertTrue(f["visible"] and f["style"] != "none" and f["width"] >= 2, f"{where}: visible focus on {f}")
                    self.assertEqual(f["color"], FOCUS[theme], f"{where}: focus ring colour token")
        toggle = result["toggle"]
        self.assertEqual(toggle["before"], {"theme": "light", "stored": None, "label": THEME_LABEL["light"]})
        self.assertEqual(toggle["clicked"], {"theme": "dark", "stored": "dark", "label": THEME_LABEL["dark"]})
        self.assertEqual(toggle["reloaded"], toggle["clicked"])
        self.assertEqual(toggle["measure"]["bg"], BG["dark"])

        # What the screens stored: sent for review, the board's fix, and a
        # cover photo without the camera data (the page drew it again).
        article = int(result["values"]["submittedId"])
        mine = own("fake-desain-penulis", article)
        self.assertEqual((mine["state"], mine["byline"], mine["title"], len(mine["fixes"])),
                         ("submitted", "full", "Belajar di Irlandia: Catatan Pertama", 1))
        status, headers, cover = api("fake-desain-penulis", f"/api/images/{mine['cover']}")
        self.assertEqual((status, headers["content-type"]), (200, "image/jpeg"))
        self.assertTrue(cover.startswith(b"\xff\xd8"))  # type: ignore[union-attr]
        for marker in (b"Exif", FAKE_EXIF_TEXT, b"GPS"):
            self.assertNotIn(marker, cover, "camera data must not reach the bucket")

        # The typo-fix form: four small fixes saved, the photo kept, nothing
        # else sent (the "Kirim kembali" button only prepares a decision).
        fixed = own("fake-desain-tanpa-jenjang", fixer)
        self.assertEqual((fixed["state"], len(fixed["fixes"]), fixed["title"]), ("submitted", 4, fix_title))
        def texts(node: dict) -> list[str]:
            return [node["text"]] if node.get("type") == "text" else [t for child in node.get("content", []) for t in texts(child)]
        blocks = fixed["content"]["content"]
        self.assertEqual([b["type"] for b in blocks], ["paragraph", "bulletList", "table", "figure"])
        self.assertEqual(texts(fixed["content"]), ["Fake catatan dengan salah ketik di sini.", "Fake poin pertama",
                                                   "Fake sel satu", "Fake sel kedua", "Fake sel tiga", "Fake sel empat"])
        self.assertEqual(blocks[3]["attrs"]["id"], fix_photo)
        self.assertNotIn("marks", json.dumps(fixed["content"]), "no bold or link was saved")
        self.assertNotIn("revision", [entry["decision"] for entry in fixed["log"]])

    # ------------------------------------------------------------ the app --
    def test_70_page_config_and_headers(self) -> None:
        page_csp = ("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; font-src 'self'; "
                    f"connect-src 'self' {ENDPOINT}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
        for path in ("/", "/callback?code=fake&state=fake", "/tulis/1", "/tinjauan", "/tinjauan/12"):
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
        for path in ("/tulis", "/tulis/abc", "/tinjauan/0", "/index.html"):
            self.assertEqual(web(path)[0], 404, path)
        status, headers, body = web("/config.json")
        self.assertEqual(json.loads(body), {"endpoint": ENDPOINT, "appId": S.app_id, "resource": S.apps_resource,
                                            "reviewResource": S.review_resource, "platformUrl": PLATFORM_URL, "websiteLive": False})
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
        for path in ("/app/server/index.js", "/app/server/articles.js", "/app/server", "/app/dist/app.js", "/app/web/index.html",
                     "/app/web/style.css", "/app/web/content.js", "/app/web/icons/bold.svg", "/app/package.json", "/app/node_modules",
                     "/assets/brand/ppi-logo-main.svg", "/assets/brand/ppi-8bit-teal.svg", "/assets/ui/ppi.css", "/assets/ui/theme.js",
                     "/assets/ui/fonts/inter-400.woff2", "/assets/ui/icons/moon.svg"):
            self.assertNotEqual(docker("exec", WEB, "test", "-w", path, check=False).returncode, 0, path)
        for tool in ("npm", "npx", "corepack"):
            self.assertNotEqual(docker("exec", WEB, "sh", "-c", f"command -v {tool}", check=False).returncode, 0, f"{tool} is in the image")

    def test_73_no_names_titles_or_tokens_in_logs(self) -> None:
        """Article numbers and error codes only: no name, title, text,
        account ID, token, photo name or secret (GDPR-07)."""
        text = logs(WEB)
        for user_id in S.users.values():
            self.assertNotIn(user_id, text)
        for value in [*NAMES, *S.titles, "Fake isi", "Fake ringkasan", "Fake alasan", "Fake University", "Fake foto", "Belajar"]:
            self.assertNotIn(value, text)
        for photo in S.photos.values():
            self.assertNotIn(photo, text)
        self.assertNotIn("eyJ", text)  # no JWT
        for secret in (S.app_db_password, S.db_password, urllib.parse.urlsplit(S.discord_url).path, "discord.test", "fake-gcs-"):
            self.assertNotIn(secret, text)
        for event in ("created", "deleted", "refused", "token_rejected", "submitted", "image_added", "storage_failed", "decided",
                      "fixed", "cleanup", "trash_incomplete"):
            self.assertIn(f'"event":"{event}"', text)
        self.assertNotIn('"event":"server_error"', text)
        self.assertNotIn('"event":"alert_failed"', text)
        # The fakes' own output: nothing but the start line.
        self.assertRegex(logs(FAKES).strip(), r"^fakes ready on [0-9]+ and [0-9]+$")
        refused = fake("/seen")["refused"]  # type: ignore[index]
        self.assertTrue(all(r["status"] == 503 for r in refused), f"the app called the fakes wrongly: {refused}")

    def test_74_stops_quickly(self) -> None:
        started = time.time()
        docker("stop", "-t", "15", WEB)
        self.assertLess(time.time() - started, 11, "must stop within Cloud Run's 10 s")
        self.assertEqual(docker("inspect", "-f", "{{.State.ExitCode}}", WEB).stdout.strip(), "0", logs(WEB)[-2000:])

    def test_75_bad_settings_refuse_to_start(self) -> None:
        secret = json.loads(S.env["ARTIKEL_CONFIG"])
        wrong_role = json.dumps({**secret, "dbUrl": f"postgresql://logto:{S.db_password}@{DB_HOST}:5432/logto?sslmode=disable"})
        for change, message in (
            ({"ARTIKEL_APP_ID": "Not An Id"}, 'ARTIKEL_APP_ID must be the Logto application ID of "PPI Artikel"'),
            ({"LOGTO_ENDPOINT": "http://sso.example.com"}, "LOGTO_ENDPOINT must use https://"),
            ({"ARTIKEL_CONFIG": wrong_role}, "ARTIKEL_CONFIG.dbUrl must use the role ppi_artikel"),
            ({"ARTIKEL_CONFIG": ""}, "ARTIKEL_CONFIG is not set or is not JSON"),
            ({"ARTIKEL_CONFIG": json.dumps({**secret, "githubToken": "x"})}, "ARTIKEL_CONFIG has unknown keys: githubToken"),
            ({"ARTIKEL_CONFIG": json.dumps({**secret, "discordUrl": "https://discord.example.com/api/webhooks/1/x"})},
             "ARTIKEL_CONFIG.discordUrl must be a Discord webhook URL"),
            ({"GCS_API_URL": "https://storage.example.com"}, "GCS_API_URL may only name a test host; production always uses Google"),
            ({"METADATA_URL": "https://metadata.example.com"}, "METADATA_URL may only name a test host; production always uses Google"),
            ({"GITHUB_JWKS_URL": "https://github.example.com/jwks"}, "GITHUB_JWKS_URL may only name a test host; production always uses GitHub"),
            ({"REVIEW_RESOURCE": S.env["APPS_RESOURCE"]}, "REVIEW_RESOURCE must differ from APPS_RESOURCE"),
            ({"BUCKET": "Bukan Bucket"}, "BUCKET must be a bucket name"),
            ({"WEBSITE_LIVE": "yes"}, 'WEBSITE_LIVE must be "true" or "false"'),
            ({"PORT": "http"}, "PORT must be a port number"),
        ):
            env = {**S.env, **change}
            args = ["run", "--rm"]
            for key in env:
                args += ["-e", key]
            res = docker(*args, ARTIKEL_IMAGE, env={**os.environ, **env}, check=False, timeout=60)
            self.assertNotEqual(res.returncode, 0, change)
            self.assertIn(f"ppi-artikel: cannot start: {message}", res.stderr)
            for value in (S.db_password, S.app_db_password, urllib.parse.urlsplit(S.discord_url).path):
                self.assertNotIn(value, res.stdout + res.stderr)


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2, failfast=True).result
    for note in S.notes:
        print("note:", note)
    sys.exit(0 if result.wasSuccessful() else 1)
