// Made-up settings, a local signing key and an in-memory store for the unit
// tests. No real member data: every account ID, name, address and text here
// is invented, and every address is on the reserved .test domain.
import { randomUUID } from 'node:crypto';

import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';

import { createVerifier } from '../../server/auth.js';

export const STOP_KEY = Buffer.alloc(32, 7);

export const SETTINGS = Object.freeze({
  port: 8080,
  logtoEndpoint: 'http://sso.example.test',
  issuer: 'http://sso.example.test/oidc',
  jwksUrl: 'http://sso.example.test/oidc/jwks',
  appId: 'blastapp0001',
  resource: 'http://platform.example.test/apps',
  publicUrl: 'http://blast.example.test',
  platformUrl: 'http://platform.example.test',
  database: Object.freeze({ host: 'db.example.test', port: 5432, user: 'ppi_blast', password: 'made-up', database: 'logto', ssl: false }),
  smtp: Object.freeze({ host: '127.0.0.1', port: 2525, requireTLS: false, user: 'fake-login@example.test', pass: 'fake-smtp-key' }),
  stopKey: STOP_KEY,
});

const { publicKey, privateKey } = await generateKeyPair('ES384');
const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES384' };
export const keySet = createLocalJWKSet({ keys: [jwk] });

/** A signed access token; `claims` override the good defaults. */
export async function token(sub = 'fakeboard01', claims = {}, header = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: SETTINGS.issuer,
    aud: SETTINGS.resource,
    sub,
    iat: now,
    exp: now + 600,
    client_id: SETTINGS.appId,
    scope: 'app:blast',
    ...claims,
  })
    .setProtectedHeader({ alg: 'ES384', typ: 'at+jwt', kid: 'k1', ...header })
    .sign(privateKey);
}

export const verify = createVerifier(SETTINGS, keySet);

/** Made-up accounts: id -> { name, email }. */
export const ACCOUNTS = Object.freeze({
  fakeboard01: { name: 'Pengurus Contoh', email: 'pengurus@example.test' },
  fakeit00001: { name: 'Tim IT Contoh', email: null },
});

/** Made-up active members (blast.active_members): one without a name, one with
 * HTML, one with a comma, one with only the role it. */
export const MEMBERS = Object.freeze([
  { name: 'Ani Contoh', email: 'Ani@Example.test', kind: 'student' },
  { name: 'Budi <b>Contoh</b>', email: 'budi@example.test', kind: 'alumni' },
  { name: 'Contoh, Citra', email: 'citra@example.test', kind: 'alumni' },
  { name: null, email: 'dewi@example.test', kind: 'student' },
  { name: 'Eka Contoh', email: 'eka@example.test', kind: null },
]);

/** Good email content, as the editor sends it. */
export const EMAIL = Object.freeze({
  subject: 'Undangan Contoh',
  template: 'event',
  content: [{ type: 'p', content: [{ text: 'Halo semua, ini email contoh.' }] }],
});

const refused = (code) => Object.assign(new Error(`fake ${code}`), { code });

/**
 * The store (server/store.js) in memory, behaving like the blast functions
 * of apps/sso/sql/blast.sql: versions, states, the stop list, today's limit
 * of 200, claims and reports. tests/db checks the real SQL.
 */
