-- E9 联合保存草稿幂等记录：按用户、流程、操作与幂等键隔离，
-- 与业务保存同事务写入，服务重启后仍可准确重放首次成功结果。
CREATE TABLE IF NOT EXISTS e9_drafts_idempotency (
  idempotency_key TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  operation TEXT NOT NULL DEFAULT 'save_drafts',
  request_hash TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (actor_id, workflow_id, operation, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_e9_drafts_idempotency_key
  ON e9_drafts_idempotency (idempotency_key);
