// The page's words and the page scripts' limits: every server error has a
// message, no HTML is written from strings, nothing is kept in the browser
// except the sign-in state and the theme, and the page talks only to its own
// API and Logto.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

import { ERRORS, errorText, formatTime, MESSAGES, TEXTS } from '../../web/labels.js';
import { NO_NAME } from '../../web/nama.js';

const web = (name) => readFileSync(new URL(`../../web/${name}`, import.meta.url), 'utf8');
const server = (name) => readFileSync(new URL(`../../server/${name}`, import.meta.url), 'utf8');
const SCRIPTS = readdirSync(new URL('../../web/', import.meta.url)).filter((name) => name.endsWith('.js'));
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('every error code the server can answer has its own message', () => {
  const codes = new Set();
  for (const name of ['server.js', 'blasts.js', 'store.js']) {
    for (const [, c] of server(name).matchAll(/(?:BlastError\(\d{3}, |error: |code: )'([a-z_]+)'/g)) codes.add(c);
  }
  for (const c of ['unauthorized', 'server_error', 'not_ready', 'sign_in_unavailable', 'wrong_origin', 'method_not_allowed', 'json_only', 'bad_request']) codes.delete(c);
  assert.ok(codes.size >= 15, [...codes].join());
  for (const c of codes) assert.ok(ERRORS[c], `no message for ${c}`);
  assert.equal(errorText({ error: 'quota' }), ERRORS.quota);
  assert.equal(errorText({ error: 'bad_content', reason: 'link' }), ERRORS.link);
  assert.equal(errorText({ error: 'bad_content', reason: 'nope' }), ERRORS.bad_content);
  assert.equal(errorText({ error: 'toString' }), ERRORS.failed, 'no prototype keys');
  assert.equal(errorText(null), ERRORS.failed);
});

test('"sent" means accepted by the SMTP server, and the page says so', () => {
  const all = JSON.stringify(TEXTS);
  assert.deepEqual({ ...TEXTS.templates }, { announcement: 'Opsi 1', event: 'Opsi 2', newsletter: 'Opsi 3', plain: 'Polos' });
  assert.equal(TEXTS.sentMeans, 'Terkirim = diterima server pengirim, namun belum tentu sampai di kotak masuk');
  assert.equal(ERRORS.quota, 'Kuota hari ini habis, lanjutkan besok');
});

test('sign-in messages are the approved texts of the other apps', () => {
  const other = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
  const platform = other('platform/web/common.js') + other('platform/web/index.html');
  for (const key of ['wakingUp', 'wakingUpLong', 'loading', 'signIn', 'sessionEnded', 'signInFailed', 'unavailable', 'tryAgain', 'error']) {
    assert.ok(platform.includes(MESSAGES[key]), `${key} as in apps/platform`);
  }
  assert.ok(other('qr/web/labels.js').includes(`denied: '${MESSAGES.denied}'`), 'denied as in apps/qr');
  assert.equal(MESSAGES.notReady, 'Blast Mail belum siap. Coba lagi nanti.');
});

test('every text main.js uses exists, and no text holds HTML', () => {
  const main = web('main.js');
  for (const [group, table] of [['TEXTS', TEXTS], ['MESSAGES', MESSAGES], ['ERRORS', ERRORS]]) {
    for (const [, key] of main.matchAll(new RegExp(`\\b${group}\\.(\\w+)`, 'g'))) assert.ok(key in table, `${group}.${key}`);
  }
  const call = (value) => (typeof value === 'function' ? value(...[7, 12, 30, 40].slice(0, value.length)) : value);
  const all = JSON.stringify([TEXTS, ERRORS, MESSAGES].map((group) => Object.fromEntries(Object.entries(group).map(([k, v]) => [k, call(v)]))));
  // The approved line about the format "Nama Lengkap <email>" is the only one
  // with < and >; it goes into the page as text.
  assert.equal(TEXTS.recipientsFormat, 'Format: Nama Lengkap <email>, pisahkan dengan koma. Contoh: Budi Santoso <budi@gmail.com>, Siti Aminah <siti@tcd.ie>');
  assert.doesNotMatch(all.replace(TEXTS.recipientsFormat, ''), /[<>]/);
});

test('{nama} and the member list: the approved wording', () => {
  const html = web('index.html');
  const escaped = (text) => text.replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  assert.equal(TEXTS.nameNote, 'Tulis {nama} untuk menyapa penerima dengan namanya, misalnya: Halo {nama}. Jika nama tidak ada, akan tertulis Sahabat PPI.');
  assert.equal(NO_NAME, 'Sahabat PPI');
  assert.deepEqual([TEXTS.pickMembers, TEXTS.sampleCsv, TEXTS.insertName, TEXTS.pickerAll], ['Pilih dari Anggota Aktif', 'Unduh contoh CSV', 'Sisipkan nama', 'Pilih semua']);
  for (const key of ['nameNote', 'recipientsFormat', 'pickMembers', 'sampleCsv', 'insertName', 'insertNameTitle', 'pickerLoading', 'pickerSearch', 'pickerKinds',
    'pickerEveryone', 'pickerStudents', 'pickerAlumni', 'pickerAll', 'pickerList', 'pickerAdd', 'pickerClose']) {
    assert.ok(html.includes(`>${escaped(TEXTS[key])}<`) || html.includes(`="${TEXTS[key]}"`), key);
  }
  // Each reason a person in the list is refused has its own words.
  assert.equal(new Set(['address', 'name', 'example'].map((reason) => TEXTS.invalidLine(1, 'x', reason))).size, 3);
});

test('times are shown in Irish time', () => {
  assert.equal(formatTime('2026-07-01T12:05:00Z'), formatTime('2026-07-01T12:05:00.000Z'));
  assert.match(formatTime('2026-07-01T12:05:00Z'), /13[.:]05/, 'summer time: UTC+1');
  assert.match(formatTime('2026-12-26T12:05:00Z'), /12[.:]05/);
  assert.equal(formatTime('nope'), '');
});

test('the page scripts never write HTML from strings or run strings as code', () => {
  for (const name of SCRIPTS) {
    const src = code(web(name));
    for (const sink of ['outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function', 'srcdoc', "setTimeout('", 'innerHTML =', 'innerHTML+=']) {
      assert.ok(!src.includes(sink), `${name} uses ${sink}`);
    }
    // The one read of innerHTML: editor nodes built from checked blocks,
    // handed to Squire, which passes them through sanitizeToFragment again.
    const reads = src.match(/innerHTML/g) ?? [];
    assert.equal(reads.length, name === 'main.js' ? 1 : 0, name);
    // DOMParser only as the editor's inert parser.
    assert.equal(src.includes('DOMParser'), name === 'editor.js', name);
  }
  assert.match(web('main.js'), /editor\.setHTML\(box\.innerHTML\)/);
  assert.match(web('main.js'), /sanitizeToDOMFragment/);
});

test('the page talks only to its own API, its config and Logto', () => {
  for (const name of SCRIPTS.filter((n) => n !== 'signin.js')) {
    const src = code(web(name));
    assert.doesNotMatch(src, /sendBeacon|XMLHttpRequest|WebSocket|EventSource|RTCPeerConnection|importScripts/, name);
    // Nothing kept outside sign-in (signin.js) and the theme (theme.js).
    assert.doesNotMatch(src, /\blocalStorage\b|\bsessionStorage\b|indexedDB|caches\.|serviceWorker|document\.cookie/, name);
    for (const url of src.match(/https?:\/\/[a-z][^\s'"`)]*/g) ?? []) assert.equal(url, 'https://platform.ppiirlandia.com', `${name}: ${url}`);
  }
  const calls = [...code(web('main.js')).matchAll(/\bfetch\(([^,)]+)/g)].map((m) => m[1].trim());
  assert.deepEqual(calls.sort(), ["'/config.json'", 'url'], 'the API helper and the config');
  for (const [, path] of web('main.js').matchAll(/[`']\/api\/([a-z]+)/g)) assert.ok(['me', 'blasts', 'members', 'preview', 'test', 'stop'].includes(path), path);
});

test('no inline script or style in the page (the CSP allows neither)', () => {
  const html = web('index.html');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/);
  assert.doesNotMatch(html, /\sstyle=|<style|\son[a-z]+=/i);
  for (const name of SCRIPTS) assert.doesNotMatch(web(name), /\.style\.cssText|setAttribute\('style'/, name);
});

test('the page: language, title, favicon, link back to the platform, the preview frame sandboxed', () => {
  const html = web('index.html');
  assert.ok(html.includes('<html lang="id">'));
  assert.ok(html.includes('<title>Blast Mail · PPI Irlandia</title>'));
  assert.ok(html.includes('<link rel="icon" type="image/svg+xml" href="/brand/ppi-8bit-sky-blue.svg">'));
  assert.ok(html.includes('<meta name="viewport" content="width=device-width, initial-scale=1">'));
  assert.ok(html.includes('href="https://platform.ppiirlandia.com"'));
  const frames = html.match(/<iframe[^>]*>/g) ?? [];
  assert.equal(frames.length, 2, 'the preview and a sent email');
  for (const frame of frames) {
    assert.match(frame, /\ssandbox="allow-popups allow-popups-to-escape-sandbox"/);
    assert.match(frame, /referrerpolicy="no-referrer"/);
  }
});
