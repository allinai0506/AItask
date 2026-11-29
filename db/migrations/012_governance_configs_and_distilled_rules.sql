-- Migration 012: Persist Agent Distilled Rules & Non-Secret Extension Panel Configs

CREATE TABLE IF NOT EXISTS agent_distilled_rules (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  target_agent TEXT NOT NULL,
  condition_text TEXT NOT NULL,
  action_text TEXT NOT NULL,
  confidence INTEGER NOT NULL DEFAULT 90,
  hit_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('已发布生效', '待人工审核', '已停用')),
  version TEXT NOT NULL DEFAULT 'v1.0',
  source_ref TEXT,
  source_sample_id TEXT,
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agent_distilled_rules_status ON agent_distilled_rules(status);

CREATE TABLE IF NOT EXISTS system_extension_configs (
  config_key TEXT PRIMARY KEY CHECK (config_key IN ('bridge_storage', 'directory_sso')),
  config_json TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO agent_distilled_rules (
  id, title, target_agent, condition_text, action_text, confidence, hit_count, status, version, source_ref, source_sample_id, created_by, updated_at
) VALUES
  (
    'RULE-001',
    '性能与压测类交付物量化指标硬校验',
    '交付物 AI 验收辅审引擎',
    '验收标准含「压测 / 并发 / 响应时间」',
    '缺少并发数、错误率或 P99 延迟任一指标时，结论强制降级为「需补充材料」',
    96, 19, '已发布生效', 'v1.2', 'BASELINE', NULL, 'system', '2026-11-28 00:00:00'
  ),
  (
    'RULE-002',
    '高风险写回 ERP 动作双人复核边界',
    'Master Agent · DAG 调度器',
    '执行步骤调用 SAP / 用友 / 金蝶 状态写回工具且涉及金额字段',
    '自动插入「人工审批卡点」节点，严禁 Agent 静默自动执行',
    99, 34, '已发布生效', 'v1.1', 'BASELINE', NULL, 'system', '2026-11-28 00:00:00'
  ),
  (
    'RULE-003',
    '跨部门依赖阻塞 24 小时自动升级策略',
    '风控巡检与自动催办 Agent',
    'P0/P1 任务处于「阻塞」状态超过 24 小时且催办未响应',
    '自动抄送关联部门负责人并生成风险升级简报',
    91, 12, '待人工审核', 'v1.3-rc', 'BASELINE', NULL, 'system', '2026-11-28 00:00:00'
  );
