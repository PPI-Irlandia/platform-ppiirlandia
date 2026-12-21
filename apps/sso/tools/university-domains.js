// Reads docs/university-domains.txt and tells whether an email address is on
// a university domain (MEM-14). Used to flag accounts for IT, never to verify
// anyone or give a role. Plain Node, no packages.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const FILE = path.join(__dirname, '..', 'docs', 'university-domains.txt');
const DOMAIN = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Returns the domains in the file, in order. Throws on a bad line. */
function loadDomains(file = FILE) {
  const domains = [];
  fs.readFileSync(file, 'utf8').split('\n').forEach((raw, i) => {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) return;
    if (!DOMAIN.test(line)) throw new Error(`${path.basename(file)} line ${i + 1}: not a lowercase domain`);
    domains.push(line);
  });
  return domains;
}

/** True when the address ends in "@<domain>" or ".<domain>" for a listed domain. */
function isUniversityEmail(email, domains) {
  if (typeof email !== 'string') return false;
  const at = email.lastIndexOf('@');
  if (at < 1) return false;
  const host = email.slice(at + 1).trim().toLowerCase().replace(/\.$/, '');
  return domains.some((d) => host === d || host.endsWith(`.${d}`));
}

module.exports = { FILE, loadDomains, isUniversityEmail };
