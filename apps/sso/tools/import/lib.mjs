// The KPU import tool's parts (MEM-13): reading the file, checking it,
// matching accounts, and talking to Logto and Neon. kpu-import.mjs runs them.
// Plain Node, no packages. Nothing here prints a name, an email or a user ID:
// messages give line numbers and counts only.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import institutionList from '../institutions.js';

export const COLUMNS = ['name', 'campus_email', 'university', 'study_level', 'expected_graduation'];
export const ROLES = { student: 'student', alumni: 'alumni', alumniNetwork: 'alumni-network' };
export const DEFAULT_ENDPOINT = 'https://sso.ppiirlandia.com';
const MANAGEMENT_API = 'https://default.logto.app/api';
const REQUEST_MS = 30_000;
const MAX_ROWS = 5000;

export class ImportError extends Error {}

// ------------------------------------------------------------------ CSV --
/** RFC 4180 CSV: quoted fields, "" inside quotes, CRLF or LF. Returns rows of
 * { line, cells }, line being the file line where the row starts. */
export function parseCsv(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const firstLine = text.slice(0, text.search(/\r?\n|$/));
  const sep = firstLine.includes(';') && !firstLine.includes(',') ? ';' : ',';
  const rows = [];
  let cells = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let start = 1;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (c === '"') {
        quoted = false;
      } else {
        if (c === '\n') line += 1;
        cell += c;
      }
    } else if (c === '"' && cell === '') {
      quoted = true;
    } else if (c === sep) {
      cells.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      cells.push(cell);
      rows.push({ line: start, cells });
      cells = [];
      cell = '';
      line += 1;
      start = line;
    } else {
      cell += c;
    }
  }
  if (quoted) throw new ImportError(`line ${start}: a quote is not closed`);
  if (cell !== '' || cells.length) {
    cells.push(cell);
    rows.push({ line: start, cells });
  }
  return rows.filter((r) => r.cells.some((x) => x.trim() !== ''));
}

// ----------------------------------------------------------- the file --
const CONTROL = /[\u0000-\u001f\u007f]/;
const EMAIL = /^[^@\s"<>,;]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const LEVELS = new Map([
  ['foundation', 'foundation'],
  ['bachelor', 'bachelor'], ['s1', 'bachelor'], ['undergraduate', 'bachelor'],
  ['master', 'master'], ['masters', 'master'], ['s2', 'master'],
  ['phd', 'phd'], ['s3', 'phd'], ['doctorate', 'phd'],
  ['other', 'other'],
]);

const headerName = (h) => h.trim().toLowerCase().replace(/[\s-]+/g, '_');

/**
 * Checks the whole file. Returns { rows, errors }: rows are clean values,
 * errors are "line N: ..." without any value from the file. Columns other
 * than the five stop everything (MEM-13: never phone or county).
 */
export function readRows(text, { today = new Date() } = {}) {
  const table = parseCsv(text);
  if (table.length === 0) throw new ImportError('the file is empty');
  const header = table[0].cells.map(headerName);
  const extra = header.filter((h) => !COLUMNS.includes(h));
  const missing = COLUMNS.filter((c) => !header.includes(c));
  if (extra.length || missing.length || header.length !== COLUMNS.length) {
    throw new ImportError(
      `the first line must name exactly these columns: ${COLUMNS.join(', ')}.` +
        (extra.length ? ` Remove the other ${extra.length} column(s); this tool takes nothing else (MEM-13).` : '') +
        (missing.length ? ` Missing: ${missing.join(', ')}.` : ''),
    );
  }
  if (table.length - 1 > MAX_ROWS) throw new ImportError(`more than ${MAX_ROWS} rows`);
  const index = Object.fromEntries(header.map((h, i) => [h, i]));
  const thisYear = today.getUTCFullYear();
  const rows = [];
  const errors = [];
  const seen = new Map();
  for (const { line, cells } of table.slice(1)) {
    if (cells.length !== COLUMNS.length) {
      errors.push(`line ${line}: has ${cells.length} values, expected ${COLUMNS.length}`);
      continue;
    }
    const get = (c) => cells[index[c]].trim();
    const bad = [];
    const name = get('name').replace(/\s+/g, ' ');
    if (!name || name.length > 128 || CONTROL.test(name)) bad.push('name is empty or too long');
    const email = get('campus_email').toLowerCase();
    if (email.length > 128 || !EMAIL.test(email)) bad.push('campus_email is not an email address');
    const university = get('university').replace(/\s+/g, ' ');
    // Mapped to the official name in plan(); a name not on the list is
    // imported with the university empty.
    if (university.length > 200 || CONTROL.test(university)) bad.push('university is too long');
    const level = LEVELS.get(get('study_level').toLowerCase());
    if (!level) bad.push(`study_level must be one of ${[...new Set(LEVELS.values())].join(', ')} (or S1, S2, S3)`);
    const g = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(get('expected_graduation'));
    const month = g ? Number(g[2]) : 0;
    if (!g || month < 1 || month > 12 || Number(g[1]) < thisYear - 30 || Number(g[1]) > thisYear + 10) {
      bad.push('expected_graduation must be YYYY-MM (or YYYY-MM-DD), within 30 years back and 10 ahead');
    }
    if (bad.length) {
      errors.push(...bad.map((b) => `line ${line}: ${b}`));
      continue;
    }
    if (seen.has(email)) {
      errors.push(`line ${line}: same campus_email as line ${seen.get(email)}`);
      continue;
    }
    seen.set(email, line);
    rows.push({ line, name, email, university, studyLevel: level, graduation: `${g[1]}-${g[2]}-01` });
  }
  return { rows, errors };
}

