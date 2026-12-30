// The IT panel's only way into Logto's Management API (guardrail MEM-15).
//
// The machine-to-machine app in IT_PANEL_SECRET can call the whole
// Management API: Logto 1.47 has read-only scopes (read:users), but giving
// and removing a user's role needs the scope "all" (risk accepted by the IT
// lead).
// This file is the limit instead: every request must match ALLOWED below,
// and role changes are only ever for the roles in MANAGED_ROLES, looked up by
// name. Never: deleting or changing accounts, the roles it and board,
// customData (read for the waiting sign-ups, never written), passwords, MFA
// settings, apps or any other Logto setting.
// Errors name the route, never a user ID or a value (GDPR-07).

export const MANAGEMENT_API = 'https://default.logto.app/api';
/** The only roles the panel may give or take away. */
export const MANAGED_ROLES = Object.freeze(['student', 'alumni', 'alumni-network']);
/** Given and removed only in the Logto console by the IT lead. */
export const PROTECTED_ROLES = Object.freeze(['it', 'board']);

const PAGE_SIZE = 100; // Logto's largest page
const MAX_PAGES = 50; // 5000 accounts: far above PPI Irlandia's size
const REQUEST_MS = 20_000;
const ID = '[A-Za-z0-9_-]{1,64}';
const PAGE = `page=[1-9][0-9]{0,2}&page_size=${PAGE_SIZE}`;

/** Method and path (after /api) of every request the panel may make. */
export const ALLOWED = Object.freeze([
  ['GET', new RegExp(`^/users\\?${PAGE}$`)],
  ['GET', new RegExp(`^/users/${ID}$`)],
  ['GET', new RegExp(`^/users/${ID}/roles\\?${PAGE}$`)],
  ['GET', new RegExp(`^/users/${ID}/mfa-verifications$`)],
  ['GET', new RegExp(`^/roles\\?type=User&${PAGE}$`)],
  ['GET', new RegExp(`^/roles/${ID}/users\\?${PAGE}$`)],
  ['POST', new RegExp(`^/users/${ID}/roles$`)],
  ['DELETE', new RegExp(`^/users/${ID}/roles/${ID}$`)],
]);

export class LogtoError extends Error {
  /** @param {'unavailable'|'failed'|'refused'} kind */
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const idOk = (id) => typeof id === 'string' && new RegExp(`^${ID}$`).test(id);

function routeOf(path) {
  return path.split('?', 1)[0].replace(/\/users\/[^/]+/, '/users/:id').replace(/\/roles\/[^/]+/, '/roles/:id');
}

async function errorCode(res) {
  try {
    const body = await res.json();
    return typeof body?.code === 'string' && /^[\w.]{1,100}$/.test(body.code) ? body.code : '';
  } catch {
    return '';
  }
}

/** A person as the panel shows them: name and sign-in email only.
 * `readSignup` (the waiting sign-ups, server/signup-data.js) adds what it
 * makes of customData as `signup`; the rest of customData is dropped here. */
function person(u, readSignup) {
  return {
    id: u.id,
    name: typeof u.name === 'string' && u.name.trim() ? u.name.trim().slice(0, 128) : null,
    email: typeof u.primaryEmail === 'string' ? u.primaryEmail.slice(0, 128) : null,
    createdAt: Number.isFinite(u.createdAt) ? u.createdAt : null,
    ...(readSignup ? { signup: readSignup(u.customData) } : {}),
  };
}

export class LogtoAdmin {
  /**
   * @param {object} options
   * @param {string} options.endpoint e.g. https://sso.ppiirlandia.com
   * @param {string} options.appId machine-to-machine app
   * @param {string} options.appSecret
   * @param {typeof fetch} [options.fetchImpl]
   * @param {number} [options.wakeMs] how long to wait for a cold Logto
   */
  constructor({ endpoint, appId, appSecret, fetchImpl = globalThis.fetch, wakeMs = 45_000, retryMs = 2_000 }) {
    this.endpoint = endpoint;
    this.fetch = fetchImpl;
    this.basic = Buffer.from(`${encodeURIComponent(appId)}:${encodeURIComponent(appSecret)}`).toString('base64');
    this.wakeMs = wakeMs;
    this.retryMs = retryMs;
    this.cached = null; // { token, until }
    this.pending = null;
  }

  /** Client credentials grant, cached until a minute before it ends. Waits
   * for a cold Logto (Cloud Run start, about 30 s). */
  async token() {
    if (this.cached && Date.now() < this.cached.until) return this.cached.token;
    this.pending ??= this.signIn().finally(() => { this.pending = null; });
    return this.pending;
  }

