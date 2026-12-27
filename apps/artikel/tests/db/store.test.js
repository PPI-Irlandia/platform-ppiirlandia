// The server's own SQL (server/store.js) and rules (server/articles.js)
// against the real artikel.sql on PostgreSQL, as the role ppi_artikel, with
// stand-ins for the bucket and the Discord alert and made-up people only.
// Same set-up as artikel.test.js: a new database per run, dropped at the end.
//
//   ARTIKEL_TEST_DB=postgresql://postgres@localhost:5432/postgres npm run test:db

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

import { ArtikelError, createArticles } from '../../server/articles.js';
import { SQL_ERRORS, createStore } from '../../server/store.js';
import { fakeStorage, makePng } from '../unit/fakes.js';

const ADMIN_URL = process.env.ARTIKEL_TEST_DB ?? '';
const sqlDir = fileURLToPath(new URL('../../../sso/sql/', import.meta.url));
const here = fileURLToPath(new URL('./', import.meta.url));
const dbName = `artikel_store_${randomBytes(4).toString('hex')}`;

const WRITER = 'fake-writer-1';
const OTHER = 'fake-writer-2';
const NO_LEVEL = 'fake-writer-3';
const BOARD = 'fake-board-1';
const BOARD2 = 'fake-board-2';

function urlFor(user) {
  const url = new URL(ADMIN_URL);
  url.username = user;
  url.password = '';
  url.pathname = `/${dbName}`;
  return url.toString();
}

function psql(user, file) {
  execFileSync('psql', [urlFor(user), '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', file], { stdio: ['ignore', 'pipe', 'pipe'] });
}

let ownerClient;
const owner = async (sql, values) => (await ownerClient.query(sql, values)).rows;

let store;
let storage;
let articles;
let alerts = 0;
// Each call is 10 s later, so autosave's rate limit never gets in the way.
let clock = Date.parse('2026-12-01T10:00:00Z');
const now = () => (clock += 10_000);

async function rejects(promise, status, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ArtikelError, error.stack);
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    return true;
  });
}

const para = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const figure = (id) => ({ type: 'figure', attrs: { id, alt: 'Foto contoh', caption: 'Keterangan foto' } });
const draft = (rev, { images = [], text = 'Isi artikel contoh tentang kuliah di Irlandia.', title = 'Judul artikel contoh' } = {}) => ({
  rev,
  title,
  summary: 'Ringkasan artikel contoh yang cukup panjang.',
  category: 'pengalaman-studi',
  language: 'id',
  cover: images[0] ?? null,
  content: { type: 'doc', content: [para(text), ...images.map(figure)] },
});
const TICKS = { ownWork: true, photoRights: true, peopleAgree: true };

/** A finished article of `account`, sent for review: { id, rev, image }. */
async function sent(account, byline = 'anon') {
  const { id } = await articles.create(account, { language: 'id' });
  const { id: image } = await articles.upload(account, id, 'image/png', makePng(8, 6));
  const { rev } = await articles.save(account, id, draft(1, { images: [image] }));
  await articles.submit(account, id, { rev, byline, nameConsent: byline !== 'anon', ...TICKS });
  return { id, rev, image };
}

