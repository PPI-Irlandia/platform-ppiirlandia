// Makes data/cities.tsv, the city list of "Dari" and "Ke", from GeoNames
// (https://www.geonames.org, CC BY 4.0: the page credits it at the bottom).
//
// Every city in the world with 15,000 people or more (cities15000), plus
// every place in Ireland with 1,000 or more (cities1000), with the name of
// its region (admin1CodesASCII). Neighbourhoods and places that no longer
// exist are left out. The page shows the country name in Indonesian
// (Intl.DisplayNames), so only the two-letter code is kept.
//
// Download the three files into a new, empty folder of their own (the
// files are data from outside, never run), unzip the two zips there, then:
//
//   curl -fLO https://download.geonames.org/export/dump/cities15000.zip
//   curl -fLO https://download.geonames.org/export/dump/cities1000.zip
//   curl -fLO https://download.geonames.org/export/dump/admin1CodesASCII.txt
//   unzip cities15000.zip && unzip cities1000.zip
//   node apps/jastip/scripts/make-cities.mjs <that folder> > apps/jastip/data/cities.tsv
//
// Output: one city per line, tab-separated, most people first:
//   geonameid  name  asciiname  country  region  population

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const LEFT_OUT = new Set(['PPLX', 'PPLH', 'PPLQ', 'PPLW', 'PPLCH']);
const IRELAND = 'IE';

/** One field: no tabs, line breaks or other control characters. */
const clean = (text) => text.replace(/[\p{Cc}]/gu, ' ').replace(/\s+/g, ' ').trim();

function rows(file) {
  return readFileSync(file, 'utf8').split('\n').filter((line) => line !== '').map((line) => line.split('\t'));
}

export function makeCities(dir) {
  const regions = new Map();
  for (const [code, name] of rows(join(dir, 'admin1CodesASCII.txt'))) regions.set(code, clean(name));

  const cities = new Map();
  const add = (r) => {
    const id = Number(r[0]);
    const name = clean(r[1] ?? '');
    const country = r[8] ?? '';
    if (!Number.isInteger(id) || id <= 0 || name === '' || name.length > 200 || !/^[A-Z]{2}$/.test(country)) return;
    if (r[6] !== 'P' || LEFT_OUT.has(r[7])) return;
    cities.set(id, {
      id,
      name,
      ascii: clean(r[2] ?? '') || name,
      country,
      region: regions.get(`${country}.${r[10]}`) ?? '',
      population: Number(r[14]) || 0,
    });
  };
  for (const r of rows(join(dir, 'cities15000.txt'))) add(r);
  for (const r of rows(join(dir, 'cities1000.txt'))) if (r[8] === IRELAND) add(r);

  return [...cities.values()].sort((a, b) => b.population - a.population || a.id - b.id);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2];
  if (!dir) {
    process.stderr.write('usage: node make-cities.mjs <folder with cities15000.txt, cities1000.txt, admin1CodesASCII.txt>\n');
    process.exit(2);
  }
  const out = makeCities(dir).map((c) => [c.id, c.name, c.ascii, c.country, c.region, c.population].join('\t'));
  process.stdout.write(`${out.join('\n')}\n`);
}
