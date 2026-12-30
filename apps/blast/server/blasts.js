// What Blast Mail does, between the web server (server.js) and the database
// (store.js) and the SMTP relay (mailer.js): checks every input again, makes
// the stop-list fingerprints, builds the emails and runs the batches.
//
// Never twice to one person in a blast: the database hands each person to
// one batch only (blast.claim locks the blast), a person whose result is not
// known is "uncertain" and is only ever skipped, and only "failed" people
// (refused by the SMTP server) can be tried again.

import { createHmac } from 'node:crypto';

import { MAX_RECIPIENTS, cleanName, isExampleAddress, normalizeAddress } from '../web/address.js';
import { ContentError, checkBlocks, checkSubject, checkTemplate } from '../web/blocks.js';
import { fillName } from '../web/nama.js';
import { renderEmail } from './email.js';
import { compose } from './mailer.js';

/** People per batch: one browser request, well within the 60 s request time. */
export const BATCH_SIZE = 10;
/** A batch stops starting new people after this long (mailer.js). */
export const BATCH_MS = 45_000;
export const DAILY_LIMIT = 200;

export class BlastError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/** The keyed fingerprint of an address (HMAC-SHA256 with stopKey). */
export function fingerprint(stopKey, address) {
  return createHmac('sha256', stopKey).update(address, 'utf8').digest();
}

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

export function checkId(value) {
  if (!/^[1-9][0-9]{0,15}$/.test(value)) throw new BlastError(404, 'not_found');
  return Number(value);
}

function checkVersion(value) {
  if (!Number.isInteger(value) || value < 1 || value > 1_000_000_000) throw new BlastError(400, 'bad_request', { reason: 'version' });
  return value;
}

/** Subject, template and blocks of a request body, checked. */
export function checkEmail(body, { needText = false } = {}) {
  if (!isObject(body)) throw new BlastError(400, 'bad_request');
  try {
    const email = {
      subject: checkSubject(body.subject),
      template: checkTemplate(body.template),
      content: checkBlocks(body.content),
    };
    if (needText && email.content.length === 0) throw new ContentError('empty');
    return email;
  } catch (error) {
    if (error instanceof ContentError) throw new BlastError(400, 'bad_content', { reason: error.reason });
    throw error;
  }
}

/** A name for {nama}: null without one. The page sends only clean names. */
function checkName(value) {
  if (value === undefined || value === null) return null;
  if (value === '' || cleanName(value) !== value) throw new BlastError(400, 'bad_recipients', { reason: 'name' });
  return value;
}

/** The people of a draft: [{ address, name }], or plain addresses. */
export function checkRecipients(list) {
  if (!Array.isArray(list) || list.length > MAX_RECIPIENTS) throw new BlastError(400, 'bad_recipients');
  const seen = new Set();
  return list.map((entry) => {
    const { address: value, name } = isObject(entry) ? entry : { address: entry };
    const address = normalizeAddress(value);
    // The browser sends only clean, unique, lower-case addresses.
    if (address === null || address !== value || seen.has(address)) throw new BlastError(400, 'bad_recipients');
    if (isExampleAddress(address)) throw new BlastError(400, 'bad_recipients', { reason: 'example' });
    seen.add(address);
    return { address, name: checkName(name) };
  });
}

/** SQL errors of the blast functions as BlastError; anything else unchanged. */
export function sqlError(error, table) {
  const known = typeof error?.code === 'string' ? table[error.code] : undefined;
  return known ? new BlastError(known.status, known.code) : error;
}

/**
 * @param {object} options
 * @param {ReturnType<import('./store.js').createStore>} options.store
 * @param {ReturnType<import('./mailer.js').createMailer>} options.mailer
 * @param {Buffer} options.stopKey
 * @param {string} options.publicUrl
 * @param {Record<string, {status: number, code: string}>} options.errors SQL_ERRORS from store.js
 * @param {() => number} [options.now]
 * @param {(event: string, fields?: object) => void} [options.log]
 */
