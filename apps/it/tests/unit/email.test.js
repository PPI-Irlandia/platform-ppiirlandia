// The approval email (server/email.js): the approved words exactly, the look
// of Blast Mail's Template PPI, and a name that can never become HTML, a
// second line or a header. Made-up people only.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

import { BANNER_NAME, greetingName, LOGO_URL, renderApprovalEmail, SUBJECT } from '../../server/email.js';
import { compose } from '../../server/mailer.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const PERSON = { name: 'Fake Budi', email: 'budi@example.test' };
const TEXT = `Halo Fake Budi,

Akun Anda sudah diverifikasi oleh tim PPI Irlandia. Sekarang Anda dapat membuka aplikasi untuk anggota.

Buka Platform: https://platform.ppiirlandia.com

Masuk dengan email ini: budi@example.test. Kami akan mengirim kode masuk ke email tersebut.

Ada pertanyaan? Balas email ini atau hubungi ppi.irlandia@ppi.id.

PPI Irlandia
`;
/** The words a reader sees in the HTML version. */
const words = (html) => html.replace(/^[\s\S]*<body[^>]*>/, '').replace(/<[^>]+>/g, '\n').replace(/\s*\n\s*/g, '\n').trim();

test('subject and plain text: the approved words, nothing else', () => {
  const mail = renderApprovalEmail(PERSON);
  assert.equal(mail.subject, 'Akun PPI Irlandia Anda sudah aktif');
  assert.equal(mail.text, TEXT);
});

test('HTML: the same words, a button and the link as text', () => {
  const { html } = renderApprovalEmail(PERSON);
  assert.equal(words(html).replace(/\n/g, ' '), [
    BANNER_NAME, SUBJECT, 'Halo Fake Budi,',
    'Akun Anda sudah diverifikasi oleh tim PPI Irlandia. Sekarang Anda dapat membuka aplikasi untuk anggota.',
    'Buka Platform', 'https://platform.ppiirlandia.com',
    'Masuk dengan email ini: budi@example.test . Kami akan mengirim kode masuk ke email tersebut.',
    'Ada pertanyaan? Balas email ini atau hubungi ppi.irlandia@ppi.id .', 'PPI Irlandia',
  ].join(' '));
  assert.deepEqual([...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]),
    ['https://platform.ppiirlandia.com', 'https://platform.ppiirlandia.com', 'mailto:ppi.irlandia@ppi.id']);
  // No tracking: the logo is the only file the email loads, and no script.
  assert.deepEqual([...html.matchAll(/(?:src|background)="([^"]+)"/g)].map((m) => m[1]), [LOGO_URL]);
  assert.doesNotMatch(html, /<script|url\(|BERHENTI/i);
});

test('without a name the greeting is "Halo,"', () => {
  for (const name of [null, undefined, '', '  ', '\r\n\t', '\u200b\u202e', 42]) {
    const { html, text } = renderApprovalEmail({ name, email: PERSON.email });
    assert.ok(text.startsWith('Halo,\n\n'), JSON.stringify(name));
    assert.ok(html.includes('>Halo,</p>'), JSON.stringify(name));
  }
});

test('SEC-03: a name with HTML stays text', () => {
  const { html, text } = renderApprovalEmail({ name: '<img src=x onerror="alert(1)">&\'', email: PERSON.email });
  assert.ok(html.includes('Halo &lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp;&#39;,'));
  assert.equal([...html.matchAll(/<img/g)].length, 1, 'only the logo');
  assert.ok(text.startsWith('Halo <img src=x onerror="alert(1)">&\',\n'), 'plain text shows it as written');
  assert.ok(renderApprovalEmail({ name: 'x', email: 'a"<b>@example.test' }).html.includes('a&quot;&lt;b&gt;@example.test'));
});

test('a name with line breaks stays on one line and never reaches a header', async () => {
  assert.equal(greetingName(' Fake\r\nBcc: evil@example.test\u2028\u0000Budi\u202e '), 'Fake Bcc: evil@example.test Budi');
  assert.equal([...greetingName('😀'.repeat(300))].length, 128);
  const mail = renderApprovalEmail({ name: 'Fake\r\nBcc: evil@example.test', email: PERSON.email });
  assert.ok(mail.text.startsWith('Halo Fake Bcc: evil@example.test,\n\n'));
  const raw = (await compose({ to: PERSON.email, ...mail })).toString('utf8');
  const head = raw.slice(0, raw.indexOf('\r\n\r\n'));
  assert.doesNotMatch(head, /evil|Fake|Bcc/i);
  assert.match(head, /^Subject: Akun PPI Irlandia Anda sudah aktif$/m);
});

test('the look is Blast Mail\'s: same colours, banner and logo', () => {
  const blast = read('../../../blast/server/email.js');
  const own = read('../../server/email.js');
  const colours = (src) => /const C = Object\.freeze\(\{[\s\S]*?\}\);/.exec(src)[0];
  const fonts = (src) => src.match(/^const (?:HEAD|BODY)_FONT = .*$/gm);
  assert.equal(colours(own), colours(blast));
  assert.equal(fonts(own).length, 2);
  assert.deepEqual(fonts(own), fonts(blast));
  assert.ok(blast.includes(`export const BANNER_NAME = '${BANNER_NAME}';`));
  assert.ok(blast.includes("bg: '#1C3A42', text: '#D9ECF2'") && own.includes("bg: '#1C3A42', text: '#D9ECF2'"));
  assert.ok(blast.includes(new URL(LOGO_URL).pathname), 'Blast Mail uses the same logo address');
  assert.ok(existsSync(new URL('../../../../assets/brand/ppi-logo-main-email.png', import.meta.url)));
});
