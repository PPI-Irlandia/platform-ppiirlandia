// PPI Irlandia SSO: the container's main process (apps/sso).
//
// Cloud Run runs the official Logto image unchanged. This file reaches the
// container as the PPI_RUN_JS setting (see scripts/render_env.sh) and runs
// with `node -e`. It:
//
// 1. Core service only: prepares the database. First start on an empty
//    database creates Logto's tables; later starts skip that. Then it applies
//    Logto's own database changes for this Logto version (upgrades).
// 2. Starts Logto on port 3001 inside the container.
// 3. When Logto is ready, listens on Cloud Run's port and passes requests on.
//    It deletes the X-Forwarded-Host and Forwarded headers first. Logto trusts
//    proxy headers (TRUST_PROXY_HEADER=1, needed for HTTPS behind Cloud Run),
//    and it picks the admin tenant by host. Without this, anyone could send
//    `X-Forwarded-Host: <admin host>` to the public sign-in service and reach
//    the admin console there, around IAP. It also keeps only the last
//    X-Forwarded-For entry (the one Cloud Run adds). The core service also refuses
//    requests addressed to the admin host, and serves the privacy notice page
//    and the sign-in page's logos and fonts.
//    The admin service answers only requests addressed to the admin host.
// 4. Filters Logto's output before it reaches Cloud Logging: drops the
//    per-request lines (URLs can hold email addresses), masks email addresses
//    and hides the base role password that the first seed prints.
// 5. Refuses requests whose JSON is nested too deeply or is too large, before
//    Logto parses it (SEC-15 exception for CVE-2026-143945: the image's Node
//    has a use-after-free in JSON.parse on deeply nested malformed input).
//    See "Request guard" below and GUARDRAIL-EXCEPTIONS.md.
//
// Plain Node.js only (no packages), so it works on the image's own Node.

'use strict';

const http = require('node:http');
const { createHash } = require('node:crypto');
const querystring = require('node:querystring');
const { spawn } = require('node:child_process');
const { gunzipSync } = require('node:zlib');

const LOGTO_DIR = '/etc/logto';
const LOGTO_PORT = 3001;
const role = process.env.PPI_ROLE;
const logtoVersion = process.env.PPI_LOGTO_VERSION || '';
const listenPort = Number(process.env.PORT || 8080);

const fail = (message) => {
  process.stderr.write(`ppi-run: ${message}\n`);
  process.exit(1);
};

if (role !== 'core' && role !== 'admin') fail('PPI_ROLE must be "core" or "admin"');
if (!/^\d+\.\d+\.\d+$/.test(logtoVersion)) fail('PPI_LOGTO_VERSION must look like 1.2.3');
if (!Number.isInteger(listenPort) || listenPort === LOGTO_PORT) fail('PORT must be a port other than 3001');
if (process.env.ADMIN_DISABLE_LOCALHOST !== '1') fail('ADMIN_DISABLE_LOCALHOST must be 1');

// Host name only, lower case, no port, no trailing dot. Logto compares origins,
// so "host:443" or "HOST." must count as the same host here.
const hostName = (value) => {
  try {
    return new URL(`http://${value}`).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return '';
  }
};

let adminHost;
try {
  adminHost = hostName(new URL(process.env.ADMIN_ENDPOINT).host);
} catch {
  fail('ADMIN_ENDPOINT must be a full URL');
}
if (!adminHost) fail('ADMIN_ENDPOINT must be a full URL');

// Cloud Run serves only HTTPS to visitors. With an https ENDPOINT, tell Logto
// the request came over HTTPS whatever the visitor sent in X-Forwarded-Proto.
let forcedProto;
try {
  forcedProto = new URL(process.env.ENDPOINT).protocol === 'https:' ? 'https' : undefined;
} catch {
  fail('ENDPOINT must be a full URL');
}

// ---------------------------------------------------------------- output filter

