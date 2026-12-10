// The Sandbox Provider interface (design 6.4).
// Resource limits and the network recipe are provider configuration, not part of each spec.

/** A bot's volume: its session files and workspace files, kept between runs. */
export interface VolumeRef {
  crew_id: string
  bot_id: string
  /** Provider-specific volume name. */
  name: string
}

export interface SandboxSpec {
  crew_id: string
  bot_id: string
  run_id: string
  image: string
  volume: VolumeRef
  /** Host directory holding run-spec.json, run-token and model-token, mounted read-only at /run/crew. */
  run_files_dir: string
  /** `gateways`: only the Model Gateway and sandbox listeners are reachable; `none`: no network (workspaces). */
  network: 'gateways' | 'none'
  /** Mount the vendor login directory; a workspace never gets it. */
  mount_login: boolean
  /**
   * Tests and diagnostics only, such as the end-to-end network probe: a command that replaces the image's default
   * command. Runs leave it unset and start the Agent Runner.
   */
  command?: string[]
}

export interface SandboxRef {
  /** Provider-specific sandbox id; stored as Run.sandbox_ref. */
  id: string
  crew_id: string
  bot_id: string
  run_id: string
}

/** `unknown` means the provider could not answer; the Supervisor never relaunches on it and asks again later. */
export type SandboxStatus = 'running' | 'exited' | 'missing' | 'unknown'

export interface SandboxProvider {
  ensureVolume(botId: string): Promise<VolumeRef>
  start(spec: SandboxSpec): Promise<SandboxRef>
  status(ref: SandboxRef): Promise<SandboxStatus>
  stop(ref: SandboxRef): Promise<void>
  /** For reconciliation. */
  list(crewId: string): Promise<SandboxRef[]>
}
