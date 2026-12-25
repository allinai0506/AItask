-- Migration 041: Harden config assets immutability and validation dependency binding.
-- 1. Store parameter_bindings_json per immutable version row so execution snapshots
--    and rollbacks always read version/content/bindings/hash from one authoritative row.
-- 2. Store dependency_graph_hash and dependency_graph_json on config_validation_runs
--    so any direct or transitive dependency change invalidates stale validation runs.
-- 3. Extend immutability trigger to protect version metadata after publish/freeze.

ALTER TABLE config_asset_versions
  ADD COLUMN parameter_bindings_json TEXT NOT NULL DEFAULT '{}';

ALTER TABLE config_validation_runs
  ADD COLUMN dependency_graph_hash TEXT NOT NULL DEFAULT '';

ALTER TABLE config_validation_runs
  ADD COLUMN dependency_graph_json TEXT NOT NULL DEFAULT '[]';

CREATE TRIGGER IF NOT EXISTS trg_config_asset_versions_no_meta_tamper
BEFORE UPDATE OF parameters_json, parameter_bindings_json, compatibility_json, dependencies_snapshot_json ON config_asset_versions
WHEN OLD.status IN ('published', 'frozen', 'superseded')
BEGIN
  SELECT RAISE(ABORT, '已发布/已冻结的配置资产版本元数据不可篡改，请创建新版本');
END;
