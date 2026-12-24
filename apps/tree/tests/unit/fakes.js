// Made-up settings, a local signing key and an in-memory store for the unit
// tests. No real member data: every account ID, name, text and link here is
// invented.
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';

import { createVerifier } from '../../server/auth.js';

export const SETTINGS = Object.freeze({
  port: 8080,
  logtoEndpoint: 'http://sso.example.test',
  issuer: 'http://sso.example.test/oidc',
  jwksUrl: 'http://sso.example.test/oidc/jwks',
  appId: 'treeapp000001',
  resource: 'http://platform.example.test/apps',
  publicUrl: 'http://tree.example.test',
  publicHost: 'tree.example.test',
  platformUrl: 'http://platform.example.test',
  database: Object.freeze({ host: 'db.example.test', port: 5432, user: 'ppi_tree', password: 'made-up', database: 'logto', ssl: false }),
});

const { publicKey, privateKey } = await generateKeyPair('ES384');
const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES384' };
export const keySet = createLocalJWKSet({ keys: [jwk] });

/** A signed access token; `claims` override the good defaults. */
export async function token(sub = 'fakemember01', claims = {}, header = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: SETTINGS.issuer,
    aud: SETTINGS.resource,
    sub,
    iat: now,
    exp: now + 600,
    client_id: SETTINGS.appId,
    scope: 'app:tree',
    ...claims,
  })
    .setProtectedHeader({ alg: 'ES384', typ: 'at+jwt', kid: 'k1', ...header })
    .sign(privateKey);
}

export const verify = createVerifier(SETTINGS, keySet);

const DAY = 86_400_000;
const refused = (code) => Object.assign(new Error(`fake ${code}`), { code });

/**
 * The store's behaviour in memory, as apps/sso/sql/tree.sql makes the
 * database behave: one personal page per account, first come first served;
 * a handle changes at most once in 30 days and the old one stays the
 * owner's for 90 days; organisation pages only on reserved names, edited by
 * their assignee; a hidden page is not shown and its links do not forward.
 */
