-- Migration 022: Enterprise RBAC Phase 1
-- 1) Multi-level Department Tree (parent_department_id)
-- 2) 6-Tier Enterprise Data Scope + Custom Multi-Department Scope on role_policies
-- 3) Multi-Role Per User (user_roles M:N table, keeping users.role_id synced as primary role)

ALTER TABLE departments ADD COLUMN parent_department_id TEXT REFERENCES departments(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_departments_parent ON departments(parent_department_id);

CREATE TABLE IF NOT EXISTS role_policies_v2 (
  role_id TEXT PRIMARY KEY REFERENCES roles(id) ON DELETE CASCADE,
  data_scope TEXT NOT NULL CHECK (
    data_scope IN (
      'enterprise',
      'dept_and_sub',
      'department',
      'custom_departments',
      'project',
      'self',
      'integration',
      'self_department'
    )
  ),
  data_scope_label TEXT NOT NULL,
  custom_department_ids_json TEXT NOT NULL DEFAULT '[]',
  is_system INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

INSERT OR REPLACE INTO role_policies_v2 (role_id, data_scope, data_scope_label, custom_department_ids_json, is_system, updated_at)
SELECT role_id, data_scope, data_scope_label, '[]', is_system, updated_at FROM role_policies;

DROP TABLE role_policies;
ALTER TABLE role_policies_v2 RENAME TO role_policies;

CREATE TABLE IF NOT EXISTS user_roles (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  assigned_by TEXT NOT NULL DEFAULT 'system',
  assigned_at TEXT NOT NULL,
  PRIMARY KEY (user_id, role_id)
);

CREATE INDEX IF NOT EXISTS idx_user_roles_user ON user_roles(user_id);
CREATE INDEX IF NOT EXISTS idx_user_roles_role ON user_roles(role_id);

INSERT OR IGNORE INTO user_roles (user_id, role_id, assigned_by, assigned_at)
SELECT id, role_id, 'migration-022', datetime('now')
FROM users
WHERE role_id IS NOT NULL AND trim(role_id) != '';
