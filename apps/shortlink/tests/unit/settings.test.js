// Settings checks: the server refuses to start with a missing or unsafe
// value, and errors never carry a value (the database password included).
// Made-up values only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { databaseConfig, loadSecret, loadSettings } from '../../server/settings.js';

const DB = 'postgresql://ppi_shortlink:made-up-pass%2Fword@ep-fake-123.eu-west-2.aws.neon.example/logto?sslmode=require&channel_binding=require';
const ENV = Object.freeze({
  SHORTLINK_APP_ID: 'shortlinkapp01',
  LOGTO_ENDPOINT: 'https://sso.ppiirlandia.com',
  APPS_RESOURCE: 'https://platform.ppiirlandia.com/apps',
  PUBLIC_URL: 'https://s.ppiirlandia.com',
  PLATFORM_URL: 'https://platform.ppiirlandia.com',
  SHORTLINK_CONFIG: JSON.stringify({ dbUrl: DB }),
});

test('good settings', () => {
  const s = loadSettings(ENV);
  assert.equal(s.appId, 'shortlinkapp01');
  assert.equal(s.issuer, 'https://sso.ppiirlandia.com/oidc');
  assert.equal(s.publicHost, 's.ppiirlandia.com');
  assert.equal(s.port, 8080);
  assert.deepEqual(s.database, {
    host: 'ep-fake-123.eu-west-2.aws.neon.example',
    port: 5432,
    user: 'ppi_shortlink',
    password: 'made-up-pass/word',
    database: 'logto',
    ssl: { rejectUnauthorized: true, servername: 'ep-fake-123.eu-west-2.aws.neon.example' },
  });
  assert.ok(Object.isFrozen(s));
});

test('no SHORTLINK_APP_ID yet: starts without sign-in; a bad one refuses', () => {
  assert.equal(loadSettings({ ...ENV, SHORTLINK_APP_ID: undefined }).appId, null);
  assert.equal(loadSettings({ ...ENV, SHORTLINK_APP_ID: '' }).appId, null);
  for (const appId of ['short', 'UPPERCASE123', 'has space 123', 'a'.repeat(65)]) {
    assert.throws(() => loadSettings({ ...ENV, SHORTLINK_APP_ID: appId }), /SHORTLINK_APP_ID/, appId);
  }
});

test('unsafe URLs refuse to start', () => {
  for (const [name, value] of [
    ['LOGTO_ENDPOINT', 'http://sso.ppiirlandia.com'],
    ['LOGTO_ENDPOINT', 'https://sso.ppiirlandia.com/oidc'],
    ['PUBLIC_URL', undefined],
    ['PUBLIC_URL', 'https://user@s.ppiirlandia.com'],
    ['APPS_RESOURCE', 'https://platform.ppiirlandia.com/apps?x=1'],
    ['PLATFORM_URL', 'ftp://platform.ppiirlandia.com'],
  ]) {
    assert.throws(() => loadSettings({ ...ENV, [name]: value }), new RegExp(name), `${name}=${value}`);
  }
  assert.equal(loadSettings({ ...ENV, PUBLIC_URL: 'http://localhost:8080' }).publicHost, 'localhost');
});

test('the secret: JSON with dbUrl only, the role ppi_shortlink only', () => {
  for (const text of [undefined, '', 'not json', '[]', 'null', '{}', '{"dbUrl":""}', JSON.stringify({ dbUrl: DB, extra: 1 })]) {
    assert.throws(() => loadSecret(text), /SHORTLINK_CONFIG/, String(text));
  }
  for (const url of [
    'postgresql://ppi_it_panel:pw@db.example/logto',
    'postgresql://logto:pw@db.example/logto',
    'postgresql://ppi_shortlink@db.example/logto',
    'postgresql://ppi_shortlink:pw@db.example/',
    'mysql://ppi_shortlink:pw@db.example/logto',
    'postgresql://ppi_shortlink:pw@db.example/logto?options=-c%20role%3Dlogto',
  ]) {
    assert.throws(() => databaseConfig(url), /SHORTLINK_CONFIG\.dbUrl/, url);
  }
});

test('TLS can be off only for a database on this computer', () => {
  assert.equal(databaseConfig('postgresql://ppi_shortlink:pw@localhost:5433/logto?sslmode=disable').ssl, false);
  assert.equal(databaseConfig('postgresql://ppi_shortlink:pw@db.test/logto?sslmode=disable').ssl, false);
  assert.deepEqual(databaseConfig('postgresql://ppi_shortlink:pw@db.example/logto?sslmode=disable').ssl, { rejectUnauthorized: true, servername: 'db.example' });
});

test('error messages never contain the password or the URL', () => {
  const secret = 'made-up-very-secret-pw';
  for (const env of [
    { ...ENV, SHORTLINK_CONFIG: JSON.stringify({ dbUrl: `postgresql://logto:${secret}@db.example/logto` }) },
    { ...ENV, SHORTLINK_CONFIG: JSON.stringify({ dbUrl: `postgresql://ppi_shortlink:${secret}@db.example/logto?foo=1` }) },
    { ...ENV, SHORTLINK_CONFIG: `{"dbUrl": "${secret}` },
  ]) {
    try {
      loadSettings(env);
      assert.fail('should refuse');
    } catch (error) {
      assert.ok(!error.message.includes(secret), error.message);
      assert.ok(!error.message.includes('db.example'), error.message);
    }
  }
});
