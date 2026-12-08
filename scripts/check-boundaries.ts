import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'

export type Violation = { file: string; line: number; specifier: string }

export function findTrialImports(root: string): Violation[] {
  const violations: Violation[] = []

  function scan(directory: string): void {
    let entries
    try {
      entries = readdirSync(directory, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }

    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === 'node_modules') continue
      const file = join(directory, entry.name)
      if (entry.isDirectory()) {
        scan(file)
      } else if (entry.isFile() && /\.tsx?$/.test(entry.name)) {
        const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)

        function visit(node: ts.Node): void {
          let specifier: ts.Node | undefined
          if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
            specifier = node.moduleSpecifier
          } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
            specifier = node.arguments[0]
          } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
            specifier = node.argument.literal
          }

          if (
            specifier &&
            ts.isStringLiteralLike(specifier) &&
            (specifier.text.startsWith('@crew-trial/') || specifier.text.includes('/trials/'))
          ) {
            violations.push({
              file: relative(root, file),
              line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
              specifier: specifier.text,
            })
          }
          ts.forEachChild(node, visit)
        }

        visit(source)
      }
    }
  }

  scan(join(root, 'packages'))
  scan(join(root, 'apps'))
  return violations
}

if (import.meta.main) {
  const violations = findTrialImports(process.cwd())
  for (const { file, line, specifier } of violations) {
    console.error(`${file}:${line}: Product code must not import trial code: ${specifier}`)
  }
  if (violations.length > 0) {
    process.exitCode = 1
  } else {
    console.log('PASS boundaries')
  }
}
