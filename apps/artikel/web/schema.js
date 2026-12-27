// The editor's schema: Tiptap 3 extensions, configured so the document holds
// only what web/content.js allows and nothing renders inline styles (the
// page's policy is style-src 'self'; Tiptap's own CSS injection is off, its
// rules are in web/style.css).
//
//   - StarterKit without code, code block, strike and horizontal rule;
//     headings 2 and 3 only.
//   - Lists: a list item holds a paragraph, then paragraphs or lists.
//     Ordered lists keep only "start".
//   - Quotes hold paragraphs only.
//   - Links keep only the address (https, http, mailto); they open in a new
//     tab with rel "noopener noreferrer nofollow" (rendered, not stored).
//   - Alignment: our own "align" attribute on paragraphs and headings,
//     rendered as a class (align-center, align-right). Tiptap's TextAlign
//     would write style="text-align: ...".
//   - Tables: no column resizing, no widths, no merged cells (pasted
//     colspan/rowspan become single cells), cells hold paragraphs. Rendered
//     without Tiptap's inline width styles.
//   - figure: one photo of this article, by its random ID, with alt text
//     and an optional caption. The page draws it (web/editor.js); the file
//     comes from the app with the member's token.
//
// Imported by web/editor.js (bundled for the browser) and by the unit tests,
// never by the server (its image has no Tiptap).

import { Extension, Node, mergeAttributes } from '@tiptap/core';
import { Blockquote } from '@tiptap/extension-blockquote';
import { Link } from '@tiptap/extension-link';
import { ListItem, OrderedList } from '@tiptap/extension-list';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { StarterKit } from '@tiptap/starter-kit';

import { IMAGE_ID, LIMITS } from './content.js';

export const LINK_PROTOCOLS = ['https', 'http', 'mailto'];

/** The same address rule as web/content.js checkHref, for pasted links. */
export function allowedHref(href) {
  if (typeof href !== 'string' || href.length > LIMITS.href || /[\s\u0000-\u001f\u007f]/.test(href)) return false;
  try {
    const url = new URL(href);
    if (url.protocol === 'mailto:') return /^mailto:[^@/?#]+@[^@/?#]+(?:\?.*)?$/i.test(href);
    return ['https:', 'http:'].includes(url.protocol) && Boolean(url.hostname) && !url.username && !url.password && /^https?:\/\//i.test(href);
  } catch {
    return false;
  }
}

const alignFromElement = (element) => {
  if (element.classList.contains('align-center')) return 'center';
  if (element.classList.contains('align-right')) return 'right';
  // Pasted from a word processor: read, never written back as a style.
  const value = element.style?.textAlign;
  if (value === 'center') return 'center';
  if (value === 'right' || value === 'end') return 'right';
  return null;
};

export const Align = Extension.create({
  name: 'align',
  addGlobalAttributes() {
    return [{
      types: ['paragraph', 'heading'],
      attributes: {
        align: {
          default: null,
          parseHTML: alignFromElement,
          renderHTML: (attrs) => (attrs.align ? { class: `align-${attrs.align}` } : {}),
        },
      },
    }];
  },
  addCommands() {
    return {
      setAlign: (value) => ({ commands }) => {
        const align = value === 'center' || value === 'right' ? value : null;
        const a = commands.updateAttributes('paragraph', { align });
        const b = commands.updateAttributes('heading', { align });
        return a || b;
      },
    };
  },
});

const SafeLink = Link.extend({
  addAttributes() {
    return {
      href: {
        default: null,
        parseHTML: (element) => element.getAttribute('href'),
      },
    };
  },
}).configure({
  openOnClick: false,
  autolink: true,
  linkOnPaste: true,
  protocols: LINK_PROTOCOLS,
  defaultProtocol: 'https',
  HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer nofollow', class: null },
  isAllowedUri: (url) => allowedHref(url),
  shouldAutoLink: (url) => allowedHref(url),
});

/** The typo-fix editor: links stay as they are, none are made. */
const FixLink = SafeLink.configure({ autolink: false, linkOnPaste: false });

const SafeListItem = ListItem.extend({
  content: 'paragraph (paragraph | bulletList | orderedList)*',
});

const SafeOrderedList = OrderedList.extend({
  addAttributes() {
    return {
      start: {
        default: 1,
        parseHTML: (element) => {
          const value = Number.parseInt(element.getAttribute('start') ?? '1', 10);
          return Number.isInteger(value) && value >= 1 && value <= 9999 ? value : 1;
        },
      },
    };
  },
});

const SafeBlockquote = Blockquote.extend({ content: 'paragraph+' });

const SafeTable = Table.extend({
  // No <colgroup> and no width style (Tiptap's default draws both).
  renderHTML({ HTMLAttributes }) {
    return ['table', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes), ['tbody', 0]];
  },
}).configure({ resizable: false, View: null, allowTableNodeSelection: false });

// prosemirror-tables needs colspan, rowspan and colwidth; they always stay
// 1, 1 and null here, and none is rendered.
const cellAttributes = () => ({
  colspan: { default: 1, parseHTML: () => 1, renderHTML: () => ({}) },
  rowspan: { default: 1, parseHTML: () => 1, renderHTML: () => ({}) },
  colwidth: { default: null, parseHTML: () => null, renderHTML: () => ({}) },
});
const SafeCell = TableCell.extend({ content: 'paragraph+', addAttributes: cellAttributes });
const SafeHeader = TableHeader.extend({ content: 'paragraph+', addAttributes: cellAttributes });

export const Figure = Node.create({
  name: 'figure',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return {
      id: { default: null, parseHTML: (element) => element.getAttribute('data-image'), renderHTML: () => ({}) },
      alt: { default: '', parseHTML: (element) => element.getAttribute('data-alt') ?? '', renderHTML: () => ({}) },
      caption: { default: null, parseHTML: (element) => element.getAttribute('data-caption') || null, renderHTML: () => ({}) },
    };
  },
  // Copy and paste inside the editor only: a figure of this article (the
  // server refuses photos of other articles).
  parseHTML() {
    return [{
      tag: 'figure[data-image]',
      getAttrs: (element) => (IMAGE_ID.test(element.getAttribute('data-image') ?? '') ? null : false),
    }];
  },
  renderHTML({ node }) {
    return ['figure', {
      'data-image': node.attrs.id,
      'data-alt': node.attrs.alt,
      ...(node.attrs.caption ? { 'data-caption': node.attrs.caption } : {}),
    }, ['figcaption', node.attrs.caption ?? '']];
  },
});

/**
 * The editor's extensions. `figureView` draws a photo (web/editor.js);
 * `textOnly` is the typo-fix editor (no automatic links, no added lines).
 */
export function extensions({ figureView, textOnly = false } = {}) {
  return [
    StarterKit.configure({
      code: false,
      codeBlock: false,
      strike: false,
      horizontalRule: false,
      blockquote: false,
      link: false,
      listItem: false,
      orderedList: false,
      heading: { levels: [2, 3] },
      // The writer's editor keeps an empty line after a photo or table at
      // the end; the typo-fix form adds no line (that would count as a
      // change of structure on the first key press).
      ...(textOnly ? { trailingNode: false } : {}),
    }),
    textOnly ? FixLink : SafeLink,
    SafeListItem,
    SafeOrderedList,
    SafeBlockquote,
    Align,
    SafeTable,
    TableRow,
    SafeHeader,
    SafeCell,
    figureView ? Figure.extend({ addNodeView: () => figureView }) : Figure,
  ];
}
