#!/usr/bin/env node
// Applies logto.yaml (apps, API resources and permissions, roles, sign-in
// page settings, custom sign-in page texts, the code emails, Account API
// switches, webhooks) to Logto through its Management API.
// Never touches users, their data or role assignments, logs, connectors or
// console accounts (the email connector and its SMTP key stay in the
// console; only the email texts come from here). Never reads, prints or changes a webhook's signing key
// (Logto makes it; IT copies it from the console).
//
//   node sync.mjs --validate          check the file only (no network)
//   node sync.mjs --check             show what would change (default)
//   node sync.mjs --apply             make the changes
//
// Settings (environment): LOGTO_ENDPOINT, LOGTO_CONFIG_APP_ID,
// LOGTO_CONFIG_APP_SECRET (a machine-to-machine app with the
// "Logto Management API access" role). See ../docs/settings-as-code.md.
//
// Exit codes: 0 done, 1 Logto refused or a conflict, 2 bad file or settings.

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parse as parseYaml } from 'yaml';

import { CODE_EMAIL_TYPES, renderCodeEmail } from './email-templates.mjs';

/** The Management API resource of Logto OSS (one tenant, "default"). */
export const MANAGEMENT_API = 'https://default.logto.app/api';
export const DEFAULT_FILE = fileURLToPath(new URL('./logto.yaml', import.meta.url));

const APP_TYPES = ['SPA', 'Traditional', 'Native'];

/** Account API fields of Logto 1.47 (AccountCenterControlValue per field). */
export const ACCOUNT_FIELDS = [
  'name', 'avatar', 'profile', 'email', 'phone', 'password', 'username', 'social',
  'customData', 'mfa', 'passkey', 'session', 'trustedDevice', 'personalAccessToken',
];
const ACCOUNT_VALUES = ['Off', 'ReadOnly', 'Edit'];
/**
 * The only fields members may use (docs/member-data.md): customData (their
 * own consents, phone, county, display copy and requests), email (changing
 * their own sign-in email, with a code sent to the new address, privacy
 * notice part D) and name (their full name, MEM-02).
 */
const MEMBER_FIELDS = ['customData', 'email', 'name'];
/**
 * The IT panel (apps/it, guardrail MEM-15): its API resource, and the
 * dashboard tile. Only the role `it` may hold these permissions, in the file
 * and in Logto; a tick on any other role in the console stops the script.
 * The panel server checks the role itself on every request too.
 */
export const IT_ROLE = 'it';
export const IT_PANEL_API = 'https://it.ppiirlandia.com/api';
export const IT_ONLY_PERMISSIONS = Object.freeze([
  `${IT_PANEL_API} it:panel`,
  'https://platform.ppiirlandia.com/apps app:it',
]);
const itOnly = (indicator, name) => indicator === IT_PANEL_API || IT_ONLY_PERMISSIONS.includes(`${indicator} ${name}`);
const SIGN_IN_MODES = ['SignIn', 'Register', 'SignInAndRegister'];
/** The webhook events of Logto 1.47 (hookEvents in @logto/schemas). */
export const HOOK_EVENTS = Object.freeze([
  'PostRegister', 'PostSignIn', 'PostSignInAdaptiveMfaTriggered', 'PostResetPassword',
  'User.Created', 'User.Deleted', 'User.Data.Updated', 'User.SuspensionStatus.Updated',
  'TrustedDevice.Created', 'TrustedDevice.Deleted',
  'Role.Created', 'Role.Deleted', 'Role.Data.Updated', 'Role.Scopes.Updated',
  'Scope.Created', 'Scope.Deleted', 'Scope.Data.Updated',
  'Organization.Created', 'Organization.Deleted', 'Organization.Data.Updated', 'Organization.Membership.Updated',
  'OrganizationRole.Created', 'OrganizationRole.Deleted', 'OrganizationRole.Data.Updated', 'OrganizationRole.Scopes.Updated',
  'OrganizationScope.Created', 'OrganizationScope.Deleted', 'OrganizationScope.Data.Updated',
  'Identifier.Lockout', 'Message.RateLimited', 'Grant.LimitExceeded',
]);
/**
 * A webhook sends the account's profile (name, email, custom data) with each
 * user event, so it may only go to PPI's own services (GDPR, 02-gdpr.md):
 * ppiirlandia.com and its subdomains. *.test is for the tests only (it never
 * resolves on the internet).
 */
const hookHostOk = (host) => host === 'ppiirlandia.com' || host.endsWith('.ppiirlandia.com') || host.endsWith('.test');
/** Members' email apps load the logo, so it comes from PPI's own site only. */
const ownHostOk = hookHostOk;
const MAX_FILE_BYTES = 256 * 1024;
const REQUEST_MS = 30_000;

