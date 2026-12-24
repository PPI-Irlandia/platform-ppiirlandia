// The QR history: kept only in this browser (localStorage), one list per
// account, never sent anywhere (privacy notice v1.6, section 9).
//
// Key: "ppi-qr:history:<account ID>" (the token's "sub"). Value: a JSON list,
// newest first, at most MAX_HISTORY entries of
//   { name, link, colour, at }   (at = time made, milliseconds since 1970;
//                                 colour = null: made without the logo)
// Every entry is checked again when read, so a damaged or hand-edited entry
// is dropped instead of drawn. "Keluar" keeps the list; "Hapus riwayat"
// removes it.

import { checkLink, cleanName, MAX_NAME } from './link.js';
import { isColour } from './logo.js';

export const MAX_HISTORY = 50;
const ACCOUNT = /^[A-Za-z0-9_-]{1,64}$/;

export function historyKey(sub) {
  if (typeof sub !== 'string' || !ACCOUNT.test(sub)) throw new Error('bad account id');
  return `ppi-qr:history:${sub}`;
}

/** An entry as stored, or null if it is not a valid one. */
export function checkEntry(value) {
  if (!value || typeof value !== 'object') return null;
  const link = checkLink(value.link);
  if (!link.ok || link.link !== value.link) return null;
  if (typeof value.name !== 'string' || value.name === '' || cleanName(value.name, link.domain) !== value.name || Array.from(value.name).length > MAX_NAME) return null;
  if (value.colour !== null && !isColour(value.colour)) return null;
  if (!Number.isSafeInteger(value.at) || value.at < 0) return null;
  return Object.freeze({ name: value.name, link: value.link, colour: value.colour, at: value.at });
}

/**
 * The history of one account in one browser. `storage` is window.localStorage
 * (tests pass a fake). If the browser refuses storage (private mode, full),
 * the page still works; the history is then simply empty.
 */
export function createHistory(storage, sub) {
  const key = historyKey(sub);

  function read() {
    let list;
    try {
      list = JSON.parse(storage.getItem(key) ?? '[]');
    } catch {
      return [];
    }
    if (!Array.isArray(list)) return [];
    return list.map(checkEntry).filter(Boolean).sort((a, b) => b.at - a.at).slice(0, MAX_HISTORY);
  }

  function write(list) {
    try {
      if (list.length === 0) storage.removeItem(key);
      else storage.setItem(key, JSON.stringify(list));
      return true;
    } catch {
      return false;
    }
  }

  return {
    list: read,

    /** Adds a new QR code on top. The same name and link made again moves up. */
    add(entry) {
      const checked = checkEntry(entry);
      if (!checked) throw new Error('bad history entry');
      const rest = read().filter((e) => !(e.link === checked.link && e.name === checked.name));
      write([checked, ...rest].slice(0, MAX_HISTORY));
      return checked;
    },

    /** Gives an entry (found by its time) a new name; empty = the domain. */
    rename(at, name) {
      const list = read();
      const index = list.findIndex((e) => e.at === at);
      if (index < 0) return null;
      const { domain } = checkLink(list[index].link);
      const renamed = Object.freeze({ ...list[index], name: cleanName(name, domain) });
      list[index] = renamed;
      write(list);
      return renamed;
    },

    remove(at) {
      write(read().filter((e) => e.at !== at));
    },

    clear() {
      write([]);
    },
  };
}

/** Entries whose name or link contains `query`, ignoring upper/lower case. */
export function search(list, query) {
  const q = String(query ?? '').trim().toLocaleLowerCase('id');
  if (!q) return list;
  return list.filter((e) => e.name.toLocaleLowerCase('id').includes(q) || e.link.toLocaleLowerCase('id').includes(q));
}

/** A time stamp for a new entry: now, but always later than the newest one,
 * so entries keep their order and each has its own time. */
export function nextTime(list, now = Date.now()) {
  const newest = list.reduce((max, e) => Math.max(max, e.at), 0);
  return Math.max(now, newest + 1);
}
