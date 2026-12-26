-- Round 7: Bind E9 pre-review decisions to full v2 snapshot (server + page baseline + attachment digests)
-- and bind verified backfill adoptions strictly to unique attemptId + opinionHash.
-- Existing historical ledger rows remain untouched with snapshot_version = ''.
ALTER TABLE embed_prereview_ledger ADD COLUMN snapshot_version TEXT NOT NULL DEFAULT '';
ALTER TABLE embed_prereview_ledger ADD COLUMN snapshot_payload_json TEXT NOT NULL DEFAULT '';
ALTER TABLE embed_prereview_ledger ADD COLUMN adopted_attempt_id TEXT;
ALTER TABLE embed_prereview_ledger ADD COLUMN adopted_opinion_hash TEXT;
