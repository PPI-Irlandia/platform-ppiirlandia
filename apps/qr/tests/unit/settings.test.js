// Settings checks: the server refuses to start with a missing or unsafe value.
import assert from 'node:assert/strict';
import test from 'node:test';

import { loadSettings } from '../../server/settings.js';

const GOOD = Object.freeze({
  QR_APP_ID: 'qrapp0000001',
  LOGTO_ENDPOINT: 'https://sso.ppiirlandia.com',
  APPS_RESOURCE: 'https://platform.ppiirlandia.com/apps',
  PUBLIC_URL: 'https://qr.ppiirlandia.com',
  PLATFORM_URL: 'https://platform.ppiirlandia.com',
});

test('good settings load', () => {
  const s = loadSettings(GOOD);
  assert.equal(s.appId, 'qrapp0000001');
  assert.equal(s.issuer, 'https://sso.ppiirlandia.com/oidc');
  assert.equal(s.jwksUrl, 'https://sso.ppiirlandia.com/oidc/jwks');
  assert.equal(s.resource, 'https://platform.ppiirlandia.com/apps');
  assert.equal(s.port, 8080);
  assert.ok(Object.isFrozen(s));
});

test('a missing QR_APP_ID points to the setup guide', () => {
  const { QR_APP_ID, ...rest } = GOOD;
  assert.throws(() => loadSettings(rest), /QR_APP_ID .*docs\/setup\.md/);
  for (const bad of ['', 'SHORT', 'has space here', 'UPPERCASE0001', 'a'.repeat(65)]) {
    assert.throws(() => loadSettings({ ...GOOD, QR_APP_ID: bad }), /QR_APP_ID/, bad);
  }
});

test('unsafe addresses are refused', () => {
  const cases = [
    ['LOGTO_ENDPOINT', 'http://sso.ppiirlandia.com'],
    ['LOGTO_ENDPOINT', 'https://sso.ppiirlandia.com/oidc'],
    ['LOGTO_ENDPOINT', undefined],
    ['APPS_RESOURCE', 'http://platform.ppiirlandia.com/apps'],
    ['APPS_RESOURCE', 'https://platform.ppiirlandia.com/apps?x=1'],
    ['PUBLIC_URL', 'https://user:pw@qr.ppiirlandia.com'],
    ['PLATFORM_URL', 'not a url'],
    ['PORT', '0'],
    ['PORT', 'eighty'],
  ];
  for (const [name, value] of cases) {
    assert.throws(() => loadSettings({ ...GOOD, [name]: value }), new RegExp(name), `${name}=${value}`);
  }
});

test('http:// only for made-up test hosts', () => {
  const s = loadSettings({ ...GOOD, LOGTO_ENDPOINT: 'http://sso.example.test', PUBLIC_URL: 'http://localhost:8080' });
  assert.equal(s.logtoEndpoint, 'http://sso.example.test');
});
