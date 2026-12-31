// The page's words and formats (web/labels.js), and a check that the page
// script never puts server values into the page as HTML.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  ACTION_LABELS, BUTTONS, COLUMNS, EMAIL_LABELS, EMAIL_RESEND, EMPTY, HEADINGS, INTROS, MAX_CHANGES, MAX_REASON, MESSAGES, REASON_HELP, SYSTEM_ACTOR, TABS,
  approveConfirm, clicksText, disableConfirm, emailGroups, emailGroupText, emailLabel, enableConfirm, failureText, formatDate, formatDateTime, formatMonth,
  linkLogText, linkStatusText, reasonOk, resultText, programmeLabel, programmeNameText, rolesText, selectedText, shortLink, signupStatusLabel, statusLabel,
  tabText, typeLabel, valueText,
  NAME_KIND_LABELS, NO_ASSIGNEE, NO_ORG_ASSIGNEE, NO_PAGE, NOT_APPLICABLE, PAGE_EXISTS, PAGE_KIND_LABELS, TREE_HOST,
  TREE_NAME, assignConfirm, assigneeHeading, hideConfirm, nameOk, pageKindLabel, pageStatusText, personText,
  reserveConfirm, treeLogText, treePage, unhideConfirm, unreserveConfirm,
} from '../../web/labels.js';
import {
  LINK_CODE, linkReason, MAX_CHANGES as SERVER_MAX, MAX_REASON as SERVER_MAX_REASON, MEMBER_ROLES, SYSTEM_ACTOR as SERVER_SYSTEM_ACTOR,
  TREE_NAME as SERVER_TREE_NAME,
} from '../../server/panel.js';

const web = (name) => readFileSync(new URL(`../../web/${name}`, import.meta.url), 'utf8');

test('the page and the server agree on the bulk limit', () => {
  assert.equal(MAX_CHANGES, SERVER_MAX);
  assert.equal(selectedText(3), 'Dipilih: 3 (maksimal 10)');
  assert.equal(MESSAGES.tooMany, 'Maksimal 10 perubahan sekaligus.');
});

test('dates in Dublin time, as "23 Des 2026"', () => {
  assert.equal(formatDate('2026-12-23T10:00:00Z'), '23 Des 2026');
  // 23:30 UTC on 30 June is already 1 July in Dublin (summer time).
  assert.equal(formatDate('2026-06-30T23:30:00Z'), '1 Jul 2026');
  assert.equal(formatDateTime('2026-07-01T13:05:00Z'), '1 Jul 2026 14.05');
  assert.equal(formatDate('not a date'), '—');
  assert.equal(formatMonth('2027-05'), 'Mei 2027');
  assert.equal(formatMonth(null), '—');
});

test('roles, types, status and values in words', () => {
  assert.equal(rolesText([]), 'Belum diverifikasi');
  assert.equal(rolesText(['alumni-network', 'it']), 'Jaringan Alumni, Tim IT');
  assert.equal(typeLabel(null), 'Belum ditentukan');
  assert.equal(typeLabel('luar_biasa'), 'Anggota Luar Biasa');
  assert.equal(statusLabel('deleting'), 'Akan dihapus');
  assert.equal(valueText('role', 'student'), 'Pelajar');
  assert.equal(valueText('study_level', 'master'), 'Magister (S2)');
  assert.equal(valueText('expected_graduation', '2027-06'), 'Jun 2027');
  assert.equal(valueText('programme_length', 'under_1_year'), 'Kurang dari 1 tahun akademik');
  assert.equal(valueText('programme_length', '1_year_or_more'), '1 tahun akademik atau lebih');
  assert.equal(programmeLabel(null), '—');
  assert.equal(programmeNameText('Computer Science'), 'Program studi: Computer Science');
  assert.equal(programmeNameText(null), 'Program studi: —');
  assert.equal(valueText('university', null), '—');
  assert.equal(tabText('Koreksi', 2), 'Koreksi (2)');
});

test('approve confirmation names the role and the in-person check', () => {
  assert.equal(approveConfirm(2, 'student'), 'Setujui 2 akun sebagai Pelajar? Pastikan Anda sudah memeriksa kartu pelajar atau LoA (alumni: ijazah atau transkrip) setiap orang secara tatap muka atau video call.');
});

