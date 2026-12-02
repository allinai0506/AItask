-- Migration 019: Persisted Non-Secret Configuration for Official Tencent Meeting Integration
-- Secrets (TENCENT_MEETING_SECRET_ID, TENCENT_MEETING_SECRET_KEY, TENCENT_MEETING_WEBHOOK_TOKEN,
-- TENCENT_MEETING_WEBHOOK_AES_KEY) MUST remain exclusively in server-side environment variables.

CREATE TABLE IF NOT EXISTS tencent_meeting_configs (
  id TEXT PRIMARY KEY CHECK (id = 'default'),
  enabled INTEGER NOT NULL DEFAULT 1,
  api_base_url TEXT NOT NULL DEFAULT 'https://api.meeting.qq.com',
  app_id TEXT NOT NULL DEFAULT '',
  sdk_id TEXT NOT NULL DEFAULT '',
  default_operator_id TEXT NOT NULL DEFAULT '',
  operator_id_type INTEGER NOT NULL DEFAULT 1 CHECK (operator_id_type IN (1, 2, 3)),
  default_lookback_days INTEGER NOT NULL DEFAULT 14 CHECK (default_lookback_days >= 1 AND default_lookback_days <= 31),
  auto_pull_on_webhook INTEGER NOT NULL DEFAULT 1,
  auto_analyze_on_sync INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO tencent_meeting_configs (
  id,
  enabled,
  api_base_url,
  app_id,
  sdk_id,
  default_operator_id,
  operator_id_type,
  default_lookback_days,
  auto_pull_on_webhook,
  auto_analyze_on_sync,
  updated_by,
  updated_at
) VALUES (
  'default',
  1,
  'https://api.meeting.qq.com',
  '',
  '',
  '',
  1,
  14,
  1,
  1,
  'system',
  datetime('now')
);
