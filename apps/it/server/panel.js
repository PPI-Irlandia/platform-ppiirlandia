// What the IT panel can see and do (guardrail MEM-15,
// apps/sso/docs/member-data.md). The browser decides nothing: every request
// passes gate() first, and every change is checked again here.
//
// Each change to one member is one Neon transaction: lock the row, check it
// is still as the page showed it, change it, add the change-log row, and only
// then the Logto call (if any). When Logto fails, Neon rolls back, so the log
// never shows a change that did not happen. If Neon's COMMIT fails after
// Logto succeeded, the Logto change is undone.
//
// Waiting sign-ups come from Logto itself: everyone who finished pendataan
// and has no role, the same rule as the sign-up alert (server/signup-data.js),
// so nobody waits for the daily lifecycle job. Approving adds the ppi.members
// row when the job has not done it yet, with the study details the job would
// save; the job adds the rest (emails, consents, membership type) later.
//
// Short links (apps/sso/sql/shortlink.sql): IT sees every link that is not
// deleted, with the creator's name and email, and disables a misused link
// with a reason or enables it again. The change log keeps only the action
// and the link's code; the reason stays on the link.
//
// Tree pages (apps/sso/sql/tree.sql): IT sees every page (handle, display
// name, kind, link count, the owner's or assignee's name and email) and
// hides a misused page with a reason or shows it again. Reserved names:
// IT adds one, gives it to an account with one of the five member roles (or
// to nobody), and deletes one without a page; system names never change.
// The change log keeps the action, the tree name and, when the account has a
// ppi.members row, the member; never the reason.

import { AuthError, bearerToken, usedAuthenticator } from './auth.js';
import { MANAGED_ROLES, PROTECTED_ROLES } from './logto.js';
import { finishedPendataan, LEVELS, MONTH, PROGRAMME_LENGTHS, signupVersion, studyDetails } from './signup-data.js';
import { CommitError } from './store.js';

export const IT_ROLE = 'it';
/** Most changes in one action (MEM-15 bulk limit). */
export const MAX_CHANGES = 10;
/** Unverified self sign-ups are deleted 3 months after sign-up (lifecycle job). */
export const UNVERIFIED_MONTHS = 3;
export const TYPES = Object.freeze(['biasa', 'luar_biasa']);
/** "Oleh" in the change log when the daily lifecycle job made the change
 * (student to alumni after graduation, MEM-16). Not an account ID. */
export const SYSTEM_ACTOR = 'sistem';
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
/** A short link's code (the check in apps/sso/sql/shortlink.sql). */
export const LINK_CODE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;
/** Longest disable reason, in characters (shortlink.links check). */
export const MAX_REASON = 200;
/** A tree name: handle or reserved name (the check in apps/sso/sql/tree.sql). */
export const TREE_NAME = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;
/** The five member roles: only these accounts may be given a reserved name. */
export const MEMBER_ROLES = Object.freeze([...MANAGED_ROLES, ...PROTECTED_ROLES]);

