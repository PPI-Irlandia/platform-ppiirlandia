// The token checks: a member's writing token (app:artikel on the platform's
// apps resource), a board member's review token (artikel:review on this
// app's own resource) and the clean-up job's GitHub token. Local signing
// keys stand in for Logto and GitHub; made-up accounts only.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AuthError, bearerToken, CLEANUP_WORKFLOW, REVIEW_PERMISSION, WRITE_PERMISSION, waitForKeys,
} from '../../server/auth.js';
import { jobToken, reviewToken, SETTINGS, token, verify, verifyJob } from './fakes.js';

const kinds = (check, t) => check(t).then(() => 'ok', (error) => {
  assert.ok(error instanceof AuthError);
  return error.kind;
});

test('bearerToken: only "Bearer <a JWT>"', () => {
  assert.equal(bearerToken('Bearer a.b.c'), 'a.b.c');
  for (const [header, kind] of [[undefined, 'missing'], ['', 'missing'], ['Basic a.b.c', 'invalid'], ['Bearer a.b', 'invalid'], ['Bearer  a.b.c', 'invalid'], ['bearer a.b.c', 'invalid'], [`Bearer ${'a'.repeat(9000)}.b.c`, 'invalid']]) {
    assert.throws(() => bearerToken(header), (error) => error instanceof AuthError && error.kind === kind, String(header).slice(0, 30));
  }
  assert.deepEqual([WRITE_PERMISSION, REVIEW_PERMISSION], ['app:artikel', 'artikel:review']);
});

test('the writing token: every member role has app:artikel; everything else is refused', async () => {
  assert.equal((await verify.write(await token())).sub, 'fake-writer-1');
  assert.equal((await verify.write(await token('x', { scope: 'app:pdf app:artikel app:qr' }))).sub, 'x');
  const now = Math.floor(Date.now() / 1000);
  assert.equal(await kinds(verify.write, await token('x', { client_id: 'blastapp0001' })), 'invalid', 'another app');
  assert.equal(await kinds(verify.write, await token('x', { exp: now - 60 })), 'invalid', 'expired');
  assert.equal(await kinds(verify.write, await token('x', { aud: SETTINGS.reviewResource })), 'invalid', 'the review audience');
  assert.equal(await kinds(verify.write, await token('x', { iss: 'http://evil.example.test/oidc' })), 'invalid', 'issuer');
  assert.equal(await kinds(verify.write, await token('x', {}, { typ: 'JWT' })), 'invalid', 'an ID token');
  assert.equal(await kinds(verify.write, await token('', {})), 'invalid', 'no subject');
  const [, payload] = (await token()).split('.');
  const hs = `${Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'at+jwt', kid: 'k1' })).toString('base64url')}.${payload}.c2ln`;
  assert.equal(await kinds(verify.write, hs), 'invalid', 'HS256');
  assert.equal(await kinds(verify.write, `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'at+jwt' })).toString('base64url')}.${payload}.`), 'invalid', 'none');
  for (const scope of ['', 'app:pdf', 'app:artikelx', 'xapp:artikel', 'artikel:review']) {
    assert.equal(await kinds(verify.write, await token('x', { scope })), 'forbidden', scope);
  }
});

test('the review token: board only (artikel:review on the app\'s own resource)', async () => {
  assert.equal((await verify.review(await reviewToken())).sub, 'fake-board-1');
  // A writing token is never a review token, whatever its scope says.
  assert.equal(await kinds(verify.review, await token('x', { scope: 'artikel:review' })), 'invalid', 'the apps audience');
  for (const scope of ['', 'app:artikel', 'artikel:reviewx', 'artikel:revie']) {
    assert.equal(await kinds(verify.review, await reviewToken('x', { scope })), 'forbidden', scope);
  }
  assert.equal(await kinds(verify.review, await reviewToken('x', { client_id: 'platformapp1' })), 'invalid', 'another app');
});

test('the clean-up job token: the scheduled or started workflow on main of this repo only', async () => {
  assert.equal((await verifyJob(await jobToken())).repository, 'PPI-Irlandia/platform-ppiirlandia');
  assert.equal(await kinds(verifyJob, await jobToken({ event_name: 'workflow_dispatch' })), 'ok');
  assert.equal(CLEANUP_WORKFLOW, 'PPI-Irlandia/platform-ppiirlandia/.github/workflows/artikel-cleanup.yml@refs/heads/main');
  for (const [claims, label] of [
    [{ repository: 'someone/fork' }, 'a fork'],
    [{ ref: 'refs/heads/feat/x' }, 'another branch'],
    [{ workflow_ref: 'PPI-Irlandia/platform-ppiirlandia/.github/workflows/artikel-ci.yml@refs/heads/main' }, 'another workflow'],
    [{ workflow_ref: 'PPI-Irlandia/platform-ppiirlandia/.github/workflows/artikel-cleanup.yml@refs/heads/feat/x' }, 'the workflow on a branch'],
    [{ event_name: 'pull_request' }, 'a pull request'],
    [{ event_name: 'push' }, 'a push'],
  ]) {
    assert.equal(await kinds(verifyJob, await jobToken(claims)), 'forbidden', label);
  }
  const now = Math.floor(Date.now() / 1000);
  assert.equal(await kinds(verifyJob, await jobToken({ aud: 'https://other.example.test' })), 'invalid', 'audience');
  assert.equal(await kinds(verifyJob, await jobToken({ iss: 'https://evil.example.test' })), 'invalid', 'issuer');
  assert.equal(await kinds(verifyJob, await jobToken({ iat: now - 3600, exp: now + 300 })), 'invalid', 'older than 15 minutes');
  // A member's token is not a job token.
  assert.equal(await kinds(verifyJob, await token()), 'invalid', 'a member token');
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
