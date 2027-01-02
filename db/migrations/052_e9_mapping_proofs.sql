-- Keep evidence digests, never the entered or fetched financial values.
CREATE TABLE IF NOT EXISTS e9_mapping_proofs (
  ticket TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  revision_token TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  document_hash TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  confirmed_ms INTEGER,
  previous_run_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_e9_mapping_proof_current
  ON e9_mapping_proofs(workflow_id,revision_token,source_hash,confirmed_ms);
