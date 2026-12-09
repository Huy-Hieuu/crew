CREATE TABLE crews (
  id TEXT PRIMARY KEY,
  crew_id TEXT NOT NULL,
  name TEXT NOT NULL,
  owner TEXT NOT NULL,
  concurrency_cap INTEGER NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE bots (
  id TEXT PRIMARY KEY,
  crew_id TEXT NOT NULL,
  role TEXT NOT NULL,
  name TEXT NOT NULL,
  mission TEXT NOT NULL,
  backend TEXT NOT NULL,
  model TEXT NOT NULL,
  permission_profile TEXT NOT NULL,
  volume_ref TEXT NOT NULL,
  status TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  crew_id TEXT NOT NULL,
  root_id TEXT NOT NULL,
  parent_id TEXT REFERENCES tasks (id),
  origin_kind TEXT NOT NULL,
  origin_ref TEXT NOT NULL,
  assignee_bot_id TEXT NOT NULL REFERENCES bots (id),
  title TEXT NOT NULL,
  intent TEXT NOT NULL,
  spec TEXT NOT NULL,
  inputs TEXT NOT NULL,
  done_when TEXT NOT NULL,
  authority TEXT NOT NULL,
  depends_on TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL,
  waiting_on TEXT,
  outcome TEXT,
  result TEXT,
  trace_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX tasks_by_created ON tasks (created_at, id);

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  crew_id TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks (id),
  attempt INTEGER NOT NULL,
  incarnation TEXT NOT NULL,
  backend TEXT NOT NULL,
  session_ref TEXT,
  sandbox_ref TEXT,
  workspace_ref TEXT,
  state TEXT NOT NULL,
  last_heartbeat_at INTEGER,
  usage TEXT NOT NULL,
  error_class TEXT,
  created_at INTEGER NOT NULL,
  ended_at INTEGER,
  UNIQUE (task_id, attempt)
);

CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  crew_id TEXT NOT NULL,
  task_id TEXT,
  run_id TEXT,
  type TEXT NOT NULL,
  actor TEXT NOT NULL,
  payload TEXT NOT NULL,
  trace_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  at INTEGER NOT NULL
);
CREATE INDEX events_by_task ON events (task_id, seq);

CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,
  crew_id TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks (id),
  run_id TEXT NOT NULL,
  name TEXT NOT NULL,
  media_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_ref TEXT NOT NULL,
  trust TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (task_id, name)
);

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  crew_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  run_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL,
  lease_owner TEXT,
  lease_until INTEGER,
  last_error TEXT,
  failed_at INTEGER,
  dedupe_key TEXT UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE INDEX jobs_due ON jobs (run_at) WHERE failed_at IS NULL;

CREATE TABLE model_calls (
  id TEXT PRIMARY KEY,
  crew_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  capability TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  status INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER,
  cost_usd REAL,
  cache_hit INTEGER NOT NULL,
  offered_tools TEXT NOT NULL
);
CREATE INDEX model_calls_by_run ON model_calls (run_id, started_at);
