-- Migration 001: HAFlow Enterprise Core Schema
-- Compatible with SQLite 3 (Node built-in node:sqlite) and standard ANSI SQL types

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  industry TEXT NOT NULL,
  strategic_goals_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS departments (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  manager_id TEXT NOT NULL,
  description TEXT NOT NULL,
  capacity_hours_per_week INTEGER NOT NULL DEFAULT 120
);

CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  permissions_json TEXT NOT NULL,
  can_approve_high_risk_agent INTEGER NOT NULL DEFAULT 0,
  can_approve_discovery INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  title TEXT NOT NULL,
  department_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  initials TEXT NOT NULL,
  avatar_color TEXT NOT NULL,
  weekly_capacity_points INTEGER NOT NULL DEFAULT 20,
  available_hours_per_week REAL NOT NULL DEFAULT 40,
  skills_json TEXT NOT NULL DEFAULT '[]',
  responsibilities_json TEXT NOT NULL DEFAULT '[]',
  historical_on_time_rate REAL NOT NULL DEFAULT 92,
  historical_completed_count INTEGER NOT NULL DEFAULT 12,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL,
  tier TEXT NOT NULL DEFAULT 'specialist',
  department_id TEXT NOT NULL,
  responsibility TEXT NOT NULL,
  capabilities_json TEXT NOT NULL,
  status TEXT NOT NULL,
  current_work_item_id TEXT,
  total_executions INTEGER NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  last_executed_at TEXT NOT NULL,
  requires_approval_for_high_risk INTEGER NOT NULL DEFAULT 1,
  allowed_actions_json TEXT NOT NULL,
  input_boundary TEXT NOT NULL DEFAULT '',
  output_boundary TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  vendor TEXT NOT NULL,
  protocol TEXT NOT NULL DEFAULT 'REST API',
  connection_status TEXT NOT NULL,
  required_env_vars_json TEXT NOT NULL DEFAULT '[]',
  integration_mode TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  last_sync_at TEXT NOT NULL,
  sync_success_rate REAL NOT NULL DEFAULT 100,
  avg_latency_ms INTEGER NOT NULL DEFAULT 120,
  synced_event_count INTEGER NOT NULL DEFAULT 0,
  failed_event_count INTEGER NOT NULL DEFAULT 0,
  sync_interval_minutes INTEGER NOT NULL DEFAULT 5,
  supports_writeback INTEGER NOT NULL DEFAULT 1,
  field_mappings_json TEXT NOT NULL,
  recent_sync_logs_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  objective TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  department_id TEXT NOT NULL,
  member_ids_json TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  status TEXT NOT NULL,
  priority TEXT NOT NULL,
  strategic_goal_id TEXT NOT NULL,
  risk_summary TEXT NOT NULL,
  deliverables_json TEXT NOT NULL,
  origin_discovery_id TEXT
);

