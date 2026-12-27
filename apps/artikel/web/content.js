// The article content allowlist, shared by the server (server/articles.js
// checks every save, submit and typo fix) and the page (web/main.js checks
// before sending). Plain JavaScript, no imports: the server runs it as is.
//
// An article is stored as structured JSON (Tiptap's document format), never
// as HTML, so the future website renders it in its own design. Anything not
// listed here is refused, not cleaned:
//
//   blocks   paragraph, heading (level 2 or 3), bulletList, orderedList,
//            blockquote (paragraphs only), table (no merged cells, up to
//            8 columns and 30 rows), figure (a photo of this article:
//            id, alt text, caption), at the top level of the document
//   in a list item: a paragraph, then paragraphs or lists (4 levels at most)
//   inline   text and hardBreak (a line break)
//   marks    bold, italic, underline, link (https, http or mailto only)
//   align    "center" or "right" on paragraphs and headings (null = left)
//
// The same names and attributes as web/schema.js, the editor's schema;
// tests/unit/content.test.js checks that both agree.

export const CATEGORIES = Object.freeze(['berita', 'opini', 'pengalaman-studi', 'tips-info', 'budaya', 'acara']);
export const LANGUAGES = Object.freeze(['id', 'en']);
export const BYLINES = Object.freeze(['name', 'full', 'anon']);

export const LIMITS = Object.freeze({
  titleMin: 5,
  titleMax: 120,
  summaryMin: 20,
  summaryMax: 300,
  /** Characters of text in the body. */
  text: 30_000,
  /** The body as JSON, in bytes (the database checks it again). */
  bytes: 200_000,
  /** Photos per article, the cover included. */
  images: 10,
  columns: 8,
  rows: 30,
  /** Nested lists. */
  depth: 4,
  nodes: 20_000,
  alt: 300,
  caption: 300,
  href: 2048,
  reasonMin: 10,
  reasonMax: 1000,
  /** Characters a board member may change in a typo fix. */
  fix: 200,
});

export const IMAGE_ID = /^[0-9a-f]{32}$/;

export class ContentError extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

const fail = (reason) => { throw new ContentError(reason); };
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
// Control characters other than tab, and the line and paragraph separators.
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f\u2028\u2029]/;
const ALIGNS = [null, 'center', 'right'];
const SIMPLE_MARKS = ['bold', 'italic', 'underline'];

function keysOnly(value, allowed, reason) {
  if (!isObject(value)) fail(reason);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(reason);
  }
}

/** A single-line text field: no control characters, no spaces around it. */
export function checkLine(value, min, max, reason) {
  if (typeof value !== 'string' || CONTROL.test(value) || value !== value.trim()) fail(reason);
  const length = [...value].length;
  if (length < min || length > max) fail(reason);
  return value;
}

/** The title: may be empty while it is a draft, 5 to 120 characters to submit. */
export const checkTitle = (value, { draft = false } = {}) => checkLine(value, draft ? 0 : LIMITS.titleMin, LIMITS.titleMax, 'title');
export const checkSummary = (value, { draft = false } = {}) => checkLine(value, draft ? 0 : LIMITS.summaryMin, LIMITS.summaryMax, 'summary');

/** A decision's reason: 10 to 1000 characters, line breaks allowed. */
export function checkReason(value) {
  if (typeof value !== 'string' || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) || value !== value.trim()) fail('reason');
  const length = [...value].length;
  if (length < LIMITS.reasonMin || length > LIMITS.reasonMax) fail('reason');
  return value;
}

