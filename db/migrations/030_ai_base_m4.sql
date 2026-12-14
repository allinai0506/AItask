-- Migration 030: AI Base Stage 4 (M4)
-- Domestic Legacy B/S Vendor DOM Adapters (Weaver OA / Kingdee / Yonyou / FineReport / Multi-iframe)
-- & Controlled Desktop Browser Shell Enterprise Policy

CREATE TABLE IF NOT EXISTS bs_vendor_dom_adapters (
  id TEXT PRIMARY KEY,
  vendor_code TEXT NOT NULL UNIQUE,
  vendor_name TEXT NOT NULL,
  product_versions TEXT NOT NULL DEFAULT '',
  url_patterns_json TEXT NOT NULL DEFAULT '[]',
  dom_fingerprints_json TEXT NOT NULL DEFAULT '[]',
  iframe_selectors_json TEXT NOT NULL DEFAULT '[]',
  field_anchor_attrs_json TEXT NOT NULL DEFAULT '[]',
  table_row_selectors_json TEXT NOT NULL DEFAULT '[]',
  write_button_keywords_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  is_builtin INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bs_controlled_browser_policy (
  id TEXT PRIMARY KEY CHECK (id = 'default'),
  hub_origin TEXT NOT NULL DEFAULT 'http://127.0.0.1:3000',
  allowed_legacy_hosts_json TEXT NOT NULL DEFAULT '["*.corp.local","oa.example.internal","erp.example.internal"]',
  default_start_url TEXT NOT NULL DEFAULT '',
  sidecar_width_px INTEGER NOT NULL DEFAULT 420,
  require_hitl_for_writes INTEGER NOT NULL DEFAULT 1,
  block_password_fields INTEGER NOT NULL DEFAULT 1,
  enable_webmcp_probe INTEGER NOT NULL DEFAULT 1,
  max_iframe_depth INTEGER NOT NULL DEFAULT 6,
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TEXT NOT NULL
);
