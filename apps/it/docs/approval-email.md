# Email after the first approval

When IT approves a waiting sign-up ("Setujui sebagai Pelajar" or "Setujui
sebagai Alumni") and the account gets its first role, the member gets one
email: **"Akun PPI Irlandia Anda sudah aktif"**, with a button to the
platform and the address to sign in with.

- **From** `PPI Irlandia <noreply@ppiirlandia.com>`, replies go to
  `ppi.irlandia@ppi.id`, to the account's sign-in email in Logto. HTML and
  plain text, in the look of Blast Mail's template
  ([`server/email.js`](../server/email.js)).
- **Only the first approval.** Not for later role changes, not for the daily
  student-to-alumni change (MEM-16), not for imported or already verified
  members, and not for accounts approved before this existed.
- **The approval always comes first.** The email is sent only after the role
  and the records are saved. A mail failure never undoes, blocks or delays
  the saving.
- **One email per account, ever.** Once the mail server accepted it, no
  click can send it again.
- **$0:** the existing Brevo account, two fields in the existing secret.

## What IT sees

After an approval, and in the member's row under "Anggota":

| Text | Meaning | "Kirim ulang" |
| --- | --- | --- |
| Email pemberitahuan terkirim | Brevo's server accepted it. Not a promise that it reached the inbox | No |
| Email sedang dikirim | A request is sending it now | No |
| Email gagal dikirim | Certainly not sent: Brevo refused it, could not be reached, or there is no key yet | Yes |
| Status email tidak pasti | It may have arrived: the connection broke after the email was handed over, or the panel stopped while sending | Yes, after "Email mungkin sudah terkirim. Kirim lagi?" |

"Kirim ulang" reads the name and address from Logto again, so an address
corrected there is used. It is not a change to the member, so it is not in
the change log.

## How it works

```
approve:  one transaction: verified_at, change log, Logto role,
          ppi.approval_emails (user_id), status "pending"      -> saved
then:     1. lock the row; sent, or being sent now?   -> "already", stop
             uncertain and IT has not confirmed?      -> stop
             else status "sending", saved
          2. one message to Brevo (SMTP, port 587, STARTTLS required)
          3. status "sent", "failed" or "uncertain"
```

- **Never twice by accident.** Only the request that changed the status to
  "sending", under the database's row lock, may send. A double click or a
  second IT member gets "Email sudah terkirim atau sedang dikirim."
- **The panel stops while sending** (a restart, a new version): "sending"
  counts as "Status email tidak pasti" after 5 minutes. A row that never got
  past "pending" counts as "Email gagal dikirim" after 5 minutes. The
  database's clock decides, when the list is read and again when IT clicks.
- An uncertain email that IT sends again and that then fails stays
  "tidak pasti": the first one may still have arrived.
- At most 10 emails per click (the limit for one action) and 45 seconds, over
  one connection, so the request ends well before Cloud Run's 120 seconds.
- **The mailer is Blast Mail's** (`apps/blast/server/mailer.js`), copied
  because each app's image holds only its own folder.
  `tests/unit/mailer.test.js` fails when the two differ.

## Brevo's 300 emails a day

Shared by the sign-in codes, Blast Mail and these emails. Blast Mail stops
at 200 a day, so 100 stay for the other two. These emails are one per new
member (IT approves in batches of at most 10), so Blast Mail's limit does not
count them. If IT ever has to approve many people on one day (more than about
50), spread them over two days: the sign-in codes need the rest.

## What data moves

- **To Brevo** (EU): the sign-in address and the email (name, address, fixed
  text). Brevo keeps its sending log for 1 month and its open and click
  tracking is on, as for every PPI email (board decision; privacy notice
  v1.12 section 5 covers both).
- **`ppi.approval_emails`:** account ID, status and the time of the last
  change. No name, no email address. Deleted with the account (database key).
  The IT panel's role may read it, add an account ID, and change status and
  time; it cannot delete.
- **Panel log (Cloud Logging):** one line `approval_email` per action, with
  how many were sent, failed or uncertain and the mail server's error code.
  Never a name, address, account ID, login or key.

## Turning it on (admin session)

1. **Before the merge**, from the pull request's commit, run the updated
   `it-panel.sql` as `logto` (psql, not the Neon console):
   `psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/it-panel.sql`.
   It should end with "Done: ppi.it_changes, ppi.signup_alerts and
   ppi.approval_emails ready". The version that is live keeps working with it;
   the new version needs the table.
2. Merge and approve `it-deploy`. The panel now approves as before, and shows
   "Email gagal dikirim" (nothing is sent) until the key is there. The log
   line `"event":"ready"` shows `"approvalEmail":false`.
3. **Only after the new version is live:** the version before it refuses to
   start with keys it does not know. In Brevo, SMTP & API > SMTP > Generate a
   new SMTP key, named **`ppi-ie-it`** (not Logto's or Blast Mail's key, so
   each can be revoked alone). Add a new version of `ppi-ie-it-config` with
   `smtpLogin` and `smtpKey` ([setup.md](setup.md) step 4 has the JSON).
4. Restart the panel, so it reads the new secret version. This needs no
   second `production` approval; it only starts the same version again:

   ```sh
   gcloud run services update ppi-ie-it --project=PROJECT --region=europe-west1 \
     --update-labels=restarted="$(date +%Y%m%d-%H%M)"
   ```

   The log line then shows `"approvalEmail":true`.
5. "Kirim ulang" in "Anggota" sends the email to anyone approved between
   steps 2 and 4.

**Going back to an older version** after step 3: first add a secret version
without the two keys.

## Changing or turning it off

- **Key leaked or replaced:** revoke `ppi-ie-it` in Brevo, make a new one, add
  a secret version, restart (step 4).
- **Off:** add a secret version without `smtpLogin` and `smtpKey` and restart.
  Approving works as always; the panel then shows "Email gagal dikirim".
