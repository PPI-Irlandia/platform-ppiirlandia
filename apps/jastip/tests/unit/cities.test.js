// The city list (data/cities.tsv, GeoNames CC BY 4.0) and its search.
import assert from 'node:assert/strict';
import test from 'node:test';

import { fold, MAX_RESULTS, parseCities } from '../../server/cities.js';
import { cities, CITY } from './fakes.js';

test('the list: big enough, Irish and Indonesian cities in it', () => {
  assert.ok(cities.size > 20_000);
  assert.deepEqual(cities.get(CITY.dublin), { id: CITY.dublin, name: 'Dublin', country: 'IE', region: 'Leinster' });
  assert.equal(cities.get(CITY.belfast).country, 'GB', 'Belfast is abroad');
  assert.equal(cities.get(1), null);
  assert.ok(Object.isFrozen(cities.get(CITY.cork)));
});

test('search: by the start of the name or of a later word, biggest first, accents ignored', () => {
  assert.deepEqual(cities.search('co').length, MAX_RESULTS);
  assert.equal(cities.search('cork')[0].id, CITY.cork);
  assert.equal(cities.search('CORK')[0].id, CITY.cork);
  assert.equal(cities.search('jakar')[0].id, CITY.jakarta);
  assert.equal(cities.search('sao paulo')[0].name, 'São Paulo');
  assert.equal(cities.search('são')[0].name, 'São Paulo');
  assert.ok(cities.search('paulo').some((c) => c.name === 'São Paulo'), 'a later word');
  assert.deepEqual(cities.search('d'), [], 'at least 2 letters');
  assert.deepEqual(cities.search('  '), []);
  assert.deepEqual(cities.search('zzzzqq'), []);
  assert.equal(fold(' Córk '), 'cork');
});

test('a broken file stops the start', () => {
  const line = (id, name = 'Kota') => `${id}\t${name}\t${name}\tIE\tLeinster\t1000`;
  const good = Array.from({ length: 1000 }, (_, i) => line(i + 1)).join('\n');
  assert.equal(parseCities(good).size, 1000);
  assert.throws(() => parseCities(good.split('\n').slice(0, 999).join('\n')), /too short/);
  assert.throws(() => parseCities(`${good}\n${line(1)}`), /wrong line/, 'a repeated ID');
  assert.throws(() => parseCities(`${good}\n${line(5000, 'A\u0007B')}`), /wrong line/);
  assert.throws(() => parseCities(`${good}\n5000\tX\tX\tie\t\t1`), /wrong line/);
  assert.throws(() => parseCities(`${good}\n5000\tX\tX\tIE`), /wrong line/);
});
