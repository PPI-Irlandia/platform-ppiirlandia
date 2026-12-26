// The design foundation (assets/ui, the board's design guideline) on the QR
// page: fonts and logo are the reviewed files, the tokens are the
// guideline's, every text pair passes WCAG AA in both themes, this app's
// stylesheet adds no colours and no spacing outside the scale, and the theme
// script behaves. The same checks as apps/platform/tests/unit/design.test.js,
// plus the QR page's own parts (switch, preview, history, messages).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

import { FONT_FILES, ICON_FILES, LOGO_SHA256, checkAssets, checkCss, loadAssets, parseSums } from '../../server/assets.js';
import { BRAND_FILES } from '../../server/brand.js';

const UI = new URL('../../../../assets/ui/', import.meta.url);
const BRAND = new URL('../../../../assets/brand/', import.meta.url);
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
  const assets = loadAssets(UI, BRAND);
  assert.equal(assets.size, 2 + FONT_FILES.length + ICON_FILES.length + 1);
  const readUi = (path) => readFileSync(new URL(path, UI));
  const readBrand = (name) => readFileSync(new URL(name, BRAND));
  const changed = (target, body) => (path) => (path === target ? Buffer.from(body) : readUi(path));
  assert.throws(() => checkAssets(changed('fonts/inter-400.woff2', 'wOF2 not the reviewed font'), readBrand), /inter-400\.woff2 does not match/);
  assert.throws(() => checkAssets(changed('fonts/SHA256SUMS', 'nonsense'), readBrand), /SHA256SUMS/);
  assert.throws(() => checkAssets(changed('icons/sun.svg', '<svg onload="alert(1)"></svg>'), readBrand), /icon sun\.svg/);
  assert.throws(() => checkAssets(changed('ppi.css', '@import "https://fonts.example.com/x.css";'), readBrand), /@import/);
  assert.throws(() => checkAssets(readUi, (name) => Buffer.from(`${readBrand(name)}<!-- changed -->`)), /official logo/);
  assert.throws(() => checkAssets((path) => { if (path === 'theme.js') throw new Error('ENOENT'); return readUi(path); }, readBrand), /theme\.js is missing/);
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
  assert.ok(html.includes('<h1 class="app-name">Buat Kode QR</h1>'));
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

// ------------------------------------------------------------- QR page --
test('the search placeholder uses a token that passes 4.5:1 on the input in both themes', () => {
  assert.match(appCss, /#search::placeholder \{\s*color: var\(--border-strong\);\s*opacity: 1;\s*\}/);
  for (const [name, theme] of [['light', LIGHT], ['dark', DARK]]) {
    const ratio = contrast(theme['border-strong'], theme.surface);
    assert.ok(ratio >= 4.5, `${name}: placeholder is ${ratio.toFixed(2)}`);
  }
});

test('every button is a .btn; one primary per form and dialog; inputs are .input', () => {
  const buttons = [...html.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]);
  assert.ok(buttons.length >= 9);
  for (const tag of buttons) assert.match(tag, /class="btn( btn-(secondary|tertiary|danger)\b[^"]*)?[^"]*"/, tag);
  assert.doesNotMatch(html, /class="primary"/);
  for (const block of html.match(/<(form|dialog)\b[\s\S]*?<\/\1>/g)) {
    assert.equal([...block.matchAll(/<button\b[^>]*class="btn(?: btn-danger)?"/g)].length, 1, `one main button: ${block.slice(0, 40)}`);
  }
  assert.match(html, /<button id="confirm-yes" type="button" class="btn btn-danger">Hapus riwayat<\/button>/, 'deleting is a danger button');
  for (const id of ['link', 'name', 'search', 'rename-name']) assert.match(html, new RegExp(`<input id="${id}" class="input"`), id);
  // Buttons the script builds: sign in (primary), back (secondary), history
  // actions (tertiary); a history entry is its own full-width button.
  assert.doesNotMatch(mainJs, /class: 'primary'/);
  assert.match(mainJs, /h\('button', \{ type: 'button', class: 'btn', onclick: startSignIn \}/);
  assert.match(mainJs, /class: 'btn btn-secondary', href: config\?\.platformUrl/);
  assert.equal([...mainJs.matchAll(/class: 'btn btn-tertiary'/g)].length, 2);
  assert.match(appCss, /\.entry \{[^}]*min-height: 44px;/, 'history entries are 44 px to tap');
});

