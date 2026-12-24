// The short-link SQL of the store (server/store.js) against a fake pg Pool:
// values always as parameters, deleted links never listed, the change log
// gets the link code. The SQL itself runs against Postgres in the e2e test
// (tests/e2e/test_it.py).
import assert from 'node:assert/strict';
import test from 'node:test';

import { createStore } from '../../server/store.js';

class FakePool {
  constructor(answers = []) {
    this.calls = [];
    this.answers = answers;
  }

  on() {}

  async query(text, values) {
    this.calls.push({ text, values });
    return this.answers.shift() ?? { rows: [], rowCount: 0 };
  }

  async connect() {
    return { query: (text, values) => this.query(text, values), release() {} };
  }
}

function storeWith(answers) {
  let pool;
  const store = createStore({}, { Pool: class { constructor() { pool = new FakePool(answers); return pool; } } });
  return { store, pool };
}

const ROW = {
  code: 'rapat-umum', target: 'https://example.com/a', creator_id: 'creator00001', created_at: '2026-12-01', clicks: '12', disabled_at: null, disabled_reason: null,
};

test('links: search text travels as a parameter; deleted links are left out; clicks as a number', async () => {
  const { store, pool } = storeWith([{ rows: [ROW] }]);
  const links = await store.links({ q: "x' or 1=1 --" });
  assert.deepEqual(links, [{
    code: 'rapat-umum', target: 'https://example.com/a', creatorId: 'creator00001', createdAt: '2026-12-01', clicks: 12, disabledAt: null, disabledReason: null,
  }]);
  const [call] = pool.calls;
  assert.deepEqual(call.values, ["x' or 1=1 --", 200]);
  assert.ok(!call.text.includes('or 1=1'));
  assert.match(call.text, /from shortlink\.links l\s+where l\.target is not null/);
});

test('disable and enable: lock, change only the two columns, log the code', async () => {
  const { store, pool } = storeWith([{}, { rows: [ROW] }, { rowCount: 1 }, {}, {}]);
  await store.transaction(async (t) => {
    assert.equal((await t.lockLink('rapat-umum')).code, 'rapat-umum');
    assert.equal(await t.setLinkStatus('rapat-umum', 'Spam'), 1);
    await t.log({ actorId: 'itadmin00001', action: 'disable_link', linkCode: 'rapat-umum' });
  });
  const [begin, lock, set, log, commit] = pool.calls;
  assert.equal(begin.text, 'begin');
  assert.match(lock.text, /target is not null for update$/);
  assert.deepEqual(lock.values, ['rapat-umum']);
  assert.match(set.text, /set disabled_at = case when \$2::text is null then null else now\(\) end, disabled_reason = \$2::text/);
  assert.doesNotMatch(set.text, /target\s*=|creator_id\s*=|clicks\s*=/);
  assert.deepEqual(set.values, ['rapat-umum', 'Spam']);
  assert.match(log.text, /link_code\)/);
  assert.deepEqual(log.values, ['itadmin00001', null, 'disable_link', null, null, null, 'rapat-umum']);
  assert.equal(commit.text, 'commit');
});

test('member changes still log without a link code', async () => {
  const { store, pool } = storeWith([]);
  await store.transaction((t) => t.log({ actorId: 'itadmin00001', userId: 'member000001', action: 'set_role', field: 'role', oldValue: 'student', newValue: 'alumni' }));
  assert.deepEqual(pool.calls[1].values, ['itadmin00001', 'member000001', 'set_role', 'role', 'student', 'alumni', null]);
});
