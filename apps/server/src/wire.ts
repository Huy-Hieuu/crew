// Builds every Phase 1 component in one process and connects their interfaces (design 4.2):
//
// | Interface                       | Connected to                                                |
// | ------------------------------- | ----------------------------------------------------------- |
// | Tool Gateway ToolCallRecorder   | TaskService.recordToolCall and recordToolReturn             |
// | Tool Gateway ArtifactSink       | TaskService.storeArtifact, for the run's task               |
// | Model Gateway CallSink          | the model_calls table, in its own transaction               |
// | store.onCommit                  | the Durable Runner (it subscribes itself) and event streams |
// | Durable Runner                  | the Supervisor's handlers                                   |
import { randomUUID } from 'node:crypto'
import http from 'node:http'
import type { SandboxProvider } from '@crew/contracts'
import { createDurableRunner } from '@crew/durable-runner'
import type { DurableRunner } from '@crew/durable-runner'
import { createModelGateway } from '@crew/model-gateway'
import { createDockerSandboxProvider } from '@crew/sandbox-docker'
import type { CrewStore } from '@crew/storage'
import { registerSupervisor } from '@crew/supervisor'
import type { TaskService } from '@crew/task-service'
import { createToolGateway } from '@crew/tool-gateway'
import { createOwnerApi } from './api/owner.ts'
import { KEEP_ALIVE_MS } from './api/events.ts'
import { bootstrap, loginDir, OWNER_REF } from './bootstrap.ts'
import type { ServerConfig } from './config.ts'
import { closeServer, hostUrl, listen } from './http.ts'
import { stderrLogger } from './log.ts'
import type { ServerLogger } from './log.ts'
import { createSandboxApi } from './sandbox-api/sandbox.ts'

/** The names the relay answers inside the sandbox network, one per sandbox-facing listener. */
export const MODEL_GATEWAY_NAME = 'model-gateway'
export const SANDBOX_GATEWAY_NAME = 'sandbox-gateway'
/** The run token header of the Model Gateway, and its upstream prefix: the CLI's base URL is <model url>/anthropic. */
export const RUN_TOKEN_HEADER = 'x-crew-run-token'
export const ANTHROPIC_PREFIX = '/anthropic'
/** Phase 1 run tokens outlive the longest run; renewal comes in Phase 2. */
const RUN_TOKEN_TTL_MS = 12 * 60 * 60 * 1000

export interface StartOptions {
  config: ServerConfig
  /** The resolved address of the sandbox-facing listeners (config.ts, resolveSandboxBind). */
  sandboxBind: string
  /** Tests give each run its own Crew; the product uses crew_local. */
  crewId?: string
  /**
   * A Sandbox Provider for tests. With it the sandbox network is not created, and sandboxes are given the listeners'
   * host URLs. Without it the Docker Sandbox Provider is used.
   */
  sandboxes?: SandboxProvider
  keepAliveMs?: number
  runnerPollMs?: number
  logger?: ServerLogger
}

export interface CrewServer {
  crewId: string
  store: CrewStore
  tasks: TaskService
  runner: DurableRunner
  tokenSecret: Uint8Array
  /** The three listeners, as seen from this host. */
  urls: { api: string; sandbox: string; model: string }
  /** Stops the runner, closes the listeners and closes the store. Safe to call twice. */
  stop(): Promise<void>
}

