# PPI Irlandia logo files

## The official logo

`ppi-logo-main.svg`: the official PPI Irlandia logo, an exact copy of the
board's file (SHA-256
`e1dd0c715436922435a5dbc2583bcdbebb83369dd2236b590c731838debf7fca`). Never
edit, recolour, crop or re-export it: the apps check that fingerprint and
refuse to start if it differs. Shown at least 40 px high (it is portrait,
about 27 x 40 px at that size), with alt text "PPI Irlandia":

- the app headers (platform dashboard and account pages from PR 1; the
  other apps from PR 2),
- the Logto sign-in and register pages (`apps/sso`, served at
  `sso.ppiirlandia.com/ppi/brand/ppi-logo-main.svg`).

It has its own cyan plate, so it reads on the cream and the dark theme
alike. Unlike the 8-bit files it has an internal `<style>`, gradients and
`url(#…)` references, so it is checked by fingerprint instead of the
"shapes only" rule below, and served with a CSP that allows only its inline
style. Changing it redeploys the platform and the SSO.

### The logo in emails

`ppi-logo-main-email.png`: the same logo as a PNG for Blast Mail's emails,
because most email apps do not show SVG images. Made from
`ppi-logo-main.svg` without any change (no recolouring, cropping or
background; transparent around its own cyan plate), only rasterised to
75 x 112 px (twice the 38 x 56 px it is shown at, for sharp phone
screens), 4,208 bytes, SHA-256
`55cdd207f197c868fa5b0a5b4e73aadfa2634e6e8515345c1fbbfe857be576bc`.
`apps/blast` checks that fingerprint, refuses to start if it differs, and
serves it at `blast.ppiirlandia.com/email/ppi-logo.png` with alt text "PPI
Irlandia". Approved in principle by the IT lead (task #blastmail); the
final look is checked in the pull request. The SSO serves the same file at
`sso.ppiirlandia.com/ppi/brand/ppi-logo-main-email.png` for the sign-in
code emails (`apps/sso`, `PINNED` in `runtime/run.js`, task #design). If the
SVG ever changes, make this file again from it at the same size and update
all three fingerprints (`apps/blast` and `apps/sso`). Changing it redeploys
Blast Mail and the SSO.

## The 8-bit set

The 8-bit PPI logo in 12 colours (`ppi-8bit-<colour>.svg`), shared by the
apps and always served from our own domains (never from another host):

- `ppi-8bit-sky-blue.svg`: the favicon of the SSO sign-in page
  (`apps/sso`, served at `sso.ppiirlandia.com/ppi/brand/…`), and the favicon
  of the platform, the account pages, the IT panel, the QR app, the link
  shortener, the tree pages and the PDF Tool.
- coral, tangerine, sunshine, lime, mint, teal, indigo, violet, magenta and
  pink: the placeholder tiles of the platform dashboard
  (`apps/platform/web/tiles.js`), and the logo in the middle of each QR code
  of the QR app (`apps/qr/web/logo.js`, a random colour each time). The QR
  app reads only `<rect>` shapes from them, the first one being the full
  background (`parseLogo`), and its CI checks that every colour's QR code
  still reads back as its link. The same 10 colours are the logos a member
  picks from for a tree page (`apps/tree`, served at
  `tree.ppiirlandia.com/brand/…`). Together they are also the loading
  animation of the platform, QR app, link shortener, tree editor, IT
  panel and PDF Tool (one logo every 400 ms, `docs/design.md`, "Loading animation").
- `ppi-8bit-transparent.svg`: not used yet.

Every 8-bit file must stay a plain SVG (shapes only: no scripts, links, external
images or fonts); the apps refuse to start otherwise. Changing a file here
redeploys the apps that use it (platform, IT panel, QR app, link shortener,
tree pages and PDF Tool for the 10 colours; platform, IT panel, QR app, SSO,
link shortener, tree pages and PDF Tool for sky-blue), each
after approval in the `production` environment.
