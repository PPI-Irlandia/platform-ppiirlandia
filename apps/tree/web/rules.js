// The rules of a tree page: handle, display name, bio, logo and links. Pure
// functions without labels, shared by the editor (web/main.js) and the
// server (server/pages.js), so both refuse the same things. The database
// checks them a third time (apps/sso/sql/tree.sql). The editor turns the
// error names into words with ERRORS in labels.js.

/** A handle or reserved name: 3-30 characters, a-z, 0-9 and "-", not
 * starting or ending with "-" (the same rule as tree.names in tree.sql). */
export const NAME = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;
export const MAX_DISPLAY_NAME = 50;
export const MAX_BIO = 160;
export const MAX_LINKS = 20;
export const MAX_TITLE = 80;
export const MAX_LINK = 500;
/** Days between two handle changes, and days an old handle stays blocked. */
export const HANDLE_CHANGE_DAYS = 30;
export const OLD_HANDLE_DAYS = 90;

/** The 10 PPI 8-bit logo colours a page may show (assets/brand; the
 * same list as tree.pages.logo in tree.sql). */
export const LOGOS = Object.freeze(['coral', 'tangerine', 'sunshine', 'lime', 'mint', 'teal', 'indigo', 'violet', 'magenta', 'pink']);

// Control characters (tree.sql: [[:cntrl:]]). A bio may have line breaks.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** A handle as the server takes it (the editor lowercases what the member
 * types first). System and taken names are the server's answer. */
export function checkName(input) {
  return typeof input === 'string' && NAME.test(input) ? { ok: true, name: input } : { ok: false, error: 'nameFormat' };
}

/** Text without spaces at the ends; the bio keeps inner line breaks as \n. */
function clean(input, { lines = false } = {}) {
  if (typeof input !== 'string') return null;
  const text = lines ? input.replace(/\r\n?/g, '\n').trim() : input.trim();
  return text;
}

/**
 * The link as the browser writes it (URL.href), or why it is refused. The
 * same rules as the link shortener (apps/shortlink/web/link.js): http:// and
 * https:// only, at most MAX_LINK characters, no user name or password, and
 * never to this site itself (`ownHost`).
 * @returns {{ ok: true, link: string } | { ok: false, error: 'empty'|'tooLong'|'scheme'|'credentials'|'ownDomain' }}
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
  return { ok: true, link: url.href };
}

/**
 * A whole page as the editor sends it: { displayName, bio, logo, links:
 * [{ id?, title, url }] }. Returns the cleaned page, or the first problem
 * with the field it belongs to (`field`: 'displayName', 'bio', 'logo',
 * 'links', or 'link-<index>-title' / 'link-<index>-url').
 * @returns {{ ok: true, page: { displayName: string, bio: string, logo: string, links: { id?: number, title: string, url: string }[] } }
 *   | { ok: false, field: string, error: string }}
 */
export function checkPage(input, ownHost) {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return { ok: false, field: 'page', error: 'bad' };
  const displayName = clean(input.displayName);
  if (!displayName) return { ok: false, field: 'displayName', error: 'displayNameEmpty' };
  if ([...displayName].length > MAX_DISPLAY_NAME) return { ok: false, field: 'displayName', error: 'displayNameTooLong' };
  if (CONTROL.test(displayName)) return { ok: false, field: 'displayName', error: 'control' };
  const bio = input.bio === undefined || input.bio === null ? '' : clean(input.bio, { lines: true });
  if (bio === null) return { ok: false, field: 'bio', error: 'bad' };
  if ([...bio].length > MAX_BIO) return { ok: false, field: 'bio', error: 'bioTooLong' };
  if (CONTROL.test(bio.replace(/\n/g, ''))) return { ok: false, field: 'bio', error: 'control' };
  if (!LOGOS.includes(input.logo)) return { ok: false, field: 'logo', error: 'logo' };
  if (!Array.isArray(input.links)) return { ok: false, field: 'links', error: 'bad' };
  if (input.links.length > MAX_LINKS) return { ok: false, field: 'links', error: 'tooManyLinks' };
  const links = [];
  const ids = new Set();
  for (const [i, item] of input.links.entries()) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return { ok: false, field: 'links', error: 'bad' };
    const title = clean(item.title);
    if (!title) return { ok: false, field: `link-${i}-title`, error: 'titleEmpty' };
    if ([...title].length > MAX_TITLE) return { ok: false, field: `link-${i}-title`, error: 'titleTooLong' };
    if (CONTROL.test(title)) return { ok: false, field: `link-${i}-title`, error: 'control' };
    const url = checkLink(item.url, ownHost);
    if (!url.ok) return { ok: false, field: `link-${i}-url`, error: url.error };
    const link = { title, url: url.link };
    if (item.id !== undefined && item.id !== null) {
      if (!Number.isSafeInteger(item.id) || item.id < 1 || ids.has(item.id)) return { ok: false, field: 'links', error: 'bad' };
      ids.add(item.id);
      link.id = item.id;
    }
    links.push(link);
  }
  return { ok: true, page: { displayName, bio, logo: input.logo, links } };
}

/** The first day a handle may change again: HANDLE_CHANGE_DAYS after the
 * last change, or null if it may change now. */
export function nextHandleChange(changedAt, now = Date.now()) {
  if (!changedAt) return null;
  const next = new Date(changedAt).getTime() + HANDLE_CHANGE_DAYS * 86_400_000;
  return Number.isNaN(next) || next <= now ? null : new Date(next);
}
