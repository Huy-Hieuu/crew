// web.fetch: GET an http or https URL and return its text, cut at maxBytes (risk class "read").
// Every hop, the first URL and each redirect, is checked: addresses that resolve to loopback, private,
// link-local, metadata or other non-public ranges are refused unless the host is in allowPrivateHosts.
import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import { StringDecoder } from 'node:string_decoder'
import { z } from 'zod'
import { ToolError, type ToolOutput } from './tool.ts'

export const WEB_FETCH = Object.freeze({ id: 'web.fetch', mcpName: 'web_fetch' })

export interface WebFetchOptions {
  timeoutMs: number
  maxBytes: number
  /** Host names or IP literals exempt from the private address check; for tests only. */
  allowPrivateHosts: string[]
}

export const webFetchInput = z.object({
  url: z.string().min(1).max(8192).describe('The http or https URL to fetch'),
})

/** Redirect hops followed after the first request. */
export const MAX_REDIRECTS = 5

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

function parseIPv4(address: string): number[] {
  return address.split('.').map(Number)
}

function blockedIPv4([a = 0, b = 0, c = 0]: number[]): string | null {
  if (a === 0) return 'an unspecified address'
  if (a === 127) return 'a loopback address'
  if (a === 10 || (a === 172 && (b & 0xf0) === 16) || (a === 192 && b === 168)) return 'a private address'
  if (a === 169 && b === 254) return 'a link-local or metadata address'
  if (a === 100 && (b & 0xc0) === 64) return 'a shared (CGNAT) address'
  if (a === 192 && b === 0 && c === 0) return 'a protocol assignment address'
  if (a === 198 && (b & 0xfe) === 18) return 'a benchmarking address'
  if (a >= 224) return 'a multicast or reserved address'
  return null
}

// Expands an IPv6 literal, which `isIP` has already accepted, to its eight 16-bit groups.
function parseIPv6(address: string): number[] {
  let text = address.split('%')[0] ?? ''
  const dotted = text.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (dotted) {
    const [a = 0, b = 0, c = 0, d = 0] = dotted.slice(1).map(Number)
    text = text.slice(0, dotted.index) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const groups = (part: string) => (part === '' ? [] : part.split(':').map((group) => parseInt(group, 16)))
  const [head = '', tail] = text.split('::')
  const headGroups = groups(head)
  const tailGroups = tail === undefined ? [] : groups(tail)
  return [...headGroups, ...new Array<number>(8 - headGroups.length - tailGroups.length).fill(0), ...tailGroups]
}

function blockedIPv6(h: number[]): string | null {
  const [h0 = 0, h1 = 0, h2 = 0, h3 = 0, h4 = 0, h5 = 0, h6 = 0, h7 = 0] = h
  const embeddedV4 = (high: number, low: number) => blockedIPv4([high >> 8, high & 0xff, low >> 8, low & 0xff])
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0) {
    if (h5 === 0 && h6 === 0 && h7 === 0) return 'an unspecified address'
    if (h5 === 0 && h6 === 0 && h7 === 1) return 'a loopback address'
    if (h5 === 0xffff || h5 === 0)
      return embeddedV4(h6, h7) ?? (h5 === 0 ? 'a deprecated IPv4-compatible address' : null)
  }
  if (h0 === 0x64 && h1 === 0xff9b) return h2 === 0 ? embeddedV4(h6, h7) : 'a local NAT64 address'
  if (h0 === 0x2002) return embeddedV4(h1, h2)
  if (h0 === 0x100 && h1 === 0 && h2 === 0 && h3 === 0) return 'a discard address'
  if (h0 === 0x2001 && h1 === 0xdb8) return 'a documentation address'
  if ((h0 & 0xfe00) === 0xfc00) return 'a unique local (private) address'
  if ((h0 & 0xffc0) === 0xfe80) return 'a link-local address'
  if ((h0 & 0xffc0) === 0xfec0) return 'a site-local address'
  if ((h0 & 0xff00) === 0xff00) return 'a multicast address'
  return null
}

/** Says why an IP address is not public, or null when web.fetch may connect to it. */
export function blockedAddressReason(address: string): string | null {
  const family = isIP(address.split('%')[0] ?? '')
  if (family === 4) return blockedIPv4(parseIPv4(address))
  if (family === 6) return blockedIPv6(parseIPv6(address))
  return 'not an IP address'
}

// Resolves a host name and refuses it when any of its addresses is not public; the connection then
// uses exactly the checked addresses, so a second resolution cannot swap in a private one.
const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 0)
    const blocked = addresses.map((entry) => blockedAddressReason(entry.address)).find((reason) => reason !== null)
    if (blocked || addresses.length === 0) {
      return callback(new ToolError('refused', `${hostname} resolves to ${blocked ?? 'no address'}`), '', 0)
    }
    if (options.all) return callback(null, addresses)
    const [first] = addresses
    callback(null, first?.address ?? '', first?.family ?? 4)
  })
}

