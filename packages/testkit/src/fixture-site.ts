import http from 'node:http'
import { closeServer, listen } from './http.ts'

/** The line of the `/vendor-a` page that the `research-one-page` script quotes in its artifact. */
export const vendorAQuote = 'Vendor A costs 12 euros per seat per month and includes single sign-on.'

function page(title: string, lines: string[]): string {
  const body = lines.map((line) => `<p>${line}</p>`).join('\n')
  return `<!doctype html>\n<html>\n<head><title>${title}</title></head>\n<body>\n<h1>${title}</h1>\n${body}\n</body>\n</html>\n`
}

/** The static pages of the fixture web site, by path, with their exact response bodies. */
export const fixturePages: Readonly<Record<string, string>> = Object.freeze({
  '/': page('Fixture vendors', [
    '<a href="/vendor-a">Vendor A</a>',
    '<a href="/vendor-b">Vendor B</a>',
    'This site exists only for Crew tests.',
  ]),
  '/vendor-a': page('Vendor A', [
    'Vendor A builds a team chat product for small companies.',
    vendorAQuote,
    'Vendor A offers support by email on working days.',
  ]),
  '/vendor-b': page('Vendor B', [
    'Vendor B builds a team chat product for large companies.',
    'Vendor B costs 20 euros per seat per month and includes audit logs.',
    'Vendor B offers support by phone at any hour.',
  ]),
})

export interface FixtureSite {
  url: string
  pages: Record<string, string>
  close(): Promise<void>
}

/** Starts the fixture web site on a free loopback port, for `web.fetch` in tests. */
export async function startFixtureSite(): Promise<FixtureSite> {
  const server = http.createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://fixture.invalid').pathname
    const body = Object.hasOwn(fixturePages, path) ? fixturePages[path] : undefined
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }).end()
      return
    }
    if (body === undefined) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found\n')
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(body) })
    res.end(req.method === 'HEAD' ? undefined : body)
  })
  const port = await listen(server, 0)
  return {
    url: `http://127.0.0.1:${port}`,
    pages: { ...fixturePages },
    close: () => closeServer(server),
  }
}
