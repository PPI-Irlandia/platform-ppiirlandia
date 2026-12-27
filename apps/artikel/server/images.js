// Checks an uploaded photo before it goes into the bucket.
//
// The browser already made it smaller (at most 1600 px a side) and drew it
// again on a canvas, which drops the camera data (EXIF), the location (GPS)
// and any other metadata (web/images.js). This file does not trust that: it
// reads the file's own structure, not its name or the type the browser
// claims, and accepts only
//   - JPEG, PNG or WebP, the type matching the request's Content-Type
//   - at most MAX_BYTES and 1 to MAX_SIDE pixels a side
//   - no metadata blocks at all: JPEG APP1 (EXIF, XMP), comments, other
//     APPn blocks except JFIF, an ICC colour profile and Adobe's colour
//     flag; PNG text, time and EXIF chunks; WebP EXIF, XMP and animation.
// Anything it does not know is refused, never skipped.

import { crc32 } from 'node:zlib';

export const MAX_BYTES = 2 * 1024 * 1024;
export const MAX_SIDE = 1600;
export const IMAGE_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp']);

export class ImageError extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

const fail = (reason) => { throw new ImageError(reason); };

function size(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) fail('size');
  if (width > MAX_SIDE || height > MAX_SIDE) fail('too_big');
  return { width, height };
}

// JPEG markers: start of frame (dimensions), with or without arithmetic
// coding. C4 (DHT), C8 (reserved) and CC (DAC) are not frames.
const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
// Tables and settings with no content of their own.
const JPEG_TABLES = new Set([0xdb, 0xc4, 0xdd, 0xcc]);

function startsWith(buf, offset, text) {
  return buf.length >= offset + text.length && buf.toString('latin1', offset, offset + text.length) === text;
}

export function checkJpeg(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) fail('not_jpeg');
  let pos = 2;
  let dims = null;
  let scans = 0;
  for (;;) {
    if (pos >= buf.length || buf[pos] !== 0xff) fail('jpeg_structure');
    while (pos < buf.length && buf[pos] === 0xff) pos += 1;
    if (pos >= buf.length) fail('jpeg_structure');
    const marker = buf[pos];
    pos += 1;
    if (marker === 0xd9) {
      // End of image: the file must end here, with nothing hidden after it.
      if (!dims || scans === 0) fail('jpeg_structure');
      if (pos !== buf.length) fail('jpeg_trailing');
      return { mime: 'image/jpeg', ...dims };
    }
    if (pos + 2 > buf.length) fail('jpeg_structure');
    const length = buf.readUInt16BE(pos);
    if (length < 2 || pos + length > buf.length) fail('jpeg_structure');
    const start = pos + 2;
    const end = pos + length;
    if (marker === 0xe0) {
      if (!startsWith(buf, start, 'JFIF\0')) fail('metadata');
    } else if (marker === 0xe2) {
      if (!startsWith(buf, start, 'ICC_PROFILE\0')) fail('metadata');
    } else if (marker === 0xee) {
      if (!startsWith(buf, start, 'Adobe')) fail('metadata');
    } else if (SOF.has(marker)) {
      if (dims || length < 8) fail('jpeg_structure');
      dims = size(buf.readUInt16BE(start + 3), buf.readUInt16BE(start + 1));
    } else if (marker === 0xda) {
      if (!dims) fail('jpeg_structure');
      scans += 1;
      // The compressed data after the scan header runs to the next marker
      // that is not a stuffed 0xFF00 or a restart marker (RST0-7).
      pos = end;
      for (;;) {
        if (pos + 1 >= buf.length) fail('jpeg_structure');
        if (buf[pos] === 0xff) {
          const next = buf[pos + 1];
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
            pos += 2;
            continue;
          }
          if (next === 0xff) {
            pos += 1;
            continue;
          }
          break;
        }
        pos += 1;
      }
      continue;
    } else if (!JPEG_TABLES.has(marker)) {
      // APP1 (EXIF, XMP), the other APPn blocks, comments (FE) and anything
      // unknown.
      fail('metadata');
    }
    pos = end;
  }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Image data, colours and pixel size only. Never tEXt, zTXt, iTXt (text),
// tIME, eXIf, animation (acTL, fcTL, fdAT) or an unknown chunk.
const PNG_CHUNKS = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'cHRM', 'gAMA', 'iCCP', 'sBIT', 'sRGB', 'pHYs', 'bKGD', 'cICP']);

