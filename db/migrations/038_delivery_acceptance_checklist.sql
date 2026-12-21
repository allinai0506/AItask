-- Migration 038: Standardized Customer Delivery & Acceptance Sign-off Checklist
-- Phase 5: Persists manual/external-environment acceptance sign-offs alongside live readiness probes.

CREATE TABLE IF NOT EXISTS delivery_acceptance_checks (
  check_key TEXT PRIMARY KEY,
  phase TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  evidence_summary TEXT NOT NULL DEFAULT '',
  owner_name TEXT NOT NULL DEFAULT '',
  signed_at TEXT,
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_delivery_acceptance_status
  ON delivery_acceptance_checks(status, phase);
