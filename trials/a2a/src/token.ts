import { randomUUID } from 'node:crypto'
import { errors, importJWK, jwtVerify, SignJWT } from 'jose'
import type { JWK } from 'jose'

export type RefusalReason =
  'missing_token' | 'invalid_signature' | 'wrong_audience' | 'expired_token' | 'reused_jti' | 'invalid_claims'

export class TokenRefusal extends Error {
  readonly reason: RefusalReason

  constructor(reason: RefusalReason) {
    super(reason)
    this.reason = reason
  }
}

export interface TokenClaims {
  issuedAt?: number
  expiresAt?: number
  jti?: string
}

export async function signToken(privateKey: JWK, issuer: string, audience: string, claims: TokenClaims = {}) {
  const issuedAt = claims.issuedAt ?? Math.floor(Date.now() / 1000)
  return new SignJWT({})
    .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT' })
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt(issuedAt)
    .setExpirationTime(claims.expiresAt ?? issuedAt + 60)
    .setJti(claims.jti ?? randomUUID())
    .sign(await importJWK(privateKey, 'EdDSA'))
}

export function createTokenVerifier(publicKey: JWK, issuer: string, audience: string) {
  const key = importJWK(publicKey, 'EdDSA')
  const seen = new Map<string, number>()

  return async (authorization: string | undefined) => {
    if (!authorization?.startsWith('Bearer ') || !authorization.slice(7)) throw new TokenRefusal('missing_token')
    try {
      const { payload } = await jwtVerify(authorization.slice(7), await key, {
        algorithms: ['EdDSA'],
        issuer,
        audience,
        requiredClaims: ['iss', 'aud', 'iat', 'exp', 'jti'],
      })
      const now = Math.floor(Date.now() / 1000)
      const { iat, exp, jti } = payload
      if (
        !Number.isInteger(iat) ||
        !Number.isInteger(exp) ||
        iat === undefined ||
        exp === undefined ||
        iat > now ||
        exp <= iat ||
        exp - iat > 60 ||
        typeof jti !== 'string' ||
        jti.length === 0
      ) {
        throw new TokenRefusal('invalid_claims')
      }
      for (const [id, expiry] of seen) if (expiry <= now) seen.delete(id)
      if (seen.has(jti)) throw new TokenRefusal('reused_jti')
      seen.set(jti, exp)
      return payload.iss!
    } catch (error) {
      if (error instanceof TokenRefusal) throw error
      if (error instanceof errors.JWTExpired) throw new TokenRefusal('expired_token')
      if (error instanceof errors.JWTClaimValidationFailed && error.claim === 'aud') {
        throw new TokenRefusal('wrong_audience')
      }
      if (error instanceof errors.JWSSignatureVerificationFailed) throw new TokenRefusal('invalid_signature')
      throw new TokenRefusal('invalid_claims')
    }
  }
}
