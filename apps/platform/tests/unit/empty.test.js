// The "no apps" message (privacy notice v1.2, part E) depends on roles only.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { emptyMessage } from '../../web/empty.js';

test('no role: E1 (waiting for IT)', () => {
  assert.equal(emptyMessage([]), 'e1');
});

test('a role but no apps: E2', () => {
  assert.equal(emptyMessage(['alumni-network']), 'e2');
  assert.equal(emptyMessage(['student', 'board']), 'e2');
});

test('no role list from the SSO: neither message', () => {
  for (const roles of [undefined, null, 'student', {}, [1], [null]]) {
    assert.equal(emptyMessage(roles), null, JSON.stringify(roles));
  }
});
