# Guardrail exceptions

## 2FAuth (apps/2fauth)

### SEC-15: GHSA-c25c-x5r7-2v5m
- **What:** laravel/framework 13.43.0, bundled in 2FAuth 9.1.0.
- **Reason:** the affected validation rules are not used by 2FAuth. Patching would mean changing upstream's tested code.
- **Expires:** when a 2FAuth release includes laravel/framework 13.44.1 or later, or on 2027-01-31, whichever comes first.
- **Approved by:** adityaldy, 2026-12-17

### GDPR-07: email address in the password reset link
- **What:** 2FAuth puts the user's email address in the reset link. Brevo's click tracking also sees the link.
- **Reason:** upstream behaviour that can't be removed without changing 2FAuth's code.
- **Conditions:** only admins send resets, after confirming the user's identity. Links expire after 60 minutes and work once. Brevo keeps logs for 1 month and no previews. Cloud Run request logs for this service are excluded before the app is opened to users.
- **Expires:** when 2FAuth removes the email from the link, or for review on 2027-06-30, whichever comes first.
- **Approved by:** adityaldy, 2026-12-17

## SSO PPI-IE (apps/sso)

### SEC-15: upstream Logto 1.47.0 image
- **What:** 39 fixable high-severity findings inside `docker.io/svhd/logto:1.47.0` (tar, Node 26.14, ws, http-proxy-middleware, busybox, zod, react-router). Ignore rules, pinned to the exact package versions, are in `apps/sso/.grype.yaml`.
- **IDs:** `CVE-2026-124747`, `CVE-2026-143941`, `CVE-2026-143942`, `CVE-2026-143943`, `CVE-2026-143948`, `CVE-2026-38753`, `CVE-2026-38755`, `GHSA-25mm-r35j-6hgm`, `GHSA-343g-5v7x-x325`, `GHSA-37g9-w4hg-h9qr`, `GHSA-3wwj-8j6r-q339`, `GHSA-4pf9-5fpx-xmr6`, `GHSA-5qxq-cgm8-6j7r`, `GHSA-6wwr-g865-f46r`, `GHSA-72fp-85cc-g945`, `GHSA-7c32-79xj-j3jp`, `GHSA-9239-v992-p74f`, `GHSA-98v3-7xjr-fg83`, `GHSA-9hmx-4f52-v64x`, `GHSA-ffhw-4r4q-5cwv`, `GHSA-gvrf-jx37-rjv5`, `GHSA-hqgx-p3r3-2cfg`, `GHSA-hvp5-3mrg-q5hg`, `GHSA-jmj2-9c5q-vw73`, `GHSA-mhqm-9wj8-w7r4`, `GHSA-mpg7-vg3p-wc3m`, `GHSA-mrhx-c7xc-m3w5`, `GHSA-ph3c-p786-j4rp`, `GHSA-qv2w-fc3h-pm27`, `GHSA-rgjp-p5j7-w36x`, `GHSA-wpwg-r92p-fjjh`, `GHSA-x8j4-g9rr-8j87`, `GHSA-xm6h-2993-3ch9`
- **Reason:** 1.47.0 is the newest Logto release. The fixes need a new upstream image; building our own would need a container registry, which this project does not use.
- **Expires:** when a Logto release fixes them, or on 2027-01-15, whichever comes first. CI fails after the date.
- **Approved by:** adityaldy, 2026-12-18

### GDPR-07: Logto activity log in the database
- **What:** Logto's activity log (table `logs` in the SSO database, not Cloud Logging) stores the IP address, browser (user agent) and email address for sign-ins and email code requests.
- **Reason:** upstream behaviour, used for security monitoring and support (SEC-17).
- **Conditions:** kept **30 days**, then deleted by the daily `sso-log-purge` job (`apps/sso/sql/purge-role.sql`). Readable only by the Logto admin (behind IAP) and database admins. Cloud Run request logs for both SSO services are excluded.
- **Approved by:** adityaldy, 2026-12-18
