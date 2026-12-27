// The city list of "Dari" and "Ke": data/cities.tsv (GeoNames, CC BY 4.0,
// made by scripts/make-cities.mjs), read once at start. The page searches it
// through GET /api/cities?q=; the server looks every chosen city up again by
// its ID, so a post always carries the list's own name and country.

import { readFileSync } from 'node:fs';

export const MAX_RESULTS = 10;
export const MIN_QUERY = 2;
export const MAX_QUERY = 60;

/** Lower case without accents: "Cork", "córk" and "CORK" all match. */
export function fold(text) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

/** Checks the file and returns { search, get, size }. */
export function parseCities(text) {
  const list = [];
  const byId = new Map();
  for (const line of text.split('\n')) {
    if (line === '') continue;
    const cols = line.split('\t');
    const id = Number(cols[0]);
    const [, name, ascii, country, region] = cols;
    if (cols.length !== 6 || !Number.isInteger(id) || id <= 0 || id >= 2 ** 31 || !name || name.length > 200
        || /\p{Cc}/u.test(line.replace(/\t/g, '')) || !/^[A-Z]{2}$/.test(country) || byId.has(id)) {
      throw new Error(`data/cities.tsv has a wrong line (${list.length + 1})`);
    }
    const city = Object.freeze({ id, name, country, region: region || null });
    const keys = [...new Set([fold(name), fold(ascii || name)])];
    list.push({ city, keys, words: keys.flatMap((k) => k.split(/[\s\-']+/).slice(1)) });
    byId.set(id, city);
  }
  if (list.length < 1000) throw new Error('data/cities.tsv is too short');

  return {
    size: list.length,
    /** A city by its GeoNames ID, or null. */
    get: (id) => byId.get(id) ?? null,
    /** Up to 10 cities whose name (or a later word of it) starts with q,
     * whole-name matches first, then by population (the file's order). */
    search(q) {
      const want = fold(q);
      if ([...want].length < MIN_QUERY) return [];
      const first = [];
      const later = [];
      for (const item of list) {
        if (item.keys.some((k) => k.startsWith(want))) first.push(item.city);
        else if (later.length < MAX_RESULTS && item.words.some((w) => w.startsWith(want))) later.push(item.city);
        if (first.length >= MAX_RESULTS) break;
      }
      return [...first, ...later].slice(0, MAX_RESULTS);
    },
  };
}

export function loadCities(url) {
  return parseCities(readFileSync(url, 'utf8'));
}
