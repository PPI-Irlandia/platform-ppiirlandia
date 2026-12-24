// Checks a new short link: the target link and the optional custom code.
// Pure functions without labels, shared by the page (web/main.js) and the
// server (server/links.js), so both refuse the same things. The page turns
// the error names into words with ERRORS in labels.js.

export const MAX_LINK = 500;

/** A code: 3-30 characters, a-z, 0-9 and "-", not starting or ending with
 * "-". The same rule as the database (apps/sso/sql/shortlink.sql). */
export const CODE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;
export const MIN_CODE = 3;
export const MAX_CODE = 30;

/** Codes nobody may take: this site's own paths, words that look official,
 * and names of PPI services ("it" and "qr" are too short to be codes). A
 * random code is never one of them either. */
export const RESERVED = Object.freeze(new Set([
  'about', 'admin', 'akun', 'api', 'app', 'apps', 'assets', 'brand', 'callback', 'config',
  'delete', 'edit', 'favicon', 'health', 'healthz', 'help', 'link', 'links', 'login',
  'logout', 'new', 'null', 'platform', 'ppi', 'privacy', 'robots', 'signin', 'signout',
  'sso', 'static', 'style', 'undefined', 'www',
]));

/**
 * The target link as the browser writes it (URL.href: host in lower case,
 * spaces as %20, a non-Latin domain in its xn-- form), or why it is refused.
 * Only http:// and https:// (never javascript:, data:, file: or others), at
 * most MAX_LINK characters, without a user name or password, and never to
 * this site itself (`ownHost`, for example "s.ppiirlandia.com"), so short
 * links cannot point at each other.
 * @returns {{ ok: true, link: string, domain: string } | { ok: false, error: 'empty'|'tooLong'|'scheme'|'credentials'|'ownDomain' }}
 */
export function checkLink(input, ownHost) {
  const text = typeof input === 'string' ? input.trim() : '';
  if (text === '') return { ok: false, error: 'empty' };
  if (text.length > MAX_LINK) return { ok: false, error: 'tooLong' };
  if (!/^https?:\/\//i.test(text)) return { ok: false, error: 'scheme' };
  let url;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: 'scheme' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, error: 'scheme' };
  if (url.username || url.password) return { ok: false, error: 'credentials' };
  if (!url.hostname) return { ok: false, error: 'scheme' };
  if (url.hostname.replace(/\.$/, '') === String(ownHost ?? '').toLowerCase()) return { ok: false, error: 'ownDomain' };
  if (url.href.length > MAX_LINK) return { ok: false, error: 'tooLong' };
  return { ok: true, link: url.href, domain: url.hostname };
}

/**
 * A custom code exactly as the server takes it (lower case only; the page
 * lowercases what the member types before it checks).
 * @returns {{ ok: true, code: string } | { ok: false, error: 'codeFormat'|'reserved' }}
 */
export function checkCode(input) {
  if (typeof input !== 'string' || !CODE.test(input)) return { ok: false, error: 'codeFormat' };
  if (RESERVED.has(input)) return { ok: false, error: 'reserved' };
  return { ok: true, code: input };
}

/** The links whose code or target contains the search text ("Link saya"). */
export function search(list, query) {
  const q = String(query ?? '').trim().toLocaleLowerCase('id');
  if (!q) return list;
  return list.filter((l) => l.code.includes(q) || l.target.toLocaleLowerCase('id').includes(q));
}