// koa-logger request lines: "<-- GET /path", "--> GET /path 200 3ms", "xxx GET /path".
const REQUEST_LINE = /(?:<--|-->|xxx) [A-Z]+ \//;
const EMAIL = /[^\s@"'<>()[\]{},;:]+@[^\s@"'<>()[\]{},;:]+\.[A-Za-z]{2,}/g;
const BASE_ROLE_PASSWORD = /(base role password:?\s*)\S+/i;
// Terminal colour codes (Logto uses colours when it thinks it has a terminal).
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

const cleanLine = (raw) => {
  const line = raw.replace(ANSI, '');
  if (REQUEST_LINE.test(line)) return undefined;
  return line.replace(BASE_ROLE_PASSWORD, '$1[hidden]').replace(EMAIL, '[email]');
};

const filterStream = (input, output) => {
  let rest = '';
  input.setEncoding('utf8');
  input.on('data', (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      const clean = cleanLine(line);
      if (clean !== undefined) output.write(clean + '\n');
    }
  });
  input.on('end', () => {
    const clean = rest ? cleanLine(rest) : undefined;
    if (clean !== undefined) output.write(clean + '\n');
  });
};

// ---------------------------------------------------------------- child processes

let child;
let stopping = false;

const run = (command, args, options) =>
  new Promise((resolve) => {
    child = spawn(command, args, {
      cwd: LOGTO_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...options,
      env: { ...process.env, npm_config_update_notifier: 'false', ...(options && options.env) },
    });
    filterStream(child.stdout, process.stdout);
    filterStream(child.stderr, process.stderr);
    child.on('error', () => resolve(127));
    child.on('exit', (code, signal) => resolve(code === null ? 128 + (signal === 'SIGTERM' ? 15 : 9) : code));
  });

const stop = (signal) => {
  if (stopping) return;
  stopping = true;
  if (server) server.close();
  if (child && child.exitCode === null) child.kill(signal);
  // Cloud Run allows 10 seconds after SIGTERM.
  setTimeout(() => process.exit(1), 9000).unref();
};

// ---------------------------------------------------------------- front

// Privacy notice versions (guardrail MEM-01). render_env.sh puts each
// runtime/privacy/v<major>.<minor>.html in PPI_PRIVACY_V<major>_<minor>, as
// base64 of the page compressed with gzip (a page can be larger than one
// Cloud Run setting). gzip's own checksum shows a damaged value. A page that
// cannot be read stops the start: the new Cloud Run revision then never
// serves, and the one before stays, with the right notice.
// /ppi/privacy shows the newest version; /ppi/privacy/v<version> shows that
// version as published. Older versions get a banner at serve time, so the
// published files never change.
const PAGE_LIMIT = 262144; // bytes, unpacked
const unpackPage = (name, value) => {
  try {
    const text = value.trim();
    if (text.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) throw new Error('not base64');
    return gunzipSync(Buffer.from(text, 'base64'), { maxOutputLength: PAGE_LIMIT }).toString('utf8');
  } catch {
    throw new Error(`${name} is not a readable page`);
  }
};
const PRIVACY_PATH = '/ppi/privacy';
const PRIVACY_BANNER =
  '<p role="note" style="margin:0;padding:0.75rem 1rem;background:#fff8e1;border-bottom:2px solid #c8102e;'
  + 'text-align:center;font-weight:600">Ini versi lama Pemberitahuan Privasi. '
  + '<a href="/ppi/privacy">Lihat versi terbaru</a></p>';

const privacyVersionsFrom = (env) => {
  const versions = new Map();
  for (const [name, value] of Object.entries(env)) {
    const m = /^PPI_PRIVACY_V([1-9]\d*)_(0|[1-9]\d*)$/.exec(name);
    if (m && value) versions.set(`${m[1]}.${m[2]}`, unpackPage(name, value));
  }
  return versions;
};

const newestVersion = (versions) => {
  const parts = (v) => v.split('.').map(Number);
  let newest = '';
  for (const v of versions) {
    const [a, b] = parts(v);
    const [c, d] = newest ? parts(newest) : [-1, -1];
    if (a > c || (a === c && b > d)) newest = v;
  }
  return newest;
};

const withBanner = (html) => {
  const body = /<body[^>]*>/i.exec(html);
  if (!body) return PRIVACY_BANNER + html;
  const at = body.index + body[0].length;
  return `${html.slice(0, at)}\n${PRIVACY_BANNER}${html.slice(at)}`;
};

