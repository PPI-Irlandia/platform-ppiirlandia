// The design foundation (assets/ui, the board's design guideline) in the link
// pages: fonts and logo are the reviewed files, the tokens are the
// guideline's, every text pair passes WCAG AA in both themes, the editor's
// and the public pages' stylesheets add no colours and no spacing outside
// the scale, the editor has the logo header and the theme button, the public
// pages follow the device theme without JavaScript, and the theme script
// behaves. The same checks as apps/platform/tests/unit/design.test.js.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

import { FONT_FILES, ICON_FILES, LOGO_SHA256, checkAssets, checkCss, loadAssets, parseSums } from '../../server/assets.js';
import { renderPage } from '../../server/render.js';
import { MESSAGES } from '../../web/labels.js';
import { LOGOS } from '../../web/rules.js';

const UI = new URL('../../../../assets/ui/', import.meta.url);
const BRAND = new URL('../../../../assets/brand/', import.meta.url);
const read = (url) => readFileSync(url, 'utf8');
const sha256 = (body) => createHash('sha256').update(body).digest('hex');
const ppiCss = read(new URL('ppi.css', UI));
const web = (name) => read(new URL(`../../web/${name}`, import.meta.url));
const appCss = web('style.css');
const pageCss = web('page.css');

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

// ------------------------------------------------ this app's stylesheets --
const declarations = (css) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([a-z-]+)\s*:\s*([^;{}]+);/g)]
  .map((m) => [m[1], m[2].trim()]);

const NAMED_COLOURS = /\b(white|black|red|green|blue|gr[ae]y|yellow|orange|purple|pink|brown|silver|navy|teal|maroon|olive|lime|aqua|fuchsia|gold|beige|ivory|cyan|magenta)\b/i;
const SHEETS = [['web/style.css', appCss, 20], ['web/page.css', pageCss, 10]];

test('web/style.css and web/page.css have no colour values: tokens only', () => {
  for (const [name, sheet] of SHEETS) {
    const css = sheet.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, `${name}: hex colour`);
    assert.doesNotMatch(css, /\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i, `${name}: colour function`);
    assert.doesNotMatch(css, /:root|\[data-theme/, `${name}: no theme blocks of its own (ppi.css has them)`);
    for (const [property, value] of declarations(css)) {
      const bare = value.replace(/var\(--[a-z0-9-]+\)/g, '').replace(/url\([^)]*\)/g, '');
      assert.doesNotMatch(bare, NAMED_COLOURS, `${name}: ${property}: ${value}`);
      assert.ok(!property.startsWith('--') || property === '--status-icon', `${name}: no tokens of its own: ${property}`);
    }
  }
});

test('the stylesheets space only with the scale and keep text at 14 px or more', () => {
  const SPACING = /^(margin|padding|gap|row-gap|column-gap|inset|top|right|bottom|left)(-.+)?$/;
  const allowed = /^(0|auto|100%|var\(--space-[1-9]\))$/;
  for (const [name, sheet, least] of SHEETS) {
    let checked = 0;
    for (const [property, value] of declarations(sheet)) {
      if (SPACING.test(property)) {
        checked += 1;
        for (const part of value.split(/\s+/)) {
          assert.match(part, allowed, `${name}: ${property}: ${value}`);
        }
      }
      if (property === 'font-size') {
        assert.match(value, /^var\(--text-[a-z0-9-]+\)$/, `${name}: ${property}: ${value}`);
      }
      if (property === 'font') {
        assert.match(value, /var\(--text-[a-z0-9-]+\)/, `${name}: ${property}: ${value}`);
      }
    }
    assert.ok(checked > least, `the spacing check saw ${name}`);
  }
});

const LOGO = '<img src="/brand/ppi-logo-main.svg" alt="PPI Irlandia" width="27" height="40">';

