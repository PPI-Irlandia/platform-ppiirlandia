// web/files.js: file kinds, size limits, page ranges, download names and
// the EXIF turn of phone photos.
import assert from 'node:assert/strict';
import test from 'node:test';

import { baseName, checkSizes, errorText, formatSize, jpegOrientation, LIMITS, OpError, pagesOf, parseRanges, sniff } from '../../web/files.js';
import { ERRORS } from '../../web/labels.js';
import { fakeJpeg, makePng } from './pdfs.js';

const MB = 1024 * 1024;
const bytes = (text) => new TextEncoder().encode(text);

test('the limits decided in #pdf', () => {
  assert.deepEqual({ ...LIMITS }, {
    pdfBytes: 50 * MB, totalBytes: 100 * MB, mergeFiles: 20, pages: 500, imageBytes: 20 * MB,
    images: 50, pngPages: 100, ranges: 100, watermark: 60, startNumber: 9999,
  });
  assert.ok(Object.isFrozen(LIMITS));
});

test('kind comes from the first bytes, never the name', () => {
  assert.equal(sniff(bytes('%PDF-1.7\n')), 'pdf');
  assert.equal(sniff(bytes(`${' '.repeat(500)}%PDF-1.4`)), 'pdf', 'a few bytes before the header are allowed');
  assert.equal(sniff(bytes(`${' '.repeat(1100)}%PDF-1.4`)), null, 'not after 1024 bytes');
  assert.equal(sniff(fakeJpeg(2, 2)), 'jpeg');
  assert.equal(sniff(makePng(2, 2)), 'png');
  for (const junk of ['', 'hello', '%PDF', 'GIF89a', '<html>%PD F-']) assert.equal(sniff(bytes(junk)), null, junk);
  assert.equal(sniff(new ArrayBuffer(0)), null);
});

test('size and count limits, with the approved messages', () => {
  const pdf = (size) => ({ name: 'a.pdf', size });
  assert.equal(checkSizes([pdf(MB), pdf(MB)], { kind: 'pdf', max: 20 }), '');
  assert.equal(checkSizes([pdf(50 * MB)], { kind: 'pdf', max: 20 }), '');
  assert.equal(checkSizes([pdf(50 * MB + 1)], { kind: 'pdf', max: 20 }), ERRORS.pdfTooBig);
  assert.equal(checkSizes([pdf(40 * MB), pdf(40 * MB), pdf(30 * MB)], { kind: 'pdf', max: 20 }), ERRORS.totalTooBig);
  assert.equal(checkSizes([pdf(30 * MB)], { kind: 'pdf', max: 20, already: 80 * MB }), ERRORS.totalTooBig);
  assert.equal(checkSizes([pdf(0)], { kind: 'pdf', max: 20 }), ERRORS.empty);
  assert.equal(checkSizes(Array(21).fill(pdf(1)), { kind: 'pdf', max: 20 }), ERRORS.tooManyPdf(20));
  const image = (size) => ({ name: 'a.jpg', size });
  assert.equal(checkSizes([image(20 * MB)], { kind: 'image', max: 50 }), '');
  assert.equal(checkSizes([image(20 * MB + 1)], { kind: 'image', max: 50 }), ERRORS.imageTooBig);
  assert.equal(checkSizes(Array(51).fill(image(1)), { kind: 'image', max: 50 }), ERRORS.tooManyImages(50));
  assert.match(ERRORS.pdfTooBig, /50 MB/);
  assert.match(ERRORS.tooManyPdf(20), /20 PDF/);
});

test('page ranges', () => {
  assert.deepEqual(parseRanges('1-3, 5, 8-10', 10), { ranges: [[1, 3], [5, 5], [8, 10]] });
  assert.deepEqual(parseRanges(' 2 – 4 ,, 7 ', 9), { ranges: [[2, 4], [7, 7]] });
  assert.deepEqual(parseRanges('3-3', 3), { ranges: [[3, 3]] });
  assert.deepEqual(parseRanges('', 3), { error: ERRORS.rangesEmpty });
  assert.deepEqual(parseRanges(' , ', 3), { error: ERRORS.rangesEmpty });
  assert.deepEqual(parseRanges('9', 3), { error: ERRORS.rangeOutside('9', 3) });
  assert.deepEqual(parseRanges('0', 3), { error: ERRORS.rangeOutside('0', 3) });
  assert.deepEqual(parseRanges('1-4', 3), { error: ERRORS.rangeOutside('1-4', 3) });
  assert.deepEqual(parseRanges('3-1', 3), { error: ERRORS.rangeBackwards('3-1') });
  for (const bad of ['a', '1-', '-2', '1-2-3', '1.5', '1 2', '<b>1</b>', '123456']) {
    assert.deepEqual(parseRanges(bad, 500), { error: ERRORS.rangeFormat(bad) }, bad);
  }
  assert.deepEqual(parseRanges(Array(101).fill('1').join(','), 5), { error: ERRORS.rangesTooMany(100) });
  assert.equal(parseRanges(Array(100).fill('1').join(','), 5).ranges.length, 100);
  assert.deepEqual(pagesOf([[3, 5], [1, 1], [4, 6]]), [3, 4, 5, 1, 6]);
});

test('download names are safe and readable', () => {
  assert.equal(baseName('Laporan Kegiatan 2026.pdf'), 'Laporan Kegiatan 2026');
  assert.equal(baseName('foto.JPEG'), 'foto');
  assert.equal(baseName('../../etc/passwd'), 'etc-passwd');
  assert.equal(baseName('a/b\\c:d*e?.pdf'), 'a-b-c-d-e');
  assert.equal(baseName('Café ñandú 日本.pdf'), 'Café ñandú 日本');
  assert.equal(baseName('<script>.pdf'), 'script');
  assert.equal(baseName('...pdf'), 'dokumen');
  assert.equal(baseName(''), 'dokumen');
  assert.equal(baseName(undefined), 'dokumen');
  assert.equal(baseName(`${'x'.repeat(80)}.pdf`).length, 60);
  assert.equal(baseName('a\u202Efdp.exe'), 'a-fdp', 'no direction-changing characters');
});

test('sizes in Indonesian style', () => {
  assert.equal(formatSize(12.34 * MB), '12,3 MB');
  assert.equal(formatSize(850 * 1024), '850 KB');
  assert.equal(formatSize(10), '1 KB');
});

test('error texts: known keys, functions with their value, else the generic one', () => {
  assert.equal(errorText(new OpError('password')), ERRORS.password);
  assert.equal(errorText(new OpError('tooManyPages', 500)), ERRORS.tooManyPages(500));
  assert.equal(errorText(new OpError('noSuchKey')), ERRORS.failed);
  assert.equal(errorText(new Error('password')), ERRORS.failed, 'only OpError texts are shown');
  assert.equal(errorText(undefined), ERRORS.failed);
});

test('the EXIF turn of a phone photo', () => {
  for (const o of [1, 3, 6, 8]) assert.equal(jpegOrientation(fakeJpeg(4, 3, { orientation: o })), o);
  assert.equal(jpegOrientation(fakeJpeg(4, 3)), 1, 'no EXIF');
  assert.equal(jpegOrientation(makePng(2, 2)), 1, 'not a JPEG');
  assert.equal(jpegOrientation(fakeJpeg(4, 3, { orientation: 9 })), 1, 'invalid value');
  const cut = fakeJpeg(4, 3, { orientation: 6 }).slice(0, 20);
  assert.equal(jpegOrientation(cut), 1, 'a cut-off file');
  assert.equal(jpegOrientation(new Uint8Array(0)), 1);
});
