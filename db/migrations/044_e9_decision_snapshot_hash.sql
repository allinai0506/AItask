-- 044_e9_decision_snapshot_hash.sql
-- Bind every formal E9 pre-review ledger decision to a deterministic snapshot hash
-- covering request/workflow/form/node/user/configVersion, critical business fields, and attachments.
ALTER TABLE embed_prereview_ledger ADD COLUMN snapshot_hash TEXT NOT NULL DEFAULT '';
