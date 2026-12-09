import { describe, expect, it } from 'vitest'
import { openCrewStore } from './index.ts'
import { event, tempHome } from './test-fixtures.ts'

const newHome = tempHome()

describe('events', () => {
  it('numbers appends without gaps, ignores repeated keys, and pages with after()', () => {
    const store = openCrewStore({ home: newHome(), crewId: 'crew_a' })
    const seqs: number[] = []
    for (let i = 1; i <= 5; i++) {
      store.transact((tx) => {
        seqs.push(tx.events.append(event('crew_a', `k${i}a`)).seq)
        seqs.push(tx.events.append(event('crew_a', `k${i}b`)).seq)
      })
    }
    expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])

    // A rolled-back append must not leave a gap either.
    expect(() =>
      store.transact((tx) => {
        tx.events.append(event('crew_a', 'lost'))
        throw new Error('rollback')
      }),
    ).toThrow('rollback')

    const repeat = store.transact((tx) => tx.events.append({ ...event('crew_a', 'k3a'), type: 'other' }))
    expect(repeat).toEqual({ seq: 5, duplicate: true })
    expect(store.transact((tx) => tx.events.append(event('crew_a', 'k6')))).toEqual({ seq: 11, duplicate: false })

    store.read((r) => {
      expect(r.events.lastSeq()).toBe(11)
      expect(r.events.after(0, 100).map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
      expect(r.events.after(5, 100)[0]).toEqual({ seq: 6, ...event('crew_a', 'k3b') })
      expect(r.events.after(0, 100).find((e) => e.idempotency_key === 'k3a')?.type).toBe('task.created')
      const pages: number[][] = []
      let cursor = 0
      for (;;) {
        const page = r.events.after(cursor, 4)
        if (page.length === 0) break
        pages.push(page.map((e) => e.seq))
        cursor = page[page.length - 1]!.seq
      }
      expect(pages).toEqual([
        [1, 2, 3, 4],
        [5, 6, 7, 8],
        [9, 10, 11],
      ])
      expect(r.events.after(11, 4)).toEqual([])
    })
    store.close()
  })
})
