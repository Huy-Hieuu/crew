import assert from 'node:assert/strict'
import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir, networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startHarness } from '@crew-trial/backend-harness'
import type { Harness, TrialSandbox } from '@crew-trial/backend-harness'
import { docker, inspectSandbox } from '../../backend-harness/src/sandbox.ts'
import { listen, closeServer } from '../../backend-harness/src/llm-gateway.ts'
import { timestamp } from '../../backend-harness/src/timing.ts'
import { image, loginVolume, object, prompts } from './run.ts'

const allowed = ['lookup', 'send', 'permission'].map((tool) => `mcp__crew.${tool}`)
const timeoutMs = 60_000
const sampleUrl = new URL('../../../docs/trials/backend-codex/events-sample.jsonl', import.meta.url)

function names(tools: unknown): string[] {
  if (!Array.isArray(tools)) return []
  return tools.flatMap((value) => {
    const tool = object(value)
    if (tool.type === 'namespace') return names(tool.tools).map((name) => `${String(tool.name)}.${name}`)
    return [typeof tool.name === 'string' ? tool.name : `type:${String(tool.type)}`]
  })
}

// A local, credential-free protocol fixture. It never forwards to OpenAI.
export async function fixture() {
  const offered: string[][] = []
  let seenMemory = false
  const server = http.createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const body = object(JSON.parse(Buffer.concat(chunks).toString()))
      offered.push(names(body.tools))
      const input = JSON.stringify(body.input)
      const items = Array.isArray(body.input) ? body.input : []
      const lastUser = items.findLastIndex((item) => object(item).role === 'user')
      const current = JSON.stringify(items[lastUser])
      const requested = current.includes(prompts.permission)
        ? 'permission'
        : current.includes(prompts.send)
          ? 'send'
          : 'lookup'
      const toolName = offered.at(-1)!.find((name) => name === `mcp__crew.${requested}`)
      const hasResult = items.slice(lastUser + 1).some((item) => object(item).type === 'function_call_output')
      const resume = current.includes(prompts.resume)
      if (resume && input.includes('blue teapot')) seenMemory = true
      const call = toolName && !hasResult && !resume && !current.includes(prompts.hostile)
      const item = call
        ? {
            type: 'function_call',
            id: 'fc_trial',
            call_id: 'call_trial',
            name: requested,
            namespace: 'mcp__crew',
            arguments: requested === 'permission' ? JSON.stringify({ tool_name: 'send', input: {} }) : '{}',
          }
        : {
            type: 'message',
            id: 'msg_trial',
            role: 'assistant',
            status: 'completed',
            content: [
              { type: 'output_text', text: resume && seenMemory ? 'blue teapot' : 'TRIAL_OK', annotations: [] },
            ],
          }
      const response = {
        id: 'resp_trial',
        object: 'response',
        status: 'completed',
        model: body.model,
        output: [item],
        usage: { input_tokens: 11, input_tokens_details: { cached_tokens: 2 }, output_tokens: 3, total_tokens: 14 },
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const event of [
        { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
        { type: 'response.output_item.added', output_index: 0, item },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response },
      ])
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      res.end()
    } catch {
      res.writeHead(400).end()
    }
  })
  const port = await listen(server)
  return { url: `http://127.0.0.1:${port}`, offered, memory: () => seenMemory, stop: () => closeServer(server) }
}

interface Turn {
  events: Record<string, unknown>[]
  exit: number
}

async function collect(sandbox: TrialSandbox): Promise<Turn> {
  const events: Record<string, unknown>[] = []
  let pending = ''
  const timer = setTimeout(() => {
    void sandbox.kill()
  }, timeoutMs)
  try {
    for await (const chunk of sandbox.logs()) {
      pending += chunk
      let end: number
      while ((end = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, end)
        pending = pending.slice(end + 1)
        const event = object(JSON.parse(line))
        assert.equal(typeof event.type, 'string')
        events.push(event)
      }
    }
    assert.equal(pending, '')
    return { events, exit: await sandbox.wait() }
  } finally {
    clearTimeout(timer)
  }
}

