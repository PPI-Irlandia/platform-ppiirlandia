// The token checks: a member's token (app:jastip on the platform's apps
// resource) and a board member's review token (jastip:review on this app's
// own resource). A local signing key stands in for Logto; made-up accounts
// only.
import assert from 'node:assert/strict';
import test from 'node:test';

import { AuthError, bearerToken, REVIEW_PERMISSION, WRITE_PERMISSION, waitForKeys } from '../../server/auth.js';
import { reviewToken, SETTINGS, token, verify } from './fakes.js';

const kinds = (check, t) => check(t).then(() => 'ok', (error) => {
  assert.ok(error instanceof AuthError);
  return error.kind;
});

test('bearerToken: only "Bearer <a JWT>"', () => {
  assert.equal(bearerToken('Bearer a.b.c'), 'a.b.c');
  for (const [header, kind] of [[undefined, 'missing'], ['', 'missing'], ['Basic a.b.c', 'invalid'], ['Bearer a.b', 'invalid'], ['Bearer  a.b.c', 'invalid'], ['bearer a.b.c', 'invalid'], [`Bearer ${'a'.repeat(9000)}.b.c`, 'invalid']]) {
    assert.throws(() => bearerToken(header), (error) => error instanceof AuthError && error.kind === kind, String(header).slice(0, 30));
  }
  assert.deepEqual([WRITE_PERMISSION, REVIEW_PERMISSION], ['app:jastip', 'jastip:review']);
});

test('the member token: every member role has app:jastip; everything else is refused', async () => {
  assert.equal((await verify.write(await token())).sub, 'fake-member-1');
  assert.equal((await verify.write(await token('x', { scope: 'app:pdf app:jastip app:qr' }))).sub, 'x');
  const now = Math.floor(Date.now() / 1000);
  assert.equal(await kinds(verify.write, await token('x', { client_id: 'artikelapp01' })), 'invalid', 'another app');
  assert.equal(await kinds(verify.write, await token('x', { exp: now - 60 })), 'invalid', 'expired');
  assert.equal(await kinds(verify.write, await token('x', { aud: SETTINGS.reviewResource })), 'invalid', 'the review audience');
  assert.equal(await kinds(verify.write, await token('x', { iss: 'http://evil.example.test/oidc' })), 'invalid', 'issuer');
  assert.equal(await kinds(verify.write, await token('x', {}, { typ: 'JWT' })), 'invalid', 'an ID token');
  assert.equal(await kinds(verify.write, await token('', {})), 'invalid', 'no subject');
  const [, payload] = (await token()).split('.');
  const hs = `${Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'at+jwt', kid: 'k1' })).toString('base64url')}.${payload}.c2ln`;
  assert.equal(await kinds(verify.write, hs), 'invalid', 'HS256');
  assert.equal(await kinds(verify.write, `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'at+jwt' })).toString('base64url')}.${payload}.`), 'invalid', 'none');
  for (const scope of ['', 'app:pdf', 'app:jastipx', 'xapp:jastip', 'jastip:review', 'app:artikel']) {
    assert.equal(await kinds(verify.write, await token('x', { scope })), 'forbidden', scope);
  }
});

test('the review token: board only (jastip:review on the app\'s own resource)', async () => {
  assert.equal((await verify.review(await reviewToken())).sub, 'fake-board-1');
  // A member token is never a review token, whatever its scope says.
  assert.equal(await kinds(verify.review, await token('x', { scope: 'jastip:review' })), 'invalid', 'the apps audience');
  for (const scope of ['', 'app:jastip', 'jastip:reviewx', 'jastip:revie', 'artikel:review']) {
    assert.equal(await kinds(verify.review, await reviewToken('x', { scope })), 'forbidden', scope);
  }
  assert.equal(await kinds(verify.review, await reviewToken('x', { client_id: 'platformapp1' })), 'invalid', 'another app');
});

test('waitForKeys: tries again while Logto starts, fails at once on a real error', async () => {
  let calls = 0;
  const later = waitForKeys(async () => {
    calls += 1;
    if (calls < 3) throw new TypeError('fetch failed');
    return 'key';
  }, { waitMs: 1000, retryMs: 10 });
  assert.equal(await later({}, {}), 'key');
  assert.equal(calls, 3);
  let wrong = 0;
  const bad = waitForKeys(async () => { wrong += 1; throw new Error('no matching key'); }, { waitMs: 1000, retryMs: 10 });
  await assert.rejects(bad({}, {}), /no matching key/);
  assert.equal(wrong, 1);
});
