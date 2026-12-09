// A RunSpec for the backend's tests, with no secret in it.
import type { RunSpec } from '@crew/contracts'

export function runSpec(overrides: Partial<RunSpec> = {}): RunSpec {
  return {
    crew_id: 'crew_1',
    bot_id: 'bot_1',
    task_id: 'task_1',
    run_id: 'run_1',
    attempt: 1,
    incarnation: 'inc_1',
    backend: 'claude-code',
    model: 'claude-sonnet-4-6',
    brief: {
      title: 'Compare two vendors',
      intent: 'Compare vendor A and vendor B on price.\n  Keep "quotes" and ünïcödé exactly, with trailing spaces.  ',
      spec: 'Read both vendor pages and write a short comparison table.',
      inputs: [{ artifact_id: 'art_input_1' }],
      done_when: [
        { check: 'artifact_exists', name: 'comparison.md' },
        { check: 'statement', text: 'The table lists both prices.' },
      ],
      authority: { tools: ['web.fetch', 'artifact.write'], token_cap: 200_000, may_delegate: false },
    },
    volume_ref: 'vol_1',
    workspace_path: '/bot/workspace',
    model_gateway_url: 'http://model-gateway:4402',
    tool_gateway_url: 'http://sandbox-gateway:4401',
    max_turns: 12,
    resume_session: null,
    ...overrides,
  }
}
