// Loads and checks the PPI 8-bit logo files the QR app serves at
// /brand/<name>.svg: the favicon (sky-blue) and the 10 QR logo colours
// (web/logo.js). They come from assets/brand/ at the repo root; in the image
// the Dockerfile copies them to /assets/brand/, the same path relative to the
// app folder as in the repo.
//
// Each file must pass parseLogo() (web/logo.js), the same strict check the
// page runs: only plain squares, no scripts, links or anything else. A bad or
// missing file stops the server at start, so a bad pull request fails in CI,
// not in production.

import { readFileSync } from 'node:fs';

import { COLOURS, FAVICON, logoName, parseLogo } from '../web/logo.js';

export const BRAND_FILES = Object.freeze([FAVICON, ...COLOURS.map(logoName)]);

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
    try {
      parseLogo(body.toString('utf8'));
    } catch (error) {
      throw new Error(`brand file ${name}.svg is not a plain 64 x 64 logo: ${error.message}`);
    }
    files.set(name, body);
  }
  return files;
}

export function loadBrand(dir) {
  return checkBrand((name) => readFileSync(new URL(`${name}.svg`, dir)));
}
