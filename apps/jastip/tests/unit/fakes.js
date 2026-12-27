// Made-up settings, local signing keys and small stand-ins for the database
// and Discord, for the unit tests. No real member data: every account ID,
// name, number and address here is invented, and every host is on the
// reserved .test domain. The city list is the real data/cities.tsv
// (GeoNames, public). tests/db checks the real SQL.
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';

import { createVerifiers } from '../../server/auth.js';
import { loadCities } from '../../server/cities.js';
import { addDays, irishToday } from '../../web/rules.js';

export const SETTINGS = Object.freeze({
  port: 8080,
  logtoEndpoint: 'http://sso.example.test',
  issuer: 'http://sso.example.test/oidc',
  jwksUrl: 'http://sso.example.test/oidc/jwks',
  appId: 'jastipapp001',
  resource: 'http://platform.example.test/apps',
  reviewResource: 'http://jastip.example.test/api',
  publicUrl: 'http://jastip.example.test',
  platformUrl: 'http://platform.example.test',
  database: Object.freeze({ host: 'db.example.test', port: 5432, user: 'ppi_jastip', password: 'made-up', database: 'logto', ssl: false }),
  discordUrl: 'http://discord.example.test/api/webhooks/123/fake-token',
});

const logto = await generateKeyPair('ES384');
const logtoJwk = { ...(await exportJWK(logto.publicKey)), kid: 'k1', alg: 'ES384' };
export const keySet = createLocalJWKSet({ keys: [logtoJwk] });

/** A signed member access token (app:jastip); `claims` override the defaults. */
export async function token(sub = 'fake-member-1', claims = {}, header = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: SETTINGS.issuer,
    aud: SETTINGS.resource,
    sub,
    iat: now,
    exp: now + 600,
    client_id: SETTINGS.appId,
    scope: 'app:jastip',
    ...claims,
  })
    .setProtectedHeader({ alg: 'ES384', typ: 'at+jwt', kid: 'k1', ...header })
    .sign(logto.privateKey);
}

/** A board member's review token. */
export const reviewToken = (sub = 'fake-board-1', claims = {}) => token(sub, { aud: SETTINGS.reviewResource, scope: 'jastip:review', ...claims });

export const verify = createVerifiers(SETTINGS, keySet);

/** The real city list (GeoNames). */
export const cities = loadCities(new URL('../../data/cities.tsv', import.meta.url));

/** GeoNames IDs used in the tests. */
export const CITY = Object.freeze({
  dublin: 2964574, cork: 2965140, galway: 2964180, jakarta: 1642911, surabaya: 1625822, belfast: 2655984, london: 2643743,
});

/** Days from today in Ireland, as YYYY-MM-DD. */
export const day = (n) => addDays(irishToday(), n);

/** A complete post as the page sends it (made-up contact). */
export const FIELDS = Object.freeze({
  from: CITY.dublin,
  to: CITY.jakarta,
  receiveBy: day(10),
  handover: day(20),
  fee: { amount: '12,50', currency: 'EUR', unit: 'kg' },
  maxKg: '10',
  leftKg: '',
  details: 'Bisa bawa makanan kering dan buku. Contoh rekaan.',
  whatsapp: '+353 87 000 0001',
  email: '',
});

const city = (id) => {
  const c = cities.get(id);
  return { id: c.id, name: c.name, country: c.country };
};

/** One's own post as GET /api/posts/<id> returns it. */
export function ownPost(changes = {}) {
  return {
    id: 7,
    rev: 2,
    status: 'draft',
    from: city(CITY.dublin),
    to: city(CITY.jakarta),
    receiveBy: day(10),
    handover: day(20),
    fee: { amount: 12.5, currency: 'EUR', unit: 'kg' },
    maxKg: 10,
    leftKg: 10,
    details: 'Contoh rekaan.',
    whatsapp: '+353870000001',
    email: null,
    ...changes,
  };
}

/** A database stand-in: records calls; `answers` replace methods. */
export function stubStore(answers = {}) {
  const calls = [];
  const base = {
    whoami: async () => ({ name: 'Anggota Contoh' }),
    myPosts: async () => [],
    myPost: async (account, id) => ownPost({ id }),
    createPost: async () => 7,
    savePost: async (account, id, rev) => rev + 1,
    setLeft: async () => 3,
    submit: async (account, id, rev) => rev + 1,
    withdraw: async () => 4,
    close: async () => {},
    remove: async () => {},
    market: async () => [],
    marketPost: async (account, id) => ({ id, status: 'approved' }),
    reveal: async () => ({ name: 'Anggota Contoh', whatsapp: '+353870000001', email: null }),
    report: async () => {},
    reviewList: async () => ({ waiting: [], reported: [], changed: [] }),
    reviewPost: async (account, id) => ({ id, status: 'submitted' }),
    decide: async () => {},
    takedown: async () => {},
    handleReports: async () => 1,
    seenChanges: async () => {},
  };
  const store = {};
  for (const [name, fn] of Object.entries({ ...base, ...answers })) {
    store[name] = async (...args) => {
      calls.push([name, ...args]);
      return fn(...args);
    };
  }
  store.calls = calls;
  store.called = (name) => calls.filter((c) => c[0] === name);
  return store;
}

/** Logs in memory. */
export function logs() {
  const lines = [];
  const log = (event, fields = {}) => { lines.push({ event, ...fields }); };
  log.lines = lines;
  return log;
}
