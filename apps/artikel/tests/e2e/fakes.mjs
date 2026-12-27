// Stand-ins for the outside services Tulis Artikel talks to, for the
// end-to-end test (tests/e2e/test_artikel.py). One small Node process, no
// packages (it runs from a read-only mount in the app image's Node):
//
//   service port (FAKES_PORT, default 8080), reached by the app through
//   made-up test host names (gcs.test, metadata.test, discord.test,
//   github.test all point here):
//     GET  /computeMetadata/v1/instance/service-accounts/default/token
//          the metadata server's token (needs Metadata-Flavor: Google)
//     POST /upload/storage/v1/b/<bucket>/o?uploadType=media&name=<id>&ifGenerationMatch=0
//     GET  /storage/v1/b/<bucket>/o/<id>?alt=media
//     DELETE /storage/v1/b/<bucket>/o/<id>
//          the Cloud Storage JSON API, objects kept in memory
//     POST /api/webhooks/<id>/<token>
//          a Discord webhook, messages kept in memory
//     GET  /jwks
//          GitHub's OIDC key set (one RSA key, made up at start)
//
//   control port (FAKES_CONTROL_PORT, default 8025), used by the test only:
//     GET    /discord          the messages the webhook received
//     DELETE /discord          forget them
//     GET    /gcs              the stored objects: name, type, size, sha256
//     POST   /gcs/fail         {count}: the next count storage calls answer 503
//     POST   /github/token     {claims, otherKey}: a GitHub-style job token
//                              (RS256), signed with the served key, or with
//                              a key that is not in the key set
//     GET    /seen             counts of calls per kind, and refused calls
//
// Every value here is made up. Nothing real is reached.

import http from 'node:http';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const PORT = Number(process.env.FAKES_PORT || 8080);
const CONTROL_PORT = Number(process.env.FAKES_CONTROL_PORT || 8025);
const BUCKET = process.env.FAKE_BUCKET || 'ppi-ie-artikel-images';
const KID = 'g1';

const served = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...served.publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' };

const tokens = new Set();
const objects = new Map();
const discord = [];
const seen = { token: 0, put: 0, get: 0, delete: 0, discord: 0, jwks: 0, refused: [] };
let failNext = 0;

const b64url = (data) => Buffer.from(data).toString('base64url');

function signJwt(claims, key, kid = KID) {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }));
  const payload = b64url(JSON.stringify(claims));
  const signature = sign('sha256', Buffer.from(`${header}.${payload}`), key).toString('base64url');
  return `${header}.${payload}.${signature}`;
}

function send(res, status, body, headers = {}) {
  const text = body === undefined ? '' : typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json',
    'Content-Length': Buffer.byteLength(text),
    ...headers,
  });
  res.end(text);
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('too big'));
        req.destroy();
      } else {
        parts.push(chunk);
      }
    });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}

function refuse(res, kind, status, why) {
  seen.refused.push({ kind, status, why });
  send(res, status, { error: { code: status, message: why } });
}

function bearerOk(req) {
  const match = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  return Boolean(match && tokens.has(match[1]));
}

const OBJECT = /^\/storage\/v1\/b\/([^/]+)\/o\/([^/?]+)$/;
const UPLOAD = /^\/upload\/storage\/v1\/b\/([^/]+)\/o$/;
const WEBHOOK = /^\/api\/webhooks\/[0-9]{1,20}\/[A-Za-z0-9_-]{1,100}$/;