/** student, alumni, or null when membership ended (5 years after graduation,
 * AD Pasal 18). Graduation counts as passed once its month is over. */
export function roleFor(graduation, today = new Date()) {
  const [y, m] = graduation.split('-').map(Number);
  const passed = Date.UTC(y, m, 1); // first day of the next month
  const ended = Date.UTC(y + 5, m, 1);
  const now = today.getTime();
  if (now >= ended) return null;
  return now >= passed ? ROLES.alumni : ROLES.student;
}

// ------------------------------------------------------------- planning --
/**
 * Decides what happens to each row. Inputs:
 *  - logtoByEmail: Map(email -> { id, name, roleNames }) for accounts whose
 *    sign-in email is in the file
 *  - logtoById: Map(id -> { id, name, roleNames }) for accounts found through
 *    ppi.member_emails only
 *  - lookup: ppi.import_lookup() result
 *  - institutions: docs/institutions.json, parsed (institutionList.load())
 * Returns { creates, updates, skips, outsideList, unmatched }: outsideList
 * and unmatched are line numbers (campus email on no listed domain; a
 * university name not on the list, imported with the university empty).
 */
export function plan(rows, { logtoByEmail, logtoById, lookup, institutions, today = new Date() }) {
  const known = new Map(lookup.emails.map((e) => [e.email, e]));
  const campus = new Map(lookup.campus.map((c) => [c.user_id, c.email]));
  const domains = institutions.institutions.flatMap((i) => i.domains.map((d) => d.domain));
  const names = institutionList.nameIndex(institutions);
  const out = { creates: [], updates: [], skips: [], outsideList: [], unmatched: [] };
  const usedBy = new Map();
  for (const input of rows) {
    const row = { ...input, university: institutionList.matchInstitution(input.university, names) };
    const role = roleFor(row.graduation, today);
    if (!role) {
      out.skips.push({ line: row.line, why: 'graduated more than 5 years ago: membership has ended' });
      continue;
    }
    const inLogto = logtoByEmail.get(row.email);
    const inNeon = known.get(row.email);
    if (inNeon && inNeon.kind !== 'campus') {
      out.skips.push({ line: row.line, why: `the email is ${inNeon.kind === 'personal' ? 'the personal' : 'an alternative'} email of an account` });
      continue;
    }
    if (inLogto && inNeon && inNeon.user_id !== inLogto.id) {
      out.skips.push({ line: row.line, why: 'the email belongs to two different accounts' });
      continue;
    }
    const user = inLogto ?? (inNeon ? logtoById.get(inNeon.user_id) : undefined);
    if (inNeon && !user) {
      out.skips.push({ line: row.line, why: 'the email is recorded for an account that is not in Logto' });
      continue;
    }
    const outside = !institutionList.isUniversityEmail(row.email, domains);
    if (!user) {
      if (outside) out.outsideList.push(row.line);
      if (!row.university) out.unmatched.push(row.line);
      out.creates.push({ ...row, role });
      continue;
    }
    if (usedBy.has(user.id)) {
      out.skips.push({ line: row.line, why: `the same account as line ${usedBy.get(user.id)}` });
      continue;
    }
    if (campus.has(user.id) && campus.get(user.id) !== row.email) {
      out.skips.push({ line: row.line, why: 'the account already has another campus email' });
      continue;
    }
    usedBy.set(user.id, row.line);
    if (outside) out.outsideList.push(row.line);
    if (!row.university) out.unmatched.push(row.line);
    const hasMemberRole = Object.values(ROLES).some((r) => user.roleNames.includes(r));
    out.updates.push({
      ...row,
      userId: user.id,
      role: hasMemberRole ? null : role,
      newName: user.name === row.name ? null : row.name,
    });
  }
  return out;
}

