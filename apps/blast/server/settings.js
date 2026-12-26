// Reads and checks Blast Mail's settings (environment variables).
// The server refuses to start with a missing or unsafe value, so a mistake
// in deploy/env.yaml or in the secret shows up as a failed deploy.
//
// Plain settings: deploy/env.yaml (none is a secret).
// BLAST_APP_ID (the Logto app ID of "PPI Blast") is set once on the Cloud
// Run service by the admin, after the SSO config creates the app
// (docs/setup.md); the deploy keeps it (--update-env-vars). Until it is set,
// the app answers "not ready".
// The one secret, BLAST_CONFIG (Secret Manager secret ppi-ie-blast-config,
// readable only by this service's account): JSON
//   {"dbUrl": "postgresql://ppi_blast:PASSWORD@HOST/logto",
//    "smtpLogin": "<Brevo SMTP login>", "smtpKey": "<Brevo SMTP key>",
//    "stopKey": "<32 random bytes, base64>"}
// Error messages name the setting, never its value.

// http:// and a database or SMTP server without TLS only for made-up test
// hosts: the reserved .test top-level domain and localhost.
export const TEST_HOST = /^(?:[a-z0-9-]+\.)*test$|^localhost$|^127\.0\.0\.1$/;
const APP_ID = /^[a-z0-9]{8,64}$/;
const ROLE = 'ppi_blast';

// Brevo's SMTP relay, port 587 with STARTTLS required (Logto sends the
// sign-in codes the same way). Only the tests may point elsewhere, and only
// to a made-up test host.
export const SMTP_HOST = 'smtp-relay.brevo.com';
export const SMTP_PORT = 587;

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
 * postgresql://ppi_blast:PASSWORD@HOST/logto. TLS with a certificate check
 * is always on (Node's own CA list); sslmode and sslrootcert in the URL are
 * ignored, because `pg` would read sslrootcert=system as a file. Only the
 * role ppi_blast is accepted (apps/sso/sql/blast.sql).
 */
export function databaseConfig(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('BLAST_CONFIG.dbUrl is not a connection string');
  }
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.password || !database || database.includes('/')) {
    throw new Error(`BLAST_CONFIG.dbUrl must look like postgresql://${ROLE}:PASSWORD@HOST/DATABASE`);
  }
  if (decodeURIComponent(url.username) !== ROLE) {
    throw new Error(`BLAST_CONFIG.dbUrl must use the role ${ROLE}`);
  }
  for (const key of url.searchParams.keys()) {
    if (!['sslmode', 'sslrootcert', 'channel_binding'].includes(key)) {
      throw new Error('BLAST_CONFIG.dbUrl: only sslmode, sslrootcert and channel_binding may follow "?"');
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

// A login or key: printable, no spaces, not absurdly long.
const CREDENTIAL = /^[\x21-\x7e]{1,256}$/;

/** The stop list key: 32 or more random bytes, written as base64. */
export function stopKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new Error('BLAST_CONFIG.stopKey must be base64 (openssl rand -base64 32)');
  }
  const key = Buffer.from(value, 'base64');
  if (key.length < 32 || key.length > 64) {
    throw new Error('BLAST_CONFIG.stopKey must be 32 to 64 random bytes (openssl rand -base64 32)');
  }
  return key;
}

const SECRET_KEYS = ['dbUrl', 'smtpLogin', 'smtpKey', 'stopKey'];

export function loadSecret(text) {
  let data;
  try {
    data = JSON.parse(text ?? '');
  } catch {
    throw new Error('BLAST_CONFIG is not set or is not JSON');
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('BLAST_CONFIG must be a JSON object');
  const extra = Object.keys(data).filter((k) => !SECRET_KEYS.includes(k));
  if (extra.length) throw new Error(`BLAST_CONFIG has unknown keys: ${extra.join(', ')}`);
  for (const key of SECRET_KEYS) {
    if (typeof data[key] !== 'string' || data[key] === '') throw new Error(`BLAST_CONFIG.${key} is not set`);
  }
  for (const key of ['smtpLogin', 'smtpKey']) {
    if (!CREDENTIAL.test(data[key])) throw new Error(`BLAST_CONFIG.${key} must be printable characters without spaces`);
  }
  return Object.freeze({
    database: Object.freeze(databaseConfig(data.dbUrl)),
    smtpLogin: data.smtpLogin,
    smtpKey: data.smtpKey,
    stopKey: stopKey(data.stopKey),
  });
}

/**
 * Where the emails go: Brevo in production. SMTP_HOST and SMTP_PORT exist
 * only for the tests, and only a made-up test host is accepted, which may go
 * without TLS. Brevo always needs STARTTLS (requireTLS).
 */
export function smtpConfig(env) {
  const host = env.SMTP_HOST ?? '';
  const port = env.SMTP_PORT ?? '';
  if (host === '' && port === '') return Object.freeze({ host: SMTP_HOST, port: SMTP_PORT, requireTLS: true });
  if (!TEST_HOST.test(host)) throw new Error('SMTP_HOST may only name a test host; production always uses Brevo');
  const number = Number(port);
  if (!Number.isInteger(number) || number < 1 || number > 65535) throw new Error('SMTP_PORT must be a port number');
  return Object.freeze({ host, port: number, requireTLS: false });
}

export function loadSettings(env = process.env) {
  // Empty or unset: not set up yet (see above). Anything else must be valid.
  const appId = env.BLAST_APP_ID ?? '';
  if (appId !== '' && !APP_ID.test(appId)) {
    throw new Error('BLAST_APP_ID must be the Logto application ID of "PPI Blast" (8-64 lower-case letters and digits); see docs/setup.md');
  }
  const port = Number(env.PORT ?? '8080');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a port number');
  const logtoEndpoint = checkOrigin('LOGTO_ENDPOINT', env.LOGTO_ENDPOINT);
  const publicUrl = checkOrigin('PUBLIC_URL', env.PUBLIC_URL);
  const secret = loadSecret(env.BLAST_CONFIG);
  return Object.freeze({
    port,
    logtoEndpoint,
    issuer: `${logtoEndpoint}/oidc`,
    jwksUrl: `${logtoEndpoint}/oidc/jwks`,
    appId: appId || null,
    resource: checkResource('APPS_RESOURCE', env.APPS_RESOURCE),
    publicUrl,
    platformUrl: checkOrigin('PLATFORM_URL', env.PLATFORM_URL),
    database: secret.database,
    smtp: Object.freeze({ ...smtpConfig(env), user: secret.smtpLogin, pass: secret.smtpKey }),
    stopKey: secret.stopKey,
  });
}
