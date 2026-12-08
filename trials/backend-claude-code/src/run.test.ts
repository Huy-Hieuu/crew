import { execFile } from 'node:child_process'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { cliCommand } from './run.ts'

const exec = promisify(execFile)
async function filtered(output: string) {
  const directory = await mkdtemp(join(tmpdir(), 'crew-cli-filter-'))
  try {
    const fakeCli = join(directory, 'claude')
    await writeFile(fakeCli, '#!/usr/bin/env node\nprocess.stdout.write(process.env.TRIAL_CLI_OUTPUT)\n')
    await chmod(fakeCli, 0o700)
    const [, ...args] = cliCommand([])
    return await exec(process.execPath, args, {
      env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, TRIAL_CLI_OUTPUT: output },
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

it('removes arbitrary CLI metadata and text before logging, retaining fixed replies and all model counters', async () => {
  const privateValue = 'untrusted-private-value'
  const events = [
    {
      type: 'system',
      subtype: 'init',
      account: privateValue,
      session_id: privateValue,
      tools: ['Read', 'mcp__trial__send'],
    },
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: privateValue },
          { type: 'text', text: 'pear-orbit' },
          { type: 'tool_use', name: privateValue, input: { value: privateValue } },
        ],
      },
    },
    {
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', content: privateValue },
          { type: 'tool_result', content: `Tool timed out: ${privateValue}`, is_error: true },
        ],
      },
    },
    {
      type: 'result',
      subtype: 'success',
      result: privateValue,
      modelUsage: {
        [privateValue]: { inputTokens: 10, outputTokens: 5, arbitrary: 99 },
        second: { inputTokens: 20, outputTokens: 6 },
      },
    },
  ]
  const result = await filtered(events.map((event) => JSON.stringify(event)).join('\n'))
  expect(result.stderr).toBe('')
  expect(result.stdout).not.toContain(privateValue)
  const safe = result.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  expect(safe[0]).toEqual({ type: 'system', subtype: 'init', tools: ['mcp__trial__send'] })
  expect(safe[1].message.content[1]).toEqual({ type: 'text', text: 'pear-orbit' })
  expect(safe[2].message.content[1]).toEqual({ type: 'tool_result', content: 'Tool call timed out', is_error: true })
  expect(safe[3].modelUsage).toEqual({
    0: { inputTokens: 10, outputTokens: 5 },
    1: { inputTokens: 20, outputTokens: 6 },
  })
})

it('fails closed on non-JSON CLI stdout without printing it', async () => {
  await expect(filtered('unstructured-private-value\n')).rejects.toMatchObject({ code: 1, stdout: '', stderr: '' })
})
