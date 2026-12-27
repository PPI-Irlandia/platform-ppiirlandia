// web/diff.js shows the writer every word a board member changed in a typo
// fix: crossed out and underlined, in reading order, with long unchanged
// text shortened. Made-up text only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { fixChanges, trimSame, wordDiff } from '../../web/diff.js';

const ID = 'c'.repeat(32);
const t = (text, marks) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const p = (...content) => ({ type: 'paragraph', attrs: { align: null }, content });
const join = (parts, ops) => parts.filter((part) => ops.includes(part.op)).map((part) => part.text).join('');

test('wordDiff: words in, words out, the rest the same', () => {
  const parts = wordDiff('Saya kuliah di Dubln sejak 2024.', 'Saya kuliah di Dublin sejak 2024.');
  assert.deepEqual(parts, [
    { op: 'same', text: 'Saya kuliah di ' },
    { op: 'del', text: 'Dubln' },
    { op: 'add', text: 'Dublin' },
    { op: 'same', text: ' sejak 2024.' },
  ]);
  assert.deepEqual(wordDiff('sama', 'sama'), [{ op: 'same', text: 'sama' }]);
  assert.deepEqual(wordDiff('', 'baru'), [{ op: 'add', text: 'baru' }]);
  assert.deepEqual(wordDiff('lama', ''), [{ op: 'del', text: 'lama' }]);
});

test('wordDiff: the parts give back both texts exactly', () => {
  const before = 'Kami  bertemu di\tkampus pada hari Sabtu dan Minggu.';
  const after = 'Kami bertemu di kampus pada hari Sabtu, lalu Minggu!';
  const parts = wordDiff(before, after);
  assert.equal(join(parts, ['same', 'del']), before);
  assert.equal(join(parts, ['same', 'add']), after);
  // Very long texts: the changed middle as one replacement, still exact.
  const long = Array.from({ length: 600 }, (_, i) => `kata${i}`).join(' ');
  const changed = long.replace('kata10 ', 'kataX ').replace('kata590', 'kataY');
  const big = wordDiff(long, changed);
  assert.equal(join(big, ['same', 'del']), long);
  assert.equal(join(big, ['same', 'add']), changed);
});

test('fixChanges: which field changed, in reading order; null when the shape differs', () => {
  const content = { type: 'doc', content: [p(t('Paragraf pertma.')), { type: 'figure', attrs: { id: ID, alt: 'Foto sungai', caption: 'Sungai Lifey' } }] };
  const before = { title: 'Judl', summary: 'Ringkasan yang cukup panjang.', content };
  const after = structuredClone(before);
  after.title = 'Judul';
  after.content.content[0].content[0].text = 'Paragraf pertama.';
  after.content.content[1].attrs.caption = 'Sungai Liffey';
  const changes = fixChanges(before, after);
  assert.deepEqual(changes.map((c) => c.field), ['title', 'content', 'content']);
  assert.deepEqual(changes[0].parts, [{ op: 'del', text: 'Judl' }, { op: 'add', text: 'Judul' }]);
  assert.deepEqual(fixChanges(before, structuredClone(before)), []);
  const bold = structuredClone(before);
  bold.content.content[0].content[0].marks = [{ type: 'bold' }];
  assert.equal(fixChanges(before, bold), null);
});

test('trimSame: long unchanged text keeps a few words around the change', () => {
  const words = (from, n) => Array.from({ length: n }, (_, i) => `k${from + i}`).join(' ');
  const parts = [
    { op: 'same', text: `${words(0, 30)} ` },
    { op: 'del', text: 'slah' },
    { op: 'add', text: 'salah' },
    { op: 'same', text: ` ${words(100, 30)} ` },
    { op: 'del', text: 'x' },
    { op: 'same', text: ` ${words(200, 30)}` },
  ];
  const out = trimSame(parts, 2);
  assert.equal(out[0].text, '…k29 ');
  assert.deepEqual(out.slice(1, 3), parts.slice(1, 3), 'changes untouched');
  assert.equal(out[3].text, ' k100 … k129 ');
  assert.equal(out[5].text, ' k200…');
  assert.deepEqual(trimSame([{ op: 'same', text: 'pendek saja' }]), [{ op: 'same', text: 'pendek saja' }]);
});
