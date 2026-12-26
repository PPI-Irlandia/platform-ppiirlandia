// Loads and checks the design foundation files Blast Mail serves
// (assets/ui/README.md), the official PPI logo and its PNG for emails. The
// same checks as apps/platform/server/assets.js:
//
//   /ui/ppi.css, /ui/theme.js        shared styles and the theme script
//   /ui/fonts/<name>.woff2           self-hosted fonts (FONT_FILES)
//   /ui/icons/<name>.svg             interface icons, Lucide (ICON_FILES)
//   /icons/<name>.svg                the editor toolbar's icons, Lucide,
//                                    Blast Mail's own (web/icons/, TOOL_ICONS)
//   /brand/ppi-logo-main.svg         the official logo, in the page header
//   /brand/ppi-8bit-sky-blue.svg     the favicon
//   /brand/ppi-8bit-<colour>.svg     the 10 logos of the loading animation
//                                    (LOADER_COLOURS, web/style.css)
//   /email/ppi-logo.png              the official logo as a PNG, for the
//                                    emails' banner (email clients do not
//                                    show SVG); made from the board's file,
//                                    checked by fingerprint
//
// They come from assets/ui/ and assets/brand/ at the repo root: in the image
// the Dockerfile copies them to /assets/ui/ and /assets/brand/, the same
// path relative to the app folder as in the repo. The lists are fixed: the
// server maps each exact URL to a file read here at start, never a request
// path to a file name (SEC-04). It refuses to start if a file is missing, a
// font differs from assets/ui/fonts/SHA256SUMS or the logo differs from the
// board's file, so a bad pull request fails in CI, not in production.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { EMAIL_LOGO_PATH } from './email.js';

