// The PDF work of every tool, with @cantoo/pdf-lib (a maintained fork of
// pdf-lib). Bytes in, bytes out (Uint8Array): no browser APIs here except
// the image re-encoder that "Kompres PDF" is given, so the unit tests run
// these exact functions on made-up PDFs (tests/unit/ops.test.js).
//
// Errors the member should see are thrown as OpError with a key of ERRORS
// (labels.js); anything else becomes ERRORS.failed in main.js.
//
// Drawing on an existing page (numbers, watermark, signature): pdf-lib adds
// its drawing after the page's own content, which may leave the graphics
// state changed (moved, scaled, coloured). isolate() puts the old content
// between "q" and "Q" first, so the new drawing starts from a clean state.
// Positions are in "visual" points: measured from the top-left corner of the
// page as a viewer shows it, after the page's /Rotate and CropBox.

import {
  EncryptedPDFError,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  StandardFonts,
  concatTransformationMatrix,
  degrees,
  drawObject,
  popGraphicsState,
  pushGraphicsState,
  rgb,
} from '@cantoo/pdf-lib';
import { unzlibSync } from 'fflate';

import { LIMITS, OpError, jpegOrientation } from './files.js';

export { OpError };

const OPTIONS = Object.freeze({ updateMetadata: false });

/**
 * Reads a PDF. A PDF that needs a password to open is refused. A PDF
 * locked only against changes (an "owner password", no password to open)
 * opens like any viewer opens it; its pages are copied into a new,
 * unlocked PDF, because pdf-lib cannot write into the locked file.
 */
export async function openPdf(bytes) {
  let doc;
  try {
    doc = await PDFDocument.load(bytes, OPTIONS);
  } catch (error) {
    if (!(error instanceof EncryptedPDFError)) throw new OpError('damaged');
    let locked;
    try {
      locked = await PDFDocument.load(bytes, { ...OPTIONS, password: '' });
    } catch {
      throw new OpError('password');
    }
    doc = await PDFDocument.create(OPTIONS);
    for (const page of await doc.copyPages(locked, locked.getPageIndices())) doc.addPage(page);
  }
  let pages = 0;
  try {
    pages = doc.getPageCount();
  } catch {
    // no page tree: not a readable PDF
  }
  if (pages === 0) throw new OpError('damaged');
  if (pages > LIMITS.pages) throw new OpError('tooManyPages', LIMITS.pages);
  return doc;
}

/** The page count, or an OpError (used when a file is picked). */
export async function countPages(bytes) {
  return (await openPdf(bytes)).getPageCount();
}

const save = (doc) => doc.save({ updateFieldAppearances: false });

/** A new PDF with the given pages (0-based) of `source`, in that order. */
async function pick(source, indices, rotations) {
  const doc = await PDFDocument.create(OPTIONS);
  const pages = await doc.copyPages(source, indices);
  pages.forEach((page, i) => {
    if (rotations && rotations[i]) page.setRotation(degrees(normal(page.getRotation().angle + rotations[i])));
    doc.addPage(page);
  });
  return save(doc);
}

const normal = (angle) => ((Math.round(angle / 90) * 90) % 360 + 360) % 360;

/** "Gabung PDF": the files' pages one after the other. */
export async function merge(files) {
  const doc = await PDFDocument.create(OPTIONS);
  for (const bytes of files) {
    const source = await openPdf(bytes);
    for (const page of await doc.copyPages(source, source.getPageIndices())) doc.addPage(page);
  }
  return save(doc);
}

/** "Pisah PDF": one PDF per range ([[1, 3], [5, 5]], 1-based). */
export async function split(bytes, ranges) {
  const source = await openPdf(bytes);
  const out = [];
  for (const [from, to] of ranges) {
    const indices = [];
    for (let p = from; p <= to; p += 1) indices.push(p - 1);
    out.push(await pick(source, indices));
  }
  return out;
}