// --------------------------------------------------------- display copy --
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The customData to write back with the member's own display copy of their
 * study details (docs/member-data.md, section 2): what B1 and Pengaturan
 * show and pre-fill. Neon stays the official record; nothing is decided from
 * this copy. Every other key (consents, phone, county, requests...) is kept
 * as it is. `now`: ISO 8601 UTC. A row without a university (its name was not
 * on docs/institutions.json) keeps the university already shown, if any;
 * Neon does the same (ppi.import_verified).
 */
export function withDisplay(customData, row, now) {
  const data = isObject(customData) ? { ...customData } : {};
  const before = isObject(data.display) ? data.display : {};
  const university = row.university ?? (typeof before.university === 'string' ? before.university : undefined);
  data.schema = 1;
  data.display = {
    campusEmail: row.email,
    ...(university === undefined ? {} : { university }),
    studyLevel: row.studyLevel,
    expectedGraduation: row.graduation.slice(0, 7),
    at: now,
  };
  return data;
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
        const data = await res.json();
        if (typeof data?.access_token !== 'string') throw new ImportError('Logto sent no access token');
        this.token = data.access_token;
        return;
      }
      if (res && ![502, 503, 504].includes(res.status)) {
        const code = await errorCode(res);
        throw new ImportError(`Logto refused the import app's sign-in: ${res.status}${code ? ` ${code}` : ''} (check PPI_IMPORT_APP_ID, PPI_IMPORT_APP_SECRET and its role)`);
      }
      if (Date.now() + this.retryMs >= deadline) throw new ImportError(`Logto did not answer within ${Math.round(this.wakeMs / 1000)} s`);
      await sleep(this.retryMs);
    }
  }

  /** Errors name the route, never the user ID or a value. */
  async call(method, path, route, body) {
    let res;
    try {
      res = await this.fetch(`${this.endpoint}/api${path}`, {
        method,
        headers: { authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_MS),
      });
    } catch {
      throw new ImportError(`${method} ${route}: no answer from Logto`);
    }
    if (!res.ok) {
      const code = await errorCode(res);
      throw new ImportError(`${method} ${route}: Logto answered ${res.status}${code ? ` ${code}` : ''}`);
    }
    return res.status === 204 ? undefined : res.json();
  }

  /** Role name -> ID for the member roles; stops if one is missing. */
  async memberRoles() {
    const roles = await this.call('GET', '/roles?type=User&page=1&page_size=100', '/roles');
    const ids = {};
    for (const name of [ROLES.student, ROLES.alumni]) {
      const role = roles.find((r) => r.name === name && r.type === 'User');
      if (!role) throw new ImportError(`role "${name}" is not in Logto (apply config/logto.yaml first)`);
      ids[name] = role.id;
    }
    return ids;
  }

  async rolesOf(id) {
    const roles = await this.call('GET', `/users/${encodeURIComponent(id)}/roles?page=1&page_size=100`, '/users/:id/roles');
    return roles.map((r) => r.name);
  }

  /** Accounts whose sign-in email is one of these, 20 per request (exact,
   * case-insensitive match). */
  async usersByEmail(emails) {
    const found = new Map();
    for (let i = 0; i < emails.length; i += 20) {
      const q = new URLSearchParams({ 'mode.primaryEmail': 'exact', page: '1', page_size: '100' });
      for (const e of emails.slice(i, i + 20)) q.append('search.primaryEmail', e);
      for (const u of await this.call('GET', `/users?${q}`, '/users')) {
        const email = String(u.primaryEmail ?? '').toLowerCase();
        if (emails.includes(email)) found.set(email, { id: u.id, name: u.name ?? null, roleNames: await this.rolesOf(u.id) });
      }
    }
    return found;
  }

  async userById(id) {
    let res;
    try {
      res = await this.fetch(`${this.endpoint}/api/users/${encodeURIComponent(id)}`, {
        headers: { authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(REQUEST_MS),
      });
    } catch {
      throw new ImportError('GET /users/:id: no answer from Logto');
    }
    if (res.status === 404) return undefined;
    if (!res.ok) throw new ImportError(`GET /users/:id: Logto answered ${res.status}`);
    const u = await res.json();
    return { id: u.id, name: u.name ?? null, roleNames: await this.rolesOf(u.id) };
  }

  async createUser(email, name) {
    const u = await this.call('POST', '/users', '/users', { primaryEmail: email, name });
    return u.id;
  }

  setName(id, name) {
    return this.call('PATCH', `/users/${encodeURIComponent(id)}`, '/users/:id', { name });
  }

  addRole(id, roleId) {
    return this.call('POST', `/users/${encodeURIComponent(id)}/roles`, '/users/:id/roles', { roleIds: [roleId] });
  }

  customData(id) {
    return this.call('GET', `/users/${encodeURIComponent(id)}/custom-data`, '/users/:id/custom-data');
  }

  /** Logto replaces customData whole: read it just before, change one key. */
  setCustomData(id, customData) {
    return this.call('PATCH', `/users/${encodeURIComponent(id)}/custom-data`, '/users/:id/custom-data', { customData });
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
    throw new ImportError('PPI_IMPORT_DB_URL is not a connection string');
  }
  if (!['postgres:', 'postgresql:'].includes(u.protocol) || !u.hostname || !u.username) {
    throw new ImportError('PPI_IMPORT_DB_URL must look like postgresql://ppi_member_data:PASSWORD@HOST/DATABASE?sslmode=require');
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const local = ['localhost', '127.0.0.1', '::1'].includes(host);
  // Neon: always check the server's certificate (as the clean-up job does).
  // Plain connections only to this computer (tests).
  const sslmode = u.searchParams.get('sslmode') || (local ? 'prefer' : 'verify-full');
  if (!local && sslmode !== 'verify-full') {
    throw new ImportError('PPI_IMPORT_DB_URL must end with ?sslmode=verify-full&sslrootcert=system (README.md)');
  }
  const env = {
    PGHOST: host,
    PGPORT: u.port || '5432',
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, '')) || 'logto',
    PGSSLMODE: sslmode,
    PGAPPNAME: 'ppi-kpu-import',
  };
  if (sslmode === 'verify-full') env.PGSSLROOTCERT = u.searchParams.get('sslrootcert') || 'system';
  const binding = u.searchParams.get('channel_binding');
  if (binding) env.PGCHANNELBINDING = binding;
  const options = u.searchParams.get('options');
  if (options) env.PGOPTIONS = options;
  return env;
}

