-- Migration 002: Low-Code Workflows, Connector Observability & Cross-System Transaction Consistency

CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT '草稿',
  trigger_type TEXT NOT NULL DEFAULT 'webhook',
  source_connector_id TEXT NOT NULL,
  target_connector_id TEXT NOT NULL,
  nodes_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  workflow_name TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT NOT NULL,
  input_payload_json TEXT NOT NULL,
  output_payload_json TEXT,
  node_logs_json TEXT NOT NULL,
  error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_wf ON workflow_runs(workflow_id);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT PRIMARY KEY,
  operation TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transaction_journal (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL,
  operation TEXT NOT NULL,
  source_system TEXT NOT NULL,
  target_system TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  status TEXT NOT NULL,
  retry_count INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 3,
  compensation_action TEXT,
  error_detail TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tx_journal_status ON transaction_journal(status);
CREATE INDEX IF NOT EXISTS idx_tx_journal_idem ON transaction_journal(idempotency_key);
