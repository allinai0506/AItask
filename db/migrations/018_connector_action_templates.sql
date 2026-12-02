-- 018: Configurable Enterprise Connector Read/Write Action Templates & Skill-Action Bindings

CREATE TABLE IF NOT EXISTS connector_action_templates (
  id TEXT PRIMARY KEY,
  connector_id TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  description TEXT NOT NULL,
  action_kind TEXT NOT NULL DEFAULT 'read_query',
  http_method TEXT NOT NULL DEFAULT 'GET',
  path_template TEXT NOT NULL,
  auth_mode TEXT NOT NULL DEFAULT 'bearer_env',
  auth_env_var TEXT NOT NULL DEFAULT '',
  auth_header_name TEXT NOT NULL DEFAULT 'Authorization',
  query_params_json TEXT NOT NULL DEFAULT '[]',
  body_template TEXT NOT NULL DEFAULT '',
  response_extract_paths_json TEXT NOT NULL DEFAULT '[]',
  timeout_ms INTEGER NOT NULL DEFAULT 8000,
  requires_human_approval INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  call_count INTEGER NOT NULL DEFAULT 0,
  last_called_at TEXT,
  last_status TEXT NOT NULL DEFAULT '未测试',
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_connector_action_templates_connector
  ON connector_action_templates (connector_id, enabled);

CREATE TABLE IF NOT EXISTS custom_skill_action_bindings (
  skill_id TEXT NOT NULL,
  action_template_id TEXT NOT NULL,
  PRIMARY KEY (skill_id, action_template_id)
);

CREATE INDEX IF NOT EXISTS idx_skill_action_bindings_action
  ON custom_skill_action_bindings (action_template_id);
