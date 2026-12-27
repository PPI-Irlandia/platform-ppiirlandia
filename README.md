# platform-ppiirlandia

Web apps of PPI Irlandia (the Indonesian Students' Association in Ireland).
One folder per app under `apps/`. Each app builds and tests on its own: its
CI only runs when files in its folder change.

| App | Folder | Address |
| --- | --- | --- |
| 2FAuth (shared 2FA codes) | [apps/2fauth](apps/2fauth) | https://2fa.ppiirlandia.com |
| SSO (member sign-in, Logto) | [apps/sso](apps/sso) | https://sso.ppiirlandia.com |
| Platform (member dashboard) | [apps/platform](apps/platform) | https://platform.ppiirlandia.com |
| QR codes with the PPI logo | [apps/qr](apps/qr) | https://qr.ppiirlandia.com |
| Link shortener (short links for members) | [apps/shortlink](apps/shortlink) | https://s.ppiirlandia.com |
| Tree (members' and PPI's public link pages) | [apps/tree](apps/tree) | https://tree.ppiirlandia.com |
| PDF Tool (merge, split and edit PDFs in the browser) | [apps/pdf](apps/pdf) | https://pdf.ppiirlandia.com |
| Blast Mail (announcements by email, board and IT only) | [apps/blast](apps/blast) | https://blast.ppiirlandia.com |
| Tulis Artikel (members write articles, the board reviews them) | [apps/artikel](apps/artikel) | https://artikel.ppiirlandia.com |
| Jastip Market (members offer to carry items between Ireland and abroad, the board reviews each new post) | [apps/jastip](apps/jastip) | https://jastip.ppiirlandia.com |

Deployments happen only after a human merges to `main`: one `release` run
per merge deploys only the apps whose service files changed (never for
tests or docs), after one approval. See [docs/release.md](docs/release.md).

Tests across apps: [tests/signin](tests/signin) signs made-up members in and
out of the platform, the QR app and the IT panel in headless Chrome, against
the pinned Logto (workflow `signin-ci`).
