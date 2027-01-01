// The short-link and tree SQL of the store (server/store.js) against a fake
// pg Pool: values always as parameters, deleted links never listed, the
// change log gets the link code or the tree name. The SQL itself runs against Postgres in the e2e test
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
  assert.match(log.text, /link_code, tree_name\)/);
  assert.match(log.text, /values \(\$1, \$2, /);
  assert.deepEqual(log.values, ['itadmin00001', null, 'disable_link', null, null, null, 'rapat-umum', null]);
  assert.equal(commit.text, 'commit');
});

test('member changes still log without a link code', async () => {
  const { store, pool } = storeWith([]);
  await store.transaction((t) => t.log({ actorId: 'itadmin00001', userId: 'member000001', action: 'set_role', field: 'role', oldValue: 'student', newValue: 'alumni' }));
  assert.deepEqual(pool.calls[1].values, ['itadmin00001', 'member000001', 'set_role', 'role', 'student', 'alumni', null, null]);
  assert.doesNotMatch(pool.calls[1].text, /select m\.user_id/, 'a member row names the member directly');
});

// --------------------------------------------------------- sign-ups (#it-panel)

test('approve: adds a row with only the account ID, fills only empty study details, keeps an earlier verification', async () => {
  const { store, pool } = storeWith([]);
  await store.transaction(async (t) => {
    assert.equal(await t.addMember('newbie000001'), true);
    await t.approve('newbie000001', { university: 'Trinity College Dublin', studyLevel: 'master', expectedGraduation: '2027-09', programmeLength: null, programmeName: 'Computer Science' });
  });
  const [, add, approve] = pool.calls;
  assert.equal(add.text, 'insert into ppi.members (user_id) values ($1) on conflict do nothing');
  assert.deepEqual(add.values, ['newbie000001']);
  for (const part of ['verified_at = coalesce(verified_at, now())', 'eligible = true', 'university = coalesce(university, $2)', 'study_level = coalesce(study_level, $3)',
    "expected_graduation = coalesce(expected_graduation, ($4::text || '-01')::date)", 'programme_length = coalesce(programme_length, $5)', 'programme_name = coalesce(programme_name, $6)']) {
    assert.ok(approve.text.includes(part), part);
  }
  assert.deepEqual(approve.values, ['newbie000001', 'Trinity College Dublin', 'master', '2027-09', null, 'Computer Science']);
});

test('addMember: false when the account is gone, other errors stay errors', async () => {
  for (const [code, gone] of [['23503', true], ['42501', false]]) {
    const { store, pool } = storeWith([]);
    pool.query = async (text) => {
      if (text.startsWith('insert')) throw Object.assign(new Error('fake'), { code });
      return { rows: [], rowCount: 0 };
    };
    const run = store.transaction(async (t) => { assert.equal(await t.addMember('newbie000001'), false); return 'gone'; });
    if (gone) assert.equal(await run, 'gone');
    else await assert.rejects(run, (e) => e.code === '42501');
  }
});

// ------------------------------------------------------------- tree (#tree)

const PAGE = {
  name: 'fake-sari', kind: 'personal', owner_id: 'fake-owner01', assignee_id: null, display_name: 'Fake Sari', created_at: '2026-12-01', hidden_at: null, hidden_reason: null, links: '3',
};

test('tree pages: search as a parameter, only the listed columns, link count as a number', async () => {
  const { store, pool } = storeWith([{ rows: [PAGE] }]);
  const pages = await store.treePages({ q: "x' or 1=1 --" });
  assert.deepEqual(pages, [{
    name: 'fake-sari', kind: 'personal', ownerId: 'fake-owner01', assigneeId: null, displayName: 'Fake Sari', createdAt: '2026-12-01', hiddenAt: null, hiddenReason: null, links: 3,
  }]);
  const [call] = pool.calls;
  assert.deepEqual(call.values, ["x' or 1=1 --", 200]);
  assert.ok(!call.text.includes('or 1=1'));
  assert.match(call.text, /from tree\.pages p join tree\.names n on n\.name = p\.name/);
  assert.match(call.text, /select count\(\*\) from tree\.links k where k\.page_id = p\.id/);
  assert.doesNotMatch(call.text, /bio|logo|consent|k\.url|k\.title/, 'no page content, consent or links');
});

test('reserved names: only reserved and system, with whether a page exists', async () => {
  const { store, pool } = storeWith([{ rows: [{ name: 'fake-ppi', kind: 'reserved', assignee_id: null, created_at: '2026-12-01', has_page: true }] }]);
  assert.deepEqual(await store.reservedNames({ q: 'PPI' }), [{ name: 'fake-ppi', kind: 'reserved', assigneeId: null, createdAt: '2026-12-01', hasPage: true }]);
  const [call] = pool.calls;
  assert.match(call.text, /n\.kind in \('reserved', 'system'\)/);
  assert.deepEqual(call.values, ['PPI', 500]);
});

