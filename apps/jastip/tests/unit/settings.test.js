// Settings checks: the server refuses to start with a missing or unsafe
// value, names the setting but never its value, and starts with sign-in off
// while JASTIP_APP_ID is not set yet. Made-up values only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { databaseConfig, discordUrl, loadSecret, loadSettings } from '../../server/settings.js';

const WEBHOOK = `https://discord.com/api/webhooks/${'1'.repeat(18)}/${'a'.repeat(68)}`;
const SECRET = Object.freeze({
  dbUrl: 'postgresql://ppi_jastip:made-up-password@db.example.test/logto?sslmode=require',
  discordUrl: WEBHOOK,
});
const GOOD = Object.freeze({
  JASTIP_APP_ID: 'jastipapp001',
  LOGTO_ENDPOINT: 'https://sso.ppiirlandia.com',
  APPS_RESOURCE: 'https://platform.ppiirlandia.com/apps',
  REVIEW_RESOURCE: 'https://jastip.ppiirlandia.com/api',
  PUBLIC_URL: 'https://jastip.ppiirlandia.com',
  PLATFORM_URL: 'https://platform.ppiirlandia.com',
  JASTIP_CONFIG: JSON.stringify(SECRET),
});
const withSecret = (change) => ({ ...GOOD, JASTIP_CONFIG: JSON.stringify({ ...SECRET, ...change }) });

test('good settings load', () => {
  const s = loadSettings(GOOD);
  assert.equal(s.appId, 'jastipapp001');
  assert.equal(s.issuer, 'https://sso.ppiirlandia.com/oidc');
  assert.equal(s.jwksUrl, 'https://sso.ppiirlandia.com/oidc/jwks');
  assert.equal(s.resource, 'https://platform.ppiirlandia.com/apps');
  assert.equal(s.reviewResource, 'https://jastip.ppiirlandia.com/api');
  assert.equal(s.publicUrl, 'https://jastip.ppiirlandia.com');
  assert.equal(s.platformUrl, 'https://platform.ppiirlandia.com');
  assert.equal(s.port, 8080);
  assert.equal(s.discordUrl, WEBHOOK);
  assert.deepEqual({ ...s.database }, {
    host: 'db.example.test', port: 5432, user: 'ppi_jastip', password: 'made-up-password', database: 'logto',
    ssl: { rejectUnauthorized: true, servername: 'db.example.test' },
  });
  assert.ok(Object.isFrozen(s) && Object.isFrozen(s.database));
});

test('deploy/env.yaml and .env.example: the production values load, nothing secret in env.yaml', () => {
  const yaml = readFileSync(new URL('../../deploy/env.yaml', import.meta.url), 'utf8');
  const env = {};
  for (const line of yaml.split('\n')) {
    if (line === '' || line.startsWith('#')) continue;
    const m = /^([A-Z][A-Z0-9_]*): "([A-Za-z0-9:/._-]+)"$/.exec(line);
    assert.ok(m, `env.yaml line: ${line}`);
    env[m[1]] = m[2];
  }
  assert.deepEqual(Object.keys(env).sort(), ['APPS_RESOURCE', 'LOGTO_ENDPOINT', 'PLATFORM_URL', 'PUBLIC_URL', 'REVIEW_RESOURCE']);
  const s = loadSettings({ ...env, JASTIP_APP_ID: 'jastipapp001', JASTIP_CONFIG: GOOD.JASTIP_CONFIG });
  assert.equal(s.reviewResource, 'https://jastip.ppiirlandia.com/api');
  assert.equal(s.publicUrl, 'https://jastip.ppiirlandia.com');

  const example = {};
  for (const line of readFileSync(new URL('../../.env.example', import.meta.url), 'utf8').split('\n')) {
    if (line === '' || line.startsWith('#')) continue;
    const at = line.indexOf('=');
    example[line.slice(0, at)] = line.slice(at + 1);
  }
  const local = loadSettings(example);
  assert.equal(local.database.ssl, false, 'the example is a local made-up database');
  assert.match(local.discordUrl, /^http:\/\/localhost:/);
});

test('no JASTIP_APP_ID yet (the first deploy): starts, with sign-in off', () => {
  const { JASTIP_APP_ID, ...rest } = GOOD;
  assert.equal(loadSettings(rest).appId, null);
  assert.equal(loadSettings({ ...GOOD, JASTIP_APP_ID: '' }).appId, null);
  for (const bad of ['UPPER0001', 'short', 'with-dash01', 'a'.repeat(65)]) {
    assert.throws(() => loadSettings({ ...GOOD, JASTIP_APP_ID: bad }), /JASTIP_APP_ID must be/, bad);
  }
});

