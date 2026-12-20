-- Migration 033: Weaver Ecology 9 (E9) Form ID fallback & workflow version cloning support
-- When customers click "Save as new version" on a Weaver E9 workflow, workflow_id changes while form_id stays stable.
-- Storing form_id, is_bill, and cloned_from_workflow_id allows automatic mapping fallback and one-click version cloning.

ALTER TABLE weaver_oa_field_mappings ADD COLUMN form_id TEXT NOT NULL DEFAULT '';
ALTER TABLE weaver_oa_field_mappings ADD COLUMN is_bill TEXT NOT NULL DEFAULT '';
ALTER TABLE weaver_oa_field_mappings ADD COLUMN cloned_from_workflow_id TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_weaver_field_mappings_form_id ON weaver_oa_field_mappings(form_id);
