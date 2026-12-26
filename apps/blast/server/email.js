// Builds an email's HTML and plain text from checked blocks (web/blocks.js).
// Only this file writes email HTML, and every text is escaped, so nothing a
// sender types can add markup, scripts, styles, images or tracking.
//
// The look follows docs/design.md (design-guideline.md): text #453000 on
// cream #FFEFE0, the template's coloured banner, links in the text colour
// with an ochre underline, DM Sans for headings and Inter for text (named
// only: email clients without them use Arial or Helvetica), and the
// official logo as a PNG made from the board's file (assets/brand/README.md).
// Email-safe: tables for the layout, styles inline, at most 600 px wide,
// readable on a 360 px phone; a dark version for clients that follow
// prefers-color-scheme.

/** Where the logo PNG is served (server/assets.js). */
export const EMAIL_LOGO_PATH = '/email/ppi-logo.png';
export const PRIVACY_URL = 'https://sso.ppiirlandia.com/ppi/privacy';

export const FROM_NAME = 'PPI Irlandia';

/** The footer (approved wording, privacy notice v1.9). */
export const FOOTER = Object.freeze({
  why: 'Anda menerima email ini karena alamat Anda ada dalam daftar penerima pengumuman PPI Irlandia (anggota, alumni, atau kontak acara PPI).',
  stop: 'Tidak ingin menerima email seperti ini lagi? Balas email ini dengan kata BERHENTI, dan alamat Anda tidak akan kami kirimi lagi.',
  privacy: 'Cara kami memakai data Anda:',
  privacyLink: 'Pemberitahuan Privasi',
});

/** The banner text, the same in every Template PPI (IT lead, #blastmail, 26 Dec 2026). */
export const BANNER_NAME = 'Perhimpunan Pelajar Indonesia di Republik Irlandia';

/** The templates' banner colours (design-guideline.md 3.4, banners): Opsi 1 = Info, Opsi 2 = Event, Opsi 3 = Report. */
export const TEMPLATE_LOOK = Object.freeze({
  announcement: { label: BANNER_NAME, bg: '#1C3A42', text: '#D9ECF2', edge: null },
  event: { label: BANNER_NAME, bg: '#344A00', text: '#E8F0D7', edge: null },
  newsletter: { label: BANNER_NAME, bg: '#E5C160', text: '#453000', edge: '#C28700' },
  plain: null,
});

const C = Object.freeze({
  bg: '#FFEFE0',
  surface: '#FFFAF5',
  text: '#453000',
  accent: '#C28700',
  border: '#DBAA79',
  darkBg: '#1F1D15',
  darkSurface: '#2C2A1F',
  darkText: '#FFEFE0',
  darkBorder: '#626D47',
});

const HEAD_FONT = "'DM Sans', Arial, Helvetica, sans-serif";
const BODY_FONT = "Inter, Arial, Helvetica, sans-serif";

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const LINK_STYLE = `color:${C.text};text-decoration:underline;text-decoration-color:${C.accent};text-decoration-thickness:2px;text-underline-offset:3px`;

function inlineHtml(runs) {
  return runs.map((run) => {
    let html = escapeHtml(run.text).replace(/\n/g, '<br>');
    if (run.b) html = `<strong>${html}</strong>`;
    if (run.i) html = `<em>${html}</em>`;
    if (run.href) html = `<a class="l" href="${escapeHtml(run.href)}" target="_blank" rel="noopener" style="${LINK_STYLE}">${html}</a>`;
    return html;
  }).join('');
}

const P_STYLE = `margin:0 0 16px;font-family:${BODY_FONT};font-size:16px;line-height:1.6;color:${C.text}`;

function blockHtml(block) {
  switch (block.type) {
    case 'h':
      return `<h2 class="t" style="margin:24px 0 8px;font-family:${HEAD_FONT};font-size:20px;line-height:1.3;font-weight:700;color:${C.text}">${inlineHtml(block.content)}</h2>`;
    case 'quote':
      return `<blockquote class="t" style="margin:0 0 16px;padding:4px 0 4px 16px;border-left:4px solid ${C.accent};font-family:${BODY_FONT};font-size:16px;line-height:1.6;color:${C.text}">${inlineHtml(block.content)}</blockquote>`;
    case 'ul':
    case 'ol':
      return `<${block.type} class="t" style="margin:0 0 16px;padding:0 0 0 24px;font-family:${BODY_FONT};font-size:16px;line-height:1.6;color:${C.text}">${
        block.items.map((item) => `<li style="margin:0 0 6px">${inlineHtml(item)}</li>`).join('')}</${block.type}>`;
    default:
      return `<p class="t" style="${P_STYLE}">${inlineHtml(block.content)}</p>`;
  }
}

// Dark mode: classes override the inline light colours. Clients that ignore
// <style> keep the light version, which is complete on its own.
const DARK_RULES = [
  `body,.bg{background:${C.darkBg}!important}`,
  `.card{background:${C.darkSurface}!important;border-color:${C.darkBorder}!important}`,
  `.t,.t *,.f,.f *{color:${C.darkText}!important}`,
  `.l{color:${C.darkText}!important}`,
].join('');

