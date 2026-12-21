// The member's own data in Logto (customData), shared by the dashboard
// (web/main.js) and the account pages (web/akun.js). Pure functions only, so
// tests/unit/notice.test.js can check them without a browser.
//
// Shape and rules: apps/sso/docs/member-data.md, section 2. Wording shown to
// members: apps/sso/docs/privacy-notice/v1.0.md (B1, C), word for word.
//
// customData is what the member says, never proof (anyone can send their own
// customData to Logto with their own sign-in). Every app that reads it checks
// it again with readChoices() or the same rules (GUARDRAIL-EXCEPTIONS.md,
// SEC-03).

/** The privacy notice version the pages show. Raise it only together with
 * new approved wording (guardrail MEM-01). */
export const NOTICE_VERSION = '1.0';

/**
 * Optional data (consent, GDPR 6(1)(a), MEM-02). `since`: the notice
 * version that first asked for it. A member who has no answer on record is
 * asked at the next sign-in; nobody is asked twice (MEM-01: "only what is
 * new"). alumniNetwork is asked on its own screen (B2, later).
 */
export const CHOICES = Object.freeze([
  Object.freeze({ key: 'phone', since: '1.0' }),
  Object.freeze({ key: 'county', since: '1.0' }),
]);

export const COUNTIES = Object.freeze([
  'Carlow', 'Cavan', 'Clare', 'Cork', 'Donegal', 'Dublin', 'Galway', 'Kerry',
  'Kildare', 'Kilkenny', 'Laois', 'Leitrim', 'Limerick', 'Longford', 'Louth',
  'Mayo', 'Meath', 'Monaghan', 'Offaly', 'Roscommon', 'Sligo', 'Tipperary',
  'Waterford', 'Westmeath', 'Wexford', 'Wicklow',
]);

// E.164: "+", country code, up to 15 digits in total.
const E164 = /^\+[1-9][0-9]{7,14}$/;

/** Browser storage key: "<member ID>:<notice version>" once that member has
 * read the current notice in this browser. Lets the dashboard skip the
 * account page on later visits. Not proof of anything: the account page
 * decides from Logto's data. */
export const NOTICE_KEY = 'ppi-akun:notice';
/** Browser storage key: "1" after "Mengerti" on the information bar (C).
 * No personal data; kept after sign-out (once per browser, MEM-04). */
export const INFOBAR_KEY = 'ppi:infobar';
/** Browser storage key of the dashboard: the app permissions asked for at
 * sign-in, to notice new apps (no personal data). */
export const PLATFORM_SCOPES_KEY = 'ppi-platform:scopes';

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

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

const VALID = { phone: (v) => typeof v === 'string' && E164.test(v), county: isCounty };

/**
 * What the member has said so far, checked again (SEC-03): a value counts
 * only if its consent is given and the value has the right format.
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
  for (const { key } of CHOICES) {
    const consent = consents[key];
    const asked = isObject(consent) && typeof consent.given === 'boolean';
    const given = asked && consent.given === true && VALID[key](data[key]);
    result[key] = { asked, given, value: given ? data[key] : null };
  }
  return result;
}

/**
 * What the consent screen (B1) must show: the acknowledgement when the
 * member has not read the current notice, and only the optional items they
 * were never asked about.
 */
export function whatToAsk(customData) {
  const choices = readChoices(customData);
  return {
    firstTime: choices.noticeVersion === null,
    acknowledge: choices.noticeVersion !== NOTICE_VERSION,
    items: CHOICES.filter(({ key }) => !choices[key].asked).map(({ key }) => key),
  };
}

/**
 * The customData to send back to Logto (Account API replaces it whole).
 *
 * @param {object} current customData read from Logto just before saving
 * @param {object} change
 * @param {boolean} [change.acknowledge] the member ticked "Saya telah membaca..."
 * @param {Record<string, {given: boolean, value?: string}>} change.choices
 *        phone / county, with already checked values
 * @param {string} now device time, ISO 8601 UTC (see member-data.md: Logto's
 *        own time of the save is the official one)
 */
export function applyChanges(current, { acknowledge = false, choices = {} }, now) {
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
      // (or one given again after a withdrawal) gets a new record.
      if (!before[key].given || !isObject(consents[key]) || consents[key].given !== true) {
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
  return data;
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
