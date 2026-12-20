-- Migration 032: Weaver Ecology 9 (E9) Encrypted Auth State Persistence, User Mapping, Field Mapping & Webhook Replay Guard
-- Secrets (spk, secrit, token) are NEVER stored in plaintext; they are encrypted with AES-256-GCM before persistence.

ALTER TABLE weaver_oa_configs ADD COLUMN send_spk_header INTEGER NOT NULL DEFAULT 0;
ALTER TABLE weaver_oa_configs ADD COLUMN strict_user_mapping INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS weaver_oa_auth_state (
  cache_key TEXT PRIMARY KEY,
  cpk_public_b64 TEXT NOT NULL DEFAULT '',
  spk_enc TEXT NOT NULL DEFAULT '',
  secrit_enc TEXT NOT NULL DEFAULT '',
  token_enc TEXT NOT NULL DEFAULT '',
  token_expires_at_ms INTEGER NOT NULL DEFAULT 0,
  key_mode TEXT NOT NULL DEFAULT 'ephemeral_key' CHECK (key_mode IN ('env_key', 'ephemeral_key')),
  source TEXT NOT NULL DEFAULT 'fresh_regist' CHECK (source IN ('env_preregistered', 'fresh_regist')),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS weaver_oa_user_mappings (
  haflow_user_id TEXT PRIMARY KEY,
  e9_user_id TEXT NOT NULL,
  e9_workcode TEXT NOT NULL DEFAULT '',
  e9_login_id TEXT NOT NULL DEFAULT '',
  e9_user_name TEXT NOT NULL DEFAULT '',
  department_name TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_weaver_user_map_e9_uid ON weaver_oa_user_mappings(e9_user_id);
CREATE INDEX IF NOT EXISTS idx_weaver_user_map_workcode ON weaver_oa_user_mappings(e9_workcode);
CREATE INDEX IF NOT EXISTS idx_weaver_user_map_login_id ON weaver_oa_user_mappings(e9_login_id);

CREATE TABLE IF NOT EXISTS weaver_oa_field_mappings (
  workflow_id TEXT PRIMARY KEY,
  workflow_name TEXT NOT NULL DEFAULT '',
  process_code TEXT NOT NULL DEFAULT '',
  form_kind TEXT NOT NULL DEFAULT 'generic' CHECK (form_kind IN ('employee_expense', 'expense_payment', 'generic')),
  field_map_json TEXT NOT NULL DEFAULT '{}',
  detail_tables_json TEXT NOT NULL DEFAULT '{}',
  attachment_field_ids_json TEXT NOT NULL DEFAULT '[]',
  remark_field_id TEXT NOT NULL DEFAULT 'remark',
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS weaver_webhook_nonces (
  nonce_hash TEXT PRIMARY KEY,
  source_code TEXT NOT NULL DEFAULT 'weaver-oa',
  expires_at_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_weaver_webhook_nonces_exp ON weaver_webhook_nonces(expires_at_ms);
