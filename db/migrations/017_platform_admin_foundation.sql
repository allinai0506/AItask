-- 017: Platform Admin Foundation — Declarative Enterprise Skill Studio & Agent Governance Policy

CREATE TABLE IF NOT EXISTS enterprise_custom_skills (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '企业自定义',
  description TEXT NOT NULL,
  execution_mode TEXT NOT NULL DEFAULT 'knowledge_evidence_check',
  risk_level TEXT NOT NULL DEFAULT 'standard',
  requires_human_approval INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  input_fields_json TEXT NOT NULL DEFAULT '[]',
  bound_buckets_json TEXT NOT NULL DEFAULT '[]',
  bound_rule_scenarios_json TEXT NOT NULL DEFAULT '[]',
  bound_profile_kinds_json TEXT NOT NULL DEFAULT '[]',
  bound_template_id TEXT,
  include_ledger_context INTEGER NOT NULL DEFAULT 0,
  instructions TEXT NOT NULL DEFAULT '',
  output_requirements TEXT NOT NULL DEFAULT '',
  allowed_role_codes_json TEXT NOT NULL DEFAULT '[]',
  department_id TEXT,
  version TEXT NOT NULL DEFAULT 'v1.0',
  run_count INTEGER NOT NULL DEFAULT 0,
  last_run_at TEXT,
  data_origin TEXT NOT NULL DEFAULT 'live_business',
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_custom_skills_enabled
  ON enterprise_custom_skills (enabled, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_custom_skills_dept
  ON enterprise_custom_skills (department_id, enabled);

CREATE TABLE IF NOT EXISTS agent_governance_policies (
  id TEXT PRIMARY KEY,
  max_autonomous_rounds INTEGER NOT NULL DEFAULT 3,
  max_skills_per_mission INTEGER NOT NULL DEFAULT 5,
  require_human_approval_for_high_risk INTEGER NOT NULL DEFAULT 1,
  require_human_approval_for_external_write INTEGER NOT NULL DEFAULT 1,
  enforce_strict_evidence_grounding INTEGER NOT NULL DEFAULT 1,
  enforce_seven_elements_gate INTEGER NOT NULL DEFAULT 1,
  approval_amount_threshold_wan REAL NOT NULL DEFAULT 50,
  disabled_skill_names_json TEXT NOT NULL DEFAULT '[]',
  role_skill_allowlist_json TEXT NOT NULL DEFAULT '{}',
  governance_notes TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TEXT NOT NULL
);
