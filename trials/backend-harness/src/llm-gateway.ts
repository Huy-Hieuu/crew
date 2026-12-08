import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { PassThrough, type Duplex } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { createBrotliDecompress, createUnzip } from 'node:zlib'
import type { Markers } from './markers.ts'
import { timestamp } from './timing.ts'

export interface Usage {
  requests: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}
export interface RecordedRequest {
  runId: string
  startedAt: number
  path: string
  model: string | null
  offeredTools: string[]
}
const emptyUsage = (): Usage => ({
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
})
const maxBody = 16 * 1024 * 1024

export async function listen(server: http.Server) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '0.0.0.0', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No listener address')
  return address.port
}

export async function closeServer(server: http.Server) {
  const done = new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  server.closeAllConnections()
  await done
}

function headersForForwarding(headers: http.IncomingHttpHeaders) {
  const copy = { ...headers }
  for (const name of [
    'connection',
    'proxy-connection',
    'keep-alive',
    'transfer-encoding',
    'upgrade',
    'te',
    'trailer',
    'proxy-authorization',
  ])
    delete copy[name]
  return copy
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
}

function usageObserver(contentType: string, total: Usage) {
  const perRequest = emptyUsage()
  const decoder = new StringDecoder('utf8')
  let pending = ''
  function consume(text: string) {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return
    }
    const root = object(parsed)
    const usage = object(root.usage ?? object(root.message).usage ?? object(root.response).usage)
    const details = object(usage.input_tokens_details ?? usage.prompt_tokens_details)
    const values = {
      inputTokens: usage.input_tokens ?? usage.prompt_tokens,
      outputTokens: usage.output_tokens ?? usage.completion_tokens,
      cacheReadTokens: usage.cache_read_input_tokens ?? details.cached_tokens,
      cacheWriteTokens: usage.cache_creation_input_tokens,
    }
    // Anthropic sends input at message_start and cumulative output at message_delta.
    // OpenAI may repeat final usage in a completed response: never double count it.
    for (const key of Object.keys(values) as (keyof typeof values)[]) {
      const value = values[key]
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        total[key] += Math.max(0, value - perRequest[key])
        perRequest[key] = Math.max(perRequest[key], value)
      }
    }
  }
  function feed(text: string, final = false) {
    pending += text
    if (contentType.includes('text/event-stream')) {
      pending = pending.replace(/\r\n/g, '\n')
      let end: number
      while ((end = pending.indexOf('\n\n')) >= 0) {
        const event = pending.slice(0, end)
        pending = pending.slice(end + 2)
        consume(
          event
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
            .join('\n'),
        )
      }
      if (final && pending) consume(pending.replace(/^data:\s*/, ''))
    } else if (final) consume(pending)
    if (pending.length > maxBody) throw new Error('Usage observation limit exceeded')
  }
  return {
    write: (chunk: Buffer) => feed(decoder.write(chunk)),
    end: () => feed(decoder.end(), true),
  }
}

