// web/render.js draws a checked article read-only (the board's review, the
// writer's locked article): words stay text, links open in a new tab
// without passing anything on, photos come from the app, unknown parts are
// skipped. Made-up text only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { renderDoc } from '../../web/render.js';
import { doc as document, html } from './dom.js';

const ID = 'c'.repeat(32);
const ID2 = 'd'.repeat(32);
const t = (text, marks) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const p = (...content) => ({ type: 'paragraph', attrs: { align: null }, content });
const cell = (type, text) => ({ type, attrs: { colspan: 1, rowspan: 1, colwidth: null }, content: [p(t(text))] });
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('headings, marks, lists, quotes, tables and alignment', () => {
  const out = renderDoc({ type: 'doc', content: [
    { type: 'heading', attrs: { level: 2, align: 'center' }, content: [t('Judul')] },
    { type: 'heading', attrs: { level: 3, align: null }, content: [t('Sub')] },
    { type: 'paragraph', attrs: { align: 'right' }, content: [t('a '), t('b', [{ type: 'bold' }, { type: 'italic' }]), t(' c', [{ type: 'underline' }]), { type: 'hardBreak' }, t('d')] },
    { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('satu'))] }] },
    { type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [p(t('tiga'))] }] },
    { type: 'orderedList', attrs: { start: 1 }, content: [{ type: 'listItem', content: [p(t('satu'))] }] },
    { type: 'blockquote', content: [p(t('kutip'))] },
    { type: 'table', content: [{ type: 'tableRow', content: [cell('tableHeader', 'Kota'), cell('tableCell', 'Dublin')] }] },
  ] }, { document, photo: async () => 'blob:x' });
  assert.equal(html({ childNodes: [out] }),
    '<div class="article-body">'
    + '<h3 class="align-center">Judul</h3><h4>Sub</h4>'
    + '<p class="align-right">a <strong><em>b</em></strong><u> c</u><br>d</p>'
    + '<ul><li><p>satu</p></li></ul><ol start="3"><li><p>tiga</p></li></ol><ol><li><p>satu</p></li></ol>'
    + '<blockquote><p>kutip</p></blockquote>'
    + '<div class="table-box"><table><tbody><tr><th><p>Kota</p></th><td><p>Dublin</p></td></tr></tbody></table></div>'
    + '</div>');
});

test('words that look like HTML stay words', () => {
  const out = renderDoc({ type: 'doc', content: [p(t('<img src=x onerror=alert(1)> & <script>'))] }, { document, photo: async () => '' });
  const para = out.childNodes[0];
  assert.equal(para.childNodes.length, 1);
  assert.equal(para.childNodes[0].nodeType, 3, 'one text node');
  assert.equal(para.childNodes[0].nodeValue, '<img src=x onerror=alert(1)> & <script>');
});

test('links open in a new tab and pass nothing on', () => {
  const out = renderDoc({ type: 'doc', content: [p(t('tautan', [{ type: 'link', attrs: { href: 'https://ppi.example.test/a' } }, { type: 'bold' }]))] }, { document, photo: async () => '' });
  assert.equal(html(out), '<p><a href="https://ppi.example.test/a" target="_blank" rel="noopener noreferrer nofollow"><strong>tautan</strong></a></p>');
});

test('photos come from photo(id), with alt text and caption; a missing one says so', async () => {
  const asked = [];
  const out = renderDoc({ type: 'doc', content: [
    { type: 'figure', attrs: { id: ID, alt: 'Sungai', caption: 'Sungai Liffey' } },
    { type: 'figure', attrs: { id: ID2, alt: 'Hilang', caption: null } },
  ] }, {
    document,
    missing: 'Foto tidak dapat dimuat.',
    photo: (id) => { asked.push(id); return id === ID ? Promise.resolve('blob:https://artikel.example.test/1') : Promise.reject(new Error('404')); },
  });
  assert.deepEqual(asked, [ID, ID2]);
  await settle();
  assert.equal(html(out),
    '<figure class="figure"><img class="figure-img" alt="Sungai" src="blob:https://artikel.example.test/1"></img><figcaption class="figure-caption">Sungai Liffey</figcaption></figure>'
    + '<figure class="figure"><span class="help">Foto tidak dapat dimuat.</span></figure>');
});

test('unknown parts and marks are skipped; an empty document is an empty body', () => {
  const out = renderDoc({ type: 'doc', content: [
    { type: 'codeBlock', content: [t('x')] },
    { type: 'iframe', attrs: { src: 'https://evil.example.test' } },
    p(t('teks', [{ type: 'highlight' }, { type: 'textStyle', attrs: { color: 'red' } }])),
  ] }, { document, photo: async () => '' });
  assert.equal(html(out), '<p>teks</p>');
  assert.equal(html(renderDoc(null, { document, photo: async () => '' })), '');
});
