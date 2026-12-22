// Reads docs/institutions.json: the one list of higher-education institutions
// in the Republic of Ireland, with their official names and email domains.
//  - The import tool maps a KPU university name to the official name
//    (matchInstitution), so statistics group correctly.
//  - Accounts whose email is on none of the domains are flagged for IT
//    (isUniversityEmail, MEM-14). Being on the list never verifies anyone or
//    gives a role: IT still checks every account.
//  - The platform's university field offers exactly these names.
// Plain Node, no packages.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const FILE = path.join(__dirname, '..', 'docs', 'institutions.json');
const TYPES = ['university', 'technological-university', 'college', 'private-college'];
const DOMAIN = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const URL_OK = /^https:\/\/[^\s"<>]+$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Lowercase, no accents, "&" as "and", no apostrophes or dots, other
 * punctuation as spaces, single spaces, no leading "the". "Dún Laoghaire" and
 * "dun-laoghaire" are the same. */
function normalize(s) {
  if (typeof s !== 'string') return '';
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['\u2019.]/g, '') // St. Patrick's = St Patricks, U.C.D. = UCD
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^the /, '');
}

const text = (v, max) => typeof v === 'string' && v.trim() === v && v.length >= 2 && v.length <= max && !CONTROL.test(v);

/** Checks the parsed file. Throws with the institution's position and name. */
function validate(data) {
  const fail = (msg) => { throw new Error(`${path.basename(FILE)}: ${msg}`); };
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail('not an object');
  if (!DATE.test(data.checked ?? '')) fail('"checked" must be a YYYY-MM-DD date');
  if (!Array.isArray(data.sources) || !data.sources.length) fail('"sources" must list the official sources');
  data.sources.forEach((s, i) => {
    if (!s || !text(s.name, 200) || !URL_OK.test(s.url ?? '')) fail(`sources[${i}] needs a name and an https url`);
  });
  if (!Array.isArray(data.institutions) || !data.institutions.length) fail('"institutions" is empty');

  const names = new Map(); // normalized name, short name or alias -> institution
  const domains = new Map(); // domain -> institution
  data.institutions.forEach((inst, i) => {
    const where = `institutions[${i}]${inst && typeof inst.name === 'string' ? ` (${inst.name})` : ''}`;
    if (!inst || typeof inst !== 'object') fail(`${where} is not an object`);
    if (!text(inst.name, 200)) fail(`${where}: name must be 2 to 200 characters`);
    if (!TYPES.includes(inst.type)) fail(`${where}: type must be one of ${TYPES.join(', ')}`);
    if (inst.short !== undefined && !text(inst.short, 40)) fail(`${where}: short must be 2 to 40 characters`);
    if (!Array.isArray(inst.aliases) || !inst.aliases.every((a) => text(a, 200))) fail(`${where}: aliases must be a list of names`);
    if (!URL_OK.test(inst.source ?? '')) fail(`${where}: source must be an https url`);
    for (const n of [inst.name, inst.short, ...inst.aliases].filter((x) => x !== undefined)) {
      const key = normalize(n);
      if (!key) fail(`${where}: "${n}" has no letters or digits`);
      const other = names.get(key);
      if (other) fail(other === inst ? `${where}: "${n}" is listed twice` : `${where}: "${n}" is also a name of ${other.name}`);
      names.set(key, inst);
    }
    if (!Array.isArray(inst.domains)) fail(`${where}: domains must be a list`);
    for (const d of inst.domains) {
      if (!d || !DOMAIN.test(d.domain ?? '')) fail(`${where}: "${d && d.domain}" is not a lowercase domain`);
      if (typeof d.confirmed !== 'boolean') fail(`${where}: ${d.domain} needs confirmed true or false`);
      if (!text(d.use, 200)) fail(`${where}: ${d.domain} needs a short "use" note`);
      if (d.source !== undefined && !URL_OK.test(d.source)) fail(`${where}: ${d.domain} source must be an https url`);
      if (domains.has(d.domain)) fail(`${where}: ${d.domain} is also listed for ${domains.get(d.domain).name}`);
      domains.set(d.domain, inst);
    }
  });
  // A subdomain of the institution's own domain is already covered by it. A
  // subdomain of another institution's domain is allowed: mic.ul.ie is Mary
  // Immaculate College, not the University of Limerick (the longer one wins).
  for (const [d, inst] of domains) {
    for (const [o, owner] of domains) {
      if (o !== d && d.endsWith(`.${o}`) && owner === inst) fail(`${inst.name}: ${d} is already covered by ${o}`);
    }
  }
  return data;
}

/** The parsed, checked list. */
function load(file = FILE) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${path.basename(file)}: ${e.message}`);
  }
  return validate(data);
}

/** Every listed domain, as a flat list (for isUniversityEmail). */
function loadDomains(file = FILE) {
  return load(file).institutions.flatMap((i) => i.domains.map((d) => d.domain));
}

function hostOf(email) {
  if (typeof email !== 'string') return null;
  const at = email.lastIndexOf('@');
  if (at < 1) return null;
  const host = email.slice(at + 1).trim().toLowerCase().replace(/\.$/, '');
  return host || null;
}

/** True when the address ends in "@<domain>" or ".<domain>" for a listed domain. */
function isUniversityEmail(email, domains) {
  const host = hostOf(email);
  if (!host) return false;
  return domains.some((d) => host === d || host.endsWith(`.${d}`));
}

/** The institution whose domain matches the address best (longest), or null. */
function institutionForEmail(email, data) {
  const host = hostOf(email);
  if (!host) return null;
  let best = null;
  let bestLength = 0;
  for (const inst of data.institutions) {
    for (const { domain } of inst.domains) {
      if ((host === domain || host.endsWith(`.${domain}`)) && domain.length > bestLength) {
        best = inst;
        bestLength = domain.length;
      }
    }
  }
  return best;
}

/** A lookup from any written form of a name to the official name. */
function nameIndex(data) {
  const index = new Map();
  for (const inst of data.institutions) {
    for (const n of [inst.name, inst.short, ...inst.aliases]) if (n) index.set(normalize(n), inst.name);
  }
  return index;
}

/** The official name for a name, short name or alias written any way
 * (case, accents, punctuation), or null when it is not on the list. */
function matchInstitution(name, index) {
  const key = normalize(name);
  return (key && index.get(key)) || null;
}

module.exports = {
  FILE,
  TYPES,
  normalize,
  validate,
  load,
  loadDomains,
  isUniversityEmail,
  institutionForEmail,
  nameIndex,
  matchInstitution,
};
