// Settings checks (input validation, SEC-03). Made-up values only.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadSettings } from '../../server/settings.js';

const good = {
  LOGTO_ENDPOINT: 'https://sso.example.com',
  LOGTO_APP_ID: 'fakeappid0123456789ab',
  ACCOUNT_APP_ID: 'fakeakunid0123456789',
  APPS_RESOURCE: 'https://platform.example.com/apps',
  PUBLIC_URL: 'https://platform.example.com',
};

test('valid settings load, with derived issuer and key set URL', () => {
  const s = loadSettings(good);
  assert.equal(s.port, 8080);
  assert.equal(s.issuer, 'https://sso.example.com/oidc');
  assert.equal(s.jwksUrl, 'https://sso.example.com/oidc/jwks');
  assert.equal(s.resource, 'https://platform.example.com/apps');
  assert.ok(Object.isFrozen(s));
});

test('a trailing slash on origins is accepted and removed', () => {
  const s = loadSettings({ ...good, LOGTO_ENDPOINT: 'https://sso.example.com/', PUBLIC_URL: 'https://platform.example.com/' });
  assert.equal(s.logtoEndpoint, 'https://sso.example.com');
  assert.equal(s.publicUrl, 'https://platform.example.com');
});

test('http is refused for real hosts and allowed for made-up test hosts', () => {
  assert.throws(() => loadSettings({ ...good, LOGTO_ENDPOINT: 'http://sso.example.com' }), /https/);
  assert.throws(() => loadSettings({ ...good, PUBLIC_URL: 'http://platform.example.com' }), /https/);
  assert.throws(() => loadSettings({ ...good, APPS_RESOURCE: 'http://platform.example.com/apps' }), /https/);
  assert.throws(() => loadSettings({ ...good, LOGTO_ENDPOINT: 'http://sso.test.example.com' }), /https/);
  const s = loadSettings({ ...good, LOGTO_ENDPOINT: 'http://sso.test:8080', PUBLIC_URL: 'http://localhost:3000' });
  assert.equal(s.issuer, 'http://sso.test:8080/oidc');
});

test('origins must not carry a path, query or user', () => {
  for (const value of ['https://sso.example.com/oidc', 'https://sso.example.com?x=1', 'https://user@sso.example.com', 'https://SSO.example.com', 'sso.example.com', 'javascript:alert(1)']) {
    assert.throws(() => loadSettings({ ...good, LOGTO_ENDPOINT: value }), Error, value);
  }
});

test('the resource must be a plain URL', () => {
  for (const value of ['', 'https://platform.example.com/apps?x=1', 'https://platform.example.com/apps#x', 'https://u:p@platform.example.com/apps', 'not a url']) {
    assert.throws(() => loadSettings({ ...good, APPS_RESOURCE: value }), Error, value);
  }
});

test('missing or malformed app ID and port are refused', () => {
  for (const value of [undefined, '', 'short', 'UPPERCASEappid1234', 'has space 123456', 'a'.repeat(65)]) {
    assert.throws(() => loadSettings({ ...good, LOGTO_APP_ID: value }), /LOGTO_APP_ID/);
  }
  for (const value of [undefined, '', 'short', 'UPPERCASEappid1234', 'a'.repeat(65)]) {
    assert.throws(() => loadSettings({ ...good, ACCOUNT_APP_ID: value }), /ACCOUNT_APP_ID/);
  }
  for (const value of ['0', '70000', 'abc', '80.5']) {
    assert.throws(() => loadSettings({ ...good, PORT: value }), /PORT/);
  }
  for (const name of Object.keys(good)) {
    const env = { ...good };
    delete env[name];
    assert.throws(() => loadSettings(env), Error, name);
  }
});

test('the account pages need their own Logto app', () => {
  assert.equal(loadSettings(good).accountAppId, 'fakeakunid0123456789');
  assert.throws(() => loadSettings({ ...good, ACCOUNT_APP_ID: good.LOGTO_APP_ID }), /different/);
});
