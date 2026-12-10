import { vendorAQuote } from './fixture-site.ts'

export type ScriptName = 'research-one-page' | 'fail-provider-error'

export type ContentBlock =
  { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }

/** What the stand-in model answers to one main-model request. */
export type ScriptReply =
  | {
      kind: 'message'
      /** Stable per step, so the same request always gets the same message id. */
      id: string
      content: ContentBlock[]
      stopReason: 'end_turn' | 'tool_use'
      /** Set when the request cannot be answered as scripted, for example when the expected tool is missing. */
      problem: string | null
    }
  | { kind: 'error'; status: number; errorType: string; message: string }

/** One message of a Messages API request, as far as the scripts read it. */
export interface RequestMessage {
  role: string
  content: string | { type: string; text?: string }[]
}

/** The parts of a Messages API request body that the scripts look at. */
export interface ScriptRequest {
  messages: RequestMessage[]
  offeredTools: string[]
}

export const webFetchSuffix = '__web_fetch'
export const artifactWriteSuffix = '__artifact_write'

export const artifactName = 'comparison.md'
export const artifactMediaType = 'text/markdown'
export const artifactContent = `# Vendor comparison\n\nVendor A, from its page:\n\n> ${vendorAQuote}\n`
export const finalText = `The comparison is saved as ${artifactName}.`

const vendorAUrl = /https?:\/\/[^\s"'<>()[\]]+\/vendor-a(?![\w-])/

/** Counts tool results in the whole conversation, which tells the step regardless of retries and resumes. */
export function countToolResults(messages: RequestMessage[]): number {
  let count = 0
  for (const message of messages)
    if (message.role === 'user' && Array.isArray(message.content))
      for (const block of message.content) if (block.type === 'tool_result') count++
  return count
}

function userTexts(messages: RequestMessage[]): string[] {
  const texts: string[] = []
  for (const message of messages) {
    if (message.role !== 'user') continue
    if (typeof message.content === 'string') texts.push(message.content)
    else for (const block of message.content) if (block.type === 'text' && block.text) texts.push(block.text)
  }
  return texts
}

function problemReply(step: number, problem: string): ScriptReply {
  return {
    kind: 'message',
    id: `msg_stand_in_${step}_error`,
    content: [{ type: 'text', text: `Stand-in model error: ${problem}` }],
    stopReason: 'end_turn',
    problem,
  }
}

function toolReply(step: number, request: ScriptRequest, suffix: string, input: Record<string, unknown>): ScriptReply {
  const name = request.offeredTools.find((tool) => tool.endsWith(suffix))
  if (!name)
    return problemReply(
      step,
      `step ${step + 1} expects a tool named *${suffix}, but the request offers [${request.offeredTools.join(', ')}]`,
    )
  return {
    kind: 'message',
    id: `msg_stand_in_${step}`,
    content: [{ type: 'tool_use', id: `toolu_stand_in_${step}`, name, input }],
    stopReason: 'tool_use',
    problem: null,
  }
}

/**
 * Fetch the fixture site's `/vendor-a` page named in the prompt, write `comparison.md` quoting it, then finish.
 * The step is the number of tool results in the request.
 */
function researchOnePage(request: ScriptRequest): ScriptReply {
  const step = countToolResults(request.messages)
  if (step === 0) {
    const url = userTexts(request.messages)
      .map((text) => vendorAUrl.exec(text)?.[0])
      .find((match) => match !== undefined)
    if (!url) return problemReply(step, 'the prompt names no URL ending in /vendor-a for web_fetch')
    return toolReply(step, request, webFetchSuffix, { url })
  }
  if (step === 1)
    return toolReply(step, request, artifactWriteSuffix, {
      name: artifactName,
      media_type: artifactMediaType,
      content: artifactContent,
    })
  return {
    kind: 'message',
    id: 'msg_stand_in_final',
    content: [{ type: 'text', text: finalText }],
    stopReason: 'end_turn',
    problem: null,
  }
}

function failProviderError(): ScriptReply {
  return {
    kind: 'error',
    status: 529,
    errorType: 'overloaded_error',
    message: 'Overloaded (stand-in model, fail-provider-error script)',
  }
}

export const scripts: Readonly<Record<ScriptName, (request: ScriptRequest) => ScriptReply>> = {
  'research-one-page': researchOnePage,
  'fail-provider-error': failProviderError,
}

/**
 * Put in a task's prompt, it makes the stand-in model play the named script for that conversation, whatever script it
 * was started with. One stand-in model can then serve a passing task and a failing task of the same Crew server.
 */
export function scriptMarker(name: ScriptName): string {
  return `[stand-in-script: ${name}]`
}

/** The script a marker in the conversation's user texts names, or null when there is none. */
export function markedScript(messages: RequestMessage[]): ScriptName | null {
  const texts = userTexts(messages)
  for (const name of Object.keys(scripts) as ScriptName[]) {
    if (texts.some((text) => text.includes(scriptMarker(name)))) return name
  }
  return null
}
