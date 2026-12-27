// Settings checks: the server refuses to start with a missing or unsafe
// value, names the setting but never its value, starts with sign-in off while
// ARTIKEL_APP_ID is not set yet, and always uses Google's and GitHub's real
// addresses in production. Made-up values only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { databaseConfig, discordUrl, GCS_API_URL, GITHUB_JWKS_URL, loadSecret, loadSettings, METADATA_URL } from '../../server/settings.js';

const WEBHOOK = `https://discord.com/api/webhooks/${'1'.repeat(18)}/${'a'.repeat(68)}`;
const SECRET = Object.freeze({
  dbUrl: 'postgresql://ppi_artikel:made-up-password@db.example.test/logto?sslmode=require',
  discordUrl: WEBHOOK,
});
const GOOD = Object.freeze({
  ARTIKEL_APP_ID: 'artikelapp01',
  LOGTO_ENDPOINT: 'https://sso.ppiirlandia.com',
  APPS_RESOURCE: 'https://platform.ppiirlandia.com/apps',
  REVIEW_RESOURCE: 'https://artikel.ppiirlandia.com/api',
  PUBLIC_URL: 'https://artikel.ppiirlandia.com',
  PLATFORM_URL: 'https://platform.ppiirlandia.com',
  BUCKET: 'ppi-ie-artikel-images',
  WEBSITE_LIVE: 'false',
  ARTIKEL_CONFIG: JSON.stringify(SECRET),
});
const withSecret = (change) => ({ ...GOOD, ARTIKEL_CONFIG: JSON.stringify({ ...SECRET, ...change }) });

test('good settings load; production always talks to Google and GitHub', () => {
  const s = loadSettings(GOOD);
  assert.equal(s.appId, 'artikelapp01');
  assert.equal(s.issuer, 'https://sso.ppiirlandia.com/oidc');
  assert.equal(s.jwksUrl, 'https://sso.ppiirlandia.com/oidc/jwks');
  assert.equal(s.resource, 'https://platform.ppiirlandia.com/apps');
  assert.equal(s.reviewResource, 'https://artikel.ppiirlandia.com/api');
  assert.equal(s.bucket, 'ppi-ie-artikel-images');
  assert.equal(s.websiteLive, false);
  assert.equal(s.port, 8080);
  assert.deepEqual([s.gcsApiUrl, s.metadataUrl, s.githubJwksUrl], [GCS_API_URL, METADATA_URL, GITHUB_JWKS_URL]);
  assert.equal(GCS_API_URL, 'https://storage.googleapis.com');
  assert.equal(METADATA_URL, 'http://metadata.google.internal');
  assert.equal(s.discordUrl, WEBHOOK);
  assert.deepEqual({ ...s.database }, {
    host: 'db.example.test', port: 5432, user: 'ppi_artikel', password: 'made-up-password', database: 'logto',
    ssl: { rejectUnauthorized: true, servername: 'db.example.test' },
  });
  assert.ok(Object.isFrozen(s) && Object.isFrozen(s.database));
});

test('WEBSITE_LIVE: exactly "true" or "false"', () => {
  assert.equal(loadSettings({ ...GOOD, WEBSITE_LIVE: 'true' }).websiteLive, true);
  for (const bad of [undefined, '', 'TRUE', '1', 'yes']) {
    assert.throws(() => loadSettings({ ...GOOD, WEBSITE_LIVE: bad }), /WEBSITE_LIVE must be "true" or "false"/, String(bad));
  }
});

test('no ARTIKEL_APP_ID yet (the first deploy): starts, with sign-in off', () => {
  const { ARTIKEL_APP_ID, ...rest } = GOOD;
  assert.equal(loadSettings(rest).appId, null);
  assert.equal(loadSettings({ ...GOOD, ARTIKEL_APP_ID: '' }).appId, null);
  for (const bad of ['UPPER0001', 'short', 'with-dash01', 'a'.repeat(65)]) {
    assert.throws(() => loadSettings({ ...GOOD, ARTIKEL_APP_ID: bad }), /ARTIKEL_APP_ID must be/, bad);
  }
});

