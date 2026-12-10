// Claude Code 2.1.337 stream-json lines to the normalized RunEvent stream, following the mapping table in
// docs/contracts/README.md ("Normalized stream mappings") and docs/trials/backend-claude-code.md.
import { randomUUID } from 'node:crypto'
import type { ModelUsage, RunEvent, SessionRef } from '@crew/contracts'
import { classifyExit, classifyResult, type ErrorSignals, type ProcessExit } from './errors.ts'

/** Tools registered as having no outward effect; any other tool name counts as outward, the safe side. */
const INWARD_TOOLS: Readonly<Record<string, true>> = { mcp__crew__web_fetch: true, mcp__crew__artifact_write: true }

export interface ParserContext {
  /** The session id the backend chose, used when the CLI's init event carries none. */
  sessionId: string
  /** Builds the private session reference from the CLI's session id. */
  sessionRef(sessionId: string): SessionRef
  /** A turn id for a result that carries no `uuid`; default a random UUID. Given the `turn_` prefix when it lacks one. */
  newTurnId?: () => string
}

export interface Parser {
  /** Maps one stdout line; events may be held back until `end` when an earlier line was unparseable. */
  line(text: string): RunEvent[]
  /** Maps the end of the process; the stream then holds exactly one `completed` or `failed`. */
  end(exit: ProcessExit): RunEvent[]
}

type Json = Record<string, unknown>
type Held = RunEvent | { unparseable: string }

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

// Contract ids are `<prefix>_<chars>` (docs/contracts/README.md). The CLI's tool_use ids (`toolu_01...`) already
// have that shape; its result `uuid` does not. An id that lacks the shape gets the prefix, the rest made safe.
const CONTRACT_ID = /^[a-z][a-z0-9]*_[A-Za-z0-9_-]+$/

function contractId(prefix: string, raw: string): string {
  return CONTRACT_ID.test(raw) ? raw : `${prefix}_${raw.replace(/[^A-Za-z0-9_-]/g, '-')}`
}

/** One `usage` event from `result.modelUsage`, never adding the enclosing aggregate `usage`, which counts the same work. */
export function usageEvent(modelUsage: Json, turnId: string): Extract<RunEvent, { type: 'usage' }> {
  const models: ModelUsage[] = Object.entries(modelUsage).map(([model, raw]) => {
    const entry = isObject(raw) ? raw : {}
    const cacheWrite = entry.cacheCreationInputTokens
    return {
      model: model === '' ? 'unknown' : model,
      input_tokens: count(entry.inputTokens),
      output_tokens: count(entry.outputTokens),
      cache_read_tokens: count(entry.cacheReadInputTokens),
      // An absent cache-write count is unknown, never a measured zero.
      cache_write_tokens: typeof cacheWrite === 'number' && Number.isFinite(cacheWrite) ? count(cacheWrite) : null,
    }
  })
  const tokens = models.reduce(
    (sum, m) => sum + m.input_tokens + m.output_tokens + m.cache_read_tokens + (m.cache_write_tokens ?? 0),
    0,
  )
  return { type: 'usage', turn_id: turnId, tokens, models, cost: null }
}

export function createParser(ctx: ParserContext): Parser {
  const signals: ErrorSignals = { assistantError: null, planLimit: null }
  const newTurnId = ctx.newTurnId ?? randomUUID
  let started = false
  let terminal = false
  // From the first unparseable line on, events wait for the exit code, which decides what that line meant.
  let held: Held[] | null = null

  function map(value: Json): RunEvent[] {
    switch (value.type) {
      case 'system': {
        if (value.subtype !== 'init' || started) return []
        started = true
        const id = typeof value.session_id === 'string' && value.session_id !== '' ? value.session_id : ctx.sessionId
        return [{ type: 'started', session_ref: ctx.sessionRef(id) }]
      }
      case 'rate_limit_event': {
        const info = isObject(value.rate_limit_info) ? value.rate_limit_info : {}
        if (info.status === 'rejected') {
          signals.planLimit = { resetsAt: typeof info.resetsAt === 'number' ? info.resetsAt : null }
        }
        return []
      }
      case 'assistant': {
        // A synthetic assistant message carrying `error` holds a vendor diagnostic, never work output.
        if (typeof value.error === 'string') {
          signals.assistantError = value.error
          return []
        }
        const events: RunEvent[] = []
        for (const part of content(value)) {
          if (part.type === 'text' && typeof part.text === 'string' && part.text.trim() !== '') {
            events.push({ type: 'output', text: part.text })
          } else if (part.type === 'tool_use' && typeof part.name === 'string') {
            const callId = contractId('call', typeof part.id === 'string' && part.id !== '' ? part.id : randomUUID())
            events.push({
              type: 'tool_call',
              call_id: callId,
              tool: part.name,
              outward: INWARD_TOOLS[part.name] !== true,
            })
          }
        }
        return events
      }
      case 'user': {
        const events: RunEvent[] = []
        for (const part of content(value)) {
          if (part.type === 'tool_result' && typeof part.tool_use_id === 'string') {
            events.push({
              type: 'tool_result',
              call_id: contractId('call', part.tool_use_id),
              ok: part.is_error !== true,
            })
          }
        }
        return events
      }
      case 'result': {
        terminal = true
        const turnId = contractId(
          'turn',
          typeof value.uuid === 'string' && value.uuid !== '' ? value.uuid : newTurnId(),
        )
        const events: RunEvent[] = []
        if (isObject(value.modelUsage) && Object.keys(value.modelUsage).length > 0) {
          events.push(usageEvent(value.modelUsage, turnId))
        }
        const failed = value.is_error === true || value.subtype !== 'success'
        if (failed) {
          events.push({ type: 'failed', ...classifyResult(value, signals) })
        } else {
          const summary = typeof value.result === 'string' ? value.result : ''
          events.push({ type: 'turn_ended', turn_id: turnId })
          events.push({ type: 'completed', result: { summary, artifact_ids: [] } })
        }
        return events
      }
      default:
        return []
    }
  }

  return {
    line(text) {
      if (terminal || text.trim() === '') return []
      let value: unknown
      try {
        value = JSON.parse(text)
      } catch {
        value = undefined
      }
      if (!isObject(value)) {
        held ??= []
        held.push({ unparseable: text })
        return []
      }
      const events = map(value)
      if (held === null) return events
      held.push(...events)
      return []
    },
    end(exit) {
      const events: RunEvent[] = []
      const clean = exit.code === 0 && exit.signal === null
      let ended = terminal
      if (held !== null) {
        for (const item of held) {
          if ('unparseable' in item) {
            if (clean) events.push({ type: 'output', text: item.unparseable })
          } else if (item.type === 'completed' && !clean) {
            // A success result cannot stand when the process failed after unparseable output.
            events.push({ type: 'failed', error_class: 'provider_error', retry_at: null })
          } else {
            events.push(item)
          }
        }
        held = null
        if (!ended && !clean && !exit.stoppedBy && exit.signal === null) {
          events.push({ type: 'failed', error_class: 'provider_error', retry_at: null })
          ended = true
        }
      }
      if (!ended) events.push({ type: 'failed', ...classifyExit(exit, signals) })
      terminal = true
      return events
    },
  }
}

function content(value: Json): Json[] {
  const message = isObject(value.message) ? value.message : {}
  return Array.isArray(message.content) ? message.content.filter(isObject) : []
}
