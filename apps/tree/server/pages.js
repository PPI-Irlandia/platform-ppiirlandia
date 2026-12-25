// What a member may do with tree pages, on top of the store: check the
// request with the editor's own rules (web/rules.js), and turn the
// database's answers (the TR error codes of apps/sso/sql/tree.sql) into API
// errors. The database checks the account and every rule again, so a
// request made without the editor is held to the same rules.

import { checkName, checkPage } from '../web/rules.js';
import { SYSTEM_NAMES } from './names.js';

/** The privacy notice version whose consent text the editor shows (notice
 * v1.8, task #tree). Stored with the time of the consent. */
export const CONSENT_VERSION = '1.8';
/** Logto account IDs (the token's subject). */
const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/;

export class PageError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/** tree.sql's error codes and the unique-name error, as API answers. */
const DATABASE_ERRORS = Object.freeze({
  TR001: [409, 'name_taken'],
  TR002: [409, 'too_soon'],
  TR003: [401, 'unauthorized'],
  TR004: [400, 'consent_missing'],
  TR005: [409, 'has_page'],
  TR006: [400, 'too_many_links'],
  TR007: [404, 'no_page'],
  23505: [409, 'name_taken'],
});

async function database(work) {
  try {
    return await work();
  } catch (error) {
    const known = DATABASE_ERRORS[error?.code];
    if (known) throw new PageError(known[0], known[1]);
    throw error;
  }
}

/** The name in a public page's path (/<name>), in lower case, or null. */
export function pathName(path) {
  const name = path.slice(1).toLowerCase();
  return checkName(name).ok && !SYSTEM_NAMES.has(name) ? name : null;
}

/** A link id in /go/<id>, or null. */
export function pathLink(path) {
  const match = /^\/go\/([1-9][0-9]{0,15})$/.exec(path);
  return match && Number.isSafeInteger(Number(match[1])) ? match[1] : null;
}

/**
 * @param {object} options
 * @param {ReturnType<import('./store.js').createStore>} options.store
 * @param {string} options.ownHost this site's host name (PUBLIC_URL)
 * @param {(names: string[]) => void} [options.changed] called with the names
 *   whose public page changed (the server's page cache)
 */
export function createPages({ store, ownHost, changed = () => {} }) {
  function account(sub) {
    if (typeof sub !== 'string' || !ACCOUNT_ID.test(sub)) throw new PageError(401, 'unauthorized');
    return sub;
  }

  function name(value) {
    if (!checkName(value).ok) throw new PageError(400, 'invalid_name');
    if (SYSTEM_NAMES.has(value)) throw new PageError(409, 'name_system');
    return value;
  }

  return {
    mine: async (sub) => store.mine(account(sub)),

    /**
     * Saves the page at `pageName`: the member's own personal page (new:
     * body.consent must be true), or an organisation page assigned to
     * them. body: { displayName, bio, logo, links: [{ id?, title, url }],
     * consent? }.
     */
    async save(sub, pageName, body) {
      const who = account(sub);
      const target = name(pageName);
      if (typeof body !== 'object' || body === null || Array.isArray(body)
        || Object.keys(body).some((k) => !['displayName', 'bio', 'logo', 'links', 'consent'].includes(k))) {
        throw new PageError(400, 'bad_request');
      }
      if (body.consent !== undefined && typeof body.consent !== 'boolean') throw new PageError(400, 'bad_request');
      const checked = checkPage(body, ownHost);
      if (!checked.ok) throw new PageError(400, 'invalid_page', { field: checked.field, reason: checked.error });
      await database(() => store.save(who, target, checked.page, body.consent === true ? CONSENT_VERSION : null));
      changed([target]);
      return store.mine(who);
    },

    /** Changes the handle of the member's personal page. body: { name }. */
    async changeHandle(sub, body) {
      const who = account(sub);
      if (typeof body !== 'object' || body === null || Array.isArray(body) || Object.keys(body).some((k) => k !== 'name')) {
        throw new PageError(400, 'bad_request');
      }
      const target = name(body.name);
      const before = (await store.mine(who)).personal?.name;
      await database(() => store.changeHandle(who, target));
      changed([before, target].filter(Boolean));
      return store.mine(who);
    },

    /** Deletes the member's personal page (its handles are free at once),
     * or the content of an organisation page assigned to them (the name
     * stays reserved). 404 for any other name. */
    async remove(sub, pageName) {
      const who = account(sub);
      if (typeof pageName !== 'string' || !checkName(pageName).ok) throw new PageError(404, 'not_found');
      const old = (await store.mine(who)).oldHandles.map((o) => o.name);
      if (!(await database(() => store.remove(who, pageName)))) throw new PageError(404, 'not_found');
      changed([pageName, ...old]);
      return store.mine(who);
    },

    /** "Unduh data (JSON)": everything the tree keeps about the account
     * (GDPR-10, access and portability). */
    async exportData(sub) {
      const who = account(sub);
      const data = await store.mine(who);
      return {
        service: 'tree.ppiirlandia.com',
        accountId: who,
        exportedAt: new Date().toISOString(),
        personalPage: data.personal,
        organisationPages: data.org,
        oldHandles: data.oldHandles,
      };
    },
  };
}
