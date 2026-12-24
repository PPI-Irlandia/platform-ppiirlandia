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
  the merge the release run's `sso-deploy` ships it; `logto.yaml` stays the
  same.
- A first-time setup or a new address: the release run always deploys the
  SSO (`sso-deploy`) before it applies `logto.yaml` (`sso-config apply`), so
  Logto never points at a logo that is not served yet, even when both change
  in one merge ([docs/release.md](../../../docs/release.md)).
- Do not link an image on someone else's site: each sign-in would tell them
  the member's IP address. If the image host changes, update
  [data-map.md](data-map.md).

## Logo size

Logto 1.47 makes the logo 40px high, which is too small for the square PPI
logo. The `customCss` in `logto.yaml` makes it a 96x96 square, centred, with
12px rounded corners and sharp pixels (`image-rendering: pixelated`), on
desktop and mobile. It finds the logo through Logto's stable class
`logto_branding-header` and the image's alt text `app logo`, not Logto's
generated class names.

- The form keeps its width and its place sideways. It starts lower, because
  the logo above it is taller (and, on the register page, the hint takes a
  line): at most by what those add, 56px for the logo. Nothing overlaps.
- On mobile Logto gives the logo and title a fixed height (15% of the screen,
  at most 148px). The CSS lets that box grow, so the logo and the register
  hint never spill onto the form.

## Register page hint

The register page ("Create your account", `/register`, the "Create account"
link of the sign-in page) shows a short hint under its title, right above
the email field:

- `id-ID`: "Untuk mahasiswa aktif, gunakan email kampus."
- `en`: "Active students: please use your active university email."

Logto 1.47 has no text of its own next to the email field on that page, and
no setting for one. Its title (`description.create_your_account`) is shown
only on the register page, so the hint is the title's second line in
`customPhrases`, and `customCss` shows that line in Logto's small grey text
under the title. The sign-in page has another title and no hint. The hint is
real page text, so it is translated, read by screen readers and kept when a
member zooms in.

In `id-ID` the title itself is Indonesian too: "Buat akun", with the hint
below it ("Create your account" in `en`). Side effect (accepted by the IT
lead): the browser tab of the register page also shows the hint after the
title. `sync.mjs` allows line breaks in
`customPhrases` texts for this (no empty lines, no other control
characters).

Options not used: Logto's "custom content" area shows only on desktop and
beside the form, not near the email field; a fully custom page needs a paid
licence; a CSS `content:` text would be invisible to screen readers and
could not tell register from sign-in reliably.

## Checked in CI

`test_79` in [`tests/test_sso.py`](../tests/test_sso.py) loads the real
`customCss` and `customPhrases` of `logto.yaml` into a real Logto 1.47, opens
the sign-in and register pages in headless Chrome (desktop and mobile,
English and Indonesian; [`tests/render_check.mjs`](../tests/render_check.mjs))
and compares them with Logto's own look:

- the logo is 96x96, loaded from our own host, rounded, pixelated, centred;
- the form keeps its width and place sideways, and nothing overlaps it;
- the register title shows the hint in the right language, never cut, above
  the email field; the sign-in page shows no hint and its title looks as
  before.

Each `sso-ci` run keeps the screenshots for 14 days: the run's page >
Artifacts > `sso-sign-in-screenshots` (`logto-default/` is Logto's own look,
for comparison). The pages hold no member data.

Screenshots from the first run (PR #32), kept in [`branding/`](branding/):
sign-in [desktop](branding/sign-in-desktop-en.png) and
[mobile](branding/sign-in-mobile-en.png), register
[desktop, Indonesian](branding/register-desktop-id-ID.png) and
[mobile, English](branding/register-mobile-en.png), and Logto's own look
[before](branding/logto-default-sign-in-desktop-en.png). They are not
updated automatically; the CI artifact is the current look.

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
  test app in a private window. The PPI logo (a large square) and favicon
  show, the bottom says "Powered by IT PPI Irlandia" and nothing else, the
  privacy link works. "Create account" leads to the register page with the
  hint under its title; the sign-in page has no hint.
- In the browser's network tab, the sign-in page loads nothing from hosts
  other than `sso.ppiirlandia.com`.
