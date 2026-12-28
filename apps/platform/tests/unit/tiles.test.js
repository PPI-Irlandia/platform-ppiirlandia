// Placeholder tiles, the logo files, the favicon, new-tab app links and the
// "Kembali ke platform" link. Static checks of our own files; no members.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

import { checkBrand, loadBrand } from '../../server/brand.js';
import {
  BRAND_FILES, FAVICON, PLACEHOLDER_COLOURS, SOON_COUNT, brandPath, placeholderKind, placeholderTiles,
  randomColours,
} from '../../web/tiles.js';

/** A repeatable stand-in for Math.random (xorshift32), for the tests. */
function seeded(seed) {
  // Spread small seeds over 32 bits, then skip the first numbers.
  let x = Math.imul(seed, 0x9e3779b1) >>> 0 || 1;
  const next = () => {
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    return x / 2 ** 32;
  };
  for (let i = 0; i < 8; i += 1) next();
  return next;
}
const colourOf = (tile) => /^\/brand\/ppi-8bit-(.+)\.svg$/.exec(tile.icon)[1];

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const ASSETS = new URL('../../../../assets/brand/', import.meta.url);

test('10 placeholder colours: every logo but sky-blue and transparent', () => {
  // The 8-bit set; the official logo (ppi-logo-main.svg) is the page header's.
  const all = readdirSync(ASSETS).filter((f) => f.startsWith('ppi-8bit-')).map((f) => /^ppi-8bit-(.+)\.svg$/.exec(f)[1]);
  assert.equal(all.length, 12);
  assert.deepEqual([...PLACEHOLDER_COLOURS].sort(), all.filter((c) => c !== 'sky-blue' && c !== 'transparent').sort());
  assert.equal(FAVICON, 'ppi-8bit-sky-blue');
  assert.deepEqual(BRAND_FILES, [FAVICON, ...PLACEHOLDER_COLOURS.map((c) => `ppi-8bit-${c}`)]);
});

test('verified members: 3 "Coming soon"; waiting for verification (E1): 10 "Hidden"', () => {
  assert.equal(placeholderKind('e1'), 'hidden');
  assert.equal(placeholderKind('e2'), 'soon');
  assert.equal(placeholderKind(null), 'soon');
  assert.equal(SOON_COUNT, 3);
  const soon = placeholderTiles('soon');
  const hidden = placeholderTiles('hidden');
  assert.equal(soon.length, 3);
  assert.equal(hidden.length, 10);
  for (const tile of soon) {
    assert.deepEqual(Object.keys(tile).sort(), ['description', 'icon', 'name']);
    assert.equal(tile.name, 'Coming soon');
    assert.equal(tile.description, 'Aplikasi masih dalam pengembangan');
  }
  for (const tile of hidden) {
    assert.equal(tile.name, 'Hidden');
    assert.equal(tile.description, 'Aplikasi akan tersedia setelah proses verifikasi selesai');
  }
  assert.throws(() => placeholderTiles('apps'), /unknown placeholder kind/);
});

test('"Hidden" tiles keep all 10 colours in the fixed order, whatever the random source', () => {
  const want = PLACEHOLDER_COLOURS.map((c) => `/brand/ppi-8bit-${c}.svg`);
  assert.deepEqual(placeholderTiles('hidden').map((t) => t.icon), want);
  assert.deepEqual(placeholderTiles('hidden', () => 0.999).map((t) => t.icon), want);
  assert.deepEqual(placeholderTiles('hidden', seeded(7)).map((t) => t.icon), want);
});

test('"Coming soon" tiles: 3 different logo colours, picked at random on every call', () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const colours = placeholderTiles('soon', seeded(seed)).map(colourOf);
    assert.equal(colours.length, 3);
    assert.equal(new Set(colours).size, 3, 'no colour twice');
    for (const c of colours) assert.ok(PLACEHOLDER_COLOURS.includes(c), c);
  }
  // The same random numbers give the same tiles; other numbers, others.
  assert.deepEqual(placeholderTiles('soon', seeded(3)), placeholderTiles('soon', seeded(3)));
  const seen = new Set();
  for (let seed = 1; seed <= 200; seed += 1) seen.add(placeholderTiles('soon', seeded(seed)).map(colourOf).join());
  assert.ok(seen.size > 150, `only ${seen.size} different sets`);
  // Every colour turns up, in every position.
  for (let pos = 0; pos < SOON_COUNT; pos += 1) {
    const atPos = new Set();
    for (let seed = 1; seed <= 500; seed += 1) atPos.add(randomColours(SOON_COUNT, seeded(seed))[pos]);
    assert.equal(atPos.size, 10, `position ${pos}`);
  }
  // Math.random by default; a source at its edges still gives different colours.
  assert.equal(new Set(placeholderTiles('soon').map(colourOf)).size, 3);
  assert.equal(new Set(randomColours(5, () => 0)).size, 5);
  assert.equal(new Set(randomColours(5, () => 0.9999999999)).size, 5);
  assert.equal(new Set(randomColours(5, () => 1)).size, 5);
  assert.deepEqual([...randomColours(10, seeded(9))].sort(), [...PLACEHOLDER_COLOURS].sort());
});

