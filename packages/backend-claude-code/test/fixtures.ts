// Reads the CLI fixtures for the parser and error tests; the fake CLI replays the same files.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RunEvent, SessionRef } from '@crew/contracts'
import type { ProcessExit } from '../src/errors.ts'
import { createParser } from '../src/parse.ts'

export const FIXTURE_SESSION_ID = '0b7c4f6e-8a2d-4c1e-9f3a-5d6b7c8e9f01'

export type FixtureName = 'success' | 'killed-mid-turn' | 'auth-failure' | 'usage-limit' | 'provider-error'

const dir = join(import.meta.dirname, 'fixtures')
const exits = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')) as Record<string, { exit_code: number | null }>

export function fixtureLines(name: FixtureName, sessionId = FIXTURE_SESSION_ID): string[] {
  return readFileSync(join(dir, `${name}.jsonl`), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => line.replaceAll('{{session_id}}', sessionId))
}

/** How the CLI ends after the fixture: its exit code, or SIGKILL for a run killed mid-turn. */
export function fixtureExit(name: FixtureName): ProcessExit {
  const code = exits[name]?.exit_code ?? null
  return code === null ? { code: null, signal: 'SIGKILL' } : { code, signal: null }
}

export function sessionRefFor(sessionId: string): SessionRef {
  return {
    backend: 'claude-code',
    bot_id: 'bot_1',
    volume_ref: 'vol_1',
    session_id: sessionId,
    session_path: 'projects/-bot-workspace',
  }
}

export function parseLines(lines: string[], exit: ProcessExit): RunEvent[] {
  let turn = 0
  const parser = createParser({
    sessionId: FIXTURE_SESSION_ID,
    sessionRef: sessionRefFor,
    newTurnId: () => `turn_${++turn}`,
  })
  return [...lines.flatMap((line) => parser.line(line)), ...parser.end(exit)]
}

export function parseFixture(name: FixtureName): RunEvent[] {
  return parseLines(fixtureLines(name), fixtureExit(name))
}
