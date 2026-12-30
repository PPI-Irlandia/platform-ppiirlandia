// web/nama.js: {nama} filled in with a person's name, in the body only.
// Made-up names only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { checkBlocks } from '../../web/blocks.js';
import { fillName, leftoverTags } from '../../web/nama.js';
import { renderEmail } from '../../server/email.js';

const p = (...content) => ({ type: 'p', content });
const words = (blocks) => blocks.map((b) => (b.items ?? [b.content]).map((runs) => runs.map((r) => r.text).join('')).join('|'));

test('{nama} becomes the name, every time and in every kind of block', () => {
  const blocks = [p({ text: 'Halo {nama}, {nama}!' }), { type: 'h', content: [{ text: '{nama}' }] }, { type: 'ul', items: [[{ text: 'a {nama}' }], [{ text: 'b' }]] }];
  assert.deepEqual(words(fillName(blocks, 'Budi')), ['Halo Budi, Budi!', 'Budi', 'a Budi|b']);
  assert.deepEqual(words(blocks), ['Halo {nama}, {nama}!', '{nama}', 'a {nama}|b'], 'the content itself stays');
});

test('without a name: Sahabat PPI', () => {
  for (const name of [null, undefined, '']) assert.deepEqual(words(fillName([p({ text: 'Halo {nama}' })], name)), ['Halo Sahabat PPI']);
});

test('half of {nama} in bold: one name, the bold of its first part', () => {
  const [block] = fillName([p({ text: 'Halo {na', b: true }, { text: 'ma} dan' }, { text: ' {', i: true }, { text: 'nama' }, { text: '}.' })], 'Budi');
  assert.deepEqual(block.content, [{ text: 'Halo Budi', b: true }, { text: ' dan' }, { text: ' Budi', i: true }, { text: '.' }]);
});

test('a name that says {nama} is not filled in again', () => {
  assert.deepEqual(words(fillName([p({ text: '{nama} {nama}' })], 'x{nama}y')), ['x{nama}y x{nama}y']);
});

test('links stay as written: their words, their address, and a tag around them', () => {
  const link = { text: 'daftar {nama}', href: 'https://a.test/{nama}' };
  const [block] = fillName([p({ text: '{nama} ' }, link, { text: ' {na' }, { text: 'x', href: 'https://b.test/' }, { text: 'ma}' })], 'Budi');
  assert.deepEqual(block.content, [{ text: 'Budi ' }, link, { text: ' {na' }, { text: 'x', href: 'https://b.test/' }, { text: 'ma}' }]);
});

test('content without {nama} is the same email as before', () => {
  const blocks = checkBlocks([p({ text: 'Halo semua, {Nama} dan {lain}.', b: true }, { text: ' Tautan', href: 'https://a.test/' })]);
  assert.deepEqual(fillName(blocks, 'Budi'), blocks);
});

test('a name with HTML stays text in the email, HTML and plain', () => {
  const blocks = fillName([p({ text: 'Halo {nama}' })], '<img src=x onerror=alert(1)> & "Budi"');
  const { html, text } = renderEmail({ subject: 'Contoh', template: 'plain', blocks, publicUrl: 'http://blast.example.test' });
  assert.ok(!html.includes('<img src=x'));
  assert.match(html, /Halo &lt;img src=x onerror=alert\(1\)&gt; &amp; &quot;Budi&quot;/);
  assert.ok(text.includes('Halo <img src=x onerror=alert(1)> & "Budi"'));
});

test('the warning: other {...}, and any {...} in the subject or a link', () => {
  assert.deepEqual(leftoverTags('Undangan', [p({ text: 'Halo {nama}' })]), { subject: [], links: [], unknown: [] });
  assert.deepEqual(leftoverTags('Halo {nama}', [
    p({ text: 'Halo {Nama}, {na' }, { text: 'me}, {Nama}', b: true }),
    p({ text: 'klik {nama}', href: 'https://a.test/%7Bnama%7D/%7bid%7d' }),
  ]), { subject: ['{nama}'], links: ['{nama}', '{id}'], unknown: ['{Nama}', '{name}'] });
});
