import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findTrialImports } from './check-boundaries.ts'

describe('findTrialImports', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'crew-boundaries-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function write(file: string, content: string): void {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
  }

  it('accepts clean files and ignores comments and ordinary strings', () => {
    write(
      'packages/demo/src/index.ts',
      `import { readFileSync } from 'node:fs'
// import '@crew-trial/comment'
const example = "import '@crew-trial/string'"
export { readFileSync, example }
`,
    )
    expect(findTrialImports(root)).toEqual([])
  })

  it('reports workspace and relative trial imports with their source lines', () => {
    write('packages/demo/src/index.ts', "// Header\nimport '@crew-trial/x'\nimport '../../trials/x/src/a.ts'\n")
    expect(findTrialImports(root)).toEqual([
      { file: 'packages/demo/src/index.ts', line: 2, specifier: '@crew-trial/x' },
      { file: 'packages/demo/src/index.ts', line: 3, specifier: '../../trials/x/src/a.ts' },
    ])
  })

  it('checks exports, dynamic imports and type imports in app TSX files', () => {
    write(
      'apps/demo/src/index.tsx',
      `export { value } from '@crew-trial/export'
export * from '../../trials/x/src/a.ts'
const lazy = import('@crew-trial/dynamic')
type Trial = import('@crew-trial/types').Trial
`,
    )
    expect(findTrialImports(root)).toEqual([
      { file: 'apps/demo/src/index.tsx', line: 1, specifier: '@crew-trial/export' },
      { file: 'apps/demo/src/index.tsx', line: 2, specifier: '../../trials/x/src/a.ts' },
      { file: 'apps/demo/src/index.tsx', line: 3, specifier: '@crew-trial/dynamic' },
      { file: 'apps/demo/src/index.tsx', line: 4, specifier: '@crew-trial/types' },
    ])
  })

  it('skips dependencies, non-TypeScript files and trial workspaces', () => {
    write('packages/demo/node_modules/vendor/index.ts', "import '@crew-trial/vendor'")
    write('apps/demo/src/index.js', "import '@crew-trial/javascript'")
    write('trials/demo/src/index.ts', "import '@crew-trial/other'")
    expect(findTrialImports(root)).toEqual([])
  })

  it('accepts a repository with no product directories', () => {
    expect(findTrialImports(root)).toEqual([])
  })
})