export function createBlasts({ store, mailer, stopKey, publicUrl, errors, now = Date.now, log = () => {} }) {
  const running = new Set();
  const fp = (address) => fingerprint(stopKey, address);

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

  async function sendOne({ to, subject, html, text }) {
    const raw = await compose({ to, subject, html, text });
    const { unavailable, results } = await mailer.sendAll([{ to, raw }], now() + BATCH_MS);
    return unavailable ? { status: 'release', error: null, unavailable } : { ...results[0], unavailable };
  }

  /** The email for one person, {nama} filled in. */
  const render = (email, name, options) => renderEmail(
    { subject: email.subject, template: email.template, blocks: fillName(email.content, name), publicUrl }, options);

  return {
    async me(account) {
      const [who, quota, stopCount] = await Promise.all([db.whoami(account), db.quota(), db.stopCount()]);
      return { name: who.name, hasEmail: Boolean(who.email), quota, stopCount };
    },

    list: () => db.list(),

    /** One blast. A draft also says how many of its people are on the stop
     * list now (`stopped`): the count to confirm leaves them out. */
    async get(account, id) {
      const blast = await db.get(id);
      if (!blast) throw new BlastError(404, 'not_found');
      if (blast.status !== 'draft') return blast;
      return { ...blast, stopped: await db.stoppedIn(account, id) };
    },

    /** Creates (id null) or changes a draft: { id, version, stopped }. */
    async save(account, id, body) {
      const email = checkEmail(body);
      const version = id === null ? null : checkVersion(body.version);
      const recipients = checkRecipients(body.recipients);
      const saved = await db.saveDraft(account, id, version, email,
        recipients.map(({ address, name }) => ({ a: address, f: fp(address).toString('hex'), ...(name ? { n: name } : {}) })));
      const stopped = await db.stoppedIn(account, saved.id);
      return { ...saved, stopped };
    },

    async remove(account, id, body) {
      if (!isObject(body)) throw new BlastError(400, 'bad_request');
      await db.deleteDraft(account, id, checkVersion(body.version));
      return { deleted: true };
    },

    /**
     * "Pilih dari Anggota Aktif": the active members who are not on the stop
     * list. The database checks again that the account may use Blast Mail and
     * writes down who opened the list; the log here gets only a number.
     * @returns {Promise<{ members: { address: string, name: string | null, kind: 'student' | 'alumni' | null }[] }>}
     */
    async members(account) {
      const people = new Map();
      for (const { name, email, kind } of await db.activeMembers(account)) {
        const address = normalizeAddress(email);
        if (address === null || isExampleAddress(address) || people.has(address)) continue;
        people.set(address, { address, name: cleanName(name) || null, kind });
      }
      const prints = new Map([...people.keys()].map((address) => [fp(address).toString('hex'), address]));
      for (const stopped of await db.stopsAmong(account, [...prints.keys()])) people.delete(prints.get(stopped));
      log('member_list', { members: people.size });
      return { members: [...people.values()] };
    },

    /** The email as it will look: HTML (for the preview frame) and text.
     * body.name: whose name {nama} becomes (null: nobody's, "Sahabat PPI");
     * left out: {nama} stays as written. */
    preview(body) {
      const email = checkEmail(body);
      const options = { forceDark: body.dark === true };
      if (body.name === undefined) return renderEmail({ ...email, blocks: email.content, publicUrl }, options);
      return render(email, checkName(body.name), options);
    },

    /** "Kirim email tes": to the account's own sign-in email, with its own
     * name for {nama}; uses 1 of today's limit. */
    async test(account, body) {
      const email = checkEmail(body, { needText: true });
      const who = await db.whoami(account);
      if (!who.email) throw new BlastError(409, 'no_email');
      const left = await db.useQuota(account);
      const rendered = render(email, cleanName(who.name), { test: true });
      const result = await sendOne({ to: who.email, ...rendered });
      log('test_email', { status: result.status, ...(result.error ? { error: result.error } : {}) });
      if (result.unavailable) throw new BlastError(503, 'smtp_unavailable', { quotaLeft: left });
      if (result.status === 'failed') throw new BlastError(502, 'smtp_refused', { reason: result.error, quotaLeft: left });
      if (result.status === 'uncertain') throw new BlastError(504, 'smtp_uncertain', { quotaLeft: left });
      return { sent: true, to: who.email, quotaLeft: left };
    },

    /** Locks the draft and starts sending: the counts. */
    async confirm(account, id, body) {
      if (!isObject(body) || body.agree !== true) throw new BlastError(400, 'bad_request', { reason: 'agree' });
      if (!Number.isInteger(body.count) || body.count < 1 || body.count > MAX_RECIPIENTS) {
        throw new BlastError(409, 'count_mismatch');
      }
      const current = await db.get(id);
      if (!current || current.status !== 'draft') throw new BlastError(409, 'wrong_state');
      // The stored content must still pass today's checks before it is locked.
      checkEmail({ subject: current.subject, template: current.template, content: current.content }, { needText: true });
      const counts = await db.confirm(account, id, checkVersion(body.version), body.count);
      log('blast_confirmed', { blast: id, recipients: counts.waiting });
      return { counts };
    },

    /**
     * One batch: takes up to 10 people within today's limit, sends one email
     * to each (with their own name for {nama}), reports the results.
     * @returns {Promise<{ reason: 'ok' | 'quota' | 'done' | 'smtp_unavailable', counts: object, quotaLeft: number, sent: number }>}
     */
    async batch(account, id) {
      if (running.has(id)) throw new BlastError(409, 'busy');
      running.add(id);
      try {
        const stored = await db.content(id);
        if (!stored) throw new BlastError(409, 'wrong_state');
        const email = checkEmail({ subject: stored.subject, template: stored.template, content: stored.content }, { needText: true });
        const claim = await db.claim(account, id, BATCH_SIZE);
        if (!claim.claim) return { reason: claim.reason, counts: claim.counts, quotaLeft: claim.quotaLeft, sent: 0 };

        let outcome;
        try {
          const messages = [];
          for (const to of claim.addresses) {
            messages.push({ to, raw: await compose({ to, ...render(email, claim.names[to]) }) });
          }
          outcome = await mailer.sendAll(messages, now() + BATCH_MS);
        } catch (error) {
          // Nothing was handed over: everyone waits again.
          await db.report(account, id, claim.claim, claim.addresses.map((a) => ({ a, s: 'release', e: null })));
          throw error;
        }
        const results = outcome.results.map((r) => ({ a: r.to, s: r.status, e: r.error }));
        const counts = await db.report(account, id, claim.claim, results);
        const tally = (s) => results.filter((r) => r.s === s).length;
        const sent = tally('sent');
        log('batch', { blast: id, sent, failed: tally('failed'), uncertain: tally('uncertain'), released: tally('release') });
        return {
          reason: outcome.unavailable ? 'smtp_unavailable' : claim.reason,
          counts,
          quotaLeft: claim.quotaLeft + tally('release'),
          sent,
        };
      } finally {
        running.delete(id);
      }
    },

    retry: (account, id) => db.retryFailed(account, id).then((counts) => ({ counts })),

    async skip(account, id, body) {
      if (!isObject(body) || !['failed', 'uncertain'].includes(body.status)) throw new BlastError(400, 'bad_request');
      return { counts: await db.skip(account, id, body.status) };
    },

    /** "Daftar berhenti": add, remove or check one address. Only its fingerprint is stored. */
    async stop(account, body) {
      if (!isObject(body) || !['add', 'remove', 'check'].includes(body.action)) throw new BlastError(400, 'bad_request');
      const address = normalizeAddress(body.address);
      if (address === null) throw new BlastError(400, 'bad_address');
      const key = fp(address);
      if (body.action === 'check') return { listed: await db.stopHas(account, key) };
      if (body.action === 'add') {
        const added = await db.stopAdd(account, key);
        log('stop_added', { new: added });
        return { listed: true, changed: added, count: await db.stopCount() };
      }
      const removed = await db.stopRemove(account, key);
      log('stop_removed', { found: removed });
      return { listed: false, changed: removed, count: await db.stopCount() };
    },

    stopCount: () => db.stopCount().then((count) => ({ count })),
  };
}