/** Checks one hop's URL and says whether its host name still needs the guarded DNS lookup. */
function checkTarget(url: URL, allowPrivateHosts: ReadonlySet<string>): { guarded: boolean } {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ToolError('refused', `Only http and https URLs can be fetched, not ${url.protocol}`)
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (allowPrivateHosts.has(host)) return { guarded: false }
  if (isIP(host) !== 0) {
    const reason = blockedAddressReason(host)
    if (reason) throw new ToolError('refused', `${url.host} is ${reason}`)
    return { guarded: false }
  }
  return { guarded: true }
}

type Hop = { kind: 'redirect'; location: string } | { kind: 'body'; status: number; body: string; truncated: boolean }

function requestOnce(url: URL, guarded: boolean, signal: AbortSignal, maxBytes: number): Promise<Hop> {
  const { promise, resolve, reject } = Promise.withResolvers<Hop>()
  const request = (url.protocol === 'https:' ? https : http).request(
    url,
    {
      method: 'GET',
      agent: false,
      signal,
      lookup: guarded ? guardedLookup : undefined,
      headers: { 'user-agent': 'crew-tool-gateway', accept: '*/*', 'accept-encoding': 'identity' },
    },
    (response) => {
      const status = response.statusCode ?? 0
      const location = response.headers.location
      if (REDIRECT_STATUSES.has(status) && location) {
        response.resume()
        resolve({ kind: 'redirect', location })
        return
      }
      const decoder = new StringDecoder('utf8')
      let body = ''
      let size = 0
      const finish = (truncated: boolean) => resolve({ kind: 'body', status, body, truncated })
      response.on('data', (chunk: Buffer) => {
        const room = maxBytes - size
        if (chunk.length <= room) {
          size += chunk.length
          body += decoder.write(chunk)
          return
        }
        // Cut at maxBytes; an incomplete UTF-8 sequence at the cut is dropped by the decoder.
        body += decoder.write(chunk.subarray(0, room))
        size = maxBytes
        finish(true)
        response.destroy()
      })
      response.on('end', () => {
        body += decoder.end()
        finish(false)
      })
      response.on('error', reject)
      response.on('close', () => {
        if (!response.complete) reject(signal.reason ?? new Error('connection closed'))
      })
    },
  )
  request.on('error', reject)
  request.end()
  return promise
}

function toToolError(error: unknown, timeout: AbortSignal, cancel: AbortSignal | undefined): ToolError {
  if (error instanceof ToolError) return error
  if (cancel?.aborted) return new ToolError('cancelled', 'The call was cancelled')
  if (timeout.aborted) return new ToolError('timeout', 'The fetch did not finish in time')
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return new ToolError('fetch_failed', `The fetch failed${typeof code === 'string' ? `: ${code}` : ''}`)
}

/** Fetches `rawUrl`, following redirects by hand so every hop passes the address check. */
export async function webFetch(rawUrl: string, opts: WebFetchOptions, cancel?: AbortSignal): Promise<ToolOutput> {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new ToolError('invalid_arguments', 'The url is not a valid absolute URL')
  }
  const allowPrivateHosts = new Set(opts.allowPrivateHosts.map((host) => host.replace(/^\[|\]$/g, '').toLowerCase()))
  const timeout = AbortSignal.timeout(opts.timeoutMs)
  const signal = cancel ? AbortSignal.any([timeout, cancel]) : timeout
  try {
    for (let hop = 0; ; hop++) {
      const { guarded } = checkTarget(url, allowPrivateHosts)
      const result = await requestOnce(url, guarded, signal, opts.maxBytes)
      if (result.kind === 'body') {
        if (result.status < 200 || result.status > 299) {
          throw new ToolError('http_status', `${url.href} answered HTTP ${result.status}`)
        }
        const cut = result.truncated ? `, cut at ${opts.maxBytes} bytes` : ''
        return {
          source: url.href,
          what: `web page, HTTP ${result.status}${cut}`,
          content: result.body,
          structured: { url: url.href, status: result.status, truncated: result.truncated },
        }
      }
      if (hop >= MAX_REDIRECTS) throw new ToolError('too_many_redirects', `More than ${MAX_REDIRECTS} redirects`)
      try {
        url = new URL(result.location, url)
      } catch {
        throw new ToolError('fetch_failed', 'The redirect location is not a valid URL')
      }
    }
  } catch (error) {
    throw toToolError(error, timeout, cancel)
  }
}