/** A link's address: https, http (with a host) or mailto, no user or spaces. */
export function checkHref(value) {
  if (typeof value !== 'string' || value.length > LIMITS.href || /[\s\u0000-\u001f\u007f]/.test(value)) fail('link');
  let url;
  try {
    url = new URL(value);
  } catch {
    fail('link');
  }
  if (url.protocol === 'mailto:') {
    if (!/^mailto:[^@/?#]+@[^@/?#]+(?:\?.*)?$/i.test(value)) fail('link');
    return value;
  }
  if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password) fail('link');
  if (!/^https?:\/\//i.test(value)) fail('link');
  return value;
}

function checkMarks(marks) {
  if (marks === undefined) return;
  if (!Array.isArray(marks) || marks.length === 0 || marks.length > 4) fail('mark');
  const seen = new Set();
  for (const mark of marks) {
    if (!isObject(mark) || seen.has(mark.type)) fail('mark');
    seen.add(mark.type);
    if (SIMPLE_MARKS.includes(mark.type)) {
      keysOnly(mark, ['type'], 'mark');
    } else if (mark.type === 'link') {
      keysOnly(mark, ['type', 'attrs'], 'mark');
      keysOnly(mark.attrs, ['href'], 'link');
      checkHref(mark.attrs.href);
    } else {
      fail('mark');
    }
  }
}

function checkAlign(attrs, extra = []) {
  keysOnly(attrs, ['align', ...extra], 'attrs');
  if (attrs.align !== undefined && !ALIGNS.includes(attrs.align)) fail('align');
}

/**
 * Checks a document. Returns { images: [ids, first use first], text: number
 * of characters }. Throws ContentError with a short reason otherwise.
 */
export function checkDoc(doc) {
  let nodes = 0;
  let text = 0;
  const images = [];

  const count = () => {
    nodes += 1;
    if (nodes > LIMITS.nodes) fail('too_long');
  };

  function inline(node) {
    count();
    if (!isObject(node)) fail('node');
    if (node.type === 'text') {
      keysOnly(node, ['type', 'text', 'marks'], 'node');
      if (typeof node.text !== 'string' || node.text === '' || CONTROL.test(node.text)) fail('text');
      text += node.text.length;
      if (text > LIMITS.text) fail('too_long');
      checkMarks(node.marks);
    } else if (node.type === 'hardBreak') {
      keysOnly(node, ['type', 'marks'], 'node');
      checkMarks(node.marks);
    } else {
      fail('node');
    }
  }

  function inlineContent(content) {
    if (content === undefined) return;
    if (!Array.isArray(content)) fail('node');
    content.forEach(inline);
  }

  function paragraph(node) {
    count();
    if (!isObject(node) || node.type !== 'paragraph') fail('node');
    keysOnly(node, ['type', 'attrs', 'content'], 'node');
    if (node.attrs !== undefined) checkAlign(node.attrs);
    inlineContent(node.content);
  }

  function list(node, depth) {
    count();
    if (depth > LIMITS.depth) fail('depth');
    keysOnly(node, ['type', 'attrs', 'content'], 'node');
    if (node.type === 'orderedList') {
      if (node.attrs !== undefined) {
        keysOnly(node.attrs, ['start'], 'attrs');
        if (node.attrs.start !== undefined && !(Number.isInteger(node.attrs.start) && node.attrs.start >= 1 && node.attrs.start <= 9999)) fail('attrs');
      }
    } else if (node.attrs !== undefined) {
      fail('attrs');
    }
    if (!Array.isArray(node.content) || node.content.length === 0) fail('node');
    for (const item of node.content) {
      count();
      if (!isObject(item) || item.type !== 'listItem') fail('node');
      keysOnly(item, ['type', 'content'], 'node');
      if (!Array.isArray(item.content) || item.content.length === 0) fail('node');
      item.content.forEach((child, i) => {
        if (i > 0 && isObject(child) && (child.type === 'bulletList' || child.type === 'orderedList')) list(child, depth + 1);
        else paragraph(child);
      });
    }
  }

  function table(node) {
    count();
    keysOnly(node, ['type', 'content'], 'node');
    if (!Array.isArray(node.content) || node.content.length === 0 || node.content.length > LIMITS.rows) fail('table');
    let width = null;
    for (const row of node.content) {
      count();
      if (!isObject(row) || row.type !== 'tableRow') fail('node');
      keysOnly(row, ['type', 'content'], 'node');
      if (!Array.isArray(row.content) || row.content.length === 0 || row.content.length > LIMITS.columns) fail('table');
      if (width !== null && row.content.length !== width) fail('table');
      width = row.content.length;
      for (const cell of row.content) {
        count();
        if (!isObject(cell) || !['tableCell', 'tableHeader'].includes(cell.type)) fail('node');
        keysOnly(cell, ['type', 'attrs', 'content'], 'node');
        if (cell.attrs !== undefined) {
          keysOnly(cell.attrs, ['colspan', 'rowspan', 'colwidth'], 'attrs');
          // No merged cells.
          if ((cell.attrs.colspan ?? 1) !== 1 || (cell.attrs.rowspan ?? 1) !== 1 || (cell.attrs.colwidth ?? null) !== null) fail('table');
        }
        if (!Array.isArray(cell.content) || cell.content.length === 0) fail('node');
        cell.content.forEach(paragraph);
      }
    }
  }

  function figure(node) {
    count();
    keysOnly(node, ['type', 'attrs'], 'node');
    keysOnly(node.attrs, ['id', 'alt', 'caption'], 'figure');
    const { id, alt, caption = null } = node.attrs;
    if (typeof id !== 'string' || !IMAGE_ID.test(id)) fail('figure');
    // Alt text is required: it describes the photo to readers who cannot see it.
    checkLine(alt, 1, LIMITS.alt, 'alt');
    if (caption !== null) checkLine(caption, 1, LIMITS.caption, 'caption');
    if (!images.includes(id)) images.push(id);
    if (images.length > LIMITS.images) fail('images');
  }

  function block(node) {
    if (!isObject(node)) fail('node');
    switch (node.type) {
      case 'paragraph':
        return paragraph(node);
      case 'heading':
        count();
        keysOnly(node, ['type', 'attrs', 'content'], 'node');
        checkAlign(node.attrs, ['level']);
        if (![2, 3].includes(node.attrs.level)) fail('heading');
        return inlineContent(node.content);
      case 'bulletList':
      case 'orderedList':
        return list(node, 1);
      case 'blockquote':
        count();
        keysOnly(node, ['type', 'content'], 'node');
        if (!Array.isArray(node.content) || node.content.length === 0) fail('node');
        return node.content.forEach(paragraph);
      case 'table':
        return table(node);
      case 'figure':
        return figure(node);
      default:
        return fail('node');
    }
  }

  if (!isObject(doc) || doc.type !== 'doc') fail('doc');
  keysOnly(doc, ['type', 'content'], 'doc');
  if (!Array.isArray(doc.content) || doc.content.length === 0) fail('doc');
  doc.content.forEach(block);
  if (new TextEncoder().encode(JSON.stringify(doc)).length > LIMITS.bytes) fail('too_long');
  return { images, text };
}

/** An empty document (a new article). */
export const emptyDoc = () => ({ type: 'doc', content: [{ type: 'paragraph' }] });

// ---------------------------------------------------------------- typo fix --

/**
 * A value with its object keys sorted and empty (null) values left out, so
 * two copies of the same structure compare equal however they were stored:
 * PostgreSQL's jsonb reorders keys, and Tiptap writes attrs: { align: null }
 * where a saved copy may have no attrs at all.
 */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== null && value[key] !== undefined) out[key] = canonical(value[key]);
  }
  return out;
}

