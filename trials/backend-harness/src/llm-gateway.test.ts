import { describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import net from 'node:net'
import { gzipSync } from 'node:zlib'
import { gatewayChecks } from './fixtures.ts'
import { createMarkers } from './markers.ts'
import { closeServer, listen, startLlmGateway } from './llm-gateway.ts'

describe('trial LLM Gateway', () => {
  it('streams before upstream completion, counts SSE usage, preserves auth and scans markers', async () => {
    expect((await gatewayChecks()).firstByteMs).toBeGreaterThan(0)
  })
  it('counts compressed OpenAI JSON usage and never follows an arbitrary upstream URL', async () => {
    let path = ''
    const upstream = http.createServer((req, res) => {
      path = req.url ?? ''
      res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' })
      res.end(
        gzipSync(
          JSON.stringify({
            usage: { prompt_tokens: 12, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 8 } },
          }),
        ),
      )
    })
    const port = await listen(upstream)
    const gateway = await startLlmGateway({ fake: `http://127.0.0.1:${port}/base` }, createMarkers())
    try {
      const response = await fetch(`${gateway.url}/fake/v1/responses?fixture=1?kept`, {
        headers: { 'x-crew-run-id': 'json' },
      })
      await response.json()
      expect(path).toBe('/base/v1/responses?fixture=1?kept')
      expect(gateway.requests('json')[0]?.path).toBe('/v1/responses')
      expect(gateway.usage('json')).toEqual({
        requests: 1,
        inputTokens: 12,
        outputTokens: 4,
        cacheReadTokens: 8,
        cacheWriteTokens: 0,
      })
      expect((await fetch(`${gateway.url}/http://example.com`)).status).toBe(404)
    } finally {
      await gateway.stop()
      await closeServer(upstream)
    }
  })
  it('streams request bytes before the caller finishes its body', async () => {
    let received!: () => void
    const firstData = new Promise<void>((resolve) => {
      received = resolve
    })
    const upstream = http.createServer((req, res) => {
      req.once('data', received)
      req.on('end', () => res.end('{}'))
    })
    const port = await listen(upstream)
    const markers = createMarkers()
    const gateway = await startLlmGateway({ fake: `http://127.0.0.1:${port}` }, markers)
    try {
      const done = new Promise<void>((resolve, reject) => {
        const request = http.request(
          `${gateway.url}/fake/v1/messages`,
          { method: 'POST', headers: { 'x-crew-run-id': 'chunks' } },
          (response) => {
            response.resume()
            response.once('end', resolve)
          },
        )
        request.once('error', reject)
        request.setTimeout(2000, () => request.destroy(new Error('Fixture timed out')))
        request.write('{"model":"fixture","text":"' + markers.envMarker.slice(0, 20))
        const escaped = [...markers.fileMarker]
          .map((character) => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'))
          .join('')
        void firstData.then(() => request.end(markers.envMarker.slice(20) + '","escaped":"' + escaped + '"}'))
      })
      await done
      expect(gateway.requests('chunks')[0]?.model).toBe('fixture')
      expect(markers.leaks()[0]?.markers).toEqual(['env', 'file'])
    } finally {
      await gateway.stop()
      await closeServer(upstream)
    }
  })
  it('tunnels CONNECT bytes unchanged without counting or observing their contents', async () => {
    const upstream = net.createServer((socket) => socket.pipe(socket))
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    const address = upstream.address()
    if (!address || typeof address === 'string') throw new Error('No fixture listener')
    const connect = net.connect.bind(net)
    // Route the named vendor to a local TCP fixture; the gateway still accepts only :443.
    const spy = vi.spyOn(net, 'connect').mockImplementation(((...args: unknown[]) => {
      if (args[0] === 443 && args[1] === 'vendor.invalid') return net.createConnection(address.port, '127.0.0.1')
      return Reflect.apply(connect, net, args)
    }) as typeof net.connect)
    const markers = createMarkers()
    const gateway = await startLlmGateway({ vendor: 'https://vendor.invalid' }, markers)
    try {
      const echoed = await new Promise<string>((resolve, reject) => {
        const socket = net.createConnection(gateway.port, '127.0.0.1', () =>
          socket.write('CONNECT vendor.invalid:443 HTTP/1.1\r\nHost: vendor.invalid:443\r\n\r\n' + markers.envMarker),
        )
        let bytes = ''
        socket.setTimeout(2000, () => {
          socket.destroy()
          reject(new Error('Tunnel timed out'))
        })
        socket.on('data', (chunk) => {
          bytes += chunk.toString()
          if (bytes.endsWith(markers.envMarker)) {
            socket.destroy()
            resolve(bytes)
          }
        })
        socket.once('error', reject)
      })
      expect(echoed.startsWith('HTTP/1.1 200 Connection Established')).toBe(true)
      expect(markers.leaks()).toEqual([])
      expect(gateway.usage('unattributed').requests).toBe(0)
      expect(gateway.headerLog()).toEqual([])
    } finally {
      spy.mockRestore()
      await gateway.stop()
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
    }
  })
  it('rejects CONNECT to hosts and ports outside the configured HTTPS allowlist', async () => {
    const gateway = await startLlmGateway({ vendor: 'https://vendor.invalid' }, createMarkers())
    try {
      for (const target of [
        'example.com:443',
        'vendor.invalid:80',
        '127.0.0.1:443',
        'vendor.invalid:443@other.invalid',
      ]) {
        const result = await new Promise<string>((resolve, reject) => {
          const socket = net.connect(gateway.port, '127.0.0.1', () =>
            socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`),
          )
          socket.setTimeout(2000, () => {
            socket.destroy()
            reject(new Error('Proxy response timed out'))
          })
          socket.once('data', (chunk) => {
            socket.destroy()
            resolve(chunk.toString())
          })
          socket.once('error', reject)
        })
        expect(result).toContain('403 Forbidden')
      }
      expect(gateway.usage('unattributed').requests).toBe(0)
    } finally {
      await gateway.stop()
    }
  })
})
