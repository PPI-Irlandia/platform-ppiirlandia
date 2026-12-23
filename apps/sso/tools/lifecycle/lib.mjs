// The lifecycle job's parts (docs/member-data.md section 5): reading Logto
// and Neon, deciding what to change (plan), and writing it. lifecycle.mjs
// runs them. Plain Node, no packages.
//
// Nothing here prints a name, an email, a user ID or any other value from a
// member: plan() returns counts for the log, and errors name a route or a
// step, never a value (like config/sync.mjs and tools/import).

import { spawn } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import institutionList from '../institutions.js';

export const DEFAULT_ENDPOINT = 'https://sso.ppiirlandia.com';
const MANAGEMENT_API = 'https://default.logto.app/api';
const REQUEST_MS = 30_000;
const PAGE_SIZE = 100; // Logto's largest page
const MAX_PAGES = 500;

/** More deletions than this in one run: the job changes nothing and waits
 * for a person to start it by hand with that number (member-data.md 5). */
export const BRAKE = 5;
/** Unverified self sign-ups are deleted this many months after sign-up
 * (privacy notice section 6). */
export const UNVERIFIED_MONTHS = 3;

/** The keys customData may have (member-data.md section 2). The job removes
 * any other. */
export const KEYS = Object.freeze(['schema', 'noticeRead', 'consents', 'phone', 'county', 'alternativeEmail', 'display', 'requests']);
export const CHOICES = Object.freeze(['phone', 'county', 'alumniNetwork']);
export const LEVELS = Object.freeze(['foundation', 'bachelor', 'master', 'phd', 'other']);
/** Lama program studi (privacy notice v1.5): the two choices, stored as a
 * category, never as months. */
export const PROGRAMME_LENGTHS = Object.freeze(['under_1_year', '1_year_or_more']);
export const COUNTIES = Object.freeze([
  'Carlow', 'Cavan', 'Clare', 'Cork', 'Donegal', 'Dublin', 'Galway', 'Kerry',
  'Kildare', 'Kilkenny', 'Laois', 'Leitrim', 'Limerick', 'Longford', 'Louth',
  'Mayo', 'Meath', 'Monaghan', 'Offaly', 'Roscommon', 'Sligo', 'Tipperary',
  'Waterford', 'Westmeath', 'Wexford', 'Wicklow',
]);

export class LifecycleError extends Error {}

