// The words on the page: the approved texts word for word (copied here from
// the IT lead's messages in task #jastip, 27 Dec 2026), the same words in
// web/labels.js and in web/index.html, and every shown date made by
// web/format.js. An approved text changes only with a new approval: change
// it here and in labels.js together, and say so in the pull request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from './dom.js';
import { APPROVED, TEXTS, ERRORS, MESSAGES, statusText, errorText } from '../../web/labels.js';
import { messageText } from '../../web/format.js';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const html = read('web/index.html');
const mainJs = read('web/main.js');

// Word for word from the brief (A, B) and the approval (the ticks, the
// "Tutup jastip" question, "Segera"). Not imported from labels.js on purpose.
const SAFETY = 'Jastip adalah kesepakatan langsung antara Anda dan pembuka jastip. PPI Irlandia hanya meninjau postingan saat pertama kali dibuat dan tidak menjamin barang, pembayaran, atau pengiriman.';
const TICKS = [
  'Saya mengerti dan mengikuti aturan bea cukai dan maskapai yang berlaku.',
  'Saya setuju nama dan kontak saya ditampilkan kepada anggota PPI Irlandia yang sudah masuk.',
];
const CLOSE_CONFIRM = 'Tutup jastip ini? Kontak Anda langsung dihapus dan jastip tidak bisa dibuka lagi.';
const MESSAGE_A = 'Halo {nama}, saya melihat jastip Anda di Jastip Market PPI Irlandia: {asal} ke {tujuan}, barang diserahkan {tanggal}. Apakah masih ada tempat untuk sekitar ... kg? Barang saya: ...';

test('approved texts: word for word in labels.js', () => {
  assert.equal(APPROVED.safety, SAFETY);
  assert.equal(APPROVED.customs, TICKS[0]);
  assert.equal(APPROVED.consent, TICKS[1]);
  assert.equal(APPROVED.closeConfirm, CLOSE_CONFIRM);
  assert.equal(APPROVED.close, 'Tutup jastip');
  assert.equal(APPROVED.soon, 'Segera');
  assert.equal(APPROVED.review, 'Tinjauan');
  assert.equal(APPROVED.receiveBy, 'Terima barang sampai');
  assert.equal(APPROVED.handover, 'Barang diserahkan');
  assert.equal(APPROVED.history, 'Riwayat jastip saya');
  assert.equal(APPROVED.emailSubject, 'Jastip Market PPI Irlandia');
  assert.equal(APPROVED.message({ name: '{nama}', from: '{asal}', to: '{tujuan}', date: '{tanggal}' }), MESSAGE_A);
  assert.deepEqual({ ...APPROVED.statuses }, {
    draft: 'Draf', submitted: 'Menunggu tinjauan', revision: 'Perlu revisi',
    rejected: 'Ditolak', approved: 'Disetujui', expired: 'Kedaluwarsa',
  });
  assert.equal(APPROVED.credit, 'GeoNames, CC BY 4.0');
});

test('approved texts: the safety text twice (detail page and before contact), the two ticks once', () => {
  assert.equal(html.split(SAFETY).length - 1, 2);
  for (const tick of TICKS) assert.equal(html.split(`>${tick}</label>`).length - 1, 1, tick);
  // Only two ticks before posting, and no other customs text.
  assert.equal((html.match(/type="checkbox"/g) ?? []).length, 2);
  assert.doesNotMatch(html, /terlarang dan mengikuti|memeriksa sendiri isi/);
  assert.doesNotMatch(html + read('web/labels.js'), /aturan-jastip|Aturan jastip/i, 'no rules page');
});

test('approved texts: the "Tutup jastip" question comes before closing', () => {
  assert.ok(html.includes('>Tutup jastip</button>'));
  assert.match(mainJs, /APPROVED\.closeConfirm/);
});

test('the GeoNames credit: small text at the bottom of the page, with both links', () => {
  const footer = html.slice(html.indexOf('<footer class="site-footer">'));
  assert.match(footer, /<p class="container credit">Daftar kota: <a href="https:\/\/www\.geonames\.org\/"[^>]*>GeoNames<\/a>, <a href="https:\/\/creativecommons\.org\/licenses\/by\/4\.0\/"[^>]*>CC BY 4\.0<\/a><\/p>/);
  assert.equal(TEXTS.creditBefore, 'Daftar kota: ');
});

test('index.html: every word on the page comes from labels.js', () => {
  const words = new Set();
  const collect = (value) => {
    if (typeof value === 'string') words.add(value);
    else if (value && typeof value === 'object') Object.values(value).forEach(collect);
  };
  [APPROVED, TEXTS, ERRORS, MESSAGES].forEach(collect);
  // The shared header and footer (apps/platform), the field labels that add
  // the unit, and the credit split by its links.
  const shared = new Set(['Jastip Market · PPI Irlandia', 'Keluar', 'Mode gelap', 'Berat maksimum (kg)', 'Sisa berat (kg)', 'Daftar kota:', 'GeoNames', ',', 'CC BY 4.0']);
  const body = html.slice(html.indexOf('<html'));
  const strays = [];
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        const text = child.nodeValue.trim().replace(/\s+/g, ' ');
        if (text && !words.has(text) && !shared.has(text)) strays.push(text);
      } else if (child.nodeType === 1 && child.nodeName !== 'NOSCRIPT' && child.nodeName !== 'SCRIPT') {
        walk(child);
      }
    }
  };
  walk(parse(body).body);
  assert.deepEqual(strays, []);
});

test('labels: statuses and errors', () => {
  assert.equal(statusText('submitted'), 'Menunggu tinjauan');
  assert.equal(statusText('done'), 'Selesai');
  assert.equal(statusText('closed'), 'Ditutup');
  assert.equal(statusText('removed'), 'Diturunkan');
  assert.equal(statusText('nonsense'), '');
  assert.equal(statusText('__proto__'), '');
  assert.equal(errorText({ error: 'open_limit' }), ERRORS.open_limit);
  assert.equal(errorText({ error: 'toString' }), ERRORS.failed);
  assert.equal(errorText(null), ERRORS.failed);
});

test('the filled-in message uses the real date and the city names', () => {
  const post = {
    from: { name: 'Dublin', country: 'IE' },
    to: { name: 'Jakarta', country: 'ID' },
    handover: '2027-02-05',
  };
  assert.equal(messageText(post, 'Fake Member'), 'Halo Fake Member, saya melihat jastip Anda di Jastip Market PPI Irlandia: Dublin (Irlandia) ke Jakarta (Indonesia), barang diserahkan 5 Februari 2027. Apakah masih ada tempat untuk sekitar ... kg? Barang saya: ...');
  assert.match(messageText(post, ''), /^Halo Kak, /);
});

test('main.js: every shown date and time comes from format.js', () => {
  assert.doesNotMatch(mainJs, /toLocale(?:Date)?String|Intl\.DateTimeFormat|toISOString\(\)\.slice/);
  assert.match(mainJs, /formatDay/);
  assert.match(mainJs, /formatTime/);
});
