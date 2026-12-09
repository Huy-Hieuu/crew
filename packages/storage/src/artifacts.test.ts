import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { artifactFiles } from './artifacts.ts'
import { openCrewStore } from './index.ts'
import { tempHome } from './test-fixtures.ts'

const newHome = tempHome()
const bytes = new TextEncoder().encode('# Summary\nIt works.\n')
const sha = createHash('sha256').update(bytes).digest('hex')

describe('artifact files', () => {
  it('stores the same bytes once under their hash and reads them back', () => {
    const home = newHome()
    const store = openCrewStore({ home, crewId: 'crew_a' })
    const first = store.artifacts.put(bytes)
    const second = store.artifacts.put(new Uint8Array(bytes))
    expect(first).toEqual({ sha256: sha, size: bytes.byteLength, storageRef: `artifacts/${sha.slice(0, 2)}/${sha}` })
    expect(second).toEqual(first)
    const shard = join(home, 'crews', 'crew_a', 'artifacts', sha.slice(0, 2))
    expect(readdirSync(shard)).toEqual([sha])
    expect(store.artifacts.get(first.storageRef)).toEqual(bytes)
    expect(store.artifacts.put(new Uint8Array())).toMatchObject({ size: 0 })
    expect(() => store.artifacts.get('../../other/crew.db')).toThrow(/invalid storage ref/)
    store.close()
  })

  it('leaves no file at the hash path when it crashes before the rename', () => {
    const crewDir = join(newHome(), 'crews', 'crew_a')
    let tempPath = ''
    const crashing = artifactFiles(crewDir, {
      beforeRename(path) {
        tempPath = path
        throw new Error('crash')
      },
    })
    expect(() => crashing.put(bytes)).toThrow('crash')
    const finalPath = join(crewDir, 'artifacts', sha.slice(0, 2), sha)
    expect(existsSync(tempPath)).toBe(true)
    expect(existsSync(finalPath)).toBe(false)

    // A later write of the same bytes completes normally.
    const files = artifactFiles(crewDir)
    expect(files.put(bytes).sha256).toBe(sha)
    expect(files.get(`artifacts/${sha.slice(0, 2)}/${sha}`)).toEqual(bytes)
  })
})
