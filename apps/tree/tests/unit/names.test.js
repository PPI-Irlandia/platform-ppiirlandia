// The system names in server/names.js and in apps/sso/sql/tree.sql (between
// the markers) must be the same list: the app refuses them and the database
// keeps them taken.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { SYSTEM_NAMES } from '../../server/names.js';
import { checkName } from '../../web/rules.js';

const sql = readFileSync(new URL('../../../sso/sql/tree.sql', import.meta.url), 'utf8');

test('SYSTEM_NAMES equals the list in tree.sql', () => {
  const block = /-- system-names-start\n([\s\S]*?)-- system-names-end/.exec(sql);
  assert.ok(block, 'markers in tree.sql');
  const inSql = [...block[1].matchAll(/\('([a-z0-9-]+)'\)/g)].map((m) => m[1]);
  assert.deepEqual([...inSql].sort(), [...SYSTEM_NAMES].sort());
  assert.equal(new Set(inSql).size, inSql.length, 'no name twice');
});

test('every system name is a valid name (else it would need no entry)', () => {
  for (const name of SYSTEM_NAMES) assert.ok(checkName(name).ok, name);
});

test('the paths the app serves are system names or can never be names', () => {
  for (const path of ['callback', 'api', 'brand', 'config']) assert.ok(SYSTEM_NAMES.has(path), path);
  for (const path of ['go', 'app.js', 'style.css', 'page.css', 'config.json']) assert.equal(checkName(path).ok, false, path);
});
