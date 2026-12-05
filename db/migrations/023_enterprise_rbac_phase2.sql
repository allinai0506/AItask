-- Migration 023: Enterprise RBAC Phase 2
-- 1) Data Confidentiality Clearance (public / confidential / top_secret) on roles, work_items, projects
-- 2) Temporary Time-Bound Role Grants (user_roles.expires_at)
-- 3) Acting Permission Delegations (permission_delegations)

ALTER TABLE role_policies ADD COLUMN max_confidentiality_level TEXT NOT NULL DEFAULT 'confidential';

UPDATE role_policies SET max_confidentiality_level = 'top_secret' WHERE role_id IN (SELECT id FROM roles WHERE code = 'EXECUTIVE');
UPDATE role_policies SET max_confidentiality_level = 'public' WHERE role_id IN (SELECT id FROM roles WHERE code = 'MEMBER');
UPDATE role_policies SET max_confidentiality_level = 'confidential' WHERE role_id IN (SELECT id FROM roles WHERE code IN ('DEPT_LEAD', 'INTEGRATION_ADMIN'));

ALTER TABLE work_items ADD COLUMN confidentiality_level TEXT NOT NULL DEFAULT 'public';
CREATE INDEX IF NOT EXISTS idx_work_items_confidentiality ON work_items(confidentiality_level);

ALTER TABLE projects ADD COLUMN confidentiality_level TEXT NOT NULL DEFAULT 'public';
CREATE INDEX IF NOT EXISTS idx_projects_confidentiality ON projects(confidentiality_level);

ALTER TABLE user_roles ADD COLUMN expires_at TEXT;
CREATE INDEX IF NOT EXISTS idx_user_roles_expires ON user_roles(expires_at);

CREATE TABLE IF NOT EXISTS permission_delegations (
  id TEXT PRIMARY KEY,
  delegator_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delegate_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('all_approvals', 'department_management', 'role_permissions')),
  role_id TEXT REFERENCES roles(id) ON DELETE SET NULL,
  reason TEXT NOT NULL DEFAULT '',
  starts_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_by TEXT,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_perm_delegations_delegate ON permission_delegations(delegate_user_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_perm_delegations_delegator ON permission_delegations(delegator_user_id, status);
