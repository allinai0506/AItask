-- HAFlow Cross-System Transaction Consistency & Atomic Idempotency Migration
-- Adds persisted execution state, external delivery verification, real compensation verification,
-- exponential backoff accounting, and atomic idempotency lease management.

ALTER TABLE transaction_journal ADD COLUMN external_delivered INTEGER;
ALTER TABLE transaction_journal ADD COLUMN external_mode TEXT;
ALTER TABLE transaction_journal ADD COLUMN external_receipt_id TEXT;
ALTER TABLE transaction_journal ADD COLUMN compensation_status TEXT NOT NULL DEFAULT '未触发';
ALTER TABLE transaction_journal ADD COLUMN compensation_verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE transaction_journal ADD COLUMN compensation_error TEXT;
ALTER TABLE transaction_journal ADD COLUMN compensation_evidence TEXT;
ALTER TABLE transaction_journal ADD COLUMN backoff_ms_total INTEGER NOT NULL DEFAULT 0;
ALTER TABLE transaction_journal ADD COLUMN lease_expires_at TEXT;

ALTER TABLE idempotency_keys ADD COLUMN status TEXT NOT NULL DEFAULT 'COMPLETED';
ALTER TABLE idempotency_keys ADD COLUMN tx_id TEXT;
ALTER TABLE idempotency_keys ADD COLUMN locked_at TEXT;
ALTER TABLE idempotency_keys ADD COLUMN lease_expires_at TEXT;
ALTER TABLE idempotency_keys ADD COLUMN updated_at TEXT;

CREATE INDEX IF NOT EXISTS idx_tx_status_lease ON transaction_journal(status, lease_expires_at);
CREATE INDEX IF NOT EXISTS idx_tx_idem_key ON transaction_journal(idempotency_key);
CREATE INDEX IF NOT EXISTS idx_idem_status_lease ON idempotency_keys(status, lease_expires_at);
