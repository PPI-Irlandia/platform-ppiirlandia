// web/zip.js: several results in one ZIP, every name kept.
import assert from 'node:assert/strict';
import test from 'node:test';

import { unzipSync } from 'fflate';

import { makeZip } from '../../web/zip.js';

test('a ZIP with every file, same names numbered', () => {
  const zip = makeZip([
    { name: 'a-hal-1.pdf', bytes: Uint8Array.of(1, 2) },
    { name: 'a-hal-1.pdf', bytes: Uint8Array.of(3) },
    { name: 'a-hal-1.pdf', bytes: Uint8Array.of(4) },
    { name: 'catatan', bytes: Uint8Array.of(5) },
    { name: 'catatan', bytes: Uint8Array.of(6) },
  ], new Date('2026-12-25T10:00:00Z'));
  const files = unzipSync(zip);
  assert.deepEqual(Object.keys(files), ['a-hal-1.pdf', 'a-hal-1 (2).pdf', 'a-hal-1 (3).pdf', 'catatan', 'catatan (2)']);
  assert.deepEqual([...files['a-hal-1 (2).pdf']], [3]);
  assert.deepEqual([...files['a-hal-1.pdf']], [1, 2]);
});

test('stored without compression (PDF and PNG are compressed already)', () => {
  const data = new Uint8Array(5000).fill(65);
  const zip = makeZip([{ name: 'x.pdf', bytes: data }]);
  assert.ok(zip.length > 5000);
  assert.equal(new DataView(zip.buffer).getUint16(8, true), 0, 'method 0: stored');
});
