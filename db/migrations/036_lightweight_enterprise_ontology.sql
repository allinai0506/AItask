-- Migration 036: Lightweight Enterprise Ontology Layer
-- Phase 3: Configurable business objects, typed attributes, lifecycle states, directed relations,
-- source bindings (ERP/Weaver E9/MCP), confidentiality/RBAC visibility, and concrete instance links.

CREATE TABLE IF NOT EXISTS ontology_object_types (
  id TEXT PRIMARY KEY,
  object_key TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '业务对象',
  primary_key_field TEXT NOT NULL DEFAULT 'id',
  attributes_json TEXT NOT NULL DEFAULT '[]',
  lifecycle_states_json TEXT NOT NULL DEFAULT '[]',
  source_bindings_json TEXT NOT NULL DEFAULT '[]',
  confidentiality_level TEXT NOT NULL DEFAULT 'public',
  allowed_role_codes_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  is_builtin INTEGER NOT NULL DEFAULT 0,
  version TEXT NOT NULL DEFAULT 'v1.0',
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ontology_relations (
  id TEXT PRIMARY KEY,
  relation_key TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  from_object_key TEXT NOT NULL,
  to_object_key TEXT NOT NULL,
  cardinality TEXT NOT NULL DEFAULT '1:N',
  description TEXT NOT NULL DEFAULT '',
  join_hint TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  is_builtin INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ontology_relations_from
  ON ontology_relations(from_object_key);

CREATE INDEX IF NOT EXISTS idx_ontology_relations_to
  ON ontology_relations(to_object_key);

CREATE TABLE IF NOT EXISTS ontology_object_links (
  id TEXT PRIMARY KEY,
  relation_key TEXT NOT NULL,
  from_object_key TEXT NOT NULL,
  from_entity_id TEXT NOT NULL,
  to_object_key TEXT NOT NULL,
  to_entity_id TEXT NOT NULL,
  source_system TEXT NOT NULL DEFAULT 'HAFlow',
  confidentiality_level TEXT NOT NULL DEFAULT 'public',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ontology_links_unique
  ON ontology_object_links(relation_key, from_object_key, from_entity_id, to_object_key, to_entity_id);

CREATE INDEX IF NOT EXISTS idx_ontology_links_from
  ON ontology_object_links(from_object_key, from_entity_id);

CREATE INDEX IF NOT EXISTS idx_ontology_links_to
  ON ontology_object_links(to_object_key, to_entity_id);
