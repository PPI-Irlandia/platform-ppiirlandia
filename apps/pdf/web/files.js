// Checks for the files a member picks, before anything reads them: kind (by
// the first bytes, never the name or the browser's guess), size limits,
// page ranges ("1-3, 5") and safe download names. No browser APIs here, so
// the unit tests run these exact functions (tests/unit/files.test.js).
//
// The limits keep the work possible on a phone: every file is held in the
// browser's memory while a tool works on it.

import { ERRORS } from './labels.js';

const MB = 1024 * 1024;

/** An error the member should see: `key` names a text in ERRORS
 * (labels.js), `value` fills it in (for example a limit). */
export class OpError extends Error {
  constructor(key, value) {
    super(key);
    this.key = key;
    this.value = value;
  }
}

/** The member's text for an error: OpError's, else ERRORS.failed. */
export function errorText(error) {
  const text = error instanceof OpError ? ERRORS[error.key] : undefined;
  if (typeof text === 'function') return text(error.value);
  return typeof text === 'string' ? text : ERRORS.failed;
}

export const LIMITS = Object.freeze({
  pdfBytes: 50 * MB, // one PDF
  totalBytes: 100 * MB, // all files of one task together
  mergeFiles: 20, // "Gabung PDF"
  pages: 500, // pages in one PDF
  imageBytes: 20 * MB, // one JPG or PNG
  images: 50, // "JPG/PNG ke PDF"
  pngPages: 100, // "PDF ke PNG", per run
  ranges: 100, // "1-3, 4-6, …" parts in one entry
  watermark: 60, // characters of watermark text
  startNumber: 9999, // highest first page number
});

/** The kind of a file from its first bytes: 'pdf', 'jpeg', 'png' or null.
 * A PDF may have a few bytes before "%PDF-" (the PDF standard allows up to
 * 1024), as PDF readers accept. */
export function sniff(head) {
  const b = head instanceof Uint8Array ? head : new Uint8Array(head);
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length >= 8 && png.every((v, i) => b[i] === v)) return 'png';
  const end = Math.min(b.length, 1024) - 5;
  for (let i = 0; i <= end; i += 1) {
    if (b[i] === 0x25 && b[i + 1] === 0x50 && b[i + 2] === 0x44 && b[i + 3] === 0x46 && b[i + 4] === 0x2d) return 'pdf';
  }
  return null;
}

/**
 * Checks a new set of files for a tool before they are read.
 * `files`: [{ name, size }]; `kind`: 'pdf' or 'image'; `max`: how many at
 * most; `already`: bytes of files picked before. Returns the error text or
 * '' when the set is fine. Kind (first bytes) is checked once read.
 */
export function checkSizes(files, { kind, max, already = 0 }) {
  if (files.length > max) return kind === 'pdf' ? ERRORS.tooManyPdf(max) : ERRORS.tooManyImages(max);
  const each = kind === 'pdf' ? LIMITS.pdfBytes : LIMITS.imageBytes;
  for (const file of files) {
    if (file.size === 0) return ERRORS.empty;
    if (file.size > each) return kind === 'pdf' ? ERRORS.pdfTooBig : ERRORS.imageTooBig;
  }
  const total = files.reduce((sum, f) => sum + f.size, already);
  if (total > LIMITS.totalBytes) return ERRORS.totalTooBig;
  return '';
}

/**
 * "1-3, 5, 8-10" for a PDF of `pages` pages, as [[1, 3], [5, 5], [8, 10]].
 * Returns { ranges } or { error } (a text for the member).
 */
export function parseRanges(text, pages) {
  const parts = String(text ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '');
  if (parts.length === 0) return { error: ERRORS.rangesEmpty };
  if (parts.length > LIMITS.ranges) return { error: ERRORS.rangesTooMany(LIMITS.ranges) };
  const ranges = [];
  for (const part of parts) {
    const m = /^(\d{1,5})(?:\s*[-–]\s*(\d{1,5}))?$/.exec(part);
    if (!m) return { error: ERRORS.rangeFormat(part) };
    const from = Number(m[1]);
    const to = m[2] === undefined ? from : Number(m[2]);
    if (from < 1 || to < 1 || from > pages || to > pages) return { error: ERRORS.rangeOutside(part, pages) };
    if (from > to) return { error: ERRORS.rangeBackwards(part) };
    ranges.push([from, to]);
  }
  return { ranges };
}

/** The page numbers (1-based, in order, no repeats) the ranges cover. */
export function pagesOf(ranges) {
  const seen = new Set();
  for (const [from, to] of ranges) for (let p = from; p <= to; p += 1) seen.add(p);
  return [...seen];
}

/**
 * A safe base for download names from the member's file name: the name
 * without its extension, letters (any language), digits, spaces, "-", "_"
 * and "." only, at most 60 characters; "dokumen" when nothing is left.
 */
export function baseName(name) {
  const stem = String(name ?? '').replace(/\.[A-Za-z0-9]{1,5}$/, '');
  const clean = stem
    .normalize('NFC')
    .replace(/[^\p{L}\p{N} ._-]+/gu, '-')
    .replace(/[\s]+/g, ' ')
    .replace(/-{2,}/g, '-')
    .replace(/^[\s.-]+|[\s.-]+$/g, '')
    .slice(0, 60)
    .replace(/[\s.-]+$/g, '');
  return clean || 'dokumen';
}

/** "12,3 MB", "850 KB" (Indonesian decimal comma). */
export function formatSize(bytes) {
  if (bytes >= MB) return `${(bytes / MB).toFixed(1).replace('.', ',')} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * The orientation tag (1-8) of a JPEG's EXIF data, or 1. Phones save photos
 * sideways with this tag; a PDF has no such tag, so the picture is turned
 * when it is placed (ops.js).
 */
export function jpegOrientation(bytes) {
  const b = bytes;
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return 1;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return 1;
    const marker = b[i + 1];
    if (marker === 0xda || marker === 0xd9) return 1; // image data: no EXIF before it
    const length = (b[i + 2] << 8) | b[i + 3];
    if (length < 2) return 1;
    const start = i + 4;
    if (marker === 0xe1 && start + 14 <= b.length
      && b[start] === 0x45 && b[start + 1] === 0x78 && b[start + 2] === 0x69 && b[start + 3] === 0x66 && b[start + 4] === 0 && b[start + 5] === 0) {
      const tiff = start + 6;
      const little = b[tiff] === 0x49 && b[tiff + 1] === 0x49;
      if (!little && !(b[tiff] === 0x4d && b[tiff + 1] === 0x4d)) return 1;
      const u16 = (at) => (little ? b[at] | (b[at + 1] << 8) : (b[at] << 8) | b[at + 1]);
      const u32 = (at) => (little
        ? (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16)) + b[at + 3] * 0x1000000
        : b[at] * 0x1000000 + ((b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]));
      const end = Math.min(b.length, start + length - 2);
      const ifd = tiff + u32(tiff + 4);
      if (ifd + 2 > end) return 1;
      const count = u16(ifd);
      for (let n = 0; n < count; n += 1) {
        const entry = ifd + 2 + n * 12;
        if (entry + 12 > end) return 1;
        if (u16(entry) === 0x0112) {
          const value = u16(entry + 8);
          return value >= 1 && value <= 8 ? value : 1;
        }
      }
      return 1;
    }
    i = start + length - 2;
  }
  return 1;
}
