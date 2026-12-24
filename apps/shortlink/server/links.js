// What a member may do with short links, on top of the store: check the
// request, pick a random code, and turn the store's answers into API errors.
// The checks are the page's own (web/link.js), so a request made without the
// page is held to the same rules.

import { randomInt } from 'node:crypto';

import { CODE, checkCode, checkLink, RESERVED } from '../web/link.js';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
export const RANDOM_LENGTH = 6;
/** 36^6 is about 2 billion codes; five taken codes in a row means trouble. */
const RANDOM_TRIES = 5;
/** Logto account IDs (the token's subject). */
const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/;

export class LinkError extends Error {
  constructor(status, code, reason) {
    super(code);
    this.status = status;
    this.code = code;
    this.reason = reason;
  }
}

/** A random code of RANDOM_LENGTH characters from a-z and 0-9 (crypto). */
export function randomCode(pick = randomInt) {
  let code = '';
  for (let i = 0; i < RANDOM_LENGTH; i += 1) code += ALPHABET[pick(ALPHABET.length)];
  return code;
}

/** The code in a short link's path (/<code>), in lower case, or null. */
export function pathCode(path) {
  const code = path.slice(1).toLowerCase();
  return CODE.test(code) && !RESERVED.has(code) ? code : null;
}

/**
 * @param {object} options
 * @param {ReturnType<import('./store.js').createStore>} options.store
 * @param {string} options.ownHost this site's host name (PUBLIC_URL)
 * @param {() => string} [options.random] makes a random code (tests)
 */
export function createLinks({ store, ownHost, random = randomCode }) {
  function account(sub) {
    if (typeof sub !== 'string' || !ACCOUNT_ID.test(sub)) throw new LinkError(401, 'unauthorized');
    return sub;
  }

  return {
    list: (sub) => store.list(account(sub)),

    /** body: { target, code? }. An empty or missing code means random. */
    async create(sub, body) {
      const creatorId = account(sub);
      if (typeof body !== 'object' || body === null || Array.isArray(body)
        || Object.keys(body).some((k) => k !== 'target' && k !== 'code')) {
        throw new LinkError(400, 'bad_request');
      }
      const target = checkLink(body.target, ownHost);
      if (!target.ok) throw new LinkError(400, 'invalid_link', target.error);
      if (body.code !== undefined && body.code !== null && body.code !== '') {
        const code = checkCode(body.code);
        if (!code.ok) throw new LinkError(400, code.error === 'reserved' ? 'reserved' : 'invalid_code');
        const made = await store.create(creatorId, code.code, target.link);
        if (made.result === 'limit') throw new LinkError(429, 'limit');
        if (made.result === 'taken') throw new LinkError(409, 'taken');
        return made.link;
      }
      for (let i = 0; i < RANDOM_TRIES; i += 1) {
        const code = random();
        if (!checkCode(code).ok) continue;
        const made = await store.create(creatorId, code, target.link);
        if (made.result === 'limit') throw new LinkError(429, 'limit');
        if (made.result === 'ok') return made.link;
      }
      throw new LinkError(503, 'no_free_code');
    },

    /** Deletes the account's own link; 404 for any other code. */
    async remove(sub, code) {
      const creatorId = account(sub);
      if (typeof code !== 'string' || !CODE.test(code)) throw new LinkError(404, 'not_found');
      if (!(await store.remove(creatorId, code))) throw new LinkError(404, 'not_found');
    },
  };
}