  async signIn() {
    const body = new URLSearchParams({ grant_type: 'client_credentials', resource: MANAGEMENT_API, scope: 'all' });
    const deadline = Date.now() + this.wakeMs;
    for (;;) {
      let res;
      try {
        res = await this.fetch(`${this.endpoint}/oidc/token`, {
          method: 'POST',
          headers: { authorization: `Basic ${this.basic}`, 'content-type': 'application/x-www-form-urlencoded' },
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
        if (typeof data?.access_token !== 'string') throw new LogtoError('failed', 'Logto sent no access token');
        const life = Number.isFinite(data.expires_in) ? data.expires_in : 600;
        this.cached = { token: data.access_token, until: Date.now() + Math.max(life - 60, 0) * 1000 };
        return data.access_token;
      }
      if (res && ![502, 503, 504].includes(res.status)) {
        const code = await errorCode(res);
        throw new LogtoError('failed', `Logto refused the panel's machine-to-machine sign-in: ${res.status}${code ? ` ${code}` : ''}`);
      }
      if (Date.now() + this.retryMs >= deadline) throw new LogtoError('unavailable', 'Logto did not answer');
      await sleep(this.retryMs);
    }
  }

  /** The one place that talks to the Management API. `missing`: what a 404
   * returns instead of an error. */
  async call(method, path, body, { missing } = {}) {
    if (!ALLOWED.some(([m, re]) => m === method && re.test(path))) {
      throw new LogtoError('refused', `${method} ${routeOf(path)} is not allowed for the IT panel`);
    }
    const route = `${method} ${routeOf(path)}`;
    const token = await this.token();
    let res;
    try {
      res = await this.fetch(`${this.endpoint}/api${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_MS),
      });
    } catch {
      throw new LogtoError('unavailable', `${route}: no answer from Logto`);
    }
    if (res.status === 404 && missing !== undefined) return missing;
    if (res.status === 401) this.cached = null;
    if (!res.ok) {
      const code = await errorCode(res);
      throw new LogtoError([502, 503, 504].includes(res.status) ? 'unavailable' : 'failed', `${route}: Logto answered ${res.status}${code ? ` ${code}` : ''}`);
    }
    if (res.status === 204) return undefined;
    try {
      return await res.json();
    } catch {
      throw new LogtoError('failed', `${route}: Logto sent an answer that is not JSON`);
    }
  }

  async paged(path) {
    const all = [];
    const join = path.includes('?') ? '&' : '?';
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const items = await this.call('GET', `${path}${join}page=${page}&page_size=${PAGE_SIZE}`);
      if (!Array.isArray(items)) throw new LogtoError('failed', `GET ${routeOf(path)}: Logto sent something other than a list`);
      all.push(...items);
      if (items.length < PAGE_SIZE) return all;
    }
    throw new LogtoError('failed', `GET ${routeOf(path)}: more than ${MAX_PAGES * PAGE_SIZE} entries`);
  }

  /** Role names of one account; null when the account does not exist. */
  async rolesOf(userId) {
    if (!idOk(userId)) return null;
    const roles = await this.call('GET', `/users/${userId}/roles?page=1&page_size=${PAGE_SIZE}`, undefined, { missing: null });
    if (roles === null) return null;
    if (!Array.isArray(roles)) throw new LogtoError('failed', 'GET /users/:id/roles: not a list');
    return roles.filter((r) => r?.type === undefined || r.type === 'User').map((r) => r.name);
  }

  /** Whether the account has an authenticator app (TOTP). Other factors
   * (passkeys, backup codes) do not count (MEM-15: authenticator app). */
  async hasAuthenticator(userId) {
    if (!idOk(userId)) return false;
    const list = await this.call('GET', `/users/${userId}/mfa-verifications`, undefined, { missing: [] });
    return Array.isArray(list) && list.some((v) => v?.type === 'Totp');
  }

  /** One account (name, email, sign-up time; `signup` with readSignup);
   * null when it does not exist. */
  async user(userId, readSignup) {
    if (!idOk(userId)) return null;
    const u = await this.call('GET', `/users/${userId}`, undefined, { missing: null });
    return isObject(u) && typeof u.id === 'string' ? person(u, readSignup) : null;
  }

  /** Every account: name, email and sign-up time only (`signup` with
   * readSignup). */
  async users(readSignup) {
    return (await this.paged('/users')).filter((u) => isObject(u) && typeof u.id === 'string').map((u) => person(u, readSignup));
  }

  /** User roles by name -> id. */
  async roleIds() {
    const roles = await this.paged('/roles?type=User');
    return new Map(roles.filter((r) => r?.type === 'User' && typeof r.name === 'string' && idOk(r.id)).map((r) => [r.name, r.id]));
  }

  /** Account ID -> its role names, through each role's member list (one
   * request per role and page, not per account). */
  async roleMembers() {
    const out = new Map();
    for (const [name, id] of await this.roleIds()) {
      for (const u of await this.paged(`/roles/${id}/users`)) {
        if (typeof u?.id !== 'string') continue;
        if (!out.has(u.id)) out.set(u.id, []);
        out.get(u.id).push(name);
      }
    }
    return out;
  }

  async managedRoleId(name) {
    if (!MANAGED_ROLES.includes(name) || PROTECTED_ROLES.includes(name)) {
      throw new LogtoError('refused', `the IT panel cannot change the role "${name}"`);
    }
    const id = (await this.roleIds()).get(name);
    if (!id) throw new LogtoError('failed', `the role "${name}" does not exist in Logto`);
    return id;
  }

  async addRole(userId, name) {
    if (!idOk(userId)) throw new LogtoError('refused', 'bad account ID');
    const roleId = await this.managedRoleId(name);
    await this.call('POST', `/users/${userId}/roles`, { roleIds: [roleId] });
  }

  async removeRole(userId, name) {
    if (!idOk(userId)) throw new LogtoError('refused', 'bad account ID');
    const roleId = await this.managedRoleId(name);
    await this.call('DELETE', `/users/${userId}/roles/${roleId}`, undefined, { missing: null });
  }
}
