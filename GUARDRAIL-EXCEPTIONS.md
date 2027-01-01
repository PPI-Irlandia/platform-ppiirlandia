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
- **Extended:** 2026-12-22, two findings the scanner reported later, same image and expiry, approved by adityaldy in #platform:
  - `CVE-2026-143945` (critical): Node 26.14.0, a use-after-free in V8's JSON parser on deeply nested, malformed input.
  - `GHSA-f27v-pv5m-c5g6` (high): http-cache-semantics 4.1.1.
- **Conditions for CVE-2026-143945** (Logto parses JSON from requests that need no sign-in):
  1. **Request guard** in `apps/sso/runtime/run.js`, in front of Logto on both services (core and admin). Before a request reaches Logto it refuses:
     - JSON bodies nested deeper than **32**, or not well formed (400). Nesting is counted byte by byte, tracking strings and escapes, never with `JSON.parse` (run.js runs on the same Node).
     - JSON bodies over **512 KB** (half of Logto's own 1 MB) and form bodies over **56 KB** (Logto's own limit) (413).
     - Query and form values, JSON string values, JWTs (header and payload) and the `Authorization` and `DPoP` headers with brackets nested deeper than 32 (400). oidc-provider parses `claims`, `authorization_details` and JWTs as JSON later.
     - JSON and form bodies with a `Content-Encoding` or a charset other than UTF-8 (400): they cannot be checked byte by byte.
     - Answers are generic (SEC-16); the log line names the reason only, never the body or the URL.
     - Tests: `apps/sso/tests/test_runjs.js` (unit) and `apps/sso/tests/test_sso.py` tests 53 and 90 (deep, huge and malformed bodies refused; a whole member sign-in still works).
  2. **Weekly check:** an OpenBot routine checks every week for a Logto release with a fixed Node and reports to adityaldy in #platform. When one ships, update the image and remove these rules and the guard's note here.
- **Extended:** 2026-12-23, three high-severity findings the scanner reported later, same image and expiry, approved by adityaldy in #it-panel:
  - `GHSA-42h4-gpjh-8xhf` and `GHSA-67qx-9g9r-35qr` (high): domutils 3.2.2 (fixed in 4.1.0).
  - `GHSA-6746-99mh-37fc` (high): axios 1.20.0 (fixed in 1.21.0).
  - **Reason:** Logto does not parse untrusted HTML or feeds with domutils; the axios issue needs a prior prototype pollution in the same process to be used.
  - **Weekly check:** the same weekly routine also looks for a Logto release with domutils 4.1.0 and axios 1.21.0 or later. When one ships, update the image and remove these rules.
- **Extended:** 2026-12-29, two high-severity findings published on 2026-12-28, same image and expiry (2027-01-15), approved by adityaldy in #platform:
  - `GHSA-9qhm-wq3j-j774` (`CVE-2026-159117`) and `GHSA-q5xr-2c22-5qfr` (`CVE-2026-161164`): node-forge 1.4.3. Version 1.5.0 fixes both.
  - **Reason:** Logto uses node-forge only to create the certificate of a SAML app. Our config has no SAML app, and the admin session checked on 2026-12-29 that production has none.
  - **Condition:** no SAML app is added to Logto while this exception is in use.
  - **Weekly check:** the same weekly routine also looks for a Logto release with node-forge 1.5.0 or later. When one ships, update the image and remove these rules.
- **Extended:** 2026-12-30, eight high-severity findings published on 2026-12-29, same image and expiry (2027-01-15), approved by adityaldy in #it-panel. All are in node-forge 1.4.3 and fixed in 1.4.5:
  - `GHSA-6pgf-8pq2-6hv6` (`CVE-2026-161292`): a crafted PKCS#12 file or encrypted key can block the process.
  - `GHSA-hvfg-x766-5wj9` (`CVE-2026-161291`): slow parsing of crafted ASN.1 data.
  - `GHSA-fmgx-xj44-xhxr` (`CVE-2026-161304`): RSA verify and encrypt accept a key of any size.
  - `GHSA-v534-89xw-5wvm` (`CVE-2026-161288`): a wildcard name gets around a certificate's name constraints.
  - `GHSA-g43v-85q5-vxpx` (`CVE-2026-161290`): a trailing dot gets around a certificate's name constraints.
  - `GHSA-3749-gxg9-4qm7` (`CVE-2026-161318`): an old extension ID gets around a certificate's name constraints.
  - `GHSA-m29p-c7xq-xwj3` (`CVE-2026-161319`): the constraints of a trust anchor are not applied.
  - `GHSA-4f2g-8g52-xpr2` (`CVE-2026-161320`): duplicate extensions let a certificate act as a CA.
  - **Reason:** Logto 1.47.0 uses node-forge in one file only, to create a key pair and its certificate for a SAML app or a SAML SSO connector. It does not call the affected functions. The admin session checked production on 2026-12-30: 0 SAML apps and 0 SSO connectors.
  - **Condition:** no SAML app and no SAML connector is added to Logto while this exception is in use. This also applies to the two node-forge findings of 2026-12-29.
  - **Weekly check:** the same weekly routine looks for a Logto release with node-forge 1.5.0 or later, which fixes all ten. When one ships, update the image and remove these rules.