test('waiting sign-ups: Mahasiswa or Alumni, and the proof for both', () => {
  assert.deepEqual(COLUMNS.pending, ['Nama', 'Email', 'Status', 'Program studi', 'Mendaftar', 'Batas verifikasi']);
  assert.equal(signupStatusLabel('student'), 'Mahasiswa');
  assert.equal(signupStatusLabel('alumni'), 'Alumni');
  assert.equal(signupStatusLabel(null), '—');
  assert.equal(INTROS.pending, 'Akun yang mendaftar sendiri dan belum diverifikasi. Verifikasi dilakukan secara tatap muka atau video call: anggota menunjukkan kartu pelajar atau LoA, atau ijazah atau transkrip bagi alumni. Jangan meminta, memfoto, atau menyimpan dokumen.');
});

test('"sistem" (the daily job) is a choice for who did it, never for a member', () => {
  assert.equal(SYSTEM_ACTOR, SERVER_SYSTEM_ACTOR);
  assert.equal(SYSTEM_ACTOR, 'sistem');
  const src = web('main.js');
  assert.ok(src.includes("...(key === 'actor' ? [[SYSTEM_ACTOR, SYSTEM_ACTOR]] : [])"));
  assert.ok(src.includes('r.actorId !== SYSTEM_ACTOR) state.people.set'));
});

test('results of a change action in words', () => {
  assert.equal(resultText([{ result: 'ok' }]), 'Tersimpan.');
  assert.equal(resultText([{ result: 'ok' }, { result: 'unchanged' }, { result: 'ok' }]), '3 perubahan tersimpan.');
  assert.equal(resultText([{ result: 'ok' }, { result: 'failed' }, { result: 'changed' }]), '1 tersimpan, 2 gagal. Coba lagi untuk yang gagal.');
  assert.equal(resultText([{ result: 'changed' }]), MESSAGES.stale);
  assert.equal(resultText([{ result: 'own_account' }]), 'Anda tidak dapat mengubah akun Anda sendiri.');
  assert.equal(resultText([{ result: 'no_consent' }, { result: 'no_consent' }]), MESSAGES.alumniLocked);
  assert.equal(resultText([{ result: 'changed' }, { result: 'failed' }]), 'Data belum tersimpan. Coba lagi nanti.');
  assert.equal(resultText([]), 'Data belum tersimpan. Coba lagi nanti.');
  assert.equal(failureText('something_new'), 'Data belum tersimpan. Coba lagi nanti.');
});

test('the approval email: IT sees how it went, and "Kirim ulang" only where it can help', () => {
  assert.deepEqual({ ...EMAIL_LABELS }, {
    sent: 'Email pemberitahuan terkirim', sending: 'Email sedang dikirim', failed: 'Email gagal dikirim', uncertain: 'Status email tidak pasti',
  });
  assert.deepEqual([...EMAIL_RESEND], ['failed', 'uncertain']);
  assert.equal(BUTTONS.resendEmail, 'Kirim ulang');
  assert.equal(MESSAGES.emailUncertainConfirm, 'Email mungkin sudah terkirim. Kirim lagi?');
  assert.equal(emailLabel(null), null, 'approved before this email existed');
  const groups = emailGroups([
    { userId: 'a', result: 'ok', email: 'failed' }, { userId: 'b', result: 'ok', email: 'sent' }, { userId: 'c', result: 'changed' }, { userId: 'd', result: 'ok', email: 'sent' },
  ]);
  assert.deepEqual(groups, [{ state: 'sent', userIds: ['b', 'd'] }, { state: 'failed', userIds: ['a'] }]);
  assert.equal(emailGroupText(groups[1]), 'Email gagal dikirim.');
  assert.equal(emailGroupText(groups[0], ['Fake Budi', 'Fake Sari']), 'Email pemberitahuan terkirim: Fake Budi, Fake Sari');
  assert.equal(emailGroupText({ state: 'already' }), 'Email sudah terkirim atau sedang dikirim.');
  // Asked before an uncertain email goes out again; the server checks too.
  assert.match(web('main.js'), /if \(confirmed && !\(await confirmDialog\(MESSAGES\.emailUncertainConfirm, BUTTONS\.resendEmail\)\)\) return;/);
});

test('the page script never writes HTML from strings', () => {
  for (const name of ['main.js', 'labels.js', 'signin.js']) {
    const src = web(name);
    for (const sink of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function']) {
      assert.ok(!src.includes(sink), `${name} uses ${sink}`);
    }
  }
});

