// Settings and the one secret: refused when missing or unsafe, and the error
// never shows the secret. Made-up values only.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { databaseConfig, loadSettings } from '../../server/settings.js';

const PASSWORD = 'fake-password-123456';
const secret = (over = {}) => JSON.stringify({
  logtoAppId: 'fakem2mapp0001',
  logtoAppSecret: 'fake-m2m-secret-0123456789',
  databaseUrl: `postgresql://ppi_it_panel:${PASSWORD}@db.example.com/logto?sslmode=verify-full&sslrootcert=system`,
  ...over,
});
const env = (over = {}) => ({
  LOGTO_APP_ID: 'fakeitapp0001',
  LOGTO_ENDPOINT: 'https://sso.example.com',
  IT_API_RESOURCE: 'https://it.example.com/api',
  PUBLIC_URL: 'https://it.example.com',
  PLATFORM_URL: 'https://platform.example.com',
  IT_PANEL_SECRET: secret(),
  ...over,
});

test('good settings load, TLS with certificate check forced', () => {
  const s = loadSettings(env());
  assert.equal(s.issuer, 'https://sso.example.com/oidc');
  assert.equal(s.m2mAppId, 'fakem2mapp0001');
  assert.deepEqual(s.database, { host: 'db.example.com', port: 5432, user: 'ppi_it_panel', password: PASSWORD, database: 'logto', ssl: { rejectUnauthorized: true, servername: 'db.example.com' } });
});

test('missing or unsafe values are refused without showing the secret', () => {
  const bad = [
    { LOGTO_APP_ID: '' },
    { LOGTO_ENDPOINT: 'http://sso.example.com' },
    { PUBLIC_URL: 'https://it.example.com/path' },
    { IT_API_RESOURCE: 'https://it.example.com/api?x=1' },
    { IT_PANEL_SECRET: undefined },
    { IT_PANEL_SECRET: '[]' },
    { IT_PANEL_SECRET: secret({ extra: 1 }) },
    { IT_PANEL_SECRET: secret({ logtoAppId: 'fakeitapp0001' }) },
    { IT_PANEL_SECRET: secret({ logtoAppSecret: 'short' }) },
    { IT_PANEL_SECRET: secret({ databaseUrl: `postgresql://logto:${PASSWORD}@db.example.com/logto` }) },
    { IT_PANEL_SECRET: secret({ databaseUrl: `postgresql://ppi_it_panel:${PASSWORD}@db.example.com/logto?options=-c%20role%3Dlogto` }) },
    { IT_PANEL_SECRET: secret({ databaseUrl: 'not a url' }) },
  ];
  for (const over of bad) {
    assert.throws(() => loadSettings(env(over)), (e) => !e.message.includes(PASSWORD) && !e.message.includes('fake-m2m-secret'), JSON.stringify(Object.keys(over)));
  }
});

test('a database without TLS only on a test host', () => {
  assert.equal(databaseConfig(`postgresql://ppi_it_panel:${PASSWORD}@localhost/logto?sslmode=disable`).ssl, false);
  assert.notEqual(databaseConfig(`postgresql://ppi_it_panel:${PASSWORD}@db.example.com/logto?sslmode=disable`).ssl, false);
});

