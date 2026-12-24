// Link and name checks (input validation): only http(s) links, at most 500
// characters, no user name or password; names are plain text up to 60
// characters. Made-up links only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { ERRORS } from '../../web/labels.js';
import { checkLink, cleanName, fileName, MAX_LINK, MAX_NAME } from '../../web/link.js';

test('http and https links are accepted, with their domain', () => {
  assert.deepEqual(checkLink('  https://example.com/acara?x=1  '), { ok: true, link: 'https://example.com/acara?x=1', domain: 'example.com' });
  assert.deepEqual(checkLink('HTTP://Example.COM'), { ok: true, link: 'http://example.com/', domain: 'example.com' });
  assert.equal(checkLink('https://contoh.example/ü').ok, true);
});

test('an empty link asks for one', () => {
  for (const value of ['', '   ', null, undefined]) assert.deepEqual(checkLink(value), { ok: false, error: ERRORS.empty });
});

test('other schemes are refused (javascript:, data:, and the rest)', () => {
  for (const value of [
    'javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'data:text/html,<b>x</b>',
    'vbscript:x', 'file:///etc/passwd', 'ftp://example.com/', 'mailto:someone@example.com',
    'blob:https://example.com/x', 'example.com', '//example.com', 'https:example.com', 'https://',
  ]) {
    assert.deepEqual(checkLink(value), { ok: false, error: ERRORS.scheme }, value);
  }
});

test('links with a user name or password are refused', () => {
  assert.deepEqual(checkLink('https://user:pass@example.com/'), { ok: false, error: ERRORS.credentials });
  assert.deepEqual(checkLink('https://user@example.com/'), { ok: false, error: ERRORS.credentials });
});

test('links over 500 characters get the clear "too long" message', () => {
  const base = 'https://example.com/';
  assert.equal(MAX_LINK, 500);
  assert.equal(checkLink(base + 'a'.repeat(MAX_LINK - base.length)).ok, true);
  assert.deepEqual(checkLink(base + 'a'.repeat(MAX_LINK - base.length + 1)), { ok: false, error: ERRORS.tooLong });
  // Under 500 as typed, over 500 once spaces are encoded.
  assert.deepEqual(checkLink(`${base}${' x'.repeat(200)}`), { ok: false, error: ERRORS.tooLong });
});

test('names: plain text, at most 60 characters, empty means the domain', () => {
  assert.equal(MAX_NAME, 60);
  assert.equal(cleanName('  Acara   PPI  ', 'example.com'), 'Acara PPI');
  assert.equal(cleanName('', 'example.com'), 'example.com');
  assert.equal(cleanName('   ', 'example.com'), 'example.com');
  assert.equal(cleanName(null, 'example.com'), 'example.com');
  assert.equal(cleanName('a\u0000b\u202ec\u2028d', 'example.com'), 'abcd');
  assert.equal(Array.from(cleanName('🎉'.repeat(70), 'example.com')).length, 60);
  // Text stays text: no HTML is interpreted anywhere (textContent, escaped SVG).
  assert.equal(cleanName('<b>Acara</b>', 'example.com'), '<b>Acara</b>');
});

test('file names come from the name, safe on every system', () => {
  assert.equal(fileName('Acara PPI Irlandia 2026', 'png'), 'acara-ppi-irlandia-2026.png');
  assert.equal(fileName('Pendaftaran Lomba – Café', 'svg'), 'pendaftaran-lomba-cafe.svg');
  assert.equal(fileName('../../etc/passwd', 'png'), 'etc-passwd.png');
  assert.equal(fileName('🎉🎉', 'png'), 'kode-qr.png');
  assert.equal(fileName('example.com', 'svg'), 'example-com.svg');
  assert.ok(fileName('a'.repeat(100), 'png').length <= 64);
});
