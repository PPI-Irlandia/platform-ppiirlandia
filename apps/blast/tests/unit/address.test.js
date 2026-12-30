// web/address.js: which addresses are accepted, and how a pasted list or a
// CSV file is read (in the browser; the server checks again). Made-up
// addresses on the reserved .test domain only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { cleanName, detectDelimiter, formatRecipient, isExampleAddress, MAX_NAME, MAX_RECIPIENTS, normalizeAddress, parseRecipients, SAMPLE_CSV, splitCsvLine } from '../../web/address.js';

/** The valid people of a list as "address" or "address|name". */
const valid = (text, options) => parseRecipients(text, options).valid.map(({ address, name }) => (name === null ? address : `${address}|${name}`));
const bad = (text, options) => parseRecipients(text, options).invalid;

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
  assert.deepEqual(valid(text), ['satu@example.test', 'dua@example.test', 'tiga@example.test', 'empat@example.test|Budi Contoh', 'lima@example.test', 'enam@example.test']);
  assert.equal(result.duplicates, 1);
  assert.deepEqual(result.invalid, [{ line: 6, text: 'bukan-alamat', reason: 'address' }]);
  assert.equal(result.tooMany, false);
  assert.deepEqual(parseRecipients(''), { valid: [], invalid: [], duplicates: 0, tooMany: false });
});

