// web/ops.js on made-up PDFs and pictures, read back with pdf.js the way a
// viewer would.
import assert from 'node:assert/strict';
import test from 'node:test';

import { PDFDocument } from '@cantoo/pdf-lib';

import {
  A4, addPageNumbers, addWatermark, compress, countPages, findPictures, imagesToPdf, latinOnly, merge,
  NUMBER_STYLE, OpError, openPdf, organize, pageSizes, placeSignature, split, visualFrame,
} from '../../web/ops.js';
import { fakeJpeg, makePdf, makePng, noise, pageContent, readPages } from './pdfs.js';

const texts = (pages) => pages.map((p) => p.texts.map((t) => t.str).join(' '));
const rejects = (promise, key) => assert.rejects(promise, (e) => e instanceof OpError && e.key === key);
const close = (a, b, d = 0.05) => assert.ok(Math.abs(a - b) <= d, `${a} ≈ ${b}`);

test('merge keeps file order, page order and each page\'s turn', async () => {
  const out = await merge([await makePdf('A', 2, { rotate: { 2: 90 } }), await makePdf('B', 3)]);
  const pages = await readPages(out);
  assert.deepEqual(texts(pages), ['A1', 'A2', 'B1', 'B2', 'B3']);
  assert.deepEqual(pages.map((p) => p.rotate), [0, 90, 0, 0, 0]);
});

test('split gives one PDF per range', async () => {
  const parts = await split(await makePdf('P', 6), [[1, 2], [4, 4], [5, 6]]);
  assert.equal(parts.length, 3);
  assert.deepEqual((await Promise.all(parts.map(readPages))).map(texts), [['P1', 'P2'], ['P4'], ['P5', 'P6']]);
});

test('organize: new order, turns added to the old ones, left-out pages deleted', async () => {
  const source = await makePdf('O', 4, { rotate: { 3: 90 } });
  const out = await organize(source, [{ index: 2, turn: 270 }, { index: 0, turn: 0 }, { index: 3, turn: -90 }]);
  const pages = await readPages(out);
  assert.deepEqual(texts(pages), ['O3', 'O1', 'O4']);
  assert.deepEqual(pages.map((p) => p.rotate), [0, 0, 270]);
  await rejects(organize(source, []), 'noPagesLeft');
});

test('openPdf refuses what it cannot read', async () => {
  await rejects(openPdf(new TextEncoder().encode('hello, not a PDF')), 'damaged');
  await rejects(openPdf(new TextEncoder().encode('%PDF-1.7\n%%EOF')), 'damaged');
  await rejects(openPdf(await makePdf('L', 1, { encrypt: { userPassword: 'buka', ownerPassword: 'pemilik' } })), 'password');
  await rejects(openPdf(await makePdf('M', 501)), 'tooManyPages');
  assert.equal(await countPages(await makePdf('M', 500)), 500);
});

test('a PDF locked only against changes opens, and comes out unlocked', async () => {
  const locked = await makePdf('K', 2, { encrypt: { ownerPassword: 'pemilik', permissions: { modifying: false } } });
  assert.equal(await countPages(locked), 2);
  const out = await merge([locked]);
  assert.equal(new TextDecoder('latin1').decode(out).includes('/Encrypt'), false);
  assert.deepEqual(texts(await readPages(out)), ['K1', 'K2']);
});

test('pictures to PDF: page sizes, EXIF turn, A4 fit', async () => {
  const out = await imagesToPdf([
    { kind: 'jpeg', bytes: fakeJpeg(400, 300) },
    { kind: 'jpeg', bytes: fakeJpeg(400, 300, { orientation: 6 }) },
    { kind: 'png', bytes: makePng(20, 10) },
  ], 'image');
  const doc = await PDFDocument.load(out);
  assert.deepEqual(doc.getPages().map((p) => [p.getWidth(), p.getHeight()]), [[400, 300], [300, 400], [20, 10]]);
  assert.match(await pageContent(out, 0), /400 0 0 300 0 0 cm/);
  assert.match(await pageContent(out, 1), /0 -400 300 0 0 400 cm/, 'EXIF 6: turned a quarter clockwise');

  const a4 = await PDFDocument.load(await imagesToPdf([{ kind: 'jpeg', bytes: fakeJpeg(1000, 500) }, { kind: 'png', bytes: makePng(10, 30) }], 'a4'));
  const [wide, tall] = a4.getPages();
  assert.deepEqual([wide.getWidth(), wide.getHeight()], [A4.height, A4.width], 'landscape for a wide picture');
  assert.deepEqual([tall.getWidth(), tall.getHeight()], [A4.width, A4.height]);

  await rejects(imagesToPdf([{ kind: 'jpeg', bytes: Uint8Array.of(0xff, 0xd8, 1, 2) }], 'image'), 'badImage');
  await rejects(imagesToPdf([{ kind: 'png', bytes: Uint8Array.of(0x89, 0x50, 0x4e, 0x47) }], 'image'), 'badImage');
});

