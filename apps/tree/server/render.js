// The public page at /<name>, built on the server as plain HTML: no
// JavaScript at all (the CSP has no script-src), so it is quick on phones
// and nothing a member types can run as code. Every member value goes
// through escapeHtml; links point to /go/<id>, which counts the click and
// forwards (server/server.js). The page follows the device's light or dark
// setting with CSS only (data-theme="auto" in /ui/ppi.css, no theme button).

import { LOGOS } from '../web/rules.js';
import { PUBLIC } from '../web/labels.js';

const REPORT_ADDRESS = 'ppi.irlandia@ppi.id';

/** Text for HTML content and quoted attribute values. */
export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

/** The "Laporkan" link: an email to PPI with the page's address in the
 * subject (nothing else; the visitor writes the rest). */
export function reportLink(pageUrl) {
  return `mailto:${REPORT_ADDRESS}?subject=${encodeURIComponent(`${PUBLIC.reportSubject} ${pageUrl}`)}`;
}

/**
 * @param {{ id: number, name: string, kind: 'personal'|'org', displayName: string, bio: string, logo: string, links: { id: number, title: string }[] }} page
 * @param {string} publicUrl this site (PUBLIC_URL), for the report link
 * @param {string} platformUrl the PPI platform (PLATFORM_URL), for the official logo in the footer
 * @returns {Buffer}
 */
export function renderPage(page, publicUrl, platformUrl) {
  const logo = LOGOS.includes(page.logo) ? page.logo : LOGOS[0];
  const pageUrl = `${publicUrl}/${page.name}`;
  const bio = page.bio ? `\n      <p class="bio">${escapeHtml(page.bio).replace(/\n/g, '<br>')}</p>` : '';
  const official = page.kind === 'org' ? `\n      <p class="official">${escapeHtml(PUBLIC.official)}</p>` : '';
  const links = page.links.map((l) => `\n        <li><a href="/go/${Number(l.id)}" rel="nofollow noopener noreferrer">${escapeHtml(l.title)}</a></li>`).join('');
  return Buffer.from(`<!doctype html>
<html lang="id" data-theme="auto">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>${escapeHtml(page.displayName)} · ${escapeHtml(new URL(publicUrl).host)}</title>
  <link rel="stylesheet" href="/ui/ppi.css">
  <link rel="stylesheet" href="/page.css">
  <link rel="icon" type="image/svg+xml" href="/brand/ppi-8bit-sky-blue.svg">
</head>
<body>
  <main class="tree">
    <header>
      <img class="logo" src="/brand/ppi-8bit-${logo}.svg" alt="" width="96" height="96">
      <h1>${escapeHtml(page.displayName)}</h1>${official}${bio}
    </header>
    <ul class="links">${links}
    </ul>
    <footer>
      <a href="${escapeHtml(reportLink(pageUrl))}">${escapeHtml(PUBLIC.report)}</a>
      <span aria-hidden="true">·</span>
      <a href="${escapeHtml(publicUrl)}/">${escapeHtml(PUBLIC.makeYours)}</a>
      <a class="ppi-home" href="${escapeHtml(platformUrl)}/"><img src="/brand/ppi-logo-main.svg" alt="PPI Irlandia" width="27" height="40"></a>
    </footer>
  </main>
</body>
</html>
`);
}
