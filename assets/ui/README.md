# PPI Irlandia design foundation

Shared look for the PPI apps, from the board's **App and Website Design
Guideline** (2026-12-25). Every screen follows it: tokens, fonts, spacing and
the checklist in its section 10. [`docs/design.md`](../../docs/design.md)
explains how an app uses this folder and how screens are checked.

| File | What it is |
|---|---|
| `ppi.css` | The section 9.1 tokens (copied exactly), the fonts, base styles and the components: buttons, inputs, cards, alerts, badges, focus ring, app header, icons. The **only** file with colour values. |
| `theme.js` | Light and dark mode: follows the device, then remembers the member's choice in this browser (`ppi:theme`, on the device only). |
| `fonts/` | Self-hosted fonts, Latin set, only the weights in use. |
| `icons/` | Lucide outline icons (ISC licence), used through CSS masks. |

## Fonts

Copied once from the [Fontsource](https://fontsource.org) npm packages (the
`latin` woff2 files), never loaded from Google Fonts or any other CDN: the
apps' CSP and GDPR forbid it. `fonts/SHA256SUMS` lists each file's
fingerprint and the tests check it.

| File | Font | Package |
|---|---|---|
| `dm-sans-700.woff2`, `dm-sans-800.woff2` | DM Sans 700, 800 (headers) | `@fontsource/dm-sans` 5.3.1 |
| `inter-400.woff2`, `inter-600.woff2` | Inter 400, 600 (body and controls) | `@fontsource/inter` 5.3.2 |
| `courier-prime-400.woff2`, `courier-prime-700.woff2` | Courier Prime 400, 700 (labels, dates, codes) | `@fontsource/courier-prime` 5.3.1 |

All three are under the SIL Open Font License 1.1: `fonts/OFL-*.txt`. The
OFL allows using, embedding and redistributing them with the licence; it
forbids selling the fonts on their own.

To add a weight: take the `latin` woff2 file from the same package version,
add its `@font-face` in `ppi.css`, update `SHA256SUMS`
(`sha256sum *.woff2 > SHA256SUMS`) and this table. Load only weights that
are used (guideline 4.1).

## Icons

`icons/*.svg` are unchanged files from `lucide-static` 1.96.0 (ISC licence,
`icons/LICENSE-lucide.txt`). `ppi.css` draws them with `mask` in the text
colour: `<span class="icon icon-info" aria-hidden="true"></span>`. To add one,
copy the file from the same package and add an `.icon-<name>` rule.

## Logo

The official logo is `assets/brand/ppi-logo-main.svg`, the board's file
**unaltered** (pinned by SHA-256 in the apps' tests). It goes in app headers,
at least 40 px high, linked to the app's home, with `alt="PPI Irlandia"`.
The 8-bit logos stay for app tiles, tree avatars, placeholder tiles and
favicons.

## Using it in an app

1. The Dockerfile copies this folder in (build context `ui=assets/ui`), and
   the app's entry in `.github/release/changes.mjs` lists the files it
   copies, so a change here redeploys it.
2. The server serves it at `/ui/…` from the app's own domain and adds
   `font-src 'self'` to its CSP. Nothing else in the CSP changes.
3. Each page's `<head>`:

   ```html
   <script src="/ui/theme.js"></script>
   <link rel="stylesheet" href="/ui/ppi.css">
   <link rel="stylesheet" href="/style.css">
   ```

4. The app's own `style.css` uses only `var(--…)` tokens: no hex, `rgb()` or
   named colours, and spacing from the scale (4, 8, 12, 16, 24, 32, 48, 64,
   96 px).