test('a CSV file: the email column by its header, any delimiter, quotes', () => {
  const csv = '\uFEFFNama;Surel;Kota\r\n"Contoh, Budi";budi@example.test;Dublin\r\nSiti;"siti@example.test";Cork\r\n;;\r\nAni;salah;Galway\r\n';
  const result = parseRecipients(csv, { csv: true });
  assert.deepEqual(valid(csv, { csv: true }), ['budi@example.test|Contoh, Budi', 'siti@example.test|Siti']);
  assert.deepEqual(result.invalid, [{ line: 5, text: 'salah', reason: 'address' }]);
  // No header: the column with the most "@", without names.
  assert.deepEqual(valid('Budi,budi@example.test\nSiti,siti@example.test', { csv: true }), ['budi@example.test', 'siti@example.test']);
  // A first row without "@" in that column is a header.
  assert.deepEqual(valid('Nama,Kontak\nBudi,budi@example.test', { csv: true }), ['budi@example.test|Budi']);
  // Only addresses, as before names existed.
  assert.deepEqual(valid('email\nbudi@example.test\nsiti@example.test', { csv: true }), ['budi@example.test', 'siti@example.test']);
  // "Name <address>" in the email column; the column nama comes first.
  assert.deepEqual(valid('email\n"Contoh, Budi <budi@example.test>"', { csv: true }), ['budi@example.test|Contoh, Budi']);
  assert.deepEqual(valid('nama,email\nBudi,Lain <budi@example.test>', { csv: true }), ['budi@example.test|Budi']);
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

test('the field Penerima: names and addresses, commas between people', () => {
  assert.deepEqual(valid('Budi Santoso <budi@contoh.test>, Siti Aminah <siti@contoh.test>'), ['budi@contoh.test|Budi Santoso', 'siti@contoh.test|Siti Aminah']);
  assert.deepEqual(valid('Budi <budi@contoh.test>, ani@contoh.test; Siti <siti@contoh.test>\neka@contoh.test dewi@contoh.test'),
    ['budi@contoh.test|Budi', 'ani@contoh.test', 'siti@contoh.test|Siti', 'eka@contoh.test', 'dewi@contoh.test']);
  assert.deepEqual(valid('<budi@contoh.test>, budi@contoh.test <budi2@contoh.test>'), ['budi@contoh.test', 'budi2@contoh.test'], 'no name, or the address as its name');
  assert.deepEqual(valid("Siti  Nur\tO'Brien <siti@contoh.test>"), ["siti@contoh.test|Siti Nur O'Brien"], 'single spaces');
});

test('commas and quotes in names: the name stands in quotes', () => {
  assert.deepEqual(valid('"Santoso, Budi" <budi@contoh.test>, "Siti \\"Ita\\" Aminah" <siti@contoh.test>'), ['budi@contoh.test|Santoso, Budi', 'siti@contoh.test|Siti "Ita" Aminah']);
  assert.deepEqual(valid('"Siti ""Ita"" Aminah" <siti@contoh.test>'), ['siti@contoh.test|Siti "Ita" Aminah']);
  // Without quotes the part before the comma is a mistake, said on the page.
  assert.deepEqual(valid('Santoso, Budi <budi@contoh.test>'), ['budi@contoh.test|Budi']);
  assert.deepEqual(bad('Santoso, Budi <budi@contoh.test>'), [{ line: 1, text: 'Santoso', reason: 'address' }]);
  // A quote or a "<" that never closes does not swallow the next line.
  assert.deepEqual(valid('"Budi <budi@contoh.test\nsiti@contoh.test'), ['siti@contoh.test']);
});

test('what the page writes is read back as the same people', () => {
  const people = ['Budi Santoso', 'Santoso, Budi', 'Siti "Ita" Aminah', '"', '\\', 'a\\"b', "O'Brien", "'Ita'", '<b>Tebal</b>', '<img src=x onerror=alert(1)>', 'A; B', '{nama}', 'Ünal 陈 🙂', null]
    .map((name, i) => ({ address: `orang${i}@contoh.test`, name }));
  for (const glue of [', ', '\n']) assert.deepEqual(parseRecipients(people.map(formatRecipient).join(glue)), { valid: people, invalid: [], duplicates: 0, tooMany: false });
  assert.equal(formatRecipient({ address: 'budi@contoh.test', name: 'Budi Santoso' }), 'Budi Santoso <budi@contoh.test>');
  assert.equal(formatRecipient({ address: 'budi@contoh.test', name: 'Santoso, Budi' }), '"Santoso, Budi" <budi@contoh.test>');
  assert.equal(formatRecipient({ address: 'budi@contoh.test', name: null }), 'budi@contoh.test');
});

test('duplicates: the first stays, and takes a later name if it has none', () => {
  const result = parseRecipients('budi@contoh.test, Siti <siti@contoh.test>, Budi <BUDI@contoh.test>, Lain <siti@contoh.test>');
  assert.deepEqual(result.valid, [{ address: 'budi@contoh.test', name: 'Budi' }, { address: 'siti@contoh.test', name: 'Siti' }]);
  assert.equal(result.duplicates, 2);
});

test('names: at most 128 characters, no hidden or control characters', () => {
  assert.equal(MAX_NAME, 128);
  assert.equal(cleanName('🙂'.repeat(128)), '🙂'.repeat(128), 'characters, not bytes');
  for (const name of ['x'.repeat(129), 'a\u0000b', 'a\u202eb', 'a\u200bb', 'a\ud800', 42, null, undefined]) assert.equal(cleanName(name), null, JSON.stringify(name));
  assert.equal(cleanName(' a\r\nb '), 'a b', 'a line break is a space');
  assert.equal(cleanName('budi@contoh.test'), '', 'an address is not a name');
  assert.deepEqual(bad(`${'x'.repeat(129)} <budi@contoh.test>`).map((r) => r.reason), ['name']);
  assert.deepEqual(bad('nama,email\na\u202eb,budi@contoh.test', { csv: true }).map((r) => [r.line, r.reason]), [[2, 'name']]);
});

test('example.com, example.org and example.net are refused; the sample CSV too', () => {
  for (const a of ['a@example.com', 'A@Example.ORG', 'a@example.net', 'a@mail.example.com']) {
    assert.deepEqual(bad(`Budi <${a}>`).map((r) => r.reason), ['example'], a);
    assert.equal(isExampleAddress(a.toLowerCase()), true);
  }
  for (const a of ['a@myexample.com', 'a@example.com.test', 'a@example.ie']) assert.equal(isExampleAddress(a), false, a);
  assert.match(SAMPLE_CSV, /^nama,email\r\n/);
  const sample = parseRecipients(SAMPLE_CSV, { csv: true });
  assert.deepEqual(sample.valid, []);
  assert.deepEqual(sample.invalid.map((r) => r.reason), ['example', 'example', 'example']);
  // The same file with real addresses works, also the name with a comma.
  assert.deepEqual(valid(SAMPLE_CSV.replaceAll('example.com', 'contoh.test'), { csv: true }), ['budi@contoh.test|Budi Santoso', 'siti@contoh.test|Siti Aminah', 'andi@contoh.test|Wijaya, Andi']);
});
