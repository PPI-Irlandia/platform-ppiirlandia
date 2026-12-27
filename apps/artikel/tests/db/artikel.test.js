// Database tests of apps/sso/sql/artikel.sql on a real PostgreSQL (17.12 in
// CI, .github/workflows/artikel-ci.yml), with a stand-in for Logto's users
// table (fake-logto.sql), the real ppi-members.sql and made-up people only.
// Each run makes a new database and drops it at the end.
//
//   ARTIKEL_TEST_DB=postgresql://postgres@localhost:5432/postgres npm run test:db
//
// The server must trust local connections (CI: POSTGRES_HOST_AUTH_METHOD
// trust), because the tests sign in as postgres, logto and ppi_artikel. psql
// runs the SQL files as in the admin's steps. Skipped without ARTIKEL_TEST_DB.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

const ADMIN_URL = process.env.ARTIKEL_TEST_DB ?? '';
const sqlDir = fileURLToPath(new URL('../../../sso/sql/', import.meta.url));
const here = fileURLToPath(new URL('./', import.meta.url));
const dbName = `artikel_test_${randomBytes(4).toString('hex')}`;

const WRITER = 'fake-writer-1';
const OTHER = 'fake-writer-2';
const BOARD = 'fake-board-1';
const BOARD2 = 'fake-board-2';
const NO_LEVEL = 'fake-writer-3';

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
const app = (sql, values) => q('ppi_artikel', sql, values);
const owner = (sql, values) => q('logto', sql, values);

async function refused(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, error.message);
    return true;
  });
}

const hex = () => randomBytes(16).toString('hex');
const doc = (...ids) => ({
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Isi artikel contoh.' }] },
    ...ids.map((id) => ({ type: 'figure', attrs: { id, alt: 'Foto contoh', caption: null } })),
  ],
});

async function newArticle(account = WRITER, { images = 1, cover = true } = {}) {
  const [{ id }] = await app('select artikel.create_article($1, $2) as id', [account, 'id']);
  const ids = [];
  for (let i = 0; i < images; i += 1) {
    const image = hex();
    await app('select artikel.add_image($1, $2, $3, $4, $5, $6, $7)', [account, id, image, 'image/jpeg', 1000, 800, 600]);
    ids.push(image);
  }
  const [{ rev }] = await app('select artikel.save_article($1, $2, 1, $3, $4, $5, $6, $7, $8::jsonb) as rev',
    [account, id, 'Judul artikel contoh', 'Ringkasan artikel contoh yang cukup panjang.', 'opini', 'id',
      cover && ids.length ? ids[0] : null, JSON.stringify(doc(...ids))]);
  return { id: Number(id), rev, images: ids };
}

async function submit(account, id, rev, byline = 'anon', consent = false) {
  return Number((await app('select artikel.submit($1, $2, $3, $4, $5, true, true, true) as v',
    [account, id, rev, byline, consent]))[0].v);
}

const article = async (id) => (await owner('select * from artikel.articles where id = $1', [id]))[0];

