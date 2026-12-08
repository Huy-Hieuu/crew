export const schema = `
CREATE TABLE IF NOT EXISTS task (
  id TEXT PRIMARY KEY, state TEXT NOT NULL, waiting_on TEXT,
  version INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS event (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, type TEXT NOT NULL,
  payload TEXT NOT NULL, idempotency_key TEXT UNIQUE, at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS job (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL, run_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, lease_owner TEXT, lease_until INTEGER, dedupe_key TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS job_due ON job(run_at, lease_until);
CREATE TABLE IF NOT EXISTS effect (
  task_id TEXT NOT NULL, step INTEGER NOT NULL, writes INTEGER NOT NULL,
  PRIMARY KEY (task_id, step)
);
CREATE TABLE IF NOT EXISTS dead_job (id INTEGER PRIMARY KEY, payload TEXT NOT NULL, error TEXT NOT NULL);
-- Independent mutation audit for the trial's no-row-change-without-an-event check.
CREATE TABLE IF NOT EXISTS row_change (
  id TEXT NOT NULL, state TEXT NOT NULL, waiting_on TEXT,
  version INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS task_insert AFTER INSERT ON task BEGIN
  INSERT INTO row_change VALUES (new.id, new.state, new.waiting_on, new.version, new.updated_at);
END;
CREATE TRIGGER IF NOT EXISTS task_update AFTER UPDATE ON task BEGIN
  INSERT INTO row_change VALUES (new.id, new.state, new.waiting_on, new.version, new.updated_at);
END;
CREATE TRIGGER IF NOT EXISTS event_no_update BEFORE UPDATE ON event BEGIN
  SELECT RAISE(ABORT, 'append-only event');
END;
CREATE TRIGGER IF NOT EXISTS event_no_delete BEFORE DELETE ON event BEGIN
  SELECT RAISE(ABORT, 'append-only event');
END;
`
