# Member data model (all member apps)

The one shape every PPI app uses for member data. Rules: guardrail
`03-ppi-membership.md` (MEM-01 to MEM-16). Wording shown to members: the
approved privacy notice, now [v1.14](privacy-notice/v1.14.md) (all versions:
[privacy-notice/](privacy-notice/)). Where it is held and
for how long: [data-map.md](data-map.md).

**Status:** partly built. Today no member data exists (fake test accounts
only). Built: the `alumni-network` role, the Account API switch (on, with the
sign-in email), self sign-up with an email code and the B3 text on Logto's
code screen, and the app "PPI Akun" in [`config/logto.yaml`](../config/logto.yaml);
the consent screen B1, Pengaturan, the information bar C and the dashboard
messages E1/E2 at `platform.ppiirlandia.com` ([apps/platform](../../platform));
the Neon tables and their limited role ([`sql/ppi-members.sql`](../sql/ppi-members.sql),
not yet applied) and the KPU import tool ([`tools/import/`](../tools/import/README.md)),
which also writes the member's display copy (section 1b); the daily lifecycle
job, phase 1 ([`tools/lifecycle/`](../tools/lifecycle/README.md), workflow
`sso-lifecycle`, its own role in [`sql/lifecycle-role.sql`](../sql/lifecycle-role.sql)),
in dry run until IT switches it on (section 5); the IT panel at
`it.ppiirlandia.com` ([apps/it](../../it), MEM-15) with its role
[`sql/it-panel.sql`](../sql/it-panel.sql) and change log `ppi.it_changes`; the link shortener's table
`shortlink.links` and its role ([`sql/shortlink.sql`](../sql/shortlink.sql), section 3a,
notice v1.7); the link pages' tables in schema `tree` and their role
([`sql/tree.sql`](../sql/tree.sql), section 3b, notice v1.8); Blast Mail's tables in
schema `blast` and their role ([`sql/blast.sql`](../sql/blast.sql), section 3c,
notice v1.9); Tulis Artikel's tables in schema `artikel` and their role
([`sql/artikel.sql`](../sql/artikel.sql), section 3d, notice v1.10); Jastip Market's tables in
schema `jastip` and their role ([`sql/jastip.sql`](../sql/jastip.sql), section 3e, notice v1.11). Next: the pendataan form
(v1.2 B1, D) on the platform. Later: B2 and the rest of the lifecycle jobs.

## Three places, three owners

| Where | Who may change it | What |
| --- | --- | --- |
| Logto user (`users` table) | IT (the IT panel gives and removes student, alumni and alumni-network; only the IT lead gives `it` and `board`, in the console), import tool, lifecycle job; **the member** changes their own name and switches their sign-in email (with codes) | Name, sign-in email, roles |
| Logto `customData` of the user | **The member** (Account API), import tool and lifecycle job (display copy only) | Their consents, phone, county, the alternative email they gave, their **display copy** of the study details and their **requests** (section 1b). Nothing is decided from it |
| Neon, schema `ppi` (next to `ppi.purge_expired()`) | **IT only** (IT panel, or SQL in the admin session), import tool, lifecycle job | The **official** record: eligibility, membership type, study details, campus and alternative emails, how the account came in and whether IT verified it, lifecycle dates, corrections waiting for IT |

Why the official data is not in `customData`: Logto's Account API saves
`customData` whole (`PATCH /api/my-account` replaces it). A member could
overwrite any key in it, so a guard would have to catch every write path in
every future Logto version, and it fails silently if it misses one. A
separate table cannot be reached from the Account API at all. So `customData`
holds only the member's own copy for display; the lifecycle job decides what
reaches Neon (section 1b).

**Never stored anywhere** (MEM-05, notice §3): citizenship versus Indonesian
descent, any "keturunan" field, religion, ethnicity, health, political views,
biometrics, ID documents, the KPU verification file (MEM-13). IT records only
`eligible = true`.

## 1. Logto user

| Field | Example (made up) | Notes |
| --- | --- | --- |
| `name` | `Fake Member` | Full name, core data (legitimate interest). The member changes it straight away (Account API, `name: Edit`, MEM-02); the import tool sets it from verification data |
| `primaryEmail` | `fake.member@example.com` | **The sign-in email**: the campus, the alternative or, for alumni without a campus email, a personal email (section 1a). Only an address someone proved with a code can be here |
| Roles | `student` | Which apps someone can open, nothing more. **No role = not verified yet** (MEM-14) |

Roles (in [`logto.yaml`](../config/logto.yaml)):

| Role | Who | Apps |
| --- | --- | --- |
| `student` | Members studying now | As ticked in `logto.yaml` |
| `alumni` | Members after graduation, up to 5 years (AD Pasal 18). Given by IT at verification, or by the lifecycle job once the graduation month is over (MEM-16) | Limited |
| `alumni-network` | Former members who chose Jaringan Alumni (MEM-08) | Only the apps IT named for it: the QR app and the link shortener |
| `board` | PPI Irlandia board | As ticked |

Membership type (Anggota Biasa / Luar Biasa) is a data field in Neon, not a
role.

New accounts never get a role by themselves: no role is a default role, and
`sync.mjs` stops if one is while sign-up is open (MEM-14).

## 1a. Emails, how an account came in, and verification

Logto keeps **one** email per account (`primaryEmail`, the sign-in email). The
campus and the alternative email are both kept in Neon (`ppi.member_emails`,
section 3); `primaryEmail` is always one of the addresses there. Alumni who
signed up with a personal email (notice v1.12) have no campus email: that
address is kept as `personal`, never as campus email (MEM-02).

| What | Where it is held | Who sets it |
| --- | --- | --- |
| Campus email | `ppi.member_emails`, `kind = campus` | Import tool (from verification data), or the lifecycle job from the self sign-up email when its domain is on the university list. IT corrects it |
| Personal email (alumni without a campus email) | `ppi.member_emails`, `kind = personal` | The lifecycle job, from the self sign-up email when its domain is not on the university list. After a switch of the sign-in email it follows `primaryEmail`; the old one becomes the alternative email |
| Alternative email (optional, e.g. Gmail) | `customData.alternativeEmail` (what the member gave), then `ppi.member_emails`, `kind = alternative` | The member (B1, Pengaturan); the lifecycle job copies it |
| Which one signs in | Logto `primaryEmail` (source of truth, never copied as such) | Sign-up or import; then **the member** (switcher D, Account API) |
| Source | `ppi.members.source`: `imported` / `self_signup` | Import tool / lifecycle job; `self_signup` when the IT panel adds the row |
| Verification status | `ppi.members.verified_at` (null = waiting) and the role in Logto | Import: verified at once. Self sign-up: when IT approves it in the IT panel (role, `verified_at` and `eligible` in one step, also before the job has seen the account); for a role given in the console instead, the job records the time |
| Study details | Official: `ppi.members`. Display: `customData.display` (section 1b) | Import tool; the member (straight away, except the three changes that wait for IT); the lifecycle job applies them |
| Changes waiting for IT | `customData.requests`, then `ppi.member_corrections` | The member asks, the lifecycle job queues, IT decides |

