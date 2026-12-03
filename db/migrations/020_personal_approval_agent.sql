-- Migration 020: Leader Personal Approval Agent (Profile, Declarative Rules & Pre-Review Verdicts)
-- Strictly scoped per user_id; stores zero secrets; all business approval habits persist in SQLite.

CREATE TABLE IF NOT EXISTS personal_approval_profiles (
  user_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  agent_name TEXT NOT NULL DEFAULT '我的审批代理',
  autonomy_mode TEXT NOT NULL DEFAULT 'batch_confirm',
  plain_language_preferences TEXT NOT NULL DEFAULT '',
  fallback_decision TEXT NOT NULL DEFAULT 'must_review',
  auto_approve_max_amount_wan REAL NOT NULL DEFAULT 5,
  require_evidence_for_acceptance INTEGER NOT NULL DEFAULT 1,
  default_approve_note TEXT NOT NULL DEFAULT '已按个人审批标准复核通过',
  default_reject_note TEXT NOT NULL DEFAULT '暂不符合审批要求，请补充材料后重新提交',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS personal_approval_rules (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 50,
  decision TEXT NOT NULL,
  conditions_json TEXT NOT NULL,
  suggested_note TEXT NOT NULL DEFAULT '',
  hit_count INTEGER NOT NULL DEFAULT 0,
  last_hit_at TEXT,
  source_origin TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_personal_approval_rules_user
  ON personal_approval_rules(user_id, priority ASC, updated_at DESC);

CREATE TABLE IF NOT EXISTS personal_approval_reviews (
  user_id TEXT NOT NULL,
  target_key TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  decision TEXT NOT NULL,
  engine_source TEXT NOT NULL,
  matched_rule_id TEXT,
  matched_rule_name TEXT,
  reason TEXT NOT NULL,
  suggested_note TEXT NOT NULL DEFAULT '',
  confidence REAL NOT NULL DEFAULT 0.9,
  risk_flags_json TEXT NOT NULL DEFAULT '[]',
  extracted_amount_wan REAL,
  reviewed_at TEXT NOT NULL,
  PRIMARY KEY (user_id, target_key)
);

CREATE INDEX IF NOT EXISTS idx_personal_approval_reviews_user
  ON personal_approval_reviews(user_id, reviewed_at DESC);
