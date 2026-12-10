import type { ApprovalDecision } from './client'
import type { Artifact, Bot, CrewState, EventInput, Money, Run, Task } from './types'

// The MVP scenario as a script: goal -> the Chief creates bots -> work -> one lost run and its recovery
// -> one approval -> delegation to a paired Crew -> result.
// It is plain data plus one generator, so a test can play it without timers.

export const CREW_ID = 'crew_lumen'
export const CHIEF_ID = 'bot_chief'
export const PEER_ID = 'peer_harbor'
export const ROOT_TASK_ID = 'task_1'
export const DELEGATED_TASK_ID = 'task_4'
export const APPROVAL_ID = 'apr_1'

export const SAMPLE_GOAL =
  'Pick a new invoicing vendor for the studio: compare the top three, have the contract terms checked, and send me a recommendation.'

const usd = (amount: number): Money => ({ amount, currency: 'USD' })

const chief: Bot = {
  id: CHIEF_ID,
  crewId: CREW_ID,
  role: 'chief',
  name: 'Chief of Staff',
  mission:
    'Understand the goal, plan the work, create bots, delegate, and report outcomes. Never does the work itself.',
  backend: 'claude-agent-sdk',
  model: 'claude-opus-5-5',
  permissionProfile: 'control-plane',
  permissions: [
    { resource: 'create_bot', effect: 'allow' },
    { resource: 'create_task', effect: 'allow' },
    { resource: 'delegate_to_peer', effect: 'ask' },
    { resource: 'approve anything', effect: 'deny' },
  ],
  budget: usd(6),
  status: 'active',
  createdBy: 'owner',
  workflow: null,
}

const scout: Bot = {
  id: 'bot_scout',
  crewId: CREW_ID,
  role: 'agent',
  name: 'Scout',
  mission: 'Research vendors on the open web and report what you find, with a source for every claim.',
  backend: 'claude-agent-sdk',
  model: 'claude-sonnet-5-5',
  permissionProfile: 'researcher',
  permissions: [
    { resource: 'web.search', effect: 'allow' },
    { resource: 'web.fetch', effect: 'allow' },
    { resource: 'artifacts.write', effect: 'allow' },
    { resource: 'email.send', effect: 'deny' },
  ],
  budget: usd(3),
  status: 'active',
  createdBy: CHIEF_ID,
  workflow: null,
}

const ledger: Bot = {
  id: 'bot_ledger',
  crewId: CREW_ID,
  role: 'workflow',
  name: 'Ledger',
  mission: "Turn last year's invoice exports into one clean volume table. Same steps, every time.",
  backend: 'workflow-interpreter',
  model: null,
  permissionProfile: 'files-readonly',
  permissions: [
    { resource: 'files.read', effect: 'allow' },
    { resource: 'artifacts.write', effect: 'allow' },
  ],
  budget: usd(1),
  status: 'active',
  createdBy: CHIEF_ID,
  workflow: {
    name: 'invoice-volumes',
    version: 1,
    steps: [
      { id: 'read', kind: 'for_each', title: 'Read 12 monthly exports' },
      { id: 'normalize', kind: 'tool', title: 'Normalize currencies' },
      { id: 'gaps', kind: 'branch', title: 'Check for missing months' },
      { id: 'table', kind: 'tool', title: 'Write volumes.csv' },
    ],
  },
}

const quill: Bot = {
  id: 'bot_quill',
  crewId: CREW_ID,
  role: 'agent',
  name: 'Quill',
  mission: "Write clear recommendations from the Crew's findings, and say what is still uncertain.",
  backend: 'claude-agent-sdk',
  model: 'claude-sonnet-5-5',
  permissionProfile: 'writer',
  permissions: [
    { resource: 'artifacts.read', effect: 'allow' },
    { resource: 'artifacts.write', effect: 'allow' },
    { resource: 'email.send', effect: 'ask' },
  ],
  budget: usd(2),
  status: 'active',
  createdBy: CHIEF_ID,
  workflow: null,
}

