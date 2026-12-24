// The PPI 8-bit logo in the centre of each QR code: which colours, which one
// comes next, and how a logo file becomes plain squares.
//
// The logo files are assets/brand/ppi-8bit-<colour>.svg (64 x 64 pixel art,
// served by this app at /brand/). They are never put into the page or the
// QR image as they are: parseLogo() reads only squares (x, y, width, height
// and a #rrggbb colour) and refuses anything else, and the QR image is drawn
// again from those numbers (qr.js). The server runs the same check at start.

/** The 10 logo colours (assets/brand): not sky-blue (the favicon) and not transparent. */
export const COLOURS = Object.freeze([
  'coral', 'tangerine', 'sunshine', 'lime', 'mint', 'teal', 'indigo', 'violet', 'magenta', 'pink',
]);

export const FAVICON = 'ppi-8bit-sky-blue';
export const logoName = (colour) => `ppi-8bit-${colour}`;
export const logoPath = (colour) => `/brand/${logoName(colour)}.svg`;

export const isColour = (value) => COLOURS.includes(value);

/**
 * A random colour, never `previous` (so two QR codes in a row never share a
 * colour). `random(n)` returns a whole number from 0 to n - 1.
 */
export function pickColour(previous, random) {
  const choices = COLOURS.filter((c) => c !== previous);
  const index = random(choices.length);
  if (!Number.isInteger(index) || index < 0 || index >= choices.length) throw new Error('random out of range');
  return choices[index];
}

/** A fair whole number from 0 to n - 1 from the browser's crypto random source. */
export function cryptoRandom(n) {
  const limit = Math.floor(0x1_0000_0000 / n) * n;
  const buffer = new Uint32Array(1);
  for (;;) {
    globalThis.crypto.getRandomValues(buffer);
    if (buffer[0] < limit) return buffer[0] % n;
  }
}

export const LOGO_SIZE = 64;
const MAX_LOGO_BYTES = 40_000;
const ROOT = /^\s*(?:<\?xml[^>]*\?>\s*)?<svg((?:\s+[a-zA-Z:-]+="[^"<>]*")*)\s*>/;
const RECT = /\s*<rect((?:\s+[a-z-]+="[^"<>]*")*)\s*\/>/y;
const ATTRIBUTE = /\s+([a-zA-Z:-]+)="([^"<>]*)"/g;
const ROOT_ATTRIBUTES = new Set(['xmlns', 'viewBox', 'width', 'height', 'shape-rendering']);
const COLOUR = /^#[0-9a-f]{6}$/i;

function attributes(text) {
  const out = new Map();
  for (const [, name, value] of text.matchAll(ATTRIBUTE)) {
    if (out.has(name)) throw new Error(`attribute ${name} twice`);
    out.set(name, value);
  }
  return out;
}

function coordinate(value, fallback) {
  if (value === undefined) return fallback;
  if (!/^\d{1,2}$/.test(value) || Number(value) > LOGO_SIZE) throw new Error('coordinate out of range');
  return Number(value);
}

/**
 * The logo as squares on a 64 x 64 grid: [{ x, y, w, h, fill }]. The first
 * square is the full background, so the logo is an opaque square. Throws
 * if the file holds anything but such squares.
 */
export function parseLogo(text) {
  if (typeof text !== 'string' || text.length > MAX_LOGO_BYTES) throw new Error('logo file too large');
  const root = ROOT.exec(text);
  if (!root) throw new Error('logo file must start with <svg>');
  const rootAttributes = attributes(root[1]);
  for (const name of rootAttributes.keys()) {
    if (!ROOT_ATTRIBUTES.has(name)) throw new Error(`logo <svg> attribute ${name} not allowed`);
  }
  if (rootAttributes.get('xmlns') !== 'http://www.w3.org/2000/svg' || rootAttributes.get('viewBox') !== `0 0 ${LOGO_SIZE} ${LOGO_SIZE}`) {
    throw new Error('logo must be an SVG with viewBox 0 0 64 64');
  }
  const rects = [];
  RECT.lastIndex = root[0].length;
  for (;;) {
    const start = RECT.lastIndex;
    const match = RECT.exec(text);
    if (!match) {
      RECT.lastIndex = 0;
      if (!/^\s*<\/svg>\s*$/.test(text.slice(start))) throw new Error('logo may contain only <rect/> squares');
      break;
    }
    const a = attributes(match[1]);
    for (const name of a.keys()) {
      if (!['x', 'y', 'width', 'height', 'fill'].includes(name)) throw new Error(`logo <rect> attribute ${name} not allowed`);
    }
    const rect = {
      x: coordinate(a.get('x'), 0),
      y: coordinate(a.get('y'), 0),
      w: coordinate(a.get('width'), undefined),
      h: coordinate(a.get('height'), undefined),
      fill: (a.get('fill') ?? '').toLowerCase(),
    };
    if (rect.w === undefined || rect.h === undefined || rect.w === 0 || rect.h === 0
      || rect.x + rect.w > LOGO_SIZE || rect.y + rect.h > LOGO_SIZE || !COLOUR.test(rect.fill)) {
      throw new Error('logo <rect> needs width, height and a #rrggbb fill inside 64 x 64');
    }
    rects.push(Object.freeze(rect));
  }
  const [first] = rects;
  if (!first || first.x !== 0 || first.y !== 0 || first.w !== LOGO_SIZE || first.h !== LOGO_SIZE) {
    throw new Error('logo must start with a full 64 x 64 background square');
  }
  return Object.freeze(rects);
}
