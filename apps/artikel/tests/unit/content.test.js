// The content allowlist (web/content.js, checked by the server) and the
// editor's schema (web/schema.js) agree: every document the editor can make
// passes the check, and the check refuses everything else, including HTML,
// styles, scripts, unsafe links and photos of no article. Typo fixes may
// change words only. Made-up text only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { getSchema } from '@tiptap/core';

import {
  checkDoc, checkHref, checkReason, checkSummary, checkTitle, ContentError, editDistance, emptyDoc, fixSize, LIMITS,
} from '../../web/content.js';
import { allowedHref, extensions } from '../../web/schema.js';

const schema = getSchema(extensions());
const ID = 'c'.repeat(32);
const ID2 = 'd'.repeat(32);
const t = (text, marks) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const p = (...content) => ({ type: 'paragraph', attrs: { align: null }, ...(content.length ? { content } : {}) });
const docOf = (...content) => ({ type: 'doc', content });

const reason = (doc) => {
  try {
    checkDoc(doc);
    return 'ok';
  } catch (error) {
    assert.ok(error instanceof ContentError, error.message);
    return error.reason;
  }
};

/** What the editor stores for `doc`: parsed by the schema and written back,
 * as the page sends it (JSON). */
const viaEditor = (doc) => {
  const node = schema.nodeFromJSON(doc);
  node.check();
  return JSON.parse(JSON.stringify(node.toJSON()));
};

const RICH = docOf(
  { type: 'heading', attrs: { align: 'center', level: 2 }, content: [t('Judul bagian')] },
  { type: 'heading', attrs: { align: null, level: 3 }, content: [t('Subjudul')] },
  p(t('Teks '), t('tebal', [{ type: 'bold' }]), t(' miring', [{ type: 'italic' }, { type: 'underline' }]), { type: 'hardBreak' },
    t('tautan', [{ type: 'link', attrs: { href: 'https://ppi.example.test/a?b=1' } }])),
  { type: 'paragraph', attrs: { align: 'right' }, content: [t('kanan')] },
  { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('satu')), { type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [p(t('dalam'))] }] }] }] },
  { type: 'blockquote', content: [p(t('kutipan'))] },
  { type: 'table', content: [
    { type: 'tableRow', content: [{ type: 'tableHeader', attrs: { colspan: 1, rowspan: 1, colwidth: null }, content: [p(t('Kota'))] }, { type: 'tableHeader', attrs: { colspan: 1, rowspan: 1, colwidth: null }, content: [p(t('Kampus'))] }] },
    { type: 'tableRow', content: [{ type: 'tableCell', attrs: { colspan: 1, rowspan: 1, colwidth: null }, content: [p(t('Dublin'))] }, { type: 'tableCell', attrs: { colspan: 1, rowspan: 1, colwidth: null }, content: [p()] }] },
  ] },
  { type: 'figure', attrs: { id: ID, alt: 'Pemandangan sungai', caption: 'Sungai Liffey' } },
  { type: 'figure', attrs: { id: ID2, alt: 'Foto kedua', caption: null } },
  p(t('mailto', [{ type: 'link', attrs: { href: 'mailto:info@example.test' } }])),
);

test('the editor\'s schema has exactly the allowed nodes and marks', () => {
  assert.deepEqual(Object.keys(schema.nodes).sort(), [
    'blockquote', 'bulletList', 'doc', 'figure', 'hardBreak', 'heading', 'listItem', 'orderedList', 'paragraph',
    'table', 'tableCell', 'tableHeader', 'tableRow', 'text',
  ]);
  assert.deepEqual(Object.keys(schema.marks).sort(), ['bold', 'italic', 'link', 'underline']);
  assert.deepEqual(Object.keys(schema.nodes.heading.attrs).sort(), ['align', 'level']);
  assert.deepEqual(Object.keys(schema.nodes.paragraph.attrs), ['align']);
  assert.deepEqual(Object.keys(schema.nodes.orderedList.attrs), ['start']);
  assert.deepEqual(Object.keys(schema.nodes.figure.attrs).sort(), ['alt', 'caption', 'id']);
  assert.deepEqual(Object.keys(schema.marks.link.attrs), ['href']);
  assert.deepEqual(Object.keys(schema.nodes.tableCell.attrs).sort(), ['colspan', 'colwidth', 'rowspan']);
});

