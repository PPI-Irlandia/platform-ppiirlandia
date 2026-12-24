// Checks what the member types: the link and the optional "Nama QR".
// Pure functions (no page, no storage), shared by the page and the tests.

import { ERRORS } from './labels.js';

export const MAX_LINK = 500;
export const MAX_NAME = 60;

/**
 * The link to put in the QR code, or the reason it is refused.
 * Only http:// and https:// (never javascript:, data:, file: or others), at
 * most MAX_LINK characters, without a user name or password.
 * The QR code holds the link as the browser writes it (URL.href): host in
 * lower case, spaces as %20, a non-Latin domain in its xn-- form. `domain` is
 * that host, printed under the QR code.
 * @returns {{ ok: true, link: string, domain: string } | { ok: false, error: string }}
 */
export function checkLink(input) {
  const text = typeof input === 'string' ? input.trim() : '';
  if (text === '') return { ok: false, error: ERRORS.empty };
  if (text.length > MAX_LINK) return { ok: false, error: ERRORS.tooLong };
  if (!/^https?:\/\//i.test(text)) return { ok: false, error: ERRORS.scheme };
  let url;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: ERRORS.scheme };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, error: ERRORS.scheme };
  if (url.username || url.password) return { ok: false, error: ERRORS.credentials };
  if (!url.hostname) return { ok: false, error: ERRORS.scheme };
  if (url.href.length > MAX_LINK) return { ok: false, error: ERRORS.tooLong };
  return { ok: true, link: url.href, domain: url.hostname };
}

// Control and format characters (line breaks, zero-width and right-to-left
// marks): removed, so a name cannot hide or reorder text.
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/**
 * "Nama QR" as plain text: invisible characters removed, spaces collapsed,
 * at most MAX_NAME characters. Empty means the link's domain.
 */
export function cleanName(input, domain) {
  const text = typeof input === 'string' ? input.replace(INVISIBLE, '').replace(/\s+/g, ' ').trim() : '';
  const name = Array.from(text).slice(0, MAX_NAME).join('').trim();
  return name || domain;
}

/** A safe file name from the name: a-z, 0-9 and "-", never empty. */
export function fileName(name, extension) {
  const slug = String(name ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_NAME)
    .replace(/-+$/, '');
  return `${slug || 'kode-qr'}.${extension}`;
}
