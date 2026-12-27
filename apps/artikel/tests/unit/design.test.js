// The design foundation (assets/ui, the board's design guideline) on the
// Tulis Artikel page: fonts and logo are the reviewed files, the tokens are
// the guideline's, every text pair passes WCAG AA in both themes, this app's
// stylesheet adds no colours and no spacing outside the scale, and the theme
// script behaves. The same checks as apps/blast/tests/unit/design.test.js,
// plus Tulis Artikel's own parts (buttons, the Word-like editor toolbar).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

import { FAVICON, FONT_FILES, ICON_FILES, LOADER_COLOURS, LOGO_SHA256, TOOL_ICONS, checkAssets, checkCss, loadAssets, parseSums } from '../../server/assets.js';

const UI = new URL('../../../../assets/ui/', import.meta.url);
const BRAND = new URL('../../../../assets/brand/', import.meta.url);
const TOOLS = new URL('../../web/icons/', import.meta.url);
const read = (url) => readFileSync(url, 'utf8');
const sha256 = (body) => createHash('sha256').update(body).digest('hex');
const ppiCss = read(new URL('ppi.css', UI));
const appCss = read(new URL('../../web/style.css', import.meta.url));
const html = read(new URL('../../web/index.html', import.meta.url));
const mainJs = read(new URL('../../web/main.js', import.meta.url));

// ------------------------------------------------------- fonts and logo --
test('fonts match SHA256SUMS, are woff2 and carry their OFL licences', () => {
  const sums = parseSums(read(new URL('fonts/SHA256SUMS', UI)));
  assert.deepEqual([...sums.keys()].sort(), FONT_FILES.map((f) => `${f}.woff2`).sort(), 'SHA256SUMS lists exactly the fonts in use');
  for (const name of FONT_FILES) {
    const body = readFileSync(new URL(`fonts/${name}.woff2`, UI));
    assert.equal(sha256(body), sums.get(`${name}.woff2`), name);
    assert.equal(body.subarray(0, 4).toString('latin1'), 'wOF2', name);
  }
  for (const family of ['dm-sans', 'inter', 'courier-prime']) {
    const licence = read(new URL(`fonts/OFL-${family}.txt`, UI));
    assert.match(licence, /SIL OPEN FONT LICENSE Version 1\.1/i, family);
  }
  assert.ok(existsSync(new URL('icons/LICENSE-lucide.txt', UI)), 'Lucide licence');
});

test('the header logo is the board\'s file, unaltered', () => {
  assert.equal(sha256(readFileSync(new URL('ppi-logo-main.svg', BRAND))), LOGO_SHA256);
  assert.equal(LOGO_SHA256, 'e1dd0c715436922435a5dbc2583bcdbebb83369dd2236b590c731838debf7fca');
});

test('ppi.css declares only the fonts in use, self-hosted, with font-display swap', () => {
  const faces = [...ppiCss.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]);
  assert.equal(faces.length, FONT_FILES.length);
  for (const face of faces) {
    assert.match(face, /font-display:\s*swap/);
    assert.match(face, /src:\s*url\("fonts\/[a-z0-9-]+\.woff2"\) format\("woff2"\)/);
  }
  assert.doesNotMatch(ppiCss, /fonts\.googleapis|fonts\.gstatic|https?:|@import/i);
});

