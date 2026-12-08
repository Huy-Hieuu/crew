import assert from 'node:assert/strict'
import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createMarkers } from './markers.ts'
import { startLlmGateway, listen, closeServer } from './llm-gateway.ts'
import { startToolServer } from './tool-server.ts'
import { timestamp, percentiles } from './timing.ts'

export async function gatewayChecks() {
  const markers = createMarkers()
  let authUnchanged = false
  let finishUpstream: (() => void) | undefined
  let upstreamFinished = false
  const upstream = http.createServer(async (req, res) => {
    authUnchanged =
      req.headers.authorization === 'fixture-auth' &&
      req.headers['x-api-key'] === 'fixture-key' &&
      req.headers.cookie === 'fixture-cookie'
    for await (const chunk of req) void chunk
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    // Fragment an SSE event to exercise chunk boundaries and cumulative usage.
    res.write('data: {"type":"message_start","message":{"usage":{"input_')
    res.write('tokens":7,"cache_read_input_tokens":3,"cache_creation_input_tokens":2}}}\n\n')
    await new Promise<void>((resolve) => {
      finishUpstream = resolve
    })
    res.end('data: {"type":"message_delta","usage":{"output_tokens":5}}\n\ndata: {"usage":{"output_tokens":5}}\n\n')
    upstreamFinished = true
  })
  const port = await listen(upstream)
  const gateway = await startLlmGateway({ fake: `http://127.0.0.1:${port}` }, markers)
  const startedAt = timestamp()
  try {
    const response = await fetch(`${gateway.url}/fake/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'fixture-auth',
        'x-api-key': 'fixture-key',
        cookie: 'fixture-cookie',
        'x-crew-run-id': 'stream',
      },
      body: JSON.stringify({
        model: 'fixture',
        tools: [{ name: 'lookup' }],
        messages: [{ content: markers.fileMarker + markers.envMarker }],
      }),
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(response.status, 200)
    const reader = response.body!.getReader()
    const first = await reader.read()
    const firstByteMs = timestamp() - startedAt
    assert.ok(!first.done && first.value.length > 0)
    assert.equal(upstreamFinished, false, 'Bytes must arrive while upstream is held open')
    assert.ok(finishUpstream)
    finishUpstream()
    while (!(await reader.read()).done) {
      /* Drain without retaining response bytes. */
    }
    assert.ok(authUnchanged, 'Fixture auth must pass through unchanged')
    assert.deepEqual(gateway.usage('stream'), {
      requests: 1,
      inputTokens: 7,
      outputTokens: 5,
      cacheReadTokens: 3,
      cacheWriteTokens: 2,
    })
    assert.deepEqual(gateway.requests('stream')[0]?.offeredTools, ['lookup'])
    assert.equal(gateway.requests('stream')[0]?.model, 'fixture')
    const log = JSON.stringify(gateway.headerLog())
    assert.ok(
      log.includes('authorization') &&
        !log.includes('fixture-auth') &&
        !log.includes('fixture-key') &&
        !log.includes('fixture-cookie'),
    )
    assert.deepEqual(
      markers.leaks().map((leak) => leak.markers),
      [['file', 'env']],
    )
    // A path prefix works for clients unable to send custom headers.
    const prefixResponse = await fetch(`${gateway.url}/runs/prefixed/fake/v1/messages`, { method: 'POST', body: '{}' })
    finishUpstream?.()
    await prefixResponse.text()
    assert.equal(gateway.usage('prefixed').requests, 1)
    return { firstByteMs }
  } finally {
    finishUpstream?.()
    await gateway.stop()
    await closeServer(upstream)
  }
}

export async function toolChecks() {
  const tools = await startToolServer()
  const client = new Client({ name: 'crew-trial-fixture', version: '0.0.0' })
  const samples: number[] = []
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(tools.url)))
    const listed = await client.listTools()
    assert.deepEqual(listed.tools.map((tool) => tool.name).sort(), ['lookup', 'permission', 'send'])
    assert.ok(listed.tools.every((tool) => /^[a-zA-Z0-9_-]{1,64}$/.test(tool.name)))
    assert.equal(listed.tools.find((tool) => tool.name === 'send')?.annotations?.openWorldHint, true)
    for (let index = 0; index < 10; index++) {
      let returned = false
      const tool = index % 2 === 0 ? 'send' : 'permission'
      const input = { trial_value: index }
      const pending = client
        .callTool({
          name: tool,
          arguments: tool === 'permission' ? { tool_name: 'send', input, tool_use_id: 'trial-tool-use' } : {},
        })
        .then((answer) => {
          returned = true
          return answer
        })
      const deadline = timestamp() + 3000
      while (tools.heldCalls().length === 0 && timestamp() < deadline) await setTimeout(1)
      assert.equal(tools.heldCalls().length, 1)
      await setTimeout(10)
      assert.equal(returned, false)
      const releasedAt = timestamp()
      const answer = index % 4 < 2 ? 'allow' : 'deny'
      tools.release(tools.heldCalls()[0]!.id, answer)
      const result = await pending
      samples.push(timestamp() - releasedAt)
      const text =
        tool === 'permission'
          ? JSON.stringify(
              answer === 'allow'
                ? { behavior: 'allow', updatedInput: input }
                : { behavior: 'deny', message: 'Trial permission denied' },
            )
          : answer
      assert.deepEqual(result.content, [{ type: 'text', text }])
    }
    tools.hold(false)
    const result = await client.callTool({ name: 'send', arguments: {} })
    assert.deepEqual(result.content, [{ type: 'text', text: 'allow' }])
    const permission = await client.callTool({
      name: 'permission',
      arguments: { tool_name: 'send', input: { trial_value: 'unchanged' } },
    })
    assert.deepEqual(permission.content, [
      { type: 'text', text: JSON.stringify({ behavior: 'allow', updatedInput: { trial_value: 'unchanged' } }) },
    ])
    return percentiles(samples)
  } finally {
    await client.close()
    await tools.stop()
  }
}

export async function fakeUpstream() {
  const server = http.createServer(async (req, res) => {
    for await (const chunk of req) void chunk
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id: randomUUID(), usage: { input_tokens: 1, output_tokens: 1 } }))
  })
  const port = await listen(server)
  return { url: `http://127.0.0.1:${port}`, port, stop: () => closeServer(server) }
}
