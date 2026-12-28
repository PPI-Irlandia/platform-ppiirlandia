// What Jastip Market does, between the web server (server.js), the database
// (store.js), the city list (cities.js) and the board's Discord channel
// (discord.js): checks every input again with the page's own rules
// (web/rules.js), looks every city up in the list, and limits how fast one
// account saves.
//
// The database functions (apps/sso/sql/jastip.sql) decide who may do what
// in which state and count the daily limits; this file checks the shape of
// every value first, so a bad request never reaches them.

import {
  DECISIONS, MESSAGES, NOTICE_VERSION, checkPost, checkReason, checkReport, irishToday, parseKg,
} from '../web/rules.js';

export class JastipError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

// Saving: 3 at once, then one every 3 seconds per account.
export const SAVE_BURST = 3;
export const SAVE_EVERY_MS = 3_000;

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

export function checkId(value) {
  if (!/^[1-9][0-9]{0,15}$/.test(value)) throw new JastipError(404, 'not_found');
  return Number(value);
}

function checkRev(value) {
  if (!Number.isInteger(value) || value < 1 || value > 2_000_000_000) throw new JastipError(400, 'bad_request', { reason: 'rev' });
  return value;
}

/** SQL errors of the jastip functions as JastipError; anything else unchanged. */
export function sqlError(error, table) {
  const known = typeof error?.code === 'string' ? table[error.code] : undefined;
  return known ? new JastipError(known.status, known.code) : error;
}

const invalid = (fields) => new JastipError(400, 'invalid', { fields });

/**
 * @param {object} options
 * @param {ReturnType<import('./store.js').createStore>} options.store
 * @param {ReturnType<import('./cities.js').parseCities>} options.cities
 * @param {(kind: 'submitted'|'report') => Promise<boolean>} options.notify
 * @param {object} options.errors SQL_ERRORS from store.js
 * @param {() => number} [options.now]
 * @param {(event: string, fields?: object) => void} [options.log]
 */
