"""Minimal HTTP client for the 2FAuth web API (Python standard library only).

Used by first_admin.py and by the tests. It keeps cookies by hand on purpose:
the session cookie is marked Secure, and the standard cookie jar would not
send it over http://localhost (the `gcloud run services proxy` address).

It never prints request bodies, cookies or tokens.
"""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401
        return None


@dataclass
class Response:
    status: int
    headers: dict[str, list[str]]
    body: bytes

    def json(self):
        return json.loads(self.body.decode("utf-8")) if self.body else None

    def text(self) -> str:
        return self.body.decode("utf-8", errors="replace")

    def header(self, name: str) -> str | None:
        values = self.headers.get(name.lower())
        return values[0] if values else None


@dataclass
class Client:
    base_url: str
    extra_headers: dict[str, str] = field(default_factory=dict)
    cookies: dict[str, str] = field(default_factory=dict)
    timeout: float = 30.0

    def __post_init__(self) -> None:
        self.base_url = self.base_url.rstrip("/")
        self._opener = urllib.request.build_opener(_NoRedirect())

    # -- cookies ---------------------------------------------------------
    def _store_cookies(self, set_cookie_headers: list[str]) -> None:
        for raw in set_cookie_headers:
            parts = [p.strip() for p in raw.split(";")]
            if not parts or "=" not in parts[0]:
                continue
            name, value = parts[0].split("=", 1)
            attributes = {p.split("=", 1)[0].lower(): (p.split("=", 1)[1] if "=" in p else "") for p in parts[1:]}
            if attributes.get("max-age") == "0" or value in ("", "deleted"):
                self.cookies.pop(name, None)
            else:
                self.cookies[name] = value

    def xsrf_token(self) -> str | None:
        value = self.cookies.get("XSRF-TOKEN")
        return urllib.parse.unquote(value) if value else None

    # -- requests --------------------------------------------------------
    def request(self, method: str, path: str, body=None, headers: dict[str, str] | None = None) -> Response:
        url = self.base_url + path
        data = None
        all_headers = {"Accept": "application/json", **self.extra_headers}
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            all_headers["Content-Type"] = "application/json"
        # Like the 2FAuth web app (axios), send the XSRF token on every request:
        # Laravel checks it on changes, and Passport checks it on every API
        # call authenticated with the laravel_token cookie, reads included.
        token = self.xsrf_token()
        if token:
            all_headers["X-XSRF-TOKEN"] = token
        if self.cookies:
            all_headers["Cookie"] = "; ".join(f"{k}={v}" for k, v in self.cookies.items())
        all_headers.update(headers or {})
        req = urllib.request.Request(url, data=data, method=method.upper(), headers=all_headers)
        try:
            with self._opener.open(req, timeout=self.timeout) as resp:
                status, raw_headers, payload = resp.status, resp.headers, resp.read()
        except urllib.error.HTTPError as err:
            status, raw_headers, payload = err.code, err.headers, err.read()
        header_map: dict[str, list[str]] = {}
        for key, value in raw_headers.items():
            header_map.setdefault(key.lower(), []).append(value)
        self._store_cookies(raw_headers.get_all("Set-Cookie") or [])
        return Response(status, header_map, payload)

    def get(self, path: str, **kw) -> Response:
        return self.request("GET", path, **kw)

    def post(self, path: str, body=None, **kw) -> Response:
        return self.request("POST", path, body, **kw)

    def put(self, path: str, body=None, **kw) -> Response:
        return self.request("PUT", path, body, **kw)

    def patch(self, path: str, body=None, **kw) -> Response:
        return self.request("PATCH", path, body, **kw)

    # -- 2FAuth helpers --------------------------------------------------
    def start_session(self) -> dict:
        """Open the landing page: gets the CSRF cookie and the public settings."""
        resp = self.get("/", headers={"Accept": "text/html"})
        if resp.status != 200:
            raise RuntimeError(f"landing page returned HTTP {resp.status}")
        return parse_app_settings(resp.text())

    def refresh_csrf(self) -> None:
        self.get("/refresh-csrf")

    def login(self, email: str, password: str) -> Response:
        if not self.xsrf_token():
            self.start_session()
        resp = self.post("/user/login", {"email": email, "password": password})
        if resp.status == 200:
            self.refresh_csrf()
        return resp


_APP_SETTINGS = re.compile(r"var\s+appSettings\s*=\s*(\{.*?\})\s*;?\s*$", re.MULTILINE)


def parse_app_settings(html: str) -> dict:
    match = _APP_SETTINGS.search(html)
    if not match:
        raise RuntimeError("could not find appSettings in the landing page")
    return json.loads(match.group(1))


def unwrap(data):
    """Laravel API resources may or may not be wrapped in {"data": ...}."""
    if isinstance(data, dict) and set(data.keys()) >= {"data"} and isinstance(data["data"], (list, dict)):
        return data["data"]
    return data


def settings_as_dict(data) -> dict:
    data = unwrap(data)
    if isinstance(data, list):
        return {item["key"]: item["value"] for item in data}
    return dict(data)
