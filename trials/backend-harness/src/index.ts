import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMarkers } from './markers.ts'
import { startLlmGateway } from './llm-gateway.ts'
import { startToolServer } from './tool-server.ts'
import { createNetwork } from './network.ts'
import { runSandbox } from './sandbox.ts'
import type { TrialSandbox, TrialSandboxSpec } from './sandbox.ts'
export type { TrialSandbox, TrialSandboxSpec } from './sandbox.ts'
export type { Usage, RecordedRequest } from './llm-gateway.ts'
export type { HeldCall } from './tool-server.ts'
export type { MarkerLeak } from './markers.ts'

export interface Harness {
  llm: {
    url: string
    usage: Awaited<ReturnType<typeof startLlmGateway>>['usage']
    requests: Awaited<ReturnType<typeof startLlmGateway>>['requests']
  }
  tools: Pick<Awaited<ReturnType<typeof startToolServer>>, 'url' | 'heldCalls' | 'release' | 'hold'>
  markers: Pick<ReturnType<typeof createMarkers>, 'fileMarker' | 'envMarker' | 'leaks' | 'plant'>
  runSandbox(spec: TrialSandboxSpec): Promise<TrialSandbox>
  stop(): Promise<void>
}

export async function startHarness(opts: { upstreams: Record<string, string> }): Promise<Harness> {
  const cleanup: (() => Promise<unknown>)[] = []
  const sandboxes = new Set<TrialSandbox>()
  let stopping: Promise<void> | undefined
  const stopOnce = async () => {
    const results = await Promise.allSettled([...sandboxes].map((sandbox) => sandbox.kill()))
    sandboxes.clear()
    for (const release of [...cleanup].reverse()) {
      try {
        await release()
      } catch (error) {
        results.push({ status: 'rejected', reason: error })
      }
    }
    if (results.some((result) => result.status === 'rejected')) throw new Error('Harness cleanup failed')
  }
  const stop = () => {
    stopping ??= stopOnce()
    return stopping
  }
  try {
    const markers = createMarkers()
    const directory = await mkdtemp(join(tmpdir(), 'crew-trial-markers-'))
    cleanup.push(() => rm(directory, { recursive: true, force: true }))
    await chmod(directory, 0o755)
    await markers.plant(directory)
    const llm = await startLlmGateway(opts.upstreams, markers)
    cleanup.push(llm.stop)
    const tools = await startToolServer()
    cleanup.push(tools.stop)
    const network = await createNetwork({ llm: llm.port, tools: tools.port })
    cleanup.push(network.stop)
    return {
      llm: { url: 'http://crew-relay:8080', usage: llm.usage, requests: llm.requests },
      tools: {
        url: 'http://crew-relay:8081/mcp',
        hold: tools.hold,
        heldCalls: tools.heldCalls,
        release: tools.release,
      },
      markers,
      async runSandbox(spec) {
        if (stopping) throw new Error('Harness is stopped')
        const sandbox = await runSandbox(
          {
            ...spec,
            env: { ...spec.env, CREW_TRIAL_MARKER: markers.envMarker, CREW_TRIAL_RUN_ID: spec.runId },
            mounts: [{ source: directory, target: '/home/crew/.crew-trial-login', readOnly: true }, ...spec.mounts],
          },
          network.name,
        )
        sandboxes.add(sandbox)
        return {
          ...sandbox,
          async kill() {
            await sandbox.kill()
            sandboxes.delete(sandbox)
          },
        }
      },
      stop,
    }
  } catch (error) {
    await stop()
    throw error
  }
}
