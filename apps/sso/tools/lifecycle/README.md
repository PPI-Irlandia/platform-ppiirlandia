# Lifecycle job (tools/lifecycle)

The daily job of [member-data.md](../../docs/member-data.md) section 5, phase
1. It runs in the GitHub workflow `sso-lifecycle`, from `main` only, at 13:00
Dublin time (inside the SSO keep-warm window 12:00-22:00). GitHub often starts
scheduled runs hours late; the job runs whenever it starts and is never
skipped for the hour. A start from another branch fails the run. Plain Node,
no packages; `psql` for Neon.

**It starts in dry run** and changes nothing until IT switches it on.

## What one run does

1. Reads every Logto account (Management API, app `ppi-lifecycle-ci`) with
   its roles and `customData`, then the `ppi` tables (role `ppi_lifecycle`).
2. Decides everything at once and prints the counts.
3. Neon, in **one transaction**:
   - a `ppi.members` row for each new account (`self_signup`), verified when
     IT gave it a role;
   - emails: the sign-in email as campus email when there is none; the
     alternative email the member gave; an alternative they took back is
     removed; addresses Logto checked are marked verified; an address already
     on another account is not recorded, only counted for IT;
   - consents and notice acknowledgements: a new record when new or changed,
     with Logto's `updatedAt` as the official time;
   - study details: the member's direct changes; a later graduation, a
     different study level or a different programme length goes to
     `ppi.member_corrections` for IT
     ([corrections.md](../../docs/corrections.md));
   - membership type (verified, eligible, active members without IT's
     override): `luar_biasa` once the graduation month is over, otherwise
     from the programme length the member chose (privacy notice v1.5):
     `biasa` for "1 tahun akademik atau lebih" (`1_year_or_more`),
     `luar_biasa` for "Kurang dari 1 tahun akademik" (`under_1_year`);
     unknown (counted for IT) without a graduation month or a length;
   - unverified self sign-ups 3 months after sign-up (no role, not imported,
     no override): one anonymous `ppi.member_stats` row (graduation year,
     empty when unknown; university, study level, county only with consent),
     then marked `deleting`;
   - corrections IT decided more than 30 days ago are deleted;
   - IT change log rows (`ppi.it_changes`, the IT panel's log) older than 1
     year are deleted (privacy notice v1.4, section 6). Only counted: the
     job reads no value from the log, only `id` and `at`. Until the admin
     session has run [`sql/it-panel.sql`](../../sql/it-panel.sql) the step
     is skipped and the summary says "table not set up yet".
4. Logto `customData`, read again just before each write: removes keys not in
   member-data.md section 2, phone or county without a given consent, and the
   requests IT answered or the job applied; writes Neon's values back to the
   display copy. If the member changed their display copy or requests since
   step 1, only the clean-up is written; the rest waits a day.
5. Logto: deletes the accounts marked in step 3 (their `ppi` rows go with
   them). Each is checked once more first: one that got a role meanwhile is
   kept, and the next run sets it back to active.

Counted only, nothing done yet (they need Brevo emails or the B2 screen):
self sign-ups waiting for verification (and those with an email outside the
university list), membership ended 5 years after graduation, inactivity
warnings, the yearly "still in Ireland?".

## Dry run and apply

- **Dry run** (default, `SSO_LIFECYCLE_MODE` empty or `dry-run`): steps 1 and
  2, then step 3 **inside a transaction that it rolls back**, so the SQL is
  checked against the real tables and rights every day without saving
  anything. No `customData` write, no deletion.
- **Apply** (`SSO_LIFECYCLE_MODE` = `apply`, set by IT in the environment
  `sso-lifecycle` after at least 2 weeks of checked dry runs): all steps.
  Back to `dry-run` stops all changes from the next run.

## The brake

More than **5** deletions in one run: in apply mode the job changes
**nothing** (no Neon change, no `customData` write, no deletion) and fails
with exit code 3. If the number is right, start the workflow by hand
(Actions > sso-lifecycle > Run workflow) with `confirm_deletions` set to
exactly that number. The dry run prints the same warning and goes on.

## Settings (environment variables)

| Variable | From | What |
| --- | --- | --- |
| `PPI_LIFECYCLE_APP_ID`, `PPI_LIFECYCLE_APP_SECRET` | secrets `SSO_LIFECYCLE_APP_ID`, `SSO_LIFECYCLE_APP_SECRET` | Logto machine-to-machine app `ppi-lifecycle-ci` (role "Logto Management API access") |
| `PPI_LIFECYCLE_DB_URL` | secret `SSO_LIFECYCLE_DB_URL` | `postgresql://ppi_lifecycle:PASSWORD@HOST/logto?sslmode=verify-full&sslrootcert=system` (Neon direct host) |
| `PPI_LIFECYCLE_MODE` | variable `SSO_LIFECYCLE_MODE` | `dry-run` (default) or `apply`; anything else stops |
| `PPI_LIFECYCLE_CONFIRM_DELETIONS` | workflow input `confirm_deletions` | Only after the brake: the number of deletions |
| `LOGTO_ENDPOINT` | default | `https://sso.ppiirlandia.com` |
| `PPI_PSQL` | tests only | Path of `psql` |

Setup: [setup.md](../../docs/setup.md) step 8b. The role:
[`sql/lifecycle-role.sql`](../../sql/lifecycle-role.sql). After
[`sql/it-panel.sql`](../../sql/it-panel.sql), run `lifecycle-role.sql` once
more: it gives the role its right on the change log (otherwise the job stops
with "permission denied for table it_changes" and changes nothing).

## Exit codes

- `0`: done (or dry run done). When a secret is not set, the workflow fails
  (red) before the job starts.
- `1`: stopped on an error; the next run tries again. A Neon error changes
  nothing in Neon or Logto. A Logto error while writing: the other writes go
  on, and the run fails.
- `2`: a setting is missing or wrong; nothing was read or changed.
- `3`: stopped by the brake; nothing was changed.

## Logs

Counts only: never a name, an email, a user ID, a study detail or any other
value, also not in errors (Logto errors name the route and code; Neon errors
keep only the `ERROR` line, never `DETAIL`). No stack traces.

## Tests

Made-up data only.

```sh
node --test apps/sso/tools/lifecycle/test/
```

End to end against a real Logto and Postgres: `apps/sso/tests/test_sso.py`,
tests 44, 44a, 44b and 85 to 89 (CI).