// Scripts, event handlers or anything loaded from elsewhere in an SVG (the
// platform's check for app icons, apps/platform/server/apps.js).
export const UNSAFE_SVG = /<script|<foreignobject|\son[a-z]+\s*=|javascript:|(?:href|src)\s*=\s*["']?\s*(?:https?:|\/\/|data:)|@import|url\s*\(\s*["']?\s*(?:https?:|\/\/)/i;

export const FONT_FILES = Object.freeze([
  'dm-sans-700', 'dm-sans-800', 'inter-400', 'inter-600', 'courier-prime-400', 'courier-prime-700',
]);
export const ICON_FILES = Object.freeze([
  'sun', 'moon', 'info', 'circle-check', 'triangle-alert', 'circle-x', 'x',
]);
/** The editor toolbar's icons: unchanged lucide-static 1.96.0 files (the
 * version of assets/ui/icons/), kept in web/icons/ so only Blast Mail
 * redeploys when they change (web/style.css draws them). */
export const TOOL_ICONS = Object.freeze([
  'bold', 'italic', 'list', 'list-ordered', 'text-quote', 'link', 'unlink', 'undo-2', 'redo-2',
]);

/** The 10 PPI 8-bit logos that take turns while a page loads (web/style.css):
 * the platform's tile colours, not sky-blue (the favicon) or transparent.
 * The files stay unaltered; each must be a plain SVG (shapes only). */
export const LOADER_COLOURS = Object.freeze([
  'coral', 'tangerine', 'sunshine', 'lime', 'mint', 'teal', 'indigo', 'violet', 'magenta', 'pink',
]);

/** The favicon: the sky-blue 8-bit logo, like the other apps. */
export const FAVICON = 'sky-blue';

/** The official logo (context/brand/ppi-logo-main.svg), unaltered. */
export const LOGO_FILE = 'ppi-logo-main.svg';
export const LOGO_PATH = `/brand/${LOGO_FILE}`;
export const LOGO_SHA256 = 'e1dd0c715436922435a5dbc2583bcdbebb83369dd2236b590c731838debf7fca';
// The logo draws its colours with its own <style> block, which the page
// policy (style-src 'self') would block when the file is opened on its own.
// The file is pinned above, so this response alone allows inline styles.
export const LOGO_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'";

/** The PNG of the official logo for emails (assets/brand/README.md): 75 x
 * 112 px, shown 38 x 56. Pinned like the SVG. Webmail loads it from another
 * site, so it alone may be used cross-origin. */
export const EMAIL_LOGO_FILE = 'ppi-logo-main-email.png';
export const EMAIL_LOGO_SHA256 = '55cdd207f197c868fa5b0a5b4e73aadfa2634e6e8515345c1fbbfe857be576bc';
export const EMAIL_LOGO_HEADERS = Object.freeze({
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'cross-origin',
});

const MAX_ICON_BYTES = 4_000;
const MAX_LOGO_BYTES = 40_000;
const CSS = 'text/css; charset=utf-8';
const JS = 'text/javascript; charset=utf-8';
const SVG = 'image/svg+xml';
const LONG = 'public, max-age=3600'; // like the favicon
const SHORT = 'no-cache'; // like /style.css: always checked, so a deploy shows at once

// ppi.css may only point at its own fonts/ and icons/ folders: no @import,
// no other address (self-hosted, never Google Fonts or a CDN).
const CSS_URL = /url\(\s*(["']?)([^"')]*)\1\s*\)/g;
const LOCAL_CSS_URL = /^(?:fonts\/[a-z0-9-]+\.woff2|icons\/[a-z0-9-]+\.svg)$/;

const sha256 = (body) => createHash('sha256').update(body).digest('hex');

/** "hash  name" lines of a sha256sum file, as a Map of name to hash. */
export function parseSums(text) {
  const sums = new Map();
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const match = /^([0-9a-f]{64}) [ *]([a-z0-9.-]+)$/.exec(line.trim());
    if (!match) throw new Error('assets/ui/fonts/SHA256SUMS has a line that is not "<sha256>  <file>"');
    sums.set(match[2], match[1]);
  }
  return sums;
}

/** Refuses a stylesheet that loads anything from elsewhere. */
export function checkCss(text) {
  if (/@import/i.test(text)) throw new Error('assets/ui/ppi.css must not use @import');
  for (const [, , url] of text.matchAll(CSS_URL)) {
    if (!LOCAL_CSS_URL.test(url)) throw new Error(`assets/ui/ppi.css may only use its own fonts/ and icons/, not ${url}`);
  }
}

/**
 * `readUi(path)` returns assets/ui/<path>, `readBrand(name)` returns
 * assets/brand/<name> and `readTool(name)` returns web/icons/<name>, as
 * Buffers (or throw). Returns a Map of URL path to
 * { type, body, cache, headers }.
 */
export function checkAssets(readUi, readBrand, readTool) {
  const read = (reader, label, path) => {
    try {
      return reader(path);
    } catch {
      throw new Error(`${label}/${path} is missing`);
    }
  };
  const assets = new Map();
  const add = (path, type, body, cache, headers = {}) => assets.set(path, Object.freeze({ type, body, cache, headers }));

  const css = read(readUi, 'assets/ui', 'ppi.css');
  checkCss(css.toString('utf8'));
  add('/ui/ppi.css', CSS, css, SHORT);
  add('/ui/theme.js', JS, read(readUi, 'assets/ui', 'theme.js'), SHORT);

  const sums = parseSums(read(readUi, 'assets/ui', 'fonts/SHA256SUMS').toString('utf8'));
  for (const name of FONT_FILES) {
    const file = `${name}.woff2`;
    const body = read(readUi, 'assets/ui', `fonts/${file}`);
    if (!sums.has(file) || sha256(body) !== sums.get(file) || body.subarray(0, 4).toString('latin1') !== 'wOF2') {
      throw new Error(`font ${file} does not match assets/ui/fonts/SHA256SUMS`);
    }
    add(`/ui/fonts/${file}`, 'font/woff2', body, LONG);
  }

  for (const name of ICON_FILES) {
    const body = read(readUi, 'assets/ui', `icons/${name}.svg`);
    const text = body.toString('utf8');
    // Lucide files start with a licence comment.
    if (body.length > MAX_ICON_BYTES || !/^\s*(?:<!--[^>]*-->\s*)?<svg[\s>]/.test(text) || UNSAFE_SVG.test(text)) {
      throw new Error(`icon ${name}.svg must be a plain SVG under ${MAX_ICON_BYTES} bytes without scripts or external references`);
    }
    add(`/ui/icons/${name}.svg`, SVG, body, LONG);
  }

  read(readTool, 'web/icons', 'LICENSE-lucide.txt');
  for (const name of TOOL_ICONS) {
    const body = read(readTool, 'web/icons', `${name}.svg`);
    const text = body.toString('utf8');
    if (body.length > MAX_ICON_BYTES || !/^\s*<!-- @license lucide-static v1\.96\.0 - ISC -->\s*<svg[\s>]/.test(text) || UNSAFE_SVG.test(text)) {
      throw new Error(`web/icons/${name}.svg must be an unchanged Lucide SVG under ${MAX_ICON_BYTES} bytes without scripts or external references`);
    }
    add(`/icons/${name}.svg`, SVG, body, LONG);
  }

  for (const colour of [FAVICON, ...LOADER_COLOURS]) {
    const file = `ppi-8bit-${colour}.svg`;
    const body = read(readBrand, 'assets/brand', file);
    const text = body.toString('utf8');
    if (body.length > MAX_LOGO_BYTES || !/^\s*<svg[\s>]/.test(text) || UNSAFE_SVG.test(text)) {
      throw new Error(`${file} must be a plain SVG under ${MAX_LOGO_BYTES} bytes without scripts or external references`);
    }
    add(`/brand/${file}`, SVG, body, LONG);
  }

  const logo = read(readBrand, 'assets/brand', LOGO_FILE);
  if (sha256(logo) !== LOGO_SHA256) {
    throw new Error(`${LOGO_FILE} is not the board's official logo file (it must stay unaltered)`);
  }
  add(LOGO_PATH, SVG, logo, LONG, { 'Content-Security-Policy': LOGO_CSP });

  const png = read(readBrand, 'assets/brand', EMAIL_LOGO_FILE);
  if (sha256(png) !== EMAIL_LOGO_SHA256) {
    throw new Error(`${EMAIL_LOGO_FILE} is not the approved PNG of the official logo`);
  }
  // Emails stay in inboxes for years: a day of caching is plenty.
  add(EMAIL_LOGO_PATH, 'image/png', png, 'public, max-age=86400', EMAIL_LOGO_HEADERS);
  return assets;
}

export function loadAssets(uiDir, brandDir, toolDir) {
  return checkAssets(
    (path) => readFileSync(new URL(path, uiDir)),
    (name) => readFileSync(new URL(name, brandDir)),
    (name) => readFileSync(new URL(name, toolDir)),
  );
}
