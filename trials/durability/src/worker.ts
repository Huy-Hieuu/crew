import { openDb } from './db.ts'
import type { Driver } from './db.ts'
import { handleStep } from './machine.ts'
import { startRunner } from './runner.ts'

const path = process.env.CREW_DB_PATH
if (!path) throw new Error('CREW_DB_PATH required')
const db = openDb(path, process.env.CREW_SQLITE_DRIVER as Driver)
const runner = startRunner(db, (job) => handleStep(db, job.payload))
process.send?.({ type: 'ready' })
const monitor = setInterval(() => {
  const rows = db.all<{ state: string; count: number }>('SELECT state, count(*) AS count FROM task GROUP BY state')
  if (rows.length === 1 && (rows[0]?.state === 'waiting' || rows[0]?.state === 'completed')) {
    process.send?.({ type: rows[0].state })
  }
}, 10)
function stop(): void {
  runner.stop()
  clearInterval(monitor)
  db.close()
  process.disconnect?.()
}
process.once('message', stop)
process.once('SIGTERM', stop)
