-- Migration 013: Add domain-level bi-directional sync policies and custom connector flag to sources
ALTER TABLE sources ADD COLUMN domain_sync_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE sources ADD COLUMN is_custom INTEGER NOT NULL DEFAULT 0;
