// Draws a checked article document (web/content.js) read-only, for the
// board's review page and the writer's locked article. Every word becomes a
// text node; only the elements below are made, links get rel="noopener
// noreferrer nofollow" and open in a new tab, photos come from photo(id) (a
// blob: URL from the app, with the member's token). Unknown nodes are
// skipped (the server never stores them).

const MARKS = { bold: 'strong', italic: 'em', underline: 'u' };

/**
 * @param {object} doc Tiptap JSON
 * @param {object} options
 * @param {Document} options.document
 * @param {(id: string) => Promise<string>} options.photo
 * @param {string} [options.missing] text when a photo cannot be loaded
 * @returns {HTMLElement} a div.article-body
 */
export function renderDoc(doc, { document, photo, missing = '' }) {
  const make = (tag, attrs = {}) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value !== null && value !== undefined) node.setAttribute(key, String(value));
    }
    return node;
  };
  const alignClass = (attrs) => (attrs?.align === 'center' || attrs?.align === 'right' ? `align-${attrs.align}` : null);

  function text(node) {
    let out = document.createTextNode(node.text ?? '');
    for (const mark of [...(node.marks ?? [])].reverse()) {
      let wrap;
      if (Object.hasOwn(MARKS, mark.type)) wrap = make(MARKS[mark.type]);
      else if (mark.type === 'link') wrap = make('a', { href: mark.attrs?.href, target: '_blank', rel: 'noopener noreferrer nofollow' });
      else continue;
      wrap.appendChild(out);
      out = wrap;
    }
    return out;
  }

  function figure(node) {
    const box = make('figure', { class: 'figure' });
    const img = make('img', { class: 'figure-img', alt: node.attrs?.alt ?? '' });
    box.appendChild(img);
    if (node.attrs?.caption) {
      const caption = make('figcaption', { class: 'figure-caption' });
      caption.appendChild(document.createTextNode(node.attrs.caption));
      box.appendChild(caption);
    }
    photo(node.attrs?.id).then((url) => { img.setAttribute('src', url); }, () => {
      const note = make('span', { class: 'help' });
      note.appendChild(document.createTextNode(missing));
      box.replaceChild(note, img);
    });
    return box;
  }

  function block(node) {
    switch (node.type) {
      case 'paragraph': return children(make('p', { class: alignClass(node.attrs) }), node);
      // H2 and H3 of the article sit under the page's own headings.
      case 'heading': return children(make(node.attrs?.level === 3 ? 'h4' : 'h3', { class: alignClass(node.attrs) }), node);
      case 'bulletList': return children(make('ul'), node);
      case 'orderedList': return children(make('ol', { start: node.attrs?.start > 1 ? node.attrs.start : null }), node);
      case 'listItem': return children(make('li'), node);
      case 'blockquote': return children(make('blockquote'), node);
      case 'table': {
        const table = make('table');
        const body = make('tbody');
        table.appendChild(body);
        children(body, node);
        // In a box that scrolls sideways when the table is wider than a phone.
        const box = make('div', { class: 'table-box' });
        box.appendChild(table);
        return box;
      }
      case 'tableRow': return children(make('tr'), node);
      case 'tableHeader': return children(make('th'), node);
      case 'tableCell': return children(make('td'), node);
      case 'figure': return figure(node);
      case 'hardBreak': return make('br');
      case 'text': return text(node);
      default: return null;
    }
  }

  function children(parent, node) {
    for (const child of node.content ?? []) {
      const out = block(child);
      if (out) parent.appendChild(out);
    }
    return parent;
  }

  return children(make('div', { class: 'article-body' }), doc ?? { content: [] });
}
