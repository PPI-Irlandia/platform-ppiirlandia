// Checks docs/institutions.json and tools/institutions.js: the one list of
// Irish higher-education institutions (official names and email domains).
// MEM-14: the domains only flag accounts for IT. Made-up addresses only.
// Plain Node, no packages.
// Run: node apps/sso/tests/test_institutions.js
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const list = require('../tools/institutions.js');

const data = list.load();
const all = data.institutions;
const domains = list.loadDomains();
const byName = new Map(all.map((i) => [i.name, i]));

// ------------------------------------------------------------- the file --
assert.match(data.checked, /^2\d{3}-\d{2}-\d{2}$/);
for (const want of ['hea.ie', 'qqi.ie']) {
  assert.ok(data.sources.some((s) => new URL(s.url).hostname.endsWith(want)), `sources include ${want}`);
}
const count = (type) => all.filter((i) => i.type === type).length;
assert.ok(count('university') >= 7, 'the seven universities');
assert.ok(count('technological-university') >= 5, 'the technological universities');
assert.ok(count('college') >= 5, 'the colleges (education, art, RCSI...)');
assert.ok(count('private-college') >= 5, 'the private colleges');
for (const name of [
  'Trinity College Dublin', 'University College Dublin', 'University College Cork', 'University of Galway',
  'University of Limerick', 'Dublin City University', 'Maynooth University', 'Technological University Dublin',
  'Munster Technological University', 'Atlantic Technological University', 'South East Technological University',
  'Technological University of the Shannon: Midlands Midwest', 'Mary Immaculate College', 'National College of Art and Design',
]) {
  assert.ok(byName.has(name), `${name} is listed`);
}
for (const d of ['tcd.ie', 'ucd.ie', 'ucdconnect.ie', 'ul.ie', 'universityofgalway.ie', 'atu.ie', 'setu.ie', 'tus.ie']) {
  assert.ok(domains.includes(d), `${d} is listed`);
}
for (const d of ['ait.ie', 'lit.ie', 'gmail.com', 'ppi.id', 'rcsi-mub.com']) {
  assert.ok(!domains.includes(d), `${d} is not listed`);
}
assert.strictEqual(new Set(domains).size, domains.length, 'no domain listed twice');
assert.ok(!/@/.test(JSON.stringify(data)), 'no email addresses, domains only');
for (const i of all) assert.ok(i.source && i.domains.every((d) => typeof d.confirmed === 'boolean'), i.name);
// Names are 1 to 200 characters, like ppi.members.university.
for (const i of all) assert.ok(i.name.length <= 200, i.name);

// ------------------------------------------------------ the validation --
const good = () => ({
  checked: '2026-12-22',
  sources: [{ name: 'Fake source', url: 'https://example.test/' }],
  institutions: [
    { name: 'Fake University', short: 'FU', type: 'university', aliases: ['Fake Uni'], domains: [{ domain: 'fake.test', use: 'staff', confirmed: true }], source: 'https://example.test/fu' },
    { name: 'Fake College', type: 'college', aliases: [], domains: [{ domain: 'college.fake.test', use: 'students', confirmed: false }], source: 'https://example.test/fc' },
  ],
});
assert.doesNotThrow(() => list.validate(good()), 'a subdomain of another institution\'s domain is fine');
const refused = [
  [(d) => { d.checked = '22-12-2026'; }, /checked/],
  [(d) => { d.sources = []; }, /sources/],
  [(d) => { d.sources[0].url = 'http://example.test/'; }, /sources\[0\]/],
  [(d) => { d.institutions[1].name = 'Fake University'; }, /"Fake University" is also a name of Fake University/],
  [(d) => { d.institutions[1].aliases = ['the fake uni']; }, /also a name of Fake University/],
  [(d) => { d.institutions[1].aliases = ['FU']; }, /also a name of Fake University/],
  [(d) => { d.institutions[0].aliases = ['Fake  university']; }, /listed twice/],
  [(d) => { d.institutions[0].type = 'school'; }, /type must be one of/],
  [(d) => { d.institutions[0].name = 'x'.repeat(201); }, /name must be 2 to 200/],
  [(d) => { d.institutions[0].name = ' Fake University'; }, /name must be 2 to 200/],
  [(d) => { d.institutions[0].source = ''; }, /source must be an https url/],
  [(d) => { d.institutions[0].domains[0].domain = 'Fake.test'; }, /not a lowercase domain/],
  [(d) => { d.institutions[0].domains[0].domain = 'name@fake.test'; }, /not a lowercase domain/],
  [(d) => { d.institutions[0].domains[0].confirmed = 'yes'; }, /confirmed true or false/],
  [(d) => { d.institutions[0].domains[0].use = ''; }, /"use" note/],
  [(d) => { d.institutions[1].domains[0].domain = 'fake.test'; }, /fake\.test is also listed for Fake University/],
  [(d) => { d.institutions[0].domains.push({ domain: 'mail.fake.test', use: 'students', confirmed: true }); }, /mail\.fake\.test is already covered by fake\.test/],
];
for (const [change, error] of refused) {
  const d = good();
  change(d);
  assert.throws(() => list.validate(d), error, String(change));
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'institutions-'));
try {
  const f = path.join(tmp, 'bad.json');
  fs.writeFileSync(f, '{"checked": ');
  assert.throws(() => list.load(f), /^Error: bad\.json: /);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ---------------------------------------------------------- the names --
assert.strictEqual(list.normalize("The Dún Laoghaire Institute of Art, Design & Technology"), 'dun laoghaire institute of art design and technology');
assert.strictEqual(list.normalize("St. Patrick’s College"), list.normalize('st patricks college'));
const index = list.nameIndex(data);
assert.strictEqual(list.matchInstitution('trinity college dublin', index), 'Trinity College Dublin');
assert.strictEqual(list.matchInstitution('TCD', index), 'Trinity College Dublin');
assert.strictEqual(list.matchInstitution('  University  of Galway ', index), 'University of Galway');
for (const no of ['Fake University', '', null, undefined, 'Dublin']) {
  assert.strictEqual(list.matchInstitution(no, index), null, String(no));
}
for (const i of all) {
  for (const n of [i.name, i.short, ...i.aliases].filter(Boolean)) {
    assert.strictEqual(list.matchInstitution(n, index), i.name, n);
  }
}

// -------------------------------------------------------- the domains --
const yes = ['nama@tcd.ie', 'Nama.Contoh@UCDConnect.ie', '12345678@studentmail.ul.ie', 'a@mail.dcu.ie'];
const no = ['nama@gmail.com', 'nama@nottcd.ie', 'nama@tcd.ie.example.test', 'tcd.ie', '@tcd.ie', 'nama@ait.ie', '', null, undefined];
for (const e of yes) assert.strictEqual(list.isUniversityEmail(e, domains), true, String(e));
for (const e of no) assert.strictEqual(list.isUniversityEmail(e, domains), false, String(e));
assert.strictEqual(list.institutionForEmail('nama@tcd.ie', data).name, 'Trinity College Dublin');
assert.strictEqual(list.institutionForEmail('nama@gmail.com', data), null);
const fake = good();
assert.strictEqual(list.institutionForEmail('a@x.college.fake.test', fake).name, 'Fake College', 'the longer domain wins');
assert.strictEqual(list.institutionForEmail('a@fake.test', fake).name, 'Fake University');

const confirmed = domains.length - all.flatMap((i) => i.domains).filter((d) => !d.confirmed).length;
console.log(`institutions: ${all.length} institutions, ${domains.length} domains (${confirmed} confirmed), all checks passed`);
