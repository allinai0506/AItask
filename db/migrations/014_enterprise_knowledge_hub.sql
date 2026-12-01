-- Migration 014: Enterprise Pragmatic Knowledge Hub (4-Pillar Engineering Architecture)
-- 1) 5 Core Business Profiles + Alias Mapping (Light Semantic Layer)
-- 2) 4-Bucket Knowledge Documents + Clause/Row Chunks + Effective/Obsolete Version Switch
-- 3) Natural-Language Review Checklist Rules
-- 4) Document Templates + Zero-Hallucination Fact/Knowledge/AI Slot Definitions

CREATE TABLE IF NOT EXISTS knowledge_business_profiles (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('客户', '供应商', '项目', '合同', '公司家底')),
  name TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL DEFAULT '',
  attributes_json TEXT NOT NULL DEFAULT '{}',
  pitfalls TEXT NOT NULL DEFAULT '',
  department_id TEXT,
  status TEXT NOT NULL DEFAULT '现行有效' CHECK (status IN ('现行有效', '已停用')),
  data_origin TEXT NOT NULL DEFAULT 'live_business' CHECK (data_origin IN ('live_business', 'seed_demo')),
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_kb_profiles_kind_status ON knowledge_business_profiles(kind, status);
CREATE INDEX IF NOT EXISTS idx_kb_profiles_dept ON knowledge_business_profiles(department_id);