/**
 * "Atur halaman": `items` is the new page list, [{ index, turn }]: the
 * 0-based page of the original and how far to turn it clockwise (0, 90, 180
 * or 270). Pages left out are deleted.
 */
export async function organize(bytes, items) {
  if (items.length === 0) throw new OpError('noPagesLeft');
  const source = await openPdf(bytes);
  return pick(source, items.map((it) => it.index), items.map((it) => normal(it.turn)));
}

// ---- Positions on a page as it is shown -----------------------------------

/** The page as a viewer shows it: its width and height and at(u, v), which
 * turns a visual point (from the top-left) into PDF coordinates. */
export function visualFrame(page) {
  const box = page.getCropBox();
  const r = normal(page.getRotation().angle);
  const x0 = box.x;
  const y0 = box.y;
  const x1 = box.x + box.width;
  const y1 = box.y + box.height;
  const sideways = r === 90 || r === 270;
  return {
    r,
    width: sideways ? box.height : box.width,
    height: sideways ? box.width : box.height,
    at(u, v) {
      if (r === 0) return { x: x0 + u, y: y1 - v };
      if (r === 90) return { x: x0 + v, y: y0 + u };
      if (r === 180) return { x: x1 - u, y: y0 + v };
      return { x: x1 - v, y: y1 - u };
    },
  };
}

/** Puts the page's own content between q and Q (see the top of the file). */
function isolate(page) {
  const node = page.node;
  const contents = node.get(PDFName.of('Contents'));
  if (!contents) return;
  const context = page.doc.context;
  const start = context.register(context.contentStream([pushGraphicsState()]));
  const end = context.register(context.contentStream([popGraphicsState()]));
  if (!node.wrapContentStreams(start, end)) node.set(PDFName.of('Contents'), context.obj([start, contents, end]));
}

// ---- "JPG/PNG ke PDF" -----------------------------------------------------

export const A4 = Object.freeze({ width: 595.28, height: 841.89, margin: 36 });
const MAX_PAGE = 14_400; // the largest page size PDF readers accept

// How a JPEG's EXIF orientation (1-8) maps the stored picture (s, t in
// 0..1, t up) into its box (p, q): p = a*s + b*t + c, q = d*s + e*t + f.
const ORIENT = Object.freeze({
  1: [1, 0, 0, 0, 1, 0],
  2: [-1, 0, 1, 0, 1, 0],
  3: [-1, 0, 1, 0, -1, 1],
  4: [1, 0, 0, 0, -1, 1],
  5: [0, -1, 1, -1, 0, 1],
  6: [0, 1, 0, -1, 0, 1],
  7: [0, 1, 0, 1, 0, 0],
  8: [0, -1, 1, 1, 0, 0],
});

/**
 * One page per picture. `images`: [{ kind: 'jpeg'|'png', bytes }];
 * `size`: 'image' (the page is the picture, 1 pixel = 1 point) or 'a4'
 * (portrait or landscape like the picture, fitted inside a margin).
 */
export async function imagesToPdf(images, size) {
  const doc = await PDFDocument.create(OPTIONS);
  for (const { kind, bytes } of images) {
    let image;
    try {
      image = kind === 'jpeg' ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
    } catch {
      throw new OpError('badImage');
    }
    const orientation = kind === 'jpeg' ? jpegOrientation(bytes) : 1;
    const turned = orientation >= 5;
    let w = turned ? image.height : image.width;
    let h = turned ? image.width : image.height;
    let page;
    let x;
    let y;
    if (size === 'a4') {
      const landscape = w > h;
      const pw = landscape ? A4.height : A4.width;
      const ph = landscape ? A4.width : A4.height;
      const fit = Math.min((pw - 2 * A4.margin) / w, (ph - 2 * A4.margin) / h);
      w *= fit;
      h *= fit;
      page = doc.addPage([pw, ph]);
      x = (pw - w) / 2;
      y = (ph - h) / 2;
    } else {
      const fit = Math.min(1, MAX_PAGE / w, MAX_PAGE / h);
      w *= fit;
      h *= fit;
      page = doc.addPage([w, h]);
      x = 0;
      y = 0;
    }
    const [a, b, c, d, e, f] = ORIENT[orientation];
    const name = page.node.newXObject('Image', image.ref);
    page.pushOperators(
      pushGraphicsState(),
      concatTransformationMatrix(w * a, h * d, w * b, h * e, x + w * c, y + h * f),
      drawObject(name),
      popGraphicsState(),
    );
  }
  return save(doc);
}