const privacyPages = (env) => {
  const versions = privacyVersionsFrom(env);
  const current = newestVersion(versions.keys());
  const pages = new Map();
  for (const [v, html] of versions) {
    pages.set(`${PRIVACY_PATH}/v${v}`, v === current ? html : withBanner(html));
  }
  if (current) pages.set(PRIVACY_PATH, versions.get(current));
  return pages;
};

let privacy;
try {
  privacy = privacyPages(process.env);
} catch (error) {
  fail(error.message);
}

// The PPI logo (assets/brand/ppi-8bit-sky-blue.svg at the repo root), which
// render_env.sh puts in PPI_BRAND_LOGO. The sign-in page's logo and favicon
// point here (config/logto.yaml), so members' browsers fetch them from this
// site and never from logto.io. Served only if it is a plain SVG: no script,
// event handler or outside reference.
const BRAND_PATH = '/ppi/brand/ppi-8bit-sky-blue.svg';
const UNSAFE_SVG = /<script|<foreignobject|\son[a-z]+\s*=|href\s*=|url\s*\(|@import/i;
const brandLogo = (env) => {
  const svg = env.PPI_BRAND_LOGO || '';
  return /^\s*<svg[\s>]/.test(svg) && !UNSAFE_SVG.test(svg) ? svg : '';
};
const logo = brandLogo(process.env);

// The sign-in page's official logo (assets/brand/ppi-logo-main.svg) and fonts
// (assets/ui/fonts), and the same logo as a PNG for the code emails
// (assets/brand/ppi-logo-main-email.png, config/email-templates.mjs). render_env.sh puts each file in settings as base64, in
// parts of at most 30,000 characters: <NAME>_1, <NAME>_2 and so on (Cloud Run
// allows 32 KiB per setting). Each is served only if its SHA-256 is the one
// pinned here (assets/ui/fonts/SHA256SUMS), so no unchecked file is served.
// The logo has its own <style> and gradients, which UNSAFE_SVG above would
// refuse: the pinned hash stands in for that check.
// Fail-safe: a file whose parts are missing, not base64 or not the pinned
// file is left out (404; the page falls back to system fonts or shows no
// logo) with one log line naming it. It never stops Logto from starting.
const PINNED = {
  '/ppi/brand/ppi-logo-main.svg': ['PPI_BRAND_LOGO_MAIN', 'image/svg+xml', 'e1dd0c715436922435a5dbc2583bcdbebb83369dd2236b590c731838debf7fca'],
  '/ppi/brand/ppi-logo-main-email.png': ['PPI_BRAND_LOGO_EMAIL', 'image/png', '55cdd207f197c868fa5b0a5b4e73aadfa2634e6e8515345c1fbbfe857be576bc'],
  '/ppi/fonts/dm-sans-700.woff2': ['PPI_FONT_DM_SANS_700', 'font/woff2', '35c5efa0e5daa52ee5c6500f5be354bf751fb65c4e49e1d6806c6eb5883e8fe9'],
  '/ppi/fonts/dm-sans-800.woff2': ['PPI_FONT_DM_SANS_800', 'font/woff2', '094c859b70f10e1e010d293381f5cd032ef9929380e2dca97d12a574c2ef5c0a'],
  '/ppi/fonts/inter-400.woff2': ['PPI_FONT_INTER_400', 'font/woff2', '8909904ab6c872eb994093482a88a28eca2cd95912d7b6fecd72103b0dc07edc'],
  '/ppi/fonts/inter-600.woff2': ['PPI_FONT_INTER_600', 'font/woff2', 'f9a06e79cd3a2a20951c0f0e28f66dd0e6d3fda73911d640a2125c8fcb78f21a'],
};
const pinnedFiles = (env) => {
  const files = new Map();
  for (const [path, [name, type, sha]] of Object.entries(PINNED)) {
    try {
      let text = '';
      for (let i = 1; env[`${name}_${i}`]; i += 1) text += env[`${name}_${i}`];
      text = text.replace(/\s+/g, '');
      if (!text) throw new Error('missing');
      if (text.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) throw new Error('not base64');
      const body = Buffer.from(text, 'base64');
      if (createHash('sha256').update(body).digest('hex') !== sha) throw new Error('not the pinned file');
      files.set(path, { type, body });
    } catch (error) {
      process.stderr.write(`ppi-run: ${name} ${error.message}, ${path} not served\n`);
    }
  }
  return files;
};
const pinned = role === 'core' ? pinnedFiles(process.env) : new Map();

// Hop-by-hop headers belong to one connection, not the request.
const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'proxy-authorization', 'proxy-authenticate'];
// Headers that could change which host or tenant Logto thinks it serves.
const UNTRUSTED = ['x-forwarded-host', 'forwarded', 'x-forwarded-server', 'x-original-host', 'x-host'];