test('the server loads every foundation file and refuses changed or missing ones', () => {
  const assets = loadAssets(UI, BRAND, TOOLS);
  assert.equal(assets.size, 2 + FONT_FILES.length + ICON_FILES.length + TOOL_ICONS.length + 1 + LOADER_COLOURS.length + 1);
  assert.equal(assets.has('/icons/LICENSE-lucide.txt'), false, 'the licence stays in the repo');
  assert.equal(FAVICON, 'sky-blue');
  const readUi = (path) => readFileSync(new URL(path, UI));
  const readBrand = (name) => readFileSync(new URL(name, BRAND));
  const readTool = (name) => readFileSync(new URL(name, TOOLS));
  const changed = (target, body) => (path) => (path === target ? Buffer.from(body) : readUi(path));
  assert.throws(() => checkAssets(changed('fonts/inter-400.woff2', 'wOF2 not the reviewed font'), readBrand, readTool), /inter-400\.woff2 does not match/);
  assert.throws(() => checkAssets(changed('fonts/SHA256SUMS', 'nonsense'), readBrand, readTool), /SHA256SUMS/);
  assert.throws(() => checkAssets(changed('icons/sun.svg', '<svg onload="alert(1)"></svg>'), readBrand, readTool), /icon sun\.svg/);
  assert.throws(() => checkAssets(changed('ppi.css', '@import "https://fonts.example.com/x.css";'), readBrand, readTool), /@import/);
  assert.throws(() => checkAssets(readUi, (name) => Buffer.from(`${readBrand(name)}<!-- changed -->`), readTool), /official logo/);
  assert.throws(() => checkAssets((path) => { if (path === 'theme.js') throw new Error('ENOENT'); return readUi(path); }, readBrand, readTool), /theme\.js is missing/);
  // The toolbar's icons: unchanged Lucide files, nothing that runs or loads.
  const tool = (target, body) => (name) => (name === target ? Buffer.from(body) : readTool(name));
  assert.throws(() => checkAssets(readUi, readBrand, tool('bold.svg', '<!-- @license lucide-static v1.96.0 - ISC -->\n<svg onload="alert(1)"></svg>')), /web\/icons\/bold\.svg/);
  assert.throws(() => checkAssets(readUi, readBrand, tool('link.svg', '<svg><use href="https://example.com/x.svg#a"/></svg>')), /web\/icons\/link\.svg/);
  assert.throws(() => checkAssets(readUi, readBrand, (name) => { if (name === 'LICENSE-lucide.txt') throw new Error('ENOENT'); return readTool(name); }), /LICENSE-lucide\.txt is missing/);
  assert.equal(assets.get('/icons/bold.svg').type, 'image/svg+xml');
  // The same licence file as assets/ui/icons/ (lucide-static 1.96.0).
  assert.deepEqual(readTool('LICENSE-lucide.txt'), readFileSync(new URL('icons/LICENSE-lucide.txt', UI)));
});

test('ppi.css may only point at its own fonts and icons', () => {
  checkCss(ppiCss);
  for (const bad of ['a{src:url(https://fonts.gstatic.com/x.woff2)}', 'a{b:url(//cdn.example.com/x.svg)}', 'a{b:url("../server/index.js")}', 'a{b:url(data:image/svg+xml,x)}']) {
    assert.throws(() => checkCss(bad), /may only use/, bad);
  }
});

// ---------------------------------------------------------------- tokens --
/** The custom properties of the first rule whose selector is `selector`. */
function tokens(css, selector) {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, selector);
  const body = css.slice(start, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

const LIGHT = tokens(ppiCss, ':root');
const DARK = { ...LIGHT, ...tokens(ppiCss, '[data-theme="dark"]') };

// Guideline section 3.2 (semantic roles), light and dark.
const ROLES = {
  bg: ['#FFEFE0', '#1F1D15'],
  surface: ['#FFFAF5', '#2C2A1F'],
  'surface-alt': ['#F7E3CF', '#3E3A2C'],
  text: ['#453000', '#FFEFE0'],
  primary: ['#344A00', '#E5C160'],
  'primary-hover': ['#263600', '#DEC24A'],
  'on-primary': ['#FFEFE0', '#453000'],
  accent: ['#C28700', '#C28700'],
  border: ['#DBAA79', '#626D47'],
  'border-strong': ['#626D47', '#92A66D'],
  focus: ['#344A00', '#E5C160'],
  success: ['#1E7062', '#92A66D'],
  warning: ['#C28700', '#E5C160'],
  info: ['#397F8B', '#B6C9D0'],
  danger: ['#A9362D', '#E58A7F'],
  'on-danger': ['#FFEFE0', '#1F1D15'],
};

test('colour roles are the guideline\'s, in light and dark', () => {
  for (const [role, [light, dark]] of Object.entries(ROLES)) {
    assert.equal(LIGHT[role], light, `light ${role}`);
    assert.equal(DARK[role], dark, `dark ${role}`);
  }
  // Content types (guideline 3.4), the same in both themes.
  assert.equal(LIGHT['event-bg'], '#344A00');
  assert.equal(LIGHT['info-bg'], '#1C3A42');
  assert.equal(LIGHT['report-bg'], '#E5C160');
  assert.equal(LIGHT['badge-text'], '#453000');
});

test('the no-JavaScript dark block repeats the dark tokens exactly', () => {
  const auto = tokens(ppiCss, '  [data-theme="auto"]');
  assert.deepEqual(auto, tokens(ppiCss, '[data-theme="dark"]'));
});

test('spacing scale, radii and type sizes are the guideline\'s', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => LIGHT[`space-${n}`]), ['4px', '8px', '12px', '16px', '24px', '32px', '48px', '64px', '96px']);
  assert.equal(LIGHT['radius-control'], '8px');
  assert.equal(LIGHT['radius-card'], '12px');
  assert.equal(LIGHT['text-body'], '1rem');
  assert.equal(LIGHT['text-small'], '0.875rem');
});

