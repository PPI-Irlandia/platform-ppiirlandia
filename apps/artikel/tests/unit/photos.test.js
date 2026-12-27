// web/images.js: photos are made smaller and drawn again in the browser
// (which drops the camera data and location) before they are uploaded. A
// stand-in window replaces the browser's image decoder and canvas.
import assert from 'node:assert/strict';
import test from 'node:test';

import { fitSize, MAX_BYTES, MAX_SIDE, outputType, PhotoError, preparePhoto } from '../../web/images.js';

const codeIs = (expected) => (error) => error instanceof PhotoError && error.code === expected;

test('the longer side becomes at most 1600 px, the shape stays', () => {
  assert.equal(MAX_SIDE, 1600);
  assert.equal(MAX_BYTES, 2 * 1024 * 1024);
  assert.deepEqual(fitSize(4000, 3000), { width: 1600, height: 1200 });
  assert.deepEqual(fitSize(3000, 4000), { width: 1200, height: 1600 });
  assert.deepEqual(fitSize(800, 600), { width: 800, height: 600 }, 'small photos are not enlarged');
  assert.deepEqual(fitSize(16000, 10), { width: 1600, height: 1 }, 'never 0 px');
  for (const [w, h] of [[0, 10], [10, 0], [Number.NaN, 5], [-1, 5]]) assert.throws(() => fitSize(w, h), codeIs('photo_read'));
});

test('only JPEG, PNG and WebP', () => {
  assert.equal(outputType('image/jpeg'), 'image/jpeg');
  assert.equal(outputType('image/png'), 'image/png');
  assert.equal(outputType('image/webp'), 'image/webp');
  for (const type of ['image/gif', 'image/svg+xml', 'image/heic', 'text/html', '', undefined]) assert.equal(outputType(type), null, type);
});

/** A browser window stand-in: a decoded photo of `size`, a canvas that writes
 * blobs of the given types and sizes (by the type asked for). */
function fakeWindow({ size = [4000, 3000], bad = false, writes = {} } = {}) {
  const drawn = [];
  const closed = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      clearRect() {},
      fillRect() { drawn.push(['fill', this.fillStyle]); },
      drawImage(_bitmap, x, y, w, h) { drawn.push(['image', x, y, w, h]); },
    }),
    toBlob(done, type) {
      const out = Object.hasOwn(writes, type) ? writes[type] : { type, size: 1000 };
      done(out === null ? null : { type: out.type, size: out.size });
    },
  };
  const win = {
    createImageBitmap: async (file, options) => {
      if (bad) throw new Error('decode');
      assert.deepEqual(options, { imageOrientation: 'from-image' }, 'turned the right way up first');
      return { width: size[0], height: size[1], close: () => closed.push(file.name) };
    },
    document: { createElement: (tag) => { assert.equal(tag, 'canvas'); return canvas; } },
  };
  return { win, canvas, drawn, closed };
}

test('a photo is drawn again at the smaller size, in its own type', async () => {
  const { win, canvas, drawn, closed } = fakeWindow();
  const out = await preparePhoto({ name: 'a.jpg', type: 'image/jpeg' }, win);
  assert.deepEqual({ type: out.type, width: out.width, height: out.height }, { type: 'image/jpeg', width: 1600, height: 1200 });
  assert.deepEqual([canvas.width, canvas.height], [1600, 1200]);
  assert.deepEqual(drawn.at(-1), ['image', 0, 0, 1600, 1200]);
  assert.deepEqual(closed, ['a.jpg'], 'the decoded photo is let go');
  // PNG keeps its transparent parts: no background.
  const png = fakeWindow();
  assert.equal((await preparePhoto({ name: 'b.png', type: 'image/png' }, png.win)).type, 'image/png');
  assert.equal(png.drawn.some(([what]) => what === 'fill'), false);
});

test('WebP the browser cannot write becomes JPEG; a big PNG becomes JPEG', async () => {
  const webp = fakeWindow({ writes: { 'image/webp': { type: 'image/png', size: 900 } } });
  assert.equal((await preparePhoto({ name: 'c.webp', type: 'image/webp' }, webp.win)).type, 'image/jpeg');
  const png = fakeWindow({ writes: { 'image/png': { type: 'image/png', size: MAX_BYTES + 1 } } });
  assert.equal((await preparePhoto({ name: 'd.png', type: 'image/png' }, png.win)).type, 'image/jpeg');
  assert.ok(png.drawn.some(([what]) => what === 'fill'), 'on a plain background');
});

test('wrong type, unreadable or still too big: a clear reason', async () => {
  await assert.rejects(preparePhoto({ name: 'e.gif', type: 'image/gif' }, fakeWindow().win), codeIs('photo_type'));
  await assert.rejects(preparePhoto(null, fakeWindow().win), codeIs('photo_type'));
  await assert.rejects(preparePhoto({ name: 'f.jpg', type: 'image/jpeg' }, fakeWindow({ bad: true }).win), codeIs('photo_read'));
  await assert.rejects(preparePhoto({ name: 'g.jpg', type: 'image/jpeg' }, fakeWindow({ writes: { 'image/jpeg': null } }).win), codeIs('photo_read'));
  const big = fakeWindow({ writes: { 'image/jpeg': { type: 'image/jpeg', size: MAX_BYTES + 1 } } });
  await assert.rejects(preparePhoto({ name: 'h.jpg', type: 'image/jpeg' }, big.win), codeIs('photo_big'));
  assert.deepEqual(big.closed, ['h.jpg']);
  await assert.rejects(preparePhoto({ name: 'i.jpg', type: 'image/jpeg' }, fakeWindow({ size: [0, 0] }).win), codeIs('photo_read'));
});
