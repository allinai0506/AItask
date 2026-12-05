-- Migration 024: Enterprise RBAC Phase 2 Complete
-- 1) Subsidiary / Scoped Delegated Sub-Admins (delegated_sub_admins)
-- 2) Resource-Level Allowlist/Denylist ACL (resource_access_rules) & Structured ABAC Policies (abac_policies)
-- 3) Dual-Control Permission Change Approvals (permission_change_requests + rbac_governance_settings)
-- 4) Quarterly Access Recertification Campaigns & One-Click Revocation (access_review_campaigns + access_review_items)

CREATE TABLE IF NOT EXISTS delegated_sub_admins (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope_root_department_ids_json TEXT NOT NULL DEFAULT '[]',
  can_manage_departments INTEGER NOT NULL DEFAULT 1,
  can_manage_users INTEGER NOT NULL DEFAULT 1,
  can_assign_roles INTEGER NOT NULL DEFAULT 1,
  allowed_role_ids_json TEXT NOT NULL DEFAULT '[]',
  max_assignable_clearance TEXT NOT NULL DEFAULT 'confidential' CHECK (max_assignable_clearance IN ('public', 'confidential')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  notes TEXT NOT NULL DEFAULT '',
  granted_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_by TEXT,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_delegated_sub_admins_user ON delegated_sub_admins(user_id, status);

CREATE TABLE IF NOT EXISTS resource_access_rules (
  id TEXT PRIMARY KEY,
  resource_type TEXT NOT NULL CHECK (resource_type IN ('workitem', 'project', 'knowledge_doc')),
  resource_id TEXT NOT NULL,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('user', 'department')),
  subject_id TEXT NOT NULL,
  effect TEXT NOT NULL CHECK (effect IN ('allow', 'deny')),
  access_level TEXT NOT NULL DEFAULT 'read' CHECK (access_level IN ('read', 'write')),
  reason TEXT NOT NULL DEFAULT '',
  expires_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_resource_acl_lookup ON resource_access_rules(resource_type, resource_id, effect);
CREATE INDEX IF NOT EXISTS idx_resource_acl_subject ON resource_access_rules(subject_type, subject_id);

CREATE TABLE IF NOT EXISTS abac_policies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  resource_type TEXT NOT NULL CHECK (resource_type IN ('workitem', 'project', 'knowledge_doc', 'all')),
  effect TEXT NOT NULL CHECK (effect IN ('allow', 'deny')),
  priority INTEGER NOT NULL DEFAULT 100,
  enabled INTEGER NOT NULL DEFAULT 1,
  conditions_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_abac_policies_enabled ON abac_policies(enabled, resource_type, priority);

CREATE TABLE IF NOT EXISTS rbac_governance_settings (
  setting_key TEXT PRIMARY KEY,
  setting_value_json TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS permission_change_requests (
  id TEXT PRIMARY KEY,
  request_type TEXT NOT NULL CHECK (request_type IN ('assign_user_roles', 'update_role_policy', 'grant_sub_admin', 'grant_resource_acl')),
  target_user_id TEXT,
  target_role_id TEXT,
  title TEXT NOT NULL,
  reason TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  risk_level TEXT NOT NULL DEFAULT 'medium' CHECK (risk_level IN ('medium', 'high', 'critical')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requester_id TEXT NOT NULL,
  requester_name TEXT NOT NULL,
  reviewer_id TEXT,
  reviewer_name TEXT,
  review_comment TEXT,
  created_at TEXT NOT NULL,
  reviewed_at TEXT,
  executed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_perm_change_req_status ON permission_change_requests(status, created_at);

CREATE TABLE IF NOT EXISTS access_review_campaigns (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  quarter TEXT NOT NULL,
  scope_type TEXT NOT NULL DEFAULT 'all_privileged' CHECK (scope_type IN ('all_users', 'all_privileged', 'department')),
  department_id TEXT,
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed', 'archived')),
  created_by TEXT NOT NULL,
  created_by_name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_access_review_campaigns_status ON access_review_campaigns(status, created_at);

CREATE TABLE IF NOT EXISTS access_review_items (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES access_review_campaigns(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  department_id TEXT NOT NULL,
  department_name TEXT NOT NULL,
  item_type TEXT NOT NULL CHECK (item_type IN ('role_grant', 'delegation', 'sub_admin', 'resource_acl')),
  target_ref_id TEXT NOT NULL,
  target_label TEXT NOT NULL,
  risk_flags_json TEXT NOT NULL DEFAULT '[]',
  decision TEXT NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending', 'retained', 'revoked')),
  reviewer_id TEXT,
  reviewer_name TEXT,
  decision_comment TEXT,
  decided_at TEXT,
  revoked_executed INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_access_review_items_campaign ON access_review_items(campaign_id, decision);
