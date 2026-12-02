-- Migration 015: Smart Document Compliance Review & Drafting Studio
-- Persists contract/bid compliance review runs and zero-hallucination/AI-assisted document drafts.

CREATE TABLE IF NOT EXISTS doc_compliance_reviews (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  scenario TEXT NOT NULL,
  file_name TEXT NOT NULL DEFAULT '',
  source_text TEXT NOT NULL DEFAULT '',
  matched_profiles_json TEXT NOT NULL DEFAULT '[]',
  applied_rule_ids_json TEXT NOT NULL DEFAULT '[]',
  risk_level TEXT NOT NULL DEFAULT '中风险',
  summary TEXT NOT NULL DEFAULT '',
  findings_json TEXT NOT NULL DEFAULT '[]',
  llm_model TEXT NOT NULL DEFAULT '',
  linked_work_item_id TEXT,
  department_id TEXT,
  data_origin TEXT NOT NULL DEFAULT 'live_business',
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_doc_reviews_scenario_created
  ON doc_compliance_reviews(scenario, created_at DESC);

CREATE TABLE IF NOT EXISTS doc_generated_drafts (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  doc_type TEXT NOT NULL,
  template_id TEXT NOT NULL,
  template_name TEXT NOT NULL,
  project_title TEXT NOT NULL DEFAULT '',
  target_profile_id TEXT,
  target_profile_name TEXT NOT NULL DEFAULT '',
  requirements_text TEXT NOT NULL DEFAULT '',
  generation_mode TEXT NOT NULL DEFAULT 'zero_hallucination_only',
  slots_json TEXT NOT NULL DEFAULT '[]',
  rendered_content TEXT NOT NULL DEFAULT '',
  llm_model TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '草稿编辑中',
  linked_review_id TEXT,
  department_id TEXT,
  data_origin TEXT NOT NULL DEFAULT 'live_business',
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_doc_drafts_type_updated
  ON doc_generated_drafts(doc_type, updated_at DESC);

-- Seed 1 realistic example compliance review (clearly marked seed_demo) so executives can inspect the report format immediately.
INSERT OR IGNORE INTO doc_compliance_reviews (
  id, title, scenario, file_name, source_text,
  matched_profiles_json, applied_rule_ids_json, risk_level, summary,
  findings_json, llm_model, linked_work_item_id, department_id,
  data_origin, created_by, created_at, updated_at
) VALUES (
  'REV-SEED-001',
  '宁夏100MW光伏组件采购合同（供应商初稿）',
  '采购合同',
  '宁夏100MW光伏组件采购合同初稿.docx',
  '甲方：星海新能源有限公司；乙方：隆基乐叶光伏科技有限公司。\n第四条 付款方式：合同签订后 3 个工作日内甲方支付合同总额 45% 作为预付款，设备发货前支付 55% 尾款，不预留质保金。\n第九条 违约责任：任何一方违约应承担守约方全部直接及间接损失，违约金不设上限。\n第十二条 争议解决：双方协商不成的，提交乙方所在地人民法院诉讼解决。',
  '[{"profileId":"KBP-SUP-001","name":"隆基绿能科技股份有限公司","kind":"供应商","matchedAlias":"隆基乐叶","pitfalls":"交期波动时需提前锁定产能违约金条款，且付款节点必须绑定到货开箱验收单。"}]',
  '["KBR-001","KBR-002","KBR-003"]',
  '高风险',
  '初稿共检出 2 项红线必拦项与 1 项高风险项：预付款高达 45% 且未留质保金，违约金未设封顶上限，争议管辖地偏向卖方。建议按标准条款退回修订后再走用印审批。',
  '[{"id":"FND-001","ruleId":"KBR-001","ruleTitle":"采购预付款比例上限与质保金保留红线","severity":"红线必拦","quote":"合同签订后 3 个工作日内甲方支付合同总额 45% 作为预付款，设备发货前支付 55% 尾款，不预留质保金。","riskAnalysis":"预付款比例达到 45%（超出公司 30% 红线），且发货前付清全款、未保留至少 5% 质保金，存在交付质量失控与资金敞口风险。","suggestedRewrite":"合同生效且乙方提供等额正规增值税专用发票后，甲方支付合同总额 20% 预付款；到货开箱验收合格后付至 75%；并网验收合格付至 95%；余款 5% 作为质保金于质保期满无质量异议后支付。","policyRef":"《2026年物资采购与付款红线管理办法》第三条","disposition":"待处理"},{"id":"FND-002","ruleId":"KBR-002","ruleTitle":"违约金与赔偿责任封顶要求","severity":"红线必拦","quote":"任何一方违约应承担守约方全部直接及间接损失，违约金不设上限。","riskAnalysis":"包含间接损失赔偿且无封顶上限，一旦出现工期延误或电网接入延期，将导致我方承担不可控连带赔偿责任。","suggestedRewrite":"任何一方违约仅赔偿对方实际直接经济损失，双方累计违约金与赔偿责任总额均不超过本合同总金额的 10%，且均不承担预期利润等间接损失。","policyRef":"《法务合同审查底线清单 v2026.1》第七条","disposition":"待处理"},{"id":"FND-003","ruleId":"KBR-003","ruleTitle":"争议解决与管辖法院偏好","severity":"高风险提示","quote":"双方协商不成的，提交乙方所在地人民法院诉讼解决。","riskAnalysis":"约定在供应商所在地起诉将显著提高我方异地维权与差旅诉讼成本。","suggestedRewrite":"双方协商不成的，任何一方均有权向甲方所在地（或项目所在地）有管辖权的人民法院提起诉讼。","policyRef":"《法务合同审查底线清单 v2026.1》第十一条","disposition":"待处理"}]',
  '演示示例预置（运行真实审查时调用服务端大模型）',
  NULL,
  NULL,
  'seed_demo',
  '系统预置',
  '2026-11-30 14:20:00',
  '2026-11-30 14:20:00'
);

-- Seed 1 realistic example generated bid draft (clearly marked seed_demo).
INSERT OR IGNORE INTO doc_generated_drafts (
  id, title, doc_type, template_id, template_name, project_title,
  target_profile_id, target_profile_name, requirements_text,
  generation_mode, slots_json, rendered_content, llm_model, status,
  linked_review_id, department_id, data_origin, created_by, created_at, updated_at
) VALUES (
  'DRF-SEED-001',
  '2026年华北园区分布式光伏EPC投标文件（示例底稿）',
  '投标文件',
  'KBT-001',
  '工商业分布式光伏EPC投标商务与技术响应标准骨架',
  '2026年华北园区12MW分布式光伏EPC总包项目',
  'KBP-CUS-001',
  '国网华北综合能源服务有限公司',
  '招标要求：工期 120 日历天，需提供电力工程施工总承包资质及近三年 2 个以上 10MW 级并网业绩，强调屋顶防水与安全文明施工方案。',
  'zero_hallucination_only',
  '[{"key":"project_name","label":"项目名称","sourceType":"manual_input","filledContent":"2026年华北园区12MW分布式光伏EPC总包项目","provenance":"人工输入项","zeroHallucination":true},{"key":"company_credentials","label":"公司资质与核心业绩（零幻觉直填）","sourceType":"fact_profile","filledContent":"已从「公司家底」档案卡直填最新电力总包资质与历史中标业绩","provenance":"真实档案卡直填","zeroHallucination":true},{"key":"technical_plan","label":"专项技术与工期保障方案","sourceType":"llm_generate","filledContent":"待点击「AI定向起草」或人工补充屋顶防渗漏及 120 天节点倒排计划","provenance":"由大模型结合招标要求与现行制度起草（需人工复核）","zeroHallucination":false}]',
  '# 2026年华北园区12MW分布式光伏EPC总包项目 投标响应文件\n\n## 一、企业核心资质与历史中标业绩（真实台账直填·零幻觉）\n- 电力工程施工总承包二级、承装（修、试）电力设施许可证三级、ISO9001/14001/45001 三体系认证均在有效期内。\n- 历史代表业绩：宁夏 100MW 集中式光伏 EPC、华东工商业分布式 18MW 屋顶电站群（均一次并网验收合格）。\n\n## 二、面向业主专项响应说明\n- 业主方：国网华北综合能源服务有限公司\n- 特别响应：严格按业主档案要求提供原厂质保函、第三方并网测试报告及全流程防渗漏验收记录。\n\n## 三、专项施工组织与工期保障方案\n【待定稿/智能起草区：请结合 120 日历天工期节点、组件排产与现场安全文明施工细则补充完善】',
  '',
  '草稿编辑中',
  NULL,
  NULL,
  'seed_demo',
  '系统预置',
  '2026-11-30 15:10:00',
  '2026-11-30 15:10:00'
);
