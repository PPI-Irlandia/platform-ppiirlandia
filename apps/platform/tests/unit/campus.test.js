// The university field (web/campus.js): only names from the one list
// (apps/sso/docs/institutions.json), search by name, short name or email
// domain, and the approved wording (IT lead, 2026-12-22). Made-up data only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import {
  CAMPUSES, CAMPUS_TEXTS, campusesFrom, exactCampus, isCampus, isUniversityEmail, normalize, searchCampuses,
} from '../../web/campus.js';

const require = createRequire(import.meta.url);
const sso = require('../../../sso/tools/institutions.js');
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const akun = read('../../web/akun.html');
const akunJs = read('../../web/akun.js');
const campusJs = read('../../web/campus.js');
const names = (list) => list.map((c) => c.name);

test('the options are exactly the official names of the list', () => {
  const data = sso.load();
  assert.deepEqual(new Set(names(CAMPUSES)), new Set(data.institutions.map((i) => i.name)));
  assert.equal(CAMPUSES.length, data.institutions.length);
  for (const c of CAMPUSES) assert.ok(isCampus(c.name), c.name);
  for (const no of ['', null, undefined, 'Fake University', 'trinity college dublin', ' Trinity College Dublin']) {
    assert.equal(isCampus(no), false, String(no));
  }
});

test('names compare the same way as the import tool', () => {
  const samples = ['The Dún Laoghaire Institute of Art, Design & Technology', "St. Patrick’s College", 'U.C.D.', '  TU   Dublin ', 'Ollscoil na Gaillimhe', ''];
  for (const s of samples) assert.equal(normalize(s), sso.normalize(s), s);
  const index = sso.nameIndex(sso.load());
  for (const c of CAMPUSES) {
    for (const key of c.keys) assert.equal(exactCampus(key), sso.matchInstitution(key, index), key);
  }
});

test('a university address: the same answer as the IT panel and the daily job', () => {
  const domains = sso.loadDomains();
  const samples = [
    'nama@tcd.ie', 'Nama@TCD.ie', 'nama@students.ucd.ie', 'nama@ucdconnect.ie', 'nama@tcd.ie.',
    'nama@example.com', 'nama@faketcd.ie', 'nama@tcd.ie.example.com', 'nama@tcd', 'tcd.ie', '@tcd.ie', 'nama@', '', null, undefined, 7,
    ...CAMPUSES.flatMap((c) => c.domains.flatMap((d) => [`nama@${d}`, `nama@mail.${d}`, `nama@x${d}`])),
  ];
  for (const s of samples) assert.equal(isUniversityEmail(s), sso.isUniversityEmail(s, domains), String(s));
  assert.equal(isUniversityEmail('nama@tcd.ie'), true);
  assert.equal(isUniversityEmail('nama@example.com'), false);
});

const FAKE = campusesFrom({
  institutions: [
    { name: 'Fake Technological University Dublin', short: 'FTUD', type: 'technological-university', aliases: ['Fake TU Dublin'], domains: [{ domain: 'ftud.test' }, { domain: 'myftud.test' }] },
    { name: 'Fake College Dublin', type: 'college', aliases: [], domains: [{ domain: 'fcd.test' }] },
    { name: 'Fake University Cork', short: 'FUC', type: 'university', aliases: [], domains: [{ domain: 'fuc.test' }] },
  ],
});

test('search: short name, start of a name, words, domain or address; best first', () => {
  assert.deepEqual(names(FAKE), ['Fake College Dublin', 'Fake Technological University Dublin', 'Fake University Cork'], 'sorted by name');
  assert.deepEqual(names(searchCampuses('', FAKE)), names(FAKE), 'empty: the whole list');
  assert.deepEqual(names(searchCampuses('  ', FAKE)), names(FAKE));
  assert.deepEqual(names(searchCampuses('ftud', FAKE)), ['Fake Technological University Dublin']);
  assert.deepEqual(names(searchCampuses('FUC', FAKE)), ['Fake University Cork']);
  assert.deepEqual(names(searchCampuses('fake tu dub', FAKE)), ['Fake Technological University Dublin']);
  assert.deepEqual(names(searchCampuses('dublin', FAKE)), ['Fake College Dublin', 'Fake Technological University Dublin']);
  assert.deepEqual(names(searchCampuses('fake c', FAKE)), ['Fake College Dublin', 'Fake University Cork'], 'start of a name ranks first');
  assert.deepEqual(names(searchCampuses('myftud', FAKE)), ['Fake Technological University Dublin'], 'a domain');
  assert.deepEqual(names(searchCampuses('nama@student.fcd.test', FAKE)), ['Fake College Dublin'], 'an address');
  assert.deepEqual(names(searchCampuses('Fake Univérsity', FAKE)), ['Fake University Cork', 'Fake Technological University Dublin'], 'accents ignored; start of a name first');
  assert.deepEqual(searchCampuses('zzz', FAKE), []);
  assert.deepEqual(searchCampuses('f', FAKE).length, 3);
});

