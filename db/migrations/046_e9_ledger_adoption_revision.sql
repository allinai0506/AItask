-- Round 9 P0: Add monotonic adoption revision sequence to prevent out-of-order network requests
-- from overwriting newer adopted opinions in embed_prereview_ledger.
-- Existing historical ledger rows remain untouched (adopted_revision defaults to 0;
-- already-adopted historical rows can be updated safely via atomic CAS checks).
ALTER TABLE embed_prereview_ledger ADD COLUMN adopted_revision INTEGER NOT NULL DEFAULT 0;