export function createJastip({ store, cities, notify, errors, now = Date.now, log = () => {} }) {
  // Every store call: SQL errors become API answers.
  const db = new Proxy(store, {
    get(target, name) {
      const fn = target[name];
      if (typeof fn !== 'function') return fn;
      return async (...args) => {
        try {
          return await fn(...args);
        } catch (error) {
          throw sqlError(error, errors);
        }
      };
    },
  });

  const buckets = new Map();
  function saveAllowed(account) {
    const t = now();
    if (buckets.size > 5_000) {
      for (const [key, b] of buckets) if (t - b.at > 60_000) buckets.delete(key);
    }
    const b = buckets.get(account) ?? { tokens: SAVE_BURST, at: t };
    b.tokens = Math.min(SAVE_BURST, b.tokens + (t - b.at) / SAVE_EVERY_MS);
    b.at = t;
    buckets.set(account, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }
  const throttle = (account) => {
    if (!saveAllowed(account)) throw new JastipError(429, 'too_fast');
  };

  const today = () => irishToday(new Date(now()));

  /** The fields of a save: checked, cities from the list. */
  function fields(body, complete) {
    const { value, errors: wrong } = checkPost(body, { today: today(), city: cities.get, complete });
    if (Object.keys(wrong).length) throw invalid(wrong);
    return value;
  }

  async function mine(account, id) {
    const post = await db.myPost(account, id);
    if (!post) throw new JastipError(404, 'not_found');
    return post;
  }

  /** Sends the board's alert; the action stands even if Discord fails. */
  async function alert(kind, id) {
    const sent = await notify(kind).catch(() => false);
    if (!sent) log('alert_failed', { kind, post: id });
  }

  return {
    // Everyone ---------------------------------------------------------

    me: (account) => db.whoami(account),

    cities(q) {
      if (typeof q !== 'string' || q.length > 60) throw new JastipError(400, 'bad_request', { reason: 'q' });
      return { cities: cities.search(q) };
    },

    market: async (account) => ({ posts: await db.market(account) }),
    marketPost: (account, id) => db.marketPost(account, id),

    /** "Hubungi": the name and contact, counted (20 a day). */
    async reveal(account, id) {
      const contact = await db.reveal(account, id);
      log('contact', { post: id });
      return contact;
    },

    async report(account, id, body) {
      const report = checkReport(isObject(body) ? body : {});
      if (report.errors) throw invalid(report.errors);
      await db.report(account, id, report.reason, report.note);
      log('reported', { post: id });
      await alert('report', id);
      return { ok: true };
    },

    // The poster -------------------------------------------------------

    myPosts: async (account) => ({ posts: await db.myPosts(account) }),
    myPost: mine,

    async create(account, body) {
      const value = fields(isObject(body) ? body.fields : null, false);
      throttle(account);
      const id = await db.createPost(account, value);
      log('created', { post: id });
      return { id };
    },

    /** Saves a draft, a "Perlu revisi" or a live post (every field needed). */
    async save(account, id, body) {
      if (!isObject(body)) throw new JastipError(400, 'bad_request');
      const rev = checkRev(body.rev);
      const post = await mine(account, id);
      const value = fields(body.fields, post.status === 'approved');
      throttle(account);
      return { rev: await db.savePost(account, id, rev, value) };
    },

    /** "Sisa berat" of a live post. */
    async setLeft(account, id, body) {
      const left = parseKg(isObject(body) ? body.leftKg : null);
      if (left === null || Number.isNaN(left)) throw invalid({ leftKg: MESSAGES.leftKg });
      const post = await mine(account, id);
      if (post.maxKg !== null && left > post.maxKg) throw invalid({ leftKg: MESSAGES.leftKg });
      throttle(account);
      return { rev: await db.setLeft(account, id, left) };
    },

    /** "Kirim untuk ditinjau" with both ticks. */
    async submit(account, id, body) {
      if (!isObject(body)) throw new JastipError(400, 'bad_request');
      const rev = checkRev(body.rev);
      if (body.customs !== true || body.consent !== true) throw invalid({ ticks: MESSAGES.ticks });
      const post = await mine(account, id);
      if (!['draft', 'revision'].includes(post.status)) throw new JastipError(409, 'wrong_state');
      // The saved copy must be complete; the cities as saved.
      const saved = (cityId) => [post.from, post.to].find((c) => c && c.id === cityId) ?? null;
      const { errors: wrong } = checkPost({
        from: post.from?.id ?? null,
        to: post.to?.id ?? null,
        receiveBy: post.receiveBy,
        handover: post.handover,
        fee: post.fee,
        maxKg: post.maxKg,
        leftKg: post.leftKg,
        details: post.details ?? '',
        whatsapp: post.whatsapp ?? '',
        email: post.email ?? '',
      }, { today: today(), city: saved, complete: true });
      if (Object.keys(wrong).length) throw invalid(wrong);
      const next = await db.submit(account, id, rev, { customs: true, consent: true, noticeVersion: NOTICE_VERSION });
      log('submitted', { post: id });
      await alert('submitted', id);
      return { rev: next };
    },

    withdraw: async (account, id) => ({ rev: await db.withdraw(account, id) }),

    async close(account, id) {
      await db.close(account, id);
      log('closed', { post: id });
      return { ok: true };
    },

    async remove(account, id) {
      await db.remove(account, id);
      log('deleted', { post: id });
      return { ok: true };
    },

    // The board --------------------------------------------------------

    reviewList: (account) => db.reviewList(account),
    reviewPost: (account, id) => db.reviewPost(account, id),

    async decide(account, id, body) {
      const decision = isObject(body) ? body.decision : null;
      if (!DECISIONS.includes(decision)) throw new JastipError(400, 'bad_request', { reason: 'decision' });
      let reason = null;
      if (decision !== 'approved') {
        reason = checkReason(body.reason);
        if (reason === null) throw invalid({ reason: MESSAGES.reason });
      }
      await db.decide(account, id, decision, reason);
      log('decided', { post: id, decision });
      return { ok: true };
    },

    async takedown(account, id, body) {
      const reason = checkReason(isObject(body) ? body.reason : null);
      if (reason === null) throw invalid({ reason: MESSAGES.reason });
      await db.takedown(account, id, reason);
      log('taken_down', { post: id });
      return { ok: true };
    },

    handleReports: async (account, id) => ({ handled: await db.handleReports(account, id) }),

    async seen(account, id) {
      await db.seenChanges(account, id);
      return { ok: true };
    },
  };
}
