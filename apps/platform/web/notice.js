// The member's own data in Logto (customData), shared by the dashboard
// (web/main.js) and the account pages (web/akun.js). Pure functions only, so
// tests/unit/notice.test.js can check them without a browser.
//
// Shape and rules: apps/sso/docs/member-data.md, sections 1a, 1b and 2.
// Wording shown to members: apps/sso/docs/privacy-notice/v1.14.md (B1, B3, C,
// D), word for word.
//
// customData is what the member says, never proof (anyone can send their own
// customData to Logto with their own sign-in). Every app that reads it checks
// it again with the read* functions here or the same rules
// (GUARDRAIL-EXCEPTIONS.md, SEC-03). Neon is the official record of the study
// details; customData.display is only the member's copy for display.

/** The privacy notice version the pages show. Raise it only together with
 * new approved wording (guardrail MEM-01). */
export const NOTICE_VERSION = '1.14';

/**
 * Optional data (consent, GDPR 6(1)(a), MEM-02). `since`: the notice
 * version that last changed what the member agrees to. A member with no
 * answer on record, or who said yes before `since`, is asked at the next
 * sign-in; nobody is asked twice for the same purpose (MEM-01: "only what is
 * new"). v1.2 widened the phone purpose ("... dan verifikasi akun"), so a
 * "yes" from v1.0 or v1.1 is asked again; a "no" stays a no. alumniNetwork
 * is asked on its own screen (B2, later).
 */
export const CHOICES = Object.freeze([
  Object.freeze({ key: 'phone', since: '1.2' }),
  Object.freeze({ key: 'county', since: '1.0' }),
]);

/** The notice version that added the study details and the alternative
 * email to B1 (the pendataan form). */
export const DETAILS_SINCE = '1.2';

/** The notice version that added the programme length to B1. A member who
 * read an earlier version (from DETAILS_SINCE on) is asked only this. */
export const PROGRAMME_SINCE = '1.5';

/** The notice version that added the programme name ("Program studi") to B1.
 * A member who read an earlier version is asked for it once, together with
 * the acknowledgement. */
export const PROGRAMME_NAME_SINCE = '1.14';

export const COUNTIES = Object.freeze([
  'Carlow', 'Cavan', 'Clare', 'Cork', 'Donegal', 'Dublin', 'Galway', 'Kerry',
  'Kildare', 'Kilkenny', 'Laois', 'Leitrim', 'Limerick', 'Longford', 'Louth',
  'Mayo', 'Meath', 'Monaghan', 'Offaly', 'Roscommon', 'Sligo', 'Tipperary',
  'Waterford', 'Westmeath', 'Wexford', 'Wicklow',
]);

/** Study levels (member-data.md section 2) and how the pages name them. */
export const STUDY_LEVELS = Object.freeze([
  Object.freeze({ value: 'foundation', label: 'Foundation' }),
  Object.freeze({ value: 'bachelor', label: 'Sarjana (S1)' }),
  Object.freeze({ value: 'master', label: 'Magister (S2)' }),
  Object.freeze({ value: 'phd', label: 'Doktor (S3)' }),
  Object.freeze({ value: 'other', label: 'Lainnya' }),
]);

/** Programme length (member-data.md section 2): a category, never months.
 * Labels: privacy notice v1.5, B1, word for word. Decides the membership
 * type (AD Pasal 18): 1 academic year or more is Anggota Biasa. */
export const PROGRAMME_LENGTHS = Object.freeze([
  Object.freeze({ value: 'under_1_year', label: 'Kurang dari 1 tahun akademik' }),
  Object.freeze({ value: '1_year_or_more', label: '1 tahun akademik atau lebih' }),
]);

/** Months before the expected graduation from which Pengaturan shows the
 * reminder to switch the sign-in email (notice part D). */
export const REMINDER_MONTHS = 6;

