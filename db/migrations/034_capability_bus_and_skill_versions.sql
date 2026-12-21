-- 034: Phase 1 Capability Bus Foundation
-- Adds explicit bindings between custom enterprise skills and read-only MCP tools,
-- and links MCP tools to ConnectorActionTemplate records for authenticated outbound forwarding.

CREATE TABLE IF NOT EXISTS custom_skill_mcp_bindings (
  skill_id TEXT NOT NULL,
  mcp_tool_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (skill_id, mcp_tool_id)
);

CREATE INDEX IF NOT EXISTS idx_skill_mcp_bindings_tool
  ON custom_skill_mcp_bindings (mcp_tool_id);

ALTER TABLE mcp_tools ADD COLUMN action_template_id TEXT;

CREATE INDEX IF NOT EXISTS idx_mcp_tools_action_template
  ON mcp_tools (action_template_id);