export class ConfigError extends Error {
  constructor(problems) {
    super(`logto.yaml is not valid:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.problems = problems;
  }
}

/** Logto refused a request, or the file conflicts with what Logto has. */
export class SyncError extends Error {}

// ------------------------------------------------------------- helpers --
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v === undefined ? undefined : structuredClone(v));

function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObject(v)) {
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

export const same = (a, b) => canonical(a) === canonical(b);

/** Objects merge key by key; arrays and plain values replace. */
export function merge(current, patch) {
  if (isObject(current) && isObject(patch)) {
    const out = clone(current);
    for (const [k, v] of Object.entries(patch)) out[k] = merge(current[k], v);
    return out;
  }
  return clone(patch);
}

// ---------------------------------------------------------- validation --
class Checker {
  problems = [];

  fail(path, message) {
    this.problems.push(`${path}: ${message}`);
    return undefined;
  }

  keys(obj, path, allowed, required = []) {
    if (!isObject(obj)) return this.fail(path, 'must be a mapping (key: value)');
    for (const k of Object.keys(obj)) {
      if (!allowed.includes(k)) this.fail(`${path}.${k}`, `unknown setting (allowed: ${allowed.join(', ')})`);
    }
    for (const k of required) if (obj[k] === undefined) this.fail(`${path}.${k}`, 'is required');
    return obj;
  }

  /** newlines: true allows line breaks (\n) inside, still no other control characters. */
  text(v, path, { min = 1, max = 128, pattern, hint, newlines = false } = {}) {
    if (typeof v !== 'string') return this.fail(path, 'must be text');
    if (v.length < min || v.length > max) return this.fail(path, `must be ${min} to ${max} characters`);
    if (v.trim() !== v) return this.fail(path, 'must not start or end with a space');
    if (newlines && /[\u0000-\u0009\u000b-\u001f\u007f]/.test(v)) return this.fail(path, 'must not contain control characters (only line breaks)');
    if (newlines && /\n\s*\n/.test(v)) return this.fail(path, 'must not contain empty lines');
    if (!newlines && /[\u0000-\u001f\u007f]/.test(v)) return this.fail(path, 'must not contain control characters');
    if (pattern && !pattern.test(v)) return this.fail(path, hint ?? `must match ${pattern}`);
    return v;
  }

  bool(v, path) {
    return typeof v === 'boolean' ? v : this.fail(path, 'must be true or false');
  }

  url(v, path, { origin = false, allowEmpty = false } = {}) {
    if (allowEmpty && v === '') return v;
    if (this.text(v, path, { max: 2048 }) === undefined) return undefined;
    let u;
    try {
      u = new URL(v);
    } catch {
      return this.fail(path, 'must be a full https:// address');
    }
    if (u.protocol !== 'https:') return this.fail(path, 'must start with https://');
    if (u.username || u.password) return this.fail(path, 'must not contain a user name or password');
    if (u.hash || v.includes('#')) return this.fail(path, 'must not contain #');
    if (origin && v !== u.origin) return this.fail(path, `must be only scheme and host, like ${u.origin}`);
    return v;
  }

  list(v, path, each, { max = 50 } = {}) {
    if (!Array.isArray(v)) return this.fail(path, 'must be a list');
    if (v.length > max) return this.fail(path, `must have at most ${max} entries`);
    const out = v.map((item, i) => each(item, `${path}[${i}]`));
    const seen = new Set();
    for (const item of out) {
      if (item === undefined) continue;
      const key = canonical(item);
      if (seen.has(key)) this.fail(path, `lists ${JSON.stringify(item)} twice`);
      seen.add(key);
    }
    return out;
  }
}

const PERMISSION = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,99}$/;
const COLOR = /^#[0-9A-Fa-f]{6}$/;
const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
/** A key of Logto's sign-in page texts, like description or enter_passcode. */
const PHRASE_KEY = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_PHRASE_LANGUAGES = 10;
const MAX_PHRASES = 50;

function isLogtoApi(indicator) {
  try {
    const host = new URL(indicator).hostname;
    return host === 'logto.app' || host.endsWith('.logto.app');
  } catch {
    return false;
  }
}

/**
 * Things in custom CSS that could load a file from another host, run code or
 * break out of Logto's <style> tag. The sign-in page loads nothing from
 * other hosts, so none of these is needed; a backslash is refused because
 * CSS escapes could spell any of them (u\72l). Exceptions: FONT_FILES and
 * LOGO_URL below.
 */
const UNSAFE_CSS = [
  [/url\s*\(|(?:image|image-set|cross-fade|element|src)\s*\(/i, 'must not load files (url(), image-set() and similar)'],
  [/@(?:import|font-face|namespace)/i, 'must not use @import, @font-face or @namespace'],
  [/\/\/|:\/\//, 'must not contain a web address'],
  [/expression\s*\(|javascript:|behavior\s*:|-moz-binding/i, 'must not run code'],
  [/[\\<]/, 'must not contain \\ or <'],
];
const MAX_CSS = 8000;

/**
 * The one exception: the sign-in page's own fonts. An @font-face block may
 * load one of these files from our own Logto service (runtime/run.js serves
 * them at /ppi/fonts/, pinned by SHA-256), and nothing else: each line inside
 * the block must be one of FONT_FACE_LINES, with exactly one src. Such blocks
 * are taken out before the checks above, so a url() anywhere else, another
 * path or another host is still refused.
 */
export const FONT_FILES = ['dm-sans-700', 'dm-sans-800', 'inter-400', 'inter-600'];
const FONT_FACE = /@font-face\s*\{([^{}]*)\}/gi;
const FONT_FACE_LINES = [
  /^font-family:\s*"[A-Za-z ]{1,40}"$/,
  /^font-style:\s*normal$/,
  /^font-weight:\s*[1-9]00$/,
  /^font-display:\s*swap$/,
  new RegExp(`^src:\\s*url\\(/ppi/fonts/(?:${FONT_FILES.join('|')})\\.woff2\\)(?:\\s+format\\("woff2"\\))?$`),
];

function withoutFontFaces(v) {
  return v.replace(FONT_FACE, (block, inside) => {
    const lines = inside.split(';').map((l) => l.trim()).filter(Boolean);
    const ok = lines.every((l) => FONT_FACE_LINES.some((re) => re.test(l))) && lines.filter((l) => l.startsWith('src')).length === 1;
    return ok ? '' : block;
  });
}

/**
 * The second exception: the official logo from our own Logto service (run.js
 * serves it, pinned by SHA-256), for the error page. Only this exact text,
 * standing on its own, is taken out before the checks.
 */
const LOGO_URL = /(?<=[\s:,])url\(\/ppi\/brand\/ppi-logo-main\.svg\)(?=[\s;,}])/g;

function checkCss(c, v, path) {
  if (typeof v !== 'string') return c.fail(path, 'must be text');
  if (v.length > MAX_CSS) return c.fail(path, `must be at most ${MAX_CSS} characters`);
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(v)) return c.fail(path, 'must not contain control characters');
  const rest = withoutFontFaces(v).replace(LOGO_URL, 'none');
  for (const [re, message] of UNSAFE_CSS) if (re.test(rest)) return c.fail(path, message);
  return v;
}

function checkSignInExperience(c, v, path) {
  c.keys(v, path, ['signInMode', 'privacyPolicyUrl', 'termsOfUseUrl', 'branding', 'color', 'languageInfo', 'customCss', 'signIn', 'signUp']);
  if (!isObject(v)) return undefined;
  const out = {};
  if (v.signInMode !== undefined) {
    out.signInMode = SIGN_IN_MODES.includes(v.signInMode) ? v.signInMode : c.fail(`${path}.signInMode`, `must be one of ${SIGN_IN_MODES.join(', ')}`);
  }
  for (const k of ['privacyPolicyUrl', 'termsOfUseUrl']) {
    if (v[k] !== undefined) out[k] = c.url(v[k], `${path}.${k}`, { allowEmpty: true });
  }
  if (v.branding !== undefined) {
    const b = c.keys(v.branding, `${path}.branding`, ['logoUrl', 'darkLogoUrl', 'favicon', 'darkFavicon']);
    if (b) out.branding = Object.fromEntries(Object.entries(b).map(([k, u]) => [k, c.url(u, `${path}.branding.${k}`)]));
  }
  if (v.color !== undefined) {
    const col = c.keys(v.color, `${path}.color`, ['primaryColor', 'darkPrimaryColor', 'isDarkModeEnabled']);
    if (col) {
      out.color = {};
      for (const k of ['primaryColor', 'darkPrimaryColor']) {
        if (col[k] !== undefined) out.color[k] = c.text(col[k], `${path}.color.${k}`, { pattern: COLOR, hint: 'must be a colour like #1a2b3c' });
      }
      if (col.isDarkModeEnabled !== undefined) out.color.isDarkModeEnabled = c.bool(col.isDarkModeEnabled, `${path}.color.isDarkModeEnabled`);
    }
  }
  if (v.languageInfo !== undefined) {
    const li = c.keys(v.languageInfo, `${path}.languageInfo`, ['autoDetect', 'fallbackLanguage']);
    if (li) {
      out.languageInfo = {};
      if (li.autoDetect !== undefined) out.languageInfo.autoDetect = c.bool(li.autoDetect, `${path}.languageInfo.autoDetect`);
      if (li.fallbackLanguage !== undefined) {
        out.languageInfo.fallbackLanguage = c.text(li.fallbackLanguage, `${path}.languageInfo.fallbackLanguage`, { pattern: LANGUAGE, hint: 'must be a language tag like en or id' });
      }
    }
  }
  if (v.customCss !== undefined) out.customCss = checkCss(c, v.customCss, `${path}.customCss`);
  // Logto checks the inside of these two itself (and refuses what it does not support).
  for (const k of ['signIn', 'signUp']) {
    if (v[k] === undefined) continue;
    if (!isObject(v[k])) c.fail(`${path}.${k}`, 'must be a mapping');
    else if (JSON.stringify(v[k]).length > 10_000) c.fail(`${path}.${k}`, 'is too large');
    else out[k] = clone(v[k]);
  }
  return out;
}

function checkAccountCenter(c, v, path) {
  if (!c.keys(v, path, ['enabled', 'fields'], ['enabled'])) return undefined;
  const out = { enabled: c.bool(v.enabled, `${path}.enabled`), fields: {} };
  if (v.fields === undefined) return out;
  if (!c.keys(v.fields, `${path}.fields`, ACCOUNT_FIELDS)) return out;
  for (const [k, value] of Object.entries(v.fields)) {
    if (!ACCOUNT_FIELDS.includes(k)) continue;
    const fp = `${path}.fields.${k}`;
    if (!ACCOUNT_VALUES.includes(value)) c.fail(fp, `must be one of ${ACCOUNT_VALUES.join(', ')}`);
    else if (value !== 'Off' && !MEMBER_FIELDS.includes(k)) c.fail(fp, 'must be Off: members change only their own customData, sign-in email and name (docs/member-data.md)');
    else out.fields[k] = value;
  }
  return out;
}

/**
 * Texts of Logto's sign-in page that replace Logto's own, per language:
 * { <language tag>: { <group>: { <key>: text } } }, like
 * en.description.enter_passcode. Logto itself refuses keys it does not have
 * and language tags it does not know (for Indonesian it wants id-ID, not id).
 */
function checkCustomPhrases(c, v, path) {
  if (!isObject(v)) return c.fail(path, 'must map a language tag to its texts');
  const tags = Object.keys(v);
  if (tags.length > MAX_PHRASE_LANGUAGES) return c.fail(path, `must have at most ${MAX_PHRASE_LANGUAGES} languages`);
  const out = {};
  let count = 0;
  for (const tag of tags) {
    const tp = `${path}.${tag}`;
    if (!LANGUAGE.test(tag)) {
      c.fail(tp, 'must be a language tag like en or id-ID');
      continue;
    }
    if (!isObject(v[tag]) || Object.keys(v[tag]).length === 0) {
      c.fail(tp, 'must map a group of texts (like description) to its texts');
      continue;
    }
    out[tag] = {};
    for (const [group, texts] of Object.entries(v[tag])) {
      const gp = `${tp}.${group}`;
      if (!PHRASE_KEY.test(group)) c.fail(gp, 'must be a Logto text group like description');
      else if (!isObject(texts) || Object.keys(texts).length === 0) c.fail(gp, 'must map text keys (like enter_passcode) to texts');
      else {
        out[tag][group] = {};
        for (const [key, text] of Object.entries(texts)) {
          const kp = `${gp}.${key}`;
          count += 1;
          if (!PHRASE_KEY.test(key)) c.fail(kp, 'must be a Logto text key like enter_passcode');
          else out[tag][group][key] = c.text(text, kp, { max: 500, newlines: true });
        }
      }
    }
  }
  if (count > MAX_PHRASES) c.fail(path, `must have at most ${MAX_PHRASES} texts in all`);
  return out;
}

/**
 * The code emails (email-templates.mjs): only the logo's address is set in
 * the file. The PNG must be on PPI's own site (members' email apps load it,
 * and with it their IP address goes to that host), over https.
 */
function checkEmailTemplates(c, v, path) {
  if (!c.keys(v, path, ['logoUrl'], ['logoUrl'])) return undefined;
  const logoUrl = c.url(v.logoUrl, `${path}.logoUrl`);
  if (logoUrl === undefined) return undefined;
  const u = new URL(logoUrl);
  if (!ownHostOk(u.hostname)) return c.fail(`${path}.logoUrl`, 'must be on ppiirlandia.com: members\' email apps load it');
  if (!u.pathname.endsWith('.png') || u.search) return c.fail(`${path}.logoUrl`, 'must be a .png file without ?query (most email apps do not show SVG)');
  return { logoUrl };
}

/** Parses and checks logto.yaml. Throws ConfigError listing every problem. */
export function loadConfig(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_FILE_BYTES) throw new ConfigError(['file is empty or larger than 256 kB']);
  let raw;
  try {
    raw = parseYaml(text, { maxAliasCount: 0, uniqueKeys: true, prettyErrors: true });
  } catch (error) {
    throw new ConfigError([`not readable YAML: ${String(error.message).split('\n')[0]}`]);
  }
  const c = new Checker();
  c.keys(raw, 'file', ['signInExperience', 'customPhrases', 'emailTemplates', 'accountCenter', 'resources', 'roles', 'applications', 'hooks', 'remove']);
  if (!isObject(raw)) throw new ConfigError(c.problems);

  const config = { signInExperience: undefined, customPhrases: undefined, emailTemplates: undefined, accountCenter: undefined, resources: [], roles: [], applications: [], hooks: undefined, remove: { applications: [], roles: [], resources: [], permissions: [] } };

  if (raw.signInExperience !== undefined) config.signInExperience = checkSignInExperience(c, raw.signInExperience, 'signInExperience');
  if (raw.customPhrases !== undefined) config.customPhrases = checkCustomPhrases(c, raw.customPhrases, 'customPhrases');
  if (raw.emailTemplates !== undefined) config.emailTemplates = checkEmailTemplates(c, raw.emailTemplates, 'emailTemplates');
  if (raw.accountCenter !== undefined) config.accountCenter = checkAccountCenter(c, raw.accountCenter, 'accountCenter');

  config.resources = (c.list(raw.resources ?? [], 'resources', (r, p) => {
    if (!c.keys(r, p, ['name', 'indicator', 'accessTokenTtl', 'permissions'], ['name', 'indicator'])) return undefined;
    const indicator = c.url(r.indicator, `${p}.indicator`);
    if (indicator && isLogtoApi(indicator)) c.fail(`${p}.indicator`, "is Logto's own API, which this file must not change");
    const out = { name: c.text(r.name, `${p}.name`, { max: 256 }), indicator, permissions: [] };
    if (r.accessTokenTtl !== undefined) {
      out.accessTokenTtl = Number.isInteger(r.accessTokenTtl) && r.accessTokenTtl >= 60 && r.accessTokenTtl <= 86_400
        ? r.accessTokenTtl
        : c.fail(`${p}.accessTokenTtl`, 'must be a whole number of seconds from 60 to 86400');
    }
    out.permissions = (c.list(r.permissions ?? [], `${p}.permissions`, (s, sp) => {
      if (!c.keys(s, sp, ['name', 'description'], ['name', 'description'])) return undefined;
      return {
        name: c.text(s.name, `${sp}.name`, { max: 100, pattern: PERMISSION, hint: 'letters, digits and : . _ - only' }),
        description: c.text(s.description, `${sp}.description`, { max: 200 }),
      };
    }, { max: 200 }) ?? []).filter(Boolean);
    const names = out.permissions.map((s) => s.name);
    if (new Set(names).size !== names.length) c.fail(`${p}.permissions`, 'has the same name twice');
    return out;
  }) ?? []).filter(Boolean);
  const indicators = config.resources.map((r) => r.indicator);
  if (new Set(indicators).size !== indicators.length) c.fail('resources', 'has the same indicator twice');
  const permissionKeys = new Set(config.resources.flatMap((r) => r.permissions.map((s) => `${r.indicator} ${s.name}`)));

  config.roles = (c.list(raw.roles ?? [], 'roles', (r, p) => {
    if (!c.keys(r, p, ['name', 'description', 'permissions'], ['name'])) return undefined;
    const out = { name: c.text(r.name, `${p}.name`), description: undefined, permissions: null };
    if (r.description !== undefined) out.description = c.text(r.description, `${p}.description`);
    if (r.permissions !== undefined) {
      if (!isObject(r.permissions)) {
        c.fail(`${p}.permissions`, 'must map an API resource indicator to a list of its permissions');
      } else {
        out.permissions = {};
        for (const [indicator, names] of Object.entries(r.permissions)) {
          const ip = `${p}.permissions[${indicator}]`;
          if (!indicators.includes(indicator)) c.fail(ip, 'is not an API resource in this file');
          const list = c.list(names ?? [], ip, (n, np) => c.text(n, np, { max: 100, pattern: PERMISSION, hint: 'letters, digits and : . _ - only' })) ?? [];
          for (const n of list) {
            if (n !== undefined && indicators.includes(indicator) && !permissionKeys.has(`${indicator} ${n}`)) c.fail(ip, `${n} is not a permission of that resource in this file`);
            if (n !== undefined && out.name !== IT_ROLE && itOnly(indicator, n)) c.fail(ip, `${n} is only for the role "${IT_ROLE}" (IT panel, guardrail MEM-15)`);
          }
          out.permissions[indicator] = list.filter(Boolean);
        }
      }
    }
    return out;
  }) ?? []).filter(Boolean);
  const roleNames = config.roles.map((r) => r.name);
  if (new Set(roleNames).size !== roleNames.length) c.fail('roles', 'has the same name twice');

  config.applications = (c.list(raw.applications ?? [], 'applications', (a, p) => {
    if (!c.keys(a, p, ['name', 'type', 'description', 'redirectUris', 'postLogoutRedirectUris', 'corsAllowedOrigins', 'allowTokenExchange', 'alwaysIssueRefreshToken'], ['name', 'type', 'redirectUris', 'postLogoutRedirectUris'])) return undefined;
    const out = {
      name: c.text(a.name, `${p}.name`, { max: 256 }),
      type: APP_TYPES.includes(a.type) ? a.type : c.fail(`${p}.type`, `must be one of ${APP_TYPES.join(', ')}`),
      redirectUris: c.list(a.redirectUris, `${p}.redirectUris`, (u, up) => c.url(u, up), { max: 20 }),
      postLogoutRedirectUris: c.list(a.postLogoutRedirectUris, `${p}.postLogoutRedirectUris`, (u, up) => c.url(u, up), { max: 20 }),
    };
    if (a.description !== undefined) out.description = c.text(a.description, `${p}.description`, { max: 500 });
    if (a.corsAllowedOrigins !== undefined) out.corsAllowedOrigins = c.list(a.corsAllowedOrigins, `${p}.corsAllowedOrigins`, (u, up) => c.url(u, up, { origin: true }), { max: 20 });
    if (a.allowTokenExchange !== undefined) out.allowTokenExchange = c.bool(a.allowTokenExchange, `${p}.allowTokenExchange`);
    if (a.alwaysIssueRefreshToken !== undefined) {
      out.alwaysIssueRefreshToken = c.bool(a.alwaysIssueRefreshToken, `${p}.alwaysIssueRefreshToken`);
      // Logto 1.47 honours it only for web apps and SPAs (init.ts issueRefreshToken).
      if (out.alwaysIssueRefreshToken && !['SPA', 'Traditional'].includes(out.type)) c.fail(`${p}.alwaysIssueRefreshToken`, 'works only for SPA and Traditional apps');
    }
    return out;
  }) ?? []).filter(Boolean);
  const appNames = config.applications.map((a) => a.name);
  if (new Set(appNames).size !== appNames.length) c.fail('applications', 'has the same name twice');

  if (raw.hooks !== undefined) {
    config.hooks = (c.list(raw.hooks, 'hooks', (h, p) => {
      if (!c.keys(h, p, ['name', 'events', 'url', 'enabled'], ['name', 'events', 'url', 'enabled'])) return undefined;
      const out = {
        name: c.text(h.name, `${p}.name`, { max: 256 }),
        events: c.list(h.events, `${p}.events`, (e, ep) => (HOOK_EVENTS.includes(e) ? e : c.fail(ep, `must be a Logto 1.47 webhook event, like User.Data.Updated`)), { max: HOOK_EVENTS.length }),
        url: c.url(h.url, `${p}.url`),
        enabled: c.bool(h.enabled, `${p}.enabled`),
      };
      if (Array.isArray(out.events) && out.events.length === 0) c.fail(`${p}.events`, 'must name at least one event');
      if (out.url && !hookHostOk(new URL(out.url).hostname)) c.fail(`${p}.url`, 'must be on ppiirlandia.com: a webhook sends account data (name, email, custom data)');
      return out;
    }, { max: 10 }) ?? []).filter(Boolean);
    const hookNames = config.hooks.map((h) => h.name);
    if (new Set(hookNames).size !== hookNames.length) c.fail('hooks', 'has the same name twice');
  }

  if (raw.remove !== undefined && c.keys(raw.remove, 'remove', ['applications', 'roles', 'resources', 'permissions'])) {
    const rm = raw.remove;
    config.remove.applications = (c.list(rm.applications ?? [], 'remove.applications', (n, p) => c.text(n, p, { max: 256 })) ?? []).filter(Boolean);
    config.remove.roles = (c.list(rm.roles ?? [], 'remove.roles', (n, p) => c.text(n, p)) ?? []).filter(Boolean);
    config.remove.resources = (c.list(rm.resources ?? [], 'remove.resources', (n, p) => c.url(n, p)) ?? []).filter(Boolean);
    if (rm.permissions !== undefined) {
      if (!isObject(rm.permissions)) c.fail('remove.permissions', 'must map an API resource indicator to a list of permissions');
      else {
        for (const [indicator, names] of Object.entries(rm.permissions)) {
          const p = `remove.permissions[${indicator}]`;
          c.url(indicator, p);
          for (const n of c.list(names ?? [], p, (x, xp) => c.text(x, xp, { max: 100 })) ?? []) {
            if (n !== undefined) config.remove.permissions.push({ indicator, name: n });
          }
        }
      }
    }
    for (const n of config.remove.applications) if (appNames.includes(n)) c.fail('remove.applications', `${n} is also in applications`);
    for (const n of config.remove.roles) if (roleNames.includes(n)) c.fail('remove.roles', `${n} is also in roles`);
    for (const n of config.remove.resources) {
      if (indicators.includes(n)) c.fail('remove.resources', `${n} is also in resources`);
      if (isLogtoApi(n)) c.fail('remove.resources', `${n} is Logto's own API`);
    }
    for (const { indicator, name } of config.remove.permissions) {
      if (permissionKeys.has(`${indicator} ${name}`)) c.fail('remove.permissions', `${name} of ${indicator} is also in resources`);
      if (isLogtoApi(indicator)) c.fail('remove.permissions', `${indicator} is Logto's own API`);
    }
  }