export function checkPng(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) fail('not_png');
  let pos = 8;
  let dims = null;
  let data = false;
  for (;;) {
    if (pos + 12 > buf.length) fail('png_structure');
    const length = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    if (length > buf.length || pos + 12 + length > buf.length) fail('png_structure');
    const body = buf.subarray(pos + 8, pos + 8 + length);
    if (crc32(buf.subarray(pos + 4, pos + 8 + length)) !== buf.readUInt32BE(pos + 8 + length)) fail('png_structure');
    if (!PNG_CHUNKS.has(type)) fail('metadata');
    if ((pos === 8) !== (type === 'IHDR')) fail('png_structure');
    if (type === 'IHDR') {
      if (length !== 13 || body[10] !== 0 || body[11] !== 0 || body[12] > 1) fail('png_structure');
      dims = size(body.readUInt32BE(0), body.readUInt32BE(4));
    }
    if (type === 'IDAT') data = true;
    pos += 12 + length;
    if (type === 'IEND') {
      if (length !== 0 || !data) fail('png_structure');
      if (pos !== buf.length) fail('png_trailing');
      return { mime: 'image/png', ...dims };
    }
  }
}

// VP8X flags: animation, XMP, EXIF.
const VP8X_ANIMATION = 0x02;
const VP8X_XMP = 0x04;
const VP8X_EXIF = 0x08;

export function checkWebp(buf) {
  if (buf.length < 20 || !startsWith(buf, 0, 'RIFF') || !startsWith(buf, 8, 'WEBP')) fail('not_webp');
  if (buf.readUInt32LE(4) + 8 !== buf.length) fail('webp_structure');
  let pos = 12;
  let dims = null;
  let extended = false;
  let image = false;
  while (pos < buf.length) {
    if (pos + 8 > buf.length) fail('webp_structure');
    const type = buf.toString('latin1', pos, pos + 4);
    const length = buf.readUInt32LE(pos + 4);
    const body = buf.subarray(pos + 8, pos + 8 + length);
    if (body.length !== length) fail('webp_structure');
    const first = pos === 12;
    if (type === 'VP8X') {
      if (!first || length < 10) fail('webp_structure');
      if (body[0] & (VP8X_ANIMATION | VP8X_XMP | VP8X_EXIF)) fail('metadata');
      extended = true;
      dims = size(body.readUIntLE(4, 3) + 1, body.readUIntLE(7, 3) + 1);
    } else if (type === 'VP8 ' || type === 'VP8L') {
      if (image || (!first && !extended)) fail('webp_structure');
      image = true;
      let own;
      if (type === 'VP8 ') {
        if (length < 10 || body[3] !== 0x9d || body[4] !== 0x01 || body[5] !== 0x2a) fail('webp_structure');
        own = size(body.readUInt16LE(6) & 0x3fff, body.readUInt16LE(8) & 0x3fff);
      } else {
        if (length < 5 || body[0] !== 0x2f) fail('webp_structure');
        const bits = body.readUInt32LE(1);
        own = size((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
      }
      if (dims && (dims.width !== own.width || dims.height !== own.height)) fail('webp_structure');
      dims = own;
    } else if (type === 'ICCP' || type === 'ALPH') {
      if (!extended || image) fail('webp_structure');
    } else {
      // EXIF, XMP, ANIM, ANMF and anything unknown.
      fail('metadata');
    }
    pos += 8 + length + (length % 2);
  }
  if (!image || pos !== buf.length) fail('webp_structure');
  return { mime: 'image/webp', ...dims };
}

/**
 * The photo's real type and size, or ImageError. `declared` is the
 * request's Content-Type, which must match what the file is.
 */
export function checkImage(buf, declared) {
  if (!IMAGE_TYPES.includes(declared)) fail('type');
  if (!Buffer.isBuffer(buf) || buf.length === 0) fail('empty');
  if (buf.length > MAX_BYTES) fail('too_large');
  let found;
  if (buf[0] === 0xff) found = checkJpeg(buf);
  else if (buf[0] === 0x89) found = checkPng(buf);
  else if (buf[0] === 0x52) found = checkWebp(buf);
  else fail('type');
  if (found.mime !== declared) fail('type');
  return { ...found, bytes: buf.length };
}
