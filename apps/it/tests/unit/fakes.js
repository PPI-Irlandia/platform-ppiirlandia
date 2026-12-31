// Made-up people and an in-memory Neon and Logto for the unit tests. No real
// member data (MEM-13): every name and address here is invented.
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';

import { createApprovalEmail } from '../../server/approval-email.js';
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
export const OFFICIAL_NAMES = new Set(['Trinity College Dublin', 'University College Dublin']);

/** What the pendataan form saves in customData (made-up values). */
export function pendataan(display = {}, more = {}) {
  return {
    schema: 1,
    noticeRead: { version: '1.12', at: '2026-12-01T10:00:00.000Z' },
    consents: { phone: { given: true, version: '1.12', at: '2026-12-01T10:00:00.000Z' } },
    phone: '+353000000000',
    county: 'Dublin',
    display: {
      university: 'Trinity College Dublin', studyLevel: 'master', programmeName: 'Computer Science', expectedGraduation: '2027-09', programmeLength: '1_year_or_more', at: '2026-12-01T10:00:00.000Z', ...display,
    },
    ...more,
  };
}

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
    this.customData = new Map(); // id -> what the member saved
    this.roles = new Map(); // id -> Set of names
    this.totp = new Set();
    this.calls = [];
    this.failOn = null; // e.g. 'addRole'
    this.failOnce = false; // true: only the next such call fails
  }

  add(id, { name = `Fake ${id}`, email = `${id}@tcd.ie`, roles = [], totp = false, createdAt = Date.UTC(2026, 10, 1), customData = {} } = {}) {
    this.customData.set(id, customData);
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

  /** The account is deleted: Logto and (foreign key) Neon forget it. */
  remove(id) {
    for (const part of [this.people, this.roles, this.customData, this.totp]) part.delete(id);
  }

  person(id, readSignup) {
    return { ...this.people.get(id), ...(readSignup ? { signup: readSignup(this.customData.get(id)) } : {}) };
  }

  async user(id, readSignup) { return this.people.has(id) ? this.person(id, readSignup) : null; }

  async users(readSignup) { return [...this.people.keys()].map((id) => this.person(id, readSignup)); }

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

function memberRow(userId, extra = {}) {
  return {
    userId,
    source: 'self_signup',
    verifiedAt: null,
    eligible: false,
    membershipType: null,
    override: false,
    university: 'Trinity College Dublin',
    studyLevel: 'master',
    programmeName: 'Computer Science',
    expectedGraduation: '2027-09',
    programmeLength: '1_year_or_more',
    status: 'active',
    deleteAfter: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    version: 'v0',
    ...extra,
  };
}

/** A row as ppi.members' defaults make it: no study details yet. */
const EMPTY_ROW = Object.freeze({ university: null, studyLevel: null, programmeName: null, expectedGraduation: null, programmeLength: null, createdAt: 'now' });

/** Brevo in memory, with the mailer's interface (server/mailer.js). What an
 * address makes it do: refuse550… failed, silent… uncertain. */
export class FakeMailer {
  constructor() {
    this.sent = []; // { to, raw } of every accepted email
    this.down = false; // true: Brevo cannot be reached, or refuses the key
    this.wait = null; // a promise: sending takes until it is resolved
    this.breaks = false; // true: an error nobody planned for
  }

  async sendAll(messages) {
    if (this.wait) await this.wait;
    if (this.breaks) throw new Error(`fake mailer broke for ${messages[0].to}`);
    if (this.down) return { unavailable: true, results: messages.map(({ to }) => ({ to, status: 'release', error: null })) };
    return {
      unavailable: false,
      results: messages.map(({ to, raw }) => {
        if (to.startsWith('refuse550')) return { to, status: 'failed', error: 'smtp-550' };
        if (to.startsWith('silent')) return { to, status: 'uncertain', error: 'timeout' };
        this.sent.push({ to, raw: raw.toString('utf8') });
        return { to, status: 'sent', error: null };
      }),
    };
  }
}

/** ppi.members, ppi.member_corrections, ppi.member_consents,
 * ppi.it_changes, ppi.approval_emails, shortlink.links, tree.names and
 * tree.pages in memory, with the store's interface. A transaction works on a
 * copy that replaces the tables only when it succeeds; one runs at a time
 * (Neon's row locks). */
export class FakeStore {
  constructor() {
    this.tables = {
      members: new Map(), corrections: new Map(), consents: [], changes: [], links: new Map(), names: new Map(), pages: new Map(), emails: new Map(),
    };
    this.queue = Promise.resolve(); // the transaction before this one
    this.finishFails = false;
    this.commitFails = false;
    this.accounts = null; // the Logto accounts the foreign key knows (setup)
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
    this.tables.members.set(userId, memberRow(userId, extra));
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

  /** A tree name: kind handle, old, reserved (default) or system. */
  treeName(name, extra = {}) {
    this.tables.names.set(name, {
      name, kind: 'reserved', ownerId: null, assigneeId: null, createdAt: `2026-12-${String(this.tables.names.size + 1).padStart(2, '0')}T09:00:00.000Z`, ...extra,
    });
  }

  /** A tree page and its name: personal (a handle of ownerId) or org (a
   * reserved name, maybe with an assignee). */
  treePage(name, { kind = 'personal', ownerId = null, assigneeId = null, ...extra } = {}) {
    this.treeName(name, kind === 'personal' ? { kind: 'handle', ownerId } : { kind: 'reserved', assigneeId });
    this.tables.pages.set(name, {
      name,
      kind,
      ownerId: kind === 'personal' ? ownerId : null,
      displayName: `Halaman ${name}`,
      createdAt: `2026-12-${String(this.tables.pages.size + 1).padStart(2, '0')}T10:00:00.000Z`,
      hiddenAt: null,
      hiddenReason: null,
      links: 0,
      ...extra,
    });
  }

  pageRow(p, names = this.tables.names) {
    return { ...p, assigneeId: names.get(p.name)?.assigneeId ?? null };
  }

  async treePages({ q = '' } = {}) {
    const needle = q.toLowerCase();
    return [...this.tables.pages.values()]
      .filter((p) => !needle || p.name.includes(needle) || p.displayName.toLowerCase().includes(needle))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((p) => this.pageRow(p));
  }

  nameRow(n, pages = this.tables.pages) {
    return { name: n.name, kind: n.kind, assigneeId: n.assigneeId, createdAt: n.createdAt, hasPage: pages.has(n.name) };
  }

  async reservedNames({ q = '' } = {}) {
    return [...this.tables.names.values()]
      .filter((n) => ['reserved', 'system'].includes(n.kind) && (!q || n.name.includes(q.toLowerCase())))
      .sort((a, b) => Number(a.kind === 'system') - Number(b.kind === 'system') || a.name.localeCompare(b.name))
      .map((n) => this.nameRow(n));
  }

  consent(userId, given) {
    this.tables.consents.push({ userId, choice: 'alumniNetwork', given, recordedAt: this.tables.consents.length });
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

  /** An approval email; `minutes`: how long ago it got this status. */
  approvalEmail(userId, status, minutes = 0) {
    this.tables.emails.set(userId, { status, at: Date.now() - minutes * 60_000, token: null });
  }

  async approvalEmails(ids) {
    const stale = (e) => ['pending', 'sending'].includes(e.status) && e.at < Date.now() - 5 * 60_000;
    const shown = (e) => (e.status === 'pending' ? (stale(e) ? 'failed' : 'sending') : stale(e) ? 'uncertain' : e.status);
    return new Map([...this.tables.emails].filter(([id]) => ids.includes(id)).map(([id, e]) => [id, shown(e)]));
  }

  finishApprovalEmail(userId, token, status) {
    return this.locked(async () => {
      if (this.finishFails) throw Object.assign(new Error(`fake Neon down for ${userId}`), { code: '57P01' });
      const e = this.tables.emails.get(userId);
      if (e?.status !== 'sending' || e.token !== token) return false;
      Object.assign(e, { status, at: Date.now() });
      return true;
    });
  }

  locked(fn) {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  transaction(fn) { return this.locked(() => this.runTransaction(fn)); }

  async runTransaction(fn) {
    const copy = {
      members: new Map([...this.tables.members].map(([k, v]) => [k, { ...v }])),
      corrections: new Map([...this.tables.corrections].map(([k, v]) => [k, { ...v }])),
      consents: this.tables.consents,
      changes: [...this.tables.changes],
      links: new Map([...this.tables.links].map(([k, v]) => [k, { ...v }])),
      names: new Map([...this.tables.names].map(([k, v]) => [k, { ...v }])),
      pages: new Map([...this.tables.pages].map(([k, v]) => [k, { ...v }])),
      emails: new Map([...this.tables.emails].map(([k, v]) => [k, { ...v }])),
    };
    const touch = (m) => { this.clock += 1; m.version = `v${this.clock}`; };
    const t = {
      lockMember: async (id) => (copy.members.has(id) ? { ...copy.members.get(id) } : null),
      addMember: async (id) => {
        if (this.accounts && !this.accounts.has(id)) return false;
        if (!copy.members.has(id)) copy.members.set(id, memberRow(id, EMPTY_ROW));
        return true;
      },
      approve: async (id, study) => {
        const m = copy.members.get(id);
        if (!m) return 0;
        for (const [field, value] of Object.entries(study)) m[field] ??= value;
        Object.assign(m, { verifiedAt: m.verifiedAt ?? 'now', eligible: true });
        touch(m);
        return 1;
      },
      addApprovalEmail: async (id) => {
        if (copy.emails.has(id)) return false;
        copy.emails.set(id, { status: 'pending', at: Date.now(), token: null });
        return true;
      },
      lockApprovalEmail: async (id) => {
        const e = copy.emails.get(id);
        return e ? { status: e.status, stale: ['pending', 'sending'].includes(e.status) && e.at < Date.now() - 5 * 60_000 } : null;
      },
      takeApprovalEmail: async (id) => {
        this.clock += 1;
        Object.assign(copy.emails.get(id), { status: 'sending', at: Date.now(), token: `t${this.clock}` });
        return `t${this.clock}`;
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
      lockPage: async (name) => (copy.pages.has(name) ? this.pageRow(copy.pages.get(name), copy.names) : null),
      setPageHidden: async (name, reason) => {
        const p = copy.pages.get(name);
        if (!p) return 0;
        Object.assign(p, { hiddenAt: reason === null ? null : 'now', hiddenReason: reason });
        return 1;
      },
      lockName: async (name) => (copy.names.has(name) ? this.nameRow(copy.names.get(name), copy.pages) : null),
      addReservedName: async (name, assigneeId) => {
        if (copy.names.has(name)) return 0;
        copy.names.set(name, { name, kind: 'reserved', ownerId: null, assigneeId, createdAt: 'now' });
        return 1;
      },
      setAssignee: async (name, assigneeId) => {
        const n = copy.names.get(name);
        if (!n || n.kind !== 'reserved') return 0;
        n.assigneeId = assigneeId;
        return 1;
      },
      // As tree.names_guard: a reserved name with a page stays.
      deleteReservedName: async (name) => {
        const n = copy.names.get(name);
        if (!n || n.kind !== 'reserved') return 0;
        if (copy.pages.has(name)) throw new Error('tree.names: a reserved name with a page cannot be deleted (the page must be deleted first)');
        copy.names.delete(name);
        return 1;
      },
      // A tree row names the member only when they have a ppi.members row
      // (as the store's subselect).
      log: async (row) => {
        const entry = { userId: null, field: null, oldValue: null, newValue: null, linkCode: null, treeName: null, ...row };
        if (entry.treeName !== null && !copy.members.has(entry.userId)) entry.userId = null;
        copy.changes.push({ ...entry, id: copy.changes.length + 1, at: new Date().toISOString() });
      },
    };
    const result = await fn(t);
    if (this.commitFails) throw new CommitError('fake commit failed');
    this.tables = copy;
    return result;
  }
}

/** A panel with a fake Logto and Neon, and one IT member "itadmin00001"
 * with the role it and an authenticator app. `mailer` null: no SMTP key. */
export function setup({ today, mailer = new FakeMailer() } = {}) {
  const logto = new FakeLogto();
  const store = new FakeStore();
  store.accounts = logto.people;
  const events = [];
  logto.add('itadmin00001', { name: 'Fake IT Admin', roles: ['it', 'student'], totp: true });
  store.member('itadmin00001', { source: 'imported', verifiedAt: '2026-01-01', eligible: true });
  const log = (event, fields) => events.push({ event, ...fields });
  const approvalEmail = createApprovalEmail({ mailer, store, log });
  const panel = createPanel({ verify, logto, store, approvalEmail, domains: DOMAINS, officialNames: OFFICIAL_NAMES, today, log });
  return { logto, store, panel, events, mailer };
}
