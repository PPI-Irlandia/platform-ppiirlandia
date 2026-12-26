// The content of an email as plain data ("blocks"), the same rules in the
// browser (the editor turns its HTML into blocks) and on the server (which
// checks them again and builds the email's HTML and plain text from them, so
// no HTML from the browser ever reaches an email).
//
//   [{ type: 'p' | 'h' | 'quote', content: Inline[] },
//    { type: 'ul' | 'ol', items: Inline[][] }]
//   Inline: { text, b?: true, i?: true, href? }   text may hold "\n" (a line break)
//
// Links: https, http or mailto only, at most 500 characters, no user name or
// password, no spaces or control characters.

export const LIMITS = Object.freeze({
  blocks: 200,
  items: 50,
  runs: 300,
  text: 20_000,
  href: 500,
  subject: 150,
  // What the database accepts for the stored blocks (apps/sso/sql/blast.sql).
  json: 100_000,
});

export const TEMPLATES = Object.freeze(['announcement', 'event', 'newsletter', 'plain']);

export class ContentError extends Error {
  constructor(reason) {
    super(`content: ${reason}`);
    this.reason = reason;
  }
}

// Control characters other than the line break.
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/;
const URL_CHARS = /^[\x21-\x7e]+$/;

/** A link the email may carry, normalised; or null. */
export function checkHref(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > LIMITS.href || !URL_CHARS.test(value)) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol === 'mailto:') {
    // mailto:a@b.c or mailto:a@b.c?subject=...
    return /^mailto:[^@\s/?#]+@[^@\s/?#]+(?:\?[\x21-\x7e]*)?$/i.test(value) ? value : null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || !url.hostname.includes('.')) return null;
  return url.href.length <= LIMITS.href ? url.href : null;
}

/** The subject: trimmed, 1 to 150 characters, no control characters. */
export function checkSubject(value) {
  if (typeof value !== 'string') throw new ContentError('subject');
  const subject = value.trim().replace(/\s+/g, ' ');
  if (subject.length < 1 || subject.length > LIMITS.subject || CONTROL.test(subject)) throw new ContentError('subject');
  return subject;
}

export function checkTemplate(value) {
  if (!TEMPLATES.includes(value)) throw new ContentError('template');
  return value;
}

function checkRuns(list, counter) {
  if (!Array.isArray(list) || list.length > LIMITS.runs) throw new ContentError('inline');
  const runs = [];
  for (const run of list) {
    if (typeof run !== 'object' || run === null || Array.isArray(run)) throw new ContentError('inline');
    for (const key of Object.keys(run)) {
      if (!['text', 'b', 'i', 'href'].includes(key)) throw new ContentError('inline');
    }
    if (typeof run.text !== 'string') throw new ContentError('inline');
    const text = run.text.replace(/\r\n?/g, '\n');
    if (CONTROL.test(text)) throw new ContentError('control');
    if (run.b !== undefined && typeof run.b !== 'boolean') throw new ContentError('inline');
    if (run.i !== undefined && typeof run.i !== 'boolean') throw new ContentError('inline');
    let href;
    if (run.href !== undefined) {
      href = checkHref(run.href);
      if (href === null) throw new ContentError('link');
    }
    if (text === '') continue;
    counter.text += text.length;
    if (counter.text > LIMITS.text) throw new ContentError('too_long');
    const clean = { text };
    if (run.b) clean.b = true;
    if (run.i) clean.i = true;
    if (href) clean.href = href;
    // Next to a run with the same look: one run.
    const last = runs.at(-1);
    if (last && last.b === clean.b && last.i === clean.i && last.href === clean.href) last.text += text;
    else runs.push(clean);
  }
  return runs;
}

const hasText = (runs) => runs.some((r) => r.text.trim() !== '');

/**
 * Checks and tidies the blocks: unknown keys and types are refused, empty
 * runs, paragraphs and list items are dropped, neighbouring runs with the
 * same look are joined.
 * @returns {object[]} the clean blocks
 * @throws {ContentError}
 */
export function checkBlocks(value) {
  if (!Array.isArray(value) || value.length > LIMITS.blocks) throw new ContentError('blocks');
  const counter = { text: 0 };
  const blocks = [];
  for (const block of value) {
    if (typeof block !== 'object' || block === null || Array.isArray(block)) throw new ContentError('block');
    const keys = Object.keys(block);
    if (['p', 'h', 'quote'].includes(block.type)) {
      if (keys.some((k) => !['type', 'content'].includes(k))) throw new ContentError('block');
      const content = checkRuns(block.content, counter);
      if (hasText(content)) blocks.push({ type: block.type, content });
    } else if (['ul', 'ol'].includes(block.type)) {
      if (keys.some((k) => !['type', 'items'].includes(k))) throw new ContentError('block');
      if (!Array.isArray(block.items) || block.items.length > LIMITS.items) throw new ContentError('list');
      const items = block.items.map((item) => checkRuns(item, counter)).filter(hasText);
      if (items.length) blocks.push({ type: block.type, items });
    } else {
      throw new ContentError('block');
    }
  }
  if (new TextEncoder().encode(JSON.stringify(blocks)).length > LIMITS.json) throw new ContentError('too_long');
  return blocks;
}

/** True if the blocks hold any text (an email needs some before a test or sending). */
export const blocksHaveText = (blocks) => Array.isArray(blocks) && blocks.length > 0;
