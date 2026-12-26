// server/email.js: the email's HTML and plain text. Every text is escaped,
// the footer is the approved wording, the colours are the guideline's, and
// nothing tracks the reader.
import assert from 'node:assert/strict';
import test from 'node:test';

import { checkBlocks } from '../../web/blocks.js';
import { BANNER_NAME, EMAIL_LOGO_PATH, escapeHtml, FOOTER, PRIVACY_URL, renderEmail, renderText, TEMPLATE_LOOK } from '../../server/email.js';

const publicUrl = 'https://blast.ppiirlandia.com';
const blocks = checkBlocks([
  { type: 'h', content: [{ text: 'Acara <b>besar</b>' }] },
  { type: 'p', content: [{ text: 'Daftar di ' }, { text: 'formulir', href: 'https://forms.example.test/a?x=1&y="2"' }, { text: '.\nSampai jumpa', b: true }] },
  { type: 'ul', items: [[{ text: 'Tanggal: 1 Januari' }], [{ text: 'Tempat: Dublin', i: true }]] },
  { type: 'ol', items: [[{ text: 'satu' }], [{ text: 'dua' }]] },
  { type: 'quote', content: [{ text: 'kutipan\nbaris dua' }] },
  { type: 'p', content: [{ text: 'ppi@example.test', href: 'mailto:ppi@example.test' }] },
]);

test('the approved footer, word for word (privacy notice v1.9)', () => {
  assert.equal(`${FOOTER.why} ${FOOTER.stop} ${FOOTER.privacy} [${FOOTER.privacyLink}].`,
    'Anda menerima email ini karena alamat Anda ada dalam daftar penerima pengumuman PPI Irlandia (anggota, alumni, atau kontak acara PPI). '
    + 'Tidak ingin menerima email seperti ini lagi? Balas email ini dengan kata BERHENTI, dan alamat Anda tidak akan kami kirimi lagi. '
    + 'Cara kami memakai data Anda: [Pemberitahuan Privasi].');
  assert.equal(PRIVACY_URL, 'https://sso.ppiirlandia.com/ppi/privacy');
  for (const template of ['announcement', 'event', 'newsletter', 'plain']) {
    const { html, text } = renderEmail({ subject: 'S', template, blocks, publicUrl });
    for (const line of [FOOTER.why, FOOTER.stop]) {
      assert.ok(html.includes(escapeHtml(line)), template);
      assert.ok(text.includes(line), template);
    }
    assert.ok(html.includes(`<a class="l" href="${PRIVACY_URL}"`));
    assert.ok(text.includes(`Pemberitahuan Privasi: ${PRIVACY_URL}`));
  }
});

test('every text is escaped: no markup from the sender', () => {
  const { html } = renderEmail({ subject: '<img src=x onerror=alert(1)>', template: 'announcement', blocks, publicUrl });
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('Acara &lt;b&gt;besar&lt;/b&gt;'));
  assert.ok(html.includes('href="https://forms.example.test/a?x=1&amp;y=%222%22"'));
  assert.doesNotMatch(html, /<img src=x|<script|<[a-z][^>]*\son[a-z]+=|javascript:/i, 'no tag carries an event handler');
  assert.equal(escapeHtml(`<>&"'`), '&lt;&gt;&amp;&quot;&#39;');
});