test('page numbers: where they go, on straight and turned pages', async () => {
  const source = await makePdf('N', 3, { rotate: { 2: 90 } });
  const out = await addPageNumbers(source, { position: 'bottom-center', format: 'total', start: 1, skipFirst: false });
  const pages = await readPages(out);
  const label = (p, s) => p.texts.find((t) => t.str === s);
  const first = label(pages[0], '1 / 3');
  assert.ok(first);
  assert.equal(first.m[0], NUMBER_STYLE.size);
  close(first.m[5], NUMBER_STYLE.margin);
  assert.ok(first.m[4] > 120 && first.m[4] < 150, 'centred on a 300 pt page');
  const turned = label(pages[1], '2 / 3');
  assert.deepEqual(turned.m.slice(0, 4), [0, 11, -11, 0], 'turned with the page, so it reads straight');
  close(turned.m[4], 300 - NUMBER_STYLE.margin, 0.1); // the visual bottom of a page turned 90 degrees is its right edge
  assert.ok(label(pages[2], '3 / 3'));
  assert.ok(pages[0].texts.some((t) => t.str === 'N1'), 'the page itself is kept');

  const skipped = await readPages(await addPageNumbers(source, { position: 'top-right', format: 'plain', start: 7, skipFirst: true }));
  assert.deepEqual(skipped.map((p) => p.texts.map((t) => t.str).filter((s) => /^\d+$/.test(s))), [[], ['7'], ['8']]);
  const top = label(skipped[2], '8');
  assert.ok(top.m[5] > 400 - NUMBER_STYLE.margin - NUMBER_STYLE.size && top.m[4] > 250, 'top right');
  await assert.rejects(addPageNumbers(source, { position: 'middle', format: 'plain', start: 1 }));
});

test('page drawing starts from a clean state (old content between q and Q)', async () => {
  const out = await addPageNumbers(await makePdf('Q', 1), { position: 'bottom-left', format: 'plain', start: 1 });
  const content = await pageContent(out, 0);
  const own = content.indexOf('<5131> Tj'); // "Q1", the page's own text
  const number = content.lastIndexOf('<31> Tj'); // "1", the new number
  assert.match(content, /^q\n/);
  assert.ok(own > 0 && number > own);
  const between = content.slice(own, number);
  assert.equal((between.match(/^Q$/gm) ?? []).length - (between.match(/^q$/gm) ?? []).length >= 1, true, 'the page\'s q is closed before the number');
});

test('watermark: text checks and the 45 degree turn', async () => {
  assert.equal(await latinOnly('Café €5 – Draf'), true);
  assert.equal(await latinOnly('日本'), false);
  const source = await makePdf('W', 2);
  await rejects(addWatermark(source, { text: '   ', size: 'medium', opacity: 0.3, diagonal: true }), 'watermarkEmpty');
  await rejects(addWatermark(source, { text: 'Ключ', size: 'medium', opacity: 0.3, diagonal: true }), 'watermarkLatin');
  await assert.rejects(addWatermark(source, { text: 'DRAF', size: 'huge', opacity: 0.3, diagonal: true }));
  const pages = await readPages(await addWatermark(source, { text: 'DRAF', size: 'medium', opacity: 0.3, diagonal: true }));
  for (const page of pages) {
    const mark = page.texts.find((t) => t.str === 'DRAF');
    assert.ok(mark);
    close(mark.m[0], mark.m[1], 0.02);
    close(mark.m[0], -mark.m[2], 0.02);
  }
  const level = await readPages(await addWatermark(source, { text: 'DRAF', size: 'small', opacity: 2, diagonal: false }));
  assert.equal(level[0].texts.find((t) => t.str === 'DRAF').m[1], 0);
});