const requestHeaders = (req) => {
  const headers = { ...req.headers };
  const listed = String(headers.connection || '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  for (const name of [...HOP_BY_HOP, ...UNTRUSTED, ...listed]) delete headers[name];
  // Cloud Run adds the visitor's address as the LAST X-Forwarded-For entry;
  // earlier entries come from the visitor and can be made up. Logto (Koa)
  // uses the first entry, so keep only the last one: the address in Logto's
  // activity log and rate limits is then the real one.
  if (headers['x-forwarded-for'] !== undefined) {
    const last = String(headers['x-forwarded-for']).split(',').map((part) => part.trim()).filter(Boolean).pop();
    if (last) headers['x-forwarded-for'] = last;
    else delete headers['x-forwarded-for'];
  }
  if (forcedProto) headers['x-forwarded-proto'] = forcedProto;
  return headers;
};

const responseHeaders = (raw) => {
  const listed = [];
  for (let i = 0; i < raw.length; i += 2) {
    if (raw[i].toLowerCase() === 'connection') listed.push(...raw[i + 1].split(',').map((n) => n.trim().toLowerCase()));
  }
  const drop = new Set([...HOP_BY_HOP, ...listed]);
  const out = [];
  for (let i = 0; i < raw.length; i += 2) {
    if (!drop.has(raw[i].toLowerCase())) out.push(raw[i], raw[i + 1]);
  }
  return out;
};

// ---------------------------------------------------------------- request guard
//
// CVE-2026-143945: the Node in the Logto image can be made to use freed memory
// by JSON.parse on deeply nested, malformed input, and Logto parses JSON from
// requests that need no sign-in. Until a Logto release ships a fixed Node,
// nothing nested deeper than MAX_DEPTH reaches Logto. This file runs on the
// same Node, so it never calls JSON.parse: it counts brackets byte by byte.
//
// What Logto 1.47 parses as JSON, and what is checked here:
// - JSON bodies (koa-body on /api, Logto's own parser on /oidc): the whole body
//   is read first (at most JSON_LIMIT, half of Logto's own 1 MB), its brackets
//   counted (strings and escapes tracked) and refused if deeper than MAX_DEPTH
//   or not well formed. Then it goes to Logto as read.
// - Form bodies (/oidc): at most FORM_LIMIT (Logto's own 56 KB).
// - Values that oidc-provider JSON-parses later: the `claims` and
//   `authorization_details` parameters, and JWTs (id_token_hint, request
//   objects, client assertions, Bearer and DPoP tokens). So every query and
//   form value, every JSON string value and the Authorization and DPoP headers
//   are checked too: brackets counted (string-unaware, so on the safe side),
//   and JWT-looking values base64url-decoded and counted the same way.
// - Bodies Logto would decode first (Content-Encoding, a charset other than
//   UTF-8) cannot be checked byte by byte, so they are refused.
// Other bodies (multipart uploads, no or other content types) are not parsed
// as JSON by Logto and stream through as before.
//
// A refused request gets a plain "Bad request" (400) or "Payload too large"
// (413) (SEC-16). The log line names the reason only, never the body or URL.

const MAX_DEPTH = 32;
const JSON_LIMIT = 512 * 1024;
const FORM_LIMIT = 56 * 1024;

const OPEN = new Set([0x5b, 0x7b]); // [ {
const CLOSE = new Set([0x5d, 0x7d]); // ] }

// Deepest bracket nesting in text, not knowing about strings: a bracket inside
// a quoted string counts too, which can only over-count. JSON escapes for
// brackets (\u005b and friends) count as brackets, since a value can be
// unescaped once before it is parsed.
const bracketDepth = (text) => {
  const s = text.includes('\\u') ? text.replace(/\\u00(?:5b|7b)/gi, '[').replace(/\\u00(?:5d|7d)/gi, ']') : text;
  let depth = 0;
  let most = 0;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (OPEN.has(c)) {
      depth += 1;
      if (depth > most) most = depth;
    } else if (CLOSE.has(c) && depth > 0) depth -= 1;
  }
  return most;
};

