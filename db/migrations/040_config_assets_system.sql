-- Migration 040: Unified Configuration Assetization, Versioning, Dependency Graph,
-- 5-Layer Validation Runs, Runtime Execution Snapshots & Cross-Customer Packages.
-- Reuses existing domain tables (skills, workflows, weaver_oa_field_mappings, knowledge, etc.)
-- as a thin, non-invasive management layer with zero duplicate execution/audit engines.

CREATE TABLE IF NOT EXISTS config_assets (
  asset_id TEXT PRIMARY KEY,
  asset_type TEXT NOT NULL CHECK (
    asset_type IN (
      'workflow_template',
      'process_config',
      'field_mapping',
      'business_rule',
      'rule_bundle',
      'skill',
      'knowledge_policy',
      'connector_config',
      'execution_policy',
      'permission_policy',
      'acceptance_rule'
    )
  ),
  asset_key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  scope_tier TEXT NOT NULL DEFAULT 'customer_specific' CHECK (
    scope_tier IN ('platform_common', 'industry_template', 'customer_specific')
  ),
  tenant_key TEXT NOT NULL DEFAULT 'default',
  owner TEXT NOT NULL DEFAULT 'system',
  category TEXT NOT NULL DEFAULT '通用配置',
  tags_json TEXT NOT NULL DEFAULT '[]',
  compatibility_json TEXT NOT NULL DEFAULT '{}',
  parameters_json TEXT NOT NULL DEFAULT '[]',
  parameter_bindings_json TEXT NOT NULL DEFAULT '{}',
  source_table TEXT,
  source_ref_id TEXT,
  current_version TEXT NOT NULL DEFAULT 'v1.0.0',
  published_version TEXT,
  content_json TEXT NOT NULL DEFAULT '{}',
  content_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'validated', 'published', 'deprecated')
  ),
  is_template INTEGER NOT NULL DEFAULT 0,
  origin_package_id TEXT,
  origin_template_id TEXT,
  origin_template_version TEXT,
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_by TEXT NOT NULL DEFAULT 'system',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  published_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_config_assets_scope_key
  ON config_assets(tenant_key, asset_type, asset_key);

CREATE INDEX IF NOT EXISTS idx_config_assets_type_status
  ON config_assets(asset_type, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_config_assets_scope_tier
  ON config_assets(scope_tier, is_template, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_config_assets_source_ref
  ON config_assets(source_table, source_ref_id);

CREATE TABLE IF NOT EXISTS config_asset_versions (
  version_id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL,
  version TEXT NOT NULL,
  content_json TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  parameters_json TEXT NOT NULL DEFAULT '[]',
  compatibility_json TEXT NOT NULL DEFAULT '{}',
  dependencies_snapshot_json TEXT NOT NULL DEFAULT '[]',
  change_reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'validated', 'published', 'frozen', 'superseded')
  ),
  validation_run_id TEXT,
  validation_hash TEXT,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TEXT NOT NULL,
  published_by TEXT,
  published_at TEXT,
  frozen_at TEXT,
  FOREIGN KEY (asset_id) REFERENCES config_assets(asset_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_config_asset_versions_unique
  ON config_asset_versions(asset_id, version);

CREATE INDEX IF NOT EXISTS idx_config_asset_versions_lookup
  ON config_asset_versions(asset_id, created_at DESC);

CREATE TABLE IF NOT EXISTS config_asset_dependencies (
  from_asset_id TEXT NOT NULL,
  to_asset_id TEXT NOT NULL,
  dependency_kind TEXT NOT NULL DEFAULT 'uses' CHECK (
    dependency_kind IN (
      'uses',
      'field_mapping',
      'rule_source',
      'knowledge_ref',
      'skill_binding',
      'connector_ref',
      'policy_guard',
      'acceptance_check'
    )
  ),
  required INTEGER NOT NULL DEFAULT 1,
  min_version TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (from_asset_id, to_asset_id, dependency_kind)
);

CREATE INDEX IF NOT EXISTS idx_config_deps_to
  ON config_asset_dependencies(to_asset_id);

CREATE TABLE IF NOT EXISTS config_validation_runs (
  run_id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL,
  asset_version TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  target_env TEXT NOT NULL DEFAULT 'production',
  passed INTEGER NOT NULL DEFAULT 0,
  layers_json TEXT NOT NULL DEFAULT '[]',
  summary_json TEXT NOT NULL DEFAULT '{}',
  errors_json TEXT NOT NULL DEFAULT '[]',
  warnings_json TEXT NOT NULL DEFAULT '[]',
  test_case_results_json TEXT NOT NULL DEFAULT '[]',
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_config_validation_runs_asset
  ON config_validation_runs(asset_id, asset_version, created_at DESC);

CREATE TABLE IF NOT EXISTS config_execution_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL,
  asset_version TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  content_json TEXT NOT NULL,
  parameter_bindings_json TEXT NOT NULL DEFAULT '{}',
  resolved_dependencies_json TEXT NOT NULL DEFAULT '[]',
  execution_ref TEXT,
  tenant_key TEXT NOT NULL DEFAULT 'default',
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_config_exec_snapshots_asset
  ON config_execution_snapshots(asset_id, created_at DESC);

CREATE TABLE IF NOT EXISTS config_packages (
  package_id TEXT PRIMARY KEY,
  package_key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT 'v1.0.0',
  category TEXT NOT NULL DEFAULT '通用配置包',
  tags_json TEXT NOT NULL DEFAULT '[]',
  scope_tier TEXT NOT NULL DEFAULT 'industry_template' CHECK (
    scope_tier IN ('platform_common', 'industry_template', 'customer_specific')
  ),
  root_asset_ids_json TEXT NOT NULL DEFAULT '[]',
  manifest_json TEXT NOT NULL DEFAULT '{}',
  content_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'published' CHECK (
    status IN ('draft', 'validated', 'published', 'deprecated')
  ),
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_config_packages_key
  ON config_packages(package_key, version);

-- Enforce immutability of published/frozen config asset versions at the SQLite layer
CREATE TRIGGER IF NOT EXISTS trg_config_asset_versions_no_content_tamper
BEFORE UPDATE OF content_json, content_hash, version ON config_asset_versions
WHEN OLD.status IN ('published', 'frozen', 'superseded')
BEGIN
  SELECT RAISE(ABORT, '已发布/已冻结的配置资产版本不可篡改，请创建新版本');
END;

CREATE TRIGGER IF NOT EXISTS trg_config_asset_versions_no_delete_published
BEFORE DELETE ON config_asset_versions
WHEN OLD.status IN ('published', 'frozen', 'superseded')
BEGIN
  SELECT RAISE(ABORT, '已发布/已冻结的配置资产版本禁止删除');
END;
