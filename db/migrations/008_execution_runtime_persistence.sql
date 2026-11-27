-- 008_execution_runtime_persistence.sql
-- Persist runtime state checkpoints, heartbeat/recovery metadata, and per-step real tool invocation traces.

ALTER TABLE executions ADD COLUMN runtime_state_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE executions ADD COLUMN last_heartbeat_at TEXT;
ALTER TABLE executions ADD COLUMN recovered_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS execution_step_invocations (
  id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  attempt_no INTEGER NOT NULL DEFAULT 1,
  tool_name TEXT NOT NULL,
  tool_input_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  output_json TEXT,
  evidence_id TEXT,
  error_code TEXT,
  error_message TEXT,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_step_invocations_exec ON execution_step_invocations(execution_id, started_at DESC);