// A compact JWS (3 parts) or JWE (5 parts), or anything shaped like one.
const JWT_SHAPE = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*){1,4}$/;
// Splits decoded JWT text into words, to find JWTs inside it (a request object
// can carry an id_token_hint). A split, not a search regex: no backtracking.
const NOT_JWT_CHAR = /[^A-Za-z0-9_.-]+/;

// Only the parts that are JSON text: header and payload of a JWS, the header
// of a JWE (the rest is ciphertext).
const jwtTooDeep = (token, nested) => {
  const parts = token.split('.');
  for (const part of parts.length === 3 ? parts.slice(0, 2) : parts.slice(0, 1)) {
    const text = Buffer.from(part, 'base64url').toString('latin1');
    if (bracketDepth(text) > MAX_DEPTH) return true;
    if (nested) {
      for (const word of text.split(NOT_JWT_CHAR)) if (JWT_SHAPE.test(word) && jwtTooDeep(word, false)) return true;
    }
  }
  return false;
};

const valueTooDeep = (value) => bracketDepth(value) > MAX_DEPTH || (JWT_SHAPE.test(value) && jwtTooDeep(value, true));

// Query strings and form bodies, decoded the way Logto (Koa, oidc-provider) does.
const paramsTooDeep = (text) => {
  for (const [name, value] of Object.entries(querystring.parse(text))) {
    if (valueTooDeep(name)) return true;
    for (const one of [].concat(value)) if (valueTooDeep(one)) return true;
  }
  return false;
};

const headersTooDeep = (headers) => {
  for (const name of ['authorization', 'dpop']) {
    if (headers[name] === undefined) continue;
    for (const part of String(headers[name]).split(/[\s,]+/)) if (part && valueTooDeep(part)) return true;
  }
  return false;
};

const HEX4 = /^[0-9A-Fa-f]{4}$/;
const SIMPLE_ESCAPES = new Set([0x22, 0x5c, 0x2f, 0x62, 0x66, 0x6e, 0x72, 0x74]); // " \ / b f n r t

// Checks a JSON body without parsing it. Returns '' (fine), 'deep' or
// 'malformed'. Tracks strings and escapes, so brackets inside strings are not
// nesting; each string's own text is then checked like a parameter value.
// Checks brackets, strings and control characters only; the rest of the
// grammar is left to Logto. An empty body is fine.
const scanJson = (buf) => {
  const expect = [];
  const n = buf.length;
  let i = 0;
  while (i < n) {
    const c = buf[i];
    if (c === 0x22) {
      const start = i + 1;
      let check = false; // a bracket, an escape or a dot (JWT): check the text
      i = start;
      for (;;) {
        if (i >= n) return 'malformed';
        const d = buf[i];
        if (d === 0x22) break;
        if (d < 0x20) return 'malformed';
        if (d === 0x5c) {
          check = true;
          const e = buf[i + 1];
          if (e === 0x75) {
            if (i + 6 > n || !HEX4.test(buf.toString('latin1', i + 2, i + 6))) return 'malformed';
            i += 6;
          } else if (SIMPLE_ESCAPES.has(e)) i += 2;
          else return 'malformed';
        } else {
          if (d === 0x2e || OPEN.has(d)) check = true;
          i += 1;
        }
      }
      if (check && valueTooDeep(buf.toString('latin1', start, i))) return 'deep';
      i += 1;
    } else if (OPEN.has(c)) {
      expect.push(c + 2); // [ -> ], { -> }
      if (expect.length > MAX_DEPTH) return 'deep';
      i += 1;
    } else if (CLOSE.has(c)) {
      if (expect.pop() !== c) return 'malformed';
      i += 1;
    } else if (c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) return 'malformed';
    else i += 1;
  }
  return expect.length ? 'malformed' : '';
};