test('visual frame for every page turn', async () => {
  const doc = await PDFDocument.load(await makePdf('V', 4, { rotate: { 2: 90, 3: 180, 4: 270 } }));
  const frames = doc.getPages().map(visualFrame);
  assert.deepEqual(frames.map((f) => [f.width, f.height]), [[300, 400], [400, 300], [300, 400], [400, 300]]);
  // The visual top-left corner, 10 points in and 20 down:
  assert.deepEqual(frames.map((f) => f.at(10, 20)), [{ x: 10, y: 380 }, { x: 20, y: 10 }, { x: 290, y: 20 }, { x: 280, y: 390 }]);
  assert.deepEqual(await pageSizes(await makePdf('S', 2, { rotate: { 2: 270 } })), [{ width: 300, height: 400 }, { width: 400, height: 300 }]);
});

test('signature goes on the chosen page only', async () => {
  const png = makePng(40, 20, { alpha: true, pixel: () => [0, 0, 0, 200] });
  const out = await placeSignature(await makePdf('T', 3), { index: 1, png, box: { u: 50, v: 300, w: 120, h: 60 } });
  const contents = await Promise.all([0, 1, 2].map((i) => pageContent(out, i)));
  assert.deepEqual(contents.map((c) => / Do\b/.test(c)), [false, true, false]);
  assert.match(contents[1], /1 0 0 1 50 40 cm\n(?:.*\n)*?120 0 0 60 0 0 cm/, 'bottom-left at 400 - 300 - 60 = 40');
});

test('compress makes big pictures smaller', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  page.drawImage(await doc.embedPng(makePng(400, 300, { pixel: noise() })), { x: 0, y: 0, width: 300, height: 300 });
  const source = await doc.save();
  const pictures = findPictures(await PDFDocument.load(source));
  assert.equal(pictures.length, 1);
  assert.deepEqual([pictures[0].kind, pictures[0].channels, pictures[0].width, pictures[0].height], ['flate', 3, 400, 300]);

  const seen = [];
  const { bytes, changed } = await compress(source, async (picture) => {
    seen.push(picture);
    return { bytes: fakeJpeg(200, 150, { pad: 1000 }), width: 200, height: 150 };
  });
  assert.equal(changed, 1);
  assert.equal(seen[0].kind, 'pixels');
  assert.equal(seen[0].data.length, 400 * 300 * 3);
  assert.ok(bytes.length < source.length / 10);
  assert.deepEqual(findPictures(await PDFDocument.load(bytes)), [], 'the new picture is small enough to be left alone');
  const text = new TextDecoder('latin1').decode(bytes);
  assert.match(text, /\/Filter \/DCTDecode/);
  assert.match(text, /\/Width 200/);
  assert.match(text, /\/Height 150/);

  await rejects(compress(source, async () => ({ bytes: new Uint8Array(10_000_000), width: 1, height: 1 })), 'notSmaller');
  await rejects(compress(source, async () => { throw new Error('canvas'); }), 'notSmaller');
  await rejects(compress(source, async () => null), 'notSmaller');
  await rejects(compress(await makePdf('C', 2), async () => assert.fail('no pictures to re-encode')), 'notSmaller');
});

test('compress leaves turned JPEGs alone and finds very wide ones', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  page.drawImage(await doc.embedJpg(fakeJpeg(3000, 100, { orientation: 6 })), { x: 0, y: 0, width: 10, height: 10 });
  page.drawImage(await doc.embedJpg(fakeJpeg(3000, 100)), { x: 0, y: 50, width: 10, height: 10 });
  page.drawImage(await doc.embedJpg(fakeJpeg(300, 100)), { x: 0, y: 100, width: 10, height: 10 });
  const found = findPictures(await PDFDocument.load(await doc.save()));
  assert.deepEqual(found.map((p) => [p.kind, p.width, p.height]), [['jpeg', 3000, 100]]);
});
