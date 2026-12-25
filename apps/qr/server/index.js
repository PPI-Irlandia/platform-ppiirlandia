// Starts the QR app's server. Settings come from environment variables
// (deploy/env.yaml plus QR_APP_ID on the Cloud Run service in production,
// .env.example for local runs).

import { readFileSync } from 'node:fs';

import { loadAssets } from './assets.js';
import { createVerifier } from './auth.js';
import { loadBrand } from './brand.js';
import { logEvent, startServer } from './server.js';
import { loadSettings } from './settings.js';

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
    // assets/brand/ at the repo root; /assets/brand/ in the image (Dockerfile).
    brand: loadBrand(new URL('../../assets/brand/', root)),
  };
  // assets/ui/ (design foundation) and the official logo; /assets/ui/ in the image.
  assets = loadAssets(new URL('../../assets/ui/', root), new URL('../../assets/brand/', root));
} catch (error) {
  // Setting and file names only: there are no secret values to leak.
  process.stderr.write(`ppi-qr: cannot start: ${error.message}\n`);
  process.exit(1);
}

const server = startServer({ settings, verify: createVerifier(settings), files, assets });
server.listen(settings.port, () => {
  logEvent('ready', { port: settings.port, logos: files.brand.size });
});

// Cloud Run sends SIGTERM before stopping an instance.
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
  server.closeAllConnections();
});
