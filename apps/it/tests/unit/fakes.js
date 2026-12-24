// Made-up people and an in-memory Neon and Logto for the unit tests. No real
// member data (MEM-13): every name and address here is invented.
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';

import { createVerifier } from '../../server/auth.js';
import { MANAGED_ROLES, PROTECTED_ROLES } from '../../server/logto.js';
import { createPanel } from '../../server/panel.js';
import { CommitError } from '../../server/store.js';

export const SETTINGS = Object.freeze({
  port: 8080,
  logtoEndpoint: 'http://sso.example.test',
  issuer: 'http://sso.example.test/oidc',
  jwksUrl: 'http://sso.example.test/oidc/jwks',
  appId: 'itpanelapp01',
  resource: 'http://it.example.test/api',
  publicUrl: 'http://it.example.test',
  platformUrl: 'http://platform.example.test',
});

export const DOMAINS = ['tcd.ie', 'ucd.ie'];

const { publicKey, privateKey } = await generateKeyPair('ES384');
const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES384' };
export const keySet = createLocalJWKSet({ keys: [jwk] });

/** A signed access token; `claims` override the good defaults. */
export async function token(sub = 'itadmin00001', claims = {}, header = {}) {
  return new SignJWT({ client_id: SETTINGS.appId, scope: 'it:panel', acr: 'urn:logto:acr:mfa', ...claims })
    .setProtectedHeader({ alg: 'ES384', typ: 'at+jwt', kid: 'k1', ...header })
    .setIssuer(SETTINGS.issuer)
    .setAudience(SETTINGS.resource)
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(privateKey);
}

export const verify = createVerifier(SETTINGS, keySet);

const ROLE_NAMES = [...MANAGED_ROLES, ...PROTECTED_ROLES];

export class FakeLogto {
  constructor() {
    this.people = new Map(); // id -> { id, name, email, createdAt }
    this.roles = new Map(); // id -> Set of names
    this.totp = new Set();
    this.calls = [];
    this.failOn = null; // e.g. 'addRole'
    this.failOnce = false; // true: only the next such call fails
  }

  add(id, { name = `Fake ${id}`, email = `${id}@tcd.ie`, roles = [], totp = false, createdAt = Date.UTC(2026, 10, 1) } = {}) {
    this.people.set(id, { id, name, email, createdAt });
    this.roles.set(id, new Set(roles));
    if (totp) this.totp.add(id);
  }

  fail() {
    if (this.failOnce) this.failOn = null;
    throw Object.assign(new Error('fake Logto down'), { kind: 'unavailable' });
  }

  async rolesOf(id) { return this.people.has(id) ? [...this.roles.get(id)] : null; }

  async hasAuthenticator(id) { return this.totp.has(id); }

  async user(id) { return this.people.get(id) ?? null; }

  async users() { return [...this.people.values()]; }

  async roleMembers() {
    return new Map([...this.roles].filter(([, r]) => r.size).map(([id, r]) => [id, [...r].filter((x) => ROLE_NAMES.includes(x))]));
  }

  async addRole(id, name) {
    if (!MANAGED_ROLES.includes(name)) throw new Error('fake: not a managed role');
    this.calls.push(['add', id, name]);
    if (this.failOn === 'addRole') this.fail();
    this.roles.get(id).add(name);
  }

  async removeRole(id, name) {
    if (!MANAGED_ROLES.includes(name)) throw new Error('fake: not a managed role');
    this.calls.push(['remove', id, name]);
    if (this.failOn === 'removeRole') this.fail();
    this.roles.get(id).delete(name);
  }
}

/** ppi.members, ppi.member_corrections, ppi.member_consents,
 * ppi.it_changes and shortlink.links in memory, with the store's interface. A transaction works
 * on a copy that replaces the tables only when it succeeds. */
export class FakeStore {
  constructor() {
    this.tables = { members: new Map(), corrections: new Map(), consents: [], changes: [], links: new Map() };
    this.commitFails = false;
    this.clock = 0;
    this.signupAlerts = new Set(); // ppi.signup_alerts
    this.claimFails = false;
  }

  async claimSignupAlert(userId) {
    if (this.claimFails) throw Object.assign(new Error('fake Neon down'), { code: '57P01' });
    if (this.signupAlerts.has(userId)) return false;
    this.signupAlerts.add(userId);
    return true;
  }

  member(userId, extra = {}) {
    this.tables.members.set(userId, {
      userId,
      source: 'self_signup',
      verifiedAt: null,
      eligible: false,
      membershipType: null,
      override: false,
      university: 'Trinity College Dublin',
      studyLevel: 'master',
      expectedGraduation: '2027-09',
      programmeLength: '1_year_or_more',
      status: 'active',
      deleteAfter: null,
      createdAt: '2026-11-01T00:00:00.000Z',
      version: 'v0',
      ...extra,
    });
  }

