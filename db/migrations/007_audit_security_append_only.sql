-- 007_audit_security_append_only.sql
-- Enforce database-level append-only immutability and tamper-evident SHA-256 hash chaining on audit_logs.

ALTER TABLE audit_logs ADD COLUMN prev_hash TEXT;
ALTER TABLE audit_logs ADD COLUMN entry_hash TEXT;

CREATE TRIGGER IF NOT EXISTS trg_audit_logs_prevent_update
BEFORE UPDATE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'AUDIT_APPEND_ONLY: 审计日志受只追加保护，禁止修改历史记录');
END;

CREATE TRIGGER IF NOT EXISTS trg_audit_logs_prevent_delete
BEFORE DELETE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'AUDIT_APPEND_ONLY: 审计日志受只追加保护，禁止删除历史记录');
END;
