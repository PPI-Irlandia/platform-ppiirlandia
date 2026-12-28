# Design: how the PPI apps follow the board's guideline

Every screen follows the board's **App and Website Design Guideline**
(2026-12-25): its tokens (section 9.1), fonts, spacing scale, components and
the checklist in section 10. The shared files are in
[`assets/ui/`](../assets/ui/README.md); the logos in
[`assets/brand/`](../assets/brand/README.md).

## Rules for every app

- **Colours only from tokens.** `assets/ui/ppi.css` is the only file with
  colour values. App CSS uses `var(--bg)`, `var(--primary)` and so on; the
  platform's unit test refuses any colour literal in its `style.css`.
- **Spacing only from the scale** (`--space-1` 4 px to `--space-9` 96 px).
- **Fonts:** DM Sans 700/800 for headings, Inter 400/600 for text, Courier
  Prime 400/700 for small labels. Self-hosted woff2 files only, never Google
  Fonts or another CDN (CSP and GDPR). Licences (OFL 1.1) sit next to the
  files.
- **Logos:** the official logo (`assets/brand/ppi-logo-main.svg`, unaltered,
  at least 40 px high, alt "PPI Irlandia") in every app header and on the
  Logto sign-in and register pages. The 8-bit set stays for app tiles, tree
  avatars, placeholder tiles, favicons and the loading animation (below).
  No decoration (tape, stamps,
  patterns) until the board sends licensed SVGs.
- **Light and dark mode:** a page follows the device's setting. The header
  button ("Mode gelap" / "Mode terang") lets the member choose; the choice is
  kept in this browser only (`localStorage` key `ppi:theme`, one per app
  address), so it is device-only storage (guardrail MEM-04, privacy notice
  section 9). Pages without JavaScript still follow the device.
- **Wording does not change** for the design. Approved texts stay word for
  word (guardrail MEM-01).

## How an app uses `assets/ui`

1. Build the image with the named context `ui=assets/ui` (like
   `brand=assets/brand`) and copy the files it needs.
2. Serve them at `/ui/...` from a fixed list loaded at start (no path from
   the request), fonts checked against `fonts/SHA256SUMS`.
3. Add `font-src 'self'` to the page CSP. Nothing else changes in the CSP.
4. In `<head>`: `<script src="/ui/theme.js"></script>` first (sets the theme
   before the first paint), then `/ui/ppi.css`, then the app's own CSS.
5. Use the components (`.btn`, `.input`, `.card`, `.alert`, `.badge-*`,
   `.site-header`, `.theme-toggle`) instead of new ones.

PR 1 did this for the platform (dashboard and account pages share one
stylesheet). PR 2 does the account pages in full, the IT panel, QR,
shortlink and tree; the PDF Tool (`apps/pdf`) was built on it. Each app has its own `server/assets.js` with the fixed
list and the fingerprint checks; the app refuses to start if a file is
missing or changed. The release file list (`.github/release/changes.mjs`)
names the shared files each app copies, so a change there redeploys it.

### Pages without JavaScript

The tree's public pages and the shortlink and tree "not found" pages run no
script. They load `/ui/ppi.css` and set `data-theme="auto"` on `<html>`, so
they follow the device's light or dark setting with CSS only. They have no
theme button. The tree's public pages keep the member's 8-bit avatar and
show a small official logo in the footer, linking to the platform.

### Loading animation

While an app loads ("Memuat…", and "Sedang dimulai…" when an app or the
sign-in service wakes up, with "Ini bisa memakan waktu sampai 1 menit." as a
second line from 10 s into a sign-in), the 10 coloured 8-bit logos (coral, tangerine, sunshine, lime, mint,
teal, indigo, violet, magenta, pink; not sky-blue or transparent) take turns
above the words, in the middle of the screen. It is used on the platform
dashboard and account pages, the QR app, the link shortener, the tree editor,
the IT panel, the PDF Tool, Blast Mail, Tulis Artikel and Jastip Market. Button spinners ("Menyimpan…" and so on) stay as they are.

- **CSS, not a GIF.** One `::before` box has the 10 original files from
  `assets/brand` as background layers, and `@keyframes ppi-logos` shows one
  layer at a time. The files stay unaltered (the guideline forbids redrawing
  or re-exporting the logo), stay sharp at any screen density, and the
  animation can stop for reduced motion, which a GIF cannot.
- **128 px** (2 screen pixels per logo pixel), **400 ms per colour**, a full
  round in 4 s: under 3 changes a second (WCAG 2.3.1).
- **Reduced motion:** the rule in `ppi.css` stops every animation, so the
  coral logo stays still.
- **Middle of the screen:** the status line is a centred column at least
  `100svh - 18rem` high (the visible screen, with a phone's address bar
  shown, minus room for the header and footer), so nothing scrolls at 360 px.
  The IT panel and tree editor hide their gate card while loading.
- Each app serves the 10 files at `/brand/ppi-8bit-<colour>.svg` from its
  fixed list (`img-src 'self'` already allows them). The IT panel and the link
  shortener copy them since this change; their design tests check the CSS,
  the files and the timing.

Screenshots and a preview GIF (made from the CSS, for the PR only):
[`docs/design/screenshots/pr4/loading/`](design/screenshots/pr4/loading/).