// E.164: "+", country code, up to 15 digits in total.
const E164 = /^\+[1-9][0-9]{7,14}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
// "Program studi": the same two lines in apps/it/server/signup-data.js and
// apps/sso/tools/lifecycle/lib.mjs (apps/it/tests/unit/signup-data.test.js
// compares the three), and never looser than the check in
// apps/sso/sql/ppi-members.sql. Refused: control and invisible characters;
// links and email addresses ("B.Sc." and "B.Com" are fine).
const NAME_REFUSED = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u;
const NAME_LINK = /@|:\/\/|\bhttps?:|\bwww\.|(?:^|[^a-z0-9])(?:t\.me|x\.com)\/|[a-z0-9-]{2,}\.(?:com|net|org|edu|gov|info|io|ie|id|eu|uk|co|me|ly|app|dev|xyz|link|site|online)(?![a-z0-9])/i;
// Same address check as the import tool (apps/sso/tools/import/lib.mjs).
const EMAIL = /^[^@\s"<>,;]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** Browser storage key: "<member ID>:<notice version>" once that member has
 * read the current notice in this browser. Lets the dashboard skip the
 * account page on later visits. Not proof of anything: the account page
 * decides from Logto's data. */
export const NOTICE_KEY = 'ppi-akun:notice';
/** Browser storage key: "<member ID>:student" or "<member ID>:alumni", so
 * the dashboard's waiting message (E1) names the right proof. Set by the
 * account pages next to NOTICE_KEY, from the graduation month. Wording only,
 * never proof of a status or a role. */
export const STATUS_KEY = 'ppi-akun:status';
/** Browser storage key: "1" after "Mengerti" on the information bar (C).
 * No personal data; kept after sign-out (once per browser, MEM-04). */
export const INFOBAR_KEY = 'ppi:infobar';
/** Browser storage key of the dashboard: the app permissions asked for at
 * sign-in, to notice new apps (no personal data). */
export const PLATFORM_SCOPES_KEY = 'ppi-platform:scopes';
/** Browser storage key of the account pages: the scopes asked for at
 * sign-in, to sign in again when they change (no personal data). */
export const ACCOUNT_SCOPES_KEY = 'ppi-akun:scopes';
/** sessionStorage keys of web/signin.js: the page to open after the sign-in
 * and when the tab last went to Logto (no personal data). */
export const PLATFORM_SIGNIN_KEY = 'ppi-platform:signin';
export const ACCOUNT_SIGNIN_KEY = 'ppi-akun:signin';

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Compares "1.2"-style versions: negative, 0 or positive. */
export function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Turns what the member typed into E.164, or null if it is not a phone
 * number. Spaces, dots, dashes and brackets are allowed; a leading 00 counts
 * as +.
 */
export function normalizePhone(input) {
  if (typeof input !== 'string' || input.length > 40) return null;
  let phone = input.trim().replace(/[\s.\-()]/g, '');
  if (phone.startsWith('00')) phone = `+${phone.slice(2)}`;
  return E164.test(phone) ? phone : null;
}

export function isCounty(value) {
  return typeof value === 'string' && COUNTIES.includes(value);
}

/** An email address lowercased and trimmed, or null. At most 254
 * characters (member-data.md section 2). */
export function normalizeEmail(input) {
  if (typeof input !== 'string') return null;
  const email = input.trim().toLowerCase();
  return email.length <= 254 && EMAIL.test(email) ? email : null;
}

/** The full name as Logto keeps it: spaces collapsed, 1 to 128 characters
 * (the import tool's rule). */
export function normalizeName(input) {
  if (typeof input !== 'string') return null;
  const name = input.trim().replace(/\s+/g, ' ');
  return name && name.length <= 128 && !CONTROL.test(name) ? name : null;
}

/** University: spaces collapsed, 1 to 200 characters. The account pages
 * offer only official names from apps/sso/docs/institutions.json (web/
 * campus.js) and show any other value as empty; this check is the format
 * only, so the dashboard does not need the list. */
export function normalizeUniversity(input) {
  if (typeof input !== 'string') return null;
  const university = input.trim().replace(/\s+/g, ' ');
  return university && university.length <= 200 && !CONTROL.test(university) ? university : null;
}

/** Programme name ("Program studi", member-data.md section 2): free text,
 * trimmed, spaces collapsed, 2 to 100 characters, no control characters,
 * link or email address. Else null. */
export function normalizeProgrammeName(input) {
  if (typeof input !== 'string' || NAME_REFUSED.test(input.trim())) return null;
  const name = input.trim().replace(/\s+/g, ' ');
  const { length } = [...name];
  return length >= 2 && length <= 100 && !NAME_LINK.test(name) ? name : null;
}

export const isStudyLevel = (value) => STUDY_LEVELS.some((level) => level.value === value);
export const isProgrammeLength = (value) => PROGRAMME_LENGTHS.some((length) => length.value === value);

/** "YYYY-MM", within 30 years back and 10 ahead of `today` (the import
 * tool's rule). */
export function isMonth(value, today = new Date()) {
  const match = typeof value === 'string' ? MONTH.exec(value) : null;
  if (!match) return false;
  const year = Number(match[1]);
  const thisYear = today.getUTCFullYear();
  return year >= thisYear - 30 && year <= thisYear + 10;
}

const VALID = { phone: (v) => typeof v === 'string' && E164.test(v), county: isCounty };

/**
 * What the member has said so far, checked again (SEC-03): a value counts
 * only if its consent is given and the value has the right format.
 * `asked`: the member answered for the current purpose (a "yes" given
 * before the item's `since` version is asked again). `given` stays true for
 * an earlier "yes" until the member answers again.
 * @returns {{ noticeVersion: string|null, phone: {asked, given, value}, county: {asked, given, value} }}
 */
export function readChoices(customData) {
  const data = isObject(customData) ? customData : {};
  const consents = isObject(data.consents) ? data.consents : {};
  const result = {
    noticeVersion: isObject(data.noticeRead) && typeof data.noticeRead.version === 'string'
      ? data.noticeRead.version
      : null,
  };
  for (const { key, since } of CHOICES) {
    const consent = consents[key];
    const answered = isObject(consent) && typeof consent.given === 'boolean';
    const asked = answered && (consent.given === false
      || (typeof consent.version === 'string' && compareVersions(consent.version, since) >= 0));
    const given = answered && consent.given === true && VALID[key](data[key]);
    result[key] = { asked, given, value: given ? data[key] : null };
  }
  return result;
}

/**
 * The member's study details for display and their open requests
 * (member-data.md section 1b), checked again: a value that fails the rules
 * is left out (null). Never official: Neon is.
 */
export function readStudy(customData, today = new Date()) {
  const data = isObject(customData) ? customData : {};
  const display = isObject(data.display) ? data.display : {};
  const requests = isObject(data.requests) ? data.requests : {};
  const campusEmail = normalizeEmail(display.campusEmail);
  const university = normalizeUniversity(display.university);
  const programmeName = normalizeProgrammeName(display.programmeName);
  const result = {
    display: {
      campusEmail: campusEmail === display.campusEmail ? campusEmail : null,
      university: university === display.university ? university : null,
      studyLevel: isStudyLevel(display.studyLevel) ? display.studyLevel : null,
      programmeName: programmeName === display.programmeName ? programmeName : null,
      expectedGraduation: isMonth(display.expectedGraduation, today) ? display.expectedGraduation : null,
      programmeLength: isProgrammeLength(display.programmeLength) ? display.programmeLength : null,
    },
    requests: {},
  };
  const level = requests.studyLevel;
  if (isObject(level) && isStudyLevel(level.value) && level.value !== result.display.studyLevel) {
    result.requests.studyLevel = level.value;
  }
  const length = requests.programmeLength;
  if (isObject(length) && isProgrammeLength(length.value) && length.value !== result.display.programmeLength) {
    result.requests.programmeLength = length.value;
  }
  const graduation = requests.expectedGraduation;
  if (isObject(graduation) && isMonth(graduation.value, today)
    && (result.display.expectedGraduation === null || graduation.value > result.display.expectedGraduation)) {
    result.requests.expectedGraduation = graduation.value;
  }
  return result;
}

/** The alternative email the member gave (checked with a code by the
 * page, but not proof: member-data.md section 1a), or null. */
export function readAlternativeEmail(customData) {
  const data = isObject(customData) ? customData : {};
  const given = isObject(data.alternativeEmail) ? data.alternativeEmail.address : null;
  const address = normalizeEmail(given);
  return address !== null && address === given ? address : null;
}

/**
 * What the pendataan form (B1) must show: the acknowledgement when the
 * member has not read the current notice, the study details and the
 * alternative email when they were added after the version the member read,
 * the programme length and the programme name when they were added after that
 * version or are still missing (both are required), and only the optional
 * items they were never asked about.
 */
export function whatToAsk(customData) {
  const choices = readChoices(customData);
  const before = (version) => choices.noticeVersion === null || compareVersions(choices.noticeVersion, version) < 0;
  const { display, requests } = readStudy(customData);
  const details = before(DETAILS_SINCE);
  return {
    firstTime: choices.noticeVersion === null,
    acknowledge: choices.noticeVersion !== NOTICE_VERSION,
    details,
    programme: details || before(PROGRAMME_SINCE)
      || (display.programmeLength === null && !('programmeLength' in requests)),
    programmeName: details || before(PROGRAMME_NAME_SINCE) || display.programmeName === null,
    items: CHOICES.filter(({ key }) => !choices[key].asked).map(({ key }) => key),
  };
}

/**
 * Splits the study details the member typed into what changes straight
 * away and what waits for IT (MEM-02, notice v1.5 section 4). Waits: a
 * later expected graduation, a different study level or a different
 * programme length. The university and the programme name never wait. A first
 * value (nothing shown yet) is not a change. The campus email is not on the
 * pages. A university of null means "not chosen"
 * (the member's campus is not on the list yet): the shown one stays. A
 * field left out (undefined) was not on the form: it stays as it is (a v1.4
 * reader answers only the programme length and the programme name).
 *
 * @param {{university, studyLevel, programmeName, expectedGraduation, programmeLength}} shown readStudy().display
 * @param {{university?, studyLevel?, programmeName?, expectedGraduation?, programmeLength?}} wanted checked values
 * @returns {{ direct: object, requests: object }} only the fields that differ
 *          from what is shown
 */
export function splitStudyChange(shown, wanted) {
  const direct = {};
  const requests = {};
  if (wanted.university !== undefined && wanted.university !== null && wanted.university !== shown.university) {
    direct.university = wanted.university;
  }
  if (wanted.programmeName !== undefined && wanted.programmeName !== shown.programmeName) {
    direct.programmeName = wanted.programmeName;
  }
  for (const field of ['studyLevel', 'programmeLength']) {
    if (wanted[field] === undefined || wanted[field] === shown[field]) continue;
    if (shown[field] === null) direct[field] = wanted[field];
    else requests[field] = wanted[field];
  }
  if (wanted.expectedGraduation !== undefined && wanted.expectedGraduation !== shown.expectedGraduation) {
    if (shown.expectedGraduation !== null && wanted.expectedGraduation > shown.expectedGraduation) {
      requests.expectedGraduation = wanted.expectedGraduation;
    } else {
      direct.expectedGraduation = wanted.expectedGraduation;
    }
  }
  return { direct, requests };
}

/**
 * The customData to send back to Logto (Account API replaces it whole).
 *
 * @param {object} current customData read from Logto just before saving
 * @param {object} change
 * @param {boolean} [change.acknowledge] the member ticked "Saya telah membaca..."
 * @param {Record<string, {given: boolean, value?: string}>} [change.choices]
 *        phone / county, with already checked values
 * @param {{university?, studyLevel?, programmeName?, expectedGraduation?, programmeLength?}} [change.study]
 *        the study details as the member wants them, already checked;
 *        university null keeps the shown one, a field left out is not
 *        changed
 * @param {string} [change.campusEmail] the campus email to record in the
 *        display copy when it has none yet (campusEmailOf(): a self sign-up's
 *        university sign-in email, never a personal one)
 * @param {string|null} [change.alternativeEmail] an address the member
 *        confirmed with a code, or null to remove it
 * @param {string} now device time, ISO 8601 UTC (see member-data.md: Logto's
 *        own time of the save is the official one)
 */
export function applyChanges(current, {
  acknowledge = false, choices = {}, study, campusEmail, alternativeEmail,
}, now) {
  const data = isObject(current) ? { ...current } : {};
  const before = readChoices(data);
  data.schema = 1;
  if (acknowledge) {
    data.noticeRead = { version: NOTICE_VERSION, at: now };
  }
  const consents = isObject(data.consents) ? { ...data.consents } : {};
  for (const { key } of CHOICES) {
    const choice = choices[key];
    if (choice === undefined) continue;
    if (typeof choice.given !== 'boolean') throw new TypeError(`${key}: given must be true or false`);
    if (choice.given) {
      if (!VALID[key](choice.value)) throw new TypeError(`${key}: value is not valid`);
      data[key] = choice.value;
      // A changed value keeps the consent it was given under; a new consent
      // (given again after a withdrawal, or for a wider purpose) gets a new
      // record.
      if (!before[key].given || !before[key].asked) {
        consents[key] = { given: true, version: NOTICE_VERSION, at: now };
      }
    } else {
      // Withdrawing (or saying no) deletes the value in the same save (MEM-10).
      delete data[key];
      if (!(isObject(consents[key]) && consents[key].given === false)) {
        consents[key] = { given: false, version: NOTICE_VERSION, at: now };
      }
    }
  }
  data.consents = consents;

  if (study !== undefined || campusEmail !== undefined) {
    const shown = readStudy(data).display;
    const display = { ...shown };
    const requests = isObject(data.requests) ? { ...data.requests } : {};
    let changed = false;
    if (campusEmail !== undefined && shown.campusEmail === null) {
      if (normalizeEmail(campusEmail) !== campusEmail) throw new TypeError('campusEmail: not valid');
      display.campusEmail = campusEmail;
      changed = true;
    }
    if (study !== undefined) {
      if (study.university !== undefined && study.university !== null
        && normalizeUniversity(study.university) !== study.university) {
        throw new TypeError('university: not valid');
      }
      if (study.studyLevel !== undefined && !isStudyLevel(study.studyLevel)) throw new TypeError('studyLevel: not valid');
      if (study.programmeName !== undefined
        && (study.programmeName === null || normalizeProgrammeName(study.programmeName) !== study.programmeName)) {
        throw new TypeError('programmeName: not valid');
      }
      if (study.expectedGraduation !== undefined && !isMonth(study.expectedGraduation, new Date(now))) {
        throw new TypeError('expectedGraduation: not valid');
      }
      if (study.programmeLength !== undefined && !isProgrammeLength(study.programmeLength)) {
        throw new TypeError('programmeLength: not valid');
      }
      const split = splitStudyChange(shown, study);
      Object.assign(display, split.direct);
      if (Object.keys(split.direct).length > 0) changed = true;
      for (const field of ['studyLevel', 'expectedGraduation', 'programmeLength']) {
        // Not on the form: an open request stays as it is.
        if (study[field] === undefined) continue;
        if (field in split.requests) {
          const open = requests[field];
          // The same request again keeps its time.
          if (!(isObject(open) && open.value === split.requests[field])) {
            requests[field] = { value: split.requests[field], at: now };
          }
        } else {
          // Back to the shown value, or changed straight away: nothing waits.
          delete requests[field];
        }
      }
    }
    if (changed) {
      // Values that failed the checks are dropped, never sent back.
      data.display = {
        ...Object.fromEntries(Object.entries(display).filter(([, value]) => value !== null)),
        at: now,
      };
    }
    if (Object.keys(requests).length > 0) data.requests = requests;
    else delete data.requests;
  }

  if (alternativeEmail === null) {
    delete data.alternativeEmail;
  } else if (alternativeEmail !== undefined) {
    if (normalizeEmail(alternativeEmail) !== alternativeEmail) throw new TypeError('alternativeEmail: not valid');
    if (readAlternativeEmail(data) !== alternativeEmail) {
      data.alternativeEmail = { address: alternativeEmail, at: now };
    }
  }
  return data;
}

/** "YYYY-MM" of a date, in UTC. */
const monthOf = (date) => date.toISOString().slice(0, 7);

/** "YYYY-MM" plus `months` (may be negative). */
function addMonths(month, months) {
  const [year, m] = month.split('-').map(Number);
  const total = year * 12 + (m - 1) + months;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

/** The choices of "Status Anda" (privacy notice v1.12, B1). Not stored:
 * the graduation month says it. */
export const STATUSES = Object.freeze(['student', 'alumni']);

/** Years an alumni membership lasts after the graduation month (AD Pasal
 * 18; the same rule as apps/sso/tools/lifecycle/lib.mjs). */
export const ALUMNI_YEARS = 5;

/**
 * "student" or "alumni" for a graduation month: alumni once the month is
 * over. During the month itself, an account with a campus email is still a
 * student and one without is alumni (they signed up with a personal email).
 * No month: null.
 */
export function statusOf(month, hasCampusEmail, today = new Date()) {
  if (!isMonth(month, today)) return null;
  const now = monthOf(today);
  if (month === now) return hasCampusEmail ? 'student' : 'alumni';
  return month < now ? 'alumni' : 'student';
}

/**
 * Checks "Status Anda" with the graduation month as typed. The current month
 * fits both. `shown`: the month the account already has; an imported
 * member's own month is never refused for being more than ALUMNI_YEARS ago
 * (the daily job looks after ended memberships).
 * @returns {null | 'status' | 'studentMonth' | 'studentPast' | 'alumniMonth'
 *           | 'alumniFuture' | 'alumniEnded'} what is wrong, or null
 */
export function statusProblem(status, month, { shown = null, today = new Date() } = {}) {
  if (!STATUSES.includes(status)) return 'status';
  const now = monthOf(today);
  if (status === 'student') {
    if (!isMonth(month, today)) return 'studentMonth';
    return month < now ? 'studentPast' : null;
  }
  if (typeof month !== 'string' || !MONTH.test(month)) return 'alumniMonth';
  if (month > now) return 'alumniFuture';
  if (month !== shown && now > addMonths(month, ALUMNI_YEARS * 12)) return 'alumniEnded';
  return isMonth(month, today) ? null : 'alumniMonth';
}

/**
 * Which address is the campus email: the display copy's, or (none recorded
 * yet) the sign-in email if it is a university address and not the
 * alternative email. A personal address is never the campus email (MEM-02).
 * `isUniversityEmail`: web/campus.js; a parameter, so the dashboard does not
 * load the list of institutions.
 */
export function campusEmailOf(customData, signInEmail, isUniversityEmail) {
  const recorded = readStudy(customData).display.campusEmail;
  if (recorded) return recorded;
  const signIn = normalizeEmail(signInEmail);
  return signIn && signIn !== readAlternativeEmail(customData) && isUniversityEmail(signIn) ? signIn : null;
}

/**
 * The member's addresses as the account pages show them:
 *   campus       the campus email, or null (an alumni with a personal email)
 *   first        the address next to the alternative one: the campus email,
 *                else the personal email that signs in
 *   alternative  the alternative email, or null. Without a campus email, an
 *                alternative that is itself the sign-in email counts as none:
 *                the switch worked, but saving the old address did not.
 */
export function emailsOf(customData, signInEmail, isUniversityEmail) {
  const campus = campusEmailOf(customData, signInEmail, isUniversityEmail);
  const signIn = normalizeEmail(signInEmail);
  const alternative = readAlternativeEmail(customData);
  return {
    campus,
    first: campus ?? signIn,
    alternative: campus === null && alternative === signIn ? null : alternative,
  };
}

/**
 * The graduation reminder of notice part D: while the campus email signs
 * in, from REMINDER_MONTHS before the expected graduation in the display
 * copy (and after it). Without a date, whenever the campus email signs in.
 */
export function showGraduationReminder(customData, signInEmail, isUniversityEmail, today = new Date()) {
  const signIn = normalizeEmail(signInEmail);
  if (!signIn || signIn !== campusEmailOf(customData, signInEmail, isUniversityEmail)) return false;
  const graduation = readStudy(customData, today).display.expectedGraduation;
  return graduation === null || monthOf(today) >= addMonths(graduation, -REMINDER_MONTHS);
}

/**
 * The sign-in email switcher (notice part D): offered only once IT verified
 * the account (it has a role; MEM-02) and there is a different alternative
 * email to switch between.
 */
export function canSwitchSignIn(customData, signInEmail, roles, isUniversityEmail) {
  const verified = Array.isArray(roles) && roles.length > 0;
  const { first, alternative } = emailsOf(customData, signInEmail, isUniversityEmail);
  return verified && alternative !== null && first !== null && alternative !== first;
}

/** Removes one Logto app's sign-in data from browser storage (the SDK keeps
 * it under "logto:<appId>" and "logto:<appId>:<item>"). */
export function forgetApp(storage, appId) {
  const prefix = `logto:${appId}`;
  const names = [];
  for (let i = 0; i < storage.length; i += 1) {
    const name = storage.key(i);
    if (name === prefix || name?.startsWith(`${prefix}:`)) names.push(name);
  }
  for (const name of names) storage.removeItem(name);
}