test('what the editor stores passes the server\'s check', () => {
  assert.deepEqual(checkDoc(RICH), { images: [ID, ID2], text: checkDoc(RICH).text });
  assert.deepEqual(viaEditor(RICH), RICH, 'the editor keeps it unchanged');
  assert.equal(reason(viaEditor(RICH)), 'ok');
  assert.equal(reason(viaEditor(emptyDoc())), 'ok');
  assert.equal(reason(emptyDoc()), 'ok');
  assert.equal(checkDoc(emptyDoc()).text, 0);
  // Missing attributes get the editor's defaults; both forms pass.
  const bare = docOf({ type: 'paragraph', content: [t('x')] }, { type: 'orderedList', content: [{ type: 'listItem', content: [{ type: 'paragraph' }] }] });
  assert.equal(reason(bare), 'ok');
  assert.equal(reason(viaEditor(bare)), 'ok');
});

test('the schema refuses what the check refuses: structure', () => {
  for (const [doc, why] of [
    [docOf({ type: 'listItem', content: [p()] }), 'a loose list item'],
    [docOf({ type: 'blockquote', content: [{ type: 'heading', attrs: { level: 2 }, content: [t('x')] }] }), 'a heading in a quote'],
    [docOf({ type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [p()] }] }] }] }), 'a list item starting with a list'],
  ]) {
    assert.notEqual(reason(doc), 'ok', why);
    assert.throws(() => viaEditor(doc), undefined, why);
  }
});

test('anything else is refused, not cleaned', () => {
  for (const [doc, expected] of [
    [null, 'doc'],
    ['<p>html</p>', 'doc'],
    [{ type: 'doc', content: [] }, 'doc'],
    [{ type: 'doc', content: [p()], html: '<b>' }, 'doc'],
    [docOf({ type: 'heading', attrs: { level: 1 }, content: [t('H1')] }), 'heading'],
    [docOf({ type: 'heading', attrs: { level: 4 }, content: [t('H4')] }), 'heading'],
    [docOf({ type: 'codeBlock', content: [t('x')] }), 'node'],
    [docOf({ type: 'image', attrs: { src: 'https://evil.example.test/t.gif' } }), 'node'],
    [docOf({ type: 'horizontalRule' }), 'node'],
    [docOf(p(t('x', [{ type: 'strike' }]))), 'mark'],
    [docOf(p(t('x', [{ type: 'textStyle', attrs: { color: 'red' } }]))), 'mark'],
    [docOf(p(t('x', [{ type: 'bold' }, { type: 'bold' }]))), 'mark'],
    [docOf(p(t('x', [{ type: 'link', attrs: { href: 'https://a.example.test', target: '_blank' } }]))), 'link'],
    [docOf({ type: 'paragraph', attrs: { align: 'justify' }, content: [t('x')] }), 'align'],
    [docOf({ type: 'paragraph', attrs: { style: 'color:red' }, content: [t('x')] }), 'attrs'],
    [docOf({ type: 'paragraph', content: [t('x')], marks: [] }), 'node'],
    [docOf(p({ type: 'text', text: '' })), 'text'],
    [docOf(p(t('a\u0000b'))), 'text'],
    [docOf(p(t('a\u2028b'))), 'text'],
    [docOf(p({ type: 'text', text: 'x', attrs: {} })), 'node'],
    [docOf({ type: 'bulletList', attrs: { start: 2 }, content: [{ type: 'listItem', content: [p()] }] }), 'attrs'],
    [docOf({ type: 'orderedList', attrs: { start: 0 }, content: [{ type: 'listItem', content: [p()] }] }), 'attrs'],
    [docOf({ type: 'figure', attrs: { id: 'x', alt: 'a' } }), 'figure'],
    [docOf({ type: 'figure', attrs: { id: ID, alt: '' } }), 'alt'],
    [docOf({ type: 'figure', attrs: { id: ID, alt: ' spasi' } }), 'alt'],
    [docOf({ type: 'figure', attrs: { id: ID, alt: 'a', caption: '' } }), 'caption'],
    [docOf({ type: 'figure', attrs: { id: ID, alt: 'a', src: 'https://x.example.test' } }), 'figure'],
    [docOf({ type: 'figure', attrs: { id: ID, alt: 'a' }, content: [p()] }), 'node'],
  ]) {
    assert.equal(reason(doc), expected, JSON.stringify(doc).slice(0, 120));
  }
});