// The same checks as the account pages (apps/platform/web/notice.js) and the
// import tool, so the job accepts exactly what the pages may save.
const EMAIL = /^[^@\s"<>,;]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const E164 = /^\+[1-9][0-9]{7,14}$/;
const VERSION = /^[0-9]{1,2}\.[0-9]{1,2}$/;
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
/** ppi.member_emails keeps addresses up to 128 characters. */
const STORED_EMAIL_MAX = 128;

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** A lowercased, trimmed address that passes the check, or null. */
export function cleanEmail(value, max = 254) {
  return typeof value === 'string' && value.length <= max && value === value.trim().toLowerCase() && EMAIL.test(value) ? value : null;
}

/** "YYYY-MM", within 30 years back and 10 ahead of `today`. */
export function isMonth(value, today) {
  const m = typeof value === 'string' ? MONTH.exec(value) : null;
  if (!m) return false;
  const y = Number(m[1]);
  return y >= today.getUTCFullYear() - 30 && y <= today.getUTCFullYear() + 10;
}

/** A device time from customData as ISO 8601 UTC, or null. */
function deviceTime(at) {
  return typeof at === 'string' && ISO.test(at) && Number.isFinite(Date.parse(at)) ? new Date(at).toISOString() : null;
}

/** `ms` plus whole months, in UTC. */
export function addMonths(ms, months) {
  const d = new Date(ms);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.getTime();
}

/** First day of the month after "YYYY-MM": graduation counts as passed then
 * (as in the import tool). `plusYears` moves it on. */
function monthOver(month, plusYears = 0) {
  const [y, m] = month.split('-').map(Number);
  return Date.UTC(y + plusYears, m, 1);
}

// --------------------------------------------------------- customData --
/**
 * What the member's customData says, checked again (SEC-03). Values that fail
 * the checks are left out and counted in `invalid`. `officialNames`: the
 * official university names from docs/institutions.json.
 */
export function readMemberData(customData, { officialNames, today }) {
  const data = isObject(customData) ? customData : {};
  const out = {
    consents: {}, phone: null, county: null, alternative: null,
    display: { university: null, studyLevel: null, expectedGraduation: null, programmeLength: null }, displayAt: 0,
    requests: {}, unknownKeys: Object.keys(data).filter((k) => !KEYS.includes(k)).length, invalid: 0,
  };
  const bad = () => (out.invalid += 1);

  if (has(data, 'noticeRead')) {
    const n = data.noticeRead;
    if (isObject(n) && typeof n.version === 'string' && VERSION.test(n.version)) {
      out.consents.notice = { given: true, version: n.version, deviceAt: deviceTime(n.at) };
    } else bad();
  }
  if (has(data, 'consents')) {
    if (!isObject(data.consents)) bad();
    else {
      for (const choice of CHOICES) {
        const c = data.consents[choice];
        if (c === undefined) continue;
        if (isObject(c) && typeof c.given === 'boolean' && typeof c.version === 'string' && VERSION.test(c.version)) {
          out.consents[choice] = { given: c.given, version: c.version, deviceAt: deviceTime(c.at) };
        } else bad();
      }
    }
  }
  if (has(data, 'phone')) {
    if (typeof data.phone === 'string' && E164.test(data.phone)) out.phone = data.phone;
    else bad();
  }
  if (has(data, 'county')) {
    if (COUNTIES.includes(data.county)) out.county = data.county;
    else bad();
  }
  if (has(data, 'alternativeEmail')) {
    const address = isObject(data.alternativeEmail) ? cleanEmail(data.alternativeEmail.address) : null;
    if (address) out.alternative = address;
    else bad();
  }
  if (has(data, 'display')) {
    const d = data.display;
    if (!isObject(d)) bad();
    else {
      if (d.university !== undefined) {
        if (typeof d.university === 'string' && officialNames.has(d.university)) out.display.university = d.university;
        else bad();
      }
      if (d.studyLevel !== undefined) {
        if (LEVELS.includes(d.studyLevel)) out.display.studyLevel = d.studyLevel;
        else bad();
      }
      if (d.expectedGraduation !== undefined) {
        if (isMonth(d.expectedGraduation, today)) out.display.expectedGraduation = d.expectedGraduation;
        else bad();
      }
      if (d.programmeLength !== undefined) {
        if (PROGRAMME_LENGTHS.includes(d.programmeLength)) out.display.programmeLength = d.programmeLength;
        else bad();
      }
      const at = deviceTime(d.at);
      out.displayAt = at ? Date.parse(at) : 0;
    }
  }
  if (has(data, 'requests')) {
    const r = data.requests;
    if (!isObject(r)) bad();
    else {
      for (const [field, ok] of [
        ['studyLevel', (v) => LEVELS.includes(v)],
        ['expectedGraduation', (v) => isMonth(v, today)],
        ['programmeLength', (v) => PROGRAMME_LENGTHS.includes(v)],
      ]) {
        if (r[field] === undefined) continue;
        if (isObject(r[field]) && ok(r[field].value)) {
          const at = deviceTime(r[field].at);
          out.requests[field] = { value: r[field].value, at: at ? Date.parse(at) : 0 };
        } else bad();
      }
    }
  }
  return out;
}

/**
 * The customData to write back: unknown keys removed; phone and county
 * removed without a given consent (MEM-10); the requests IT answered or the
 * job applied removed; `display` set (an object), removed (null) or kept
 * (undefined). Every other key stays as it is: Logto replaces customData
 * whole, so the caller sends all of it back.
 */
export function fixCustomData(customData, { display, dropRequests = [] } = {}) {
  const data = isObject(customData) ? { ...customData } : {};
  let removedOptional = 0;
  let removedUnknown = 0;
  let changed = false;
  for (const k of Object.keys(data)) {
    if (!KEYS.includes(k)) {
      delete data[k];
      removedUnknown += 1;
    }
  }
  const consents = isObject(data.consents) ? data.consents : {};
  for (const key of ['phone', 'county']) {
    if (has(data, key) && !(isObject(consents[key]) && consents[key].given === true)) {
      delete data[key];
      removedOptional += 1;
    }
  }
  if (dropRequests.length && isObject(data.requests)) {
    const requests = { ...data.requests };
    for (const f of dropRequests) {
      if (has(requests, f)) {
        delete requests[f];
        changed = true;
      }
    }
    if (Object.keys(requests).length) data.requests = requests;
    else delete data.requests;
  }
  if (display === null && has(data, 'display')) {
    delete data.display;
    changed = true;
  } else if (isObject(display)) {
    data.schema = 1;
    data.display = display;
    changed = true;
  }
  return { data, changed: changed || removedOptional > 0 || removedUnknown > 0, removedOptional, removedUnknown };
}

// ------------------------------------------------------------- planning --
export const COUNTS = Object.freeze([
  'accounts', 'memberRows', 'membersAdded', 'verified',
  'emailsAdded', 'emailsVerified', 'emailsRemoved', 'emailsTaken', 'emailsNotRecorded',
  'consentsRecorded',
  'studyApplied', 'correctionsQueued', 'requestsAnswered', 'correctionsWaiting', 'correctionsCleaned',
  'changesCleaned',
  'typeSet', 'typeUnknown',
  'customDataFixed', 'optionalRemoved', 'unknownKeysRemoved', 'invalid',
  'unverifiedDeleted', 'deleteRetry', 'deletingHasRole', 'statsRows', 'statsNoYear',
  'waiting', 'waitingOutsideList', 'endedDue', 'inactiveDue', 'irelandDue',
]);

/**
 * Decides everything one run does, from what it read. Pure: no I/O.
 *
 *  users:  [{ id, primaryEmail, customData, createdAt, updatedAt,
 *            lastSignInAt, roleNames }] from Logto (times in ms)
 *  neon:   Neon.snapshot()
 *  institutions: docs/institutions.json, parsed
 *  today, now: Date
 *
 * Returns { counts, neon, fixes, deletes }: `neon` the lists for one Neon
 * transaction (applySql), `fixes` the customData changes, `deletes` the
 * Logto accounts to delete after Neon.
 */
export function plan({ users, neon, institutions, today, now }) {
  const t = today.getTime();
  const nowIso = now.toISOString();
  const officialNames = new Set(institutions.institutions.map((i) => i.name));
  const domains = institutions.institutions.flatMap((i) => i.domains.map((d) => d.domain));
  const counts = Object.fromEntries(COUNTS.map((k) => [k, 0]));
  counts.accounts = users.length;
  counts.memberRows = neon.members.length;
  counts.correctionsCleaned = neon.old_corrections;
  // null until sql/it-panel.sql made the IT change log.
  counts.changesCleaned = neon.old_changes ?? null;
  counts.correctionsWaiting = neon.corrections.filter((c) => !c.decided_at).length;

  const members = new Map(neon.members.map((m) => [m.user_id, m]));
  const claimed = new Map();
  const slotsOf = new Map();
  for (const e of neon.emails) {
    claimed.set(e.email, e.user_id);
    if (!slotsOf.has(e.user_id)) slotsOf.set(e.user_id, {});
    slotsOf.get(e.user_id)[e.kind] = { email: e.email, verified: e.verified };
  }
  const correctionsOf = new Map();
  for (const c of neon.corrections) {
    if (!correctionsOf.has(c.user_id)) correctionsOf.set(c.user_id, []);
    correctionsOf.get(c.user_id).push(c);
  }
  const latest = new Map(neon.consents.map((c) => [`${c.user_id}\u0000${c.choice}`, c]));

  const out = {
    deleteEmails: [], addMembers: [], verify: [], undelete: [], study: [], membershipType: [],
    addEmails: [], verifyEmails: [], consents: [], corrections: [], stats: [], markDeleting: [],
  };
  const fixes = [];
  const deletes = [];

  for (const u of users) {
    const m = members.get(u.id);
    const hasRole = u.roleNames.length > 0;
    const cd = readMemberData(u.customData, { officialNames, today });
    const primary = cleanEmail(String(u.primaryEmail ?? '').trim().toLowerCase(), STORED_EMAIL_MAX);

    // A deletion that did not finish last time: retried, unless IT gave a
    // role since (then the account is kept and counted for IT).
    if (m?.status === 'deleting') {
      if (hasRole) {
        out.undelete.push(u.id);
        counts.deletingHasRole += 1;
      } else {
        deletes.push(u.id);
        counts.deleteRetry += 1;
      }
      continue;
    }

    const override = m?.status_override === true;
    // Unverified self sign-ups: deleted 3 months after sign-up, with one
    // anonymous statistics row (MEM-11); its year is empty when the
    // graduation year is unknown.
    if (!hasRole && !m?.verified && m?.source !== 'imported' && !override && addMonths(u.createdAt, UNVERIFIED_MONTHS) <= t) {
      if (!m) out.addMembers.push({ user_id: u.id, verified: false });
      out.markDeleting.push(u.id);
      deletes.push(u.id);
      counts.unverifiedDeleted += 1;
      const graduation = m?.expected_graduation ?? cd.display.expectedGraduation;
      const parsed = graduation ? Number(graduation.slice(0, 4)) : 0;
      const year = parsed >= 2000 && parsed <= 2200 ? parsed : null; // the table's check
      out.stats.push({
        university: m?.university ?? cd.display.university,
        study_level: m?.study_level ?? cd.display.studyLevel,
        year,
        county: cd.consents.county?.given === true && cd.county ? cd.county : null,
      });
      counts.statsRows += 1;
      if (year === null) counts.statsNoYear += 1;
      continue;
    }

    if (!hasRole) {
      counts.waiting += 1;
      if (primary && !institutionList.isUniversityEmail(primary, domains)) counts.waitingOutsideList += 1;
    }

    // The ppi.members row, and verification (IT gave a role).
    const row = m ? { ...m } : {
      user_id: u.id, source: 'self_signup', verified: hasRole, eligible: false, membership_type: null,
      university: null, study_level: null, expected_graduation: null, programme_length: null,
      status: 'active', status_override: false, ireland_due: true,
    };
    if (!m) {
      out.addMembers.push({ user_id: u.id, verified: hasRole });
      counts.membersAdded += 1;
      if (hasRole) counts.verified += 1;
    } else if (hasRole && !m.verified) {
      out.verify.push(u.id);
      row.verified = true;
      counts.verified += 1;
    }

    // Emails (section 1a). `claimed` holds every recorded address, so one
    // address never goes to two accounts.
    const slots = { ...(slotsOf.get(u.id) ?? {}) };
    const alternative = cd.alternative && cd.alternative.length <= STORED_EMAIL_MAX ? cd.alternative : null;
    if (cd.alternative && !alternative) counts.invalid += 1;
    const taken = new Set(); // counted once per account and address
    const addEmail = (email, kind, source, verified) => {
      const owner = claimed.get(email);
      if (owner !== undefined) {
        if (owner !== u.id && !taken.has(email)) {
          taken.add(email);
          counts.emailsTaken += 1;
        }
        return;
      }
      out.addEmails.push({ email, user_id: u.id, kind, source, verified });
      claimed.set(email, u.id);
      slots[kind] = { email, verified };
      counts.emailsAdded += 1;
    };
    if (slots.alternative && slots.alternative.email !== alternative && slots.alternative.email !== primary) {
      // Taken back by the member (and not the sign-in email): removed.
      out.deleteEmails.push({ email: slots.alternative.email, user_id: u.id });
      claimed.delete(slots.alternative.email);
      delete slots.alternative;
      counts.emailsRemoved += 1;
    }
    if (!slots.campus && primary && primary !== alternative && slots.alternative?.email !== primary) {
      addEmail(primary, 'campus', 'self_signup', true);
    }
    if (alternative && slots.alternative?.email !== alternative && slots.campus?.email !== alternative) {
      if (slots.alternative) counts.emailsNotRecorded += 1;
      else addEmail(alternative, 'alternative', 'member', alternative === primary);
    }
    if (primary && slots.campus?.email !== primary && slots.alternative?.email !== primary) {
      if (slots.alternative) counts.emailsNotRecorded += 1;
      else addEmail(primary, 'alternative', 'member', true);
    }
    for (const kind of ['campus', 'alternative']) {
      const s = slots[kind];
      if (s && s.email === primary && !s.verified && !out.addEmails.some((e) => e.email === s.email)) {
        out.verifyEmails.push({ email: s.email, user_id: u.id });
        s.verified = true;
        counts.emailsVerified += 1;
      }
    }

    // Consents and the notice acknowledgement: a new record when it is new
    // or changed, with Logto's updatedAt from the same answer as the official
    // time ("Official consent time").
    if (Number.isFinite(u.updatedAt)) {
      for (const [choice, v] of Object.entries(cd.consents)) {
        const last = latest.get(`${u.id}\u0000${choice}`);
        const lastAt = last?.device_at ? Date.parse(last.device_at) : null;
        const at = v.deviceAt ? Date.parse(v.deviceAt) : null;
        if (!last || last.given !== v.given || last.version !== v.version || lastAt !== at) {
          out.consents.push({
            user_id: u.id, choice, given: v.given, version: v.version, device_at: v.deviceAt,
            recorded_at: new Date(u.updatedAt).toISOString(),
          });
          counts.consentsRecorded += 1;
        }
      }
    }

    // Study details (section 1b). Direct changes go to Neon; a later
    // graduation, a different study level or a different programme length
    // waits for IT (MEM-02). The page's split is checked again here (SEC-03).
    const official = {
      university: row.university, study_level: row.study_level,
      expected_graduation: row.expected_graduation, programme_length: row.programme_length ?? null,
    };
    const change = {};
    const dropRequests = [];
    const mine = correctionsOf.get(u.id) ?? [];
    const queue = (field, proposed, at) => {
      const same = mine.filter((c) => c.field === field && c.proposed === proposed);
      if (same.some((c) => !c.decided_at)) return 'waiting';
      if (same.some((c) => Date.parse(c.decided_at) > at)) return 'answered';
      if (!out.corrections.some((c) => c.user_id === u.id && c.field === field && c.proposed === proposed)) {
        out.corrections.push({ user_id: u.id, field, proposed });
        counts.correctionsQueued += 1;
        counts.correctionsWaiting += 1;
      }
      return 'queued';
    };
    const set = (field, value) => {
      change[field] = value;
      official[field] = value;
    };

    if (cd.display.university && cd.display.university !== official.university) set('university', cd.display.university);

    // Study level and programme length: a first value applies, a different
    // one waits for IT.
    const firstOrIt = (field, key) => {
      const value = cd.display[key];
      const request = cd.requests[key];
      if (value && value !== official[field]) {
        if (official[field] === null) set(field, value);
        else if (!request) queue(field, value, cd.displayAt);
      }
      if (request) {
        if (request.value === official[field]) dropRequests.push(key);
        else if (official[field] === null) {
          set(field, request.value);
          dropRequests.push(key);
        } else if (queue(field, request.value, request.at) === 'answered') {
          dropRequests.push(key);
          counts.requestsAnswered += 1;
        }
      }
    };
    firstOrIt('study_level', 'studyLevel');
    firstOrIt('programme_length', 'programmeLength');

    const graduation = cd.display.expectedGraduation;
    const graduationRequest = cd.requests.expectedGraduation;
    if (graduation && graduation !== official.expected_graduation) {
      if (official.expected_graduation === null || graduation < official.expected_graduation) set('expected_graduation', graduation);
      else if (!graduationRequest) queue('expected_graduation', graduation, cd.displayAt);
    }
    if (graduationRequest) {
      const value = graduationRequest.value;
      if (official.expected_graduation !== null && value > official.expected_graduation) {
        if (queue('expected_graduation', value, graduationRequest.at) === 'answered') {
          dropRequests.push('expectedGraduation');
          counts.requestsAnswered += 1;
        }
      } else {
        if (value !== official.expected_graduation) set('expected_graduation', value);
        dropRequests.push('expectedGraduation');
      }
    }
    if (Object.keys(change).length) {
      out.study.push({
        user_id: u.id,
        ...change,
        ...(change.expected_graduation ? { expected_graduation: `${change.expected_graduation}-01` } : {}),
      });
      counts.studyApplied += 1;
    }

    // Membership type (AD Pasal 18, MEM-07): only for verified, eligible,
    // active members that IT did not take over.
    if (row.verified && row.eligible && row.status === 'active' && !override) {
      const grad = official.expected_graduation;
      let type = null;
      if (grad && t >= monthOver(grad, 5)) counts.endedDue += 1;
      else if (grad && t >= monthOver(grad)) type = 'luar_biasa';
      else if (grad && official.programme_length === '1_year_or_more') type = 'biasa';
      else if (grad && official.programme_length === 'under_1_year') type = 'luar_biasa';
      else counts.typeUnknown += 1;
      if (type && type !== row.membership_type) {
        out.membershipType.push({ user_id: u.id, membership_type: type });
        counts.typeSet += 1;
      }
      if (row.ireland_due) counts.irelandDue += 1;
    }

    // Inactivity (MEM-09): counted from 30 days before the 3 years are up.
    const lastSeen = Number.isFinite(u.lastSignInAt) ? u.lastSignInAt : u.createdAt;
    if (t >= addMonths(lastSeen, 36) - 30 * 86_400_000) counts.inactiveDue += 1;

    // The member's display copy gets Neon's values back (section 1b).
    const want = Object.fromEntries(Object.entries({
      campusEmail: slots.campus?.email ?? null,
      university: official.university,
      studyLevel: official.study_level,
      expectedGraduation: official.expected_graduation,
      programmeLength: official.programme_length,
    }).filter(([, v]) => v !== null && v !== undefined));
    const data = isObject(u.customData) ? u.customData : {};
    let display;
    if (has(data, 'display')) {
      const shown = data.display;
      const same = isObject(shown)
        && Object.keys(shown).every((k) => k === 'at' || has(want, k))
        && Object.keys(want).every((k) => shown[k] === want[k]);
      if (!same) display = Object.keys(want).length ? { ...want, at: nowIso } : null;
    } else if (Object.keys(want).length) {
      display = { ...want, at: nowIso };
    }

    const fix = fixCustomData(u.customData, { display, dropRequests });
    if (fix.changed) {
      fixes.push({ userId: u.id, read: u.customData, display, dropRequests });
      counts.customDataFixed += 1;
      counts.optionalRemoved += fix.removedOptional;
      if (fix.removedUnknown) counts.unknownKeysRemoved += 1;
    }
    counts.invalid += cd.invalid;
  }

  // Statistics rows in a random order, so their order says nothing.
  for (let i = out.stats.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [out.stats[i], out.stats[j]] = [out.stats[j], out.stats[i]];
  }
  return { counts, neon: out, fixes, deletes };
}

/** Whether the parts of customData the job's display write depends on are
 * still as the job read them. */
export function sameStudyParts(a, b) {
  const pick = (x) => JSON.stringify(isObject(x) ? [x.display ?? null, x.requests ?? null] : [null, null]);
  return pick(a) === pick(b);
}

// ---------------------------------------------------------------- Logto --
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function errorCode(res) {
  try {
    const body = await res.json();
    return typeof body?.code === 'string' && /^[\w.]{1,100}$/.test(body.code) ? body.code
      : typeof body?.error === 'string' && /^[\w.]{1,100}$/.test(body.error) ? body.error : '';
  } catch {
    return '';
  }
}

export class Logto {
  constructor(endpoint, { fetchImpl = globalThis.fetch, wakeMs = 90_000, retryMs = 3_000 } = {}) {
    this.endpoint = endpoint;
    this.fetch = fetchImpl;
    this.wakeMs = wakeMs;
    this.retryMs = retryMs;
    this.token = undefined;
  }

  /** Client credentials grant; waits for a cold Logto (Cloud Run start). */
  async signIn(appId, appSecret) {
    const basic = Buffer.from(`${encodeURIComponent(appId)}:${encodeURIComponent(appSecret)}`).toString('base64');
    const body = new URLSearchParams({ grant_type: 'client_credentials', resource: MANAGEMENT_API, scope: 'all' });
    const deadline = Date.now() + this.wakeMs;
    for (;;) {
      let res;
      try {
        res = await this.fetch(`${this.endpoint}/oidc/token`, {
          method: 'POST',
          headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
          body,
          signal: AbortSignal.timeout(REQUEST_MS),
        });
      } catch {
        res = undefined;
      }
      if (res?.ok) {
        let data;
        try {
          data = await res.json();
        } catch {
          data = undefined;
        }
        if (typeof data?.access_token !== 'string') throw new LifecycleError('Logto sent no access token');
        this.token = data.access_token;
        return;
      }
      if (res && ![502, 503, 504].includes(res.status)) {
        const code = await errorCode(res);
        throw new LifecycleError(`Logto refused the lifecycle app's sign-in: ${res.status}${code ? ` ${code}` : ''} (check SSO_LIFECYCLE_APP_ID, SSO_LIFECYCLE_APP_SECRET and the app's role)`);
      }
      if (Date.now() + this.retryMs >= deadline) throw new LifecycleError(`Logto did not answer within ${Math.round(this.wakeMs / 1000)} s`);
      await sleep(this.retryMs);
    }
  }

  /** Errors name the route, never a user ID or a value. `missing`: what a
   * 404 returns instead of an error. */
  async call(method, path, route, body, { missing } = {}) {
    let res;
    try {
      res = await this.fetch(`${this.endpoint}/api${path}`, {
        method,
        headers: { authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_MS),
      });
    } catch {
      throw new LifecycleError(`${method} ${route}: no answer from Logto`);
    }
    if (res.status === 404 && missing !== undefined) return missing;
    if (!res.ok) {
      const code = await errorCode(res);
      throw new LifecycleError(`${method} ${route}: Logto answered ${res.status}${code ? ` ${code}` : ''}`);
    }
    if (res.status === 204) return undefined;
    try {
      return await res.json();
    } catch {
      throw new LifecycleError(`${method} ${route}: Logto sent an answer that is not JSON`);
    }
  }

  async paged(path, route) {
    const all = [];
    const join = path.includes('?') ? '&' : '?';
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const items = await this.call('GET', `${path}${join}page=${page}&page_size=${PAGE_SIZE}`, route);
      if (!Array.isArray(items)) throw new LifecycleError(`GET ${route}: Logto sent something other than a list`);
      all.push(...items);
      if (items.length < PAGE_SIZE) return all;
    }
    throw new LifecycleError(`GET ${route}: more than ${MAX_PAGES * PAGE_SIZE} entries`);
  }

  /** Every account with what the job needs, and its role names (through the
   * roles' member lists: one request per role and page, not per account). */
  async readAccounts() {
    const users = await this.paged('/users', '/users');
    const roles = await this.paged('/roles?type=User', '/roles');
    const roleNames = new Map();
    for (const role of roles) {
      if (role?.type !== 'User') continue;
      for (const u of await this.paged(`/roles/${encodeURIComponent(role.id)}/users`, '/roles/:id/users')) {
        if (!roleNames.has(u.id)) roleNames.set(u.id, []);
        roleNames.get(u.id).push(role.name);
      }
    }
    const seen = new Set();
    const out = [];
    for (const u of users) {
      if (typeof u?.id !== 'string' || seen.has(u.id)) continue;
      if (!Number.isFinite(u.createdAt)) throw new LifecycleError('GET /users: an account without createdAt');
      seen.add(u.id);
      out.push({
        id: u.id,
        primaryEmail: typeof u.primaryEmail === 'string' ? u.primaryEmail : null,
        customData: isObject(u.customData) ? u.customData : {},
        createdAt: u.createdAt,
        updatedAt: u.updatedAt,
        lastSignInAt: u.lastSignInAt ?? null,
        roleNames: roleNames.get(u.id) ?? [],
      });
    }
    return out;
  }

  /** Role names of one account; null when the account is gone. */
  async rolesOf(id) {
    const roles = await this.call('GET', `/users/${encodeURIComponent(id)}/roles?page=1&page_size=${PAGE_SIZE}`, '/users/:id/roles', undefined, { missing: null });
    return roles === null ? null : roles.map((r) => r.name);
  }

  customData(id) {
    return this.call('GET', `/users/${encodeURIComponent(id)}/custom-data`, '/users/:id/custom-data');
  }

  /** Replaces customData whole: read it just before, send all of it. Not
   * PATCH /users/:id/custom-data: that one merges the top-level keys, so a
   * removed key (phone without consent, an answered request) would stay. */
  async setCustomData(id, customData) {
    await this.call('PATCH', `/users/${encodeURIComponent(id)}`, '/users/:id', { customData });
  }

  /** Deletes the account (its ppi rows go with it, on delete cascade). An
   * account already gone counts as done. */
  async deleteUser(id) {
    await this.call('DELETE', `/users/${encodeURIComponent(id)}`, '/users/:id', undefined, { missing: null });
  }
}