test('messages and field errors carry an icon and words, not colour alone', () => {
  assert.ok(html.includes('<p id="link-error" class="field-error" role="alert" hidden></p>'));
  assert.match(mainJs, /h\('span', \{ class: 'icon icon-danger', 'aria-hidden': 'true' \}\), h\('span', \{\}, text\)/);
  assert.match(mainJs, /setAttribute\('aria-invalid', text \? 'true' : 'false'\)/, 'danger border from .input[aria-invalid]');
  // Gate messages: errors are danger alerts; "no access" a warning; "session
  // ended" information; each with its icon. Loading shows the logo loader.
  assert.match(mainJs, /kind = role === 'alert' \? 'danger' : ''/);
  assert.match(mainJs, /class: `alert alert-\$\{kind\}`, role \},\s*h\('span', \{ class: `icon icon-\$\{kind\}`, 'aria-hidden': 'true' \}\)/);
  assert.match(mainJs, /gate\(MESSAGES\.denied, \{ kind: 'warning', back: true \}\)/);
  assert.match(mainJs, /gate\(message, \{ kind: 'info', signIn: true \}\)/);
  for (const kind of ['danger', 'warning', 'info']) assert.match(ppiCss, new RegExp(`\\.icon-${kind} \\{`), kind);
  assert.ok(html.includes('<section id="gate" class="gate"><p role="status">Memuat…</p></section>'));
});

test('the "Logo PPI di tengah" switch: visible track and knob, on and off, both themes', () => {
  const rule = (selector) => {
    const m = appCss.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`));
    assert.ok(m, selector);
    return Object.fromEntries(declarations(m[1].endsWith(';') ? m[1] : `${m[1]};`));
  };
  const token = (value) => value.match(/var\(--([a-z-]+)\)/)?.[1];
  const off = { track: token(rule('.switch input').background), knob: token(rule('.switch input::before').background), edge: token(rule('.switch input').border) };
  const on = { track: token(rule('.switch input:checked').background), knob: token(rule('.switch input:checked::before').background) };
  assert.deepEqual(off, { track: 'surface-alt', knob: 'border-strong', edge: 'border-strong' });
  assert.deepEqual(on, { track: 'primary', knob: 'on-primary' });
  for (const [name, theme] of [['light', LIGHT], ['dark', DARK]]) {
    for (const [fg, bg] of [[off.knob, off.track], [off.edge, 'surface'], [on.knob, on.track], [on.track, 'surface']]) {
      const ratio = contrast(theme[fg], theme[bg]);
      assert.ok(ratio >= 3, `${name}: ${fg} on ${bg} is ${ratio.toFixed(2)}`);
    }
  }
});

test('the QR preview stays dark on light in dark mode: its own white box, no rounding', async () => {
  const preview = appCss.match(/#preview \{([^}]*)\}/)[1];
  assert.doesNotMatch(preview, /radius|background|filter|opacity|mix-blend/);
  assert.match(preview, /image-rendering: pixelated/);
  assert.doesNotMatch(appCss, /canvas|#result \{/);
  // rasterise() paints every pixel opaque white first, then the dark modules,
  // and keeps the quiet zone, whatever the page around it looks like.
  const { buildQr, rasterise } = await import('../../web/qr.js');
  const image = rasterise(buildQr('https://contoh.ppiirlandia.com/acara', null), 4);
  const corner = [...image.data.subarray(0, 4)];
  assert.deepEqual(corner, [255, 255, 255, 255]);
  const dark = image.data.filter((v, i) => i % 4 === 0 && v === 0).length;
  assert.ok(dark > 0, 'dark modules on the white box');
});

// ---------------------------------------------------- loading animation --
// "Memuat…" and "Sedang dimulai…" (web/style.css): the 10 PPI 8-bit logos take
// turns in the middle of the page, one every 400 ms, and stand still with
// reduced motion. The same check in every app (platform, QR, IT, shortlink,
// tree).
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
  checkLoader(appCss, '.gate > p[role="status"]', (colour) => BRAND_FILES.includes(`ppi-8bit-${colour}`));
  // Only "Memuat…" and "Sedang dimulai…" are plain status lines; every other
  // gate message is an alert (kind), so no other message gets the logos.
  assert.equal([...mainJs.matchAll(/gate\(MESSAGES\.(\w+)\)/g)].map((m) => m[1]).sort().join(), 'loading,loading,wakingUp,wakingUp');
  // A slow sign-in (signin.js onWait): the same loader, and from 10 s a second line in it.
  assert.ok(mainJs.includes("gate(MESSAGES.wakingUp, { more: stage === 'long' ? MESSAGES.wakingUpLong : '' });"));
  assert.ok(mainJs.includes("} else if (message) parts.push(h('p', { role }, message, more ? h('span', { class: 'wait-more' }, more) : null));"));
});