test('addresses must be https (http only for made-up test hosts); the two resources differ', () => {
  for (const name of ['LOGTO_ENDPOINT', 'PUBLIC_URL', 'PLATFORM_URL']) {
    assert.throws(() => loadSettings({ ...GOOD, [name]: undefined }), new RegExp(`${name} is not set`));
    assert.throws(() => loadSettings({ ...GOOD, [name]: 'http://jastip.ppiirlandia.com' }), new RegExp(`${name} must use https`));
    assert.throws(() => loadSettings({ ...GOOD, [name]: 'https://jastip.ppiirlandia.com/path' }), new RegExp(`${name} must be scheme and host only`));
    assert.throws(() => loadSettings({ ...GOOD, [name]: 'not a url' }), new RegExp(`${name} is not a valid URL`));
  }
  for (const name of ['APPS_RESOURCE', 'REVIEW_RESOURCE']) {
    assert.throws(() => loadSettings({ ...GOOD, [name]: undefined }), new RegExp(`${name} is not set`));
    assert.throws(() => loadSettings({ ...GOOD, [name]: 'https://x.ppiirlandia.com/api?x=1' }), new RegExp(`${name} must be a plain URL`));
    assert.throws(() => loadSettings({ ...GOOD, [name]: 'http://x.ppiirlandia.com/api' }), new RegExp(`${name} must use https`));
  }
  assert.throws(() => loadSettings({ ...GOOD, REVIEW_RESOURCE: GOOD.APPS_RESOURCE }), /REVIEW_RESOURCE must differ/);
  assert.equal(loadSettings({ ...GOOD, PUBLIC_URL: 'http://localhost:8080' }).publicUrl, 'http://localhost:8080');
  assert.equal(loadSettings({ ...GOOD, PUBLIC_URL: 'http://jastip.example.test' }).publicUrl, 'http://jastip.example.test');
  for (const bad of ['99999', '0', 'abc', '80.5']) {
    assert.throws(() => loadSettings({ ...GOOD, PORT: bad }), /PORT must be a port number/, bad);
  }
});

test('the secret: JSON with exactly dbUrl and discordUrl', () => {
  assert.throws(() => loadSettings({ ...GOOD, JASTIP_CONFIG: undefined }), /JASTIP_CONFIG is not set or is not JSON/);
  assert.throws(() => loadSettings({ ...GOOD, JASTIP_CONFIG: '[]' }), /must be a JSON object/);
  assert.throws(() => loadSettings({ ...GOOD, JASTIP_CONFIG: 'null' }), /must be a JSON object/);
  assert.throws(() => loadSettings(withSecret({ bucket: 'x' })), /unknown keys: bucket/);
  for (const key of ['dbUrl', 'discordUrl']) {
    assert.throws(() => loadSettings(withSecret({ [key]: '' })), new RegExp(`JASTIP_CONFIG\\.${key} is not set`), key);
    assert.throws(() => loadSettings(withSecret({ [key]: 5 })), new RegExp(`JASTIP_CONFIG\\.${key} is not set`), key);
  }
  const secret = loadSecret(JSON.stringify(SECRET));
  assert.ok(Object.isFrozen(secret));
  assert.equal(secret.database.user, 'ppi_jastip');
});

test('discordUrl: a Discord webhook, or a made-up test host', () => {
  assert.equal(discordUrl(WEBHOOK), WEBHOOK);
  assert.equal(discordUrl(WEBHOOK.replace('discord.com', 'discordapp.com')), WEBHOOK.replace('discord.com', 'discordapp.com'));
  assert.equal(discordUrl('http://127.0.0.1:9003/api/webhooks/1/fake'), 'http://127.0.0.1:9003/api/webhooks/1/fake');
  for (const bad of [
    WEBHOOK.replace('https:', 'http:'), `${WEBHOOK}?wait=true`, `${WEBHOOK}/slack`, WEBHOOK.replace('discord.com', 'discord.com.evil.example'),
    'https://evil.example/api/webhooks/1/x', 'http://127.0.0.1:9003/other', 'http://u:p@127.0.0.1/api/webhooks/1/x', 'not a url',
  ]) {
    assert.throws(() => discordUrl(bad), /must be a Discord webhook URL/, bad);
  }
});

test('error messages never carry a secret value', () => {
  const cases = [
    withSecret({ dbUrl: 'postgresql://someone:VERYSECRET1@db.example.test/logto' }),
    withSecret({ dbUrl: 'postgresql://ppi_jastip:VERYSECRET1@db.example.test/logto?password=x' }),
    withSecret({ discordUrl: 'https://discord.com/api/webhooks/123/VERYSECRET1' }),
    withSecret({ discordUrl: 'VERYSECRET1' }),
    { ...GOOD, JASTIP_CONFIG: '{"dbUrl":"VERYSECRET1"' },
  ];
  for (const env of cases) {
    assert.throws(() => loadSettings(env), (error) => !error.message.includes('VERYSECRET1'));
  }
});

test('the database: role ppi_jastip only, TLS with a certificate check', () => {
  assert.throws(() => databaseConfig('postgresql://logto:pw@db.example.test/logto'), /must use the role ppi_jastip/);
  assert.throws(() => databaseConfig('postgresql://ppi_artikel:pw@db.example.test/logto'), /must use the role ppi_jastip/);
  assert.throws(() => databaseConfig('mysql://ppi_jastip:pw@db.example.test/logto'), /must look like/);
  assert.throws(() => databaseConfig('postgresql://ppi_jastip@db.example.test/logto'), /must look like/);
  assert.throws(() => databaseConfig('postgresql://ppi_jastip:pw@db.example.test/'), /must look like/);
  assert.throws(() => databaseConfig('postgresql://ppi_jastip:pw@db.example.test/logto?options=x'), /only sslmode/);
  assert.throws(() => databaseConfig('nonsense'), /not a connection string/);
  // sslmode=disable is ignored for a real host: TLS stays on.
  assert.deepEqual(databaseConfig('postgresql://ppi_jastip:pw@db.ppiirlandia.com/logto?sslmode=disable').ssl, { rejectUnauthorized: true, servername: 'db.ppiirlandia.com' });
  assert.equal(databaseConfig('postgresql://ppi_jastip:pw@localhost:55432/jastiptest?sslmode=disable').ssl, false);
  assert.equal(databaseConfig('postgresql://ppi_jastip:p%40ss@localhost:55432/jastiptest').password, 'p@ss');
  assert.equal(databaseConfig('postgresql://ppi_jastip:pw@localhost:55432/jastiptest').port, 55432);
});
