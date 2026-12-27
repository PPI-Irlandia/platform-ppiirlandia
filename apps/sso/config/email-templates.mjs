// The emails that carry a one-time code (OTP): the full Indonesian text, a
// thin line, then the full English text, and one footer in both languages.
// sync.mjs sends them to Logto's email templates (Management API
// /email-templates); Logto fills in {{code}} and the SMTP connector sends them
// as HTML (docs/email.md).
//
// Wording approved by the IT lead (task #design, 27 Dec 2026): subject
// "Kode OTP PPI Irlandia Anda", heading "Kode OTP Anda", one email with both
// languages. Layout (task #design, 27 Dec 2026): each language as one full
// section, a horizontal line between them, the footer unchanged. Never change
// a text here without that approval.
//
// The look is Blast Mail's "Opsi 3" (apps/blast/server/email.js,
// TEMPLATE_LOOK.newsletter): the gold band with the ochre edge, the official
// logo as a PNG and the full PPI name in Courier Prime, a cream card, and a
// dark version for clients that follow prefers-color-scheme. The code is in
// Courier Prime (design-guideline.md: "Labels, dates, codes"). Email-safe:
// tables for the layout, styles inline, at most 600 px wide. No links at all,
// so members learn that a code email never asks them to click anything.
//
// Every text is escaped. The only placeholder is {{code}}, once in each
// language section, so "the code below" / "kode berikut" is true in both.
// Logto's SMTP connector replaces every {{code}} (connector-kit
// replaceSendMessageHandlebars, a global regex) but only the values it sends
// (code, locale, type), so a stray {{...}} would reach members as typed.

/** The template types this file owns (Logto 1.47 TemplateType). */
export const CODE_EMAIL_TYPES = Object.freeze(['SignIn', 'Register', 'Generic']);

export const SUBJECT = 'Kode OTP PPI Irlandia Anda';
export const BANNER_NAME = 'Perhimpunan Pelajar Indonesia di Republik Irlandia';
export const CODE = '{{code}}';

/** Each text is [Indonesian, English]. */
const COMMON = Object.freeze({
  heading: ['Kode OTP Anda', 'Your OTP code'],
  hello: ['Halo,', 'Hello,'],
  expires: ['Kode ini berlaku selama 10 menit.', 'This code expires in 10 minutes.'],
  safety: [
    'Demi keamanan akun Anda, jangan berikan kode ini kepada siapa pun. Pengurus dan tim IT PPI Irlandia tidak akan pernah meminta kode ini.',
    'To keep your account safe, never share this code with anyone. PPI Irlandia board members and the IT team will never ask you for it.',
  ],
  regards: ['Salam hangat,', 'Kind regards,'],
  team: ['Tim IT PPI Irlandia', 'PPI Irlandia IT Team'],
  footer: [
    'Email ini dikirim otomatis oleh sistem akun PPI Irlandia (sso.ppiirlandia.com). Mohon tidak membalas email ini.',
    'This is an automated email from the PPI Irlandia account system (sso.ppiirlandia.com). Please do not reply.',
  ],
});

/**
 * What differs per type. SignIn: signing in. Register: creating an account.
 * Generic: every other code email, because Logto falls back to it (adding or
 * changing an email, confirming it is you before a change, the connector
 * test in the console).
 */
const BY_TYPE = Object.freeze({
  SignIn: {
    intro: ['Gunakan kode berikut untuk masuk ke akun PPI Irlandia Anda:', 'Use the code below to sign in to your PPI Irlandia account:'],
    ignore: [
      'Jika Anda tidak merasa meminta kode ini, abaikan email ini. Tidak ada yang bisa masuk ke akun Anda tanpa kode tersebut.',
      'If you did not request this code, you can ignore this email. No one can sign in to your account without it.',
    ],
  },
  Register: {
    intro: ['Gunakan kode berikut untuk menyelesaikan pembuatan akun PPI Irlandia Anda:', 'Use the code below to finish creating your PPI Irlandia account:'],
    ignore: [
      'Jika Anda tidak merasa meminta kode ini, abaikan email ini. Tidak ada akun yang dibuat tanpa kode ini.',
      'If you did not request this code, you can ignore this email. No account is created without it.',
    ],
  },
  Generic: {
    intro: ['Gunakan kode berikut untuk mengonfirmasi perubahan pada akun PPI Irlandia Anda:', 'Use the code below to confirm a change to your PPI Irlandia account:'],
    ignore: [
      'Jika Anda tidak merasa meminta kode ini, abaikan email ini. Tidak ada perubahan yang dibuat tanpa kode ini.',
      'If you did not request this code, you can ignore this email. No change is made without it.',
    ],
  },
});

/** All texts of one type, for tests and docs: { key: [id, en] }. */
export function codeEmailTexts(type) {
  if (!Object.hasOwn(BY_TYPE, type)) throw new Error(`unknown code email type ${type}`);
  return { ...COMMON, ...BY_TYPE[type] };
}