describe('store.js and articles.js on artikel.sql', { skip: ADMIN_URL === '' ? 'ARTIKEL_TEST_DB is not set' : false }, () => {
  before(async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`create database ${dbName}`);
    await admin.end();
    psql('postgres', `${here}fake-logto.sql`);
    psql('logto', `${sqlDir}ppi-members.sql`);
    psql('logto', `${sqlDir}artikel.sql`);
    ownerClient = new pg.Client({ connectionString: urlFor('logto') });
    await ownerClient.connect();
    await owner(`insert into public.users (id, name, primary_email) values
      ($1, 'Fake Writer', 'writer@example.test'), ($2, 'Fake Other', 'other@example.test'),
      ($3, 'Fake Board', 'board@example.test'), ($4, 'Fake Board Two', 'board2@example.test'),
      ($5, 'Fake NoLevel', 'nolevel@example.test')`, [WRITER, OTHER, BOARD, BOARD2, NO_LEVEL]);
    await owner(`insert into ppi.members (user_id, source, university, study_level) values
      ($1, 'imported', 'Trinity College Dublin', 'master'), ($2, 'imported', 'University College Dublin', 'phd'),
      ($3, 'imported', 'Dublin City University', 'other')`, [WRITER, OTHER, NO_LEVEL]);
    store = createStore({ connectionString: urlFor('ppi_artikel') });
    storage = fakeStorage();
    articles = createArticles({
      store, storage, notify: async () => { alerts += 1; return true; }, websiteLive: true, errors: SQL_ERRORS, now,
    });
  });

  after(async () => {
    await store?.end();
    await ownerClient?.end();
    if (ADMIN_URL === '') return;
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`drop database if exists ${dbName} with (force)`);
    await admin.end();
  });

  test('name options come from the member data', async () => {
    assert.deepEqual(await articles.me(WRITER), {
      name: 'Fake Writer', university: 'Trinity College Dublin', level: 'S2',
      options: { name: true, full: true }, websiteLive: true,
    });
    const noLevel = await articles.me(NO_LEVEL);
    assert.equal(noLevel.level, null);
    assert.deepEqual(noLevel.options, { name: true, full: false });
  });

  test('the whole flow: write, photo, anonymous review, revision, typo fix, approve, publish, name change', async () => {
    const alertsBefore = alerts;
    const { id } = await articles.create(WRITER, { language: 'id' });
    let mine = await articles.get(WRITER, id);
    assert.equal(mine.state, 'draft');
    assert.equal(mine.sent, null, 'a draft was never sent');
    assert.equal(mine.rev, 1);
    assert.equal(mine.deleteOn.warn, false);

    // A photo: database first, then the bucket; only the writer sees it.
    const png = makePng(8, 6);
    const { id: image, mime, width, height } = await articles.upload(WRITER, id, 'image/png', png);
    assert.match(image, /^[0-9a-f]{32}$/);
    assert.deepEqual({ mime, width, height }, { mime: 'image/png', width: 8, height: 6 });
    assert.deepEqual((await articles.image(WRITER, image)).body, png);
    await rejects(articles.image(OTHER, image), 404, 'not_found');
    await rejects(articles.reviewImage(BOARD, image), 404, 'not_found');

    let { rev } = await articles.save(WRITER, id, draft(1, { images: [image] }));
    assert.equal(rev, 2);
    await rejects(articles.save(WRITER, id, draft(1, { images: [image] })), 409, 'changed');
    await rejects(articles.save(OTHER, id, draft(2)), 404, 'not_found');
    // The board does not see a draft that was never sent.
    assert.ok(!(await articles.reviewList(BOARD)).some((a) => a.id === id));
    await rejects(articles.reviewGet(BOARD, id), 404, 'not_found');

    // Sent anonymously: the board still sees the real writer.
    mine = await articles.submit(WRITER, id, { rev, byline: 'anon', ...TICKS });
    assert.equal(mine.state, 'submitted');
    assert.equal(mine.byline, 'anon');
    assert.equal(mine.bylineName, null);
    assert.equal(alerts, alertsBefore + 1);
    await rejects(articles.save(WRITER, id, draft(mine.rev)), 409, 'wrong_state');

    const listed = (await articles.reviewList(BOARD)).find((a) => a.id === id);
    assert.equal(listed.state, 'submitted');
    // When it was sent: a real time (not 1 Jan 1970), the same for the writer.
    assert.ok(listed.sent instanceof Date && Math.abs(Date.now() - listed.sent.getTime()) < 60_000, String(listed.sent));
    assert.equal(mine.sent.getTime(), listed.sent.getTime());
    const firstSent = listed.sent;
    assert.equal(listed.byline, 'anon');
    assert.equal(listed.own, false);
    let seen = await articles.reviewGet(BOARD, id);
    assert.deepEqual(seen.writer, { name: 'Fake Writer', gone: false, writer: true, you: false });
    assert.deepEqual(seen.byline, { mode: 'anon', name: null, university: null, level: null });
    assert.equal(seen.review.title, 'Judul artikel contoh');
    assert.deepEqual(seen.review.images, [image]);
    assert.deepEqual((await articles.reviewImage(BOARD, image)).body, png);

    // Revision with a reason; the writer sees the reason but not who decided.
    seen = await articles.decide(BOARD, id, { version: seen.review.id, decision: 'revision', reason: 'Tolong tambahkan sumber foto.' });
    assert.equal(seen.state, 'revision');
    assert.deepEqual(seen.log.at(-1).by, { name: 'Fake Board', gone: false, writer: false, you: true });
    mine = await articles.get(WRITER, id);
    assert.equal(mine.state, 'revision');
    const revision = mine.log.find((l) => l.decision === 'revision');
    assert.equal(revision.reason, 'Tolong tambahkan sumber foto.');
    assert.equal(revision.byWriter, false);
    assert.ok(!JSON.stringify(mine.log).includes('Fake Board'));
    assert.ok(!JSON.stringify(mine.log).includes(BOARD));

    // Sent again with name, university and level (from the member data).
    ({ rev } = await articles.save(WRITER, id, draft(mine.rev, { images: [image], text: 'Isi artikel yang sudah diperbaiki dengan sumber foto.' })));
    mine = await articles.submit(WRITER, id, { rev, byline: 'full', nameConsent: true, ...TICKS });
    assert.equal(mine.state, 'submitted');
    assert.deepEqual([mine.bylineName, mine.bylineUniversity, mine.bylineLevel], ['Fake Writer', 'Trinity College Dublin', 'S2']);
    // Sent again: the time moves to this submission.
    const secondSent = (await articles.reviewList(BOARD)).find((a) => a.id === id).sent;
    assert.ok(secondSent > firstSent);

    // A typo fix by the board: both versions kept, the writer sees it.
    seen = await articles.reviewGet(BOARD2, id);
    const before = seen.review;
    const fixed = structuredClone(before.content);
    fixed.content[0].content[0].text = 'Isi artikel yang sudah diperbaiki dengan sumber foto ini.';
    seen = await articles.fix(BOARD2, id, { version: before.id, title: before.title, summary: before.summary, content: fixed });
    assert.equal(seen.fixes.length, 1);
    assert.notEqual(seen.review.id, before.id);
    assert.deepEqual(seen.review.images, [image]);
    // A typo fix is not a new submission: the sent time stays.
    assert.equal((await articles.reviewList(BOARD)).find((a) => a.id === id).sent.getTime(), secondSent.getTime());
    mine = await articles.get(WRITER, id);
    assert.equal(mine.sent.getTime(), secondSent.getTime());
    assert.equal(mine.fixes.length, 1);
    assert.equal(mine.fixes[0].before.content.content[0].content[0].text, 'Isi artikel yang sudah diperbaiki dengan sumber foto.');
    assert.equal(mine.fixes[0].after.content.content[0].content[0].text, 'Isi artikel yang sudah diperbaiki dengan sumber foto ini.');
    // The writer's working copy follows the fix.
    assert.equal(mine.content.content[0].content[0].text, 'Isi artikel yang sudah diperbaiki dengan sumber foto ini.');
    // A fix of an old version is refused.
    await rejects(articles.fix(BOARD2, id, { version: before.id, title: 'Judul artikel contoh lain', summary: before.summary, content: before.content }),
      409, 'wrong_state');

    // Approved by another board member, then live.
    seen = await articles.decide(BOARD2, id, { version: seen.review.id, decision: 'approved' });
    assert.equal(seen.state, 'approved');
    seen = await articles.publish(BOARD, id);
    assert.equal(seen.live, true);
    mine = await articles.get(WRITER, id);
    assert.equal(mine.live, true);
    assert.equal(mine.deleteOn, null);

    const feed = async () => (await owner('select * from artikel.feed'));
    let [row] = await feed();
    assert.deepEqual([row.byline_name, row.byline_university, row.byline_level, row.anonymous],
      ['Fake Writer', 'Trinity College Dublin', 'S2', false]);
    assert.deepEqual(row.image_ids, [image]);

    // Anonim at once, also after publication, without a new review.
    mine = await articles.byline(WRITER, id, { byline: 'anon' });
    assert.equal(mine.state, 'approved');
    assert.equal(mine.live, true);
    [row] = await feed();
    assert.deepEqual([row.byline_name, row.byline_university, row.byline_level, row.anonymous],
      ['Anggota PPI Irlandia', null, null, true]);
    const text = JSON.stringify(await feed());
    for (const secret of ['Fake Writer', WRITER, 'Trinity', 'S2']) assert.ok(!text.includes(secret), secret);
    assert.ok(!text.includes(`"id":${id}`), 'the feed shows the internal ID');
    // Back to a name needs consent, then works at once.
    await rejects(articles.byline(WRITER, id, { byline: 'name' }), 400, 'bad_request');
    await articles.byline(WRITER, id, { byline: 'name', nameConsent: true });
    [row] = await feed();
    assert.deepEqual([row.byline_name, row.byline_university, row.anonymous], ['Fake Writer', null, false]);
    // Only the writer changes it.
    await rejects(articles.byline(OTHER, id, { byline: 'anon' }), 404, 'not_found');

    // Taken down by the board with a reason: back to revision, off the feed.
    seen = await articles.takedown(BOARD, id, { reason: 'Ada foto yang perlu diganti.' });
    assert.equal(seen.live, false);
    assert.equal(seen.state, 'revision');
    assert.deepEqual(await feed(), []);
  });

  test('nobody decides on their own article', async () => {
    const { id } = await sent(BOARD);
    const seen = await articles.reviewGet(BOARD, id);
    assert.equal(seen.own, true);
    assert.ok((await articles.reviewList(BOARD)).find((a) => a.id === id).own);
    await rejects(articles.decide(BOARD, id, { version: seen.review.id, decision: 'approved' }), 403, 'own_article');
    await rejects(articles.fix(BOARD, id, { version: seen.review.id, title: 'Judul artikel contoh!', summary: seen.review.summary, content: seen.review.content }),
      403, 'own_article');
    const other = await articles.decide(BOARD2, id, { version: seen.review.id, decision: 'rejected', reason: 'Topik ini sudah pernah ditulis.' });
    assert.equal(other.state, 'rejected');
  });

  test('option 2 needs university and level', async () => {
    const { id } = await articles.create(NO_LEVEL, { language: 'en' });
    const { rev } = await articles.save(NO_LEVEL, id, { ...draft(1), language: 'en' });
    await rejects(articles.submit(NO_LEVEL, id, { rev, byline: 'full', nameConsent: true, ...TICKS }), 409, 'byline_unavailable');
    const mine = await articles.submit(NO_LEVEL, id, { rev, byline: 'name', nameConsent: true, ...TICKS });
    assert.deepEqual([mine.state, mine.bylineName, mine.bylineUniversity], ['submitted', 'Fake NoLevel', null]);
  });

  test('a withdrawn article and its photos are hidden from the board again', async () => {
    const { id, image } = await sent(OTHER);
    assert.ok(await articles.reviewImage(BOARD, image));
    const mine = await articles.withdraw(OTHER, id);
    assert.equal(mine.state, 'draft');
    await rejects(articles.reviewGet(BOARD, id), 404, 'not_found');
    await rejects(articles.reviewImage(BOARD, image), 404, 'not_found');
    await rejects(articles.decide(BOARD, id, { version: mine.reviewVersion, decision: 'approved' }), 404, 'not_found');
    await rejects(articles.withdraw(OTHER, id), 409, 'wrong_state');
    assert.ok(await articles.image(OTHER, image));
  });

  test('deleting an article empties its photos from the bucket', async () => {
    const { id, image } = await sent(OTHER);
    await articles.withdraw(OTHER, id);
    assert.ok(storage.objects.has(image));
    assert.deepEqual(await articles.remove(OTHER, id), { deleted: true });
    await articles.cleanup();
    assert.ok(!storage.objects.has(image));
    assert.deepEqual(await owner('select id from artikel.image_trash where id = $1', [image]), []);
    await rejects(articles.get(OTHER, id), 404, 'not_found');
    await rejects(articles.image(OTHER, image), 404, 'not_found');
  });

  test('an upload the bucket refuses leaves no photo behind', async () => {
    const { id } = await articles.create(WRITER, { language: 'id' });
    storage.fail();
    try {
      await rejects(articles.upload(WRITER, id, 'image/png', makePng(5, 5)), 503, 'storage_unavailable');
    } finally {
      storage.fail(false);
    }
    await articles.cleanup();
    assert.deepEqual((await articles.get(WRITER, id)).images, []);
    assert.deepEqual(await owner('select id from artikel.image_trash'), []);
  });
});
