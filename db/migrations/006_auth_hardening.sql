-- 006_auth_hardening.sql
-- Hardens authentication with per-user salted password metadata, demo-account flagging,
-- session idle-timeout/revocation tracking, and persistent login-failure lockout protection.

ALTER TABLE users ADD COLUMN is_demo_account INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 1;

ALTER TABLE sessions ADD COLUMN last_active_at TEXT;
ALTER TABLE sessions ADD COLUMN revoked_at TEXT;

CREATE TABLE IF NOT EXISTS auth_login_attempts (
  attempt_key TEXT PRIMARY KEY,
  failed_count INTEGER NOT NULL DEFAULT 0,
  first_failed_at_ms INTEGER NOT NULL,
  locked_until_ms INTEGER NOT NULL DEFAULT 0
);
