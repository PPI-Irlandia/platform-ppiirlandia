// Loads and checks the app list (config/apps.json) and the app icons
// (web/icons/<id>.svg). The server refuses to start if anything is wrong,
// so a bad pull request fails in CI, not in production.
//
// Each app needs the Logto permission "app:<id>" on the API resource. A
// member sees an app only when one of their Logto roles has that permission
// (docs/access-rules.md).

import { readFileSync } from 'node:fs';

const ID = /^[a-z0-9][a-z0-9-]{1,30}$/;
const KEYS = new Set(['id', 'name', 'description', 'url']);
const MAX_APPS = 50;
const MAX_ICON_BYTES = 20_000;
// Icons are our own files, reviewed in pull requests. This is a second line
// of defence: no scripts, event handlers, external references or embedded HTML.
export const UNSAFE_SVG = /<script|<foreignobject|\son[a-z]+\s*=|javascript:|(?:href|src)\s*=\s*["']?\s*(?:https?:|\/\/|data:)|@import|url\s*\(\s*["']?\s*(?:https?:|\/\/)/i;

export const permissionFor = (id) => `app:${id}`;

function checkText(app, key, max, required) {
  const value = app[key];
  if (value === undefined && !required) {
    return '';
  }
  if (typeof value !== 'string' || value.trim() !== value || (required && value === '') || value.length > max) {
    throw new Error(`app "${app.id}": ${key} must be text of 1-${max} characters without leading or trailing spaces`);
  }
  // No control characters (line breaks, tabs and so on).
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`app "${app.id}": ${key} must not contain control characters`);
  }
  return value;
}

function checkUrl(app) {
  let url;
  try {
    url = new URL(app.url);
  } catch {
    throw new Error(`app "${app.id}": url is not a valid URL`);
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.href !== app.url) {
    throw new Error(`app "${app.id}": url must be a plain https:// address (written exactly as ${url.href})`);
  }
  return url.href;
}

/**
 * Checks parsed apps.json content and the icons. `readIcon(id)` returns the
 * icon file as a Buffer (or throws).
 */
export function checkApps(data, readIcon) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.apps)) {
    throw new Error('apps.json must be an object with an "apps" list');
  }
  if (Object.keys(data).some((key) => key !== 'apps' && key !== '$comment')) {
    throw new Error('apps.json may only contain "apps" (and "$comment")');
  }
  if (data.apps.length > MAX_APPS) {
    throw new Error(`apps.json lists more than ${MAX_APPS} apps`);
  }
  const ids = new Set();
  const apps = data.apps.map((app) => {
    if (!app || typeof app !== 'object' || Array.isArray(app)) {
      throw new Error('every app must be an object');
    }
    if (typeof app.id !== 'string' || !ID.test(app.id)) {
      throw new Error(`app id ${JSON.stringify(app.id)} must be 2-31 lower-case letters, digits or "-", not starting with "-"`);
    }
    if (ids.has(app.id)) {
      throw new Error(`app id "${app.id}" is listed twice`);
    }
    ids.add(app.id);
    const unknown = Object.keys(app).filter((key) => !KEYS.has(key));
    if (unknown.length > 0) {
      throw new Error(`app "${app.id}": unknown field(s) ${unknown.join(', ')}`);
    }
    let icon;
    try {
      icon = readIcon(app.id);
    } catch {
      throw new Error(`app "${app.id}": icon web/icons/${app.id}.svg is missing`);
    }
    if (icon.length > MAX_ICON_BYTES || !/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/.test(icon.toString('utf8')) || UNSAFE_SVG.test(icon.toString('utf8'))) {
      throw new Error(`app "${app.id}": icon must be a plain SVG under ${MAX_ICON_BYTES} bytes without scripts or external references`);
    }
    return Object.freeze({
      id: app.id,
      name: checkText(app, 'name', 40, true),
      description: checkText(app, 'description', 120, false),
      url: checkUrl(app),
      permission: permissionFor(app.id),
      icon,
    });
  });
  return Object.freeze(apps);
}

export function loadApps(appsFile, iconDir) {
  let data;
  try {
    data = JSON.parse(readFileSync(appsFile, 'utf8'));
  } catch (error) {
    throw new Error(`cannot read ${appsFile}: ${error.message}`);
  }
  return checkApps(data, (id) => readFileSync(new URL(`${id}.svg`, iconDir)));
}
