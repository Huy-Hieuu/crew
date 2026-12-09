import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import type { BotRow, NewEvent, TaskRow } from './index.ts'

// A fresh home directory per test, removed afterwards.
export function tempHome(): () => string {
  const homes: string[] = []
  afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
  })
  return () => {
    const home = mkdtempSync(join(tmpdir(), 'crew-storage-'))
    homes.push(home)
    return home
  }
}

export function bot(crewId: string, id = 'bot_1'): BotRow {
  return {
    id,
    crew_id: crewId,
    role: 'agent',
    name: 'Researcher',
    mission: 'Find things out.',
    backend: 'claude-code',
    model: 'claude-sonnet',
    permission_profile: { tools: ['web_fetch'] },
    volume_ref: `vol_${id}`,
    status: 'active',
    created_by: 'owner',
    created_at: 1000,
    updated_at: 1000,
  }
}

export function task(crewId: string, id = 'task_1', botId = 'bot_1'): TaskRow {
  return {
    id,
    crew_id: crewId,
    root_id: id,
    parent_id: null,
    origin: { kind: 'owner', ref: 'owner' },
    assignee_bot_id: botId,
    title: 'Summarize',
    intent: 'Know the gist.',
    spec: 'Write a summary.',
    inputs: [],
    done_when: [{ check: 'artifact_exists', name: 'summary.md' }],
    authority: { tools: ['web_fetch'], token_cap: 1000, may_delegate: false },
    depends_on: [],
    idempotency_key: `idem_${id}`,
    state: 'queued',
    waiting_on: null,
    outcome: null,
    result: null,
    trace_id: `trace_${id}`,
    created_at: 2000,
    updated_at: 2000,
  }
}

export function event(crewId: string, key: string, taskId: string | null = null): NewEvent {
  return {
    crew_id: crewId,
    task_id: taskId,
    run_id: null,
    type: 'task.created',
    actor: { kind: 'owner', ref: null },
    payload: { key },
    trace_id: 'trace',
    idempotency_key: key,
    at: 3000,
  }
}
