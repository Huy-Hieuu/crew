import { createHash, randomBytes } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs'
import { isAbsolute, join, normalize, sep } from 'node:path'

export interface ArtifactFiles {
  // Writes to a temporary file, fsyncs, renames to its hash path. Returns the hash and size.
  // Writing the same bytes twice keeps one file.
  put(bytes: Uint8Array): { sha256: string; size: number; storageRef: string }
  get(storageRef: string): Uint8Array
}

// Test seam: runs between the fsync of the temporary file and its rename.
export interface ArtifactHooks {
  beforeRename?: (tempPath: string) => void
}

function fsyncDir(dir: string): void {
  const fd = openSync(dir, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

// `crewDir` is <home>/crews/<crew_id>; storage refs are relative to it, e.g. artifacts/ab/ab12...
export function artifactFiles(crewDir: string, hooks: ArtifactHooks = {}): ArtifactFiles {
  const root = join(crewDir, 'artifacts')
  const tmpDir = join(root, 'tmp')
  return {
    put(bytes) {
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      const storageRef = `artifacts/${sha256.slice(0, 2)}/${sha256}`
      const finalPath = join(crewDir, storageRef)
      const result = { sha256, size: bytes.byteLength, storageRef }
      if (existsSync(finalPath)) return result
      mkdirSync(tmpDir, { recursive: true })
      const shardDir = join(root, sha256.slice(0, 2))
      mkdirSync(shardDir, { recursive: true })
      const tempPath = join(tmpDir, `${sha256}.${randomBytes(6).toString('hex')}`)
      const fd = openSync(tempPath, 'wx', 0o600)
      try {
        let offset = 0
        while (offset < bytes.byteLength) offset += writeSync(fd, bytes, offset)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      hooks.beforeRename?.(tempPath)
      renameSync(tempPath, finalPath)
      fsyncDir(shardDir)
      return result
    },
    get(storageRef) {
      const relative = normalize(storageRef)
      if (isAbsolute(relative) || !relative.startsWith(`artifacts${sep}`) || relative.split(sep).includes('..')) {
        throw new Error(`artifacts: invalid storage ref ${storageRef}`)
      }
      return new Uint8Array(readFileSync(join(crewDir, relative)))
    },
  }
}
