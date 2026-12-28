# Releases: one run and one approval per merge

Every merge to `main` starts one run of the **`release`** workflow
([release.yml](../.github/workflows/release.yml)). It deploys only what the
merge changed, in a safe order, after **one** approval in the `production`
environment.

```
merge to main
  └─ release
       changes    what reaches a live service? (no secret, no Google access)
       preview    Logto settings only: what sso-config would change (no approval)
       ── one "Review deployments" click (production) ──────────────────────────
       sso-deploy        the SSO service              (its own deploy account)
       sso-config apply  the Logto settings, after sso-deploy
       platform-deploy, qr-deploy, it-deploy, 2fauth-deploy,
       shortlink-deploy, tree-deploy, pdf-deploy, blast-deploy,
       artikel-deploy, jastip-deploy
                         each after the two above, side by side,
                         each with its own deploy account
```

## What counts as a change

[`.github/release/changes.mjs`](../.github/release/changes.mjs) lists, for each
app, the files that reach its service: what its Dockerfile copies, its
`deploy/` settings, and for the SSO what `scripts/render_env.sh` reads.

- **Never deploy:** tests, docs, READMEs, `.env.example`, CI workflows, the
  backup images (they have their own workflows), admin tools, and the SQL in
  `apps/sso/sql/` (the admin runs it by hand).
- **Shared files deploy every app that copies them:**
  `apps/sso/docs/institutions.json` (platform, IT panel), the PPI logos in
  `assets/brand/` (platform, QR, IT panel, SSO; the sky-blue favicon also the
  link shortener, the tree pages, the PDF Tool, Blast Mail, Tulis Artikel and
  Jastip Market; the 10 tile colours also the tree pages, as the page logos,
  and the PDF Tool, Blast Mail, Tulis Artikel and Jastip Market, as their
  loading animation; the email logo PNG only Blast Mail).
- **A deploy workflow** (for example `qr-deploy.yml`) deploys its own app.
  **The release workflow itself** or its scripts propose everything.
- **Nothing counts:** the run ends green with every job skipped and asks for
  no approval.

The run's summary page lists each app and the file that picked it. The tests
(`node --test .github/release/`, workflow `release-ci`) check the lists
against every Dockerfile and `render_env.sh`, so a new file an image copies
cannot be missed silently.

## Approving

1. Open the run: **Actions** > **release** > the newest run.
2. If the Logto settings changed, read the **preview** job's summary first.
3. **Review deployments** > tick `production` > **Approve and deploy**. Every
   waiting job starts; each one waits inside its job for the ones that go
   first (the step "Wait for the jobs that go first").
4. **Reject** stops every deploy of this run.

If `sso-deploy` or `sso-config apply` fails, the app jobs after it stop
without deploying. Fix the cause, then **Re-run failed jobs** (one approval
again).

## Deploying one app by hand

Each app's workflow still has **Run workflow** (for example **Actions** >
`qr-deploy` > **Run workflow** on `main`): a redeploy of the current `main`
for that app only, with its own approval. For several apps at once, use
**Actions** > `release` > **Run workflow** and tick them; the order above
still applies. Logto settings by hand: **Actions** > `sso-config`
([settings-as-code.md](../apps/sso/docs/settings-as-code.md)).

## Two merges close together

Each app deploys one at a time (concurrency group `<app>-deploy`). A newer
release replaces an older one of the same app that is still waiting, which
is fine: the newer one deploys the newer `main`. If a waiting job is held up
by another deploy of the same app, it asks for its own approval when its turn
comes.

## Dependency updates (Dependabot)

Dependabot opens at most one pull request per ecosystem each week
(`.github/dependabot.yml`):

- **docker**: the base images of every app and both backup images;
- **npm**: the packages of platform, it, qr, shortlink, tree, pdf, blast, artikel,
  jastip and sso-config;
- **GitHub Actions**: the pinned actions in the workflows.

Each one is a normal merge: one release run and one `production` approval
for whatever apps it touches. Merge them together, or in the same week as
other work for the same apps, to save clicks. Backup images (`apps/*/backup`)
are not released; the next scheduled backup run builds them. Security
updates, when alerts are on, still come one at a time so they are not held
back. Test-only images pinned in the tests are not watched; update them with
the matching `FROM` line.

## Settings the admin keeps

- **Environment `production`** (required reviewers, main only): as before.
  The deploy accounts and the config app secret stay there.
- **Environment `sso-preview`** (no reviewers, deployment branches: `main`
  only): lets the preview compare with the live Logto without a click. Its
  secrets `SSO_CONFIG_APP_ID` / `SSO_CONFIG_APP_SECRET` are optional. Without
  them the preview shows the change to `logto.yaml` instead, and apply runs
  whenever the settings files changed (it changes nothing if Logto already
  matches). See the risk note in
  [settings-as-code.md](../apps/sso/docs/settings-as-code.md#the-automatic-preview).
- **Workload Identity Federation:** no binding change. Every job that uses a
  deploy account is still in `production`, with the same account. In a
  release run the token's `workflow_ref` names `release.yml`, while
  `job_workflow_ref` names the app's own workflow (for example
  `qr-deploy.yml`). Only a provider condition on `workflow` or
  `workflow_ref` would refuse it; `job_workflow_ref`, `repository` and
  `environment` conditions keep working.
