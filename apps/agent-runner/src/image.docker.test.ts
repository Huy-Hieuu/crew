import { execFile } from 'node:child_process'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { spec } from './test-support/fakes.ts'

const root = resolve(import.meta.dirname, '../../..')
const image = 'crew/agent-runner:dev'
/** The uid and gid of the Docker Sandbox Provider's `--user 10001:10001` (packages/sandbox-docker, hardeningFlags). */
const sandboxUid = '10001'
/** The CLI version of docs/trials/backend-claude-code.md. */
const claudeVersion = '2.1.337'

interface Result {
  code: number
  stdout: string
  stderr: string
}

function run(command: string, args: string[], timeout: number): Promise<Result> {
  const { promise, resolve } = Promise.withResolvers<Result>()
  execFile(command, args, { cwd: root, timeout, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
    const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0
    resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() })
  })
  return promise
}

const dockerAnswers = (await run('docker', ['info', '--format', '{{.ServerVersion}}'], 15_000)).code === 0
const skip = !dockerAnswers && !process.env.CI
if (skip) console.log('SKIP image.docker.test.ts: Docker does not answer')

/** Runs a command in the image with the Sandbox Provider's hardening. */
function inImage(args: string[], command: string[] = [], timeout = 60_000): Promise<Result> {
  return run(
    'docker',
    [
      'run',
      '--rm',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--read-only',
      '--tmpfs',
      '/tmp:rw,nosuid,nodev,size=64m,mode=1777',
      '--network',
      'none',
      ...args,
      image,
      ...command,
    ],
    timeout,
  )
}

describe.skipIf(skip)('the sandbox image', () => {
  let runFiles = ''

  beforeAll(async () => {
    const build = await run('npm', ['run', 'image:build', '--workspace', 'apps/agent-runner'], 900_000)
    if (build.code !== 0) throw new Error(`The image build failed:\n${build.stderr.slice(-4000)}`)
    runFiles = await mkdtemp(join(tmpdir(), 'crew-agent-runner-image-'))
    await chmod(runFiles, 0o755)
    const files = {
      'run-spec.json': JSON.stringify({
        ...spec,
        backend: 'claude-code',
        model_gateway_url: 'http://127.0.0.1:9',
        tool_gateway_url: 'http://127.0.0.1:9',
      }),
      'run-token': 'image-test-run-token\n',
      'model-token': 'image-test-model-token\n',
      'runner-settings.json': JSON.stringify({ give_up_ms: 2000, stop_grace_ms: 2000 }),
    }
    for (const [name, content] of Object.entries(files)) {
      await writeFile(join(runFiles, name), content, { mode: 0o644 })
    }
  }, 900_000)

  afterAll(async () => {
    if (runFiles) await rm(runFiles, { recursive: true, force: true })
  })

  test('runs as the Sandbox Provider user', async () => {
    const result = await inImage([], ['id', '-u'])
    expect(result.code).toBe(0)
    expect(result.stdout).toBe(sandboxUid)
  })

  test('holds the pinned Claude Code CLI', async () => {
    const result = await inImage([], ['claude', '--version'])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain(claudeVersion)
  })

  test('holds only the runner, the packages it imports and their production dependencies', async () => {
    const result = await inImage(
      [],
      [
        'sh',
        '-c',
        'ls /opt/crew/packages; echo ---; ls /opt/crew/node_modules/@crew; test ! -e /opt/crew/node_modules/vitest',
      ],
    )
    expect(result.code).toBe(0)
    expect(result.stdout.split('\n')).toEqual([
      'backend-claude-code',
      'contracts',
      '---',
      'agent-runner',
      'backend-claude-code',
      'contracts',
    ])
  })

  test('the entry point exits with code 2 when the server is unreachable and the give-up time is 2 seconds', async () => {
    const started = performance.now()
    const result = await inImage([
      '--mount',
      `type=bind,source=${runFiles},target=/run/crew,readonly`,
      '--mount',
      'type=volume,target=/bot',
    ])
    expect(result.code).toBe(2)
    expect(performance.now() - started).toBeLessThan(45_000)
    expect(result.stderr).toContain('exits with 2 (report undeliverable)')
    expect(`${result.stdout}${result.stderr}`).not.toMatch(/image-test-(run|model)-token/)
  }, 60_000)
})
