// The Crew server with the real Docker Sandbox Provider, the real sandbox image and the stand-in model:
// one task created through the Crew API reaches completed with comparison.md and a result, and its sandbox is gone.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { Task, TaskView } from '@crew/contracts'
import { artifactContent, artifactName, startFixtureSite, startStandInModel } from '@crew/testkit'
import type { FixtureSite, StandInModel } from '@crew/testkit'
import { BOT_ID, loginDir } from './bootstrap.ts'
import { DEFAULT_IMAGE, loadConfig, resolveSandboxBind } from './config.ts'
import { ensureImage } from './docker.ts'
import type { ServerLogger } from './log.ts'
import { startCrewServer } from './wire.ts'
import type { CrewServer } from './wire.ts'

interface Result {
  code: number
  stdout: string
  stderr: string
}

function docker(args: string[], timeout = 120_000): Promise<Result> {
  const { promise, resolve } = Promise.withResolvers<Result>()
  execFile('docker', args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
    resolve({
      code: error ? (typeof error.code === 'number' ? error.code : -1) : 0,
      stdout: stdout.trim(),
      stderr: stderr.trim(),
    })
  })
  return promise
}

const dockerAnswers = (await docker(['info', '--format', '{{.ServerVersion}}'], 15_000)).code === 0
const skip = !dockerAnswers && !process.env.CI
if (skip) console.log('SKIP server.docker.test.ts: Docker does not answer')

// Polls: the task and the containers change in Docker and the sandbox, which give this process no signal to await.
async function until(cond: () => Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const end = Date.now() + timeoutMs
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    const { promise, resolve } = Promise.withResolvers<void>()
    setTimeout(resolve, 250)
    await promise
  }
}

describe.skipIf(skip)('the Crew server with Docker and the stand-in model', () => {
  const crewId = `crew_t${randomUUID().replaceAll('-', '').slice(0, 12)}`
  const logs: string[] = []
  const logger: ServerLogger = {
    info: (event, fields) => logs.push(JSON.stringify({ event, ...fields })),
    error: (event, fields) => logs.push(JSON.stringify({ level: 'error', event, ...fields })),
  }
  let home = ''
  let model: StandInModel | undefined
  let site: FixtureSite | undefined
  let server: CrewServer | undefined

  beforeAll(async () => {
    await ensureImage(DEFAULT_IMAGE, 'inherit')
    model = await startStandInModel({ script: 'research-one-page' })
    site = await startFixtureSite()
    home = mkdtempSync(join(tmpdir(), 'crew-server-docker-'))
    const config = loadConfig({
      CREW_HOME: home,
      CREW_API_PORT: '0',
      CREW_SANDBOX_PORT: '0',
      CREW_MODEL_PORT: '0',
      CREW_ANTHROPIC_UPSTREAM: model.url,
      CREW_SANDBOX_BIND: process.env.CREW_SANDBOX_BIND,
      // A placeholder, never a real key: the stand-in model accepts any value.
      CREW_BACKEND_ENV: JSON.stringify({ ANTHROPIC_API_KEY: 'crew-stand-in-placeholder-key' }),
      // The fixture site listens on loopback, which web.fetch refuses unless allowed.
      CREW_FETCH_ALLOW_PRIVATE_HOSTS: '127.0.0.1',
    })
    server = await startCrewServer({ config, sandboxBind: await resolveSandboxBind(config), crewId, logger })
  }, 1_800_000)

  afterAll(async () => {
    await server?.stop()
    const label = `label=crew.crew_id=${crewId}`
    const containers = (await docker(['ps', '--all', '--quiet', '--filter', label])).stdout
    if (containers) await docker(['rm', '--force', ...containers.split('\n')])
    await docker(['network', 'rm', `crew-${crewId}-sandbox`])
    const volumes = (await docker(['volume', 'ls', '--quiet', '--filter', label])).stdout
    if (volumes) await docker(['volume', 'rm', '--force', ...volumes.split('\n')])
    if (home) {
      // The CLI wrote into the login directory as the sandbox user, which the host user may not be able to delete.
      await docker([
        'run',
        '--rm',
        '--network',
        'none',
        '--user',
        '10001:10001',
        '--mount',
        `type=bind,source=${loginDir(home)},target=/login`,
        '--entrypoint',
        'find',
        DEFAULT_IMAGE,
        '/login',
        '-mindepth',
        '1',
        '-delete',
      ])
      rmSync(home, { recursive: true, force: true })
    }
    await model?.close()
    await site?.close()
  }, 300_000)

  test('one task created through the API completes with comparison.md and a result, and its sandbox is gone', async () => {
    const api = server!.urls.api
    const created = await fetch(`${api}/crews/${crewId}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'docker-smoke' },
      body: JSON.stringify({
        assignee_bot_id: BOT_ID,
        title: 'Compare vendors',
        intent: 'Know what Vendor A costs.',
        spec: `Read ${site!.url}/vendor-a and write ${artifactName} that quotes its price.`,
        inputs: [],
        done_when: [{ check: 'artifact_exists', name: artifactName }],
        authority: { tools: ['web.fetch', 'artifact.write'], token_cap: 200_000, may_delegate: false },
      }),
    })
    expect(created.status).toBe(201)
    const task = (await created.json()) as Task

    let view: TaskView | undefined
    const terminal = async () => {
      view = (await (await fetch(`${api}/tasks/${task.id}`)).json()) as TaskView
      return view.task.state === 'completed' || view.task.state === 'failed'
    }
    await until(terminal, 240_000, 'the task to finish').catch(async (error: unknown) => {
      // The Agent Runner logs why it exited; Phase 1 has no lost-run detection, so a silent exit only shows here.
      const ids = (await docker(['ps', '--all', '--quiet', '--filter', `label=crew.crew_id=${crewId}`])).stdout
      const sandboxLogs: string[] = []
      for (const id of ids.split('\n').filter(Boolean)) {
        const out = await docker(['logs', '--tail', '50', id])
        sandboxLogs.push(`${id}:\n${out.stdout}${out.stderr}`)
      }
      throw new Error(
        `${String(error)}\nevents: ${JSON.stringify(view?.events)}\nlog:\n${logs.join('\n')}\nsandboxes:\n${sandboxLogs.join('\n')}`,
      )
    })
    const done = view!
    const diagnostics = `outcome ${done.task.outcome}; model problems ${JSON.stringify(model!.problems())}; events ${JSON.stringify(done.events.map((e) => e.type))}`
    expect(done.task.state, diagnostics).toBe('completed')
    expect(done.task.result?.summary).toBeTruthy()
    const artifact = done.artifacts.find((a) => a.name === artifactName)
    expect(artifact, diagnostics).toBeDefined()
    expect(done.task.result?.artifact_ids).toContain(artifact!.id)
    const content = await fetch(`${api}/artifacts/${artifact!.id}/content`)
    expect(await content.text()).toBe(artifactContent)
    expect(model!.problems()).toEqual([])
    expect(done.measures.handoff_ms).toBeGreaterThanOrEqual(0)
    expect(done.measures.tool_calls.map((c) => c.tool)).toEqual(['web.fetch', 'artifact.write'])

    const runId = done.runs[0]!.id
    await until(
      async () => (await docker(['ps', '--all', '--quiet', '--filter', `label=crew.run_id=${runId}`])).stdout === '',
      60_000,
      'the sandbox to be removed',
    )
  }, 600_000)
})
