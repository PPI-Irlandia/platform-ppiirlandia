// Reads and checks the IT panel's settings (environment variables).
// The server refuses to start with a missing or unsafe value, so a mistake
// in deploy/env.yaml or in the secret shows up as a failed deploy.
//
// Plain settings: deploy/env.yaml (none is a secret).
// The one secret, IT_PANEL_SECRET (Secret Manager secret ppi-ie-it-config,
// readable only by this service's service account, guardrail MEM-15): JSON
//   {"logtoAppId": "...", "logtoAppSecret": "...",
//    "databaseUrl": "postgresql://ppi_it_panel:PASSWORD@HOST/logto",
//    "discordWebhookUrl": "https://discord.com/api/webhooks/ID/TOKEN",
//    "logtoHookSigningKey": "...",
//    "smtpLogin": "<Brevo SMTP login>", "smtpKey": "<Brevo SMTP key>"}
// Optional, both or neither: discordWebhookUrl and logtoHookSigningKey, the
// sign-up alert to Discord (docs/signup-alert.md); smtpLogin and smtpKey, the
// email after an approval (docs/approval-email.md). Without them the panel
// runs without the alert; without the SMTP pair it approves as always, and
// that email shows as failed.
// Error messages name the setting, never its value.

// http:// and a database without TLS only for made-up test hosts: the
// reserved .test top-level domain and localhost.
const TEST_HOST = /^(?:[a-z0-9-]+\.)*test$|^localhost$|^127\.0\.0\.1$/;
const APP_ID = /^[a-z0-9]{8,64}$/;
const SECRET_TEXT = /^[\x21-\x7e]{16,256}$/;
const DISCORD_PATH = /^\/api\/webhooks\/\d{17,20}\/[A-Za-z0-9_-]{30,100}$/;
const HOOK_KEY = /^[A-Za-z0-9_-]{16,256}$/;
const SECRET_KEYS = ['logtoAppId', 'logtoAppSecret', 'databaseUrl', 'discordWebhookUrl', 'logtoHookSigningKey', 'smtpLogin', 'smtpKey'];
const SMTP_CREDENTIAL = /^[\x21-\x7e]{1,256}$/;

// Brevo's SMTP relay, port 587 with STARTTLS required, as Blast Mail
// (apps/blast/server/settings.js).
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
 * postgresql://ppi_it_panel:PASSWORD@HOST/logto. TLS with a certificate
 * check is always on (Node's own CA list); sslmode and sslrootcert in the
 * URL are ignored, because `pg` would read sslrootcert=system as a file.
 * Only the role ppi_it_panel is accepted (apps/sso/sql/it-panel.sql).
 */
export function databaseConfig(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('IT_PANEL_SECRET.databaseUrl is not a connection string');
  }
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.password || !database || database.includes('/')) {
    throw new Error('IT_PANEL_SECRET.databaseUrl must look like postgresql://ppi_it_panel:PASSWORD@HOST/DATABASE');
  }
  if (decodeURIComponent(url.username) !== 'ppi_it_panel') {
    throw new Error('IT_PANEL_SECRET.databaseUrl must use the role ppi_it_panel');
  }
  for (const key of url.searchParams.keys()) {
    if (!['sslmode', 'sslrootcert', 'channel_binding'].includes(key)) {
      throw new Error('IT_PANEL_SECRET.databaseUrl: only sslmode, sslrootcert and channel_binding may follow "?"');
    }
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const local = TEST_HOST.test(host);
  return {
    host,
    port: url.port ? Number(url.port) : 5432,
    user: 'ppi_it_panel',
    password: decodeURIComponent(url.password),
    database,
    // Test databases on this computer only may go without TLS.
    ssl: local && url.searchParams.get('sslmode') === 'disable' ? false : { rejectUnauthorized: true, servername: host },
  };
}

/**
 * A Discord channel webhook URL as Discord shows it:
 * https://discord.com/api/webhooks/ID/TOKEN. http:// and another host only
 * for a made-up .test host (the end-to-end tests' fake Discord).
 */
export function discordWebhookUrl(value) {
  const message = 'IT_PANEL_SECRET.discordWebhookUrl must be a Discord webhook URL (https://discord.com/api/webhooks/ID/TOKEN)';
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(message);
  }
  const real = url.protocol === 'https:' && url.host === 'discord.com';
  const test = url.protocol === 'http:' && TEST_HOST.test(url.hostname);
  if ((!real && !test) || url.href !== value || url.search || url.hash || url.username || url.password || !DISCORD_PATH.test(url.pathname)) {
    throw new Error(message);
  }
  return value;
}

