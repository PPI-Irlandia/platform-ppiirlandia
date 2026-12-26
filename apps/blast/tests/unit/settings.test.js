// Settings checks: the server refuses to start with a missing or unsafe
// value, names the setting but never its value, starts with sign-in off while
// BLAST_APP_ID is not set yet, and always sends through Brevo with TLS.
// Made-up values only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { databaseConfig, loadSecret, loadSettings, SMTP_HOST, SMTP_PORT, smtpConfig, stopKey } from '../../server/settings.js';

const KEY = Buffer.alloc(32, 9).toString('base64');
const SECRET = Object.freeze({
  dbUrl: 'postgresql://ppi_blast:made-up-password@db.example.test/logto?sslmode=require',
  smtpLogin: 'fake-login@example.test',
  smtpKey: 'xsmtpsib-made-up-key',
  stopKey: KEY,
});
const GOOD = Object.freeze({
  BLAST_APP_ID: 'blastapp0001',
  LOGTO_ENDPOINT: 'https://sso.ppiirlandia.com',
  APPS_RESOURCE: 'https://platform.ppiirlandia.com/apps',
  PUBLIC_URL: 'https://blast.ppiirlandia.com',
  PLATFORM_URL: 'https://platform.ppiirlandia.com',
  BLAST_CONFIG: JSON.stringify(SECRET),
});
const withSecret = (change) => ({ ...GOOD, BLAST_CONFIG: JSON.stringify({ ...SECRET, ...change }) });

test('good settings load; production always sends through Brevo on port 587 with TLS', () => {
  const s = loadSettings(GOOD);
  assert.equal(s.appId, 'blastapp0001');
  assert.equal(s.issuer, 'https://sso.ppiirlandia.com/oidc');
  assert.equal(s.jwksUrl, 'https://sso.ppiirlandia.com/oidc/jwks');
  assert.equal(s.port, 8080);
  assert.deepEqual({ ...s.smtp }, { host: 'smtp-relay.brevo.com', port: 587, requireTLS: true, user: SECRET.smtpLogin, pass: SECRET.smtpKey });
  assert.deepEqual([SMTP_HOST, SMTP_PORT], ['smtp-relay.brevo.com', 587]);
  assert.deepEqual(s.stopKey, Buffer.alloc(32, 9));
  assert.deepEqual({ ...s.database }, {
    host: 'db.example.test', port: 5432, user: 'ppi_blast', password: 'made-up-password', database: 'logto',
    ssl: { rejectUnauthorized: true, servername: 'db.example.test' },
  });
  assert.ok(Object.isFrozen(s) && Object.isFrozen(s.smtp) && Object.isFrozen(s.database));
});

test('no BLAST_APP_ID yet (the first deploy): starts, with sign-in off', () => {
  const { BLAST_APP_ID, ...rest } = GOOD;
  assert.equal(loadSettings(rest).appId, null);
  assert.equal(loadSettings({ ...GOOD, BLAST_APP_ID: '' }).appId, null);
  for (const bad of ['UPPER0001', 'short', 'with-dash01', 'a'.repeat(65)]) {
    assert.throws(() => loadSettings({ ...GOOD, BLAST_APP_ID: bad }), /BLAST_APP_ID must be/, bad);
  }
});

test('addresses must be https origins (http only for made-up test hosts)', () => {
  for (const name of ['LOGTO_ENDPOINT', 'PUBLIC_URL', 'PLATFORM_URL']) {
    assert.throws(() => loadSettings({ ...GOOD, [name]: undefined }), new RegExp(`${name} is not set`));
    assert.throws(() => loadSettings({ ...GOOD, [name]: 'http://blast.ppiirlandia.com' }), new RegExp(`${name} must use https`));
    assert.throws(() => loadSettings({ ...GOOD, [name]: 'https://blast.ppiirlandia.com/path' }), new RegExp(`${name} must be scheme and host only`));
    assert.throws(() => loadSettings({ ...GOOD, [name]: 'not a url' }), new RegExp(`${name} is not a valid URL`));
  }
  assert.throws(() => loadSettings({ ...GOOD, APPS_RESOURCE: 'https://platform.ppiirlandia.com/apps?x=1' }), /APPS_RESOURCE must be a plain URL/);
  assert.equal(loadSettings({ ...GOOD, PUBLIC_URL: 'http://localhost:8080' }).publicUrl, 'http://localhost:8080');
  assert.throws(() => loadSettings({ ...GOOD, PORT: '99999' }), /PORT must be a port number/);
});

