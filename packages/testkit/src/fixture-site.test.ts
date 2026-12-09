import { afterAll, beforeAll, expect, test } from 'vitest'
import { startFixtureSite, vendorAQuote, type FixtureSite } from './fixture-site.ts'

let site: FixtureSite

beforeAll(async () => {
  site = await startFixtureSite()
})

afterAll(async () => {
  await site.close()
})

test('each page returns its known text', async () => {
  expect(Object.keys(site.pages).sort()).toEqual(['/', '/vendor-a', '/vendor-b'])
  for (const [path, text] of Object.entries(site.pages)) {
    const response = await fetch(`${site.url}${path}`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(await response.text()).toBe(text)
  }
  expect(site.pages['/vendor-a']).toContain(vendorAQuote)
})

test('an unknown page is not found', async () => {
  const response = await fetch(`${site.url}/vendor-z`)
  expect(response.status).toBe(404)
})
