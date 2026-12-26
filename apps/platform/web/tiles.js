// The PPI logo files the dashboard uses (assets/brand/ at the repo root, one
// folder shared by every app) and the placeholder tiles shown after the
// apps. Plain data and pure functions: the page script (web/main.js) and the
// server (server/brand.js) both import this file, so the list of files the
// server serves and the list the page asks for cannot drift apart.
//
// Placeholder tiles are not apps: no link, nothing to open, the same text
// for everyone. Verified members see 5 "Coming soon" tiles after their apps,
// in 5 different colours picked at random each time the page opens. A
// member still waiting for verification (message E1) sees all 10 "Hidden"
// tiles in a fixed order, so the page never tells them which apps exist.

/** The favicon of the dashboard and the account pages. */
export const FAVICON = 'ppi-8bit-sky-blue';

/** Placeholder colours (all but sky-blue and transparent), in the order of the "Hidden" tiles. */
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

/** How many "Coming soon" tiles verified members see. */
export const SOON_COUNT = 5;

/**
 * `count` different colours in random order (Fisher-Yates shuffle).
 * `random` returns a number in [0, 1), like Math.random; tests pass their own.
 * Only the look changes, so Math.random is enough (nothing secret).
 */
export function randomColours(count, random = Math.random) {
  const colours = [...PLACEHOLDER_COLOURS];
  for (let i = colours.length - 1; i > 0; i -= 1) {
    const j = Math.min(i, Math.floor(random() * (i + 1)));
    [colours[i], colours[j]] = [colours[j], colours[i]];
  }
  return colours.slice(0, count);
}

/**
 * The placeholder tiles of one kind: { icon, name, description }.
 * "soon": SOON_COUNT tiles in random colours, new on every call.
 * "hidden": all 10 colours in the fixed order.
 */
export function placeholderTiles(kind, random = Math.random) {
  const text = TEXTS[kind];
  if (!text) throw new Error(`unknown placeholder kind ${kind}`);
  const colours = kind === 'soon' ? randomColours(SOON_COUNT, random) : PLACEHOLDER_COLOURS;
  return colours.map((colour) => Object.freeze({ icon: brandPath(`ppi-8bit-${colour}`), ...text }));
}