export class PanelError extends Error {
  /** @param {number} status HTTP status @param {string} code for the page */
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/** The one role of MANAGED_ROLES an account has, or null (none, or more
 * than one: then IT must fix it with a role switch). */
export function managedRole(roleNames) {
  const held = MANAGED_ROLES.filter((r) => roleNames.includes(r));
  return held.length === 1 ? held[0] : held.length === 0 ? null : 'mixed';
}

function hostOf(email) {
  if (typeof email !== 'string') return '';
  const at = email.lastIndexOf('@');
  return at < 0 ? '' : email.slice(at + 1).toLowerCase();
}

/** The domains of apps/sso/docs/institutions.json. */
export function universityDomains(list) {
  return list.institutions.flatMap((i) => i.domains.map((d) => d.domain));
}

/** The official university names of apps/sso/docs/institutions.json. */
export function universityNames(list) {
  return new Set(list.institutions.map((i) => i.name));
}

export function isUniversityEmail(email, domains) {
  const host = hostOf(email);
  return Boolean(host) && domains.some((d) => host === d || host.endsWith(`.${d}`));
}

/**
 * "student" or "alumni" for a waiting sign-up, from the graduation month the
 * member gave ("YYYY-MM"); null without one. Alumni once the month is over.
 * During the month itself, a university email means student (the same rule as
 * statusOf in apps/platform/web/notice.js).
 */
export function signupStatus(month, universityEmail, today = new Date()) {
  if (typeof month !== 'string' || !MONTH.test(month)) return null;
  const now = today.toISOString().slice(0, 7);
  if (month === now) return universityEmail ? 'student' : 'alumni';
  return month < now ? 'alumni' : 'student';
}

function addMonths(ms, months) {
  const d = new Date(ms);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString();
}

/** Checks a list of changes from the page: an array of 1 to MAX_CHANGES. */
function items(value) {
  if (!Array.isArray(value) || value.length === 0) throw new PanelError(400, 'bad_request');
  if (value.length > MAX_CHANGES) throw new PanelError(400, 'too_many');
  return value;
}

const userIdOk = (v) => typeof v === 'string' && USER_ID.test(v);
const linkCodeOk = (v) => typeof v === 'string' && LINK_CODE.test(v);
const treeNameOk = (v) => typeof v === 'string' && TREE_NAME.test(v);

/** The assignee of a reserved-name item: an account ID, or null for nobody
 * (missing or null). Undefined when it is not acceptable. */
function assigneeOf(item) {
  const v = item?.assigneeId;
  if (v === undefined || v === null) return null;
  return userIdOk(v) ? v : undefined;
}

/** A disable reason: 1 to MAX_REASON characters after trimming, one line
 * of text. Null when it is not acceptable. */
export function linkReason(value) {
  if (typeof value !== 'string') return null;
  const reason = value.trim();
  const length = [...reason].length;
  return length >= 1 && length <= MAX_REASON && !CONTROL.test(reason) ? reason : null;
}

/** Checks a proposed value before it becomes official. */
export function correctionValue(field, proposed) {
  if (typeof proposed !== 'string') return null;
  switch (field) {
    case 'study_level': return LEVELS.includes(proposed) ? proposed : null;
    case 'expected_graduation': return MONTH.test(proposed) ? proposed : null;
    case 'programme_length': return PROGRAMME_LENGTHS.includes(proposed) ? proposed : null;
    case 'university': return proposed.trim() === proposed && proposed.length >= 1 && proposed.length <= 200 && !CONTROL.test(proposed) ? proposed : null;
    default: return null; // campus_email: SQL in the admin session (docs/corrections.md)
  }
}

/**
 * @param {object} deps
 * @param {(token: string) => Promise<object>} deps.verify from createVerifier()
 * @param {import('./logto.js').LogtoAdmin} deps.logto
 * @param {ReturnType<import('./store.js').createStore>} deps.store
 * @param {ReturnType<import('./approval-email.js').createApprovalEmail>} deps.approvalEmail
 * @param {string[]} deps.domains university email domains
 * @param {Set<string>} deps.officialNames official university names
 * @param {(event: string, fields?: object) => void} deps.log
 * @param {() => Date} [deps.today] tests set the date
 */
export function createPanel({ verify, logto, store, approvalEmail, domains, officialNames, log, today = () => new Date() }) {
  /**
   * Every API request: a valid token with it:panel, the role it in Logto
   * right now, an authenticator app on the account, and the token says it
   * was used at this sign-in. Returns the IT member's ID.
   */
  async function gate(authorization) {
    let payload;
    try {
      payload = await verify(bearerToken(authorization));
    } catch (error) {
      if (error instanceof AuthError && error.kind === 'unavailable') throw new PanelError(503, 'sign_in_unavailable');
      if (error instanceof AuthError && error.kind === 'forbidden') {
        log('panel_refused', { reason: 'no_permission' });
        throw new PanelError(403, 'not_it');
      }
      const kind = error instanceof AuthError ? error.kind : 'invalid';
      if (kind !== 'missing') log('token_rejected', { reason: error instanceof AuthError ? error.reason : 'error' });
      throw new PanelError(401, 'sign_in_required');
    }
    const [roles, authenticator] = await Promise.all([logto.rolesOf(payload.sub), logto.hasAuthenticator(payload.sub)]);
    if (!roles?.includes(IT_ROLE)) {
      // SEC-17: a security event; reason only, no account ID (GDPR-07).
      log('panel_refused', { reason: 'no_it_role' });
      throw new PanelError(403, 'not_it');
    }
    if (!authenticator) throw new PanelError(403, 'mfa_required', { enrolled: false });
    if (!usedAuthenticator(payload)) throw new PanelError(403, 'mfa_required', { enrolled: true });
    return payload.sub;
  }

  /** Runs one member's change; turns known failures into a result word.
   * Whatever went wrong after a Logto change, that change is undone, so
   * Logto and the log agree. */
  async function change(run) {
    let undo = null;
    try {
      const result = await store.transaction(async (t) => run(t, (fn) => { undo = fn; }));
      return result ?? 'ok';
    } catch (error) {
      if (undo) {
        try {
          await undo();
          log('change_undone', { reason: error instanceof CommitError ? 'commit_failed' : 'logto_failed' });
        } catch {
          // Logto changed but Neon did not save the change: IT must check.
          log('change_not_undone', { reason: error instanceof CommitError ? 'commit_failed' : 'logto_failed', severity: 'ERROR' });
        }
      }
      if (error instanceof PanelError) return error.code;
      if (!(error instanceof CommitError)) log('change_failed', { reason: error?.kind ? `logto_${error.kind}` : 'database' });
      return 'failed';
    }
  }

  function people(users) {
    return new Map(users.map((u) => [u.id, u]));
  }

  /** What a waiting sign-up's customData says: finished pendataan, and the
   * study details that pass the checks. Nothing else of it is kept. */
  function readSignup(customData) {
    return { finished: finishedPendataan(customData), study: studyDetails(customData, { officialNames, today: today() }) };
  }

  /** The study details of a waiting sign-up: the official record, and what
   * the member typed where the record is still empty. */
  function studyOf(row, typed) {
    return Object.fromEntries(Object.entries(typed).map(([field, value]) => [field, row?.[field] ?? value]));
  }

  /** Whether the account holds one of the five member roles in Logto right
   * now (the same live lookup as the gate). False when it does not exist. */
  async function hasMemberRole(userId) {
    const roles = await logto.rolesOf(userId);
    return Array.isArray(roles) && roles.some((r) => MEMBER_ROLES.includes(r));
  }

  /** Runs one change per reserved-name item: {name, assigneeId?}. */
  async function nameItems(body, { assignee }, run) {
    const list = items(body?.items);
    const results = [];
    for (const it of list) {
      const assigneeId = assignee ? assigneeOf(it) : null;
      if (!treeNameOk(it?.name) || assigneeId === undefined || (!assignee && it?.assigneeId !== undefined)) {
        results.push({ name: null, result: 'bad_request' });
        continue;
      }
      results.push({ name: it.name, result: await change((t) => run(t, it.name, assigneeId)) });
    }
    return results;
  }

  return {
    gate,

    async session(actorId) {
      const me = await logto.user(actorId);
      return { id: actorId, name: me?.name ?? null };
    },

    /** Tab "Menunggu verifikasi": every account that finished pendataan and
     * has no role, oldest first, with or without a ppi.members row. Only an
     * account the lifecycle job is deleting right now is left out. */
    async pending() {
      const [rows, users, roleMap] = await Promise.all([store.members(), logto.users(readSignup), logto.roleMembers()]);
      const rowOf = new Map(rows.map((m) => [m.userId, m]));
      const now = today();
      return users
        .filter((u) => u.signup.finished && !(roleMap.get(u.id)?.length) && (rowOf.get(u.id)?.status ?? 'active') === 'active')
        .map((u) => {
          const m = rowOf.get(u.id);
          const study = studyOf(m, u.signup.study);
          const signedUp = u.createdAt ?? (m ? Date.parse(m.createdAt) : now.getTime());
          const universityEmail = isUniversityEmail(u.email, domains);
          // Alumni sign up with a personal email, so the flag says nothing
          // about them; in the graduation month itself it stays.
          const graduated = signupStatus(study.expectedGraduation, true, now) === 'alumni';
          // The job deletes only unverified self sign-ups; a member whose
          // role was taken away is not deleted.
          const kept = m && (m.verifiedAt !== null || m.source !== 'self_signup' || m.override);
          return {
            userId: u.id,
            name: u.name,
            email: u.email,
            signedUpAt: new Date(signedUp).toISOString(),
            deadline: kept ? null : addMonths(signedUp, UNVERIFIED_MONTHS),
            status: signupStatus(study.expectedGraduation, universityEmail, now),
            programmeName: study.programmeName,
            outsideList: !universityEmail && !graduated,
            version: signupVersion(u.email, study),
          };
        })
        .sort((a, b) => a.signedUpAt.localeCompare(b.signedUpAt));
    },

    /** Tab "Anggota": everyone with a ppi.members row, filtered by name or email. */
    async members(search) {
      const q = typeof search === 'string' ? search.trim().toLowerCase().slice(0, 100) : '';
      const [rows, users, roleMap] = await Promise.all([store.members(), logto.users(), logto.roleMembers()]);
      const byId = people(users);
      const list = rows
        .filter((m) => byId.has(m.userId))
        .map((m) => ({ m, u: byId.get(m.userId) }))
        .filter(({ u }) => !q || (u.name ?? '').toLowerCase().includes(q) || (u.email ?? '').toLowerCase().includes(q))
        .sort((a, b) => (a.u.name ?? a.u.email ?? '').localeCompare(b.u.name ?? b.u.email ?? '', 'id'))
        .slice(0, 200);
      const ids = list.map(({ m }) => m.userId);
      const [consent, emails] = await Promise.all([store.alumniConsent(ids), store.approvalEmails(ids)]);
      return list.map(({ m, u }) => {
        const roles = roleMap.get(m.userId) ?? [];
        return {
          userId: m.userId,
          name: u.name,
          email: u.email,
          roles: roles.filter((r) => [...MANAGED_ROLES, ...PROTECTED_ROLES].includes(r)),
          role: managedRole(roles),
          university: m.university,
          studyLevel: m.studyLevel,
          programmeName: m.programmeName,
          expectedGraduation: m.expectedGraduation,
          programmeLength: m.programmeLength,
          membershipType: m.membershipType,
          override: m.override,
          status: m.status,
          verified: m.verifiedAt !== null,
          alumniConsent: consent.get(m.userId) === true,
          approvalEmail: emails.get(m.userId) ?? null,
          version: m.version,
        };
      });
    },

    /** Tab "Koreksi". */
    async corrections() {
      const [rows, users] = await Promise.all([store.pendingCorrections(), logto.users()]);
      const byId = people(users);
      return rows.map((c) => ({
        id: c.id,
        userId: c.userId,
        name: byId.get(c.userId)?.name ?? null,
        email: byId.get(c.userId)?.email ?? null,
        field: c.field,
        current: c.current,
        proposed: c.proposed,
        requestedAt: c.requestedAt,
        // campus_email stays SQL in the admin session.
        panel: c.field !== 'campus_email',
      }));
    },

    /** Tab "Catatan perubahan". Short-link rows name the link (linkCode),
     * not a member; tree rows name the tree name (treeName) and maybe a
     * member. Rows of the daily job have the actor SYSTEM_ACTOR. */
    async changes({ userId = null, actorId = null } = {}) {
      if ((userId !== null && !userIdOk(userId)) || (actorId !== null && !userIdOk(actorId))) throw new PanelError(400, 'bad_request');
      const [rows, users] = await Promise.all([store.changes({ userId, actorId }), logto.users()]);
      const byId = people(users);
      return rows.map((r) => ({
        ...r,
        linkCode: r.linkCode ?? null,
        treeName: r.treeName ?? null,
        actor: r.actorId === SYSTEM_ACTOR ? SYSTEM_ACTOR : byId.get(r.actorId)?.name ?? byId.get(r.actorId)?.email ?? null,
        member: r.userId === null ? null : byId.get(r.userId)?.name ?? byId.get(r.userId)?.email ?? null,
      }));
    },

    /** Tab "Link pendek": every link that is not deleted, found by part of
     * its code or target, with the creator's name and email. A creator whose
     * account is gone (creator_id set null) shows as deleted. */
    async links(search) {
      const q = typeof search === 'string' ? search.trim().slice(0, 100) : '';
      const [rows, users] = await Promise.all([store.links({ q }), logto.users()]);
      const byId = people(users);
      return rows.map((l) => {
        const creator = l.creatorId === null ? null : byId.get(l.creatorId) ?? null;
        return {
          code: l.code,
          target: l.target,
          createdAt: l.createdAt,
          clicks: l.clicks,
          disabled: l.disabledAt !== null,
          disabledAt: l.disabledAt,
          disabledReason: l.disabledReason,
          creatorName: creator?.name ?? null,
          creatorEmail: creator?.email ?? null,
          creatorDeleted: creator === null,
        };
      });
    },

    /** Disable short links with one reason ({disable: true, reason}) or
     * enable them again ({disable: false}, no reason). Item: {code}. */
    async linkStatus(actorId, body) {
      const disable = body?.disable;
      if (typeof disable !== 'boolean') throw new PanelError(400, 'bad_request');
      let reason = null;
      if (disable) {
        reason = linkReason(body.reason);
        if (reason === null) throw new PanelError(400, 'bad_reason');
      } else if (body.reason !== undefined && body.reason !== null) {
        throw new PanelError(400, 'bad_request');
      }
      const list = items(body.items);
      const results = [];
      for (const it of list) {
        if (!linkCodeOk(it?.code)) { results.push({ code: null, result: 'bad_request' }); continue; }
        results.push({
          code: it.code,
          result: await change(async (t) => {
            const l = await t.lockLink(it.code);
            // Deleted by its creator meanwhile, or never there.
            if (!l) throw new PanelError(404, 'not_found');
            if ((l.disabledAt !== null) === disable) return 'unchanged';
            await t.setLinkStatus(it.code, reason);
            await t.log({ actorId, userId: null, action: disable ? 'disable_link' : 'enable_link', linkCode: it.code });
            return 'ok';
          }),
        });
      }
      return results;
    },

    /** Tab "Halaman tree": every page, found by part of its name (handle)
     * or display name. The person is the owner of a personal page or the
     * assignee of an organisation page's name (none: personMissing). */
    async treePages(search) {
      const q = typeof search === 'string' ? search.trim().slice(0, 100) : '';
      const [rows, users] = await Promise.all([store.treePages({ q }), logto.users()]);
      const byId = people(users);
      return rows.map((p) => {
        const personId = p.kind === 'personal' ? p.ownerId : p.assigneeId;
        const person = personId === null ? null : byId.get(personId) ?? null;
        return {
          name: p.name,
          kind: p.kind,
          displayName: p.displayName,
          createdAt: p.createdAt,
          links: p.links,
          hidden: p.hiddenAt !== null,
          hiddenAt: p.hiddenAt,
          hiddenReason: p.hiddenReason,
          personName: person?.name ?? null,
          personEmail: person?.email ?? null,
          personMissing: person === null,
        };
      });
    },

    /** Hide tree pages with one reason ({hide: true, reason}) or show them
     * again ({hide: false}, no reason). Item: {name}. */
    async pageStatus(actorId, body) {
      const hide = body?.hide;
      if (typeof hide !== 'boolean') throw new PanelError(400, 'bad_request');
      let reason = null;
      if (hide) {
        reason = linkReason(body.reason);
        if (reason === null) throw new PanelError(400, 'bad_reason');
      } else if (body.reason !== undefined && body.reason !== null) {
        throw new PanelError(400, 'bad_request');
      }
      const list = items(body.items);
      const results = [];
      for (const it of list) {
        if (!treeNameOk(it?.name)) { results.push({ name: null, result: 'bad_request' }); continue; }
        results.push({
          name: it.name,
          result: await change(async (t) => {
            const p = await t.lockPage(it.name);
            // Deleted by its owner meanwhile, or never there.
            if (!p) throw new PanelError(404, 'page_not_found');
            if ((p.hiddenAt !== null) === hide) return 'unchanged';
            await t.setPageHidden(it.name, reason);
            await t.log({
              actorId, userId: p.kind === 'personal' ? p.ownerId : p.assigneeId, action: hide ? 'hide_page' : 'unhide_page', treeName: it.name,
            });
            return 'ok';
          }),
        });
      }
      return results;
    },

    /** Tab "Nama dicadangkan": reserved names (with the assignee's name and
     * email, or none) and the app's system names, and whether a page uses
     * each. Never the assignee's account ID. */
    async reservedNames(search) {
      const q = typeof search === 'string' ? search.trim().slice(0, 100) : '';
      const [rows, users] = await Promise.all([store.reservedNames({ q }), logto.users()]);
      const byId = people(users);
      return rows.map((n) => {
        const assignee = n.assigneeId === null ? null : byId.get(n.assigneeId) ?? null;
        return {
          name: n.name,
          system: n.kind === 'system',
          hasPage: n.hasPage,
          createdAt: n.createdAt,
          assigned: n.assigneeId !== null,
          assigneeName: assignee?.name ?? null,
          assigneeEmail: assignee?.email ?? null,
        };
      });
    },

    /** Accounts a reserved name may be given to: one of the five member
     * roles, found by name or email (at most 50). */
    async assignees(search) {
      const q = typeof search === 'string' ? search.trim().toLowerCase().slice(0, 100) : '';
      const [users, roleMap] = await Promise.all([logto.users(), logto.roleMembers()]);
      return users
        .map((u) => ({ u, roles: (roleMap.get(u.id) ?? []).filter((r) => MEMBER_ROLES.includes(r)) }))
        .filter(({ u, roles }) => roles.length > 0
          && (!q || (u.name ?? '').toLowerCase().includes(q) || (u.email ?? '').toLowerCase().includes(q)))
        .sort((a, b) => (a.u.name ?? a.u.email ?? '').localeCompare(b.u.name ?? b.u.email ?? '', 'id'))
        .slice(0, 50)
        .map(({ u, roles }) => ({ userId: u.id, name: u.name, email: u.email, roles }));
    },

    /** Reserve new names, each for an account with a member role or for
     * nobody. Item: {name, assigneeId?}. A taken name (system names too)
     * stays as it is. */
    async reserveName(actorId, body) {
      return nameItems(body, { assignee: true }, async (t, name, assigneeId) => {
        if (assigneeId !== null && !(await hasMemberRole(assigneeId))) throw new PanelError(400, 'no_role');
        const n = await t.lockName(name);
        if (n) throw new PanelError(409, n.kind === 'system' ? 'system_name' : 'taken');
        if (!(await t.addReservedName(name, assigneeId))) throw new PanelError(409, 'taken');
        await t.log({ actorId, userId: assigneeId, action: 'reserve_name', treeName: name });
        return 'ok';
      });
    },

    /** Give reserved names to an account with a member role, or to nobody
     * (assigneeId null). Item: {name, assigneeId}. */
    async assignName(actorId, body) {
      return nameItems(body, { assignee: true }, async (t, name, assigneeId) => {
        if (assigneeId !== null && !(await hasMemberRole(assigneeId))) throw new PanelError(400, 'no_role');
        const n = await t.lockName(name);
        if (n?.kind === 'system') throw new PanelError(409, 'system_name');
        if (n?.kind !== 'reserved') throw new PanelError(404, 'name_not_found');
        if (n.assigneeId === assigneeId) return 'unchanged';
        await t.setAssignee(name, assigneeId);
        await t.log({ actorId, userId: assigneeId, action: 'assign_name', treeName: name });
        return 'ok';
      });
    },

    /** Delete reserved names that no page uses (tree.names_guard refuses
     * the others too). Item: {name}. */
    async unreserveName(actorId, body) {
      return nameItems(body, { assignee: false }, async (t, name) => {
        const n = await t.lockName(name);
        if (n?.kind === 'system') throw new PanelError(409, 'system_name');
        if (n?.kind !== 'reserved') throw new PanelError(404, 'name_not_found');
        if (n.hasPage) throw new PanelError(409, 'has_page');
        await t.deleteReservedName(name);
        await t.log({ actorId, userId: null, action: 'unreserve_name', treeName: name });
        return 'ok';
      });
    },

    /** Approve waiting sign-ups as student or alumni. Item: {userId, version}.
     * Works before the daily job has seen the account. An account approved
     * for the first time gets one email, only after its approval is saved
     * (approval-email.js); its result then has `email`: how that went. */
    async approve(actorId, body) {
      const role = body?.role;
      if (!['student', 'alumni'].includes(role)) throw new PanelError(400, 'bad_request');
      const list = items(body.items);
      const results = [];
      const toEmail = [];
      for (const it of list) {
        if (!userIdOk(it?.userId) || typeof it.version !== 'string') { results.push({ userId: null, result: 'bad_request' }); continue; }
        if (it.userId === actorId) { results.push({ userId: it.userId, result: 'own_account' }); continue; }
        let person = null;
        const entry = {
          userId: it.userId,
          result: await change(async (t, onUndo) => {
            // Read again now, not taken from the page: the account may be
            // gone, or the member may have saved something else.
            const u = await logto.user(it.userId, readSignup);
            if (!u?.signup.finished) throw new PanelError(409, 'changed');
            let m = await t.lockMember(it.userId);
            if (!m) {
              // The daily job has not recorded this sign-up yet.
              if (!(await t.addMember(it.userId))) throw new PanelError(409, 'changed');
              m = await t.lockMember(it.userId);
            }
            const study = studyOf(m, u.signup.study);
            if (m?.status !== 'active' || signupVersion(u.email, study) !== it.version) throw new PanelError(409, 'changed');
            // After the lock: a second IT member sees the first one's role.
            const roles = await logto.rolesOf(it.userId);
            if (roles === null || roles.length) throw new PanelError(409, 'changed');
            // Only the first approval ever; part of the approval, so there is
            // no email without it.
            if (m.verifiedAt === null && await t.addApprovalEmail(it.userId)) person = { userId: u.id, name: u.name, email: u.email };
            await t.approve(it.userId, study);
            await t.log({ actorId, userId: it.userId, action: 'approve_signup', field: 'role', oldValue: null, newValue: role });
            await logto.addRole(it.userId, role);
            onUndo(() => logto.removeRole(it.userId, role));
          }),
        };
        results.push(entry);
        if (entry.result === 'ok' && person) toEmail.push({ entry, person });
      }
      // Every approval above is saved; nothing here can change it.
      if (toEmail.length) {
        const outcomes = await approvalEmail.deliver(toEmail.map(({ person }) => person));
        for (const [i, { entry }] of toEmail.entries()) entry.email = outcomes[i];
      }
      return results;
    },

    /** "Kirim ulang": the approval email of accounts whose email failed or
     * is uncertain. Item: {userId, confirmed?}; confirmed: IT accepted that
     * an uncertain email may arrive twice. The result's `email` says how it
     * went. Not a change to the member, so not in the change log. */
    async resendEmail(actorId, body) {
      const list = items(body?.items);
      const results = [];
      const toEmail = [];
      for (const it of list) {
        if (!userIdOk(it?.userId) || ![undefined, true, false].includes(it.confirmed)) { results.push({ userId: null, result: 'bad_request' }); continue; }
        if (it.userId === actorId) { results.push({ userId: it.userId, result: 'own_account' }); continue; }
        // The address and the roles as they are now, before anything is sent.
        const u = await logto.user(it.userId);
        if (!u || !(await hasMemberRole(it.userId))) { results.push({ userId: it.userId, result: 'changed' }); continue; }
        const entry = { userId: it.userId, result: 'ok' };
        results.push(entry);
        toEmail.push({ entry, person: { userId: it.userId, name: u.name, email: u.email, confirmed: it.confirmed === true } });
      }
      if (toEmail.length) {
        const outcomes = await approvalEmail.deliver(toEmail.map(({ person }) => person));
        for (const [i, { entry }] of toEmail.entries()) {
          if (outcomes[i] === 'changed') entry.result = 'changed'; // no email to send again
          else entry.email = outcomes[i];
        }
      }
      return results;
    },

    /** Switch between student, alumni and alumni-network. Item: {userId, from}. */
    async setRole(actorId, body) {
      const role = body?.role;
      if (!MANAGED_ROLES.includes(role)) throw new PanelError(400, 'bad_request');
      const list = items(body.items);
      const consent = role === 'alumni-network'
        ? await store.alumniConsent(list.filter((it) => userIdOk(it?.userId)).map((it) => it.userId))
        : null;
      const results = [];
      for (const it of list) {
        if (!userIdOk(it?.userId) || !(it.from === null || it.from === 'mixed' || MANAGED_ROLES.includes(it.from))) { results.push({ userId: null, result: 'bad_request' }); continue; }
        if (it.userId === actorId) { results.push({ userId: it.userId, result: 'own_account' }); continue; }
        // MEM-08: Jaringan Alumni only with the member's recorded consent.
        if (consent && consent.get(it.userId) !== true) { results.push({ userId: it.userId, result: 'no_consent' }); continue; }
        results.push({
          userId: it.userId,
          result: await change(async (t, onUndo) => {
            const m = await t.lockMember(it.userId);
            if (!m || m.verifiedAt === null) throw new PanelError(409, 'not_verified');
            const roles = await logto.rolesOf(it.userId);
            if (roles === null) throw new PanelError(409, 'changed');
            const current = managedRole(roles);
            if (current !== it.from) throw new PanelError(409, 'changed');
            if (current === role) return 'unchanged';
            await t.log({ actorId, userId: it.userId, action: 'set_role', field: 'role', oldValue: current, newValue: role });
            const removed = [];
            onUndo(async () => {
              await logto.removeRole(it.userId, role);
              for (const r of removed) await logto.addRole(it.userId, r);
            });
            await logto.addRole(it.userId, role);
            for (const r of MANAGED_ROLES.filter((x) => x !== role && roles.includes(x))) {
              await logto.removeRole(it.userId, r);
              removed.push(r);
            }
            return 'ok';
          }),
        });
      }
      return results;
    },

    /** Set the membership type by hand (override on), or give it back to
     * the lifecycle job (type "auto", override off). Item: {userId, version}. */
    async setType(actorId, body) {
      const type = body?.type;
      if (![...TYPES, 'auto'].includes(type)) throw new PanelError(400, 'bad_request');
      const list = items(body.items);
      const results = [];
      for (const it of list) {
        if (!userIdOk(it?.userId) || typeof it.version !== 'string') { results.push({ userId: null, result: 'bad_request' }); continue; }
        if (it.userId === actorId) { results.push({ userId: it.userId, result: 'own_account' }); continue; }
        results.push({
          userId: it.userId,
          result: await change(async (t) => {
            const m = await t.lockMember(it.userId);
            if (!m || m.version !== it.version) throw new PanelError(409, 'changed');
            if (type === 'auto') {
              if (!m.override) return 'unchanged';
              // The job sets the type again on its next run.
              await t.setType(it.userId, m.membershipType, false);
              await t.log({ actorId, userId: it.userId, action: 'set_automatic', field: 'membership_type', oldValue: m.membershipType, newValue: null });
              return 'ok';
            }
            if (m.override && m.membershipType === type) return 'unchanged';
            await t.setType(it.userId, type, true);
            await t.log({ actorId, userId: it.userId, action: 'set_membership_type', field: 'membership_type', oldValue: m.membershipType, newValue: type });
            return 'ok';
          }),
        });
      }
      return results;
    },

    /** Accept or refuse corrections. Item: {id}. */
    async decide(actorId, body) {
      const accept = body?.accept;
      if (typeof accept !== 'boolean') throw new PanelError(400, 'bad_request');
      const list = items(body.items);
      const results = [];
      for (const it of list) {
        const id = it?.id;
        if (!Number.isSafeInteger(id) || id < 1) { results.push({ id: null, result: 'bad_request' }); continue; }
        results.push({
          id,
          result: await change(async (t) => {
            const c = await t.lockCorrection(id);
            if (!c) throw new PanelError(409, 'changed');
            if (c.userId === actorId) throw new PanelError(403, 'own_account');
            if (c.field === 'campus_email') throw new PanelError(409, 'admin_session');
            const m = await t.lockMember(c.userId);
            if (!m) throw new PanelError(409, 'changed');
            const old = c.field === 'university' ? m.university
              : c.field === 'study_level' ? m.studyLevel
                : c.field === 'expected_graduation' ? m.expectedGraduation
                  : m.programmeLength;
            if (accept) {
              const value = correctionValue(c.field, c.proposed);
              if (value === null) throw new PanelError(409, 'invalid_value');
              await t.applyCorrection(c.userId, c.field, value);
            }
            await t.decideCorrection(id, accept);
            await t.log({
              actorId, userId: c.userId, action: accept ? 'accept_correction' : 'refuse_correction', field: c.field, oldValue: old, newValue: c.proposed,
            });
            return 'ok';
          }),
        });
      }
      return results;
    },
  };
}
