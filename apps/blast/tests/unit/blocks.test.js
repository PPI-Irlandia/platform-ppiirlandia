// web/blocks.js: the only shapes of content the server accepts. Unknown
// keys, types and link schemes are refused; empty text is dropped.
import assert from 'node:assert/strict';
import test from 'node:test';

import { blocksHaveText, checkBlocks, checkHref, checkSubject, checkTemplate, ContentError, LIMITS, TEMPLATES } from '../../web/blocks.js';

const reason = (fn) => {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof ContentError, error);
    return error.reason;
  }
  return null;
};

test('links: https, http and mailto only, no user, no spaces', () => {
  assert.equal(checkHref('https://forms.example.test/abc'), 'https://forms.example.test/abc');
  assert.equal(checkHref('HTTPS://Example.test'), 'https://example.test/');
  assert.equal(checkHref('mailto:ppi@example.test?subject=Halo'), 'mailto:ppi@example.test?subject=Halo');
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', 'ftp://example.test',
    'https://user:pw@example.test', 'https://localhost/x', 'https://exa mple.test', 'mailto:no-at', 'mailto:a@b.test/x', '//example.test',
    `https://example.test/${'x'.repeat(LIMITS.href)}`, '', 42, null, 'https://example.test/\u0000']) {
    assert.equal(checkHref(bad), null, String(bad));
  }
});

test('subject and template', () => {
  assert.equal(checkSubject('  Rapat   akbar \n '), 'Rapat akbar');
  assert.equal(reason(() => checkSubject('')), 'subject');
  assert.equal(reason(() => checkSubject('x'.repeat(151))), 'subject');
  assert.equal(reason(() => checkSubject('a\u0007b')), 'subject');
  assert.equal(reason(() => checkSubject(null)), 'subject');
  assert.deepEqual(TEMPLATES, ['announcement', 'event', 'newsletter', 'plain']);
  for (const t of TEMPLATES) assert.equal(checkTemplate(t), t);
  assert.equal(reason(() => checkTemplate('fancy')), 'template');
});

test('blocks are tidied: empty runs, paragraphs and items dropped, equal runs joined', () => {
  const clean = checkBlocks([
    { type: 'p', content: [{ text: 'Halo ' }, { text: 'semua', b: false }, { text: '' }, { text: '!', b: true }] },
    { type: 'p', content: [{ text: '   ' }] },
    { type: 'h', content: [{ text: 'Judul', i: true }] },
    { type: 'ul', items: [[{ text: 'satu' }], [{ text: '' }], [{ text: 'dua', href: 'https://example.test/dua' }]] },
    { type: 'ol', items: [[{ text: ' ' }]] },
    { type: 'quote', content: [{ text: 'baris\r\nkedua' }] },
  ]);
  assert.deepEqual(clean, [
    { type: 'p', content: [{ text: 'Halo semua' }, { text: '!', b: true }] },
    { type: 'h', content: [{ text: 'Judul', i: true }] },
    { type: 'ul', items: [[{ text: 'satu' }], [{ text: 'dua', href: 'https://example.test/dua' }]] },
    { type: 'quote', content: [{ text: 'baris\nkedua' }] },
  ]);
  assert.equal(blocksHaveText(clean), true);
  assert.equal(blocksHaveText(checkBlocks([])), false);
});

test('anything else is refused', () => {
  const cases = [
    [null, 'blocks'],
    [{}, 'blocks'],
    [[{ type: 'img', src: 'x' }], 'block'],
    [[{ type: 'p', content: [], style: 'x' }], 'block'],
    [[{ type: 'ul', items: [], content: [] }], 'block'],
    [[{ type: 'ul', items: 'x' }], 'list'],
    [[{ type: 'p', content: [{ text: 'x', onclick: 'y' }] }], 'inline'],
    [[{ type: 'p', content: [{ text: 1 }] }], 'inline'],
    [[{ type: 'p', content: [{ text: 'x', b: 'yes' }] }], 'inline'],
    [[{ type: 'p', content: [{ text: 'x', href: 'javascript:alert(1)' }] }], 'link'],
    [[{ type: 'p', content: [{ text: 'a\u0000b' }] }], 'control'],
    [[{ type: 'p', content: [{ text: '<script>' }] }], null],
    [[{ type: 'p', content: [{ text: 'x'.repeat(LIMITS.text + 1) }] }], 'too_long'],
    [Array.from({ length: LIMITS.blocks + 1 }, () => ({ type: 'p', content: [{ text: 'x' }] })), 'blocks'],
    [[{ type: 'ul', items: Array.from({ length: LIMITS.items + 1 }, () => [{ text: 'x' }]) }], 'list'],
  ];
  for (const [value, expected] of cases) assert.equal(reason(() => checkBlocks(value)), expected, JSON.stringify(value).slice(0, 80));
});
