import { describe, expect, it } from 'vitest'
import type { RunTokenClaims } from './index.ts'
import { issueRunToken, verifyRunToken } from './index.ts'

const secret = new Uint8Array(32).fill(7)
const now = 1_800_000_000_000
const claims: RunTokenClaims = {
  crew_id: 'crew_a',
  run_id: 'run_1',
  incarnation: 'inc_1',
  aud: 'sandbox',
  exp: now + 60_000,
}
const token = issueRunToken(secret, claims)
const [, payload = '', signature = ''] = token.split('.')

describe('run tokens', () => {
  it('round-trips', () => {
    expect(token).toMatch(/^crt1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
    expect(verifyRunToken(secret, token, { aud: 'sandbox', now })).toEqual({ ok: true, claims })
  })

  it('refuses a changed payload', () => {
    const changed = Buffer.from(JSON.stringify({ ...claims, run_id: 'run_2' })).toString('base64url')
    expect(verifyRunToken(secret, `crt1.${changed}.${signature}`, { aud: 'sandbox', now })).toEqual({
      ok: false,
      reason: 'bad_signature',
    })
  })

  it('refuses a changed signature', () => {
    const flipped = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1)
    expect(verifyRunToken(secret, `crt1.${payload}.${flipped}`, { aud: 'sandbox', now })).toEqual({
      ok: false,
      reason: 'bad_signature',
    })
  })

  it('refuses a token signed with another secret', () => {
    const other = new Uint8Array(32).fill(8)
    expect(verifyRunToken(other, token, { aud: 'sandbox', now })).toEqual({ ok: false, reason: 'bad_signature' })
  })

  it('refuses the wrong audience', () => {
    expect(verifyRunToken(secret, token, { aud: 'model', now })).toEqual({ ok: false, reason: 'wrong_audience' })
  })

  it('refuses an expired token', () => {
    expect(verifyRunToken(secret, token, { aud: 'sandbox', now: claims.exp })).toEqual({ ok: false, reason: 'expired' })
  })

  it('refuses a malformed token', () => {
    for (const bad of [
      '',
      'crt1.abc',
      `crt2.${payload}.${signature}`,
      `crt1.${payload}.${signature}.x`,
      'crt1.a+b.c',
    ]) {
      expect(verifyRunToken(secret, bad, { aud: 'sandbox', now })).toEqual({ ok: false, reason: 'malformed' })
    }
  })

  it('refuses a secret shorter than 32 bytes', () => {
    const short = new Uint8Array(31)
    expect(() => issueRunToken(short, claims)).toThrow(/at least 32 bytes/)
    expect(() => verifyRunToken(short, token, { aud: 'sandbox', now })).toThrow(/at least 32 bytes/)
  })
})
