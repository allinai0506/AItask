-- Migration 016: Goal-Driven Autonomous Agent Missions & Enterprise Skills Execution History

CREATE TABLE IF NOT EXISTS agent_goal_missions (
  id TEXT PRIMARY KEY,
  goal_text TEXT NOT NULL,
  focus_area TEXT NOT NULL DEFAULT '综合经营专项',
  status TEXT NOT NULL DEFAULT '已完成',
  plan_summary TEXT NOT NULL DEFAULT '',
  steps_json TEXT NOT NULL DEFAULT '[]',
  findings_json TEXT NOT NULL DEFAULT '[]',
  executive_report TEXT NOT NULL DEFAULT '',
  proposed_actions_json TEXT NOT NULL DEFAULT '[]',
  connector_boundary_note TEXT NOT NULL DEFAULT '',
  llm_model TEXT NOT NULL DEFAULT '',
  department_id TEXT,
  data_origin TEXT NOT NULL DEFAULT 'live_business',
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agent_goal_missions_created
  ON agent_goal_missions(created_at DESC);

-- Seed 1 realistic executive demonstration mission (clearly tagged seed_demo) illustrating
-- the full Plan -> Skill -> Observe -> Dynamic Replan -> Human Approval workflow.
INSERT OR IGNORE INTO agent_goal_missions (
  id, goal_text, focus_area, status, plan_summary,
  steps_json, findings_json, executive_report, proposed_actions_json,
  connector_boundary_note, llm_model, department_id, data_origin,
  created_by, created_at, updated_at
) VALUES (
  'MSN-SEED-001',
  '帮我检查一下本月所有正在执行的采购项目，找出存在合同风险、付款异常和进度延期的项目，并给我一份处理建议。',
  '采购与合同体检',
  '待人工批准动作',
  '先跨系统盘点在执行采购项目、待办进度与已存合同审查记录，发现高风险采购合同后动态追加供应商历史踩坑档案与现行付款红线制度核验，最终形成带证据链的处置建议与待批动作。',
  '[{"round":1,"thought":"首先需要跨系统盘点当前正在推进的采购类项目、任务延期情况、已接入信号以及合同合规审查记录，定位异常焦点。","skillName":"enterprise.cross_system_reconcile","skillDisplayName":"跨系统采购与项目异常对账","skillInput":{"keyword":"采购","includeOverdue":true,"includeReviews":true},"status":"succeeded","observationSummary":"盘点发现 1 份高风险采购合同初稿（宁夏100MW光伏组件采购合同，检出 2 条红线必拦项）及关联采购任务进度风险。","evidenceCount":3,"evidenceRefs":["宁夏100MW光伏组件采购合同（供应商初稿）","跨系统台账对账快照"],"replanReason":"","durationMs":42,"executedAt":"2026-12-01 09:30:12"},{"round":2,"thought":"第 1 步发现组件采购合同中涉及「隆基乐叶」且预付款高达 45%、无质保金，需动态追加一步查询企业知识库，核实该供应商别名档案的历史踩坑记录及现行有效付款红线制度。","skillName":"knowledge.search_and_resolve","skillDisplayName":"企业知识库与别名档案核验","skillInput":{"query":"隆基乐叶 预付款 质保金"},"status":"succeeded","observationSummary":"别名识别命中「隆基绿能科技股份有限公司」（提醒：需锁定产能违约金并绑定到货开箱验收单），并命中现行有效《2026年物资采购与付款红线管理办法》（已自动屏蔽废止旧版）。","evidenceCount":2,"evidenceRefs":["隆基绿能科技股份有限公司业务档案","2026年物资采购与付款红线管理办法"],"replanReason":"因第 1 步检出 45% 预付款高风险合同，自主追加供应商档案与现行红线条款核验","durationMs":28,"executedAt":"2026-12-01 09:30:13"}]',
  '[{"id":"MF-001","category":"合同红线风险","severity":"高","title":"宁夏100MW光伏组件采购合同预付款超红线且无质保金","evidenceSummary":"供应商初稿约定预付款 45% 且发货前付清全款、违约金不设上限，直接违反现行《2026年物资采购与付款红线管理办法》（预付款上限 30%、质保金不少于 5%）。","recommendation":"暂停用印，要求采购部按标准改写条款压降预付款至 20% 并保留 5% 质保金，同步锁定违约金 10% 上限。","sources":["合规审查报告","企业现行制度库"]},{"id":"MF-002","category":"供应商履约提醒","severity":"中","title":"供应商历史档案提示需绑定到货开箱验收节点","evidenceSummary":"企业档案库通过别名「隆基乐叶」自动匹配至隆基绿能档案，历史踩坑记录要求付款节点必须绑定到货开箱验收单并提前约定产能违约金。","recommendation":"在二审合同付款条款中显式增加「凭双方签署的到货开箱验收单付款」前提条件。","sources":["企业业务档案与别名表"]}]',
  '# 本月在执行采购项目综合体检报告\n\n## 一、核心结论\n本次跨系统盘点重点聚焦在执行采购项目、合同合规审查台账及企业现行付款制度，共识别 **1 项高风险合同红线阻断项** 与 **1 项供应商履约防踩坑提醒**。\n\n## 二、重点风险与证据依据\n1. **【红线必拦】组件采购合同付款条件与违约责任严重失衡**\n   - 证据来源：合规审查记录《宁夏100MW光伏组件采购合同（供应商初稿）》与现行有效制度《2026年物资采购与付款红线管理办法》。\n   - 问题事实：初稿预付款达 45%、发货前付清余款且违约金上不封顶。\n2. **【档案预警】供应商履约节点需提前加固**\n   - 证据来源：企业业务档案卡（经别名「隆基乐叶」自动映射）。\n   - 历史经验：需将到货开箱验收单作为付款前置条件，避免质量争议导致资金被动。\n\n## 三、建议立即批准的执行动作\n请在下方「待人工批准动作台」核对并一键批准创建合规整改待办与发起法务复核提醒。',
  '[{"id":"ACT-SEED-001","actionType":"create_workitem_todo","title":"下发《宁夏100MW光伏组件采购合同》红线条款整改待办","detail":"要求采购与法务按现行制度将预付款压降至 20% 以内、补齐 5% 质保金条款并约定 10% 违约金上限（批准后严格按七要素门禁创建，未指定责任人/日期时暂存为待确认任务）。","riskLevel":"high","status":"待批准","payload":{"title":"合规整改：宁夏100MW光伏组件采购合同付款与违约条款修订","objective":"完成组件采购合同预付款比例、质保金及违约金上限修订并通过法务复核","priority":"P0","acceptanceCriteria":"预付款不超过30%、保留不少于5%质保金、违约金封顶10%，并经法务书面确认"}},{"id":"ACT-SEED-002","actionType":"send_external_reminder","title":"向采购与法务相关方发送高风险合同暂停用印预警","detail":"通过已配置的企业外部消息通道推送风险预警；若尚未配置外部连接器凭据，系统将如实标为「待配置连接器」，绝不伪造送达成功。","riskLevel":"high","status":"待批准","payload":{"title":"高风险采购合同暂停用印预警","summary":"宁夏100MW光伏组件采购合同检出 45% 预付款与无限违约责任红线风险，请先完成修订再走审批。"}}]',
  '说明：本次排查已覆盖系统内全部项目、任务、合规审查与知识库现行台账；外部 ERP/OA 实时连接器尚未配置生产凭据，相关外部数据以已同步台账为准。',
  '演示示例预置（发起新目标时由服务端真实大模型驱动多轮规划）',
  NULL,
  'seed_demo',
  '系统预置',
  '2026-12-01 09:30:15',
  '2026-12-01 09:30:15'
);
