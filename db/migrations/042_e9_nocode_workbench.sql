-- 042_e9_nocode_workbench.sql
-- HAFlow 泛微 E9 零代码实施工作台（复用 config_assets、weaver_oa_field_mappings 与既有审计链路）
-- 严格遵守私有化部署与只读核验边界：不增设 SaaS 租户、不新建第二套配置中心或规则引擎。

CREATE TABLE IF NOT EXISTS e9_global_control (
  id TEXT PRIMARY KEY,
  kill_switch_enabled INTEGER NOT NULL DEFAULT 0,
  kill_switch_reason TEXT NOT NULL DEFAULT '',
  kill_switch_updated_by TEXT NOT NULL DEFAULT 'system',
  kill_switch_updated_at TEXT NOT NULL,
  active_loader_version TEXT NOT NULL DEFAULT '2.0.0',
  protocol_version TEXT NOT NULL DEFAULT '2.0',
  config_epoch INTEGER NOT NULL DEFAULT 1,
  legacy_fallback_allowed INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO e9_global_control (
  id, kill_switch_enabled, kill_switch_reason, kill_switch_updated_by,
  kill_switch_updated_at, active_loader_version, protocol_version, config_epoch,
  legacy_fallback_allowed, updated_at
) VALUES (
  'default', 0, '', 'system',
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), '2.0.0', '2.0', 1,
  0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
);

CREATE TABLE IF NOT EXISTS e9_capability_diagnostics (
  id TEXT PRIMARY KEY,
  overall_status TEXT NOT NULL,
  checks_json TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  is_live_site INTEGER NOT NULL DEFAULT 0,
  executed_by TEXT NOT NULL,
  executed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS e9_inventory_scan_checkpoints (
  id TEXT PRIMARY KEY,
  source_mode TEXT NOT NULL,
  status TEXT NOT NULL,
  page_cursor INTEGER NOT NULL DEFAULT 1,
  page_size INTEGER NOT NULL DEFAULT 50,
  scanned_count INTEGER NOT NULL DEFAULT 0,
  dedup_count INTEGER NOT NULL DEFAULT 0,
  reported_total INTEGER,
  has_authoritative_baseline INTEGER NOT NULL DEFAULT 0,
  error_message TEXT NOT NULL DEFAULT '',
  started_by TEXT NOT NULL,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS e9_workflow_inventory (
  workflow_id TEXT PRIMARY KEY,
  workflow_name TEXT NOT NULL DEFAULT '',
  category_name TEXT NOT NULL DEFAULT '',
  form_id TEXT NOT NULL DEFAULT '',
  is_bill TEXT NOT NULL DEFAULT '',
  e9_status TEXT NOT NULL DEFAULT 'active',
  discovery_source TEXT NOT NULL DEFAULT 'manifest_import',
  instance_count INTEGER,
  last_instance_at TEXT,
  owner_id TEXT NOT NULL DEFAULT '',
  owner_name TEXT NOT NULL DEFAULT '',
  scope_departments_json TEXT NOT NULL DEFAULT '[]',
  group_id TEXT NOT NULL DEFAULT '',
  template_asset_id TEXT,
  draft_process_asset_id TEXT,
  draft_mapping_asset_id TEXT,
  draft_rule_asset_id TEXT,
  schema_fingerprint TEXT NOT NULL DEFAULT '',
  fields_snapshot_json TEXT NOT NULL DEFAULT '[]',
  nodes_snapshot_json TEXT NOT NULL DEFAULT '[]',
  drift_status TEXT NOT NULL DEFAULT 'none',
  drift_details_json TEXT NOT NULL DEFAULT '[]',
  validation_status TEXT NOT NULL DEFAULT 'pending',
  publish_status TEXT NOT NULL DEFAULT 'unconfigured',
  exception_reason TEXT NOT NULL DEFAULT '',
  next_step_hint TEXT NOT NULL DEFAULT '',
  reconciliation_key TEXT NOT NULL DEFAULT '',
  last_seen_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_e9_inventory_form_id ON e9_workflow_inventory(form_id);
CREATE INDEX IF NOT EXISTS idx_e9_inventory_status ON e9_workflow_inventory(publish_status, drift_status);
CREATE INDEX IF NOT EXISTS idx_e9_inventory_group ON e9_workflow_inventory(group_id);

CREATE TABLE IF NOT EXISTS e9_workflow_active_bindings (
  workflow_id TEXT PRIMARY KEY,
  batch_id TEXT,
  process_asset_id TEXT NOT NULL,
  process_version TEXT NOT NULL,
  process_content_hash TEXT NOT NULL,
  mapping_asset_id TEXT NOT NULL,
  mapping_version TEXT NOT NULL,
  mapping_content_hash TEXT NOT NULL,
  rule_asset_id TEXT,
  rule_version TEXT,
  rule_content_hash TEXT,
  execution_policy_asset_id TEXT,
  execution_policy_version TEXT,
  knowledge_policy_asset_id TEXT,
  knowledge_policy_version TEXT,
  snapshot_id TEXT NOT NULL,
  dependency_graph_hash TEXT NOT NULL,
  validation_hash TEXT NOT NULL,
  schema_fingerprint TEXT NOT NULL DEFAULT '',
  allowed_fields_json TEXT NOT NULL DEFAULT '[]',
  gray_scope_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active',
  stop_reason TEXT NOT NULL DEFAULT '',
  is_first_release INTEGER NOT NULL DEFAULT 1,
  prior_binding_json TEXT,
  published_by TEXT NOT NULL,
  published_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS e9_workflow_batches (
  id TEXT PRIMARY KEY,
  batch_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  idempotency_key TEXT,
  target_workflow_ids_json TEXT NOT NULL DEFAULT '[]',
  frozen_manifest_json TEXT NOT NULL DEFAULT '[]',
  gray_scope_json TEXT NOT NULL DEFAULT '{}',
  prior_bindings_snapshot_json TEXT NOT NULL DEFAULT '{}',
  confirmation_notes TEXT NOT NULL DEFAULT '',
  validation_summary_json TEXT NOT NULL DEFAULT '{}',
  config_epoch_at_freeze INTEGER NOT NULL DEFAULT 1,
  concurrency_token TEXT NOT NULL DEFAULT '',
  failure_reason TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  frozen_at TEXT,
  published_by TEXT,
  published_at TEXT,
  rolled_back_by TEXT,
  rolled_back_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_e9_batches_idempotency ON e9_workflow_batches(idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS e9_legacy_mapping_migrations (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  backup_json TEXT NOT NULL,
  migrated_items_json TEXT NOT NULL,
  skipped_items_json TEXT NOT NULL,
  executed_by TEXT NOT NULL,
  executed_at TEXT NOT NULL,
  rolled_back_by TEXT,
  rolled_back_at TEXT
);

CREATE TABLE IF NOT EXISTS e9_dry_run_records (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  batch_id TEXT,
  mode TEXT NOT NULL,
  sample_label TEXT NOT NULL DEFAULT '',
  candidate_version TEXT NOT NULL DEFAULT '',
  live_version TEXT,
  overall_status TEXT NOT NULL,
  llm_status TEXT NOT NULL DEFAULT 'unverified_not_configured',
  diff_json TEXT NOT NULL,
  result_json TEXT NOT NULL,
  executed_by TEXT NOT NULL,
  executed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_e9_dry_run_workflow ON e9_dry_run_records(workflow_id, executed_at DESC);