test('no tracking: the only image is the logo from this app; no pixels, no redirects', () => {
  for (const template of ['announcement', 'event', 'newsletter']) {
    const { html } = renderEmail({ subject: 'S', template, blocks, publicUrl });
    const images = [...html.matchAll(/<img [^>]*src="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(images, [`${publicUrl}${EMAIL_LOGO_PATH}`], template);
    assert.match(html, /width="38" height="56" alt="PPI Irlandia"/);
  }
  const plain = renderEmail({ subject: 'S', template: 'plain', blocks, publicUrl }).html;
  assert.doesNotMatch(plain, /<img/, 'Polos: no logo, no banner');
  const links = [...plain.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(links, ['https://forms.example.test/a?x=1&amp;y=%222%22', 'mailto:ppi@example.test', PRIVACY_URL]);
});

test('the banners use the guideline\'s colours; the page is cream with brown text', () => {
  const name = 'Perhimpunan Pelajar Indonesia di Republik Irlandia';
  assert.equal(BANNER_NAME, name);
  assert.deepEqual(TEMPLATE_LOOK.announcement, { label: name, bg: '#1C3A42', text: '#D9ECF2', edge: null });
  assert.deepEqual(TEMPLATE_LOOK.event, { label: name, bg: '#344A00', text: '#E8F0D7', edge: null });
  assert.deepEqual(TEMPLATE_LOOK.newsletter, { label: name, bg: '#E5C160', text: '#453000', edge: '#C28700' });
  assert.equal(TEMPLATE_LOOK.plain, null);
  const { html } = renderEmail({ subject: 'S', template: 'event', blocks, publicUrl });
  assert.match(html, /<body class="bg" style="margin:0;padding:0;background:#FFEFE0">/);
  assert.match(html, /background:#FFFAF5;border:1px solid #DBAA79/);
  assert.match(html, />Perhimpunan Pelajar Indonesia di Republik Irlandia<\/td>/);
  assert.doesNotMatch(html, /text-transform:uppercase/, 'the name shows as written');
  const colours = new Set(html.match(/#[0-9A-F]{6}\b/gi).map((c) => c.toUpperCase()));
  const palette = ['#FFEFE0', '#FFFAF5', '#453000', '#C28700', '#DBAA79', '#1F1D15', '#2C2A1F', '#626D47', '#344A00', '#E8F0D7'];
  for (const colour of colours) assert.ok(palette.includes(colour), colour);
});

test('phones and dark mode: at most 600 px, a narrow-screen rule, a dark version', () => {
  const { html } = renderEmail({ subject: 'S', template: 'announcement', blocks, publicUrl });
  assert.match(html, /max-width:600px/);
  assert.match(html, /@media \(max-width:480px\)/);
  assert.match(html, /<meta name="color-scheme" content="light dark">/);
  assert.match(html, /@media \(prefers-color-scheme:dark\)\{body,\.bg\{background:#1F1D15!important\}/);
  const forced = renderEmail({ subject: 'S', template: 'announcement', blocks, publicUrl }, { forceDark: true }).html;
  assert.doesNotMatch(forced, /prefers-color-scheme/);
  assert.match(forced, /body,\.bg\{background:#1F1D15!important\}/);
  assert.match(html, /<html lang="id">/);
});

test('the test email says [TES] in the subject only', () => {
  const email = renderEmail({ subject: 'Rapat', template: 'plain', blocks, publicUrl }, { test: true });
  assert.equal(email.subject, '[TES] Rapat');
  assert.ok(email.html.includes('<title>[TES] Rapat</title>'));
  assert.ok(email.html.includes('>Rapat</h1>'));
  assert.equal(renderEmail({ subject: 'Rapat', template: 'plain', blocks, publicUrl }).subject, 'Rapat');
});

test('the plain-text version: the same words, links written out', () => {
  const text = renderText({ subject: 'Rapat', blocks });
  assert.equal(text, [
    'Rapat', '',
    'ACARA <B>BESAR</B>', '',
    'Daftar di formulir (https://forms.example.test/a?x=1&y=%222%22).\nSampai jumpa', '',
    '- Tanggal: 1 Januari\n- Tempat: Dublin', '',
    '1. satu\n2. dua', '',
    '> kutipan\n> baris dua', '',
    'ppi@example.test', '',
    '--', FOOTER.why, FOOTER.stop, `${FOOTER.privacy} ${FOOTER.privacyLink}: ${PRIVACY_URL}`, '',
  ].join('\n'));
});
