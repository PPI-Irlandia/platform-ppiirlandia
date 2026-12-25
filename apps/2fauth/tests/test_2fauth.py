#!/usr/bin/env python3
"""End-to-end tests for the PPI Irlandia 2FAuth package.

Runs the real images with docker: the app, PostgreSQL 18 with TLS, and
Mailpit (a fake mail server) with STARTTLS. Every value is made up: fake
keys, fake accounts, the public example TOTP secret JBSWY3DPEHPK3PXP and
documentation-only IP ranges (RFC 5737).

Run with tests/run.sh (it builds the images first). Needs docker, openssl
and Python 3.10+. Tests run in order and share one set of containers.
"""

from __future__ import annotations

import base64
import concurrent.futures
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.parse
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP_DIR = HERE.parent
sys.path.insert(0, str(APP_DIR / "scripts"))

from twofauth_client import Client, settings_as_dict, unwrap  # noqa: E402

APP_IMAGE = os.environ.get("APP_IMAGE", "ppi-2fauth:ci")
BACKUP_IMAGE = os.environ.get("BACKUP_IMAGE", "ppi-2fauth-backup:ci")
PG_IMAGE = "docker.io/library/postgres:18.7-alpine3.25@sha256:8b91ad9fee480dd9c050dd82285299bd6922db2a7cf19afb00fdb936ec561ce5"
MAILPIT_IMAGE = "docker.io/axllent/mailpit:v1.35.1@sha256:1f1a10999bb1ff72519f4d2693b1e08d878dd90f3beeb6abb5ecf1889f960721"

NET = "ppi2fa-net"
# Link-local, like the address Cloud Run's front end connects from. The
# docker gateway (the source of requests sent to published ports) is in it,
# so the tests exercise the exact production TRUSTED_PROXIES value.
SUBNET = "169.254.250.0/24"
DB = "ppi2fa-db"
MAIL = "ppi2fa-mail"
MAIL_PLAIN = "ppi2fa-mail-plain"
APP = "ppi2fa-app"
APP_PORT = 18000
ALT_PORT = 18001
MAILPIT_API = "http://127.0.0.1:18025"

FAKE_TOTP_SECRET = "JBSWY3DPEHPK3PXP"
TOTP_URI = f"otpauth://totp/Example:alice@example.com?secret={FAKE_TOTP_SECRET}&issuer=Example"
BLOCKED_MESSAGE = "Self-service recovery is turned off"


def _password() -> str:
    return "Fake-" + secrets.token_urlsafe(15)


class S:
    """Shared state for the whole run (made-up values only)."""

    tmp: Path
    app_key = "base64:" + base64.b64encode(os.urandom(32)).decode()
    other_app_key = "base64:" + base64.b64encode(os.urandom(32)).decode()
    db_root_password = secrets.token_hex(16)
    db_app_password = secrets.token_hex(16)
    db_backup_password = secrets.token_hex(16)
    mail_username = "fake-smtp-user-" + secrets.token_hex(4)
    mail_password = "fake-smtp-pass-" + secrets.token_hex(8)
    admin_name = "Test Admin"
    admin_email = "admin-" + secrets.token_hex(3) + "@example.com"
    admin_password = _password()
    member_email = "member-" + secrets.token_hex(3) + "@example.com"
    member_password = _password()
    member_new_password = _password()
    passport_private = ""
    passport_public = ""
    other_passport_public = ""
    ec_private = ""
    reset_token = ""
    pat = ""
    account_id = 0
    member_id = 0
    admin_id = 0
    logs: dict[str, str] = {}
    memory_peaks: dict[str, int] = {}
    ip_counter = 0
    notes: list[str] = []


# ---------------------------------------------------------------- helpers --
def run(*args: str, check: bool = True, timeout: int = 300, input_text: str | None = None) -> subprocess.CompletedProcess:
    proc = subprocess.run(list(args), capture_output=True, text=True, timeout=timeout, input=input_text)
    if check and proc.returncode != 0:
        # Show the command name and the tail of stderr only: arguments may hold
        # (fake) secrets and add nothing to the error.
        raise AssertionError(f"`{args[0]} {args[1] if len(args) > 1 else ''}` failed ({proc.returncode}): {proc.stderr[-2000:]}")
    return proc


def docker(*args: str, **kw) -> subprocess.CompletedProcess:
    return run("docker", *args, **kw)


