import { arch, cpus, platform, release, totalmem } from 'node:os'
import { createRequire } from 'node:module'
import { now, openDb, report, selectedDrivers } from './db.ts'
import { faults } from './faults.ts'
import { load } from './load.ts'

console.log(
  `Machine: ${platform()} ${release()} ${arch()}, ${cpus()[0]?.model}, ${cpus().length} CPUs, ${(totalmem() / 1024 ** 3).toFixed(0)} GiB RAM`,
)
console.log(
  `Node: ${process.version}; better-sqlite3: ${(createRequire(import.meta.url)('better-sqlite3/package.json') as { version: string }).version}`,
)
console.log(`Trial started: ${new Date(now()).toISOString()}`)
let passed = true
for (const driver of selectedDrivers()) {
  try {
    const db = openDb(':memory:', driver)
    console.log(`SQLite (${driver}): ${db.get<{ version: string }>('SELECT sqlite_version() AS version')!.version}`)
    db.close()
    if (!(await faults(driver))) passed = false
    if (!(await load(driver))) passed = false
  } catch (error) {
    report(`${driver} trial`, false, String(error))
    passed = false
  }
}
if (!passed) console.log('Fallback: same tables in Postgres with a Postgres job queue; project owner must decide.')
console.log(`RESULT: ${passed ? 'PASS' : 'FAIL'}`)
process.exitCode = passed ? 0 : 1