// ----------------------------------------------------------------- Neon --
/** The connection string as libpq variables, so that it never appears on a
 * command line (visible to other programs on the computer). */
export function pgEnv(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new LifecycleError('SSO_LIFECYCLE_DB_URL is not a connection string');
  }
  if (!['postgres:', 'postgresql:'].includes(u.protocol) || !u.hostname || !u.username) {
    throw new LifecycleError('SSO_LIFECYCLE_DB_URL must look like postgresql://ppi_lifecycle:PASSWORD@HOST/DATABASE?sslmode=verify-full&sslrootcert=system');
  }
  if (decodeURIComponent(u.username) !== 'ppi_lifecycle') {
    throw new LifecycleError('SSO_LIFECYCLE_DB_URL must be for the role ppi_lifecycle (sql/lifecycle-role.sql)');
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const local = ['localhost', '127.0.0.1', '::1'].includes(host);
  // Neon: always check the server's certificate. Plain connections only to
  // this computer (tests).
  const sslmode = u.searchParams.get('sslmode') || (local ? 'prefer' : 'verify-full');
  if (!local && sslmode !== 'verify-full') {
    throw new LifecycleError('SSO_LIFECYCLE_DB_URL must end with ?sslmode=verify-full&sslrootcert=system');
  }
  const env = {
    PGHOST: host,
    PGPORT: u.port || '5432',
    PGUSER: 'ppi_lifecycle',
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, '')) || 'logto',
    PGSSLMODE: sslmode,
    PGAPPNAME: 'ppi-lifecycle',
  };
  if (sslmode === 'verify-full') env.PGSSLROOTCERT = u.searchParams.get('sslrootcert') || 'system';
  const binding = u.searchParams.get('channel_binding');
  if (binding) env.PGCHANNELBINDING = binding;
  return env;
}