// 'json', 'form' or '' (not parsed as JSON by Logto: streams through).
const bodyKind = (headers) => {
  if (headers['transfer-encoding'] === undefined && (headers['content-length'] === undefined || headers['content-length'] === '0')) return '';
  const media = String(headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (media.includes('json') || media === 'application/csp-report') return 'json';
  if (media === 'application/x-www-form-urlencoded') return 'form';
  return '';
};

const plainBytes = (headers) => {
  const encoding = String(headers['content-encoding'] || '').trim().toLowerCase();
  if (encoding && encoding !== 'identity') return false;
  for (const m of String(headers['content-type'] || '').matchAll(/;\s*charset\s*=\s*"?([^";\s]*)/gi)) {
    if (!/^utf-?8$/i.test(m[1])) return false;
  }
  return true;
};

// Reads the whole body; null when it grows past the limit (the rest is
// read and dropped, so the client still gets the answer).
const readBody = (req, limit) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      req.removeListener('data', onData);
      fn(value);
    };
    const onData = (chunk) => {
      size += chunk.length;
      if (size > limit) {
        finish(resolve, null);
        req.resume();
      } else chunks.push(chunk);
    };
    req.on('data', onData);
    req.on('end', () => finish(resolve, Buffer.concat(chunks, size)));
    req.on('error', () => finish(reject, new Error('request failed')));
    req.on('close', () => finish(reject, new Error('request closed')));
  });

const refuse = (req, res, status, reason) => {
  process.stderr.write(`ppi-run: request refused (${reason})\n`);
  sendPlain(res, status, status === 413 ? 'Payload too large' : 'Bad request');
  if (typeof req.resume === 'function') req.resume();
};

// Calls forward(body) when the request may go to Logto (body: the bytes read,
// or undefined to stream it), or answers it with a refusal.
const guard = (req, res, forward) => {
  const url = req.url || '';
  const q = url.indexOf('?');
  if ((q !== -1 && paramsTooDeep(url.slice(q + 1))) || headersTooDeep(req.headers)) return refuse(req, res, 400, 'deep');
  const kind = bodyKind(req.headers);
  if (!kind) return forward(undefined);
  if (!plainBytes(req.headers)) return refuse(req, res, 400, 'encoding');
  const limit = kind === 'json' ? JSON_LIMIT : FORM_LIMIT;
  if (Number(req.headers['content-length']) > limit) return refuse(req, res, 413, 'large');
  readBody(req, limit).then(
    (body) => {
      if (body === null) return refuse(req, res, 413, 'large');
      const problem = kind === 'json' ? scanJson(body) : paramsTooDeep(body.toString('utf8')) ? 'deep' : '';
      if (problem) return refuse(req, res, 400, problem);
      return forward(body);
    },
    () => res.destroy()
  );
};

const sendPlain = (res, status, text) => {
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  });
  res.end(text + '\n');
};

const sendPrivacy = (req, res, html) => {
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'strict-transport-security': 'max-age=31536000; includeSubDomains',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cache-control': 'public, max-age=300',
  });
  res.end(req.method === 'HEAD' ? undefined : html);
};

// Logos for an hour; fonts (which change only with a new pinned hash) for
// 30 days.
const sendFile = (req, res, type, body) => {
  res.writeHead(200, {
    'content-type': type,
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'strict-transport-security': 'max-age=31536000; includeSubDomains',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cache-control': `public, max-age=${type === 'font/woff2' ? 2592000 : 3600}`,
  });
  res.end(req.method === 'HEAD' ? undefined : body);
};

const agent = new http.Agent({ keepAlive: true });

