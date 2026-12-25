-- Migration 039: Weaver Ecology 9 (E9) paService POST body encoding format
-- Different E9 patch versions expect either application/x-www-form-urlencoded ('form', default)
-- or application/json ('json') for /api/workflow/paService/* endpoints.

ALTER TABLE weaver_oa_configs ADD COLUMN pa_service_body_format TEXT NOT NULL DEFAULT 'form';
