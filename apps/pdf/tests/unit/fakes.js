// Made-up settings and a local signing key for the unit tests. No real
// member data: every account ID and link here is invented.
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';

import { createVerifier } from '../../server/auth.js';

export const SETTINGS = Object.freeze({
  port: 8080,
  logtoEndpoint: 'http://sso.example.test',
  issuer: 'http://sso.example.test/oidc',
  jwksUrl: 'http://sso.example.test/oidc/jwks',
  appId: 'pdfapp000001',
  resource: 'http://platform.example.test/apps',
  publicUrl: 'http://pdf.example.test',
  platformUrl: 'http://platform.example.test',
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
    scope: 'app:pdf',
    ...claims,
  })
    .setProtectedHeader({ alg: 'ES384', typ: 'at+jwt', kid: 'k1', ...header })
    .sign(privateKey);
}

export const verify = createVerifier(SETTINGS, keySet);