### 2FAuth

2FAuth is an upstream app; only its logo and favicon change. The image build
checks the official logo's fingerprint and copies it in, and
`apps/2fauth/scripts/favicons.sh` renders the favicons (16 px, 180 px and
`.ico`) from the 8-bit sky-blue logo in a separate build stage. Its code,
CSS and wording stay upstream.

## The Logto sign-in and register pages

Logto runs as the stock image, configured by `apps/sso/config/logto.yaml`:
brand colours (`color`), the official logo (`branding`) and `customCss`
(fonts and Logto's own colour variables mapped to our tokens, light and
dark). Dark mode follows the device. Details, and what Logto does not let us
change: [apps/sso/docs/branding.md](../apps/sso/docs/branding.md).

When a member chose a theme with the app's button, the app's sign-in
(`web/signin.js`, `themeParam`) sends it to Logto as the `theme` parameter,
so the sign-in page opens in the same theme. Without a choice, nothing is
sent and Logto follows the device. See
[apps/platform/docs/sign-in.md](../apps/platform/docs/sign-in.md).

### Why the SSO fonts travel as Cloud Run settings, not in an image

The platform serves its fonts from its own image. The SSO service has no
image of ours: it runs the stock Logto image, pinned by digest, and nothing
is built or stored for it in Artifact Registry. Our extra files reach it as
Cloud Run environment variables, rendered by
`apps/sso/scripts/render_env.sh`: `run.js` itself (`PPI_RUN_JS`) and the
8-bit logo behind `/ppi/brand/...` (`PPI_BRAND_LOGO`). `/ppi/brand` is
therefore not an image path either; `run.js` serves it from a variable.

Cloud Run allows at most 32 KB per variable, and one font (Inter 600) is
about 32.6 KB as base64. So each font used on the Logto pages (DM Sans
700/800, Inter 400/600) is split into parts of at most 30,000 bytes, and
`run.js` joins them and serves the file only if its SHA-256 matches the
pinned value.

This is fail-safe: if a font's parts are missing, broken or do not match
the fingerprint, `run.js` does not serve that font (the page falls back to
the system font) and Logto still starts. The other fonts and the logo keep
working. A test checks each of these cases.

Building our own SSO image would avoid the split, but it changes how the
SSO is deployed and updated (today: a pinned upstream image, nothing built),
and the SSO deploy account would need rights to push to Artifact Registry.
That is an infrastructure and permission change, which humans make, not
agents. If the IT team wants it later, the fonts can move into that image
and the variables go away.

## Checking a screen

For every screen, at 360, 768 and 1280 px, in light and dark:

- **Automatic (CI):**
  - `tests/signin` test E (signin-ci): the dashboard, message e1, the B1
    form and the settings page. It checks the theme follows the device, the
    background token, no sideways scrolling, the logo (at least 40 px,
    loaded), the fonts loaded from `/ui/fonts`, the focus ring on the Tab
    key in the focus token colour, and that the theme button's choice stays
    after a reload. Screenshots: artifact `design-screenshots`.
  - `tests/signin` test E also opens the B1 form with an error; test F
    checks the theme parameter reaches Logto; test G covers the QR screens
    (form, result, link error, no access) and every IT panel tab. Same
    artifact.
  - Shortlink (shortlink-ci): `apps/shortlink/tests/design/design.e2e.mjs`,
    the editor states, the sign-in gate and the "not found" page. Artifact
    `design-screenshots-shortlink`.
  - Tree (tree-ci): `apps/tree/tests/e2e/screens.mjs` (test_66), the editor,
    the public pages and the "not found" page. Artifact
    `design-screenshots-tree`.
  - Tulis Artikel (artikel-ci): `apps/artikel/tests/e2e/screens.mjs`
    (test_66), the article list, the editor and its toolbar, the submit
    dialog (also with the full-name option off), and the typo-fix view for
    the board and the writer. Artifact `design-screenshots-artikel`.
  - Jastip Market (jastip-ci): `apps/jastip/tests/e2e/screens.mjs`
    (test_66), the list of posts, a post with its contact, the form to open
    a post, and the board's review. Artifact `design-screenshots-jastip`.
  - PDF Tool: `apps/pdf/tests/unit/design.test.js` (served files, CSP,
    button classes, loading animation) and screenshots made for its PR,
    [`docs/design/screenshots/pdf/`](design/screenshots/pdf/).
  - Unit tests per app (`tests/unit/design.test.js` or the Python tests):
    the served file lists, fingerprints, CSP and no colour literals.
  - `apps/sso/tests` test_79 (sso-ci): the Logto sign-in and register pages,
    logo, fonts and colours. Screenshots: artifact `sso-sign-in-screenshots`.
  - Platform unit tests (`apps/platform/tests/unit/design.test.js`): token
    values against the guideline, contrast of every text and background pair
    in both themes, no colour literals in app CSS, font and logo
    fingerprints, theme button logic.
- **By eye, from the screenshots** (the rest of the section 10 checklist):
  2-3 base colours and at most 2 text colours, no cream or white text on
  ochre, one clear primary action, all states present, no pattern behind
  text. Each PR lists the result per screen.

Screenshots for a PR are copied from the CI artifacts into
`docs/design/screenshots/` so the PR can show them.
