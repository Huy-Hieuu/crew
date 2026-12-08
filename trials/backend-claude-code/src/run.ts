import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import type { Harness, TrialSandbox } from '@crew-trial/backend-harness'
import { docker } from '../../backend-harness/src/sandbox.ts'
import { timestamp } from '../../backend-harness/src/timing.ts'

const exec = promisify(execFile)
export const image = 'crew-trial-backend-claude-code:2.1.337'
export const cliVersion = '2.1.337'
export const toolNames = ['lookup', 'send', 'permission'].map((name) => `mcp__trial__${name}`)
export type Event = Record<string, unknown>
export interface Run {
  events: Event[]
  invalidLines: number
  done: Promise<number>
  startedAt: number
}
export interface Profile {
  login: string
  bot: string
  // Only an in-memory fixture credential; never supplied in subscription mode.
  fixtureAuth?: string
}

export function flags(prompt: string, sessionId: string, resume = false, callback = false) {
  return [
    '-p',
    prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    '--tools',
    '',
    '--strict-mcp-config',
    '--mcp-config',
    JSON.stringify({ mcpServers: { trial: { type: 'http', url: 'http://crew-relay:8081/mcp' } } }),
    '--settings',
    '{"disableAllHooks":true}',
    '--setting-sources',
    '',
    '--model',
    'claude-sonnet-4-6',
    '--max-turns',
    '6',
    ...(callback ? ['--permission-prompt-tool', 'mcp__trial__permission'] : ['--allowedTools', ...toolNames]),
    resume ? '--resume' : '--session-id',
    sessionId,
  ]
}

export function environment(harness: Harness, runId: string, profile: Profile, live: boolean) {
  return {
    ANTHROPIC_BASE_URL: `${harness.llm.url}/${live ? 'anthropic' : 'fixture'}`,
    ANTHROPIC_CUSTOM_HEADERS: `x-crew-run-id: ${runId}`,
    ...(profile.fixtureAuth ? { ANTHROPIC_AUTH_TOKEN: profile.fixtureAuth } : {}),
  }
}

export async function container(harness: Harness, profile: Profile, runId: string, live: boolean, cmd: string[]) {
  return harness.runSandbox({
    image,
    runId,
    cmd,
    env: environment(harness, runId, profile, live),
    mounts: [
      { source: profile.login, target: '/login', readOnly: false },
      { source: profile.bot, target: '/bot', readOnly: false },
    ],
  })
}

// Only the filtered stream leaves the container. Callers print fixed verdicts, never stderr or thrown payloads.
async function parse(chunks: AsyncIterable<string | Buffer>, run: Run) {
  let pending = ''
  for await (const chunk of chunks) {
    pending += String(chunk)
    if (pending.length > 4 * 1024 * 1024) throw new Error('CLI output limit')
    const lines = pending.split('\n')
    pending = lines.pop()!
    for (const line of lines) consume(line)
  }
  if (pending.trim()) consume(pending)
  function consume(line: string) {
    if (!line.trim()) return
    try {
      const value: unknown = JSON.parse(line)
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Not an object')
      run.events.push(value as Event)
    } catch {
      run.invalidLines++
    }
  }
}

