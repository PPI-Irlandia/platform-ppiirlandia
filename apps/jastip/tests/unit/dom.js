// A small fake document for tests/unit/web.test.js (reads web/index.html): the
// node interface it uses and an HTML reader good enough for test input.
// Not a browser; the end-to-end tests run the real page in Chrome. The same
// helper as apps/blast/tests/unit/dom.js.
const VOID = new Set(['BR', 'IMG', 'INPUT', 'META', 'LINK', 'HR', 'SOURCE', 'TRACK', 'AREA', 'BASE', 'PARAM', 'EMBED']);
const RAW = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'TITLE', 'XMP', 'NOSCRIPT']);
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const decode = (text) => text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (all, name) => {
  if (name[0] === '#') return String.fromCodePoint(name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
  return ENTITIES[name.toLowerCase()] ?? all;
});

class Node {
  constructor(nodeType, nodeName) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.childNodes = [];
    this.parentNode = null;
    this.attributes = new Map();
  }

  get firstChild() { return this.childNodes[0] ?? null; }

  getAttribute(name) { return this.attributes.has(name.toLowerCase()) ? this.attributes.get(name.toLowerCase()) : null; }

  setAttribute(name, value) { this.attributes.set(name.toLowerCase(), String(value)); }

  appendChild(child) {
    if (child.nodeType === 11) {
      for (const inner of [...child.childNodes]) this.appendChild(inner);
      return child;
    }
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  removeChild(child) {
    this.childNodes.splice(this.childNodes.indexOf(child), 1);
    child.parentNode = null;
    return child;
  }

  replaceChild(next, old) {
    next.parentNode?.removeChild(next);
    this.childNodes[this.childNodes.indexOf(old)] = next;
    next.parentNode = this;
    old.parentNode = null;
    return old;
  }
}

export const doc = {
  createElement: (name) => new Node(1, name.toUpperCase()),
  createTextNode: (text) => Object.assign(new Node(3, '#text'), { nodeValue: text }),
  createDocumentFragment: () => new Node(11, '#document-fragment'),
};

/** Reads HTML into a fake document: { body }. */
export function parse(html) {
  const body = doc.createElement('BODY');
  const stack = [body];
  const top = () => stack.at(-1);
  const token = /<!--[\s\S]*?(?:-->|$)|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>|[^<]+|</g;
  let match;
  while ((match = token.exec(html))) {
    const [all, close, open, attrs] = match;
    if (all.startsWith('<!--')) {
      top().appendChild(Object.assign(new Node(8, '#comment'), { nodeValue: all }));
    } else if (close) {
      const name = close.toUpperCase();
      const at = stack.map((n) => n.nodeName).lastIndexOf(name);
      if (at > 0) stack.length = at;
    } else if (open) {
      const el = doc.createElement(open);
      for (const [, name, , dq, sq, bare] of (attrs ?? '').matchAll(/([^\s=/>]+)(\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
        el.setAttribute(name, decode(dq ?? sq ?? bare ?? ''));
      }
      top().appendChild(el);
      if (RAW.has(el.nodeName)) {
        const end = html.toLowerCase().indexOf(`</${open.toLowerCase()}`, token.lastIndex);
        const stop = end === -1 ? html.length : end;
        el.appendChild(doc.createTextNode(html.slice(token.lastIndex, stop)));
        token.lastIndex = stop;
      } else if (!VOID.has(el.nodeName) && !all.endsWith('/>')) {
        stack.push(el);
      }
    } else {
      top().appendChild(doc.createTextNode(decode(all)));
    }
  }
  return { body };
}

/** Nodes back as HTML, for assertions. */
export function html(node) {
  return node.childNodes.map((child) => {
    if (child.nodeType === 3) return child.nodeValue.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    if (child.nodeType !== 1) return '';
    const name = child.nodeName.toLowerCase();
    const attrs = [...child.attributes].map(([k, v]) => ` ${k}="${v.replace(/"/g, '&quot;')}"`).join('');
    return name === 'br' ? '<br>' : `<${name}${attrs}>${html(child)}</${name}>`;
  }).join('');
}
