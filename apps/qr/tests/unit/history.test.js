// The history: one list per account in this browser, newest first, at most
// 50, search by name or link, rename, delete, clear. Made-up accounts only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { checkEntry, createHistory, historyKey, MAX_HISTORY, nextTime, search } from '../../web/history.js';
import { FakeStorage } from './fakes.js';

const entry = (at, extra = {}) => ({ name: `Acara ${at}`, link: `https://example.com/${at}`, colour: 'coral', at, ...extra });

test('one key per account; a strange account ID is refused', () => {
  assert.equal(historyKey('abc123XYZ_-'), 'ppi-qr:history:abc123XYZ_-');
  for (const sub of ['', 'a:b', '../x', 'a'.repeat(65), null, 42]) assert.throws(() => historyKey(sub), String(sub));
});

test('accounts on the same browser never see each other\'s history', () => {
  const storage = new FakeStorage();
  const a = createHistory(storage, 'fakemembera1');
  const b = createHistory(storage, 'fakememberb1');
  a.add(entry(1));
  assert.equal(a.list().length, 1);
  assert.deepEqual(b.list(), []);
});

test('newest first, at most 50', () => {
  const h = createHistory(new FakeStorage(), 'fakemember01');
  for (let at = 1; at <= 60; at += 1) h.add(entry(at));
  const list = h.list();
  assert.equal(MAX_HISTORY, 50);
  assert.equal(list.length, 50);
  assert.equal(list[0].at, 60);
  assert.equal(list.at(-1).at, 11);
});

test('the same name and link again moves to the top instead of a copy', () => {
  const h = createHistory(new FakeStorage(), 'fakemember01');
  h.add(entry(1));
  h.add(entry(2));
  h.add(entry(3, { name: 'Acara 1', link: 'https://example.com/1', colour: 'teal' }));
  assert.deepEqual(h.list().map((e) => e.at), [3, 2]);
});

test('stores only name, link, colour and time', () => {
  const storage = new FakeStorage();
  const h = createHistory(storage, 'fakemember01');
  h.add({ ...entry(1), extra: 'x' });
  assert.deepEqual(JSON.parse(storage.getItem('ppi-qr:history:fakemember01')), [entry(1)]);
});

test('a QR made without the logo is kept as colour null; other colours are refused', () => {
  const storage = new FakeStorage();
  const h = createHistory(storage, 'fakemember01');
  h.add(entry(1, { colour: null }));
  assert.equal(h.list()[0].colour, null);
  assert.deepEqual(JSON.parse(storage.getItem('ppi-qr:history:fakemember01')), [entry(1, { colour: null })]);
  for (const colour of [undefined, '', 'sky-blue', 'none', false]) assert.equal(checkEntry(entry(2, { colour })), null, String(colour));
});

test('rename (empty = domain), delete one, clear all', () => {
  const storage = new FakeStorage();
  const h = createHistory(storage, 'fakemember01');
  h.add(entry(1));
  h.add(entry(2));
  assert.equal(h.rename(2, '  Baru  ').name, 'Baru');
  assert.equal(h.rename(1, '').name, 'example.com');
  assert.equal(h.rename(99, 'x'), null);
  h.remove(2);
  assert.deepEqual(h.list().map((e) => e.at), [1]);
  h.clear();
  assert.deepEqual(h.list(), []);
  assert.equal(storage.getItem('ppi-qr:history:fakemember01'), null, 'the key is removed');
});

test('damaged or hand-edited entries are dropped, not drawn', () => {
  const storage = new FakeStorage();
  const key = 'ppi-qr:history:fakemember01';
  storage.setItem(key, JSON.stringify([
    entry(5),
    entry(4, { link: 'javascript:alert(1)' }),
    entry(3, { colour: 'sky-blue' }),
    entry(2, { name: 'x'.repeat(61) }),
    entry(1, { at: 'yesterday' }),
    null,
  ]));
  assert.deepEqual(createHistory(storage, 'fakemember01').list().map((e) => e.at), [5]);
  storage.setItem(key, 'not json');
  assert.deepEqual(createHistory(storage, 'fakemember01').list(), []);
  storage.setItem(key, '{"a":1}');
  assert.deepEqual(createHistory(storage, 'fakemember01').list(), []);
  assert.equal(checkEntry(entry(1, { name: '' })), null);
});

test('a full or blocked storage does not break the page', () => {
  const storage = new FakeStorage();
  storage.failWrites = true;
  const h = createHistory(storage, 'fakemember01');
  assert.equal(h.add(entry(1)).at, 1);
  assert.deepEqual(h.list(), []);
});

test('search by name or link, ignoring upper and lower case', () => {
  const list = [
    entry(3, { name: 'Pendaftaran LOMBA', link: 'https://forms.example.com/abc' }),
    entry(2, { name: 'Acara', link: 'https://EXAMPLE.org/Tiket' }),
    entry(1, { name: 'Lainnya', link: 'https://example.net/' }),
  ];
  assert.deepEqual(search(list, 'lomba').map((e) => e.at), [3]);
  assert.deepEqual(search(list, 'tiket').map((e) => e.at), [2]);
  assert.deepEqual(search(list, 'FORMS').map((e) => e.at), [3]);
  assert.deepEqual(search(list, '  ').length, 3);
  assert.deepEqual(search(list, 'zzz'), []);
});

test('each new entry gets its own, later time', () => {
  assert.equal(nextTime([], 100), 100);
  assert.equal(nextTime([entry(100)], 100), 101);
  assert.equal(nextTime([entry(50)], 100), 100);
});
