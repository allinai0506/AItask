-- Migration 028: AI Base Stage 2 (M2)
-- M2.1 Isolated Python Computation Sandbox runs
-- M2.2 Read-only Analytical Snapshot & Light Semantic Layer (Cube-Core / Git rule aligned)
-- M2.3 Hybrid Document Retrieval (SHA-256 version dedup + BBox traceability + structured wide table)
-- M2.4 C/S Desktop Hybrid Agent Pilot (UFO² UIA/Win32 compiled scripts + delivery tiers)

CREATE TABLE IF NOT EXISTS ai_sandbox_runs (
  id TEXT PRIMARY KEY,
  driver TEXT NOT NULL DEFAULT 'local_isolated_python',
  task_type TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  result_json TEXT NOT NULL DEFAULT '{}',
  chart_spec_json TEXT NOT NULL DEFAULT '{}',
  error_message TEXT,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_sandbox_runs_created ON ai_sandbox_runs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_sandbox_runs_actor ON ai_sandbox_runs(actor_id, created_at DESC);

CREATE TABLE IF NOT EXISTS semantic_metrics (
  id TEXT PRIMARY KEY,
  metric_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  cube_name TEXT NOT NULL DEFAULT 'WorkItemsCube',
  version TEXT NOT NULL DEFAULT 'v1.0.0',
  git_rule_ref TEXT NOT NULL DEFAULT 'rules/metrics/default.yml',
  formula_desc TEXT NOT NULL,
  aggregation_type TEXT NOT NULL,
  allowed_dimensions_json TEXT NOT NULL DEFAULT '["department_name","status","priority","source_system"]',
  unit TEXT NOT NULL DEFAULT '',
  owner_dept TEXT NOT NULL DEFAULT '企管部',
  status TEXT NOT NULL DEFAULT 'active',
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS analytics_ro_workitems_snapshot (
  work_item_id TEXT PRIMARY KEY,
  sync_batch_id TEXT NOT NULL,
  synced_at TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  priority TEXT NOT NULL,
  department_id TEXT NOT NULL,
  department_name TEXT NOT NULL,
  project_id TEXT,
  project_name TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  source_system TEXT NOT NULL,
  business_value_category TEXT NOT NULL,
  confidentiality_level TEXT NOT NULL DEFAULT 'public',
  effort_points REAL NOT NULL DEFAULT 0,
  is_overdue INTEGER NOT NULL DEFAULT 0,
  is_completed INTEGER NOT NULL DEFAULT 0,
  is_blocked INTEGER NOT NULL DEFAULT 0,
  active_risk_count INTEGER NOT NULL DEFAULT 0,
  high_risk_count INTEGER NOT NULL DEFAULT 0,
  start_date TEXT NOT NULL DEFAULT '',
  due_date TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_ro_snap_dept ON analytics_ro_workitems_snapshot(department_id);
CREATE INDEX IF NOT EXISTS idx_ro_snap_status ON analytics_ro_workitems_snapshot(status);

CREATE TABLE IF NOT EXISTS analytics_ro_sync_log (
  id TEXT PRIMARY KEY,
  engine TEXT NOT NULL DEFAULT 'sqlite_ro_mirror',
  row_count INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  triggered_by TEXT NOT NULL,
  synced_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS hybrid_rag_chunks (
  id TEXT PRIMARY KEY,
  doc_key TEXT NOT NULL,
  title TEXT NOT NULL,
  version TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  department_id TEXT,
  confidentiality_level TEXT NOT NULL DEFAULT 'public',
  parser_engine TEXT NOT NULL DEFAULT 'docling_bbox_compat',
  page_num INTEGER NOT NULL DEFAULT 1,
  bbox_json TEXT NOT NULL DEFAULT '[0,0,1000,1000]',
  chunk_index INTEGER NOT NULL DEFAULT 0,
  chunk_text TEXT NOT NULL,
  tokens_json TEXT NOT NULL DEFAULT '[]',
  vector_json TEXT NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_hybrid_rag_active ON hybrid_rag_chunks(status, doc_key);
CREATE INDEX IF NOT EXISTS idx_hybrid_rag_sha ON hybrid_rag_chunks(doc_key, sha256);

CREATE TABLE IF NOT EXISTS hybrid_rag_wide_rows (
  id TEXT PRIMARY KEY,
  doc_key TEXT NOT NULL,
  doc_title TEXT NOT NULL,
  version TEXT NOT NULL,
  chunk_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_name TEXT NOT NULL,
  metric_key TEXT NOT NULL,
  metric_value REAL NOT NULL,
  unit TEXT NOT NULL DEFAULT '',
  period TEXT NOT NULL DEFAULT '',
  department_id TEXT,
  confidentiality_level TEXT NOT NULL DEFAULT 'public',
  source_page INTEGER NOT NULL DEFAULT 1,
  bbox_json TEXT NOT NULL DEFAULT '[0,0,1000,1000]',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_hybrid_wide_metric ON hybrid_rag_wide_rows(metric_key, entity_type);
CREATE INDEX IF NOT EXISTS idx_hybrid_wide_doc ON hybrid_rag_wide_rows(doc_key);

CREATE TABLE IF NOT EXISTS cs_desktop_scripts (
  id TEXT PRIMARY KEY,
  app_name TEXT NOT NULL,
  app_kind TEXT NOT NULL,
  delivery_tier TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  uia_steps_json TEXT NOT NULL DEFAULT '[]',
  visual_fallback_model TEXT NOT NULL DEFAULT 'omniparser_icon_detect_v3_mit',
  version TEXT NOT NULL DEFAULT 'v1.0.0',
  hitl_enforced INTEGER NOT NULL DEFAULT 1,
  run_count INTEGER NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
