// In-memory stand-ins for Logto and the ppi tables, for the lifecycle job's
// tests. Made-up data only.

import { LifecycleError } from '../lib.mjs';

export const TODAY = new Date('2026-12-22T13:00:00Z');
const DAY = 86_400_000;
export const daysAgo = (n) => TODAY.getTime() - n * DAY;

// A small made-up stand-in for docs/institutions.json.
export const FAKE_INSTITUTIONS = {
  checked: '2026-12-22',
  sources: [{ name: 'Fake source', url: 'https://example.test/list' }],
  institutions: [
    {
      name: 'Trinity College Dublin', short: 'TCD', type: 'university', aliases: [],
      domains: [{ domain: 'tcd.ie', use: 'students and staff', confirmed: true }], source: 'https://example.test/tcd',
    },
    {
      name: 'University College Dublin', short: 'UCD', type: 'university', aliases: [],
      domains: [{ domain: 'ucdconnect.ie', use: 'students', confirmed: true }], source: 'https://example.test/ucd',
    },
  ],
};

/** A made-up Logto account as readAccounts() returns it. */
export function account(id, fields = {}) {
  return {
    id,
    primaryEmail: null,
    customData: {},
    createdAt: daysAgo(10),
    updatedAt: daysAgo(1),
    lastSignInAt: daysAgo(1),
    roleNames: [],
    ...fields,
  };
}

export class FakeLogto {
  constructor(users = []) {
    this.users = new Map(users.map((u) => [u.id, structuredClone(u)]));
    this.calls = [];
    this.failOn = null;
    /** Runs before a customData read: lets a test change an account meanwhile. */
    this.beforeRead = null;
  }

  async signIn(id, secret) {
    this.calls.push('signIn');
    if (secret !== 'fake-secret') throw new LifecycleError("Logto refused the lifecycle app's sign-in: 401 oidc.invalid_client");
  }

  async readAccounts() {
    this.calls.push('readAccounts');
    return [...this.users.values()].map((u) => structuredClone(u));
  }

  #write(what) {
    this.calls.push(what);
    if (this.failOn === what) throw new LifecycleError(`${what}: Logto answered 500`);
  }

  async rolesOf(id) {
    this.calls.push('rolesOf');
    const u = this.users.get(id);
    return u ? [...u.roleNames] : null;
  }

  async addRole(id, name) {
    this.#write('addRole');
    const { roleNames } = this.users.get(id);
    if (!roleNames.includes(name)) roleNames.push(name);
    this.#check(id);
  }

  async removeRole(id, name) {
    this.#write('removeRole');
    const u = this.users.get(id);
    u.roleNames = u.roleNames.filter((r) => r !== name);
    this.#check(id);
  }

  /** MEM-16: an account is never without a role, at no moment. */
  #check(id) {
    if (!this.users.get(id).roleNames.length) throw new Error('an account was left without a role');
  }

  async customData(id) {
    this.calls.push('customData');
    this.beforeRead?.(this.users.get(id));
    return structuredClone(this.users.get(id).customData ?? {});
  }

  async setCustomData(id, customData) {
    this.#write('setCustomData');
    this.users.get(id).customData = structuredClone(customData);
  }

  async deleteUser(id) {
    this.#write('deleteUser');
    this.users.delete(id);
  }

  get writes() {
    return this.calls.filter((c) => ['setCustomData', 'addRole', 'removeRole', 'deleteUser'].includes(c));
  }
}

/** Follows applySql() and the table checks in sql/ppi-members.sql, closely
 * enough for the job's flow. Rows are kept as SNAPSHOT_SQL returns them. */
export class FakeNeon {
  constructor({ members = [], emails = [], corrections = [], consents = [], oldCorrections = 0, oldChanges = null, log = [], alumniReady = true } = {}) {
    // log: the IT change log's role rows ({ actor_id, user_id, old_value, new_value }).
    this.state = { members, emails, corrections, consents, stats: [], oldCorrections, oldChanges, log };
    this.state = structuredClone(this.state);
    this.applied = [];
    this.fail = null;
    this.alumniReady = alumniReady;
    /** logAlumni fails: 'before' it is saved, or 'after' (saved, but the
     * answer got lost). */
    this.failLog = null;
  }

  async alumniCheck(userId, graduation) {
    const m = this.state.members.find((x) => x.user_id === userId);
    const last = this.state.log.filter((l) => l.user_id === userId).at(-1);
    return {
      due: Boolean(m) && m.verified && m.status === 'active' && !m.status_override && m.expected_graduation === graduation
        && !this.state.corrections.some((c) => c.user_id === userId && c.field === 'expected_graduation' && !c.decided_at),
      logged: last?.old_value === 'student' && last?.new_value === 'alumni',
    };
  }

  async logAlumni(userId, graduation) {
    if (this.failLog === 'before') throw new LifecycleError('Neon: ERROR: connection lost');
    if (!(await this.alumniCheck(userId, graduation)).due) return false;
    this.state.log.push({ actor_id: 'sistem', user_id: userId, old_value: 'student', new_value: 'alumni' });
    if (this.failLog === 'after') throw new LifecycleError('Neon: ERROR: connection lost');
    return true;
  }

