// The editor's words and checks that the editor never puts values into the
// page as HTML. CONSENT, HINT and the 404 page are the wording approved with
// privacy notice v1.8; the rest is the draft in the PR (task #tree).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  changeConfirm, clicks, CONSENT, consentText, deleteConfirm, ERRORS, formatDate, handleWait, HINT, hiddenNotice,
  LOGO_NAMES, MESSAGES, NOTICE_LINK, oldHandle, orgOption, PRIVACY_URL, PUBLIC, TEXTS,
} from '../../web/labels.js';
import { LOGOS } from '../../web/rules.js';

const web = (name) => readFileSync(new URL(`../../web/${name}`, import.meta.url), 'utf8');
const asHtml = (text) => text.replace(/</g, '&lt;').replace(/>/g, '&gt;');

test('the approved consent box, hint and 404 page, word for word', () => {
  assert.equal(CONSENT, 'Saya setuju nama tampilan, bio, dan link yang saya isi ditampilkan untuk publik di tree.ppiirlandia.com/<handle>. Saya dapat menghapus halaman ini kapan saja.');
  assert.equal(HINT, 'Halaman ini publik. Jangan masukkan nomor HP, alamat, atau data pribadi orang lain.');
  assert.equal(NOTICE_LINK, 'Pemberitahuan Privasi');
  assert.equal(PRIVACY_URL, 'https://sso.ppiirlandia.com/ppi/privacy');
  const html = web('index.html');
  // The box is unticked (GDPR-02): no "checked" on it.
  assert.ok(html.includes(`<label class="check" for="consent"><input id="consent" type="checkbox"> <span id="consent-text">${asHtml(CONSENT)}</span></label>`));
  assert.ok(html.includes(`<a href="${PRIVACY_URL}" target="_blank" rel="noopener noreferrer">${NOTICE_LINK}</a>`));
  assert.ok(html.includes(`<p class="help notice">${HINT}</p>`));
  const notFound = web('not-found.html');
  assert.ok(notFound.includes('<h1>Halaman tidak ditemukan.</h1>'));
  assert.ok(notFound.includes('<p class="bio">Halaman ini tidak ada atau sedang tidak tersedia.</p>'));
  assert.ok(notFound.includes('<html lang="id" data-theme="auto">'));
  assert.doesNotMatch(notFound, /<script|\sstyle=|<style|\son[a-z]+=/i);
});

test('the consent text names the handle the member typed', () => {
  assert.equal(consentText('budi-contoh'), CONSENT.replace('<handle>', 'budi-contoh'));
  assert.equal(consentText(''), CONSENT);
  assert.equal(consentText(undefined), CONSENT);
});

test('the wording, word for word (draft until approved in the PR)', () => {
  assert.deepEqual({ ...TEXTS }, {
    title: 'Pohon Link',
    which: 'Halaman yang diedit',
    personal: 'Halaman pribadi',
    handle: 'Handle',
    handleHelp: '3-30 karakter: huruf kecil, angka, dan tanda hubung (-). Bisa diganti paling sering sekali dalam 30 hari.',
    displayName: 'Nama tampilan',
    bio: 'Bio (opsional)',
    logo: 'Logo',
    links: 'Link',
    linkTitle: 'Judul',
    linkUrl: 'Alamat link',
    addLink: 'Tambah link',
    up: 'Naik',
    down: 'Turun',
    removeLink: 'Hapus link',
    save: 'Simpan',
    saved: 'Tersimpan.',
    view: 'Lihat halaman',
    copy: 'Salin link',
    copied: 'Tersalin.',
    changeHandle: 'Ganti handle',
    newHandle: 'Handle baru',
    deletePage: 'Hapus halaman',
    deleteOrg: 'Hapus isi halaman',
    deleteYes: 'Hapus',
    deleted: 'Halaman dihapus.',
    oldHandles: 'Handle lama Anda',
    export: 'Unduh data (JSON)',
    orgNote: 'Halaman ini milik PPI Irlandia. Anda mengelolanya atas nama PPI.',
    back: 'Kembali ke platform',
    signOut: 'Keluar',
  });
  assert.deepEqual({ ...PUBLIC }, {
    report: 'Laporkan',
    reportSubject: 'Laporkan halaman',
    official: 'Halaman resmi PPI Irlandia',
    makeYours: 'Anggota PPI? Buat halaman Anda',
  });
  assert.equal(orgOption('ppi-dublin'), 'Halaman organisasi: ppi-dublin');
  assert.equal(clicks(12), '12 klik');
  assert.equal(hiddenNotice('Alasan contoh'), 'Halaman ini disembunyikan oleh tim IT dan tidak tampil untuk publik. Alasan: Alasan contoh');
  assert.equal(handleWait('24 Jan 2027'), 'Handle dapat diganti lagi mulai 24 Jan 2027.');
  assert.equal(oldHandle('nama-lama', '24 Mar 2027'), 'nama-lama: dicadangkan untuk Anda dan diarahkan ke handle baru sampai 24 Mar 2027');
  assert.equal(changeConfirm('tree.ppiirlandia.com/a-lama', 'tree.ppiirlandia.com/a-baru'), 'Ganti handle tree.ppiirlandia.com/a-lama menjadi tree.ppiirlandia.com/a-baru? Handle lama dicadangkan untuk Anda selama 90 hari dan diarahkan ke handle baru. Handle baru dapat diganti lagi setelah 30 hari.');
  assert.equal(deleteConfirm('tree.ppiirlandia.com/budi', false), 'Hapus halaman tree.ppiirlandia.com/budi? Semua isi dan link dihapus, persetujuan Anda dicabut, dan handle dapat langsung dipakai orang lain.');
  assert.equal(deleteConfirm('tree.ppiirlandia.com/ppi-dublin', true), 'Hapus isi halaman tree.ppiirlandia.com/ppi-dublin? Nama halaman tetap dicadangkan untuk PPI Irlandia.');
  assert.equal(MESSAGES.notReady, 'Layanan halaman tree belum siap. Coba lagi nanti.');
  assert.equal(MESSAGES.denied, 'Aplikasi ini belum tersedia untuk akun Anda.');
  assert.equal(MESSAGES.wakingUp, 'Sedang dimulai, mohon tunggu sebentar…');
  assert.equal(MESSAGES.wakingUpLong, 'Ini bisa memakan waktu sampai 1 menit.');
  assert.equal(MESSAGES.tryAgain, 'Coba lagi');
});

