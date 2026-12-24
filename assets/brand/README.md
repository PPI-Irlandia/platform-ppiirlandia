# PPI Irlandia logo files

The 8-bit PPI logo in 12 colours (`ppi-8bit-<colour>.svg`), shared by the
apps and always served from our own domains (never from another host):

- `ppi-8bit-sky-blue.svg`: the logo and favicon of the SSO sign-in page
  (`apps/sso`, served at `sso.ppiirlandia.com/ppi/brand/…`), and the favicon
  of the platform, the account pages, the IT panel, the QR app, the link
  shortener and the tree pages.
- coral, tangerine, sunshine, lime, mint, teal, indigo, violet, magenta and
  pink: the placeholder tiles of the platform dashboard
  (`apps/platform/web/tiles.js`), and the logo in the middle of each QR code
  of the QR app (`apps/qr/web/logo.js`, a random colour each time). The QR
  app reads only `<rect>` shapes from them, the first one being the full
  background (`parseLogo`), and its CI checks that every colour's QR code
  still reads back as its link. The same 10 colours are the logos a member
  picks from for a tree page (`apps/tree`, served at
  `tree.ppiirlandia.com/brand/…`).
- `ppi-8bit-transparent.svg`: not used yet.

Every file must stay a plain SVG (shapes only: no scripts, links, external
images or fonts); the apps refuse to start otherwise. Changing a file here
redeploys the apps that use it (platform, QR app and tree pages for the 10
tile colours; platform, IT panel, QR app, SSO, link shortener and tree pages
for sky-blue), each
after approval in the `production` environment.
