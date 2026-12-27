// A stand-in for the one outside service Jastip Market talks to, the board's
// Discord webhook, for the end-to-end test (tests/e2e/test_jastip.py). One
// small Node process, no packages (it runs from a read-only mount in the app
// image's Node):
//
//   service port (FAKES_PORT, default 8080), reached by the app through the
//   made-up test host name discord.test:
//     POST /api/webhooks/<id>/<token>
//          a Discord webhook, messages kept in memory
//
//   control port (FAKES_CONTROL_PORT, default 8025), used by the test only:
//     GET    /discord          the messages the webhook received
//     DELETE /discord          forget them
//     POST   /discord/fail     {count}: the next count messages answer 503
//     GET    /seen             counts of calls, and refused calls
//
// Every value here is made up. Nothing real is reached.

import http from 'node:http';

const PORT = Number(process.env.FAKES_PORT || 8080);
const CONTROL_PORT = Number(process.env.FAKES_CONTROL_PORT || 8025);

const discord = [];
const seen = { discord: 0, refused: [] };
let failNext = 0;

function send(res, status, body) {
  const text = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

function readBody(req, limit) {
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
  send(res, status, { message: why });
}

const WEBHOOK = /^\/api\/webhooks\/[0-9]{1,20}\/[A-Za-z0-9_-]{1,100}$/;

async function service(req, res) {
  const url = new URL(req.url, 'http://fake.test');
  if (!WEBHOOK.test(url.pathname)) return refuse(res, 'other', 404, `nothing at ${req.method} ${url.pathname}`);
  if (req.method !== 'POST') return refuse(res, 'discord', 405, 'method');
  const body = await readBody(req, 64 * 1024);
  if (failNext > 0) {
    failNext -= 1;
    return refuse(res, 'discord', 503, 'made-up outage');
  }
  seen.discord += 1;
  discord.push({
    path: url.pathname,
    contentType: req.headers['content-type'] || '',
    query: url.search,
    body: body.toString('utf8'),
  });
  return send(res, 204);
}

async function control(req, res) {
  const path = new URL(req.url, 'http://control.test').pathname;
  if (path === '/discord' && req.method === 'GET') return send(res, 200, discord);
  if (path === '/discord' && req.method === 'DELETE') {
    discord.length = 0;
    return send(res, 200, { cleared: true });
  }
  if (path === '/discord/fail' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req, 1024)).toString('utf8') || '{}');
    failNext = Number(body.count) || 0;
    return send(res, 200, { failNext });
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
