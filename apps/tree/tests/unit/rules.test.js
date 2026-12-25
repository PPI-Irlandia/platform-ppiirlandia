// The page rules shared by the editor and the server (web/rules.js), with
// the same limits as apps/sso/sql/tree.sql. Made-up values only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  checkLink, checkName, checkPage, LOGOS, MAX_BIO, MAX_DISPLAY_NAME, MAX_LINKS, MAX_TITLE, nextHandleChange,
} from '../../web/rules.js';

const OWN = 'tree.ppiirlandia.com';
const page = (extra = {}) => ({ displayName: 'Contoh', bio: '', logo: 'coral', links: [], ...extra });
const sql = readFileSync(new URL('../../../sso/sql/tree.sql', import.meta.url), 'utf8');

test('names: 3-30 of a-z, 0-9 and "-", not starting or ending with "-"', () => {
  for (const name of ['abc', 'budi-contoh', 'ppi-dublin-2027', 'a1b', 'a'.repeat(30), '123']) assert.ok(checkName(name).ok, name);
  for (const name of ['ab', 'a'.repeat(31), '-abc', 'abc-', 'Budi', 'budi_contoh', 'budi contoh', 'búdi', '', null, 12345]) {
    assert.deepEqual(checkName(name), { ok: false, error: 'nameFormat' }, String(name));
  }
});

test('links: the link shortener\'s rules, never to this site', () => {
  assert.deepEqual(checkLink(' https://Example.TEST/a?b=1 ', OWN), { ok: true, link: 'https://example.test/a?b=1' });
  for (const [input, error] of [
    ['', 'empty'],
    ['example.test/a', 'scheme'],
    ['javascript:alert(1)', 'scheme'],
    ['ftp://example.test/', 'scheme'],
    ['https://user:pw@example.test/', 'credentials'],
    ['https://tree.ppiirlandia.com/budi', 'ownDomain'],
    ['https://TREE.ppiirlandia.com./x', 'ownDomain'],
    [`https://example.test/${'a'.repeat(500)}`, 'tooLong'],
  ]) {
    assert.equal(checkLink(input, OWN).error, error, input);
  }
});

test('a page: trimmed name, limits counted in characters, the bio keeps line breaks', () => {
  const ok = checkPage(page({ displayName: '  Budi 😀 ', bio: 'Baris\nkedua', links: [{ id: 4, title: ' A ', url: 'https://example.test/' }, { title: 'B', url: 'https://example.test/b' }] }), OWN);
  assert.deepEqual(ok, { ok: true, page: { displayName: 'Budi 😀', bio: 'Baris\nkedua', logo: 'coral', links: [{ id: 4, title: 'A', url: 'https://example.test/' }, { title: 'B', url: 'https://example.test/b' }] } });
  // Emoji count as one character each.
  assert.ok(checkPage(page({ displayName: '😀'.repeat(MAX_DISPLAY_NAME) }), OWN).ok);
  assert.ok(checkPage(page({ bio: '😀'.repeat(MAX_BIO) }), OWN).ok);
});

test('a page: every refusal names its field and reason', () => {
  const link = (extra) => ({ title: 'A', url: 'https://example.test/', ...extra });
  for (const [input, field, error] of [
    [null, 'page', 'bad'],
    [[], 'page', 'bad'],
    [page({ displayName: '  ' }), 'displayName', 'displayNameEmpty'],
    [page({ displayName: 'x'.repeat(MAX_DISPLAY_NAME + 1) }), 'displayName', 'displayNameTooLong'],
    [page({ displayName: 'a\u0007b' }), 'displayName', 'control'],
    [page({ bio: 'x'.repeat(MAX_BIO + 1) }), 'bio', 'bioTooLong'],
    [page({ bio: 'a\u0000b' }), 'bio', 'control'],
    [page({ bio: 5 }), 'bio', 'bad'],
    [page({ logo: 'sky-blue' }), 'logo', 'logo'],
    [page({ logo: undefined }), 'logo', 'logo'],
    [page({ links: 'x' }), 'links', 'bad'],
    [page({ links: Array.from({ length: MAX_LINKS + 1 }, () => link()) }), 'links', 'tooManyLinks'],
    [page({ links: [link({ title: ' ' })] }), 'link-0-title', 'titleEmpty'],
    [page({ links: [link(), link({ title: 'x'.repeat(MAX_TITLE + 1) })] }), 'link-1-title', 'titleTooLong'],
    [page({ links: [link({ url: 'javascript:x' })] }), 'link-0-url', 'scheme'],
    [page({ links: [link({ url: 'https://tree.ppiirlandia.com/' })] }), 'link-0-url', 'ownDomain'],
    [page({ links: [link({ id: 1 }), link({ id: 1 })] }), 'links', 'bad'],
    [page({ links: [link({ id: 0 })] }), 'links', 'bad'],
    [page({ links: [link({ id: '3' })] }), 'links', 'bad'],
    [page({ links: [null] }), 'links', 'bad'],
  ]) {
    const result = checkPage(input, OWN);
    assert.equal(result.ok, false, JSON.stringify(input)?.slice(0, 60));
    assert.deepEqual([result.field, result.error], [field, error], JSON.stringify(input)?.slice(0, 60));
  }
});

test('the next handle change: 30 days after the last one', () => {
  const now = Date.parse('2026-12-24T12:00:00Z');
  assert.equal(nextHandleChange(null, now), null);
  assert.equal(nextHandleChange('2026-11-01T00:00:00Z', now), null);
  assert.deepEqual(nextHandleChange('2026-12-20T12:00:00Z', now), new Date('2027-01-19T12:00:00Z'));
});

test('the same limits and logos as tree.sql', () => {
  for (const colour of LOGOS) assert.ok(sql.includes(`'${colour}'`), colour);
  assert.equal(LOGOS.length, 10);
  for (const limit of [MAX_DISPLAY_NAME, MAX_BIO, MAX_TITLE]) assert.match(sql, new RegExp(`\\b${limit}\\b`), String(limit));
  assert.match(sql, /\b20\b/);
});