/** A JSON value as a dollar-quoted SQL literal with a random tag. */
export function jsonLiteral(value) {
  const text = JSON.stringify(value);
  for (;;) {
    const tag = `$ppi${randomBytes(6).toString('hex')}$`;
    if (!text.includes(tag)) return `${tag}${text}${tag}::jsonb`;
  }
}

/** Runs SQL with psql (one transaction, stops on the first error). Returns
 * stdout. Errors keep only psql's ERROR line: its DETAIL can show values. */
export function runPsql(sql, { psql = 'psql', env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(psql, ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', '-'], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', () => reject(new ImportError(`could not start ${psql === 'psql' ? 'psql' : 'PPI_PSQL'} (install the PostgreSQL client, or set PPI_PSQL to its path)`)));
    child.on('close', (code) => {
      if (code === 0) return resolve(out);
      const line = err.split('\n').find((l) => /ERROR:|FATAL:|could not connect|connection to server/.test(l)) ?? `psql stopped (${code})`;
      reject(new ImportError(`Neon: ${line.replace(/^.*?(ERROR|FATAL):\s*/, '$1: ').replace(/(password authentication failed for user)\s+"[^"]*"/, '$1 (the import role)').slice(0, 300)}`));
    });
    child.stdin.end(sql);
  });
}

export class Neon {
  constructor(env, { psql = 'psql', run = runPsql } = {}) {
    this.env = env;
    this.psql = psql;
    this.run = run;
  }

  async lookup(emails, userIds) {
    const out = await this.run(`select ppi.import_lookup(${jsonLiteral({ emails, user_ids: userIds })});\n`, { psql: this.psql, env: this.env });
    const data = JSON.parse(out.trim());
    if (!Array.isArray(data?.emails) || !Array.isArray(data?.campus)) throw new ImportError('Neon: unexpected answer from ppi.import_lookup');
    return data;
  }

  async record(rows) {
    const out = await this.run(
      `select row_to_json(r) from ppi.import_verified(${jsonLiteral(rows)}) r;\n`,
      { psql: this.psql, env: this.env },
    );
    return JSON.parse(out.trim());
  }
}

export { institutionList };
