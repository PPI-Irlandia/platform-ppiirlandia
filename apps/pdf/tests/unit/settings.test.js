// Settings checks: the server refuses to start with an unsafe value, and
// starts with sign-in off while PDF_APP_ID is not set yet.
import assert from 'node:assert/strict';
import test from 'node:test';

import { loadSettings } from '../../server/settings.js';

const GOOD = Object.freeze({
  PDF_APP_ID: 'pdfapp000001',
  LOGTO_ENDPOINT: 'https://sso.ppiirlandia.com',
  APPS_RESOURCE: 'https://platform.ppiirlandia.com/apps',
  PUBLIC_URL: 'https://pdf.ppiirlandia.com',
  PLATFORM_URL: 'https://platform.ppiirlandia.com',
});

test('good settings load', () => {
  const s = loadSettings(GOOD);
  assert.equal(s.appId, 'pdfapp000001');
  assert.equal(s.issuer, 'https://sso.ppiirlandia.com/oidc');
  assert.equal(s.jwksUrl, 'https://sso.ppiirlandia.com/oidc/jwks');
  assert.equal(s.resource, 'https://platform.ppiirlandia.com/apps');
  assert.equal(s.port, 8080);
  assert.ok(Object.isFrozen(s));
});

test('no PDF_APP_ID yet (the first deploy): starts, with sign-in off', () => {
  const { PDF_APP_ID, ...rest } = GOOD;
  assert.equal(loadSettings(rest).appId, null);
  assert.equal(loadSettings({ ...GOOD, PDF_APP_ID: '' }).appId, null);
});

test('an invalid PDF_APP_ID refuses to start and points to the setup guide', () => {
  for (const bad of ['SHORT', 'short1', 'has space here', 'UPPERCASE0001', 'a'.repeat(65), ' pdfapp000001', 'pdfapp00000-1']) {
    assert.throws(() => loadSettings({ ...GOOD, PDF_APP_ID: bad }), /PDF_APP_ID .*docs\/setup\.md/, bad);
  }
  try {
    loadSettings({ ...GOOD, PDF_APP_ID: 'Value-Not-Shown' });
  } catch (error) {
    assert.ok(!error.message.includes('Value-Not-Shown'), 'the message names the setting, never its value');
  }
});

test('unsafe addresses are refused', () => {
  const cases = [
    ['LOGTO_ENDPOINT', 'http://sso.ppiirlandia.com'],
    ['LOGTO_ENDPOINT', 'https://sso.ppiirlandia.com/oidc'],
    ['LOGTO_ENDPOINT', undefined],
    ['APPS_RESOURCE', 'http://platform.ppiirlandia.com/apps'],
    ['APPS_RESOURCE', 'https://platform.ppiirlandia.com/apps?x=1'],
    ['APPS_RESOURCE', undefined],
    ['PUBLIC_URL', 'https://user:pw@pdf.ppiirlandia.com'],
    ['PUBLIC_URL', 'http://pdf.ppiirlandia.com'],
    ['PLATFORM_URL', 'not a url'],
    ['PORT', '0'],
    ['PORT', 'eighty'],
    ['PORT', '70000'],
  ];
  for (const [name, value] of cases) {
    assert.throws(() => loadSettings({ ...GOOD, [name]: value }), new RegExp(name), `${name}=${value}`);
  }
});

test('http:// only for made-up test hosts', () => {
  const s = loadSettings({ ...GOOD, LOGTO_ENDPOINT: 'http://sso.example.test', PUBLIC_URL: 'http://localhost:8080' });
  assert.equal(s.logtoEndpoint, 'http://sso.example.test');
  assert.throws(() => loadSettings({ ...GOOD, LOGTO_ENDPOINT: 'http://sso.example.com' }), /LOGTO_ENDPOINT must use https/);
});