// WCAG 2.2 relative luminance and contrast ratio.
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('text and controls pass WCAG AA contrast in both themes', () => {
  const text = [['text', 'bg'], ['text', 'surface'], ['text', 'surface-alt'], ['on-primary', 'primary'], ['on-primary', 'primary-hover'], ['on-danger', 'danger']];
  // Control borders, focus ring and status icons (3.0, WCAG 1.4.11).
  const controls = [['border-strong', 'surface'], ['focus', 'bg'], ['focus', 'surface'], ['primary', 'surface'], ['success', 'surface'], ['info', 'surface'], ['danger', 'surface']];
  for (const [name, theme] of [['light', LIGHT], ['dark', DARK]]) {
    for (const [fg, bg] of text) {
      const ratio = contrast(theme[fg], theme[bg]);
      assert.ok(ratio >= 4.5, `${name}: ${fg} on ${bg} is ${ratio.toFixed(2)}`);
    }
    for (const [fg, bg] of controls) {
      const ratio = contrast(theme[fg], theme[bg]);
      assert.ok(ratio >= 3, `${name}: ${fg} on ${bg} is ${ratio.toFixed(2)}`);
    }
  }
  // The guideline's own check, as a sanity check of the formula.
  assert.equal(contrast('#453000', '#FFEFE0').toFixed(1), '11.1');
});

// ------------------------------------------------ this app's stylesheet --
const declarations = (css) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([a-z-]+)\s*:\s*([^;{}]+);/g)]
  .map((m) => [m[1], m[2].trim()]);

const NAMED_COLOURS = /\b(white|black|red|green|blue|gr[ae]y|yellow|orange|purple|pink|brown|silver|navy|teal|maroon|olive|lime|aqua|fuchsia|gold|beige|ivory|cyan|magenta)\b/i;

test('web/style.css has no colour values: tokens only', () => {
  const css = appCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, 'hex colour');
  assert.doesNotMatch(css, /\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i, 'colour function');
  for (const [property, value] of declarations(css)) {
    const bare = value.replace(/var\(--[a-z0-9-]+\)/g, '').replace(/url\([^)]*\)/g, '');
    assert.doesNotMatch(bare, NAMED_COLOURS, `${property}: ${value}`);
    assert.ok(!property.startsWith('--') || !/color|bg/.test(property), `no colour tokens of its own: ${property}`);
  }
});

test('web/style.css spaces only with the scale and keeps text at 14 px or more', () => {
  const SPACING = /^(margin|padding|gap|row-gap|column-gap|inset|top|right|bottom|left)(-.+)?$/;
  const allowed = /^(0|auto|100%|var\(--space-[1-9]\))$/;
  let checked = 0;
  for (const [property, value] of declarations(appCss)) {
    if (SPACING.test(property)) {
      checked += 1;
      for (const part of value.split(/\s+/)) {
        assert.match(part, allowed, `${property}: ${value}`);
      }
    }
    if (property === 'font-size') {
      assert.match(value, /^var\(--text-[a-z0-9-]+\)$/, `${property}: ${value}`);
    }
    if (property === 'font') {
      assert.match(value, /var\(--text-[a-z0-9-]+\)/, `${property}: ${value}`);
    }
  }
  assert.ok(checked > 20, 'the spacing check saw the stylesheet');
});


