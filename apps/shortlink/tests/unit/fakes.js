// Made-up settings, a local signing key and an in-memory store for the unit
// tests. No real member data: every account ID, code and link here is
// invented.
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';

import { createVerifier } from '../../server/auth.js';
import { DAILY_LIMIT } from '../../server/store.js';

export const SETTINGS = Object.freeze({
  port: 8080,
  logtoEndpoint: 'http://sso.example.test',
  issuer: 'http://sso.example.test/oidc',
  jwksUrl: 'http://sso.example.test/oidc/jwks',
  appId: 'shortlinkapp01',
  resource: 'http://platform.example.test/apps',
  publicUrl: 'http://s.example.test',
  publicHost: 's.example.test',
  platformUrl: 'http://platform.example.test',
  database: Object.freeze({ host: 'db.example.test', port: 5432, user: 'ppi_shortlink', password: 'made-up', database: 'logto', ssl: false }),
});

const { publicKey, privateKey } = await generateKeyPair('ES384');
const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES384' };
export const keySet = createLocalJWKSet({ keys: [jwk] });

/** A signed access token; `claims` override the good defaults. */
export async function token(sub = 'fakemember01', claims = {}, header = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: SETTINGS.issuer,
    aud: SETTINGS.resource,
    sub,
    iat: now,
    exp: now + 600,
    client_id: SETTINGS.appId,
    scope: 'app:shortlink',
    ...claims,
  })
    .setProtectedHeader({ alg: 'ES384', typ: 'at+jwt', kid: 'k1', ...header })
    .sign(privateKey);
}

export const verify = createVerifier(SETTINGS, keySet);

/**
 * The store's behaviour in memory, as apps/sso/sql/shortlink.sql makes the
 * database behave: a deleted link keeps only its code (never given out
 * again), a disabled link does not redirect, DAILY_LIMIT per 24 hours.
 */
export function fakeStore(now = () => Date.now()) {
  const rows = new Map();
  const live = (r) => r && r.target !== null;
  const view = (r) => ({ code: r.code, target: r.target, createdAt: new Date(r.createdAt), clicks: r.clicks, disabled: r.disabledAt !== null });
  return {
    rows,
    add(code, target, creatorId, { createdAt = now(), clicks = 0, disabledAt = null } = {}) {
      rows.set(code, { code, target, creatorId, createdAt, clicks, disabledAt });
    },
    async follow(code) {
      const r = rows.get(code);
      if (!live(r) || r.disabledAt !== null) return null;
      r.clicks += 1;
      return r.target;
    },
    async peek(code) {
      const r = rows.get(code);
      return live(r) && r.disabledAt === null ? r.target : null;
    },
    async list(creatorId) {
      return [...rows.values()].filter((r) => live(r) && r.creatorId === creatorId)
        .sort((a, b) => b.createdAt - a.createdAt).map(view);
    },
    async create(creatorId, code, target) {
      const recent = [...rows.values()].filter((r) => r.creatorId === creatorId && live(r) && r.createdAt > now() - 86_400_000);
      if (recent.length >= DAILY_LIMIT) return { result: 'limit' };
      if (rows.has(code)) return { result: 'taken' };
      this.add(code, target, creatorId);
      return { result: 'ok', link: view(rows.get(code)) };
    },
    async remove(creatorId, code) {
      const r = rows.get(code);
      if (!live(r) || r.creatorId !== creatorId) return false;
      rows.set(code, { code, target: null, creatorId: null, createdAt: null, clicks: null, disabledAt: null });
      return true;
    },
    async end() {},
  };
}
