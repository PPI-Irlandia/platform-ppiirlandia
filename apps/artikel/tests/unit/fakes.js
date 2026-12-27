// Made-up settings, local signing keys, made-up photos and small stand-ins
// for the database, the bucket and Discord, for the unit tests. No real
// member data: every account ID, name and text here is invented, and every
// address is on the reserved .test domain. tests/db checks the real SQL.
import { deflateSync, crc32 } from 'node:zlib';

import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';

import { StorageError } from '../../server/gcs.js';
import { CLEANUP_WORKFLOW, GITHUB_ISSUER, GITHUB_REPOSITORY, createJobVerifier, createVerifiers } from '../../server/auth.js';

export const SETTINGS = Object.freeze({
  port: 8080,
  logtoEndpoint: 'http://sso.example.test',
  issuer: 'http://sso.example.test/oidc',
  jwksUrl: 'http://sso.example.test/oidc/jwks',
  appId: 'artikelapp01',
  resource: 'http://platform.example.test/apps',
  reviewResource: 'http://artikel.example.test/api',
  publicUrl: 'http://artikel.example.test',
  platformUrl: 'http://platform.example.test',
  bucket: 'fake-artikel-images',
  websiteLive: false,
  gcsApiUrl: 'http://gcs.example.test',
  metadataUrl: 'http://metadata.example.test',
  githubJwksUrl: 'http://github.example.test/jwks',
  database: Object.freeze({ host: 'db.example.test', port: 5432, user: 'ppi_artikel', password: 'made-up', database: 'logto', ssl: false }),
  discordUrl: 'http://discord.example.test/api/webhooks/123/fake-token',
});

const logto = await generateKeyPair('ES384');
const logtoJwk = { ...(await exportJWK(logto.publicKey)), kid: 'k1', alg: 'ES384' };
export const keySet = createLocalJWKSet({ keys: [logtoJwk] });

const github = await generateKeyPair('RS256');
const githubJwk = { ...(await exportJWK(github.publicKey)), kid: 'g1', alg: 'RS256' };
export const githubKeySet = createLocalJWKSet({ keys: [githubJwk] });

/** A signed member access token for writing; `claims` override the defaults. */
export async function token(sub = 'fake-writer-1', claims = {}, header = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: SETTINGS.issuer,
    aud: SETTINGS.resource,
    sub,
    iat: now,
    exp: now + 600,
    client_id: SETTINGS.appId,
    scope: 'app:artikel',
    ...claims,
  })
    .setProtectedHeader({ alg: 'ES384', typ: 'at+jwt', kid: 'k1', ...header })
    .sign(logto.privateKey);
}

/** A board member's review token. */
export const reviewToken = (sub = 'fake-board-1', claims = {}) => token(sub, { aud: SETTINGS.reviewResource, scope: 'artikel:review', ...claims });

/** The clean-up workflow's GitHub OIDC token. */
export async function jobToken(claims = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: GITHUB_ISSUER,
    aud: SETTINGS.publicUrl,
    sub: `repo:${GITHUB_REPOSITORY}:ref:refs/heads/main`,
    iat: now,
    exp: now + 300,
    repository: GITHUB_REPOSITORY,
    ref: 'refs/heads/main',
    workflow_ref: CLEANUP_WORKFLOW,
    event_name: 'schedule',
    ...claims,
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'g1' })
    .sign(github.privateKey);
}

export const verify = createVerifiers(SETTINGS, keySet);
export const verifyJob = createJobVerifier(SETTINGS, githubKeySet);

// Made-up photos ----------------------------------------------------------

function pngChunk(type, data = Buffer.alloc(0)) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])));
  return Buffer.concat([head, data, crc]);
}

/** A real PNG of `width` x `height` grey pixels; `extra` chunks go after IHDR. */
export function makePng(width = 4, height = 3, extra = []) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grey
  const rows = Buffer.alloc((width + 1) * height, 0x80);
  for (let y = 0; y < height; y += 1) rows[y * (width + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    ...extra.map(([type, data]) => pngChunk(type, Buffer.from(data))),
    pngChunk('IDAT', deflateSync(rows)),
    pngChunk('IEND'),
  ]);
}

const segment = (marker, data) => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, Buffer.from(data)]);
};

/** A JPEG's structure (the checker does not decode pixels); `extra`
 * segments ([marker, bytes]) go after APP0. */
