// The page's words and formats (web/labels.js), and a check that the page
// script never puts server values into the page as HTML.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  MAX_CHANGES, MESSAGES, approveConfirm, failureText, formatDate, formatDateTime, formatMonth, resultText,
  programmeLabel, rolesText, selectedText, statusLabel, tabText, typeLabel, valueText,
} from '../../web/labels.js';
import { MAX_CHANGES as SERVER_MAX } from '../../server/panel.js';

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
  assert.equal(valueText('university', null), '—');
  assert.equal(tabText('Koreksi', 2), 'Koreksi (2)');
});

test('approve confirmation names the role and the in-person check', () => {
  assert.equal(approveConfirm(2, 'student'), 'Setujui 2 akun sebagai Pelajar? Pastikan Anda sudah memeriksa kartu pelajar atau LoA setiap orang secara tatap muka atau video call.');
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
