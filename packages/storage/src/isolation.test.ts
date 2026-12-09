import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openCrewStore } from './index.ts'
import { bot, event, task, tempHome } from './test-fixtures.ts'

const newHome = tempHome()

describe('isolation', () => {
  it('keeps two crews in one home in two files with nothing shared', () => {
    const home = newHome()
    const a = openCrewStore({ home, crewId: 'crew_a' })
    const b = openCrewStore({ home, crewId: 'crew_b' })
    expect(existsSync(join(home, 'crews', 'crew_a', 'crew.db'))).toBe(true)
    expect(existsSync(join(home, 'crews', 'crew_b', 'crew.db'))).toBe(true)

    a.transact((tx) => {
      tx.bots.insert(bot('crew_a'))
      tx.tasks.insert(task('crew_a'))
      tx.events.append(event('crew_a', 'shared_key', 'task_1'))
      tx.jobs.enqueue({ kind: 'k', payload: {}, run_at: 0, max_attempts: 1 })
    })
    const ref = a.artifacts.put(new TextEncoder().encode('only a')).storageRef

    b.read((r) => {
      expect(r.bots.list()).toEqual([])
      expect(r.tasks.get('task_1')).toBeNull()
      expect(r.events.lastSeq()).toBe(0)
      expect(r.jobs.list()).toEqual([])
    })
    expect(() => b.artifacts.get(ref)).toThrow()
    // Same key and same ids are independent in the other crew, with its own sequence.
    expect(b.transact((tx) => tx.events.append(event('crew_b', 'shared_key')))).toEqual({ seq: 1, duplicate: false })
    expect(a.read((r) => r.events.after(0, 10).map((e) => e.crew_id))).toEqual(['crew_a'])
    a.close()
    b.close()
  })
})