test('links: https, http or mailto only', () => {
  for (const href of ['https://ppi.example.test', 'http://ppi.example.test/x?y=1#z', 'mailto:info@example.test', 'mailto:a@example.test?subject=Halo']) {
    assert.equal(checkHref(href), href);
    assert.equal(allowedHref(href), true, href);
  }
  for (const href of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'vbscript:x', '//evil.example.test', '/relative', 'ftp://example.test/f', '',
    'https://user:pw@example.test', 'https://ex ample.test', 'https:example.test', 'mailto:nobody', `https://a.example.test/${'x'.repeat(LIMITS.href)}`, 'https://a.example.test/\n']) {
    assert.throws(() => checkHref(href), ContentError, href);
    assert.equal(allowedHref(href), false, href);
  }
});

test('limits: tables, lists, photos, text and size', () => {
  const row = (n) => ({ type: 'tableRow', content: Array.from({ length: n }, () => ({ type: 'tableCell', content: [p()] })) });
  assert.equal(reason(docOf({ type: 'table', content: [row(8)] })), 'ok');
  assert.equal(reason(docOf({ type: 'table', content: [row(9)] })), 'table');
  assert.equal(reason(docOf({ type: 'table', content: Array.from({ length: 31 }, () => row(1)) })), 'table');
  assert.equal(reason(docOf({ type: 'table', content: [row(2), row(3)] })), 'table');
  assert.equal(reason(docOf({ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', attrs: { colspan: 2 }, content: [p()] }] }] })), 'table');

  let list = { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('x'))] }] };
  for (let i = 0; i < 3; i += 1) list = { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('x')), list] }] };
  assert.equal(reason(docOf(list)), 'ok');
  list = { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('x')), list] }] };
  assert.equal(reason(docOf(list)), 'depth');

  const figures = (n) => Array.from({ length: n }, (_, i) => ({ type: 'figure', attrs: { id: i.toString(16).padStart(32, '0'), alt: 'foto' } }));
  assert.equal(reason(docOf(...figures(10))), 'ok');
  assert.equal(reason(docOf(...figures(11))), 'images');
  // The same photo twice counts once.
  assert.deepEqual(checkDoc(docOf(...figures(1), ...figures(1))).images, ['0'.repeat(32)]);

  assert.equal(reason(docOf(p(t('a'.repeat(LIMITS.text))))), 'ok');
  assert.equal(reason(docOf(p(t('a'.repeat(LIMITS.text + 1))))), 'too_long');
  assert.equal(reason(docOf(...Array.from({ length: 6000 }, () => p(t('ab', [{ type: 'link', attrs: { href: `https://example.test/${'x'.repeat(10)}` } }]))))), 'too_long');
});

test('title, summary and reason', () => {
  assert.equal(checkTitle('', { draft: true }), '');
  assert.throws(() => checkTitle(''), ContentError);
  assert.throws(() => checkTitle('abcd'), ContentError);
  assert.equal(checkTitle('abcde'), 'abcde');
  assert.equal(checkTitle('é'.repeat(120)), 'é'.repeat(120));
  assert.throws(() => checkTitle('é'.repeat(121), { draft: true }), ContentError);
  for (const bad of [' spasi', 'spasi ', 'baris\nbaru', 42, null]) assert.throws(() => checkTitle(bad, { draft: true }), ContentError, String(bad));
  assert.throws(() => checkSummary('terlalu pendek'), ContentError);
  assert.equal(checkSummary('Ringkasan yang cukup panjang.'), 'Ringkasan yang cukup panjang.');
  assert.equal(checkReason('Mohon tambahkan sumber.\nTerima kasih.'), 'Mohon tambahkan sumber.\nTerima kasih.');
  for (const bad of ['pendek', ' Mohon tambahkan sumber', 'a'.repeat(1001), 'Mohon\u0000tambahkan', undefined]) assert.throws(() => checkReason(bad), ContentError, String(bad));
});

