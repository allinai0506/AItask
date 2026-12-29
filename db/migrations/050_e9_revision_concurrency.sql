-- 050_e9_revision_concurrency.sql
-- Add monotonic optimistic concurrency sequence on config_assets (protects against ABA overwrites)
-- and bind E9 validation runs to exact revision_token & dependency_graph_hash snapshots.
-- Non-destructive incremental migration: existing historical records keep default values.
ALTER TABLE config_assets ADD COLUMN revision_seq INTEGER NOT NULL DEFAULT 1;
ALTER TABLE e9_validation_runs ADD COLUMN revision_token TEXT NOT NULL DEFAULT '';
ALTER TABLE e9_validation_runs ADD COLUMN dependency_graph_hash TEXT NOT NULL DEFAULT '';
