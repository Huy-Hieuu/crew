import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { vendorAQuote } from './fixture-site.ts'
import { artifactMediaType, artifactName, finalText } from './scripts.ts'
import { startStandInModel, type StandInModel } from './stand-in-model.ts'

const tools = [
  { name: 'mcp__crew__web_fetch', input_schema: { type: 'object' } },
  { name: 'mcp__crew__artifact_write', input_schema: { type: 'object' } },
]
const pageUrl = 'http://127.0.0.1:4100/vendor-a'

interface Usage {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

interface Answer {
  id: string
  content: { type: string; id?: string; name?: string; text?: string; input?: Record<string, unknown> }[]
  stop_reason: string
  usage: Usage
}

/** Rebuilds a message from server-sent events the way an Anthropic client does. */
function fromEvents(text: string): Answer {
  let answer: Answer | undefined
  const partialJson: string[] = []
  for (const chunk of text.split('\n\n').filter((part) => part.trim() !== '')) {
    const lines = chunk.split('\n')
    const name = lines.find((line) => line.startsWith('event: '))?.slice('event: '.length)
    const data = JSON.parse(lines.find((line) => line.startsWith('data: '))!.slice('data: '.length))
    expect(data.type).toBe(name)
    if (data.type === 'message_start') answer = data.message
    else if (data.type === 'content_block_start') answer!.content[data.index] = data.content_block
    else if (data.type === 'content_block_delta' && data.delta.type === 'text_delta')
      answer!.content[data.index]!.text += data.delta.text
    else if (data.type === 'content_block_delta') partialJson[data.index] = data.delta.partial_json
    else if (data.type === 'content_block_stop' && partialJson[data.index] !== undefined)
      answer!.content[data.index]!.input = JSON.parse(partialJson[data.index]!)
    else if (data.type === 'message_delta') {
      answer!.stop_reason = data.delta.stop_reason
      answer!.usage = { ...answer!.usage, ...data.usage }
    }
  }
  expect(text.trimEnd().endsWith('data: {"type":"message_stop"}')).toBe(true)
  return answer!
}

async function ask(model: StandInModel, body: Record<string, unknown>, headers: Record<string, string> = {}) {
  const response = await fetch(`${model.url}/v1/messages?beta=true`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': 'placeholder', ...headers },
    body: JSON.stringify(body),
  })
  expect(response.status).toBe(200)
  if (body.stream) {
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    return fromEvents(await response.text())
  }
  expect(response.headers.get('content-type')).toBe('application/json')
  return (await response.json()) as Answer
}

function sumUsage(answers: Answer[]) {
  return {
    input: answers.reduce((sum, answer) => sum + answer.usage.input_tokens, 0),
    output: answers.reduce((sum, answer) => sum + answer.usage.output_tokens, 0),
    cacheRead: answers.reduce((sum, answer) => sum + answer.usage.cache_read_input_tokens, 0),
    cacheWrite: answers.reduce((sum, answer) => sum + answer.usage.cache_creation_input_tokens, 0),
  }
}