  correction(id, userId, field, proposed) {
    this.tables.corrections.set(id, { id, userId, field, proposed, requestedAt: '2026-12-01T00:00:00.000Z', decidedAt: null, accepted: null });
  }

  /** A short link; target null is a deleted link (only the code kept). */
  link(code, extra = {}) {
    this.tables.links.set(code, {
      code,
      target: `https://example.com/${code}`,
      creatorId: null,
      createdAt: `2026-12-${String(this.tables.links.size + 1).padStart(2, '0')}T10:00:00.000Z`,
      clicks: 0,
      disabledAt: null,
      disabledReason: null,
      ...extra,
    });
  }

  async links({ q = '' } = {}) {
    const needle = q.toLowerCase();
    return [...this.tables.links.values()]
      .filter((l) => l.target !== null && (!needle || l.code.includes(needle) || l.target.toLowerCase().includes(needle)))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((l) => ({ ...l }));
  }

  consent(userId, given) {
    this.tables.consents.push({ userId, choice: 'alumniNetwork', given, recordedAt: this.tables.consents.length });
  }

  async pendingSignups() {
    return [...this.tables.members.values()].filter((m) => m.source === 'self_signup' && m.verifiedAt === null && m.status === 'active');
  }

  async members(ids = null) {
    return [...this.tables.members.values()].filter((m) => ids === null || ids.includes(m.userId));
  }

  async alumniConsent(ids) {
    const out = new Map();
    for (const c of this.tables.consents) if (ids.includes(c.userId) && c.choice === 'alumniNetwork') out.set(c.userId, c.given);
    return out;
  }

  async pendingCorrections() {
    return [...this.tables.corrections.values()].filter((c) => c.decidedAt === null).map((c) => ({ ...c, current: null }));
  }

  async changes({ userId = null, actorId = null } = {}) {
    return this.tables.changes.filter((r) => (userId === null || r.userId === userId) && (actorId === null || r.actorId === actorId)).reverse();
  }

  async transaction(fn) {
    const copy = {
      members: new Map([...this.tables.members].map(([k, v]) => [k, { ...v }])),
      corrections: new Map([...this.tables.corrections].map(([k, v]) => [k, { ...v }])),
      consents: this.tables.consents,
      changes: [...this.tables.changes],
      links: new Map([...this.tables.links].map(([k, v]) => [k, { ...v }])),
    };
    const touch = (m) => { this.clock += 1; m.version = `v${this.clock}`; };
    const t = {
      lockMember: async (id) => (copy.members.has(id) ? { ...copy.members.get(id) } : null),
      verify: async (id) => {
        const m = copy.members.get(id);
        if (!m || m.verifiedAt !== null) return 0;
        Object.assign(m, { verifiedAt: 'now', eligible: true });
        touch(m);
        return 1;
      },
      setType: async (id, membershipType, override) => {
        const m = copy.members.get(id);
        Object.assign(m, { membershipType, override });
        touch(m);
        return 1;
      },
      lockCorrection: async (id) => {
        const c = copy.corrections.get(id);
        return c && c.decidedAt === null ? { id, userId: c.userId, field: c.field, proposed: c.proposed } : null;
      },
      applyCorrection: async (id, field, value) => {
        const m = copy.members.get(id);
        const key = { university: 'university', study_level: 'studyLevel', expected_graduation: 'expectedGraduation', programme_length: 'programmeLength' }[field];
        m[key] = value;
        touch(m);
        return 1;
      },
      decideCorrection: async (id, accepted) => {
        Object.assign(copy.corrections.get(id), { decidedAt: 'now', accepted });
        return 1;
      },
      lockLink: async (code) => {
        const l = copy.links.get(code);
        return l && l.target !== null ? { ...l } : null;
      },
      setLinkStatus: async (code, reason) => {
        const l = copy.links.get(code);
        if (!l || l.target === null) return 0;
        Object.assign(l, { disabledAt: reason === null ? null : 'now', disabledReason: reason });
        return 1;
      },
      log: async (row) => { copy.changes.push({ userId: null, field: null, oldValue: null, newValue: null, linkCode: null, ...row, id: copy.changes.length + 1, at: new Date().toISOString() }); },
    };
    const result = await fn(t);
    if (this.commitFails) throw new CommitError('fake commit failed');
    this.tables = copy;
    return result;
  }
}

/** A panel with a fake Logto and Neon, and one IT member "itadmin00001"
 * with the role it and an authenticator app. */
export function setup() {
  const logto = new FakeLogto();
  const store = new FakeStore();
  const events = [];
  logto.add('itadmin00001', { name: 'Fake IT Admin', roles: ['it', 'student'], totp: true });
  store.member('itadmin00001', { source: 'imported', verifiedAt: '2026-01-01', eligible: true });
  const panel = createPanel({ verify, logto, store, domains: DOMAINS, log: (event, fields) => events.push({ event, ...fields }) });
  return { logto, store, panel, events };
}
