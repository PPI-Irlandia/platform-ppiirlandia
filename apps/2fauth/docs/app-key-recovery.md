# APP_KEY recovery

## Why it matters

`APP_KEY` encrypts the 2FA secrets stored in the database (encryption is
forced on at every start), plus sessions and cookies. **If APP_KEY is lost,
every stored 2FA secret is lost for good.** Each person would then have to
set up 2FA again at every website, using that website's own recovery codes.
Backups do not help: they hold the same encrypted data.

CI proves this on every pull request: a restored database opened with
another APP_KEY cannot produce the right codes (`T07BackupRestore`).

## Where it is kept

| Copy | Where | Who |
| --- | --- | --- |
| Live | Secret Manager `ppi-ie-2fauth-config` (JSON key `appKey`), version pinned in `deploy/secrets.txt` | Cloud Run reads it at start; project owners |
| Escrow | Offline: in a password manager vault or printed and sealed | Two named board or IT members, **not** the age backup key custodian |

Never put APP_KEY in the backup bucket, GitHub, chat, email or a ticket.
Keep it apart from the age private key (see [backup-restore.md](backup-restore.md)),
so that one lost or stolen place never exposes both.

Record in the IT team notes **who** holds the escrow and the date it was last
checked (not the value).

## Check the escrow (twice a year)

Compare fingerprints, never the key itself:

```sh
# From Secret Manager (prints only a hash; VERSION as in deploy/secrets.txt):
gcloud secrets versions access VERSION --secret=ppi-ie-2fauth-config --project=PROJECT \
  | jq -j .appKey | sha256sum
# From the escrow copy, typed or pasted without echo:
read -rs KEY && printf '%s' "$KEY" | sha256sum; unset KEY
```

Both hashes must be equal. If not, find out which is right **before** anyone
changes anything.

## Recover

**The Secret Manager version was deleted or disabled:**

1. Add a new version of the JSON secret with the escrow value as `appKey`.
   Start from the newest version that still exists (it has the other three
   values) and type the key without echo:

   ```sh
   set -o pipefail
   read -rs KEY && export KEY
   gcloud secrets versions access LATEST_GOOD_VERSION --secret=ppi-ie-2fauth-config --project=PROJECT \
     | jq -c '.appKey = env.KEY' \
     | gcloud secrets versions add ppi-ie-2fauth-config --project=PROJECT --data-file=-
   unset KEY
   ```

   If no version exists any more, build a new JSON as in
   [setup.md](setup.md#secrets-secret-manager), with the escrow APP_KEY.
2. Open a pull request that changes the version number of `TWOFAUTH_CONFIG`
   in `deploy/secrets.txt`. After review and merge, the deploy uses it.
3. Check that a user can sign in and see their codes.

**The escrow is lost but Secret Manager still has it:** make a new escrow copy
straight away from Secret Manager, on a trusted computer, and record who
holds it.

**Both are lost:** the 2FA secrets cannot be recovered. Tell every user to
re-enrol 2FA at each website. Create a new APP_KEY (see
[setup.md](setup.md)) and start from an empty database.

## If APP_KEY leaks

A leaked APP_KEY alone does not expose the 2FA secrets; the attacker also
needs the database or a backup plus the age key. Still:

1. Check Neon and Cloud Storage access logs for unknown access.
2. Plan a key change with the IT team: take a backup, then in 2FAuth turn
   database encryption off (decrypts the secrets with the old key), replace
   APP_KEY, deploy, and turn encryption on again. `setup.php` turns
   encryption back on at every start, so this needs a maintenance window and
   a short code change. Test it on a restored copy first. Everyone is signed
   out when the key changes.
3. If the database was also exposed, tell users to re-enrol 2FA at each
   website and follow the personal data breach process (GDPR).