export function makeJpeg(width = 40, height = 30, extra = []) {
  const sof = Buffer.from([8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
  sof.writeUInt16BE(height, 1);
  sof.writeUInt16BE(width, 3);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
    ...extra.map(([marker, data]) => segment(marker, Buffer.from(data, 'latin1'))),
    segment(0xdb, Buffer.alloc(65, 1)),
    segment(0xc0, sof),
    segment(0xc4, Buffer.alloc(20, 0)),
    segment(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
    Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78]),
    Buffer.from([0xff, 0xd9]),
  ]);
}

function riff(chunks) {
  const body = Buffer.concat(chunks.map(([type, data]) => {
    const d = Buffer.from(data);
    const head = Buffer.alloc(8);
    head.write(type, 0, 'latin1');
    head.writeUInt32LE(d.length, 4);
    return Buffer.concat([head, d, d.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
  }));
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
}

/** A lossless WebP's structure; `vp8x` flags make an extended file with `extra` chunks. */
export function makeWebp(width = 20, height = 10, { vp8x = null, extra = [] } = {}) {
  const vp8l = Buffer.alloc(9);
  vp8l[0] = 0x2f;
  vp8l.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 1);
  if (vp8x === null) return riff([['VP8L', vp8l]]);
  const x = Buffer.alloc(10);
  x[0] = vp8x;
  x.writeUIntLE(width - 1, 4, 3);
  x.writeUIntLE(height - 1, 7, 3);
  return riff([['VP8X', x], ...extra, ['VP8L', vp8l]]);
}

// Stand-ins -----------------------------------------------------------------

/** The bucket in memory (server/gcs.js's interface). */
export function fakeStorage() {
  const objects = new Map();
  const calls = [];
  let failing = false;
  return {
    objects,
    calls,
    fail(on = true) { failing = on; },
    async put(name, mime, body) {
      calls.push(['put', name]);
      if (failing) throw new StorageError('put_failed', 503);
      if (objects.has(name)) throw new Error('exists');
      objects.set(name, { mime, body });
    },
    async get(name) {
      calls.push(['get', name]);
      return objects.get(name)?.body ?? null;
    },
    async remove(name) {
      calls.push(['remove', name]);
      objects.delete(name);
    },
  };
}

/** The photo name the stand-ins hand out. */
export const IMG = 'f'.repeat(32);

/** A database stand-in: records calls; `answers` replace methods. */
export function stubStore(answers = {}) {
  const calls = [];
  const base = {
    whoami: async () => ({ name: 'Penulis Contoh', university: 'Universitas Contoh', level: 'S2' }),
    listOwn: async () => [],
    createArticle: async () => 7,
    getOwn: async (account, id) => ({ id, state: 'draft', rev: 2, live: false, updatedAt: new Date().toISOString() }),
    saveArticle: async (account, id, rev) => rev + 1,
    deleteArticle: async () => {},
    ownForSubmit: async () => ({ ...DRAFT, rev: 2 }),
    submit: async () => 11,
    withdraw: async () => {},
    reopen: async () => {},
    setByline: async () => {},
    unpublish: async () => {},
    addImage: async () => {},
    dropImage: async () => true,
    ownImage: async (account, id) => (id === IMG ? 'image/png' : null),
    reviewImage: async (id) => (id === IMG ? 'image/png' : null),
    listReview: async () => [],
    getReview: async (account, id) => ({ id, state: 'submitted' }),
    reviewVersion: async () => ({ title: DRAFT.title, summary: DRAFT.summary, content: DRAFT.content }),
    decide: async () => {},
    fix: async () => 12,
    publish: async () => {},
    takedown: async () => {},
    trashTake: async () => [],
    trashDone: async (ids) => ids.length,
  };
  const store = {};
  for (const [name, fn] of Object.entries({ ...base, ...answers })) {
    store[name] = async (...args) => {
      calls.push([name, ...args]);
      return fn(...args);
    };
  }
  store.calls = calls;
  store.called = (name) => calls.filter((c) => c[0] === name);
  return store;
}

/** Logs in memory. */
export function logs() {
  const lines = [];
  const log = (event, fields = {}) => { lines.push({ event, ...fields }); };
  log.lines = lines;
  return log;
}

/** A good article body, as the editor saves it. */
export const DRAFT = Object.freeze({
  title: 'Judul Artikel Contoh',
  summary: 'Ringkasan artikel contoh yang cukup panjang untuk dikirim.',
  category: 'opini',
  language: 'id',
  cover: null,
  content: {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { align: null, level: 2 }, content: [{ type: 'text', text: 'Subjudul contoh' }] },
      { type: 'paragraph', attrs: { align: null }, content: [{ type: 'text', text: 'Isi artikel contoh, ditulis oleh anggota rekaan.' }] },
    ],
  },
});
