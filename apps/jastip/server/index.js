// Starts Jastip Market's server. Settings come from environment variables
// (deploy/env.yaml, JASTIP_APP_ID and the secret JASTIP_CONFIG on the Cloud
// Run service in production, .env.example for local runs).

import { readFileSync } from 'node:fs';

import { loadAssets } from './assets.js';
import { createVerifiers } from './auth.js';
import { loadCities } from './cities.js';
import { createAlerts } from './discord.js';
import { createJastip } from './jastip.js';
import { logEvent, startServer } from './server.js';
import { loadSettings } from './settings.js';
import { SQL_ERRORS, createStore } from './store.js';

const root = new URL('../', import.meta.url);

let settings;
let files;
let assets;
let cities;
try {
  settings = loadSettings();
  files = {
    html: readFileSync(new URL('web/index.html', root)),
    css: readFileSync(new URL('web/style.css', root)),
    // Built by "npm run build" (the Dockerfile does it).
    js: readFileSync(new URL('dist/app.js', root)),
  };
  // assets/ui/ (design foundation) and assets/brand/ (logos); /assets/ in
  // the image (Dockerfile). web/icons/: the page's own icons. All checked by
  // server/assets.js.
  assets = loadAssets(new URL('../../assets/ui/', root), new URL('../../assets/brand/', root), new URL('web/icons/', root));
  // GeoNames (CC BY 4.0), made by scripts/make-cities.mjs.
  cities = loadCities(new URL('data/cities.tsv', root));
} catch (error) {
  // Setting and file names only, never a value (the secret included).
  process.stderr.write(`ppi-jastip: cannot start: ${error.message}\n`);
  process.exit(1);
}

const store = createStore(settings.database);
const jastip = createJastip({
  store,
  cities,
  notify: createAlerts({ url: settings.discordUrl, publicUrl: settings.publicUrl }),
  errors: SQL_ERRORS,
  log: logEvent,
});
// Sign-in stays off until the admin sets JASTIP_APP_ID (docs/setup.md).
const verify = settings.appId ? createVerifiers(settings) : null;
const server = startServer({ settings, verify, jastip, files, assets });
server.listen(settings.port, () => {
  logEvent('ready', { port: settings.port, signIn: verify !== null, cities: cities.size });
});

// Cloud Run sends SIGTERM before stopping an instance.
process.on('SIGTERM', () => {
  server.close(() => { store.end().finally(() => process.exit(0)); });
  server.closeAllConnections();
});
