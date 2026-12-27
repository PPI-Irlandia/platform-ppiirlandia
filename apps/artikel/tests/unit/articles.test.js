// server/articles.js with a stand-in database: every input is checked before
// the database sees it, photos go to the bucket only after the database
// accepted them (and are taken back if the bucket fails), the board's
// Discord line goes out on submit, "Tayang" stays off while the website is
// not live, and typo fixes stay small. tests/db runs the same code against
// the real SQL. Made-up data only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { ArtikelError, checkComplete, checkDraft, checkId, checkImageId, createArticles, deleteOn, sqlError } from '../../server/articles.js';
import { SQL_ERRORS } from '../../server/store.js';
import { DRAFT, fakeStorage, IMG, logs, makePng, stubStore } from './fakes.js';

function make({ answers, websiteLive = false, notifyOk = true, now } = {}) {
  const store = stubStore(answers);
  const storage = fakeStorage();
  const log = logs();
  let alerts = 0;
  const articles = createArticles({
    store, storage, websiteLive, errors: SQL_ERRORS, log, now,
    notify: async () => { alerts += 1; return notifyOk; },
    newImageId: () => IMG,
  });
  return { articles, store, storage, log, alerts: () => alerts };
}

const refused = (status, code, reason) => (error) => {
  assert.ok(error instanceof ArtikelError, error.message);
  assert.equal(error.status, status);
  assert.equal(error.code, code);
  if (reason !== undefined) assert.equal(error.extra.reason, reason);
  return true;
};

const SUBMIT = Object.freeze({ rev: 2, byline: 'name', nameConsent: true, ownWork: true, photoRights: true, peopleAgree: true });

test('ids: positive numbers and 32-hex photo names only', () => {
  assert.equal(checkId('42'), 42);
  for (const bad of ['0', '-1', '01', 'abc', '1e3', '1'.repeat(17), '']) assert.throws(() => checkId(bad), refused(404, 'not_found'), bad);
  assert.equal(checkImageId(IMG), IMG);
  for (const bad of ['F'.repeat(32), '../x', `${IMG}.png`]) assert.throws(() => checkImageId(bad), refused(404, 'not_found'), bad);
});

test('SQL errors become API answers; anything else is unchanged', () => {
  const e = sqlError(Object.assign(new Error('x'), { code: 'AR007' }), SQL_ERRORS);
  assert.deepEqual([e.status, e.code], [403, 'own_article']);
  assert.deepEqual([sqlError({ code: 'AR005' }, SQL_ERRORS).status, sqlError({ code: 'AR008' }, SQL_ERRORS).code], [429, 'byline_unavailable']);
  const other = Object.assign(new Error('lost'), { code: '57P01' });
  assert.equal(sqlError(other, SQL_ERRORS), other);
});

test('checkDraft: a working copy may be unfinished but never unsafe', () => {
  assert.deepEqual(checkDraft({ ...DRAFT, rev: 1 }), { ...DRAFT });
  assert.deepEqual(checkDraft({ title: '', summary: '', language: 'en', content: { type: 'doc', content: [{ type: 'paragraph' }] } }).category, null);
  for (const [body, code, why] of [
    [null, 'bad_request', undefined],
    [{ ...DRAFT, category: 'politik' }, 'bad_content', 'category'],
    [{ ...DRAFT, language: 'nl' }, 'bad_content', 'language'],
    [{ ...DRAFT, cover: '../x' }, 'bad_content', 'cover'],
    [{ ...DRAFT, title: ' x' }, 'bad_content', 'title'],
    [{ ...DRAFT, content: '<p>x</p>' }, 'bad_content', 'doc'],
  ]) {
    assert.throws(() => checkDraft(body), refused(400, code, why), JSON.stringify(body)?.slice(0, 60));
  }
  // The cover counts with the photos in the text: 10 at most.
  const figures = Array.from({ length: 10 }, (_, i) => ({ type: 'figure', attrs: { id: i.toString(16).padStart(32, '0'), alt: 'foto' } }));
  assert.doesNotThrow(() => checkDraft({ ...DRAFT, cover: '0'.repeat(32), content: { type: 'doc', content: figures } }));
  assert.throws(() => checkDraft({ ...DRAFT, cover: IMG, content: { type: 'doc', content: figures } }), refused(400, 'bad_content', 'images'));
});

test('checkComplete: title, summary, category and some text to send', () => {
  assert.doesNotThrow(() => checkComplete(DRAFT));
  assert.throws(() => checkComplete({ ...DRAFT, title: 'abc' }), refused(400, 'bad_content', 'title'));
  assert.throws(() => checkComplete({ ...DRAFT, summary: 'pendek' }), refused(400, 'bad_content', 'summary'));
  assert.throws(() => checkComplete({ ...DRAFT, category: null }), refused(400, 'bad_content', 'category'));
  assert.throws(() => checkComplete({ ...DRAFT, content: { type: 'doc', content: [{ type: 'paragraph' }] } }), refused(400, 'bad_content', 'empty'));
});

