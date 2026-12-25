// Starts the PDF Tool's server. Settings come from environment variables
// (deploy/env.yaml plus PDF_APP_ID on the Cloud Run service in production,
// .env.example for local runs).

import { readFileSync } from 'node:fs';

import { loadAssets } from './assets.js';
import { createVerifier } from './auth.js';
import { loadDist } from './dist.js';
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
  };
  // assets/ui/ (design foundation) and assets/brand/ (logos); /assets/ in
  // the image. dist/ is built by "npm run build" (the Dockerfile does it).
  assets = new Map([
    ...loadAssets(new URL('../../assets/ui/', root), new URL('../../assets/brand/', root)),
    ...loadDist(new URL('dist/', root)),
  ]);
} catch (error) {
  // Setting and file names only: there are no secret values to leak.
  process.stderr.write(`ppi-pdf: cannot start: ${error.message}\n`);
  process.exit(1);
}

// Sign-in stays off until the admin sets PDF_APP_ID (docs/setup.md).
const verify = settings.appId ? createVerifier(settings) : null;
const server = startServer({ settings, verify, files, assets });
server.listen(settings.port, () => {
  logEvent('ready', { port: settings.port, signIn: verify !== null });
});

// Cloud Run sends SIGTERM before stopping an instance.
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
  server.closeAllConnections();
});
