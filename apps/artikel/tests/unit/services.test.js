// The two outside services, with a fake fetch: the private photo bucket
// (Cloud Storage JSON API, token from the metadata server, no key) and the
// board's Discord channel (one fixed line, no names, no titles, no pings).
import assert from 'node:assert/strict';
import test from 'node:test';

import { alertText, createAlerts } from '../../server/discord.js';
import { createStorage, StorageError } from '../../server/gcs.js';
import { SETTINGS } from './fakes.js';

const ID = 'a'.repeat(32);

function fakeFetch(answer) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, ...init });
    if (url.includes('/computeMetadata/')) {
      return Response.json({ access_token: `tok${calls.filter((c) => c.url.includes('/computeMetadata/')).length}`, expires_in: 3600, token_type: 'Bearer' });
    }
    return answer(url, init);
  };
  return { fetch, calls };
}

const storageWith = (answer, now = () => 0) => {
  const f = fakeFetch(answer);
  return { ...f, storage: createStorage({ bucket: SETTINGS.bucket, apiUrl: SETTINGS.gcsApiUrl, metadataUrl: SETTINGS.metadataUrl, fetch: f.fetch, now }) };
};

test('bucket: upload only as a new object, with the metadata server\'s token', async () => {
  const { storage, calls } = storageWith(() => Response.json({}));
  await storage.put(ID, 'image/png', Buffer.from('x'));
  assert.equal(calls[0].url, 'http://metadata.example.test/computeMetadata/v1/instance/service-accounts/default/token');
  assert.equal(calls[0].headers['Metadata-Flavor'], 'Google');
  assert.equal(calls[1].url, `http://gcs.example.test/upload/storage/v1/b/fake-artikel-images/o?uploadType=media&name=${ID}&ifGenerationMatch=0`);
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].headers.Authorization, 'Bearer tok1');
  assert.equal(calls[1].headers['Content-Type'], 'image/png');
});

test('bucket: get and remove; a missing object is null or already deleted', async () => {
  const { storage, calls } = storageWith((url, init) => {
    if (init.method === 'DELETE') return new Response(null, { status: url.endsWith(ID) ? 204 : 404 });
    return url.includes(ID) ? new Response(Buffer.from('photo')) : new Response('nope', { status: 404 });
  });
  assert.equal((await storage.get(ID)).toString(), 'photo');
  assert.equal(calls.at(-1).url, `http://gcs.example.test/storage/v1/b/fake-artikel-images/o/${ID}?alt=media`);
  assert.equal(await storage.get('b'.repeat(32)), null);
  await storage.remove(ID);
  await storage.remove('b'.repeat(32));
  assert.equal(calls.filter((c) => c.url.includes('/computeMetadata/')).length, 1, 'one token for all calls');
});

test('bucket: object names are 32 hex digits, never a path', async () => {
  const { storage, calls } = storageWith(() => Response.json({}));
  for (const name of ['../x', 'A'.repeat(32), 'a'.repeat(31), `${'a'.repeat(32)}/x`, 'photo.jpg']) {
    await assert.rejects(storage.put(name, 'image/png', Buffer.from('x')), (e) => e instanceof StorageError && e.reason === 'name', name);
    await assert.rejects(storage.get(name), StorageError);
  }
  assert.equal(calls.length, 0);
});

test('bucket: failures are StorageError; a refused token is fetched again', async () => {
  let status = 401;
  let clock = 0;
  const { storage, calls } = storageWith(() => new Response('', { status }), () => clock);
  await assert.rejects(storage.put(ID, 'image/png', Buffer.from('x')), (e) => e.reason === 'put_failed' && e.status === 401);
  status = 500;
  await assert.rejects(storage.get(ID), (e) => e.reason === 'get_failed' && e.status === 500);
  await assert.rejects(storage.remove(ID), (e) => e.reason === 'delete_failed');
  assert.equal(calls.filter((c) => c.url.includes('/computeMetadata/')).length, 2, 'new token after the 401');
  // The token is renewed a minute before it ends.
  clock = 3600_000 - 59_000;
  await assert.rejects(storage.get(ID));
  assert.equal(calls.filter((c) => c.url.includes('/computeMetadata/')).length, 3);

  const down = createStorage({ bucket: 'b-b', apiUrl: 'http://x.test', metadataUrl: 'http://m.test', fetch: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(down.get(ID), (e) => e instanceof StorageError && e.reason === 'token_unreachable');
  const badToken = createStorage({ bucket: 'b-b', apiUrl: 'http://x.test', metadataUrl: 'http://m.test', fetch: async () => Response.json({ nope: 1 }) });
  await assert.rejects(badToken.get(ID), (e) => e.reason === 'token_invalid');
});

test('Discord: one fixed line without names or titles, mentions off', async () => {
  const calls = [];
  const notify = createAlerts({
    url: SETTINGS.discordUrl,
    publicUrl: SETTINGS.publicUrl,
    fetch: async (url, init) => { calls.push({ url, ...init }); return new Response(null, { status: 204 }); },
  });
  assert.equal(await notify(), true);
  assert.equal(calls[0].url, SETTINGS.discordUrl);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].redirect, 'error');
  assert.deepEqual(JSON.parse(calls[0].body), {
    content: '📝 Ada artikel baru yang menunggu tinjauan: http://artikel.example.test/tinjauan',
    allowed_mentions: { parse: [] },
  });
  assert.equal(alertText('https://artikel.ppiirlandia.com'), '📝 Ada artikel baru yang menunggu tinjauan: https://artikel.ppiirlandia.com/tinjauan');
  // createAlerts takes nothing about the article: there is nothing to leak.
  assert.equal(notify.length, 0);
});

test('Discord: a failure returns false and never throws', async () => {
  const refused = createAlerts({ url: SETTINGS.discordUrl, publicUrl: SETTINGS.publicUrl, fetch: async () => new Response('', { status: 429 }) });
  assert.equal(await refused(), false);
  const down = createAlerts({ url: SETTINGS.discordUrl, publicUrl: SETTINGS.publicUrl, fetch: async () => { throw new TypeError('fetch failed'); } });
  assert.equal(await down(), false);
});
