import { afterEach, beforeEach, expect, test } from 'vitest'
import { scriptMarker } from './scripts.ts'
import { startStandInModel, type StandInModel } from './stand-in-model.ts'

let model: StandInModel

beforeEach(async () => {
  model = await startStandInModel({ script: 'fail-provider-error' })
})

afterEach(async () => {
  await model.close()
})

test.each([{ stream: false }, { stream: true }])(
  'fail-provider-error answers main-model requests with a 529 overloaded error (stream: $stream)',
  async ({ stream }) => {
    const response = await fetch(`${model.url}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'placeholder' },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 1024,
        stream,
        tools: [{ name: 'mcp__crew__web_fetch' }],
        messages: [{ role: 'user', content: 'Read http://127.0.0.1:4100/vendor-a' }],
      }),
    })
    expect(response.status).toBe(529)
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(await response.json()).toEqual({
      type: 'error',
      error: { type: 'overloaded_error', message: expect.any(String) },
    })
    expect(model.usageTotals()).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })
  },
)

test('fail-provider-error still answers side requests', async () => {
  const response = await fetch(`${model.url}/v1/messages`, {
    method: 'POST',
    body: JSON.stringify({ model: 'claude-haiku-4-5', max_tokens: 32, messages: [{ role: 'user', content: 'Title' }] }),
  })
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ type: 'message', stop_reason: 'end_turn' })
})

test('a prompt with the fail-provider-error marker fails on a model started with another script', async () => {
  const research = await startStandInModel({ script: 'research-one-page' })
  try {
    const ask = (content: string) =>
      fetch(`${research.url}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': 'placeholder' },
        body: JSON.stringify({
          model: 'claude-sonnet-4-6',
          max_tokens: 1024,
          tools: [{ name: 'mcp__crew__web_fetch' }],
          messages: [{ role: 'user', content }],
        }),
      })
    const failed = await ask(`${scriptMarker('fail-provider-error')} Read http://127.0.0.1:4100/vendor-a`)
    expect(failed.status).toBe(529)
    const played = await ask('Read http://127.0.0.1:4100/vendor-a')
    expect(played.status).toBe(200)
    expect(await played.json()).toMatchObject({ type: 'message', stop_reason: 'tool_use' })
  } finally {
    await research.close()
  }
})
