// Starts the dashboard server. Settings come from environment variables
// (deploy/env.yaml in production, .env.example for local runs).

import { readFileSync } from 'node:fs';

import { loadApps } from './apps.js';
import { loadAssets } from './assets.js';
import { loadBrand } from './brand.js';
import { createVerifier } from './auth.js';
import { logEvent, startServer } from './server.js';
import { loadSettings } from './settings.js';

const root = new URL('../', import.meta.url);

let settings;
let apps;
let files;
let brand;
let assets;
try {
  settings = loadSettings();
  apps = loadApps(new URL('config/apps.json', root), new URL('web/icons/', root));
  // assets/brand/ at the repo root; /assets/brand/ in the image.
  brand = loadBrand(new URL('../../assets/brand/', root));
  // assets/ui/ (design foundation) and the official logo; /assets/ui/ in the image.
  assets = loadAssets(new URL('../../assets/ui/', root), new URL('../../assets/brand/', root));
  files = {
    html: readFileSync(new URL('web/index.html', root)),
    css: readFileSync(new URL('web/style.css', root)),
    // Built by "npm run build" (the Dockerfile does it).
    js: readFileSync(new URL('dist/app.js', root)),
    accountHtml: readFileSync(new URL('web/akun.html', root)),
    accountJs: readFileSync(new URL('dist/akun.js', root)),
  };
} catch (error) {
  // Settings and file names only; no secrets exist in this service.
  process.stderr.write(`ppi-platform: cannot start: ${error.message}\n`);
  process.exit(1);
}

const server = startServer({ settings, apps, verify: createVerifier(settings), files, brand, assets });
server.listen(settings.port, () => {
  logEvent('ready', { port: settings.port, apps: apps.length });
});

// Cloud Run sends SIGTERM before stopping an instance.
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
  server.closeAllConnections();
});