  if (c.problems.length > 0) throw new ConfigError(c.problems);
  return config;
}

// ------------------------------------------------------------- Logto API --
export function checkEndpoint(value) {
  let u;
  try {
    u = new URL(value ?? '');
  } catch {
    return undefined;
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname.endsWith('.test');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return undefined;
  if (u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return undefined;
  return u.origin;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function errorCode(res) {
  // Only Logto's short error code: messages can echo input or account names.
  try {
    const body = await res.json();
    return typeof body?.code === 'string' && /^[\w.]{1,100}$/.test(body.code) ? body.code
      : typeof body?.error === 'string' && /^[\w.]{1,100}$/.test(body.error) ? body.error : '';
  } catch {
    return '';
  }
}

export class LogtoApi {
  constructor(endpoint, { fetchImpl = globalThis.fetch, wakeMs = 90_000, retryMs = 3_000 } = {}) {
    this.endpoint = endpoint;
    this.fetch = fetchImpl;
    this.wakeMs = wakeMs;
    this.retryMs = retryMs;
    this.token = undefined;
  }

  /** Client credentials grant. Waits for a cold Logto (Cloud Run start). */
  async signIn(appId, appSecret) {
    const basic = Buffer.from(`${encodeURIComponent(appId)}:${encodeURIComponent(appSecret)}`).toString('base64');
    const body = new URLSearchParams({ grant_type: 'client_credentials', resource: MANAGEMENT_API, scope: 'all' });
    const deadline = Date.now() + this.wakeMs;
    for (;;) {
      let res;
      try {
        res = await this.fetch(`${this.endpoint}/oidc/token`, {
          method: 'POST',
          headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
          body,
          signal: AbortSignal.timeout(REQUEST_MS),
        });
      } catch {
        res = undefined;
      }
      if (res?.ok) {
        const data = await res.json();
        if (typeof data?.access_token !== 'string') throw new SyncError('Logto sent no access token');
        this.token = data.access_token;
        return this.token;
      }
      if (res && ![502, 503, 504].includes(res.status)) {
        const code = await errorCode(res);
        throw new SyncError(`Logto refused the config app's sign-in: ${res.status}${code ? ` ${code}` : ''} (check LOGTO_CONFIG_APP_ID, LOGTO_CONFIG_APP_SECRET and its role)`);
      }
      if (Date.now() + this.retryMs >= deadline) throw new SyncError(`Logto did not answer within ${Math.round(this.wakeMs / 1000)} s`);
      await sleep(this.retryMs);
    }
  }

  async call(method, path, body) {
    let res;
    try {
      res = await this.fetch(`${this.endpoint}/api${path}`, {
        method,
        headers: { authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_MS),
      });
    } catch {
      throw new SyncError(`${method} ${path.split('?')[0]}: no answer from Logto`);
    }
    if (!res.ok) {
      const code = await errorCode(res);
      throw new SyncError(`${method} ${path.split('?')[0]}: Logto answered ${res.status}${code ? ` ${code}` : ''}`);
    }
    return res.status === 204 ? undefined : res.json();
  }

  get(path) {
    return this.call('GET', path);
  }

  async getAll(path) {
    const out = [];
    for (let page = 1; page <= 100; page += 1) {
      const items = await this.get(`${path}?page=${page}&page_size=100`);
      out.push(...items);
      if (items.length < 100) return out;
    }
    throw new SyncError(`GET ${path}: more than 10000 entries`);
  }
}

// ------------------------------------------------------------- planning --
const nullable = (v) => (v === '' ? null : v ?? null);

/**
 * Compares the file with Logto and, with apply, makes the changes in order.
 * Returns the printed lines and the number of changes.
 */
export async function sync(config, api, { apply = false, selfAppId } = {}) {
  const lines = [];
  const changes = [];
  const unmanaged = [];
  const change = (sign, what, run) => changes.push({ line: `${sign} ${what}`, run });

  const [apps, resources, roles] = await Promise.all([
    api.get('/applications'),
    api.get('/resources?includeScopes=true'),
    api.getAll('/roles'),
  ]);
  const sie = config.signInExperience || config.emailTemplates ? await api.get('/sign-in-exp') : undefined;
  const account = config.accountCenter ? await api.get('/account-center') : undefined;
  const phrases = config.customPhrases ? await api.get('/custom-phrases') : undefined;
  const templates = config.emailTemplates ? await api.get('/email-templates') : undefined;
  // Without page settings Logto answers all webhooks. Only name, events,
  // config.url and enabled are read; the signing key in the answer is not.
  const hooks = config.hooks ? await api.get('/hooks') : undefined;
  const hooksNamed = (name) => (hooks ?? []).filter((h) => h.name === name);

  // State the later steps need; filled in as changes run.
  const resourceIds = new Map(resources.map((r) => [r.indicator, r.id]));
  const indicatorById = new Map(resources.map((r) => [r.id, r.indicator]));
  const scopeIds = new Map(resources.flatMap((r) => (r.scopes ?? []).map((s) => [`${r.indicator} ${s.name}`, s.id])));
  const appsNamed = (name) => apps.filter((a) => a.name === name);
  const rolesNamed = (name) => roles.filter((r) => r.name === name);
  const one = (found, kind, name) => {
    if (found.length > 1) throw new SyncError(`Logto has ${found.length} ${kind}s named "${name}". Rename or delete the extra ones in the console first.`);
    return found[0];
  };

  // Conflicts first, before anything changes.
  for (const a of config.applications) {
    const cur = one(appsNamed(a.name), 'application', a.name);
    if (cur && cur.id === selfAppId) throw new SyncError(`application "${a.name}" is the app this script signs in with; it cannot manage itself`);
    if (cur && cur.type !== a.type) throw new SyncError(`application "${a.name}" is type ${cur.type} in Logto, not ${a.type}; Logto cannot change an app's type`);
  }
  for (const r of config.roles) {
    const cur = one(rolesNamed(r.name), 'role', r.name);
    if (cur && cur.type !== 'User') throw new SyncError(`role "${r.name}" is a machine-to-machine role in Logto; this file manages user roles only`);
    if (!cur && r.description === undefined) throw new SyncError(`role "${r.name}" does not exist yet: give it a description in logto.yaml`);
  }
  for (const name of config.remove.applications) {
    const cur = one(appsNamed(name), 'application', name);
    if (cur && (cur.id === selfAppId || cur.type === 'MachineToMachine')) throw new SyncError(`remove.applications: "${name}" is a machine-to-machine app; remove it in the console if needed`);
  }
  for (const name of config.remove.roles) {
    const cur = one(rolesNamed(name), 'role', name);
    if (cur && cur.type !== 'User') throw new SyncError(`remove.roles: "${name}" is a machine-to-machine role; remove it in the console if needed`);
  }
  for (const h of config.hooks ?? []) one(hooksNamed(h.name), 'webhook', h.name);
  // Open sign-up: a default role would go to every new account, and new
  // accounts must have no role until IT verifies them (MEM-14). Roles in the
  // file are turned back to non-default below; others the script cannot fix.
  if (['Register', 'SignInAndRegister'].includes(config.signInExperience?.signInMode)) {
    for (const r of roles) {
      if (r.type === 'User' && r.isDefault && !config.roles.some((x) => x.name === r.name) && !config.remove.roles.includes(r.name)) {
        throw new SyncError(`role "${r.name}" is a default role in Logto: with sign-up open, every new account would get it. Turn "default" off in the console, or list the role in logto.yaml`);
      }
    }
  }

  // 1. API resources and their permissions.
  for (const r of config.resources) {
    const cur = resources.find((x) => x.indicator === r.indicator);
    if (!cur) {
      change('+', `API resource ${r.indicator}`, async () => {
        const created = await api.call('POST', '/resources', { name: r.name, indicator: r.indicator, ...(r.accessTokenTtl ? { accessTokenTtl: r.accessTokenTtl } : {}) });
        resourceIds.set(r.indicator, created.id);
      });
    } else {
      const patch = {};
      if (cur.name !== r.name) patch.name = r.name;
      if (r.accessTokenTtl !== undefined && cur.accessTokenTtl !== r.accessTokenTtl) patch.accessTokenTtl = r.accessTokenTtl;
      if (Object.keys(patch).length) change('~', `API resource ${r.indicator}: ${Object.keys(patch).join(', ')}`, () => api.call('PATCH', `/resources/${cur.id}`, patch));
      for (const s of cur.scopes ?? []) {
        if (!r.permissions.some((p) => p.name === s.name) && !config.remove.permissions.some((p) => p.indicator === r.indicator && p.name === s.name)) unmanaged.push(`permission ${s.name} of ${r.indicator}`);
      }
    }
    for (const p of r.permissions) {
      const curScope = cur?.scopes?.find((s) => s.name === p.name);
      if (!curScope) {
        change('+', `permission ${p.name} of ${r.indicator}`, async () => {
          const created = await api.call('POST', `/resources/${resourceIds.get(r.indicator)}/scopes`, { name: p.name, description: p.description });
          scopeIds.set(`${r.indicator} ${p.name}`, created.id);
        });
      } else if (nullable(curScope.description) !== nullable(p.description)) {
        change('~', `permission ${p.name} of ${r.indicator}: description`, () => api.call('PATCH', `/resources/${cur.id}/scopes/${curScope.id}`, { description: p.description }));
      }
    }
  }

  // The IT panel's permissions belong to the role `it` only (MEM-15): a role
  // that got one in the console stops the script before anything changes.
  for (const r of roles) {
    if (r.name === IT_ROLE) continue;
    const held = (await api.get(`/roles/${r.id}/scopes`)).filter((s) => itOnly(indicatorById.get(s.resourceId), s.name));
    if (held.length) throw new SyncError(`role "${r.name}" has the IT panel permission ${held.map((s) => s.name).join(', ')} in Logto; only the role "${IT_ROLE}" may have it (guardrail MEM-15). Remove it in the console first`);
  }

  // 2. Roles (user roles only) and, where the file lists them, their permissions.
  for (const r of config.roles) {
    const cur = rolesNamed(r.name)[0];
    const wanted = r.permissions ? Object.entries(r.permissions).flatMap(([ind, names]) => names.map((n) => `${ind} ${n}`)) : [];
    if (!cur) {
      change('+', `role "${r.name}"${wanted.length ? ` with ${wanted.length} permission(s)` : ''}`, () =>
        api.call('POST', '/roles', {
          name: r.name,
          description: r.description,
          type: 'User',
          isDefault: false,
          ...(wanted.length ? { scopeIds: wanted.map((k) => scopeIds.get(k)) } : {}),
        }));
      continue;
    }
    const patch = {};
    if (r.description !== undefined && cur.description !== r.description) patch.description = r.description;
    if (cur.isDefault) patch.isDefault = false; // a default role goes to every new account
    if (Object.keys(patch).length) change('~', `role "${r.name}": ${Object.keys(patch).join(', ')}`, () => api.call('PATCH', `/roles/${cur.id}`, patch));
    if (!r.permissions) continue;
    const managed = new Set(Object.keys(r.permissions));
    const has = (await api.get(`/roles/${cur.id}/scopes`))
      .map((s) => ({ id: s.id, key: `${indicatorById.get(s.resourceId)} ${s.name}`, indicator: indicatorById.get(s.resourceId) }))
      .filter((s) => managed.has(s.indicator));
    const add = wanted.filter((k) => !has.some((s) => s.key === k));
    const drop = has.filter((s) => !wanted.includes(s.key));
    for (const k of add) change('+', `role "${r.name}": permission ${k.split(' ')[1]} of ${k.split(' ')[0]}`, () => api.call('POST', `/roles/${cur.id}/scopes`, { scopeIds: [scopeIds.get(k)] }));
    for (const s of drop) change('-', `role "${r.name}": permission ${s.key.split(' ')[1]} of ${s.indicator}`, () => api.call('DELETE', `/roles/${cur.id}/scopes/${s.id}`));
  }

  // 3. Applications. Logto replaces the two metadata objects whole, so send
  //    the current object with the file's keys merged in.
  for (const a of config.applications) {
    const oidc = { redirectUris: a.redirectUris, postLogoutRedirectUris: a.postLogoutRedirectUris };
    const custom = {};
    if (a.corsAllowedOrigins !== undefined) custom.corsAllowedOrigins = a.corsAllowedOrigins;
    if (a.allowTokenExchange !== undefined) custom.allowTokenExchange = a.allowTokenExchange;
    if (a.alwaysIssueRefreshToken !== undefined) custom.alwaysIssueRefreshToken = a.alwaysIssueRefreshToken;
    const cur = appsNamed(a.name)[0];
    if (!cur) {
      change('+', `application "${a.name}" (${a.type})`, async () => {
        await api.call('POST', '/applications', {
          name: a.name,
          type: a.type,
          ...(a.description !== undefined ? { description: a.description } : {}),
          oidcClientMetadata: oidc,
          customClientMetadata: custom,
        });
        // The answer can hold the new app's secret: it is dropped here, never printed.
      });
      continue;
    }
    const patch = {};
    const fields = [];
    if (a.description !== undefined && (cur.description ?? null) !== a.description) {
      patch.description = a.description;
      fields.push('description');
    }
    const newOidc = merge(cur.oidcClientMetadata ?? {}, oidc);
    if (!same(newOidc, cur.oidcClientMetadata)) {
      patch.oidcClientMetadata = newOidc;
      fields.push(...Object.keys(oidc).filter((k) => !same(oidc[k], cur.oidcClientMetadata?.[k])));
    }
    const newCustom = merge(cur.customClientMetadata ?? {}, custom);
    if (!same(newCustom, cur.customClientMetadata ?? {})) {
      patch.customClientMetadata = newCustom;
      fields.push(...Object.keys(custom).filter((k) => !same(custom[k], cur.customClientMetadata?.[k])));
    }
    if (fields.length) change('~', `application "${a.name}": ${fields.join(', ')}`, () => api.call('PATCH', `/applications/${cur.id}`, patch));
  }

  // 4. Sign-in page.
  if (config.signInExperience) {
    const patch = {};
    for (const [k, v] of Object.entries(config.signInExperience)) {
      if (k === 'privacyPolicyUrl' || k === 'termsOfUseUrl') {
        if (nullable(sie[k]) !== nullable(v)) patch[k] = v;
        continue;
      }
      const next = merge(sie[k], v);
      if (!same(next, sie[k])) patch[k] = next;
    }
    if (Object.keys(patch).length) change('~', `sign-in experience: ${Object.keys(patch).join(', ')}`, () => api.call('PATCH', '/sign-in-exp', patch));
  }

  // 4b. Sign-in page texts. Each language named in the file is owned by the
  //     file whole: Logto replaces a language's texts whole (PUT), so a text
  //     removed from the file goes back to Logto's own. Languages the file
  //     does not name are listed, never changed.
  if (config.customPhrases) {
    for (const [tag, translation] of Object.entries(config.customPhrases)) {
      const cur = phrases.find((x) => x.languageTag === tag);
      const keys = (t) => Object.entries(t ?? {}).flatMap(([g, texts]) => (isObject(texts) ? Object.keys(texts).map((k) => `${g}.${k}`) : [g]));
      if (!cur) {
        change('+', `sign-in page texts ${tag}: ${keys(translation).join(', ')}`, () => api.call('PUT', `/custom-phrases/${encodeURIComponent(tag)}`, translation));
      } else if (!same(cur.translation, translation)) {
        const diff = [...new Set([...keys(translation), ...keys(cur.translation)])]
          .filter((k) => { const [g, t] = k.split('.'); return !same(translation[g]?.[t], cur.translation?.[g]?.[t]); });
        change('~', `sign-in page texts ${tag}: ${diff.join(', ')}`, () => api.call('PUT', `/custom-phrases/${encodeURIComponent(tag)}`, translation));
      }
    }
    for (const p of phrases) {
      if (!Object.hasOwn(config.customPhrases, p.languageTag)) unmanaged.push(`sign-in page texts ${p.languageTag}`);
    }
  }

  // 4c. Code emails (email-templates.mjs), stored under the sign-in page's
  //     fallback language only. Logto looks for a template in the member's
  //     language first, then the same type in the fallback language, then
  //     Generic in the fallback language, and only then uses the connector's
  //     own (console) text. So these three reach every member in every
  //     language, and every other code email (adding or changing an email,
  //     confirming it is you) gets Generic. The file owns each of them whole:
  //     a reply-to or sender set in the console is removed. Other templates
  //     are listed, never changed. Texts are never printed, only names.
  if (config.emailTemplates) {
    const tag = config.signInExperience?.languageInfo?.fallbackLanguage ?? sie.languageInfo?.fallbackLanguage;
    if (typeof tag !== 'string' || !LANGUAGE.test(tag)) throw new SyncError('the sign-in page has no fallback language in Logto, so the code emails cannot be placed; set signInExperience.languageInfo.fallbackLanguage in logto.yaml');
    for (const type of CODE_EMAIL_TYPES) {
      const details = renderCodeEmail(type, config.emailTemplates);
      const cur = templates.find((x) => x.languageTag === tag && x.templateType === type);
      const put = () => api.call('PUT', '/email-templates', { templates: [{ languageTag: tag, templateType: type, details }] });
      if (!cur) {
        change('+', `code email ${type} (${tag})`, put);
      } else if (!same(cur.details, details)) {
        const fields = [...new Set([...Object.keys(details), ...Object.keys(isObject(cur.details) ? cur.details : {})])]
          .filter((k) => !same(details[k], cur.details?.[k])).sort();
        change('~', `code email ${type} (${tag}): ${fields.join(', ')}`, put);
      }
    }
    for (const t of templates) {
      if (t.languageTag !== tag || !CODE_EMAIL_TYPES.includes(t.templateType)) unmanaged.push(`code email ${t.templateType} (${t.languageTag})`);
    }
  }

  // 5. Account API (what signed-in members may read or change about
  //    themselves). Every field the file does not name is set to Off, also
  //    fields of a newer Logto. Logto replaces `fields` whole, so all are sent.
  if (config.accountCenter) {
    const want = config.accountCenter;
    const curFields = isObject(account.fields) ? account.fields : {};
    const keys = [...new Set([...ACCOUNT_FIELDS, ...Object.keys(curFields)])].sort();
    const wantFields = Object.fromEntries(keys.map((k) => [k, want.fields[k] ?? 'Off']));
    const changed = keys.filter((k) => (curFields[k] ?? 'Off') !== wantFields[k]);
    const what = [];
    const patch = {};
    if (account.enabled !== want.enabled) {
      patch.enabled = want.enabled;
      what.push(want.enabled ? 'turn on' : 'turn off');
    }
    if (changed.length) {
      patch.fields = wantFields;
      what.push(`fields ${changed.map((k) => `${k} ${wantFields[k]}`).join(', ')}`);
    }
    if (what.length) change('~', `account API: ${what.join('; ')}`, () => api.call('PATCH', '/account-center', patch));
  }

  // 5b. Webhooks, by name. Logto makes the signing key when it creates one;
  //     the answer that carries it is dropped, never printed. Logto replaces
  //     `config` whole, so the current one is sent with the file's url merged
  //     in (headers set in the console stay).
  if (config.hooks) {
    for (const h of config.hooks) {
      const cur = hooksNamed(h.name)[0];
      if (!cur) {
        change('+', `webhook "${h.name}" (${h.events.join(', ')} to ${h.url}${h.enabled ? '' : ', off'})`, async () => {
          await api.call('POST', '/hooks', { name: h.name, events: h.events, config: { url: h.url }, enabled: h.enabled });
        });
        continue;
      }
      const patch = {};
      const curEvents = Array.isArray(cur.events) && cur.events.length ? cur.events : cur.event ? [cur.event] : [];
      if (!same([...curEvents].sort(), [...h.events].sort()) || cur.event) patch.events = h.events;
      if (cur.event) patch.event = null; // the old one-event field of Logto
      if (cur.config?.url !== h.url) patch.config = merge(isObject(cur.config) ? cur.config : {}, { url: h.url });
      if (cur.enabled !== h.enabled) patch.enabled = h.enabled;
      const fields = Object.keys(patch).filter((k) => k !== 'event').map((k) => (k === 'config' ? 'url' : k));
      if (fields.length) change('~', `webhook "${h.name}": ${fields.join(', ')}`, () => api.call('PATCH', `/hooks/${cur.id}`, patch));
    }
    for (const h of hooks) {
      if (!config.hooks.some((x) => x.name === h.name)) unmanaged.push(`webhook "${h.name}"`);
    }
  }

  // 6. Removals, only of what the file names.
  for (const name of config.remove.applications) {
    const cur = appsNamed(name)[0];
    if (cur) change('-', `application "${name}"`, () => api.call('DELETE', `/applications/${cur.id}`));
  }
  for (const name of config.remove.roles) {
    const cur = rolesNamed(name)[0];
    if (cur) change('-', `role "${name}" (members lose it)`, () => api.call('DELETE', `/roles/${cur.id}`));
  }
  for (const { indicator, name } of config.remove.permissions) {
    const res = resources.find((r) => r.indicator === indicator);
    const scope = res?.scopes?.find((s) => s.name === name);
    if (scope && !config.remove.resources.includes(indicator)) change('-', `permission ${name} of ${indicator}`, () => api.call('DELETE', `/resources/${res.id}/scopes/${scope.id}`));
  }
  for (const indicator of config.remove.resources) {
    const res = resources.find((r) => r.indicator === indicator);
    if (res) change('-', `API resource ${indicator} (and its permissions)`, () => api.call('DELETE', `/resources/${res.id}`));
  }

  // Things Logto has that the file does not mention: listed, never changed.
  for (const a of apps) {
    if (a.id !== selfAppId && !config.applications.some((x) => x.name === a.name) && !config.remove.applications.includes(a.name)) unmanaged.push(`application "${a.name}"`);
  }
  for (const r of roles) {
    if (r.type === 'User' && !config.roles.some((x) => x.name === r.name) && !config.remove.roles.includes(r.name)) unmanaged.push(`role "${r.name}"`);
  }
  for (const r of resources) {
    if (!isLogtoApi(r.indicator) && !config.resources.some((x) => x.indicator === r.indicator) && !config.remove.resources.includes(r.indicator)) unmanaged.push(`API resource ${r.indicator}`);
  }

  lines.push(...changes.map((c) => c.line));
  if (changes.length === 0) lines.push('No changes: Logto matches logto.yaml.');
  if (unmanaged.length) lines.push(`Not in logto.yaml, left as they are: ${unmanaged.join('; ')}`);

  if (apply) {
    let done = 0;
    try {
      for (const c of changes) {
        await c.run();
        done += 1;
      }
    } catch (error) {
      error.message = `stopped after ${done} of ${changes.length} changes: ${error.message}`;
      error.lines = lines;
      throw error;
    }
    if (changes.length) lines.push(`Applied ${changes.length} change(s).`);
  } else if (changes.length) {
    lines.push(`${changes.length} change(s). Check only: nothing was changed.`);
  }
  return { lines, changes: changes.length };
}

// ------------------------------------------------------------------ CLI --
/** Runs the command. Returns the exit code; writes through out/err. */
export async function main(argv, env, { out = console.log, err = console.error, fetchImpl, wakeMs } = {}) {
  const hidden = [];
  const redact = (text) => hidden.filter(Boolean).reduce((t, s) => t.split(s).join('[hidden]'), String(text));
  const say = (text) => out(redact(text));
  const warn = (text) => err(redact(text));

  let args;
  try {
    args = parseArgs({ args: argv, strict: true, options: { file: { type: 'string' }, validate: { type: 'boolean' }, check: { type: 'boolean' }, apply: { type: 'boolean' } } }).values;
  } catch (error) {
    warn(`usage: node sync.mjs [--validate | --check | --apply] [--file logto.yaml] (${error.message})`);
    return 2;
  }
  const modes = ['validate', 'check', 'apply'].filter((m) => args[m]);
  if (modes.length > 1) {
    warn('choose one of --validate, --check, --apply');
    return 2;
  }
  const mode = modes[0] ?? 'check';
  const file = args.file ?? DEFAULT_FILE;

  let config;
  try {
    config = loadConfig(await readFile(file, 'utf8'));
  } catch (error) {
    warn(error instanceof ConfigError ? error.message : `cannot read ${file}`);
    return 2;
  }
  if (mode === 'validate') {
    say(`${file}: valid (${config.applications.length} applications, ${config.resources.length} API resources, ${config.roles.length} roles).`);
    return 0;
  }

  const endpoint = checkEndpoint(env.LOGTO_ENDPOINT);
  const appId = env.LOGTO_CONFIG_APP_ID ?? '';
  const appSecret = env.LOGTO_CONFIG_APP_SECRET ?? '';
  hidden.push(appSecret);
  if (!endpoint) {
    warn('LOGTO_ENDPOINT must be the Logto address, like https://sso.ppiirlandia.com');
    return 2;
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(appId) || appSecret.length < 16) {
    warn('LOGTO_CONFIG_APP_ID and LOGTO_CONFIG_APP_SECRET must be set (the machine-to-machine app for this script)');
    return 2;
  }

  const api = new LogtoApi(endpoint, { fetchImpl, ...(wakeMs !== undefined ? { wakeMs, retryMs: Math.min(100, wakeMs) } : {}) });
  say(`Logto settings at ${endpoint} (${mode === 'apply' ? 'apply' : 'check only'})`);
  try {
    hidden.push(await api.signIn(appId, appSecret));
    const { lines } = await sync(config, api, { apply: mode === 'apply', selfAppId: appId });
    for (const line of lines) say(line);
    return 0;
  } catch (error) {
    for (const line of error.lines ?? []) say(line);
    warn(error instanceof SyncError || error.lines ? `Error: ${error.message}` : 'Error: unexpected failure (details hidden, they may contain secrets)');
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
