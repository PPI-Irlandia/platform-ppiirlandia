// Packs several results ("Pisah PDF", "PDF ke PNG") into one ZIP, in the
// browser, with fflate. No compression: PDFs and PNGs are compressed
// already, and storing them is fast on a phone.

import { zipSync } from 'fflate';

/** `files`: [{ name, bytes }]. Same names get " (2)", " (3)"… */
export function makeZip(files, now = new Date()) {
  const entries = {};
  for (const { name, bytes } of files) {
    let unique = name;
    const dot = name.lastIndexOf('.');
    for (let n = 2; Object.hasOwn(entries, unique); n += 1) {
      unique = dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
    }
    entries[unique] = [bytes, { level: 0 }];
  }
  return zipSync(entries, { level: 0, mtime: now });
}
