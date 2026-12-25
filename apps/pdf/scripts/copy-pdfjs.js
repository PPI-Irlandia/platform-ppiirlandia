// Copies the pdf.js files the page loads at run time from node_modules into
// dist/pdfjs/ (part of "npm run build"): the worker, the JavaScript image
// decoders (no WebAssembly), the standard fonts, the character maps and
// their licences. The Dockerfile builds before it removes the build tools,
// so the image serves these copies from our own domain, never a CDN.

import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';

const from = new URL('../node_modules/pdfjs-dist/', import.meta.url);
const to = new URL('../dist/pdfjs/', import.meta.url);

/** [source in pdfjs-dist, target in dist/pdfjs] */
const FILES = [
  ['LICENSE', 'LICENSE'],
  ['build/pdf.worker.min.mjs', 'pdf.worker.min.mjs'],
  ['wasm/openjpeg_nowasm_fallback.js', 'wasm/openjpeg_nowasm_fallback.js'],
  ['wasm/jbig2_nowasm_fallback.js', 'wasm/jbig2_nowasm_fallback.js'],
  ['wasm/LICENSE_OPENJPEG', 'wasm/LICENSE_OPENJPEG'],
  ['wasm/LICENSE_PDFJS_OPENJPEG', 'wasm/LICENSE_PDFJS_OPENJPEG'],
  ['wasm/LICENSE_JBIG2', 'wasm/LICENSE_JBIG2'],
  ['wasm/LICENSE_PDFJS_JBIG2', 'wasm/LICENSE_PDFJS_JBIG2'],
];
/** Whole folders: [folder, which names] */
const FOLDERS = [
  ['standard_fonts/', /^(?:[A-Za-z0-9_-]+\.(?:pfb|ttf)|LICENSE_[A-Z]+)$/],
  ['cmaps/', /^(?:[A-Za-z0-9_-]+\.bcmap|LICENSE)$/],
];

rmSync(to, { recursive: true, force: true });
mkdirSync(new URL('wasm/', to), { recursive: true });
for (const [source, target] of FILES) copyFileSync(new URL(source, from), new URL(target, to));
let count = FILES.length;
for (const [folder, pattern] of FOLDERS) {
  mkdirSync(new URL(folder, to), { recursive: true });
  for (const name of readdirSync(new URL(folder, from)).filter((n) => pattern.test(n))) {
    copyFileSync(new URL(`${folder}${name}`, from), new URL(`${folder}${name}`, to));
    count += 1;
  }
}
process.stdout.write(`copied ${count} pdf.js files to dist/pdfjs/\n`);