def psql(sql: str, database: str = "twofauth") -> str:
    out = docker("exec", "-i", DB, "psql", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", database, "-tAq", input_text=sql)
    return out.stdout.strip()


def owner_psql_file(name: str, backup_password: str | None = None) -> subprocess.CompletedProcess:
    """Run a backup/*.sql file with psql as the owner role (twofauth_app),
    the way docs/backup-restore.md does on Neon."""
    env = ["-e", f"TWOFAUTH_BACKUP_PASSWORD={backup_password}"] if backup_password else []
    return docker("exec", *env, "-e", f"PGPASSWORD={S.db_app_password}", DB, "psql", "-X", "-v", "ON_ERROR_STOP=1",
                  "-h", "127.0.0.1", "-U", "twofauth_app", "-d", "twofauth", "-f", f"/backup-sql/{name}", check=False)


def next_ip() -> str:
    """A different documentation IP for each client, so the per-IP sign-in
    limit (10 per minute) never trips by accident."""
    S.ip_counter += 1
    n = S.ip_counter
    return f"198.18.{n // 250}.{n % 250 + 1}"


def client(port: int = APP_PORT, ip: str | None = None) -> Client:
    return Client(f"http://127.0.0.1:{port}", extra_headers={"X-Forwarded-For": ip or next_ip()})


def totp(secret_b32: str, at: int, period: int = 30, digits: int = 6) -> str:
    key = base64.b32decode(secret_b32.upper() + "=" * (-len(secret_b32) % 8))
    digest = hmac.new(key, struct.pack(">Q", at // period), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code = (struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF) % (10 ** digits)
    return str(code).zfill(digits)


def openssl(*args: str) -> None:
    run("openssl", *args)


def make_certs(folder: Path) -> None:
    """Fake CA, a server certificate for the database and one for Mailpit."""
    openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=ppi2fa-test-ca",
            "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign",
            "-keyout", str(folder / "ca.key"), "-out", str(folder / "ca.crt"))
    for name in (DB, MAIL):
        openssl("req", "-newkey", "rsa:2048", "-nodes", "-subj", f"/CN={name}",
                "-keyout", str(folder / f"{name}.key"), "-out", str(folder / f"{name}.csr"))
        ext = folder / f"{name}.ext"
        ext.write_text(f"subjectAltName=DNS:{name}\nextendedKeyUsage=serverAuth\n")
        openssl("x509", "-req", "-in", str(folder / f"{name}.csr"), "-CA", str(folder / "ca.crt"),
                "-CAkey", str(folder / "ca.key"), "-CAcreateserial", "-days", "2",
                "-extfile", str(ext), "-out", str(folder / f"{name}.crt"))
    for item in folder.iterdir():
        item.chmod(0o644)  # fake keys; containers run as other users


def production_env() -> dict[str, str]:
    env = {}
    for line in (APP_DIR / "deploy" / "env.yaml").read_text().splitlines():
        match = re.match(r'^([A-Z0-9_]+):\s*"(.*)"\s*$', line)
        if match:
            env[match.group(1)] = match.group(2)
    return env


def db_url(database: str = "twofauth", rootcert: str = "/run/ppi-ci/ca.crt") -> str:
    return (f"pgsql://twofauth_app:{S.db_app_password}@{DB}:5432/{database}"
            f"?sslmode=verify-full&sslrootcert={urllib.parse.quote(rootcert, safe='/')}")


# The four secrets travel as one JSON secret, TWOFAUTH_CONFIG (deploy/secrets.txt).
# JSON key -> the variable start.sh exports.
CONFIG_KEYS = {
    "appKey": "APP_KEY",
    "dbUrl": "DB_URL",
    "passportPrivateKey": "PASSPORT_PRIVATE_KEY",
    "mailPassword": "MAIL_PASSWORD",
}


def pack_config(env: dict[str, str]) -> dict[str, str]:
    """Moves the four secrets into TWOFAUTH_CONFIG, as Cloud Run passes them."""
    env = dict(env)
    config = {key: env.pop(name) for key, name in CONFIG_KEYS.items()}
    env["TWOFAUTH_CONFIG"] = json.dumps(config)
    return env


def app_env(database: str = "twofauth", app_key: str | None = None, packed: bool = True,
            **overrides: str) -> dict[str, str]:
    """Settings for the app container. packed=False gives the four secrets as
    plain variables, for commands that do not go through start.sh."""
    env = production_env()
    # Test-only differences from production (documented in docs/setup.md):
    # Mailpit instead of Brevo (with a fake SMTP login), and its certificate
    # is self-signed.
    env["MAIL_URL"] = env["MAIL_URL"].replace("smtp-relay.brevo.com:587", f"{MAIL}:1025")
    env["MAIL_VERIFY_SSL_PEER"] = "false"
    env.update({
        "APP_KEY": app_key or S.app_key,
        "DB_URL": db_url(database),
        # No PASSPORT_PUBLIC_KEY: start.sh derives it, as in production.
        "PASSPORT_PRIVATE_KEY": S.passport_private,
        "MAIL_USERNAME": S.mail_username,
        "MAIL_PASSWORD": S.mail_password,
    })
    env.update(overrides)
    return pack_config(env) if packed else env


def env_args(env: dict[str, str]) -> list[str]:
    args: list[str] = []
    for key, value in env.items():
        args += ["-e", f"{key}={value}"]
    return args


def start_app(name: str = APP, port: int = APP_PORT, **env_kw) -> None:
    docker("run", "-d", "--name", name, "--network", NET,
           "-p", f"127.0.0.1:{port}:8000",
           # Same memory as Cloud Run; the container disk is in memory there.
           "--memory=512m", "--memory-swap=512m",
           "--tmpfs", "/2fauth:uid=1000,gid=1000,mode=0700",
           "-v", f"{S.tmp / 'certs' / 'ca.crt'}:/run/ppi-ci/ca.crt:ro",
           *env_args(app_env(**env_kw)), APP_IMAGE)
    wait_ready(name, port)


def wait_ready(name: str, port: int, timeout: int = 180) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        state = docker("inspect", "-f", "{{.State.Running}}", name, check=False).stdout.strip()
        if state == "false":
            logs = docker("logs", "--tail", "60", name, check=False)
            raise AssertionError(f"{name} stopped while starting:\n{logs.stdout}\n{logs.stderr}")
        try:
            if client(port).get("/", headers={"Accept": "text/html"}).status == 200:
                return
        except OSError:
            pass
        time.sleep(2)
    raise AssertionError(f"{name} did not become ready in {timeout}s")


def stop_app(name: str = APP) -> None:
    """Keep the logs and peak memory, then remove the container. A new
    container is the closest thing to a new Cloud Run revision."""
    peak = docker("exec", name, "cat", "/sys/fs/cgroup/memory.peak", check=False).stdout.strip()
    if peak.isdigit():
        S.memory_peaks[name] = max(S.memory_peaks.get(name, 0), int(peak))
    logs = docker("logs", name, check=False)
    S.logs[f"{name}-{len(S.logs)}"] = logs.stdout + logs.stderr
    docker("rm", "-f", name, check=False)


def new_revision() -> None:
    stop_app(APP)
    start_app(APP, APP_PORT)


def admin_client(port: int = APP_PORT) -> Client:
    c = client(port)
    resp = c.login(S.admin_email, S.admin_password)
    assert resp.status == 200, f"admin sign-in failed: HTTP {resp.status}"
    return c


def landing_settings(port: int = APP_PORT) -> dict:
    return client(port).start_session()


def first_admin(command: str, port: int = APP_PORT) -> subprocess.CompletedProcess:
    args = [sys.executable, str(APP_DIR / "scripts" / "first_admin.py"), command,
            "--base-url", f"http://127.0.0.1:{port}", "--email", S.admin_email]
    if command == "create":
        args += ["--name", S.admin_name]
    env = {**os.environ, "FIRST_ADMIN_PASSWORD": S.admin_password}
    return subprocess.run(args, capture_output=True, text=True, env=env, timeout=120)


def mailpit_messages(api: str = MAILPIT_API) -> list[dict]:
    c = Client(api)
    resp = c.get("/api/v1/messages")
    assert resp.status == 200, f"mailpit API: HTTP {resp.status}"
    return resp.json().get("messages", [])


# ------------------------------------------------------------ module setup --
def setUpModule() -> None:  # noqa: N802
    S.tmp = Path(tempfile.mkdtemp(prefix="ppi2fa-"))
    (S.tmp / "certs").mkdir()
    make_certs(S.tmp / "certs")

    key = S.tmp / "oauth-private.key"
    openssl("genrsa", "-out", str(key), "2048")
    S.passport_private = key.read_text()
    S.passport_public = run("openssl", "rsa", "-in", str(key), "-pubout").stdout
    openssl("genrsa", "-out", str(key), "2048")
    S.other_passport_public = run("openssl", "rsa", "-in", str(key), "-pubout").stdout
    openssl("genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256", "-out", str(key))
    S.ec_private = key.read_text()
    key.unlink()

    cleanup_containers()
    docker("network", "create", "--subnet", SUBNET, NET)

    # PostgreSQL 18 with TLS. The key must belong to the postgres user, so it
    # is copied inside the container before the server starts.
    docker("run", "-d", "--name", DB, "--network", NET,
           "-e", f"POSTGRES_PASSWORD={S.db_root_password}",
           "-v", f"{S.tmp / 'certs'}:/certs-src:ro",
           "-v", f"{APP_DIR / 'backup'}:/backup-sql:ro",
           "--entrypoint", "sh", PG_IMAGE, "-c",
           f"install -o postgres -m 600 /certs-src/{DB}.key /tmp/server.key && "
           f"install -o postgres -m 644 /certs-src/{DB}.crt /tmp/server.crt && "
           "exec docker-entrypoint.sh postgres -c ssl=on "
           "-c ssl_cert_file=/tmp/server.crt -c ssl_key_file=/tmp/server.key")
    deadline = time.time() + 90
    while docker("exec", DB, "pg_isready", "-h", "127.0.0.1", "-U", "postgres", check=False).returncode != 0:
        assert time.time() < deadline, "database did not start"
        time.sleep(1)
    time.sleep(1)
    psql(f"CREATE ROLE twofauth_app LOGIN PASSWORD '{S.db_app_password}';", "postgres")
    psql("CREATE DATABASE twofauth OWNER twofauth_app;", "postgres")

    # Mailpit that only accepts mail after STARTTLS, and a plain one to prove
    # the app never falls back to an unencrypted connection.
    docker("run", "-d", "--name", MAIL, "--network", NET, "-p", "127.0.0.1:18025:8025",
           "-v", f"{S.tmp / 'certs'}:/certs:ro", MAILPIT_IMAGE,
           "--smtp-tls-cert", f"/certs/{MAIL}.crt", "--smtp-tls-key", f"/certs/{MAIL}.key",
           "--smtp-require-starttls", "--smtp-auth-accept-any")
    docker("run", "-d", "--name", MAIL_PLAIN, "--network", NET, "-p", "127.0.0.1:18026:8025",
           MAILPIT_IMAGE, "--smtp-auth-accept-any", "--smtp-auth-allow-insecure")

    start_app()


def tearDownModule() -> None:  # noqa: N802
    for name in (APP, "ppi2fa-restored", "ppi2fa-wrongkey"):
        if docker("inspect", name, check=False).returncode == 0:
            stop_app(name)
    write_report()
    cleanup_containers()
    shutil.rmtree(S.tmp, ignore_errors=True)


def cleanup_containers() -> None:
    for name in (APP, "ppi2fa-restored", "ppi2fa-wrongkey", DB, MAIL, MAIL_PLAIN):
        docker("rm", "-f", name, check=False)
    docker("network", "rm", NET, check=False)


def write_report() -> None:
    lines = ["## 2FAuth test report", ""]
    if S.memory_peaks:
        lines.append("Peak memory per app container (limit 512 MiB, same as Cloud Run):")
        lines += [f"- {name}: {peak / 1048576:.0f} MiB" for name, peak in sorted(S.memory_peaks.items())]
    lines += ["", *[f"- {note}" for note in S.notes]]
    report = "\n".join(lines) + "\n"
    print("\n" + report)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as fh:
            fh.write(report)


# ------------------------------------------------------------------- tests --
class T01Configuration(unittest.TestCase):
    def test_production_env_has_no_secrets(self):
        env = production_env()
        for key in env:
            if key == "MAIL_USERNAME":
                continue  # The Brevo SMTP login: useless without MAIL_PASSWORD.
            self.assertNotRegex(key, r"KEY$|PASSWORD|SECRET|TOKEN|^DB_URL$|USERNAME", f"{key} belongs in Secret Manager")
        self.assertEqual(env["MAIL_USERNAME"], "c916be001@smtp-brevo.com")
        self.assertEqual(env["APP_URL"], "https://2fa.ppiirlandia.com")
        self.assertEqual(env["WEBAUTHN_ID"], "2fa.ppiirlandia.com")
        self.assertEqual(env["TRUSTED_PROXIES"], "169.254.0.0/16")
        self.assertEqual(env["AUTHENTICATION_LOG_RETENTION"], "90")
        self.assertIn("require_tls=true", env["MAIL_URL"])

    def test_secret_list_is_pinned(self):
        lines = [l for l in (APP_DIR / "deploy" / "secrets.txt").read_text().splitlines() if l and not l.startswith("#")]
        names = {l.split("=", 1)[0] for l in lines}
        # One secret holds all four as JSON; start.sh unpacks it. The public
        # key is derived from the private key at start (start.sh). The SMTP
        # login is a plain setting in env.yaml.
        self.assertEqual(len(lines), 1, lines)
        self.assertRegex(lines[0], r"^TWOFAUTH_CONFIG=ppi-ie-2fauth-config:[0-9]+$")
        # A setting comes from exactly one place: gcloud refuses a deploy
        # that sets the same variable as both a plain value and a secret.
        self.assertFalse(names & set(production_env()), "set in both env.yaml and secrets.txt")

    def test_unsafe_settings_are_refused(self):
        cases = {
            "TRUSTED_PROXIES": "*",
            "APP_DEBUG": "true",
            "LOG_LEVEL": "info",
            "SESSION_DRIVER": "file",
            "DB_CONNECTION": "sqlite",
            "CONTENT_SECURITY_POLICY": "false",
            "PASSPORT_PRIVATE_KEY": "not-a-key",
        }
        for name, value in cases.items():
            with self.subTest(name=name):
                proc = docker("run", "--rm", "--network", NET, *env_args(app_env(**{name: value})), APP_IMAGE,
                              check=False, timeout=60)
                self.assertNotEqual(proc.returncode, 0)
                self.assertIn("ppi-start:", proc.stderr)

    def test_config_secret_problems_are_refused_without_values(self):
        good = {key: app_env(packed=False)[name] for key, name in CONFIG_KEYS.items()}
        # A made-up value used as an unknown key: its name must not be printed
        # either (a value pasted in the wrong place could end up as a key).
        stray = "fake-stray-" + secrets.token_hex(8)
        fakes = {
            "APP_KEY": S.app_key.split(":", 1)[1],
            "database password": S.db_app_password,
            "OAuth private key": S.passport_private.splitlines()[1],
            "SMTP password": S.mail_password,
            "stray key": stray,
        }

        def config(**changes) -> str:
            data = {**good, **changes}
            return json.dumps({k: v for k, v in data.items() if v is not None})

        cases: dict[str, tuple[dict[str, str | None], str]] = {
            "no TWOFAUTH_CONFIG": ({"TWOFAUTH_CONFIG": None}, "TWOFAUTH_CONFIG is missing"),
            "empty TWOFAUTH_CONFIG": ({"TWOFAUTH_CONFIG": ""}, "TWOFAUTH_CONFIG is missing"),
            "not JSON": ({"TWOFAUTH_CONFIG": "{appKey: " + good["appKey"]}, "is not valid JSON"),
            "JSON list": ({"TWOFAUTH_CONFIG": json.dumps(list(good.values()))}, "must be a JSON object"),
            "JSON text": ({"TWOFAUTH_CONFIG": json.dumps(good["mailPassword"])}, "must be a JSON object"),
            "unknown key": ({"TWOFAUTH_CONFIG": json.dumps({**good, stray: good["appKey"]})}, "1 unknown key(s)"),
            "NUL in a value": ({"TWOFAUTH_CONFIG": config(dbUrl=good["dbUrl"] + "\0x")}, "key dbUrl contains a NUL"),
            "also set directly": ({"APP_KEY": S.app_key}, "APP_KEY must not be set directly"),
        }
        for key in CONFIG_KEYS:
            cases[f"{key} missing"] = ({"TWOFAUTH_CONFIG": config(**{key: None})}, f"key {key} is missing")
            cases[f"{key} empty"] = ({"TWOFAUTH_CONFIG": config(**{key: ""})}, f"key {key} is empty")
            cases[f"{key} blank"] = ({"TWOFAUTH_CONFIG": config(**{key: "  \n"})}, f"key {key} is empty")
            cases[f"{key} not text"] = ({"TWOFAUTH_CONFIG": json.dumps({**good, key: 12345})}, f"key {key} must be text")
            cases[f"{key} nested"] = ({"TWOFAUTH_CONFIG": json.dumps({**good, key: {"v": good[key]}})},
                                      f"key {key} must be text")
        for label, (changes, message) in cases.items():
            with self.subTest(case=label):
                env = app_env()
                for name, value in changes.items():
                    if value is None:
                        env.pop(name, None)
                    else:
                        env[name] = value
                proc = docker("run", "--rm", *env_args(env), APP_IMAGE, check=False, timeout=60)
                self.assertNotEqual(proc.returncode, 0)
                self.assertIn("ppi-start:", proc.stderr)
                self.assertIn(message, proc.stderr)
                self.assertEqual(proc.stdout, "")
                for fake, needle in fakes.items():
                    self.assertNotIn(needle, proc.stderr, f"{fake} printed")

    def test_config_values_arrive_exactly(self):
        # The same two lines start.sh runs. Quotes, $, backticks, backslashes,
        # newlines (inside and at the end, like a PEM file) and non-ASCII text
        # must arrive byte for byte and never run as shell code.
        marker = f"/tmp/ppi-ran-{secrets.token_hex(4)}"
        tricky = {
            "appKey": f"base64:it's $HOME `touch {marker}` $(touch {marker}) \\ \"q\" ' '' end ",
            "dbUrl": f"pgsql://u:p'w$x@h:5432/d?a=1&b='2'; touch {marker}",
            "passportPrivateKey": S.passport_private,  # multi-line, ends with a newline
            "mailPassword": "Fake-Łódź-🔑-\t-\n-'-\"-\\",
        }
        self.assertTrue(S.passport_private.endswith("\n") and S.passport_private.count("\n") > 10)
        script = ('eval "$(php /usr/local/share/ppi/twofauth-config.php)" && '
                  'printf "%s\\0" "$APP_KEY" "$DB_URL" "$PASSPORT_PRIVATE_KEY" "$MAIL_PASSWORD" && '
                  f'! test -e {marker}')
        proc = docker("run", "--rm", "--entrypoint", "sh", "-e", f"TWOFAUTH_CONFIG={json.dumps(tricky)}",
                      APP_IMAGE, "-c", script, check=False, timeout=60)
        self.assertEqual(proc.returncode, 0, "unpacking failed or a value ran as a command")
        self.assertEqual(proc.stderr, "")
        self.assertEqual(proc.stdout.split("\0")[:-1], list(tricky.values()))

    def test_config_json_is_not_passed_to_the_app(self):
        # start.sh exports the four settings and drops TWOFAUTH_CONFIG, so the
        # JSON copy is in none of the app's processes. Prints names only.
        script = r"""
for d in /proc/[0-9]*; do
  c="$(cat "$d/comm" 2>/dev/null)" || continue
  case "$c" in
    php-fpm*|nginx|supervisord) ;;
    *) [ "${d#/proc/}" = 1 ] || continue ;;
  esac
  echo "process $c"
  tr '\0' '\n' < "$d/environ" 2>/dev/null | grep -E '^[A-Za-z_][A-Za-z0-9_]*=' | cut -d= -f1
done
"""
        out = docker("exec", APP, "sh", "-c", script).stdout.splitlines()
        self.assertTrue(any(line.startswith("process php-fpm") for line in out), out[:5])
        names = {line for line in out if not line.startswith("process ")}
        self.assertNotIn("TWOFAUTH_CONFIG", names)
        self.assertTrue({"APP_KEY", "DB_URL", "PASSPORT_PRIVATE_KEY", "MAIL_PASSWORD"} <= names)

    def test_public_key_is_derived_from_private_key(self):
        def derive(private: str) -> subprocess.CompletedProcess:
            return docker("run", "--rm", "--entrypoint", "php", "-e", f"PASSPORT_PRIVATE_KEY={private}",
                          APP_IMAGE, "/usr/local/share/ppi/passport-public-key.php", check=False, timeout=60)

        def key_body(pem: str) -> str:
            return "".join(l for l in pem.strip().splitlines() if not l.startswith("-----"))

        ok = derive(S.passport_private)
        self.assertEqual(ok.returncode, 0, ok.stderr)
        self.assertEqual(key_body(ok.stdout), key_body(S.passport_public))
        # Literal "\n" (single-line env values) works too, as in Passport.
        ok = derive(S.passport_private.strip().replace("\n", "\\n"))
        self.assertEqual(key_body(ok.stdout), key_body(S.passport_public))
        private_lines = S.passport_private.splitlines()[1:-1]
        for label, value in {"garbage": "not-a-key", "EC key": S.ec_private,
                             "truncated RSA key": "\n".join(S.passport_private.splitlines()[:8])}.items():
            with self.subTest(case=label):
                bad = derive(value)
                self.assertEqual(bad.returncode, 1)
                self.assertEqual(bad.stdout, "")
                self.assertIn("ppi-passport-key:", bad.stderr)
                for line in private_lines[:5]:
                    self.assertNotIn(line, bad.stderr)

    def test_libpq_supports_system_root_certificates(self):
        # sslrootcert=system needs libpq 16 or newer.
        out = docker("run", "--rm", "--entrypoint", "sh", APP_IMAGE, "-c", "ls /usr/lib/libpq.so.5.*").stdout
        minor = int(re.search(r"libpq\.so\.5\.(\d+)", out).group(1))
        self.assertGreaterEqual(minor, 16)
        S.notes.append(f"libpq major version {minor}")

    def test_patched_tools_in_image(self):
        # supervisord is rebuilt from source; composer is removed (docs/updates.md).
        out = docker("run", "--rm", "--entrypoint", "sh", APP_IMAGE, "-c",
                     "supervisord version; command -v composer || echo no-composer").stdout
        self.assertIn("v0.7.7", out)
        self.assertIn("no-composer", out)

    def test_database_certificate_is_verified(self):
        def migrate_status(url: str) -> int:
            return docker("run", "--rm", "--network", NET, "--entrypoint", "php",
                          "-v", f"{S.tmp / 'certs' / 'ca.crt'}:/run/ppi-ci/ca.crt:ro",
                          *env_args(app_env(packed=False, DB_URL=url)), APP_IMAGE, "artisan", "migrate:status",
                          check=False, timeout=60).returncode
        self.assertEqual(migrate_status(db_url()), 0, "verify-full with the right CA must connect")
        # The test CA is not in the public CA store, so this must be refused.
        self.assertNotEqual(migrate_status(db_url(rootcert="system")), 0, "an untrusted certificate was accepted")


class T02FirstAdmin(unittest.TestCase):
    def test_1_fresh_database_has_registration_open(self):
        self.assertFalse(landing_settings().get("disableRegistration"))

    def test_2_create_first_admin_and_lock(self):
        proc = first_admin("create")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertNotIn(S.admin_password, proc.stdout + proc.stderr)
        self.assertTrue(landing_settings().get("disableRegistration"))
        S.admin_id = int(psql("SELECT id FROM users ORDER BY id LIMIT 1"))

    def test_3_create_twofa_account_and_token_before_restart(self):
        c = admin_client()
        resp = c.post("/api/v1/twofaccounts", {"uri": TOTP_URI})
        self.assertEqual(resp.status, 201, resp.text()[:300])
        S.account_id = resp.json()["id"]
        resp = c.post("/oauth/personal-access-tokens", {"name": "ci-token"})
        self.assertIn(resp.status, (200, 201), resp.text()[:300])
        S.pat = resp.json()["accessToken"]

    def test_4_lock_survives_new_revision_and_verify_passes(self):
        new_revision()
        proc = first_admin("verify")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("refused (HTTP 403)", proc.stdout)

    def test_5_tampered_lock_is_restored_on_start(self):
        c = admin_client()
        resp = c.put("/api/v1/settings/disableRegistration", {"value": False})
        self.assertIn(resp.status, (200, 201))
        self.assertFalse(landing_settings().get("disableRegistration"))
        # Old log rows to check the 90-day purge on start.
        psql(f"""
            INSERT INTO auth_logs (authenticatable_type, authenticatable_id, ip_address, login_at, login_successful)
            VALUES ('App\\Models\\User', {S.admin_id}, '0.0.0.0', now() - interval '100 days', true),
                   ('App\\Models\\User', {S.admin_id}, '0.0.0.1', now() - interval '80 days', true);
        """)
        new_revision()
        self.assertTrue(landing_settings().get("disableRegistration"))
        proc = first_admin("verify")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)

    def test_6_sign_in_logs_older_than_90_days_are_purged(self):
        self.assertEqual(psql("SELECT count(*) FROM auth_logs WHERE ip_address = '0.0.0.0'"), "0")
        self.assertEqual(psql("SELECT count(*) FROM auth_logs WHERE ip_address = '0.0.0.1'"), "1")


class T03Data(unittest.TestCase):
    def test_security_settings(self):
        resp = admin_client().get("/api/v1/settings")
        settings = settings_as_dict(resp.json())
        self.assertIs(settings["useEncryption"], True)
        self.assertIs(settings["disableRegistration"], True)
        self.assertIs(settings["checkForUpdate"], False)
        self.assertIs(settings["enableSso"], False)
        self.assertIs(settings["storeIconsInDatabase"], True)

    def test_otp_matches_local_calculation(self):
        resp = admin_client().get(f"/api/v1/twofaccounts/{S.account_id}/otp")
        self.assertEqual(resp.status, 200)
        otp = resp.json()
        self.assertEqual(otp["otp_type"], "totp")
        self.assertEqual(otp["password"], totp(FAKE_TOTP_SECRET, int(otp["generated_at"])))

    def test_secret_is_encrypted_in_database(self):
        stored = psql(f"SELECT secret FROM twofaccounts WHERE id = {S.account_id}")
        self.assertNotIn(FAKE_TOTP_SECRET, stored)
        self.assertTrue(stored.startswith("eyJ"), "expected a Laravel encrypted payload")
        self.assertNotIn("alice@example.com", psql(f"SELECT account FROM twofaccounts WHERE id = {S.account_id}"))

    def test_api_token_survives_new_revisions(self):
        c = client()
        resp = c.get("/api/v1/user", headers={"Authorization": f"Bearer {S.pat}"})
        self.assertEqual(resp.status, 200)
        count = psql("SELECT count(*) FROM oauth_clients WHERE grant_types::text LIKE '%personal_access%' AND NOT revoked")
        self.assertEqual(count, "1")

    def test_api_token_uses_derived_public_key_after_restart(self):
        # A new revision started with a WRONG public key from outside: start.sh
        # must replace it with the one derived from the private key, so the
        # token made before the restarts still works.
        stop_app(APP)
        start_app(APP, APP_PORT, PASSPORT_PUBLIC_KEY=S.other_passport_public)
        resp = client().get("/api/v1/user", headers={"Authorization": f"Bearer {S.pat}"})
        self.assertEqual(resp.status, 200)
        new_revision()
        resp = client().get("/api/v1/user", headers={"Authorization": f"Bearer {S.pat}"})
        self.assertEqual(resp.status, 200)
        # A token with a broken signature is refused, so the check above is real.
        forged = S.pat.rsplit(".", 1)[0] + ".AAAA"
        resp = client().get("/api/v1/user", headers={"Authorization": f"Bearer {forged}"})
        self.assertEqual(resp.status, 401)

    def test_nothing_important_on_container_disk(self):
        out = docker("exec", APP, "sh", "-c",
                     "find /2fauth -type f ! -path '*/framework/views/*' ! -name '.gitignore' | sort").stdout
        # noicon.svg is a stock file shipped in the image's storage folder.
        files = [f for f in out.splitlines() if f.strip() and f != "/2fauth/storage/app/public/noicon.svg"]
        self.assertEqual(files, ["/2fauth/installed"], f"unexpected files: {files}")


def png_pixels(data: bytes) -> tuple[int, int, list[list[tuple[int, ...]]]]:
    """Width, height and rows of pixels of an 8-bit RGB or RGBA PNG (no interlace)."""
    assert data[:8] == b"\x89PNG\r\n\x1a\n", "not a PNG"
    pos, idat, header = 8, b"", None
    while pos < len(data):
        length, kind = struct.unpack(">I4s", data[pos:pos + 8])
        chunk = data[pos + 8:pos + 8 + length]
        if kind == b"IHDR":
            header = struct.unpack(">IIBBBBB", chunk)
        elif kind == b"IDAT":
            idat += chunk
        pos += 12 + length
    width, height, depth, colour, _, _, interlace = header
    assert depth == 8 and colour in (2, 6) and interlace == 0, f"unsupported PNG {header}"
    bpp = 4 if colour == 6 else 3
    raw, stride, rows, prev = zlib.decompress(idat), width * bpp, [], bytearray(width * bpp)
    for y in range(height):
        start = y * (stride + 1)
        kind, line = raw[start], bytearray(raw[start + 1:start + 1 + stride])
        for i in range(stride):
            left = line[i - bpp] if i >= bpp else 0
            up, up_left = prev[i], (prev[i - bpp] if i >= bpp else 0)
            if kind == 1:
                line[i] = (line[i] + left) & 255
            elif kind == 2:
                line[i] = (line[i] + up) & 255
            elif kind == 3:
                line[i] = (line[i] + (left + up) // 2) & 255
            elif kind == 4:
                p = left + up - up_left
                pa, pb, pc = abs(p - left), abs(p - up), abs(p - up_left)
                line[i] = (line[i] + (left if pa <= pb and pa <= pc else up if pb <= pc else up_left)) & 255
        rows.append([tuple(line[x:x + bpp]) for x in range(0, stride, bpp)])
        prev = line
    return width, height, rows


class T04Branding(unittest.TestCase):
    """The PPI logo and favicons replace 2FAuth's own files (assets/brand)."""

    SKY_BLUE = (0x19, 0xC3, 0xF0)  # background of ppi-8bit-sky-blue.svg

    def test_logo_is_the_official_file(self):
        official = (APP_DIR.parent.parent / "assets" / "brand" / "ppi-logo-main.svg").read_bytes()
        resp = client().get("/logo.svg")
        self.assertEqual(resp.status, 200)
        self.assertEqual(resp.body, official, "served logo.svg is not assets/brand/ppi-logo-main.svg")
        self.assertEqual(resp.header("content-type"), "image/svg+xml")
        # Its inline <style> may apply when the file is opened on its own.
        self.assertIn("style-src 'self' 'unsafe-inline'", resp.header("content-security-policy") or "")

    def test_about_page_still_loads_logo_svg(self):
        # 2FAuth shows logo.svg (by that relative name) on its About page. If
        # an update inlines the logo in the bundle, our file would be unused.
        manifest = client().get("/build/manifest.json")
        self.assertEqual(manifest.status, 200)
        files = [entry["file"] for entry in manifest.json().values() if "About" in entry.get("file", "")]
        self.assertTrue(files, "no About page chunk in the build manifest")
        self.assertTrue(any(b"logo.svg" in client().get("/build/" + f).body for f in files),
                        "the About page no longer loads logo.svg")

    def test_favicons_are_rendered_from_the_8bit_logo(self):
        page = client().get("/", headers={"Accept": "text/html"}).text()
        for name in ("favicon.ico", "favicon.png", "favicon_lg.png"):
            self.assertIn(name, page, f"2FAuth's page no longer asks for {name}")
        for name, size in (("favicon.png", 16), ("favicon_lg.png", 180)):
            with self.subTest(name=name):
                resp = client().get("/" + name)
                self.assertEqual(resp.status, 200)
                self.assertEqual(resp.header("content-type"), "image/png")
                width, height, rows = png_pixels(resp.body)
                self.assertEqual((width, height), (size, size))
                # The corners are the sky-blue background of our 8-bit logo.
                for x, y in ((0, 0), (size - 1, 0), (0, size - 1), (size - 1, size - 1)):
                    self.assertEqual(rows[y][x][:3], self.SKY_BLUE, f"{name} pixel {x},{y}")
        ico = client().get("/favicon.ico")
        self.assertEqual(ico.status, 200)
        # nginx's mime.types names .ico one of these two ways.
        self.assertIn(ico.header("content-type"), ("image/x-icon", "image/vnd.microsoft.icon"))
        reserved, kind, count = struct.unpack("<HHH", ico.body[:6])
        width, height, _, _, planes, bits, size, offset = struct.unpack("<BBBBHHII", ico.body[6:22])
        self.assertEqual((reserved, kind, count, width, height, planes, bits, offset), (0, 1, 1, 16, 16, 1, 32, 22))
        self.assertEqual(ico.body[offset:offset + size], client().get("/favicon.png").body)
        self.assertEqual(len(ico.body), offset + size)


class T04Security(unittest.TestCase):
    def test_security_headers(self):
        resp = client().get("/", headers={"Accept": "text/html"})
        self.assertEqual(resp.header("strict-transport-security"), "max-age=31536000")
        self.assertEqual(resp.header("x-content-type-options"), "nosniff")
        self.assertEqual(resp.header("referrer-policy"), "no-referrer")
        self.assertEqual(resp.header("x-frame-options"), "DENY")
        self.assertIsNone(resp.header("x-powered-by"))

    def test_content_security_policy(self):
        # App page: exactly one policy, 2FAuth's own, with a per-request nonce
        # that every script tag carries; no inline scripts allowed.
        page = client().get("/", headers={"Accept": "text/html"})
        policies = page.headers.get("content-security-policy", [])
        self.assertEqual(len(policies), 1, policies)
        csp = policies[0]
        nonce = re.search(r"script-src 'nonce-([^']+)'", csp)
        self.assertIsNotNone(nonce, csp)
        script_src = re.search(r"script-src [^;]*", csp).group(0)
        self.assertNotIn("'unsafe-inline'", script_src)
        self.assertNotIn("'unsafe-eval'", script_src)
        self.assertIn("frame-ancestors 'none'", csp)
        self.assertIn("object-src 'none'", csp)
        self.assertNotEqual(client().get("/", headers={"Accept": "text/html"}).header("content-security-policy"), csp,
                            "nonce must change per request")
        scripts = re.findall(r"<script\b[^>]*>", page.text())
        self.assertTrue(scripts, "no script tags on the app page")
        for tag in scripts:
            self.assertRegex(tag, r"nonce=['\"]" + re.escape(nonce.group(1)) + r"['\"]", tag)
        # Every other response: the strict nginx fallback, once.
        fallback = "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
        for path in ("/up", "/api/v1/user", "/manifest.json", "/healthcheck.css"):
            with self.subTest(path=path):
                resp = client().get(path)
                self.assertEqual(resp.headers.get("content-security-policy"), [fallback], path)

    def test_self_service_recovery_is_blocked(self):
        paths = [
            "/user/password/lost", "/webauthn/lost", "/webauthn/recover",
            "/user/password/lost/", "/USER/Password/Lost", "/user//password/lost",
            "/user/password/%6Cost", "/index.php/user/password/lost", "/index.php/webauthn/recover",
            "/x/../webauthn/lost",
        ]
        for path in paths:
            with self.subTest(path=path):
                c = client()
                c.start_session()
                resp = c.post(path, {"email": S.admin_email})
                self.assertEqual(resp.status, 403)
                self.assertIn(BLOCKED_MESSAGE, resp.text())
        self.assertEqual(mailpit_messages(), [], "no email may be sent by these routes")

    def test_visitor_ip_is_the_last_forwarded_entry(self):
        # A visitor puts a fake address first; Cloud Run appends the real one.
        c = client(ip="198.51.100.66, 203.0.113.7")
        self.assertEqual(c.login(S.admin_email, S.admin_password).status, 200)
        ip = psql(f"SELECT ip_address FROM auth_logs WHERE authenticatable_id = {S.admin_id} ORDER BY id DESC LIMIT 1")
        self.assertEqual(ip, "203.0.113.7")

    def test_sign_in_rate_limit_cannot_be_bypassed_with_forwarded_header(self):
        statuses = []
        for i in range(12):
            c = client(ip=f"10.9.8.{i}, 203.0.113.9")
            c.start_session()
            statuses.append(c.post("/user/login", {"email": f"nobody{i}@example.com", "password": "wrong-password"}).status)
        self.assertIn(429, statuses[:11], f"no rate limit: {statuses}")
        # Another visitor is not affected.
        other_client = client(ip="203.0.113.10")
        other_client.start_session()
        other = other_client.post("/user/login", {"email": "nobody@example.com", "password": "wrong-password"})
        self.assertNotEqual(other.status, 429)


class T05PasskeyOnly(unittest.TestCase):
    """'Passkey only' must keep blocking password sign-in after a reset."""

    def test_passkey_only_blocks_password_even_after_reset(self):
        admin = admin_client()
        resp = admin.post("/api/v1/users", {
            "name": "Test Member", "email": S.member_email, "password": S.member_password,
            "password_confirmation": S.member_password, "is_admin": False,
        })
        self.assertEqual(resp.status, 201, resp.text()[:300])
        S.member_id = int(psql(f"SELECT id FROM users WHERE email = '{S.member_email}'"))
        S.notes.append(f"POST /api/v1/users response keys: {sorted(unwrap(resp.json()))}")

        member = client()
        self.assertEqual(member.login(S.member_email, S.member_password).status, 200)
        resp = member.put("/api/v1/user/preferences/useWebauthnOnly", {"value": True})
        self.assertEqual(resp.status, 201)
        member.get("/user/logout")

        resp = client().login(S.member_email, S.member_password)
        self.assertNotEqual(resp.status, 200, "password sign-in worked with passkey only on")

        # Admin-triggered reset: the only reset path left (self-service is blocked).
        resp = admin.patch(f"/api/v1/users/{S.member_id}/password/reset")
        self.assertEqual(resp.status, 200, resp.text()[:300])
        message = None
        for _ in range(20):
            found = [m for m in mailpit_messages() if any(t.get("Address") == S.member_email for t in m.get("To", []))]
            if found:
                message = found[0]
                break
            time.sleep(1)
        self.assertIsNotNone(message, "the reset email did not arrive over STARTTLS")
        detail = Client(MAILPIT_API).get(f"/api/v1/message/{message['ID']}").json()
        self.assertEqual(detail["From"]["Address"], "noreply@ppiirlandia.com")
        self.assertEqual(detail["From"]["Name"], "PPI Irlandia")
        match = re.search(r"https://2fa\.ppiirlandia\.com/user/password/reset\?token=([A-Za-z0-9]+)", detail["Text"])
        self.assertIsNotNone(match, "reset link not found or not on APP_URL")
        S.reset_token = match.group(1)

        resetter = client()
        resetter.start_session()
        resp = resetter.post("/user/password/reset", {
            "token": S.reset_token, "email": S.member_email,
            "password": S.member_new_password, "password_confirmation": S.member_new_password,
        })
        self.assertEqual(resp.status, 200, resp.text()[:300])
        resetter.refresh_csrf()
        signed_in = resetter.get("/api/v1/user").status == 200
        S.notes.append(
            "Upstream behaviour: completing a password reset "
            + ("signs the user in (once), even with passkey only on." if signed_in else "does not sign the user in.")
        )

        resp = client().login(S.member_email, S.member_new_password)
        self.assertNotEqual(resp.status, 200, "password sign-in worked after a reset with passkey only on")
        resp = client().login(S.member_email, S.member_password)
        self.assertNotEqual(resp.status, 200)

    def test_mail_is_never_sent_without_tls(self):
        script = (HERE / "php" / "mail_tls_check.php").read_text()
        out = docker("exec", "-i", APP, "php", input_text=script, check=False, timeout=120)
        self.assertIn("RESULT require_tls: refused", out.stdout, out.stdout[-500:] + out.stderr[-500:])
        self.assertIn("RESULT control: sent", out.stdout, out.stdout[-500:] + out.stderr[-500:])
        subjects = [m["Subject"] for m in mailpit_messages("http://127.0.0.1:18026")]
        self.assertEqual(subjects, ["ppi control"], subjects)


class T06Load(unittest.TestCase):
    def test_memory_under_load(self):
        c = admin_client()

        def burst(_):
            ok = 0
            for _ in range(10):
                if c.get(f"/api/v1/twofaccounts/{S.account_id}/otp").status == 200:
                    ok += 1
                client().get("/", headers={"Accept": "text/html"})
            return ok

        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(burst, range(8)))
        self.assertGreater(sum(results), 0)
        self.assertEqual(docker("inspect", "-f", "{{.State.OOMKilled}}", APP).stdout.strip(), "false")


class T07BackupRestore(unittest.TestCase):
    def test_backup_and_restore_round_trip(self):
        work = S.tmp / "backup"
        work.mkdir()
        # Run the backup containers as the CI user, so files they write
        # (mode 0600) can be read back by the test.
        as_me = f"{os.getuid()}:{os.getgid()}"

        # Read-only backup role, created with SQL as in docs/backup-restore.md,
        # by the owner role. On Neon the owner can create roles, and
        # neon_superuser exists: make both true here.
        psql("ALTER ROLE twofauth_app CREATEROLE; CREATE ROLE neon_superuser NOLOGIN;", "postgres")
        no_password = owner_psql_file("readonly-role.sql")
        self.assertNotEqual(no_password.returncode, 0)
        self.assertIn("TWOFAUTH_BACKUP_PASSWORD is not set", no_password.stderr)
        self.assertEqual(psql("SELECT count(*) FROM pg_roles WHERE rolname = 'twofauth_backup'"), "0")
        created = owner_psql_file("readonly-role.sql", S.db_backup_password)
        self.assertEqual(created.returncode, 0, created.stderr[-1500:])
        self.assertIn("twofauth_backup: created with SQL", created.stdout)
        self.assertIn("twofauth_backup: OK, read-only", created.stdout)
        self.assertNotIn(S.db_backup_password, created.stdout + created.stderr)
        # Running it again keeps the role and its password.
        again = owner_psql_file("readonly-role.sql")
        self.assertEqual(again.returncode, 0, again.stderr[-1500:])
        self.assertIn("already exists", again.stdout)
        self.assertEqual(psql("SELECT pg_has_role('twofauth_backup', 'neon_superuser', 'MEMBER')"), "f")

        # The check refuses a role that Neon would have made an administrator.
        for admin_role in ("neon_superuser", "pg_write_all_data"):
            with self.subTest(member_of=admin_role):
                psql(f"GRANT {admin_role} TO twofauth_backup;", "postgres")
                check = owner_psql_file("check-readonly-role.sql")
                self.assertNotEqual(check.returncode, 0)
                self.assertIn(f"member of {admin_role}", check.stderr)
                psql(f"REVOKE {admin_role} FROM twofauth_backup;", "postgres")
        self.assertEqual(owner_psql_file("check-readonly-role.sql").returncode, 0)

        keygen = docker("run", "--rm", "--entrypoint", "age-keygen", BACKUP_IMAGE)
        (work / "key.txt").write_text(keygen.stdout)
        (work / "key.txt").chmod(0o600)
        recipient = re.search(r"public key: (age1[0-9a-z]+)", keygen.stdout + keygen.stderr).group(1)
        # The 2fauth-backup workflow accepts only post-quantum keys.
        self.assertTrue(recipient.startswith("age1pq1"), "age-keygen makes a post-quantum key")

        pgurl = f"postgresql://twofauth_backup:{S.db_backup_password}@{DB}:5432/twofauth?sslmode=verify-full&sslrootcert=/certs/ca.crt"
        # Same container limits as the 2fauth-backup workflow.
        run_args = ["run", "--rm", "--user", as_me, "--network", NET, "--read-only", "--tmpfs", "/tmp:rw,size=256m",
                    "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
                    "-v", f"{work}:/out", "-v", f"{S.tmp / 'certs'}:/certs:ro",
                    "-e", f"PGURL={pgurl}", "-e", f"AGE_RECIPIENT={recipient}"]
        backup_args = [*run_args, "-e", "BACKUP_DIR=/out", BACKUP_IMAGE]

        # Without a folder for the file it stops before connecting.
        no_dir = docker(*run_args, BACKUP_IMAGE, check=False)
        self.assertNotEqual(no_dir.returncode, 0)
        self.assertIn("BACKUP_DIR is missing", no_dir.stderr)

        # The backup job refuses a role that can write.
        psql("GRANT pg_write_all_data TO twofauth_backup;", "postgres")
        refused = docker(*backup_args, check=False)
        psql("REVOKE pg_write_all_data FROM twofauth_backup;", "postgres")
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("not read-only", refused.stderr)
        self.assertEqual(list(work.glob("2fauth-*.dump.age")), [])

        out = docker(*backup_args)
        self.assertIn("ppi-backup: wrote", out.stdout)
        self.assertNotIn(S.db_backup_password, out.stdout + out.stderr)
        backups = sorted(work.glob("2fauth-*.dump.age"))
        self.assertEqual(len(backups), 1)
        blob = backups[0].read_bytes()
        self.assertTrue(blob.startswith(b"age-encryption.org/v1"))
        self.assertNotIn(S.admin_email.encode(), blob)

        # The read-only role cannot change data.
        denied = docker("exec", "-i", DB, "psql", "-v", "ON_ERROR_STOP=1",
                        f"postgresql://twofauth_backup:{S.db_backup_password}@127.0.0.1/twofauth",
                        input_text="DELETE FROM users;", check=False)
        self.assertNotEqual(denied.returncode, 0)

        psql("CREATE DATABASE twofauth_restore OWNER twofauth_app;", "postgres")
        target = f"postgresql://twofauth_app:{S.db_app_password}@{DB}:5432/twofauth_restore?sslmode=verify-full&sslrootcert=/certs/ca.crt"
        out = docker("run", "--rm", "--user", as_me, "--network", NET, "-v", f"{work}:/in:ro", "-v", f"{S.tmp / 'certs'}:/certs:ro",
                     "-e", f"TARGET_PGURL={target}", "--entrypoint", "/usr/local/bin/ppi-restore.sh",
                     BACKUP_IMAGE, f"/in/{backups[0].name}", "/in/key.txt")
        self.assertIn("restore finished", out.stdout)

        # Same APP_KEY: the restored copy produces the right codes.
        start_app("ppi2fa-restored", ALT_PORT, database="twofauth_restore")
        c = admin_client(ALT_PORT)
        resp = c.get(f"/api/v1/twofaccounts/{S.account_id}/otp")
        self.assertEqual(resp.status, 200)
        otp = resp.json()
        self.assertEqual(otp["password"], totp(FAKE_TOTP_SECRET, int(otp["generated_at"])))
        self.assertTrue(landing_settings(ALT_PORT).get("disableRegistration"))
        stop_app("ppi2fa-restored")

        # Another APP_KEY: the secrets cannot be read. This is why APP_KEY must
        # be kept safe separately from the backups (docs/app-key-recovery.md).
        start_app("ppi2fa-wrongkey", ALT_PORT, database="twofauth_restore", app_key=S.other_app_key)
        c = admin_client(ALT_PORT)
        resp = c.get(f"/api/v1/twofaccounts/{S.account_id}/otp")
        expected_now = totp(FAKE_TOTP_SECRET, int(time.time()))
        self.assertFalse(resp.status == 200 and resp.json().get("password") == expected_now,
                         "codes were readable with another APP_KEY")
        stop_app("ppi2fa-wrongkey")


class T99Logs(unittest.TestCase):
    """Runs last: the logs of every app container must hold no secrets and
    no personal data."""

    def test_logs_hold_no_secrets_or_personal_data(self):
        stop_app(APP)  # collect the final logs
        forbidden = {
            "admin email": S.admin_email,
            "member email": S.member_email,
            "any example.com address": "@example.com",
            "admin password": S.admin_password,
            "member password": S.member_password,
            "member new password": S.member_new_password,
            "TOTP secret": FAKE_TOTP_SECRET,
            "APP_KEY": S.app_key.split(":", 1)[1],
            "other APP_KEY": S.other_app_key.split(":", 1)[1],
            "OAuth private key": S.passport_private.splitlines()[1],
            "database password": S.db_app_password,
            "backup database password": S.db_backup_password,
            "SMTP username": S.mail_username,
            "SMTP password": S.mail_password,
            "visitor IP (198.51.100.x)": "198.51.100.",
            "visitor IP (203.0.113.x)": "203.0.113.",
            "test client IP (198.18.x.x)": "198.18.",
        }
        if S.reset_token:
            forbidden["reset token"] = S.reset_token
        if S.pat:
            forbidden["API token"] = S.pat[-40:]
        self.assertTrue(S.logs, "no logs collected")
        for container, text in S.logs.items():
            for label, needle in forbidden.items():
                with self.subTest(container=container, item=label):
                    self.assertNotIn(needle, text, f"{label} found in the logs of {container}")


if __name__ == "__main__":
    unittest.main(verbosity=2, failfast=False)