function styles(forceDark) {
  return [
    ':root{color-scheme:light dark;supported-color-schemes:light dark}',
    'body{margin:0;padding:0;width:100%;-webkit-text-size-adjust:100%}',
    'a.l:hover{text-decoration-thickness:3px}',
    '@media (max-width:480px){.pad{padding:20px 16px!important}.out{padding:12px 8px!important}}',
    forceDark ? DARK_RULES : `@media (prefers-color-scheme:dark){${DARK_RULES}}`,
  ].join('\n');
}

/**
 * @param {object} email
 * @param {string} email.subject checked (web/blocks.js checkSubject)
 * @param {string} email.template announcement | event | newsletter | plain
 * @param {object[]} email.blocks checked (web/blocks.js checkBlocks)
 * @param {string} email.publicUrl the app's address, for the logo
 * @param {{ forceDark?: boolean, test?: boolean }} [options] forceDark: the
 *   dark version without the media query (preview); test: "[TES] " before
 *   the subject
 * @returns {{ subject: string, html: string, text: string }}
 */
export function renderEmail({ subject, template, blocks, publicUrl }, { forceDark = false, test = false } = {}) {
  const look = TEMPLATE_LOOK[template] ?? null;
  const fullSubject = `${test ? '[TES] ' : ''}${subject}`;
  const logoUrl = `${publicUrl}${EMAIL_LOGO_PATH}`;
  const body = blocks.map(blockHtml).join('\n');

  const header = look
    ? `<tr><td style="background:${look.bg};${look.edge ? `border-bottom:8px solid ${look.edge};` : ''}padding:20px 32px" class="pad">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="padding:0 16px 0 0;vertical-align:middle"><img src="${escapeHtml(logoUrl)}" width="38" height="56" alt="PPI Irlandia" style="display:block;width:38px;height:56px;border:0"></td>
<td style="vertical-align:middle;font-family:'Courier Prime','Courier New',monospace;font-size:14px;line-height:1.4;font-weight:700;color:${look.text}">${escapeHtml(look.label)}</td>
</tr></table></td></tr>`
    : '';

  const footer = `<p class="f" style="margin:0 0 8px;font-family:${BODY_FONT};font-size:13px;line-height:1.5;color:${C.text}">${escapeHtml(FOOTER.why)}</p>
<p class="f" style="margin:0 0 8px;font-family:${BODY_FONT};font-size:13px;line-height:1.5;color:${C.text}">${escapeHtml(FOOTER.stop)}</p>
<p class="f" style="margin:0;font-family:${BODY_FONT};font-size:13px;line-height:1.5;color:${C.text}">${escapeHtml(FOOTER.privacy)} <a class="l" href="${PRIVACY_URL}" target="_blank" rel="noopener" style="${LINK_STYLE}">${escapeHtml(FOOTER.privacyLink)}</a>.</p>`;

  const html = `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(fullSubject)}</title>
<style>
${styles(forceDark)}
</style>
</head>
<body class="bg" style="margin:0;padding:0;background:${C.bg}">
<table role="presentation" class="bg" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.bg}">
<tr><td align="center" class="out" style="padding:24px 12px">
<table role="presentation" class="card" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:${C.surface};border:1px solid ${C.border};border-radius:12px;overflow:hidden">
${header}
<tr><td class="pad" style="padding:32px">
<h1 class="t" style="margin:0 0 20px;font-family:${HEAD_FONT};font-size:26px;line-height:1.25;font-weight:800;color:${C.text}">${escapeHtml(subject)}</h1>
${body}
</td></tr>
<tr><td class="pad" style="padding:20px 32px 28px;border-top:1px solid ${C.border}">
${footer}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`;
  return { subject: fullSubject, html, text: renderText({ subject, blocks }) };
}

function inlineText(runs) {
  return runs.map((run) => {
    if (!run.href) return run.text;
    const shown = run.href.replace(/^mailto:/, '');
    return run.text.trim() === shown || run.text.trim() === run.href ? run.text : `${run.text} (${shown})`;
  }).join('');
}

/** The plain-text version: the same words, links written out. */
export function renderText({ subject, blocks }) {
  const parts = [subject, ''];
  for (const block of blocks) {
    if (block.type === 'ul') parts.push(block.items.map((item) => `- ${inlineText(item).replace(/\n/g, '\n  ')}`).join('\n'));
    else if (block.type === 'ol') parts.push(block.items.map((item, i) => `${i + 1}. ${inlineText(item).replace(/\n/g, '\n   ')}`).join('\n'));
    else if (block.type === 'quote') parts.push(inlineText(block.content).split('\n').map((l) => `> ${l}`).join('\n'));
    else if (block.type === 'h') parts.push(inlineText(block.content).toUpperCase());
    else parts.push(inlineText(block.content));
    parts.push('');
  }
  parts.push('--', FOOTER.why, FOOTER.stop, `${FOOTER.privacy} ${FOOTER.privacyLink}: ${PRIVACY_URL}`, '');
  return parts.join('\n');
}
