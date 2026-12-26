// The editor's HTML and the email's blocks (web/blocks.js).
//
//   sanitizeToFragment  every piece of HTML that goes into the editor
//                       (pasted text, a saved draft) passes this allowlist
//                       first: paragraphs, line breaks, bold, italic, links
//                       (https, http, mailto), one heading level, lists and
//                       quotes. Everything else is unwrapped (its text kept)
//                       or dropped with its content (scripts, styles,
//                       images, frames, forms). No attribute survives except
//                       a checked href. Squire calls it for setHTML and
//                       paste (its sanitizeToDOMFragment option).
//   toBlocks            the editor's content as blocks: what is saved and
//                       sent. The server checks the blocks again and builds
//                       the email from them; no HTML from here ever reaches
//                       an email.
//   fromBlocks          blocks back into editor nodes (opening a draft).
//
// Only the standard DOM node interface is used (nodeType, nodeName,
// childNodes, getAttribute, createElement), so the tests can run it with a
// small fake document.

import { checkHref } from './blocks.js';

const ELEMENT = 1;
const TEXT = 3;

/** Dropped with everything inside them. */
const DROP = new Set([
  'SCRIPT', 'STYLE', 'TEMPLATE', 'IFRAME', 'FRAME', 'FRAMESET', 'OBJECT', 'EMBED', 'NOSCRIPT', 'SVG', 'MATH',
  'HEAD', 'TITLE', 'META', 'LINK', 'BASE', 'IMG', 'PICTURE', 'VIDEO', 'AUDIO', 'SOURCE', 'TRACK', 'CANVAS', 'MAP',
  'AREA', 'FORM', 'INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'BUTTON', 'DIALOG', 'APPLET', 'PARAM', 'XMP',
  'PLAINTEXT', 'NOEMBED', 'NOFRAMES',
]);
/** Become a paragraph (DIV, Squire's block). */
const PARAGRAPH = new Set([
  'P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE', 'NAV', 'ADDRESS', 'FIGURE',
  'FIGCAPTION', 'PRE', 'TR', 'DT', 'DD', 'CENTER', 'DETAILS', 'SUMMARY', 'HGROUP', 'CAPTION',
]);
const HEADING = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
const SAME = new Set(['UL', 'OL', 'LI', 'BLOCKQUOTE', 'BR']);

/** Block elements in the editor (anything else is inline). */
const BLOCKS = new Set(['DIV', 'P', 'H2', 'H3', 'UL', 'OL', 'LI', 'BLOCKQUOTE']);

