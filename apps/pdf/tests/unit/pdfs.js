// Made-up PDFs, JPEGs and PNGs for the unit tests, built in memory. No real
// documents: every page says "A1", "B2" and so on.
import { degrees, PDFDocument, PDFRawStream, StandardFonts } from '@cantoo/pdf-lib';
import { unzlibSync, zlibSync } from 'fflate';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

/** A PDF of `n` pages of 300 x 400 points, each with "<label><n>" on it;
 * `rotate`: { pageNumber: angle }. */
export async function makePdf(label, n, { rotate = {}, encrypt } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= n; i += 1) {
    const page = doc.addPage([300, 400]);
    page.drawText(`${label}${i}`, { x: 30, y: 340, size: 20, font });
    if (rotate[i]) page.setRotation(degrees(rotate[i]));
  }
  if (encrypt) doc.encrypt(encrypt);
  return doc.save();
}

/** The text and /Rotate of every page, read by pdf.js (as a viewer would). */
export async function readPages(bytes) {
  const task = getDocument({ data: bytes.slice(), useWasm: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const pages = [];
    for (let i = 1; i <= doc.numPages; i += 1) {
      const page = await doc.getPage(i);
      const { items } = await page.getTextContent();
      pages.push({
        rotate: page.rotate,
        texts: items.filter((it) => it.str.trim() !== '').map((it) => ({ str: it.str, m: it.transform.map((v) => Math.round(v * 100) / 100) })),
      });
    }
    return pages;
  } finally {
    await task.destroy(); // pdf.js 6: the loading task closes the document
  }
}

/** All content streams of a page, decoded, as text. */
export async function pageContent(bytes, index) {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(index);
  const contents = page.node.Contents();
  const streams = contents?.asArray ? contents.asArray().map((ref) => doc.context.lookup(ref)) : [contents];
  return streams.map((stream) => {
    const raw = stream instanceof PDFRawStream ? stream.getContents() : stream.getUnencodedContents();
    try { // Flate-compressed, or else plain
      return Buffer.from(unzlibSync(raw)).toString('latin1');
    } catch {
      return Buffer.from(raw).toString('latin1');
    }
  }).join('\n');
}

/** A JPEG header that pdf-lib can embed (it reads only the markers):
 * `width` x `height`, 3 colours, optional EXIF orientation, and `pad`
 * bytes of made-up picture data. */
export function fakeJpeg(width, height, { orientation, pad = 16 } = {}) {
  const parts = [[0xff, 0xd8]];
  if (orientation) {
    const tiff = [0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0];
    const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
    parts.push([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body]);
  }
  parts.push([0xff, 0xc0, 0, 17, 8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  parts.push([0xff, 0xda, 0, 12, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 0x3f, 0]);
  parts.push(new Array(pad).fill(0x55), [0xff, 0xd9]);
  return Uint8Array.from(parts.flat());
}

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(Buffer.from(type, 'latin1'), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** A real PNG: `width` x `height`, RGB (or RGBA with `alpha`), with pixels
 * from `pixel(x, y)` → [r, g, b, a]. */
export function makePng(width, height, { alpha = false, pixel = (x, y) => [x % 256, y % 256, (x * y) % 256, 255] } = {}) {
  const channels = alpha ? 4 : 3;
  const raw = new Uint8Array(height * (1 + width * channels));
  for (let y = 0; y < height; y += 1) {
    const row = y * (1 + width * channels);
    for (let x = 0; x < width; x += 1) raw.set(pixel(x, y).slice(0, channels), row + 1 + x * channels);
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr.set([8, alpha ? 6 : 2, 0, 0, 0], 8);
  const parts = [Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlibSync(raw)), chunk('IEND', new Uint8Array(0))];
  return Uint8Array.from(parts.flatMap((p) => [...p]));
}

/** Random-looking but repeatable pixels (they do not compress). */
export function noise(seed = 7) {
  let s = seed >>> 0 || 1;
  return () => { // xorshift32
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return [s & 255, (s >>> 8) & 255, (s >>> 16) & 255, 255];
  };
}
