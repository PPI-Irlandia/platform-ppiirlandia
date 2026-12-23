# PPI Irlandia logo files

The 8-bit PPI logo in 12 colours (`ppi-8bit-<colour>.svg`), shared by the
apps and always served from our own domains (never from another host):

- `ppi-8bit-sky-blue.svg`: the logo and favicon of the SSO sign-in page
  (`apps/sso`, served at `sso.ppiirlandia.com/ppi/brand/…`), and the favicon
  of the platform, the account pages and the IT panel.
- coral, tangerine, sunshine, lime, mint, teal, indigo, violet, magenta and
  pink: the placeholder tiles of the platform dashboard
  (`apps/platform/web/tiles.js`).
- `ppi-8bit-transparent.svg`: not used yet.

Every file must stay a plain SVG (shapes only: no scripts, links, external
images or fonts); the apps refuse to start otherwise. Changing a file here
redeploys the apps that use it (platform, IT panel, SSO for sky-blue), each
after approval in the `production` environment.
