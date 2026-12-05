-- Migration 025: Enterprise RBAC Phase 3 (Priority 1)
-- 1) Multi-department concurrent membership (secondary_department_ids_json), reporting line (direct_manager_id), and employment_type (internal/external) on users
-- 2) Scoped Role Binding (scope_department_ids_json) on user_roles
-- 3) Separation of Duties (SoD) Mutual Exclusion Rules table (sod_conflict_rules) with built-in 3-officer guardrails

ALTER TABLE users ADD COLUMN secondary_department_ids_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE users ADD COLUMN direct_manager_id TEXT;
ALTER TABLE users ADD COLUMN employment_type TEXT NOT NULL DEFAULT 'internal';
CREATE INDEX IF NOT EXISTS idx_users_direct_manager ON users(direct_manager_id);
CREATE INDEX IF NOT EXISTS idx_users_employment_type ON users(employment_type);

ALTER TABLE user_roles ADD COLUMN scope_department_ids_json TEXT NOT NULL DEFAULT '[]';

CREATE TABLE IF NOT EXISTS sod_conflict_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  rule_type TEXT NOT NULL CHECK (rule_type IN ('permission_pair', 'role_pair')),
  left_value TEXT NOT NULL,
  right_value TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'hard_block' CHECK (severity IN ('hard_block')),
  enabled INTEGER NOT NULL DEFAULT 1,
  is_system INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sod_conflict_rules_enabled ON sod_conflict_rules(enabled);

INSERT OR IGNORE INTO sod_conflict_rules (
  id, name, description, rule_type, left_value, right_value, severity, enabled, is_system, created_by, created_at
) VALUES
  (
    'sod-builtin-sys-sec',
    '三员互斥：系统运维管理 ⊥ 安全保密授权',
    '依据等保三员分立与内控要求，禁止将系统运维管理权 (org:manage) 与安全保密授权管理权 (role:manage) 通过不同角色叠加授予同一成员。',
    'permission_pair',
    'org:manage',
    'role:manage',
    'hard_block',
    1,
    1,
    'system',
    '2026-12-01T00:00:00.000Z'
  ),
  (
    'sod-builtin-sys-aud',
    '三员互斥：系统运维管理 ⊥ 独立安全审计',
    '禁止同一成员同时兼任系统运维管理员 (org:manage) 与独立安全审计员 (audit:read)，防止运维操作自审自查。',
    'permission_pair',
    'org:manage',
    'audit:read',
    'hard_block',
    1,
    1,
    'system',
    '2026-12-01T00:00:00.000Z'
  ),
  (
    'sod-builtin-sec-aud',
    '三员互斥：安全保密授权 ⊥ 独立安全审计',
    '禁止同一成员同时兼任安全保密员 (role:manage) 与独立安全审计员 (audit:read)，确保授权与审计相互制衡。',
    'permission_pair',
    'role:manage',
    'audit:read',
    'hard_block',
    1,
    1,
    'system',
    '2026-12-01T00:00:00.000Z'
  );
