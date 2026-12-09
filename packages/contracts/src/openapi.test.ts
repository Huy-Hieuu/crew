import { readFileSync, readdirSync } from 'node:fs'
import { Validator } from '@seriousme/openapi-schema-validator'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const specUrl = new URL('../openapi/crew-api.yaml', import.meta.url)
const spec = parse(readFileSync(specUrl, 'utf8')) as Record<string, unknown>

type Json = unknown

function pointer(doc: Json, fragment: string): Json {
  if (fragment === '' || fragment === '/') return doc
  return fragment
    .slice(1)
    .split('/')
    .map((part) => decodeURIComponent(part).replaceAll('~1', '/').replaceAll('~0', '~'))
    .reduce<Json>(
      (node, key) => (node !== null && typeof node === 'object' ? (node as Record<string, Json>)[key] : undefined),
      doc,
    )
}

function refs(node: Json, out: string[] = []): string[] {
  if (Array.isArray(node)) for (const item of node) refs(item, out)
  else if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') out.push(value)
      else refs(value, out)
    }
  }
  return out
}

const documents = new Map<string, Json>()
function load(url: URL): Json {
  const key = url.href
  if (!documents.has(key)) {
    const text = readFileSync(url, 'utf8')
    documents.set(key, url.pathname.endsWith('.yaml') ? (parse(text) as Json) : (JSON.parse(text) as Json))
  }
  return documents.get(key)
}

/** Follows every $ref from the OpenAPI file, through the schema files, and returns the ones that do not resolve. */
function unresolvedRefs(): string[] {
  const missing: string[] = []
  const seen = new Set<string>()
  const queue: URL[] = [specUrl]
  while (queue.length > 0) {
    const base = queue.shift() as URL
    if (seen.has(base.href)) continue
    seen.add(base.href)
    for (const ref of refs(load(base))) {
      const target = new URL(ref, base)
      const file = new URL(target.pathname, base)
      let doc: Json
      try {
        doc = load(file)
      } catch {
        missing.push(`${ref} (from ${base.pathname})`)
        continue
      }
      if (pointer(doc, target.hash.slice(1)) === undefined) missing.push(`${ref} (from ${base.pathname})`)
      queue.push(file)
    }
  }
  return missing
}

describe('crew-api.yaml', () => {
  it('parses and is valid OpenAPI 3.1', async () => {
    const validator = new Validator()
    // The validator resolves only refs it was given: register each schema file under the name
    // the OpenAPI file uses (../schemas/<file>) and the name the schema files use for each other (<file>).
    const schemasDir = new URL('../schemas/', import.meta.url)
    for (const file of readdirSync(schemasDir)) {
      for (const uri of [`../schemas/${file}`, file]) {
        await validator.addSpecRef(
          JSON.parse(readFileSync(new URL(file, schemasDir), 'utf8')) as Record<string, unknown>,
          uri,
        )
      }
    }
    const result = await validator.validate(spec)
    expect(result.errors).toBeUndefined()
    expect(result.valid).toBe(true)
    expect(validator.version).toBe('3.1')
  })

  it('resolves every $ref, including those inside the schema files', () => {
    expect(refs(spec).length).toBeGreaterThan(0)
    expect(unresolvedRefs()).toEqual([])
  })

  it('describes exactly the six Phase 1 calls', () => {
    const calls = Object.entries(spec.paths as Record<string, Record<string, unknown>>).flatMap(([path, item]) =>
      Object.keys(item)
        .filter((method) => ['get', 'post', 'put', 'patch', 'delete'].includes(method))
        .map((method) => `${method.toUpperCase()} ${path}`),
    )
    expect(calls.sort()).toEqual(
      [
        'POST /crews/{crew}/tasks',
        'GET /crews/{crew}/tasks',
        'GET /tasks/{task}',
        'GET /crews/{crew}/events',
        'GET /artifacts/{artifact}/content',
        'POST /runs/{run}/events',
      ].sort(),
    )
  })
})
