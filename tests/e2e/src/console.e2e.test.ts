// AC2 of the Phase 1 end-to-end test: the Console task page, open in a headless browser while the task runs, shows each
// state change and each run event as it happens without a reload, and the same rows in the same order after a reload.
// The built Console is served by `vite preview`, whose /api proxy points at this file's Crew server (CREW_API_URL).
import { execFile, spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import { dirname, join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, BrowserContext, Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { Event, TaskView } from '@crew/contracts'
import { ARTIFACTS_DIR, comparisonTask, MODE, REPO_ROOT, skipWithoutDocker, startStack, until } from './stack.ts'
import type { Stack } from './stack.ts'

const skip = skipWithoutDocker('console.e2e.test.ts')
const TASK_TIMEOUT_MS = MODE === 'stand-in' ? 300_000 : 900_000
const CONSOLE_DIR = join(REPO_ROOT, 'apps/console')
const SCREENSHOTS_DIR = join(ARTIFACTS_DIR, 'screenshots')
const TRACE_PATH = join(ARTIFACTS_DIR, 'console', 'playwright-trace.zip')
const VIEWPORT = { width: 1440, height: 900 }
const TERMINAL = ['completed', 'failed', 'canceled', 'rejected']

/** One timeline row as the page shows it: [seq, type]. */
type Row = [number, string]

interface Snapshot {
  at: number
  rows: Row[]
  state: string | null
}

// Installed before any page script on every load: a MutationObserver records each change of the timeline rows and of
// the selected task's state badge, and a fresh load id tells a reload apart from the same page.
const observerScript = `(() => {
  window.__crewLoadId = Math.random().toString(36).slice(2)
  const seen = (window.__crewSeen = [])
  let last = ''
  const record = () => {
    const rows = Array.from(document.querySelectorAll('li[data-seq]'), (el) => [
      Number(el.getAttribute('data-seq')),
      el.getAttribute('data-type'),
    ])
    const badge = document.querySelector('[data-testid="task-state"]')
    const state = badge ? badge.getAttribute('data-state') : null
    const key = JSON.stringify([rows, state])
    if (key !== last) {
      last = key
      seen.push({ at: Date.now(), rows, state })
    }
  }
  new MutationObserver(record).observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-state', 'data-seq', 'data-type'],
  })
})()`

function run(command: string, args: string[], cwd: string, timeout: number): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  execFile(command, args, { cwd, timeout, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error) reject(new Error(`${command} ${args.join(' ')} failed:\n${stdout.slice(-4000)}\n${stderr.slice(-4000)}`))
    else resolve()
  })
  return promise
}

async function freePort(): Promise<number> {
  const server = net.createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as net.AddressInfo
  server.close()
  await once(server, 'close')
  return port
}

/** The selected task's timeline rows and badge state, as they are now. */
async function current(page: Page): Promise<{ rows: Row[]; state: string | null }> {
  return page.evaluate<{ rows: Row[]; state: string | null }>(`({
    rows: Array.from(document.querySelectorAll('li[data-seq]'), (el) => [Number(el.getAttribute('data-seq')), el.getAttribute('data-type')]),
    state: document.querySelector('[data-testid="task-state"]')?.getAttribute('data-state') ?? null,
  })`)
}

/** The task's state after each of its state events, in seq order. */
function stateSequence(events: Event[]): string[] {
  const states: string[] = []
  for (const e of events) {
    if (e.type !== 'task.created' && e.type !== 'task.state_changed') continue
    states.push(e.payload.task.state)
  }
  return states
}