const handle = (req, res) => {
  const host = hostName(String(req.headers.host || ''));
  if (role === 'admin' && host !== adminHost) return sendPlain(res, 421, 'Misdirected request');
  if (role === 'core') {
    if (host === adminHost) return sendPlain(res, 421, 'Misdirected request');
    const path = (req.url || '').split('?')[0];
    if (privacy.size && (path === PRIVACY_PATH || path.startsWith(`${PRIVACY_PATH}/`))) {
      const html = privacy.get(path);
      if (!html) return sendPlain(res, 404, 'Not found');
      if (req.method === 'GET' || req.method === 'HEAD') return sendPrivacy(req, res, html);
      return sendPlain(res, 405, 'Method not allowed');
    }
    const file = path === BRAND_PATH ? logo && { type: 'image/svg+xml', body: logo } : pinned.get(path);
    if (!file && Object.hasOwn(PINNED, path)) return sendPlain(res, 404, 'Not found');
    if (file) {
      if (req.method === 'GET' || req.method === 'HEAD') return sendFile(req, res, file.type, file.body);
      return sendPlain(res, 405, 'Method not allowed');
    }
  }

  return guard(req, res, (body) => forward(req, res, body));
};

// Passes the request to Logto: the body already read, or else streamed.
const forward = (req, res, body) => {
  const headers = requestHeaders(req);
  if (body) {
    headers['content-length'] = String(body.length);
    delete headers.expect;
  }
  const upstream = http.request(
    { host: '127.0.0.1', port: LOGTO_PORT, method: req.method, path: req.url, headers, agent },
    (up) => {
      res.writeHead(up.statusCode, up.statusMessage, responseHeaders(up.rawHeaders));
      up.pipe(res);
    }
  );
  upstream.on('error', () => {
    if (!res.headersSent) sendPlain(res, 502, 'Bad gateway');
    else res.destroy();
  });
  res.on('close', () => {
    if (!res.writableFinished) upstream.destroy();
  });
  if (body) upstream.end(body);
  else req.pipe(upstream);
};

let server;

const waitForLogto = () =>
  new Promise((resolve) => {
    const attempt = () => {
      if (stopping) return;
      const check = http.get({ host: '127.0.0.1', port: LOGTO_PORT, path: '/api/status', timeout: 2000 }, (res) => {
        res.resume();
        if (res.statusCode >= 200 && res.statusCode < 300) resolve();
        else setTimeout(attempt, 500);
      });
      check.on('timeout', () => check.destroy());
      check.on('error', () => setTimeout(attempt, 500));
    };
    attempt();
  });

// ---------------------------------------------------------------- main

const main = async () => {
  if (role === 'core') {
    // --swe: skip when the tables already exist. --encrypt-base-role: Neon
    // needs a password on the base role (it cannot log in either way).
    const seeded = await run('npm', ['run', 'cli', 'db', 'seed', '--', '--swe', '--encrypt-base-role']);
    if (stopping) process.exit(0);
    if (seeded !== 0) fail(`database seed failed (exit ${seeded})`);
    const altered = await run('npm', ['run', 'alteration', '--', 'deploy', logtoVersion]);
    if (stopping) process.exit(0);
    if (altered !== 0) fail(`database upgrade failed (exit ${altered})`);
  }

  // Same as the image's `npm start` (packages/core: NODE_ENV=production node .),
  // without npm in between, so SIGTERM reaches Logto directly.
  const logto = run('node', ['.'], {
    cwd: `${LOGTO_DIR}/packages/core`,
    env: { NODE_ENV: 'production', PORT: String(LOGTO_PORT) },
  });
  logto.then((code) => {
    process.stderr.write(`ppi-run: Logto stopped (exit ${code})\n`);
    process.exit(stopping ? 0 : code || 1);
  });

  await waitForLogto();
  if (stopping) return;
  server = http.createServer(handle);
  server.listen(listenPort, () => process.stdout.write(`ppi-run: ${role} ready on port ${listenPort}\n`));
};

if (process.env.PPI_RUN_TEST === '1') {
  // Unit tests (tests/test_runjs.js) load the helpers without starting anything.
  module.exports = {
    cleanLine, requestHeaders, responseHeaders, hostName, handle, newestVersion, privacyPages, PRIVACY_BANNER, brandLogo, BRAND_PATH, pinnedFiles, PINNED,
    scanJson, bracketDepth, valueTooDeep, paramsTooDeep, headersTooDeep, bodyKind, plainBytes,
    MAX_DEPTH, JSON_LIMIT, FORM_LIMIT, LOGTO_PORT,
  };
} else {
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
  main().catch(() => fail('start-up failed'));
}
