// Starts the IT panel server. Settings come from environment variables
// (deploy/env.yaml and the secret IT_PANEL_SECRET in production,
// .env.example for local runs).

import { readFileSync } from 'node:fs';

import { createVerifier } from './auth.js';
import { LogtoAdmin } from './logto.js';
import { createPanel, universityDomains } from './panel.js';
import { logEvent, startServer } from './server.js';
import { loadSettings } from './settings.js';
import { createStore } from './store.js';

const root = new URL('../', import.meta.url);

let settings;
let files;
let domains;
try {
  settings = loadSettings();
  // Copied in at build time from apps/sso/docs/institutions.json (Dockerfile).
  domains = universityDomains(JSON.parse(readFileSync(new URL('config/institutions.json', root), 'utf8')));
  files = {
    html: readFileSync(new URL('web/index.html', root)),
    css: readFileSync(new URL('web/style.css', root)),
    // Built by "npm run build" (the Dockerfile does it).
    js: readFileSync(new URL('dist/app.js', root)),
  };
} catch (error) {
  // Setting and file names only: the messages never contain secret values.
  process.stderr.write(`ppi-it-panel: cannot start: ${error.message}\n`);
  process.exit(1);
}

const store = createStore(settings.database);
const logto = new LogtoAdmin({ endpoint: settings.logtoEndpoint, appId: settings.m2mAppId, appSecret: settings.m2mAppSecret });
const panel = createPanel({ verify: createVerifier(settings), logto, store, domains, log: logEvent });
const server = startServer({ settings, panel, files });
server.listen(settings.port, () => {
  logEvent('ready', { port: settings.port, domains: domains.length });
});

// Cloud Run sends SIGTERM before stopping an instance.
process.on('SIGTERM', () => {
  server.close(() => { store.end().finally(() => process.exit(0)); });
  server.closeAllConnections();
});