test('the page loads the theme script, then ppi.css, then style.css, and shows the official logo', () => {
  const order = ['<script src="/ui/theme.js"></script>', '<link rel="stylesheet" href="/ui/ppi.css">', '<link rel="stylesheet" href="/style.css">'];
  const at = order.map((tag) => html.indexOf(tag));
  assert.ok(at.every((i) => i > 0) && at[0] < at[1] && at[1] < at[2]);
  assert.ok(at[2] < html.indexOf('<script type="module" src="/app.js">'), 'styles before the app script');
  assert.ok(html.includes('<a class="brand" href="/"><img src="/brand/ppi-logo-main.svg" alt="PPI Irlandia" width="27" height="40"></a>'));
  assert.ok(html.includes('<h1 class="app-name">Tulis Artikel</h1>'));
  assert.equal(html.match(/<h1\b/g).length, 1, 'one H1');
  assert.match(html, /<button type="button" class="btn btn-secondary theme-toggle" data-theme-toggle><span class="icon icon-moon" aria-hidden="true"><\/span><span class="theme-label">Mode gelap<\/span><\/button>/);
  assert.doesNotMatch(html, /style=|<style/i, 'no inline styles (CSP style-src \'self\')');
  // The favicon stays the 8-bit file.
  assert.ok(html.includes('<link rel="icon" type="image/svg+xml" href="/brand/ppi-8bit-sky-blue.svg">'));
  assert.ok(html.includes('<main class="container">'));
});

// ------------------------------------------------------- theme script --
function fakeButton() {
  const label = { textContent: '' };
  const icon = { className: 'icon icon-moon' };
  const listeners = [];
  return {
    label, icon, listeners, dataset: {}, attrs: {},
    querySelector: (sel) => (sel === '.theme-label' ? label : sel === '.icon' ? icon : null),
    setAttribute(name, value) { this.attrs[name] = value; },
    addEventListener: (type, fn) => listeners.push([type, fn]),
    click() { for (const [type, fn] of listeners) if (type === 'click') fn(); },
  };
}

/** Runs assets/ui/theme.js in a fake browser window. */
function runTheme({ dark = false, stored, storage = 'ok' } = {}) {
  const store = new Map(stored === undefined ? [] : [['ppi:theme', stored]]);
  const media = { matches: dark, listeners: [], addEventListener(type, fn) { this.listeners.push(fn); } };
  const button = fakeButton();
  const html = { attrs: {}, setAttribute(name, value) { this.attrs[name] = value; } };
  const blocked = () => { throw new Error('SecurityError'); };
  const win = {
    document: {
      readyState: 'complete',
      documentElement: html,
      querySelectorAll: (sel) => (sel === '[data-theme-toggle]' ? [button] : []),
      addEventListener() {},
    },
    localStorage: storage === 'ok'
      ? { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) }
      : { getItem: blocked, setItem: blocked },
    matchMedia: () => media,
  };
  win.window = win;
  vm.createContext(win);
  vm.runInContext(read(new URL('theme.js', UI)), win);
  return { win, theme: win.ppiTheme, html, button, store, media };
}

test('theme follows the device until the member chooses', () => {
  let t = runTheme({ dark: false });
  assert.equal(t.html.attrs['data-theme'], 'light');
  assert.equal(t.button.label.textContent, 'Mode gelap');
  assert.equal(t.button.attrs['aria-label'], 'Mode gelap');
  assert.equal(t.button.icon.className, 'icon icon-moon');
  t = runTheme({ dark: true });
  assert.equal(t.html.attrs['data-theme'], 'dark');
  assert.equal(t.button.label.textContent, 'Mode terang');
  assert.equal(t.button.icon.className, 'icon icon-sun');
  // The device switches: the page follows while nothing is saved.
  t.media.matches = false;
  t.media.listeners.forEach((fn) => fn());
  assert.equal(t.html.attrs['data-theme'], 'light');
  assert.equal(t.store.size, 0, 'nothing saved without a choice');
});

test('a saved choice wins over the device; other stored values are ignored', () => {
  let t = runTheme({ dark: true, stored: 'light' });
  assert.equal(t.html.attrs['data-theme'], 'light');
  t.media.matches = false;
  t.media.listeners.forEach((fn) => fn());
  assert.equal(t.html.attrs['data-theme'], 'light');
  t = runTheme({ dark: true, stored: 'purple"><script>' });
  assert.equal(t.html.attrs['data-theme'], 'dark');
  assert.equal(t.theme.chosen(), null);
});

