-- Migration 037: Skill Evaluation, Historical Replay & Continuous Evolution Loop
-- Phase 4: Immutable custom skill version snapshots & rollback, reusable golden eval cases,
-- evaluation/replay run reports with regression diffs, and execution traces with human feedback.

CREATE TABLE IF NOT EXISTS custom_skill_versions (
  id TEXT PRIMARY KEY,
  skill_id TEXT NOT NULL,
  skill_name TEXT NOT NULL,
  version TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  change_summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_custom_skill_versions_skill
  ON custom_skill_versions(skill_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_custom_skill_versions_name
  ON custom_skill_versions(skill_name, created_at DESC);

CREATE TABLE IF NOT EXISTS skill_eval_cases (
  id TEXT PRIMARY KEY,
  skill_name TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  input_json TEXT NOT NULL DEFAULT '{}',
  expected_status TEXT NOT NULL DEFAULT 'succeeded',
  expected_keywords_json TEXT NOT NULL DEFAULT '[]',
  forbidden_keywords_json TEXT NOT NULL DEFAULT '[]',
  min_evidence_count INTEGER NOT NULL DEFAULT 0,
  source_origin TEXT NOT NULL DEFAULT 'manual',
  source_trace_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_skill_eval_cases_skill
  ON skill_eval_cases(skill_name, enabled, updated_at DESC);

CREATE TABLE IF NOT EXISTS skill_eval_runs (
  id TEXT PRIMARY KEY,
  skill_name TEXT NOT NULL,
  skill_version TEXT NOT NULL DEFAULT 'v1.0',
  run_mode TEXT NOT NULL DEFAULT 'eval_suite',
  baseline_run_id TEXT,
  total_cases INTEGER NOT NULL DEFAULT 0,
  passed_cases INTEGER NOT NULL DEFAULT 0,
  failed_cases INTEGER NOT NULL DEFAULT 0,
  pass_rate REAL NOT NULL DEFAULT 0,
  avg_duration_ms REAL NOT NULL DEFAULT 0,
  avg_evidence_count REAL NOT NULL DEFAULT 0,
  regression_count INTEGER NOT NULL DEFAULT 0,
  improvement_count INTEGER NOT NULL DEFAULT 0,
  min_pass_rate REAL NOT NULL DEFAULT 0.8,
  passed_gate INTEGER NOT NULL DEFAULT 0,
  summary_json TEXT NOT NULL DEFAULT '{}',
  case_results_json TEXT NOT NULL DEFAULT '[]',
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_skill_eval_runs_skill
  ON skill_eval_runs(skill_name, created_at DESC);

CREATE TABLE IF NOT EXISTS skill_execution_traces (
  id TEXT PRIMARY KEY,
  skill_name TEXT NOT NULL,
  skill_version TEXT NOT NULL DEFAULT 'builtin',
  channel TEXT NOT NULL DEFAULT 'runtime',
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  role_code TEXT NOT NULL DEFAULT 'MEMBER',
  input_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  evidence_count INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  feedback_label TEXT,
  feedback_note TEXT NOT NULL DEFAULT '',
  feedback_by TEXT,
  feedback_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_skill_execution_traces_skill
  ON skill_execution_traces(skill_name, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_skill_execution_traces_feedback
  ON skill_execution_traces(feedback_label, created_at DESC);