test('the secret: JSON with exactly dbUrl, smtpLogin, smtpKey and stopKey', () => {
  assert.throws(() => loadSettings({ ...GOOD, BLAST_CONFIG: undefined }), /BLAST_CONFIG is not set or is not JSON/);
  assert.throws(() => loadSettings({ ...GOOD, BLAST_CONFIG: '[]' }), /must be a JSON object/);
  assert.throws(() => loadSettings(withSecret({ brevoApiKey: 'x' })), /unknown keys: brevoApiKey/);
  for (const key of ['dbUrl', 'smtpLogin', 'smtpKey', 'stopKey']) {
    assert.throws(() => loadSettings(withSecret({ [key]: '' })), new RegExp(`BLAST_CONFIG\\.${key} is not set`), key);
  }
  assert.throws(() => loadSettings(withSecret({ smtpKey: 'has space' })), /smtpKey must be printable/);
  assert.throws(() => loadSettings(withSecret({ smtpLogin: 'x'.repeat(257) })), /smtpLogin must be printable/);
});

test('error messages never carry a secret value', () => {
  const cases = [
    withSecret({ dbUrl: 'postgresql://someone:VERYSECRET1@db.example.test/logto' }),
    withSecret({ smtpKey: 'VERYSECRET1 with space' }),
    withSecret({ stopKey: 'VERYSECRET1' }),
    withSecret({ dbUrl: 'postgresql://ppi_blast:VERYSECRET1@db.example.test/logto?password=x' }),
  ];
  for (const env of cases) {
    assert.throws(() => loadSettings(env), (error) => !error.message.includes('VERYSECRET1'));
  }
});

test('the database: role ppi_blast only, TLS with a certificate check', () => {
  assert.throws(() => databaseConfig('postgresql://logto:pw@db.example.test/logto'), /must use the role ppi_blast/);
  assert.throws(() => databaseConfig('mysql://ppi_blast:pw@db.example.test/logto'), /must look like/);
  assert.throws(() => databaseConfig('postgresql://ppi_blast@db.example.test/logto'), /must look like/);
  assert.throws(() => databaseConfig('postgresql://ppi_blast:pw@db.example.test/'), /must look like/);
  assert.throws(() => databaseConfig('postgresql://ppi_blast:pw@db.example.test/logto?options=x'), /only sslmode/);
  assert.throws(() => databaseConfig('nonsense'), /not a connection string/);
  // sslmode=disable is ignored except for a test host on this computer.
  assert.deepEqual(databaseConfig('postgresql://ppi_blast:pw@db.ppiirlandia.com/logto?sslmode=disable').ssl, { rejectUnauthorized: true, servername: 'db.ppiirlandia.com' });
  assert.equal(databaseConfig('postgresql://ppi_blast:pw@localhost:55432/blasttest?sslmode=disable').ssl, false);
  assert.equal(databaseConfig('postgresql://ppi_blast:p%40ss@localhost:55432/blasttest').password, 'p@ss');
});

test('the stop list key: 32 to 64 random bytes in base64', () => {
  assert.equal(stopKey(KEY).length, 32);
  assert.equal(stopKey(Buffer.alloc(64, 1).toString('base64')).length, 64);
  assert.throws(() => stopKey(Buffer.alloc(16, 1).toString('base64')), /32 to 64 random bytes/);
  assert.throws(() => stopKey(Buffer.alloc(65, 1).toString('base64')), /32 to 64 random bytes/);
  assert.throws(() => stopKey('not base64!'), /must be base64/);
  assert.throws(() => stopKey(42), /must be base64/);
});

test('SMTP_HOST and SMTP_PORT: only a made-up test host, never in production', () => {
  assert.deepEqual({ ...smtpConfig({}) }, { host: SMTP_HOST, port: SMTP_PORT, requireTLS: true });
  assert.deepEqual({ ...smtpConfig({ SMTP_HOST: 'smtp.example.test', SMTP_PORT: '2525' }) }, { host: 'smtp.example.test', port: 2525, requireTLS: false });
  assert.deepEqual({ ...smtpConfig({ SMTP_HOST: '127.0.0.1', SMTP_PORT: '2525' }) }.host, '127.0.0.1');
  for (const host of ['smtp.brevo.com', 'evil.example.com', 'smtp-relay.brevo.com', '']) {
    assert.throws(() => smtpConfig({ SMTP_HOST: host, SMTP_PORT: '587' }), /SMTP_HOST may only name a test host/, host);
  }
  assert.throws(() => smtpConfig({ SMTP_HOST: 'smtp.example.test', SMTP_PORT: 'x' }), /SMTP_PORT must be a port number/);
  assert.throws(() => loadSettings({ ...GOOD, SMTP_HOST: 'smtp.evil.example' }), /SMTP_HOST/);
});

test('loadSecret returns frozen values', () => {
  const secret = loadSecret(JSON.stringify(SECRET));
  assert.ok(Object.isFrozen(secret));
  assert.equal(secret.database.user, 'ppi_blast');
});
