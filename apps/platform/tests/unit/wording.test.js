// The pendataan form (B1), the code warning (B3), the sign-in email switcher
// and graduation reminder (D), the information bar (C) and the dashboard's
// "no apps" messages (E1, E2) must use the approved privacy notice wording
// word for word (guardrail MEM-01). Compares the words of
// apps/sso/docs/privacy-notice/v<version>.md with the words of the pages.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { NOTICE_VERSION, PROGRAMME_LENGTHS, STATUSES } from '../../web/notice.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const notice = read(`../../../sso/docs/privacy-notice/v${NOTICE_VERSION}.md`);
const akun = read('../../web/akun.html');
const index = read('../../web/index.html');
// Part E (dashboard messages): new in v1.1, E1 changed in v1.2 (verification
// face to face or by video call), E1 for alumni new in v1.12. The dashboard shows
// the current version's.
const noticeE = notice;

/** Words of a notice part: markdown marks, list dashes, [links],
 * [ buttons ], ☐ ◉ ○, the "( )" of a radio button, the [Nama] placeholder
 * and the example addresses of part D (the page shows the member's own)
 * removed. */
function noticeWords(markdown) {
  return markdown
    .replace(/\*\*\[Nama\]\*\*/g, '')
    .replace(/^#+ /gm, '')
    .replace(/^- /gm, '')
    .replace(/[◉○] nama@(tcd\.ie|gmail\.com)/g, '')
    .replace(/\( \)/g, '')
    .replace(/[*☐[\]]/g, '')
    .split(/\s+/)
    .filter(Boolean);
}

/** Words a reader sees in an HTML fragment: comments, the page's own
 * fields and messages (class "extra") and notice text checked on its own
 * (data-part) removed, tags removed without adding spaces (so
 * "<strong>HP</strong>," stays "HP,"). */
function pageWords(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<p\b[^>]*\bdata-part="[^"]*"[^>]*>[\s\S]*?<\/p>/g, '')
    .replace(/<(div|p)\b[^>]*\bclass="[^"]*\bextra\b[^"]*"[^>]*>[\s\S]*?<\/\1>/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .split(/\s+/)
    .filter(Boolean);
}

function part(markdown, start, end) {
  const from = markdown.indexOf(start);
  assert.ok(from >= 0, `notice part "${start}" not found`);
  const to = end ? markdown.indexOf(end, from) : markdown.length;
  return markdown.slice(from + start.length, to);
}

function element(html, pattern) {
  const match = pattern.exec(html);
  assert.ok(match, `element ${pattern} not found`);
  return match[0];
}

const B1 = noticeWords(part(notice, '## B1. Pendataan form: first sign-in, and when the notice version changes', '\nStatus line shown'));
const B3 = noticeWords(part(notice, '## B3. Email verification warning (everywhere a sign-in or verification code is sent, including Logto\'s code screen)', '\n## D.'));
const D = noticeWords(part(notice, '## D. Pengaturan: sign-in email switcher', '\nReminder before'));
const C = noticeWords(part(notice, '## C. Information bar (once per browser, bottom of the page)'));

/** A **"quoted"** line of the notice, after `label`. */
function quoted(label) {
  const match = new RegExp(`${label}\\s*\\*\\*"([^"]+)"\\*\\*`).exec(notice);
  assert.ok(match, `notice line "${label}" not found`);
  return noticeWords(match[1]);
}

/** Every element of `html` with the attribute, as HTML. */
function all(html, attribute) {
  return [...html.matchAll(new RegExp(`<p\\b[^>]*\\b${attribute}[^>]*>[\\s\\S]*?<\\/p>`, 'g'))].map((m) => m[0]);
}

test('the notice file is the version the pages say', () => {
  assert.match(notice, new RegExp(`Versi ${NOTICE_VERSION.replace('.', '\\.')}\\b`));
  assert.ok(B1.includes(`${NOTICE_VERSION})`), 'update "(versi ...)" in akun.html with the version');
  assert.match(akun, new RegExp(`\\(versi ${NOTICE_VERSION.replace('.', '\\.')}\\)`));
});

test('pendataan form B1 is word for word', () => {
  const html = element(akun, /<section id="b1"[\s\S]*?<\/section>/);
  assert.deepEqual(pageWords(html), B1);
});

test('programme length: the same question and note in B1 and Pengaturan, choices as in the notice', () => {
  const line = /^- Lama program studi: (.+)$/m.exec(notice);
  assert.ok(line, 'notice B1 has no "Lama program studi" line');
  const choices = line[1].split('( )').map((choice) => choice.trim()).filter(Boolean);
  assert.deepEqual(PROGRAMME_LENGTHS.map(({ label }) => label), choices);
  const note = /^\*(Perubahan perkiraan lulus[^*]+)\*$/m.exec(part(notice, '## B1. Pendataan form', '\nStatus line shown'));
  assert.ok(note, 'notice B1 has no note on changes');
  for (const section of ['b1', 'pengaturan']) {
    const html = element(akun, new RegExp(`<section id="${section}"[\\s\\S]*?<\\/section>`));
    const group = element(html, /<fieldset class="field programme"[\s\S]*?<\/fieldset>/);
    assert.deepEqual(pageWords(group), noticeWords(`Lama program studi: ${line[1]}`), section);
    const radios = [...group.matchAll(/<input type="radio" name="programme" value="([^"]+)">/g)].map((m) => m[1]);
    assert.deepEqual(radios, PROGRAMME_LENGTHS.map(({ value }) => value), section);
    const notes = all(html, 'class="note"').filter((p) => p.includes('Perubahan perkiraan'));
    assert.equal(notes.length, 1, section);
    assert.deepEqual(pageWords(notes[0]), noticeWords(note[1]), section);
  }
});

test('programme name: the same label and help text in B1 and Pengaturan, error texts as in the notice', () => {
  const b1 = part(notice, '## B1. Pendataan form', '\n## B2');
  const help = /Tulis nama program sesuai dokumen universitas, dalam bahasa Inggris\. Contoh: Computer Science\./.exec(b1);
  assert.ok(help, 'notice B1 has no help text');
  for (const [section, id] of [['b1', 'b1-programme-name'], ['pengaturan', 'set-programme-name']]) {
    const html = element(akun, new RegExp(`<section id="${section}"[\\s\\S]*?<\\/section>`));
    const field = element(html, new RegExp(`<label for="${id}">[\\s\\S]*?<\\/p>`));
    assert.deepEqual(pageWords(field), noticeWords(`Program studi ${help[0]}`), section);
    assert.match(field, new RegExp(`aria-describedby="${id}-help"`));
    // Directly after Jenjang studi (IT lead, #platform, 31 Dec 2026).
    assert.ok(html.indexOf('name="level"') < html.indexOf(`id="${id}"`) && html.indexOf(`id="${id}"`) < html.indexOf('name="graduation"'), section);
  }
  const script = read('../../web/akun.js');
  for (const text of ['Isi program studi Anda.', 'Program studi harus 2 sampai 100 karakter, tanpa link atau alamat email.']) {
    assert.ok(notice.includes(text), `notice: ${text}`);
    assert.ok(script.includes(`'${text}'`), `akun.js: ${text}`);
  }
});

test('B1 status lines are word for word, in B1 and Pengaturan', () => {
  const lines = {
    verified: quoted('Imported from verification data:'),
    waiting: quoted('Self sign-up, not yet checked:'),
  };
  const found = all(akun, 'data-part="status"');
  assert.equal(found.length, 4);
  for (const html of found) {
    const kind = /data-status="(\w+)"/.exec(html)[1];
    assert.deepEqual(pageWords(html.replace(/data-part="status"/, '')), lines[kind], kind);
  }
  for (const section of ['b1', 'pengaturan']) {
    const html = element(akun, new RegExp(`<section id="${section}"[\\s\\S]*?<\\/section>`));
    assert.equal(all(html, 'data-part="status"').length, 2, section);
  }
});

test('B3 is word for word wherever a code is sent', () => {
  const found = all(akun, 'data-part="b3"');
  // The alternative email in B1 and in Pengaturan, and the switcher D.
  assert.equal(found.length, 3);
  assert.equal([...akun.matchAll(/data-code-sent/g)].length, 3);
  for (const html of found) assert.deepEqual(pageWords(html.replace(/data-part="b3"/, '')), B3);
});

test('switcher D and the graduation reminder are word for word', () => {
  assert.deepEqual(pageWords(element(akun, /<form id="d"[\s\S]*?<\/form>/)), D);
  assert.deepEqual(pageWords(element(akun, /<p id="reminder"[\s\S]*?<\/p>/)), quoted('shown while the campus email is the sign-in email:'));
});

test('no upload, photo capture or file field anywhere (MEM-14)', () => {
  for (const html of [akun, index]) {
    assert.ok(!/type="file"|capture=|accept=|enctype=/i.test(html));
  }
});

test('information bar C is word for word, on both pages', () => {
  for (const [name, html] of [['akun.html', akun], ['index.html', index]]) {
    assert.deepEqual(pageWords(element(html, /<div id="infobar"[\s\S]*?<\/div>/)), C, name);
  }
});

test('dashboard messages E1 and E2 are word for word (current version, part E)', () => {
  const E1 = noticeWords(part(noticeE, 'E1. Account not verified yet (self sign-up, waiting for IT):', '\nE1 for alumni'));
  const E1_ALUMNI = noticeWords(part(noticeE, 'E1 for alumni (the same text with "status alumni" and "ijazah atau transkrip"):', '\nE2.'));
  const E2 = noticeWords(part(noticeE, 'E2. Account verified, but no app is open for its role yet (for example alumni-network):', '\n## C.'));
  assert.ok(E1.length > 40 && E2.length > 15);
  // The alumni version differs only in the status and the proof.
  const swapped = E1.join(' ').replace('status pelajar', 'status alumni').replace('kartu pelajar atau LoA', 'ijazah atau transkrip');
  assert.equal(E1_ALUMNI.join(' '), swapped);
  assert.deepEqual(pageWords(element(index, /<section id="e1"[\s\S]*?<\/section>/)), E1);
  assert.deepEqual(pageWords(element(index, /<section id="e2"[\s\S]*?<\/section>/)), E2);
  assert.deepEqual(pageWords(element(index, /<section id="e1-alumni"[\s\S]*?<\/section>/)), E1_ALUMNI);
  // All start hidden; the email is a plain mailto, nothing else is linked.
  assert.match(index, /<section id="e1" class="empty" hidden>/);
  assert.match(index, /<section id="e1-alumni" class="empty" hidden>/);
  assert.match(index, /<section id="e2" class="empty" hidden>/);
  for (const id of ['e1', 'e1-alumni']) {
    const html = element(index, new RegExp(`<section id="${id}"[\\s\\S]*?<\\/section>`));
    const links = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(links, ['mailto:ppi.irlandia@ppi.id'], id);
  }
});

test('optional boxes start unticked; no inline code', () => {
  for (const html of [akun, index]) {
    assert.ok(!/\bchecked\b/.test(html));
    assert.ok(!/<script(?![^>]*\bsrc=)/.test(html), 'inline script');
    assert.ok(!/\son[a-z]+=/i.test(html), 'inline event handler');
    assert.ok(!/\sstyle=/i.test(html), 'inline style');
  }
});

test('footer and links say "Pemberitahuan Privasi" and point to the notice', () => {
  for (const html of [akun, index]) {
    const footer = element(html, /<footer>[\s\S]*?<\/footer>/);
    assert.deepEqual(pageWords(footer), ['Pemberitahuan', 'Privasi']);
    assert.match(footer, /href="https:\/\/sso\.ppiirlandia\.com\/ppi\/privacy"/);
  }
});

test('"Periksa dan perbaiki data saya" is a fixed mailto with no personal data', () => {
  const links = [...akun.matchAll(/<a class="mailto" href="([^"]+)">Periksa dan perbaiki data saya<\/a>/g)].map((m) => m[1]);
  // Pengaturan only: what the pages cannot change (MEM-02).
  assert.equal(links.length, 1);
  const url = new URL(links[0].replace(/&amp;/g, '&'));
  assert.equal(url.protocol, 'mailto:');
  assert.equal(url.pathname, 'ppi.irlandia@ppi.id');
  assert.deepEqual([...url.searchParams.keys()], ['subject', 'body']);
  assert.equal(url.searchParams.get('subject'), 'Periksa dan perbaiki data saya');
  const body = url.searchParams.get('body');
  // Empty fields for the member to fill in; nothing filled in by the page.
  for (const line of ['Email kampus:']) {
    assert.ok(body.split(/\r?\n/).includes(line), line);
  }
  // Since notice v1.5 the programme length is on the pages, not asked by email.
  assert.ok(!/Lama program studi/.test(body), 'programme length is in B1 and Pengaturan');
  assert.match(akun, /<p class="muted">Email kampus diperbaiki oleh tim IT\./);
  assert.ok(!/@|\+\d|\d{4}/.test(body), 'no email, phone or year in the body');
});

// Texts outside the notice, approved word for word by the IT lead in
// #platform on 2026-12-22: an alternative email that another account signs
// in with (Logto refuses the switch; the page cannot see other accounts).
const APPROVED = {
  checked: '✓ Kode benar. Jika email ini sudah dipakai untuk masuk ke akun PPI Irlandia lain, email ini tidak bisa dipakai untuk masuk ke akun ini.',
  warning: 'Jika email ini sudah dipakai untuk masuk ke akun PPI Irlandia lain, penggantian akan ditolak setelah kode diperiksa.',
  inUse: 'Email ini sudah dipakai untuk masuk ke akun PPI Irlandia lain, jadi tidak dapat dipakai di sini. Email untuk masuk Anda tidak berubah. Butuh bantuan? Hubungi ppi.irlandia@ppi.id.',
};
const text = (html) => html.replace(/<[^>]+>/g, '').trim();

test('alternative email texts are the approved wording', () => {
  const checked = all(akun, 'data-alt-verified');
  assert.equal(checked.length, 2, 'B1 and Pengaturan');
  for (const html of checked) assert.equal(text(html), APPROVED.checked);
  const warning = all(element(akun, /<form id="d"[\s\S]*?<\/form>/), 'data-alt-warning');
  assert.equal(warning.length, 1);
  assert.equal(text(warning[0]), APPROVED.warning);
  assert.ok(read('../../web/akun.js').includes(`emailInUse: '${APPROVED.inUse}'`));
});

// Alumni sign-up (notice v1.12): the texts that change with "Status Anda"
// and with an account that has no campus email.
test('the alumni texts of the form are the approved wording of the notice', () => {
  const lines = part(notice, 'Alumni in this form (approved 2026-12-29 in #platform):', '\nProgram studi in this form');
  const texts = [...lines.matchAll(/\*\*"([^"]+)"\*\*/g)].map((m) => m[1]);
  assert.equal(texts.length, 9);
  const [email, graduation, note, ...errors] = texts;
  const js = read('../../web/akun.js');
  assert.ok(js.includes(`other: '${email}' }`));
  assert.ok(js.includes(`alumni: '${graduation}' }`));
  for (const error of errors) assert.ok(js.includes(`: '${error}',`), error);
  const notes = all(akun, 'data-without-campus');
  assert.equal(notes.length, 2, 'B1 and Pengaturan');
  assert.equal(text(notes[0]), note);
  assert.equal(text(notes[1]), `${note} Kosongkan kolom lalu tekan Simpan untuk menghapusnya.`);
  for (const html of notes) assert.match(html, /^<p class="extra note" data-without-campus hidden>/);
});

test('"Status Anda" comes first in B1 only, with nothing chosen for the member', () => {
  const b1 = element(akun, /<section id="b1"[\s\S]*?<\/section>/);
  assert.match(b1, /diperlukan agar akun berfungsi\)<\/legend>\s*<fieldset class="field status-choice"/);
  const radios = [...akun.matchAll(/<input type="radio" name="status" value="([^"]+)">/g)].map((m) => m[1]);
  assert.deepEqual(radios, STATUSES);
});