// ---- "Nomor halaman" -------------------------------------------------------

export const NUMBER_STYLE = Object.freeze({ size: 11, margin: 24, color: rgb(0.2, 0.2, 0.2) });
export const POSITIONS = Object.freeze(['bottom-center', 'bottom-right', 'bottom-left', 'top-center', 'top-right', 'top-left']);

/**
 * `position`: one of POSITIONS; `format`: 'plain' ("3") or 'total'
 * ("3 / 12"); `start`: the first number; `skipFirst`: the first page gets
 * no number and the second page shows `start`.
 */
export async function addPageNumbers(bytes, { position, format, start, skipFirst }) {
  if (!POSITIONS.includes(position)) throw new Error('unknown position');
  const doc = await openPdf(bytes);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const { size, margin, color } = NUMBER_STYLE;
  const pages = doc.getPages();
  const numbered = pages.length - (skipFirst ? 1 : 0);
  const last = start + numbered - 1;
  const cap = font.heightAtSize(size, { descender: false }) * 0.75;
  const [vertical, horizontal] = position.split('-');
  pages.forEach((page, i) => {
    if (skipFirst && i === 0) return;
    const n = start + i - (skipFirst ? 1 : 0);
    const label = format === 'total' ? `${n} / ${last}` : String(n);
    const frame = visualFrame(page);
    const tw = font.widthOfTextAtSize(label, size);
    const u = horizontal === 'left' ? margin : horizontal === 'right' ? frame.width - margin - tw : (frame.width - tw) / 2;
    const v = vertical === 'top' ? margin + cap : frame.height - margin;
    const { x, y } = frame.at(u, v);
    isolate(page);
    page.drawText(label, { x, y, size, font, color, rotate: degrees(frame.r) });
  });
  return save(doc);
}

// ---- "Watermark teks" ------------------------------------------------------

export const WATERMARK = Object.freeze({
  sizes: Object.freeze({ small: 0.4, medium: 0.6, large: 0.8 }), // share of the page width or diagonal
  color: rgb(0.5, 0.5, 0.5),
});

/** True if Helvetica (WinAnsi) can write every character of `text`. */
export async function latinOnly(text) {
  const doc = await PDFDocument.create(OPTIONS);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const set = new Set(font.getCharacterSet());
  return [...text].every((ch) => set.has(ch.codePointAt(0)));
}

/**
 * `text`: 1-60 Latin characters; `size`: 'small'|'medium'|'large';
 * `opacity`: 0.05-1; `diagonal`: true for 45 degrees, false for level.
 * Grey, in the middle of every page.
 */
