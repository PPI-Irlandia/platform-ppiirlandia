// Builds the one email the IT panel sends: "Akun PPI Irlandia Anda sudah
// aktif", after the first approval (docs/approval-email.md). HTML and plain
// text, wording as approved by the IT lead in #it-panel (30 Dec 2026).
//
// The look is Blast Mail's "Template PPI" (apps/blast/server/email.js): the
// same colours, fonts, banner, logo and dark version, tables and inline
// styles, at most 600 px wide. tests/unit/email.test.js fails when the
// colours or the banner differ. No tracking, no scripts, no remote files but
// the logo.
//
// The member's name and address are the only values put in: escaped (SEC-03),
// in the body only, never in a header.

export const FROM_NAME = 'PPI Irlandia';
export const SUBJECT = 'Akun PPI Irlandia Anda sudah aktif';
export const PLATFORM_URL = 'https://platform.ppiirlandia.com';
export const CONTACT = 'ppi.irlandia@ppi.id';
/** Blast Mail's copy of the official logo (assets/brand/ppi-logo-main-email.png). */
export const LOGO_URL = 'https://blast.ppiirlandia.com/email/ppi-logo.png';
/** The banner text, the same in every Template PPI (IT lead, #blastmail, 26 Dec 2026). */
export const BANNER_NAME = 'Perhimpunan Pelajar Indonesia di Republik Irlandia';
const BANNER = Object.freeze({ bg: '#1C3A42', text: '#D9ECF2' });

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
// The primary button of the design foundation (assets/ui/ppi.css .btn).
const BUTTON = Object.freeze({ bg: '#344A00', text: '#FFEFE0', darkBg: '#E5C160', darkText: '#453000' });

const HEAD_FONT = "'DM Sans', Arial, Helvetica, sans-serif";
const BODY_FONT = "Inter, Arial, Helvetica, sans-serif";

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const LINK_STYLE = `color:${C.text};text-decoration:underline;text-decoration-color:${C.accent};text-decoration-thickness:2px;text-underline-offset:3px`;
const P_STYLE = `margin:0 0 16px;font-family:${BODY_FONT};font-size:16px;line-height:1.6;color:${C.text}`;

// Dark mode: classes override the inline light colours. Clients that ignore
// <style> keep the light version, which is complete on its own.
const DARK_RULES = [
  `body,.bg{background:${C.darkBg}!important}`,
  `.card{background:${C.darkSurface}!important;border-color:${C.darkBorder}!important}`,
  `.t,.t *{color:${C.darkText}!important}`,
  `.l{color:${C.darkText}!important}`,
  `.b{background:${BUTTON.darkBg}!important}`,
  `.b a{color:${BUTTON.darkText}!important}`,
].join('');

const STYLES = [
  ':root{color-scheme:light dark;supported-color-schemes:light dark}',
  'body{margin:0;padding:0;width:100%;-webkit-text-size-adjust:100%}',
  'a.l:hover{text-decoration-thickness:3px}',
  '@media (max-width:480px){.pad{padding:20px 16px!important}.out{padding:12px 8px!important}}',
  `@media (prefers-color-scheme:dark){${DARK_RULES}}`,
].join('\n');

/** The name for "Halo …": one line without control, line-break or
 * text-direction characters, or null when nothing is left. */
export function greetingName(name) {
  if (typeof name !== 'string') return null;
  const clean = name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/gu, ' ').trim();
  return clean === '' ? null : [...clean].slice(0, 128).join('');
}

const link = (href, text) => `<a class="l" href="${escapeHtml(href)}" target="_blank" rel="noopener" style="${LINK_STYLE}">${escapeHtml(text)}</a>`;
const p = (html) => `<p class="t" style="${P_STYLE}">${html}</p>`;

/**
 * @param {{ name: string|null, email: string }} person name and sign-in email from Logto
 * @returns {{ subject: string, html: string, text: string }}
 */
export function renderApprovalEmail({ name, email }) {
  const who = greetingName(name);
  const greeting = who ? `Halo ${who},` : 'Halo,';
  const verified = 'Akun Anda sudah diverifikasi oleh tim PPI Irlandia. Sekarang Anda dapat membuka aplikasi untuk anggota.';
  const signIn = ['Masuk dengan email ini: ', '. Kami akan mengirim kode masuk ke email tersebut.'];
  const question = ['Ada pertanyaan? Balas email ini atau hubungi ', '.'];

  const html = `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(SUBJECT)}</title>
<style>
${STYLES}
</style>
</head>
<body class="bg" style="margin:0;padding:0;background:${C.bg}">
<table role="presentation" class="bg" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.bg}">
<tr><td align="center" class="out" style="padding:24px 12px">
<table role="presentation" class="card" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:${C.surface};border:1px solid ${C.border};border-radius:12px;overflow:hidden">
<tr><td style="background:${BANNER.bg};padding:20px 32px" class="pad">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="padding:0 16px 0 0;vertical-align:middle"><img src="${LOGO_URL}" width="38" height="56" alt="PPI Irlandia" style="display:block;width:38px;height:56px;border:0"></td>
<td style="vertical-align:middle;font-family:'Courier Prime','Courier New',monospace;font-size:14px;line-height:1.4;font-weight:700;color:${BANNER.text}">${escapeHtml(BANNER_NAME)}</td>
</tr></table></td></tr>
<tr><td class="pad" style="padding:32px">
<h1 class="t" style="margin:0 0 20px;font-family:${HEAD_FONT};font-size:26px;line-height:1.25;font-weight:800;color:${C.text}">${escapeHtml(SUBJECT)}</h1>
${p(escapeHtml(greeting))}
${p(escapeHtml(verified))}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 8px"><tr>
<td class="b" style="background:${BUTTON.bg};border-radius:8px"><a href="${PLATFORM_URL}" target="_blank" rel="noopener" style="display:inline-block;padding:14px 24px;font-family:${BODY_FONT};font-size:16px;line-height:1.25;font-weight:600;color:${BUTTON.text};text-decoration:none">Buka Platform</a></td>
</tr></table>
${p(link(PLATFORM_URL, PLATFORM_URL))}
${p(`${escapeHtml(signIn[0])}<strong>${escapeHtml(email)}</strong>${escapeHtml(signIn[1])}`)}
${p(`${escapeHtml(question[0])}${link(`mailto:${CONTACT}`, CONTACT)}${question[1]}`)}
<p class="t" style="${P_STYLE.replace('0 0 16px', '0')}">PPI Irlandia</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`;

  const text = [
    greeting,
    verified,
    `Buka Platform: ${PLATFORM_URL}`,
    `${signIn[0]}${email}${signIn[1]}`,
    `${question[0]}${CONTACT}${question[1]}`,
    'PPI Irlandia',
  ].join('\n\n');

  return { subject: SUBJECT, html, text: `${text}\n` };
}