test('addresses must be https (http only for made-up test hosts); the two resources differ', () => {
  for (const name of ['LOGTO_ENDPOINT', 'PUBLIC_URL', 'PLATFORM_URL']) {
    assert.throws(() => loadSettings({ ...GOOD, [name]: undefined }), new RegExp(`${name} is not set`));
    assert.throws(() => loadSettings({ ...GOOD, [name]: 'http://artikel.ppiirlandia.com' }), new RegExp(`${name} must use https`));
    assert.throws(() => loadSettings({ ...GOOD, [name]: 'https://artikel.ppiirlandia.com/path' }), new RegExp(`${name} must be scheme and host only`));
    assert.throws(() => loadSettings({ ...GOOD, [name]: 'not a url' }), new RegExp(`${name} is not a valid URL`));
  }
  for (const name of ['APPS_RESOURCE', 'REVIEW_RESOURCE']) {
    assert.throws(() => loadSettings({ ...GOOD, [name]: 'https://x.ppiirlandia.com/api?x=1' }), new RegExp(`${name} must be a plain URL`));
    assert.throws(() => loadSettings({ ...GOOD, [name]: 'http://x.ppiirlandia.com/api' }), new RegExp(`${name} must use https`));
  }
  assert.throws(() => loadSettings({ ...GOOD, REVIEW_RESOURCE: GOOD.APPS_RESOURCE }), /REVIEW_RESOURCE must differ/);
  assert.equal(loadSettings({ ...GOOD, PUBLIC_URL: 'http://localhost:8080' }).publicUrl, 'http://localhost:8080');
  assert.throws(() => loadSettings({ ...GOOD, PORT: '99999' }), /PORT must be a port number/);
  for (const bad of [undefined, '', 'Has-Upper', 'a', 'gs://bucket', 'x/y']) {
    assert.throws(() => loadSettings({ ...GOOD, BUCKET: bad }), /BUCKET must be a bucket name/, String(bad));
  }
});

test('Google and GitHub addresses: only a made-up test host may replace them', () => {
  const s = loadSettings({ ...GOOD, GCS_API_URL: 'http://gcs.example.test:9000', METADATA_URL: 'http://127.0.0.1:9001', GITHUB_JWKS_URL: 'http://localhost:9002/jwks' });
  assert.deepEqual([s.gcsApiUrl, s.metadataUrl, s.githubJwksUrl], ['http://gcs.example.test:9000', 'http://127.0.0.1:9001', 'http://localhost:9002/jwks']);
  for (const [name, value] of [['GCS_API_URL', 'https://storage.evil.example'], ['METADATA_URL', 'http://169.254.169.254'], ['GCS_API_URL', 'https://storage.googleapis.com.evil.test.example']]) {
    assert.throws(() => loadSettings({ ...GOOD, [name]: value }), new RegExp(name), value);
  }
  assert.throws(() => loadSettings({ ...GOOD, GITHUB_JWKS_URL: 'https://evil.example/jwks' }), /GITHUB_JWKS_URL may only name a test host/);
  assert.throws(() => loadSettings({ ...GOOD, GITHUB_JWKS_URL: 'file:///etc/passwd' }), /GITHUB_JWKS_URL/);
});

test('the secret: JSON with exactly dbUrl and discordUrl', () => {
  assert.throws(() => loadSettings({ ...GOOD, ARTIKEL_CONFIG: undefined }), /ARTIKEL_CONFIG is not set or is not JSON/);
  assert.throws(() => loadSettings({ ...GOOD, ARTIKEL_CONFIG: '[]' }), /must be a JSON object/);
  assert.throws(() => loadSettings(withSecret({ websiteLive: 'true' })), /unknown keys: websiteLive/);
  for (const key of ['dbUrl', 'discordUrl']) {
    assert.throws(() => loadSettings(withSecret({ [key]: '' })), new RegExp(`ARTIKEL_CONFIG\\.${key} is not set`), key);
  }
  const secret = loadSecret(JSON.stringify(SECRET));
  assert.ok(Object.isFrozen(secret));
  assert.equal(secret.database.user, 'ppi_artikel');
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
    withSecret({ dbUrl: 'postgresql://ppi_artikel:VERYSECRET1@db.example.test/logto?password=x' }),
    withSecret({ discordUrl: `https://discord.com/api/webhooks/123/VERYSECRET1` }),
    withSecret({ discordUrl: 'VERYSECRET1' }),
  ];
  for (const env of cases) {
    assert.throws(() => loadSettings(env), (error) => !error.message.includes('VERYSECRET1'));
  }
});

test('the database: role ppi_artikel only, TLS with a certificate check', () => {
  assert.throws(() => databaseConfig('postgresql://logto:pw@db.example.test/logto'), /must use the role ppi_artikel/);
  assert.throws(() => databaseConfig('postgresql://ppi_blast:pw@db.example.test/logto'), /must use the role ppi_artikel/);
  assert.throws(() => databaseConfig('mysql://ppi_artikel:pw@db.example.test/logto'), /must look like/);
  assert.throws(() => databaseConfig('postgresql://ppi_artikel@db.example.test/logto'), /must look like/);
  assert.throws(() => databaseConfig('postgresql://ppi_artikel:pw@db.example.test/'), /must look like/);
  assert.throws(() => databaseConfig('postgresql://ppi_artikel:pw@db.example.test/logto?options=x'), /only sslmode/);
  assert.throws(() => databaseConfig('nonsense'), /not a connection string/);
  assert.deepEqual(databaseConfig('postgresql://ppi_artikel:pw@db.ppiirlandia.com/logto?sslmode=disable').ssl, { rejectUnauthorized: true, servername: 'db.ppiirlandia.com' });
  assert.equal(databaseConfig('postgresql://ppi_artikel:pw@localhost:55432/artikeltest?sslmode=disable').ssl, false);
  assert.equal(databaseConfig('postgresql://ppi_artikel:p%40ss@localhost:55432/artikeltest').password, 'p@ss');
});
