# Member data model (all member apps)

The one shape every PPI app uses for member data. Rules: guardrail
`03-ppi-membership.md` (MEM-01 to MEM-13). Wording shown to members: the
approved privacy notice, now [v1.1](privacy-notice/v1.1.md) (all versions:
[privacy-notice/](privacy-notice/)). Where it is held and
for how long: [data-map.md](data-map.md).

**Status:** partly built. Today no member data exists (fake test accounts
only). Built: the `alumni-network` role, the Account API switch (on) and the
app "PPI Akun" in [`config/logto.yaml`](../config/logto.yaml); the consent
screen B1, Pengaturan and the information bar C at
`platform.ppiirlandia.com/akun/` ([apps/platform](../../platform)). Later pull
requests: the Neon tables, B2 and the lifecycle jobs below.

## Three places, three owners

| Where | Who may change it | What |
| --- | --- | --- |
| Logto user (`users` table) | IT (console), lifecycle job | Name, sign-in email, roles |
| Logto `customData` of the user | **The member** (Account API), lifecycle job | Their consents, phone, county. Nothing else |
| Neon, schema `ppi` (next to `ppi.purge_expired()`) | **IT only**, lifecycle job | Eligibility, membership type, study details, lifecycle dates, corrections waiting for IT |

Why IT data is not in `customData`: Logto's Account API saves `customData`
whole (`PATCH /api/my-account` replaces it). A member could overwrite any key
in it, so a guard would have to catch every write path in every future Logto
version, and it fails silently if it misses one. A separate table cannot be
reached from the Account API at all.

**Never stored anywhere** (MEM-05, notice §3): citizenship versus Indonesian
descent, any "keturunan" field, religion, ethnicity, health, political views,
biometrics, ID documents, the KPU verification file (MEM-13). IT records only
`eligible = true`.

## 1. Logto user

| Field | Example (made up) | Notes |
| --- | --- | --- |
| `name` | `Fake Member` | Full name, core data (legitimate interest) |
| `primaryEmail` | `fake.member@example.com` | Sign-in email, core data |
| Roles | `student` | Which apps someone can open, nothing more |

Roles (in [`logto.yaml`](../config/logto.yaml)):

| Role | Who | Apps |
| --- | --- | --- |
| `student` | Members studying now | As ticked in `logto.yaml` |
| `alumni` | Members after graduation, up to 5 years (AD Pasal 18) | Limited |
| `alumni-network` | Former members who chose Jaringan Alumni (MEM-08) | **None**, until IT names the alumni apps |
| `board` | PPI Irlandia board | As ticked |