test('search in the real list finds the big ones by short name and domain', () => {
  const first = (text) => searchCampuses(text)[0]?.name;
  assert.equal(first('TCD'), 'Trinity College Dublin');
  assert.equal(first('ucd'), 'University College Dublin');
  assert.equal(first('nama@ucdconnect.ie'), 'University College Dublin');
  assert.equal(first('nama@studentmail.ul.ie'), 'University of Limerick');
  assert.equal(first('university of galway'), 'University of Galway');
  // The current names rank above old names ("Cork Institute of Technology").
  assert.equal(first('cork'), 'University College Cork');
  assert.ok(searchCampuses('galway').findIndex((c) => c.name === 'University of Galway')
    < searchCampuses('galway').findIndex((c) => c.name === 'Atlantic Technological University'));
  assert.equal(first('dit'), 'Technological University Dublin', 'an old name still finds the campus');
  assert.equal(exactCampus('tcd'), 'Trinity College Dublin');
  assert.equal(exactCampus('Fake University'), null);
});

test('wording is the approved text (IT lead, 2026-12-22)', () => {
  assert.deepEqual(CAMPUS_TEXTS, {
    placeholder: 'Ketik nama kampus, misalnya TCD',
    none: 'Tidak ada kampus yang cocok.',
    error: 'Pilih kampus Anda dari daftar.',
    missing: 'Kampus saya tidak ada di daftar',
  });
  assert.match(akunJs, /university: CAMPUS_TEXTS\.error,/);
  const help = 'Kampus Anda belum ada di daftar? Hubungi <a href="mailto:ppi.irlandia@ppi.id">ppi.irlandia@ppi.id</a> dengan nama kampus Anda, dan kami akan menambahkannya.';
  for (const id of ['b1', 'set']) {
    const field = new RegExp(`<div class="field campus" data-campus(?: data-detail)?>\\s*<label for="${id}-university"[\\s\\S]*?</div>`).exec(akun);
    assert.ok(field, id);
    const html = field[0];
    assert.match(html, />Universitas<\/label>/);
    assert.match(html, new RegExp(`placeholder="${CAMPUS_TEXTS.placeholder}"`));
    assert.match(html, new RegExp(`>${CAMPUS_TEXTS.missing}</button>`));
    assert.ok(html.includes(`data-campus-help hidden>${help}</p>`), `${id}: help text`);
  }
});

test('an accessible combobox (ARIA 1.2), with no free text and no "Lainnya"', () => {
  for (const id of ['b1', 'set']) {
    const input = new RegExp(`<input id="${id}-university"[^>]*>`).exec(akun)[0];
    for (const attr of ['role="combobox"', 'aria-autocomplete="list"', 'aria-expanded="false"', `aria-controls="${id}-university-options"`, 'autocomplete="off"']) {
      assert.ok(input.includes(attr), `${id}: ${attr}`);
    }
    assert.match(akun, new RegExp(`<ul id="${id}-university-options" class="options" role="listbox" aria-labelledby="${id}-university-label" hidden></ul>`));
    assert.match(akun, new RegExp(`aria-controls="${id}-university-help"`));
  }
  assert.equal([...akun.matchAll(/<p class="extra none" role="status"><\/p>/g)].length, 2, "a live \"no match\" line in each field");
  for (const text of [akun, campusJs]) assert.ok(!/lainnya/i.test(text.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '')), 'no "Lainnya" option');
  // Keys, tap and the active option, as the pattern asks.
  for (const part of ["'ArrowDown'", "'ArrowUp'", "'Enter'", "'Escape'", 'aria-activedescendant', "'pointerdown'", 'aria-selected']) {
    assert.ok(campusJs.includes(part), part);
  }
  // Nothing loaded from elsewhere: the list is bundled.
  assert.ok(!/fetch\(|import\(|https?:\/\//.test(campusJs.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '')));
});