CREATE TABLE IF NOT EXISTS signals (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  source_system TEXT NOT NULL,
  source_external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  raw_content TEXT NOT NULL,
  summary TEXT NOT NULL,
  received_at TEXT NOT NULL,
  related_user_ids_json TEXT NOT NULL,
  status TEXT NOT NULL,
  ai_recognized_intent TEXT NOT NULL,
  ai_confidence REAL NOT NULL DEFAULT 0,
  ai_reasoning TEXT NOT NULL,
  ai_suggested_action TEXT NOT NULL,
  suggested_target_work_item_id TEXT,
  suggested_target_project_id TEXT,
  duplicate_of_signal_id TEXT,
  seven_elements_draft_json TEXT,
  extracted_drafts_json TEXT,
  converted_work_item_id TEXT,
  linked_work_item_id TEXT,
  linked_project_id TEXT,
  merged_into_signal_id TEXT,
  assigned_reviewer_id TEXT,
  failure_reason TEXT,
  processing_history_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_signals_status ON signals(status);
CREATE INDEX IF NOT EXISTS idx_signals_ext_id ON signals(source_system, source_external_id);

CREATE TABLE IF NOT EXISTS work_items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  source_system TEXT NOT NULL,
  source_external_id TEXT NOT NULL,
  source_signal_id TEXT,
  objective TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  assignee_type TEXT NOT NULL,
  assignee_id TEXT NOT NULL,
  department_id TEXT NOT NULL,
  start_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  completed_at TEXT,
  priority TEXT NOT NULL,
  acceptance_criteria TEXT NOT NULL,
  project_id TEXT,
  status TEXT NOT NULL,
  complexity TEXT NOT NULL,
  effort_points INTEGER NOT NULL DEFAULT 5,
  business_value_category TEXT NOT NULL,
  required_skills_json TEXT NOT NULL DEFAULT '[]',
  subtasks_json TEXT NOT NULL DEFAULT '[]',
  comments_json TEXT NOT NULL DEFAULT '[]',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  evidence_ids_json TEXT NOT NULL DEFAULT '[]',
  acceptance_note TEXT,
  accepted_by TEXT,
  accepted_at TEXT,
  last_updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_work_items_owner ON work_items(owner_id);
CREATE INDEX IF NOT EXISTS idx_work_items_dept ON work_items(department_id);
CREATE INDEX IF NOT EXISTS idx_work_items_project ON work_items(project_id);
CREATE INDEX IF NOT EXISTS idx_work_items_status ON work_items(status);

CREATE TABLE IF NOT EXISTS task_dependencies (
  id TEXT PRIMARY KEY,
  from_work_item_id TEXT NOT NULL,
  to_work_item_id TEXT NOT NULL,
  type TEXT NOT NULL,
  note TEXT
);

CREATE TABLE IF NOT EXISTS executions (
  id TEXT PRIMARY KEY,
  work_item_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  status TEXT NOT NULL,
  plan_summary TEXT NOT NULL,
  proposed_subtasks_json TEXT NOT NULL,
  plan_nodes_json TEXT NOT NULL DEFAULT '[]',
  high_risk_warning TEXT,
  approved_by TEXT,
  approved_at TEXT,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  progress_percent INTEGER NOT NULL DEFAULT 0,
  current_step_title TEXT NOT NULL,
  steps_json TEXT NOT NULL,
  result_summary TEXT,
  deliverable_artifacts_json TEXT NOT NULL DEFAULT '[]',
  retry_count INTEGER NOT NULL DEFAULT 0,
  replan_count INTEGER NOT NULL DEFAULT 0,
  failure_reason TEXT,
  human_interventions_json TEXT NOT NULL DEFAULT '[]'
);

CREATE INDEX IF NOT EXISTS idx_executions_work_item ON executions(work_item_id);

CREATE TABLE IF NOT EXISTS evidence (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  source_system TEXT NOT NULL,
  source_external_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  related_work_item_id TEXT,
  related_project_id TEXT,
  related_discovery_id TEXT
);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  title TEXT NOT NULL,
  requester_type TEXT NOT NULL,
  requester_id TEXT NOT NULL,
  approver_id TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  comment TEXT
);

CREATE TABLE IF NOT EXISTS discoveries (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  problem_summary TEXT NOT NULL,
  related_signal_ids_json TEXT NOT NULL,
  related_work_item_ids_json TEXT NOT NULL,
  evidence_summary TEXT NOT NULL,
  ai_reasoning TEXT NOT NULL,
  suggested_action_type TEXT NOT NULL,
  suggested_action_label TEXT NOT NULL,
  suggested_project_draft_json TEXT,
  suggested_work_item_draft_json TEXT,
  impact_scope TEXT NOT NULL,
  priority TEXT NOT NULL,
  confidence REAL NOT NULL,
  has_counter_evidence INTEGER NOT NULL DEFAULT 0,
  counter_evidence_detail TEXT,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_project_id TEXT,
  created_work_item_id TEXT,
  decision_note TEXT
);

CREATE TABLE IF NOT EXISTS risk_alerts (
  id TEXT PRIMARY KEY,
  work_item_id TEXT NOT NULL,
  execution_id TEXT,
  risk_type TEXT NOT NULL,
  severity TEXT NOT NULL,
  title TEXT NOT NULL,
  reason TEXT NOT NULL,
  ai_suggestion TEXT NOT NULL,
  detected_at TEXT NOT NULL,
  status TEXT NOT NULL,
  actions_taken_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS metric_definitions (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  category TEXT NOT NULL,
  name TEXT NOT NULL,
  formula TEXT NOT NULL,
  unit TEXT NOT NULL,
  caveat TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  timestamp TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '任务编辑',
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  result TEXT NOT NULL DEFAULT '成功',
  detail TEXT NOT NULL,
  source_ref TEXT
);

CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_logs(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_category ON audit_logs(category);
