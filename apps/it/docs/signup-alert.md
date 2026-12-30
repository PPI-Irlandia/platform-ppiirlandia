# Sign-up alert to Discord

When a member activates their account in the pendataan form (B1, "Simpan dan
aktifkan akun") and has no role yet, the verifiers get one message in their
Discord channel:

> @verifikator 🆕 **Pendaftar baru menunggu verifikasi**
> Lihat di Panel IT: https://it.ppiirlandia.com

- **No personal data in the message:** no name, email, phone, university,
  time or account ID. Discord shows the post time itself.
- **Only the verifiers' role is mentioned.** The role ID is in
  [`server/discord.json`](../server/discord.json) (not a secret), and
  `allowed_mentions` lets Discord ping only that role, whatever the text says.
  Who gets the ping is changed in Discord (who has the role), not in code.
- **Once per account.** Saving the form again, a new notice version, or
  Logto sending the same request again never posts again.
- **Only accounts waiting for verification** (no Logto role, MEM-14). An
  imported or already verified member who activates gets no alert.
- **Same rule as the list.** "Menunggu verifikasi" in the panel shows exactly
  these accounts (form finished, no role; one function,
  [`server/signup-data.js`](../server/signup-data.js)), read from Logto when
  the tab is opened. So the account is there when the message arrives, and IT
  can approve it at once, without waiting for the daily lifecycle job.
- **Sent by the IT panel's server** (Cloud Run `ppi-ie-it`) straight to
  Discord. Not through OpenBot or the Discord bridge.
- **Discord down?** The sign-up is not affected (the member's save is done in
  Logto before anything here happens). The alert is tried once and never
  again, so it cannot post twice; that one alert is then lost and the panel
  log shows `signup_alert_failed`. The account still shows in "Menunggu
  verifikasi".
- **$0:** no new service, no new secret (two fields join `ppi-ie-it-config`).

## How it works

```
member saves B1 ──Account API──> Logto (customData.noticeRead set)
Logto ──webhook User.Data.Updated, signed (HMAC-SHA256)──> POST it.ppiirlandia.com/hooks/logto
panel:  1. signature right?                      no  -> 401
        2. noticeRead set?                       no  -> 204, nothing
        3. account has a role? (Management API)  yes -> 204, nothing
        4. first time? insert into ppi.signup_alerts (user_id)
                                                 no  -> 204, nothing
        5. one POST to Discord (5 s limit, no retry) -> 204
```

- The webhook is set in [`apps/sso/config/logto.yaml`](../../sso/config/logto.yaml)
  (`hooks:`, "IT panel sign-up alert"), so `sso-config` creates it. Logto
  makes its signing key; `sync.mjs` never reads, prints or changes it.
- Logto sends the request again only for 408, 429 and 5xx answers (for up to
  24 hours). The panel answers 503 only before step 4 (Logto or Neon not
  reachable), so a retry can still alert, and never twice.
- Without the two secret fields the route is not there (404), and the panel
  runs as before.

## What data moves

- **Logto to the panel:** Logto's webhook request always carries the whole
  account (name, email, phone, custom data including county, consents and
  study details). The panel reads only the account ID and whether
  `customData.noticeRead` is set, keeps nothing else, and logs nothing of it.
- **Logto's activity log:** Logto writes each delivery, with that request
  body, to its `logs` table. The daily `sso-log-purge` deletes every such
  row at each run, so it stays **about 1 day** at most
  ([SSO data map](../../sso/docs/data-map.md)). Logto's console can resend a
  call only on that day.
- **`ppi.signup_alerts`:** account ID and the time of its alert. Deleted with
  the account (database key). The IT panel's role may only add an account ID
  (it cannot read, change or delete rows).
- **Discord:** no personal data; only the post time (Discord's own).
- **Panel log (Cloud Logging):** event names only: `signup_alert_sent`,
  `signup_alert_failed` (with Discord's HTTP status, or `no_answer`),
  `signup_hook_refused` (bad signature), `signup_hook_unavailable`. Never the
  webhook URL, the account ID or any account data.

## Turning it on (admin session, after the merge)

1. Approve `sso-config` (apply). It creates the webhook "IT panel sign-up
   alert" in Logto.
2. Run the updated `it-panel.sql` as `logto` (psql, not the Neon console). It
   creates `ppi.signup_alerts`, fills it with the accounts that already
   activated (they never get a late alert) and gives the panel's role the
   right to add to it:
   `psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/it-panel.sql`.
   It should end with "Done: ppi.it_changes, ppi.signup_alerts and
   ppi.approval_emails ready".
3. In Discord: the verifiers' channel > Edit Channel > Integrations >
   Webhooks > New Webhook > Copy Webhook URL.
4. In the Logto console: Webhooks > "IT panel sign-up alert" > Signing key.
5. Add a new version of `ppi-ie-it-config` with both fields
   ([setup.md](setup.md) step 4 has the exact JSON).
6. Approve `it-deploy`. The panel log line `"event":"ready"` then shows
   `"signupAlert":true`.

Until step 6, Logto's requests get 404 and are not sent again, so an account
activated in between gets no alert (it still shows in "Menunggu
verifikasi").

## Changing or turning it off

- **Other role:** change `verifierRoleId` in `server/discord.json` (pull
  request), then `it-deploy`.
- **Webhook URL leaked or channel moved:** delete the webhook in Discord, make
  a new one, add a secret version with the new URL, re-run `it-deploy`.
- **Signing key:** regenerate it in the Logto console, add a secret version
  with the new key, re-run `it-deploy` (requests in between get 401 and are
  not sent again).
- **Off:** set `enabled: false` for the hook in `logto.yaml` (pull request,
  `sso-config`). Removing both fields from the secret also turns the route
  off.
