import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SandboxSpec } from '@crew/contracts'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDockerSandboxProvider, type DockerProviderOptions } from './provider.ts'

// A fake `docker` executable: it records argv and environment, then answers from the first matching rule.
// A rule matches when every string of `match` is one of the arguments; a `once` rule answers one call only.
// The answer waits `sleepMs` in the fake process, because the timeout under test kills a real child process.
const fakeDocker = `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
fs.appendFileSync(path.join(__dirname, 'calls.jsonl'), JSON.stringify({ args, env: process.env }) + '\\n')
const rules = JSON.parse(fs.readFileSync(path.join(__dirname, 'rules.json'), 'utf8'))
const usedFile = path.join(__dirname, 'used.json')
const used = fs.existsSync(usedFile) ? JSON.parse(fs.readFileSync(usedFile, 'utf8')) : []
const index = rules.findIndex((r, i) => !used.includes(i) && r.match.every((m) => args.includes(m)))
const rule = rules[index] || {}
if (rule.once) fs.writeFileSync(usedFile, JSON.stringify([...used, index]))
setTimeout(() => {
  process.stdout.write(rule.stdout || '')
  process.stderr.write(rule.stderr || '')
  process.exitCode = rule.code || 0
}, rule.sleepMs || 0)
`

interface Rule {
  match: string[]
  stdout?: string
  stderr?: string
  code?: number
  sleepMs?: number
  once?: boolean
}

const containerId = 'a'.repeat(64)
const runToken = 'run-token-value-must-stay-in-the-file'
const modelToken = 'model-token-value-must-stay-in-the-file'
const daemonDown = 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n'
const noSuchContainer = `Error response from daemon: No such container: ${containerId}\n`

let dir: string
let runFilesDir: string

function setRules(rules: Rule[]): void {
  writeFileSync(join(dir, 'rules.json'), JSON.stringify(rules))
  rmSync(join(dir, 'used.json'), { force: true })
  rmSync(join(dir, 'calls.jsonl'), { force: true })
}

function calls(): { args: string[]; env: Record<string, string> }[] {
  try {
    return readFileSync(join(dir, 'calls.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
  } catch {
    return []
  }
}

function options(overrides: Partial<DockerProviderOptions> = {}): DockerProviderOptions {
  return {
    crewId: 'crew1',
    dockerBin: join(dir, 'docker'),
    commandTimeoutMs: 5_000,
    network: {
      name: 'crew-crew1-sandbox',
      relayName: 'crew-crew1-relay',
      forwards: [
        { name: 'model-gateway', port: 4402, target: 'host.docker.internal:50402' },
        { name: 'sandbox-gateway', port: 4401, target: 'host.docker.internal:50401' },
      ],
    },
    loginDir: { hostPath: '/srv/crew/login/claude', mountAs: '/login' },
    limits: { memory: '1g', cpus: '1', pids: 128 },
    ...overrides,
  }
}

function spec(overrides: Partial<SandboxSpec> = {}): SandboxSpec {
  return {
    crew_id: 'crew1',
    bot_id: 'bot1',
    run_id: 'run1',
    image: 'crew-agent-runner:test',
    volume: { crew_id: 'crew1', bot_id: 'bot1', name: 'crew-crew1-bot-bot1' },
    run_files_dir: runFilesDir,
    network: 'gateways',
    mount_login: true,
    ...overrides,
  }
}

const ref = { id: containerId, crew_id: 'crew1', bot_id: 'bot1', run_id: 'run1' }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'crew-fake-docker-'))
  writeFileSync(join(dir, 'docker'), fakeDocker)
  chmodSync(join(dir, 'docker'), 0o755)
  runFilesDir = join(dir, 'run-files')
  writeFileSync(join(dir, 'run-token'), runToken)
  setRules([])
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('start', () => {
  it('passes every hardening flag, the mounts and the labels to docker run, and no secret', async () => {
    setRules([{ match: ['run'], stdout: `${containerId}\n` }])
    const provider = createDockerSandboxProvider(options())
    const started = await provider.start(spec())
    expect(started).toEqual(ref)

    const [call, ...rest] = calls()
    expect(rest).toEqual([])
    expect(call?.args).toEqual([
      'run',
      '--detach',
      '--name',
      'crew-crew1-run-run1',
      '--label',
      'crew.crew_id=crew1',
      '--label',
      'crew.bot_id=bot1',
      '--label',
      'crew.run_id=run1',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--user',
      '10001:10001',
      '--read-only',
      '--tmpfs',
      '/tmp:rw,nosuid,nodev,size=64m,mode=1777',
      '--memory',
      '1g',
      '--cpus',
      '1',
      '--pids-limit',
      '128',
      '--network',
      'crew-crew1-sandbox',
      '--dns',
      '127.0.0.1',
      '--mount',
      'type=volume,source=crew-crew1-bot-bot1,target=/bot',
      '--mount',
      'type=bind,source=/srv/crew/login/claude,target=/login',
      '--mount',
      `type=bind,source=${runFilesDir},target=/run/crew,readonly`,
      'crew-agent-runner:test',
    ])

    // No environment variable for the container, no runtime socket, no privilege, no secret anywhere.
    const args = call?.args ?? []
    for (const flag of ['-e', '--env', '--env-file', '--privileged', '--cap-add', '-v', '--volume']) {
      expect(args).not.toContain(flag)
    }
    expect(args.join(' ')).not.toMatch(/docker\.sock|podman\.sock/)
    const seen = [...args, ...Object.values(call?.env ?? {})].join('\n')
    expect(seen).not.toContain(runToken)
    expect(seen).not.toContain(modelToken)
  })

  it('mounts no login directory when the spec says so, and gives a network-less sandbox no network', async () => {
    setRules([{ match: ['run'], stdout: `${containerId}\n` }])
    const provider = createDockerSandboxProvider(options())
    await provider.start(spec({ mount_login: false, network: 'none' }))
    const args = calls()[0]?.args ?? []
    expect(args.join(' ')).not.toContain('/srv/crew/login/claude')
    expect(args).not.toContain('--dns')
    expect(args.slice(args.indexOf('--network'), args.indexOf('--network') + 2)).toEqual(['--network', 'none'])
  })

  it('appends a test command after the image, so it replaces the image command and keeps every flag', async () => {
    setRules([{ match: ['run'], stdout: `${containerId}\n` }])
    const provider = createDockerSandboxProvider(options())
    await provider.start(spec())
    await provider.start(spec({ command: ['node', '-e', 'console.log(1)', '["a"]'] }))
    const [plain, probe] = calls().map((c) => c.args)
    expect(probe).toEqual([...(plain ?? []), 'node', '-e', 'console.log(1)', '["a"]'])
    expect(plain?.at(-1)).toBe('crew-agent-runner:test')
  })

  it('rejects a spec of another crew and a socket mount before calling docker', async () => {
    const provider = createDockerSandboxProvider(options())
    await expect(provider.start(spec({ crew_id: 'crew2' }))).rejects.toThrow()
    await expect(provider.start(spec({ run_files_dir: '/var/run/docker.sock' }))).rejects.toThrow()
    await expect(provider.start(spec({ run_id: 'run1 --privileged' }))).rejects.toThrow()
    expect(calls()).toEqual([])
    expect(() =>
      createDockerSandboxProvider(options({ loginDir: { hostPath: '/run/docker.sock', mountAs: '/login' } })),
    ).toThrow()
  })

  it('removes a half-created container when docker run fails', async () => {
    setRules([{ match: ['run'], stderr: 'docker: Error response from daemon: failed to start\n', code: 125 }])
    const provider = createDockerSandboxProvider(options())
    await expect(provider.start(spec())).rejects.toThrow(/docker run failed/)
    expect(calls().map((c) => c.args)).toContainEqual(['rm', '--force', 'crew-crew1-run-run1'])
  })
})

