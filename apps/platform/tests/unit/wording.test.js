// The consent screen (B1), the information bar (C) and the dashboard's "no
// apps" messages (E1, E2) must use the approved privacy notice wording word
// for word (guardrail MEM-01). Compares the words of
// apps/sso/docs/privacy-notice/v<version>.md with the words of the pages.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { NOTICE_VERSION } from '../../web/notice.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const notice = read(`../../../sso/docs/privacy-notice/v${NOTICE_VERSION}.md`);
const akun = read('../../web/akun.html');
const index = read('../../web/index.html');
// Part E (dashboard messages): new in v1.1, E1 changed in v1.2 (verification
// face to face or by video call). The dashboard shows the newest.
const noticeE = read('../../../sso/docs/privacy-notice/v1.2.md');

/** Words of a notice part: markdown marks, [links], [ buttons ], ☐ and the
 * [Nama] placeholder removed. */
function noticeWords(markdown) {
  return markdown
    .replace(/\*\*\[Nama\]\*\*/g, '')
    .replace(/^#+ /gm, '')
    .replace(/[*☐[\]]/g, '')
    .split(/\s+/)
    .filter(Boolean);
}

/** Words a reader sees in an HTML fragment: comments and the page's own
 * fields and messages (class "extra") removed, tags removed without adding
 * spaces (so "<strong>HP</strong>," stays "HP,"). */
function pageWords(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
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

const B1 = noticeWords(part(notice, '## B1. Consent screen: first sign-in, and when the notice version changes', '\nRules:'));
const C = noticeWords(part(notice, '## C. Information bar (once per browser, bottom of the page)'));

test('the notice file is the version the pages say', () => {
  assert.match(notice, new RegExp(`Versi ${NOTICE_VERSION.replace('.', '\\.')}\\b`));
  assert.ok(B1.includes('1.0)') && NOTICE_VERSION === '1.0', 'update "(versi ...)" in akun.html with the version');
});

test('consent screen B1 is word for word', () => {
  const html = element(akun, /<section id="b1"[\s\S]*?<\/section>/);
  assert.deepEqual(pageWords(html), B1);
});

test('information bar C is word for word, on both pages', () => {
  for (const [name, html] of [['akun.html', akun], ['index.html', index]]) {
    assert.deepEqual(pageWords(element(html, /<div id="infobar"[\s\S]*?<\/div>/)), C, name);
  }
});

test('dashboard messages E1 and E2 are word for word (v1.2, part E)', () => {
  const E1 = noticeWords(part(noticeE, 'E1. Account not verified yet (self sign-up, waiting for IT):', '\nE2.'));
  const E2 = noticeWords(part(noticeE, 'E2. Account verified, but no app is open for its role yet (for example alumni-network):', '\n## C.'));
  assert.ok(E1.length > 40 && E2.length > 15);
  assert.deepEqual(pageWords(element(index, /<section id="e1"[\s\S]*?<\/section>/)), E1);
  assert.deepEqual(pageWords(element(index, /<section id="e2"[\s\S]*?<\/section>/)), E2);
  // Both start hidden; the email is a plain mailto, nothing else is linked.
  assert.match(index, /<section id="e1" class="empty" hidden>/);
  assert.match(index, /<section id="e2" class="empty" hidden>/);
  const links = [...element(index, /<section id="e1"[\s\S]*?<\/section>/).matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(links, ['mailto:ppi.irlandia@ppi.id']);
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
  assert.equal(links.length, 2);
  assert.equal(links[0], links[1]);
  const url = new URL(links[0].replace(/&amp;/g, '&'));
  assert.equal(url.protocol, 'mailto:');
  assert.equal(url.pathname, 'ppi.irlandia@ppi.id');
  assert.deepEqual([...url.searchParams.keys()], ['subject', 'body']);
  assert.equal(url.searchParams.get('subject'), 'Periksa dan perbaiki data saya');
  const body = url.searchParams.get('body');
  // Empty fields for the member to fill in; nothing filled in by the page.
  for (const line of ['Nama:', 'Universitas:', 'Jenjang studi:', 'Perkiraan lulus:']) {
    assert.ok(body.split(/\r?\n/).includes(line), line);
  }
  assert.ok(!/@|\+\d|\d{4}/.test(body), 'no email, phone or year in the body');
});