test('the editor loads the theme script, then ppi.css, then style.css, and shows the official logo', () => {
  const html = web('index.html');
  const order = ['<script src="/ui/theme.js"></script>', '<link rel="stylesheet" href="/ui/ppi.css">', '<link rel="stylesheet" href="/style.css">', '<script type="module" src="/app.js"></script>'];
  const at = order.map((tag) => html.indexOf(tag));
  assert.ok(at.every((i) => i > 0) && at[0] < at[1] && at[1] < at[2] && at[2] < at[3], 'order');
  assert.ok(html.includes(`<header class="site-header">\n    <div class="container">\n      <a class="brand" href="/">${LOGO}</a>`));
  assert.equal(html.match(/<h1\b/g).length, 1, 'one H1');
  assert.match(html, /<button type="button" class="btn btn-secondary theme-toggle" data-theme-toggle><span class="icon icon-moon" aria-hidden="true"><\/span><span class="theme-label">Mode gelap<\/span><\/button>/);
  assert.ok(html.includes('<main class="container">'));
  assert.ok(html.includes('<link rel="icon" type="image/svg+xml" href="/brand/ppi-8bit-sky-blue.svg">'), 'the 8-bit favicon stays');
  assert.doesNotMatch(html, /style=|<style/i, 'no inline styles (CSP style-src \'self\')');
});

