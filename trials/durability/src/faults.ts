import { fork } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { now, openDb, report, selectedDrivers } from './db.ts'
import type { Driver } from './db.ts'
import { createTasks, waitMs } from './machine.ts'
import { checkInvariants, hasDurableOwners } from './invariants.ts'

export const killCount = 200
export const taskCount = 300

function start(path: string, driver: Driver, offset: number, version: string, faultWindows: boolean) {
  const child = fork(new URL('./worker.ts', import.meta.url), [], {
    env: {
      ...process.env,
      CREW_DB_PATH: path,
      CREW_SQLITE_DRIVER: driver,
      CREW_CLOCK_OFFSET_MS: String(offset),
      CREW_HANDLER_VERSION: version,
      CREW_FAULT_WINDOW_MS: faultWindows ? '1' : '0',
    },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const messages = new Set<string>()
  child.on('message', (message: { type: string }) => messages.add(message.type))
  const exited = once(child, 'exit')
  async function until(type: string): Promise<void> {
    const deadline = performance.now() + 30000
    while (!messages.has(type)) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Worker exited before ${type}`)
      if (performance.now() > deadline) throw new Error(`Worker timeout awaiting ${type}`)
      await delay(2)
    }
  }
  return { child, exited, until }
}

async function stop(child: ChildProcess, exited: Promise<unknown>): Promise<void> {
  child.send({ type: 'stop' })
  await exited
}

export async function faults(driver: Driver): Promise<boolean> {
  const directory = await mkdtemp(join(tmpdir(), 'crew-durability-faults-'))
  const path = join(directory, 'trial.sqlite')
  let active: ReturnType<typeof start> | undefined
  try {
    const db = openDb(path, driver)
    createTasks(db, taskCount)
    db.close()
    // A fixed seed makes the random kill schedule reproducible.
    let seed = 0x51a7
    let killed = 0
    let ownedAfterEveryKill = true
    for (let i = 0; i < killCount; i++) {
      active = start(path, driver, i * 10000, '1', true)
      await active.until('ready')
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      await delay(seed % 9)
      active.child.kill('SIGKILL')
      const [, signal] = await active.exited
      if (signal === 'SIGKILL') killed++
      active = undefined
      const snapshot = openDb(path, driver)
      try {
        if (!hasDurableOwners(snapshot, taskCount)) ownedAfterEveryKill = false
      } finally {
        snapshot.close()
      }
    }
    report(`${driver} ${killed} SIGKILLs`, killed === killCount, 'not all kills confirmed')
    const owners = report(
      `${driver} unfinished ownership after every kill`,
      ownedAfterEveryKill,
      'non-terminal task lost its job or timer during recovery',
    )
    active = start(path, driver, killCount * 10000, '1', false)
    await active.until('waiting')
    await stop(active.child, active.exited)
    active = undefined
    const waiting = openDb(path, driver)
    const durableWait =
      waiting.get<{ count: number }>(`SELECT count(*) AS count FROM task WHERE state='waiting' AND waiting_on='timer'`)
        ?.count === taskCount &&
      waiting.get<{ count: number }>(
        `SELECT count(*) AS count FROM job WHERE kind='step' AND run_at > ?`,
        now() + killCount * 10000,
      )?.count === taskCount
    const waits = report(`${driver} four-hour waits persisted without a worker`, durableWait, 'missing future timer')
    waiting.close()
    active = start(path, driver, waitMs + (killCount + 1) * 10000, '2', false)
    await active.until('completed')
    await stop(active.child, active.exited)
    active = undefined
    const final = openDb(path, driver)
    const invariants = checkInvariants(final, driver, taskCount)
    const v2 = report(
      `${driver} changed handlers resume old timers`,
      final.get<{ count: number }>(`SELECT count(*) AS count FROM event
      WHERE json_extract(payload, '$.state')='completed' AND json_extract(payload, '$.resumed_by')='v2'`)?.count ===
        taskCount,
      'completion did not use version 2 payload',
    )
    final.close()
    return killed === killCount && owners && waits && invariants && v2
  } finally {
    if (active) {
      active.child.kill('SIGKILL')
      await active.exited
    }
    await rm(directory, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let passed = true
  for (const driver of selectedDrivers()) {
    try {
      if (!(await faults(driver))) passed = false
    } catch (error) {
      report(`${driver} faults`, false, String(error))
      passed = false
    }
  }
  console.log(`RESULT: ${passed ? 'PASS' : 'FAIL'}`)
  process.exitCode = passed ? 0 : 1
}
