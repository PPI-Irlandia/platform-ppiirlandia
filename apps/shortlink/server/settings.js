// Reads and checks the link shortener's settings (environment variables).
// The server refuses to start with a missing or unsafe value, so a mistake
// in deploy/env.yaml or in the secret shows up as a failed deploy.
//
// Plain settings: deploy/env.yaml (none is a secret).
// SHORTLINK_APP_ID (the Logto app ID of "PPI Shortlink") is set once on the
// Cloud Run service by the admin, after the SSO config creates the app
// (docs/setup.md); the deploy keeps it (--update-env-vars). Until it is set,
// redirects work and the sign-in part answers "not ready".
// The one secret, SHORTLINK_CONFIG (Secret Manager secret
// ppi-ie-shortlink-config, readable only by this service's account): JSON
//   {"dbUrl": "postgresql://ppi_shortlink:PASSWORD@HOST/logto"}
// Error messages name the setting, never its value.

// http:// and a database without TLS only for made-up test hosts: the
// reserved .test top-level domain and localhost.
const TEST_HOST = /^(?:[a-z0-9-]+\.)*test$|^localhost$|^127\.0\.0\.1$/;
const APP_ID = /^[a-z0-9]{8,64}$/;
const ROLE = 'ppi_shortlink';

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

/**
 * The database connection as separate fields for `pg`, from a URL like
 * postgresql://ppi_shortlink:PASSWORD@HOST/logto. TLS with a certificate
 * check is always on (Node's own CA list); sslmode and sslrootcert in the
 * URL are ignored, because `pg` would read sslrootcert=system as a file.
 * Only the role ppi_shortlink is accepted (apps/sso/sql/shortlink.sql).
 */
export function databaseConfig(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('SHORTLINK_CONFIG.dbUrl is not a connection string');
  }
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.password || !database || database.includes('/')) {
    throw new Error(`SHORTLINK_CONFIG.dbUrl must look like postgresql://${ROLE}:PASSWORD@HOST/DATABASE`);
  }
  if (decodeURIComponent(url.username) !== ROLE) {
    throw new Error(`SHORTLINK_CONFIG.dbUrl must use the role ${ROLE}`);
  }
  for (const key of url.searchParams.keys()) {
    if (!['sslmode', 'sslrootcert', 'channel_binding'].includes(key)) {
      throw new Error('SHORTLINK_CONFIG.dbUrl: only sslmode, sslrootcert and channel_binding may follow "?"');
    }
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const local = TEST_HOST.test(host);
  return {
    host,
    port: url.port ? Number(url.port) : 5432,
    user: ROLE,
    password: decodeURIComponent(url.password),
    database,
    // Test databases on this computer only may go without TLS.
    ssl: local && url.searchParams.get('sslmode') === 'disable' ? false : { rejectUnauthorized: true, servername: host },
  };
}

export function loadSecret(text) {
  let data;
  try {
    data = JSON.parse(text ?? '');
  } catch {
    throw new Error('SHORTLINK_CONFIG is not set or is not JSON');
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('SHORTLINK_CONFIG must be a JSON object');
  const extra = Object.keys(data).filter((k) => k !== 'dbUrl');
  if (extra.length) throw new Error(`SHORTLINK_CONFIG has unknown keys: ${extra.join(', ')}`);
  if (typeof data.dbUrl !== 'string' || data.dbUrl === '') throw new Error('SHORTLINK_CONFIG.dbUrl is not set');
  return Object.freeze(databaseConfig(data.dbUrl));
}

export function loadSettings(env = process.env) {
  // Empty or unset: not set up yet (see above). Anything else must be valid.
  const appId = env.SHORTLINK_APP_ID ?? '';
  if (appId !== '' && !APP_ID.test(appId)) {
    throw new Error('SHORTLINK_APP_ID must be the Logto application ID of "PPI Shortlink" (8-64 lower-case letters and digits); see docs/setup.md');
  }
  const port = Number(env.PORT ?? '8080');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a port number');
  const logtoEndpoint = checkOrigin('LOGTO_ENDPOINT', env.LOGTO_ENDPOINT);
  const publicUrl = checkOrigin('PUBLIC_URL', env.PUBLIC_URL);
  return Object.freeze({
    port,
    logtoEndpoint,
    issuer: `${logtoEndpoint}/oidc`,
    jwksUrl: `${logtoEndpoint}/oidc/jwks`,
    appId: appId || null,
    resource: checkResource('APPS_RESOURCE', env.APPS_RESOURCE),
    publicUrl,
    publicHost: new URL(publicUrl).hostname,
    platformUrl: checkOrigin('PLATFORM_URL', env.PLATFORM_URL),
    database: loadSecret(env.SHORTLINK_CONFIG),
  });
}
