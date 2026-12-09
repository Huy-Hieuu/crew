import { lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bootstrap, BOT_ID, CREW_ID, hasLogin, loginDir } from './bootstrap.ts'
import { DEFAULT_BOT_MODEL } from './config.ts'

const homes: string[] = []
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

describe('bootstrap', () => {
  it('starting twice creates one secret file with mode 0600, one Crew and one bot', () => {
    const home = join(mkdtempSync(join(tmpdir(), 'crew-bootstrap-')), 'home')
    homes.push(join(home, '..'))

    const first = bootstrap({ home, botModel: DEFAULT_BOT_MODEL })
    first.store.close()
    const secretBytes = readFileSync(join(home, 'server-secret'))
    const second = bootstrap({ home, botModel: 'another-model' })
    try {
      const secretPath = join(home, 'server-secret')
      expect(statSync(secretPath).mode & 0o777).toBe(0o600)
      expect(secretBytes.byteLength).toBe(32)
      expect(readFileSync(secretPath)).toEqual(secretBytes)
      expect(Buffer.from(second.secret)).toEqual(secretBytes)
      expect(readdirSync(home).filter((f) => f.startsWith('server-secret'))).toEqual(['server-secret'])

      const events = second.tasks.eventsAfter(0, 100)
      expect(events.map((e) => e.type)).toEqual(['crew.created', 'bot.created'])
      expect(second.crew).toMatchObject({ id: CREW_ID, owner: 'owner_local', status: 'active' })
      const bots = second.store.read((r) => r.bots.list())
      expect(bots).toHaveLength(1)
      expect(bots[0]).toMatchObject({ id: BOT_ID, backend: 'claude-code', model: DEFAULT_BOT_MODEL, role: 'agent' })

      expect(statSync(home).mode & 0o777).toBe(0o700)
      const link = join(loginDir(home), 'projects')
      expect(lstatSync(link).isSymbolicLink()).toBe(true)
      expect(readlinkSync(link)).toBe('/bot/projects')
      expect(hasLogin(home)).toBe(false)
    } finally {
      second.store.close()
    }
  })
})
