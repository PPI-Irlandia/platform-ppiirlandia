// Database tests of apps/sso/sql/jastip.sql on a real PostgreSQL (17.12 in
// CI, .github/workflows/jastip-ci.yml), with a stand-in for Logto's tables
// (fake-logto.sql) and made-up people only. Each run makes a new database and
// drops it at the end.
//
//   JASTIP_TEST_DB=postgresql://postgres@localhost:5432/postgres npm run test:db
//
// The server must trust local connections (CI: POSTGRES_HOST_AUTH_METHOD
// trust), because the tests sign in as postgres, logto and ppi_jastip. psql
// runs the SQL file as in the admin's steps. Skipped without JASTIP_TEST_DB.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

const ADMIN_URL = process.env.JASTIP_TEST_DB ?? '';
const sqlDir = fileURLToPath(new URL('../../../sso/sql/', import.meta.url));
const here = fileURLToPath(new URL('./', import.meta.url));
const dbName = `jastip_test_${randomBytes(4).toString('hex')}`;

const POSTER = 'fake-poster-1';
const OTHER = 'fake-poster-2';
const BOARD = 'fake-board-1';
const NONAME = 'fake-noname';
const READER = 'fake-reader';

function urlFor(user, database = dbName) {
  const url = new URL(ADMIN_URL);
  url.username = user;
  url.password = '';
  url.pathname = `/${database}`;
  return url.toString();
}

function psql(user, file) {
  return execFileSync('psql', [urlFor(user), '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

const clients = {};
async function as(user) {
  if (!clients[user]) {
    clients[user] = new pg.Client({ connectionString: urlFor(user) });
    await clients[user].connect();
  }
  return clients[user];
}

async function q(user, sql, values) {
  return (await (await as(user)).query(sql, values)).rows;
}
const app = (sql, values) => q('ppi_jastip', sql, values);
const owner = (sql, values) => q('logto', sql, values);
const one = async (sql, values) => Object.values((await app(sql, values))[0])[0];

async function refused(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, error.message);
    return true;
  });
}

/** Today in Ireland plus n days, as YYYY-MM-DD. */
function day(n = 0) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(new Date());
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const DUBLIN = { id: 2964574, name: 'Dublin', country: 'IE' };
const JAKARTA = { id: 1642911, name: 'Jakarta', country: 'ID' };
const BELFAST = { id: 2655984, name: 'Belfast', country: 'GB' };
const CORK = { id: 2965140, name: 'Cork', country: 'IE' };

const fields = (over = {}) => ({
  from: DUBLIN,
  to: JAKARTA,
  receiveBy: day(10),
  handover: day(14),
  fee: { amount: 12.5, currency: 'EUR', unit: 'kg' },
  maxKg: 10,
  leftKg: 10,
  details: 'Bisa bawa makanan kering.\nTidak menerima cairan.',
  whatsapp: '+353871234567',
  email: null,
  ...over,
});

const create = async (account, over) => Number(await one('select jastip.create_post($1, $2::jsonb)', [account, JSON.stringify(fields(over))]));
const rev = async (id) => (await owner('select rev from jastip.posts where id = $1', [id]))[0].rev;
const post = async (id) => (await owner('select * from jastip.posts where id = $1', [id]))[0];
const contact = async (id) => (await owner('select * from jastip.contacts where post_id = $1', [id]))[0];
const submit = async (account, id) => app('select jastip.submit($1, $2, $3, true, true, $4)', [account, id, await rev(id), '1.11']);
const approve = (id) => app('select jastip.decide($1, $2, $3, null)', [BOARD, id, 'approved']);

/** A live post of `account`. */
async function live(account = POSTER, over = {}) {
  const id = await create(account, over);
  await submit(account, id);
  await approve(id);
  return id;
}