export async function startLlmGateway(upstreams: Record<string, string>, markers: Markers) {
  const bases = new Map(
    Object.entries(upstreams).map(([name, base]) => {
      const url = new URL(base)
      if (
        !/^[a-zA-Z0-9_-]+$/.test(name) ||
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        throw new Error('Invalid upstream configuration')
      return [name, url] as const
    }),
  )
  const usage = new Map<string, Usage>()
  const requests: RecordedRequest[] = []
  const headerLog: { runId: string; names: string[] }[] = []
  const tunnels = new Set<Duplex>()
  const server = http.createServer((req, res) => {
    const parts = (req.url ?? '/').split('?')[0]!.split('/').filter(Boolean)
    let runId = typeof req.headers['x-crew-run-id'] === 'string' ? req.headers['x-crew-run-id'] : 'unattributed'
    let prefix = ''
    if (parts[0] === 'runs' && parts[1]) {
      runId = parts[1]
      prefix = `/runs/${parts[1]}`
      parts.splice(0, 2)
    }
    const name = parts[0]
    const base = bases.get(name ?? '')
    if (!base) {
      res.writeHead(404).end()
      return
    }
    const path = (req.url ?? '/').slice(`${prefix}/${name}`.length) || '/'
    // Only safe metadata persists: no body, query string or header values.
    const record: RecordedRequest = {
      runId,
      startedAt: timestamp(),
      path: path.split('?')[0]!,
      model: null,
      offeredTools: [],
    }
    requests.push(record)
    headerLog.push({ runId, names: Object.keys(req.headers) })
    let total = usage.get(runId)
    if (!total) {
      total = emptyUsage()
      usage.set(runId, total)
    }
    total.requests++
    const scan = markers.scanner(runId, record.startedAt)
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      scan(chunk.toString('utf8'))
      size += chunk.length
      if (size > maxBody) {
        outbound.destroy()
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        // Scan decoded JSON as well, so Unicode escapes cannot hide a marker.
        scan(JSON.stringify(body))
        const json = object(body)
        record.model = typeof json.model === 'string' ? json.model : null
        if (Array.isArray(json.tools))
          record.offeredTools = json.tools.flatMap((tool: unknown) => {
            const entry = object(tool)
            const name = entry.name ?? object(entry.function).name
            return typeof name === 'string' ? [name] : []
          })
      } catch {
        /* Non-JSON bodies still receive the streaming marker scan. */
      }
      chunks.length = 0
    })
    // Fix the origin from configuration and preserve the raw suffix, including queries.
    const forwardedPath = `${base.pathname.replace(/\/$/, '')}/${path.replace(/^\//, '')}`
    const headers = headersForForwarding(req.headers)
    headers.host = base.host
    const outbound = (base.protocol === 'https:' ? https : http).request(
      base,
      { method: req.method, headers, path: forwardedPath },
      (upstream) => {
        res.writeHead(upstream.statusCode ?? 502, headersForForwarding(upstream.headers))
        res.flushHeaders()
        const encoding = upstream.headers['content-encoding']
        const observed =
          encoding === 'br'
            ? createBrotliDecompress()
            : encoding === 'gzip' || encoding === 'deflate'
              ? createUnzip()
              : new PassThrough()
        const observer = usageObserver(upstream.headers['content-type'] ?? '', total!)
        observed.on('data', (chunk: Buffer) => {
          try {
            observer.write(chunk)
          } catch {
            upstream.destroy()
            res.destroy()
          }
        })
        observed.on('end', () => {
          try {
            observer.end()
            res.end()
          } catch {
            res.destroy()
          }
        })
        observed.on('error', () => {
          upstream.destroy()
          res.destroy()
        })
        upstream.on('error', () => {
          observed.destroy()
          res.destroy()
        })
        // Two pipes preserve backpressure and original wire bytes, including compression.
        upstream.pipe(res, { end: false })
        upstream.pipe(observed)
      },
    )
    outbound.on('error', () => {
      if (!res.headersSent) res.writeHead(502).end()
      else res.destroy()
    })
    req.on('aborted', () => outbound.destroy())
    req.on('error', () => outbound.destroy())
    res.on('close', () => {
      if (!res.writableFinished) outbound.destroy()
    })
    req.pipe(outbound)
  })
  const allowedHosts = new Set(
    [...bases.values()]
      .filter((base) => base.protocol === 'https:' && (!base.port || base.port === '443'))
      .map((base) => base.hostname),
  )
  server.on('connect', (req, socket, head) => {
    const match = /^([a-zA-Z0-9.-]+):443$/.exec(req.url ?? '')
    if (!match || !allowedHosts.has(match[1]!)) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
      return
    }
    const upstream = net.connect(443, match[1]!)
    tunnels.add(socket)
    tunnels.add(upstream)
    socket.on('close', () => {
      tunnels.delete(socket)
      upstream.destroy()
    })
    upstream.on('close', () => {
      tunnels.delete(upstream)
      socket.destroy()
    })
    socket.on('error', () => upstream.destroy())
    upstream.on('error', () => socket.destroy())
    upstream.once('connect', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      socket.pipe(upstream).pipe(socket)
    })
  })
  const port = await listen(server)
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    usage: (runId: string): Usage => ({ ...(usage.get(runId) ?? emptyUsage()) }),
    requests: (runId: string) =>
      requests
        .filter((request) => request.runId === runId)
        .map((request) => ({ ...request, offeredTools: [...request.offeredTools] })),
    headerLog: () => headerLog.map((entry) => ({ ...entry, names: [...entry.names] })),
    async stop() {
      for (const socket of tunnels) socket.destroy()
      await closeServer(server)
    },
  }
}