**Emails are unique across accounts.** `ppi.member_emails` has the lowercased
address as its primary key, so one address belongs to one account, whether as
campus, personal or alternative email. Logto only checks other accounts' sign-in emails,
so the lifecycle job checks the rest: an address already on another account is
**not** recorded and is listed for IT (counts only in the job's log).

**Verified emails.** An address counts as verified when it came from
verification data (import), or when Logto had it as a sign-in email (sign-up,
and the switcher, need a code sent to that address). The alternative email the
member gives in B1 is checked with a code by the page, but anyone can write
`customData`, so it only shows "✓ terverifikasi" in the member's own page;
it **unlocks nothing**: switching sign-in to it needs a code again (Logto).
No email is ever sent to an alternative email until Logto has checked it.

**Self sign-up** (MEM-14): open to any email, with a code; no domain lock.
Active students use their university email, alumni up to 5 years after
graduation a personal email (notice v1.12). The form starts with "Status
Anda" (Mahasiswa aktif / Alumni). The choice itself is not stored: it only
decides which months the form accepts, and the graduation month says the rest.
The account has no role, so the dashboard shows message E1 and no app opens.
IT verifies it **face to face or by video call**: the member shows a student
card or LoA, alumni an ijazah or transcript, and IT gives a role: that is the
verification. No app ever
offers an upload, photo capture or any other way to send proof; email (and
WhatsApp, if the member gave a phone number) only arrange the meeting
(notice v1.2 section 4). A student with an email outside
the domains in [institutions.json](institutions.json) can sign up too and is
flagged for a closer look (the list never verifies anyone). Alumni whose
graduation month is over are not flagged for it. Signing up never creates or changes
membership (AD Pasal 18(3)). Unverified self sign-ups are deleted 3 months
after sign-up (notice section 6).

**Imported accounts** (MEM-13): the KPU import tool (IT lead's own computer,
[`tools/import/`](../tools/import/README.md)) creates or updates the account
with the 5 fields only, marks it verified, and gives `student`, or `alumni`
when the expected graduation has passed. It finds an existing account by its
sign-in email or its recorded campus email, so a self sign-up becomes verified
instead of getting a second account. Rows that graduated more than 5 years ago
(membership ended, MEM-08) are skipped. Last, it writes the member's display
copy (section 1b), which pre-fills their pendataan form.

**The switcher** (notice part D): the member picks which verified email
signs in. The page uses Logto's Account API: a code to the current sign-in
email (identity check), then a code to the new one. Switching to the
alternative email is only offered after the campus email is verified (the
page checks the role; Logto cannot enforce this, and an unverified account
has no app anyway). For alumni without a campus email it is offered after IT
verified the account (MEM-02): the switcher then shows "Email" and "Email
alternatif", and after a switch the two change places.

## 1b. Study details: display copy, direct changes, requests

Neon (`ppi.members`) is the official record of the study details. The member
sees and edits **their own copy for display** in `customData.display`
(section 2). Nothing is ever decided from that copy (MEM-02).

| Change in B1 or Pengaturan | What the page saves | What the lifecycle job does |
| --- | --- | --- |
| University; Program studi (notice v1.14); an earlier or the same expected graduation | Straight into `display` | Applies it to `ppi.members`, without IT |
| A **later** expected graduation | `requests.expectedGraduation`; `display` keeps the old value | Queues it in `ppi.member_corrections`; IT decides |
| A **different study level** | `requests.studyLevel`; `display` keeps the old value | Queues it; IT decides |
| A **different programme length** (notice v1.5) | `requests.programmeLength`; `display` keeps the old value | Queues it; IT decides |
| Campus email | Not editable (it is how the account was verified); by email to IT | IT corrects it |

These wait because they decide membership type (AD Pasal 18, MEM-02,
notice v1.2 section 4; programme length since v1.5). A first value (nothing
in Neon yet, for example a self sign-up's first B1, or the programme length
of a member who answers it for the first time after v1.5) is not a change: the job records it, and the account
stays unverified until IT verifies it face to face.

**Program studi** (notice v1.14) is free text, 2 to 100 characters. It decides
nothing (no membership type, no role), so it never waits for IT. One rule,
`normalizeProgrammeName`, in three files that a test keeps the same: the page
([`notice.js`](../../platform/web/notice.js)), the IT panel
([`signup-data.js`](../../it/server/signup-data.js)) and the lifecycle job
([`lib.mjs`](../tools/lifecycle/lib.mjs)); the database checks it once more. It
trims, merges double spaces and refuses control characters, links and email
addresses. The job drops a value that breaks the rule and the page asks again.
Every page that shows it writes it as text, never as HTML (SEC-03). It is not
in Artikel, Blast Mail or Discord alerts (section 4).

**Who writes `display`:** the import tool (from verification data), the page
(the member's direct changes; also the campus email at the first save of a
self sign-up, which is its sign-in email then), and the lifecycle job (after it
applied a change or IT decided a request, it writes Neon's values back).
The page writes `display.campusEmail` only for a university email.

**The job checks again (SEC-03).** Anyone can write their own `customData`,
so the job never trusts the page's split: it compares `display` and
`requests` with Neon itself. A later graduation, a different study level or
a different programme length in `display` is treated as a request (queued, and `display` gets Neon's value
back). Values that fail the checks in section 2 are ignored and listed for IT
as counts only.

When IT decides a request, the job removes it from `requests` and writes
Neon's values into `display`. A refused request is not asked again
automatically; the member can ask again.

**Graduation reminder** (notice part D): Pengaturan shows "Email kampus Anda
akan dinonaktifkan..." from 6 months before `display.expectedGraduation`, while
the campus email is the sign-in email. Without a date it shows whenever the
campus email signs in. Never for alumni who sign in with a personal email.

## 2. `customData`: member-owned only

```json
{
  "schema": 1,
  "noticeRead": { "version": "1.0", "at": "2027-01-10T09:00:00Z" },
  "consents": {
    "phone":         { "given": true,  "version": "1.0", "at": "2027-01-10T09:00:00Z" },
    "county":        { "given": true,  "version": "1.0", "at": "2027-01-10T09:00:00Z" },
    "alumniNetwork": { "given": false, "version": "1.0", "at": "2031-07-01T12:00:00Z" }
  },
  "phone": "+353870000000",
  "county": "Dublin",
  "alternativeEmail": { "address": "fake.member@example.com", "at": "2027-01-10T09:00:00Z" },
  "display": {
    "campusEmail": "fake.member@tcd.ie",
    "university": "Fake University Dublin",
    "studyLevel": "master",
    "programmeName": "Computer Science",
    "expectedGraduation": "2027-09",
    "programmeLength": "1_year_or_more",
    "at": "2027-01-10T09:00:00Z"
  },
  "requests": {
    "expectedGraduation": { "value": "2028-06", "at": "2027-03-01T10:00:00Z" }
  }
}
```

| Key | Type | Rule |
| --- | --- | --- |
| `schema` | `1` | Shape version of this object |
| `noticeRead` | `{version, at}` | "Saya telah membaca Pemberitahuan Privasi (versi X)". An **acknowledgement, not consent** (MEM-02). A higher notice version shows the screen again, asking only about what is new (MEM-01) |
| `consents.<choice>` | `{given, version, at}` | One per optional item: `phone`, `county`, `alumniNetwork`. `at` is UTC ISO 8601 from the member's **device** (see "Official consent time" below), `version` the notice version shown. A withdrawal is saved as `given: false` with its own time. Changing a value keeps the record it was given under; giving again after a withdrawal is a new record. Boxes start unticked |
| `phone` | E.164 text, like `+353870000000` | Only while `consents.phone.given` is true |
| `county` | One of the 26 counties: Carlow, Cavan, Clare, Cork, Donegal, Dublin, Galway, Kerry, Kildare, Kilkenny, Laois, Leitrim, Limerick, Longford, Louth, Mayo, Meath, Monaghan, Offaly, Roscommon, Sligo, Tipperary, Waterford, Westmeath, Wexford, Wicklow | Only while `consents.county.given` is true |
| `alternativeEmail` | `{address, at}`, address lowercased, at most 254 characters | Optional (legitimate interest, notice section 2). Saved by the page after the member typed the code sent to it. Not proof (section 1a). Removing it deletes it in the same save |
| `display` | `{campusEmail, university, studyLevel, programmeName, expectedGraduation, programmeLength, at}`; `university` an official name from [institutions.json](institutions.json) or absent (the pages show a value not on the list as empty; nothing else is trusted from this copy, SEC-03), `studyLevel` one of `foundation`, `bachelor`, `master`, `phd`, `other`, `programmeName` free text as in section 1b (notice v1.14), `expectedGraduation` `YYYY-MM`, `programmeLength` `under_1_year` ("Kurang dari 1 tahun akademik") or `1_year_or_more` ("1 tahun akademik atau lebih"), notice v1.5 | The member's **copy for display** of the study details (section 1b). Written by the import tool, the page and the lifecycle job. No `campusEmail` for a member without a campus email (notice v1.12). Never phone or county. Neon is the official record |
| `requests.<field>` | `{value, at}`; field `expectedGraduation` (`YYYY-MM`, later than `display`), `studyLevel` or `programmeLength` | Changes that wait for IT (section 1b). The job queues them and removes them once IT decided. The member can take one back before then |

Rules for every app:

- **Withdrawing deletes the value in the same save** (MEM-10): `given: false`
  and no `phone` / `county` key. The lifecycle job also removes a value whose
  consent is missing or false.
- **The Account API replaces the whole object.** An app reads it, changes its
  keys, and sends all of it back.
- **Treat it as what the member says**, never as proof. No access decision and
  no official field ever comes from `customData` without the lifecycle job's
  checks (section 1b). Apps ignore keys not listed above; the lifecycle job
  removes them.
- **Changeable as easily as given** (MEM-02): the same settings screen that
  saves a consent withdraws it.

### Official consent time

Device clocks can be wrong, and anyone can send their own `customData` with
any `at`. So `at` in `customData` is only the time the member's device
reported. **The official time of a consent, withdrawal or notice
acknowledgement is Logto's own server time**, taken like this:

- Logto sets the user's `updatedAt` (`users.updated_at`, server clock) on
  every save, also an Account API save. It has no history: a later change,
  also a sign-in, moves it again.
- The lifecycle job ([`tools/lifecycle/`](../tools/lifecycle/README.md))
  reads each user through the Management API.
  When a `noticeRead` or `consents.<choice>` record is **new or changed**
  since its last run, it copies that user's `updatedAt` from the same answer
  into `ppi.member_consents.recorded_at` (section 3), once, and never changes
  it afterwards.
- `recorded_at` is therefore never earlier than the real save, and at most
  one job interval (a day) later. For proof of consent (GDPR Art. 7(1)) we
  never claim a consent earlier than it was given.
- `recorded_at` counts; `device_at` (the `at` above) is kept next to it for
  reference only.

Until the job runs in apply mode, Logto's `updatedAt` is the best server time
available, and only fake or IT test accounts exist.

### The Account API switch

`accountCenter` in [`logto.yaml`](../config/logto.yaml) allows members to
change **only** `customData`, **their own sign-in email** (`email: Edit`,
for the switcher D) and **their own name** (`name: Edit`, MEM-02). Every
other field (avatar, phone of the Logto account, password, username, social,
MFA, passkeys, sessions...) is `Off`, and `sync.mjs` refuses any other value.
It is `enabled: true` since the consent screen shipped.

Changing the sign-in email always takes two codes: one to the current sign-in
email (Logto's identity check, `logto-verification-id`), one to the new
address. Logto refuses an address that is another account's sign-in email,
and refuses to remove the email (it is the only way to sign in).

Using it needs a **first-party** app that asks for the `custom_data` scope
(and `email` for the switcher). Only **PPI Akun** (the account pages at
`platform.ppiirlandia.com/akun/`) asks for them. The dashboard app "PPI
Platform" never does (it gets roles only, MEM-06). The pages check every value again before showing or saving it, and
so must every app that reads `customData` (`GUARDRAIL-EXCEPTIONS.md`, SEC-03).

## 3. Neon, schema `ppi`: IT-held data

Built in [`sql/ppi-members.sql`](../sql/ppi-members.sql), like
[`sql/purge-role.sql`](../sql/purge-role.sql): tables plus one limited role,
applied by the IT lead in the admin session ([setup.md](setup.md) step 8a;
agents have no database access). No other Neon project, $0.

- Every row belongs to a Logto user: `ppi.members.user_id` is a foreign key
  to Logto's `users` table **with `on delete cascade`**, and the other tables
  hang off `ppi.members` the same way. Deleting an account (console,
  Management API, lifecycle job) deletes its `ppi` rows in the same step.
  A Logto update that renamed or rebuilt `users` would stop at that key;
  [updates.md](updates.md) checks this before an upgrade.
- Fixed values are database checks: `study_level`, `status`, `source`,
  `kind`, `choice`; dates of a month are stored as its first day;
  emails must be lower case.
- Two functions for the import tool, run with the caller's rights:
  `ppi.import_lookup()` (which of these emails and accounts are known) and
  `ppi.import_verified()` (adds or updates the rows, one transaction, stops on
  an email that belongs to another account).

**`ppi.members`**, one row per Logto user, deleted with the account:

| Column | Type | Set by |
| --- | --- | --- |
| `user_id` | text, primary key (Logto user ID) | IT import / lifecycle job / IT panel (approving a sign-up the job has not seen yet) |
| `source` | `imported` / `self_signup` | Import tool / lifecycle job (first time it sees the account); default `self_signup`, for the IT panel, which has no right to set it |
| `verified_at` | timestamp, null while waiting for IT | Import tool (at once) / IT panel (at the approval) / lifecycle job (when IT gave a role in the console) |
| `eligible` | boolean, not null | IT only (MEM-05) |
| `membership_type` | `biasa` / `luar_biasa`, null when ended | IT (AD Pasal 18) |
| `university` | text, up to 200 characters: an official name from [institutions.json](institutions.json), so statistics group correctly; null when not known | Import tool (a KPU name not on the list is left empty, an existing value kept), IT; the member's change (job applies it, only a name on the list) |
| `study_level` | `foundation` / `bachelor` / `master` / `phd` / `other` | Import tool, IT; a different level waits for IT |
| `programme_name` | text, 2 to 100 characters, null until the member gives it (notice v1.14) | The member (job applies it, or the IT panel when it approves a sign-up the job has not seen). Not the import tool: the member is asked at the first sign-in |
| `expected_graduation` | date (month) | Import tool, IT; an earlier or same date from the member (job applies it), a later one waits for IT |
| `programme_length` | `under_1_year` / `1_year_or_more` (notice v1.5: a category, never months) | The member's first answer in B1 (job applies it), IT; a different one waits for IT |
| `status` | `active` / `ended` / `alumni_network` / `deleting` | Lifecycle job |
| `ireland_confirmed_at` | timestamp | Yearly "still in Ireland?" (MEM-07) |
| `status_override` | boolean | IT manual override (MEM-07): the job leaves this row alone |
| `ended_at`, `alumni_asked_at`, `inactive_warned_at`, `delete_after` | timestamps | Lifecycle job |

**`ppi.member_emails`**, one row per address, deleted with the account
(section 1a):

| Column | Type | Set by |
| --- | --- | --- |
| `email` | text, primary key, lowercased: **unique across all accounts** | Import tool / lifecycle job |
| `user_id` | text, the Logto user ID | Import tool / lifecycle job |
| `kind` | `campus` / `alternative` / `personal` (alumni without a campus email, notice v1.12); at most one of each per account | Import tool / lifecycle job; IT corrects |
| `source` | `imported` / `self_signup` / `member` | Import tool / lifecycle job |
| `verified_at` | timestamp, null until imported or seen as Logto's sign-in email | Import tool / lifecycle job |

Which address signs in is not stored here: it is Logto's `primaryEmail`.

**`ppi.member_corrections`**: changes that wait for IT (section 1b): from
the pages, a later expected graduation, a different study level or a
different programme length (queued by the lifecycle job); from IT, a campus
email the member asked for by email. Other study changes do not wait: the job applies them to
`ppi.members`. Columns: `user_id`, `field` (`university`, `study_level`,
`expected_graduation`, `programme_length`, `campus_email`), `proposed`,
`requested_at`, `decided_at`, `accepted`. Deleted 30 days after IT decides,
and with the account.

**`ppi.member_stats`**: anonymous records (MEM-11): `university`,
`study_level`, `year` (the graduation year; empty when the member never
gave one), `county` (only if the member had consented). No ID,
name, email, phone or exact date. Kept permanently. Only counts leave the
database, with groups under 5 merged into "Lainnya" (MEM-12). Never Program
studi: a rare programme could show who it was. In statistics about current
members, groups under 5 are merged per Program studi too.

**`ppi.member_consents`**: the official record of each consent, withdrawal
and notice acknowledgement (see "Official consent time"). Columns:
`user_id`, `choice` (`notice`, `phone`, `county`, `alumniNetwork`), `given`,
`version`, `device_at` (from `customData`), `recorded_at` (Logto's
`updatedAt`, official), `seen_at` (when the job saw it). Only added to, never
changed. Kept with the account (Art. 7(1)); deleted with it.

**Three limited roles**, each with its own password and secret:

- **`ppi_member_data`** ([`sql/ppi-members.sql`](../sql/ppi-members.sql)), for
  the import tool: read and add to these five tables; change `members`,
  `member_emails` and `member_corrections`; delete only emails and
  corrections; run the two import functions. At most 3 connections.
- **`ppi_lifecycle`** ([`sql/lifecycle-role.sql`](../sql/lifecycle-role.sql)),
  for the lifecycle job only: read, add and change `members` (never delete:
  a row goes with its account); read, add, change and delete `member_emails`
  and `member_corrections`; read and add `member_consents` (never change);
  **add only** to `member_stats` (it cannot read the statistics). Cannot run
  any `ppi` function (clean-up or import). At most 2 connections. On
  `ppi.it_changes`: deletes old rows and adds its own rows for student to
  alumni (MEM-16). It reads only `id`, `at`, `user_id`, `field`, `old_value`
  and `new_value` there and has no right on `actor_id`: it cannot see which
  IT member made a change, and its rows always say `sistem`.
- **`ppi_it_panel`** ([`sql/it-panel.sql`](../sql/it-panel.sql)), for the
  IT panel only (MEM-15): reads `members`, `member_emails`,
  `member_corrections`, the consents (not their version); changes only
  `members.verified_at`, `eligible`, `membership_type`, `status_override`,
  `university`, `study_level`, `programme_name`, `expected_graduation`,
  `programme_length`, `updated_at`, and `member_corrections.decided_at`, `accepted`; adds a
  `members` row with only `user_id` (every other column gets its default, so
  never as `imported`) for a sign-up it approves before the job recorded it;
  adds rows
  to `it_changes` (never changes or deletes them, cannot set their time);
  adds only `user_id` to `signup_alerts` (cannot read, change or delete
  them, cannot set their time); reads `approval_emails`, adds only `user_id`
  there and changes only `status` and `at`. Never deletes, never changes `members.status` (the lifecycle job's). At
  most 3 connections.

All three: no right on Logto's own tables, no `truncate`, no other role,
60-second statements. Each file checks this at the end and stops if anything
is wider. The platform never connects to Neon and has no role here.

**`ppi.it_changes`**, the IT change log ([`sql/it-panel.sql`](../sql/it-panel.sql),
notice v1.4): one row per change IT makes, in the panel or by SQL
([corrections.md](corrections.md)): who (`actor_id`, the IT member's Logto
ID), for whom (`user_id`), what (`action`, `field`, `old_value`,
`new_value`), when (`at`, set by the database). Kept 1 year, then the
lifecycle job deletes it. When the member's account is deleted the row stays
but the member is taken out: `user_id`, `old_value` and `new_value` become
empty; who, action, field and when stay. Since notice v1.12 the lifecycle
job adds a row too when it changes a student to alumni: who = `sistem` (the
column's default; the table allows it only for this one change).

**`ppi.signup_alerts`**, the sign-up alert list
([`sql/it-panel.sql`](../sql/it-panel.sql),
[signup-alert.md](../../it/docs/signup-alert.md)): the account ID
(`user_id`) and when its one Discord alert went out (`at`, set by the
database). The IT panel adds a row the first time a new account without a
role saves "Simpan dan aktifkan akun", and posts in Discord only when the
row is new, so a later save never alerts again. Deleted with the account
(database key). The Discord post itself carries no personal data.

**`ppi.approval_emails`**, the email after the first approval
([`sql/it-panel.sql`](../sql/it-panel.sql),
[approval-email.md](../../it/docs/approval-email.md)): the account ID
(`user_id`), the state of its one email (`status`: `pending`, `sending`,
`sent`, `failed` or `uncertain`) and when that last changed (`at`). No name
and no email address. The IT panel adds the row together with the first
approval and sends only after it changed the status itself, so nobody gets
the email twice by accident. Members approved before this table, and
imported members, have no row. Deleted with the account (database key).

**Programme length migration (notice v1.5).** `programme_start` and
`programme_months` were never filled; `programme_length` replaces them. Two
steps in the admin session, as `logto`:

1. **Before the merge:**
   [`sql/programme-length-step1.sql`](../sql/programme-length-step1.sql).
   Adds `programme_length`, lets both field names into the corrections and
   the change log, and lets the IT panel change it. Both the old and the new
   code work after it. It stops and changes nothing if an old column or a
   `programme_months` correction or log row holds a value.
2. **After the deploy:** run `ppi-members.sql`, then `it-panel.sql`, then
   `lifecycle-role.sql` from `main`. They drop the two old columns and allow
   only `programme_length`, with the same stops. Running step 1 again then
   says "Nothing to do".

Phone and county stay member-editable in `customData`; they are not copied to
`ppi.members`.

## 3a. Neon, schema `shortlink`: short links (notice v1.7)

**`shortlink.links`**, the link shortener at `s.ppiirlandia.com`
([`sql/shortlink.sql`](../sql/shortlink.sql), [apps/shortlink](../../shortlink)).
A new data item since notice v1.7 (section 3: legitimate interest; section 5:
short links are public; section 6: retention):

| Column | Example (made up) | Notes |
| --- | --- | --- |
| `code` | `fake-acara` | The short code, never used again for another target |
| `target` | `https://example.org/acara` | The link it opens (http/https, at most 500 characters) |
| `creator_id` | `fake-user-id` | The Logto account that made it; foreign key to `users` |
| `created_at` | set by the database | When it was made (the daily limit counts these) |
| `clicks` | `0` | How often it was opened: a number only. No IP address or visitor data is recorded |
| `disabled_at`, `disabled_reason` | set by the IT panel | A misused link IT disabled; every disable and re-enable is logged in `ppi.it_changes` (`disable_link`, `enable_link`, with `link_code` and no member) |

Kept (notice v1.7 section 6): **until the member deletes the link**. Deleting
empties every column but `code`, so the code is never reused for another
target. When the member's account is deleted, `creator_id` is emptied at once
(`on delete set null`) and the link keeps working. Who may do what: the
shortener's role `ppi_shortlink` reads links, adds links (code, target,
creator only), counts clicks and deletes a member's own links through
`shortlink.delete_link()`; the IT panel's `ppi_it_panel` reads them and
changes only the two disable columns; the backup reads them. A deleted link
never comes back, a target never changes, and the click count only goes up
(trigger `shortlink.links_guard`).

## 3b. Neon, schema `tree`: link pages (notice v1.8)

The link pages at `tree.ppiirlandia.com` ([`sql/tree.sql`](../sql/tree.sql),
[apps/tree](../../tree)). New data items since notice v1.8 (section 3: a
member's personal page needs their consent, an organisation page's assignee
is legitimate interest; section 5: pages are public, organisation pages
belong to PPI; section 6: retention). Three tables:

**`tree.names`**: every taken name, so no two pages ever share one.

| Column | Example (made up) | Notes |
| --- | --- | --- |
| `name` | `fake-budi` | 3 to 30 characters: a-z, 0-9 and "-", not at the start or end |
| `kind` | `handle` | `handle` (the live name of a personal page), `old` (a previous handle, blocked for 90 days), `reserved` (an organisation name IT reserved) or `system` (a fixed path of the app, such as `api` or `callback`) |
| `owner_id` | `fake-user-id` | `handle` and `old`: the member's Logto account; foreign key to `users`, `on delete cascade` |
| `assignee_id` | `fake-user-id` | `reserved`: the member who manages the organisation page; foreign key to `users`, `on delete set null` |
| `blocked_until` | set by the database | `old`: 90 days after the handle change |
| `created_at` | set by the database | When the name was taken |

**`tree.pages`**: one page per handle or reserved name.

| Column | Example (made up) | Notes |
| --- | --- | --- |
| `name` | `fake-budi` | The page's name in `tree.names` |
| `kind` | `personal` | `personal` (one per member, needs consent) or `org` (owned by PPI Irlandia: no owner, no consent) |
| `owner_id` | `fake-user-id` | `personal` only; foreign key to `users`, `on delete cascade` |
| `display_name`, `bio` | `Budi Contoh`, `Mahasiswa fiktif` | 1 to 50 and at most 160 characters; public |
| `logo` | `teal` | One of the 10 brand colours (`assets/brand`) |
| `consent_version`, `consent_at` | `1.8`, set by the database | `personal` only: the notice version and time of the member's consent |
| `handle_changed_at` | set by the database | The last handle change (one change per 30 days) |
| `created_at`, `updated_at` | set by the database | |
| `hidden_at`, `hidden_reason` | set by the IT panel | A misused page IT hid; every hide and unhide is logged in `ppi.it_changes` |

**`tree.links`**: at most 20 per page (positions 1 to 20): `title` (1 to 80
characters), `url` (http/https, at most 500 characters) and `clicks` (a
number only: no IP address or visitor data is recorded).

Kept (notice v1.8 section 6):

- **Personal page:** until the member deletes it, which also withdraws their
  consent. When the member's account is deleted, the page, its links and
  their handles go at once (`on delete cascade`).
- **Old handles:** blocked for 90 days after a change, so nobody else takes
  them (the owner may take one back), then deleted by the daily clean-up
  (`purge_expired()` in [`sql/purge-role.sql`](../sql/purge-role.sql)); the
  app treats them as free as soon as the 90 days end.
- **Organisation page:** stays when its assignee's account is deleted; only
  `assignee_id` is emptied (`on delete set null`) and IT assigns the name
  again.

Who may do what:

- **The app's role `ppi_tree`:** reads the three tables. It changes them only
  through four functions that check the account ID they are given and the
  rules (owner or assignee, consent on a new personal page, 30 and 90 days,
  20 links): `tree.save_page()`, `tree.change_handle()`, `tree.delete_page()`
  (the member's own personal page with its handles, or the content of an
  assigned organisation page; the name stays reserved) and
  `tree.count_click()`. So even a bug in the app cannot edit another member's
  page. It cannot hide pages, reserve or assign names, or reach Logto's
  tables or `ppi`.
- **The IT panel's `ppi_it_panel`:** reads the three tables; changes only
  `hidden_at` and `hidden_reason` of a page; adds a reserved name (name and
  assignee only); changes only `assignee_id`; deletes a reserved name only
  when it has no page (trigger `tree.names_guard`). It never runs a tree
  function, so it cannot edit, add or delete a page or link. Every action is
  logged in `ppi.it_changes` (`hide_page`, `unhide_page`, `reserve_name`,
  `assign_name`, `unreserve_name`, with `tree_name`).
- **The backup** reads them; **the daily clean-up** deletes only old handles
  whose 90 days are over.

## 3c. Neon, schema `blast`: Blast Mail (notice v1.9 and v1.13)

Announcement emails from board and IT at `blast.ppiirlandia.com`
([`sql/blast.sql`](../sql/blast.sql), [apps/blast](../../blast), its own
[data map](../../blast/docs/data-map.md) has every column). New data items
since notice v1.9 (section 3: recipients' addresses and the sender's name and
account ID, legitimate interest; section 5: Brevo sends the emails; section 6:
retention), and since v1.13 the recipients' names and the log of who opened
the member list. The recipients are a list the sender pastes, reads from a CSV
file or picks from the active members; it is a copy, not a link to a member.

**The member list ("Pilih dari Anggota Aktif", notice v1.13)** is the only
member data the app gets: `blast.active_members` returns the name, the sign-in
email and `student` or `alumni` (from the role; empty for someone with only
another role) of members who are verified by IT, have the status `active`, a
role and a sign-in email, and are not suspended. The app then leaves out the
people on the stop list. No `customData`, university, phone or county. Five
tables:

- **`blast.blasts`**: one row per email: subject, template, the checked
  content, the sender's account ID and name at the time of sending, status,
  times and totals (numbers only).
- **`blast.recipients`**: one row per address and blast: the address (lower
  case), the name for "Halo {nama}" if the sender gave one (at most 128
  characters, nowhere else), its keyed fingerprint (`fp`, HMAC-SHA256 with
  `stopKey` from the secret `ppi-ie-blast-config`), status and an error code
  (never the mail server's text).
- **`blast.member_list_opens`**: one row each time the member list is opened:
  the account ID and the time, never whom it showed.
- **`blast.daily_usage`**: emails taken per Dublin calendar day (at most
  200). No personal data.
- **`blast.stop_list`**: the keyed fingerprints of people who replied
  BERHENTI, never the address; kept so they are never emailed again.

Kept (notice v1.9 section 6, deleted by `purge_expired()` in
[`sql/purge-role.sql`](../sql/purge-role.sql)):

- **Names and addresses of a sent email:** 30 days after its last sending;
  the email keeps its totals.
- **Unsent drafts with their names and addresses:** 30 days after the last change.
- **Sent emails (subject, content, sender, totals):** 1 year.
- **The log of the member list:** 1 year.
- **Daily counts:** 30 days. **Stop list:** kept.

Who may do what:

- **The app's role `ppi_blast`:** reads `blast.blasts` and
  `blast.recipients`; changes them only through the `blast.*` functions,
  which check the account ID and the rules (one email per person, never twice
  per blast, the daily limit, the stop list). It can only add, remove, check
  and count stop-list fingerprints and ask which of its own fingerprints are
  listed (`blast.stops_among`), never read the list. It gets the sender's own
  name and sign-in email from `blast.whoami` (for the test email) and the
  member list from `blast.active_members`, which checks in the database that
  the account may use Blast Mail now and writes the log row in the same step.
  No right to read the log, Logto's tables or `ppi`.
- **The IT panel** has no access. **The backup** reads them; **the daily
  clean-up** deletes as above and cannot read them.

## 3d. Neon, schema `artikel`: Tulis Artikel (notice v1.10)

Members' articles at `artikel.ppiirlandia.com`, reviewed by the board before
they go live ([`sql/artikel.sql`](../sql/artikel.sql), [apps/artikel](../../artikel), its own
[data map](../../artikel/docs/data-map.md) has every column). New data items
since notice v1.10 (section 3: the articles, their versions and the writer's
account ID, and the review log, legitimate interest; the name shown on a live
article, consent; section 5: the board sees the real writer of an anonymous
article, photos lose their file name and location and camera data; section 6:
retention). Writing needs `app:artikel` (every role); the review needs
`artikel:review` of the API resource `https://artikel.ppiirlandia.com/api`
(role `board` only, [settings-as-code.md](settings-as-code.md)). Five tables
and a view:

- **`artikel.articles`**: one row per article: the working copy the writer
  edits (title, summary, category, language, content, cover), its state
  (`draft`, `submitted`, `revision`, `rejected`, `approved`; live is
  `live_version_id`), times, the writer's account ID (`author_id`) and a
  random `public_id` for the website. The name choice (`byline_mode`:
  `name`, `full` or `anon`) with the name, university and level the database
  copies from Logto and `ppi.members` at submission, never typed; `anon`
  keeps none of them, and the consent time is kept for `name` and `full`.
- **`artikel.versions`**: a fixed copy of every submission (with the time of
  the writer's three ticks) and of every typo fix by the board (kind
  `typo_fix`, linked to the copy it changed). The writer sees each fix.
- **`artikel.images`**: one row per photo in the bucket
  `ppi-ie-artikel-images`: a random ID (32 hex digits, also the file's name
  in the bucket, never the original file name), type, size, width, height.
  Captions and alt text are part of the content.
- **`artikel.decisions`**: the review log: what was decided (also sent,
  withdrawn, published, taken down), the reason where one is needed, who
  decided (account ID) and when.
- **`artikel.image_trash`**: random IDs of deleted photos until the app has
  deleted them from the bucket.
- **`artikel.feed`** (a view): the published articles for the future website,
  opened to no role yet. Never an account ID or review data; an anonymous
  writer, or one whose account is gone, is only "Anggota PPI Irlandia".

Kept (notice v1.10 section 6, deleted by `artikel.purge_expired()`, which
`purge_expired()` in [`sql/purge-role.sql`](../sql/purge-role.sql) runs):

- **Drafts and "Perlu revisi" not sent again:** 12 months after the last
  change; the app warns the writer 30 days before.
- **Rejected articles:** 90 days after the decision (for a live article only
  the rejected edit goes; the live version stays).
- **Waiting or approved:** until live, withdrawn or deleted. **Live:** until
  the writer or the board takes it down, or the writer deletes it.
- **Old versions:** 90 days after a newer one replaced them; both halves of
  a typo fix stay while the article exists.
- **Photos no copy uses:** 7 days, then the bucket's soft delete keeps the
  file 7 more days.
- **Account deleted** (database triggers, inside Logto's own delete): articles
  that are not live go at once with their photos; a live article keeps only
  its live version and photos, as "Anggota PPI Irlandia".

Who may do what:

- **The app's role `ppi_artikel`:** reads `artikel.articles`,
  `artikel.versions`, `artikel.images` and `artikel.decisions`; changes them
  only through the `artikel.*` functions, which check the account ID and the
  rules (only the writer's own articles; the board's functions never on the
  reviewer's own article; limits on drafts, waiting articles and photos).
  From Logto and `ppi` it reads only the writer's own name, university and
  level (`artikel.whoami`), and for the board the real writer and the
  deciders of one article (`artikel.review_names`). It cannot read
  `artikel.feed` or the photo trash (it empties the trash through two
  functions), other Logto tables or the other `ppi` data, and its
  connections are limited to 3. The app checks `artikel:review` before any
  board function.
- **The IT panel** has no access. **The backup** reads every table; **the
  daily clean-up** deletes as above. The photo files are not in the backup
  ([backup-restore.md](backup-restore.md)).

## 3e. Neon, schema `jastip`: Jastip Market (notice v1.11)

Members' jastip posts at `jastip.ppiirlandia.com` (a member travelling
between Ireland and another country offers to carry items), reviewed once by
the board ([`sql/jastip.sql`](../sql/jastip.sql), [apps/jastip](../../jastip), its own
[data map](../../jastip/docs/data-map.md) has every column). New data items
since notice v1.11 (section 3: the posts, their changes and the poster's
account ID, legitimate interest; the poster's name and contact, consent; the
review and take-down log, reports and the daily contact count, legitimate
interest; section 5: only signed-in members see posts, contacts only on
request, at most 20 a day, no record of who contacted whom, reporters
hidden; section 6: retention). Posting and browsing need `app:jastip` (every
role); the review needs `jastip:review` of the API resource
`https://jastip.ppiirlandia.com/api` (role `board` only,
[settings-as-code.md](settings-as-code.md)). Six tables:

- **`jastip.posts`**: one row per post: the route (two GeoNames cities with
  their country; exactly one end is Ireland), "Terima barang sampai" and
  "Barang diserahkan", fee, maximum and remaining weight, details, its state
  (`draft`, `submitted`, `revision`, `rejected`, `approved`, `closed`,
  `removed`), times, the poster's account ID (`author_id`), the name the
  database copies from Logto at submission (never typed), and the time and
  notice version of the poster's two ticks (customs and airline rules; name
  and contact shown to signed-in members).
- **`jastip.contacts`**: the poster's WhatsApp number and/or email, one row
  per post.
- **`jastip.changes`**: what the poster changed after approval, old and new
  value, for the board; for the contact only that it changed, never the
  number or address.
- **`jastip.decisions`**: the review log: sent, withdrawn, revision,
  rejected, approved, closed, taken down; the reason where one is needed,
  who decided (account ID) and when.
- **`jastip.reports`**: members' reports (reason, note, the reporter's
  account ID, handled time and board member). The reporter is never shown to
  the poster or the board.
- **`jastip.contact_counts`**: how many contacts a member opened on one Irish
  day (a number), never which post.

Kept (notice v1.11 section 6, deleted by `jastip.purge_expired()`, which
`purge_expired()` in [`sql/purge-role.sql`](../sql/purge-role.sql) runs):

- **Closed ("Tutup") or taken down:** the contact is deleted and the name
  hidden at once (a rejected post's contact too).
- **After "Terima barang sampai":** the post leaves the market and moves to
  "Riwayat jastip saya"; unsent drafts and "Perlu revisi" are deleted.
- **30 days after "Barang diserahkan":** the contact and the copy of the name.
- **6 months after "Barang diserahkan":** the details, fee, change log, review
  log and reports. The short history (route, dates, maximum weight, status)
  stays until the member deletes it.
- **Daily contact counts:** after their day.
- **Account deleted** (database key, inside Logto's own delete): every post
  and its rows at once. A suspended account, or one that lost `app:jastip`,
  leaves the market at once (checked on every read).

Who may do what:

- **The app's role `ppi_jastip`:** reads no table directly; reads and changes
  them only through the `jastip.*` functions, which check the account ID and
  the rules (only the poster's own posts; the board's functions never on the
  reviewer's own post; limits on drafts, open posts, contacts and reports).
  A contact comes only from `jastip.reveal` (counted, 20 a day) and the
  poster's own post; the board never sees a contact, only whether there is a
  number or an email. From Logto it reads only the poster's own name
  (`jastip.whoami`, copied at submission) and whether a poster may still use
  the app (role, suspension). Its connections are limited to 3. The app
  checks `jastip:review` before any board function.
- **The IT panel** has no access. **The backup** reads every table; **the
  daily clean-up** deletes as above.

## 4. Which app gets what (MEM-06)

| App | Gets | Never gets |
| --- | --- | --- |
| Platform dashboard, Logto app "PPI Platform" (`platform.ppiirlandia.com/`) | Roles (`app:<id>` permissions; role names for messages E1/E2) | `customData`, emails, phone, county, Neon data |
| Account pages, Logto app "PPI Akun" (`platform.ppiirlandia.com/akun/`) | The member's own `customData` (with the display copy), name, sign-in email and role names (to show "terverifikasi" or "menunggu verifikasi"), through the Account API and the ID token, with the member's own sign-in, in the browser only | Other members' data; Neon (never connects to it); the platform server never sees `customData` |
| IT panel, Logto app "PPI IT" (`it.ppiirlandia.com`, [apps/it](../../it), role `it` with an authenticator app only, MEM-15) | Name, sign-in email, roles and sign-up date (Management API, server only); of `customData` only whether pendataan is finished and the study details of a waiting sign-up; the `ppi` rows through `ppi_it_panel`; the change log | Phone, county, other `customData`; changing `customData`; deleting accounts; giving or removing `it` or `board`; more than 10 changes per action |
| Link shortener, Logto app "PPI Shortlink" (`s.ppiirlandia.com`, [apps/shortlink](../../shortlink), `app:shortlink`, every role) | The member's account ID from their own sign-in; `shortlink.links` through `ppi_shortlink` (section 3a) | Names, emails, `customData`, Neon `ppi` tables; visitor data of a short link (only the click count goes up) |
| IT panel, short links (notice v1.7 section 5) | Every short link that is not deleted, with its creator's name and sign-in email ([apps/it data map](../../it/docs/data-map.md)); disables and re-enables a link with a reason, logged | Changing a target, deleting or adding links |
| Link pages, Logto app "PPI Tree" (`tree.ppiirlandia.com`, [apps/tree](../../tree), `app:tree`, every role) | The member's account ID from their own sign-in; the `tree` tables through `ppi_tree` (section 3b); public pages need no sign-in | Names, emails, `customData`, Neon `ppi` tables; visitor data of a page or link (only the click count goes up) |
| IT panel, link pages (notice v1.8 section 5) | Every page and reserved name, with the owner's or assignee's name and sign-in email for misuse cases; hides and unhides a page with a reason, reserves, assigns and unreserves names, each logged | Editing, adding or deleting a page or link; deleting a name that has a page |
| Blast Mail, Logto app "PPI Blast" (`blast.ppiirlandia.com`, [apps/blast](../../blast), `app:blast`, roles `board` and `it` only) | The sender's account ID from their own sign-in; their own name and sign-in email (`blast.whoami`); the `blast` tables through `ppi_blast` (section 3c); the active members' name, sign-in email and student or alumni through `blast.active_members`, every opening logged (notice v1.13) | Members who are not verified, not active or on the stop list; `customData`; anything else in Neon `ppi` or Logto's tables; the stop list's content; open or click data (Brevo keeps it, the app never fetches it) |
| Tulis Artikel, Logto app "PPI Artikel" (`artikel.ppiirlandia.com`, [apps/artikel](../../artikel), `app:artikel`, every role; `artikel:review`, role `board` only) | The writer's account ID from their own sign-in; their own name, university and level (`artikel.whoami`, for the name choice); the `artikel` tables through `ppi_artikel` (section 3d); for the board, the real writer and the deciders of an article under review (`artikel.review_names`) | Other members' names, emails or `customData`; phone, county; other Neon `ppi` data; the original photo file name or its location and camera data (removed in the browser before upload) |
| Jastip Market, Logto app "PPI Jastip" (`jastip.ppiirlandia.com`, [apps/jastip](../../jastip), `app:jastip`, every role; `jastip:review`, role `board` only) | The member's account ID from their own sign-in; their own name (`jastip.whoami`, copied onto a post at submission); the `jastip` tables through `ppi_jastip` (section 3e); a poster's name and contact only when a member presses the contact button (counted, 20 a day) | Other members' emails or `customData`; phone, county; Neon `ppi` data; for the board, any poster's contact; who contacted whom; a reporter's identity |
| Lifecycle job ([`tools/lifecycle/`](../tools/lifecycle/README.md), GitHub Actions) | Users, roles and `customData` (Management API), the `ppi` tables through `ppi_lifecycle`; gives `alumni` and removes `student` after graduation (MEM-16) | Anything outside its tasks; giving or removing any other role; which IT member made a change; it never reads `ppi.member_stats` |
| KPU import tool (IT lead's computer, MEM-13) | Creates or updates accounts (name, campus email, role), `ppi.members` / `ppi.member_emails` rows, and `customData.display` | Phone, county, any other `customData` key; the file never leaves that computer |
| Any later app | Only what its own row in [data-map.md](data-map.md) lists | The rest |

Phone and county go to an app only when its data-map row needs them, and only
for members who consented.

## 5. Lifecycle jobs (phase 1 built)

```mermaid
flowchart LR
  A[Active member] -->|graduated + 5 years, left Ireland, ART Pasal 6| B[Membership ended]
  B -->|asks once, B2 screen| C{Jaringan Alumni?}
  C -->|yes, consent| D[alumni-network role, no apps]
  C -->|no answer in 3 months, or Hapus akun saya| E[Delete within 3 months]
  A -->|no sign-in 3 years, warned 30 days before| E
  D -->|withdraws or deletes| E
  E --> F[Anonymous row in ppi.member_stats]
```

| Job | Rule |
| --- | --- |
| Membership type | Sets `biasa` (`1_year_or_more`) / `luar_biasa` (`under_1_year`) from programme length, while the graduation has not passed, AD Pasal 18 (MEM-07); without a length or a graduation month it stays unknown |
| Student to alumni (since v1.12) | Once the graduation month is over: role `alumni` instead of `student`, logged as `sistem`. Only verified, active accounts without IT's override and without a later graduation waiting for IT. Never touches `it`, `board` or `alumni-network`, never leaves an account without a role ([details](../tools/lifecycle/README.md#student-to-alumni-mem-16)) (MEM-16) |
| Still in Ireland? | Yearly email; no answer is not proof of leaving, IT decides (MEM-07) |
| End of membership | 5 years after graduation, leaving Ireland, or ART Pasal 6: B2 screen at next sign-in, 3 months to answer (MEM-08) |
| Inactivity | No sign-in for 3 years: email 30 days before deleting; a sign-in resets it (MEM-09) |
| Deletion | Within 3 months; Logto user, `ppi.members` row and corrections together; the creator ID on the member's short links goes at once with the account (database key), the links keep working (notice v1.7 section 6); the member's personal tree page, its links and handles go at once, an organisation page they managed stays without its assignee ID (notice v1.8 section 6); backups age out in 30 days (MEM-10) |
| Optional data | Removes `phone` / `county` without a current consent (MEM-10) |
| Study details | Applies the member's direct changes from `display` to `ppi.members`; queues a later graduation, a different study level or a different programme length (from `requests`, or found in `display`) in `ppi.member_corrections`; writes Neon's values back to `display` (section 1b) |
| New accounts | A Logto user without a `ppi.members` row: adds one, `source = self_signup`, not verified, and its sign-in email: as campus email when it is a university address, otherwise as personal email (MEM-02, MEM-14). When IT already approved the account in the panel, the row (with the study details) is there and the job adds the rest |
| Verification | A waiting self sign-up that IT gave a role: sets `verified_at` |
| Unverified self sign-ups | Still no role 3 months after sign-up: deleted (notice section 6; counts towards the brake) |
| Emails | Records the alternative email and every new sign-in email in `ppi.member_emails`, marks Logto-checked addresses verified, and lists addresses already used by another account for IT |
| Statistics | One anonymous `ppi.member_stats` row per deleted account, before deleting (MEM-11); `year` is the graduation year (open point 3) |

**Phase 1, built** ([`tools/lifecycle/`](../tools/lifecycle/README.md)):
new accounts, verification, emails, consents (official time), study details
and corrections, membership type, student to alumni, optional data,
unverified self sign-ups
(with their statistics row), and clean-up of decided corrections after 30
days. A deleted sign-up that never gave a graduation year still gets a
statistics row, with an empty year (decided by IT), and the run counts it.

**Counted only, not acted on yet** (they need emails through Brevo or the B2
screen): end of membership 5 years after graduation, inactivity warnings,
the yearly "still in Ireland?", and self sign-ups waiting for verification
(with those outside the university list).

How it runs (same idea as `sso-log-purge`):

- **Scheduled GitHub Action** `sso-lifecycle`, daily at 13:00 Dublin time
  (inside the SSO keep-warm window 12:00-22:00; GitHub often starts it hours
  late, and it runs whenever it starts, never skipped for the hour; a
  missing secret fails the run), also startable by
  hand. Runs **only from `main`** (workflow check plus the environment's
  branch rule).
- **Own environment `sso-lifecycle`**, not `production` or the one of
  `ppi-config-ci`. Holds only its own secrets: the `ppi-lifecycle-ci`
  machine-to-machine app and the limited Neon role's connection string.
  GitHub environment secrets, so Secret Manager (full) is not needed.
  Logto OSS gives a machine-to-machine app the whole Management API; the job's
  code limits what it does, and only reviewed code on `main` runs.
- **Brake:** if one run would delete **more than 5 accounts**, it deletes
  none, stops, and waits for a person to start it by hand with that number.
- **Dry run first:** the default. It only counts, and checks the Neon changes
  inside a transaction that it rolls back. Daily for at least 2 weeks; IT
  switches to apply with the environment variable `SSO_LIFECYCLE_MODE`.
- **Logs show counts only**: never names, emails, IDs or user data, also not
  in errors (like `sync.mjs`).
- **Emails** (warnings, B2 notices) through Brevo with **their own Brevo key**,
  added later, never the sign-in SMTP key.
- `config/sync.mjs` **never touches users**: settings only, as now.

## 6. Open points

**Objections** (GDPR Art. 21, data held on legitimate interest, Program studi
included): the member emails ppi.irlandia@ppi.id and IT handles it by hand.

1. ~~Where the consent and settings screen lives~~: decided, the account
   pages at `platform.ppiirlandia.com/akun/` with their own Logto app "PPI
   Akun". The member sees their study details from the display copy
   (section 1b); the platform never connects to Neon.
2. ~~How IT reviews `ppi.member_corrections`~~: decided, SQL in the admin
   session at first ([corrections.md](corrections.md)); now the IT panel
   (MEM-15) for study level, expected graduation, programme length and
   university. Campus email corrections stay SQL, logged by hand.
3. ~~`year` in `ppi.member_stats`~~: decided, the graduation year; empty
   when the member never gave one (the row is still added).
4. ~~The import of initial data (MEM-13)~~: built,
   [`tools/import/`](../tools/import/README.md); run by the IT lead only, never
   by a bot. Still open: when, after the blockers in the README are cleared.
5. ~~How IT sees self sign-ups waiting for verification~~: decided, the
   IT panel's list "Menunggu verifikasi" (MEM-15), read from Logto each time
   (pendataan finished, no role), which flags emails outside
   the university list. The lifecycle job's summary still counts them.
