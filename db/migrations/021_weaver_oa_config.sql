-- Migration 021: Persisted Non-Secret Configuration for Official Weaver Ecology 9 (E9) REST OpenAPI Integration
-- Secrets (WEAVER_OA_CPK, WEAVER_OA_SPK, WEAVER_OA_SECRET, WEAVER_TOKEN) MUST remain exclusively in server-side
-- environment variables or ephemeral server memory; never persisted in plaintext.

CREATE TABLE IF NOT EXISTS weaver_oa_configs (
  id TEXT PRIMARY KEY CHECK (id = 'default'),
  enabled INTEGER NOT NULL DEFAULT 1,
  api_base_url TEXT NOT NULL DEFAULT '',
  app_id TEXT NOT NULL DEFAULT '',
  default_user_id TEXT NOT NULL DEFAULT '1',
  rsa_encoding TEXT NOT NULL DEFAULT 'hex' CHECK (rsa_encoding IN ('hex', 'base64')),
  token_ttl_seconds INTEGER NOT NULL DEFAULT 1800 CHECK (token_ttl_seconds >= 300 AND token_ttl_seconds <= 86400),
  skip_session INTEGER NOT NULL DEFAULT 1,
  auto_ingest_todos INTEGER NOT NULL DEFAULT 0,
  auto_analyze_on_sync INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO weaver_oa_configs (
  id,
  enabled,
  api_base_url,
  app_id,
  default_user_id,
  rsa_encoding,
  token_ttl_seconds,
  skip_session,
  auto_ingest_todos,
  auto_analyze_on_sync,
  updated_by,
  updated_at
) VALUES (
  'default',
  1,
  '',
  '',
  '1',
  'hex',
  1800,
  1,
  0,
  0,
  'system',
  datetime('now')
);