test('deleteOn: old drafts go 12 months after the last change, warned 30 days before', () => {
  const now = Date.parse('2026-12-26T00:00:00Z');
  assert.deepEqual(deleteOn({ state: 'draft', live: false, updatedAt: '2026-06-01T10:00:00Z' }, now), { date: '2027-06-01T10:00:00.000Z', warn: false });
  assert.deepEqual(deleteOn({ state: 'revision', live: false, updatedAt: '2026-01-20T00:00:00Z' }, now), { date: '2027-01-20T00:00:00.000Z', warn: true });
  for (const state of ['submitted', 'approved', 'rejected']) assert.equal(deleteOn({ state, live: false, updatedAt: '2020-01-01T00:00:00Z' }, now), null, state);
  // A live article being edited again stays.
  assert.equal(deleteOn({ state: 'draft', live: true, updatedAt: '2020-01-01T00:00:00Z' }, now), null);
});

test('me: the name options from the member data', async () => {
  const { articles } = make();
  assert.deepEqual(await articles.me('fake-writer-1'), {
    name: 'Penulis Contoh', university: 'Universitas Contoh', level: 'S2', options: { name: true, full: true }, websiteLive: false,
  });
  const partial = make({ answers: { whoami: async () => ({ name: 'Penulis Contoh', university: null, level: 'S2' }) }, websiteLive: true });
  assert.deepEqual(await partial.articles.me('x'), { name: 'Penulis Contoh', university: null, level: 'S2', options: { name: true, full: false }, websiteLive: true });
});

test('save: checked, then rate limited (a burst of 3, then one every 3 s)', async () => {
  let clock = 0;
  const { articles, store } = make({ now: () => clock });
  await assert.rejects(articles.save('w', 1, { ...DRAFT }), refused(400, 'bad_request', 'rev'));
  await assert.rejects(articles.save('w', 1, { ...DRAFT, rev: 1, content: { type: 'doc', content: [{ type: 'image' }] } }), refused(400, 'bad_content'));
  assert.equal(store.called('saveArticle').length, 0, 'bad saves never reach the database');
  for (let i = 0; i < 3; i += 1) assert.deepEqual(await articles.save('w', 1, { ...DRAFT, rev: 1 }), { rev: 2 });
  await assert.rejects(articles.save('w', 1, { ...DRAFT, rev: 1 }), refused(429, 'too_fast'));
  assert.deepEqual(await articles.save('other', 1, { ...DRAFT, rev: 1 }), { rev: 2 }, 'per account');
  clock += 3000;
  assert.deepEqual(await articles.save('w', 1, { ...DRAFT, rev: 1 }), { rev: 2 });
});

test('submit: the name choice, consent and the three ticks are required', async () => {
  const { articles, store, alerts } = make();
  for (const [change, reason] of [
    [{ byline: undefined }, 'byline'], [{ byline: 'nickname' }, 'byline'],
    [{ ownWork: false }, 'ticks'], [{ photoRights: 'true' }, 'ticks'], [{ peopleAgree: undefined }, 'ticks'],
    [{ nameConsent: false }, 'consent'], [{ byline: 'full', nameConsent: 1 }, 'consent'], [{ rev: '2' }, 'rev'],
  ]) {
    await assert.rejects(articles.submit('w', 1, { ...SUBMIT, ...change }), refused(400, 'bad_request', reason), JSON.stringify(change));
  }
  assert.equal(store.called('submit').length, 0);
  assert.equal(alerts(), 0);
  // Anonim needs no consent for a name.
  await articles.submit('w', 1, { ...SUBMIT, byline: 'anon', nameConsent: false });
  assert.deepEqual(store.called('submit')[0].slice(1), ['w', 1, 2, { byline: 'anon', nameConsent: false, ownWork: true, photoRights: true, peopleAgree: true }]);
  assert.equal(alerts(), 1, 'the board channel is told');
});

test('submit: only the saved, complete working copy goes', async () => {
  const stale = make();
  await assert.rejects(stale.articles.submit('w', 1, { ...SUBMIT, rev: 1 }), refused(409, 'changed'));
  const unfinished = make({ answers: { ownForSubmit: async () => ({ ...DRAFT, category: null, rev: 2 }) } });
  await assert.rejects(unfinished.articles.submit('w', 1, SUBMIT), refused(400, 'bad_content', 'category'));
  const gone = make({ answers: { ownForSubmit: async () => null } });
  await assert.rejects(gone.articles.submit('w', 1, SUBMIT), refused(404, 'not_found'));
  const limit = make({ answers: { submit: async () => { throw Object.assign(new Error('x'), { code: 'AR005' }); } } });
  await assert.rejects(limit.articles.submit('w', 1, SUBMIT), refused(429, 'limit'));
  assert.equal(stale.alerts() + unfinished.alerts() + gone.alerts() + limit.alerts(), 0);
});

