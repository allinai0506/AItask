-- Persist structured risk follow-up notification dispatches for honest delivery tracking and anti-spam deduplication
CREATE TABLE IF NOT EXISTS risk_notifications (
  id TEXT PRIMARY KEY,
  risk_id TEXT NOT NULL,
  work_item_id TEXT NOT NULL,
  action_type TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  recipient_name TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  connector_name TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  sent_at_ms INTEGER NOT NULL,
  delivery_status TEXT NOT NULL,
  external_receipt_id TEXT,
  failure_reason TEXT,
  idempotency_key TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_risk_notifications_dedup
  ON risk_notifications (risk_id, action_type, recipient_id, sent_at_ms);
