-- Round 10 P0: Separate latest processed operation sequence (adopted_seq) from business revision count (adopted_revision).
-- Reverting opinion text back to an earlier value may keep adopted_revision unchanged,
-- while adopted_seq MUST advance atomically so delayed out-of-order requests can never overwrite newer choices.
ALTER TABLE embed_prereview_ledger ADD COLUMN adopted_seq INTEGER NOT NULL DEFAULT 0;
UPDATE embed_prereview_ledger SET adopted_seq = adopted_revision WHERE adopted_revision > 0 AND adopted_seq = 0;
