-- E9 Implementation Workbench: Configurable Business Acceptance Cases & Persisted Validation Runs
-- Enforces server-side release quality gate binding exact mapping/unit/rule/case/node config fingerprint.

CREATE TABLE IF NOT EXISTS e9_acceptance_cases (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  source_basis TEXT NOT NULL DEFAULT 'standard_yuan', -- 'standard_yuan' | 'mapped_raw' | 'live_readonly_sample'
  input_fields_json TEXT NOT NULL DEFAULT '{}',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  expected_status TEXT, -- 'pass' | 'needs_action' | 'unverified' | NULL
  expected_amount_yuan REAL,
  expected_hit_rule_codes_json TEXT NOT NULL DEFAULT '[]',
  expected_not_hit_rule_codes_json TEXT NOT NULL DEFAULT '[]',
  expected_rule_statuses_json TEXT NOT NULL DEFAULT '{}',
  expected_contract_status TEXT, -- 'pass' | 'warning' | 'unverified' | NULL
  expected_contract_exceeded_yuan REAL,
  required INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  origin TEXT NOT NULL DEFAULT 'consultant', -- 'auto_template' | 'consultant'
  case_version INTEGER NOT NULL DEFAULT 1,
  rule_basis_hash TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_e9_acc_cases_wf ON e9_acceptance_cases(workflow_id, enabled);

CREATE TABLE IF NOT EXISTS e9_validation_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  config_fingerprint TEXT NOT NULL,
  mapping_version TEXT NOT NULL DEFAULT '',
  mapping_hash TEXT NOT NULL DEFAULT '',
  rule_version TEXT NOT NULL DEFAULT '',
  rule_hash TEXT NOT NULL DEFAULT '',
  cases_hash TEXT NOT NULL DEFAULT '',
  evaluator_version TEXT NOT NULL,
  total_cases INTEGER NOT NULL DEFAULT 0,
  required_cases INTEGER NOT NULL DEFAULT 0,
  passed_cases INTEGER NOT NULL DEFAULT 0,
  failed_cases INTEGER NOT NULL DEFAULT 0,
  overall_gate_status TEXT NOT NULL, -- 'passed' | 'blocked'
  blocking_reasons_json TEXT NOT NULL DEFAULT '[]',
  missing_prod_sources_json TEXT NOT NULL DEFAULT '[]',
  results_json TEXT NOT NULL DEFAULT '[]',
  executed_by TEXT NOT NULL,
  executed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_e9_val_runs_wf ON e9_validation_runs(workflow_id, executed_at DESC);