test('the theme button switches, saves "light" or "dark" only, and relabels itself', () => {
  const t = runTheme({ dark: false });
  t.button.click();
  assert.equal(t.html.attrs['data-theme'], 'dark');
  assert.deepEqual([...t.store], [['ppi:theme', 'dark']]);
  assert.equal(t.button.label.textContent, 'Mode terang');
  t.button.click();
  assert.equal(t.html.attrs['data-theme'], 'light');
  assert.deepEqual([...t.store], [['ppi:theme', 'light']]);
  assert.equal(t.button.label.textContent, 'Mode gelap');
  t.theme.choose('sepia');
  assert.deepEqual([...t.store], [['ppi:theme', 'light']]);
  assert.equal(t.button.listeners.length, 1, 'wired once');
});

test('blocked storage: the theme still follows the device and switches for this page', () => {
  const t = runTheme({ dark: true, storage: 'blocked' });
  assert.equal(t.html.attrs['data-theme'], 'dark');
  t.button.click();
  assert.equal(t.html.attrs['data-theme'], 'light');
  assert.equal(t.button.label.textContent, 'Mode gelap');
  assert.equal(t.theme.current(), 'light');
});

// --------------------------------------------------- Tulis Artikel page --
test('every button is a .btn with one of the guideline\'s styles', () => {
  const buttons = [...html.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]);
  assert.equal(buttons.length, 49);
  for (const tag of buttons) assert.match(tag, /class="btn( btn-(secondary|tertiary|danger)\b[^"]*)?"/, tag);
  for (const tag of buttons) assert.match(tag, /type="(button|submit)"/, tag);
  // Buttons the script builds: every h('button', …) names a .btn class.
  const built = [...mainJs.matchAll(/h\('button', \{([\s\S]*?)\}(?:,|\))/g)].map((m) => m[1]);
  assert.ok(built.length > 0);
  for (const props of built) assert.match(props, /class: (?:'btn(?: btn-(?:secondary|tertiary|danger))?(?: [a-z-]+)?'|`btn)/, props.slice(0, 80));
  // The editor toolbar, like a word processor: 44 px to tap, icon buttons
  // with a name (and a tooltip), the on/off ones say their state, and the
  // paragraph style box has a label.
  assert.match(appCss, /\.tool \{[^}]*min-width: 44px;[^}]*min-height: 44px;/);
  assert.match(appCss, /\.tool-select \{[^}]*min-height: 44px;/);
  const toggles = [...html.matchAll(/data-command="([\w-]+)" aria-pressed="false"/g)].map((m) => m[1]);
  assert.deepEqual(toggles, ['bold', 'italic', 'underline', 'bullets', 'numbers', 'quote', 'align-left', 'align-center', 'align-right']);
  const tools = [...html.matchAll(/<button [^>]*class="btn btn-tertiary tool"[^>]*>(.*?)<\/button>/g)];
  assert.equal(tools.length, 15);
  for (const [tag, inner] of tools) {
    assert.match(tag, /aria-label="[^"]+" title="[^"]+"/, tag);
    assert.match(inner, /^<span class="icon icon-[a-z-]+" aria-hidden="true"><\/span>$/, tag);
  }
  for (const [, name] of html.matchAll(/class="icon icon-([a-z-]+)"/g)) {
    assert.ok(appCss.includes(`.icon-${name} {`) || ppiCss.includes(`.icon-${name} {`), name);
  }
  // A url() in --icon is read against ppi.css (where .icon uses it), so the
  // toolbar's icons need a path from the root: /icons/<name>.svg.
  const iconUrls = [...appCss.matchAll(/--icon: url\("([^"]*)"\)/g)].map((m) => m[1]);
  assert.equal(iconUrls.length, TOOL_ICONS.length);
  for (const url of iconUrls) assert.ok(TOOL_ICONS.some((file) => url === `/icons/${file}.svg`), url);
  assert.ok(html.includes('<label class="visually-hidden" for="block-style">Gaya paragraf</label>'));
  assert.deepEqual([...html.matchAll(/<option value="(p|h2|h3)">([^<]+)<\/option>/g)].map((m) => [m[1], m[2]]), [['p', 'Teks biasa'], ['h2', 'Judul'], ['h3', 'Subjudul']]);
  // The table buttons are words (no icon to guess), 44 px like every .btn.
  const tableTools = html.slice(html.indexOf('id="table-tools"'), html.indexOf('</div>', html.indexOf('id="table-tools"')));
  assert.deepEqual([...tableTools.matchAll(/>([^<>]+)<\/button>/g)].map((m) => m[1]), ['Tambah baris', 'Tambah kolom', 'Hapus baris', 'Hapus kolom', 'Hapus tabel']);
  // Phones: the toolbar stays one row that scrolls sideways.
  assert.match(appCss, /@media \(max-width: 639px\) \{\s*\.editor-bar \{\s*flex-wrap: nowrap;\s*overflow-x: auto;/);
  // A bigger writing area: from 1024 px the writer's page (and the typo
  // form) is 1100 px wide; the box starts at 60% of the screen, at least
  // 16rem, and is resized by its corner with no maximum from 640 px. Phones:
  // no handle, up to 70% of the screen. The toolbar stays in sight.
  assert.match(appCss, /@media \(min-width: 1024px\) \{\s*main\.container\.wide \{\s*max-width: 1100px;/);
  assert.match(appCss, /\.editor-bar \{[^}]*position: sticky;\s*top: 0;/);
  assert.match(appCss, /\n\.editor \{[^}]*min-height: 16rem;/);
  assert.doesNotMatch(appCss.match(/\n\.editor \{[^}]*\}/)[0], /max-height/);
  assert.match(appCss, /@media \(max-width: 639px\) \{\s*\.editor \{\s*max-height: 70vh;\s*resize: none;/);
  assert.match(appCss, /@media \(min-width: 640px\) \{\s*\.editor \{\s*height: max\(16rem, 60vh\);\s*max-height: none;\s*resize: vertical;/);
  assert.match(mainJs, /setWide\(view === 'edit'\)/);
  // The focus ring shows on the frame while Tiptap's text box has focus.
  assert.match(appCss, /\.editor-frame:has\(\.editor-body:focus\) \{\s*outline: 3px solid var\(--focus\);/);
});

test('messages carry an icon and words, not colour alone', () => {
  assert.match(mainJs, /kind = role === 'alert' \? 'danger' : ''/);
  assert.match(mainJs, /class: `alert alert-\$\{kind\}`, role \},\s*h\('span', \{ class: `icon icon-\$\{kind\}`, 'aria-hidden': 'true' \}\)/);
  assert.match(mainJs, /gate\(MESSAGES\.denied, \{ kind: 'warning', back: true \}\)/);
  assert.match(mainJs, /gate\(message, \{ kind: 'info', signIn: true \}\)/);
  assert.match(mainJs, /gate\(MESSAGES\.notReady, \{ kind: 'info', back: true \}\)/);
  // say() swaps the icon with the colour.
  assert.match(mainJs, /el\.className = `alert alert-\$\{kind\}`;\s*el\.querySelector\('\.icon'\)\.className = `icon icon-\$\{kind\}`;/);
  for (const [, , , kind] of html.matchAll(/class="alert( alert-(\w+))?"[^>]*><span class="icon icon-(\w+)"/g)) {
    assert.match(ppiCss, new RegExp(`\\.icon-${kind} \\{`), kind);
  }
  for (const tag of html.matchAll(/<p [^>]*class="alert alert-(\w+)"[^>]*><span class="icon icon-(\w+)"/g)) {
    assert.equal(tag[1], tag[2], 'the icon matches the alert');
  }
  for (const kind of ['danger', 'warning', 'info', 'success']) assert.match(ppiCss, new RegExp(`\\.icon-${kind} \\{`), kind);
  assert.ok(html.includes('<section id="gate" class="gate"><p role="status">Memuat…</p></section>'));
});

test('photos: only JPG, PNG or WebP can be picked, and each picker has a visible way in', () => {
  const inputs = [...html.matchAll(/<input [^>]*type="file"[^>]*>/g)].map((m) => m[0]);
  assert.deepEqual(inputs, [
    '<input id="cover-file" class="visually-hidden" type="file" accept="image/jpeg,image/png,image/webp" aria-describedby="cover-help">',
    '<input id="photo-file" class="visually-hidden" type="file" accept="image/jpeg,image/png,image/webp" tabindex="-1" aria-hidden="true">',
  ]);
  // The cover: its label is the button. Photos in the text: the toolbar's photo button opens the picker.
  assert.ok(html.includes('<label id="cover-pick" class="btn btn-secondary file-button" for="cover-file">Pilih gambar sampul</label>'));
  assert.ok(html.includes('data-command="image" aria-label="Foto" title="Foto"'));
});

// ---------------------------------------------------- loading animation --
// "Memuat…" and "Sedang dimulai…" (web/style.css): the 10 PPI 8-bit logos take
// turns in the middle of the page, one every 400 ms, and stand still with
// reduced motion. The same check in every app (platform, QR, IT, shortlink,
// tree, PDF, Blast Mail, Tulis Artikel).
const LOADER = ['coral', 'tangerine', 'sunshine', 'lime', 'mint', 'teal', 'indigo', 'violet', 'magenta', 'pink'];
function checkLoader(css, selector, served) {
  const rule = (sel) => {
    const at = css.indexOf(`\n${sel} {`);
    assert.ok(at >= 0, `${sel} has a rule`);
    return css.slice(at, css.indexOf('\n}', at));
  };
  const box = rule(selector);
  for (const line of ['flex-direction: column;', 'align-items: center;', 'justify-content: center;', 'min-height: calc(100svh - 18rem);', 'text-align: center;']) {
    assert.ok(box.includes(line), `${selector}: ${line}`);
  }
  const logo = rule(`${selector}::before`);
  const urls = [...logo.matchAll(/url\("\/brand\/ppi-8bit-([a-z-]+)\.svg"\)/g)].map((m) => m[1]);
  assert.deepEqual(urls, LOADER, 'the 10 logos (not sky-blue or transparent), in rainbow order');
  for (const colour of LOADER) assert.ok(served(colour), `the server serves ppi-8bit-${colour}.svg`);
  assert.match(logo, /width: 8rem;\s*height: 8rem;\s/, '128 px: at least 40 px high, 2 screen pixels per logo pixel');
  assert.match(logo, /background-size: 8rem 8rem;/);
  // Exactly one logo at "0 0" (in the box); the others outside it.
  const shown = (positions) => {
    const list = positions.split(',').map((p) => p.trim());
    assert.equal(list.length, LOADER.length);
    assert.equal(list.filter((p) => p === '0 0').length, 1, positions);
    return list.indexOf('0 0');
  };
  assert.equal(shown(logo.match(/background-position: ([^;]+);/)[1]), 0, 'without animation (reduced motion) the coral logo shows');
  assert.match(logo, /animation: ppi-logos 4s step-end infinite;/);
  const at = css.indexOf('@keyframes ppi-logos {');
  assert.ok(at >= 0, '@keyframes ppi-logos');
  const steps = [...css.slice(at, css.indexOf('\n}', at)).matchAll(/(\d+)% \{ background-position: ([^;]+); \}/g)];
  assert.deepEqual(steps.map((m) => Number(m[1])), [10, 20, 30, 40, 50, 60, 70, 80, 90]);
  steps.forEach((m, i) => assert.equal(shown(m[2]), i + 1, `${m[1]}% shows ${LOADER[i + 1]}`));
  // 4 s for 10 logos: 400 ms each, under 3 changes a second (WCAG 2.3.1).
  assert.ok(4000 / LOADER.length > 1000 / 3);
  assert.match(ppiCss, /@media \(prefers-reduced-motion: reduce\) \{\s*\*, \*::before, \*::after \{ animation: none !important;/);
}

test('loading: the 10 logos take turns in the middle of the page', () => {
  assert.deepEqual([...LOADER_COLOURS], LOADER);
  checkLoader(appCss, '.gate > p[role="status"]', (colour) => LOADER_COLOURS.includes(colour));
  // Only "Memuat…" and "Sedang dimulai…" are plain status lines; every other
  // gate message is an alert (kind), so no other message gets the logos.
  assert.equal([...mainJs.matchAll(/gate\(MESSAGES\.(\w+)\)/g)].map((m) => m[1]).sort().join(), 'loading,loading,wakingUp,wakingUp');
  // A slow sign-in (signin.js onWait): the same loader, and from 10 s a second line in it.
  assert.ok(mainJs.includes("gate(MESSAGES.wakingUp, { more: stage === 'long' ? MESSAGES.wakingUpLong : '' });"));
  assert.ok(mainJs.includes("} else if (message) parts.push(h('p', { role }, message, more ? h('span', { class: 'wait-more' }, more) : null));"));
});
