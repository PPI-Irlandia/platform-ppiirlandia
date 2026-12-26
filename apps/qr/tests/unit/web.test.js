// The page's words (approved by the IT lead, task #qr) and checks that the
// page never puts values into the page as HTML.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { ERRORS, MESSAGES, TEXTS } from '../../web/labels.js';

const web = (name) => readFileSync(new URL(`../../web/${name}`, import.meta.url), 'utf8');

test('the approved wording, word for word', () => {
  assert.deepEqual({ ...TEXTS }, {
    title: 'Buat Kode QR',
    link: 'Link',
    name: 'Nama QR (opsional)',
    nameHelp: 'Maks. 60 karakter. Kosong = nama domain link.',
    logo: 'Logo PPI di tengah',
    make: 'Buat QR',
    png: 'Unduh PNG',
    svg: 'Unduh SVG',
    share: 'Bagikan',
    back: 'Kembali ke platform',
    signOut: 'Keluar',
    history: 'Riwayat',
    search: 'Cari nama atau link',
    rename: 'Ganti nama',
    remove: 'Hapus',
    clear: 'Hapus riwayat',
    clearConfirm: 'Hapus semua riwayat di perangkat ini?',
    empty: 'Belum ada riwayat.',
    deviceOnly: 'Riwayat hanya disimpan di perangkat ini.',
  });
  assert.deepEqual({ ...ERRORS }, {
    empty: 'Masukkan link.',
    scheme: 'Link harus diawali http:// atau https://.',
    tooLong: 'Link terlalu panjang (maks. 500 karakter). Coba pakai link yang lebih pendek.',
    credentials: 'Link tidak boleh berisi nama pengguna atau kata sandi.',
  });
  assert.equal(MESSAGES.denied, 'Aplikasi ini belum tersedia untuk akun Anda.');
  assert.equal(MESSAGES.wakingUp, 'Sedang dimulai, mohon tunggu sebentar…');
  assert.equal(MESSAGES.wakingUpLong, 'Ini bisa memakan waktu sampai 1 menit.');
  assert.equal(MESSAGES.tryAgain, 'Coba lagi');
});

test('the page shows the same words as labels.js', () => {
  const html = web('index.html');
  for (const key of ['title', 'link', 'name', 'nameHelp', 'logo', 'make', 'png', 'svg', 'share', 'back', 'signOut', 'history', 'search', 'rename', 'clear', 'clearConfirm', 'empty', 'deviceOnly']) {
    assert.ok(html.includes(TEXTS[key]), key);
  }
  assert.ok(html.includes(`>${MESSAGES.cancel}<`));
  assert.ok(html.includes(`>${MESSAGES.loading}<`));
  assert.ok(html.includes('<html lang="id">'));
});

test('the page script never writes HTML from strings', () => {
  for (const name of ['main.js', 'labels.js', 'link.js', 'logo.js', 'qr.js', 'history.js', 'signin.js']) {
    const src = web(name);
    for (const sink of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function', 'DOMParser']) {
      assert.ok(!src.includes(sink), `${name} uses ${sink}`);
    }
  }
});

test('links never reach the server: the page calls only config, access and logos', () => {
  const src = web('main.js');
  const calls = [...src.matchAll(/\bfetch(?:WhileWaking)?\(([^,)]+)/g)].map((m) => m[1].trim());
  // fetchWhileWaking(url, …) is the helper itself, which calls fetch(url, …).
  assert.deepEqual(calls.sort(), ["'/api/access'", "'/config.json'", 'logoPath(colour', 'url', 'url'].sort());
  assert.ok(!/sendBeacon|XMLHttpRequest|WebSocket/.test(src));
});

test('no inline script or style in the page (the CSP allows neither)', () => {
  const html = web('index.html');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/);
  assert.doesNotMatch(html, /\sstyle=|<style|\son[a-z]+=/i);
});

test('"Logo PPI di tengah" is an on/off switch, on by default, with its label', () => {
  const html = web('index.html');
  assert.ok(html.includes('<input id="with-logo" name="with-logo" type="checkbox" role="switch" checked>'));
  assert.ok(html.includes('<label for="with-logo">Logo PPI di tengah</label>'));
  assert.ok(web('main.js').includes("byId('with-logo').checked"));
});

test('favicon from this site and a link back to the platform', () => {
  const html = web('index.html');
  assert.ok(html.includes('<link rel="icon" type="image/svg+xml" href="/brand/ppi-8bit-sky-blue.svg">'));
  assert.ok(html.includes('<a href="https://platform.ppiirlandia.com">Kembali ke platform</a>'));
  assert.ok(html.includes('<meta name="viewport" content="width=device-width, initial-scale=1">'));
});
