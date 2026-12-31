// Checks every published privacy notice version (guardrail MEM-01):
// - runtime/privacy/v<version>.html shows docs/privacy-notice/v<version>.md,
//   part A, word for word;
// - docs/privacy-notice/versions.json pins both files by SHA-256, so a
//   published version cannot change (CI also compares with main:
//   scripts/check_privacy_versions.sh);
// - the newest page lists every version in "Riwayat versi".
// Plain Node, no packages. Run: node apps/sso/tests/test_privacy.js
'use strict';

const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { gzipSync } = require('node:zlib');

const ssoDir = path.join(__dirname, '..');
const NOTICE_DIR = path.join(ssoDir, 'docs', 'privacy-notice');
const PAGE_DIR = path.join(ssoDir, 'runtime', 'privacy');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(NOTICE_DIR, 'versions.json'), 'utf8'));

const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const indonesianDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};

// Part A ends at the next "---" or at the notes for builders that follow the
// version history ("Banner on every archived …").
function partA(markdown) {
  const start = markdown.indexOf('\n## A. ');
  assert.ok(start >= 0, 'part A not found in the notice');
  const ends = ['\n---', '\nBanner on every', '\nVersioning rules']
    .map((marker) => markdown.indexOf(marker, start))
    .filter((i) => i > start);
  assert.ok(ends.length, 'end of part A not found in the notice');
  return markdown.slice(start, Math.min(...ends)).split('\n').slice(2); // skip the "## A." heading
}

function noticeWords(markdown, placeholders) {
  let text = partA(markdown)
    .filter((line) => !/^\|[-|\s]+\|$/.test(line.trim())) // table separator row
    .map((line) => line.replace(/^#+\s+/, '').replace(/^-\s+/, ''))
    .join('\n');
  for (const [from, to] of Object.entries(placeholders)) text = text.split(from).join(to);
  text = text.replace(/\*\*/g, '').replace(/\|/g, ' ');
  return words(text);
}

// Table body cells in part A: every table row minus each table's header row.
function noticeTableCells(markdown) {
  let cells = 0;
  let header = true;
  for (const line of partA(markdown)) {
    const row = line.trim();
    if (!row.startsWith('|')) {
      header = true;
      continue;
    }
    if (/^\|[-|\s]+\|$/.test(row)) continue;
    if (header) header = false;
    else cells += row.split('|').length - 2;
  }
  return cells;
}

function decode(text) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, ref) => {
    if (ref[0] === '#') {
      const code = ref[1].toLowerCase() === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return String.fromCodePoint(code);
    }
    if (!(ref.toLowerCase() in named)) throw new Error(`unknown entity ${all}`);
    return named[ref.toLowerCase()];
  });
}

function pageWords(html) {
  const body = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  assert.ok(body, 'no <body> in the page');
  const text = body[1]
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/?(a|strong|em|b|i|span)\b[^>]*>/gi, '') // inline tags join words
    .replace(/<[^>]+>/g, ' '); // block tags and <br> separate them
  return words(decode(text));
}

function words(text) {
  return text.split(/\s+/).filter(Boolean);
}

function firstDifference(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    if (a[i] !== b[i]) {
      return `word ${i}: notice has ${JSON.stringify(a.slice(i, i + 6).join(' '))}, `
        + `page has ${JSON.stringify(b.slice(i, i + 6).join(' '))}`;
    }
  }
  return '';
}

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
const compareVersions = (a, b) => {
  const [a1, a2] = a.split('.').map(Number);
  const [b1, b2] = b.split('.').map(Number);
  return a1 - b1 || a2 - b2;
};

const versions = MANIFEST.map((entry) => {
  const noticeFile = path.join(NOTICE_DIR, `v${entry.version}.md`);
  const pageFile = path.join(PAGE_DIR, `v${entry.version}.html`);
  return {
    ...entry,
    noticeBytes: fs.readFileSync(noticeFile),
    pageBytes: fs.readFileSync(pageFile),
    markdown: fs.readFileSync(noticeFile, 'utf8'),
    html: fs.readFileSync(pageFile, 'utf8'),
  };
});
const newest = versions[versions.length - 1];
const known = new Set(versions.map((v) => v.version));

