-- 043_e9_schema_source.sql
-- Track field-definition source independently from initial workflow discovery_source
-- so offline-imported workflows later enriched from sample instances NEVER display as complete definitions.

ALTER TABLE e9_workflow_inventory ADD COLUMN schema_source TEXT NOT NULL DEFAULT '';