// Characters that never go into the text: zero-width spaces Squire uses for
// the cursor, the byte order mark, and control characters other than the
// line break (web/blocks.js refuses them).
const INVISIBLE = /[\u200b\ufeff\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g;

const styleOf = (node) => (node.getAttribute?.('style') ?? '').toLowerCase().replace(/\s+/g, '');
const boldStyle = (style) => /font-weight:(bold|bolder|[6-9]00)/.test(style);
const notBoldStyle = (style) => /font-weight:(normal|lighter|[1-4]00)/.test(style);
const italicStyle = (style) => /font-style:(italic|oblique)/.test(style);

/** What an element becomes: a tag name, 'unwrap' (keep its content) or 'drop'. */
function cleanTag(node) {
  const name = node.nodeName.toUpperCase();
  if (DROP.has(name)) return 'drop';
  if (SAME.has(name)) return name;
  if (PARAGRAPH.has(name)) return 'DIV';
  if (HEADING.has(name)) return 'H2';
  const style = styleOf(node);
  if (name === 'B' || name === 'STRONG') {
    // Google Docs wraps a whole paste in <b style="font-weight:normal">.
    return notBoldStyle(style) ? 'unwrap' : 'B';
  }
  if (name === 'I' || name === 'EM') return 'I';
  if (name === 'A') return checkHref(node.getAttribute('href') ?? '') ? 'A' : 'unwrap';
  // Bold or italic set by a style (Google Docs, Word): kept as B or I.
  if (name === 'SPAN' && boldStyle(style)) return 'B';
  if (name === 'SPAN' && italicStyle(style)) return 'I';
  return 'unwrap';
}

function copyChildren(source, target, doc, depth) {
  for (const child of source.childNodes) {
    if (child.nodeType === TEXT) {
      const text = child.nodeValue.replace(INVISIBLE, '');
      if (text) target.appendChild(doc.createTextNode(text));
    } else if (child.nodeType === ELEMENT && depth < 50) {
      const tag = cleanTag(child);
      if (tag === 'drop') continue;
      if (tag === 'unwrap') {
        copyChildren(child, target, doc, depth + 1);
        continue;
      }
      const el = doc.createElement(tag);
      if (tag === 'A') el.setAttribute('href', checkHref(child.getAttribute('href')));
      if (tag !== 'BR') copyChildren(child, el, doc, depth + 1);
      target.appendChild(el);
    }
    // Comments, processing instructions and anything nested deeper than 50: gone.
  }
}

/**
 * HTML as clean editor nodes (Squire's sanitizeToDOMFragment).
 * @param {string} html
 * @param {Document} doc the editor's document (the nodes are made there)
 * @param {(html: string) => Document} [parse] an inert parser: a DOMParser
 *   document runs no script and loads no image
 */
export function sanitizeToFragment(html, doc, parse = (text) => new DOMParser().parseFromString(text, 'text/html')) {
  const fragment = doc.createDocumentFragment();
  if (typeof html !== 'string' || html === '') return fragment;
  const parsed = parse(html);
  copyChildren(parsed.body ?? parsed, fragment, doc, 0);
  return fragment;
}

// ------------------------------------------------------------ to blocks ----
/** The runs of inline content: [{ text, b?, i?, href? }]. */
function collectRuns(node, look, runs) {
  for (const child of node.childNodes) {
    if (child.nodeType === TEXT) {
      const text = child.nodeValue.replace(INVISIBLE, '').replace(/\u00a0/g, ' ').replace(/[\t\r\n]+/g, ' ');
      if (text) runs.push({ text, ...look });
      continue;
    }
    if (child.nodeType !== ELEMENT) continue;
    const name = child.nodeName.toUpperCase();
    if (name === 'BR') {
      runs.push({ text: '\n' });
      continue;
    }
    const next = { ...look };
    if (name === 'B' || name === 'STRONG') next.b = true;
    if (name === 'I' || name === 'EM') next.i = true;
    if (name === 'A') {
      const href = checkHref(child.getAttribute('href') ?? '');
      if (href) next.href = href;
    }
    // A block inside inline content (a paragraph inside a list item): a line break.
    if (BLOCKS.has(name) && runs.length && runs.at(-1).text !== '\n') runs.push({ text: '\n' });
    collectRuns(child, next, runs);
  }
  return runs;
}

/** No line breaks at the start or end; nothing empty. */
function tidy(runs) {
  const out = runs.filter((r) => r.text !== '');
  while (out.length && /^\n/.test(out[0].text)) {
    out[0] = { ...out[0], text: out[0].text.replace(/^\n+/, '') };
    if (out[0].text === '') out.shift();
  }
  while (out.length && /\n$/.test(out.at(-1).text)) {
    out[out.length - 1] = { ...out.at(-1), text: out.at(-1).text.replace(/\n+$/, '') };
    if (out.at(-1).text === '') out.pop();
  }
  return out;
}

const hasBlockChild = (node) => [...node.childNodes].some((c) => c.nodeType === ELEMENT && BLOCKS.has(c.nodeName.toUpperCase()));

/** List items, nested lists flattened into the same list. */
function listItems(list, items) {
  for (const child of list.childNodes) {
    if (child.nodeType !== ELEMENT) continue;
    const name = child.nodeName.toUpperCase();
    if (name === 'UL' || name === 'OL') {
      listItems(child, items);
      continue;
    }
    // The item's own text, then any list inside it as further items.
    const own = { childNodes: [...child.childNodes].filter((c) => !(c.nodeType === ELEMENT && ['UL', 'OL'].includes(c.nodeName.toUpperCase()))) };
    const runs = tidy(collectRuns(own, {}, []));
    if (runs.length) items.push(runs);
    for (const inner of child.childNodes) {
      if (inner.nodeType === ELEMENT && ['UL', 'OL'].includes(inner.nodeName.toUpperCase())) listItems(inner, items);
    }
  }
  return items;
}

/** The lines inside a quote, joined by line breaks into one block. */
function quoteRuns(node) {
  const lines = [];
  const visit = (parent) => {
    let inline = [];
    const flush = () => {
      const runs = tidy(collectRuns({ childNodes: inline }, {}, []));
      if (runs.length) lines.push(runs);
      inline = [];
    };
    for (const child of parent.childNodes) {
      const name = child.nodeType === ELEMENT ? child.nodeName.toUpperCase() : '';
      if (name === 'UL' || name === 'OL') {
        flush();
        listItems(child, []).forEach((item, n) => lines.push([{ text: name === 'OL' ? `${n + 1}. ` : '- ' }, ...item]));
      } else if (BLOCKS.has(name)) {
        flush();
        visit(child);
      } else {
        inline.push(child);
      }
    }
    flush();
  };
  visit(node);
  return lines.flatMap((runs, n) => (n === 0 ? runs : [{ text: '\n' }, ...runs]));
}

/**
 * The editor's content as blocks (unchecked: checkBlocks tidies and limits).
 * @param {Element} root the editor's root
 */
export function toBlocks(root) {
  const blocks = [];
  let loose = [];
  const flushLoose = () => {
    const content = tidy(collectRuns({ childNodes: loose }, {}, []));
    if (content.length) blocks.push({ type: 'p', content });
    loose = [];
  };
  const visit = (parent) => {
    for (const child of parent.childNodes) {
      const name = child.nodeType === ELEMENT ? child.nodeName.toUpperCase() : '';
      if (!BLOCKS.has(name)) {
        loose.push(child);
        continue;
      }
      flushLoose();
      if (name === 'UL' || name === 'OL') {
        const items = listItems(child, []);
        if (items.length) blocks.push({ type: name === 'UL' ? 'ul' : 'ol', items });
      } else if (name === 'BLOCKQUOTE') {
        const content = tidy(quoteRuns(child));
        if (content.length) blocks.push({ type: 'quote', content });
      } else if (hasBlockChild(child)) {
        visit(child);
      } else {
        const content = tidy(collectRuns(child, {}, []));
        if (content.length) blocks.push({ type: name === 'H2' || name === 'H3' ? 'h' : 'p', content });
      }
    }
    flushLoose();
  };
  visit(root);
  return blocks;
}

// ---------------------------------------------------------- from blocks ----
function appendRuns(parent, runs, doc) {
  for (const run of runs) {
    let target = parent;
    const wrap = (tag) => {
      const el = doc.createElement(tag);
      target.appendChild(el);
      target = el;
    };
    if (run.href) {
      wrap('A');
      target.setAttribute('href', run.href);
    }
    if (run.b) wrap('B');
    if (run.i) wrap('I');
    run.text.split('\n').forEach((part, n) => {
      if (n > 0) target.appendChild(doc.createElement('BR'));
      if (part) target.appendChild(doc.createTextNode(part));
    });
  }
}

/** Blocks as editor nodes (a fragment in `doc`). */
export function fromBlocks(blocks, doc) {
  const fragment = doc.createDocumentFragment();
  for (const block of blocks) {
    if (block.type === 'ul' || block.type === 'ol') {
      const list = doc.createElement(block.type.toUpperCase());
      for (const item of block.items) {
        const li = doc.createElement('LI');
        appendRuns(li, item, doc);
        list.appendChild(li);
      }
      fragment.appendChild(list);
    } else if (block.type === 'quote') {
      const quote = doc.createElement('BLOCKQUOTE');
      const div = doc.createElement('DIV');
      appendRuns(div, block.content, doc);
      quote.appendChild(div);
      fragment.appendChild(quote);
    } else {
      const el = doc.createElement(block.type === 'h' ? 'H2' : 'DIV');
      appendRuns(el, block.content, doc);
      fragment.appendChild(el);
    }
  }
  return fragment;
}

/**
 * Inside Squire's modifyBlocks: every paragraph in the selection becomes a
 * heading, or every heading a paragraph.
 * @param {DocumentFragment} fragment
 * @param {boolean} toHeading
 * @param {Document} doc
 */
export function switchHeading(fragment, toHeading, doc) {
  const visit = (parent) => {
    for (const child of [...parent.childNodes]) {
      if (child.nodeType !== ELEMENT) continue;
      const name = child.nodeName.toUpperCase();
      if (['DIV', 'P', 'H2', 'H3'].includes(name) && !hasBlockChild(child)) {
        const el = doc.createElement(toHeading ? 'H2' : 'DIV');
        while (child.firstChild) el.appendChild(child.firstChild);
        parent.replaceChild(el, child);
      } else if (name !== 'UL' && name !== 'OL') {
        visit(child);
      }
    }
  };
  visit(fragment);
  return fragment;
}
