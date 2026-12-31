# KPU import tool (MEM-13)

Imports the members KPU verified into the SSO: one Logto account each, marked
verified, with the role `student`, or `alumni` once the expected graduation
has passed. It also gives each member a display copy of their study details
in their own Logto `customData`, which their pendataan form shows. Data model:
[member-data.md](../../docs/member-data.md) sections 1a, 2 and 3.

**Only the IT lead runs it, on their own computer.** The member file never
goes to the bots, GitHub, CI, Google Drive, chat or any server, and is deleted
after the import (guardrail MEM-13).

## What it takes, and nothing else

A CSV file (UTF-8, comma or semicolon) with exactly these five columns, in any
order. A file with any other column (phone, county, anything) stops before
anything is read from Logto or Neon.

| Column | What | Example (made up) |
| --- | --- | --- |
| `name` | Full name, as it should show in Logto | `Fake Member Satu` |
| `campus_email` | The university address; matched without letter case | `fake-ppi-test-01@tcd.ie` |
| `university` | University name, mapped to its official name in [institutions.json](../../docs/institutions.json) (a short name such as `TCD` works too) | `Trinity College Dublin` |
| `study_level` | `foundation`, `bachelor`, `master`, `phd` or `other` (also `S1`, `S2`, `S3`, `undergraduate`, `masters`, `doctorate`) | `master` |
| `expected_graduation` | Year and month, `YYYY-MM` (a full date is cut to its month) | `2027-09` |

Template: [test/fake-kpu.csv](test/fake-kpu.csv) (made-up rows; replace them,
keep the header). Up to 5000 rows.

Program studi (privacy notice v1.14) is **not imported** either: it stays empty
and the member is asked for it at the first sign-in.

The programme length (privacy notice v1.5) is **not imported**: it is left
empty and the member answers it in B1 at the next sign-in. Mapping a KPU
column for it needs MEM-13 updated first (a later PR).

## What it does

| Case | Result |
| --- | --- |
| No account with that email | New account (sign-in email = campus email, name), role `student` or `alumni` |
| An account signs in with that email (also a self sign-up) | Same account: name updated if different; role added only if it has none of `student`, `alumni`, `alumni-network` |
| An account has it as its recorded campus email, but signs in with another one | Same account (found through `ppi.member_emails`) |
| Every case above | `ppi.members` row: `eligible = yes`, university, study level, expected graduation, verified now (a self sign-up keeps `source = self_signup`); campus email recorded and verified |
| Every case above, last | Logto `customData.display`: campus email, university, study level, expected graduation (the member's copy for display; the rest of `customData` stays as it is). Neon stays the official record; nothing is decided from this copy |
| Graduated more than 5 years ago (membership ended, MEM-08) | Skipped, listed for IT |
| The email is someone's alternative or personal email (alumni, notice v1.12), or belongs to two accounts, or the account already has another campus email | Skipped, listed for IT (by line number) |
| University name not on [institutions.json](../../docs/institutions.json) (compared without case, accents or punctuation, also short names such as `TCD`) | Imported **with the university empty** (an already recorded university stays), and its line number listed. Add the campus to the list by pull request, then run the file again |
| Campus email on no domain in [institutions.json](../../docs/institutions.json) | Imported, and its line number listed so IT can check |

It prints **counts and line numbers only**, never a name, email or other
value, also not in errors.

Order: Logto accounts first, then Neon in one transaction, then the display
copies. Running the same file again is safe: accounts already made are found,
nothing is made twice, and the display copy is simply written again.

## What you need (once)

1. **Node.js 22 or newer** and **psql 16 or newer** (`psql --version`;
   needed for `sslrootcert=system`). On macOS: `brew install node libpq`.
2. A copy of this repository (only `apps/sso/tools/` and
   `apps/sso/docs/institutions.json` are used; no `npm install`).
3. The admin session has run [`sql/ppi-members.sql`](../../sql/ppi-members.sql)
   ([setup.md](../../docs/setup.md) step 8a). Check: Neon has the schema `ppi`
   with `ppi.members`.
4. The roles `student` and `alumni` exist in Logto (from `config/logto.yaml`).

## Run an import

1. **A temporary Logto app.** Admin console > Applications > Create
   application > Machine-to-machine, name `ppi-kpu-import`. Assign the role
   **Logto Management API access**. Copy its App ID and App secret, only into
   step 3. (Logto gives such an app the whole Management API; the tool only
   reads and creates users, adds roles and writes the display copy in
   `customData`.)
2. **The database password.** Neon console > Roles > `ppi_member_data` > Reset
   password (or `neon roles reset-password ppi_member_data`). The connection
   string, with the direct host (not `-pooler`):

   ```
   postgresql://ppi_member_data:PASSWORD@HOST/logto?sslmode=verify-full&sslrootcert=system
   ```

   The tool refuses any other `sslmode` for Neon.
3. **Settings, in the terminal only** (not in a file in the repo, not on the
   command line where shell history keeps them). `read -rs` does not show what
   you paste:

   ```sh
   cd apps/sso/tools/import
   read -r PPI_IMPORT_APP_ID && export PPI_IMPORT_APP_ID
   read -rs PPI_IMPORT_APP_SECRET && export PPI_IMPORT_APP_SECRET
   read -rs PPI_IMPORT_DB_URL && export PPI_IMPORT_DB_URL
   ```

   Optional: `PPI_PSQL` (path to psql if it is not on `PATH`, e.g.
   `/opt/homebrew/opt/libpq/bin/psql`).
4. **Dry run** (changes nothing):

   ```sh
   node kpu-import.mjs --file ~/Desktop/kpu-members.csv
   ```

   Read the counts. Fix the file for every line it lists as a problem, or note
   the skipped lines for IT. Run it again until the numbers are what you
   expect.
5. **Apply**:

   ```sh
   node kpu-import.mjs --file ~/Desktop/kpu-members.csv --apply
   ```

   It shows the same counts and asks you to type `IMPORT <number>`. Anything
   else stops without a change. It ends with `Done: ...`.

## Afterwards (the same day)

1. Delete the CSV file and empty the bin (also any download or e-mail copy).
2. Delete the Logto app `ppi-kpu-import` in the admin console.
3. Reset the `ppi_member_data` password in Neon again, so the one on your
   computer stops working. Close the terminal.

## If it stops

| Message | Meaning |
| --- | --- |
| `The file has N problem(s)` | Line numbers and what is wrong. Nothing was changed |
| `Logto refused the import app's sign-in: 401` | Wrong App ID or secret, or the app was deleted |
| `role "student" is not in Logto` (or `alumni`) | Apply `config/logto.yaml` first |
| `Neon: FATAL: password authentication failed for user (the import role)` | Wrong or old password in `PPI_IMPORT_DB_URL` |
| `could not start psql` | Install psql, or set `PPI_PSQL` |
| `Stopped in Logto after X of N account(s)` | Neon was not changed. Fix the cause and run the same file again |
| `Neon was not changed (...)` | The Logto changes stay. Fix the cause and run the same file again |
| `Stopped writing the display copy after X of N account(s)` | Logto accounts and Neon are done. Fix the cause and run the same file again |

## Tests

Made-up data only: `node --test apps/sso/tools/import/test/` (fake Logto and
fake `ppi` tables), and the end-to-end tests 80 to 84 in
[`tests/test_sso.py`](../../tests/test_sso.py) (real Logto, PostgreSQL and
psql in containers).
