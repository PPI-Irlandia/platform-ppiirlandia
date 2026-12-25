// Starts the link shortener's server. Settings come from environment
// variables (deploy/env.yaml, SHORTLINK_APP_ID and the secret
// SHORTLINK_CONFIG on the Cloud Run service in production, .env.example for
// local runs).

import { readFileSync } from 'node:fs';

import { loadAssets } from './assets.js';
import { createVerifier } from './auth.js';
import { createLinks } from './links.js';
import { logEvent, startServer } from './server.js';
import { loadSettings } from './settings.js';
import { createStore } from './store.js';

const root = new URL('../', import.meta.url);

let settings;
let files;
let assets;
try {
  settings = loadSettings();
  files = {
    html: readFileSync(new URL('web/index.html', root)),
    notFound: readFileSync(new URL('web/not-found.html', root)),
    css: readFileSync(new URL('web/style.css', root)),
    // Built by "npm run build" (the Dockerfile does it).
    js: readFileSync(new URL('dist/app.js', root)),
    // assets/brand/ at the repo root; /assets/brand/ in the image (Dockerfile).
    favicon: readFileSync(new URL('../../assets/brand/ppi-8bit-sky-blue.svg', root)),
  };
  // The shared design files and the official logo (assets/ui/ and
  // assets/brand/ at the repo root; /assets/ in the image). A missing or
  // changed file stops the start (server/assets.js).
  assets = loadAssets(new URL('../../assets/ui/', root), new URL('../../assets/brand/', root));
} catch (error) {
  // Setting and file names only, never a value (the secret included).
  process.stderr.write(`ppi-shortlink: cannot start: ${error.message}\n`);
  process.exit(1);
}

const store = createStore(settings.database);
const links = createLinks({ store, ownHost: settings.publicHost });
const verify = settings.appId ? createVerifier(settings) : null;
const server = startServer({ settings, verify, store, links, files, assets });
server.listen(settings.port, () => {
  logEvent('ready', { port: settings.port, signIn: verify !== null });
});

// Cloud Run sends SIGTERM before stopping an instance.
process.on('SIGTERM', () => {
  server.close(() => { store.end().finally(() => process.exit(0)); });
  server.closeAllConnections();
});