test('the link errors reuse the approved QR and shortlink texts', () => {
  assert.equal(ERRORS.empty, 'Masukkan link.');
  assert.equal(ERRORS.scheme, 'Link harus diawali http:// atau https://.');
  assert.equal(ERRORS.tooLong, 'Link terlalu panjang (maks. 500 karakter). Coba pakai link yang lebih pendek.');
  assert.equal(ERRORS.credentials, 'Link tidak boleh berisi nama pengguna atau kata sandi.');
  assert.equal(ERRORS.ownDomain, 'Link tidak boleh mengarah ke tree.ppiirlandia.com.');
});

test('every refusal from web/rules.js and the API has words', () => {
  for (const key of [
    'empty', 'scheme', 'tooLong', 'credentials', 'ownDomain', 'nameFormat', 'displayNameEmpty', 'displayNameTooLong', 'control',
    'bioTooLong', 'logo', 'tooManyLinks', 'titleEmpty', 'titleTooLong',
    'name_system', 'name_taken', 'too_soon', 'consent_missing', 'has_page', 'too_many_links',
  ]) assert.ok(ERRORS[key], key);
  const main = web('main.js');
  for (const code of ['invalid_name', 'name_system', 'name_taken', 'consent_missing', 'has_page', 'too_many_links']) assert.ok(main.includes(`${code}: [`), code);
  assert.ok(main.includes("too_soon: ERRORS.too_soon"));
  for (const colour of LOGOS) assert.ok(LOGO_NAMES[colour], colour);
  assert.deepEqual(Object.keys(LOGO_NAMES), [...LOGOS]);
});

test('dates in Dublin time, Indonesian months', () => {
  assert.equal(formatDate('2026-12-24T23:30:00Z'), '24 Des 2026');
  assert.equal(formatDate('2026-07-01T23:30:00Z'), '2 Jul 2026');
  assert.equal(formatDate(null), '–');
});

test('the editor shows the same words as labels.js', () => {
  const html = web('index.html');
  for (const key of ['which', 'handle', 'handleHelp', 'displayName', 'bio', 'logo', 'links', 'addLink', 'save', 'view', 'copy', 'changeHandle', 'newHandle', 'deletePage', 'deleteYes', 'oldHandles', 'export', 'orgNote', 'back', 'signOut']) {
    assert.ok(html.includes(`>${TEXTS[key]}<`), key);
  }
  assert.ok(html.includes(`<h1 class="app-name">${TEXTS.title}</h1>`));
  assert.ok(html.includes(`<title>${TEXTS.title} · PPI Irlandia</title>`));
  assert.ok(html.includes(`>${MESSAGES.cancel}<`));
  assert.ok(html.includes(`>${MESSAGES.loading}<`));
  assert.ok(html.includes('<html lang="id">'));
  assert.ok(html.includes('id="display-name" name="displayName" type="text" maxlength="50"'));
  assert.ok(html.includes('maxlength="160"'));
  assert.ok(html.includes('maxlength="30"'));
});

test('the editor script never writes HTML from strings', () => {
  for (const name of ['main.js', 'labels.js', 'rules.js', 'signin.js']) {
    const src = web(name);
    for (const sink of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function', 'DOMParser']) {
      assert.ok(!src.includes(sink), `${name} uses ${sink}`);
    }
  }
});

test('the editor calls only config.json and its own API', () => {
  const src = web('main.js');
  const calls = [...src.matchAll(/\b(?:fetch(?:WhileWaking)?|api)\(([^,()]+(?:\([^()]*\)[^,()]*)?)/g)].map((m) => m[1].trim());
  // fetchWhileWaking(url, …) and api(path, …) are the helpers themselves.
  assert.deepEqual([...new Set(calls)].sort(), ["'/api/export'", "'/api/handle'", "'/api/me'", "'/config.json'", '`/api/pages/${encodeURIComponent(name)}`', 'path', 'url'].sort());
  assert.ok(!/sendBeacon|XMLHttpRequest|WebSocket|localStorage\.setItem|sessionStorage\.setItem/.test(src));
  assert.ok(src.includes("const SCOPE = 'app:tree';"));
  assert.ok(src.includes("key: 'ppi-tree:signin', scopesKey: 'ppi-tree:scopes'"));
});

test('no inline script or style in the pages (the CSP allows neither)', () => {
  for (const name of ['index.html', 'not-found.html']) {
    const html = web(name);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, name);
    assert.doesNotMatch(html, /\sstyle=|<style|\son[a-z]+=/i, name);
    assert.ok(html.includes('<link rel="icon" type="image/svg+xml" href="/brand/ppi-8bit-sky-blue.svg">'), name);
    assert.ok(html.includes('<meta name="robots" content="noindex">'), name);
  }
  assert.ok(web('not-found.html').includes('<link rel="stylesheet" href="/page.css">'));
  assert.ok(web('index.html').includes('<a href="https://platform.ppiirlandia.com">Kembali ke platform</a>'));
});