// The Crew is not new: two bots are left from earlier goals. They have no part in this one.
const atlas: Bot = {
  id: 'bot_atlas',
  crewId: CREW_ID,
  role: 'agent',
  name: 'Atlas',
  mission: "Keep the studio's project notes in order and answer questions about past work.",
  backend: 'claude-agent-sdk',
  model: 'claude-haiku-5-5',
  permissionProfile: 'librarian',
  permissions: [
    { resource: 'files.read', effect: 'allow' },
    { resource: 'artifacts.write', effect: 'allow' },
    { resource: 'web.fetch', effect: 'deny' },
  ],
  budget: usd(2),
  status: 'active',
  createdBy: CHIEF_ID,
  workflow: null,
}

const mira: Bot = {
  id: 'bot_mira',
  crewId: CREW_ID,
  role: 'agent',
  name: 'Mira',
  mission: 'Draft replies to client email for the owner to review. Nothing is sent without an approval.',
  backend: 'claude-agent-sdk',
  model: 'claude-sonnet-5-5',
  permissionProfile: 'correspondent',
  permissions: [
    { resource: 'email.read', effect: 'allow' },
    { resource: 'artifacts.write', effect: 'allow' },
    { resource: 'email.send', effect: 'ask' },
  ],
  budget: usd(2),
  status: 'active',
  createdBy: CHIEF_ID,
  workflow: null,
}

/** The state before any goal: a Crew, its Chief, two bots from earlier goals, and one paired Crew. */
export function initialSnapshot(): CrewState {
  return {
    crew: {
      id: CREW_ID,
      name: 'Lumen Studio',
      publicUrl: 'https://crew.lumenstudio.example',
      budget: usd(25),
      concurrencyCap: 3,
      status: 'active',
    },
    bots: [chief, atlas, mira],
    tasks: [],
    runs: [],
    approvals: [],
    peers: [
      {
        id: PEER_ID,
        name: 'Harbor Legal',
        agentCardUrl: 'https://crew.harborlegal.example/.well-known/agent-card.json',
        keyFingerprint: 'ed25519 9f:2c:7a:41',
        status: 'active',
        inboundGrant: { services: [], budget: usd(0), needsApproval: true },
        outboundGrant: { services: ['contract-review'], budget: usd(4), needsApproval: true },
      },
    ],
    peerTasks: [],
    artifacts: [],
    messages: [],
    chiefTurnActive: false,
    lastSeq: 0,
  }
}

export interface GateAnswer {
  decision: ApprovalDecision
  words: string
}

/** One beat of the script: an event after a pause, or a gate that waits for the owner. */
export type ScriptStep = { wait: number; event: EventInput } | { gate: string }

const supervisor = { kind: 'supervisor' } as const
const chiefActor = { kind: 'chief' } as const
const gateway = { kind: 'gateway' } as const

const run = (id: string, taskId: string, bot: Bot, attempt = 1): Run => ({
  id,
  taskId,
  botId: bot.id,
  attempt,
  backend: bot.backend,
  state: 'starting',
  errorClass: null,
  step: null,
  usage: { costUsd: 0, tokens: 0 },
})

const artifact = (id: string, taskId: string, name: string, trust: Artifact['trust'] = 'own'): Artifact => ({
  id,
  taskId,
  name,
  trust,
})

