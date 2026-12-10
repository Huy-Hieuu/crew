import { describe, expect, it } from 'vitest'
import { validateEvent } from '@crew/contracts'
import type { Event, EventPage } from '@crew/contracts'
import { openStream, testServers, until } from './test-support.ts'

const start = testServers()

describe('the event routes', () => {
  it('pages events with after and limit', async () => {
    const t = await start()
    for (const key of ['a', 'b', 'c']) expect((await t.createTask(undefined, key)).status).toBe(201)
    await t.server.runner.idle()
    const all = t.server.tasks.eventsAfter(0, 1000)
    expect(all.length).toBeGreaterThan(4)

    const seen: Event[] = []
    let after = 0
    for (;;) {
      const page = (await (await t.api(`/crews/crew_local/events?after=${after}&limit=2`)).json()) as EventPage
      if (page.events.length === 0) {
        expect(page.next_after).toBe(after)
        break
      }
      expect(page.events.length).toBeLessThanOrEqual(2)
      expect(page.next_after).toBe(page.events.at(-1)!.seq)
      seen.push(...page.events)
      after = page.next_after
    }
    expect(seen).toEqual(all)
    for (const e of seen) expect(validateEvent(e)).toMatchObject({ ok: true })

    const bad = await t.api('/crews/crew_local/events?after=-1')
    expect(bad.status).toBe(400)
  })

  it('streams events as they commit, and resumes once and in order after Last-Event-ID', async () => {
    const t = await start()
    const url = `${t.server.urls.api}/crews/crew_local/events`
    await t.createTask(undefined, 'before')
    await t.server.runner.idle()

    const first = openStream(url)
    const res = await first.response
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/)
    await until(() => first.ids().length === t.server.store.read((r) => r.events.lastSeq()))
    await t.createTask(undefined, 'during')
    await t.server.runner.idle()
    const lastSeq = t.server.store.read((r) => r.events.lastSeq())
    await until(() => first.ids().at(-1) === lastSeq)
    await first.close()
    const firstIds = first.ids()
    expect(firstIds).toEqual(Array.from({ length: lastSeq }, (_, i) => i + 1))
    for (const m of first.messages.filter((x) => x.id !== null)) {
      expect((JSON.parse(m.data!) as Event).seq).toBe(m.id)
    }

    // Committed while no client is connected.
    await t.createTask(undefined, 'between')
    await t.server.runner.idle()

    // Last-Event-ID takes precedence over after.
    const resumeFrom = firstIds.at(-1)!
    const second = openStream(`${url}?after=0`, { 'last-event-id': String(resumeFrom) })
    await second.response
    await t.createTask(undefined, 'after')
    await t.server.runner.idle()
    const finalSeq = t.server.store.read((r) => r.events.lastSeq())
    await until(() => second.ids().at(-1) === finalSeq)
    await second.close()
    expect([...firstIds, ...second.ids()]).toEqual(Array.from({ length: finalSeq }, (_, i) => i + 1))
  })

  it('sends a keep-alive comment on the stream', async () => {
    const t = await start({ keepAliveMs: 50 })
    const stream = openStream(`${t.server.urls.api}/crews/crew_local/events`)
    await until(() => stream.messages.some((m) => m.comment === 'keep-alive'))
    await stream.close()
  })

  it('refuses a Last-Event-ID that is not a seq number', async () => {
    const t = await start()
    const res = await t.api('/crews/crew_local/events', {
      headers: { accept: 'text/event-stream', 'last-event-id': 'x' },
    })
    expect(res.status).toBe(400)
  })
})
