-- 048_e9_demo_prereview_ledger.sql
-- Purpose: Isolated demo pre-review ledger for /e9-forms local showcase.
--          Mirrors embed_prereview_ledger (including v2 snapshot, attempt, revision, and monotonic seq columns)
--          so demo adoption, ignore, revision, and stats follow the exact same business logic
--          without polluting production ROI stats or bypassing real Weaver E9 identity checks.

CREATE TABLE IF NOT EXISTS e9_demo_prereview_ledger (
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
  snapshot_hash TEXT NOT NULL DEFAULT '',
  snapshot_version TEXT NOT NULL DEFAULT '',
  snapshot_payload_json TEXT NOT NULL DEFAULT '',
  adopted_attempt_id TEXT,
  adopted_opinion_hash TEXT,
  adopted_revision INTEGER NOT NULL DEFAULT 0,
  adopted_seq INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_e9_demo_prereview_ledger_user_created
  ON e9_demo_prereview_ledger (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_e9_demo_prereview_ledger_user_feedback
  ON e9_demo_prereview_ledger (user_id, feedback_action);

CREATE INDEX IF NOT EXISTS idx_e9_demo_prereview_ledger_created
  ON e9_demo_prereview_ledger (created_at DESC);