/** A value as a dollar-quoted SQL literal with a random tag. */
export function jsonLiteral(value) {
  const text = JSON.stringify(value);
  for (;;) {
    const tag = `$ppi${randomBytes(6).toString('hex')}$`;
    if (!text.includes(tag)) return `${tag}${text}${tag}::jsonb`;
  }
}

/** Runs SQL with psql (stops on the first error; the SQL brings its own
 * transaction). Returns stdout. Errors keep only psql's ERROR line: its
 * DETAIL can show values. */
export function runPsql(sql, { psql = 'psql', env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(psql, ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', () => reject(new LifecycleError(`could not start ${psql === 'psql' ? 'psql' : 'PPI_PSQL'}`)));
    child.on('close', (code) => {
      if (code === 0) return resolve(out);
      const line = err.split('\n').find((l) => /ERROR:|FATAL:|could not connect|connection to server/.test(l)) ?? `psql stopped (${code})`;
      reject(new LifecycleError(`Neon: ${line.replace(/^.*?(ERROR|FATAL):\s*/, '$1: ').replace(/(password authentication failed for user)\s+"[^"]*"/, '$1 (the lifecycle role)').slice(0, 300)}`));
    });
    child.stdin.end(sql);
  });
}

/** What the job reads from Neon, as one JSON line. Only the latest consent
 * record per account and choice. old_changes (IT change log rows older than
 * 1 year) is null while ppi.it_changes does not exist yet (sql/it-panel.sql
 * not run): PL/pgSQL plans the count only when the table is there. */