// Blast Mail's colours (design-guideline.md tokens, as in apps/blast/server/email.js).
const BAND = Object.freeze({ bg: '#E5C160', text: '#453000', edge: '#C28700' });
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
const BODY_FONT = 'Inter, Arial, Helvetica, sans-serif';
const LABEL_FONT = "'Courier Prime', 'Courier New', monospace";

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const P_STYLE = `margin:0 0 16px;font-family:${BODY_FONT};font-size:16px;line-height:1.6;color:${C.text}`;

function p(text, { strong = false } = {}) {
  const body = strong ? `<strong>${escapeHtml(text)}</strong>` : escapeHtml(text);
  return `<p class="t" style="${P_STYLE}">${body}</p>`;
}

/**
 * One language in full: heading, greeting, intro, the code, then the notes
 * and the sign-off. i = 0 for Indonesian, 1 for English.
 */
function section(t, i) {
  const tag = i === 0 ? 'h1' : 'h2';
  return `<${tag} class="t" style="margin:0 0 24px;font-family:${HEAD_FONT};font-size:26px;line-height:1.25;font-weight:800;color:${C.text}">${escapeHtml(t.heading[i])}</${tag}>
${p(t.hello[i])}
${p(t.intro[i])}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px"><tr>
<td align="center" class="box" style="padding:20px 12px;background:${C.bg};border:2px solid ${C.accent};border-radius:8px">
<span class="t code" style="font-family:${LABEL_FONT};font-size:34px;line-height:1.2;font-weight:700;letter-spacing:8px;color:${C.text}">${CODE}</span>
</td></tr></table>
${p(t.expires[i], { strong: true })}
${p(t.safety[i])}
${p(t.ignore[i])}
<p class="t" style="margin:8px 0 0;font-family:${BODY_FONT};font-size:16px;line-height:1.6;color:${C.text}">${escapeHtml(t.regards[i])}<br><strong>${escapeHtml(t.team[i])}</strong></p>`;
}

// Dark mode: classes override the inline light colours. Clients that ignore
// <style> keep the light version, which is complete on its own.
const DARK_RULES = [
  `body,.bg{background:${C.darkBg}!important}`,
  `.card{background:${C.darkSurface}!important;border-color:${C.darkBorder}!important}`,
  `.box{background:${C.darkBg}!important;border-color:${C.accent}!important}`,
  `.t,.t *,.f,.f *{color:${C.darkText}!important}`,
  `.sep{border-color:${C.darkBorder}!important}`,
].join('');

const STYLES = [
  ':root{color-scheme:light dark;supported-color-schemes:light dark}',
  'body{margin:0;padding:0;width:100%;-webkit-text-size-adjust:100%}',
  '@media (max-width:480px){.pad{padding:20px 16px!important}.out{padding:12px 8px!important}.code{font-size:28px!important;letter-spacing:4px!important}}',
  `@media (prefers-color-scheme:dark){${DARK_RULES}}`,
].join('\n');

/**
 * The template of one type, as Logto's email template details.
 * @param {string} type SignIn | Register | Generic
 * @param {{ logoUrl: string }} options the logo PNG's https address
 * @returns {{ subject: string, content: string, contentType: 'text/html' }}
 */
export function renderCodeEmail(type, { logoUrl }) {
  const t = codeEmailTexts(type);
  const content = `<!DOCTYPE html>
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
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(t.expires[0])} ${escapeHtml(t.expires[1])}</div>
<table role="presentation" class="bg" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.bg}">
<tr><td align="center" class="out" style="padding:24px 12px">
<table role="presentation" class="card" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:${C.surface};border:1px solid ${C.border};border-radius:12px;overflow:hidden">
<tr><td style="background:${BAND.bg};border-bottom:8px solid ${BAND.edge};padding:20px 32px" class="pad">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="padding:0 16px 0 0;vertical-align:middle"><img src="${escapeHtml(logoUrl)}" width="38" height="56" alt="PPI Irlandia" style="display:block;width:38px;height:56px;border:0"></td>
<td style="vertical-align:middle;font-family:${LABEL_FONT};font-size:14px;line-height:1.4;font-weight:700;color:${BAND.text}">${escapeHtml(BANNER_NAME)}</td>
</tr></table></td></tr>
<tr><td class="pad" style="padding:32px">
${section(t, 0)}
</td></tr>
<tr><td class="pad sep" lang="en" style="padding:32px;border-top:1px solid ${C.border}">
${section(t, 1)}
</td></tr>
<tr><td class="pad sep" style="padding:20px 32px 28px;border-top:1px solid ${C.border}">
<p class="f" style="margin:0 0 6px;font-family:${BODY_FONT};font-size:13px;line-height:1.5;color:${C.text}">${escapeHtml(t.footer[0])}</p>
<p class="f" lang="en" style="margin:0;font-family:${BODY_FONT};font-size:12px;line-height:1.5;color:${C.text}">${escapeHtml(t.footer[1])}</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`;
  return { subject: SUBJECT, content, contentType: 'text/html' };
}
