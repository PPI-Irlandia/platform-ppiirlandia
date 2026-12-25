// Starts the tree app's server. Settings come from environment variables
// (deploy/env.yaml, TREE_APP_ID and the secret TREE_CONFIG on the Cloud Run
// service in production, .env.example for local runs).

import { readFileSync } from 'node:fs';

import { LOGOS } from '../web/rules.js';
import { loadAssets } from './assets.js';
import { createVerifier } from './auth.js';
import { createPages } from './pages.js';
import { createCache, logEvent, startServer } from './server.js';
import { loadSettings } from './settings.js';
import { createStore } from './store.js';

const root = new URL('../', import.meta.url);

let settings;
let files;
let assets;
try {
  settings = loadSettings();
  // assets/brand/ at the repo root; /assets/brand/ in the image (Dockerfile).
  const brand = (colour) => readFileSync(new URL(`../../assets/brand/ppi-8bit-${colour}.svg`, root));
  files = {
    html: readFileSync(new URL('web/index.html', root)),
    notFound: readFileSync(new URL('web/not-found.html', root)),
    css: readFileSync(new URL('web/style.css', root)),
    pageCss: readFileSync(new URL('web/page.css', root)),
    // Built by "npm run build" (the Dockerfile does it).
    js: readFileSync(new URL('dist/app.js', root)),
    logos: Object.fromEntries(['sky-blue', ...LOGOS].map((c) => [c, brand(c)])),
  };
  // assets/ui/ and the official logo, checked (server/assets.js).
  assets = loadAssets(new URL('../../assets/ui/', root), new URL('../../assets/brand/', root));
} catch (error) {
  // Setting and file names only, never a value (the secret included).
  process.stderr.write(`ppi-tree: cannot start: ${error.message}\n`);
  process.exit(1);
}

const store = createStore(settings.database);
const cache = createCache();
const pages = createPages({ store, ownHost: settings.publicHost, changed: (names) => cache.forget(names) });
const verify = settings.appId ? createVerifier(settings) : null;
const server = startServer({ settings, verify, store, pages, cache, files, assets });
server.listen(settings.port, () => {
  logEvent('ready', { port: settings.port, signIn: verify !== null });
});

// Cloud Run sends SIGTERM before stopping an instance.
process.on('SIGTERM', () => {
  server.close(() => { store.end().finally(() => process.exit(0)); });
  server.closeAllConnections();
});
