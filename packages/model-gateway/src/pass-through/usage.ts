// Token usage observed by the Model Gateway on the pass-through lane.
// Anthropic Messages answers carry usage in a JSON body, or, when streamed, in the
// `message_start` event (input and cache counts) and the `message_delta` events (cumulative counts).
import { StringDecoder } from 'node:string_decoder'

export interface TokenUsage {
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
}

export interface UsageObserver {
  /** Feeds a copy of a decoded response body chunk. Never throws. */
  write(chunk: Buffer): void
  /** Ends the body and returns the usage found. */
  end(): TokenUsage
  /** The usage found so far, for a response that did not end. */
  current(): TokenUsage
}

/** A JSON body larger than this is not kept for observation; the call then records zero tokens. */
const maxObservedJsonBytes = 16 * 1024 * 1024
/** One server-sent event larger than this is skipped instead of buffered. */
const maxPendingEventBytes = 4 * 1024 * 1024

export function zeroUsage(): TokenUsage {
  return { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/** Overwrites each count the vendor's usage object reports; later events carry cumulative counts. */
function apply(target: TokenUsage, usage: unknown): void {
  const fields = record(usage)
  if (!fields) return
  const input = count(fields.input_tokens)
  const output = count(fields.output_tokens)
  const cacheRead = count(fields.cache_read_input_tokens)
  const cacheWrite = count(fields.cache_creation_input_tokens)
  if (input !== null) target.input_tokens = input
  if (output !== null) target.output_tokens = output
  if (cacheRead !== null) target.cache_read_tokens = cacheRead
  if (cacheWrite !== null) target.cache_write_tokens = cacheWrite
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Usage of a non-streamed Messages answer; zero for an error body or anything else without usage. */
export function usageFromJson(body: unknown): TokenUsage {
  const usage = zeroUsage()
  apply(usage, record(body)?.usage)
  return usage
}

/** Applies one server-sent event of a Messages stream. */
function applyEvent(target: TokenUsage, event: string): void {
  let name = ''
  const data: string[] = []
  for (const line of event.split('\n')) {
    if (line.startsWith('event:')) name = line.slice(6).trim()
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
  }
  if (data.length === 0) return
  if (name !== '' && name !== 'message_start' && name !== 'message_delta') return
  const payload = record(parse(data.join('\n')))
  if (!payload) return
  if (payload.type === 'message_start') apply(target, record(payload.message)?.usage)
  else if (payload.type === 'message_delta') apply(target, payload.usage)
}

/** Usage of a whole server-sent event stream, for tests and recorded samples. */
export function usageFromEventStream(text: string): TokenUsage {
  const observer = createUsageObserver('text/event-stream')
  observer.write(Buffer.from(text, 'utf8'))
  return observer.end()
}

/** Observes a copy of a decoded response body, choosing the format from the response content type. */
export function createUsageObserver(contentType: string): UsageObserver {
  const usage = zeroUsage()
  const decoder = new StringDecoder('utf8')
  const stream = contentType.toLowerCase().includes('text/event-stream')

  if (stream) {
    let pending = ''
    let skipping = false
    const drain = (final: boolean) => {
      pending = pending.replace(/\r\n/g, '\n')
      let end: number
      while ((end = pending.indexOf('\n\n')) >= 0) {
        if (!skipping) applyEvent(usage, pending.slice(0, end))
        skipping = false
        pending = pending.slice(end + 2)
      }
      if (final && pending !== '' && !skipping) applyEvent(usage, pending)
      if (pending.length > maxPendingEventBytes) {
        // Drop the oversized event, but keep a trailing newline that may start its terminator.
        skipping = true
        pending = pending.endsWith('\n') ? '\n' : ''
      }
    }
    return {
      write(chunk) {
        pending += decoder.write(chunk)
        drain(false)
      },
      end() {
        pending += decoder.end()
        drain(true)
        pending = ''
        return { ...usage }
      },
      current: () => ({ ...usage }),
    }
  }

  const chunks: Buffer[] = []
  let size = 0
  let overflow = false
  return {
    write(chunk) {
      if (overflow) return
      size += chunk.length
      if (size > maxObservedJsonBytes) {
        overflow = true
        chunks.length = 0
        return
      }
      chunks.push(chunk)
    },
    end() {
      if (!overflow && size > 0) apply(usage, record(parse(Buffer.concat(chunks).toString('utf8')))?.usage)
      chunks.length = 0
      return { ...usage }
    },
    current: () => ({ ...usage }),
  }
}