/**
 * Where the approval email goes: Brevo in production. SMTP_HOST and SMTP_PORT
 * exist only for the tests' fake SMTP server and are refused for any real
 * host name.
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

export function loadSecret(text) {
  let data;
  try {
    data = JSON.parse(text ?? '');
  } catch {
    throw new Error('IT_PANEL_SECRET is not set or is not JSON');
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('IT_PANEL_SECRET must be a JSON object');
  const extra = Object.keys(data).filter((k) => !SECRET_KEYS.includes(k));
  if (extra.length) throw new Error(`IT_PANEL_SECRET has unknown keys: ${extra.join(', ')}`);
  if (!APP_ID.test(data.logtoAppId ?? '')) throw new Error('IT_PANEL_SECRET.logtoAppId must be the Logto machine-to-machine app ID');
  if (!SECRET_TEXT.test(data.logtoAppSecret ?? '')) throw new Error('IT_PANEL_SECRET.logtoAppSecret must be the app secret (16-256 printable characters)');
  if (Object.hasOwn(data, 'discordWebhookUrl') !== Object.hasOwn(data, 'logtoHookSigningKey')) {
    throw new Error('IT_PANEL_SECRET: discordWebhookUrl and logtoHookSigningKey go together (both or neither)');
  }
  let signupAlert = null;
  if (Object.hasOwn(data, 'discordWebhookUrl')) {
    if (typeof data.logtoHookSigningKey !== 'string' || !HOOK_KEY.test(data.logtoHookSigningKey)) {
      throw new Error('IT_PANEL_SECRET.logtoHookSigningKey must be the signing key of the Logto webhook (16-256 letters and digits)');
    }
    signupAlert = Object.freeze({ discordWebhookUrl: discordWebhookUrl(data.discordWebhookUrl), hookSigningKey: data.logtoHookSigningKey });
  }
  if (Object.hasOwn(data, 'smtpLogin') !== Object.hasOwn(data, 'smtpKey')) {
    throw new Error('IT_PANEL_SECRET: smtpLogin and smtpKey go together (both or neither)');
  }
  let smtpLogin = null;
  if (Object.hasOwn(data, 'smtpLogin')) {
    for (const key of ['smtpLogin', 'smtpKey']) {
      if (typeof data[key] !== 'string' || !SMTP_CREDENTIAL.test(data[key])) {
        throw new Error(`IT_PANEL_SECRET.${key} must be printable characters without spaces (1-256)`);
      }
    }
    smtpLogin = Object.freeze({ user: data.smtpLogin, pass: data.smtpKey });
  }
  return Object.freeze({
    m2mAppId: data.logtoAppId,
    m2mAppSecret: data.logtoAppSecret,
    database: Object.freeze(databaseConfig(data.databaseUrl)),
    signupAlert,
    smtpLogin,
  });
}

export function loadSettings(env = process.env) {
  const appId = env.LOGTO_APP_ID ?? '';
  if (!APP_ID.test(appId)) throw new Error('LOGTO_APP_ID must be the Logto application ID of "PPI IT" (8-64 lower-case letters and digits)');
  const port = Number(env.PORT ?? '8080');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a port number');
  const logtoEndpoint = checkOrigin('LOGTO_ENDPOINT', env.LOGTO_ENDPOINT);
  const { smtpLogin, ...secret } = loadSecret(env.IT_PANEL_SECRET);
  const smtpServer = smtpConfig(env);
  if (secret.m2mAppId === appId) throw new Error('IT_PANEL_SECRET.logtoAppId must be the machine-to-machine app, not "PPI IT"');
  return Object.freeze({
    port,
    logtoEndpoint,
    issuer: `${logtoEndpoint}/oidc`,
    jwksUrl: `${logtoEndpoint}/oidc/jwks`,
    appId,
    resource: checkResource('IT_API_RESOURCE', env.IT_API_RESOURCE),
    publicUrl: checkOrigin('PUBLIC_URL', env.PUBLIC_URL),
    platformUrl: checkOrigin('PLATFORM_URL', env.PLATFORM_URL),
    ...secret,
    smtp: smtpLogin && Object.freeze({ ...smtpServer, ...smtpLogin }),
  });
}