  async snapshot() {
    const s = this.state;
    const latest = new Map();
    for (const c of s.consents) latest.set(`${c.user_id}|${c.choice}`, c);
    return structuredClone({
      members: s.members, emails: s.emails, corrections: s.corrections,
      consents: [...latest.values()].map(({ user_id, choice, given, version, device_at }) => ({ user_id, choice, given, version, device_at })),
      old_corrections: s.oldCorrections,
      old_changes: s.oldChanges,
      alumni_ready: this.alumniReady,
    });
  }

  async apply(n, { commit }) {
    this.applied.push({ commit, changes: structuredClone(n) });
    if (this.fail) throw new LifecycleError(this.fail);
    const s = structuredClone(this.state);
    const r = {};
    const member = (id) => s.members.find((m) => m.user_id === id);
    const before = s.emails.length;
    s.emails = s.emails.filter((e) => !n.deleteEmails.some((x) => x.email === e.email && x.user_id === e.user_id && e.kind !== 'campus'));
    r.emails_removed = before - s.emails.length;
    r.members_added = 0;
    for (const x of n.addMembers) {
      if (member(x.user_id)) continue;
      s.members.push({
        user_id: x.user_id, source: 'self_signup', verified: x.verified, eligible: false, membership_type: null, university: null,
        study_level: null, programme_name: null, expected_graduation: null, programme_length: null, status: 'active', status_override: false, ireland_due: true,
      });
      r.members_added += 1;
    }
    r.members_verified = 0;
    for (const id of n.verify) {
      const m = member(id);
      if (m && !m.verified) {
        m.verified = true;
        r.members_verified += 1;
      }
    }
    r.members_undeleted = 0;
    for (const id of n.undelete) {
      const m = member(id);
      if (m?.status === 'deleting') {
        m.status = 'active';
        r.members_undeleted += 1;
      }
    }
    r.study_updated = 0;
    for (const x of n.study) {
      const m = member(x.user_id);
      if (!m) continue;
      for (const k of ['university', 'study_level', 'programme_name', 'programme_length']) if (k in x) m[k] = x[k];
      if ('expected_graduation' in x) m.expected_graduation = x.expected_graduation.slice(0, 7);
      r.study_updated += 1;
    }
    r.type_set = 0;
    for (const x of n.membershipType) {
      const m = member(x.user_id);
      if (m && m.status === 'active' && !m.status_override && m.verified && m.eligible && m.membership_type !== x.membership_type) {
        m.membership_type = x.membership_type;
        r.type_set += 1;
      }
    }
    r.emails_added = 0;
    for (const x of n.addEmails) {
      if (!member(x.user_id)) throw new LifecycleError('Neon: ERROR: insert or update on table "member_emails" violates foreign key constraint');
      if (s.emails.some((e) => e.email === x.email || (e.user_id === x.user_id && e.kind === x.kind))) continue;
      s.emails.push({ email: x.email, user_id: x.user_id, kind: x.kind, verified: x.verified });
      r.emails_added += 1;
    }
    r.emails_verified = 0;
    for (const x of n.verifyEmails) {
      const e = s.emails.find((y) => y.email === x.email && y.user_id === x.user_id && !y.verified);
      if (e) {
        e.verified = true;
        r.emails_verified += 1;
      }
    }
    s.consents.push(...n.consents.map((c) => ({ ...c })));
    r.consents_added = n.consents.length;
    s.corrections.push(...n.corrections.map((c) => ({ ...c, decided_at: null })));
    r.corrections_added = n.corrections.length;
    s.stats.push(...n.stats);
    r.stats_added = n.stats.length;
    let marked = 0;
    for (const id of n.markDeleting) {
      const m = member(id);
      if (m && !m.verified && m.source === 'self_signup' && !m.status_override) {
        m.status = 'deleting';
        marked += 1;
      }
    }
    if (marked !== n.markDeleting.length) {
      throw new LifecycleError(`Neon: ERROR: lifecycle: ${marked} of ${n.markDeleting.length} account(s) to delete could not be marked; nothing was saved`);
    }
    r.marked_deleting = marked;
    r.corrections_cleaned = s.oldCorrections;
    s.oldCorrections = 0;
    // Like the SQL: no count while the IT change log does not exist (null).
    if (s.oldChanges !== null) {
      r.changes_purged = s.oldChanges;
      s.oldChanges = 0;
    }
    if (commit) this.state = s;
    return r;
  }

  /** What Logto's "on delete cascade" does when an account is deleted. */
  cascade(logto) {
    const gone = (id) => !logto.users.has(id);
    this.state.members = this.state.members.filter((m) => !gone(m.user_id));
    this.state.emails = this.state.emails.filter((e) => !gone(e.user_id));
    this.state.corrections = this.state.corrections.filter((c) => !gone(c.user_id));
    this.state.consents = this.state.consents.filter((c) => !gone(c.user_id));
  }
}
