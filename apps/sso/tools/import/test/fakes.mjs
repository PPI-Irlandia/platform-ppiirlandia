// In-memory stand-ins for Logto and the ppi tables, for the import tool's
// tests. Made-up data only.

import { ImportError } from '../lib.mjs';

// A small made-up stand-in for docs/institutions.json.
export const FAKE_INSTITUTIONS = {
  checked: '2026-12-22',
  sources: [{ name: 'Fake source', url: 'https://example.test/list' }],
  institutions: [
    {
      name: 'Trinity College Dublin', short: 'TCD', type: 'university', aliases: ['Trinity College Dublin, the University of Dublin'],
      domains: [{ domain: 'tcd.ie', use: 'students and staff', confirmed: true }], source: 'https://example.test/tcd',
    },
    {
      name: 'University College Dublin', short: 'UCD', type: 'university', aliases: [],
      domains: [{ domain: 'ucd.ie', use: 'staff', confirmed: true }, { domain: 'ucdconnect.ie', use: 'students', confirmed: true }],
      source: 'https://example.test/ucd',
    },
  ],
};

export class FakeLogto {
  constructor({ users = [], roles = ['student', 'alumni', 'alumni-network', 'board'] } = {}) {
    this.users = new Map(users.map((u) => [u.id, { roleNames: [], name: null, ...u }]));
    this.roles = roles;
    this.calls = [];
    this.failOn = null;
    this.next = 1;
  }

  async signIn(id, secret) {
    this.calls.push('signIn');
    if (secret !== 'fake-secret') throw new ImportError("Logto refused the import app's sign-in: 401 oidc.invalid_client");
  }

  async memberRoles() {
    for (const r of ['student', 'alumni']) {
      if (!this.roles.includes(r)) throw new ImportError(`role "${r}" is not in Logto (apply config/logto.yaml first)`);
    }
    return { student: 'role-student', alumni: 'role-alumni' };
  }

  async usersByEmail(emails) {
    const found = new Map();
    for (const u of this.users.values()) {
      const e = (u.primaryEmail ?? '').toLowerCase();
      if (emails.includes(e)) found.set(e, { id: u.id, name: u.name, roleNames: [...u.roleNames] });
    }
    return found;
  }

  async userById(id) {
    const u = this.users.get(id);
    return u && { id: u.id, name: u.name, roleNames: [...u.roleNames] };
  }

  #write(what) {
    this.calls.push(what);
    if (this.failOn === what) throw new ImportError(`${what}: Logto answered 500`);
  }

  async createUser(email, name) {
    this.#write('createUser');
    const id = `fakeuser${this.next++}`;
    this.users.set(id, { id, primaryEmail: email, name, roleNames: [] });
    return id;
  }

  async setName(id, name) {
    this.#write('setName');
    this.users.get(id).name = name;
  }

  async addRole(id, roleId) {
    this.#write('addRole');
    const name = roleId.replace(/^role-/, '');
    const u = this.users.get(id);
    if (!u.roleNames.includes(name)) u.roleNames.push(name);
  }

  async customData(id) {
    this.calls.push('customData');
    return structuredClone(this.users.get(id).customData ?? {});
  }

  async setCustomData(id, customData) {
    this.#write('setCustomData');
    this.users.get(id).customData = structuredClone(customData);
  }
}

/** Follows ppi.import_lookup() and ppi.import_verified() in sql/ppi-members.sql. */
export class FakeNeon {
  constructor({ members = [], emails = [] } = {}) {
    this.members = new Map(members.map((m) => [m.user_id, { ...m }]));
    this.emails = new Map(emails.map((e) => [e.email, { ...e }]));
    this.fail = false;
    this.lookups = [];
  }

  async lookup(emails, userIds) {
    this.lookups.push({ emails, userIds });
    return {
      emails: [...this.emails.values()].filter((e) => emails.includes(e.email)).map(({ email, user_id, kind }) => ({ email, user_id, kind })),
      campus: [...this.emails.values()].filter((e) => e.kind === 'campus' && userIds.includes(e.user_id)).map(({ email, user_id }) => ({ user_id, email })),
    };
  }

  async record(rows) {
    if (this.fail) throw new ImportError('Neon: ERROR: import_verified: row 1: the account already has another campus email');
    const r = { members_added: 0, members_updated: 0, emails_added: 0, emails_verified: 0 };
    for (const row of rows) {
      const m = this.members.get(row.user_id);
      if (m) {
        // Like ppi.import_verified: no university (not on the list) keeps the recorded one.
        Object.assign(m, { verified: true, eligible: true, university: row.university ?? m.university, study_level: row.study_level, expected_graduation: row.expected_graduation });
        r.members_updated += 1;
      } else {
        this.members.set(row.user_id, { user_id: row.user_id, source: 'imported', verified: true, eligible: true, university: row.university, study_level: row.study_level, expected_graduation: row.expected_graduation });
        r.members_added += 1;
      }
      const e = this.emails.get(row.email);
      if (!e) {
        this.emails.set(row.email, { email: row.email, user_id: row.user_id, kind: 'campus', source: 'imported', verified: true });
        r.emails_added += 1;
      } else if (!e.verified) {
        e.verified = true;
        r.emails_verified += 1;
      }
    }
    return r;
  }
}