export async function addWatermark(bytes, { text, size, opacity, diagonal }) {
  const clean = String(text).trim();
  if (clean === '') throw new OpError('watermarkEmpty');
  if (!(await latinOnly(clean))) throw new OpError('watermarkLatin');
  const share = WATERMARK.sizes[size];
  if (!share) throw new Error('unknown size');
  const alpha = Math.min(1, Math.max(0.05, Number(opacity)));
  const doc = await openPdf(bytes);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const unit = font.widthOfTextAtSize(clean, 1);
  const theta = diagonal ? 45 : 0;
  const rad = (theta * Math.PI) / 180;
  for (const page of doc.getPages()) {
    const frame = visualFrame(page);
    const span = diagonal ? Math.hypot(frame.width, frame.height) : frame.width;
    const fontSize = Math.max(6, Math.min((share * span) / unit, Math.min(frame.width, frame.height) / 4));
    const tw = unit * fontSize;
    const cap = fontSize * 0.72;
    // Start of the text so that its middle sits on the page's middle, in a
    // y-up version of the visual frame, then back to visual (v down).
    const cx = frame.width / 2 - (tw / 2) * Math.cos(rad) + (cap / 2) * Math.sin(rad);
    const cy = frame.height / 2 - (tw / 2) * Math.sin(rad) - (cap / 2) * Math.cos(rad);
    const { x, y } = frame.at(cx, frame.height - cy);
    isolate(page);
    page.drawText(clean, { x, y, size: fontSize, font, color: WATERMARK.color, opacity: alpha, rotate: degrees(frame.r + theta) });
  }
  return save(doc);
}

// ---- "Tanda tangan" --------------------------------------------------------

/**
 * Puts a PNG (the drawn signature) on one page. `index`: 0-based page;
 * `box`: { u, v, w, h } in visual points from the page's top-left.
 */
export async function placeSignature(bytes, { index, png, box }) {
  const doc = await openPdf(bytes);
  const page = doc.getPage(index);
  const image = await doc.embedPng(png);
  const frame = visualFrame(page);
  const { x, y } = frame.at(box.u, box.v + box.h);
  isolate(page);
  page.drawImage(image, { x, y, width: box.w, height: box.h, rotate: degrees(frame.r) });
  return save(doc);
}

/** The visual size of each page, for the signature preview. */
export async function pageSizes(bytes) {
  const doc = await openPdf(bytes);
  return doc.getPages().map((page) => {
    const { width, height } = visualFrame(page);
    return { width, height };
  });
}

// ---- "Kompres PDF" ---------------------------------------------------------

export const COMPRESS = Object.freeze({
  minBytes: 200 * 1024, // pictures smaller than this and...
  maxSide: 2000, // ...no wider or taller than this are left alone
});

const name = (dict, key) => {
  const value = dict.lookup(PDFName.of(key));
  return value instanceof PDFName ? value.decodeText() : undefined;
};
const number = (dict, key) => {
  const value = dict.lookup(PDFName.of(key));
  return value instanceof PDFNumber ? value.asNumber() : undefined;
};

/** 'jpeg' or 'flate' for a filter the browser can read back, else null. */
function filterOf(dict) {
  const value = dict.lookup(PDFName.of('Filter'));
  let filter = value;
  if (value instanceof PDFArray) {
    if (value.size() !== 1) return null;
    filter = value.lookup(0);
  }
  if (!(filter instanceof PDFName)) return null;
  if (filter.decodeText() === 'DCTDecode') return 'jpeg';
  if (filter.decodeText() === 'FlateDecode') return 'flate';
  return null;
}

/** Colour channels (1 grey, 3 RGB) for plain colour spaces, else null
 * (CMYK, palettes, spot colours and the rest are left alone). */
function channelsOf(dict) {
  const space = dict.lookup(PDFName.of('ColorSpace'));
  if (space instanceof PDFName) {
    return { DeviceRGB: 3, DeviceGray: 1 }[space.decodeText()] ?? null;
  }
  if (space instanceof PDFArray && space.size() === 2 && space.lookup(0) instanceof PDFName && space.lookup(0).decodeText() === 'ICCBased') {
    const profile = space.lookup(1);
    const n = profile?.dict instanceof PDFDict ? number(profile.dict, 'N') : undefined;
    return n === 1 || n === 3 ? n : null;
  }
  return null;
}

/**
 * Pictures worth making smaller: plain RGB or grey JPEG or 8-bit Flate
 * pictures, bigger than COMPRESS.minBytes or wider than COMPRESS.maxSide,
 * that are not masks or used as one, and have no Decode or Mask entry.
 */