test('hide and show a page: lock, change only the two columns, log the tree name and the member only with a members row', async () => {
  const { store, pool } = storeWith([{}, { rows: [PAGE] }, { rowCount: 1 }, {}, {}]);
  await store.transaction(async (t) => {
    assert.equal((await t.lockPage('fake-sari')).ownerId, 'fake-owner01');
    assert.equal(await t.setPageHidden('fake-sari', 'Spam'), 1);
    await t.log({ actorId: 'itadmin00001', userId: 'fake-owner01', action: 'hide_page', treeName: 'fake-sari' });
  });
  const [, lock, set, log] = pool.calls;
  assert.match(lock.text, /where p\.name = \$1 for update of p$/);
  assert.match(set.text, /set hidden_at = case when \$2::text is null then null else now\(\) end, hidden_reason = \$2::text/);
  assert.doesNotMatch(set.text, /display_name\s*=|owner_id\s*=|kind\s*=|name\s*=\s*\$2/);
  assert.deepEqual(set.values, ['fake-sari', 'Spam']);
  assert.match(log.text, /values \(\$1, \(select m\.user_id from ppi\.members m where m\.user_id = \$2\), \$3/);
  assert.deepEqual(log.values, ['itadmin00001', 'fake-owner01', 'hide_page', null, null, null, null, 'fake-sari']);
});

test('reserved names: insert only name and assignee, change only the assignee, delete only reserved', async () => {
  const { store, pool } = storeWith([{}, { rows: [] }, { rowCount: 1 }, { rowCount: 1 }, { rowCount: 1 }, {}]);
  await store.transaction(async (t) => {
    assert.equal(await t.lockName('fake-ppi'), null);
    assert.equal(await t.addReservedName('fake-ppi', null), 1);
    assert.equal(await t.setAssignee('fake-ppi', 'fake-member1'), 1);
    assert.equal(await t.deleteReservedName('fake-ppi'), 1);
  });
  const [, lock, add, assign, del] = pool.calls;
  assert.match(lock.text, /from tree\.names n where n\.name = \$1 for update of n$/);
  assert.equal(add.text, 'insert into tree.names (name, assignee_id) values ($1, $2) on conflict do nothing');
  assert.deepEqual(add.values, ['fake-ppi', null]);
  assert.match(assign.text, /set assignee_id = \$2 where name = \$1 and kind = 'reserved'$/);
  assert.match(del.text, /delete from tree\.names where name = \$1 and kind = 'reserved'$/);
});

test('the change log returns the tree name', async () => {
  const { store, pool } = storeWith([{ rows: [{ id: '7', at: 'now', actor_id: 'itadmin00001', user_id: null, action: 'reserve_name', field: null, old_value: null, new_value: null, link_code: null, tree_name: 'fake-ppi' }] }]);
  const [row] = await store.changes();
  assert.equal(row.treeName, 'fake-ppi');
  assert.match(pool.calls[0].text, /link_code, tree_name from ppi\.it_changes/);
});

test('approval email: added in the approval, taken under a lock, finished only by the request that took it', async () => {
  const { store, pool } = storeWith([{}, { rowCount: 1 }, { rows: [{ status: 'sending', stale: true }] }, { rows: [{ token: '2026-12-30 10:00:00.123456+00' }] }, {}, { rowCount: 1 }, { rowCount: 0 }]);
  const token = await store.transaction(async (t) => {
    assert.equal(await t.addApprovalEmail('member000001'), true);
    assert.deepEqual(await t.lockApprovalEmail('member000001'), { status: 'sending', stale: true });
    return t.takeApprovalEmail('member000001');
  });
  assert.equal(await store.finishApprovalEmail('member000001', token, 'sent'), true);
  assert.equal(await store.finishApprovalEmail('member000001', token, 'sent'), false);
  const [, add, lock, take, , finish] = pool.calls;
  assert.match(add.text, /^insert into ppi\.approval_emails \(user_id\) values \(\$1\) on conflict do nothing$/);
  assert.match(lock.text, /interval '5 minutes'.* for update$/s);
  assert.match(take.text, /set status = 'sending', at = clock_timestamp\(\)/);
  assert.match(finish.text, /where user_id = \$1 and status = 'sending' and at = \$2::timestamptz$/);
  assert.deepEqual(finish.values, ['member000001', '2026-12-30 10:00:00.123456+00', 'sent']);
});

test('approval email: the states the panel shows, by account', async () => {
  const { store, pool } = storeWith([{ rows: [{ user_id: 'member000001', state: 'uncertain' }] }]);
  assert.deepEqual(await store.approvalEmails(['member000001', 'member000002']), new Map([['member000001', 'uncertain']]));
  assert.deepEqual(pool.calls[0].values, [['member000001', 'member000002']]);
});
