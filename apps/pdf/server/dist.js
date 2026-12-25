// Loads the built page files from dist/ (made by "npm run build": esbuild
// and scripts/copy-pdfjs.js) into memory at start:
//
//   /app.js                          the page script (web/main.js)
//   /chunks/<name>-<HASH>.js         parts of it loaded only when a tool
//                                    needs them (pdf-lib, pdf.js, fflate)
//   /pdfjs/pdf.worker.min.mjs        pdf.js's web worker (reads PDFs for
//                                    thumbnails and PNG)
//   /pdfjs/wasm/<name>.js            pdf.js's JavaScript image decoders for
//                                    JPEG 2000 and JBIG2 (no WebAssembly)
//   /pdfjs/standard_fonts/<name>     the 14 standard PDF fonts
//   /pdfjs/cmaps/<name>.bcmap        character maps for Asian fonts
//
// Like server/assets.js, the server maps each exact URL to a file read here,
// never a request path to a file name (SEC-04): only names matching the
// strict patterns below are loaded, and anything else in dist/ is ignored.
// A missing worker, decoder or page script stops the server at start.

import { readdirSync, readFileSync } from 'node:fs';

const JS = 'text/javascript; charset=utf-8';
const BINARY = 'application/octet-stream';
// The page script, the worker and the decoders are always checked, so a
// deploy shows at once. Chunk names carry a hash of their content, so a
// changed chunk gets a new name. Fonts and character maps change only with
// a pdf.js upgrade.
const SHORT = 'no-cache';
const HASHED = 'public, max-age=31536000, immutable';
const LONG = 'public, max-age=86400';

const CHUNK = /^[a-z0-9_-]{1,40}-[A-Z0-9]{8}\.js$/i;
const FONT = /^[A-Za-z0-9_-]{1,40}\.(?:pfb|ttf)$/;
const CMAP = /^[A-Za-z0-9_-]{1,40}\.bcmap$/;
export const DECODERS = Object.freeze(['openjpeg_nowasm_fallback.js', 'jbig2_nowasm_fallback.js']);
export const WORKER = 'pdf.worker.min.mjs';

/**
 * `list(dir)` returns the file names in dist/<dir> (or [] if missing) and
 * `read(path)` returns dist/<path> as a Buffer (or throws). Returns a Map of
 * URL path to { type, body, cache, headers }.
 */
export function checkDist(list, read) {
  const files = new Map();
  const add = (path, file, type, cache) => {
    let body;
    try {
      body = read(file);
    } catch {
      throw new Error(`dist/${file} is missing; run "npm run build"`);
    }
    files.set(path, Object.freeze({ type, body, cache, headers: {} }));
  };
  add('/app.js', 'app.js', JS, SHORT);
  for (const name of list('chunks')) {
    if (CHUNK.test(name)) add(`/chunks/${name}`, `chunks/${name}`, JS, HASHED);
  }
  add(`/pdfjs/${WORKER}`, `pdfjs/${WORKER}`, JS, SHORT);
  for (const name of DECODERS) add(`/pdfjs/wasm/${name}`, `pdfjs/wasm/${name}`, JS, SHORT);
  const fonts = list('pdfjs/standard_fonts').filter((name) => FONT.test(name));
  const cmaps = list('pdfjs/cmaps').filter((name) => CMAP.test(name));
  if (fonts.length === 0 || cmaps.length === 0) throw new Error('dist/pdfjs has no fonts or character maps; run "npm run build"');
  for (const name of fonts) add(`/pdfjs/standard_fonts/${name}`, `pdfjs/standard_fonts/${name}`, BINARY, LONG);
  for (const name of cmaps) add(`/pdfjs/cmaps/${name}`, `pdfjs/cmaps/${name}`, BINARY, LONG);
  return files;
}

export function loadDist(dir) {
  return checkDist(
    (sub) => {
      try {
        return readdirSync(new URL(`${sub}/`, dir));
      } catch {
        return [];
      }
    },
    (path) => readFileSync(new URL(path, dir)),
  );
}
