// Placeholder tiles, the logo files, the favicon, new-tab app links and the
// "Kembali ke platform" link. Static checks of our own files; no members.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

import { checkBrand, loadBrand } from '../../server/brand.js';
import {
  BRAND_FILES, FAVICON, PLACEHOLDER_COLOURS, brandPath, placeholderKind, placeholderTiles,
} from '../../web/tiles.js';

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

test('verified members: "Coming soon"; waiting for verification (E1): "Hidden"', () => {
  assert.equal(placeholderKind('e1'), 'hidden');
  assert.equal(placeholderKind('e2'), 'soon');
  assert.equal(placeholderKind(null), 'soon');
  const soon = placeholderTiles('soon');
  const hidden = placeholderTiles('hidden');
  assert.equal(soon.length, 10);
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
  assert.deepEqual(soon.map((t) => t.icon), PLACEHOLDER_COLOURS.map((c) => `/brand/ppi-8bit-${c}.svg`));
  assert.throws(() => placeholderTiles('apps'), /unknown placeholder kind/);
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