test('submit: a Discord failure does not stop the article; it is logged without details', async () => {
  const { articles, log } = make({ notifyOk: false });
  const result = await articles.submit('w', 3, SUBMIT);
  assert.equal(result.id, 3);
  assert.deepEqual(log.lines.map((l) => l.event), ['submitted', 'alert_failed']);
  assert.deepEqual(log.lines[0], { event: 'submitted', article: 3 });
});

test('byline: the writer may change it at any time; a name needs consent', async () => {
  const { articles, store } = make();
  await assert.rejects(articles.byline('w', 1, { byline: 'full' }), refused(400, 'bad_request', 'consent'));
  await assert.rejects(articles.byline('w', 1, { byline: 'real' }), refused(400, 'bad_request', 'byline'));
  await articles.byline('w', 1, { byline: 'anon' });
  await articles.byline('w', 1, { byline: 'full', nameConsent: true });
  assert.deepEqual(store.called('setByline').map((c) => c.slice(1)), [['w', 1, 'anon', false], ['w', 1, 'full', true]]);
});

test('upload: checked photo, database first, then the bucket; taken back if the bucket fails', async () => {
  const { articles, store, storage } = make();
  const png = makePng(8, 6);
  assert.deepEqual(await articles.upload('w', 1, 'image/png', png), { id: IMG, mime: 'image/png', width: 8, height: 6 });
  assert.deepEqual(store.called('addImage')[0].slice(1), ['w', 1, { id: IMG, mime: 'image/png', width: 8, height: 6, bytes: png.length }]);
  assert.ok(storage.objects.get(IMG).body.equals(png));

  await assert.rejects(articles.upload('w', 1, 'image/jpeg', png), refused(400, 'bad_image', 'type'));
  await assert.rejects(articles.upload('w', 1, 'image/png', makePng(4, 3, [['tEXt', 'GPS\0x']])), refused(400, 'bad_image', 'metadata'));
  assert.equal(store.called('addImage').length, 1, 'bad photos never reach the database');

  const broken = make();
  broken.storage.fail();
  await assert.rejects(broken.articles.upload('w', 1, 'image/png', png), refused(503, 'storage_unavailable'));
  assert.deepEqual(broken.store.called('dropImage')[0].slice(1), ['w', IMG]);
  assert.ok(broken.log.lines.some((l) => l.event === 'storage_failed' && l.reason === 'put_failed'));

  const full = make({ answers: { addImage: async () => { throw Object.assign(new Error('x'), { code: 'AR005' }); } } });
  await assert.rejects(full.articles.upload('w', 1, 'image/png', png), refused(429, 'limit'));
  assert.equal(full.storage.objects.size, 0);
});

test('photos: only through the database\'s access rule', async () => {
  const { articles, storage } = make();
  storage.objects.set(IMG, { mime: 'image/png', body: Buffer.from('png') });
  assert.equal((await articles.image('w', IMG)).body.toString(), 'png');
  assert.equal((await articles.reviewImage('b', IMG)).mime, 'image/png');
  await assert.rejects(articles.image('w', 'e'.repeat(32)), refused(404, 'not_found'));
  await assert.rejects(articles.reviewImage('b', 'e'.repeat(32)), refused(404, 'not_found'));
  await assert.rejects(articles.image('w', '../../x'), refused(404, 'not_found'));
  storage.objects.clear();
  await assert.rejects(articles.image('w', IMG), refused(404, 'not_found'));
});

test('decide: a reason for revision and rejection, none for approval', async () => {
  const { articles, store } = make();
  await assert.rejects(articles.decide('b', 1, { version: 4, decision: 'revision' }), refused(400, 'bad_content', 'reason'));
  await assert.rejects(articles.decide('b', 1, { version: 4, decision: 'rejected', reason: 'pendek' }), refused(400, 'bad_content', 'reason'));
  await assert.rejects(articles.decide('b', 1, { version: 4, decision: 'approved', reason: 'Bagus sekali, terima kasih.' }), refused(400, 'bad_request', 'reason'));
  await assert.rejects(articles.decide('b', 1, { version: 4, decision: 'published' }), refused(400, 'bad_request', 'decision'));
  await assert.rejects(articles.decide('b', 1, { decision: 'approved' }), refused(400, 'bad_request', 'version'));
  await articles.decide('b', 1, { version: 4, decision: 'approved' });
  await articles.decide('b', 1, { version: 4, decision: 'revision', reason: 'Mohon tambahkan sumber foto.' });
  assert.deepEqual(store.called('decide').map((c) => c.slice(1)), [['b', 1, 4, 'approved', null], ['b', 1, 4, 'revision', 'Mohon tambahkan sumber foto.']]);
  const own = make({ answers: { decide: async () => { throw Object.assign(new Error('x'), { code: 'AR007' }); } } });
  await assert.rejects(own.articles.decide('b', 1, { version: 4, decision: 'approved' }), refused(403, 'own_article'));
});

