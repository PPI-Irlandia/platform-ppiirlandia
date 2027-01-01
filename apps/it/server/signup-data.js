// What the IT panel reads from a new member's customData in Logto, and the
// one rule for "finished pendataan" (guardrail MEM-15, docs/signup-alert.md).
//
// The study values are typed by the member, so they are checked here again
// (SEC-03) exactly as the daily lifecycle job does
// (apps/sso/tools/lifecycle/lib.mjs: readMemberData and the study details in
// plan). The job's file is not in the panel's image, so this is a copy;
// tests/unit/signup-data.test.js runs both over the same cases and fails
// when they differ.
//
// Never read here: phone, county, consents, the alternative email or any
// other key.

import { createHash } from 'node:crypto';

export const LEVELS = Object.freeze(['foundation', 'bachelor', 'master', 'phd', 'other']);
/** Lama program studi (privacy notice v1.5): a category, never months. */
export const PROGRAMME_LENGTHS = Object.freeze(['under_1_year', '1_year_or_more']);
export const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

// "Program studi": the same two lines and function in
// apps/platform/web/notice.js (explained there) and apps/sso/tools/lifecycle/lib.mjs.
const NAME_REFUSED = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u;
const NAME_LINK = /@|:\/\/|\bhttps?:|\bwww\.|(?:^|[^a-z0-9])(?:t\.me|x\.com)\/|[a-z0-9-]{2,}\.(?:com|net|org|edu|gov|info|io|ie|id|eu|uk|co|me|ly|app|dev|xyz|link|site|online)(?![a-z0-9])/i;

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * Whether the member finished pendataan ("Simpan dan aktifkan akun" sets
 * customData.noticeRead). The sign-up alert to Discord and the list "Menunggu
 * verifikasi" both ask this function, so everyone with an alert is listed.
 */
export function finishedPendataan(customData) {
  const notice = customData?.noticeRead;
  return typeof notice === 'object' && notice !== null;
}

/** "YYYY-MM", within 30 years back and 10 ahead of `today`. */
function isMonth(value, today) {
  const m = typeof value === 'string' ? MONTH.exec(value) : null;
  if (!m) return false;
  const y = Number(m[1]);
  return y >= today.getUTCFullYear() - 30 && y <= today.getUTCFullYear() + 10;
}

/** Programme name ("Program studi"): trimmed, spaces collapsed, 2 to 100
 * characters, no control characters, link or email address. Else null. */
export function normalizeProgrammeName(input) {
  if (typeof input !== 'string' || NAME_REFUSED.test(input.trim())) return null;
  const name = input.trim().replace(/\s+/g, ' ');
  const { length } = [...name];
  return length >= 2 && length <= 100 && !NAME_LINK.test(name) ? name : null;
}

/**
 * The study details the job would save for an account that has none yet. A
 * value that fails the checks is null (left out, as the job does); so is a
 * later graduation the member asked for, which waits for IT (MEM-02).
 * `officialNames`: Set of the university names in apps/sso/docs/institutions.json.
 */
export function studyDetails(customData, { officialNames, today }) {
  const data = isObject(customData) ? customData : {};
  const display = has(data, 'display') && isObject(data.display) ? data.display : {};
  const requests = has(data, 'requests') && isObject(data.requests) ? data.requests : {};
  const shown = (field, ok) => (ok(display[field]) ? display[field] : null);
  const asked = (field, ok) => (isObject(requests[field]) && ok(requests[field].value) ? requests[field].value : null);

  const level = (v) => LEVELS.includes(v);
  const length = (v) => PROGRAMME_LENGTHS.includes(v);
  const month = (v) => isMonth(v, today);
  const graduation = shown('expectedGraduation', month);
  const askedGraduation = asked('expectedGraduation', month);
  return {
    university: shown('university', (v) => typeof v === 'string' && officialNames.has(v)),
    studyLevel: shown('studyLevel', level) ?? asked('studyLevel', level),
    programmeName: shown('programmeName', (v) => v !== undefined && normalizeProgrammeName(v) === v),
    expectedGraduation: askedGraduation !== null && (graduation === null || askedGraduation < graduation) ? askedGraduation : graduation,
    programmeLength: shown('programmeLength', length) ?? asked('programmeLength', length),
  };
}

/**
 * What IT saw when the list was opened, as one opaque value: the sign-in
 * email and the study details. The page sends it back with an approval, so
 * a change in between is noticed. Unlike the row's updated_at it stays the
 * same when the daily job only creates the row. Never logged.
 */
export function signupVersion(email, study) {
  return createHash('sha256')
    .update(JSON.stringify([email, study.university, study.studyLevel, study.programmeName, study.expectedGraduation, study.programmeLength]))
    .digest('hex');
}
