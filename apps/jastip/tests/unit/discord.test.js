// The board's Discord alerts: two fixed lines, no names, routes or
// contacts, no mentions, and a failure never stops the action.
import assert from 'node:assert/strict';
import test from 'node:test';

import { alertText, createAlerts } from '../../server/discord.js';
import { SETTINGS } from './fakes.js';

test('the two approved lines, with the review page', () => {
  assert.equal(alertText('submitted', 'https://jastip.ppiirlandia.com'), '🧳 Ada jastip baru yang menunggu tinjauan: https://jastip.ppiirlandia.com/tinjauan');
  assert.equal(alertText('report', 'https://jastip.ppiirlandia.com'), '🚩 Ada laporan baru tentang jastip: https://jastip.ppiirlandia.com/tinjauan');
});

test('notify: one POST to the webhook, mentions off; false on any failure', async () => {
  const sent = [];
  const notify = createAlerts({
    url: SETTINGS.discordUrl,
    publicUrl: SETTINGS.publicUrl,
    fetch: async (url, init) => { sent.push([url, init]); return new Response(null, { status: 204 }); },
  });
  assert.equal(await notify('submitted'), true);
  assert.equal(await notify('report'), true);
  assert.equal(await notify('other'), false);
  assert.equal(sent.length, 2);
  const [url, init] = sent[0];
  assert.equal(url, SETTINGS.discordUrl);
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.deepEqual(JSON.parse(init.body), { content: alertText('submitted', SETTINGS.publicUrl), allowed_mentions: { parse: [] } });

  const down = createAlerts({ url: SETTINGS.discordUrl, publicUrl: SETTINGS.publicUrl, fetch: async () => { throw new TypeError('fetch failed'); } });
  assert.equal(await down('report'), false);
  const refused = createAlerts({ url: SETTINGS.discordUrl, publicUrl: SETTINGS.publicUrl, fetch: async () => new Response('no', { status: 429 }) });
  assert.equal(await refused('submitted'), false);
});