Membership type (Anggota Biasa / Luar Biasa) is a data field in Neon, not a
role.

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
  "county": "Dublin"
}
```

| Key | Type | Rule |
| --- | --- | --- |
| `schema` | `1` | Shape version of this object |
| `noticeRead` | `{version, at}` | "Saya telah membaca Pemberitahuan Privasi (versi X)". An **acknowledgement, not consent** (MEM-02). A higher notice version shows the screen again, asking only about what is new (MEM-01) |
| `consents.<choice>` | `{given, version, at}` | One per optional item: `phone`, `county`, `alumniNetwork`. `at` is UTC ISO 8601 from the member's **device** (see "Official consent time" below), `version` the notice version shown. A withdrawal is saved as `given: false` with its own time. Changing a value keeps the record it was given under; giving again after a withdrawal is a new record. Boxes start unticked |
| `phone` | E.164 text, like `+353870000000` | Only while `consents.phone.given` is true |
| `county` | One of the 26 counties: Carlow, Cavan, Clare, Cork, Donegal, Dublin, Galway, Kerry, Kildare, Kilkenny, Laois, Leitrim, Limerick, Longford, Louth, Mayo, Meath, Monaghan, Offaly, Roscommon, Sligo, Tipperary, Waterford, Westmeath, Wexford, Wicklow | Only while `consents.county.given` is true |

Rules for every app:

- **Withdrawing deletes the value in the same save** (MEM-10): `given: false`
  and no `phone` / `county` key. The lifecycle job also removes a value whose
  consent is missing or false.
- **The Account API replaces the whole object.** An app reads it, changes its
  keys, and sends all of it back.
- **Treat it as what the member says**, never as proof. No access decision and
  no IT field ever comes from `customData`. Apps ignore keys not listed above;
  the lifecycle job removes them.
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
- The lifecycle job (later PR) reads each user through the Management API.
  When a `noticeRead` or `consents.<choice>` record is **new or changed**
  since its last run, it copies that user's `updatedAt` from the same answer
  into `ppi.member_consents.recorded_at` (section 3), once, and never changes
  it afterwards.
- `recorded_at` is therefore never earlier than the real save, and at most
  one job interval (a day) later. For proof of consent (GDPR Art. 7(1)) we
  never claim a consent earlier than it was given.
- `recorded_at` counts; `device_at` (the `at` above) is kept next to it for
  reference only.

Until the job exists, Logto's `updatedAt` is the best server time available,
and only fake or IT test accounts exist.

### The Account API switch

`accountCenter` in [`logto.yaml`](../config/logto.yaml) allows members to
change **only** `customData`. Every other field (name, email, phone of the
Logto account, password, username, social, MFA, passkeys, sessions...) is
`Off`, and `sync.mjs` refuses any other value. It is `enabled: true` since the
consent screen shipped.

Using it needs a **first-party** app that asks for the `custom_data` scope.
Only **PPI Akun** (the account pages at `platform.ppiirlandia.com/akun/`) asks
for it. The dashboard app "PPI Platform" never does (it gets roles only,
MEM-06). The pages check every value again before showing or saving it, and
so must every app that reads `customData` (`GUARDRAIL-EXCEPTIONS.md`, SEC-03).

## 3. Neon, schema `ppi`: IT-held data (later PR)

Written like [`sql/purge-role.sql`](../sql/purge-role.sql): tables plus one
limited role, applied by the IT lead in the admin session (agents have no
database access). No other Neon project, $0.

**`ppi.members`**, one row per Logto user, deleted with the account:

| Column | Type | Set by |
| --- | --- | --- |
| `user_id` | text, primary key (Logto user ID) | IT import / lifecycle job |
| `eligible` | boolean, not null | IT only (MEM-05) |
| `membership_type` | `biasa` / `luar_biasa`, null when ended | IT (AD Pasal 18) |
| `university` | text, from a fixed list IT keeps | IT, member may ask to correct |
| `study_level` | fixed list, like `foundation`, `bachelor`, `master`, `phd`, `other` (proposed) | IT, member may ask to correct |
| `expected_graduation` | date (month) | IT, member may ask to correct |
| `programme_start`, `programme_months` | date, whole months | IT, member may ask to correct |
| `status` | `active` / `ended` / `alumni_network` / `deleting` | Lifecycle job |
| `ireland_confirmed_at` | timestamp | Yearly "still in Ireland?" (MEM-07) |
| `status_override` | boolean | IT manual override (MEM-07): the job leaves this row alone |
| `ended_at`, `alumni_asked_at`, `inactive_warned_at`, `delete_after` | timestamps | Lifecycle job |

**`ppi.member_corrections`**: a member's correction of university, study
level, expected graduation or programme length waits here for IT, because
those decide membership type (AD Pasal 18). Columns: `user_id`, `field` (one
of the four), `proposed`, `requested_at`, `decided_at`, `accepted`. Deleted 30
days after IT decides, and with the account.

**`ppi.member_stats`**: anonymous records (MEM-11): `university`,
`study_level`, `year`, `county` (only if the member had consented). No ID,
name, email, phone or exact date. Kept permanently. Only counts leave the
database, with groups under 5 merged into "Lainnya" (MEM-12).

**`ppi.member_consents`**: the official record of each consent, withdrawal
and notice acknowledgement (see "Official consent time"). Columns:
`user_id`, `choice` (`notice`, `phone`, `county`, `alumniNetwork`), `given`,
`version`, `device_at` (from `customData`), `recorded_at` (Logto's
`updatedAt`, official), `seen_at` (when the job saw it). Only added to, never
changed. Kept with the account (Art. 7(1)); deleted with it.

**One limited role** for the lifecycle job: read and write these four
tables, nothing in Logto's own tables. A later consent-screen backend gets its
own role: read one member's row, add corrections.

Phone and county stay member-editable in `customData`; they are not copied to
`ppi.members`.

## 4. Which app gets what (MEM-06)

| App | Gets | Never gets |
| --- | --- | --- |
| Platform dashboard, Logto app "PPI Platform" (`platform.ppiirlandia.com/`) | Roles (`app:<id>` permissions) | `customData`, phone, county, Neon data |
| Account pages, Logto app "PPI Akun" (`platform.ppiirlandia.com/akun/`) | The member's own `customData` (Account API, with the member's own sign-in, in the browser only). Corrections: an email to ppi.irlandia@ppi.id for now. Later: own `ppi.members` row (read), add corrections | Other members' data; the platform server never sees `customData` |
| Lifecycle job (to build) | Users, roles and `customData` (Management API), the `ppi` tables | Anything outside its tasks |
| Any later app | Only what its own row in [data-map.md](data-map.md) lists | The rest |

Phone and county go to an app only when its data-map row needs them, and only
for members who consented.

## 5. Lifecycle jobs (plan, later PR)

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
| Membership type | Sets `biasa` / `luar_biasa` from programme length and graduation, AD Pasal 18 (MEM-07) |
| Still in Ireland? | Yearly email; no answer is not proof of leaving, IT decides (MEM-07) |
| End of membership | 5 years after graduation, leaving Ireland, or ART Pasal 6: B2 screen at next sign-in, 3 months to answer (MEM-08) |
| Inactivity | No sign-in for 3 years: email 30 days before deleting; a sign-in resets it (MEM-09) |
| Deletion | Within 3 months; Logto user, `ppi.members` row and corrections together; backups age out in 30 days (MEM-10) |
| Optional data | Removes `phone` / `county` without a current consent (MEM-10) |
| Statistics | One anonymous `ppi.member_stats` row per deleted account, before deleting (MEM-11) |

How it runs (same idea as `sso-log-purge`):

- **Scheduled GitHub Action**, daily, also startable by hand. Runs **only from
  `main`** (workflow check plus the environment's branch rule).
- **Own environment `sso-lifecycle`**, not `production` or the one of
  `ppi-config-ci`. Holds only its own secrets: the `ppi-lifecycle-ci`
  machine-to-machine app and the limited Neon role's connection string.
  GitHub environment secrets, so Secret Manager (full) is not needed.
  Logto OSS gives a machine-to-machine app the whole Management API; the job's
  code limits what it does, and only reviewed code on `main` runs.
- **Brake:** if one run would delete **more than 5 accounts**, it deletes
  none, stops, and waits for a person to start it by hand with that number.
- **Dry run first:** a `dry-run` mode that only counts, used until IT trusts
  it.
- **Logs show counts only**: never names, emails, IDs or user data, also not
  in errors (like `sync.mjs`).
- **Emails** (warnings, B2 notices) through Brevo with **their own Brevo key**,
  added later, never the sign-in SMTP key.
- `config/sync.mjs` **never touches users**: settings only, as now.

## 6. Open points

1. ~~Where the consent and settings screen lives~~: decided, the account
   pages at `platform.ppiirlandia.com/akun/` with their own Logto app "PPI
   Akun". Still open: showing the member their IT-held data from Neon (today
   "Periksa dan perbaiki data saya" is an email to ppi.irlandia@ppi.id), and
   that backend's Neon role.
2. How IT reviews `ppi.member_corrections` (console page or SQL in the admin
   session).
3. `year` in `ppi.member_stats`: the year the account was deleted, or the
   graduation year. IT to choose.
4. The import of initial data (MEM-13): run by the IT lead only, minimal
   fields above, never by a bot.