const tests = {
  'versions.json lists each version once, in order, with valid dates'() {
    assert.ok(versions.length >= 1);
    versions.forEach((v, i) => {
      assert.match(v.version, /^[1-9]\d*\.(0|[1-9]\d*)$/, `version ${v.version}`);
      assert.match(v.effective, /^\d{4}-\d{2}-\d{2}$/, `effective date of ${v.version}`);
      assert.ok(!Number.isNaN(Date.parse(`${v.effective}T00:00:00Z`)), `effective date of ${v.version}`);
      if (i > 0) {
        assert.ok(compareVersions(versions[i - 1].version, v.version) < 0, `${v.version} must come after ${versions[i - 1].version}`);
        assert.ok(versions[i - 1].effective <= v.effective, `${v.version} starts before ${versions[i - 1].version}`);
      }
    });
  },
  'every notice and page file belongs to a listed version'() {
    const want = [...known].map((v) => `v${v}.md`).concat('versions.json').sort();
    assert.deepStrictEqual(fs.readdirSync(NOTICE_DIR).sort(), want);
    assert.deepStrictEqual(fs.readdirSync(PAGE_DIR).sort(), [...known].map((v) => `v${v}.html`).sort());
  },
  'published files match their pinned SHA-256 (old versions never change)'() {
    for (const v of versions) {
      assert.strictEqual(sha256(v.noticeBytes), v.notice_sha256, `docs/privacy-notice/v${v.version}.md changed`);
      assert.strictEqual(sha256(v.pageBytes), v.page_sha256, `runtime/privacy/v${v.version}.html changed`);
    }
  },
  'each page matches part A of its notice word for word'() {
    for (const v of versions) {
      for (const placeholder of Object.keys(v.placeholders)) {
        assert.ok(v.markdown.includes(placeholder), `${v.version}: placeholder ${placeholder} not in the notice`);
      }
      const want = noticeWords(v.markdown, v.placeholders);
      assert.ok(want.length > 500, `${v.version}: notice part A looks too short (${want.length} words)`);
      assert.strictEqual(firstDifference(want, pageWords(v.html)), '', `v${v.version}.html differs from the approved notice`);
    }
  },
  'each page names its own version'() {
    for (const v of versions) {
      assert.match(v.html, new RegExp(`<p class="subtitle">[^<]* Versi ${v.version.replace('.', '\\.')}</p>`), v.version);
    }
  },
  'pages load nothing from outside and run no script'() {
    for (const { version, html } of versions) {
      assert.doesNotMatch(html, /<script/i, version);
      assert.doesNotMatch(html, /<(link|img|iframe|object|embed|form)\b/i, version);
      assert.doesNotMatch(html, /@import|url\(/i, version);
      assert.doesNotMatch(html, /\son[a-z]+=/i, `${version}: event handler attribute`);
      for (const [, url] of html.matchAll(/href="([^"]*)"/g)) {
        const page = /^\/ppi\/privacy\/v(\d+\.\d+)$/.exec(url);
        if (page) {
          assert.ok(known.has(page[1]), `${version}: link to unknown version ${url}`);
          continue;
        }
        assert.ok(/^#[a-z0-9-]+$|^mailto:ppi\.irlandia@ppi\.id$|^https:\/\/www\.dataprotection\.ie$/.test(url), `${version}: unexpected link ${url}`);
      }
    }
  },
  'pages are Indonesian, mobile-friendly and have one anchor per section'() {
    for (const { version, html } of versions) {
      assert.match(html, /<html lang="id">/, version);
      assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/, version);
      const sections = [...html.matchAll(/<section id="([a-z0-9-]+)">\s*<h2><a href="#([a-z0-9-]+)">/g)];
      assert.strictEqual(sections.length, [...html.matchAll(/<section\b/g)].length, `${version}: every section starts with a linked heading`);
      for (const m of sections) assert.strictEqual(m[1], m[2], `${version}: section ${m[1]} links to another anchor`);
      assert.strictEqual(new Set(sections.map((m) => m[1])).size, sections.length, `${version}: anchors must be unique`);
      const numbered = [...html.matchAll(/<h2><a href="#[a-z0-9-]+">(\d+)\. /g)].map((m) => Number(m[1]));
      assert.deepStrictEqual(numbered, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], version);
      for (const [, target] of html.matchAll(/href="#([a-z0-9-]+)"/g)) {
        assert.ok(sections.some((m) => m[1] === target), `${version}: link to missing anchor #${target}`);
      }
    }
  },
  'every table cell has its column label for the phone layout'() {
    for (const { version, html, markdown } of versions) {
      let cells = 0;
      for (const [table] of html.matchAll(/<table>[\s\S]*?<\/table>/g)) {
        const heads = [...table.matchAll(/<th scope="col">([^<]+)<\/th>/g)].map((m) => m[1]);
        for (const [row] of table.matchAll(/<tr>(?:(?!<\/tr>)[\s\S])*<td[\s\S]*?<\/tr>/g)) {
          const labels = [...row.matchAll(/<td( data-label="([^"]+)")?>/g)].map((m) => m[2]);
          assert.deepStrictEqual(labels, heads, `${version}: row labels`);
          cells += labels.length;
        }
      }
      assert.strictEqual(cells, [...html.matchAll(/<td\b/g)].length, `${version}: cells outside a table row`);
      assert.strictEqual(cells, noticeTableCells(markdown), `${version}: table cells in page and notice`);
    }
  },
  'the newest page lists every version in Riwayat versi'() {
    const history = newest.html.match(/<section id="riwayat-versi">[\s\S]*?<\/section>/);
    assert.ok(history, 'newest page has no Riwayat versi section');
    const rows = [...history[0].matchAll(/<tr><td data-label="Versi"><a href="\/ppi\/privacy\/v([^"]+)">([^<]+)<\/a><\/td><td data-label="Berlaku sejak">([^<]+)<\/td>/g)]
      .map((m) => ({ link: m[1], version: m[2], effective: m[3] }));
    const want = [...versions].reverse().map((v) => ({ link: v.version, version: v.version, effective: indonesianDate(v.effective) }));
    assert.deepStrictEqual(rows, want);
  },
  'pages fit one Cloud Run setting each (render_env.sh)'() {
    for (const { version, pageBytes } of versions) {
      const setting = gzipSync(pageBytes, { level: 9 }).toString('base64');
      assert.ok(setting.length <= 30000, `v${version}.html is over 30000 characters compressed`);
    }
  },
  'a changed word is caught'() {
    for (const v of versions) {
      const changed = v.html.replace('paling lama 30 hari', 'paling lama 60 hari');
      assert.notStrictEqual(changed, v.html, v.version);
      assert.notStrictEqual(firstDifference(noticeWords(v.markdown, v.placeholders), pageWords(changed)), '', v.version);
    }
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${err.message}`);
  }
}
if (failed) {
  console.log(`${failed} test(s) failed`);
  process.exit(1);
}
console.log('all privacy page tests passed');
