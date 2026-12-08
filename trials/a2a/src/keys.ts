import { exportJWK, generateKeyPair } from 'jose'
import type { JWK } from 'jose'

export interface CrewKeys {
  private_key: JWK
  public_key: JWK
}

export async function generateCrewKeys(): Promise<CrewKeys> {
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true })
  return { private_key: await exportJWK(privateKey), public_key: await exportJWK(publicKey) }
}
