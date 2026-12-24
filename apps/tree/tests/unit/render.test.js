// The public page HTML (server/render.js): every member value escaped, no
// script at all, links only through /go/<id>. Made-up pages only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { escapeHtml, renderPage, reportLink } from '../../server/render.js';
import { PUBLIC } from '../../web/labels.js';

const URL_ = 'https://tree.ppiirlandia.com';
const page = (extra = {}) => ({ id: 1, name: 'budi-contoh', kind: 'personal', displayName: 'Budi', bio: '', logo: 'teal', links: [], ...extra });

test('escapeHtml covers the five HTML characters', () => {
  assert.equal(escapeHtml(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
});

test('member text never becomes markup', () => {
  const evil = '"><script>alert(1)</script><img src=x onerror=alert(1)>';
  const html = renderPage(page({ displayName: evil, bio: `${evil}\nline`, links: [{ id: 5, title: evil }] }), URL_).toString();
  assert.doesNotMatch(html, /<script|<img src=x/i);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('<br>line'));
  assert.ok(html.includes('<a href="/go/5" rel="nofollow noopener noreferrer">'));
});

test('a link id is always a number in the address', () => {
  const html = renderPage(page({ links: [{ id: '5"><b', title: 'A' }] }), URL_).toString();
  assert.ok(html.includes('href="/go/NaN"'));
  assert.ok(!html.includes('"><b'));
});

test('the page: noindex, own styles, the chosen logo, report and "make yours" links', () => {
  const html = renderPage(page({ links: [{ id: 2, title: 'A' }, { id: 3, title: 'B' }] }), URL_).toString();
  assert.ok(html.includes('<html lang="id">'));
  assert.ok(html.includes('<meta name="robots" content="noindex">'));
  assert.ok(html.includes('<link rel="stylesheet" href="/page.css">'));
  assert.ok(html.includes('src="/brand/ppi-8bit-teal.svg"'));
  assert.ok(html.indexOf('/go/2') < html.indexOf('/go/3'), 'links in order');
  assert.ok(html.includes(`>${PUBLIC.report}</a>`));
  assert.ok(html.includes(`<a href="${URL_}/">${PUBLIC.makeYours}</a>`));
  assert.ok(!html.includes(PUBLIC.official));
  assert.doesNotMatch(html, /\sstyle=|<style|\son[a-z]+=/i);
});

test('an organisation page says it is PPI\'s', () => {
  const html = renderPage(page({ kind: 'org', name: 'ppi-dublin' }), URL_).toString();
  assert.ok(html.includes(`<p class="official">${PUBLIC.official}</p>`));
});

test('an unknown logo falls back to the first colour', () => {
  assert.ok(renderPage(page({ logo: '../x' }), URL_).toString().includes('/brand/ppi-8bit-coral.svg'));
});

test('the report link: an email to PPI with the page address only', () => {
  const link = reportLink(`${URL_}/budi-contoh`);
  assert.equal(link, `mailto:ppi.irlandia@ppi.id?subject=${encodeURIComponent(`${PUBLIC.reportSubject} ${URL_}/budi-contoh`)}`);
  assert.ok(!link.includes('body='));
});