CREATE TABLE IF NOT EXISTS knowledge_documents (
  id TEXT PRIMARY KEY,
  bucket TEXT NOT NULL CHECK (bucket IN ('制度与红线', '公司家底与业绩', '优秀范本与片段', '项目过程文件')),
  title TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT 'v1.0',
  status TEXT NOT NULL DEFAULT '现行有效' CHECK (status IN ('现行有效', '已废止')),
  department_id TEXT,
  file_name TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL DEFAULT 'txt',
  raw_content TEXT NOT NULL,
  chunks_json TEXT NOT NULL DEFAULT '[]',
  tags_json TEXT NOT NULL DEFAULT '[]',
  effective_date TEXT NOT NULL DEFAULT '',
  data_origin TEXT NOT NULL DEFAULT 'live_business' CHECK (data_origin IN ('live_business', 'seed_demo')),
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_kb_docs_bucket_status ON knowledge_documents(bucket, status);
CREATE INDEX IF NOT EXISTS idx_kb_docs_dept ON knowledge_documents(department_id);

CREATE TABLE IF NOT EXISTS knowledge_review_rules (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  scenario TEXT NOT NULL CHECK (scenario IN ('采购合同', '销售合同', 'EPC工程合同', '招标文件核查', '标书合规检查', '通用文书')),
  severity TEXT NOT NULL CHECK (severity IN ('红线必拦', '高风险提示', '建议优化')),
  check_criteria TEXT NOT NULL,
  suggested_clause TEXT NOT NULL DEFAULT '',
  policy_ref TEXT NOT NULL DEFAULT '',
  source_doc_id TEXT,
  status TEXT NOT NULL DEFAULT '已启用' CHECK (status IN ('已启用', '草稿待审', '已停用')),
  hit_count INTEGER NOT NULL DEFAULT 0,
  department_id TEXT,
  data_origin TEXT NOT NULL DEFAULT 'live_business' CHECK (data_origin IN ('live_business', 'seed_demo')),
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_kb_rules_scenario_status ON knowledge_review_rules(scenario, status);

CREATE TABLE IF NOT EXISTS knowledge_doc_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  doc_type TEXT NOT NULL CHECK (doc_type IN ('投标文件', '招标文件', '标准合同', '项目周报', '专项汇报')),
  description TEXT NOT NULL DEFAULT '',
  skeleton_content TEXT NOT NULL,
  slots_json TEXT NOT NULL DEFAULT '[]',
  version TEXT NOT NULL DEFAULT 'v1.0',
  status TEXT NOT NULL DEFAULT '现行有效' CHECK (status IN ('现行有效', '已废止')),
  department_id TEXT,
  data_origin TEXT NOT NULL DEFAULT 'live_business' CHECK (data_origin IN ('live_business', 'seed_demo')),
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_kb_templates_type_status ON knowledge_doc_templates(doc_type, status);

-- Baseline practical Chinese enterprise knowledge pack (seed_demo provenance)
INSERT OR IGNORE INTO knowledge_business_profiles (
  id, kind, name, aliases_json, summary, attributes_json, pitfalls, department_id, status, data_origin, created_by, updated_at
) VALUES
  (
    'KBP-001',
    '客户',
    '华东新能源科技有限公司',
    '["华东能源","华东新能源","HD-003","华东工商业屋顶业主"]',
    '苏浙沪皖重点工商业屋顶光伏战略大客户，累计合作装机 180MW，付款信用 A 级。',
    '{"信用等级":"A级","结算周期":"验收合格后30日内","常用合同类型":"EMC/EPC混合合同","对接负责人":"陈总"}',
    '对屋顶彩钢瓦防水验收标准极严，合同中必须明确原屋面漏水责任界定，避免连带免责争议。',
    NULL,
    '现行有效',
    'seed_demo',
    'system',
    '2026-11-28 09:00:00'
  ),
  (
    'KBP-002',
    '供应商',
    '江苏天合光能组件事业部',
    '["天合组件","天合光能","SUP-TH-01","N型组件主供"]',
    'N型 TOPCon 580W+ 双面双玻组件核心战略供应商，支持框架锁价与分批交付。',
    '{"供应品类":"N型双面光伏组件","标准质保":"12年产品质保/30年功率质保","账期条件":"预付20%，到货EL抽检合格付70%，质保金10%"}',
    '旺季排产紧张，合同必须约定逾期交货每日 0.1% 违约金且明确 EL 隐裂抽检不合格 72 小时免费换货。',
    NULL,
    '现行有效',
    'seed_demo',
    'system',
    '2026-11-28 09:00:00'
  ),
  (
    'KBP-003',
    '公司家底',
    '电力工程施工总承包二级资质',
    '["电总二级","施工总包二级","电力二级资质"]',
    '住建部核发电力工程施工总承包二级及承装（修、试）电力设施许可证三级，覆盖 220kV 以下送变电与光伏电站总包。',
    '{"证书编号":"D232089114","发证机关":"住房和城乡建设部门","有效期至":"2028-12-31","适用标段":"工商业屋顶及100MW级集中式光伏EPC"}',
    '投标前需核对安全生产许可证同步年检有效期，切勿附带已过期的旧版扫描件。',
    NULL,
    '现行有效',
    'seed_demo',
    'system',
    '2026-11-28 09:00:00'
  ),
  (
    'KBP-004',
    '公司家底',
    '宁夏 100MW 集中式光伏 EPC 示范业绩',
    '["宁夏100MW业绩","宁夏示范项目","2025集中式业绩"]',
    '2025 年 11 月全容量并网交付，实测首年系统效率 PR 达 84.3%，零安全事故获业主书面表扬。',
    '{"合同金额":"3.42亿元","装机容量":"100MW","并网时间":"2025-11-20","业主单位":"宁夏绿电能源集团","验收证明":"已归档竣工验收报告"}',
    '对外投标引用合同金额须与竣工结算单保持一致，不得四舍五入引发废标质疑。',
    NULL,
    '现行有效',
    'seed_demo',
    'system',
    '2026-11-28 09:00:00'
  ),
  (
    'KBP-005',
    '合同',
    '2026 年度华东屋顶光伏集群框架运维合同',
    '["华东运维框架","HT-2026-HD09","屋顶集群运维协议"]',
    '覆盖苏浙沪皖 800MW+ 在运工商业屋顶电站，约定综合发电效率 PR 红线不低于 82.5%。',
    '{"合同总额":"1,860万元/年","服务期限":"2026-01-01 至 2027-12-31","核心KPI":"PR ≥ 82.5%，故障响应 ≤ 4小时"}',
    '每季度需在 5 日前提交 SCADA 发电对账报告，逾期提交会影响当期服务费结算。',
    NULL,
    '现行有效',
    'seed_demo',
    'system',
    '2026-11-28 09:00:00'
  );

INSERT OR IGNORE INTO knowledge_documents (
  id, bucket, title, version, status, department_id, file_name, format, raw_content, chunks_json, tags_json, effective_date, data_origin, created_by, updated_at
) VALUES
  (
    'KBD-001',
    '制度与红线',
    '企业合同法务审查红线与付款底线管理办法（2026版）',
    'v2.6',
    '现行有效',
    NULL,
    '合同法务审查红线2026版.md',
    'md',
    '第一条 预付款比例红线：所有采购与 EPC 分包合同预付款原则上不得超过合同含税总额的 30%；超过 20% 须要求对方提供等额银行见索即付保函。\n\n第二条 违约责任与赔偿上限：我方作为履约方时，违约金累计上限不得超过合同总额的 10%，严禁接受“无限连带赔偿”或“间接利润损失赔偿”条款。\n\n第三条 质保金与验收闭环：质保金比例不超过合同总额 5%~10%，质保期满且无未决质量争议后 15 个工作日内无息退还；不得接受“以第三方最终业主付款为前提”的背靠背无限期拖延条款。\n\n第四条 争议管辖地：原则上优先约定我方所在地人民法院诉讼或仲裁机构，涉及单笔金额超 500 万元的异地管辖须报法务与分管副总裁特批。',
    '[{"index":1,"heading":"第一条 预付款比例红线","content":"第一条 预付款比例红线：所有采购与 EPC 分包合同预付款原则上不得超过合同含税总额的 30%；超过 20% 须要求对方提供等额银行见索即付保函。"},{"index":2,"heading":"第二条 违约责任与赔偿上限","content":"第二条 违约责任与赔偿上限：我方作为履约方时，违约金累计上限不得超过合同总额的 10%，严禁接受“无限连带赔偿”或“间接利润损失赔偿”条款。"},{"index":3,"heading":"第三条 质保金与验收闭环","content":"第三条 质保金与验收闭环：质保金比例不超过合同总额 5%~10%，质保期满且无未决质量争议后 15 个工作日内无息退还；不得接受“以第三方最终业主付款为前提”的背靠背无限期拖延条款。"},{"index":4,"heading":"第四条 争议管辖地","content":"第四条 争议管辖地：原则上优先约定我方所在地人民法院诉讼或仲裁机构，涉及单笔金额超 500 万元的异地管辖须报法务与分管副总裁特批。"}]',
    '["合同红线","预付款","违约金","管辖权"]',
    '2026-01-01',
    'seed_demo',
    'system',
    '2026-11-28 09:00:00'
  ),
  (
    'KBD-002',
    '制度与红线',
    '企业合同审批管理办法（2023旧版-已废止）',
    'v1.0',
    '已废止',
    NULL,
    '合同审批办法2023旧版.txt',
    'txt',
    '第一条 旧版规定：采购合同预付款上限为 40%，且无需提供银行保函。（注：本制度已于 2026 年 1 月废止，切勿作为现行审查依据）',
    '[{"index":1,"heading":"第一条 旧版规定","content":"第一条 旧版规定：采购合同预付款上限为 40%，且无需提供银行保函。（注：本制度已于 2026 年 1 月废止，切勿作为现行审查依据）"}]',
    '["已废止","旧版制度"]',
    '2023-03-01',
    'seed_demo',
    'system',
    '2026-01-02 09:00:00'
  ),
  (
    'KBD-003',
    '优秀范本与片段',
    '光伏 EPC 投标文件——质量保障与售后服务承诺标准章节',
    'v3.1',
    '现行有效',
    NULL,
    '标书售后与质量保障范本.md',
    'md',
    '第一章 质量全流程管控体系\n实行组件到货 100% 外观查验与不少于 5% 比例 EL 隐裂抽检，建立一组件一码可追溯台账，施工过程严格执行隐蔽工程三检制（自检、互检、专检）。\n\n第二章 售后服务与应急响应承诺\n承诺设立 7×24 小时专属运维热线与 SCADA 远程智能监控；一般故障 2 小时内远程定位，影响并网发电的重大故障 4 小时内备件与工程师抵达现场，24 小时内恢复发电。',
    '[{"index":1,"heading":"第一章 质量全流程管控体系","content":"第一章 质量全流程管控体系\n实行组件到货 100% 外观查验与不少于 5% 比例 EL 隐裂抽检，建立一组件一码可追溯台账，施工过程严格执行隐蔽工程三检制（自检、互检、专检）。"},{"index":2,"heading":"第二章 售后服务与应急响应承诺","content":"第二章 售后服务与应急响应承诺\n承诺设立 7×24 小时专属运维热线与 SCADA 远程智能监控；一般故障 2 小时内远程定位，影响并网发电的重大故障 4 小时内备件与工程师抵达现场，24 小时内恢复发电。"}]',
    '["标书范本","售后服务","质量管控","EPC"]',
    '2026-06-01',
    'seed_demo',
    'system',
    '2026-11-28 09:00:00'
  ),
  (
    'KBD-004',
    '公司家底与业绩',
    '2024-2026 年度公司中标光伏项目业绩汇总表',
    'v2.0',
    '现行有效',
    NULL,
    '近三年光伏业绩表.csv',
    'csv',
    '项目名称,装机容量,合同金额,并网日期,业主单位\n宁夏100MW集中式光伏EPC示范项目,100MW,3.42亿元,2025-11-20,宁夏绿电能源集团\n苏州工业园28MW屋顶分布式光伏项目,28MW,9,180万元,2025-06-15,华东新能源科技有限公司\n嘉兴物流园15MW彩钢瓦光伏项目,15MW,4,850万元,2024-10-12,嘉兴现代物流发展有限公司',
    '[{"index":1,"heading":"业绩行 #1","content":"项目名称: 宁夏100MW集中式光伏EPC示范项目 | 装机容量: 100MW | 合同金额: 3.42亿元 | 并网日期: 2025-11-20 | 业主单位: 宁夏绿电能源集团"},{"index":2,"heading":"业绩行 #2","content":"项目名称: 苏州工业园28MW屋顶分布式光伏项目 | 装机容量: 28MW | 合同金额: 9,180万元 | 并网日期: 2025-06-15 | 业主单位: 华东新能源科技有限公司"},{"index":3,"heading":"业绩行 #3","content":"项目名称: 嘉兴物流园15MW彩钢瓦光伏项目 | 装机容量: 15MW | 合同金额: 4,850万元 | 并网日期: 2024-10-12 | 业主单位: 嘉兴现代物流发展有限公司"}]',
    '["公司业绩","标书素材","光伏EPC"]',
    '2026-10-01',
    'seed_demo',
    'system',
    '2026-11-28 09:00:00'
  );

INSERT OR IGNORE INTO knowledge_review_rules (
  id, title, scenario, severity, check_criteria, suggested_clause, policy_ref, source_doc_id, status, hit_count, department_id, data_origin, created_by, updated_at
) VALUES
  (
    'KBR-001',
    '预付款上限与银行保函硬约束',
    '采购合同',
    '红线必拦',
    '检查合同付款条款：预付款比例不得超过合同含税总价的 30%；若预付款高于 20%，必须同时约定对方提供等额见索即付银行预付款保函。',
    '建议修改为：合同生效且甲方收到乙方开具的等额增值税专用发票及见索即付银行预付款保函后 10 个工作日内，甲方支付合同总价的 20% 作为预付款。',
    '《企业合同法务审查红线与付款底线管理办法（2026版）》第一条',
    'KBD-001',
    '已启用',
    14,
    NULL,
    'seed_demo',
    'system',
    '2026-11-28 09:00:00'
  ),
  (
    'KBR-002',
    '禁止无限连带与间接损失赔偿',
    'EPC工程合同',
    '红线必拦',
    '检查违约责任章节：我方累计赔偿与违约金上限不得超过合同总价 10%，严禁出现“赔偿全部直接及间接损失（含停产/预期利润损失）”或无上限违约条款。',
    '建议修改为：无论基于何种原因，乙方在本合同项下承担的违约金及赔偿责任累计总额不超过本合同含税总价的 10%，且不包含任何间接损失或预期利润损失。',
    '《企业合同法务审查红线与付款底线管理办法（2026版）》第二条',
    'KBD-001',
    '已启用',
    9,
    NULL,
    'seed_demo',
    'system',
    '2026-11-28 09:00:00'
  ),
  (
    'KBR-003',
    '背靠背无限期付款风险拦截',
    '销售合同',
    '高风险提示',
    '检查回款条件：警惕“待最终业主/总包方付款后再行支付”且未约定最晚付款截止日的背靠背条款，容易形成长期坏账。',
    '建议补充最晚兜底期限：无论第三方款项是否到位，甲方均应于竣工验收合格满 90 日内结清全部应付进度款。',
    '《企业合同法务审查红线与付款底线管理办法（2026版）》第三条',
    'KBD-001',
    '已启用',
    11,
    NULL,
    'seed_demo',
    'system',
    '2026-11-28 09:00:00'
  ),
  (
    'KBR-004',
    '招标文件实质性废标项（★号条款）逐条核验',
    '招标文件核查',
    '红线必拦',
    '自动扫描招标文件中带 ★、▲、“必须”、“废标”、“否决投标”字样的强制条款，核对资质等级、业绩年限、联合体限制、投标保证金截止时间是否与我司家底匹配。',
    '输出《实质性响应偏离表》，任一 ★ 号项不满足须在截标前 5 个工作日发起澄清或提报领导评估是否弃标。',
    '投标合规内控标准',
    NULL,
    '已启用',
    7,
    NULL,
    'seed_demo',
    'system',
    '2026-11-28 09:00:00'
  );

INSERT OR IGNORE INTO knowledge_doc_templates (
  id, name, doc_type, description, skeleton_content, slots_json, version, status, department_id, data_origin, created_by, updated_at
) VALUES
  (
    'KBT-001',
    '光伏 EPC 项目投标文件标准骨架（技术标+商务资质）',
    '投标文件',
    '用于工商业及集中式光伏 EPC 投标：资质与业绩表直连公司家底库零幻觉填入，质量与售后章节复用中标范本，技术响应按招标评分项定向生成。',
    '# {{项目名称}} 投标文件\n\n## 一、投标人基本情况与目标客户理解\n{{客户概况与历史合作}}\n\n## 二、企业核心资质证明（直取家底库）\n{{企业核心资质清单}}\n\n## 三、近三年同类光伏项目业绩表（直取家底库）\n{{近三年同类业绩表}}\n\n## 四、质量管控与售后服务承诺（复用中标范本）\n{{质量与售后服务承诺}}\n\n## 五、针对本次招标评分项的技术实施方案\n{{技术实施方案应答}}',
    '[{"key":"项目名称","label":"投标项目名称","sourceType":"manual_input","instruction":"填入本次招标文件载明的完整项目名称"},{"key":"客户概况与历史合作","label":"客户档案与历史关注点","sourceType":"fact_profile","profileKind":"客户","instruction":"直接从客户档案卡提取合作背景与验收关注重点"},{"key":"企业核心资质清单","label":"公司有效资质证书","sourceType":"fact_profile","profileKind":"公司家底","instruction":"严禁编造证号与有效期，直接从现行有效家底档案卡读取"},{"key":"近三年同类业绩表","label":"结构化业绩明细","sourceType":"knowledge_bucket","bucket":"公司家底与业绩","queryHint":"光伏 业绩","instruction":"从公司家底与业绩桶提取现行有效业绩数据行"},{"key":"质量与售后服务承诺","label":"标准质量与售后范本","sourceType":"knowledge_bucket","bucket":"优秀范本与片段","queryHint":"售后服务 质量","instruction":"直接引用现行有效中标标书范本段落"},{"key":"技术实施方案应答","label":"针对评分项的定制方案","sourceType":"llm_generate","instruction":"结合招标文件技术规格书与评分标准逐项起草，并标注参考依据"}]',
    'v2.1',
    '现行有效',
    NULL,
    'seed_demo',
    'system',
    '2026-11-28 09:00:00'
  ),
  (
    'KBT-002',
    '合同法务合规审查意见书（OA 审批回填标准件）',
    '标准合同',
    '对 OA 或外部导入的采购/销售/EPC 合同执行红线检查后，生成可直接贴回 OA 审批意见栏的标准结论与修订清单。',
    '# 合同合规审查意见书\n\n## 一、相对方资信与历史雷点提醒\n{{相对方档案与雷点}}\n\n## 二、适用现行审查制度依据\n{{现行制度依据}}\n\n## 三、逐条风险清单与修订建议\n{{合规风险与改写建议}}\n\n## 四、总体审批结论建议\n{{审批建议结论}}',
    '[{"key":"相对方档案与雷点","label":"客户或供应商档案及历史雷点","sourceType":"fact_profile","profileKind":"供应商","instruction":"自动关联相对方档案卡与过往合作雷点"},{"key":"现行制度依据","label":"现行有效审查红线","sourceType":"knowledge_bucket","bucket":"制度与红线","queryHint":"预付款 违约金 质保金","instruction":"仅引用状态为「现行有效」的公司红线条款，自动屏蔽已废止制度"},{"key":"合规风险与改写建议","label":"逐条风险与标准改写话术","sourceType":"llm_generate","instruction":"逐条对照已启用审查规则输出风险级别、原文位置与标准修改话术"},{"key":"审批建议结论","label":"给领导的拍板建议","sourceType":"llm_generate","instruction":"给出「可直接通过 / 附条件修订后通过 / 触及红线建议退回」明确建议"}]',
    'v1.4',
    '现行有效',
    NULL,
    'seed_demo',
    'system',
    '2026-11-28 09:00:00'
  );
