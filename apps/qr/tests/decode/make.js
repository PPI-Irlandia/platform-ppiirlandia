// Writes the QR code SVG files that CI decodes with zbar (a different
// decoder from the unit tests'): every logo colour and the code without a
// logo ("none"), with the shortest and the longest allowed link. tests/decode/check.sh turns each SVG into a PNG
// (rsvg-convert) and checks that zbarimg reads exactly the link.
//
// Output: tests/decode/out/<colour|none>-<short|long>.svg and a .txt file with
// the link each one must read as. Made-up links only.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

import { checkLink, MAX_LINK } from '../../web/link.js';
import { COLOURS, parseLogo } from '../../web/logo.js';
import { buildQr, toSvg } from '../../web/qr.js';

const out = new URL('out/', import.meta.url);
rmSync(out, { recursive: true, force: true });
mkdirSync(out);

const LINKS = {
  short: 'https://ppiirlandia.com/',
  long: `https://example.com/acara?kode=${'Ab3-'.repeat(MAX_LINK)}`.slice(0, MAX_LINK),
};

let count = 0;
for (const colour of [...COLOURS, 'none']) {
  const logo = colour === 'none' ? null : parseLogo(readFileSync(new URL(`../../../../assets/brand/ppi-8bit-${colour}.svg`, import.meta.url), 'utf8'));
  for (const [kind, link] of Object.entries(LINKS)) {
    const checked = checkLink(link);
    if (!checked.ok || checked.link !== link) throw new Error(`test link ${kind} is not a valid link`);
    writeFileSync(new URL(`${colour}-${kind}.svg`, out), toSvg(buildQr(link, logo), checked.domain));
    writeFileSync(new URL(`${colour}-${kind}.txt`, out), link);
    count += 1;
  }
}
process.stdout.write(`wrote ${count} QR codes (${COLOURS.length} colours + no logo, x ${Object.keys(LINKS).length} links)\n`);
