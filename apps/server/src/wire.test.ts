import { afterEach, describe, expect, it } from 'vitest'
import type { Task, TaskView } from '@crew/contracts'
import { startStandInModel } from '@crew/testkit'
import type { StandInModel } from '@crew/testkit'
import { completed, started, testServers, until } from './test-support.ts'

const start = testServers()
let model: StandInModel | null = null
afterEach(async () => {
  await model?.close()
  model = null
})

describe('the wiring of the gateways', () => {
  it('records model calls, tool calls and artifacts of a run, and measures them on GET /tasks/{task}', async () => {
    model = await startStandInModel({ script: 'research-one-page' })
    const t = await start({ anthropicUpstream: model.url })
    const task = (await (await t.createTask()).json()) as Task
    await until(() => t.provider.started.length === 1)
    const sandbox = t.provider.started[0]!
    const runId = sandbox.ref.run_id
    expect(sandbox.runSpec).toMatchObject({
      model_gateway_url: t.server.urls.model,
      tool_gateway_url: t.server.urls.sandbox,
      model: 'claude-sonnet-4-6',
    })

    // The Model Gateway: a model token on x-crew-run-token, the vendor path after /anthropic.
    const call = await fetch(`${t.server.urls.model}/anthropic/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-crew-run-token': sandbox.modelToken,
        'x-api-key': 'placeholder',
      },
      body: JSON.stringify({ model: 'claude-sonnet-4-6', max_tokens: 64, messages: [{ role: 'user', content: 'hi' }] }),
    })
    expect(call.status).toBe(200)
    await call.arrayBuffer()
    await until(() => t.server.store.read((r) => r.modelCalls.forRun(runId).length) === 1)

    // The Tool Gateway at /mcp with the sandbox token.
    const mcp = (body: object) =>
      fetch(`${t.server.urls.sandbox}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${sandbox.runToken}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', ...body }),
      })
    const init = await mcp({
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'wire-test', version: '0' } },
    })
    expect(init.status).toBe(200)
    const written = await mcp({
      id: 2,
      method: 'tools/call',
      params: {
        name: 'artifact_write',
        arguments: { name: 'comparison.md', media_type: 'text/markdown', content: '# Comparison\n' },
      },
    })
    expect(written.status).toBe(200)
    const answer = (await written.json()) as {
      result: { isError: boolean; structuredContent: { artifact_id: string } }
    }
    expect(answer.result.isError).toBe(false)
    const artifactId = answer.result.structuredContent.artifact_id

    const report = await t.report(
      runId,
      {
        incarnation: sandbox.runSpec.incarnation,
        events: [
          { local_seq: 1, event: started(sandbox) },
          { local_seq: 2, event: completed([artifactId]) },
        ],
      },
      sandbox.runToken,
    )
    expect(report.status).toBe(200)

    let view: TaskView | null = null
    await until(async () => {
      view = (await (await t.api(`/tasks/${task.id}`)).json()) as TaskView
      return view.task.state === 'completed'
    })
    const done = view! as TaskView
    expect(done.task.result).toEqual({ summary: 'Done.', artifact_ids: [artifactId] })
    expect(done.artifacts).toEqual([expect.objectContaining({ id: artifactId, name: 'comparison.md', trust: 'own' })])
    expect(done.events.map((e) => e.type)).toEqual(
      expect.arrayContaining(['run.tool_called', 'artifact.stored', 'run.tool_returned']),
    )
    const startedAt = t.server.store.read((r) => r.modelCalls.forRun(runId))[0]!.started_at
    expect(done.measures.handoff_ms).toBe(
      startedAt - Date.parse(done.events.find((e) => e.type === 'task.created')!.at),
    )
    expect(done.measures.tool_calls).toEqual([
      { call_id: expect.any(String), tool: 'artifact.write', overhead_ms: expect.any(Number) },
    ])

    const content = await t.api(`/artifacts/${artifactId}/content`)
    expect(content.status).toBe(200)
    expect(content.headers.get('content-type')).toBe('text/markdown')
    expect(await content.text()).toBe('# Comparison\n')
  })
})
