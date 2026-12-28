// App list checks (input validation, SEC-03): the real config/apps.json and
// bad examples. Made-up apps only.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkApps, loadApps } from '../../server/apps.js';

const root = new URL('../../', import.meta.url);
const ICON = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>');
const icons = () => ICON;
const app = (extra = {}) => ({ id: 'fake-app', name: 'Fake app', url: 'https://fake.example.com/', ...extra });

test('the committed apps.json and icons are valid', () => {
  const apps = loadApps(new URL('config/apps.json', root), new URL('web/icons/', root));
  assert.ok(apps.length >= 1);
  // Tile order (IT lead, task #design): 2FAuth, Panel IT, then the rest.
  assert.deepEqual(apps.slice(0, 2).map((a) => a.id), ['2fauth', 'it']);
  const twofa = apps.find((a) => a.id === '2fauth');
  assert.equal(twofa.permission, 'app:2fauth');
  assert.equal(twofa.url, 'https://2fa.ppiirlandia.com/');
  // MEM-15: the IT panel tile; only the role it holds app:it (sso/config).
  const it = apps.find((a) => a.id === 'it');
  assert.equal(it.permission, 'app:it');
  assert.equal(it.url, 'https://it.ppiirlandia.com/');
  // The QR code app: every role holds app:qr (sso/config).
  const qr = apps.find((a) => a.id === 'qr');
  assert.equal(qr.permission, 'app:qr');
  assert.equal(qr.name, 'Kode QR');
  assert.equal(qr.description, 'Buat kode QR dengan logo PPI');
  assert.equal(qr.url, 'https://qr.ppiirlandia.com/');
  // The link shortener: every role holds app:shortlink (sso/config), and
  // s.ppiirlandia.com checks it again.
  const shortlink = apps.find((a) => a.id === 'shortlink');
  assert.equal(shortlink.permission, 'app:shortlink');
  assert.equal(shortlink.name, 'Link Pendek');
  assert.equal(shortlink.description, 'Buat link pendek s.ppiirlandia.com');
  assert.equal(shortlink.url, 'https://s.ppiirlandia.com/');
  // The link pages: every role holds app:tree (sso/config), and
  // tree.ppiirlandia.com checks it again. Description approved by the IT
  // lead with PR #43; the name "Pohon Link" is the IT lead's (task #tree).
  const tree = apps.find((a) => a.id === 'tree');
  assert.equal(tree.permission, 'app:tree');
  assert.equal(tree.name, 'Pohon Link');
  assert.equal(tree.description, 'Buat halaman link tree.ppiirlandia.com');
  assert.equal(tree.url, 'https://tree.ppiirlandia.com/');
  // The PDF Tool: every role holds app:pdf (sso/config), and
  // pdf.ppiirlandia.com checks it again. The name "PDF Tool" is the IT
  // lead's (task #pdf); the description is a draft for approval in the PR.
  const pdf = apps.find((a) => a.id === 'pdf');
  assert.equal(pdf.permission, 'app:pdf');
  assert.equal(pdf.name, 'PDF Tool');
  assert.equal(pdf.description, 'Gabung, pisah, dan olah PDF langsung di browser');
  assert.equal(pdf.url, 'https://pdf.ppiirlandia.com/');
  // Blast Mail: only the roles board and it hold app:blast (sso/config), and
  // blast.ppiirlandia.com checks it again on every request. The name is the
  // IT lead's (task #blastmail); the description is a draft for approval in
  // the PR.
  const blast = apps.find((a) => a.id === 'blast');
  assert.equal(blast.permission, 'app:blast');
  assert.equal(blast.name, 'Blast Mail');
  assert.equal(blast.description, 'Kirim pengumuman lewat email, satu email untuk setiap penerima (khusus pengurus inti dan tim IT)');
  assert.equal(blast.url, 'https://blast.ppiirlandia.com/');
  // Tulis Artikel: all five roles hold app:artikel (sso/config), and
  // artikel.ppiirlandia.com checks it again on every request; reviewing
  // needs artikel:review (board only) on its own resource. The name is the IT
  // lead's (task #artikel); the description is a draft for approval in the
  // PR.
  const artikel = apps.find((a) => a.id === 'artikel');
  assert.equal(artikel.permission, 'app:artikel');
  assert.equal(artikel.name, 'Tulis Artikel');
  assert.equal(artikel.description, 'Tulis artikel untuk website PPI Irlandia, ditinjau pengurus sebelum tayang');
  assert.equal(artikel.url, 'https://artikel.ppiirlandia.com/');
  // Jastip Market: all five roles hold app:jastip (sso/config), and
  // jastip.ppiirlandia.com checks it again on every request; reviewing needs
  // jastip:review (board only) on its own resource. The name is the IT
  // lead's (task #jastip); the description is a draft for approval in the
  // PR.
  const jastip = apps.find((a) => a.id === 'jastip');
  assert.equal(jastip.permission, 'app:jastip');
  assert.equal(jastip.name, 'Jastip Market');
  assert.equal(jastip.description, 'Buka jastip atau cari titipan barang antara Irlandia dan negara lain');
  assert.equal(jastip.url, 'https://jastip.ppiirlandia.com/');
});

