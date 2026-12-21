// Reads and checks the service settings (environment variables).
// The server refuses to start with a missing or unsafe value, so a mistake
// in deploy/env.yaml shows up as a failed deploy, not as a broken sign-in.
// None of these values is a secret.

// http:// is only accepted for made-up test hosts: the reserved .test
// top-level domain and localhost. Real addresses must use https://.
const TEST_HOST = /^(?:[a-z0-9-]+\.)*test$|^localhost$|^127\.0\.0\.1$/;

// Logto application IDs are short lower-case letters and digits.
const APP_ID = /^[a-z0-9]{8,64}$/;

/**
 * Checks an origin like https://sso.ppiirlandia.com: scheme and host (and an
 * optional port), nothing else. Returns it without a trailing slash.
 */
export function checkOrigin(name, value) {
  if (typeof value !== 'string' || value === '') {
    throw new Error(`${name} is not set`);
  }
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

/**
 * Checks the API resource indicator, e.g. https://platform.ppiirlandia.com/apps.
 * It must match the Logto API resource exactly.
 */
export function checkResource(name, value) {
  if (typeof value !== 'string' || value === '') {
    throw new Error(`${name} is not set`);
  }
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
  const appId = env.LOGTO_APP_ID ?? '';
  if (!APP_ID.test(appId)) {
    throw new Error('LOGTO_APP_ID must be the Logto application ID (8-64 lower-case letters and digits)');
  }
  // The account pages' own Logto app ("PPI Akun"): the only app that may ask
  // for the member's customData (apps/sso/docs/member-data.md).
  const accountAppId = env.ACCOUNT_APP_ID ?? '';
  if (!APP_ID.test(accountAppId)) {
    throw new Error('ACCOUNT_APP_ID must be the Logto application ID of "PPI Akun" (8-64 lower-case letters and digits)');
  }
  if (accountAppId === appId) {
    throw new Error('ACCOUNT_APP_ID must be a different Logto app than LOGTO_APP_ID');
  }
  const port = Number(env.PORT ?? '8080');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be a port number');
  }
  const logtoEndpoint = checkOrigin('LOGTO_ENDPOINT', env.LOGTO_ENDPOINT);
  return Object.freeze({
    port,
    logtoEndpoint,
    // Logto's OIDC issuer and key set live under /oidc.
    issuer: `${logtoEndpoint}/oidc`,
    jwksUrl: `${logtoEndpoint}/oidc/jwks`,
    appId,
    accountAppId,
    resource: checkResource('APPS_RESOURCE', env.APPS_RESOURCE),
    publicUrl: checkOrigin('PUBLIC_URL', env.PUBLIC_URL),
  });
}
