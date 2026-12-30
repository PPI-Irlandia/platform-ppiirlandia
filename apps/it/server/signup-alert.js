// The sign-up alert (docs/signup-alert.md): when a member activates their
// account in the pendataan form (B1, "Simpan dan aktifkan akun") and has no
// role yet, one message goes to the verifiers' Discord channel:
//
//   @verifikator 🆕 **Pendaftar baru menunggu verifikasi**
//   Lihat di Panel IT: https://it.ppiirlandia.com
//
// No personal data in the message: no name, email, phone, university or
// account ID. Only the role in discord.json is mentioned (allowed_mentions).
// The panel's list "Menunggu verifikasi" uses the same rule (finished
// pendataan, no role), so the account is there when the message arrives.
//
// Logto calls POST /hooks/logto on every User.Data.Updated, signed with the
// webhook's signing key. The request carries account data (name, email,
// custom data); only the account ID and whether customData.noticeRead is set
// are read, nothing is kept or logged.
//
// One alert per account, ever: ppi.signup_alerts holds the account IDs that
// already had one (rows go with the account). The row is claimed before the
// message is sent, and the message is sent once, never again: if Discord is
// down, that alert is lost and the sign-up is not affected (the member's save
// in Logto is already done). Logto sends a request again only on 408, 429 and
// 5xx; this answers 503 only before claiming (Logto or Neon not reachable),
// so a retry cannot post twice.

import { createHmac, timingSafeEqual } from 'node:crypto';

import { finishedPendataan } from './signup-data.js';

const SIGNATURE = /^[0-9a-f]{64}$/;
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ROLE_ID = /^\d{17,20}$/;
const EVENT = 'User.Data.Updated';

/** The Discord role ID from discord.json (not a secret). */
export function verifierRoleId(config) {
  const id = config?.verifierRoleId;
  if (typeof id !== 'string' || !ROLE_ID.test(id)) throw new Error('server/discord.json: verifierRoleId must be a Discord role ID (17-20 digits)');
  return id;
}

/** The Discord message: only the role, a fixed text and the panel link. */
export function alertMessage(roleId, panelUrl) {
  return {
    content: `<@&${roleId}> 🆕 **Pendaftar baru menunggu verifikasi**\nLihat di Panel IT: ${panelUrl}`,
    // Only this role is pinged, whatever the text says.
    allowed_mentions: { parse: [], roles: [roleId] },
  };
}

/** Whether `signature` (hex) is the HMAC-SHA256 of `body` with `key`. */
export function signatureOk(key, body, signature) {
  if (typeof signature !== 'string' || !SIGNATURE.test(signature)) return false;
  const expected = createHmac('sha256', key).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

/**
 * @param {object} options
 * @param {string} options.signingKey the Logto webhook's signing key
 * @param {string} options.discordUrl the Discord webhook URL (secret: never logged)
 * @param {string} options.roleId the role to mention
 * @param {string} options.panelUrl link in the message
 * @param {{ rolesOf(id: string): Promise<string[]|null> }} options.logto
 * @param {{ claimSignupAlert(id: string): Promise<boolean> }} options.store
 * @param {(event: string, fields?: object) => void} options.log
 */
export function createSignupAlert({ signingKey, discordUrl, roleId, panelUrl, logto, store, log, fetchImpl = fetch, timeoutMs = 5000 }) {
  const message = JSON.stringify(alertMessage(roleId, panelUrl));

  async function post() {
    try {
      const res = await fetchImpl(discordUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: message,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      await res.body?.cancel();
      // The status only: the answer could repeat the URL.
      log(res.ok ? 'signup_alert_sent' : 'signup_alert_failed', res.ok ? {} : { status: res.status });
    } catch {
      // The error text may hold the URL; not logged.
      log('signup_alert_failed', { reason: 'no_answer' });
    }
  }

  /**
   * One webhook request from Logto.
   * @param {Buffer} body the raw request body
   * @param {string|undefined} signature the logto-signature-sha-256 header
   * @returns {Promise<number>} the HTTP status to answer
   */
  async function handle(body, signature) {
    if (!signatureOk(signingKey, body, signature)) {
      log('signup_hook_refused', { reason: 'signature' });
      return 401;
    }
    let payload;
    try {
      payload = JSON.parse(body.toString('utf8'));
    } catch {
      return 400;
    }
    if (payload?.event !== EVENT) return 204;
    const id = payload.data?.id;
    // Not activated in the pendataan form (yet).
    if (typeof id !== 'string' || !USER_ID.test(id) || !finishedPendataan(payload.data.customData)) return 204;

    let roles;
    try {
      roles = await logto.rolesOf(id);
    } catch {
      log('signup_hook_unavailable', { reason: 'logto' });
      return 503;
    }
    // Deleted, or already has a role (verified, or imported): no alert.
    if (roles === null || roles.length > 0) return 204;

    let first;
    try {
      first = await store.claimSignupAlert(id);
    } catch {
      log('signup_hook_unavailable', { reason: 'database' });
      return 503;
    }
    if (!first) return 204;
    await post();
    return 204;
  }

  return { handle };
}
