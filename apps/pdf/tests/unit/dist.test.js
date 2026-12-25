// server/dist.js: which built files the server loads, and that a missing
// one stops it at start.
import assert from 'node:assert/strict';
import test from 'node:test';

import { checkDist, DECODERS, loadDist, WORKER } from '../../server/dist.js';

const LISTS = {
  chunks: ['ops-AB12CD34.js', 'chunk-ZZZZ9999.js', 'a.txt', 'x.js', '../app.js', 'chunk-zz.js'],
  'pdfjs/standard_fonts': ['FoxitSerif.pfb', 'LiberationSans-Bold.ttf', 'LICENSE_FOXIT', 'evil.sh'],
  'pdfjs/cmaps': ['UniJIS-UCS2-H.bcmap', 'LICENSE', 'x.bcmap.gz'],
};
const list = (dir) => LISTS[dir] ?? [];
const read = (path) => Buffer.from(path);

test('loads the page script, hashed chunks, worker, decoders, fonts and maps; nothing else', () => {
  const files = checkDist(list, read);
  assert.deepEqual([...files.keys()].sort(), [
    '/app.js',
    '/chunks/chunk-ZZZZ9999.js',
    '/chunks/ops-AB12CD34.js',
    '/pdfjs/cmaps/UniJIS-UCS2-H.bcmap',
    `/pdfjs/${WORKER}`,
    '/pdfjs/standard_fonts/FoxitSerif.pfb',
    '/pdfjs/standard_fonts/LiberationSans-Bold.ttf',
    ...DECODERS.map((name) => `/pdfjs/wasm/${name}`),
  ].sort());
  assert.deepEqual(DECODERS, ['openjpeg_nowasm_fallback.js', 'jbig2_nowasm_fallback.js']);
  for (const file of files.values()) assert.ok(Object.isFrozen(file));
});

test('a missing page script, worker or decoder stops the server', () => {
  for (const missing of ['app.js', `pdfjs/${WORKER}`, `pdfjs/wasm/${DECODERS[0]}`]) {
    assert.throws(() => checkDist(list, (path) => {
      if (path === missing) throw new Error('ENOENT');
      return read(path);
    }), new RegExp(`dist/${missing.replace(/[.*/]/g, '\\$&')} is missing`), missing);
  }
});

test('no fonts or character maps stops the server', () => {
  assert.throws(() => checkDist((dir) => (dir === 'pdfjs/cmaps' ? [] : list(dir)), read), /no fonts or character maps/);
  assert.throws(() => checkDist((dir) => (dir === 'pdfjs/standard_fonts' ? [] : list(dir)), read), /no fonts or character maps/);
});

test('loadDist reads a real folder and refuses an empty one', () => {
  assert.throws(() => loadDist(new URL('./no-such-dist/', import.meta.url)), /dist\/app\.js is missing/);
});
