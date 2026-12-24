// The checks shared by the page and the server (web/link.js) and the
// server's code helpers (server/links.js). Made-up links only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { pathCode, randomCode, RANDOM_LENGTH } from '../../server/links.js';
import { CODE, checkCode, checkLink, MAX_LINK, RESERVED, search } from '../../web/link.js';

const OWN = 's.ppiirlandia.com';

test('accepts http and https links and writes them as the browser does', () => {
  assert.deepEqual(checkLink('  https://Example.TEST/a b  ', OWN), { ok: true, link: 'https://example.test/a%20b', domain: 'example.test' });
  assert.equal(checkLink('http://example.test', OWN).link, 'http://example.test/');
  assert.equal(checkLink('https://bücher.example.test/', OWN).domain, 'xn--bcher-kva.example.test');
});

test('refuses other schemes, credentials, empty and too long links', () => {
  for (const [input, error] of [
    ['', 'empty'], ['   ', 'empty'], [undefined, 'empty'], [42, 'empty'],
    ['javascript:alert(1)', 'scheme'], ['data:text/html,x', 'scheme'], ['ftp://example.test', 'scheme'],
    ['example.test', 'scheme'], ['//example.test', 'scheme'], ['https://', 'scheme'], ['http://[::1', 'scheme'],
    ['https://user:pass@example.test/', 'credentials'], ['https://user@example.test/', 'credentials'],
    [`https://example.test/${'a'.repeat(MAX_LINK)}`, 'tooLong'],
    // 497 characters typed, more than 500 once spaces become %20
    [`https://example.test/${' x'.repeat(238)}`, 'tooLong'],
  ]) {
    assert.deepEqual(checkLink(input, OWN), { ok: false, error }, String(input).slice(0, 40));
  }
});

test('refuses links to the short-link site itself', () => {
  for (const input of ['https://s.ppiirlandia.com/abc', 'http://S.PPIIRLANDIA.COM', 'https://s.ppiirlandia.com./x']) {
    assert.deepEqual(checkLink(input, OWN), { ok: false, error: 'ownDomain' }, input);
  }
  assert.equal(checkLink('https://ppiirlandia.com/', OWN).ok, true);
  assert.equal(checkLink('https://platform.ppiirlandia.com/', OWN).ok, true);
});

test('custom codes: 3-30 of a-z 0-9 -, no dash at either end, lower case only, not reserved', () => {
  for (const code of ['abc', 'a-b', 'ppi-2027', 'x'.repeat(30), '123']) assert.deepEqual(checkCode(code), { ok: true, code });
  for (const code of ['ab', 'x'.repeat(31), '-abc', 'abc-', 'ABC', 'a_b', 'a b', 'a.b', 'ab/c', 'é-ab', '', null, 7]) {
    assert.deepEqual(checkCode(code), { ok: false, error: 'codeFormat' }, String(code));
  }
  for (const code of ['admin', 'login', 'api', 'callback', 'sso', 'ppi', 'privacy', 'akun']) {
    assert.deepEqual(checkCode(code), { ok: false, error: 'reserved' }, code);
  }
  // Every reserved word is shaped like a code, so the list really blocks it.
  for (const word of RESERVED) assert.ok(CODE.test(word), word);
});

test('the code rule is the database rule', async () => {
  const { readFileSync } = await import('node:fs');
  const sql = readFileSync(new URL('../../../sso/sql/shortlink.sql', import.meta.url), 'utf8');
  assert.ok(sql.includes(`code ~ '${CODE.source}'`), 'shortlink.sql uses another code pattern');
});

test('random codes: 6 characters of a-z and 0-9', () => {
  for (let i = 0; i < 200; i += 1) assert.match(randomCode(), /^[a-z0-9]{6}$/);
  assert.equal(RANDOM_LENGTH, 6);
  assert.equal(randomCode(() => 0), 'aaaaaa');
  assert.equal(randomCode((n) => n - 1), '999999');
});

test('a short-link path gives its code in lower case, or nothing', () => {
  assert.equal(pathCode('/abc123'), 'abc123');
  assert.equal(pathCode('/PPI-Event'), 'ppi-event');
  for (const path of ['/', '/ab', '/admin', '/api', '/callback', '/a/b', '/app.js', '/-abc', `/${'x'.repeat(31)}`]) {
    assert.equal(pathCode(path), null, path);
  }
});

test('"Link saya" search finds code or target, any case', () => {
  const list = [{ code: 'rapat', target: 'https://example.test/Agenda' }, { code: 'x1y2z3', target: 'https://docs.example.test/form' }];
  assert.equal(search(list, '').length, 2);
  assert.deepEqual(search(list, ' RAPAT ').map((l) => l.code), ['rapat']);
  assert.deepEqual(search(list, 'agenda').map((l) => l.code), ['rapat']);
  assert.deepEqual(search(list, 'docs').map((l) => l.code), ['x1y2z3']);
  assert.deepEqual(search(list, 'nothing'), []);
});