export function fakeStore({ limit = 200, accounts = ACCOUNTS, members = MEMBERS } = {}) {
  const blasts = new Map();
  const stopList = new Set();
  let used = 0;
  let nextId = 1;
  const calls = [];
  /** The log of the member list: account IDs. */
  const opens = [];

  const check = (account) => {
    if (!accounts[account]) throw refused('BL003');
  };
  const recount = (b) => {
    const c = { total: b.recipients.length, waiting: 0, sending: 0, sent: 0, failed: 0, uncertain: 0, skipped: 0, stopped: 0 };
    for (const r of b.recipients) c[r.status] += 1;
    if (b.status === 'confirmed' && !b.finishedAt && c.waiting + c.sending + c.failed + c.uncertain === 0) b.finishedAt = new Date().toISOString();
    b.counts = { ...c };
    return { ...c, finished: Boolean(b.finishedAt) };
  };
  const sending = (id) => {
    const b = blasts.get(id);
    if (!b || b.status !== 'confirmed' || b.finishedAt) throw refused('BL001');
    return b;
  };
  const stopNow = (b) => {
    for (const r of b.recipients) if (r.status === 'waiting' && stopList.has(r.f)) r.status = 'stopped';
  };
  const summary = (b) => ({
    id: b.id, status: b.status, version: b.version, subject: b.subject, template: b.template, senderName: b.senderName,
    createdAt: b.createdAt, updatedAt: b.updatedAt, startedAt: b.startedAt, lastSentAt: b.lastSentAt, finishedAt: b.finishedAt,
    addressesDeletedAt: null, counts: { ...b.counts },
  });

  const store = {
    calls,
    opens,
    blasts,
    stopList,
    get used() { return used; },
    set used(n) { used = n; },
    end: async () => {},
    quota: async () => ({ day: '2026-12-26', used, limit }),
    async whoami(account) {
      check(account);
      return { ...accounts[account] };
    },
    stopCount: async () => stopList.size,
    list: async () => [...blasts.values()].reverse().map(summary),
    async get(id) {
      const b = blasts.get(id);
      if (!b) return null;
      const blast = { ...summary(b), content: structuredClone(b.content) };
      if (b.status === 'draft') blast.recipients = b.recipients.map((r) => ({ address: r.a, name: r.name })).sort((x, y) => (x.address < y.address ? -1 : 1));
      else blast.problems = b.recipients.filter((r) => ['failed', 'uncertain'].includes(r.status)).map((r) => ({ address: r.a, status: r.status, error: r.error }));
      return blast;
    },
    async content(id) {
      const b = blasts.get(id);
      return b && b.status === 'confirmed' ? { subject: b.subject, template: b.template, content: structuredClone(b.content) } : null;
    },
    async saveDraft(account, id, version, { subject, template, content }, recipients) {
      check(account);
      calls.push(['saveDraft', account, id, version, recipients]);
      if (recipients.some((r) => !/^[0-9a-f]{64}$/.test(r.f) || r.n === '' || r.n === null)) throw refused('BL006');
      let b;
      if (id === null) {
        b = { id: nextId++, status: 'draft', version: 1, createdAt: new Date().toISOString(), senderName: null, startedAt: null, lastSentAt: null, finishedAt: null };
        blasts.set(b.id, b);
      } else {
        b = blasts.get(id);
        if (!b || b.status !== 'draft') throw refused('BL001');
        if (b.version !== version) throw refused('BL002');
        b.version += 1;
      }
      Object.assign(b, { subject, template, content: structuredClone(content), updatedAt: new Date().toISOString() });
      b.recipients = recipients.map((r) => ({ a: r.a, f: r.f, name: r.n ?? null, status: 'waiting', error: null, claim: null }));
      recount(b);
      return { id: b.id, version: b.version };
    },
    async deleteDraft(account, id, version) {
      check(account);
      const b = blasts.get(id);
      if (!b || b.status !== 'draft') throw refused('BL001');
      if (b.version !== version) throw refused('BL002');
      blasts.delete(id);
    },
    async stoppedIn(account, id) {
      check(account);
      return (blasts.get(id)?.recipients ?? []).filter((r) => stopList.has(r.f)).length;
    },
    async confirm(account, id, version, count) {
      check(account);
      const b = blasts.get(id);
      if (!b || b.status !== 'draft') throw refused('BL001');
      if (b.version !== version) throw refused('BL002');
      stopNow(b);
      const n = b.recipients.filter((r) => r.status === 'waiting').length;
      if (n === 0 || n !== count) throw refused('BL004');
      Object.assign(b, { status: 'confirmed', startedAt: new Date().toISOString(), senderName: accounts[account].name ?? '(tanpa nama)' });
      return recount(b);
    },
    async claim(account, id, max) {
      check(account);
      calls.push(['claim', id, max]);
      if (!(max >= 1 && max <= 10)) throw refused('BL006');
      const b = sending(id);
      stopNow(b);
      const waiting = b.recipients.filter((r) => r.status === 'waiting').sort((x, y) => (x.a < y.a ? -1 : 1));
      const left = limit - used;
      const n = Math.min(max, left, waiting.length);
      const claim = n > 0 ? randomUUID() : null;
      for (const r of waiting.slice(0, n)) Object.assign(r, { status: 'sending', claim, error: null });
      used += n;
      return {
        claim,
        addresses: waiting.slice(0, n).map((r) => r.a),
        names: Object.fromEntries(waiting.slice(0, n).filter((r) => r.name !== null).map((r) => [r.a, r.name])),
        quotaLeft: left - n,
        reason: n > 0 ? 'ok' : waiting.length > 0 ? 'quota' : 'done',
        counts: recount(b),
      };
    },
    async report(account, id, claim, results) {
      check(account);
      calls.push(['report', id, claim, results]);
      if (!claim || results.length > 10 || results.some((r) => !['sent', 'failed', 'uncertain', 'release'].includes(r.s) || (r.e !== null && !/^[a-z0-9-]{1,24}$/.test(r.e)))) throw refused('BL006');
      const b = blasts.get(id);
      if (!b || b.status !== 'confirmed') throw refused('BL001');
      for (const result of results) {
        const r = b.recipients.find((x) => x.a === result.a && x.claim === claim && x.status === 'sending');
        if (!r) continue;
        if (result.s === 'release') {
          Object.assign(r, { status: 'waiting', claim: null, error: null });
          used = Math.max(used - 1, 0);
        } else {
          Object.assign(r, { status: result.s, error: result.s === 'sent' ? null : result.e });
          if (result.s === 'sent') b.lastSentAt = new Date().toISOString();
        }
      }
      return recount(b);
    },
    async retryFailed(account, id) {
      check(account);
      const b = sending(id);
      for (const r of b.recipients) if (r.status === 'failed') Object.assign(r, { status: 'waiting', claim: null, error: null });
      return recount(b);
    },
    async skip(account, id, status) {
      check(account);
      const b = sending(id);
      for (const r of b.recipients) if (r.status === status) r.status = 'skipped';
      return recount(b);
    },
    async activeMembers(account) {
      check(account);
      opens.push(account);
      return structuredClone([...members]);
    },
    async stopsAmong(account, prints) {
      check(account);
      return prints.filter((f) => stopList.has(f));
    },
    async useQuota(account) {
      check(account);
      if (limit - used < 1) throw refused('BL005');
      used += 1;
      return limit - used;
    },
    async stopAdd(account, fp) {
      check(account);
      const key = fp.toString('hex');
      if (stopList.has(key)) return false;
      stopList.add(key);
      return true;
    },
    async stopRemove(account, fp) {
      check(account);
      return stopList.delete(fp.toString('hex'));
    },
    async stopHas(account, fp) {
      check(account);
      return stopList.has(fp.toString('hex'));
    },
  };
  return store;
}

/**
 * A mailer (server/mailer.js) that hands every message to `decide(to)`:
 * 'sent' (default), 'failed:550', 'uncertain', or 'down' (the server cannot
 * be reached: the whole batch is released).
 */
export function fakeMailer(decide = () => 'sent') {
  const sent = [];
  return {
    sent,
    async sendAll(messages) {
      const results = [];
      for (let i = 0; i < messages.length; i += 1) {
        const { to, raw } = messages[i];
        const what = decide(to);
        if (what === 'down') {
          return { unavailable: true, results: messages.map((m) => ({ to: m.to, status: 'release', error: null })) };
        }
        sent.push({ to, raw: raw.toString('utf8') });
        if (what === 'sent') results.push({ to, status: 'sent', error: null });
        else if (what.startsWith('failed:')) results.push({ to, status: 'failed', error: `smtp-${what.slice(7)}` });
        else {
          results.push({ to, status: 'uncertain', error: 'timeout' });
          for (const m of messages.slice(i + 1)) results.push({ to: m.to, status: 'release', error: null });
          break;
        }
      }
      return { unavailable: false, results };
    },
  };
}
