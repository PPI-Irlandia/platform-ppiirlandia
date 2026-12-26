// The page's words and checks that the page never puts values into the page
// as HTML. NOTICE and the 404 page are the wording approved with privacy
// notice v1.7; the rest is the draft in the PR (task #shortlink).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  entryMeta, ERRORS, formatDate, MESSAGES, NOTICE, NOTICE_LINK, PRIVACY_URL, removeConfirm, TEXTS,
} from '../../web/labels.js';

const web = (name) => readFileSync(new URL(`../../web/${name}`, import.meta.url), 'utf8');

test('the approved notice wording and 404 page, word for word', () => {
  assert.equal(NOTICE, 'Link dan akun pembuatnya disimpan oleh PPI. Link pendek bersifat publik, jadi jangan masukkan data pribadi ke dalam link.');
  assert.equal(NOTICE_LINK, 'Pemberitahuan Privasi');
  assert.ok(web('index.html').includes(`<p class="help notice">${NOTICE} <a href="${PRIVACY_URL}" target="_blank" rel="noopener noreferrer">${NOTICE_LINK}</a></p>`));
  const notFound = web('not-found.html');
  assert.ok(notFound.includes('<h1>Link tidak ditemukan.</h1>'));
  assert.ok(notFound.includes('<p>Link ini tidak ada atau sudah tidak aktif.</p>'));
  // No JavaScript: light or dark follows the device (data-theme="auto").
  assert.ok(notFound.includes('<html lang="id" data-theme="auto">'));
  assert.doesNotMatch(notFound, /<script|\sstyle=|<style|\son[a-z]+=/i);
});

test('the wording, word for word (draft until approved in the PR)', () => {
  assert.deepEqual({ ...TEXTS }, {
    title: 'Link Pendek',
    target: 'Link tujuan',
    code: 'Kode khusus (opsional)',
    codeHelp: '3-30 karakter: huruf kecil, angka, dan tanda hubung (-). Kosong = kode acak.',
    make: 'Buat link pendek',
    made: 'Link pendek Anda sudah jadi:',
    copy: 'Salin',
    copied: 'Tersalin.',
    open: 'Buka',
    mine: 'Link saya',
    search: 'Cari kode atau link',
    empty: 'Belum ada link.',
    noMatch: 'Tidak ada link yang cocok.',
    disabled: 'Dinonaktifkan oleh tim IT',
    remove: 'Hapus',
    removeYes: 'Hapus link',
    removed: 'Link dihapus.',
    back: 'Kembali ke platform',
    signOut: 'Keluar',
  });
  assert.deepEqual({ ...ERRORS }, {
    empty: 'Masukkan link.',
    scheme: 'Link harus diawali http:// atau https://.',
    tooLong: 'Link terlalu panjang (maks. 500 karakter). Coba pakai link yang lebih pendek.',
    credentials: 'Link tidak boleh berisi nama pengguna atau kata sandi.',
    ownDomain: 'Link tidak boleh mengarah ke s.ppiirlandia.com.',
    codeFormat: 'Kode harus 3-30 karakter: huruf kecil, angka, dan tanda hubung (-), tidak diawali atau diakhiri tanda hubung.',
    reserved: 'Kode ini tidak dapat dipakai. Pilih kode lain.',
    taken: 'Kode ini sudah dipakai. Pilih kode lain.',
    limit: 'Anda sudah membuat 20 link dalam 24 jam terakhir. Coba lagi nanti.',
  });
  assert.equal(removeConfirm('s.ppiirlandia.com/rapat'), 'Hapus link s.ppiirlandia.com/rapat? Link ini akan berhenti berfungsi dan kodenya tidak dapat dipakai lagi.');
  assert.equal(entryMeta('24 Des 2026', 3), 'Dibuat 24 Des 2026 · 3 klik');
  assert.equal(MESSAGES.notReady, 'Layanan link pendek belum siap. Coba lagi nanti.');
  assert.equal(MESSAGES.denied, 'Aplikasi ini belum tersedia untuk akun Anda.');
  assert.equal(MESSAGES.wakingUp, 'Sedang dimulai, mohon tunggu sebentar…');
  assert.equal(MESSAGES.wakingUpLong, 'Ini bisa memakan waktu sampai 1 menit.');
  assert.equal(MESSAGES.tryAgain, 'Coba lagi');
});

test('every refusal from web/link.js and the API has words', () => {
  for (const key of ['empty', 'scheme', 'tooLong', 'credentials', 'ownDomain', 'codeFormat', 'reserved']) assert.ok(ERRORS[key], key);
  const main = web('main.js');
  for (const code of ['invalid_code', 'reserved', 'taken', 'limit']) assert.ok(main.includes(`${code}: [`), code);
});

test('dates in Dublin time, Indonesian months', () => {
  assert.equal(formatDate('2026-12-24T23:30:00Z'), '24 Des 2026');
  assert.equal(formatDate('2026-07-01T23:30:00Z'), '2 Jul 2026');
  assert.equal(formatDate(null), '–');
});

test('the page shows the same words as labels.js', () => {
  const html = web('index.html');
  for (const key of ['target', 'code', 'codeHelp', 'make', 'made', 'copy', 'open', 'mine', 'search', 'empty', 'removeYes', 'back', 'signOut']) {
    assert.ok(html.includes(TEXTS[key]), key);
  }
  assert.ok(html.includes(`<h1 class="app-name">${TEXTS.title}</h1>`));
  assert.ok(html.includes(`>${MESSAGES.cancel}<`));
  assert.ok(html.includes(`>${MESSAGES.loading}<`));
  assert.ok(html.includes('<html lang="id">'));
  assert.ok(html.includes('maxlength="500"'));
  assert.ok(html.includes('maxlength="30"'));
});

test('the page script never writes HTML from strings', () => {
  for (const name of ['main.js', 'labels.js', 'link.js', 'signin.js']) {
    const src = web(name);
    for (const sink of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function', 'DOMParser']) {
      assert.ok(!src.includes(sink), `${name} uses ${sink}`);
    }
  }
});

test('the page calls only config.json and its own API', () => {
  const src = web('main.js');
  const calls = [...src.matchAll(/\b(?:fetch(?:WhileWaking)?|api)\(([^,()]+(?:\([^()]*\)[^,()]*)?)/g)].map((m) => m[1].trim());
  // fetchWhileWaking(url, …) and api(path, …) are the helpers themselves.
  assert.deepEqual([...new Set(calls)].sort(), ["'/api/links'", "'/config.json'", '`/api/links/${encodeURIComponent(code)}`', 'path', 'url'].sort());
  assert.ok(!/sendBeacon|XMLHttpRequest|WebSocket|localStorage\.setItem/.test(src));
});

test('no inline script or style in the pages (the CSP allows neither)', () => {
  for (const name of ['index.html', 'not-found.html']) {
    const html = web(name);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, name);
    assert.doesNotMatch(html, /\sstyle=|<style|\son[a-z]+=/i, name);
    assert.ok(html.includes('<link rel="icon" type="image/svg+xml" href="/brand/ppi-8bit-sky-blue.svg">'), name);
    assert.ok(html.includes('<meta name="robots" content="noindex">'), name);
  }
  assert.ok(web('index.html').includes('<a href="https://platform.ppiirlandia.com">Kembali ke platform</a>'));
});
