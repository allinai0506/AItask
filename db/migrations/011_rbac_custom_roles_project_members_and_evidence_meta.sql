-- Migration 011: Custom RBAC Role Policies, Cross-Department Project Members, and Deliverable/AI Review Evidence Metadata

CREATE TABLE IF NOT EXISTS role_policies (
  role_id TEXT PRIMARY KEY REFERENCES roles(id) ON DELETE CASCADE,
  data_scope TEXT NOT NULL CHECK (data_scope IN ('enterprise', 'department', 'project', 'integration', 'self_department')),
  data_scope_label TEXT NOT NULL,
  is_system INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_members (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_role TEXT NOT NULL CHECK (project_role IN ('project_admin', 'project_editor', 'project_viewer')),
  granted_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(project_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_project_members_project ON project_members(project_id);
CREATE INDEX IF NOT EXISTS idx_project_members_user ON project_members(user_id);

CREATE TABLE IF NOT EXISTS evidence_meta (
  evidence_id TEXT PRIMARY KEY REFERENCES evidence(id) ON DELETE CASCADE,
  file_name TEXT,
  file_size INTEGER,
  extracted_text TEXT,
  structured_json TEXT
);
