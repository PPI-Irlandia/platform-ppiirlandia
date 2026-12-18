# Branding the sign-in page

All in the admin console > **Sign-in experience**. Nothing here changes the
repo or needs a deploy.

## Logo (do this first)

Logto's default logo is loaded from `https://logto.io/logo.svg`, so until it
is replaced, **every member's browser contacts logto.io** when the sign-in
page opens (their IP address goes to Logto Inc.).

- **Branding** > **Logo URL** and **Dark logo URL**: an `https://` address on
  a site PPI Irlandia controls (for example the main website). SVG or PNG,
  wide format, about 60 px high.
- Do not link an image on someone else's site: each sign-in would tell them
  the member's IP address. If the image host changes, update
  [data-map.md](data-map.md).
- Favicon: same rule.

## Colours and texts

- **Branding** > **Brand colour**: PPI Irlandia's main colour. Logto works
  out the dark mode colour, or set it by hand.
- **Custom CSS** is possible, but keep it small: every rule must be checked
  again after each Logto update ([updates.md](updates.md)).
- The privacy link is set by `sql/setup.sql`. Don't change or remove it in
  the console. A **Terms of use** link stays empty until the board approves
  terms.

## Languages

Logto 1.47 has no Indonesian translation of the sign-in page. English is the
default (`fallbackLanguage: en`) and stays so.

Indonesian can be added under **Content** > **Languages** > add language
`id`, translating Logto's texts by hand. Do that only with a translation
reviewed by a native speaker. Wrong wording on a sign-in page helps
phishing.

## Not available without a paid Logto licence

- Hiding "Powered by Logto".
- Fully custom sign-in pages (custom UI assets and their own content
  security policy).

## Check after any change

- Open `https://sso.ppiirlandia.com/ppi/privacy` and the sign-in page of a
  test app in a private window. Logo shows, privacy link works, there is no
  "Create account".
- In the browser's network tab, the sign-in page loads nothing from hosts
  other than `sso.ppiirlandia.com` and the logo host.