export function* scenario(intent: string): Generator<ScriptStep, void, GateAnswer | undefined> {
  const task = (id: string, title: string, fields: Partial<Task>): Task => ({
    id,
    crewId: CREW_ID,
    rootId: ROOT_TASK_ID,
    parentId: ROOT_TASK_ID,
    // The origin is written once at the root and copied down.
    origin: { kind: 'owner', ref: 'goal_1' },
    assigneeBotId: null,
    peerId: null,
    title,
    intent,
    spec: '',
    doneWhen: [],
    authority: { tools: [], spendCap: usd(1), mayDelegate: false },
    dependsOn: [],
    state: 'queued',
    waitingOn: null,
    outcome: null,
    result: null,
    ...fields,
  })
  const step = (wait: number, event: EventInput): ScriptStep => ({ wait, event })
  const move = (
    wait: number,
    taskId: string,
    from: Task['state'],
    to: Task['state'],
    extra: Partial<Extract<EventInput, { type: 'task.state_changed' }>['payload']> = {},
    actor: EventInput['actor'] = supervisor,
  ) => step(wait, { type: 'task.state_changed', taskId, runId: null, actor, payload: { from, to, ...extra } })
  const say = (wait: number, from: 'owner' | 'chief', text: string) =>
    step(wait, {
      type: 'task.message_sent',
      taskId: ROOT_TASK_ID,
      runId: null,
      actor: { kind: from },
      payload: { from, text },
    })
  const turn = (wait: number, type: 'chief.turn_started' | 'chief.turn_ended') =>
    step(wait, { type, taskId: ROOT_TASK_ID, runId: null, actor: supervisor, payload: {} })
  const create = (wait: number, bot: Bot) =>
    step(wait, { type: 'bot.created', taskId: ROOT_TASK_ID, runId: null, actor: chiefActor, payload: { bot } })
  const plan = (wait: number, planned: Task) =>
    step(wait, { type: 'task.created', taskId: planned.id, runId: null, actor: chiefActor, payload: { task: planned } })
  const start = (wait: number, started: Run, resumedFrom?: string) =>
    step(wait, {
      type: 'run.started',
      taskId: started.taskId,
      runId: started.id,
      actor: supervisor,
      payload: { run: started, resumedFrom },
    })
  const output = (wait: number, of: Run, text: string, stepIndex?: number) =>
    step(wait, {
      type: 'run.output',
      taskId: of.taskId,
      runId: of.id,
      actor: { kind: 'bot', id: of.botId },
      payload: { text, step: stepIndex },
    })
  const tool = (wait: number, of: Run, name: string, summary: string) =>
    step(wait, {
      type: 'run.tool_called',
      taskId: of.taskId,
      runId: of.id,
      actor: { kind: 'bot', id: of.botId },
      payload: { tool: name, decision: 'allow', summary },
    })
  const usage = (wait: number, of: Run, costUsd: number, tokens: number) =>
    step(wait, { type: 'run.usage', taskId: of.taskId, runId: of.id, actor: gateway, payload: { costUsd, tokens } })
  const end = (wait: number, of: Run) =>
    step(wait, { type: 'run.ended', taskId: of.taskId, runId: of.id, actor: supervisor, payload: { errorClass: null } })

  // 1. The owner states the goal. It becomes a root task assigned to the Chief.
  yield step(0, {
    type: 'task.created',
    taskId: ROOT_TASK_ID,
    runId: null,
    actor: { kind: 'owner' },
    payload: {
      task: task(ROOT_TASK_ID, intent.length > 56 ? `${intent.slice(0, 55).trimEnd()}...` : intent, {
        parentId: null,
        assigneeBotId: CHIEF_ID,
        authority: { tools: [], spendCap: usd(10), mayDelegate: true },
      }),
    },
  })
  yield say(0, 'owner', intent)
  yield move(700, ROOT_TASK_ID, 'queued', 'running')

  // 2. The Chief's turn: create the bots the plan needs, then delegate with full contracts.
  yield turn(400, 'chief.turn_started')
  yield create(1500, scout)
  yield create(1000, ledger)
  yield create(1000, quill)
  yield plan(
    1000,
    task('task_2', 'Research the top three vendors', {
      assigneeBotId: scout.id,
      spec: 'Find three invoicing vendors that fit a 12-person studio. Out of scope: signing up for trials.',
      doneWhen: ['vendors.md exists', 'Every claim has a source link'],
      authority: { tools: ['web.search', 'web.fetch'], spendCap: usd(3), mayDelegate: false },
    }),
  )
  yield plan(
    400,
    task('task_3', "Pull last year's invoice volumes", {
      assigneeBotId: ledger.id,
      spec: 'Run the invoice-volumes workflow over the 12 monthly exports.',
      doneWhen: ['volumes.csv exists', 'All 12 months are present'],
      authority: { tools: ['files.read'], spendCap: usd(1), mayDelegate: false },
    }),
  )
  yield plan(
    400,
    task(DELEGATED_TASK_ID, 'Check the contract terms of the shortlist', {
      peerId: PEER_ID,
      spec: 'Ask Harbor Legal for a contract review of the shortlisted vendors. Share only vendors.md.',
      doneWhen: ['contract-notes.md received'],
      authority: { tools: ['delegate_to_peer'], spendCap: usd(4), mayDelegate: false },
      dependsOn: ['task_2'],
    }),
  )
  yield plan(
    400,
    task('task_5', 'Write the recommendation', {
      assigneeBotId: quill.id,
      spec: 'Recommend one vendor. Use the research, the volumes and the contract notes.',
      doneWhen: ['recommendation.md exists'],
      authority: { tools: ['artifacts.read', 'artifacts.write'], spendCap: usd(2), mayDelegate: false },
      dependsOn: ['task_2', 'task_3', DELEGATED_TASK_ID],
    }),
  )
  yield say(
    800,
    'chief',
    'Plan: Scout researches the top three vendors while Ledger pulls your invoice volumes. Harbor Legal checks the contract terms, then Quill writes the recommendation.',
  )
  yield move(400, ROOT_TASK_ID, 'running', 'waiting', { waitingOn: 'subtasks' }, chiefActor)
  yield turn(300, 'chief.turn_ended')

  // 3. Work. Scout and Ledger run side by side.
  const scoutRun = run('run_1', 'task_2', scout)
  const ledgerRun = run('run_2', 'task_3', ledger)
  yield move(1000, 'task_2', 'queued', 'running')
  yield start(100, scoutRun)
  yield move(500, 'task_3', 'queued', 'running')
  yield start(100, ledgerRun)
  yield tool(1100, scoutRun, 'web.search', 'invoicing software for small studios')
  yield output(900, ledgerRun, 'Read 12 monthly exports', 0)
  yield output(900, scoutRun, 'Shortlist so far: Billwise, Tally Cloud, Paperplane.')
  yield usage(100, scoutRun, 0.42, 21400)
  yield output(900, ledgerRun, 'Normalize currencies', 1)
  yield tool(700, scoutRun, 'web.fetch', 'billwise.example/pricing')

  // 4. One failure and its recovery: the sandbox dies, the Supervisor starts a second attempt on the same volume.
  yield step(1500, {
    type: 'run.lost',
    taskId: 'task_2',
    runId: scoutRun.id,
    actor: supervisor,
    payload: { reason: 'No heartbeat for 30 s. The sandbox is missing.' },
  })
  yield output(1200, ledgerRun, 'Check for missing months', 2)
  const scoutRetry = run('run_3', 'task_2', scout, 2)
  yield start(1300, scoutRetry, scoutRun.id)
  yield output(1200, ledgerRun, 'Write volumes.csv', 3)
  yield end(900, ledgerRun)
  yield move(100, 'task_3', 'running', 'completed', {
    result: '1,284 invoices last year, 107 a month on average.',
    artifacts: [artifact('art_1', 'task_3', 'volumes.csv')],
  })
  yield output(900, scoutRetry, 'Resumed the saved session. Nothing was sent outside before the loss.')
  yield tool(1200, scoutRetry, 'web.fetch', 'tallycloud.example/pricing')
  yield tool(1200, scoutRetry, 'web.fetch', 'paperplane.example/pricing')
  yield usage(800, scoutRetry, 0.31, 15800)
  yield end(500, scoutRetry)
  yield move(100, 'task_2', 'running', 'completed', {
    result: 'Three vendors compared, with sources.',
    artifacts: [artifact('art_2', 'task_2', 'vendors.md')],
  })

  // 5. One approval: the first delegation to a peer is an external send, so the Crew Gateway asks the owner.
  yield move(1200, DELEGATED_TASK_ID, 'queued', 'running')
  yield step(600, {
    type: 'approval.requested',
    taskId: DELEGATED_TASK_ID,
    runId: null,
    actor: gateway,
    payload: {
      approval: {
        id: APPROVAL_ID,
        taskId: DELEGATED_TASK_ID,
        runId: null,
        requestedBy: 'Crew Gateway',
        action: {
          type: 'delegate_to_peer',
          summary: 'Send a contract review to Harbor Legal',
          details: [
            { label: 'Service', value: 'contract-review' },
            { label: 'Shares', value: 'vendors.md' },
            { label: 'Budget', value: 'up to $4.00' },
          ],
        },
        riskClass: 'external_send',
        state: 'pending',
        decidedBy: null,
        words: null,
        scope: 'once',
      },
    },
  })
  yield move(
    200,
    DELEGATED_TASK_ID,
    'running',
    'waiting',
    { waitingOn: 'owner_approval', approvalId: APPROVAL_ID },
    gateway,
  )

  // Unknown is not approved: nothing moves until the owner decides.
  const answer = yield { gate: APPROVAL_ID }
  const approved = answer?.decision === 'approved'
  yield step(0, {
    type: 'approval.decided',
    taskId: DELEGATED_TASK_ID,
    runId: null,
    actor: { kind: 'owner' },
    payload: {
      approvalId: APPROVAL_ID,
      state: approved ? 'approved' : 'denied',
      words: answer?.words ?? '',
      scope: 'once',
    },
  })

  if (approved) {
    // 6. Delegation to the paired Crew over A2A, then its result comes back with a trust label.
    yield move(600, DELEGATED_TASK_ID, 'waiting', 'running', {}, gateway)
    yield step(900, {
      type: 'peer.task_sent',
      taskId: DELEGATED_TASK_ID,
      runId: null,
      actor: gateway,
      payload: { peerId: PEER_ID, remoteTaskId: 'harbor_task_88', service: 'contract-review' },
    })
    yield move(200, DELEGATED_TASK_ID, 'running', 'waiting', { waitingOn: 'peer' }, gateway)
    yield step(7500, {
      type: 'peer.result_received',
      taskId: DELEGATED_TASK_ID,
      runId: null,
      actor: { kind: 'peer', id: PEER_ID },
      payload: {
        peerId: PEER_ID,
        remoteTaskId: 'harbor_task_88',
        costUsd: 2.5,
        artifacts: [artifact('art_3', DELEGATED_TASK_ID, 'contract-notes.md', 'from_peer')],
      },
    })
    yield move(600, DELEGATED_TASK_ID, 'waiting', 'running', {}, gateway)
    yield move(400, DELEGATED_TASK_ID, 'running', 'completed', {
      result: 'Harbor Legal flagged an auto-renewal clause in the Billwise contract.',
    })
  } else {
    yield move(600, DELEGATED_TASK_ID, 'waiting', 'failed', { outcome: 'denied' }, gateway)
    yield turn(700, 'chief.turn_started')
    yield say(
      1400,
      'chief',
      'Understood. Nothing was sent to Harbor Legal. Quill will finish without the contract check and mark it as an open item.',
    )
    yield turn(300, 'chief.turn_ended')
  }

  // 7. The last piece of work, then the Chief reports the outcome.
  const quillRun = run('run_4', 'task_5', quill)
  yield move(1000, 'task_5', 'queued', 'running')
  yield start(100, quillRun)
  yield tool(
    1200,
    quillRun,
    'artifacts.read',
    approved ? 'vendors.md, volumes.csv, contract-notes.md' : 'vendors.md, volumes.csv',
  )
  yield output(1400, quillRun, 'Drafting: Tally Cloud fits 107 invoices a month at the lowest total cost.')
  yield tool(1300, quillRun, 'artifacts.write', 'recommendation.md')
  yield usage(300, quillRun, 0.38, 18900)
  yield end(500, quillRun)
  yield move(100, 'task_5', 'running', 'completed', {
    result: 'Recommendation written.',
    artifacts: [artifact('art_4', 'task_5', 'recommendation.md')],
  })

  yield turn(700, 'chief.turn_started')
  yield move(300, ROOT_TASK_ID, 'waiting', 'running', {}, chiefActor)
  const outcome = approved
    ? 'Done. Recommendation: Tally Cloud. Harbor Legal flagged an auto-renewal clause at Billwise. See recommendation.md.'
    : 'Done. Recommendation: Tally Cloud. Open item: the contract terms were not checked. See recommendation.md.'
  yield say(1500, 'chief', outcome)
  yield move(300, ROOT_TASK_ID, 'running', 'completed', { result: outcome }, chiefActor)
  yield turn(200, 'chief.turn_ended')
}
