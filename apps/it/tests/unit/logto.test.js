// The Management API limits of the IT panel (MEM-15), with a fake Logto.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ALLOWED, LogtoAdmin, LogtoError } from '../../server/logto.js';

const ROLES = [
  { id: 'rolestudent1', name: 'student', type: 'User' },
  { id: 'rolealumni01', name: 'alumni', type: 'User' },
  { id: 'rolenetwork1', name: 'alumni-network', type: 'User' },
  { id: 'roleit000001', name: 'it', type: 'User' },
  { id: 'roleboard001', name: 'board', type: 'User' },
];

/** A fake Logto that records every request. `answers`: path -> [status, body]. */
function fakeLogto(answers = {}) {
  const calls = [];
  let tokens = 0;
  async function fetchImpl(url, init) {
    const { pathname, search } = new URL(url);
    if (pathname === '/oidc/token') {
      tokens += 1;
      return Response.json({ access_token: `fake-token-${tokens}`, expires_in: 3600 });
    }
    const path = pathname.replace(/^\/api/, '') + search;
    calls.push([init.method, path, init.body ? JSON.parse(init.body) : undefined]);
    if (path.startsWith('/roles?type=User')) return Response.json(ROLES);
    const [status, body] = answers[path] ?? [200, []];
    return status === 204 ? new Response(null, { status }) : Response.json(body, { status });
  }
  const admin = new LogtoAdmin({ endpoint: 'https://sso.example.com', appId: 'fakem2mapp0001', appSecret: 'fake-secret-0123456789', fetchImpl, wakeMs: 0, retryMs: 0 });
  return { admin, calls, tokens: () => tokens };
}

test('only the allowed requests go out', async () => {
  const { admin, calls } = fakeLogto();
  for (const [method, path] of [
    ['DELETE', '/users/fakeuser0001'],
    ['PATCH', '/users/fakeuser0001'],
    ['PATCH', '/users/fakeuser0001/custom-data'],
    ['DELETE', '/users/fakeuser0001/mfa-verifications/x'],
    ['POST', '/roles'],
    ['GET', '/applications'],
    ['GET', '/users/fakeuser0001/../applications'],
  ]) {
    await assert.rejects(admin.call(method, path), (e) => e instanceof LogtoError && e.kind === 'refused', `${method} ${path}`);
  }
  assert.equal(calls.length, 0);
  assert.ok(ALLOWED.every(([m]) => ['GET', 'POST', 'DELETE'].includes(m)));
});

test('it and board can never be given or taken', async () => {
  const { admin, calls } = fakeLogto();
  for (const role of ['it', 'board', 'admin']) {
    await assert.rejects(admin.addRole('fakeuser0001', role), (e) => e.kind === 'refused');
    await assert.rejects(admin.removeRole('fakeuser0001', role), (e) => e.kind === 'refused');
  }
  assert.equal(calls.length, 0);
});

test('managed roles are looked up by name and changed one at a time', async () => {
  const { admin, calls } = fakeLogto({ '/users/fakeuser0001/roles': [201, {}], '/users/fakeuser0001/roles/rolealumni01': [204] });
  await admin.addRole('fakeuser0001', 'student');
  await admin.removeRole('fakeuser0001', 'alumni');
  assert.deepEqual(calls.filter(([m]) => m !== 'GET'), [
    ['POST', '/users/fakeuser0001/roles', { roleIds: ['rolestudent1'] }],
    ['DELETE', '/users/fakeuser0001/roles/rolealumni01', undefined],
  ]);
});

test('only an authenticator app counts as two-step sign-in', async () => {
  const { admin } = fakeLogto({
    '/users/fakeuser0001/mfa-verifications': [200, [{ id: 'a', type: 'WebAuthn' }, { id: 'b', type: 'BackupCode' }]],
    '/users/fakeuser0002/mfa-verifications': [200, [{ id: 'c', type: 'Totp' }]],
  });
  assert.equal(await admin.hasAuthenticator('fakeuser0001'), false);
  assert.equal(await admin.hasAuthenticator('fakeuser0002'), true);
  assert.equal(await admin.hasAuthenticator('bad/id'), false);
});

test('a missing account has no roles; only name and email are kept', async () => {
  const { admin } = fakeLogto({
    '/users/gone00000001/roles?page=1&page_size=100': [404, { code: 'entity.not_found' }],
    '/users/fakeuser0001': [200, { id: 'fakeuser0001', name: 'Fake', primaryEmail: 'fake@tcd.ie', primaryPhone: '+353000', customData: { x: 1 }, createdAt: 1 }],
  });
  assert.equal(await admin.rolesOf('gone00000001'), null);
  assert.deepEqual(await admin.user('fakeuser0001'), { id: 'fakeuser0001', name: 'Fake', email: 'fake@tcd.ie', createdAt: 1 });
});

test('customData: only what the sign-up reader makes of it, never the rest', async () => {
  const account = { id: 'fakeuser0001', name: 'Fake', primaryEmail: 'fake@tcd.ie', customData: { x: 1, phone: '+353000' }, createdAt: 1 };
  const { admin } = fakeLogto({ '/users/fakeuser0001': [200, account], '/users?page=1&page_size=100': [200, [account]] });
  const read = (customData) => ({ x: customData.x });
  const expected = { id: 'fakeuser0001', name: 'Fake', email: 'fake@tcd.ie', createdAt: 1, signup: { x: 1 } };
  assert.deepEqual(await admin.user('fakeuser0001', read), expected);
  assert.deepEqual(await admin.users(read), [expected]);
  assert.deepEqual(Object.keys((await admin.users())[0]), ['id', 'name', 'email', 'createdAt']);
});

test('the machine-to-machine token is reused', async () => {
  const { admin, tokens } = fakeLogto();
  await admin.hasAuthenticator('fakeuser0001');
  await admin.hasAuthenticator('fakeuser0002');
  assert.equal(tokens(), 1);
});

test('errors name the route, never the account', async () => {
  const { admin } = fakeLogto({ '/users/fakeuser0001/mfa-verifications': [500, { code: 'oops' }] });
  await assert.rejects(admin.hasAuthenticator('fakeuser0001'), (e) => e.kind === 'failed' && !e.message.includes('fakeuser0001') && e.message.includes('/users/:id/'));
});
