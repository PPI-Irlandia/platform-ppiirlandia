// The PPI logo files the dashboard uses (assets/brand/ at the repo root, one
// folder shared by every app) and the placeholder tiles shown after the
// apps. Plain data and pure functions: the page script (web/main.js) and the
// server (server/brand.js) both import this file, so the list of files the
// server serves and the list the page asks for cannot drift apart.
//
// Placeholder tiles are not apps: no link, nothing to open, the same text
// for everyone. A member still waiting for verification (message E1) sees
// only "Hidden" tiles, so the page never tells them which apps exist.

/** The favicon of the dashboard and the account pages. */
export const FAVICON = 'ppi-8bit-sky-blue';

/** Placeholder colours in the order shown (all but sky-blue and transparent). */
export const PLACEHOLDER_COLOURS = Object.freeze([
  'coral', 'tangerine', 'sunshine', 'lime', 'mint', 'teal', 'indigo', 'violet', 'magenta', 'pink',
]);

/** Every brand file the server serves, without ".svg". */
export const BRAND_FILES = Object.freeze([FAVICON, ...PLACEHOLDER_COLOURS.map((c) => `ppi-8bit-${c}`)]);

export const brandPath = (name) => `/brand/${name}.svg`;

const TEXTS = Object.freeze({
  soon: Object.freeze({ name: 'Coming soon', description: 'Aplikasi masih dalam pengembangan' }),
  hidden: Object.freeze({ name: 'Hidden', description: 'Aplikasi akan tersedia setelah proses verifikasi selesai' }),
});

/**
 * Which placeholders a member sees: "hidden" while the account waits for
 * verification (no role yet, message E1), else "soon".
 */
export const placeholderKind = (empty) => (empty === 'e1' ? 'hidden' : 'soon');

/** The 10 placeholder tiles of one kind: { icon, name, description }. */
export function placeholderTiles(kind) {
  const text = TEXTS[kind];
  if (!text) throw new Error(`unknown placeholder kind ${kind}`);
  return PLACEHOLDER_COLOURS.map((colour) => Object.freeze({ icon: brandPath(`ppi-8bit-${colour}`), ...text }));
}