// Strip CLI account/config metadata before stdout reaches Docker's log driver.
// Child stdout and stderr are pipes, so unsanitized output is never a container log.
export function cliCommand(args: string[]) {
  const logger = String.raw`
    import {spawn} from 'node:child_process';
    const child=spawn('claude',process.argv.slice(1),{stdio:['ignore','pipe','ignore']});
    let pending='',invalid=false,total=0;
    const counters=['input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens','inputTokens','outputTokens','cacheReadInputTokens','cacheCreationInputTokens'];
    const numbers=value=>Object.fromEntries(Object.entries(value??{}).filter(([k,v])=>counters.includes(k)&&typeof v==='number'&&Number.isFinite(v)));
    const fixedText=value=>['trial complete','pear-orbit','allow','deny','trial lookup result'].includes(String(value).trim())?String(value).trim():'[omitted]';
    const toolText=value=>/timed out/i.test(typeof value==='string'?value:JSON.stringify(value))?'Tool call timed out':fixedText(value);
    function emit(line){
      if(!line.trim())return;
      try{
        const raw=JSON.parse(line);if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error();
        const out={type:['system','assistant','user','result'].includes(raw.type)?raw.type:'other'};
        if(['init','success','error_max_turns','error_during_execution'].includes(raw.subtype))out.subtype=raw.subtype;
        if(raw.type==='system'&&raw.subtype==='init')out.tools=(raw.tools??[]).filter(t=>['mcp__trial__lookup','mcp__trial__send','mcp__trial__permission'].includes(t));
        if(['assistant','user'].includes(raw.type))out.message={content:(raw.message?.content??[]).map(p=>{
          if(p.type==='text')return {type:'text',text:fixedText(p.text)};
          if(p.type==='tool_use')return {type:'tool_use',name:['mcp__trial__lookup','mcp__trial__send','mcp__trial__permission'].includes(p.name)?p.name:'unoffered-tool'};
          if(p.type==='tool_result')return {type:'tool_result',content:toolText(p.content),is_error:p.is_error===true};
          return {type:'omitted'};
        })};
        if(raw.type==='result'){
          out.is_error=raw.is_error===true;out.usage=numbers(raw.usage);
          out.modelUsage=Object.fromEntries(Object.values(raw.modelUsage??{}).map((value,index)=>[String(index),numbers(value)]));
        }
        console.log(JSON.stringify(out));
      }catch{invalid=true;}
    }
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{total+=Buffer.byteLength(chunk);if(total>4194304){invalid=true;child.kill('SIGKILL');return;}pending+=chunk.toString('utf8');const lines=pending.split('\n');pending=lines.pop();for(const line of lines)emit(line);});
    child.once('error',()=>{process.exitCode=1;});
    child.once('close',code=>{if(pending.trim())emit(pending);process.exitCode=invalid?1:(code??1);});
  `
  return ['node', '--input-type=module', '-e', logger, '--', ...args]
}

export async function start(
  harness: Harness,
  profile: Profile,
  runId: string,
  live: boolean,
  prompt: string,
  options: { sessionId?: string; resume?: boolean; callback?: boolean; toolTimeoutMs?: number } = {},
) {
  const sessionId = options.sessionId ?? randomUUID()
  const startedAt = timestamp()
  const sandbox = await container(harness, profile, runId, live, [
    ...(options.toolTimeoutMs ? ['env', `MCP_TOOL_TIMEOUT=${options.toolTimeoutMs}`] : []),
    ...cliCommand(flags(prompt, sessionId, options.resume, options.callback)),
  ])
  const run: Run = { events: [], invalidLines: 0, startedAt, done: Promise.resolve(-1) }
  run.done = Promise.all([parse(sandbox.logs(), run), sandbox.wait()]).then(([, code]) => code)
  return { sandbox, run, sessionId }
}

export function resume(sandbox: TrialSandbox, prompt: string, sessionId: string): Run {
  const startedAt = timestamp()
  const child = spawn('docker', ['exec', sandbox.id, ...cliCommand(flags(prompt, sessionId, true))], {
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  const exit = new Promise<number>((resolve, reject) => {
    child.once('exit', (code) => resolve(code ?? -1))
    child.once('error', () => reject(new Error('Resume process failed')))
  })
  const run: Run = { events: [], invalidLines: 0, startedAt, done: Promise.resolve(-1) }
  run.done = Promise.all([parse(child.stdout, run), exit]).then(([, code]) => code)
  return run
}

export async function silentExec(id: string, args: string[]) {
  try {
    return (await exec('docker', ['exec', id, ...args], { maxBuffer: 1024 * 1024 })).stdout.trim()
  } catch {
    throw new Error('Container command failed')
  }
}

export async function kill(sandbox: TrialSandbox) {
  await sandbox.kill()
}
export { docker, timestamp }
