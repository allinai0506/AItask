-- Migration 035: Unified Electronic Fence & Formal Approval Delegation Grants
-- Phase 2: Bounded, revocable, auditable delegation grants + append-only fence decision logs + delegated execution ledger.

CREATE TABLE IF NOT EXISTS approval_delegation_grants (
  id TEXT PRIMARY KEY,
  grantor_user_id TEXT NOT NULL,
  agent_id TEXT NOT NULL DEFAULT 'personal-approval-agent',
  grant_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  allowed_target_kinds_json TEXT NOT NULL DEFAULT '["work_acceptance"]',
  allowed_system_keys_json TEXT NOT NULL DEFAULT '[]',
  allowed_process_codes_json TEXT NOT NULL DEFAULT '[]',
  allowed_decisions_json TEXT NOT NULL DEFAULT '["approve"]',
  max_amount_wan REAL NOT NULL DEFAULT 0,
  max_daily_actions INTEGER NOT NULL DEFAULT 20,
  max_daily_amount_wan REAL NOT NULL DEFAULT 50,
  require_evidence_count INTEGER NOT NULL DEFAULT 1,
  min_confidence REAL NOT NULL DEFAULT 0.85,
  require_zero_risk_flags INTEGER NOT NULL DEFAULT 1,
  valid_from TEXT NOT NULL,
  valid_until TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by TEXT,
  revoke_reason TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_delegation_grants_grantor_status
  ON approval_delegation_grants(grantor_user_id, status, valid_until DESC);

CREATE TABLE IF NOT EXISTS fence_decision_logs (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  role_code TEXT NOT NULL,
  grant_id TEXT,
  action_name TEXT NOT NULL,
  target_kind TEXT,
  target_id TEXT,
  amount_wan REAL,
  outcome TEXT NOT NULL,
  risk_level TEXT NOT NULL,
  triggered_rules_json TEXT NOT NULL DEFAULT '[]',
  evidence_refs_json TEXT NOT NULL DEFAULT '[]',
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fence_logs_actor_time
  ON fence_decision_logs(actor_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_fence_logs_grant_time
  ON fence_decision_logs(grant_id, created_at DESC);

-- Append-only integrity protection (matches 007_audit_security_append_only.sql)
CREATE TRIGGER IF NOT EXISTS trg_fence_decision_logs_no_update
BEFORE UPDATE ON fence_decision_logs
BEGIN
  SELECT RAISE(ABORT, 'fence_decision_logs is append-only: UPDATE is forbidden');
END;

CREATE TRIGGER IF NOT EXISTS trg_fence_decision_logs_no_delete
BEFORE DELETE ON fence_decision_logs
BEGIN
  SELECT RAISE(ABORT, 'fence_decision_logs is append-only: DELETE is forbidden');
END;

CREATE TABLE IF NOT EXISTS delegated_approval_executions (
  id TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL,
  grantor_user_id TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  decision TEXT NOT NULL,
  amount_wan REAL,
  confidence REAL,
  evidence_count INTEGER NOT NULL DEFAULT 0,
  fence_log_id TEXT,
  execution_status TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT '{}',
  executed_at TEXT NOT NULL,
  executed_date TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_delegated_exec_grant_date
  ON delegated_approval_executions(grant_id, executed_date, execution_status);

CREATE INDEX IF NOT EXISTS idx_delegated_exec_grantor_time
  ON delegated_approval_executions(grantor_user_id, executed_at DESC);