export function findPictures(doc) {
  const objects = doc.context.enumerateIndirectObjects();
  const masks = new Set();
  for (const [, object] of objects) {
    if (object instanceof PDFRawStream && name(object.dict, 'Subtype') === 'Image') {
      const mask = object.dict.get(PDFName.of('SMask'));
      if (mask instanceof PDFRef) masks.add(mask.toString());
    }
  }
  const found = [];
  for (const [ref, object] of objects) {
    if (!(object instanceof PDFRawStream)) continue;
    const dict = object.dict;
    if (name(dict, 'Subtype') !== 'Image' || masks.has(ref.toString())) continue;
    if (dict.has(PDFName.of('ImageMask')) || dict.has(PDFName.of('Mask')) || dict.has(PDFName.of('Decode')) || dict.has(PDFName.of('SMaskInData'))) continue;
    const kind = filterOf(dict);
    const channels = channelsOf(dict);
    const width = number(dict, 'Width');
    const height = number(dict, 'Height');
    if (!kind || !channels || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) continue;
    // A JPEG with an EXIF turn: PDF readers ignore the tag, browsers apply
    // it, so a re-encoded copy could come out turned. Left alone.
    if (kind === 'jpeg' && jpegOrientation(object.getContents()) !== 1) continue;
    if (kind === 'flate') {
      if (number(dict, 'BitsPerComponent') !== 8) continue;
      const parms = dict.lookup(PDFName.of('DecodeParms'));
      const predictor = parms instanceof PDFDict ? number(parms, 'Predictor') : undefined;
      if (parms !== undefined && !(parms instanceof PDFDict && (predictor === undefined || predictor === 1))) continue;
    }
    const size = object.getContents().length;
    if (size <= COMPRESS.minBytes && Math.max(width, height) <= COMPRESS.maxSide) continue;
    found.push({ ref, stream: object, kind, channels, width, height, size });
  }
  return found;
}

/**
 * Makes large pictures smaller. `reencode(picture)` turns
 *   { kind: 'jpeg', bytes, width, height } or
 *   { kind: 'pixels', data, channels, width, height }
 * into { bytes, width, height } (an RGB JPEG at most COMPRESS.maxSide
 * wide and tall) or null; the browser's version is in render.js. A picture
 * is replaced only if the new one is smaller; the PDF is returned only if
 * it got smaller. Returns { bytes, changed } (changed = pictures replaced),
 * or throws OpError('notSmaller').
 */
export async function compress(bytes, reencode) {
  const doc = await openPdf(bytes);
  let changed = 0;
  for (const picture of findPictures(doc)) {
    let input;
    try {
      const raw = picture.stream.getContents();
      if (picture.kind === 'jpeg') {
        input = { kind: 'jpeg', bytes: raw, width: picture.width, height: picture.height };
      } else {
        const data = unzlibSync(raw);
        if (data.length < picture.width * picture.height * picture.channels) continue;
        input = { kind: 'pixels', data, channels: picture.channels, width: picture.width, height: picture.height };
      }
    } catch {
      continue; // a picture the browser could not read stays as it is
    }
    const result = await reencode(input).catch(() => null);
    if (!result || !(result.bytes instanceof Uint8Array) || result.bytes.length >= picture.size) continue;
    const dict = picture.stream.dict;
    dict.set(PDFName.of('Filter'), PDFName.of('DCTDecode'));
    dict.set(PDFName.of('Width'), PDFNumber.of(result.width));
    dict.set(PDFName.of('Height'), PDFNumber.of(result.height));
    dict.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'));
    dict.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8));
    dict.delete(PDFName.of('DecodeParms'));
    picture.stream.updateContents(result.bytes);
    changed += 1;
  }
  const out = await save(doc);
  if (out.length >= bytes.length) throw new OpError('notSmaller');
  return { bytes: out, changed };
}
