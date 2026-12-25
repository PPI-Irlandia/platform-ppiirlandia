// The page rules on top of the store (server/pages.js): addresses, the
// database's TR error codes as API answers, and the export. Made-up values.
import assert from 'node:assert/strict';
import test from 'node:test';

import { CONSENT_VERSION, createPages, PageError, pathLink, pathName } from '../../server/pages.js';
import { fakeStore } from './fakes.js';

const OWN = 'tree.example.test';
const BODY = Object.freeze({ displayName: 'Contoh', bio: '', logo: 'coral', links: [] });

test('pathName: a valid, non-system name in lower case', () => {
  assert.equal(pathName('/Budi-Contoh'), 'budi-contoh');
  for (const path of ['/admin', '/ab', '/a/b', '/', '/x.php', '/-abc', `/${'a'.repeat(31)}`]) assert.equal(pathName(path), null, path);
});

test('pathLink: /go/ and 1-16 digits', () => {
  assert.equal(pathLink('/go/42'), '42');
  for (const path of ['/go/0', '/go/042', '/go/', '/go/1a', '/go/12345678901234567', '/go/9999999999999999']) assert.equal(pathLink(path), null, path);
});

test('every tree.sql error code has an API answer', async () => {
  for (const [code, status, error] of [
    ['TR001', 409, 'name_taken'], ['TR002', 409, 'too_soon'], ['TR003', 401, 'unauthorized'], ['TR004', 400, 'consent_missing'],
    ['TR005', 409, 'has_page'], ['TR006', 400, 'too_many_links'], ['TR007', 404, 'no_page'], ['23505', 409, 'name_taken'],
  ]) {
    const store = { ...fakeStore(), save: async () => { throw Object.assign(new Error('x'), { code }); } };
    const pages = createPages({ store, ownHost: OWN });
    await assert.rejects(pages.save('fakemember01', 'budi-contoh', BODY), (e) => e instanceof PageError && e.status === status && e.code === error, code);
  }
  // Anything else is not turned into an answer (500 in the server).
  const store = { ...fakeStore(), save: async () => { throw Object.assign(new Error('x'), { code: '57P01' }); } };
  await assert.rejects(createPages({ store, ownHost: OWN }).save('fakemember01', 'budi-contoh', BODY), (e) => !(e instanceof PageError));
});

test('a bad account ID is refused before the database', async () => {
  const pages = createPages({ store: fakeStore(), ownHost: OWN });
  for (const sub of [undefined, '', 'has space', 'a'.repeat(65), 42]) {
    await assert.rejects(pages.mine(sub), (e) => e.status === 401, String(sub));
  }
});

test('a new personal page records consent version 1.8; the cache hears which names changed', async () => {
  const store = fakeStore();
  const changed = [];
  const pages = createPages({ store, ownHost: OWN, changed: (names) => changed.push(names) });
  assert.equal(CONSENT_VERSION, '1.8');
  await pages.save('fakemember01', 'nama-lama', { ...BODY, consent: true });
  assert.equal(store.pages.get('nama-lama').consentVersion, '1.8');
  await pages.changeHandle('fakemember01', { name: 'nama-baru' });
  await pages.remove('fakemember01', 'nama-baru');
  assert.deepEqual(changed, [['nama-lama'], ['nama-lama', 'nama-baru'], ['nama-baru', 'nama-lama']]);
});

test('export: the account\'s own data only', async () => {
  const store = fakeStore();
  store.addPage('budi-contoh', 'fakemember01');
  store.addPage('orang-lain', 'fakeother001');
  const data = await createPages({ store, ownHost: OWN }).exportData('fakemember01');
  assert.deepEqual(Object.keys(data), ['service', 'accountId', 'exportedAt', 'personalPage', 'organisationPages', 'oldHandles']);
  assert.equal(data.personalPage.name, 'budi-contoh');
  assert.ok(!JSON.stringify(data).includes('orang-lain'));
});
