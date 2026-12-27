// web/editor.js parts that run without a browser: the table under the
// cursor (for the table buttons and their limits) and the photos a document
// uses (for the 10-photo limit). The editor itself runs in Chrome in the
// end-to-end tests. Made-up text only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { getSchema } from '@tiptap/core';
import { EditorState, TextSelection } from '@tiptap/pm/state';

import { figureIds, tableAt } from '../../web/editor.js';
import { extensions } from '../../web/schema.js';

const schema = getSchema(extensions());
const ID = 'c'.repeat(32);
const ID2 = 'd'.repeat(32);
const t = (text) => ({ type: 'text', text });
const p = (...content) => ({ type: 'paragraph', ...(content.length ? { content } : {}) });
const cell = (text) => ({ type: 'tableCell', content: [p(t(text))] });

const DOC = {
  type: 'doc',
  content: [
    p(t('awal')),
    { type: 'table', content: [
      { type: 'tableRow', content: [cell('a1'), cell('b1'), cell('c1')] },
      { type: 'tableRow', content: [cell('a2'), cell('b2'), cell('c2')] },
    ] },
    { type: 'figure', attrs: { id: ID, alt: 'Satu', caption: null } },
    { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('poin'))] }] },
  ],
};

/** The editor's state with the cursor in the first text "text". */
function cursorIn(doc, text) {
  const node = schema.nodeFromJSON(doc);
  let at = null;
  node.descendants((child, pos) => {
    if (at === null && child.isText && child.text === text) at = pos + 1;
  });
  assert.ok(at !== null, text);
  return EditorState.create({ doc: node, selection: TextSelection.create(node, at) });
}

test('tableAt: the size of the table around the cursor, or null', () => {
  assert.deepEqual(tableAt(cursorIn(DOC, 'b2')), { rows: 2, columns: 3 });
  assert.deepEqual(tableAt(cursorIn(DOC, 'a1')), { rows: 2, columns: 3 });
  assert.equal(tableAt(cursorIn(DOC, 'awal')), null);
  assert.equal(tableAt(cursorIn(DOC, 'poin')), null);
});

test('figureIds: every photo once, in order, also inside lists and quotes', () => {
  const doc = {
    type: 'doc',
    content: [
      { type: 'figure', attrs: { id: ID2, alt: 'Dua', caption: null } },
      { type: 'blockquote', content: [{ type: 'figure', attrs: { id: ID, alt: 'Satu', caption: null } }] },
      { type: 'figure', attrs: { id: ID2, alt: 'Dua lagi', caption: null } },
      { type: 'figure', attrs: { id: 42, alt: 'bukan', caption: null } },
    ],
  };
  assert.deepEqual(figureIds(doc), [ID2, ID]);
  assert.deepEqual(figureIds(DOC), [ID]);
  assert.deepEqual(figureIds({ type: 'doc', content: [p()] }), []);
  assert.deepEqual(figureIds(null), []);
});

test('the typo-fix editor: same document rules, no automatic links', () => {
  const fixParts = extensions({ textOnly: true });
  const link = (parts) => parts.find((e) => e.name === 'link');
  assert.deepEqual([link(fixParts).options.autolink, link(fixParts).options.linkOnPaste], [false, false]);
  assert.equal(link(extensions()).options.autolink, true);
  // No empty line added after a photo or table at the end.
  const kit = (parts) => parts.find((e) => e.name === 'starterKit');
  assert.equal(kit(fixParts).options.trailingNode, false);
  assert.notEqual(kit(extensions()).options.trailingNode, false);
  // The same schema, so a fix saves the same kind of document.
  assert.deepEqual(Object.keys(getSchema(fixParts).nodes), Object.keys(schema.nodes));
  assert.deepEqual(Object.keys(getSchema(fixParts).marks), Object.keys(schema.marks));
});