async function service(req, res) {
  const url = new URL(req.url, 'http://fake.test');
  const path = url.pathname;

  if (path === '/computeMetadata/v1/instance/service-accounts/default/token') {
    if (req.method !== 'GET') return refuse(res, 'token', 405, 'method');
    if (req.headers['metadata-flavor'] !== 'Google') return refuse(res, 'token', 403, 'Metadata-Flavor header missing');
    seen.token += 1;
    const value = `fake-gcs-${randomBytes(16).toString('hex')}`;
    tokens.add(value);
    return send(res, 200, { access_token: value, expires_in: 3600, token_type: 'Bearer' });
  }

  if (path === '/jwks' && req.method === 'GET') {
    seen.jwks += 1;
    return send(res, 200, { keys: [jwk] });
  }

  if (WEBHOOK.test(path)) {
    if (req.method !== 'POST') return refuse(res, 'discord', 405, 'method');
    const body = await readBody(req, 64 * 1024);
    seen.discord += 1;
    discord.push({
      path,
      contentType: req.headers['content-type'] || '',
      query: url.search,
      body: body.toString('utf8'),
    });
    return send(res, 204);
  }

  const upload = UPLOAD.exec(path);
  const object = OBJECT.exec(path);
  if (upload || object) {
    const kind = upload ? 'put' : req.method === 'DELETE' ? 'delete' : 'get';
    const bucket = decodeURIComponent((upload || object)[1]);
    if (!bearerOk(req)) return refuse(res, kind, 401, 'no valid bearer token');
    if (bucket !== BUCKET) return refuse(res, kind, 403, 'wrong bucket');
    if (failNext > 0) {
      failNext -= 1;
      return refuse(res, kind, 503, 'made-up outage');
    }
    if (upload) {
      if (req.method !== 'POST') return refuse(res, kind, 405, 'method');
      const name = url.searchParams.get('name') || '';
      if (url.searchParams.get('uploadType') !== 'media') return refuse(res, kind, 400, 'uploadType');
      if (url.searchParams.get('ifGenerationMatch') !== '0') return refuse(res, kind, 400, 'ifGenerationMatch');
      if (!/^[0-9a-f]{32}$/.test(name)) return refuse(res, kind, 400, 'name');
      const body = await readBody(req);
      if (objects.has(name)) return refuse(res, kind, 412, 'exists');
      seen.put += 1;
      objects.set(name, { contentType: req.headers['content-type'] || '', body });
      return send(res, 200, { name, bucket, size: String(body.length) });
    }
    const name = decodeURIComponent(object[2]);
    if (req.method === 'GET') {
      if (url.searchParams.get('alt') !== 'media') return refuse(res, kind, 400, 'alt');
      const found = objects.get(name);
      seen.get += 1;
      if (!found) return send(res, 404, { error: { code: 404, message: 'No such object' } });
      return send(res, 200, found.body, { 'Content-Type': found.contentType });
    }
    if (req.method === 'DELETE') {
      seen.delete += 1;
      if (!objects.delete(name)) return send(res, 404, { error: { code: 404, message: 'No such object' } });
      return send(res, 204);
    }
    return refuse(res, kind, 405, 'method');
  }

  return refuse(res, 'other', 404, `nothing at ${req.method} ${path}`);
}

async function control(req, res) {
  const path = new URL(req.url, 'http://control.test').pathname;
  if (path === '/discord' && req.method === 'GET') return send(res, 200, discord);
  if (path === '/discord' && req.method === 'DELETE') {
    discord.length = 0;
    return send(res, 200, { cleared: true });
  }
  if (path === '/gcs' && req.method === 'GET') {
    return send(res, 200, [...objects].map(([name, value]) => ({
      name,
      contentType: value.contentType,
      size: value.body.length,
      sha256: createHash('sha256').update(value.body).digest('hex'),
    })));
  }
  if (path === '/gcs/fail' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req, 1024)).toString('utf8') || '{}');
    failNext = Number(body.count) || 0;
    return send(res, 200, { failNext });
  }
  if (path === '/github/token' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req, 16 * 1024)).toString('utf8') || '{}');
    const now = Math.floor(Date.now() / 1000);
    const claims = { iat: now, nbf: now, exp: now + 300, ...body.claims };
    for (const [key, value] of Object.entries(claims)) if (value === null) delete claims[key];
    const key = body.otherKey ? other.privateKey : served.privateKey;
    return send(res, 200, { token: signJwt(claims, key, body.kid || KID) });
  }
  if (path === '/seen' && req.method === 'GET') return send(res, 200, seen);
  return send(res, 404, { error: 'not_found' });
}

function serve(handler, port, name) {
  const server = http.createServer((req, res) => {
    handler(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, { error: `${name} failed` });
      else res.destroy();
    });
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

const servers = await Promise.all([serve(service, PORT, 'service'), serve(control, CONTROL_PORT, 'control')]);
console.log(`fakes ready on ${PORT} and ${CONTROL_PORT}`);

const stop = () => {
  for (const server of servers) server.close();
  setTimeout(() => process.exit(0), 200).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
