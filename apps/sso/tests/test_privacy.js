// Checks that runtime/privacy.html shows the approved notice word for word
// (guardrail MEM-01). The approved text is docs/privacy-notice/v1.0.md, part A.
// Plain Node, no packages. Run: node apps/sso/tests/test_privacy.js
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ssoDir = path.join(__dirname, '..');
const NOTICE = path.join(ssoDir, 'docs', 'privacy-notice', 'v1.0.md');
const PAGE = path.join(ssoDir, 'runtime', 'privacy.html');

// Placeholders the IT lead has filled in (see the notice header).
const PLACEHOLDERS = { '[30]': '30' };

function noticeWords(markdown) {
  const start = markdown.indexOf('\n## A. ');
  const end = markdown.indexOf('\n---', start);
  assert.ok(start >= 0 && end > start, 'part A not found in the notice');
  const lines = markdown.slice(start, end).split('\n').slice(2); // skip the "## A." heading
  let text = lines
    .filter((line) => !/^\|[-|\s]+\|$/.test(line.trim())) // table separator row
    .map((line) => line.replace(/^#+\s+/, '').replace(/^-\s+/, ''))
    .join('\n');
  for (const [from, to] of Object.entries(PLACEHOLDERS)) text = text.split(from).join(to);
  text = text.replace(/\*\*/g, '').replace(/\|/g, ' ');
  return words(text);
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
  assert.ok(body, 'no <body> in privacy.html');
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

const markdown = fs.readFileSync(NOTICE, 'utf8');
const html = fs.readFileSync(PAGE, 'utf8');

const tests = {
  'page text matches part A of the approved notice word for word'() {
    const want = noticeWords(markdown);
    const got = pageWords(html);
    assert.ok(want.length > 500, `notice part A looks too short (${want.length} words)`);
    assert.strictEqual(firstDifference(want, got), '', 'privacy.html differs from the approved notice');
  },
  'page loads nothing from outside and runs no script'() {
    assert.doesNotMatch(html, /<script/i);
    assert.doesNotMatch(html, /<(link|img|iframe|object|embed|form)\b/i);
    assert.doesNotMatch(html, /@import|url\(/i);
    for (const [, url] of html.matchAll(/href="([^"]*)"/g)) {
      assert.ok(/^#[a-z0-9-]+$|^mailto:ppi\.irlandia@ppi\.id$|^https:\/\/www\.dataprotection\.ie$/.test(url), `unexpected link ${url}`);
    }
  },
  'page is Indonesian, mobile-friendly and has one anchor per section'() {
    assert.match(html, /<html lang="id">/);
    assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
    const sections = [...html.matchAll(/<section id="([a-z0-9-]+)">\s*<h2><a href="#([a-z0-9-]+)">(\d+)\. /g)];
    assert.deepStrictEqual(sections.map((m) => Number(m[3])), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    for (const m of sections) assert.strictEqual(m[1], m[2], `section ${m[3]} links to another anchor`);
    assert.strictEqual(new Set(sections.map((m) => m[1])).size, 10, 'anchors must be unique');
    for (const [, target] of html.matchAll(/href="#([a-z0-9-]+)"/g)) {
      assert.ok(sections.some((m) => m[1] === target), `link to missing anchor #${target}`);
    }
  },
  'every data table cell has a label for the phone layout'() {
    const cells = [...html.matchAll(/<td( data-label="([^"]+)")?>/g)];
    assert.strictEqual(cells.length, 32);
    const heads = [...html.matchAll(/<th scope="col">([^<]+)<\/th>/g)].map((m) => m[1]);
    cells.forEach((m, i) => assert.strictEqual(m[2], heads[i % heads.length], `cell ${i} label`));
  },
  'page fits one Cloud Run setting (render_env.sh)'() {
    assert.ok(Buffer.byteLength(html) <= 30000, 'privacy.html is over 30000 bytes');
    assert.doesNotMatch(html, /\t/, 'privacy.html must not contain tabs');
  },
  'a changed word is caught'() {
    const changed = html.replace('paling lama 30 hari', 'paling lama 60 hari');
    assert.notStrictEqual(changed, html);
    assert.notStrictEqual(firstDifference(noticeWords(markdown), pageWords(changed)), '');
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