/**
 * Splits an article into its structure (everything but the words) and its
 * text pieces: title, summary, every text node, and each photo's alt text
 * and caption. A typo fix may change only the text pieces.
 */
export function pieces({ title, summary, content }) {
  const shape = [];
  const texts = [title, summary];
  const walk = (node) => {
    if (node.type === 'text') {
      shape.push(['text', canonical(node.marks ?? [])]);
      texts.push(node.text);
      return;
    }
    if (node.type === 'figure') {
      shape.push(['figure', node.attrs.id, node.attrs.caption === null || node.attrs.caption === undefined]);
      texts.push(node.attrs.alt, node.attrs.caption ?? '');
      return;
    }
    shape.push([node.type, canonical(node.attrs ?? {}), (node.content ?? []).length]);
    (node.content ?? []).forEach(walk);
  };
  walk(content);
  return { shape: JSON.stringify(shape), texts };
}

/**
 * Edit distance (insert, delete or replace one character) between two
 * strings, or limit + 1 once it is over `limit`. Banded, so long paragraphs
 * with a few typos stay fast.
 */
export function editDistance(a, b, limit) {
  const x = [...a];
  const y = [...b];
  let start = 0;
  while (start < x.length && start < y.length && x[start] === y[start]) start += 1;
  let endX = x.length;
  let endY = y.length;
  while (endX > start && endY > start && x[endX - 1] === y[endY - 1]) { endX -= 1; endY -= 1; }
  const s = x.slice(start, endX);
  const t = y.slice(start, endY);
  if (Math.abs(s.length - t.length) > limit) return limit + 1;
  if (s.length === 0 || t.length === 0) return Math.max(s.length, t.length);
  const over = limit + 1;
  let prev = new Array(t.length + 1);
  for (let j = 0; j <= t.length; j += 1) prev[j] = j <= limit ? j : over;
  for (let i = 1; i <= s.length; i += 1) {
    const cur = new Array(t.length + 1).fill(over);
    cur[0] = i <= limit ? i : over;
    const from = Math.max(1, i - limit);
    const to = Math.min(t.length, i + limit);
    let best = cur[0];
    for (let j = from; j <= to; j += 1) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      cur[j] = Math.min(over, prev[j - 1] + cost, (prev[j] ?? over) + 1, cur[j - 1] + 1);
      if (cur[j] < best) best = cur[j];
    }
    if (best > limit) return over;
    prev = cur;
  }
  return Math.min(prev[t.length], over);
}

/**
 * How many characters a typo fix changes, or Infinity if it changes anything
 * but words (a photo, a mark, a link, the structure, the category or the
 * language). The server allows LIMITS.fix at most.
 */
export function fixSize(before, after, limit = LIMITS.fix) {
  const a = pieces(before);
  const b = pieces(after);
  if (a.shape !== b.shape || a.texts.length !== b.texts.length) return Infinity;
  let total = 0;
  for (let i = 0; i < a.texts.length; i += 1) {
    if (a.texts[i] === b.texts[i]) continue;
    total += editDistance(a.texts[i], b.texts[i], limit - total);
    if (total > limit) return total;
  }
  return total;
}