test('the sign-up alert: optional, both keys or neither, a real Discord webhook URL', () => {
  const HOOK = 'fakeHookSigningKey0123456789abcd';
  const TOKEN = 'fake-token-abcdefghijklmnopqrstuvwxyz0123';
  const DISCORD = `https://discord.com/api/webhooks/123456789012345678/${TOKEN}`;
  assert.equal(loadSettings(env()).signupAlert, null);
  assert.deepEqual(loadSettings(env({ IT_PANEL_SECRET: secret({ discordWebhookUrl: DISCORD, logtoHookSigningKey: HOOK }) })).signupAlert,
    { discordWebhookUrl: DISCORD, hookSigningKey: HOOK });
  // The end-to-end tests' fake Discord.
  assert.equal(loadSettings(env({ IT_PANEL_SECRET: secret({ discordWebhookUrl: `http://discord.test:8080/api/webhooks/123456789012345678/${TOKEN}`, logtoHookSigningKey: HOOK }) })).signupAlert.discordWebhookUrl,
    `http://discord.test:8080/api/webhooks/123456789012345678/${TOKEN}`);
  const bad = [
    { discordWebhookUrl: DISCORD },
    { logtoHookSigningKey: HOOK },
    { discordWebhookUrl: DISCORD, logtoHookSigningKey: 'short' },
    { discordWebhookUrl: DISCORD, logtoHookSigningKey: 12345678901234567890 },
    { discordWebhookUrl: DISCORD, logtoHookSigningKey: `${HOOK} with spaces` },
    { discordWebhookUrl: `http://discord.com/api/webhooks/123456789012345678/${TOKEN}`, logtoHookSigningKey: HOOK },
    { discordWebhookUrl: `https://evil.example.com/api/webhooks/123456789012345678/${TOKEN}`, logtoHookSigningKey: HOOK },
    { discordWebhookUrl: `https://discord.com.evil.example.com/api/webhooks/123456789012345678/${TOKEN}`, logtoHookSigningKey: HOOK },
    { discordWebhookUrl: `https://discord.com/api/webhooks/123456789012345678/${TOKEN}?wait=true`, logtoHookSigningKey: HOOK },
    { discordWebhookUrl: `https://discord.com/api/webhooks/123456789012345678/${TOKEN}/slack`, logtoHookSigningKey: HOOK },
    { discordWebhookUrl: `https://user@discord.com/api/webhooks/123456789012345678/${TOKEN}`, logtoHookSigningKey: HOOK },
    { discordWebhookUrl: `https://discord.com:8443/api/webhooks/123456789012345678/${TOKEN}`, logtoHookSigningKey: HOOK },
    { discordWebhookUrl: 'https://discord.com/api/webhooks/123/x', logtoHookSigningKey: HOOK },
    { discordWebhookUrl: null, logtoHookSigningKey: HOOK },
  ];
  for (const over of bad) {
    assert.throws(() => loadSettings(env({ IT_PANEL_SECRET: secret(over) })),
      (e) => !e.message.includes(TOKEN) && !e.message.includes(HOOK) && /IT_PANEL_SECRET/.test(e.message), JSON.stringify(over));
  }
});

test('the approval email: optional, both SMTP keys or neither; Brevo with TLS unless a test host', () => {
  const KEY = 'fake-smtp-key-0123456789';
  const LOGIN = 'fake-login@smtp-brevo.example';
  assert.equal(loadSettings(env()).smtp, null);
  const good = loadSettings(env({ IT_PANEL_SECRET: secret({ smtpLogin: LOGIN, smtpKey: KEY }) }));
  assert.deepEqual(good.smtp, { host: 'smtp-relay.brevo.com', port: 587, requireTLS: true, user: LOGIN, pass: KEY });
  assert.ok(!('smtpLogin' in good));
  const fake = loadSettings(env({ IT_PANEL_SECRET: secret({ smtpLogin: LOGIN, smtpKey: KEY }), SMTP_HOST: 'smtp.test', SMTP_PORT: '2525' }));
  assert.deepEqual([fake.smtp.host, fake.smtp.port, fake.smtp.requireTLS], ['smtp.test', 2525, false]);
  for (const over of [
    { smtpLogin: LOGIN }, { smtpKey: KEY }, { smtpLogin: '', smtpKey: KEY }, { smtpLogin: LOGIN, smtpKey: '' }, { smtpLogin: LOGIN, smtpKey: null },
    { smtpLogin: `${LOGIN} x`, smtpKey: KEY }, { smtpLogin: LOGIN, smtpKey: `${KEY}\n` }, { smtpLogin: LOGIN, smtpKey: 'x'.repeat(257) },
  ]) {
    assert.throws(() => loadSettings(env({ IT_PANEL_SECRET: secret(over) })),
      (e) => !e.message.includes(KEY) && !e.message.includes(LOGIN) && /IT_PANEL_SECRET/.test(e.message), JSON.stringify(over));
  }
  for (const over of [{ SMTP_HOST: 'smtp.example.com', SMTP_PORT: '587' }, { SMTP_PORT: '2525' }, { SMTP_HOST: 'smtp.test' }, { SMTP_HOST: 'smtp.test', SMTP_PORT: '0' }]) {
    assert.throws(() => loadSettings(env(over)), /SMTP_/, JSON.stringify(over));
  }
});
