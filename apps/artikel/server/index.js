// Starts Tulis Artikel's server. Settings come from environment variables
// (deploy/env.yaml, ARTIKEL_APP_ID and the secret ARTIKEL_CONFIG on the
// Cloud Run service in production, .env.example for local runs).

import { readFileSync } from 'node:fs';

import { createArticles } from './articles.js';
import { loadAssets } from './assets.js';
import { createJobVerifier, createVerifiers } from './auth.js';
import { createAlerts } from './discord.js';
import { createStorage } from './gcs.js';
import { logEvent, startServer } from './server.js';
import { loadSettings } from './settings.js';
import { SQL_ERRORS, createStore } from './store.js';

const root = new URL('../', import.meta.url);

let settings;
let files;
let assets;
try {
  settings = loadSettings();
  files = {
    html: readFileSync(new URL('web/index.html', root)),
    css: readFileSync(new URL('web/style.css', root)),
    // Built by "npm run build" (the Dockerfile does it).
    js: readFileSync(new URL('dist/app.js', root)),
  };
  // assets/ui/ (design foundation) and assets/brand/ (logos); /assets/ in
  // the image (Dockerfile). web/icons/: the editor toolbar's icons. All
  // checked by server/assets.js.
  assets = loadAssets(new URL('../../assets/ui/', root), new URL('../../assets/brand/', root), new URL('web/icons/', root));
} catch (error) {
  // Setting and file names only, never a value (the secret included).
  process.stderr.write(`ppi-artikel: cannot start: ${error.message}\n`);
  process.exit(1);
}

const store = createStore(settings.database);
const articles = createArticles({
  store,
  storage: createStorage({ bucket: settings.bucket, apiUrl: settings.gcsApiUrl, metadataUrl: settings.metadataUrl }),
  notify: createAlerts({ url: settings.discordUrl, publicUrl: settings.publicUrl }),
  websiteLive: settings.websiteLive,
  errors: SQL_ERRORS,
  log: logEvent,
});
// Sign-in stays off until the admin sets ARTIKEL_APP_ID (docs/setup.md).
const verify = settings.appId ? createVerifiers(settings) : null;
const verifyJob = createJobVerifier(settings);
const server = startServer({ settings, verify, verifyJob, articles, files, assets });
server.listen(settings.port, () => {
  logEvent('ready', { port: settings.port, signIn: verify !== null, websiteLive: settings.websiteLive });
});

// Cloud Run sends SIGTERM before stopping an instance.
process.on('SIGTERM', () => {
  server.close(() => { store.end().finally(() => process.exit(0)); });
  server.closeAllConnections();
});
