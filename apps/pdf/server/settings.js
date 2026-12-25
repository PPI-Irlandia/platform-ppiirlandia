// Reads and checks the PDF Tool's settings (environment variables). The
// server refuses to start with a missing or unsafe value, so a mistake shows
// up as a failed deploy. None of them is a secret; the app has no secret.
//
// deploy/env.yaml holds the plain settings. PDF_APP_ID (the Logto app ID of
// "PPI PDF") is set once on the Cloud Run service by the admin, after the
// SSO config creates the app (docs/setup.md); the deploy keeps it
// (--update-env-vars). Until it is set, the app starts with sign-in off: the
// page says "not ready" and /api/access answers 503, so the first deploy can
// succeed before the app ID exists. Error messages name the setting, never
// its value.

// http:// only for made-up test hosts: the reserved .test top-level domain
// and localhost.
const TEST_HOST = /^(?:[a-z0-9-]+\.)*test$|^localhost$|^127\.0\.0\.1$/;
const APP_ID = /^[a-z0-9]{8,64}$/;

export function checkOrigin(name, value) {
  if (typeof value !== 'string' || value === '') throw new Error(`${name} is not set`);
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is not a valid URL`);
  }
  if (url.origin !== value.replace(/\/$/, '')) {
    throw new Error(`${name} must be scheme and host only, without a path, query or user`);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && TEST_HOST.test(url.hostname))) {
    throw new Error(`${name} must use https://`);
  }
  return url.origin;
}

export function checkResource(name, value) {
  if (typeof value !== 'string' || value === '') throw new Error(`${name} is not set`);
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is not a valid URL`);
  }
  if (url.href !== value || url.search || url.hash || url.username || url.password) {
    throw new Error(`${name} must be a plain URL without query, fragment or user`);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && TEST_HOST.test(url.hostname))) {
    throw new Error(`${name} must use https://`);
  }
  return value;
}

export function loadSettings(env = process.env) {
  // Empty or unset: not set up yet (see above). Anything else must be valid.
  const appId = env.PDF_APP_ID ?? '';
  if (appId !== '' && !APP_ID.test(appId)) {
    throw new Error('PDF_APP_ID must be the Logto application ID of "PPI PDF" (8-64 lower-case letters and digits); see docs/setup.md');
  }
  const port = Number(env.PORT ?? '8080');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a port number');
  const logtoEndpoint = checkOrigin('LOGTO_ENDPOINT', env.LOGTO_ENDPOINT);
  return Object.freeze({
    port,
    logtoEndpoint,
    issuer: `${logtoEndpoint}/oidc`,
    jwksUrl: `${logtoEndpoint}/oidc/jwks`,
    appId: appId || null,
    resource: checkResource('APPS_RESOURCE', env.APPS_RESOURCE),
    publicUrl: checkOrigin('PUBLIC_URL', env.PUBLIC_URL),
    platformUrl: checkOrigin('PLATFORM_URL', env.PLATFORM_URL),
  });
}
