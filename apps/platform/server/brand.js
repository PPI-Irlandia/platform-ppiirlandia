// Loads and checks the PPI logo files the dashboard serves at
// /brand/<name>.svg (the list is BRAND_FILES in web/tiles.js). They come from
// assets/brand/ at the repo root: in the image the Dockerfile copies them to
// /assets/brand/, the same path relative to the app folder as in the repo.
// The server refuses to start if a file is missing or unsafe, so a bad pull
// request fails in CI, not in production.

import { readFileSync } from 'node:fs';

import { BRAND_FILES } from '../web/tiles.js';
import { UNSAFE_SVG } from './apps.js';

const MAX_BRAND_BYTES = 40_000;

/** `readFile(name)` returns assets/brand/<name>.svg as a Buffer (or throws). */
export function checkBrand(readFile) {
  const files = new Map();
  for (const name of BRAND_FILES) {
    let body;
    try {
      body = readFile(name);
    } catch {
      throw new Error(`brand file ${name}.svg is missing`);
    }
    const text = body.toString('utf8');
    if (body.length > MAX_BRAND_BYTES || !/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/.test(text) || UNSAFE_SVG.test(text)) {
      throw new Error(`brand file ${name}.svg must be a plain SVG under ${MAX_BRAND_BYTES} bytes without scripts or external references`);
    }
    files.set(name, body);
  }
  return files;
}

export function loadBrand(dir) {
  return checkBrand((name) => readFileSync(new URL(`${name}.svg`, dir)));
}
