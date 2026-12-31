# Branding the sign-in page

The logo, favicon, colours and custom CSS are settings as code:
`signInExperience` in [config/logto.yaml](../config/logto.yaml), applied by
the `sso-config` workflow after a merge
([settings-as-code.md](settings-as-code.md)). Don't change them in the
console: the next run would show them as changes. They follow the board's
design guideline (`context/design-guideline.md`, kept by the board, not in
this repo).

## Logo and favicon

Our own Logto service serves both from its own host, so no member's browser
contacts logto.io or anyone else:

- **Logo** (light and dark): the official PPI logo,
  `assets/brand/ppi-logo-main.svg` at the repo root, unaltered, at
  `https://sso.ppiirlandia.com/ppi/brand/ppi-logo-main.svg`.
- **Favicon** (light and dark): the 8-bit logo,
  `assets/brand/ppi-8bit-sky-blue.svg`, at
  `https://sso.ppiirlandia.com/ppi/brand/ppi-8bit-sky-blue.svg` (setting
  `PPI_BRAND_LOGO`; plain SVG only: no scripts, links or external files).

`scripts/render_env.sh` puts the files in settings of the core service and
`runtime/run.js` serves them (see [Files as settings](#files-as-settings)).

- A new logo: replace the file in `assets/brand/` in a pull request **and**
  its SHA-256 in `PINNED` in `runtime/run.js` (`sha256sum` of the file).
  `test_runjs.js` fails if the two differ. After the merge the release run's
  `sso-deploy` ships it; `logto.yaml` stays the same.
- A first-time setup or a new address: the release run always deploys the
  SSO (`sso-deploy`) before it applies `logto.yaml` (`sso-config apply`), so
  Logto never points at a logo that is not served yet, even when both change
  in one merge ([docs/release.md](../../../docs/release.md)).
- Do not link an image or font on someone else's site: each sign-in would
  tell them the member's IP address. If the host changes, update
  [data-map.md](data-map.md).

## Logo size

Logto 1.47 makes the logo 40px high. The `customCss` in `logto.yaml` makes
it 96px high and as wide as its own shape needs (the logo is portrait, about
64px wide), centred, on desktop and mobile, with no rounding or other change
(the guideline: official logo unaltered, at least 40px high). It finds the
logo through Logto's stable class `logto_branding-header` and the image's
alt text `app logo`, not Logto's generated class names.

- The form keeps its width and its place sideways. It starts lower, because
  the logo above it is taller (and, on the register page, the hint takes a
  line): at most by what those add, 56px for the logo. Nothing overlaps.
- On mobile Logto gives the logo and title a fixed height (15% of the screen,
  at most 148px). The CSS lets that box grow, so the logo and the register
  hint never spill onto the form.

## Fonts

DM Sans 700/800 for titles and Inter 400/600 for everything else, as in the
guideline, self-hosted: `assets/ui/fonts/` (woff2, OFL-1.1 licences next to
them), served by `run.js` at `/ppi/fonts/<name>.woff2`. Never from Google
Fonts or another site. The `customCss` declares the four files with
`@font-face` and points Logto's own font settings (`--font-headline-*`,
`--font-title-*`, `--font-label-*`, `--font-body-*`, `--font-subhead-cap`)
at them. Logto's sizes and line heights stay, except that nothing is under
14px. Logto's page allows fonts from its own host (`font-src 'self'`).

If a font cannot be served, the browser uses the device's own font; the page
still works.

## Colours

`signInExperience.color` sets `primaryColor` `#344A00`, `darkPrimaryColor`
`#E5C160` and `isDarkModeEnabled: true`: the page follows the device's light
or dark setting. Logto colours its buttons, links and focus from those two.
The `customCss` maps the other guideline colours (section 3.2) onto Logto's
own colour settings, per theme:

| Guideline role | Light | Dark | Logto 1.47 setting |
|---|---|---|---|
| bg | `#FFEFE0` | `#1F1D15` | `--color-bg-body`, `-body-base`, `-float-base` (page) |
| surface | `#FFFAF5` | `#2C2A1F` | `--color-bg-float`, `-layer-1` (desktop card) |
| surface-alt | `#F7E3CF` | `#3E3A2C` | `--color-bg-layer-2`, `-body-overlay`, `-float-overlay` |
| text | `#453000` | `#FFEFE0` | `--color-type-primary`, `-secondary`, `-link` (no grey text) |
| primary | `#344A00` | `#E5C160` | `color.primaryColor` / `darkPrimaryColor` (`--color-brand-default`) |
| primary-hover | `#263600` | `#DEC24A` | `--color-brand-hover` (`!important`: Logto writes it on the page) |
| on-primary | `#FFEFE0` | `#453000` | `--color-static-white`, inside the form's buttons only |
| accent | `#C28700` | `#C28700` | link underline |
| border | `#DBAA79` | `#626D47` | `--color-line-divider`, the desktop card's 1px border |
| border-strong | `#626D47` | `#92A66D` | `--color-line-border` (input borders) |
| focus | `#344A00` | `#E5C160` | `--color-overlay-brand-focused` (`!important`); a 3px ring, 2px gap |
| danger | `#A9362D` | `#E58A7F` | `--color-danger-default` |

The rules use `html[data-theme="…"] body[class]`, which beats Logto's own
`html[data-theme] body`, and no generated class names.

### What Logto 1.47 does not let us match

These guideline points need Logto's generated class names (which change
with each Logto build) or a paid licence, so they stay Logto's:

- buttons and inputs are 44px high, not 48px;
- the button text is 14px on desktop (16px on mobile), not 16px;
- on mobile the inputs take the page colour (cream), not the surface colour;
- the desktop card keeps Logto's 16px corners (guideline: 12px for cards);
- placeholders are in the text colour (Logto has no separate setting; the
  guideline has no grey text anyway);
- the input focus is Logto's own 3px ring in the focus colour, without the
  2px gap (other elements get the guideline's ring);
- Logto works out the pressed and loading shades of the main button from
  the primary colour (hover is set to the guideline's).

## Files as settings

There is no SSO image of ours. `sso-deploy` runs the stock
`docker.io/svhd/logto:1.47.0` image, pinned by digest; nothing is built or
stored in Artifact Registry. `/ppi/brand` itself is served by `run.js` from
the setting `PPI_BRAND_LOGO`, and `run.js` arrives as the setting
`PPI_RUN_JS`. Building our own image would need the SSO deployer identity to
push to Artifact Registry, an IAM change that humans make, and it would
change how we take Logto updates (today: a new digest of the stock image).
So the logo and fonts go in Cloud Run settings too: `render_env.sh` (core
only) splits each file into base64 parts of at most 30000 characters (Cloud
Run allows 32 KiB per setting): `PPI_BRAND_LOGO_MAIN_1`,
`PPI_BRAND_LOGO_EMAIL_1` (the code emails' logo PNG, [email.md](email.md#4-the-code-emails)),
`PPI_FONT_DM_SANS_700_1`, `PPI_FONT_DM_SANS_800_1`, `PPI_FONT_INTER_400_1`
and `_2`, `PPI_FONT_INTER_600_1` and `_2`. `run.js` joins the parts at start
and serves a file only if it matches the SHA-256 pinned in `run.js`
(`PINNED`). Fonts are cached for 30 days, the logo for an hour.

**Fail-safe:** a missing, broken or mismatched part means that file isn't
served (404: the page uses the device's font, or shows no logo), with one log
line naming the setting (no content), and Logto still starts. The other files
are not affected.

The settings add about 113 KB of base64 to the core service (about 314 KB
of settings in all). Cloud Run documents only the 32 KiB limit per setting,
not a total.

## Register page hint

The register page ("Create your account", `/register`, the "Create account"
link of the sign-in page) shows a short hint under its title, right above
the email field:

- `id-ID`: "Mahasiswa aktif: gunakan email kampus. Alumni: gunakan email pribadi yang aktif."
- `en`: "Active students: use your university email. Alumni: use a personal email you still use."

Logto 1.47 has no text of its own next to the email field on that page, and
no setting for one. Its title (`description.create_your_account`) is shown
only on the register page, so the hint is the title's second line in
`customPhrases`, and `customCss` shows that line in Logto's small text
under the title (in the text colour: the guideline has no grey text). The sign-in page has another title and no hint. The hint is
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

## Error page

Logto's error page ("404 Not Found", for example
`https://sso.ppiirlandia.com/unknown-session`, when a sign-in link is opened
too late) has Logto's own grey and purple drawing. Our `customCss` hides the
drawing and shows the official logo in its place, 96px high as on the sign-in
page, in light and dark mode. The page's texts are Logto's, unchanged. The
same page shows for every other error of the sign-in pages, so they all get
this look.

The drawing is an inline SVG without a class name, so the CSS finds it by its
size (`viewBox="0 0 194 196"`, on no other image in Logto 1.47). If a Logto
update changes the drawing, the page still works but shows Logto's new
drawing: check it after every update ([updates.md](updates.md)).

## Checked in CI

`test_79` in [`tests/test_sso.py`](../tests/test_sso.py) loads the real
branding, `color`, `customCss` and `customPhrases` of `logto.yaml` into a
real Logto 1.47, opens the sign-in and register pages in headless Chrome
(360, 768 and 1280px wide, the light and the dark theme, English and
Indonesian; [`tests/render_check.mjs`](../tests/render_check.mjs)) and
compares them with Logto's own look:

- the logo is 96px high in its own shape, loaded from our own host,
  unaltered (no rounding or pixel look), centred;
- the page follows the device's theme; the page background is the
  guideline's (`#FFEFE0` light, `#1F1D15` dark), and the main button has
  the primary colour with on-primary text in both themes;
- the four fonts load from `/ppi/fonts`, and the title, text and button use
  them;
- the form keeps its width and place sideways, and nothing overlaps it;
- the register title shows the hint in the right language, never cut, above
  the email field; the sign-in page shows no hint and its title looks as
  before;
- the error page (`error-<width>-en-<theme>.png`) shows the logo, not Logto's
  drawing, with the guideline's colours and fonts and no sideways scrolling.

Each `sso-ci` run keeps the screenshots for 14 days: the run's page >
Artifacts > `sso-sign-in-screenshots`, named
`<page>-<width>-<language>-<theme>.png` (`logto-default/` is Logto's own
look, light only, for comparison). The pages hold no member data.

`tests/test_runjs.js` checks that `run.js` serves the logo and fonts byte for
byte from their parts, and that a missing, broken, non-base64 or tampered
part (also a missing first part) leaves only that file out, with one log
line, while Logto still starts. The `sso-ci` lint job checks that the
rendered parts join and decode to the repo files, core only.

Screenshots from the first run (PR #32, the look before the design
guideline: 8-bit logo, Logto's colours), kept in [`branding/`](branding/):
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
`\` or `<`. Two exceptions. One: an `@font-face` block with only a family, normal
style, a weight, `font-display: swap` and one `src: url(/ppi/fonts/<name>.woff2)`
for one of the four fonts above. The other: the official logo, written exactly
`url(/ppi/brand/ppi-logo-main.svg)` (the error page). Custom CSS is at most 8000 characters.

## Colours and texts

- **Colours**: the guideline's, light and dark ([Colours](#colours)).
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
  test app in a private window, once with the device in light mode and once
  in dark mode. The official PPI logo (96px high), the 8-bit favicon, the
  cream (light) or dark brown (dark) page and the guideline's fonts show, the bottom says "Powered by IT PPI Irlandia" and nothing else, the
  privacy link works. "Create account" leads to the register page with the
  hint under its title; the sign-in page has no hint.
- Open `https://sso.ppiirlandia.com/unknown-session`: the official logo, no
  purple drawing.
- In the browser's network tab, the sign-in page loads nothing from hosts
  other than `sso.ppiirlandia.com`.
