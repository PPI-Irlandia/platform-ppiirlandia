// The page's words and the page scripts' limits: every server error has a
// message, the approved texts are word for word, no HTML is written from
// strings, nothing is kept in the browser except the sign-in state and the
// theme, and the page talks only to its own API and Logto.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

import { APPROVED, ERRORS, SETTINGS_URL, bylineText, errorText, formatDate, formatTime, MESSAGES, statusText, TEXTS } from '../../web/labels.js';

const web = (name) => readFileSync(new URL(`../../web/${name}`, import.meta.url), 'utf8');
const server = (name) => readFileSync(new URL(`../../server/${name}`, import.meta.url), 'utf8');
const SCRIPTS = readdirSync(new URL('../../web/', import.meta.url)).filter((name) => name.endsWith('.js'));
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

test('every error code and reason the server can answer has its own message', () => {
  const codes = new Set();
  for (const name of ['server.js', 'articles.js', 'store.js', 'images.js']) {
    for (const [, c] of server(name).matchAll(/(?:Error\(\d{3}, |error: |code: |reason: )'([a-z_]+)'/g)) codes.add(c);
  }
  // Answered before the page has a session, or to a broken request: the
  // page shows its own sign-in or error message for these.
  for (const c of ['unauthorized', 'server_error', 'not_ready', 'sign_in_unavailable', 'wrong_origin', 'method_not_allowed', 'json_only']) codes.delete(c);
  assert.ok(codes.size >= 20, [...codes].join());
  for (const c of codes) assert.ok(Object.hasOwn(ERRORS, c), `no message for ${c}`);
  // The content checker's reasons the page can cause (the editor cannot make the others).
  for (const c of ['title', 'summary', 'category', 'language', 'empty', 'too_long', 'images', 'table', 'link', 'alt', 'caption', 'depth', 'reason']) {
    assert.ok(Object.hasOwn(ERRORS, c), `no message for ${c}`);
  }
  assert.equal(errorText({ error: 'limit' }), ERRORS.limit);
  assert.equal(errorText({ error: 'bad_content', reason: 'link' }), ERRORS.link);
  assert.equal(errorText({ error: 'bad_request', reason: 'ticks' }), ERRORS.ticks);
  assert.equal(errorText({ error: 'bad_content', reason: 'mark' }), ERRORS.bad_content, 'a reason the editor cannot cause');
  assert.equal(errorText({ error: 'bad_content', reason: 'nope' }), ERRORS.bad_content);
  assert.equal(errorText({ error: 'wrong_state', reason: 'ticks' }), ERRORS.wrong_state, 'a reason only for bad_content and bad_request');
  assert.equal(errorText({ error: 'toString' }), ERRORS.failed, 'no prototype keys');
  assert.equal(errorText({ error: 'bad_request', reason: 'constructor' }), ERRORS.bad_request);
  assert.equal(errorText(null), ERRORS.failed);
});

test('the approved texts, word for word (task #artikel, 26 Dec 2026)', () => {
  assert.deepEqual({ ...APPROVED.statuses }, {
    draft: 'Draf', submitted: 'Menunggu tinjauan', revision: 'Perlu revisi', rejected: 'Ditolak', approved: 'Disetujui', live: 'Tayang',
  });
  assert.deepEqual({ ...APPROVED.categories }, {
    berita: 'Berita', opini: 'Opini', 'pengalaman-studi': 'Pengalaman Studi', 'tips-info': 'Tips & Info', budaya: 'Budaya', acara: 'Acara',
  });
  assert.deepEqual({ ...APPROVED.bylines }, { name: 'Nama saja', full: 'Nama, universitas, dan jenjang studi', anon: 'Anonim' });
  assert.equal(APPROVED.anonName, 'Anggota PPI Irlandia');
  assert.equal(APPROVED.anonNote, 'Nama Anda tidak ditampilkan kepada pembaca. Pengurus PPI Irlandia yang meninjau artikel tetap dapat melihatnya.');
  assert.equal(APPROVED.websiteNotLive, 'Artikel ini akan tayang di website PPI Irlandia, yang saat ini masih dalam tahap pengembangan. Artikel akan tayang setelah website selesai dan artikel lulus tinjauan pengurus PPI Irlandia.');
  assert.equal(APPROVED.websiteLive, 'Artikel ini akan tayang setelah lulus tinjauan pengurus PPI Irlandia.');
  assert.equal(APPROVED.deleteWarning('26 Januari 2027'), 'Draf ini akan dihapus pada 26 Januari 2027 karena tidak diubah selama hampir 12 bulan.');
  assert.equal(APPROVED.fixOnly, 'Hanya untuk memperbaiki salah ketik. Untuk perubahan besar, kirim kembali ke penulis.');
  assert.equal(APPROVED.fixWarning, 'Ini hanya untuk perbaikan kecil. Untuk menambah baris, mengubah format, atau perubahan besar, harap kirim kembali ke penulis.');
  assert.equal(APPROVED.fixSendBack, 'Kirim kembali ke penulis');
  assert.equal(TEXTS.title, 'Tulis Artikel');
});

test('the page shows the approved texts as they are', () => {
  const html = web('index.html');
  for (const key of ['anonNote', 'revealNote', 'ownWork', 'photoRights', 'peopleAgree', 'fixOnly', 'fixWarning', 'fixSendBack']) {
    assert.ok(html.includes(`>${escape(APPROVED[key])}<`), key);
  }
  for (const [slug, name] of Object.entries(APPROVED.categories)) assert.ok(html.includes(`<option value="${slug}">${escape(name)}</option>`), slug);
  for (const [mode, label] of Object.entries(APPROVED.bylines)) assert.ok(html.includes(`<label for="byline-${mode}">${label}</label>`), mode);
  assert.ok(html.includes(`${APPROVED.fullOffBefore}<a href="${SETTINGS_URL}"`), 'option 2 off: link to Pengaturan');
  assert.match(html, new RegExp(`>${APPROVED.fullOffLink}</a>\\${APPROVED.fullOffAfter}`));
  // Nothing preselected: the writer picks the name.
  for (const input of html.match(/<input [^>]*name="byline"[^>]*>/g) ?? []) assert.doesNotMatch(input, /\schecked\b/);
  assert.equal((html.match(/name="byline"/g) ?? []).length, 3);
  // The website notice comes from one setting (/config.json websiteLive).
  assert.match(web('main.js'), /me\?\.websiteLive \? APPROVED\.websiteLive : APPROVED\.websiteNotLive/);
});

test('statuses and the writer\'s name as readers see it', () => {
  assert.equal(statusText({ state: 'draft' }), 'Draf');
  assert.equal(statusText({ state: 'approved', live: true }), 'Tayang');
  assert.equal(statusText({ state: 'draft', live: true }), 'Draf · Tayang');
  assert.equal(statusText({ state: 'toString' }), '');
  const member = { name: 'Contoh Anggota', university: 'Universitas Contoh', level: 'S2' };
  assert.equal(bylineText('name', member), 'Contoh Anggota');
  assert.equal(bylineText('full', member), 'Contoh Anggota, Universitas Contoh, S2');
  assert.equal(bylineText('anon', member), 'Anggota PPI Irlandia');
  assert.equal(bylineText('full', { name: 'Contoh Anggota', university: 'Universitas Contoh' }), '', 'option 2 needs the level');
  assert.equal(bylineText('name', {}), '');
});

test('sign-in messages are the approved texts of the other apps', () => {
  const other = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
  const platform = other('platform/web/common.js') + other('platform/web/index.html');
  for (const key of ['wakingUp', 'wakingUpLong', 'loading', 'signIn', 'sessionEnded', 'signInFailed', 'unavailable', 'tryAgain', 'error']) {
    assert.ok(platform.includes(MESSAGES[key]), `${key} as in apps/platform`);
  }
  assert.ok(other('qr/web/labels.js').includes(`denied: '${MESSAGES.denied}'`), 'denied as in apps/qr');
  assert.equal(MESSAGES.notReady, 'Tulis Artikel belum siap. Coba lagi nanti.');
});

test('every text main.js uses exists, and no text holds HTML', () => {
  const main = web('main.js');
  for (const [group, table] of [['TEXTS', TEXTS], ['MESSAGES', MESSAGES], ['ERRORS', ERRORS], ['APPROVED', APPROVED]]) {
    for (const [, key] of main.matchAll(new RegExp(`\\b${group}\\.(\\w+)`, 'g'))) assert.ok(key in table, `${group}.${key}`);
  }
  const call = (value) => (typeof value === 'function' ? value(...[7, 12, 30, 40].slice(0, value.length)) : value);
  const flat = (group) => Object.fromEntries(Object.entries(group).map(([k, v]) => [k, v && typeof v === 'object' ? flat(v) : call(v)]));
  const all = JSON.stringify([TEXTS, ERRORS, MESSAGES, APPROVED].map(flat));
  assert.doesNotMatch(all, /[<>]/);
});

test('times are shown in Irish time', () => {
  assert.equal(formatTime('2026-07-01T12:05:00Z'), formatTime('2026-07-01T12:05:00.000Z'));
  assert.match(formatTime('2026-07-01T12:05:00Z'), /13[.:]05/, 'summer time: UTC+1');
  assert.match(formatTime('2026-12-26T12:05:00Z'), /12[.:]05/);
  assert.equal(formatTime('nope'), '');
  assert.equal(formatDate('2026-12-31T23:30:00Z'), '31 Desember 2026');
  assert.equal(formatDate('2026-06-30T23:30:00Z'), '1 Juli 2026', 'Irish summer time');
  assert.equal(formatDate(undefined), '');
});

test('the page scripts never write HTML from strings or run strings as code', () => {
  for (const name of SCRIPTS) {
    const src = code(web(name));
    for (const sink of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function', 'srcdoc', "setTimeout('", 'DOMParser', 'createContextualFragment']) {
      assert.ok(!src.includes(sink), `${name} uses ${sink}`);
    }
  }
  // Articles are built node by node from the checked JSON (web/render.js).
  assert.match(web('render.js'), /document\.createElement/);
});

test('the page talks only to its own API, its config and Logto', () => {
  for (const name of SCRIPTS.filter((n) => n !== 'signin.js')) {
    const src = code(web(name));
    assert.doesNotMatch(src, /sendBeacon|XMLHttpRequest|WebSocket|EventSource|RTCPeerConnection|importScripts/, name);
    // Nothing kept outside sign-in (signin.js) and the theme (theme.js).
    assert.doesNotMatch(src, /\blocalStorage\b|\bsessionStorage\b|indexedDB|caches\.|serviceWorker|document\.cookie/, name);
    for (const url of src.match(/https?:\/\/[a-z][^\s'"`)]*/g) ?? []) {
      assert.ok(['https://platform.ppiirlandia.com', SETTINGS_URL].includes(url), `${name}: ${url}`);
    }
  }
  const calls = [...code(web('main.js')).matchAll(/\bfetch\(([^,)]+)/g)].map((m) => m[1].trim());
  assert.deepEqual(calls.sort(), ["'/config.json'", 'url'], 'the API helper and the config');
  const paths = new Set([...web('main.js').matchAll(/[`']\/api\/([a-z]+)/g)].map((m) => m[1]));
  assert.deepEqual([...paths].sort(), ['articles', 'me', 'review']);
  // Photos come only from this app's API, never from the bucket.
  assert.ok(web('main.js').includes("`/api/${review ? 'review/' : ''}images/${encodeURIComponent(id)}`"));
  assert.doesNotMatch(code(web('main.js')), /storage\.googleapis|storage\.cloud\.google/);
});

test('no inline script or style in the page (the CSP allows neither)', () => {
  const html = web('index.html');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/);
  assert.doesNotMatch(html, /\sstyle=|<style|\son[a-z]+=/i);
  // No style written from a script (schema.js only reads a pasted text's alignment).
  for (const name of SCRIPTS) assert.doesNotMatch(code(web(name)), /\.style(?:\.\w+)?\s*=[^=]|\.style\.setProperty|cssText|setAttribute\('style'/, name);
  // Tiptap adds no <style> of its own; alignment is a class.
  assert.match(web('editor.js'), /injectCSS: false/);
});

test('the page: language, title, favicon, link back to the platform, not indexed', () => {
  const html = web('index.html');
  assert.ok(html.includes('<html lang="id">'));
  assert.ok(html.includes('<title>Tulis Artikel · PPI Irlandia</title>'));
  assert.ok(html.includes('<link rel="icon" type="image/svg+xml" href="/brand/ppi-8bit-sky-blue.svg">'));
  assert.ok(html.includes('<meta name="viewport" content="width=device-width, initial-scale=1">'));
  assert.ok(html.includes('href="https://platform.ppiirlandia.com"'));
  assert.doesNotMatch(html, /<iframe|<object|<embed/);
});
