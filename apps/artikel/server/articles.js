// What Tulis Artikel does, between the web server (server.js), the database
// (store.js), the bucket (gcs.js) and the board's Discord channel
// (discord.js): checks every input again with the editor's own rules
// (web/content.js), checks photos (images.js) and keeps the bucket in step
// with the database.
//
// The database functions (apps/sso/sql/artikel.sql) decide who may do what
// in which state; this file checks the shape of every value first, so a bad
// request never reaches them.

import { randomBytes } from 'node:crypto';

import {
  BYLINES, CATEGORIES, ContentError, IMAGE_ID, LANGUAGES, LIMITS,
  checkDoc, checkReason, checkSummary, checkTitle, fixSize,
} from '../web/content.js';
import { ImageError, checkImage } from './images.js';
import { StorageError } from './gcs.js';

export class ArtikelError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

export function checkId(value) {
  if (!/^[1-9][0-9]{0,15}$/.test(value)) throw new ArtikelError(404, 'not_found');
  return Number(value);
}

export function checkImageId(value) {
  if (typeof value !== 'string' || !IMAGE_ID.test(value)) throw new ArtikelError(404, 'not_found');
  return value;
}

function checkNumber(value, reason) {
  if (!Number.isInteger(value) || value < 1 || value > 2_000_000_000) throw new ArtikelError(400, 'bad_request', { reason });
  return value;
}

const bool = (value) => value === true;

/** SQL errors of the artikel functions as ArtikelError; anything else unchanged. */
export function sqlError(error, table) {
  const known = typeof error?.code === 'string' ? table[error.code] : undefined;
  return known ? new ArtikelError(known.status, known.code) : error;
}

/** Wraps a content check: ContentError becomes 400 bad_content. */
function content(run) {
  try {
    return run();
  } catch (error) {
    if (error instanceof ContentError) throw new ArtikelError(400, 'bad_content', { reason: error.reason });
    throw error;
  }
}

/** A working copy from a save request, checked as a draft (may be unfinished). */
export function checkDraft(body) {
  if (!isObject(body)) throw new ArtikelError(400, 'bad_request');
  return content(() => {
    const draft = {
      title: checkTitle(body.title, { draft: true }),
      summary: checkSummary(body.summary, { draft: true }),
      category: body.category ?? null,
      language: body.language,
      cover: body.cover ?? null,
      content: body.content,
    };
    if (draft.category !== null && !CATEGORIES.includes(draft.category)) throw new ContentError('category');
    if (!LANGUAGES.includes(draft.language)) throw new ContentError('language');
    if (draft.cover !== null && (typeof draft.cover !== 'string' || !IMAGE_ID.test(draft.cover))) throw new ContentError('cover');
    const { images } = checkDoc(draft.content);
    if (new Set([...images, ...(draft.cover ? [draft.cover] : [])]).size > LIMITS.images) throw new ContentError('images');
    return draft;
  });
}

/** Ready to send for review: every field filled in and some text. */
export function checkComplete(article) {
  return content(() => {
    checkTitle(article.title);
    checkSummary(article.summary);
    if (!CATEGORIES.includes(article.category)) throw new ContentError('category');
    if (checkDoc(article.content).text === 0) throw new ContentError('empty');
  });
}

// When an old draft is deleted (privacy notice v1.10 section 6): 12 months
// after its last change, with a warning in the app 30 days before.
const KEEP_MONTHS = 12;
const WARN_DAYS = 30;

export function deleteOn(item, now = Date.now()) {
  if (!['draft', 'revision'].includes(item.state) || item.live) return null;
  const date = new Date(item.updatedAt);
  date.setUTCMonth(date.getUTCMonth() + KEEP_MONTHS);
  return { date: date.toISOString(), warn: date.getTime() - now <= WARN_DAYS * 86_400_000 };
}

// Saves: a burst of SAVE_BURST, then one every SAVE_EVERY_MS per account
// (autosave waits 3 s after typing stops; leaving the page saves at once).
const SAVE_BURST = 3;
const SAVE_EVERY_MS = 3_000;

/**
 * @param {object} options
 * @param {ReturnType<import('./store.js').createStore>} options.store
 * @param {ReturnType<import('./gcs.js').createStorage>} options.storage
 * @param {() => Promise<boolean>} options.notify   discord.js
 * @param {boolean} options.websiteLive
 * @param {Record<string, {status: number, code: string}>} options.errors SQL_ERRORS from store.js
 * @param {() => number} [options.now]
 * @param {(event: string, fields?: object) => void} [options.log]
 * @param {() => string} [options.newImageId]
 */