test('the page picks new colours each time it draws the tiles', () => {
  const main = read('web/main.js');
  assert.match(main, /\.\.\.placeholderTiles\(kind\)\.map\(placeholderTile\)/);
  assert.doesNotMatch(read('web/tiles.js'), /localStorage|sessionStorage|document\.cookie/);
});

test('E1 shows no real app, even if the server sent one', () => {
  const main = read('web/main.js');
  assert.match(main, /kind === 'hidden' \? \[\] : apps\.map\(appTile\)/);
});

test('placeholders are not links and say they are disabled', () => {
  const main = read('web/main.js');
  const body = /function placeholderTile\(tile\) \{([\s\S]*?)\n\}/.exec(main)[1];
  assert.match(body, /createElement\('div'\)/);
  assert.match(body, /setAttribute\('aria-disabled', 'true'\)/);
  assert.doesNotMatch(body, /createElement\('a'\)|href|tabIndex|addEventListener|onclick/);
  const css = read('web/style.css');
  // Disabled look of the design guideline (section 6): 50% opacity.
  assert.match(css, /#apps \.placeholder \{[^}]*opacity: 0\.5;/);
  assert.match(css, /#apps \.placeholder \.name \{[^}]*font-style: italic;/);
});

test('real app tiles open in a new tab without opener or referrer', () => {
  const body = /function appTile\(app\) \{([\s\S]*?)\n\}/.exec(read('web/main.js'))[1];
  assert.match(body, /link\.target = '_blank';/);
  assert.match(body, /link\.rel = 'noopener noreferrer';/);
});

test('favicon on the dashboard and the account pages, from this site', () => {
  const tag = `<link rel="icon" type="image/svg+xml" href="${brandPath(FAVICON)}">`;
  for (const page of ['web/index.html', 'web/akun.html']) {
    assert.ok(read(page).includes(tag), page);
  }
});

test('account pages link back to the platform; the dashboard tiles follow E1 and E2', () => {
  assert.ok(read('web/akun.html').includes('<a href="https://platform.ppiirlandia.com">Kembali ke platform</a>'));
  const index = read('web/index.html');
  assert.ok(index.indexOf('id="e2"') < index.indexOf('id="apps"'), 'the tiles come after the messages');
});

test('every 8-bit logo file in assets/brand is a plain SVG the server accepts', () => {
  assert.equal(loadBrand(ASSETS).size, BRAND_FILES.length);
  // The official logo is pinned by its SHA-256 instead (server/assets.js).
  for (const file of readdirSync(ASSETS).filter((f) => f.startsWith('ppi-8bit-'))) {
    const svg = readFileSync(new URL(file, ASSETS), 'utf8');
    assert.doesNotMatch(svg, /<script|<foreignObject|\son[a-z]+=|href=|url\(|@import|<image/i, file);
  }
});

test('unsafe or missing logo files stop the server', () => {
  const ok = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>');
  assert.equal(checkBrand(() => ok).size, BRAND_FILES.length);
  const bad = {
    script: '<svg><script>alert(1)</script></svg>',
    handler: '<svg onload="alert(1)"></svg>',
    external: '<svg><image href="https://example.com/x.png"/></svg>',
    'not svg': '<html></html>',
    'too big': `<svg>${'<rect/>'.repeat(10_000)}</svg>`,
  };
  for (const [label, svg] of Object.entries(bad)) {
    assert.throws(() => checkBrand(() => Buffer.from(svg)), /must be a plain SVG/, label);
  }
  assert.throws(() => checkBrand(() => { throw new Error('ENOENT'); }), /is missing/);
});
