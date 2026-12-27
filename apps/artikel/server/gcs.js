// The photos in the private bucket ppi-ie-artikel-images (europe-west1,
// public access prevention enforced, uniform access, soft delete 7 days).
// The Cloud Run service's own account (ppi-ie-artikel) has rights on this
// bucket only; its token comes from the metadata server, so there is no key
// anywhere. Plain Cloud Storage JSON API calls with fetch:
//   put     upload, only if no object has that name yet (ifGenerationMatch=0)
//   get     download (null if it is gone)
//   remove  delete (an object already gone counts as deleted)
// Object names are the photos' random IDs (32 hex digits), never a file
// name. Nothing about a photo is logged.

const TIMEOUT_MS = 15_000;
// Ask for a new token a minute before the old one ends.
const EARLY_MS = 60_000;
const NAME = /^[0-9a-f]{32}$/;

export class StorageError extends Error {
  constructor(reason, status) {
    super(reason);
    this.reason = reason;
    this.status = status;
  }
}

/**
 * @param {object} options
 * @param {string} options.bucket       the bucket name
 * @param {string} options.apiUrl       https://storage.googleapis.com (tests: a fake)
 * @param {string} options.metadataUrl  http://metadata.google.internal (tests: a fake)
 * @param {typeof fetch} [options.fetch]
 * @param {() => number} [options.now]
 */
export function createStorage({ bucket, apiUrl, metadataUrl, fetch: fetcher = globalThis.fetch, now = () => Date.now() }) {
  let cached = null;

  async function token() {
    if (cached && cached.until > now()) return cached.value;
    let res;
    try {
      res = await fetcher(`${metadataUrl}/computeMetadata/v1/instance/service-accounts/default/token`, {
        headers: { 'Metadata-Flavor': 'Google' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new StorageError('token_unreachable');
    }
    if (!res.ok) throw new StorageError('token_refused', res.status);
    const body = await res.json().catch(() => null);
    if (typeof body?.access_token !== 'string' || !Number.isFinite(body?.expires_in)) throw new StorageError('token_invalid');
    cached = { value: body.access_token, until: now() + body.expires_in * 1000 - EARLY_MS };
    return cached.value;
  }

  async function call(url, init = {}) {
    let res;
    try {
      res = await fetcher(url, {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${await token()}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      if (error instanceof StorageError) throw error;
      throw new StorageError('unreachable');
    }
    // A token that stopped working: forget it, the next call gets a new one.
    if (res.status === 401) cached = null;
    return res;
  }

  const checkName = (name) => {
    if (!NAME.test(name)) throw new StorageError('name');
    return name;
  };
  const object = (name) => `${apiUrl}/storage/v1/b/${encodeURIComponent(bucket)}/o/${checkName(name)}`;

  return {
    async put(name, mime, body) {
      const url = `${apiUrl}/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?uploadType=media&name=${checkName(name)}&ifGenerationMatch=0`;
      const res = await call(url, { method: 'POST', headers: { 'Content-Type': mime }, body });
      await res.arrayBuffer().catch(() => {});
      if (!res.ok) throw new StorageError('put_failed', res.status);
    },

    /** The photo's bytes, or null if it is gone. */
    async get(name) {
      const res = await call(`${object(name)}?alt=media`);
      if (res.status === 404) {
        await res.arrayBuffer().catch(() => {});
        return null;
      }
      if (!res.ok) {
        await res.arrayBuffer().catch(() => {});
        throw new StorageError('get_failed', res.status);
      }
      try {
        return Buffer.from(await res.arrayBuffer());
      } catch {
        throw new StorageError('get_failed');
      }
    },

    async remove(name) {
      const res = await call(object(name), { method: 'DELETE' });
      await res.arrayBuffer().catch(() => {});
      if (!res.ok && res.status !== 404) throw new StorageError('delete_failed', res.status);
    },
  };
}
