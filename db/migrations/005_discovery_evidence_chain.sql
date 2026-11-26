-- 005_discovery_evidence_chain.sql
-- Adds structured verifiable evidence chain, dependency links, multi-source metadata,
-- anti-hallucination fact verification metadata, and linked work item tracking to discoveries.

ALTER TABLE discoveries ADD COLUMN related_dependency_ids_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE discoveries ADD COLUMN source_systems_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE discoveries ADD COLUMN evidence_chain_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE discoveries ADD COLUMN fact_verification_json TEXT;
ALTER TABLE discoveries ADD COLUMN linked_work_item_id TEXT;
