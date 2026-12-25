// The SQL the store sends (a fake pg Pool records it): values always as
// parameters, every name with its schema, changes only through the
// tree.sql functions. Made-up values only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { createStore } from '../../server/store.js';

function fakePool(answers = []) {
  const sent = [];
  let options;
  class Pool {
    constructor(o) { options = o; }

    on() {}

    async query(text, values) {
      sent.push({ text: text.replace(/\s+/g, ' ').trim(), values });
      const next = answers.find((a) => a.match.test(text));
      const rows = next ? (typeof next.rows === 'function' ? next.rows() : next.rows) : [];
      return { rows, rowCount: rows.length };
    }

    async end() {}
  }
  return { Pool, sent, options: () => options };
}

const DB = { host: 'db.example.test', port: 5432, user: 'ppi_tree', password: 'made-up', database: 'logto', ssl: false };
const ROW = Object.freeze({
  id: '7', name: 'budi-contoh', kind: 'personal', display_name: 'Contoh', bio: '', logo: 'teal',
  consent_version: '1.8', consent_at: new Date(0), handle_changed_at: null, created_at: new Date(0), updated_at: new Date(0),
  hidden_at: null, hidden_reason: null, links: [{ id: 3, title: 'A', url: 'https://example.test/', clicks: 12 }],
});

test('pool: 2 connections (the role allows 3), timeouts set', () => {
  const fake = fakePool();
  createStore(DB, { Pool: fake.Pool });
  assert.equal(fake.options().max, 2);
  assert.equal(fake.options().statement_timeout, 30_000);
  assert.equal(fake.options().application_name, 'ppi-tree');
  assert.equal(fake.options().user, 'ppi_tree');
});

test('every statement names its schema and takes values as parameters only', async () => {
  const fake = fakePool([
    { match: /tree\.save_page/, rows: [{ id: '9' }] },
    { match: /tree\.change_handle/, rows: [{ name: 'nama-baru' }] },
    { match: /tree\.delete_page/, rows: [{ deleted: true }] },
  ]);
  const store = createStore(DB, { Pool: fake.Pool });
  await store.visit('budi-contoh');
  await store.follow('42');
  await store.peek('42');
  await store.mine('fakemember01');
  await store.save('fakemember01', 'budi-contoh', { displayName: 'Contoh', bio: '', logo: 'teal', links: [] }, '1.8');
  await store.changeHandle('fakemember01', 'nama-baru');
  await store.remove('fakemember01', 'nama-baru');
  for (const { text, values } of fake.sent) {
    for (const value of values.filter((v) => typeof v === 'string' && v !== '')) {
      assert.ok(!text.includes(value), `${value} inside ${text}`);
    }
    // Every table carries the schema tree (the role's search_path is
    // pg_catalog).
    for (const m of text.matchAll(/\b(?:from|join)\s+([a-z_.]+)/g)) assert.ok(m[1].startsWith('tree.'), `${m[1]} in ${text}`);
    assert.doesNotMatch(text, /\b(insert|update|delete)\b/i, text);
  }
});

test('visit: the page without hidden pages or clicks; else an old handle\'s current one', async () => {
  const fake = fakePool([{ match: /from tree\.pages p where p\.name = \$1/, rows: [{ ...ROW, links: [{ id: 3, title: 'A', url: 'https://example.test/' }] }] }]);
  const store = createStore(DB, { Pool: fake.Pool });
  assert.deepEqual(await store.visit('budi-contoh'), {
    page: { id: 7, name: 'budi-contoh', kind: 'personal', displayName: 'Contoh', bio: '', logo: 'teal', links: [{ id: 3, title: 'A', url: 'https://example.test/' }] },
  });
  assert.match(fake.sent[0].text, /p\.hidden_at is null/);
  assert.deepEqual(fake.sent[0].values, ['budi-contoh']);

  const old = fakePool([{ match: /from tree\.names o/, rows: [{ name: 'nama-baru' }] }]);
  assert.deepEqual(await createStore(DB, { Pool: old.Pool }).visit('nama-lama'), { handle: 'nama-baru' });
  assert.match(old.sent[1].text, /o\.kind = 'old' and o\.blocked_until > now\(\)/);
  assert.equal(await createStore(DB, { Pool: fakePool().Pool }).visit('tidakada'), null);
});