describe.skipIf(skip)(`the Console task page during one task (${MODE} model)`, () => {
  let stack: Stack
  let preview: ChildProcess | undefined
  let previewUrl = ''
  let browser: Browser | undefined
  let context: BrowserContext | undefined

  beforeAll(async () => {
    mkdirSync(SCREENSHOTS_DIR, { recursive: true })
    mkdirSync(dirname(TRACE_PATH), { recursive: true })
    await run('npm', ['run', 'build', '-w', 'apps/console'], REPO_ROOT, 900_000)
    stack = await startStack('console')

    const vite = join(
      dirname(createRequire(join(CONSOLE_DIR, 'package.json')).resolve('vite/package.json')),
      'bin/vite.js',
    )
    const port = await freePort()
    previewUrl = `http://127.0.0.1:${port}`
    preview = spawn(
      process.execPath,
      [vite, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
      {
        cwd: CONSOLE_DIR,
        env: { ...process.env, CREW_API_URL: stack.api },
        stdio: 'ignore',
      },
    )
    await until(
      async () =>
        fetch(previewUrl).then(
          (r) => r.status === 200,
          () => false,
        ),
      60_000,
      'vite preview to answer',
    )

    browser = await chromium.launch()
    context = await browser.newContext({ viewport: VIEWPORT })
    await context.tracing.start({ screenshots: true, snapshots: true })
  })

  afterAll(async () => {
    await context?.tracing.stop({ path: TRACE_PATH }).catch(() => {})
    await browser?.close()
    preview?.kill('SIGTERM')
    await stack?.close()
  }, 300_000)

  test('AC2: the open page shows each state change and run event as it happens, and the same rows after a reload', async () => {
    const page = await context!.newPage()
    await page.addInitScript(observerScript)
    await page.goto(`${previewUrl}/?view=tasks`)
    const loadId = await page.evaluate<string>('window.__crewLoadId')

    // The page is open before the task exists; it learns of the task from the event stream.
    const { task } = await stack.postTask(comparisonTask(stack.site), 'e2e-console')
    const item = page.locator(`a.trow[data-task-id="${task.id}"]`)
    await item.waitFor({ timeout: 60_000 })
    await item.click()
    await page.waitForFunction(`location.search.includes(${JSON.stringify(task.id)})`)
    const badge = page.locator('[data-testid="task-state"]')
    await badge.waitFor({ timeout: 60_000 })

    // A screenshot while the task runs; a stand-in run lasts seconds, so it may already be over.
    await page
      .waitForFunction(
        `['running', ...${JSON.stringify(TERMINAL)}].includes(document.querySelector('[data-testid="task-state"]')?.getAttribute('data-state'))`,
        undefined,
        { timeout: TASK_TIMEOUT_MS },
      )
      .catch(() => {})
    await page.screenshot({ path: join(SCREENSHOTS_DIR, 'task-page-during-run.png') })

    const done: TaskView = await stack.waitForTerminal(task.id, TASK_TIMEOUT_MS)
    const expected: Row[] = done.events.map((e) => [e.seq, e.type])
    await until(
      async () => JSON.stringify((await current(page)).rows) === JSON.stringify(expected),
      30_000,
      'the page to show every event of the task',
    ).catch(async (error: unknown) => {
      throw new Error(
        `${String(error)}\nexpected ${JSON.stringify(expected)}\nshown ${JSON.stringify(await current(page))}`,
      )
    })
    await until(async () => (await current(page)).state === done.task.state, 30_000, 'the badge to show the end state')

    // No reload happened: the load id is the one of the first load.
    expect(await page.evaluate<string>('window.__crewLoadId')).toBe(loadId)
    const seen = await page.evaluate<Snapshot[]>('window.__crewSeen')
    const withRows = seen.filter((s) => s.rows.length > 0)
    expect(withRows.length).toBeGreaterThan(0)
    // Rows arrived in seq order: every view of the timeline was a prefix of the final rows.
    for (const snapshot of withRows) expect(expected.slice(0, snapshot.rows.length)).toEqual(snapshot.rows)
    // Rows arrived while the page was open: the first view of the task had fewer rows than the end.
    expect(withRows[0]!.rows.length).toBeLessThan(expected.length)
    // The badge showed every state from the first one it showed, in order, ending with the task's end state.
    const badgeStates = seen
      .map((s) => s.state)
      .filter((s): s is string => s !== null)
      .filter((s, i, all) => i === 0 || all[i - 1] !== s)
    const states = stateSequence(done.events)
    expect(badgeStates.length).toBeGreaterThanOrEqual(2)
    expect(badgeStates).toEqual(states.slice(states.indexOf(badgeStates[0]!)))
    expect(badgeStates.at(-1)).toBe(done.task.state)

    await page.reload()
    expect(await page.evaluate<string>('window.__crewLoadId')).not.toBe(loadId)
    await until(
      async () => (await current(page)).rows.length >= expected.length,
      30_000,
      'the reloaded page to show the rows',
    )
    expect((await current(page)).rows).toEqual(expected)
    expect((await current(page)).state).toBe(done.task.state)
    await page.screenshot({ path: join(SCREENSHOTS_DIR, 'task-page-after-reload.png') })
  })
})
