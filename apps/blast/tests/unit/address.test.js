// web/address.js: which addresses are accepted, and how a pasted list or a
// CSV file is read (in the browser; the server checks again). Made-up
// addresses on the reserved .test domain only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { detectDelimiter, MAX_RECIPIENTS, normalizeAddress, parseRecipients, splitCsvLine } from '../../web/address.js';

test('addresses: lower case, plain local part, a real domain', () => {
  assert.equal(normalizeAddress('  Budi.Contoh@Example.TEST '), 'budi.contoh@example.test');
  assert.equal(normalizeAddress("o'neill+ppi@mail.example.test"), "o'neill+ppi@mail.example.test");
  for (const bad of [
    '', 'a', 'no-at.example.test', 'two@@example.test', 'a@b@example.test', '@example.test', 'a@', 'a@localhost',
    'a@example.123', 'a..b@example.test', '.a@example.test', 'a.@example.test', '"quoted"@example.test', 'a@[127.0.0.1]',
    'a@-bad.example.test', 'a@bad-.example.test', 'ä@example.test', 'a b@example.test', `${'x'.repeat(65)}@example.test`,
    `a@${'x'.repeat(250)}.test`, null, 42, ['a@example.test'],
  ]) {
    assert.equal(normalizeAddress(bad), null, String(bad));
  }
});

test('a pasted list: commas, semicolons, spaces, "Name <address>", duplicates and mistakes', () => {
  const text = 'satu@example.test, dua@example.test;tiga@example.test\n\nSATU@example.test\nBudi Contoh <empat@example.test>\nmailto:lima@example.test\nbukan-alamat\n"enam@example.test"';
  const result = parseRecipients(text);
  assert.deepEqual(result.valid, ['satu@example.test', 'dua@example.test', 'tiga@example.test', 'empat@example.test', 'lima@example.test', 'enam@example.test']);
  assert.equal(result.duplicates, 1);
  assert.deepEqual(result.invalid, [{ line: 6, text: 'bukan-alamat' }]);
  assert.equal(result.tooMany, false);
  assert.deepEqual(parseRecipients(''), { valid: [], invalid: [], duplicates: 0, tooMany: false });
});

test('a CSV file: the email column by its header, any delimiter, quotes', () => {
  const csv = '\uFEFFNama;Surel;Kota\r\n"Contoh, Budi";budi@example.test;Dublin\r\nSiti;"siti@example.test";Cork\r\n;;\r\nAni;salah;Galway\r\n';
  const result = parseRecipients(csv, { csv: true });
  assert.deepEqual(result.valid, ['budi@example.test', 'siti@example.test']);
  assert.deepEqual(result.invalid, [{ line: 5, text: 'salah' }]);
  // No header: the column with the most "@".
  assert.deepEqual(parseRecipients('Budi,budi@example.test\nSiti,siti@example.test', { csv: true }).valid, ['budi@example.test', 'siti@example.test']);
  // A first row without "@" in that column is a header.
  assert.deepEqual(parseRecipients('Nama,Kontak\nBudi,budi@example.test', { csv: true }).valid, ['budi@example.test']);
  assert.deepEqual(parseRecipients('\n\n', { csv: true }).valid, []);
});

test('CSV helpers', () => {
  assert.deepEqual(splitCsvLine('a,"b,c","d ""e""",', ','), ['a', 'b,c', 'd "e"', '']);
  assert.equal(detectDelimiter('a;b;c'), ';');
  assert.equal(detectDelimiter('a\tb\tc'), '\t');
  assert.equal(detectDelimiter('a,b'), ',');
});

test(`at most ${MAX_RECIPIENTS} addresses; the rest is flagged, not kept`, () => {
  const lines = Array.from({ length: MAX_RECIPIENTS + 5 }, (_, i) => `orang${i}@example.test`).join('\n');
  const result = parseRecipients(lines);
  assert.equal(result.valid.length, MAX_RECIPIENTS);
  assert.equal(result.tooMany, true);
  assert.equal(MAX_RECIPIENTS, 2000);
});

test('a long mistake is cut in the list of mistakes', () => {
  assert.equal(parseRecipients('x'.repeat(500)).invalid[0].text.length, 120);
});
