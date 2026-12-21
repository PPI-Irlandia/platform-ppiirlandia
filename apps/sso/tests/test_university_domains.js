// Checks docs/university-domains.txt and the matcher in
// tools/university-domains.js (MEM-14: the list only flags accounts for IT).
// Made-up addresses only. Plain Node, no packages.
// Run: node apps/sso/tests/test_university_domains.js
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FILE, loadDomains, isUniversityEmail } = require('../tools/university-domains.js');

const domains = loadDomains();

// The file
assert.ok(domains.length >= 30, 'the list has the Irish universities and colleges');
assert.strictEqual(new Set(domains).size, domains.length, 'no domain listed twice');
for (const d of domains) {
  const cover = domains.find((o) => o !== d && d.endsWith(`.${o}`));
  assert.ok(!cover, `${d} is already covered by ${cover}`);
}
for (const d of ['tcd.ie', 'ucd.ie', 'ucdconnect.ie', 'ul.ie', 'universityofgalway.ie', 'atu.ie', 'setu.ie', 'tus.ie']) {
  assert.ok(domains.includes(d), `${d} is listed`);
}
for (const d of ['ait.ie', 'lit.ie', 'gmail.com', 'ppi.id']) {
  assert.ok(!domains.includes(d), `${d} is not listed`);
}
for (const line of fs.readFileSync(FILE, 'utf8').split('\n')) {
  assert.ok(!/@/.test(line.replace(/#.*/, '')), 'no email addresses, domains only');
}

// A bad line is refused, with its line number
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'domains-'));
try {
  for (const bad of ['TCD.ie', 'tcd', '*.tcd.ie', 'name@tcd.ie', 'tcd.ie extra']) {
    const f = path.join(tmp, 'bad.txt');
    fs.writeFileSync(f, `# ok\ntcd.ie\n${bad}\n`);
    assert.throws(() => loadDomains(f), /bad\.txt line 3: not a lowercase domain/, bad);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

// The matcher: exact domain or a subdomain of it, nothing else
const yes = ['nama@tcd.ie', 'Nama.Contoh@UCDConnect.ie', '12345678@studentmail.ul.ie', '1234@micstudent.mic.ul.ie', 'x1@student.ncirl.ie', 'a@mail.dcu.ie'];
const no = ['nama@gmail.com', 'nama@nottcd.ie', 'nama@tcd.ie.example.test', 'tcd.ie', '@tcd.ie', 'nama@ait.ie', '', null, undefined];
for (const e of yes) assert.strictEqual(isUniversityEmail(e, domains), true, String(e));
for (const e of no) assert.strictEqual(isUniversityEmail(e, domains), false, String(e));

console.log(`university-domains: ${domains.length} domains, all checks passed`);