test('no inline script or style in the page (the CSP allows neither)', () => {
  const html = web('index.html');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/);
  assert.doesNotMatch(html, /\sstyle=|<style|\son[a-z]+=/i);
  assert.ok(!html.includes('/pasang'), 'no setup page: Logto sets up the authenticator at sign-in');
});

test('favicon from this site and a link back to the platform', () => {
  const html = web('index.html');
  assert.ok(html.includes('<link rel="icon" type="image/svg+xml" href="/brand/ppi-8bit-sky-blue.svg">'));
  assert.ok(html.includes('<a href="https://platform.ppiirlandia.com">Kembali ke platform</a>'));
});

// The words of the "Link pendek" tab: a draft for the IT lead's approval in
// the #shortlink pull request; change them here and in labels.js together.
test('short links: the tab\'s words', () => {
  assert.equal(TABS.links, 'Link pendek');
  assert.equal(INTROS.links, 'Semua link pendek s.ppiirlandia.com yang masih ada. Nonaktifkan link yang disalahgunakan; setiap penonaktifan dan pengaktifan kembali dicatat.');
  assert.equal(EMPTY.links, 'Tidak ada link.');
  assert.deepEqual(COLUMNS.links, ['Kode', 'Link tujuan', 'Dibuat', 'Klik', 'Pembuat', 'Status']);
  assert.equal(BUTTONS.searchLinks, 'Cari kode atau link');
  assert.equal(BUTTONS.disableLink, 'Nonaktifkan');
  assert.equal(BUTTONS.enableLink, 'Aktifkan lagi');
  assert.equal(HEADINGS.reason, 'Alasan penonaktifan (maks. 200 karakter)');
  assert.equal(REASON_HELP, 'Alasan terlihat oleh tim IT. Jangan tulis data pribadi.');
  assert.equal(ACTION_LABELS.disable_link, 'Menonaktifkan link');
  assert.equal(ACTION_LABELS.enable_link, 'Mengaktifkan lagi link');
  assert.equal(shortLink('rapat-umum'), 's.ppiirlandia.com/rapat-umum');
  assert.equal(linkLogText('rapat-umum'), 'Link: rapat-umum');
  assert.equal(linkStatusText({ disabled: false }), 'Aktif');
  assert.equal(linkStatusText({ disabled: true, disabledReason: 'Spam' }), 'Dinonaktifkan: Spam');
  assert.equal(clicksText(0), '0');
  assert.equal(clicksText(null), '—');
  assert.equal(disableConfirm('abc123'), 'Nonaktifkan link s.ppiirlandia.com/abc123? Pengunjung akan melihat halaman "Link tidak ditemukan" sampai link diaktifkan lagi.');
  assert.equal(enableConfirm('abc123'), 'Aktifkan lagi link s.ppiirlandia.com/abc123? Link akan kembali mengarah ke link tujuannya.');
  assert.equal(failureText('not_found'), 'Link tidak ditemukan. Mungkin sudah dihapus oleh pembuatnya.');
  assert.equal(failureText('bad_reason'), 'Tulis alasan penonaktifan (1–200 karakter).');
  assert.equal(MESSAGES.deletedAccount, '(akun sudah dihapus)');
});

test('short links: the page checks the reason as the server does', () => {
  assert.equal(MAX_REASON, SERVER_MAX_REASON);
  for (const value of [' Spam ', '', '   ', 'x'.repeat(200), 'x'.repeat(201), '🙂'.repeat(200), 'a\nb', null]) {
    assert.equal(reasonOk(value), linkReason(value), JSON.stringify(value));
  }
  const html = web('index.html');
  assert.ok(html.includes('<input id="reason-input" type="text" maxlength="200"'));
  assert.ok(LINK_CODE.test('rapat-umum') && !LINK_CODE.test('Rapat'));
});

