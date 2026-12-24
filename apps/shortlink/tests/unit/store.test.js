// The SQL the store sends (a fake pg Pool records it): values always as
// parameters, every name with its schema, the daily limit inside one
// transaction with the account's lock, delete only through delete_link.
import assert from 'node:assert/strict';
import test from 'node:test';

import { createStore, DAILY_LIMIT } from '../../server/store.js';

function fakePool(answers = []) {
  const sent = [];
  const answer = (text, values) => {
    sent.push({ text: text.replace(/\s+/g, ' ').trim(), values });
    const next = answers.find((a) => a.match.test(text));
    return { rows: next ? next.rows : [], rowCount: next ? next.rows.length : 0 };
  };
  let options;
  let released = 0;
  class Pool {
    constructor(o) { options = o; }

    on() {}

    async query(text, values) { return answer(text, values); }

    async connect() {
      return { query: async (text, values) => answer(text, values), release: () => { released += 1; } };
    }

    async end() {}
  }
  return { Pool, sent, options: () => options, released: () => released };
}

const DB = { host: 'db.example.test', port: 5432, user: 'ppi_shortlink', password: 'made-up', database: 'logto', ssl: false };

test('pool: 2 connections (the role allows 3), timeouts set', () => {
  const fake = fakePool();
  createStore(DB, { Pool: fake.Pool });
  assert.equal(fake.options().max, 2);
  assert.equal(fake.options().statement_timeout, 30_000);
  assert.equal(fake.options().application_name, 'ppi-shortlink');
});

test('follow counts a click only for a live, enabled link; peek does not count', async () => {
  const fake = fakePool([{ match: /returning target|select target/, rows: [{ target: 'https://example.test/' }] }]);
  const store = createStore(DB, { Pool: fake.Pool });
  assert.equal(await store.follow('rapat'), 'https://example.test/');
  assert.equal(await store.peek('rapat'), 'https://example.test/');
  assert.match(fake.sent[0].text, /^update shortlink\.links set clicks = clicks \+ 1 where code = \$1 and target is not null and disabled_at is null returning target$/);
  assert.match(fake.sent[1].text, /^select target from shortlink\.links where code = \$1 and target is not null and disabled_at is null$/);
  assert.deepEqual(fake.sent.map((s) => s.values), [['rapat'], ['rapat']]);
});

test('list: own live links only, no creator in the answer', async () => {
  const fake = fakePool([{ match: /from shortlink\.links/, rows: [{ code: 'rapat', target: 'https://example.test/', created_at: new Date(0), clicks: '12', disabled: false }] }]);
  const links = await createStore(DB, { Pool: fake.Pool }).list('fakemember01');
  assert.deepEqual(links, [{ code: 'rapat', target: 'https://example.test/', createdAt: new Date(0), clicks: 12, disabled: false }]);
  assert.match(fake.sent[0].text, /where creator_id = \$1 and target is not null order by created_at desc/);
  assert.deepEqual(fake.sent[0].values, ['fakemember01']);
});

test('create: lock, count, insert in one transaction; limit and taken', async () => {
  const row = { code: 'rapat', target: 'https://example.test/', created_at: new Date(0), clicks: '0', disabled: false };
  let fake = fakePool([{ match: /count\(\*\)/, rows: [{ n: 3 }] }, { match: /^insert/, rows: [row] }]);
  let result = await createStore(DB, { Pool: fake.Pool }).create('fakemember01', 'rapat', 'https://example.test/');
  assert.equal(result.result, 'ok');
  assert.equal(result.link.clicks, 0);
  assert.deepEqual(fake.sent.map((s) => s.text.split(' ')[0]), ['begin', 'select', 'select', 'insert', 'commit']);
  assert.match(fake.sent[1].text, /pg_advisory_xact_lock\(hashtext\('shortlink:' \|\| \$1\)\)/);
  assert.match(fake.sent[2].text, /creator_id = \$1 and created_at > now\(\) - interval '24 hours'/);
  assert.match(fake.sent[3].text, /^insert into shortlink\.links \(code, target, creator_id\) values \(\$1, \$2, \$3\) on conflict \(code\) do nothing returning/);
  assert.deepEqual(fake.sent[3].values, ['rapat', 'https://example.test/', 'fakemember01']);
  assert.equal(fake.released(), 1);

  fake = fakePool([{ match: /count\(\*\)/, rows: [{ n: DAILY_LIMIT }] }]);
  result = await createStore(DB, { Pool: fake.Pool }).create('fakemember01', 'rapat', 'https://example.test/');
  assert.deepEqual(result, { result: 'limit' });
  assert.deepEqual(fake.sent.map((s) => s.text.split(' ')[0]), ['begin', 'select', 'select', 'rollback']);

  fake = fakePool([{ match: /count\(\*\)/, rows: [{ n: 0 }] }]);
  result = await createStore(DB, { Pool: fake.Pool }).create('fakemember01', 'rapat', 'https://example.test/');
  assert.deepEqual(result, { result: 'taken' });
  assert.equal(fake.released(), 1);
});

test('create: a database error rolls back and releases the connection', async () => {
  const fake = fakePool([{ match: /count\(\*\)/, rows: [{ n: 0 }] }]);
  const store = createStore(DB, { Pool: fake.Pool });
  const failing = fake.Pool.prototype.connect;
  fake.Pool.prototype.connect = async function connect() {
    const c = await failing.call(this);
    return { ...c, query: async (text, values) => { if (/^\s*insert/.test(text)) throw new Error('23503'); return c.query(text, values); } };
  };
  await assert.rejects(store.create('fakemember01', 'rapat', 'https://example.test/'));
  assert.equal(fake.sent.at(-1).text, 'rollback');
  assert.equal(fake.released(), 1);
});

test('remove goes through shortlink.delete_link only', async () => {
  const fake = fakePool([{ match: /delete_link/, rows: [{ deleted: true }] }]);
  assert.equal(await createStore(DB, { Pool: fake.Pool }).remove('fakemember01', 'rapat'), true);
  assert.equal(fake.sent[0].text, 'select shortlink.delete_link($1, $2) as deleted');
  assert.deepEqual(fake.sent[0].values, ['rapat', 'fakemember01']);
  assert.ok(!fake.sent.some((s) => /^delete/i.test(s.text)));
});

test('no value is ever written into the SQL text', async () => {
  const fake = fakePool([{ match: /count\(\*\)/, rows: [{ n: 0 }] }]);
  const store = createStore(DB, { Pool: fake.Pool });
  const evil = "x'); drop table shortlink.links; --";
  await store.follow(evil);
  await store.peek(evil);
  await store.list(evil);
  await store.create(evil, evil, evil);
  await store.remove(evil, evil);
  for (const s of fake.sent) assert.ok(!s.text.includes('drop table'), s.text);
});
