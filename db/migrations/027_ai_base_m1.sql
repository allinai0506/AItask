-- M1: Universal Enterprise AI Base Foundation (Unified AI/MCP Gateway, MCP Tool Registry, B/S Sidecar HITL Proposals)

CREATE TABLE IF NOT EXISTS ai_gateway_policy (
  id TEXT PRIMARY KEY,
  gateway_mode TEXT NOT NULL DEFAULT 'direct',
  gateway_base_url TEXT NOT NULL DEFAULT '',
  pii_redaction_enabled INTEGER NOT NULL DEFAULT 1,
  rpm_limit_per_user INTEGER NOT NULL DEFAULT 60,
  daily_token_quota INTEGER NOT NULL DEFAULT 200000,
  fail_closed_on_gateway_error INTEGER NOT NULL DEFAULT 1,
  allowed_mcp_origins_json TEXT NOT NULL DEFAULT '[]',
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mcp_tools (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'haflow_hub',
  connector_id TEXT,
  http_method TEXT NOT NULL DEFAULT 'GET',
  endpoint_url TEXT NOT NULL DEFAULT '',
  access_mode TEXT NOT NULL DEFAULT 'read',
  required_permission TEXT NOT NULL DEFAULT 'workitem:read',
  input_schema_json TEXT NOT NULL DEFAULT '{"type":"object","properties":{}}',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mcp_tools_source ON mcp_tools (source_type, enabled);

CREATE TABLE IF NOT EXISTS hitl_action_proposals (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL DEFAULT 'bs_extension',
  action_type TEXT NOT NULL,
  target_system TEXT NOT NULL,
  page_url TEXT NOT NULL DEFAULT '',
  target_selector TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  risk_level TEXT NOT NULL DEFAULT 'high',
  status TEXT NOT NULL DEFAULT 'pending_confirmation',
  requester_id TEXT NOT NULL,
  requester_name TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  decision_note TEXT,
  linked_work_item_id TEXT,
  evidence_id TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_hitl_proposals_status ON hitl_action_proposals (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_hitl_proposals_requester ON hitl_action_proposals (requester_id, created_at DESC);
