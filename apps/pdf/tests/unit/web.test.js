// The page's words, and checks that files stay in the browser: no upload,
// no storage, no HTML built from strings, no code from elsewhere.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

import { ERRORS, MESSAGES, TEXTS, TOOLS } from '../../web/labels.js';

const web = (name) => readFileSync(new URL(`../../web/${name}`, import.meta.url), 'utf8');
const SCRIPTS = readdirSync(new URL('../../web/', import.meta.url)).filter((name) => name.endsWith('.js'));

test('the texts decided by the IT lead (#pdf), word for word', () => {
  assert.equal(TEXTS.title, 'PDF Tool');
  assert.equal(TEXTS.privacy, 'File Anda diolah di perangkat ini dan tidak pernah dikirim ke server.');
  assert.equal(ERRORS.pdfTooBig, 'File ini lebih dari 50 MB. Agar tetap lancar di HP, batasnya 50 MB per file dan 100 MB untuk semua file sekaligus.');
  assert.equal(ERRORS.password, 'PDF ini dilindungi kata sandi. PDF dengan kata sandi belum didukung. Buka kuncinya dulu di aplikasi lain, lalu coba lagi.');
  assert.equal(ERRORS.notPdf, 'File ini bukan PDF.');
  assert.equal(ERRORS.damaged, 'PDF ini tidak bisa dibaca. Mungkin filenya rusak.');
});

test('sign-in and error messages are the approved texts of the other apps', () => {
  const other = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
  const platform = other('platform/web/common.js') + other('platform/web/index.html');
  for (const key of ['wakingUp', 'loading', 'signIn', 'sessionEnded', 'signInFailed', 'unavailable', 'error']) {
    assert.ok(platform.includes(MESSAGES[key]), `${key} as in apps/platform`);
  }
  assert.ok(other('qr/web/labels.js').includes(`denied: '${MESSAGES.denied}'`), 'denied as in apps/qr');
  assert.equal(MESSAGES.notReady, 'PDF Tool belum siap. Coba lagi nanti.');
});

test('the nine tools, in order', () => {
  assert.deepEqual(TOOLS.map((t) => [t.id, t.name]), [
    ['merge', 'Gabung PDF'], ['split', 'Pisah PDF'], ['organize', 'Atur halaman'], ['images', 'JPG/PNG ke PDF'], ['png', 'PDF ke PNG'],
    ['numbers', 'Nomor halaman'], ['watermark', 'Watermark teks'], ['compress', 'Kompres PDF'], ['sign', 'Tanda tangan'],
  ]);
  const src = web('tools.js');
  const builders = src.slice(src.indexOf('const BUILDERS'), src.indexOf('});', src.indexOf('const BUILDERS')));
  assert.deepEqual([...builders.matchAll(/^ {2}(\w+): \w+Tool,$/gm)].map((m) => m[1]), TOOLS.map((t) => t.id), 'every tool has a builder');
});

// The texts as approved in the pull request: a changed text changes this
// fingerprint. Update it only with a new approval (and say so in the PR).
test('no text changes without approval', () => {
  const call = (value) => (typeof value === 'function' ? value(...[7, 12, 30].slice(0, value.length)) : value);
  const all = JSON.stringify([TEXTS, TOOLS, ERRORS, MESSAGES].map((group) => (Array.isArray(group) ? group : Object.fromEntries(Object.entries(group).map(([k, v]) => [k, call(v)])))));
  assert.doesNotMatch(all, /[<>]/, 'no HTML in any text');
  assert.equal(createHash('sha256').update(all).digest('hex').slice(0, 16), FINGERPRINT);
});
// Changed in #fixing: the sign-in waiting line and "Coba lagi", worded by
// the requester (MESSAGES.wakingUpLong and MESSAGES.tryAgain).
const FINGERPRINT = 'f417ce2d374bd23d';

test('the sign-in waiting texts, as the requester worded them', () => {
  assert.equal(MESSAGES.wakingUp, 'Sedang dimulai, mohon tunggu sebentar…');
  assert.equal(MESSAGES.wakingUpLong, 'Ini bisa memakan waktu sampai 1 menit.');
  assert.equal(MESSAGES.tryAgain, 'Coba lagi');
});

test('the page shows the same words as labels.js', () => {
  const html = web('index.html');
  for (const key of ['title', 'back', 'signOut', 'privacy', 'allTools', 'chooseTool']) assert.ok(html.includes(TEXTS[key]), key);
  assert.ok(html.includes(`>${MESSAGES.loading}<`));
  assert.ok(html.includes('<html lang="id">'));
  assert.ok(html.includes('<title>PDF Tool · PPI Irlandia</title>'));
});

test('the page scripts never write HTML from strings or run strings as code', () => {
  for (const name of SCRIPTS) {
    const src = web(name);
    for (const sink of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function', 'DOMParser', 'srcdoc', 'setTimeout(\'', 'importScripts']) {
      assert.ok(!src.includes(sink), `${name} uses ${sink}`);
    }
  }
});

test('files never leave the browser: the page calls only config and access', () => {
  const calls = SCRIPTS.flatMap((name) => [...web(name).matchAll(/\bfetch(?:WhileWaking)?\(([^,)]+)/g)].map((m) => `${name}:${m[1].trim()}`));
  // fetchWhileWaking(url, …) is the helper itself, which calls fetch(url, …).
  assert.deepEqual(calls.sort(), ["main.js:'/api/access'", "main.js:'/config.json'", 'main.js:url', 'main.js:url'].sort());
  for (const name of SCRIPTS.filter((n) => n !== 'signin.js')) {
    const src = web(name).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(src, /sendBeacon|XMLHttpRequest|WebSocket|EventSource|RTCPeerConnection|FormData/, name);
    // Nothing is kept: no storage APIs outside sign-in (signin.js keeps the
    // sign-in state, see docs/data-map.md).
    assert.doesNotMatch(src, /\blocalStorage\b|\bsessionStorage\b|indexedDB|caches\.|serviceWorker|document\.cookie/, name);
    // No code or links from elsewhere, except the way back to the platform.
    for (const url of src.match(/https?:\/\/[^\s'"`)]+/g) ?? []) assert.equal(url, 'https://platform.ppiirlandia.com', `${name}: ${url}`);
  }
});

test('pdf.js runs with its worker from this site, without WebAssembly or eval', () => {
  const render = web('render.js');
  assert.match(render, /useWasm: false/);
  assert.match(render, /'\/pdfjs\/pdf\.worker\.min\.mjs'/);
  assert.match(render, /standardFontDataUrl: '\/pdfjs\/standard_fonts\/'/);
  assert.match(render, /cMapUrl: '\/pdfjs\/cmaps\/'/);
});

test('no inline script or style in the page (the CSP allows neither)', () => {
  const html = web('index.html');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/);
  assert.doesNotMatch(html, /\sstyle=|<style|\son[a-z]+=/i);
  for (const name of SCRIPTS) assert.doesNotMatch(web(name), /\.style\.cssText|setAttribute\('style'/, name);
});

test('favicon from this site and a link back to the platform', () => {
  const html = web('index.html');
  assert.ok(html.includes('<link rel="icon" type="image/svg+xml" href="/brand/ppi-8bit-sky-blue.svg">'));
  assert.ok(html.includes('<a href="https://platform.ppiirlandia.com">Kembali ke platform</a>'));
  assert.ok(html.includes('<meta name="viewport" content="width=device-width, initial-scale=1">'));
});
