// The logo colours, the "never the same twice in a row" rule, and the strict
// logo file parser that both the page and the server use.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { checkBrand } from '../../server/brand.js';
import { COLOURS, cryptoRandom, isColour, logoPath, parseLogo, pickColour } from '../../web/logo.js';

const brand = (name) => readFileSync(new URL(`../../../../assets/brand/${name}.svg`, import.meta.url));

test('10 colours: not sky-blue and not transparent', () => {
  assert.equal(COLOURS.length, 10);
  assert.equal(new Set(COLOURS).size, 10);
  assert.ok(!COLOURS.includes('sky-blue'));
  assert.ok(!COLOURS.includes('transparent'));
  assert.equal(logoPath('coral'), '/brand/ppi-8bit-coral.svg');
  assert.equal(isColour('teal'), true);
  assert.equal(isColour('sky-blue'), false);
  assert.equal(isColour('../x'), false);
});

test('never the same colour twice in a row, and every colour can come', () => {
  for (const previous of [null, ...COLOURS]) {
    const seen = new Set();
    for (let i = 0; i < 9; i += 1) seen.add(pickColour(previous, () => i));
    assert.ok(!seen.has(previous), String(previous));
    assert.equal(seen.size, previous ? 9 : 9);
  }
  let previous = null;
  for (let i = 0; i < 500; i += 1) {
    const next = pickColour(previous, cryptoRandom);
    assert.notEqual(next, previous);
    previous = next;
  }
  assert.throws(() => pickColour(null, () => 10), /range/);
});

test('cryptoRandom covers the whole range', () => {
  const seen = new Set();
  for (let i = 0; i < 400; i += 1) {
    const n = cryptoRandom(9);
    assert.ok(Number.isInteger(n) && n >= 0 && n < 9);
    seen.add(n);
  }
  assert.equal(seen.size, 9);
});

test('every committed logo file parses into plain squares', () => {
  for (const colour of [...COLOURS, 'sky-blue']) {
    const squares = parseLogo(brand(`ppi-8bit-${colour}`).toString('utf8'));
    assert.ok(squares.length > 10, colour);
    assert.deepEqual({ ...squares[0], fill: undefined }, { x: 0, y: 0, w: 64, h: 64, fill: undefined }, `${colour}: opaque background`);
  }
  const files = checkBrand((name) => brand(name));
  assert.equal(files.size, 11);
});

test('the transparent logo is refused (no background square)', () => {
  assert.throws(() => parseLogo(brand('ppi-8bit-transparent').toString('utf8')));
});

test('anything but plain squares is refused', () => {
  const ok = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="0" y="0" width="64" height="64" fill="#ffffff"/><rect x="1" y="2" width="3" height="4" fill="#c8102e"/></svg>';
  assert.equal(parseLogo(ok).length, 2);
  const bad = [
    ok.replace('<rect x="1"', '<script>alert(1)</script><rect x="1"'),
    ok.replace('fill="#c8102e"', 'fill="url(#x)"'),
    ok.replace('fill="#c8102e"', 'fill="#c8102e" onload="alert(1)"'),
    ok.replace('<svg ', '<svg onload="alert(1)" '),
    ok.replace('</svg>', '<image href="https://evil.example/x.png"/></svg>'),
    ok.replace('</svg>', '<foreignObject></foreignObject></svg>'),
    ok.replace('viewBox="0 0 64 64"', 'viewBox="0 0 65 65"'),
    ok.replace('x="1"', 'x="70"'),
    ok.replace('width="3"', 'width="64"'),
    ok.replace('<rect x="0" y="0" width="64" height="64" fill="#ffffff"/>', ''),
    ok.replace('xmlns="http://www.w3.org/2000/svg"', 'xmlns="http://evil.example"'),
    ok + '<script/>',
    'x'.repeat(50_000),
    42,
  ];
  for (const text of bad) assert.throws(() => parseLogo(text), String(text).slice(0, 80));
});

test('the server refuses to start with a missing or unsafe logo', () => {
  assert.throws(() => checkBrand(() => { throw new Error('ENOENT'); }), /missing/);
  assert.throws(() => checkBrand(() => Buffer.from('<svg><script>alert(1)</script></svg>')), /not a plain/);
});
