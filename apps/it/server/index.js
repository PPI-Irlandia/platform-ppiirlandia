// Starts the IT panel server. Settings come from environment variables
// (deploy/env.yaml and the secret IT_PANEL_SECRET in production,
// .env.example for local runs).

import { readFileSync } from 'node:fs';

import { createApprovalEmail } from './approval-email.js';
import { loadAssets } from './assets.js';
import { createVerifier } from './auth.js';
import { LogtoAdmin } from './logto.js';
import { createMailer } from './mailer.js';
import { createPanel, universityDomains, universityNames } from './panel.js';
import { logEvent, startServer } from './server.js';
import { loadSettings } from './settings.js';
import { createSignupAlert, verifierRoleId } from './signup-alert.js';
import { createStore } from './store.js';

const root = new URL('../', import.meta.url);

// The favicon is our own file, reviewed in pull requests. Second line of
// defence: an SVG without scripts, event handlers or outside references.
function plainSvg(body) {
  const svg = body.toString('utf8');
  if (body.length > 40_000 || !/^\s*<svg[\s>]/.test(svg) || /<script|<foreignobject|\son[a-z]+\s*=|href\s*=|url\s*\(|@import/i.test(svg)) {
    throw new Error('assets/brand/ppi-8bit-sky-blue.svg must be a plain SVG under 40000 bytes');
  }
  return body;
}

let settings;
let files;
let domains;
let officialNames;
let roleId;
let assets;
try {
  settings = loadSettings();
  // Copied in at build time from apps/sso/docs/institutions.json (Dockerfile).
  const institutions = JSON.parse(readFileSync(new URL('config/institutions.json', root), 'utf8'));
  domains = universityDomains(institutions);
  officialNames = universityNames(institutions);
  // Who the sign-up alert mentions in Discord (not a secret).
  roleId = verifierRoleId(JSON.parse(readFileSync(new URL('server/discord.json', root), 'utf8')));
  files = {
    html: readFileSync(new URL('web/index.html', root)),
    css: readFileSync(new URL('web/style.css', root)),
    // Built by "npm run build" (the Dockerfile does it).
    js: readFileSync(new URL('dist/app.js', root)),
    // assets/brand/ at the repo root; /assets/brand/ in the image (Dockerfile).
    favicon: plainSvg(readFileSync(new URL('../../assets/brand/ppi-8bit-sky-blue.svg', root))),
  };
  // assets/ui/ (design foundation) and the official logo; /assets/ui/ and
  // /assets/brand/ in the image (server/assets.js checks them).
  assets = loadAssets(new URL('../../assets/ui/', root), new URL('../../assets/brand/', root));
} catch (error) {
  // Setting and file names only: the messages never contain secret values.
  process.stderr.write(`ppi-it-panel: cannot start: ${error.message}\n`);
  process.exit(1);
}

const store = createStore(settings.database);
const logto = new LogtoAdmin({ endpoint: settings.logtoEndpoint, appId: settings.m2mAppId, appSecret: settings.m2mAppSecret });
// Without the SMTP login and key in the secret there is no mailer: approving
// works as always and the email shows as failed.
const approvalEmail = createApprovalEmail({ mailer: settings.smtp && createMailer(settings.smtp), store, log: logEvent });
const panel = createPanel({ verify: createVerifier(settings), logto, store, approvalEmail, domains, officialNames, log: logEvent });
// Only when the secret has the Discord webhook and the Logto signing key.
const signupAlert = settings.signupAlert && createSignupAlert({
  signingKey: settings.signupAlert.hookSigningKey,
  discordUrl: settings.signupAlert.discordWebhookUrl,
  roleId,
  panelUrl: settings.publicUrl,
  logto,
  store,
  log: logEvent,
});
const server = startServer({ settings, panel, files, assets, signupAlert });
server.listen(settings.port, () => {
  logEvent('ready', { port: settings.port, domains: domains.length, signupAlert: Boolean(signupAlert), approvalEmail: Boolean(settings.smtp) });
});

// Cloud Run sends SIGTERM before stopping an instance.
process.on('SIGTERM', () => {
  server.close(() => { store.end().finally(() => process.exit(0)); });
  server.closeAllConnections();
});
