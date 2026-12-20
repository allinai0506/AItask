-- 031_embed_prereview_ledger.sql
-- Purpose: Persist every external/embedded pre-review evaluation and approver feedback
--          to support ROI tracking and one-click distillation into personal approval rules.

CREATE TABLE IF NOT EXISTS embed_prereview_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source_system TEXT NOT NULL,
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  process_type TEXT NOT NULL DEFAULT '',
  amount REAL,
  decision TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 0,
  risk_flags_json TEXT NOT NULL DEFAULT '[]',
  matched_rule_ids_json TEXT NOT NULL DEFAULT '[]',
  knowledge_refs_count INTEGER NOT NULL DEFAULT 0,
  suggested_note TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  feedback_action TEXT,
  final_opinion TEXT,
  feedback_at TEXT,
  distilled_rule_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_embed_prereview_ledger_user_created
  ON embed_prereview_ledger (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_embed_prereview_ledger_user_feedback
  ON embed_prereview_ledger (user_id, feedback_action);

CREATE INDEX IF NOT EXISTS idx_embed_prereview_ledger_created
  ON embed_prereview_ledger (created_at DESC);