test('the public pages and the 404 page follow the device theme with CSS only, and show the official logo', () => {
  const page = renderPage({ id: 1, name: 'budi-contoh', kind: 'org', displayName: 'Budi', bio: 'Bio', logo: 'teal', links: [{ id: 2, title: 'A' }] }, 'https://tree.example.test', 'https://platform.example.test').toString();
  for (const [name, html, home] of [['render.js', page, 'https://platform.example.test/'], ['not-found.html', web('not-found.html'), 'https://platform.ppiirlandia.com/']]) {
    assert.ok(html.includes('<html lang="id" data-theme="auto">'), name);
    const at = ['<link rel="stylesheet" href="/ui/ppi.css">', '<link rel="stylesheet" href="/page.css">'].map((tag) => html.indexOf(tag));
    assert.ok(at[0] > 0 && at[0] < at[1], `${name}: ppi.css, then page.css`);
    assert.doesNotMatch(html, /<script|theme\.js|data-theme-toggle/, `${name}: no script, no theme button`);
    const footer = html.slice(html.indexOf('<footer>'), html.indexOf('</footer>'));
    assert.ok(footer.includes(`<a class="ppi-home" href="${home}">${LOGO}</a>`), `${name}: official logo in the footer`);
    assert.ok(html.includes('<link rel="icon" type="image/svg+xml" href="/brand/ppi-8bit-sky-blue.svg">'), `${name}: 8-bit favicon`);
    assert.ok(html.includes('class="logo" src="/brand/ppi-8bit-'), `${name}: the 8-bit page logo stays`);
    assert.equal(html.match(/<h1\b/g).length, 1, `${name}: one H1`);
  }
  assert.match(pageCss, /\.logo \{[^}]*image-rendering: pixelated;/, 'the 8-bit logo stays sharp');
  assert.match(pageCss, /\.ppi-home img \{[^}]*height: 40px;/, 'the official logo is 40 px high');
  // The dark tokens for these pages come from ppi.css's prefers-color-scheme block.
  assert.match(ppiCss, /@media \(prefers-color-scheme: dark\) \{\s*\[data-theme="auto"\]/);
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

// --------------------------------------------------------------- editor --
test('placeholders use a token that passes 4.5:1 on the input in both themes', () => {
  assert.match(appCss, /::placeholder \{\s*color: var\(--border-strong\);\s*opacity: 1;\s*\}/);
  for (const [name, theme] of [['light', LIGHT], ['dark', DARK]]) {
    const ratio = contrast(theme['border-strong'], theme.surface);
    assert.ok(ratio >= 4.5, `${name}: placeholder is ${ratio.toFixed(2)}`);
  }
});

test('every button is a .btn; one primary per form; deleting is a danger button', () => {
  const html = web('index.html');
  const buttons = [...html.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]);
  assert.equal(buttons.length, 12);
  for (const tag of buttons) assert.match(tag, /class="btn( btn-(secondary|tertiary|danger)\b[^"]*)?[^"]*"/, tag);
  assert.doesNotMatch(html, /class="(primary|button)"/);
  for (const form of html.match(/<form\b[\s\S]*?<\/form>/g)) {
    assert.equal([...form.matchAll(/<button\b[^>]*class="btn"/g)].length, 1, `one primary button: ${form.slice(0, 30)}`);
  }
  assert.match(html, /<button id="delete" type="button" class="btn btn-danger" hidden>/);
  assert.match(html, /<button id="confirm-yes" type="button" class="btn btn-danger">/);
  assert.match(html, /<a id="view" class="btn btn-secondary"/);
  // Buttons the script makes.
  const main = web('main.js');
  const made = [...main.matchAll(/h\('button', \{([^}]*)\}/g)].map((m) => m[1]);
  assert.equal(made.length, 4);
  for (const props of made) assert.match(props, /class: 'btn( btn-secondary)?'/, props);
});

test('field errors get a danger border; every message carries an icon and words', () => {
  assert.match(appCss, /input\[aria-invalid="true"\],\s*textarea\[aria-invalid="true"\] \{\s*border: 2px solid var\(--danger\);/);
  for (const selector of ['.error::before', '.notice::before', '#status[data-kind="success"]::before', '#status[data-kind="error"]::before', '#hidden-notice::before', '.gate p[data-kind="info"]::before', '.gate p[data-kind="error"]::before', '.gate p[data-kind="loading"]::before']) {
    assert.ok(appCss.includes(selector), `${selector} has an icon`);
  }
  for (const icon of ['circle-x', 'circle-check', 'info', 'triangle-alert']) {
    assert.ok(appCss.includes(`url("/ui/icons/${icon}.svg")`), icon);
    assert.ok(ICON_FILES.includes(icon), `${icon} is served`);
  }
  const html = web('index.html');
  assert.ok(html.includes('<p id="hidden-notice" class="alert alert-warning" role="alert" hidden></p>'));
  assert.ok(html.includes('<section id="gate" class="gate card"><p role="status" data-kind="loading">Memuat…</p></section>'));
  const main = web('main.js');
  assert.match(main, /setAttribute\('aria-invalid', 'true'\)/);
  // Errors on the status line are marked as errors, successes as successes.
  assert.equal([...main.matchAll(/status\(MESSAGES\.error\)/g)].length, 0, 'every error status says it is one');
  assert.equal([...main.matchAll(/status\(MESSAGES\.error, 'error'\)/g)].length, 2);
  assert.match(main, /function status\(text, kind = 'success'\)/);
});

test('the gate shows the logo loader while loading and an icon with the words otherwise', async () => {
  const main = web('main.js');
  const body = main.slice(main.indexOf('function gateKind'), main.indexOf('function gate('));
  // The function as written in main.js, run on its own.
  const gateKind = vm.runInNewContext(`(${body.replace('function gateKind', 'function')})`, { MESSAGES });
  assert.equal(gateKind(MESSAGES.loading, 'status'), 'loading');
  assert.equal(gateKind(MESSAGES.wakingUp, 'status'), 'loading');
  assert.equal(gateKind(MESSAGES.denied, 'status'), 'info');
  assert.equal(gateKind(MESSAGES.sessionEnded, 'status'), 'info');
  assert.equal(gateKind(MESSAGES.unavailable, 'alert'), 'error');
  assert.equal(gateKind(MESSAGES.signInFailed, 'alert'), 'error');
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

test('loading: the 10 logos take turns in the middle of the page, without the gate card', () => {
  // The server serves the 10 page logos (server/index.js, the LOGOS list).
  checkLoader(appCss, '.gate p[data-kind="loading"]', (colour) => LOGOS.includes(colour));
  assert.match(appCss, /\.gate:has\(> p\[data-kind="loading"\]\) \{\s*margin-block: 0;\s*padding-block: 0;\s*border-color: transparent;\s*background: none;\s*\}/);
});

// ------------------------------------------------- slow sign-in (#fixing) --
test('a slow sign-in: the loader with a second line from 10 s, then "Coba lagi"', () => {
  const mainJs = web('main.js');
  assert.ok(mainJs.includes("onWait: waiting,"));
  assert.ok(mainJs.includes("gate(MESSAGES.wakingUp, { more: stage === 'long' ? MESSAGES.wakingUpLong : '' });"));
  assert.ok(mainJs.includes("parts.push(h('p', { role, 'data-kind': gateKind(message, role) }, message, more ? h('span', { class: 'wait-more' }, more) : null));"));
  assert.ok(mainJs.includes("gate(MESSAGES.unavailable, { role: 'alert', signIn: true, retry: signInUnavailable(error) });"));
  assert.ok(mainJs.includes("retry ? MESSAGES.tryAgain : MESSAGES.signIn"));
  assert.ok(mainJs.includes('if (signInUnavailable(error)) signInError(error);'), 'the callback page too');
});
