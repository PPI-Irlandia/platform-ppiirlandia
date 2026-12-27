// The photo check: JPEG, PNG or WebP only, the type the request claims, at
// most 2 MB and 1600 px a side, and no metadata (camera data, location,
// text) of any kind. The test files are made here, byte by byte.
import assert from 'node:assert/strict';
import test from 'node:test';

import { checkImage, ImageError, MAX_BYTES, MAX_SIDE } from '../../server/images.js';
import { makeJpeg, makePng, makeWebp } from './fakes.js';

const reason = (buf, type) => {
  try {
    checkImage(buf, type);
    return 'ok';
  } catch (error) {
    assert.ok(error instanceof ImageError, error.message);
    return error.reason;
  }
};

test('clean JPEG, PNG and WebP files pass with their size', () => {
  assert.deepEqual(checkImage(makeJpeg(40, 30), 'image/jpeg'), { mime: 'image/jpeg', width: 40, height: 30, bytes: makeJpeg(40, 30).length });
  assert.deepEqual(checkImage(makePng(4, 3), 'image/png'), { mime: 'image/png', width: 4, height: 3, bytes: makePng(4, 3).length });
  assert.deepEqual(checkImage(makeWebp(20, 10), 'image/webp'), { mime: 'image/webp', width: 20, height: 10, bytes: makeWebp(20, 10).length });
  // A colour profile is not metadata about the person or the place.
  assert.equal(reason(makeJpeg(40, 30, [[0xe2, 'ICC_PROFILE\0\x01\x01profile']]), 'image/jpeg'), 'ok');
  assert.equal(reason(makeJpeg(40, 30, [[0xee, 'Adobe\0\x64\0\0\0\0\x01']]), 'image/jpeg'), 'ok');
  assert.equal(reason(makePng(4, 3, [['sRGB', [0]], ['pHYs', Buffer.alloc(9)]]), 'image/png'), 'ok');
  assert.equal(reason(makeWebp(20, 10, { vp8x: 0x20, extra: [['ICCP', 'profile!']] }), 'image/webp'), 'ok');
  assert.equal(MAX_SIDE, 1600);
  assert.equal(MAX_BYTES, 2 * 1024 * 1024);
});

test('camera data, location and text are refused, never skipped', () => {
  // JPEG: EXIF and XMP (APP1), comments, other APPn blocks.
  assert.equal(reason(makeJpeg(40, 30, [[0xe1, 'Exif\0\0MM\0*GPS']]), 'image/jpeg'), 'metadata');
  assert.equal(reason(makeJpeg(40, 30, [[0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>']]), 'image/jpeg'), 'metadata');
  assert.equal(reason(makeJpeg(40, 30, [[0xfe, 'a comment']]), 'image/jpeg'), 'metadata');
  assert.equal(reason(makeJpeg(40, 30, [[0xed, 'Photoshop 3.0\0']]), 'image/jpeg'), 'metadata');
  assert.equal(reason(makeJpeg(40, 30, [[0xe2, 'MPF\0']]), 'image/jpeg'), 'metadata');
  // PNG: text, time and EXIF chunks, and anything unknown.
  for (const type of ['tEXt', 'zTXt', 'iTXt', 'tIME', 'eXIf', 'acTL', 'prVt']) {
    assert.equal(reason(makePng(4, 3, [[type, 'Author\0Someone']]), 'image/png'), 'metadata', type);
  }
  // WebP: the EXIF, XMP and animation flags, and the chunks themselves.
  for (const flag of [0x02, 0x04, 0x08]) {
    assert.equal(reason(makeWebp(20, 10, { vp8x: flag }), 'image/webp'), 'metadata', String(flag));
  }
  assert.equal(reason(makeWebp(20, 10, { vp8x: 0, extra: [['EXIF', 'MM\0*']] }), 'image/webp'), 'metadata');
  assert.equal(reason(makeWebp(20, 10, { vp8x: 0, extra: [['XMP ', '<x/>']] }), 'image/webp'), 'metadata');
});

test('nothing may hide after the end of the image', () => {
  assert.equal(reason(Buffer.concat([makeJpeg(), Buffer.from('PK\x03\x04hidden')]), 'image/jpeg'), 'jpeg_trailing');
  assert.equal(reason(Buffer.concat([makePng(), Buffer.from('hidden')]), 'image/png'), 'png_trailing');
  const webp = makeWebp();
  assert.equal(reason(Buffer.concat([webp, Buffer.from('hidden')]), 'image/webp'), 'webp_structure');
});

test('the type must be real and match the request', () => {
  assert.equal(reason(makePng(), 'image/jpeg'), 'type');
  assert.equal(reason(makeJpeg(), 'image/webp'), 'type');
  for (const type of ['image/gif', 'image/svg+xml', 'image/heic', 'text/html', '']) {
    assert.equal(reason(makePng(), type), 'type', type);
  }
  assert.equal(reason(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/png'), 'type');
  assert.equal(reason(Buffer.from('GIF89a......'), 'image/png'), 'type');
  assert.equal(reason(Buffer.alloc(0), 'image/png'), 'empty');
  assert.equal(reason(Buffer.from([0xff, 0xd8, 0xff]), 'image/jpeg'), 'not_jpeg');
});

test('size: 1 to 1600 px a side, at most 2 MB', () => {
  assert.equal(reason(makePng(1600, 1), 'image/png'), 'ok');
  assert.equal(reason(makePng(1601, 1), 'image/png'), 'too_big');
  assert.equal(reason(makeJpeg(1600, 1601), 'image/jpeg'), 'too_big');
  assert.equal(reason(makeJpeg(0, 10), 'image/jpeg'), 'size');
  assert.equal(reason(makeWebp(1601, 5), 'image/webp'), 'too_big');
  assert.equal(reason(Buffer.alloc(MAX_BYTES + 1, 0x89), 'image/png'), 'too_large');
});

test('broken files are refused', () => {
  const png = makePng();
  const badCrc = Buffer.from(png);
  badCrc[30] ^= 0xff;
  assert.equal(reason(badCrc, 'image/png'), 'png_structure');
  assert.equal(reason(png.subarray(0, png.length - 12), 'image/png'), 'png_structure');
  const jpeg = makeJpeg();
  assert.equal(reason(jpeg.subarray(0, jpeg.length - 2), 'image/jpeg'), 'jpeg_structure');
  const webp = Buffer.from(makeWebp());
  webp.writeUInt32LE(webp.readUInt32LE(4) + 4, 4);
  assert.equal(reason(webp, 'image/webp'), 'webp_structure');
  // A VP8X size that differs from the image's own.
  const lying = makeWebp(20, 10, { vp8x: 0 });
  lying.writeUIntLE(99, 12 + 8 + 4, 3);
  assert.equal(reason(lying, 'image/webp'), 'webp_structure');
});
