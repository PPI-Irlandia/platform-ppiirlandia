// The tree's system names: this site's own paths and words that look
// official. Nobody may take them as a handle or a reserved name. The same
// list is in apps/sso/sql/tree.sql between "system-names-start" and
// "system-names-end" (tests/unit/names.test.js compares the two); change
// both together. The IT panel shows them as "sistem".
//
// Paths shorter than 3 characters or with a dot or slash (/go/, /api/...,
// /app.js, /style.css, /brand/...) can never be handles anyway (web/rules.js
// NAME), so they need no entry here.

export const SYSTEM_NAMES = Object.freeze(new Set([
  'admin', 'akun', 'api', 'app', 'assets', 'bantuan', 'brand', 'callback',
  'config', 'dashboard', 'edit', 'editor', 'help', 'home', 'index', 'keluar',
  'laporkan', 'login', 'logout', 'masuk', 'moderator', 'null', 'official',
  'privacy', 'privasi', 'resmi', 'root', 'settings', 'signin', 'signout',
  'sistem', 'sso', 'static', 'support', 'system', 'tree', 'undefined', 'www',
]));
