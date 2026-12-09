// Short-lived run tokens checked by the Model Gateway (aud 'model') and the sandbox listener (aud 'sandbox').
// Format: crt1.<base64url(JSON claims)>.<base64url(HMAC-SHA256(secret, "crt1." + payload))>
import { createHmac, timingSafeEqual } from 'node:crypto'

export interface RunTokenClaims {
  crew_id: string
  run_id: string
  incarnation: string
  aud: 'model' | 'sandbox'
  /** Expiry, epoch milliseconds. */
  exp: number
}

export type RunTokenFailure = 'malformed' | 'bad_signature' | 'expired' | 'wrong_audience'

export type RunTokenVerification = { ok: true; claims: RunTokenClaims } | { ok: false; reason: RunTokenFailure }

const PREFIX = 'crt1.'
const MIN_SECRET_BYTES = 32

function sign(secret: Uint8Array, payload: string): Buffer {
  if (secret.byteLength < MIN_SECRET_BYTES) {
    throw new Error(`run token secret must be at least ${MIN_SECRET_BYTES} bytes`)
  }
  return createHmac('sha256', secret)
    .update(PREFIX + payload)
    .digest()
}

function isClaims(value: unknown): value is RunTokenClaims {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const claims = value as Record<string, unknown>
  return (
    Object.keys(claims).length === 5 &&
    typeof claims.crew_id === 'string' &&
    typeof claims.run_id === 'string' &&
    typeof claims.incarnation === 'string' &&
    (claims.aud === 'model' || claims.aud === 'sandbox') &&
    typeof claims.exp === 'number' &&
    Number.isFinite(claims.exp)
  )
}

export function issueRunToken(secret: Uint8Array, claims: RunTokenClaims): string {
  const { crew_id, run_id, incarnation, aud, exp } = claims
  const payload = Buffer.from(JSON.stringify({ crew_id, run_id, incarnation, aud, exp })).toString('base64url')
  return `${PREFIX}${payload}.${sign(secret, payload).toString('base64url')}`
}

export function verifyRunToken(
  secret: Uint8Array,
  token: string,
  expect: { aud: 'model' | 'sandbox'; now: number },
): RunTokenVerification {
  const parts = token.split('.')
  const BASE64URL = /^[A-Za-z0-9_-]+$/
  if (parts.length !== 3 || parts[0] !== 'crt1') return { ok: false, reason: 'malformed' }
  const [, payload = '', signature = ''] = parts
  if (!BASE64URL.test(payload) || !BASE64URL.test(signature)) return { ok: false, reason: 'malformed' }

  const expected = sign(secret, payload)
  const given = Buffer.from(signature, 'base64url')
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    return { ok: false, reason: 'bad_signature' }

  let claims: unknown
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch {
    return { ok: false, reason: 'malformed' }
  }
  if (!isClaims(claims)) return { ok: false, reason: 'malformed' }
  if (claims.aud !== expect.aud) return { ok: false, reason: 'wrong_audience' }
  if (expect.now >= claims.exp) return { ok: false, reason: 'expired' }
  return { ok: true, claims }
}