test('short links: the target is text, never a link the panel opens', () => {
  const src = web('main.js');
  const tab = src.slice(src.indexOf('function renderLinks'), src.indexOf('const RENDER'));
  assert.ok(tab.includes("h('td', { class: 'target' }, l.target)"));
  assert.ok(!/h\('a'/.test(tab), 'no <a> in the short-link tab');
});

// The words of the "Halaman tree" and "Nama dicadangkan" tabs: a draft for
// the IT lead's approval in the #tree pull request; change them here and in
// labels.js together.
test('tree: the tabs\' words (#tree draft)', () => {
  assert.equal(TABS.treePages, 'Halaman tree');
  assert.equal(TABS.treeNames, 'Nama dicadangkan');
  assert.equal(INTROS.treePages, 'Semua halaman tree.ppiirlandia.com, pribadi dan organisasi. Sembunyikan halaman yang disalahgunakan; setiap penyembunyian dan penampilan kembali dicatat.');
  assert.equal(INTROS.treeNames, 'Nama yang dicadangkan untuk halaman organisasi, dan nama sistem aplikasi yang tidak dapat diubah. Nama dicadangkan dapat diberikan kepada satu anggota sebagai pengelola halamannya; tanpa pengelola, nama hanya diblokir. Setiap perubahan dicatat.');
  assert.equal(EMPTY.treePages, 'Tidak ada halaman.');
  assert.equal(EMPTY.treeNames, 'Tidak ada nama.');
  assert.deepEqual(COLUMNS.treePages, ['Nama', 'Nama tampilan', 'Jenis', 'Pemilik / pengelola', 'Jumlah link', 'Dibuat', 'Status']);
  assert.deepEqual(COLUMNS.treeNames, ['Nama', 'Jenis', 'Pengelola', 'Halaman', 'Dicadangkan']);
  assert.deepEqual(
    [BUTTONS.searchPages, BUTTONS.hidePage, BUTTONS.unhidePage, BUTTONS.searchNames, BUTTONS.reserveName, BUTTONS.changeAssignee, BUTTONS.unreserveName, BUTTONS.searchAssignees],
    ['Cari nama atau nama tampilan', 'Sembunyikan', 'Tampilkan lagi', 'Cari nama', 'Cadangkan nama', 'Ubah pengelola', 'Hapus', 'Cari nama atau email anggota'],
  );
  assert.deepEqual([HEADINGS.hideReason, HEADINGS.newName, HEADINGS.name, HEADINGS.assignee],
    ['Alasan penyembunyian (maks. 200 karakter)', 'Cadangkan nama baru', 'Nama', 'Pengelola']);
  assert.deepEqual([ACTION_LABELS.hide_page, ACTION_LABELS.unhide_page, ACTION_LABELS.reserve_name, ACTION_LABELS.assign_name, ACTION_LABELS.unreserve_name],
    ['Menyembunyikan halaman tree', 'Menampilkan lagi halaman tree', 'Mencadangkan nama tree', 'Mengubah pengelola nama tree', 'Menghapus nama tree yang dicadangkan']);
  assert.deepEqual(PAGE_KIND_LABELS, { personal: 'Pribadi', org: 'Organisasi' });
  assert.deepEqual(NAME_KIND_LABELS, { reserved: 'Dicadangkan', system: 'Sistem' });
  assert.equal(NO_ASSIGNEE, 'Tanpa pengelola (nama hanya diblokir)');
  assert.equal(NO_ORG_ASSIGNEE, 'Belum ada pengelola');
  assert.deepEqual([NOT_APPLICABLE, PAGE_EXISTS, NO_PAGE], ['Tidak berlaku', 'Sudah ada', 'Belum ada']);
  assert.equal(TREE_HOST, 'tree.ppiirlandia.com');
  assert.equal(treePage('fake-ppi'), 'tree.ppiirlandia.com/fake-ppi');
  assert.equal(assigneeHeading('fake-ppi'), 'Ubah pengelola tree.ppiirlandia.com/fake-ppi');
  assert.equal(treeLogText('fake-ppi', null), 'Tree: fake-ppi');
  assert.equal(treeLogText('fake-ppi', 'Fake Sari'), 'Tree: fake-ppi (Fake Sari)');
  assert.equal(pageKindLabel('org'), 'Organisasi');
  assert.equal(pageStatusText({ hidden: false }), 'Tampil');
  assert.equal(pageStatusText({ hidden: true, hiddenReason: 'Spam' }), 'Disembunyikan: Spam');
  assert.equal(personText({ name: 'Fake Sari', email: 'sari@example.com' }), 'Fake Sari (sari@example.com)');
  assert.equal(personText({ name: null, email: 'sari@example.com' }), 'sari@example.com');
  assert.equal(hideConfirm('fake-sari'), 'Sembunyikan halaman tree.ppiirlandia.com/fake-sari? Pengunjung tidak dapat melihat halaman ini sampai ditampilkan lagi.');
  assert.equal(unhideConfirm('fake-sari'), 'Tampilkan lagi halaman tree.ppiirlandia.com/fake-sari? Halaman akan kembali terlihat oleh semua orang.');
  assert.equal(reserveConfirm('fake-ppi', 'Fake Sari'), 'Cadangkan tree.ppiirlandia.com/fake-ppi dengan Fake Sari sebagai pengelola? Pengelola dapat membuat dan mengubah halaman organisasi dengan nama ini.');
  assert.equal(reserveConfirm('fake-ppi', null), 'Cadangkan tree.ppiirlandia.com/fake-ppi tanpa pengelola? Nama hanya diblokir sampai diberikan kepada anggota.');
  assert.equal(assignConfirm('fake-ppi', 'Fake Sari'), 'Jadikan Fake Sari pengelola tree.ppiirlandia.com/fake-ppi? Pengelola dapat membuat dan mengubah halaman organisasi dengan nama ini.');
  assert.equal(assignConfirm('fake-ppi', null), 'Hapus pengelola tree.ppiirlandia.com/fake-ppi? Nama tetap dicadangkan, tetapi tidak ada yang dapat mengubah halamannya.');
  assert.equal(unreserveConfirm('fake-ppi'), 'Hapus nama tree.ppiirlandia.com/fake-ppi dari daftar nama dicadangkan? Setelah itu siapa pun dapat memakai nama ini.');
  assert.equal(MESSAGES.hideReasonNeeded, 'Tulis alasan penyembunyian (1–200 karakter).');
  assert.equal(MESSAGES.badName, 'Nama harus 3–30 karakter: huruf kecil a–z, angka 0–9 dan tanda "-" (tidak di awal atau akhir).');
  assert.equal(failureText('page_not_found'), 'Halaman tidak ditemukan. Mungkin sudah dihapus oleh pemiliknya.');
  assert.equal(failureText('name_not_found'), 'Nama tidak ditemukan. Muat ulang dan coba lagi.');
  assert.equal(failureText('taken'), 'Nama ini sudah dipakai atau dicadangkan.');
  assert.equal(failureText('system_name'), 'Nama sistem tidak dapat diubah atau dihapus.');
  assert.equal(failureText('has_page'), 'Nama ini masih dipakai halaman organisasi. Hapus halamannya dulu.');
  assert.equal(failureText('no_role'), 'Nama hanya dapat diberikan kepada akun dengan peran Pelajar, Alumni, Jaringan Alumni, Tim IT, atau BPH.');
});

test('tree: the page checks names as the server does; the five member roles are named', () => {
  assert.equal(TREE_NAME.source, SERVER_TREE_NAME.source);
  assert.equal(nameOk(' PPI-Trinity '), 'ppi-trinity');
  for (const value of ['ab', '-abc', 'abc-', 'a'.repeat(31), 'nama baru', 'nama_baru', '', null, 5]) assert.equal(nameOk(value), null, String(value));
  assert.equal(nameOk('a'.repeat(30)), 'a'.repeat(30));
  assert.deepEqual([...MEMBER_ROLES].sort(), ['alumni', 'alumni-network', 'board', 'it', 'student']);
  for (const role of MEMBER_ROLES) assert.ok(MESSAGES.noRole.includes(rolesText([role])), role);
});

test('tree: names, display names and reasons are text, never a link the panel opens', () => {
  const src = web('main.js');
  const tabs = src.slice(src.indexOf('function searchForm'), src.indexOf('const RENDER'));
  assert.ok(tabs.includes("h('td', {}, p.displayName)"));
  assert.ok(!/h\('a'/.test(tabs), 'no <a> in the tree tabs');
  assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(tabs));
  // System names get no button.
  assert.ok(tabs.includes("n.system ? '—' : ["));
});

test('the sign-in waiting texts are the approved texts of the other apps', () => {
  assert.equal(MESSAGES.wakingUp, 'Sedang dimulai, mohon tunggu sebentar…');
  assert.equal(MESSAGES.wakingUpLong, 'Ini bisa memakan waktu sampai 1 menit.');
  assert.equal(MESSAGES.unavailable, 'Layanan masuk sedang tidak tersedia. Coba lagi nanti.');
  assert.equal(MESSAGES.tryAgain, 'Coba lagi');
});
