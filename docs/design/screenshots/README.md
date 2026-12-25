# Design screenshots

Copied from the CI artifacts of each design PR, so the PR can show them:

- `pr1/platform/`: signin-ci test E (`design-screenshots`), the dashboard,
  message e1, the B1 form and the settings page at 360, 768 and 1280 px in
  light and dark, plus the dashboard after choosing dark on a light device.
- `pr1/logto/`: sso-ci test_79 (`sso-sign-in-screenshots`), the Logto
  sign-in and register pages (English and Indonesian) at the same widths
  and themes.
- `pr2/platform/`, `pr2/qr/`, `pr2/it/`: signin-ci tests E and G
  (`design-screenshots`): the dashboard and account pages (with the B1 form
  error), the QR app (form, result, link error, no access) and every IT
  panel tab.
- `pr2/shortlink/`: shortlink-ci (`design-screenshots-shortlink`), the
  editor states, the sign-in gate and the "not found" page.
- `pr2/tree/`: tree-ci test_66 (`design-screenshots-tree`), the editor, the
  public pages and the "not found" page.

- `pr3/platform/`, `pr3/tree/`: the account pages and the tree editor after
  centring the content column (signin-ci test E, tree-ci test_66).
- `pr4/loading/`: the loading animation ("Memuat…") on the platform
  dashboard and account page, QR, link shortener, tree editor and IT panel.
  Made from each app's own HTML and CSS in headless Chrome before its script
  runs (no account, no data). The logo colour in a still picture is whichever
  one was showing. `animation-light.gif` and `animation-dark.gif` show the
  10 steps at 400 ms each; the apps use CSS, not these GIFs.

PR 2 and later images are stored as 256-colour PNGs (same size in pixels, about a third
of the bytes) to keep the repository small.

Made-up accounts only ("Fake Mahasiswa ..."). File names:
`<screen>-<width>-<theme>.png`.