export const SNAPSHOT_SQL = `set timezone = 'UTC';
do $$
begin
  if to_regclass('ppi.it_changes') is not null then
    perform set_config('ppi.old_changes',
      (select count(*) from ppi.it_changes where at < now() - interval '1 year')::text, false);
  end if;
end $$;
select json_build_object(
  'members', coalesce((select json_agg(json_build_object(
      'user_id', m.user_id, 'source', m.source, 'verified', m.verified_at is not null, 'eligible', m.eligible,
      'membership_type', m.membership_type, 'university', m.university, 'study_level', m.study_level,
      'expected_graduation', to_char(m.expected_graduation, 'YYYY-MM'), 'programme_length', m.programme_length,
      'status', m.status, 'status_override', m.status_override,
      'ireland_due', m.ireland_confirmed_at is null or m.ireland_confirmed_at < now() - interval '1 year'))
    from ppi.members m), '[]'::json),
  'emails', coalesce((select json_agg(json_build_object(
      'email', e.email, 'user_id', e.user_id, 'kind', e.kind, 'verified', e.verified_at is not null))
    from ppi.member_emails e), '[]'::json),
  'corrections', coalesce((select json_agg(json_build_object(
      'user_id', c.user_id, 'field', c.field, 'proposed', c.proposed, 'decided_at', c.decided_at))
    from ppi.member_corrections c), '[]'::json),
  'consents', coalesce((select json_agg(json_build_object(
      'user_id', l.user_id, 'choice', l.choice, 'given', l.given, 'version', l.version, 'device_at', l.device_at))
    from (select distinct on (user_id, choice) user_id, choice, given, version, device_at
            from ppi.member_consents order by user_id, choice, id desc) l), '[]'::json),
  'old_corrections', (select count(*) from ppi.member_corrections where decided_at < now() - interval '30 days'),
  'old_changes', nullif(current_setting('ppi.old_changes', true), '')::bigint
);
`;

