import { describe, expect, it } from 'vitest'
import type { CrewStore } from './index.ts'
import { openCrewStore } from './index.ts'
import { tempHome } from './test-fixtures.ts'

const newHome = tempHome()

function enqueue(store: CrewStore, runAt: number, n = 1): number[] {
  return store.transact((tx) =>
    Array.from(
      { length: n },
      (_, i) => tx.jobs.enqueue({ kind: 'k', payload: { i }, run_at: runAt, max_attempts: 5 }).id,
    ),
  )
}

describe('jobs', () => {
  it('never gives one job to two owners claiming on two connections', () => {
    const home = newHome()
    const a = openCrewStore({ home, crewId: 'crew_a' })
    const b = openCrewStore({ home, crewId: 'crew_a' })
    const ids = enqueue(a, 0, 50)
    const claimed: Record<string, number[]> = { a: [], b: [] }
    for (let round = 0; round < 30; round++) {
      for (const [name, store] of [
        ['a', a],
        ['b', b],
      ] as const) {
        claimed[name]!.push(...store.transact((tx) => tx.jobs.claimDue(100, name, 60_000, 2)).map((j) => j.id))
      }
    }
    const all = [...claimed.a!, ...claimed.b!]
    expect(new Set(all).size).toBe(all.length)
    expect(all.sort((x, y) => x - y)).toEqual(ids)
    expect(claimed.a!.length).toBeGreaterThan(0)
    expect(claimed.b!.length).toBeGreaterThan(0)
    a.close()
    b.close()
  })

  it('claims due jobs only, re-claims an expired lease, and guards the lease', () => {
    const store = openCrewStore({ home: newHome(), crewId: 'crew_a', now: () => 7 })
    const [due] = enqueue(store, 100)
    enqueue(store, 5000)
    expect(store.read((r) => r.jobs.nextDueAt())).toBe(100)
    expect(store.transact((tx) => tx.jobs.claimDue(99, 'w1', 1000, 10))).toEqual([])

    const [job] = store.transact((tx) => tx.jobs.claimDue(100, 'w1', 1000, 10))
    expect(job).toMatchObject({ id: due, lease_owner: 'w1', lease_until: 1100, attempts: 1, crew_id: 'crew_a' })
    // The leased job is due again when its lease ends, before the other at 5000.
    expect(store.read((r) => r.jobs.nextDueAt())).toBe(1100)
    expect(store.transact((tx) => tx.jobs.claimDue(1099, 'w2', 1000, 10))).toEqual([])

    expect(store.transact((tx) => tx.jobs.extendLease(due!, 'w2', 9999))).toBe(false)
    expect(() => store.transact((tx) => tx.jobs.complete(due!, 'w2'))).toThrow(/leased by w1/)
    expect(() => store.transact((tx) => tx.jobs.reschedule(due!, 'w2', 0, 'x'))).toThrow(/leased by w1/)
    expect(() => store.transact((tx) => tx.jobs.fail(due!, 'w2', 'x'))).toThrow(/leased by w1/)

    // Expired: another owner takes it, and the first owner has lost it.
    const reclaimed = store.transact((tx) => tx.jobs.claimDue(1100, 'w2', 1000, 1))
    expect(reclaimed).toMatchObject([{ id: due, lease_owner: 'w2', lease_until: 2100, attempts: 2 }])
    expect(() => store.transact((tx) => tx.jobs.complete(due!, 'w1'))).toThrow(/leased by w2/)
    expect(store.transact((tx) => tx.jobs.extendLease(due!, 'w2', 3000))).toBe(true)

    store.transact((tx) => tx.jobs.reschedule(due!, 'w2', 4000, 'try later'))
    expect(store.read((r) => r.jobs.list()[0])).toMatchObject({
      id: due,
      run_at: 4000,
      last_error: 'try later',
      lease_owner: null,
      lease_until: null,
    })
    expect(store.read((r) => r.jobs.nextDueAt())).toBe(4000)

    const again = store.transact((tx) => tx.jobs.claimDue(4000, 'w3', 10, 10))
    expect(again).toMatchObject([{ id: due, attempts: 3 }])
    store.transact((tx) => tx.jobs.complete(due!, 'w3'))
    expect(store.read((r) => r.jobs.list().map((j) => j.id))).toEqual([due! + 1])
    store.close()
  })

  it('never claims a failed job', () => {
    const store = openCrewStore({ home: newHome(), crewId: 'crew_a', now: () => 77 })
    const [id] = enqueue(store, 0)
    store.transact((tx) => tx.jobs.claimDue(0, 'w1', 10, 1))
    store.transact((tx) => tx.jobs.fail(id!, 'w1', 'gave up'))
    expect(store.read((r) => r.jobs.list())).toMatchObject([
      { id, failed_at: 77, last_error: 'gave up', lease_owner: null },
    ])
    expect(store.transact((tx) => tx.jobs.claimDue(1_000_000, 'w2', 10, 10))).toEqual([])
    expect(store.read((r) => r.jobs.nextDueAt())).toBeNull()
    store.close()
  })

  it('deduplicates by dedupe_key and reports nextDueAt as null when empty', () => {
    const store = openCrewStore({ home: newHome(), crewId: 'crew_a' })
    expect(store.read((r) => r.jobs.nextDueAt())).toBeNull()
    const first = store.transact((tx) =>
      tx.jobs.enqueue({ kind: 'k', payload: 1, run_at: 3, max_attempts: 1, dedupe_key: 'x' }),
    )
    const second = store.transact((tx) =>
      tx.jobs.enqueue({ kind: 'k', payload: 2, run_at: 1, max_attempts: 1, dedupe_key: 'x' }),
    )
    expect(second).toEqual({ id: first.id, duplicate: true })
    expect(store.read((r) => r.jobs.list())).toMatchObject([{ payload: 1, run_at: 3 }])
    expect(store.read((r) => r.jobs.nextDueAt())).toBe(3)
    store.close()
  })
})
