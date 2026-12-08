# P0-01 - Repository skeleton

Phase: 0.
Wave: 1.
Depends on: none.
Can run in parallel with: P0-06.

## Goal

Create the smallest monorepo that every later task builds on: Node.js 26, TypeScript, npm workspaces, lint, format, type check, tests, and a CI workflow that runs all four on every pull request.
It contains no product code.

## Read first

- [Implementation README](../README.md), especially "Ground rules for every task".
- [Decision 0012: Language](../../decisions/0012-language.md).
- [Plan, Phase 0](../../plan.md#phase-0---prove-the-risky-assumptions): trial code is thrown away.
- [CONTRIBUTING.md](../../../CONTRIBUTING.md).
- If `apps/console` exists on `main`, read `apps/console/package.json`, `apps/console/tsconfig.json`, `apps/console/eslint.config.js` and `.github/workflows/console.yml`.
  The Console is a standalone npm package today ([PR #2](https://github.com/Huy-Hieuu/crew/pull/2)), and this task must not break it.

## Create

```text
.node-version                 26
.editorconfig
.prettierrc.json
.prettierignore
package.json                  root, private, npm workspaces
package-lock.json
tsconfig.base.json
tsconfig.json                 the workspace-wide type check
eslint.config.js
vitest.config.ts
.github/workflows/ci.yml
scripts/check-boundaries.ts
scripts/check-boundaries.test.ts
packages/.gitkeep
trials/README.md              one paragraph: what trials are and that they are deleted at the end of Phase 0
```

Also add a "Development setup" section to `CONTRIBUTING.md`: install Node.js 26, run `npm ci`, run `npm run check`.
Do not edit `README.md`.

## Interfaces and data shapes

Root `package.json`:

```json
{
  "name": "crew",
  "private": true,
  "type": "module",
  "license": "Apache-2.0",
  "engines": { "node": ">=26.13.0" },
  "workspaces": ["packages/*", "trials/*"],
  "scripts": {
    "format": "prettier --write .",
    "format:check": "prettier --check .",
    "lint": "eslint .",
    "typecheck": "tsc -p tsconfig.json",
    "test": "vitest run",
    "check:boundaries": "node scripts/check-boundaries.ts",
    "check": "npm run format:check && npm run lint && npm run typecheck && npm run test"
  }
}
```

- Workspaces are listed by path, not `apps/*`.
  `apps/console` joins the workspace only in P1-13, and each later task that creates an app adds its own path (P1-09 adds `apps/agent-runner`, P1-12 adds `apps/server`, P1-14 adds `tests/e2e`).
- Dev dependencies at the root: `typescript` 6, `@types/node` 26, `eslint`, `@eslint/js`, `typescript-eslint`, `globals`, `prettier`, `vitest`.
  Use the same major versions as `apps/console/package.json` where both use a tool.

`tsconfig.base.json` compiler options:

```json
{
  "target": "ES2024",
  "lib": ["ES2024"],
  "module": "nodenext",
  "moduleResolution": "nodenext",
  "types": ["node"],
  "strict": true,
  "noUncheckedIndexedAccess": true,
  "noUnusedLocals": true,
  "noUnusedParameters": true,
  "noFallthroughCasesInSwitch": true,
  "verbatimModuleSyntax": true,
  "isolatedModules": true,
  "erasableSyntaxOnly": true,
  "allowImportingTsExtensions": true,
  "noEmit": true,
  "skipLibCheck": true
}
```

`tsconfig.json` extends the base and includes `packages/*/src`, `apps/agent-runner/src`, `apps/server/src`, `trials/*/src`, `tests/*/src` and `scripts`.
It excludes `apps/console`, which has its own config until P1-13.

`.prettierrc.json` matches the existing Console style: `{ "semi": false, "singleQuote": true, "printWidth": 120 }`.
`.prettierignore` lists `*.md`, `package-lock.json`, `apps/console/` and `node_modules/`.
Markdown is excluded because the project writes one sentence per line and Prettier would reflow tables.

`eslint.config.js` is one flat config:

- `@eslint/js` recommended and `typescript-eslint` recommended for `**/*.ts`, with Node globals.
- Ignores `apps/console/**` and `node_modules/**`.
- For files under `packages/**` and `apps/**`, `no-restricted-imports` forbids the patterns `@crew-trial/*` and `**/trials/**`, with the message "Product code must not import trial code".

`scripts/check-boundaries.ts` exports `findTrialImports(root: string): Violation[]`, where `Violation` is `{ file: string; line: number; specifier: string }`.
It scans `.ts` and `.tsx` files under `packages/` and `apps/` (skipping `node_modules`) for import or export specifiers that start with `@crew-trial/` or contain `/trials/`.
Run as a script, it prints each violation and exits with 1, or prints `PASS boundaries` and exits with 0.

`.github/workflows/ci.yml`:

- Name `ci`, on `pull_request` and on `push` to `main`, with `permissions: contents: read`.
- One job `check` on `ubuntu-latest`: checkout, `actions/setup-node` with `node-version-file: .node-version` and npm cache, `npm ci`, then `npm run check` and `npm run check:boundaries`.
- Use the same major versions of the checkout and setup-node actions as `.github/workflows/console.yml`, if that file exists.
- Leave `.github/workflows/console.yml` unchanged.

## Steps

1. Create the files above and run `npm install` to produce `package-lock.json`.
2. Confirm that Node runs a `.ts` file that imports a workspace package through its `exports` entry (create a throwaway package to try it, then delete it).
3. Write `scripts/check-boundaries.test.ts` with Vitest: a temporary directory with a clean file finds nothing, and files that import `@crew-trial/x` or `../../trials/x/src/a.ts` are each reported with the right line.
4. Configure Vitest so a run with no other test files passes, and so `**/*.docker.test.ts` and `**/*.live.test.ts` are included (later tasks gate them themselves), and so `tests/e2e/**` and `apps/console/**` are excluded (each runs its own tests).
5. Add the "Development setup" section to `CONTRIBUTING.md`.
6. Run every acceptance check below.

## Acceptance

Run from the repository root and paste the output into the pull request:

1. `npm ci && npm run check && npm run check:boundaries` exits with 0 on a clean clone.
2. Each check fails when it should.
   Show each with a temporary change that is not committed:
   a badly formatted `.ts` file fails `npm run format:check`;
   an unused variable fails `npm run lint`;
   `const n: number = 'x'` fails `npm run typecheck`;
   `expect(1).toBe(2)` fails `npm test`.
3. A file `packages/demo/src/index.ts` containing `import '@crew-trial/x'` fails both `npm run lint` and `npm run check:boundaries`.
4. `npx vitest run scripts/check-boundaries.test.ts` passes.
5. The `ci` workflow runs on the pull request and is green.
6. If `apps/console` exists, `cd apps/console && npm ci && npm run check` still passes, and the root `npm run check` does not lint, format or type check its files.

## Out of scope

- Any product package or app.
- Any trial code beyond `trials/README.md`.
- Moving `apps/console` into the workspace (P1-13).
- Release tooling, Docker files, and changes to `README.md`.

## Deliverable

One pull request titled `P0-01: Repository skeleton`.
