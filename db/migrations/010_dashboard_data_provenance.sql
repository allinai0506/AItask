-- HAFlow Dashboard Data Provenance Migration
-- Explicitly separates seeded demonstration records ('seed_demo') from real runtime business records ('runtime_real')
-- so management dashboards never disguise demo seed data as real operating results.

ALTER TABLE projects ADD COLUMN data_origin TEXT NOT NULL DEFAULT 'runtime_real';
ALTER TABLE signals ADD COLUMN data_origin TEXT NOT NULL DEFAULT 'runtime_real';
ALTER TABLE work_items ADD COLUMN data_origin TEXT NOT NULL DEFAULT 'runtime_real';
ALTER TABLE executions ADD COLUMN data_origin TEXT NOT NULL DEFAULT 'runtime_real';
ALTER TABLE evidence ADD COLUMN data_origin TEXT NOT NULL DEFAULT 'runtime_real';
ALTER TABLE discoveries ADD COLUMN data_origin TEXT NOT NULL DEFAULT 'runtime_real';
ALTER TABLE risk_alerts ADD COLUMN data_origin TEXT NOT NULL DEFAULT 'runtime_real';

-- Backfill known initial demo seed records so existing SQLite databases accurately report data provenance
UPDATE projects SET data_origin = 'seed_demo' WHERE id IN ('PRJ-101', 'PRJ-102', 'PRJ-103', 'PRJ-104');
UPDATE signals SET data_origin = 'seed_demo' WHERE id IN (
  'SIG-2026-091', 'SIG-2026-092', 'SIG-2026-093', 'SIG-2026-094',
  'SIG-2026-089', 'SIG-2026-087', 'SIG-2026-086', 'SIG-2026-085', 'SIG-2026-082'
);
UPDATE work_items SET data_origin = 'seed_demo' WHERE id IN (
  'WI-1001', 'WI-1002', 'WI-1003', 'WI-1004', 'WI-1005', 'WI-1006', 'WI-1007',
  'WI-1008', 'WI-1009', 'WI-1010', 'WI-1011', 'WI-1012', 'WI-1013', 'WI-1014'
);
UPDATE executions SET data_origin = 'seed_demo' WHERE id IN ('EXEC-3001', 'EXEC-3002', 'EXEC-3003');
UPDATE evidence SET data_origin = 'seed_demo' WHERE id IN (
  'EV-201', 'EV-202', 'EV-203', 'EV-204', 'EV-205', 'EV-206', 'EV-207', 'EV-208', 'EV-209', 'EV-210'
);
UPDATE discoveries SET data_origin = 'seed_demo' WHERE id IN ('DISC-301', 'DISC-302', 'DISC-303', 'DISC-304');
UPDATE risk_alerts SET data_origin = 'seed_demo' WHERE id IN (
  'RISK-401', 'RISK-402', 'RISK-403', 'RISK-404', 'RISK-405', 'RISK-406'
);

CREATE INDEX IF NOT EXISTS idx_work_items_origin ON work_items(data_origin, department_id);
CREATE INDEX IF NOT EXISTS idx_projects_origin ON projects(data_origin, department_id);
CREATE INDEX IF NOT EXISTS idx_risk_alerts_origin ON risk_alerts(data_origin);
