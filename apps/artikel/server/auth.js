// Checks the access tokens Tulis Artikel accepts.
//
// Members: the page gets two tokens from Logto (sso.ppiirlandia.com):
//   - for the dashboard's API resource APPS_RESOURCE
//     (https://platform.ppiirlandia.com/apps) with the permission
//     app:artikel, which all five member roles have: writing;
//   - for the app's own API resource REVIEW_RESOURCE
//     (https://artikel.ppiirlandia.com/api) with the permission
//     artikel:review, which only the role board has: the review.
// A token is accepted only if all of these hold, and everything else is
// denied:
//   - signed by Logto's current key (key set at /oidc/jwks), ES384 or RS256
//   - header typ "at+jwt" (an access token, not an ID token)
//   - issuer = <LOGTO_ENDPOINT>/oidc, audience = the resource above
//   - issued to the "PPI Artikel" app (client_id = ARTIKEL_APP_ID), so a
//     token of another app copied into this site is refused
//   - not expired, has a subject (a person, not a machine)
//   - carries the permission (apps/sso/config/logto.yaml)
// It runs on every API request, not only at sign-in, so a role removed in
// Logto stops working as soon as the member's token expires.
// Only the subject (the account ID) is used; the article functions in
// apps/sso/sql/artikel.sql check it again. Nothing from a token is logged.
//
// The daily clean-up (POST /jobs/cleanup): a GitHub Actions OIDC token of
// .github/workflows/artikel-cleanup.yml on main in this repo, with the
// app's address as audience. No secret is stored for it.

import { createRemoteJWKSet, errors, jwtVerify } from 'jose';

// Logto signs with EC P-384 keys by default and with RSA if an admin rotates
// to RSA. Symmetric algorithms and "none" are never accepted.
export const ALGORITHMS = ['ES384', 'RS256'];
export const WRITE_PERMISSION = 'app:artikel';
export const REVIEW_PERMISSION = 'artikel:review';
const MAX_TOKEN_LENGTH = 8192;
const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export const GITHUB_ISSUER = 'https://token.actions.githubusercontent.com';
export const GITHUB_REPOSITORY = 'PPI-Irlandia/platform-ppiirlandia';
export const CLEANUP_WORKFLOW = `${GITHUB_REPOSITORY}/.github/workflows/artikel-cleanup.yml@refs/heads/main`;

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
// (--timeout in .github/workflows/artikel-deploy.yml) must stay above it.
export const KEY_WAIT_MS = 45_000;
const KEY_RETRY_MS = 2_000;
// One download attempt. A cold Cloud Run service usually holds the request
// until it is ready; a stuck attempt is dropped and tried again.
const KEY_ATTEMPT_MS = 10_000;

/** The key set unreachable or unreadable (not a bad token). */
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

/** A key set from `jwksUrl`, cached, and waited for while it starts. */
export function remoteKeySet(jwksUrl, wait = {}) {
  return waitForKeys(createRemoteJWKSet(new URL(jwksUrl), {
    timeoutDuration: KEY_ATTEMPT_MS,
    cooldownDuration: 30_000,
    cacheMaxAge: 10 * 60_000,
  }), wait);
}

/**
 * Makes a member token checker for one API resource and its permission.
 * `keySet` is a jose key resolver; production uses Logto's remote key set
 * (one for both checkers), tests pass a local one.
 */
export function createVerifier(settings, { resource, permission }, keySet = remoteKeySet(settings.jwksUrl)) {
  return async function verify(token) {
    let payload;
    try {
      ({ payload } = await jwtVerify(token, keySet, {
        algorithms: ALGORITHMS,
        typ: 'at+jwt',
        issuer: settings.issuer,
        audience: resource,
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
    if (!scope.includes(permission)) {
      throw new AuthError('forbidden', `no ${permission} permission`);
    }
    return payload;
  };
}

/** Both member checkers, sharing Logto's key set. */
export function createVerifiers(settings, keySet = remoteKeySet(settings.jwksUrl)) {
  return {
    write: createVerifier(settings, { resource: settings.resource, permission: WRITE_PERMISSION }, keySet),
    review: createVerifier(settings, { resource: settings.reviewResource, permission: REVIEW_PERMISSION }, keySet),
  };
}

/**
 * The clean-up job's checker: a GitHub Actions OIDC token (RS256) from the
 * scheduled or manually started workflow artikel-cleanup.yml on main of
 * this repo, for this app's address. Anything else is refused.
 */
export function createJobVerifier(settings, keySet = remoteKeySet(settings.githubJwksUrl)) {
  return async function verifyJob(token) {
    let payload;
    try {
      ({ payload } = await jwtVerify(token, keySet, {
        algorithms: ['RS256'],
        issuer: GITHUB_ISSUER,
        audience: settings.publicUrl,
        requiredClaims: ['sub', 'exp', 'iat'],
        clockTolerance: 5,
        maxTokenAge: '15m',
      }));
    } catch (error) {
      if (keySetUnavailable(error)) throw new AuthError('unavailable', 'key set unavailable');
      throw new AuthError('invalid', error?.code ?? 'verification failed');
    }
    if (payload.repository !== GITHUB_REPOSITORY || payload.ref !== 'refs/heads/main'
        || payload.workflow_ref !== CLEANUP_WORKFLOW
        || !['schedule', 'workflow_dispatch'].includes(payload.event_name)) {
      throw new AuthError('forbidden', 'not the clean-up workflow');
    }
    return payload;
  };
}
