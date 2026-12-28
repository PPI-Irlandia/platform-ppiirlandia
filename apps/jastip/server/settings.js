// Reads and checks Jastip Market's settings (environment variables).
// The server refuses to start with a missing or unsafe value, so a mistake
// in deploy/env.yaml or in the secret shows up as a failed deploy.
//
// Plain settings: deploy/env.yaml (none is a secret).
// JASTIP_APP_ID (the Logto app ID of "PPI Jastip") is set once on the Cloud
// Run service by the admin, after the SSO config creates the app
// (docs/setup.md); the deploy keeps it (--update-env-vars). Until it is set,
// the app answers "not ready".
// The one secret, JASTIP_CONFIG (Secret Manager secret
// ppi-ie-jastip-config, readable only by this service's account): JSON
//   {"dbUrl": "postgresql://ppi_jastip:PASSWORD@HOST/logto",
//    "discordUrl": "https://discord.com/api/webhooks/<id>/<token>"}
// discordUrl is the webhook of the board's private channel: it gets one
// line per new post waiting for review and per new report, without names,
// routes or contacts.
// Error messages name the setting, never its value.

// http:// and a database without TLS only for made-up test hosts: the
// reserved .test top-level domain and localhost.
export const TEST_HOST = /^(?:[a-z0-9-]+\.)*test$|^localhost$|^127\.0\.0\.1$/;
const APP_ID = /^[a-z0-9]{8,64}$/;
const ROLE = 'ppi_jastip';

// A Discord webhook: https://discord.com/api/webhooks/<id>/<token>.
const DISCORD_WEBHOOK = /^https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/[0-9]{17,20}\/[A-Za-z0-9_-]{60,100}$/;
const TEST_WEBHOOK = /^\/api\/webhooks\/[0-9]{1,20}\/[A-Za-z0-9_-]{1,100}$/;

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
 * postgresql://ppi_jastip:PASSWORD@HOST/logto. TLS with a certificate check
 * is always on (Node's own CA list); sslmode and sslrootcert in the URL are
 * ignored, because `pg` would read sslrootcert=system as a file. Only the
 * role ppi_jastip is accepted (apps/sso/sql/jastip.sql).
 */
export function databaseConfig(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('JASTIP_CONFIG.dbUrl is not a connection string');
  }
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.password || !database || database.includes('/')) {
    throw new Error(`JASTIP_CONFIG.dbUrl must look like postgresql://${ROLE}:PASSWORD@HOST/DATABASE`);
  }
  if (decodeURIComponent(url.username) !== ROLE) {
    throw new Error(`JASTIP_CONFIG.dbUrl must use the role ${ROLE}`);
  }
  for (const key of url.searchParams.keys()) {
    if (!['sslmode', 'sslrootcert', 'channel_binding'].includes(key)) {
      throw new Error('JASTIP_CONFIG.dbUrl: only sslmode, sslrootcert and channel_binding may follow "?"');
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

/** The board channel's Discord webhook; a made-up test host in tests. */
export function discordUrl(value) {
  if (DISCORD_WEBHOOK.test(value)) return value;
  let url = null;
  try {
    url = new URL(value);
  } catch {
    // not a URL: refused below
  }
  if (url && ['http:', 'https:'].includes(url.protocol) && TEST_HOST.test(url.hostname)
      && !url.username && !url.password && !url.search && !url.hash && TEST_WEBHOOK.test(url.pathname)) {
    return value;
  }
  throw new Error('JASTIP_CONFIG.discordUrl must be a Discord webhook URL (https://discord.com/api/webhooks/...)');
}

const SECRET_KEYS = ['dbUrl', 'discordUrl'];

export function loadSecret(text) {
  let data;
  try {
    data = JSON.parse(text ?? '');
  } catch {
    throw new Error('JASTIP_CONFIG is not set or is not JSON');
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('JASTIP_CONFIG must be a JSON object');
  const extra = Object.keys(data).filter((k) => !SECRET_KEYS.includes(k));
  if (extra.length) throw new Error(`JASTIP_CONFIG has unknown keys: ${extra.join(', ')}`);
  for (const key of SECRET_KEYS) {
    if (typeof data[key] !== 'string' || data[key] === '') throw new Error(`JASTIP_CONFIG.${key} is not set`);
  }
  return Object.freeze({
    database: Object.freeze(databaseConfig(data.dbUrl)),
    discordUrl: discordUrl(data.discordUrl),
  });
}

export function loadSettings(env = process.env) {
  // Empty or unset: not set up yet (see above). Anything else must be valid.
  const appId = env.JASTIP_APP_ID ?? '';
  if (appId !== '' && !APP_ID.test(appId)) {
    throw new Error('JASTIP_APP_ID must be the Logto application ID of "PPI Jastip" (8-64 lower-case letters and digits); see docs/setup.md');
  }
  const port = Number(env.PORT ?? '8080');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a port number');
  const logtoEndpoint = checkOrigin('LOGTO_ENDPOINT', env.LOGTO_ENDPOINT);
  const publicUrl = checkOrigin('PUBLIC_URL', env.PUBLIC_URL);
  const resource = checkResource('APPS_RESOURCE', env.APPS_RESOURCE);
  const reviewResource = checkResource('REVIEW_RESOURCE', env.REVIEW_RESOURCE);
  if (resource === reviewResource) throw new Error('REVIEW_RESOURCE must differ from APPS_RESOURCE');
  const secret = loadSecret(env.JASTIP_CONFIG);
  return Object.freeze({
    port,
    logtoEndpoint,
    issuer: `${logtoEndpoint}/oidc`,
    jwksUrl: `${logtoEndpoint}/oidc/jwks`,
    appId: appId || null,
    resource,
    reviewResource,
    publicUrl,
    platformUrl: checkOrigin('PLATFORM_URL', env.PLATFORM_URL),
    database: secret.database,
    discordUrl: secret.discordUrl,
  });
}