test('permission is always app:<id>', () => {
  const [a] = checkApps({ apps: [app()] }, icons);
  assert.equal(a.permission, 'app:fake-app');
  assert.equal(a.description, '');
});

test('bad ids are refused', () => {
  for (const id of ['', 'A', 'Fake', '-app', 'a', 'fake_app', 'fake app', '../x', 'a'.repeat(32), 42]) {
    assert.throws(() => checkApps({ apps: [app({ id })] }, icons), /id/, String(id));
  }
});

test('duplicate ids and unknown fields are refused', () => {
  assert.throws(() => checkApps({ apps: [app(), app()] }, icons), /twice/);
  assert.throws(() => checkApps({ apps: [app({ permission: 'app:other' })] }, icons), /unknown field/);
  assert.throws(() => checkApps({ apps: [app()], extra: 1 }, icons), /only contain/);
  assert.throws(() => checkApps({ apps: {} }, icons), /list/);
  assert.throws(() => checkApps(null, icons), /list/);
});

test('only plain https URLs, written exactly', () => {
  for (const url of ['http://fake.example.com/', 'javascript:alert(1)', 'data:text/html,x', 'https://user:pw@fake.example.com/', 'https://fake.example.com', 'https://FAKE.example.com/', '//fake.example.com/', 'not a url']) {
    assert.throws(() => checkApps({ apps: [app({ url })] }, icons), /url/, url);
  }
  const [a] = checkApps({ apps: [app({ url: 'https://fake.example.com/path?x=1' })] }, icons);
  assert.equal(a.url, 'https://fake.example.com/path?x=1');
});

test('names and descriptions are short plain text', () => {
  assert.throws(() => checkApps({ apps: [app({ name: '' })] }, icons), /name/);
  assert.throws(() => checkApps({ apps: [app({ name: 'x'.repeat(41) })] }, icons), /name/);
  assert.throws(() => checkApps({ apps: [app({ name: ' padded' })] }, icons), /name/);
  assert.throws(() => checkApps({ apps: [app({ name: 'two\nlines' })] }, icons), /control/);
  assert.throws(() => checkApps({ apps: [app({ description: 'x'.repeat(121) })] }, icons), /description/);
  assert.throws(() => checkApps({ apps: [app({ name: 7 })] }, icons), /name/);
});

test('missing or unsafe icons are refused', () => {
  assert.throws(() => checkApps({ apps: [app()] }, () => { throw new Error('ENOENT'); }), /missing/);
  for (const svg of [
    '<svg><script>alert(1)</script></svg>',
    '<svg onload="alert(1)"></svg>',
    '<svg><a href="javascript:alert(1)">x</a></svg>',
    '<svg><image href="https://evil.example.com/x.png"/></svg>',
    '<svg><use xlink:href="//evil.example.com/x.svg#a"/></svg>',
    '<svg><foreignObject><div>x</div></foreignObject></svg>',
    '<svg><style>@import "https://evil.example.com/x.css";</style></svg>',
    '<html><body>not svg</body></html>',
    `<svg>${'x'.repeat(20_001)}</svg>`,
  ]) {
    assert.throws(() => checkApps({ apps: [app()] }, () => Buffer.from(svg)), /icon/, svg.slice(0, 40));
  }
});

test('at most 50 apps', () => {
  const many = Array.from({ length: 51 }, (_, i) => app({ id: `fake-${i}`, url: `https://fake${i}.example.com/` }));
  assert.throws(() => checkApps({ apps: many }, icons), /more than 50/);
});
