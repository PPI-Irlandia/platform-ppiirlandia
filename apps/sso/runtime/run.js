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
//    requests addressed to the admin host, and serves the privacy notice page.
//    The admin service answers only requests addressed to the admin host.
// 4. Filters Logto's output before it reaches Cloud Logging: drops the
//    per-request lines (URLs can hold email addresses), masks email addresses
//    and hides the base role password that the first seed prints.
//
// Plain Node.js only (no packages), so it works on the image's own Node.

'use strict';

const http = require('node:http');
const { spawn } = require('node:child_process');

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
// runtime/privacy/v<major>.<minor>.html in PPI_PRIVACY_V<major>_<minor>.
// /ppi/privacy shows the newest version; /ppi/privacy/v<version> shows that
// version as published. Older versions get a banner at serve time, so the
// published files never change.
const PRIVACY_PATH = '/ppi/privacy';
const PRIVACY_BANNER =
  '<p role="note" style="margin:0;padding:0.75rem 1rem;background:#fff8e1;border-bottom:2px solid #c8102e;'
  + 'text-align:center;font-weight:600">Ini versi lama Pemberitahuan Privasi. '
  + '<a href="/ppi/privacy">Lihat versi terbaru</a></p>';

const privacyVersionsFrom = (env) => {
  const versions = new Map();
  for (const [name, value] of Object.entries(env)) {
    const m = /^PPI_PRIVACY_V([1-9]\d*)_(0|[1-9]\d*)$/.exec(name);
    if (m && value) versions.set(`${m[1]}.${m[2]}`, value);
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

const privacy = privacyPages(process.env);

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
  }

  const upstream = http.request(
    { host: '127.0.0.1', port: LOGTO_PORT, method: req.method, path: req.url, headers: requestHeaders(req), agent },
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
  req.pipe(upstream);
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
  module.exports = { cleanLine, requestHeaders, responseHeaders, hostName, handle, newestVersion, privacyPages, PRIVACY_BANNER };
} else {
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
  main().catch(() => fail('start-up failed'));
}