export function createArticles({
  store, storage, notify, websiteLive, errors, now = Date.now, log = () => {},
  newImageId = () => randomBytes(16).toString('hex'),
}) {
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

  // Empties the photo trash: deletes the objects from the bucket, then
  // their names. One run at a time.
  let cleaning = null;
  async function emptyTrash(rounds) {
    let deleted = 0;
    for (let round = 0; round < rounds; round += 1) {
      const ids = await db.trashTake(100);
      if (ids.length === 0) break;
      const done = [];
      for (let i = 0; i < ids.length; i += 5) {
        const results = await Promise.allSettled(ids.slice(i, i + 5).map((id) => storage.remove(id)));
        results.forEach((r, k) => { if (r.status === 'fulfilled') done.push(ids[i + k]); });
      }
      if (done.length) deleted += await db.trashDone(done);
      if (done.length < ids.length) {
        log('trash_incomplete', { left: ids.length - done.length });
        break;
      }
      if (ids.length < 100) break;
    }
    return deleted;
  }
  function cleanup(rounds = 1) {
    if (!cleaning) {
      cleaning = emptyTrash(rounds).finally(() => { cleaning = null; });
    }
    return cleaning;
  }
  /** After a delete: empty the trash in the background (the daily job
   * catches anything left). */
  const cleanupLater = () => { cleanup().catch(() => log('trash_failed')); };

  const withDates = (item) => ({ ...item, deleteOn: deleteOn(item, now()) });

  async function own(account, id) {
    const article = await db.getOwn(account, id);
    if (!article) throw new ArtikelError(404, 'not_found');
    return withDates(article);
  }

  async function review(account, id) {
    const article = await db.getReview(account, id);
    if (!article) throw new ArtikelError(404, 'not_found');
    return article;
  }

  async function photo(mime, id) {
    if (!mime) throw new ArtikelError(404, 'not_found');
    let body;
    try {
      body = await storage.get(id);
    } catch (error) {
      if (!(error instanceof StorageError)) throw error;
      log('storage_failed', { reason: error.reason, ...(error.status ? { status: error.status } : {}) });
      throw new ArtikelError(503, 'storage_unavailable');
    }
    if (!body) throw new ArtikelError(404, 'not_found');
    return { mime, body };
  }

  return {
    cleanup,

    // The writer -------------------------------------------------------

    /** The account's name options and the app's settings. */
    async me(account) {
      const who = await db.whoami(account);
      return {
        name: who.name,
        university: who.university,
        level: who.level,
        options: { name: who.name !== null, full: who.name !== null && who.university !== null && who.level !== null },
        websiteLive,
      };
    },

    list: async (account) => (await db.listOwn(account)).map(withDates),

    async create(account, body) {
      if (!isObject(body) || !LANGUAGES.includes(body.language)) throw new ArtikelError(400, 'bad_request', { reason: 'language' });
      return { id: await db.createArticle(account, body.language) };
    },

    get: own,

    /** Autosave: { rev }. */
    async save(account, id, body) {
      const draft = checkDraft(body);
      const rev = checkNumber(body.rev, 'rev');
      if (!saveAllowed(account)) throw new ArtikelError(429, 'too_fast');
      return { rev: await db.saveArticle(account, id, rev, draft) };
    },

    async remove(account, id) {
      await db.deleteArticle(account, id);
      cleanupLater();
      return { deleted: true };
    },

    /** Sends the working copy for review with the writer's name choice and
     * the three ticks, then tells the board's channel (no names or titles). */
    async submit(account, id, body) {
      if (!isObject(body)) throw new ArtikelError(400, 'bad_request');
      const rev = checkNumber(body.rev, 'rev');
      if (!BYLINES.includes(body.byline)) throw new ArtikelError(400, 'bad_request', { reason: 'byline' });
      const ticks = { ownWork: bool(body.ownWork), photoRights: bool(body.photoRights), peopleAgree: bool(body.peopleAgree) };
      if (!ticks.ownWork || !ticks.photoRights || !ticks.peopleAgree) throw new ArtikelError(400, 'bad_request', { reason: 'ticks' });
      const nameConsent = bool(body.nameConsent);
      if (body.byline !== 'anon' && !nameConsent) throw new ArtikelError(400, 'bad_request', { reason: 'consent' });
      const saved = await db.ownForSubmit(account, id);
      if (!saved) throw new ArtikelError(404, 'not_found');
      if (saved.rev !== rev) throw new ArtikelError(409, 'changed');
      checkComplete(saved);
      await db.submit(account, id, rev, { byline: body.byline, nameConsent, ...ticks });
      log('submitted', { article: id });
      const told = await notify();
      if (!told) log('alert_failed');
      return own(account, id);
    },

    async withdraw(account, id) {
      await db.withdraw(account, id);
      return own(account, id);
    },

    async reopen(account, id) {
      await db.reopen(account, id);
      return own(account, id);
    },

    /** The name choice, at any time, without a new review. */
    async byline(account, id, body) {
      if (!isObject(body) || !BYLINES.includes(body.byline)) throw new ArtikelError(400, 'bad_request', { reason: 'byline' });
      const nameConsent = bool(body.nameConsent);
      if (body.byline !== 'anon' && !nameConsent) throw new ArtikelError(400, 'bad_request', { reason: 'consent' });
      await db.setByline(account, id, body.byline, nameConsent);
      return own(account, id);
    },

    async unpublish(account, id) {
      await db.unpublish(account, id);
      return own(account, id);
    },

    /** A photo for one of the writer's editable articles: { id, ... }. */
    async upload(account, id, declared, body) {
      let image;
      try {
        image = checkImage(body, declared);
      } catch (error) {
        if (error instanceof ImageError) throw new ArtikelError(400, 'bad_image', { reason: error.reason });
        throw error;
      }
      const imageId = newImageId();
      if (!IMAGE_ID.test(imageId)) throw new Error('bad image id');
      await db.addImage(account, id, { id: imageId, ...image });
      try {
        await storage.put(imageId, image.mime, body);
      } catch (error) {
        if (!(error instanceof StorageError)) throw error;
        log('storage_failed', { reason: error.reason, ...(error.status ? { status: error.status } : {}) });
        await db.dropImage(account, imageId).catch(() => {});
        cleanupLater();
        throw new ArtikelError(503, 'storage_unavailable');
      }
      log('image_added', { article: id });
      return { id: imageId, mime: image.mime, width: image.width, height: image.height };
    },

    /** A photo of one of the writer's own articles. */
    async image(account, imageId) {
      const id = checkImageId(imageId);
      return photo(await db.ownImage(account, id), id);
    },

    // The board (artikel:review) ----------------------------------------

    reviewList: (account) => db.listReview(account),

    reviewGet: review,

    async decide(account, id, body) {
      if (!isObject(body)) throw new ArtikelError(400, 'bad_request');
      const version = checkNumber(body.version, 'version');
      if (!['revision', 'rejected', 'approved'].includes(body.decision)) throw new ArtikelError(400, 'bad_request', { reason: 'decision' });
      let reason = null;
      if (body.decision === 'approved') {
        if (body.reason !== undefined && body.reason !== null && body.reason !== '') throw new ArtikelError(400, 'bad_request', { reason: 'reason' });
      } else {
        reason = content(() => checkReason(body.reason));
      }
      await db.decide(account, id, version, body.decision, reason);
      log('decided', { article: id, decision: body.decision });
      return review(account, id);
    },

    /** A typo fix: text only, at most LIMITS.fix characters. */
    async fix(account, id, body) {
      if (!isObject(body)) throw new ArtikelError(400, 'bad_request');
      const version = checkNumber(body.version, 'version');
      const after = content(() => {
        const fixed = { title: checkTitle(body.title), summary: checkSummary(body.summary), content: body.content };
        checkDoc(fixed.content);
        return fixed;
      });
      const before = await db.reviewVersion(id, version);
      if (!before) throw new ArtikelError(409, 'wrong_state');
      const changed = fixSize(before, after);
      if (changed === 0) throw new ArtikelError(400, 'bad_request', { reason: 'no_change' });
      // The log says why (a line, a format or a link changed, or too many
      // characters), never the text.
      if (changed > LIMITS.fix) {
        throw new ArtikelError(400, 'fix_too_big', { limit: LIMITS.fix, reason: changed === Infinity ? 'structure' : 'size' });
      }
      await db.fix(account, id, version, after);
      log('fixed', { article: id, characters: changed });
      return review(account, id);
    },

    async publish(account, id) {
      // "Tayang" stays off until the website exists (WEBSITE_LIVE).
      if (!websiteLive) throw new ArtikelError(409, 'website_not_live');
      await db.publish(account, id);
      log('published', { article: id });
      return review(account, id);
    },

    async takedown(account, id, body) {
      if (!isObject(body)) throw new ArtikelError(400, 'bad_request');
      const reason = content(() => checkReason(body.reason));
      await db.takedown(account, id, reason);
      log('taken_down', { article: id });
      cleanupLater();
      const left = await db.getReview(account, id);
      return left ?? { id, deleted: true };
    },

    async reviewImage(account, imageId) {
      const id = checkImageId(imageId);
      return photo(await db.reviewImage(id), id);
    },
  };
}