describe('jastip.sql', { skip: ADMIN_URL === '' ? 'JASTIP_TEST_DB is not set' : false }, () => {
  before(async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`create database ${dbName}`);
    await admin.end();
    psql('postgres', `${here}fake-logto.sql`);
    assert.match(psql('logto', `${sqlDir}jastip.sql`), /Done: the jastip tables are ready/);
    // Safe to run again.
    assert.match(psql('logto', `${sqlDir}jastip.sql`), /Done: the jastip tables are ready/);
    await owner(`insert into public.users (id, name, primary_email) values
      ($1, 'Fake Poster', 'poster@example.test'), ($2, 'Fake Other', 'other@example.test'),
      ($3, 'Fake Board', 'board@example.test'), ($4, null, 'noname@example.test'),
      ($5, 'Fake Reader', 'reader@example.test')`, [POSTER, OTHER, BOARD, NONAME, READER]);
    for (const [i, user] of [POSTER, OTHER, BOARD, NONAME, READER].entries()) {
      await owner(`insert into public.users_roles (id, user_id, role_id) values ($1, $2, 'role-member')`, [`ur-${i}`, user]);
    }
  });

  after(async () => {
    for (const client of Object.values(clients)) await client.end();
    if (ADMIN_URL === '') return;
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`drop database if exists ${dbName} with (force)`);
    await admin.end();
  });

  test('the role is small: no table, no Logto table, no clean-up', async () => {
    const [role] = await owner(`select rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolbypassrls, rolreplication, rolconnlimit
      from pg_roles where rolname = 'ppi_jastip'`);
    assert.deepEqual(role, { rolsuper: false, rolinherit: false, rolcreaterole: false, rolcreatedb: false, rolbypassrls: false, rolreplication: false, rolconnlimit: 3 });
    for (const table of ['public.users', 'public.users_roles', 'jastip.posts', 'jastip.contacts', 'jastip.changes',
      'jastip.decisions', 'jastip.reports', 'jastip.contact_counts']) {
      await refused(app(`select * from ${table}`), '42501');
    }
    await refused(app(`insert into jastip.posts (author_id, receive_by, handover) values ($1, current_date, current_date)`, [POSTER]), '42501');
    await refused(app('select jastip.purge_expired()'), '42501');
    await refused(app('select jastip.member_ok($1)', [POSTER]), '42501');
    await refused(app('select jastip.fields($1::jsonb)', ['{}']), '42501');
  });

  test('whoami gives the account name only', async () => {
    assert.deepEqual(await one('select jastip.whoami($1)', [POSTER]), { name: 'Fake Poster' });
    assert.deepEqual(await one('select jastip.whoami($1)', [NONAME]), { name: null });
    await refused(app('select jastip.whoami($1)', ['nobody']), 'JA003');
    await refused(app('select jastip.whoami($1)', ['bad id!']), 'JA003');
  });

  test('a draft needs both dates; the route has exactly one end in Ireland', async () => {
    await refused(app('select jastip.create_post($1, $2::jsonb)', [POSTER, JSON.stringify(fields({ receiveBy: null }))]), 'JA009');
    await refused(app('select jastip.create_post($1, $2::jsonb)', [POSTER, JSON.stringify(fields({ receiveBy: day(-1) }))]), 'JA009');
    await refused(app('select jastip.create_post($1, $2::jsonb)', [POSTER, JSON.stringify(fields({ receiveBy: day(5), handover: day(4) }))]), 'JA009');
    await refused(app('select jastip.create_post($1, $2::jsonb)', [POSTER, JSON.stringify(fields({ handover: day(400) }))]), 'JA009');
    await refused(app('select jastip.create_post($1, $2::jsonb)', [POSTER, JSON.stringify(fields({ receiveBy: 'besok' }))]), '22007');
    // Both in Ireland, or both abroad: refused. Belfast is abroad.
    await refused(app('select jastip.create_post($1, $2::jsonb)', [POSTER, JSON.stringify(fields({ to: CORK }))]), '23514');
    await refused(app('select jastip.create_post($1, $2::jsonb)', [POSTER, JSON.stringify(fields({ from: BELFAST }))]), '23514');
    const id = await create(POSTER, { from: BELFAST, to: DUBLIN });
    assert.equal((await post(id)).from_country, 'GB');
    // Fees: EUR with 2 decimals up to 10,000; IDR whole rupiah up to 100,000,000.
    await refused(app('select jastip.create_post($1, $2::jsonb)', [POSTER, JSON.stringify(fields({ fee: { amount: 1.234, currency: 'EUR', unit: 'kg' } }))]), 'JA009');
    await refused(app('select jastip.create_post($1, $2::jsonb)', [POSTER, JSON.stringify(fields({ fee: { amount: 10000.01, currency: 'EUR', unit: 'kg' } }))]), '23514');
    await refused(app('select jastip.create_post($1, $2::jsonb)', [POSTER, JSON.stringify(fields({ fee: { amount: 100.5, currency: 'IDR', unit: 'kg' } }))]), '23514');
    await refused(app('select jastip.create_post($1, $2::jsonb)', [POSTER, JSON.stringify(fields({ fee: { amount: 50000, currency: 'USD', unit: 'kg' } }))]), '23514');
    await refused(app('select jastip.create_post($1, $2::jsonb)', [POSTER, JSON.stringify(fields({ fee: { amount: 5, currency: 'EUR', unit: 'box' } }))]), '23514');
    // Weights in 0.5 kg steps, weight left up to the maximum.
    await refused(app('select jastip.create_post($1, $2::jsonb)', [POSTER, JSON.stringify(fields({ maxKg: 2.3 }))]), '23514');
    await refused(app('select jastip.create_post($1, $2::jsonb)', [POSTER, JSON.stringify(fields({ maxKg: 101 }))]), '23514');
    await refused(app('select jastip.create_post($1, $2::jsonb)', [POSTER, JSON.stringify(fields({ maxKg: 5, leftKg: 6 }))]), '23514');
    await refused(app('select jastip.create_post($1, $2::jsonb)', [POSTER, JSON.stringify(fields({ whatsapp: '0871234567' }))]), '23514');
    await refused(app('select jastip.create_post($1, $2::jsonb)', [POSTER, JSON.stringify(fields({ details: 'x'.repeat(1001) }))]), '23514');
    await app('select jastip.delete_post($1, $2)', [POSTER, id]);
  });

  test('poster flow: draft, submit with both ticks, withdraw, revision, approve; never one\'s own', async () => {
    const id = await create(POSTER, { whatsapp: null, fee: null });
    // Incomplete: no fee, no contact.
    await refused(app('select jastip.submit($1, $2, $3, true, true, $4)', [POSTER, id, await rev(id), '1.11']), 'JA009');
    await app('select jastip.save_post($1, $2, $3, $4::jsonb)', [POSTER, id, await rev(id), JSON.stringify(fields({ whatsapp: null, email: 'poster@example.test' }))]);
    // Both ticks are needed.
    await refused(app('select jastip.submit($1, $2, $3, true, false, $4)', [POSTER, id, await rev(id), '1.11']), 'JA009');
    await refused(app('select jastip.submit($1, $2, $3, false, true, $4)', [POSTER, id, await rev(id), '1.11']), 'JA009');
    await refused(app('select jastip.submit($1, $2, $3, true, true, $4)', [POSTER, id, (await rev(id)) - 1, '1.11']), 'JA002');
    await refused(app('select jastip.submit($1, $2, $3, true, true, $4)', [OTHER, id, await rev(id), '1.11']), 'JA001');
    await submit(POSTER, id);
    let row = await post(id);
    assert.deepEqual([row.state, row.author_name, row.notice_version], ['submitted', 'Fake Poster', '1.11']);
    assert.ok(row.customs_ack_at && row.contact_consent_at);
    // Locked while waiting; not in the market yet.
    await refused(app('select jastip.save_post($1, $2, $3, $4::jsonb)', [POSTER, id, row.rev, JSON.stringify(fields())]), 'JA004');
    await refused(app('select jastip.market_post($1, $2)', [OTHER, id]), 'JA001');
    await refused(app('select jastip.delete_post($1, $2)', [POSTER, id]), 'JA004');
    await app('select jastip.withdraw($1, $2)', [POSTER, id]);
    row = await post(id);
    assert.deepEqual([row.state, row.author_name, row.customs_ack_at, row.contact_consent_at], ['draft', null, null, null]);
    await submit(POSTER, id);
    // Nobody reviews their own post.
    const own = await create(BOARD);
    await submit(BOARD, own);
    await refused(app('select jastip.decide($1, $2, $3, null)', [BOARD, own, 'approved']), 'JA010');
    // Revision needs a reason of 10 to 1000 characters; it asks for the ticks again.
    await refused(app('select jastip.decide($1, $2, $3, $4)', [BOARD, id, 'revision', 'pendek']), 'JA009');
    await refused(app('select jastip.decide($1, $2, $3, $4)', [BOARD, id, 'maybe', 'Alasan yang cukup panjang.']), 'JA009');
    await app('select jastip.decide($1, $2, $3, $4)', [BOARD, id, 'revision', 'Tolong jelaskan barang yang diterima.']);
    row = await post(id);
    assert.deepEqual([row.state, row.author_name, row.customs_ack_at], ['revision', null, null]);
    await refused(app('select jastip.decide($1, $2, $3, null)', [BOARD, id, 'approved']), 'JA004');
    await app('select jastip.save_post($1, $2, $3, $4::jsonb)', [POSTER, id, row.rev, JSON.stringify(fields({ whatsapp: null, email: 'poster@example.test', details: 'Hanya makanan kering.' }))]);
    await submit(POSTER, id);
    await approve(id);
    row = await post(id);
    assert.equal(row.state, 'approved');
    assert.ok(row.left_updated_at);
    const mine = await one('select jastip.my_post($1, $2)', [POSTER, id]);
    assert.deepEqual(mine.decisions.map((d) => d.decision), ['submitted', 'withdrawn', 'submitted', 'revision', 'submitted', 'approved']);
    assert.equal(mine.decisions[3].reason, 'Tolong jelaskan barang yang diterima.');
    // The poster never learns who decided.
    assert.ok(mine.decisions.every((d) => !('by' in d)));
    assert.equal(mine.email, 'poster@example.test');
    const board = await one('select jastip.review_post($1, $2)', [BOARD, id]);
    assert.deepEqual(board.decisions.map((d) => d.by), ['poster', 'poster', 'poster', 'Fake Board', 'poster', 'Fake Board']);
    assert.equal(board.changes.length, 0, 'edits before approval are not changes');
    await app('select jastip.close_post($1, $2)', [POSTER, id]);
    await app('select jastip.withdraw($1, $2)', [BOARD, own]);
    await app('select jastip.delete_post($1, $2)', [BOARD, own]);
  });

  test('a rejected post is final and its contact goes at once', async () => {
    const id = await create(OTHER);
    await submit(OTHER, id);
    await refused(app('select jastip.decide($1, $2, $3, null)', [BOARD, id, 'rejected']), 'JA009');
    await app('select jastip.decide($1, $2, $3, $4)', [BOARD, id, 'rejected', 'Barang yang ditawarkan dilarang.']);
    const row = await post(id);
    assert.deepEqual([row.state, row.author_name], ['rejected', null]);
    assert.equal(await contact(id), undefined);
    await refused(app('select jastip.save_post($1, $2, $3, $4::jsonb)', [OTHER, id, row.rev, JSON.stringify(fields())]), 'JA004');
    await refused(app('select jastip.submit($1, $2, $3, true, true, $4)', [OTHER, id, row.rev, '1.11']), 'JA004');
    const mine = await one('select jastip.my_posts($1)', [OTHER]);
    assert.equal(mine.find((p) => p.id === id).status, 'rejected');
    await app('select jastip.delete_post($1, $2)', [OTHER, id]);
  });

  test('the name is the account\'s name when sent; no name, no post', async () => {
    const id = await create(NONAME);
    await refused(submit(NONAME, id), 'JA011');
    await owner(`update public.users set name = $1 where id = $2`, ['  Nama\u0007 Baru  ', NONAME]);
    await submit(NONAME, id);
    assert.equal((await post(id)).author_name, 'Nama Baru');
    await app('select jastip.withdraw($1, $2)', [NONAME, id]);
    await app('select jastip.delete_post($1, $2)', [NONAME, id]);
  });

  test('limits: 5 drafts, 3 open posts', async () => {
    const drafts = [];
    for (let i = 0; i < 5; i += 1) drafts.push(await create(READER));
    await refused(create(READER), 'JA005');
    // Three open (waiting or live), then no more.
    await submit(READER, drafts[0]);
    await submit(READER, drafts[1]);
    await approve(drafts[1]);
    await submit(READER, drafts[2]);
    await refused(submit(READER, drafts[3]), 'JA006');
    // A closed post frees a place.
    await app('select jastip.close_post($1, $2)', [READER, drafts[1]]);
    await submit(READER, drafts[3]);
    for (const id of [drafts[0], drafts[2], drafts[3]]) await app('select jastip.withdraw($1, $2)', [READER, id]);
    for (const id of drafts) await app('select jastip.delete_post($1, $2)', [READER, id]);
  });

  test('the market shows cards without name or contact; the contact is counted, 20 a day', async () => {
    const id = await live(POSTER, { email: 'poster@example.test' });
    const market = await one('select jastip.market($1)', [OTHER]);
    const card = market.find((p) => p.id === id);
    assert.deepEqual(Object.keys(card).sort(), ['changedAt', 'fee', 'from', 'handover', 'id', 'leftKg', 'leftUpdatedAt', 'maxKg', 'own', 'receiveBy', 'status', 'to']);
    assert.deepEqual([card.from, card.to, card.receiveBy, card.handover, card.maxKg, card.own], [DUBLIN, JAKARTA, day(10), day(14), 10, false]);
    assert.deepEqual(card.fee, { amount: 12.5, currency: 'EUR', unit: 'kg' });
    assert.equal(JSON.stringify(market).includes('353871234567'), false);
    assert.equal(JSON.stringify(market).includes('Fake Poster'), false);
    const detail = await one('select jastip.market_post($1, $2)', [OTHER, id]);
    assert.equal(detail.authorName, 'Fake Poster');
    assert.equal(detail.details, 'Bisa bawa makanan kering.\nTidak menerima cairan.');
    assert.equal(JSON.stringify(detail).includes('353871234567'), false);
    assert.equal(JSON.stringify(detail).includes('poster@example.test'), false);
    // The poster's own reveal is not counted.
    assert.deepEqual(await one('select jastip.reveal($1, $2)', [POSTER, id]),
      { name: 'Fake Poster', whatsapp: '+353871234567', email: 'poster@example.test', left: null });
    for (let i = 1; i <= 20; i += 1) {
      const got = await one('select jastip.reveal($1, $2)', [OTHER, id]);
      assert.equal(got.left, 20 - i);
    }
    await refused(app('select jastip.reveal($1, $2)', [OTHER, id]), 'JA007');
    // Only the number per day is kept, never which post.
    assert.deepEqual(await owner('select account_id, n from jastip.contact_counts'), [{ account_id: OTHER, n: 20 }]);
    // Yesterday's count does not stop today.
    await owner(`update jastip.contact_counts set day = day - 1`);
    assert.equal((await one('select jastip.reveal($1, $2)', [OTHER, id])).left, 19);
    assert.deepEqual(await owner('select n from jastip.contact_counts'), [{ n: 1 }]);
    await app('select jastip.close_post($1, $2)', [POSTER, id]);
    await refused(app('select jastip.reveal($1, $2)', [OTHER, id]), 'JA001');
  });

  test('changes after approval are live at once and logged; the contact only as "changed"', async () => {
    const id = await live();
    let r = await rev(id);
    // Weight left is not a change.
    await refused(app('select jastip.set_left($1, $2, $3)', [POSTER, id, 10.5]), 'JA009');
    await refused(app('select jastip.set_left($1, $2, $3)', [POSTER, id, 2.25]), 'JA009');
    await refused(app('select jastip.set_left($1, $2, $3)', [OTHER, id, 2]), 'JA001');
    await app('select jastip.set_left($1, $2, $3)', [POSTER, id, 0]);
    let list = await one('select jastip.review_list($1)', [BOARD]);
    assert.equal(list.changed.some((p) => p.id === id), false);
    assert.equal((await post(id)).changed_at, null);
    r = await rev(id);
    // Live posts need every field and a contact.
    await refused(app('select jastip.save_post($1, $2, $3, $4::jsonb)', [POSTER, id, r, JSON.stringify(fields({ whatsapp: null }))]), 'JA009');
    await refused(app('select jastip.save_post($1, $2, $3, $4::jsonb)', [POSTER, id, r, JSON.stringify(fields({ fee: null }))]), 'JA009');
    await app('select jastip.save_post($1, $2, $3, $4::jsonb)', [POSTER, id, r, JSON.stringify(fields({
      to: { id: 1650357, name: 'Bandung', country: 'ID' },
      handover: day(20),
      fee: { amount: 150000, currency: 'IDR', unit: 'item' },
      leftKg: 4,
      whatsapp: '+6281234567890',
    }))]);
    const row = await post(id);
    assert.deepEqual([row.state, row.to_name, Number(row.fee_amount), Number(row.left_kg)], ['approved', 'Bandung', 150000, 4]);
    assert.ok(row.changed_at);
    const board = await one('select jastip.review_post($1, $2)', [BOARD, id]);
    const byField = Object.fromEntries(board.changes.map((c) => [c.field, c]));
    assert.deepEqual(Object.keys(byField).sort(), ['contact', 'fee', 'handover', 'to']);
    assert.deepEqual(byField.to.old, JAKARTA);
    assert.equal(byField.to.new.name, 'Bandung');
    assert.deepEqual([byField.handover.old, byField.handover.new], [day(14), day(20)]);
    assert.deepEqual(byField.fee.new, { amount: 150000, currency: 'IDR', unit: 'item' });
    assert.deepEqual([byField.contact.old, byField.contact.new], [null, null]);
    // The board sees which kinds of contact there are, never the contact.
    assert.deepEqual([board.hasWhatsapp, board.hasEmail], [true, false]);
    assert.equal(JSON.stringify(board).includes('6281234567890'), false);
    assert.equal(JSON.stringify(board).includes('353871234567'), false);
    list = await one('select jastip.review_list($1)', [BOARD]);
    assert.equal(list.changed.some((p) => p.id === id), true);
    await app('select jastip.seen_changes($1, $2)', [BOARD, id]);
    list = await one('select jastip.review_list($1)', [BOARD]);
    assert.equal(list.changed.some((p) => p.id === id), false);
    assert.ok((await one('select jastip.market($1)', [OTHER])).find((p) => p.id === id).changedAt);
    await app('select jastip.close_post($1, $2)', [POSTER, id]);
  });

  test('"Tutup jastip" is final: contact deleted, name hidden, out of the market', async () => {
    const id = await live();
    await refused(app('select jastip.close_post($1, $2)', [OTHER, id]), 'JA001');
    await app('select jastip.close_post($1, $2)', [POSTER, id]);
    const row = await post(id);
    assert.deepEqual([row.state, row.author_name], ['closed', null]);
    assert.ok(row.closed_at);
    assert.equal(await contact(id), undefined);
    assert.equal((await one('select jastip.market($1)', [OTHER])).some((p) => p.id === id), false);
    await refused(app('select jastip.close_post($1, $2)', [POSTER, id]), 'JA004');
    await refused(app('select jastip.save_post($1, $2, $3, $4::jsonb)', [POSTER, id, row.rev, JSON.stringify(fields())]), 'JA004');
    await refused(app('select jastip.set_left($1, $2, 1)', [POSTER, id]), 'JA004');
    assert.equal((await one('select jastip.my_posts($1)', [POSTER])).find((p) => p.id === id).status, 'closed');
    // The member may delete it from the history.
    await app('select jastip.delete_post($1, $2)', [POSTER, id]);
    assert.equal(await post(id), undefined);
  });

  test('"Turunkan" needs a reason, is final and deletes the contact', async () => {
    const id = await live();
    await refused(app('select jastip.remove_post($1, $2, $3)', [BOARD, id, 'singkat']), 'JA009');
    await refused(app('select jastip.remove_post($1, $2, $3)', [POSTER, id, 'Alasan yang cukup panjang.']), 'JA010');
    await app('select jastip.remove_post($1, $2, $3)', [BOARD, id, 'Laporan penipuan terbukti.']);
    const row = await post(id);
    assert.deepEqual([row.state, row.author_name], ['removed', null]);
    assert.equal(await contact(id), undefined);
    await refused(app('select jastip.remove_post($1, $2, $3)', [BOARD, id, 'Laporan penipuan terbukti.']), 'JA004');
    const mine = await one('select jastip.my_post($1, $2)', [POSTER, id]);
    assert.deepEqual([mine.status, mine.decisions.at(-1).reason], ['removed', 'Laporan penipuan terbukti.']);
    await app('select jastip.delete_post($1, $2)', [POSTER, id]);
  });

  test('reports: one per post, 5 a day, never one\'s own, the reporter never shown', async () => {
    const ids = [];
    for (let i = 0; i < 3; i += 1) ids.push(await live(POSTER), await live(OTHER));
    // POSTER has 3 live posts now; OTHER too.
    await refused(app('select jastip.report($1, $2, $3, null)', [POSTER, ids[0], 'scam']), 'JA010');
    await refused(app('select jastip.report($1, $2, $3, null)', [READER, ids[0], 'spam']), 'JA009');
    await refused(app('select jastip.report($1, $2, $3, $4)', [READER, ids[0], 'other', 'x'.repeat(501)]), '23514');
    await app('select jastip.report($1, $2, $3, $4)', [READER, ids[0], 'scam', 'Minta transfer di muka.']);
    await refused(app('select jastip.report($1, $2, $3, null)', [READER, ids[0], 'wrong']), 'JA012');
    assert.equal((await one('select jastip.market_post($1, $2)', [READER, ids[0]])).reported, true);
    for (const id of ids.slice(1, 5)) await app('select jastip.report($1, $2, $3, null)', [READER, id, 'wrong']);
    await refused(app('select jastip.report($1, $2, $3, null)', [READER, ids[5], 'prohibited']), 'JA008');
    const list = await one('select jastip.review_list($1)', [BOARD]);
    assert.equal(list.reported.find((p) => p.id === ids[0]).reports, 1);
    const board = await one('select jastip.review_post($1, $2)', [BOARD, ids[0]]);
    assert.deepEqual(board.reports.map((r) => [r.reason, r.note, r.handled]), [['scam', 'Minta transfer di muka.', false]]);
    assert.equal(JSON.stringify(board).includes(READER), false);
    assert.equal(JSON.stringify(board).includes('Fake Reader'), false);
    assert.equal(await one('select jastip.handle_reports($1, $2)', [BOARD, ids[0]]), 1);
    assert.equal((await one('select jastip.review_list($1)', [BOARD])).reported.some((p) => p.id === ids[0]), false);
    for (const [i, id] of ids.entries()) await app('select jastip.close_post($1, $2)', [i % 2 ? OTHER : POSTER, id]);
    await owner('delete from jastip.reports');
  });

  test('"Tinjauan": waiting posts by nearest receive_by first, with the days left', async () => {
    const later = await create(POSTER, { receiveBy: day(30), handover: day(31) });
    const soon = await create(OTHER, { receiveBy: day(2), handover: day(3) });
    await submit(POSTER, later);
    await submit(OTHER, soon);
    const { waiting } = await one('select jastip.review_list($1)', [BOARD]);
    assert.deepEqual(waiting.map((p) => [p.id, p.daysLeft]), [[soon, 2], [later, 30]]);
    assert.equal(JSON.stringify(waiting).includes('Fake'), false);
    for (const [who, id] of [[POSTER, later], [OTHER, soon]]) {
      await app('select jastip.withdraw($1, $2)', [who, id]);
      await app('select jastip.delete_post($1, $2)', [who, id]);
    }
  });

  test('an account that lost its role, was suspended or deleted leaves the market at once', async () => {
    const id = await live(OTHER);
    const waiting = await create(OTHER, { receiveBy: day(3), handover: day(5) });
    await submit(OTHER, waiting);
    const inMarket = async () => (await one('select jastip.market($1)', [READER])).some((p) => p.id === id);
    const isWaiting = async () => (await one('select jastip.review_list($1)', [BOARD])).waiting.some((p) => p.id === waiting);
    assert.equal(await inMarket(), true);
    assert.equal(await isWaiting(), true);
    // Lost the role (as Logto's own server role does it).
    await q('fake_logto_server', 'delete from public.users_roles where user_id = $1', [OTHER]);
    assert.equal(await inMarket(), false);
    assert.equal(await isWaiting(), false);
    await refused(app('select jastip.reveal($1, $2)', [READER, id]), 'JA001');
    await refused(app('select jastip.decide($1, $2, $3, null)', [BOARD, waiting, 'approved']), 'JA004');
    assert.equal((await one('select jastip.review_post($1, $2)', [BOARD, id])).posterActive, false);
    // A role whose app:jastip is on another resource does not count.
    await owner(`insert into public.users_roles (id, user_id, role_id) values ('ur-x', $1, 'role-other')`, [OTHER]);
    assert.equal(await inMarket(), false);
    await owner(`insert into public.users_roles (id, user_id, role_id) values ('ur-back', $1, 'role-member')`, [OTHER]);
    assert.equal(await inMarket(), true);
    // Suspended.
    await q('fake_logto_server', 'update public.users set is_suspended = true where id = $1', [OTHER]);
    assert.equal(await inMarket(), false);
    await q('fake_logto_server', 'update public.users set is_suspended = false where id = $1', [OTHER]);
    assert.equal(await inMarket(), true);
    // A report and a contact count by the account go with it too.
    const theirs = await live(POSTER);
    await app('select jastip.reveal($1, $2)', [OTHER, theirs]);
    await app('select jastip.report($1, $2, $3, null)', [OTHER, theirs, 'other']);
    await q('fake_logto_server', 'delete from public.users where id = $1', [OTHER]);
    assert.equal(await inMarket(), false);
    assert.deepEqual(await owner('select count(*)::int as n from jastip.posts where author_id = $1', [OTHER]), [{ n: 0 }]);
    assert.deepEqual(await owner('select count(*)::int as n from jastip.reports where reporter_id = $1', [OTHER]), [{ n: 0 }]);
    assert.deepEqual(await owner('select count(*)::int as n from jastip.contact_counts where account_id = $1', [OTHER]), [{ n: 0 }]);
    await app('select jastip.close_post($1, $2)', [POSTER, theirs]);
    await owner(`insert into public.users (id, name) values ($1, 'Fake Other')`, [OTHER]);
    await owner(`insert into public.users_roles (id, user_id, role_id) values ('ur-again', $1, 'role-member')`, [OTHER]);
  });

  test('after receive_by: out of the market, "done" or "expired"; unsent drafts hidden at once', async () => {
    const wasLive = await live(POSTER);
    const neverDecided = await create(POSTER);
    await submit(POSTER, neverDecided);
    const draft = await create(POSTER);
    await owner(`update jastip.posts set receive_by = $1, handover = $2 where id = any($3)`, [day(-1), day(5), [wasLive, neverDecided, draft]]);
    assert.equal((await one('select jastip.market($1)', [OTHER])).some((p) => p.id === wasLive), false);
    const mine = await one('select jastip.my_posts($1)', [POSTER]);
    assert.equal(mine.find((p) => p.id === wasLive).status, 'done');
    assert.equal(mine.find((p) => p.id === neverDecided).status, 'expired');
    assert.equal(mine.some((p) => p.id === draft), false);
    await refused(app('select jastip.my_post($1, $2)', [POSTER, draft]), 'JA001');
    await refused(app('select jastip.save_post($1, $2, $3, $4::jsonb)', [POSTER, wasLive, await rev(wasLive), JSON.stringify(fields())]), 'JA004');
    await refused(app('select jastip.withdraw($1, $2)', [POSTER, neverDecided]), 'JA004');
    assert.equal((await one('select jastip.review_list($1)', [BOARD])).waiting.some((p) => p.id === neverDecided), false);
    // Past ones may be deleted from the history.
    await app('select jastip.delete_post($1, $2)', [POSTER, neverDecided]);
    await app('select jastip.delete_post($1, $2)', [POSTER, wasLive]);
    await owner('delete from jastip.posts where id = $1', [draft]);
  });

  test('the daily clean-up keeps what the notice promises', async () => {
    const draft = await create(POSTER);
    const recent = await live(POSTER);
    const month = await live(POSTER);
    const half = await live(POSTER);
    await app('select jastip.report($1, $2, $3, null)', [READER, half, 'other']);
    await app('select jastip.save_post($1, $2, $3, $4::jsonb)', [POSTER, half, await rev(half), JSON.stringify(fields({ maxKg: 20, leftKg: 20 }))]);
    await app('select jastip.reveal($1, $2)', [READER, recent]);
    await owner(`update jastip.contact_counts set day = day - 1`);
    await owner(`update jastip.posts set receive_by = $1, handover = $2 where id = $3`, [day(-1), day(-1), draft]);
    await owner(`update jastip.posts set receive_by = $1, handover = $2 where id = $3`, [day(-31), day(-31), month]);
    await owner(`update jastip.posts set receive_by = $1, handover = $2 where id = $3`, [day(-200), day(-200), half]);
    const n = (await owner('select jastip.purge_expired() as n'))[0].n;
    assert.ok(n >= 8, `deleted ${n}`);
    assert.equal(await post(draft), undefined);
    assert.deepEqual(await owner('select * from jastip.contact_counts'), []);
    // Recent: untouched.
    assert.ok(await contact(recent));
    assert.equal((await post(recent)).author_name, 'Fake Poster');
    // Handover + 30 days: contact and name gone, the rest kept.
    assert.equal(await contact(month), undefined);
    let row = await post(month);
    assert.deepEqual([row.author_name, row.trimmed_at, Number(row.fee_amount)], [null, null, 12.5]);
    // Handover + 6 months: details, fee and logs gone; the short history stays.
    row = await post(half);
    assert.deepEqual([row.author_name, row.details, row.fee_amount, row.fee_currency, row.fee_unit], [null, null, null, null, null]);
    assert.ok(row.trimmed_at);
    assert.deepEqual([row.from_name, row.to_name, Number(row.max_kg), row.state], ['Dublin', 'Jakarta', 20, 'approved']);
    for (const table of ['changes', 'decisions', 'reports']) {
      assert.deepEqual(await owner(`select count(*)::int as n from jastip.${table} where post_id = $1`, [half]), [{ n: 0 }]);
    }
    const mine = await one('select jastip.my_posts($1)', [POSTER]);
    assert.deepEqual(mine.filter((p) => p.id === half).map((p) => [p.status, p.trimmed, p.fee]), [['done', true, null]]);
    // Running again deletes nothing new.
    assert.equal((await owner('select jastip.purge_expired() as n'))[0].n, 0);
    await app('select jastip.close_post($1, $2)', [POSTER, recent]);
  });
});
