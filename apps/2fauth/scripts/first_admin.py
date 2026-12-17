#!/usr/bin/env python3
"""Create the first 2FAuth admin and lock registration, or verify the lock.

Run it against the PRIVATE service through the Cloud Run proxy, before the
service is made public (docs/setup.md, "First admin"):

    gcloud run services proxy ppi-ie-2fauth --region=europe-west1 --port=8080
    python3 apps/2fauth/scripts/first_admin.py create --base-url http://localhost:8080
    # restart the service (new revision), start the proxy again, then:
    python3 apps/2fauth/scripts/first_admin.py verify --base-url http://localhost:8080

`create` asks for the admin's name, email and password (the password is read
without echo), registers the account (2FAuth makes the first account an
admin), locks registration at once and checks that only one user exists.

`verify` signs in as the admin and checks that registration is locked, that
encryption is on and that there is exactly one user. Then it tries to
register a made-up account and expects HTTP 403.

The password can also come from the FIRST_ADMIN_PASSWORD environment
variable. That is meant for the automated tests only.

Python 3.10+ standard library only. Prints no passwords, cookies or tokens.
"""

from __future__ import annotations

import argparse
import getpass
import os
import secrets
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from twofauth_client import Client, settings_as_dict, unwrap  # noqa: E402

MIN_PASSWORD_LENGTH = 12


class Failure(Exception):
    pass


def ask(prompt: str, value: str | None) -> str:
    if value:
        return value
    answer = input(prompt).strip()
    if not answer:
        raise Failure("a value is required")
    return answer


def ask_password(confirm: bool) -> str:
    from_env = os.environ.get("FIRST_ADMIN_PASSWORD")
    if from_env:
        return from_env
    password = getpass.getpass("Admin password (not shown): ")
    if confirm:
        if len(password) < MIN_PASSWORD_LENGTH:
            raise Failure(f"use at least {MIN_PASSWORD_LENGTH} characters")
        if getpass.getpass("Repeat the password: ") != password:
            raise Failure("the passwords do not match")
    return password


def ok(message: str) -> None:
    print(f"  OK  {message}")


def check_admin_state(client: Client) -> None:
    """Checks run as the signed-in admin."""
    resp = client.get("/api/v1/settings")
    if resp.status != 200:
        raise Failure(f"reading settings failed (HTTP {resp.status})")
    settings = settings_as_dict(resp.json())
    if settings.get("disableRegistration") is not True:
        raise Failure("registration is NOT locked")
    ok("registration is locked (disableRegistration = true)")
    if settings.get("useEncryption") is not True:
        raise Failure("encryption of stored secrets is NOT on")
    ok("encryption of stored secrets is on (useEncryption = true)")

    resp = client.get("/api/v1/users")
    if resp.status != 200:
        raise Failure(f"listing users failed (HTTP {resp.status})")
    users = unwrap(resp.json())
    if len(users) != 1:
        raise Failure(f"expected exactly 1 user, found {len(users)}: check the users list in the admin panel")
    if not users[0].get("is_admin"):
        raise Failure("the only user is not an admin")
    ok("exactly one user exists and it is an admin")


def probe_registration(base_url: str) -> None:
    """Try to register a made-up account with valid data. Must get HTTP 403."""
    probe = Client(base_url)
    probe.start_session()
    tag = secrets.token_hex(4)
    password = secrets.token_urlsafe(18)
    resp = probe.post(
        "/user",
        {
            "name": f"registration-probe-{tag}",
            "email": f"registration-probe-{tag}@example.com",
            "password": password,
            "password_confirmation": password,
        },
    )
    if resp.status == 403:
        ok("a new registration is refused (HTTP 403)")
        return
    if resp.status == 201:
        raise Failure(
            f"REGISTRATION IS OPEN: the probe account registration-probe-{tag} was created. "
            "Keep the service private, delete that account in the admin panel and contact the IT team."
        )
    raise Failure(f"unexpected answer to the registration probe (HTTP {resp.status})")


def create(args: argparse.Namespace) -> None:
    client = Client(args.base_url)
    app_settings = client.start_session()
    if app_settings.get("disableRegistration"):
        raise Failure("registration is already locked. An admin probably exists: run `verify` instead.")

    name = ask("Admin display name: ", args.name)
    email = ask("Admin email address: ", args.email)
    password = ask_password(confirm=True)

    resp = client.post(
        "/user",
        {"name": name, "email": email, "password": password, "password_confirmation": password},
    )
    if resp.status != 201:
        reason = ""
        if resp.status == 422:
            fields = sorted((resp.json() or {}).get("errors", {}).keys())
            reason = f" (invalid fields: {', '.join(fields)})"
        raise Failure(f"creating the admin failed (HTTP {resp.status}){reason}")
    ok("admin account created and signed in")
    client.refresh_csrf()

    resp = client.put("/api/v1/settings/disableRegistration", {"value": True})
    if resp.status not in (200, 201):
        raise Failure(
            f"locking registration failed (HTTP {resp.status}). Keep the service private and restart it: "
            "the start-up script locks registration once a user exists."
        )
    ok("registration locked")

    check_admin_state(client)
    client.get("/user/logout")
    print(
        "\nNext: restart the service (new revision), start the proxy again and run:\n"
        f"  python3 {Path(__file__).as_posix()} verify --base-url {args.base_url}\n"
        "Keep the service private until `verify` passes."
    )


def verify(args: argparse.Namespace) -> None:
    client = Client(args.base_url)
    app_settings = client.start_session()
    if app_settings.get("disableRegistration") is not True:
        raise Failure("the landing page reports registration as OPEN")
    ok("the landing page reports registration as locked")

    email = ask("Admin email address: ", args.email)
    password = ask_password(confirm=False)
    resp = client.login(email, password)
    if resp.status != 200:
        raise Failure(f"admin sign-in failed (HTTP {resp.status})")
    ok("admin signed in")
    check_admin_state(client)
    client.get("/user/logout")

    probe_registration(args.base_url)
    print("\nAll checks passed. The service can be made public (docs/setup.md, step 7).")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    for command in ("create", "verify"):
        p = sub.add_parser(command)
        p.add_argument("--base-url", default="http://localhost:8080", help="default: %(default)s")
        p.add_argument("--email", help="admin email (asked if missing)")
        if command == "create":
            p.add_argument("--name", help="admin display name (asked if missing)")
    args = parser.parse_args()
    try:
        create(args) if args.command == "create" else verify(args)
    except Failure as err:
        print(f"FAILED: {err}", file=sys.stderr)
        return 1
    except (OSError, RuntimeError) as err:
        print(f"FAILED: cannot talk to {args.base_url}: {err.__class__.__name__}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
