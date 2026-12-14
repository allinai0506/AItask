-- Migration 029: AI Base Stage 3 (M3)
-- M3.1 Group Multi-Tenant Subsidiaries, OpenFGA-Compatible ReBAC Tuples & HR Lifecycle Revocation Log
-- M3.2 OpenTelemetry Stage Latency Spans & Automated CI Quality Gate Runs (RAGAS / Canary / Obsolete / Metric Regression)

CREATE TABLE IF NOT EXISTS enterprise_subsidiaries (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  parent_tenant_id TEXT NOT NULL DEFAULT 'org-root',
  isolation_mode TEXT NOT NULL DEFAULT 'strict_tenant',
  openfga_store_id TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rebac_relation_tuples (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  relation TEXT NOT NULL,
  object_ref TEXT NOT NULL,
  effect TEXT NOT NULL DEFAULT 'allow',
  status TEXT NOT NULL DEFAULT 'active',
  expires_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_rebac_subject ON rebac_relation_tuples(subject, status);
CREATE INDEX IF NOT EXISTS idx_rebac_object ON rebac_relation_tuples(object_ref, tenant_id, status);

CREATE TABLE IF NOT EXISTS hr_lifecycle_revocations (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  from_department_id TEXT,
  to_department_id TEXT,
  sessions_revoked INTEGER NOT NULL DEFAULT 0,
  tuples_revoked INTEGER NOT NULL DEFAULT 0,
  delegations_revoked INTEGER NOT NULL DEFAULT 0,
  rbac_version_after INTEGER NOT NULL DEFAULT 0,
  elapsed_ms INTEGER NOT NULL DEFAULT 0,
  triggered_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_hr_revocations_created ON hr_lifecycle_revocations(created_at DESC);

CREATE TABLE IF NOT EXISTS otel_trace_spans (
  span_id TEXT PRIMARY KEY,
  trace_id TEXT NOT NULL,
  stage TEXT NOT NULL,
  operation TEXT NOT NULL,
  status_code TEXT NOT NULL DEFAULT 'OK',
  duration_ms REAL NOT NULL DEFAULT 0,
  attributes_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_otel_spans_stage_created ON otel_trace_spans(stage, created_at DESC);

CREATE TABLE IF NOT EXISTS quality_gate_runs (
  id TEXT PRIMARY KEY,
  trigger_source TEXT NOT NULL DEFAULT 'manual',
  passed INTEGER NOT NULL DEFAULT 0,
  ragas_faithfulness REAL NOT NULL DEFAULT 0,
  ragas_context_precision REAL NOT NULL DEFAULT 0,
  ragas_answer_relevancy REAL NOT NULL DEFAULT 0,
  canary_leaks INTEGER NOT NULL DEFAULT 0,
  obsolete_recalls INTEGER NOT NULL DEFAULT 0,
  metric_regressions INTEGER NOT NULL DEFAULT 0,
  retrieval_p95_ms REAL NOT NULL DEFAULT 0,
  report_json TEXT NOT NULL DEFAULT '{}',
  triggered_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_quality_gate_created ON quality_gate_runs(created_at DESC);