export async function startCrewServer(opts: StartOptions): Promise<CrewServer> {
  const { config } = opts
  const logger = opts.logger ?? stderrLogger
  const { secret, store, tasks, crew } = bootstrap({
    home: config.home,
    botModel: config.botModel,
    crewId: opts.crewId,
  })
  const crewId = crew.id
  const runner = createDurableRunner(store, {
    owner: `server-${process.pid}-${randomUUID()}`,
    concurrency: 4,
    pollMs: opts.runnerPollMs,
  })

  const modelGateway = createModelGateway({
    upstreams: { [ANTHROPIC_PREFIX]: { baseUrl: config.anthropicUpstream, provider: 'anthropic' } },
    tokenSecret: secret,
    runHeader: RUN_TOKEN_HEADER,
    sink: {
      record(row) {
        store.transact((tx) => tx.modelCalls.insert({ ...row, id: `mc_${randomUUID()}` }))
      },
    },
    // Each entry has the gateway's overhead_ms; TaskMeasures has no field for it, so it is logged only.
    logger: { log: (entry) => logger.info('model_gateway', { ...entry }) },
  })

  const toolGateway = createToolGateway({
    tokenSecret: secret,
    recorder: {
      called: (runId, rec) => tasks.recordToolCall(runId, rec),
      returned: (runId, rec) => tasks.recordToolReturn(runId, rec),
    },
    artifacts: {
      write(runId, input) {
        const run = tasks.getRun(runId)
        if (run === null) throw new Error(`no run ${runId}`)
        const artifact = tasks.storeArtifact({
          taskId: run.task_id,
          runId,
          name: input.name,
          mediaType: input.media_type,
          bytes: Buffer.from(input.content, 'utf8'),
          trust: 'own',
        })
        return { artifact_id: artifact.id }
      },
    },
    fetch: { timeoutMs: 20_000, maxBytes: 1024 * 1024, allowPrivateHosts: config.fetchAllowPrivateHosts },
  })

  const apiServer = http.createServer(
    createOwnerApi({ store, tasks, crewId, ownerRef: OWNER_REF, keepAliveMs: opts.keepAliveMs ?? KEEP_ALIVE_MS }),
  )
  const sandboxServer = http.createServer(
    createSandboxApi({ tokenSecret: secret, crewId, tasks, mcp: toolGateway.handler, logger }),
  )
  const modelServer = http.createServer(modelGateway.handler)
  const servers = [apiServer, sandboxServer, modelServer]

  let stopped: Promise<void> | null = null
  const stop = (): Promise<void> =>
    (stopped ??= (async () => {
      await runner.stop()
      await Promise.all(servers.map(closeServer))
      store.close()
    })())

  try {
    const apiPort = await listen(apiServer, '127.0.0.1', config.apiPort)
    const sandboxPort = await listen(sandboxServer, opts.sandboxBind, config.sandboxPort)
    const modelPort = await listen(modelServer, opts.sandboxBind, config.modelPort)
    const urls = {
      api: hostUrl('127.0.0.1', apiPort),
      sandbox: hostUrl(opts.sandboxBind, sandboxPort),
      model: hostUrl(opts.sandboxBind, modelPort),
    }

    let sandboxes = opts.sandboxes
    let sandboxUrls = { model: urls.model, sandbox: urls.sandbox }
    if (sandboxes === undefined) {
      // The relay listens on the same port numbers inside the sandbox network and forwards to the host listeners.
      const docker = createDockerSandboxProvider({
        crewId,
        network: {
          name: `crew-${crewId}-sandbox`,
          relayName: `crew-${crewId}-relay`,
          forwards: [
            { name: MODEL_GATEWAY_NAME, port: modelPort, target: `host.docker.internal:${modelPort}` },
            { name: SANDBOX_GATEWAY_NAME, port: sandboxPort, target: `host.docker.internal:${sandboxPort}` },
          ],
        },
        loginDir: { hostPath: loginDir(config.home), mountAs: '/login' },
        limits: { memory: '1g', cpus: '1', pids: 256 },
      })
      await docker.ensureNetwork()
      sandboxes = docker
      sandboxUrls = {
        model: `http://${MODEL_GATEWAY_NAME}:${modelPort}`,
        sandbox: `http://${SANDBOX_GATEWAY_NAME}:${sandboxPort}`,
      }
    }

    registerSupervisor({
      runner,
      tasks,
      store,
      sandboxes,
      config: {
        crewId,
        home: config.home,
        image: config.image,
        tokenSecret: secret,
        runTokenTtlMs: RUN_TOKEN_TTL_MS,
        sandboxUrls,
        concurrencyCap: crew.concurrency_cap,
        backendEnv: config.backendEnv,
      },
    })
    // Jobs are durable: queued tasks and unfinished runs of an earlier process are picked up here.
    runner.start()
    logger.info('server_started', { crew_id: crewId, api: urls.api, sandbox: urls.sandbox, model: urls.model })
    return { crewId, store, tasks, runner, tokenSecret: secret, urls, stop }
  } catch (error) {
    await stop()
    throw error
  }
}
