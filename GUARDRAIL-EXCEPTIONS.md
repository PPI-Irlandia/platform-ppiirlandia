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