describe('research-one-page', () => {
  let model: StandInModel

  beforeEach(async () => {
    model = await startStandInModel({ script: 'research-one-page' })
  })

  afterEach(async () => {
    await model.close()
  })

  test.each([{ stream: false }, { stream: true }])(
    'plays the three steps in order and repeats answers (stream: $stream)',
    async ({ stream }) => {
      const messages: unknown[] = [{ role: 'user', content: `Compare the vendors. Read ${pageUrl} first.` }]
      const request = () => ({ model: 'claude-sonnet-4-6', max_tokens: 1024, stream, tools, messages })
      const answers: Answer[] = []

      const first = await ask(model, request())
      answers.push(first)
      expect(first.stop_reason).toBe('tool_use')
      expect(first.content).toEqual([
        { type: 'tool_use', id: expect.any(String), name: 'mcp__crew__web_fetch', input: { url: pageUrl } },
      ])
      const again = await ask(model, request())
      answers.push(again)
      expect(again).toEqual(first)

      messages.push({ role: 'assistant', content: first.content })
      messages.push({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: first.content[0]!.id, content: `<p>${vendorAQuote}</p>` }],
      })
      const second = await ask(model, request())
      answers.push(second)
      expect(second.stop_reason).toBe('tool_use')
      expect(second.content).toHaveLength(1)
      expect(second.content[0]).toMatchObject({
        type: 'tool_use',
        name: 'mcp__crew__artifact_write',
        input: { name: artifactName, media_type: artifactMediaType },
      })
      expect(second.content[0]!.input!.content).toContain(vendorAQuote)
      expect(await ask(model, request())).toEqual(second)

      messages.push({ role: 'assistant', content: second.content })
      messages.push({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: second.content[0]!.id, content: 'Saved comparison.md' }],
      })
      const third = await ask(model, request())
      answers.push(third)
      expect(third.stop_reason).toBe('end_turn')
      expect(third.content).toEqual([{ type: 'text', text: finalText }])

      // The repeated second request also counts: totals cover every answer given.
      answers.push(second)
      expect(model.usageTotals()).toEqual(sumUsage(answers))
      expect(Object.values(model.usageTotals()).every((value) => value > 0)).toBe(true)
      expect(model.problems()).toEqual([])
    },
  )

  test('answers a side request minimally and counts its usage', async () => {
    const side = await ask(model, {
      model: 'claude-haiku-4-5',
      max_tokens: 32,
      messages: [{ role: 'user', content: 'Write a title' }],
    })
    expect(side.stop_reason).toBe('end_turn')
    expect(side.content).toEqual([{ type: 'text', text: expect.any(String) }])
    expect(model.usageTotals()).toEqual(sumUsage([side]))

    const counted = await fetch(`${model.url}/v1/messages/count_tokens`, {
      method: 'POST',
      body: JSON.stringify({ model: 'claude-sonnet-4-6', messages: [] }),
    })
    expect(counted.status).toBe(200)
    expect(await counted.json()).toEqual({ input_tokens: expect.any(Number) })

    const unknown = await fetch(`${model.url}/v1/unknown`)
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toMatchObject({ type: 'error', error: { type: 'not_found_error' } })
  })

  test('fails loudly when the expected tool is not offered', async () => {
    const answer = await ask(model, {
      model: 'claude-sonnet-4-6',
      max_tokens: 1024,
      tools: [{ name: 'Read' }],
      messages: [{ role: 'user', content: `Read ${pageUrl}` }],
    })
    expect(answer.stop_reason).toBe('end_turn')
    expect(answer.content[0]!.text).toMatch(/^Stand-in model error: .*__web_fetch/)
    expect(model.problems()).toHaveLength(1)
  })

  test('records requests without authorization values', async () => {
    await ask(model, { model: 'claude-haiku-4-5', messages: [] }, { 'x-api-key': 'secret-value-1' })
    await ask(model, { model: 'claude-haiku-4-5', messages: [] }, { authorization: 'Bearer secret-value-2' })
    await fetch(`${model.url}/v1/messages`, { method: 'POST', body: JSON.stringify({ model: 'm', messages: [] }) })
    await ask(model, { model: 'claude-sonnet-4-6', tools, messages: [{ role: 'user', content: pageUrl }] })

    const requests = model.requests()
    expect(requests.map((request) => request.hasAuthorization)).toEqual([true, true, false, true])
    expect(requests[3]).toEqual({
      path: '/v1/messages',
      model: 'claude-sonnet-4-6',
      offeredTools: ['mcp__crew__web_fetch', 'mcp__crew__artifact_write'],
      hasAuthorization: true,
      at: expect.any(Number),
    })
    expect(JSON.stringify(requests)).not.toMatch(/secret-value/)
  })
})
