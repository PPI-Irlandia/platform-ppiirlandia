// Checks the IT member's Logto access token (guardrail MEM-15).
//
// The panel page gets the token from Logto (sso.ppiirlandia.com) for the API
// resource IT_API_RESOURCE, signing in with acr_values=urn:logto:acr:mfa.
// This file accepts a token only if all of these hold, and denies everything
// else:
//   - signed by Logto's current key (key set at /oidc/jwks), ES384 or RS256
//   - header typ "at+jwt" (an access token, not an ID token)
//   - issuer = <LOGTO_ENDPOINT>/oidc, audience = IT_API_RESOURCE
//   - issued to the "PPI IT" app (client_id = LOGTO_APP_ID)
//   - not expired, has a subject (a person, not a machine)
//   - carries the permission it:panel (only the role it has it)
// Whether the authenticator app was used at this sign-in (claim acr) is
// read by usedAuthenticator(); the server checks it after the live role
// check (panel.js, gate). Nothing from the token is stored or logged.

import { createRemoteJWKSet, errors, jwtVerify } from 'jose';

// Logto signs with EC P-384 keys by default and with RSA if an admin rotates
// to RSA. Symmetric algorithms and "none" are never accepted.
export const ALGORITHMS = ['ES384', 'RS256'];
export const PANEL_PERMISSION = 'it:panel';
const MAX_TOKEN_LENGTH = 8192;
const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export class AuthError extends Error {
  /** @param {'missing'|'invalid'|'forbidden'|'unavailable'} kind */
  constructor(kind, reason) {
    super(reason);
    this.kind = kind;
    this.reason = reason;
  }
}

/** Gets the token from an "Authorization: Bearer <token>" header. */
export function bearerToken(header) {
  if (typeof header !== 'string' || header === '') {
    throw new AuthError('missing', 'no token');
  }
  const match = /^Bearer ([^\s]+)$/.exec(header);
  if (!match) {
    throw new AuthError('invalid', 'not a bearer token');
  }
  const token = match[1];
  if (token.length > MAX_TOKEN_LENGTH || !JWT_SHAPE.test(token)) {
    throw new AuthError('invalid', 'malformed token');
  }
  return token;
}

// The SSO scales to zero, and a cold Logto takes about 30 s to start. While it
// starts, a request waits up to KEY_WAIT_MS for the key set, trying again
// every KEY_RETRY_MS, instead of failing at once. Cloud Run's request timeout
// (--timeout in .github/workflows/it-deploy.yml) must stay above it.
export const KEY_WAIT_MS = 45_000;
const KEY_RETRY_MS = 2_000;
// One download attempt. A cold Cloud Run service usually holds the request
// until it is ready; a stuck attempt is dropped and tried again.
const KEY_ATTEMPT_MS = 10_000;

/** Logto unreachable or its key set unreadable (not a bad token). */
function keySetUnavailable(error) {
  // jose reports a failed download as its JWKSTimeout or JWKSInvalid, its
  // generic JOSEError (for example a 503 answer), or a network TypeError.
  return error instanceof errors.JWKSTimeout || error instanceof errors.JWKSInvalid
    || error?.constructor === errors.JOSEError
    || (error instanceof TypeError && /fetch/i.test(error.message));
}

/**
 * Wraps a jose key resolver: while the key set is unavailable, tries again
 * every `retryMs` until `waitMs` has passed in total. Any other error (wrong
 * key, bad signature) fails at once, without waiting.
 */
export function waitForKeys(keySet, { waitMs = KEY_WAIT_MS, retryMs = KEY_RETRY_MS } = {}) {
  return async function keys(protectedHeader, token) {
    const deadline = Date.now() + waitMs;
    for (;;) {
      const attempt = keySet(protectedHeader, token);
      attempt.catch(() => {}); // may settle after the deadline below
      let timer;
      const outOfTime = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new errors.JWKSTimeout()), Math.max(deadline - Date.now(), 0));
      });
      try {
        return await Promise.race([attempt, outOfTime]);
      } catch (error) {
        if (!keySetUnavailable(error) || Date.now() + retryMs >= deadline) {
          throw error;
        }
      } finally {
        clearTimeout(timer);
      }
      await new Promise((resolve) => { setTimeout(resolve, retryMs); });
    }
  };
}

/** Logto's key set from `jwksUrl`, cached, and waited for while Logto starts. */
export function remoteKeySet(jwksUrl, wait = {}) {
  return waitForKeys(createRemoteJWKSet(new URL(jwksUrl), {
    timeoutDuration: KEY_ATTEMPT_MS,
    cooldownDuration: 30_000,
    cacheMaxAge: 10 * 60_000,
  }), wait);
}

/**
 * Makes the token checker. `keySet` is a jose key resolver; production uses
 * Logto's remote key set, tests pass a local one.
 */
export function createVerifier(settings, keySet = remoteKeySet(settings.jwksUrl)) {
  return async function verify(token) {
    let payload;
    try {
      ({ payload } = await jwtVerify(token, keySet, {
        algorithms: ALGORITHMS,
        typ: 'at+jwt',
        issuer: settings.issuer,
        audience: settings.resource,
        requiredClaims: ['sub', 'exp', 'iat'],
        clockTolerance: 5,
      }));
    } catch (error) {
      // Logto still unreachable after the wait: not the member's fault, say
      // so (503). Still a denial.
      if (keySetUnavailable(error)) {
        throw new AuthError('unavailable', 'key set unavailable');
      }
      throw new AuthError('invalid', error?.code ?? 'verification failed');
    }
    if (payload.client_id !== settings.appId) {
      throw new AuthError('invalid', 'token issued to another app');
    }
    if (typeof payload.sub !== 'string' || payload.sub === '') {
      throw new AuthError('invalid', 'no subject');
    }
    const scope = typeof payload.scope === 'string' ? payload.scope.split(' ') : [];
    if (!scope.includes(PANEL_PERMISSION)) {
      throw new AuthError('forbidden', 'no it:panel permission');
    }
    return payload;
  };
}

/** Logto's authentication context: "mfa" when the member gave a code from
 * their authenticator app (or another second factor) at this sign-in. Logto
 * 1.46+ puts it in access tokens for API resources. */
export const ACR_MFA = 'urn:logto:acr:mfa';

export function usedAuthenticator(payload) {
  return payload?.acr === ACR_MFA;
}
