# Branding the sign-in page

The logo, favicon and custom CSS are settings as code: `signInExperience`
in [config/logto.yaml](../config/logto.yaml), applied by the `sso-config`
workflow after a merge ([settings-as-code.md](settings-as-code.md)). Don't
change them in the console: the next run would show them as changes.

## Logo and favicon

The PPI logo (`assets/brand/ppi-8bit-sky-blue.svg` at the repo root) is
served by our own Logto service at
`https://sso.ppiirlandia.com/ppi/brand/ppi-8bit-sky-blue.svg`:
`scripts/render_env.sh` puts the file in the `PPI_BRAND_LOGO` setting of the
core service and `runtime/run.js` serves it (plain SVG only: no scripts,
links or external files). The sign-in page therefore loads its logo from its
own host, and no member's browser contacts logto.io.

- Logo, dark logo, favicon and dark favicon all use that address.
- A new logo: replace the file in `assets/brand/` in a pull request. After
  the merge `sso-deploy` ships it; `logto.yaml` stays the same.
- A first-time setup or a new address: approve `sso-deploy` first, and only
  then `sso-config`, so Logto never points at a logo that is not served yet.
- Do not link an image on someone else's site: each sign-in would tell them
  the member's IP address. If the image host changes, update
  [data-map.md](data-map.md).

## "Powered by"

Logto shows "Powered by Logto" (a link to logto.io) at the bottom of the
sign-in page. Its own setting to hide it needs a paid Logto licence. The
`customCss` in `logto.yaml` hides that link and shows the plain text
"Powered by IT PPI Irlandia" instead (no link).

Logto 1.47 keeps its mark visible on purpose: it adds its own `!important`
rules (`[data-logto-signature="secured"]` twice) and puts them back every 2
seconds. Our first rule is more specific, so it wins. A Logto update can
change this, so **check the bottom of the sign-in page after every Logto
update** ([updates.md](updates.md)). If Logto's mark shows again, the page
still works; only the text at the bottom is different.

`sync.mjs` refuses custom CSS that could load anything from another host
(`url()`, `image-set()`, `@import`, `@font-face`, web addresses) or contains
`\` or `<`.

## Colours and texts

- **Brand colour**: still Logto's default. When chosen, set it as
  `signInExperience.color` in `logto.yaml`.
- Keep custom CSS small: every rule must be checked again after each Logto
  update ([updates.md](updates.md)).
- The privacy link is set by `logto.yaml` (and by `sql/setup.sql` on the
  first setup). A **Terms of use** link stays
  empty until the board approves terms.

## Languages

Logto 1.47 has no Indonesian translation of the sign-in page. English is the
default (`fallbackLanguage: en`) and stays so. The few Indonesian texts are
`customPhrases` in `logto.yaml`.

## Not available without a paid Logto licence

- Logto's own "Hide Logto branding" setting (we use custom CSS instead, see
  above).
- Fully custom sign-in pages (custom UI assets and their own content
  security policy).

## Check after any change

- Open `https://sso.ppiirlandia.com/ppi/privacy` and the sign-in page of a
  test app in a private window. The PPI logo and favicon show, the bottom
  says "Powered by IT PPI Irlandia" and nothing else, the privacy link works.
- In the browser's network tab, the sign-in page loads nothing from hosts
  other than `sso.ppiirlandia.com`.