export function fakeStore(now = () => Date.now()) {
  /** name -> { kind: 'handle'|'old'|'reserved'|'system', ownerId, assigneeId, blockedUntil } */
  const names = new Map();
  /** name -> page */
  const pages = new Map();
  let nextId = 1;

  const ownPage = (account) => [...pages.values()].find((p) => p.kind === 'personal' && p.ownerId === account) ?? null;
  const assigned = (account, name) => names.get(name)?.kind === 'reserved' && names.get(name).assigneeId === account;
  const view = (p) => ({
    id: p.id,
    name: p.name,
    kind: p.kind,
    displayName: p.displayName,
    bio: p.bio,
    logo: p.logo,
    consentVersion: p.consentVersion,
    consentAt: p.consentAt,
    handleChangedAt: p.handleChangedAt,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    hidden: p.hiddenAt !== null,
    hiddenAt: p.hiddenAt,
    hiddenReason: p.hiddenReason,
    links: p.links.map((l) => ({ ...l })),
  });
  const findLink = (id) => {
    for (const p of pages.values()) {
      const link = p.links.find((l) => l.id === Number(id));
      if (link) return { page: p, link };
    }
    return null;
  };

  return {
    names,
    pages,
    clear() {
      names.clear();
      pages.clear();
    },
    /** Test setup: a page as it would be in the database. */
    addPage(name, ownerId, { kind = 'personal', displayName = 'Nama Contoh', bio = '', logo = 'coral', links = [], hiddenAt = null, hiddenReason = null, handleChangedAt = null } = {}) {
      if (kind === 'personal') names.set(name, { kind: 'handle', ownerId });
      else if (!names.has(name)) names.set(name, { kind: 'reserved', assigneeId: ownerId });
      const page = {
        id: nextId++, name, kind, ownerId: kind === 'personal' ? ownerId : null, displayName, bio, logo,
        consentVersion: kind === 'personal' ? '1.8' : null, consentAt: kind === 'personal' ? new Date(now()) : null,
        handleChangedAt, createdAt: new Date(now()), updatedAt: new Date(now()), hiddenAt, hiddenReason,
        links: links.map((l) => ({ id: nextId++, title: l.title, url: l.url, clicks: l.clicks ?? 0 })),
      };
      pages.set(name, page);
      return page;
    },
    reserve(name, assigneeId = null) {
      names.set(name, { kind: 'reserved', assigneeId });
    },
    async visit(name) {
      const p = pages.get(name);
      if (p && p.hiddenAt === null) {
        return { page: { id: p.id, name: p.name, kind: p.kind, displayName: p.displayName, bio: p.bio, logo: p.logo, links: p.links.map(({ id, title, url }) => ({ id, title, url })) } };
      }
      const old = names.get(name);
      if (old?.kind === 'old' && old.blockedUntil > now()) {
        const current = ownPage(old.ownerId);
        return current ? { handle: current.name } : null;
      }
      return null;
    },
    async follow(id) {
      const found = findLink(id);
      if (!found || found.page.hiddenAt !== null) return null;
      found.link.clicks += 1;
      return found.link.url;
    },
    async peek(id) {
      const found = findLink(id);
      return found && found.page.hiddenAt === null ? found.link.url : null;
    },
    async mine(account) {
      const personal = ownPage(account);
      const org = [...names.entries()].filter(([, n]) => n.kind === 'reserved' && n.assigneeId === account)
        .map(([name]) => ({ name, page: pages.has(name) ? view(pages.get(name)) : null }))
        .sort((a, b) => a.name.localeCompare(b.name));
      const oldHandles = [...names.entries()].filter(([, n]) => n.kind === 'old' && n.ownerId === account && n.blockedUntil > now())
        .map(([name, n]) => ({ name, blockedUntil: new Date(n.blockedUntil) }));
      return { personal: personal ? view(personal) : null, org, oldHandles };
    },
    async save(account, name, { displayName, bio, logo, links }, consentVersion) {
      if (links.length > 20) throw refused('TR006');
      let page = pages.get(name);
      if (page) {
        const mayEdit = page.kind === 'personal' ? page.ownerId === account : assigned(account, name);
        if (!mayEdit) throw refused('TR001');
      } else if (names.get(name)?.kind === 'reserved') {
        if (!assigned(account, name)) throw refused('TR001');
        page = this.addPage(name, account, { kind: 'org' });
      } else {
        if (names.has(name)) throw refused('TR001');
        if (ownPage(account)) throw refused('TR005');
        if (consentVersion === null) throw refused('TR004');
        page = this.addPage(name, account);
        page.consentVersion = consentVersion;
      }
      const before = new Map(page.links.map((l) => [l.id, l]));
      page.links = links.map((l) => {
        const kept = l.id !== undefined ? before.get(l.id) : undefined;
        return { id: kept ? kept.id : nextId++, title: l.title, url: l.url, clicks: kept ? kept.clicks : 0 };
      });
      Object.assign(page, { displayName, bio, logo, updatedAt: new Date(now()) });
      return page.id;
    },
    async changeHandle(account, name) {
      const page = ownPage(account);
      if (!page) throw refused('TR007');
      if (page.handleChangedAt && page.handleChangedAt.getTime() > now() - 30 * DAY) throw refused('TR002');
      const taken = names.get(name);
      if (taken && !(taken.kind === 'old' && taken.ownerId === account)) throw refused('TR001');
      names.set(page.name, { kind: 'old', ownerId: account, blockedUntil: now() + 90 * DAY });
      names.set(name, { kind: 'handle', ownerId: account });
      pages.delete(page.name);
      Object.assign(page, { name, handleChangedAt: new Date(now()), updatedAt: new Date(now()) });
      pages.set(name, page);
      return name;
    },
    async remove(account, name) {
      const page = pages.get(name);
      if (!page) return false;
      if (page.kind === 'personal') {
        if (page.ownerId !== account) return false;
        for (const [n, row] of [...names.entries()]) if (row.ownerId === account) names.delete(n);
      } else if (!assigned(account, name)) {
        return false;
      }
      pages.delete(name);
      return true;
    },
    async end() {},
  };
}