test('typo fix: words only, counted in characters', () => {
  const before = { title: 'Pengalamn Kuliah di Dublin', summary: 'Ringkasan artikel tentang kuliah di Dublin.', content: RICH };
  const same = structuredClone(before);
  assert.equal(fixSize(before, same), 0);
  const typo = structuredClone(before);
  typo.title = 'Pengalaman Kuliah di Dublin';
  typo.content.content[0].content[0].text = 'Judul bagian!';
  typo.content.content[7].attrs.alt = 'Pemandangan sungai Liffey';
  assert.equal(fixSize(before, typo), 1 + 1 + 7);

  for (const change of [
    (d) => { d.content.content[2].content[1].marks = [{ type: 'italic' }]; },
    (d) => { d.content.content[2].content[4].marks[0].attrs.href = 'https://evil.example.test'; },
    (d) => { d.content.content[7].attrs.id = 'e'.repeat(32); },
    (d) => { d.content.content[8].attrs.caption = 'tambah keterangan'; },
    (d) => { d.content.content[0].attrs.level = 3; },
    (d) => { d.content.content[3].attrs.align = null; },
    (d) => { d.content.content.push(p(t('baru'))); },
    (d) => { d.content.content.splice(5, 1); },
  ]) {
    const after = structuredClone(before);
    change(after);
    assert.equal(fixSize(before, after), Infinity, change.toString());
  }
  const big = structuredClone(before);
  big.summary = 'x'.repeat(250);
  assert.ok(fixSize(before, big) > LIMITS.fix);
  assert.equal(LIMITS.fix, 200);
});

test('typo fix: the saved copy (jsonb key order) and the editor\'s copy compare equal', () => {
  // PostgreSQL's jsonb sorts keys by length, then bytes; Tiptap writes them
  // in its own order and adds attrs: { align: null } to a bare paragraph.
  const jsonb = (value) => {
    if (Array.isArray(value)) return value.map(jsonb);
    if (value === null || typeof value !== 'object') return value;
    const keys = Object.keys(value).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(keys.map((k) => [k, jsonb(value[k])]));
  };
  const editor = { title: 'Judul artikel', summary: 'Ringkasan artikel tentang kuliah di Dublin.', content: viaEditor(RICH) };
  const saved = jsonb(structuredClone(editor));
  assert.notEqual(JSON.stringify(saved.content), JSON.stringify(editor.content), 'the key order really differs');
  assert.equal(fixSize(saved, editor), 0);
  editor.content.content[0].content[0].text = 'Judul bagian!';
  assert.equal(fixSize(saved, editor), 1);
  const bare = { title: 'a', summary: 'b', content: { type: 'doc', content: [{ type: 'paragraph', content: [t('teks')] }] } };
  const filled = { title: 'a', summary: 'b', content: viaEditor(bare.content) };
  assert.deepEqual(filled.content.content[0].attrs, { align: null });
  assert.equal(fixSize(bare, filled), 0);
  // A real change of structure is still refused.
  filled.content.content[0].attrs.align = 'center';
  assert.equal(fixSize(bare, filled), Infinity);
});

test('editDistance: banded, stops over the limit', () => {
  assert.equal(editDistance('kitten', 'sitting', 10), 3);
  assert.equal(editDistance('', 'abc', 10), 3);
  assert.equal(editDistance('same', 'same', 0), 0);
  assert.equal(editDistance('a'.repeat(5000), `${'a'.repeat(2500)}b${'a'.repeat(2499)}`, 200), 1);
  assert.equal(editDistance('abcdefghij', 'jihgfedcba', 3), 4);
  assert.equal(editDistance('😀a', '😀b', 5), 1, 'counts characters, not UTF-16 units');
});