/**
 * All Neon changes of one run, in one transaction, in this order (an
 * alternative email is removed before its replacement is added). Every step
 * prints "name=count". `commit: false` runs the same SQL and rolls it back:
 * the dry run uses it to check the changes against the real tables.
 */
export function applySql(n, { commit }) {
  const lit = jsonLiteral;
  const count = (name, dml) => `with done as (${dml} returning 1) select '${name}=' || count(*) from done;`;
  const doTag = `$do${randomBytes(6).toString('hex')}$`;
  return [
    'begin;',
    "set local timezone = 'UTC';",
    count('emails_removed', `delete from ppi.member_emails e using jsonb_to_recordset(${lit(n.deleteEmails)}) as x(email text, user_id text)
  where e.email = x.email and e.user_id = x.user_id and e.kind = 'alternative'`),
    count('members_added', `insert into ppi.members (user_id, source, verified_at)
  select x.user_id, 'self_signup', case when x.verified then now() end from jsonb_to_recordset(${lit(n.addMembers)}) as x(user_id text, verified boolean)
  on conflict (user_id) do nothing`),
    count('members_verified', `update ppi.members m set verified_at = now(), updated_at = now()
  from jsonb_array_elements_text(${lit(n.verify)}) as x(user_id) where m.user_id = x.user_id and m.verified_at is null`),
    count('members_undeleted', `update ppi.members m set status = 'active', updated_at = now()
  from jsonb_array_elements_text(${lit(n.undelete)}) as x(user_id) where m.user_id = x.user_id and m.status = 'deleting'`),
    count('study_updated', `update ppi.members m set
    university = case when x.v ? 'university' then x.v ->> 'university' else m.university end,
    study_level = case when x.v ? 'study_level' then x.v ->> 'study_level' else m.study_level end,
    expected_graduation = case when x.v ? 'expected_graduation' then (x.v ->> 'expected_graduation')::date else m.expected_graduation end,
    programme_length = case when x.v ? 'programme_length' then x.v ->> 'programme_length' else m.programme_length end,
    updated_at = now()
  from jsonb_array_elements(${lit(n.study)}) as x(v) where m.user_id = x.v ->> 'user_id'`),
    count('type_set', `update ppi.members m set membership_type = x.membership_type, updated_at = now()
  from jsonb_to_recordset(${lit(n.membershipType)}) as x(user_id text, membership_type text)
  where m.user_id = x.user_id and m.status = 'active' and not m.status_override and m.verified_at is not null and m.eligible
    and m.membership_type is distinct from x.membership_type`),
    count('emails_added', `insert into ppi.member_emails (email, user_id, kind, source, verified_at)
  select x.email, x.user_id, x.kind, x.source, case when x.verified then now() end
    from jsonb_to_recordset(${lit(n.addEmails)}) as x(email text, user_id text, kind text, source text, verified boolean)
  on conflict do nothing`),
    count('emails_verified', `update ppi.member_emails e set verified_at = now()
  from jsonb_to_recordset(${lit(n.verifyEmails)}) as x(email text, user_id text)
  where e.email = x.email and e.user_id = x.user_id and e.verified_at is null`),
    count('consents_added', `insert into ppi.member_consents (user_id, choice, given, version, device_at, recorded_at)
  select x.user_id, x.choice, x.given, x.version, x.device_at, x.recorded_at
    from jsonb_to_recordset(${lit(n.consents)}) as x(user_id text, choice text, given boolean, version text, device_at timestamptz, recorded_at timestamptz)`),
    count('corrections_added', `insert into ppi.member_corrections (user_id, field, proposed)
  select x.user_id, x.field, x.proposed from jsonb_to_recordset(${lit(n.corrections)}) as x(user_id text, field text, proposed text)`),
    // No "returning": the role may add statistics rows but never read them.
    `insert into ppi.member_stats (university, study_level, year, county)
  select x.university, x.study_level, x.year, x.county
    from jsonb_to_recordset(${lit(n.stats)}) as x(university text, study_level text, year smallint, county text);`,
    `select 'stats_added=${n.stats.length}';`,
    // Every account to delete must be marked, or nothing is saved.
    `do ${doTag}
declare marked integer;
begin
  update ppi.members m set status = 'deleting', updated_at = now()
    from jsonb_array_elements_text(${lit(n.markDeleting)}) as x(user_id)
   where m.user_id = x.user_id and m.verified_at is null and m.source = 'self_signup' and not m.status_override;
  get diagnostics marked = row_count;
  if marked <> ${n.markDeleting.length} then
    raise exception 'lifecycle: % of % account(s) to delete could not be marked; nothing was saved', marked, ${n.markDeleting.length};
  end if;
end ${doTag};`,
    `select 'marked_deleting=${n.markDeleting.length}';`,
    count('corrections_cleaned', "delete from ppi.member_corrections where decided_at < now() - interval '30 days'"),
    // IT change log rows older than 1 year (privacy notice v1.4). Skipped,
    // and no count printed, while the table does not exist yet.
    `do ${doTag}
declare purged bigint;
begin
  if to_regclass('ppi.it_changes') is not null then
    delete from ppi.it_changes where at < now() - interval '1 year';
    get diagnostics purged = row_count;
    perform set_config('ppi.changes_purged', purged::text, true);
  end if;
end ${doTag};`,
    "select 'changes_purged=' || current_setting('ppi.changes_purged', true) where current_setting('ppi.changes_purged', true) <> '';",
    commit ? 'commit;' : 'rollback;',
    '',
  ].join('\n');
}

/** "name=count" lines into an object. */
export function parseCounts(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = /^([a-z_]+)=(\d+)$/.exec(line.trim());
    if (m) out[m[1]] = Number(m[2]);
  }
  return out;
}

export class Neon {
  constructor(env, { psql = 'psql', run = runPsql } = {}) {
    this.env = env;
    this.psql = psql;
    this.run = run;
  }

  async snapshot() {
    const out = await this.run(SNAPSHOT_SQL, { psql: this.psql, env: this.env });
    let data;
    try {
      data = JSON.parse(out.trim());
    } catch {
      data = undefined;
    }
    if (!isObject(data) || !['members', 'emails', 'corrections', 'consents'].every((k) => Array.isArray(data[k]))) {
      throw new LifecycleError('Neon: unexpected answer when reading the ppi tables');
    }
    data.old_corrections = Number(data.old_corrections) || 0;
    data.old_changes = data.old_changes == null ? null : Number(data.old_changes) || 0;
    return data;
  }

  /** Runs all changes in one transaction; rolled back when `commit` is
   * false. Returns the counts. */
  async apply(changes, { commit }) {
    return parseCounts(await this.run(applySql(changes, { commit }), { psql: this.psql, env: this.env }));
  }
}

export { institutionList };