test('follow counts through tree.count_click; peek only reads, not on hidden pages', async () => {
  const fake = fakePool([{ match: /count_click|select l\.url/, rows: [{ url: 'https://example.test/' }] }]);
  const store = createStore(DB, { Pool: fake.Pool });
  assert.equal(await store.follow('42'), 'https://example.test/');
  assert.equal(await store.peek('42'), 'https://example.test/');
  assert.equal(fake.sent[0].text, 'select tree.count_click($1) as url');
  assert.match(fake.sent[1].text, /where l\.id = \$1 and p\.hidden_at is null$/);
  assert.deepEqual(fake.sent.map((s) => s.values), [['42'], ['42']]);
  assert.equal(await createStore(DB, { Pool: fakePool([{ match: /count_click/, rows: [{ url: null }] }]).Pool }).follow('1'), null);
});

test('mine: the personal page, the assigned organisation names and the old handles', async () => {
  const fake = fakePool([
    { match: /from tree\.pages p/, rows: [ROW, { ...ROW, id: '8', name: 'ppi-dublin', kind: 'org', consent_version: null, consent_at: null, links: [] }] },
    { match: /from tree\.names\s+where/, rows: [{ name: 'nama-lama', kind: 'old', blocked_until: new Date(1) }, { name: 'ppi-cork', kind: 'reserved', blocked_until: null }, { name: 'ppi-dublin', kind: 'reserved', blocked_until: null }] },
  ]);
  const data = await createStore(DB, { Pool: fake.Pool }).mine('fakemember01');
  assert.equal(data.personal.id, 7);
  assert.deepEqual(data.personal.links, [{ id: 3, title: 'A', url: 'https://example.test/', clicks: 12 }]);
  assert.equal(data.personal.hidden, false);
  assert.deepEqual(data.org.map((o) => [o.name, o.page?.id ?? null]), [['ppi-cork', null], ['ppi-dublin', 8]]);
  assert.deepEqual(data.oldHandles, [{ name: 'nama-lama', blockedUntil: new Date(1) }]);
  assert.ok(fake.sent.every((s) => s.values.length === 1 && s.values[0] === 'fakemember01'));
});

test('save sends the links as one JSON parameter; null consent for an edit', async () => {
  const fake = fakePool([{ match: /tree\.save_page/, rows: [{ id: '9' }] }]);
  const store = createStore(DB, { Pool: fake.Pool });
  const links = [{ id: 3, title: 'A', url: 'https://example.test/' }, { title: 'B', url: 'https://example.test/b' }];
  assert.equal(await store.save('fakemember01', 'budi-contoh', { displayName: 'Contoh', bio: 'Bio', logo: 'teal', links }, null), 9);
  assert.equal(fake.sent[0].text, 'select tree.save_page($1, $2, $3, $4, $5, $6::jsonb, $7) as id');
  assert.deepEqual(fake.sent[0].values, ['fakemember01', 'budi-contoh', 'Contoh', 'Bio', 'teal', JSON.stringify(links), null]);
});

test('changeHandle and remove go through the tree.sql functions', async () => {
  const fake = fakePool([
    { match: /tree\.change_handle/, rows: [{ name: 'nama-baru' }] },
    { match: /tree\.delete_page/, rows: [{ deleted: false }] },
  ]);
  const store = createStore(DB, { Pool: fake.Pool });
  assert.equal(await store.changeHandle('fakemember01', 'nama-baru'), 'nama-baru');
  assert.equal(await store.remove('fakemember01', 'tidakada'), false);
  assert.equal(fake.sent[0].text, 'select tree.change_handle($1, $2) as name');
  assert.equal(fake.sent[1].text, 'select tree.delete_page($1, $2) as deleted');
});