test('fix: a small change of words only', async () => {
  const { articles, store } = make();
  const body = { version: 4, title: DRAFT.title, summary: DRAFT.summary, content: structuredClone(DRAFT.content) };
  await assert.rejects(articles.fix('b', 1, body), refused(400, 'bad_request', 'no_change'));
  body.content.content[1].content[0].text = 'Isi artikel contoh, ditulis oleh anggota rekaan!';
  await articles.fix('b', 1, body);
  assert.equal(store.called('fix').length, 1);
  // The reason (for the log and the page) says which rule: too many
  // characters ("size"), or a line, a format or a link changed ("structure").
  await assert.rejects(articles.fix('b', 1, { ...body, summary: 'x'.repeat(260) }), refused(400, 'fix_too_big', 'size'));
  const added = structuredClone(body);
  added.content.content.push({ type: 'paragraph', content: [{ type: 'text', text: 'baru' }] });
  await assert.rejects(articles.fix('b', 1, added), refused(400, 'fix_too_big', 'structure'));
  const bold = structuredClone(body);
  bold.content.content[1].content[0].marks = [{ type: 'bold' }];
  await assert.rejects(articles.fix('b', 1, bold), refused(400, 'fix_too_big', 'structure'));
  await assert.rejects(articles.fix('b', 1, added), (error) => error.extra.limit === 200);
  await assert.rejects(articles.fix('b', 1, { ...body, title: 'abc' }), refused(400, 'bad_content', 'title'));
  const old = make({ answers: { reviewVersion: async () => null } });
  await assert.rejects(old.articles.fix('b', 1, body), refused(409, 'wrong_state'));
  assert.equal(store.called('fix').length, 1);
});

test('publish: refused while the website is not live', async () => {
  const off = make();
  await assert.rejects(off.articles.publish('b', 1), refused(409, 'website_not_live'));
  assert.equal(off.store.called('publish').length, 0);
  const on = make({ websiteLive: true });
  await on.articles.publish('b', 1);
  assert.equal(on.store.called('publish').length, 1);
});

test('takedown: a reason; an article whose writer is gone is deleted', async () => {
  const { articles } = make();
  await assert.rejects(articles.takedown('b', 1, {}), refused(400, 'bad_content', 'reason'));
  assert.equal((await articles.takedown('b', 1, { reason: 'Foto tanpa izin orangnya.' })).state, 'submitted');
  const gone = make({ answers: { getReview: async () => null } });
  assert.deepEqual(await gone.articles.takedown('b', 5, { reason: 'Foto tanpa izin orangnya.' }), { id: 5, deleted: true });
});

test('cleanup: deletes from the bucket first, one run at a time, keeps what failed', async () => {
  const ids = Array.from({ length: 7 }, (_, i) => i.toString(16).padStart(32, 'a'));
  let batches = [ids];
  const { articles, store, storage } = make({ answers: { trashTake: async () => batches.shift() ?? [] } });
  for (const id of ids) storage.objects.set(id, { body: Buffer.from('x') });
  const [a, b] = [articles.cleanup(3), articles.cleanup(3)];
  assert.equal(a, b, 'a second call joins the running one');
  assert.equal(await a, 7);
  assert.equal(storage.objects.size, 0);
  assert.deepEqual(store.called('trashDone')[0][1], ids);

  batches = [ids.slice(0, 2)];
  const failing = make({ answers: { trashTake: async () => batches.shift() ?? [] } });
  failing.storage.remove = async (id) => { if (id === ids[1]) throw new Error('down'); };
  assert.equal(await failing.articles.cleanup(3), 1);
  assert.deepEqual(failing.store.called('trashDone')[0][1], [ids[0]]);
  assert.ok(failing.log.lines.some((l) => l.event === 'trash_incomplete' && l.left === 1));
});

test('remove: deletes, then empties the trash in the background', async () => {
  const { articles, store } = make();
  assert.deepEqual(await articles.remove('w', 9), { deleted: true });
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.equal(store.called('trashTake').length, 1);
});