describe('artikel.sql', { skip: ADMIN_URL === '' ? 'ARTIKEL_TEST_DB is not set' : false }, () => {
  before(async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`create database ${dbName}`);
    await admin.end();
    psql('postgres', `${here}fake-logto.sql`);
    psql('logto', `${sqlDir}ppi-members.sql`);
    const out = psql('logto', `${sqlDir}artikel.sql`);
    assert.match(out, /Done: the artikel tables are ready/);
    // Safe to run again.
    assert.match(psql('logto', `${sqlDir}artikel.sql`), /Done: the artikel tables are ready/);
    await owner(`insert into public.users (id, name, primary_email) values
      ($1, 'Fake Writer', 'writer@example.test'), ($2, 'Fake Other', 'other@example.test'),
      ($3, 'Fake Board', 'board@example.test'), ($4, 'Fake Board Two', 'board2@example.test'),
      ($5, 'Fake NoLevel', 'nolevel@example.test')`, [WRITER, OTHER, BOARD, BOARD2, NO_LEVEL]);
    await owner(`insert into ppi.members (user_id, source, university, study_level) values
      ($1, 'imported', 'Trinity College Dublin', 'master'), ($2, 'imported', 'University College Dublin', 'phd'),
      ($3, 'imported', 'Dublin City University', 'other')`, [WRITER, OTHER, NO_LEVEL]);
  });

  after(async () => {
    for (const client of Object.values(clients)) await client.end();
    if (ADMIN_URL === '') return;
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`drop database if exists ${dbName} with (force)`);
    await admin.end();
  });

  test('the role is small: no Logto, member, trash or feed access and no direct writes', async () => {
    const [role] = await owner(`select rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolbypassrls, rolreplication, rolconnlimit
      from pg_roles where rolname = 'ppi_artikel'`);
    assert.deepEqual(role, { rolsuper: false, rolinherit: false, rolcreaterole: false, rolcreatedb: false, rolbypassrls: false, rolreplication: false, rolconnlimit: 3 });
    for (const sql of ['select * from public.users', 'select * from ppi.members', 'select * from artikel.image_trash', 'select * from artikel.feed']) {
      await refused(app(sql), '42501');
    }
    await refused(app("insert into artikel.articles (author_id) values ('fake-writer-1')"), '42501');
    await refused(app('update artikel.articles set state = $1', ['approved']), '42501');
    await refused(app('delete from artikel.decisions'), '42501');
    await refused(app('select artikel.purge_expired()'), '42501');
    await refused(app('select artikel.copy_version(1, 1)'), '42501');
  });

  test('whoami gives only the caller\'s own name, university and level', async () => {
    assert.deepEqual(await app('select * from artikel.whoami($1)', [WRITER]),
      [{ name: 'Fake Writer', university: 'Trinity College Dublin', level: 'S2' }]);
    assert.deepEqual(await app('select * from artikel.whoami($1)', [NO_LEVEL]),
      [{ name: 'Fake NoLevel', university: 'Dublin City University', level: null }]);
    assert.deepEqual(await app('select * from artikel.whoami($1)', [BOARD]), [{ name: 'Fake Board', university: null, level: null }]);
    await refused(app('select * from artikel.whoami($1)', ['nobody']), 'AR003');
  });

  test('writer flow: draft, submit, locked, withdraw, revision, approve; never one\'s own', async () => {
    const a = await newArticle();
    await refused(app('select artikel.save_article($1, $2, 1, $3, $4, null, $5, null, $6::jsonb)',
      [WRITER, a.id, 'x', '', 'id', JSON.stringify(doc())]), 'AR002');
    await refused(app('select artikel.save_article($1, $2, $3, $4, $5, null, $6, null, $7::jsonb)',
      [OTHER, a.id, a.rev, 'x', '', 'id', JSON.stringify(doc())]), 'AR001');
    // The ticks are all needed.
    await refused(app('select artikel.submit($1, $2, $3, $4, false, true, false, true)', [WRITER, a.id, a.rev, 'anon']), 'AR006');
    // A name needs consent.
    await refused(app('select artikel.submit($1, $2, $3, $4, false, true, true, true)', [WRITER, a.id, a.rev, 'name']), 'AR006');
    const v1 = await submit(WRITER, a.id, a.rev, 'full', true);
    let row = await article(a.id);
    assert.equal(row.state, 'submitted');
    assert.deepEqual([row.byline_mode, row.byline_name, row.byline_university, row.byline_level], ['full', 'Fake Writer', 'Trinity College Dublin', 'S2']);
    // Locked while waiting.
    await refused(app('select artikel.save_article($1, $2, $3, $4, $5, null, $6, null, $7::jsonb)',
      [WRITER, a.id, row.rev, 'Judul baru', '', 'id', JSON.stringify(doc())]), 'AR004');
    await refused(app('select artikel.add_image($1, $2, $3, $4, 1, 1, 1)', [WRITER, a.id, hex(), 'image/png']), 'AR004');
    await app('select artikel.withdraw($1, $2)', [WRITER, a.id]);
    assert.equal((await article(a.id)).state, 'draft');
    row = await article(a.id);
    const v2 = await submit(WRITER, a.id, row.rev, 'full', true);
    assert.notEqual(v1, v2);
    // Nobody reviews their own article (board member writes too).
    const own = await newArticle(BOARD, { images: 0 });
    const ownV = await submit(BOARD, own.id, own.rev);
    await refused(app('select artikel.decide($1, $2, $3, $4, null)', [BOARD, own.id, ownV, 'approved']), 'AR007');
    // A stale version or a missing reason is refused.
    await refused(app('select artikel.decide($1, $2, $3, $4, null)', [BOARD, a.id, v1, 'approved']), 'AR004');
    await refused(app('select artikel.decide($1, $2, $3, $4, $5)', [BOARD, a.id, v2, 'revision', 'short']), 'AR006');
    await app('select artikel.decide($1, $2, $3, $4, $5)', [BOARD, a.id, v2, 'revision', 'Tolong tambahkan sumber.']);
    row = await article(a.id);
    assert.equal(row.state, 'revision');
    await app('select artikel.save_article($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)',
      [WRITER, a.id, row.rev, 'Judul artikel contoh', 'Ringkasan artikel contoh yang cukup panjang.', 'opini', 'id', a.images[0], JSON.stringify(doc(...a.images))]);
    row = await article(a.id);
    const v3 = await submit(WRITER, a.id, row.rev, 'full', true);
    await app('select artikel.decide($1, $2, $3, $4, null)', [BOARD, a.id, v3, 'approved']);
    assert.equal((await article(a.id)).state, 'approved');
    const log = await owner('select decision, decided_by, reason is not null as reason from artikel.decisions where article_id = $1 order by id', [a.id]);
    assert.deepEqual(log.map((d) => d.decision), ['submitted', 'withdrawn', 'submitted', 'revision', 'submitted', 'approved']);
    assert.deepEqual(log.filter((d) => d.decision === 'revision').map((d) => [d.decided_by, d.reason]), [[BOARD, true]]);
    // Publish, then switch to anonymous: at once, also when live, without a review.
    await app('select artikel.publish($1, $2)', [BOARD, a.id]);
    let [feed] = await owner('select * from artikel.feed where id = $1', [row.public_id]);
    assert.deepEqual([feed.byline_name, feed.byline_university, feed.byline_level, feed.anonymous], ['Fake Writer', 'Trinity College Dublin', 'S2', false]);
    await app('select artikel.set_byline($1, $2, $3, false)', [WRITER, a.id, 'anon']);
    row = await article(a.id);
    assert.equal(row.state, 'approved');
    assert.deepEqual([row.byline_mode, row.byline_name, row.byline_university, row.byline_level, row.byline_consent_at], ['anon', null, null, null, null]);
    [feed] = await owner('select * from artikel.feed where id = $1', [row.public_id]);
    assert.deepEqual([feed.byline_name, feed.byline_university, feed.byline_level, feed.anonymous], ['Anggota PPI Irlandia', null, null, true]);
    // Back to a name, at once (needs consent again).
    await refused(app('select artikel.set_byline($1, $2, $3, false)', [WRITER, a.id, 'name']), 'AR006');
    await app('select artikel.set_byline($1, $2, $3, true)', [WRITER, a.id, 'name']);
    [feed] = await owner('select * from artikel.feed where id = $1', [row.public_id]);
    assert.deepEqual([feed.byline_name, feed.byline_university, feed.byline_level], ['Fake Writer', null, null]);
  });

  test('the feed never holds an anonymous writer\'s name, account, university or level; photo names are random', async () => {
    const a = await newArticle(OTHER, { images: 2 });
    const v = await submit(OTHER, a.id, a.rev, 'anon');
    await app('select artikel.decide($1, $2, $3, $4, null)', [BOARD, a.id, v, 'approved']);
    await app('select artikel.publish($1, $2)', [BOARD2, a.id]);
    const columns = (await owner(`select attname from pg_attribute where attrelid = 'artikel.feed'::regclass and attnum > 0 order by attnum`)).map((r) => r.attname);
    assert.deepEqual(columns, ['id', 'language', 'category', 'title', 'summary', 'content', 'cover_image', 'image_ids',
      'published_at', 'updated_at', 'byline_name', 'byline_university', 'byline_level', 'anonymous']);
    const rows = await owner('select * from artikel.feed');
    assert.ok(rows.length >= 1);
    for (const row of rows) {
      const text = JSON.stringify(row);
      for (const secret of [OTHER, 'Fake Other', 'University College Dublin', 'S3', 'other@example.test']) {
        assert.ok(!text.includes(secret), 'the feed leaks the anonymous writer');
      }
      assert.ok(!/^\d+$/.test(String(row.id)), 'the feed shows the internal ID');
      for (const image of row.image_ids) assert.match(image, /^[0-9a-f]{32}$/);
      if (row.cover_image) assert.match(row.cover_image, /^[0-9a-f]{32}$/);
    }
    // The table itself refuses an anonymous byline that keeps a name.
    await refused(owner("update artikel.articles set byline_name = 'Fake Other' where id = $1", [a.id]), '23514');
    await refused(owner("update artikel.articles set byline_university = 'X' where id = $1", [a.id]), '23514');
    // Photo IDs are 32 hex digits only, never a file name.
    await refused(app('select artikel.add_image($1, $2, $3, $4, 1, 1, 1)', [OTHER, (await newArticle(OTHER, { images: 0 })).id, 'IMG_0001.jpg', 'image/jpeg']), '23514');
  });

  test('name option 2 needs university and level', async () => {
    const a = await newArticle(NO_LEVEL, { images: 0 });
    await refused(app('select artikel.submit($1, $2, $3, $4, true, true, true, true)', [NO_LEVEL, a.id, a.rev, 'full']), 'AR008');
    await submit(NO_LEVEL, a.id, a.rev, 'name', true);
    assert.equal((await article(a.id)).byline_name, 'Fake NoLevel');
  });

  test('typo fix: both versions kept, photos and structure stay, never by the writer', async () => {
    const a = await newArticle(OTHER, { images: 1 });
    const v = await submit(OTHER, a.id, a.rev, 'anon');
    const fixed = doc(...a.images);
    fixed.content[0].content[0].text = 'Isi artikel contoh, diperbaiki.';
    await refused(app('select artikel.fix($1, $2, $3, $4, $5, $6::jsonb)',
      [OTHER, a.id, v, 'Judul artikel contoh', 'Ringkasan artikel contoh yang cukup panjang.', JSON.stringify(fixed)]), 'AR007');
    await refused(app('select artikel.fix($1, $2, $3, $4, $5, $6::jsonb)',
      [BOARD, a.id, v, 'Judul artikel contoh', 'Ringkasan artikel contoh yang cukup panjang.', JSON.stringify(doc())]), 'AR006');
    const [{ fix }] = await app('select artikel.fix($1, $2, $3, $4, $5, $6::jsonb) as fix',
      [BOARD, a.id, v, 'Judul artikel contoh', 'Ringkasan artikel contoh yang cukup panjang.', JSON.stringify(fixed)]);
    const versions = await owner('select id, kind, parent_id, created_by from artikel.versions where article_id = $1 order by n', [a.id]);
    assert.deepEqual(versions.map((x) => [x.kind, x.parent_id && Number(x.parent_id), x.created_by]),
      [['submission', null, OTHER], ['typo_fix', Number(v), BOARD]]);
    const row = await article(a.id);
    assert.equal(Number(row.review_version_id), Number(fix));
    assert.equal(row.content.content[0].content[0].text, 'Isi artikel contoh, diperbaiki.');
    await app('select artikel.decide($1, $2, $3, $4, null)', [BOARD2, a.id, fix, 'approved']);
  });

  test('limits: 10 drafts, 3 waiting, 10 photos in use, 20 photos stored', async () => {
    const person = 'fake-limits';
    await owner("insert into public.users (id, name) values ($1, 'Fake Limits')", [person]);
    const ids = [];
    for (let i = 0; i < 10; i += 1) ids.push((await app('select artikel.create_article($1, $2) as id', [person, 'en']))[0].id);
    await refused(app('select artikel.create_article($1, $2)', [person, 'en']), 'AR005');
    await app('select artikel.delete_article($1, $2)', [person, ids.pop()]);
    for (const id of ids) await app('select artikel.delete_article($1, $2)', [person, id]);
    for (let i = 0; i < 3; i += 1) {
      const a = await newArticle(person, { images: 0 });
      await submit(person, a.id, a.rev);
    }
    const a = await newArticle(person, { images: 0 });
    await refused(app('select artikel.submit($1, $2, $3, $4, false, true, true, true)', [person, a.id, a.rev, 'anon']), 'AR005');
    const many = [];
    for (let i = 0; i < 11; i += 1) {
      const image = hex();
      await app('select artikel.add_image($1, $2, $3, $4, 10, 10, 10)', [person, a.id, image, 'image/webp']);
      many.push(image);
    }
    await refused(app('select artikel.save_article($1, $2, $3, $4, $5, null, $6, null, $7::jsonb)',
      [person, a.id, a.rev, 'Judul', '', 'en', JSON.stringify(doc(...many))]), 'AR005');
    // A photo of another article is refused.
    await refused(app('select artikel.save_article($1, $2, $3, $4, $5, null, $6, null, $7::jsonb)',
      [person, a.id, a.rev, 'Judul', '', 'en', JSON.stringify(doc(hex()))]), 'AR006');
    for (let i = 0; i < 9; i += 1) await app('select artikel.add_image($1, $2, $3, $4, 10, 10, 10)', [person, a.id, hex(), 'image/webp']);
    await refused(app('select artikel.add_image($1, $2, $3, $4, 10, 10, 10)', [person, a.id, hex(), 'image/webp']), 'AR005');
  });

  test('editing a live article: the live version stays until the edit is approved', async () => {
    const a = await newArticle(WRITER, { images: 1 });
    const v1 = await submit(WRITER, a.id, a.rev, 'anon');
    await app('select artikel.decide($1, $2, $3, $4, null)', [BOARD, a.id, v1, 'approved']);
    await app('select artikel.publish($1, $2)', [BOARD, a.id]);
    await app('select artikel.reopen($1, $2)', [WRITER, a.id]);
    let row = await article(a.id);
    assert.equal(row.state, 'draft');
    assert.equal(Number(row.live_version_id), v1);
    await app('select artikel.save_article($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)',
      [WRITER, a.id, row.rev, 'Judul yang sudah diubah', row.summary, 'opini', 'id', null, JSON.stringify(doc())]);
    row = await article(a.id);
    const v2 = await submit(WRITER, a.id, row.rev, 'anon');
    let [feed] = await owner('select title from artikel.feed where id = $1', [row.public_id]);
    assert.equal(feed.title, 'Judul artikel contoh');
    // A rejected edit: the live version stays; reopen starts from it.
    await app('select artikel.decide($1, $2, $3, $4, $5)', [BOARD, a.id, v2, 'rejected', 'Perubahan ini tidak sesuai.']);
    await app('select artikel.reopen($1, $2)', [WRITER, a.id]);
    row = await article(a.id);
    assert.equal(row.title, 'Judul artikel contoh');
    const v3 = await submit(WRITER, a.id, row.rev, 'anon');
    await app('select artikel.decide($1, $2, $3, $4, null)', [BOARD, a.id, v3, 'approved']);
    row = await article(a.id);
    assert.equal(Number(row.live_version_id), v3);
    // The writer takes it down: a new review is needed to go live again.
    await app('select artikel.unpublish($1, $2)', [WRITER, a.id]);
    row = await article(a.id);
    assert.deepEqual([row.state, row.live_version_id], ['draft', null]);
    assert.equal((await owner('select count(*)::int as n from artikel.feed where id = $1', [row.public_id]))[0].n, 0);
    // The board's takedown needs a reason.
    const b = await newArticle(WRITER, { images: 0 });
    const bv = await submit(WRITER, b.id, b.rev, 'anon');
    await app('select artikel.decide($1, $2, $3, $4, null)', [BOARD, b.id, bv, 'approved']);
    await app('select artikel.publish($1, $2)', [BOARD, b.id]);
    await refused(app('select artikel.takedown($1, $2, $3)', [BOARD, b.id, '']), 'AR006');
    await app('select artikel.takedown($1, $2, $3)', [BOARD2, b.id, 'Melanggar aturan komunitas.']);
    assert.equal((await article(b.id)).state, 'revision');
  });

  test('a deleted account: unpublished articles and photos go, a live one stays as "Anggota PPI Irlandia"', async () => {
    const person = 'fake-leaving';
    await owner("insert into public.users (id, name) values ($1, 'Fake Leaving')", [person]);
    await owner("insert into ppi.members (user_id, source, university, study_level) values ($1, 'imported', 'Maynooth University', 'bachelor')", [person]);
    const draft = await newArticle(person, { images: 2 });
    const waiting = await newArticle(person, { images: 1 });
    await submit(person, waiting.id, waiting.rev, 'full', true);
    const approved = await newArticle(person, { images: 1 });
    const av = await submit(person, approved.id, approved.rev, 'full', true);
    await app('select artikel.decide($1, $2, $3, $4, null)', [BOARD, approved.id, av, 'approved']);
    const live = await newArticle(person, { images: 2 });
    const lv = await submit(person, live.id, live.rev, 'full', true);
    await app('select artikel.decide($1, $2, $3, $4, null)', [BOARD, live.id, lv, 'approved']);
    await app('select artikel.publish($1, $2)', [BOARD, live.id]);
    // An edit in progress of the live article, with a new photo.
    await app('select artikel.reopen($1, $2)', [person, live.id]);
    const extra = hex();
    await app('select artikel.add_image($1, $2, $3, $4, 10, 10, 10)', [person, live.id, extra, 'image/png']);
    let row = await article(live.id);
    await app('select artikel.save_article($1, $2, $3, $4, $5, $6, $7, null, $8::jsonb)',
      [person, live.id, row.rev, 'Edit yang belum selesai', row.summary, 'opini', 'id', JSON.stringify(doc(extra))]);
    await owner('select count(*) from artikel.image_trash');
    const trashBefore = Number((await owner('select count(*) from artikel.image_trash'))[0].count);

    // As Logto's server does it: not as the owner (the triggers need owner rights).
    await q('fake_logto_server', 'delete from public.users where id = $1', [person]);

    for (const gone of [draft, waiting, approved]) assert.equal(await article(gone.id), undefined);
    row = await article(live.id);
    assert.deepEqual([row.author_id, row.byline_mode, row.byline_name, row.byline_university, row.byline_level, row.state],
      [null, 'anon', null, null, null, 'approved']);
    assert.equal(row.title, 'Judul artikel contoh');
    assert.deepEqual((await owner('select id from artikel.versions where article_id = $1', [live.id])).map((r) => Number(r.id)), [lv]);
    assert.deepEqual((await owner('select id from artikel.images where article_id = $1 order by id', [live.id])).map((r) => r.id), [...live.images].sort());
    const trash = (await owner('select id from artikel.image_trash')).map((r) => r.id);
    assert.equal(trash.length - trashBefore, 5);
    for (const image of [...draft.images, ...waiting.images, ...approved.images, extra]) assert.ok(trash.includes(image));
    const [feed] = await owner('select * from artikel.feed where id = $1', [row.public_id]);
    assert.deepEqual([feed.byline_name, feed.byline_university, feed.byline_level, feed.anonymous], ['Anggota PPI Irlandia', null, null, true]);
    assert.ok(!JSON.stringify(feed).includes('Maynooth'));
    // The writer's name is gone from every table of the schema.
    const dump = JSON.stringify(await owner(`select (select json_agg(a) from artikel.articles a) a, (select json_agg(v) from artikel.versions v) v,
      (select json_agg(d) from artikel.decisions d) d`));
    assert.ok(!dump.includes(person) && !dump.includes('Fake Leaving'));
    // The board takes it down: deleted, nobody can edit it again.
    await app('select artikel.takedown($1, $2, $3)', [BOARD, live.id, 'Penulis sudah tidak ada.']);
    assert.equal(await article(live.id), undefined);
  });

  test('the photo trash is emptied only through its functions', async () => {
    const names = (await app('select * from artikel.trash_take(500) as id')).map((r) => r.id);
    assert.ok(names.length >= 5);
    assert.equal((await app('select artikel.trash_done($1::text[]) as n', [names]))[0].n, names.length);
    assert.equal((await owner('select count(*)::int as n from artikel.image_trash'))[0].n, 0);
  });

  test('the daily clean-up keeps what the notice promises', async () => {
    const old = await newArticle(OTHER, { images: 1 });
    const fresh = await newArticle(OTHER, { images: 0 });
    const rejected = await newArticle(OTHER, { images: 0 });
    const rv = await submit(OTHER, rejected.id, rejected.rev);
    await app('select artikel.decide($1, $2, $3, $4, $5)', [BOARD, rejected.id, rv, 'rejected', 'Tidak sesuai tema PPI.']);
    const waiting = await newArticle(WRITER, { images: 0 });
    await submit(WRITER, waiting.id, waiting.rev);
    // An unused photo of the fresh draft, 8 days old.
    const unused = hex();
    await app('select artikel.add_image($1, $2, $3, $4, 10, 10, 10)', [OTHER, fresh.id, unused, 'image/png']);
    await owner(`update artikel.articles set updated_at = now() - interval '12 months 1 day' where id = $1`, [old.id]);
    await owner(`update artikel.articles set updated_at = now() - interval '11 months', decided_at = now() - interval '91 days' where id = $1`, [rejected.id]);
    await owner(`update artikel.articles set updated_at = now() - interval '2 years' where id = $1`, [waiting.id]);
    await owner(`update artikel.images set unused_since = now() - interval '8 days' where id = $1`, [unused]);
    const purged = (await owner('select artikel.purge_expired() as n'))[0].n;
    assert.ok(purged >= 3);
    assert.equal(await article(old.id), undefined);
    assert.equal(await article(rejected.id), undefined);
    assert.notEqual(await article(fresh.id), undefined);
    // Waiting for review: kept until a decision.
    assert.notEqual(await article(waiting.id), undefined);
    assert.equal((await owner('select count(*)::int as n from artikel.images where id = $1', [unused]))[0].n, 0);
    assert.ok((await owner('select id from artikel.image_trash')).some((r) => r.id === unused));
    for (const image of old.images) assert.ok((await owner('select id from artikel.image_trash')).some((r) => r.id === image));
    // Versions: 90 days after they were replaced, but both halves of a typo fix stay.
    await owner(`update artikel.versions set replaced_at = now() - interval '91 days' where replaced_at is not null`);
    const before = Number((await owner('select count(*) from artikel.versions'))[0].count);
    await owner('select artikel.purge_expired()');
    const left = await owner(`select v.kind, exists (select 1 from artikel.versions c where c.parent_id = v.id) as parent
      from artikel.versions v where v.replaced_at is not null`);
    assert.ok(left.every((v) => v.kind === 'typo_fix' || v.parent));
    assert.ok(Number((await owner('select count(*) from artikel.versions'))[0].count) < before);
  });
});
