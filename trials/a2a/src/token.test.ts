import { beforeAll, describe, expect, it } from 'vitest'
import { generateCrewKeys } from './keys.ts'
import type { CrewKeys } from './keys.ts'
import { createTokenVerifier, signToken } from './token.ts'

const issuer = 'crew-a'
const audience = 'https://crew-b.example/.well-known/agent-card.json'
let caller: CrewKeys
let unknown: CrewKeys

beforeAll(async () => {
  caller = await generateCrewKeys()
  unknown = await generateCrewKeys()
})

describe('caller token', () => {
  it('accepts a valid Ed25519 token from the pinned caller', async () => {
    const verify = createTokenVerifier(caller.public_key, issuer, audience)
    await expect(verify(`Bearer ${await signToken(caller.private_key, issuer, audience)}`)).resolves.toBe(issuer)
  })

  it('refuses a token signed with an unknown key', async () => {
    const verify = createTokenVerifier(caller.public_key, issuer, audience)
    await expect(verify(`Bearer ${await signToken(unknown.private_key, issuer, audience)}`)).rejects.toThrow(
      'invalid_signature',
    )
  })

  it('refuses a wrong audience', async () => {
    const verify = createTokenVerifier(caller.public_key, issuer, audience)
    await expect(
      verify(`Bearer ${await signToken(caller.private_key, issuer, 'https://other.example')}`),
    ).rejects.toThrow('wrong_audience')
  })

  it('refuses an expired token', async () => {
    const verify = createTokenVerifier(caller.public_key, issuer, audience)
    const issuedAt = Math.floor(Date.now() / 1000) - 120
    const token = await signToken(caller.private_key, issuer, audience, { issuedAt, expiresAt: issuedAt + 60 })
    await expect(verify(`Bearer ${token}`)).rejects.toThrow('expired_token')
  })

  it('refuses a reused jti, including concurrently verified requests', async () => {
    const verify = createTokenVerifier(caller.public_key, issuer, audience)
    const token = await signToken(caller.private_key, issuer, audience)
    const results = await Promise.allSettled([verify(`Bearer ${token}`), verify(`Bearer ${token}`)])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({ reason: { reason: 'reused_jti' } })
  })

  it('refuses tokens with more than 60 seconds of lifetime', async () => {
    const verify = createTokenVerifier(caller.public_key, issuer, audience)
    const issuedAt = Math.floor(Date.now() / 1000)
    const token = await signToken(caller.private_key, issuer, audience, { issuedAt, expiresAt: issuedAt + 61 })
    await expect(verify(`Bearer ${token}`)).rejects.toThrow('invalid_claims')
  })

  it('refuses missing authorization and a future issue time', async () => {
    const verify = createTokenVerifier(caller.public_key, issuer, audience)
    await expect(verify(undefined)).rejects.toThrow('missing_token')
    const token = await signToken(caller.private_key, issuer, audience, {
      issuedAt: Math.floor(Date.now() / 1000) + 10,
    })
    await expect(verify(`Bearer ${token}`)).rejects.toThrow('invalid_claims')
  })
})
