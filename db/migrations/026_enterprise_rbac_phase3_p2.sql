-- Phase 3 Priority 2: AI Agent OBO (On-Behalf-Of) Clearance Cap & Knowledge Document Confidentiality
ALTER TABLE agents ADD COLUMN max_confidentiality_level TEXT NOT NULL DEFAULT 'confidential';
ALTER TABLE agents ADD COLUMN enforce_caller_obo INTEGER NOT NULL DEFAULT 1;
ALTER TABLE knowledge_documents ADD COLUMN confidentiality_level TEXT NOT NULL DEFAULT 'public';