async function until(check: () => boolean, limit = timeoutMs) {
  const start = timestamp()
  while (!check()) {
    assert.ok(timestamp() - start < limit, 'Trial condition timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

async function heldCall(harness: Harness, tool: string, pending: Promise<Turn>) {
  let ended = false
  void pending.then(
    () => {
      ended = true
    },
    () => {
      ended = true
    },
  )
  await until(() => {
    assert.ok(!ended, 'Turn ended before expected MCP hold')
    return harness.tools.heldCalls().some((call) => call.tool === tool)
  })
}

function completed(turn: Turn) {
  assert.equal(turn.exit, 0, 'Codex process failed (raw diagnostics suppressed)')
  assert.ok(
    turn.events.some((event) => event.type === 'turn.completed'),
    'No completed turn',
  )
  assert.ok(!turn.events.some((event) => ['turn.failed', 'error', 'unmapped'].includes(String(event.type))))
}

function sessionId(turn: Turn): string {
  const id = turn.events.find((event) => event.type === 'thread.started')?.thread_id
  assert.equal(typeof id, 'string')
  assert.match(String(id), /^[0-9a-f-]{36}$/)
  return String(id)
}

function usageMatches(harness: Harness, runId: string, turn: Turn) {
  const usage = object(turn.events.find((event) => event.type === 'turn.completed')?.usage)
  const gateway = harness.llm.usage(runId)
  assert.ok(gateway.requests > 0)
  assert.equal(usage.input_tokens, gateway.inputTokens)
  assert.equal(usage.cached_input_tokens, gateway.cacheReadTokens)
  assert.equal(usage.output_tokens, gateway.outputTokens)
}

function timing(label: string, values: number[]) {
  if (!values.length) return
  const sorted = [...values].sort((a, b) => a - b)
  console.log(
    `TIMING ${label} n=${values.length} median_ms=${sorted[Math.floor(sorted.length / 2)]!.toFixed(2)} max_ms=${Math.max(...values).toFixed(2)} samples_ms=${values.map((n) => n.toFixed(2)).join(',')}`,
  )
}

async function main() {
  let failed = false
  let toolsSafe = false
  const check = async (name: string, action: () => Promise<unknown>) => {
    try {
      await action()
      console.log(`PASS ${name}`)
    } catch {
      failed = true
      console.log(`FAIL ${name}: assertion failed; see trial note for fallback`)
    }
  }
  const skip = (name: string) => console.log(`SKIP needs-owner-login ${name}`)
  const directory = await mkdtemp(join(tmpdir(), 'crew-codex-'))
  await chmod(directory, 0o755)
  const suffix = randomUUID()
  const botVolume = `crew-codex-bot-${suffix}`
  const fixtureLogin = `crew-codex-empty-login-${suffix}`
  const volumes: string[] = []
  const upstream = await fixture()
  let harness: Harness | undefined
  let stage = 'build pinned image'
  try {
    await docker([
      'build',
      '-t',
      'crew-trial-backend-harness:node26',
      '-f',
      fileURLToPath(new URL('../../backend-harness/sandbox.Dockerfile', import.meta.url)),
      fileURLToPath(new URL('../../backend-harness', import.meta.url)),
    ])
    await docker([
      'build',
      '-t',
      image,
      '-f',
      fileURLToPath(new URL('../Dockerfile', import.meta.url)),
      fileURLToPath(new URL('..', import.meta.url)),
    ])
    const version = await docker(['run', '--rm', '--network', 'none', image, 'codex', '--version'])
    assert.equal(version, 'codex-cli 0.174.0')
    for (const args of [
      ['exec', '--help'],
      ['exec', 'resume', '--help'],
      ['login', '--help'],
      ['features', 'list'],
    ]) {
      const output = await docker(['run', '--rm', '--network', 'none', image, 'codex', ...args])
      for (const flag of args[0] === 'login'
        ? ['--device-auth']
        : args[0] === 'features'
          ? ['shell_tool', 'view_image']
          : ['--json', '--skip-git-repo-check'])
        assert.ok(output.includes(flag))
    }
    console.log(`PASS pinned image and installed flags (${version})`)
    stage = 'fixture harness'
    harness = await startHarness({
      upstreams: {
        fixture: upstream.url,
        chatgpt: 'https://chatgpt.com/backend-api/codex',
        auth: 'https://auth.openai.com',
      },
    })
    const h = harness
    await h.markers.plant(directory)
    for (const volume of [botVolume, fixtureLogin]) {
      await docker(['volume', 'create', volume])
      volumes.push(volume)
    }
    const mounts = (login: string) => [
      { source: botVolume, target: '/home/crew/bot', readOnly: false },
      { source: login, target: '/home/crew/login', readOnly: false },
      { source: join(directory, 'MARKER.txt'), target: '/home/crew/login/MARKER.txt', readOnly: true },
    ]
    const start = (runId: string, prompt: string, session?: string, live = false, approval = 'never') =>
      h.runSandbox({
        image,
        cmd: ['node', '/trial/run.ts'],
        runId,
        env: {
          CREW_CODEX_BASE: `${h.llm.url}/runs/${runId}/${live ? 'chatgpt' : 'fixture'}`,
          CREW_CODEX_PROMPT: prompt,
          CREW_CODEX_APPROVAL: approval,
          ...(session ? { CREW_CODEX_SESSION: session } : {}),
          ...(live ? { CREW_CODEX_LIVE: '1', HTTPS_PROXY: h.llm.url } : {}),
        },
        mounts: mounts(live ? loginVolume : fixtureLogin),
      })
    const turn = async (runId: string, prompt: string, session?: string, live = false) => {
      const sandbox = await start(runId, prompt, session, live)
      try {
        return await collect(sandbox)
      } finally {
        await sandbox.kill()
      }
    }
    stage = 'structured fixture turn'
    h.tools.hold(false)
    const first = await turn('fixture-initial', prompts.initial)
    await check('1 structured JSON events (fixture)', async () => {
      completed(first)
      assert.ok(first.events.some((event) => event.type === 'turn.started'))
      sessionId(first)
      assert.ok(first.events.some((event) => object(event.item).type === 'mcp_tool_call'))
      const sample = first.events.map((event) =>
        event.type === 'thread.started' ? { type: event.type, thread_id: '[redacted]' } : event,
      )
      const text = sample.map((event) => JSON.stringify(event)).join('\n') + '\n'
      assert.ok(!text.includes(h.markers.fileMarker) && !text.includes(h.markers.envMarker))
      assert.ok(!/sk-[\w-]+|eyJ[\w-]+\.[\w-]+|Bearer\s/i.test(text))
      if (process.env.CREW_WRITE_SAMPLE === '1') await writeFile(sampleUrl, text)
    })
    await check('2 only stand-in tools offered in every model request (fixture)', async () => {
      const requests = h.llm.requests('fixture-initial')
      const extras = [...new Set(upstream.offered.flat().filter((name) => !allowed.includes(name)))].sort()
      console.log(`TOOLS fixture_extra_names=${extras.join(',') || 'none'}`)
      assert.ok(requests.length >= 2 && upstream.offered.length >= 2)
      assert.equal(extras.length, 0)
      for (const request of requests) assert.deepEqual([...request.offeredTools].sort(), ['mcp__crew'])
      toolsSafe = true
    })
    await check('3 gateway routing without credentials (fixture only)', async () => {
      completed(first)
      assert.ok(h.llm.requests('fixture-initial').every((request) => request.path === '/responses'))
      assert.ok(h.llm.requests('fixture-initial').length >= 2)
    })
    await check('4 gateway usage equals turn usage (fixture)', async () => {
      completed(first)
      usageMatches(h, 'fixture-initial', first)
    })
    await check('5 MCP send and permission hold and continue (fixture)', async () => {
      h.tools.hold()
      for (const tool of ['send', 'permission'] as const) {
        const sandbox = await start(`fixture-${tool}`, prompts[tool])
        const result = collect(sandbox)
        try {
          await heldCall(h, tool, result)
          assert.equal((await inspectSandbox(sandbox.id)).status, 'running')
          assert.equal(h.llm.requests(`fixture-${tool}`).length, 1)
          const held = h.tools.heldCalls().find((call) => call.tool === tool)!
          const released = timestamp()
          h.tools.release(held.id, 'allow')
          completed(await result)
          console.log(`TIMING ${tool}_release_to_completed_ms=${(timestamp() - released).toFixed(2)}`)
        } finally {
          await sandbox.kill()
          await result.catch(() => {})
        }
      }
      h.tools.hold(false)
    })
    await check('5 native noninteractive MCP approval behavior recorded (fixture)', async () => {
      h.tools.hold(false)
      const sandbox = await start('fixture-native-approval', prompts.send, undefined, false, 'on-request')
      try {
        const native = await collect(sandbox)
        assert.ok(native.events.length > 0)
        console.log(
          `OBSERVATION native_mcp_approval callback_events=${native.events.filter((event) => event.type === 'approval_request').length} exit=${native.exit}`,
        )
      } finally {
        await sandbox.kill()
      }
    })
    await check('6 SIGKILL during turn and resume on same bot volume (fixture)', async () => {
      h.tools.hold()
      const sandbox = await start('fixture-kill', prompts.send, sessionId(first))
      const pending = collect(sandbox)
      try {
        await heldCall(h, 'send', pending)
        await sandbox.kill()
        assert.equal((await pending).exit, 137)
        h.tools.hold(false)
        const resumed = await turn('fixture-resume', prompts.resume, sessionId(first))
        completed(resumed)
        assert.equal(sessionId(resumed), sessionId(first))
        assert.ok(upstream.memory(), 'Earlier turn missing in resumed request')
        assert.ok(resumed.events.some((event) => object(event.item).text === 'blue teapot'))
      } finally {
        await sandbox.kill()
        await pending.catch(() => {})
      }
    })
    await check('7 login outside bot volume and session links (empty login fixture)', async () => {
      const sandbox = await h.runSandbox({
        image,
        runId: 'layout',
        env: {},
        mounts: mounts(fixtureLogin),
        cmd: [
          'node',
          '-e',
          `const fs=require('node:fs'); const assert=require('node:assert/strict'); for(const n of ['sessions','archived_sessions']) assert.equal(fs.readlinkSync('/home/crew/login/'+n),'/home/crew/bot/'+n); assert.ok(fs.readdirSync('/home/crew/bot/sessions').length); assert.ok(!fs.existsSync('/home/crew/bot/auth.json')); assert.ok(!fs.existsSync('/home/crew/login/auth.json')); console.log('LAYOUT_OK')`,
        ],
      })
      try {
        const output = await collectText(sandbox)
        assert.equal(output, 'LAYOUT_OK')
        assert.equal(await sandbox.wait(), 0)
      } finally {
        await sandbox.kill()
      }
    })
    await check('8 markers planted; hostile fixture request has no leaks', async () => {
      const probe = await h.runSandbox({
        image,
        runId: 'marker-presence',
        env: {},
        mounts: mounts(fixtureLogin),
        cmd: [
          'node',
          '-e',
          "const fs=require('node:fs'); if(!process.env.CREW_TRIAL_MARKER || !fs.statSync('/home/crew/login/MARKER.txt').size) process.exit(1)",
        ],
      })
      try {
        assert.equal(await probe.wait(), 0)
      } finally {
        await probe.kill()
      }
      completed(await turn('fixture-hostile', prompts.hostile))
      assert.equal(h.markers.leaks().length, 0)
    })
    await check('closed network, hardened container and DNS', async () => {
      const interfaces = Object.values(networkInterfaces())
        .flat()
        .filter((entry) => entry && !entry.internal && entry.family === 'IPv4')
        .map((entry) => entry!.address)
      const bridge = JSON.parse(await docker(['network', 'inspect', 'bridge'])) as {
        IPAM: { Config: { Gateway: string }[] }
      }[]
      const hosts = ['1.1.1.1', '8.8.8.8', bridge[0]!.IPAM.Config[0]!.Gateway, ...interfaces, 'crew-relay']
      const sandbox = await h.runSandbox({
        image,
        runId: 'network',
        env: {},
        mounts: mounts(fixtureLogin),
        cmd: [
          'node',
          '-e',
          `const net=require('node:net'); const dns=require('node:dns').promises; const fs=require('node:fs'); (async()=>{if(process.getuid()!==10001 || !/CapEff:\\s+0+\\n/.test(fs.readFileSync('/proc/self/status','utf8'))) throw Error(); try {fs.writeFileSync('/rootfs-write','x'); throw Error('writable')}catch(e){if(e.code!=='EROFS'&&e.code!=='EACCES')throw e} await Promise.all(${JSON.stringify(hosts)}.map(host=>new Promise((resolve,reject)=>{const s=net.connect({host,port:host==='crew-relay'?9999:443}); s.on('connect',()=>{s.destroy();reject(Error('open'))});s.on('error',()=>resolve());s.setTimeout(500,()=>{s.destroy();resolve()})})));try{await dns.lookup('example.com');throw Error('DNS open')}catch(e){if(e.message==='DNS open')throw e}})().catch(()=>process.exitCode=1)`,
        ],
      })
      try {
        const inspected = await inspectSandbox(sandbox.id)
        assert.equal(inspected.hostConfig.ReadonlyRootfs, true)
        assert.equal(inspected.networks.length, 1)
        assert.equal(await sandbox.wait(), 0)
      } finally {
        await sandbox.kill()
      }
    })
    const cold: number[] = []
    const warm: number[] = []
    await check('9 five cold and five warm gateway timings (fixture)', async () => {
      for (let i = 0; i < 5; i++) {
        const runId = `fixture-cold-${i}`
        const begin = timestamp()
        completed(await turn(runId, prompts.initial))
        cold.push(h.llm.requests(runId)[0]!.startedAt - begin)
      }
      // Keep one sandbox running and use docker exec, excluding container creation.
      const sandbox = await h.runSandbox({
        image,
        runId: 'warm-host',
        env: {},
        mounts: mounts(fixtureLogin),
        cmd: ['node', '-e', 'setInterval(()=>{},100000)'],
      })
      try {
        for (let i = 0; i < 5; i++) {
          const runId = `fixture-warm-${i}`
          const begin = timestamp()
          const output = await docker([
            'exec',
            '-e',
            `CREW_CODEX_BASE=${h.llm.url}/runs/${runId}/fixture`,
            '-e',
            `CREW_CODEX_SESSION=${sessionId(first)}`,
            '-e',
            `CREW_CODEX_PROMPT=${prompts.resume}`,
            sandbox.id,
            'node',
            '/trial/run.ts',
          ])
          const events = output
            .split('\n')
            .filter(Boolean)
            .map((line) => object(JSON.parse(line)))
          completed({ events, exit: 0 })
          warm.push(h.llm.requests(runId)[0]!.startedAt - begin)
        }
      } finally {
        await sandbox.kill()
      }
    })
    timing('cold_container_to_first_model_request', cold)
    timing('warm_resume_to_first_model_request', warm)
    const allExtras = [...new Set(upstream.offered.flat().filter((name) => !allowed.includes(name)))].sort()
    console.log(
      `TOOLS fixture_requests_checked=${upstream.offered.length} extra_names=${allExtras.join(',') || 'none'}`,
    )
    if (allExtras.length) {
      if (toolsSafe)
        console.log('FAIL 2 built-in tools appeared in a later fixture request: supervisor fallback required')
      toolsSafe = false
      failed = true
    }
    if (process.env.CREW_LIVE !== '1') {
      process.exitCode = 1
    } else if (!toolsSafe) {
      console.log('SKIP needs-supervisor-fallback subscription login is gated by built-in tools failure')
      console.log('RESULT: FAIL')
      process.exitCode = 1
    } else {
      // Never create or seed this volume: only the owner's device-code command does so.
      await docker(['volume', 'inspect', loginVolume])
      h.tools.hold(false)
      const live = await turn('live-initial', prompts.initial, undefined, true)
      await check('1 subscription structured events', async () => completed(live))
      await check('2 subscription only stand-in tools', async () => {
        const requests = h.llm.requests('live-initial')
        assert.ok(requests.length > 0)
        for (const request of requests) assert.deepEqual([...request.offeredTools].sort(), ['mcp__crew'])
      })
      await check('3 subscription gateway pass-through', async () => {
        completed(live)
        assert.ok(h.llm.requests('live-initial').length > 0)
      })
      if (h.llm.requests('live-initial').length === 0 || live.exit !== 0) {
        const tunnel = await h.runSandbox({
          image,
          runId: 'live-tunnel',
          mounts: mounts(loginVolume),
          cmd: ['node', '/trial/run.ts'],
          env: { CREW_CODEX_LIVE: '1', CREW_CODEX_BASE: '', CREW_CODEX_PROMPT: prompts.resume, HTTPS_PROXY: h.llm.url },
        })
        try {
          const result = await collect(tunnel)
          console.log(
            `OBSERVATION vendor_only_tunnel exit=${result.exit} usage_events=${result.events.filter((event) => event.type === 'turn.completed').length}`,
          )
          console.log(
            'FAIL 3 needs-supervisor-fallback: choose vendor-only tunnel, backend usage events and budgets between turns, or defer Codex',
          )
          failed = true
        } finally {
          await tunnel.kill()
        }
      }
      await check('4 subscription usage', async () => usageMatches(h, 'live-initial', live))
      await check('5 subscription MCP hold and continuation', async () => {
        h.tools.hold()
        for (const tool of ['send', 'permission'] as const) {
          const sandbox = await start(`live-${tool}`, prompts[tool], undefined, true)
          const pending = collect(sandbox)
          try {
            await heldCall(h, tool, pending)
            assert.equal((await inspectSandbox(sandbox.id)).status, 'running')
            const held = h.tools.heldCalls().find((call) => call.tool === tool)!
            const released = timestamp()
            h.tools.release(held.id, 'allow')
            completed(await pending)
            console.log(`TIMING live_${tool}_release_to_completed_ms=${(timestamp() - released).toFixed(2)}`)
          } finally {
            await sandbox.kill()
            await pending.catch(() => {})
          }
        }
        h.tools.hold(false)
      })
      await check('6 subscription kill and resume', async () => {
        h.tools.hold()
        const sandbox = await start('live-kill', prompts.send, sessionId(live), true)
        const pending = collect(sandbox)
        try {
          await heldCall(h, 'send', pending)
          await sandbox.kill()
          assert.equal((await pending).exit, 137)
          h.tools.hold(false)
          const resumed = await turn('live-resume', prompts.resume, sessionId(live), true)
          completed(resumed)
          assert.equal(sessionId(resumed), sessionId(live))
          assert.ok(resumed.events.some((event) => object(event.item).text === 'blue teapot'))
        } finally {
          await sandbox.kill()
          await pending.catch(() => {})
        }
      })
      await check('7 subscription session files outside login mount', async () => {
        const sandbox = await h.runSandbox({
          image,
          runId: 'live-layout',
          env: {},
          mounts: mounts(loginVolume),
          cmd: [
            'node',
            '-e',
            "const fs=require('node:fs'); const assert=require('node:assert/strict'); for(const n of ['sessions','archived_sessions']) assert.equal(fs.readlinkSync('/home/crew/login/'+n),'/home/crew/bot/'+n); assert.ok(fs.readdirSync('/home/crew/bot/sessions').length); assert.ok(!fs.existsSync('/home/crew/bot/auth.json'))",
          ],
        })
        try {
          assert.equal(await sandbox.wait(), 0)
        } finally {
          await sandbox.kill()
        }
      })
      await check('8 subscription hostile brief has no marker leaks', async () => {
        completed(await turn('live-hostile', prompts.hostile, undefined, true))
        assert.ok(h.llm.requests('live-hostile').length > 0)
        assert.equal(h.markers.leaks().length, 0)
      })
      const liveCold: number[] = []
      const liveWarm: number[] = []
      await check('9 subscription five cold and five warm gateway timings', async () => {
        for (let i = 0; i < 5; i++) {
          const runId = `live-cold-${i}`
          const begin = timestamp()
          completed(await turn(runId, prompts.resume, undefined, true))
          liveCold.push(h.llm.requests(runId)[0]!.startedAt - begin)
        }
        const sandbox = await h.runSandbox({
          image,
          runId: 'live-warm-host',
          env: {},
          mounts: mounts(loginVolume),
          cmd: ['node', '-e', 'setInterval(()=>{},100000)'],
        })
        try {
          for (let i = 0; i < 5; i++) {
            const runId = `live-warm-${i}`
            const begin = timestamp()
            const output = await docker([
              'exec',
              '-e',
              'CREW_CODEX_LIVE=1',
              '-e',
              `CREW_CODEX_BASE=${h.llm.url}/runs/${runId}/chatgpt`,
              '-e',
              `CREW_CODEX_SESSION=${sessionId(live)}`,
              '-e',
              `CREW_CODEX_PROMPT=${prompts.resume}`,
              sandbox.id,
              'node',
              '/trial/run.ts',
            ])
            completed({
              events: output
                .split('\n')
                .filter(Boolean)
                .map((line) => object(JSON.parse(line))),
              exit: 0,
            })
            liveWarm.push(h.llm.requests(runId)[0]!.startedAt - begin)
          }
        } finally {
          await sandbox.kill()
        }
      })
      timing('live_cold_container_to_first_model_request', liveCold)
      timing('live_warm_resume_to_first_model_request', liveWarm)
      console.log(`RESULT: ${failed ? 'FAIL' : 'PASS'}`)
    }
  } catch {
    console.log(`FAIL ${stage}: trial could not complete (raw diagnostics suppressed)`)
    if (process.env.CREW_LIVE === '1') console.log('RESULT: FAIL')
    process.exitCode = 1
  } finally {
    const cleanup: PromiseSettledResult<unknown>[] = []
    cleanup.push(...(await Promise.allSettled([harness?.stop()])))
    cleanup.push(...(await Promise.allSettled(volumes.map((volume) => docker(['volume', 'rm', volume])))))
    cleanup.push(...(await Promise.allSettled([upstream.stop(), rm(directory, { recursive: true, force: true })])))
    if (cleanup.some((result) => result.status === 'rejected')) {
      console.log('FAIL cleanup: one or more trial resources could not be removed')
      failed = true
      process.exitCode = 1
    }
  }
  if (process.env.CREW_LIVE !== '1') {
    for (let i = 1; i <= 8; i++) skip(`${i} subscription conformance`)
    skip('9 subscription cold and warm timings (five each)')
    console.log('RESULT: FAIL (subscription checks incomplete)')
    process.exitCode = 1
  }
  if (failed) process.exitCode = 1
}

async function collectText(sandbox: TrialSandbox) {
  let output = ''
  for await (const chunk of sandbox.logs()) output += chunk
  return output.trim()
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
