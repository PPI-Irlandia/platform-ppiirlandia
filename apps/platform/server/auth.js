// Checks the member's Logto access token and works out which apps it allows.
//
// The dashboard page gets the token from Logto (sso.ppiirlandia.com) for the
// API resource APPS_RESOURCE. Logto puts in only the "app:<id>" permissions
// that the member's roles have. This file accepts a token only if all of
// these hold, and denies everything else:
//   - signed by Logto's current key (key set at /oidc/jwks), ES384 or RS256
//   - header typ "at+jwt" (an access token, not an ID token)
//   - issuer = <LOGTO_ENDPOINT>/oidc, audience = APPS_RESOURCE
//   - issued to the PPI Platform app (client_id = LOGTO_APP_ID)
//   - not expired, has a subject (a member, not a machine)
// Nothing from the token is stored or logged.

import { createRemoteJWKSet, errors, jwtVerify } from 'jose';

// Logto signs with EC P-384 keys by default and with RSA if an admin rotates
// to RSA. Symmetric algorithms and "none" are never accepted.
export const ALGORITHMS = ['ES384', 'RS256'];
const MAX_TOKEN_LENGTH = 8192;
const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export class AuthError extends Error {
  /** @param {'missing'|'invalid'|'unavailable'} kind */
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

/**
 * Makes the token checker. `keySet` is a jose key resolver; production uses
 * Logto's remote key set, tests pass a local one.
 */
export function createVerifier(settings, keySet = createRemoteJWKSet(new URL(settings.jwksUrl), {
  timeoutDuration: 5000,
  cooldownDuration: 30_000,
  cacheMaxAge: 10 * 60_000,
})) {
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
      // Logto unreachable or its key set unreadable: not the member's fault,
      // say so (503). Still a denial. jose reports a failed download as a
      // network TypeError or as its generic JOSEError.
      if (error instanceof errors.JWKSTimeout || error instanceof errors.JWKSInvalid
        || error?.constructor === errors.JOSEError
        || (error instanceof TypeError && /fetch/i.test(error.message))) {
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
    return payload;
  };
}

/** The apps whose permission is in the token's "scope" claim. Deny by default. */
export function allowedApps(apps, payload) {
  const scope = typeof payload?.scope === 'string' ? payload.scope : '';
  const granted = new Set(scope.split(' ').filter(Boolean));
  return apps.filter((app) => granted.has(app.permission));
}
