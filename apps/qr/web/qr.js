// Draws a QR code with the PPI logo in the centre (or without it, when the
// member switches "Logo PPI di tengah" off) and the link's domain
// underneath. Pure functions: the page (main.js) turns the result into the
// preview, the PNG and the SVG; the tests decode it again.
//
// QR library: "qr" by paulmillr (npm qr, exact version in package.json, no
// dependencies), used only for the black-and-white module grid. Highest
// error correction ("high", about 30% of the code may be damaged), so the
// logo square, 20% of the code's width (4% of its area, about 6% with its
// white margin), never stops a phone from reading it. tests/unit/qr.test.js and the CI decode
// test (tests/decode) check that every colour, and the code without a logo,
// reads back. Without a logo nothing is cleared: the code is the plain grid
// (same error correction, so the same size either way).

import encodeQR from 'qr';

import { LOGO_SIZE } from './logo.js';

/** Quiet zone around the code, in modules (the QR standard asks for 4). */
export const BORDER = 4;
/** The logo square's share of the code's width. */
export const LOGO_SHARE = 0.2;
/** PNG width to aim for, in pixels. */
const PNG_WIDTH = 1024;
const INK = '#1f2328';
const FONT = 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif';

/**
 * The drawing, in module units: a grid of dark modules (quiet zone
 * included), the white square in the middle where the logo goes, the logo's
 * squares, and the band under the code for the domain.
 * `logo` is parseLogo()'s squares, or null for a code without a logo (then
 * `box` and `logoBox` are null and no module is cleared).
 * Throws if the link does not fit in a QR code (checkLink keeps it short
 * enough).
 */
export function buildQr(link, logo) {
  const grid = encodeQR(link, 'raw', { ecc: 'high', border: BORDER });
  const n = grid.length;
  const size = n - 2 * BORDER;
  const band = Math.max(3, Math.round(n * 0.12));
  if (logo === null) {
    return Object.freeze({
      n, size, dark: grid.map((row) => row.map(Boolean)), box: null, logoBox: null, logo: null, band, width: n, height: n + band,
    });
  }
  if (!Array.isArray(logo)) throw new Error('logo must be squares or null');
  // The logo: exactly LOGO_SHARE of the code's width, centred. The cleared
  // square around it lines up with the module grid: the smallest one that
  // leaves at least half a module of white on each side (same parity as the
  // code's size, so it is centred too).
  const logoSize = size * LOGO_SHARE;
  let box = Math.ceil(logoSize + 1);
  if ((size - box) % 2 !== 0) box += 1;
  const boxStart = BORDER + (size - box) / 2;
  const inBox = (x, y) => x >= boxStart && x < boxStart + box && y >= boxStart && y < boxStart + box;
  const dark = grid.map((row, y) => row.map((on, x) => on && !inBox(x, y)));
  return Object.freeze({
    n,
    size,
    dark,
    box: Object.freeze({ x: boxStart, y: boxStart, size: box }),
    logoBox: Object.freeze({ x: n / 2 - logoSize / 2, y: n / 2 - logoSize / 2, size: logoSize }),
    logo,
    band,
    width: n,
    height: n + band,
  });
}

/** Runs of dark modules per row: [x, y, length]. */
function runs(model) {
  const out = [];
  model.dark.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) { x += 1; continue; }
      const start = x;
      while (x < row.length && row[x]) x += 1;
      out.push([start, y, x - start]);
    }
  });
  return out;
}

const escapeXml = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (value) => String(Math.round(value * 1000) / 1000);

/** Pixels per module for the PNG and the SVG's size. */
export const pixelScale = (model) => Math.max(4, Math.ceil(PNG_WIDTH / model.n));

/** Font size of the domain line, in module units. */
export const fontSize = (model) => model.band * 0.45;

/** The domain's baseline, in module units. */
export const textBaseline = (model) => model.n + model.band * 0.45;

/**
 * The QR image as an SVG file (text). Every value in it is a number from
 * the model, a #rrggbb colour checked by parseLogo, or the domain, escaped.
 */
export function toSvg(model, domain) {
  const scale = pixelScale(model);
  const { box, logoBox } = model;
  const modules = runs(model).map(([x, y, len]) => `M${x} ${y}h${len}v1h-${len}z`).join('');
  const logo = model.logo ? [
    `<rect x="${box.x}" y="${box.y}" width="${box.size}" height="${box.size}" fill="#ffffff"/>`,
    `<svg x="${num(logoBox.x)}" y="${num(logoBox.y)}" width="${num(logoBox.size)}" height="${num(logoBox.size)}" viewBox="0 0 ${LOGO_SIZE} ${LOGO_SIZE}" shape-rendering="crispEdges">`,
    ...model.logo.map((r) => `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="${r.fill}"/>`),
    '</svg>',
  ].join('') : '';
  const font = fontSize(model);
  const room = model.size;
  // Squeeze a long domain into the code's width instead of cutting it.
  const squeeze = domain.length * font * 0.6 > room ? ` textLength="${num(room)}" lengthAdjust="spacingAndGlyphs"` : '';
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${model.width} ${model.height}" width="${model.width * scale}" height="${model.height * scale}">`,
    `<rect width="${model.width}" height="${model.height}" fill="#ffffff"/>`,
    `<path fill="#000000" shape-rendering="crispEdges" d="${modules}"/>`,
    logo,
    `<text x="${num(model.width / 2)}" y="${num(textBaseline(model))}" text-anchor="middle" font-family="${FONT}" font-size="${num(font)}" font-weight="600" fill="${INK}"${squeeze}>${escapeXml(domain)}</text>`,
    '</svg>',
  ].join('');
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/**
 * The QR image as pixels (RGBA), without the domain line (the page writes
 * it with the canvas, the tests do not need it). Logo squares are rounded to
 * whole pixels, so neighbouring squares never leave a seam.
 */
export function rasterise(model, scale = pixelScale(model)) {
  const width = model.width * scale;
  const height = model.height * scale;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const fill = (x0, y0, x1, y1, [r, g, b]) => {
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const i = (y * width + x) * 4;
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
      }
    }
  };
  for (const [x, y, len] of runs(model)) fill(x * scale, y * scale, (x + len) * scale, (y + 1) * scale, [0, 0, 0]);
  if (!model.logo) return { width, height, data };
  const { logoBox } = model;
  const k = (logoBox.size * scale) / LOGO_SIZE;
  const left = logoBox.x * scale;
  const top = logoBox.y * scale;
  for (const r of model.logo) {
    fill(Math.round(left + r.x * k), Math.round(top + r.y * k), Math.round(left + (r.x + r.w) * k), Math.round(top + (r.y + r.h) * k), rgb(r.fill));
  }
  return { width, height, data };
}

/** Draws the domain line on a canvas that already holds rasterise()'s pixels. */
export function drawDomain(context, model, domain, scale = pixelScale(model)) {
  context.fillStyle = INK;
  context.textAlign = 'center';
  context.textBaseline = 'alphabetic';
  context.font = `600 ${Math.round(fontSize(model) * scale)}px ${FONT}`;
  context.fillText(domain, (model.width / 2) * scale, textBaseline(model) * scale, model.size * scale);
}
