// The email previews: the HTML the server built, kept in memory for 5
// minutes under a random 128-bit name, so the editor can show it in a
// sandboxed frame (/preview/<id>) without inline HTML on its own page.
// Blast Mail runs on one instance at most (deploy: --max-instances 1), so
// memory is enough. Nothing is written to disk.

import { randomBytes } from 'node:crypto';

export const PREVIEW_MS = 5 * 60_000;
const MAX_PREVIEWS = 100;
export const PREVIEW_ID = /^[A-Za-z0-9_-]{22}$/;

/** The preview page: no scripts, no forms, no frames, images only from this site. */
export const PREVIEW_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
  'sandbox allow-popups allow-popups-to-escape-sandbox',
].join('; ');

export function createPreviews({ now = Date.now, ms = PREVIEW_MS, size = MAX_PREVIEWS } = {}) {
  const entries = new Map();
  const drop = () => {
    for (const [id, entry] of entries) {
      if (now() - entry.at >= ms) entries.delete(id);
    }
    while (entries.size > size) entries.delete(entries.keys().next().value);
  };
  return {
    /** Keeps the HTML; returns its name. */
    put(html) {
      drop();
      const id = randomBytes(16).toString('base64url');
      entries.set(id, { at: now(), body: Buffer.from(html, 'utf8') });
      drop();
      return id;
    },
    /** The HTML as a Buffer, or null (unknown or older than 5 minutes). */
    get(id) {
      if (!PREVIEW_ID.test(id)) return null;
      const entry = entries.get(id);
      if (!entry || now() - entry.at >= ms) return null;
      return entry.body;
    },
    get size() {
      drop();
      return entries.size;
    },
  };
}