- **Extended:** 2027-01-01, seven high-severity findings published on 2026-12-30 and 2026-12-31, same image and expiry (2027-01-15), approved by adityaldy in #platform:
  - In ws 8.21.0:
    - `GHSA-rx28-c24h-x234` (`CVE-2026-162253`): retained buffers can use up the memory. Fixed in 8.23.2.
    - `GHSA-w7p6-25gg-jppr` (`CVE-2026-162252`): crafted frames can crash the process. Fixed in 8.23.2.
    - `GHSA-25qv-j4h4-x525` (`CVE-2026-162251`): crafted frames can block the process. Fixed in 8.23.4.
    - `GHSA-8862-65x6-997w` (`CVE-2026-162250`): unpacking compressed messages can overload the process. Fixed in 8.23.4.
  - In node-forge 1.4.3:
    - `GHSA-7v6x-962f-pq9p` (`CVE-2026-161286`): the certificate check of a TLS connection can be skipped. Fixed in 1.4.6.
    - `GHSA-wh4r-fjr5-fj52` (`CVE-2026-161284`): a TLS session of another host can get around the certificate check. Fixed in 1.4.6.
    - `GHSA-6jp5-wpxx-g65c` (`CVE-2026-159083`): checking a crafted certificate chain can block the process. Fixed in 1.5.0.
  - **Reason (ws):** all four need a WebSocket connection. `apps/sso/runtime/run.js`, in front of Logto, does not pass WebSocket connections on. In Logto, ws comes only with the wallet sign-in connector (through viem), and our config has none.
  - **Reason (node-forge):** Logto does not use its TLS connections or certificate chain check. It uses node-forge in one file only, to create a key pair and its certificate for SAML (see 2026-12-30).
  - **Condition:** no SAML app, SAML connector or wallet sign-in is added to Logto while this exception is in use.
  - **Weekly check:** the same weekly routine also looks for a Logto release with ws 8.23.4 and node-forge 1.5.0 or later, and there is one more check before the expiry date. When one ships, update the image and remove these rules.

### GDPR-07: Logto activity log in the database
- **What:** Logto's activity log (table `logs` in the SSO database, not Cloud Logging) stores the IP address, browser (user agent) and email address for sign-ins and email code requests.
- **Reason:** upstream behaviour, used for security monitoring and support (SEC-17).
- **Conditions:** sign-in entries kept **30 days**; webhook call entries (which contain the whole account: name, email, phone, custom data, sent to the IT panel's sign-up alert) are deleted at every daily run, so kept **about 1 day**. Both deleted by the daily `sso-log-purge` job (`apps/sso/sql/purge-role.sql`). Readable only by the Logto admin (behind IAP) and database admins. Cloud Run request logs for both SSO services are excluded.
- **Approved by:** adityaldy, 2026-12-18
- **Updated by:** adityaldy, 2026-12-24 (webhook entries added)

## Platform (apps/platform)

### SEC-03: member's own customData is checked in the browser, not on a PPI server
- **What:** the account pages (`platform.ppiirlandia.com/akun/`, Logto app "PPI Akun") save the member's consents, phone, county, alternative email, display copy of their study details and their requests waiting for IT straight to Logto's Account API (`PATCH /api/my-account`) from the member's browser, with the member's own sign-in; the member's name too (`name: Edit`). Logto checks only that it is a JSON object (or a text for the name); the type, format and allowed values (E.164 phone, one of the 26 counties, consent records, study level, month, which study changes wait for IT) are checked by the page. A member can bypass the page and send any `customData` or name for their own account.
- **Reason:** the platform must stay secret-free, and a PPI server in between would need the Logto Management API secret. A member can only ever change their own `customData`; every other Account API field is Off (`apps/sso/config/logto.yaml`), and no access decision or official field comes from `customData` without the lifecycle job's checks (`apps/sso/docs/member-data.md`, sections 1b and 2). The platform never connects to Neon.
- **Conditions:** `customData` is treated as what the member says, never as proof, and is checked again in three places:
  1. **The page:** `apps/platform/web/notice.js` (`readChoices`, `applyChanges`) checks every value before showing or saving it; unit tests in `apps/platform/tests/unit/notice.test.js`.
  2. **Every app that reads it:** checks type, format and consent again with the same rules before use, and ignores keys not listed in `member-data.md`. Its data-map row must say so.
  3. **The lifecycle job (later PR):** removes values without a current consent, keys not in `member-data.md` and values in the wrong format, and records the official consent time from Logto's server time. For study details it never trusts the page's split: it compares `display` and `requests` with Neon itself and sends a later expected graduation, a different study level or a different programme length to IT (`ppi.member_corrections`), whichever key it came in.
- **Review:** when a PPI server-side backend for the account pages is built.
- **Extended:** 2026-12-21, to the pendataan form (name, alternative email, display copy and requests), as requested by adityaldy in #platform.
- **Approved by:** adityaldy, 2026-12-21
