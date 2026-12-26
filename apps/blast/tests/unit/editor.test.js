// web/editor.js with a small fake document: pasted or saved HTML passes the
// allowlist before it reaches the editor, and the editor's content becomes
// blocks (never HTML) for the server. Made-up text only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { checkBlocks } from '../../web/blocks.js';
import { fromBlocks, sanitizeToFragment, switchHeading, toBlocks } from '../../web/editor.js';
import { doc, html, parse } from './dom.js';

const clean = (input) => html(sanitizeToFragment(input, doc, parse));
const blocksOf = (input) => toBlocks(parse(input).body);

test('the allowlist keeps paragraphs, bold, italic, safe links, headings, lists and quotes', () => {
  assert.equal(clean('<p>Halo <strong>semua</strong>, <em>apa kabar</em>?</p>'), '<div>Halo <b>semua</b>, <i>apa kabar</i>?</div>');
  assert.equal(clean('<h1>Judul</h1><h4>Sub</h4>'), '<h2>Judul</h2><h2>Sub</h2>');
  assert.equal(clean('<ul><li>satu</li></ul><ol><li>dua</li></ol><blockquote>kutip</blockquote>'), '<ul><li>satu</li></ul><ol><li>dua</li></ol><blockquote>kutip</blockquote>');
  assert.equal(clean('<a href="https://s.example.test/x" target="_blank" class="c">tautan</a>'), '<a href="https://s.example.test/x">tautan</a>');
  assert.equal(clean('<a href="mailto:info@example.test">surel</a>'), '<a href="mailto:info@example.test">surel</a>');
  assert.equal(clean('baris<br>baru'), 'baris<br>baru');
});

test('scripts, styles, images, frames and forms are dropped with their content', () => {
  const out = clean('<p>ok</p><script>alert(1)</script><style>p{}</style><img src="https://evil.example.test/t.gif" onerror="x()">'
    + '<iframe src="https://evil.example.test"></iframe><form><input value="x"><button>kirim</button></form><svg><a href="https://x.example.test">s</a></svg><!-- note -->');
  assert.equal(out, '<div>ok</div>');
});

test('every attribute goes; unsafe links lose their link but keep their text', () => {
  assert.equal(clean('<p style="color:red" onclick="x()" id="a">teks</p>'), '<div>teks</div>');
  for (const href of ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'data:text/html,x', 'vbscript:x', '//evil.example.test', '/relative', 'ftp://example.test/f', '']) {
    assert.equal(clean(`<a href="${href}">teks</a>`), 'teks', href);
  }
  assert.equal(clean('<span class="x" title="y">polos</span>'), 'polos');
});

test('pasted Google Docs and Word: style-only bold and italic are kept, the wrapper is not', () => {
  assert.equal(clean('<b style="font-weight:normal;" id="docs-internal-guid-1"><p><span style="font-weight:700">tebal</span> <span style="font-style:italic">miring</span></p></b>'),
    '<div><b>tebal</b> <i>miring</i></div>');
});

test('invisible characters are removed', () => {
  assert.equal(clean('<p>a\u200bb\ufeffc\u0007d</p>'), '<div>abcd</div>');
});

test('deep nesting is cut off instead of overflowing the stack', () => {
  const deep = `${'<span>'.repeat(200)}dalam${'</span>'.repeat(200)}`;
  assert.equal(clean(`<p>atas</p>${deep}`), '<div>atas</div>');
  assert.equal(clean(''), '');
  assert.equal(clean(null), '');
});

test('toBlocks: the editor content as checked blocks', () => {
  const blocks = blocksOf('<div>Halo <b>semua</b><br>baris <a href="https://s.example.test/x"><i>dua</i></a></div><h2>Acara</h2>'
    + '<ul><li>satu<ul><li>dalam</li></ul></li><li>dua</li></ul><ol><li>pertama</li></ol><blockquote><div>kutip</div><div>baris</div></blockquote>loose <b>teks</b>');
  assert.deepEqual(blocks, [
    { type: 'p', content: [{ text: 'Halo ' }, { text: 'semua', b: true }, { text: '\n' }, { text: 'baris ' }, { text: 'dua', i: true, href: 'https://s.example.test/x' }] },
    { type: 'h', content: [{ text: 'Acara' }] },
    { type: 'ul', items: [[{ text: 'satu' }], [{ text: 'dalam' }], [{ text: 'dua' }]] },
    { type: 'ol', items: [[{ text: 'pertama' }]] },
    { type: 'quote', content: [{ text: 'kutip' }, { text: '\n' }, { text: 'baris' }] },
    { type: 'p', content: [{ text: 'loose ' }, { text: 'teks', b: true }] },
  ]);
  assert.doesNotThrow(() => checkBlocks(blocks));
});

test('toBlocks: empty paragraphs, trailing breaks and Squire cursor marks are gone', () => {
  assert.deepEqual(blocksOf('<div><br></div><div>\u200b</div><div>teks<br><br></div><div>&nbsp;a\tb</div>'), [
    { type: 'p', content: [{ text: 'teks' }] },
    { type: 'p', content: [{ text: ' a b' }] },
  ]);
  assert.deepEqual(blocksOf(''), []);
});

test('fromBlocks and toBlocks round-trip a draft', () => {
  const blocks = [
    { type: 'h', content: [{ text: 'Judul' }] },
    { type: 'p', content: [{ text: 'Halo ' }, { text: 'tebal miring', b: true, i: true }, { text: '\n' }, { text: 'tautan', href: 'https://s.example.test/x' }] },
    { type: 'ul', items: [[{ text: 'satu' }], [{ text: 'dua' }]] },
    { type: 'ol', items: [[{ text: 'pertama' }]] },
    { type: 'quote', content: [{ text: 'kutip' }] },
  ];
  const root = doc.createElement('DIV');
  root.appendChild(fromBlocks(blocks, doc));
  assert.equal(html(root), '<h2>Judul</h2><div>Halo <b><i>tebal miring</i></b><br><a href="https://s.example.test/x">tautan</a></div>'
    + '<ul><li>satu</li><li>dua</li></ul><ol><li>pertama</li></ol><blockquote><div>kutip</div></blockquote>');
  assert.deepEqual(toBlocks(root), blocks);
});

test('switchHeading turns paragraphs into headings and back, lists untouched', () => {
  const fragment = sanitizeToFragment('<p>satu</p><h2>dua</h2><ul><li>item</li></ul><blockquote><p>kutip</p></blockquote>', doc, parse);
  switchHeading(fragment, true, doc);
  assert.equal(html(fragment), '<h2>satu</h2><h2>dua</h2><ul><li>item</li></ul><blockquote><h2>kutip</h2></blockquote>');
  switchHeading(fragment, false, doc);
  assert.equal(html(fragment), '<div>satu</div><div>dua</div><ul><li>item</li></ul><blockquote><div>kutip</div></blockquote>');
});
