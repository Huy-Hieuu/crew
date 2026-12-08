import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { Agent, createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { now, openDb, report, selectedDrivers } from './db.ts'
import type { Db, Driver, Sync } from './db.ts'
import { startRunner } from './runner.ts'

const levels = [10, 50, 100, 200, 500]
const batchSize = 10
const batchesPerSecond = 5
const batchesPerRun = 10
const jobSamples = 1000
const pollMs = 2000
interface Batch {
  sent_at: string
  batch_id: number
  events: string[]
}
interface Receipt {
  accepted: number
  latency_ms: number
}
function timestamp(): string {
  return process.hrtime.bigint().toString()
}

export function percentiles(samples: number[]): string {
  if (samples.length === 0 || samples.some((value) => !Number.isFinite(value) || value < 0))
    throw new Error('Invalid latency sample')
  const sorted = [...samples].sort((a, b) => a - b)
  return [0.5, 0.95, 0.99].map((p) => sorted[Math.ceil(sorted.length * p) - 1]!.toFixed(3)).join(' / ')
}

async function serve(): Promise<void> {
  const db = openDb(process.env.CREW_DB_PATH!, process.env.CREW_SQLITE_DRIVER as Driver, process.env.CREW_SYNC as Sync)
  const server = createServer(async (req, res) => {
    try {
      const match = /^\/runs\/(\d+)\/events$/.exec(req.url ?? '')
      if (req.method !== 'POST' || !match) {
        res.writeHead(404).end()
        return
      }
      let body = ''
      for await (const chunk of req) body += String(chunk)
      const batch = JSON.parse(body) as Batch
      db.transaction(() => {
        for (const [index, payload] of batch.events.entries()) {
          db.run(
            'INSERT INTO event(task_id, type, payload, idempotency_key, at) VALUES (?, ?, ?, ?, ?)',
            match[1]!,
            'run.output',
            payload,
            `${match[1]}:${batch.batch_id}:${index}`,
            now(),
          )
        }
      })
      const receipt: Receipt = {
        accepted: batch.events.length,
        latency_ms: Number(process.hrtime.bigint() - BigInt(batch.sent_at)) / 1e6,
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(receipt))
    } catch (error) {
      res.writeHead(500).end(String(error))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing listener')
  process.send?.({ port: address.port })
  process.once('message', () => {
    server.close(() => {
      db.close()
      process.disconnect?.()
    })
    server.closeIdleConnections()
  })
}

function post(port: number, agent: Agent, run: number, batchId: number): Promise<Receipt> {
  return new Promise((resolve, reject) => {
    const data: Batch = {
      sent_at: timestamp(),
      batch_id: batchId,
      events: Array.from({ length: batchSize }, () => 'x'.repeat(128)),
    }
    const req = request(
      {
        hostname: '127.0.0.1',
        port,
        path: `/runs/${run}/events`,
        method: 'POST',
        agent,
        headers: { 'Content-Type': 'application/json' },
        timeout: 30000,
      },
      (res) => {
        let body = ''
        res.on('data', (chunk) => {
          body += String(chunk)
        })
        res.on('end', () => {
          if (res.statusCode !== 200) reject(new Error(`HTTP ${res.statusCode}: ${body}`))
          else {
            try {
              resolve(JSON.parse(body) as Receipt)
            } catch (error) {
              reject(error)
            }
          }
        })
        res.on('error', reject)
      },
    )
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('HTTP timeout')))
    req.end(JSON.stringify(data))
  })
}

async function httpLoad(path: string, driver: Driver, sync: Sync, runs: number): Promise<boolean> {
  const child = fork(new URL('./load.ts', import.meta.url), ['serve'], {
    env: { ...process.env, CREW_DB_PATH: path, CREW_SQLITE_DRIVER: driver, CREW_SYNC: sync },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const exited = once(child, 'exit')
  const ready = once(child, 'message')
  const agent = new Agent({ keepAlive: true, maxSockets: runs })
  let timeout: NodeJS.Timeout | undefined
  try {
    const message = await Promise.race([
      ready,
      exited.then(() => {
        throw new Error('Writer exited before listening')
      }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Writer start timeout')), 30000)
      }),
    ])
    clearTimeout(timeout)
    const port = (message[0] as { port: number }).port
    const receipts: Promise<Receipt>[] = []
    const start = performance.now()
    // Open-loop arrivals: never wait for one response before offering the next batch.
    for (let batch = 0; batch < batchesPerRun; batch++) {
      for (let run = 0; run < runs; run++) {
        const due = start + ((batch + run / runs) * 1000) / batchesPerSecond
        const remaining = due - performance.now()
        if (remaining >= 1) await delay(remaining)
        // Attach a rejection handler immediately, including while later arrivals are scheduled.
        const receipt = post(port, agent, run, batch)
        void receipt.catch(() => {})
        receipts.push(receipt)
      }
    }
    const results = await Promise.all(receipts)
    // Include the whole scheduled observation window, even when its final request finishes early.
    const duration = Math.max(performance.now() - start, (batchesPerRun * 1000) / batchesPerSecond) / 1000
    const accepted = results.reduce((sum, result) => sum + result.accepted, 0)
    child.send({ type: 'stop' })
    await exited
    const db = openDb(path, driver, sync)
    const committed = db.get<{ count: number }>('SELECT count(*) AS count FROM event')!.count
    db.close()
    console.log(
      `LOAD | ${driver} | ${sync} | ${runs} | ${(accepted / duration).toFixed(1)} | ${percentiles(results.map((result) => result.latency_ms))}`,
    )
    return report(
      `${driver} ${sync} ${runs} runs accepted all events`,
      accepted === runs * batchesPerRun * batchSize && committed === accepted,
      `accepted=${accepted}, committed=${committed}`,
    )
  } finally {
    clearTimeout(timeout)
    agent.destroy()
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
      await exited
    }
  }
}

async function jobLatency(db: Db, signal: boolean): Promise<number[]> {
  const committed = new Map<number, number>()
  const latencies: number[] = []
  let finished!: () => void
  const complete = new Promise<void>((resolve) => {
    finished = resolve
  })
  const runner = startRunner(
    db,
    (job) => {
      latencies.push(performance.now() - committed.get(Number(job.payload))!)
      if (latencies.length === jobSamples) finished()
    },
    { signal, pollMs },
  )
  let timeout: NodeJS.Timeout | undefined
  try {
    // Let the startup recovery scan finish; poll-only samples must wait for a real poll.
    await new Promise<void>((resolve) => setImmediate(resolve))
    const start = performance.now()
    for (let index = 0; index < jobSamples; index++) {
      // Spread arrivals across a complete poll interval, rather than one lucky burst.
      const due = start + (index * pollMs) / jobSamples
      const remaining = due - performance.now()
      if (remaining >= 1) await delay(remaining)
      db.transaction(() =>
        db.run(
          'INSERT INTO job(kind, payload, run_at, dedupe_key) VALUES (?, ?, ?, ?)',
          'latency',
          String(index),
          now(),
          `latency:${signal}:${index}`,
        ),
      )
      committed.set(index, performance.now())
      if (signal) db.signal()
      // Even overdue arrivals yield like independent incoming requests; a synchronous
      // catch-up loop would otherwise starve both the signal and the poll callback.
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    await Promise.race([
      complete,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Job latency timeout')), 15000)
      }),
    ])
    return latencies
  } finally {
    clearTimeout(timeout)
    runner.stop()
  }
}

export async function load(driver: Driver): Promise<boolean> {
  const directory = await mkdtemp(join(tmpdir(), 'crew-durability-load-'))
  let passed = true
  try {
    console.log(
      `LOAD columns: driver | synchronous | concurrent runs | accepted events/s | request-to-commit p50 / p95 / p99 ms`,
    )
    console.log(
      `LOAD arrivals: ${batchesPerSecond} batches/s/run, ${batchSize} events/batch, ${batchesPerRun} batches/run, 128-byte event payload`,
    )
    for (const sync of ['FULL', 'NORMAL'] as const) {
      for (const runs of levels) {
        if (!(await httpLoad(join(directory, `${sync}-${runs}.sqlite`), driver, sync, runs))) passed = false
      }
      const db = openDb(join(directory, `${sync}-jobs.sqlite`), driver, sync)
      try {
        for (const signal of [true, false]) {
          const latencies = await jobLatency(db, signal)
          console.log(
            `JOBS | ${driver} | ${sync} | ${signal ? 'commit signal' : 'poll alone'} | ${latencies.length} | ${percentiles(latencies)}`,
          )
          if (
            !report(
              `${driver} ${sync} ${signal ? 'signal' : 'poll'} ${jobSamples} jobs`,
              latencies.length === jobSamples,
              'missing latency samples',
            )
          )
            passed = false
        }
      } finally {
        db.close()
      }
    }
    return passed
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

if (process.argv[2] === 'serve') await serve()
else if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let passed = true
  for (const driver of selectedDrivers()) {
    try {
      if (!(await load(driver))) passed = false
    } catch (error) {
      report(`${driver} load`, false, String(error))
      passed = false
    }
  }
  console.log(`RESULT: ${passed ? 'PASS' : 'FAIL'}`)
  process.exitCode = passed ? 0 : 1
}