describe('status', () => {
  it.each([
    ['running', 'running'],
    ['exited', 'exited'],
    ['dead', 'exited'],
    ['created', 'unknown'],
    ['paused', 'unknown'],
    ['restarting', 'unknown'],
  ] as const)('maps docker inspect state %s to %s', async (state, expected) => {
    setRules([{ match: ['inspect', containerId], stdout: `${state}\n` }])
    expect(await createDockerSandboxProvider(options()).status(ref)).toBe(expected)
    expect(calls()[0]?.args).toEqual(['container', 'inspect', '--format', '{{.State.Status}}', containerId])
  })

  it('maps no such container to missing', async () => {
    setRules([{ match: ['inspect'], stderr: noSuchContainer, code: 1 }])
    expect(await createDockerSandboxProvider(options()).status(ref)).toBe('missing')
  })

  it('maps a Docker daemon that does not answer to unknown', async () => {
    setRules([{ match: ['inspect'], stderr: daemonDown, code: 1 }])
    expect(await createDockerSandboxProvider(options()).status(ref)).toBe('unknown')
  })

  it('maps a docker command slower than the timeout to unknown', async () => {
    setRules([{ match: ['inspect'], stdout: 'running\n', sleepMs: 30_000 }])
    const started = Date.now()
    const provider = createDockerSandboxProvider(options({ commandTimeoutMs: 500 }))
    expect(await provider.status(ref)).toBe('unknown')
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  it('maps a missing docker executable to unknown', async () => {
    const provider = createDockerSandboxProvider(options({ dockerBin: join(dir, 'no-such-docker') }))
    expect(await provider.status(ref)).toBe('unknown')
  })
})

describe('stop', () => {
  it('stops with a short grace period, then removes the container', async () => {
    await createDockerSandboxProvider(options()).stop(ref)
    expect(calls().map((c) => c.args)).toEqual([
      ['stop', '--time', '5', containerId],
      ['rm', '--force', containerId],
    ])
  })

  it('treats a missing container as stopped', async () => {
    setRules([{ match: ['stop'], stderr: noSuchContainer, code: 1 }])
    await expect(createDockerSandboxProvider(options()).stop(ref)).resolves.toBeUndefined()
  })

  it('fails when the Docker daemon does not answer', async () => {
    setRules([{ match: ['stop'], stderr: daemonDown, code: 1 }])
    await expect(createDockerSandboxProvider(options()).stop(ref)).rejects.toThrow(/docker stop failed/)
  })
})

describe('volumes and listing', () => {
  it('creates a labelled volume per bot', async () => {
    setRules([{ match: ['volume', 'create'], stdout: 'crew-crew1-bot-bot1\n' }])
    const volume = await createDockerSandboxProvider(options()).ensureVolume('bot1')
    expect(volume).toEqual({ crew_id: 'crew1', bot_id: 'bot1', name: 'crew-crew1-bot-bot1' })
    expect(calls()[0]?.args).toEqual([
      'volume',
      'create',
      '--label',
      'crew.crew_id=crew1',
      '--label',
      'crew.bot_id=bot1',
      'crew-crew1-bot-bot1',
    ])
  })

  it('lists the sandboxes of one crew by label', async () => {
    setRules([{ match: ['ps'], stdout: `${containerId}\tcrew1\tbot1\trun1\n${'b'.repeat(64)}\tcrew1\tbot2\trun2\n` }])
    const listed = await createDockerSandboxProvider(options()).list('crew1')
    expect(listed).toEqual([ref, { id: 'b'.repeat(64), crew_id: 'crew1', bot_id: 'bot2', run_id: 'run2' }])
    const args = calls()[0]?.args ?? []
    expect(args).toContain('label=crew.crew_id=crew1')
    expect(args).toContain('label=crew.run_id')
  })
})

describe('ensureNetwork', () => {
  const internal = JSON.stringify({
    Internal: true,
    Options: { 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' },
  })

  it('creates the isolated internal network and a relay that answers only the configured names', async () => {
    setRules([
      { match: ['network', 'inspect'], stderr: 'Error: No such network: crew-crew1-sandbox\n', code: 1, once: true },
      { match: ['network', 'inspect'], stdout: internal },
      { match: ['image', 'inspect'], stdout: 'sha256:1\n' },
      { match: ['container', 'inspect'], stderr: 'Error: No such container: crew-crew1-relay\n', code: 1 },
    ])
    const provider = createDockerSandboxProvider(options())
    await provider.ensureNetwork()
    const args = calls().map((c) => c.args)
    expect(args).toContainEqual([
      'network',
      'create',
      '--internal',
      '--opt',
      'com.docker.network.bridge.gateway_mode_ipv4=isolated',
      '--label',
      'crew.crew_id=crew1',
      'crew-crew1-sandbox',
    ])
    const create = args.find((a) => a[0] === 'create') ?? []
    expect(create).toEqual(
      expect.arrayContaining(['--cap-drop', 'ALL', '--read-only', 'host.docker.internal:host-gateway']),
    )
    expect(create.slice(-2)).toEqual(['4402=host.docker.internal:50402', '4401=host.docker.internal:50401'])
    expect(args).toContainEqual([
      'network',
      'connect',
      '--alias',
      'model-gateway',
      '--alias',
      'sandbox-gateway',
      'crew-crew1-sandbox',
      'crew-crew1-relay',
    ])
    expect(args).toContainEqual(['start', 'crew-crew1-relay'])
    expect(args.find((a) => a[0] === 'exec')?.slice(-2)).toEqual(['4402', '4401'])
  })

  it('reuses a running relay with the same configuration', async () => {
    setRules([
      { match: ['network', 'inspect'], stdout: internal },
      { match: ['image', 'inspect'], stdout: 'sha256:1\n' },
      { match: ['container', 'inspect'], stderr: 'Error: No such container: crew-crew1-relay\n', code: 1 },
    ])
    const provider = createDockerSandboxProvider(options())
    await provider.ensureNetwork()
    const label = calls()
      .find((c) => c.args[0] === 'create')
      ?.args.find((a) => a.startsWith('crew.relay_config='))
    const relay = {
      Config: { Labels: { 'crew.relay_config': label?.split('=')[1] } },
      State: { Running: true },
      NetworkSettings: { Networks: { bridge: {}, 'crew-crew1-sandbox': {} } },
    }
    setRules([
      { match: ['network', 'inspect'], stdout: internal },
      { match: ['image', 'inspect'], stdout: 'sha256:1\n' },
      { match: ['container', 'inspect'], stdout: JSON.stringify(relay) },
    ])
    await provider.ensureNetwork()
    expect(calls().map((c) => c.args[0])).toEqual(['image', 'network', 'container', 'exec'])
  })

  it('refuses an existing network that is not internal with an isolated gateway', async () => {
    setRules([
      { match: ['network', 'inspect'], stdout: JSON.stringify({ Internal: false, Options: {} }) },
      { match: ['image', 'inspect'], stdout: 'sha256:1\n' },
    ])
    await expect(createDockerSandboxProvider(options()).ensureNetwork()).rejects.toThrow(/not internal/)
    expect(calls().some((c) => c.args[0] === 'create')).toBe(false)
  })
})
