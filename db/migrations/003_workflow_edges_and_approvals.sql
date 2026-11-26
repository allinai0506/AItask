-- Migration 003: Low-Code Workflow Edges & Resumable Human Approval State

ALTER TABLE workflows ADD COLUMN edges_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE workflow_runs ADD COLUMN pending_node_id TEXT;
ALTER TABLE workflow_runs ADD COLUMN pending_approval_id TEXT;
ALTER TABLE workflow_runs ADD COLUMN context_json TEXT;
ALTER TABLE workflow_runs ADD COLUMN compensation_summary TEXT;
