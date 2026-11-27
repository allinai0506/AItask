import {
  Approval,
  AuditEvent,
  Evidence,
  Execution,
  MetricDefinition,
  RiskAlert,
  WorkDiscovery,
} from '../types/domain';

export const SEED_DISCOVERIES: WorkDiscovery[] = [
  {
    id: 'DISC-301', category: '潜在专项项目',
    title: '跨区域 ERP 对账导出超时与退货冲红口径不一致，建议立项治理',
    problemSummary: '过去 14 天内，AI 在钉钉、企业微信、邮件、ERP 告警与 GitHub 中连续捕获 5 条独立信号：华东与华南共 16 家制造业大客户在月结对账中同时遭遇「504 导出超时」与「退货冲红/税率尾差」两类系统性问题，已直接威胁 Q4 续费与 12 月回款。',
    relatedSignalIds: ['SIG-2026-091', 'SIG-2026-092', 'SIG-2026-089', 'SIG-2026-087', 'SIG-2026-082'],
    relatedWorkItemIds: ['WI-1003', 'WI-1004', 'WI-1008'],
    evidenceSummary: '关联 5 条跨系统原始信号（ERP-BILL-202611-881、GH-ISS-412、MAIL-RFC-440219、DT-MSG-992841、TMEET-884-219-063）与 3 项受阻工作事项；涉及 16 家重点客户，潜在影响 Q4 回款与续费额约 ¥680 万。',
    aiReasoning: '现有处理方式分散在研发修 Bug（WI-1004）与财务手工对账（WI-1003）两个孤立点上，缺少统一的「税率精度规范 + 退货冲红主数据契约 + 客户双轨验收」专项编排。建议立项为跨部门治理专项，并自动拆解 3 项协同子任务闭环根治。',
    suggestedActionType: '创建项目', suggestedActionLabel: '批准创建专项项目并生成 3 项协同子任务',
    suggestedProjectDraft: {
      name: '跨区域 ERP 对账稳定性与口径一致性根治专项', code: 'PRJ-105',
      objective: '在 12 月 15 日前根治华东/华南大客户对账 504 超时、退货冲红映射缺失与税率尾差问题，实现月结零人工修补。',
      departmentId: 'dept-prod', ownerId: 'usr-lin', priority: 'P0',
      startDate: '2026-11-26', endDate: '2026-12-15',
      subtasks: [
        { title: '统一 ERP 结算单税率小数精度与退货冲红原单号契约规范', objective: '明确产品、研发、财务三方一致的冲红与税率计算口径，消除 ¥1,240.50 类尾差。', departmentId: 'dept-prod', ownerId: 'usr-lin', assigneeType: 'human', assigneeId: 'usr-he', startDate: '2026-11-26', dueDate: '2026-12-01', acceptanceCriteria: '财务部吴静与研发部陈墨联合签字确认字段与精度契约文档。' },
        { title: '部署华东/华南双区 ERP 异步对账导出网关与压测回归', objective: '彻底消除 1.5 万行以上对账明细 504 网关超时问题。', departmentId: 'dept-rd', ownerId: 'usr-chen', assigneeType: 'agent', assigneeId: 'agt-exec', startDate: '2026-12-01', dueDate: '2026-12-05', acceptanceCriteria: '50 并发导出 P99 ≤ 2.0s，自动化回归覆盖 16 家重点客户样本数据。' },
        { title: '执行 16 家受影响重点客户 11 月对账单双轨核对与主动回访', objective: '在 12 月回款窗口前完成客户侧体验修复，防止续费风险扩散。', departmentId: 'dept-ops', ownerId: 'usr-xu', assigneeType: 'human', assigneeId: 'usr-ma', startDate: '2026-12-05', dueDate: '2026-12-10', acceptanceCriteria: '16 家客户全部完成对账单确认且客户满意度反馈 ≥ 4.8。' },
      ],
    },
    impactScope: '财务部 · 研发部 · 产品部 · 运营部（涉及 16 家大客户）', priority: 'P0', confidence: 0.89,
    hasCounterEvidence: true,
    counterEvidenceDetail: '存在部分反证：华北区 9 家大客户使用旧版离线 CSV 模板，过去 30 天未报告 504 超时或税率尾差。立项改造时需评估是否保留旧版模板兼容开关，避免误伤华北区客户。',
    status: '待评估', createdAt: '2026-11-25 20:55',
  },
  {
    id: 'DISC-302', category: '依赖与阻塞风险',
    title: 'WI-1004 延期已引发下游 2 项财务核心任务连锁阻塞',
    problemSummary: '任务 WI-1004 已逾期 2 天，AI 依赖图谱分析显示该任务同时阻塞了 WI-1008 与 WI-1007，若 48 小时内未解阻，将直接导致 11 月底月结窗口延误。',
    relatedSignalIds: ['SIG-2026-092', 'SIG-2026-089'], relatedWorkItemIds: ['WI-1004', 'WI-1007', 'WI-1008'],
    evidenceSummary: '依赖链路 WI-1004 → WI-1008 / WI-1007 均处于「阻塞」状态；后端架构师赵凯当前周负载处于高位。',
    aiReasoning: '单纯催办赵凯可能无法缩短交付周期，建议拆分其中「回归压测与样本比对」部分由测试工程师孙悦协同分担。',
    suggestedActionType: '创建任务', suggestedActionLabel: '创建应急解阻协同任务（分担压测与样本比对）',
    suggestedWorkItemDraft: {
      title: '分担 WI-1004 异步对账网关 50 并发压测与华东样本校验',
      objective: '释放架构师赵凯的测试验证负荷，确保 WI-1004 在 11 月 27 日前完成合并上线。',
      departmentId: 'dept-rd', ownerId: 'usr-chen', assigneeType: 'human', assigneeId: 'usr-sun', dueDate: '2026-11-27', priority: 'P0',
      acceptanceCriteria: '完成 50 并发压测脚本执行并输出 P99 耗时与数据一致性校验报告。',
    },
    impactScope: '研发部 · 财务部', priority: 'P0', confidence: 0.93, hasCounterEvidence: false, status: '待评估', createdAt: '2026-11-25 20:20',
  },
  {
    id: 'DISC-303', category: '关联需求发现',
    title: '精工重科等保交付中出现高频「审计日志 180 天留存」共性采购门槛',
    problemSummary: '对比近期 CRM 商机记录发现，除精工重科外，另有 2 家华南制造业意向客户在安全问卷中提出了「审计日志留存 ≥180 天并支持自助导出」要求，目前系统默认留存仅 90 天。',
    relatedSignalIds: ['SIG-2026-094'], relatedWorkItemIds: ['WI-1002', 'WI-1006'],
    evidenceSummary: 'CRM 商机 #OPP-7719（¥186 万）及历史安全评估问卷中重复出现该条款，属于可产品化沉淀的通用合规能力。',
    aiReasoning: '若仅靠研发手工为单客户导出日志，后续每签一家大客户都会重复消耗研发工时。建议立项为产品标准能力，纳入 Q4 合规交付项目 PRJ-102。',
    suggestedActionType: '关联现有工作', suggestedActionLabel: '创建标准化产品任务并关联至 PRJ-102',
    suggestedWorkItemDraft: {
      title: '支持租户级审计日志 180 天冷备归档与合规自助导出',
      objective: '消除制造业大客户安全准入重复定制成本，缩短签约交付周期。',
      departmentId: 'dept-prod', ownerId: 'usr-lin', assigneeType: 'human', assigneeId: 'usr-he', dueDate: '2026-12-08', priority: 'P1',
      acceptanceCriteria: '支持企业管理员配置 90/180/365 天留存策略并导出带验签水印的 CSV 审计包。',
    },
    impactScope: '销售部 · 产品部 · 研发部', priority: 'P1', confidence: 0.84,
    hasCounterEvidence: true,
    counterEvidenceDetail: '存在反证：增加 180 天冷备存储会带来约 8% 的对象存储成本上升，需财务与产品评估是否作为企业版增值模块计费。',
    status: '待评估', createdAt: '2026-11-25 21:28',
  },
  {
    id: 'DISC-304', category: '重复问题聚簇',
    title: '钉钉与企业微信在 20 分钟内针对恒瑞精密产生 2 条重复催办信号',
    problemSummary: '同一客户（恒瑞精密）的财务与采购分别通过钉钉内部交付群与企微外部群上报了同一个 504 导出故障，存在多头派单风险。',
    relatedSignalIds: ['SIG-2026-092', 'SIG-2026-093'], relatedWorkItemIds: ['WI-1004'],
    evidenceSummary: 'DT-MSG-992841 与 WECOM-EXT-55102 实体重合度 96%，目标均指向 WI-1004。',
    aiReasoning: '已在 Inbox 标记合并建议，保留双渠道外部 ID 作为客户影响范围证据，避免销售部与运营部重复建单。',
    suggestedActionType: '关联现有工作', suggestedActionLabel: '关联至 WI-1004 并统一回复口径',
    impactScope: '运营部 · 销售部', priority: 'P1', confidence: 0.96, hasCounterEvidence: false,
    status: '已批准', createdAt: '2026-11-25 21:08', decisionNote: '已同步通知运营部许晴统一客户回复窗口。',
  },
];

export const SEED_EXECUTIONS: Execution[] = [
  {
    id: 'EXEC-3001', workItemId: 'WI-1002', agentId: 'agt-exec', status: '执行中',
    planSummary: '拉取 GitHub PR #1482 CI 压测与权限隔离用例结果，逐项对照等保三级隔离矩阵并封装客户审计包。',
    proposedSubtasks: ['拉取 GitHub CI 构建 #8921 测试明细', '逐条比对 64 项多租户越权边界用例', '生成合规审计报告与证据快照'],
    approvedBy: '陈墨', approvedAt: '2026-11-25 20:50', startedAt: '2026-11-25 20:51', progressPercent: 75,
    currentStepTitle: '生成客户版安全审计证据包',
    steps: [
      { id: 'stp-3001-1', executionId: 'EXEC-3001', stepOrder: 1, title: '拉取 GitHub CI 构建 #8921 明细', status: '已完成', timestamp: '2026-11-25 20:51', durationMs: 1120, logDetail: '已通过 GitHub Connector 读取 PR #1482 最新运行记录，获取 64 项集成测试 JSON 报告。', outputSnippet: '64/64 用例状态为 PASSED · 提交 SHA 8f9c21a' },
      { id: 'stp-3001-2', executionId: 'EXEC-3001', stepOrder: 2, title: '对照等保三级多租户隔离矩阵校验', status: '已完成', timestamp: '2026-11-25 21:10', durationMs: 2430, logDetail: '已完成跨租户 SQL 过滤、对象存储签名边界与管理端 RBAC 鉴权三类规则比对。', outputSnippet: '零高危告警 · 发现 1 条低危日志字段脱敏建议' },
      { id: 'stp-3001-3', executionId: 'EXEC-3001', stepOrder: 3, title: '生成客户版安全审计证据包', status: '执行中', timestamp: '2026-11-25 21:32', durationMs: 1600, logDetail: '正在将测试快照与脱敏架构说明封装为 PDF/Markdown 交付物。' },
    ],
    deliverableArtifacts: [{ id: 'art-3001-1', title: 'WI-1002_多租户隔离回归核验摘要.md', format: 'Markdown', summary: '64 项用例逐条核验记录，附 GitHub Commit 与 CI 追溯链接。' }],
    retryCount: 0, humanInterventions: [],
  },
  {
    id: 'EXEC-3002', workItemId: 'WI-1006', agentId: 'agt-qa', status: '待验收',
    planSummary: '自动核验精工重科等保三级交付包 14 份附件完整性、证书有效期及敏感信息脱敏状态。',
    proposedSubtasks: ['扫描 14 份等保合规附件与签章页', '校验域名与内部 IP 脱敏规则', '输出验收预检结论并提交产品总监终审'],
    approvedBy: '林致远', approvedAt: '2026-11-25 20:10', startedAt: '2026-11-25 20:12', completedAt: '2026-11-25 21:05', progressPercent: 100,
    currentStepTitle: '预检完成，等待人工终审验收',
    steps: [
      { id: 'stp-3002-1', executionId: 'EXEC-3002', stepOrder: 1, title: '扫描 14 份等保合规附件完整性', status: '已完成', timestamp: '2026-11-25 20:15', durationMs: 1450, logDetail: '全部 14 份必备文件齐备，等保三级备案证明有效期至 2027-11-16。', outputSnippet: '附件完整率 14/14 (100%)' },
      { id: 'stp-3002-2', executionId: 'EXEC-3002', stepOrder: 2, title: '敏感域名与内网拓扑脱敏校验', status: '已完成', timestamp: '2026-11-25 20:42', durationMs: 1980, logDetail: '已检测全部 PDF 与拓扑图文本层，未发现内网 IP 段或测试账号泄露。', outputSnippet: '脱敏校验通过 · 0 处风险泄露' },
      { id: 'stp-3002-3', executionId: 'EXEC-3002', stepOrder: 3, title: '生成验收证据并流转至待验收', status: '已完成', timestamp: '2026-11-25 21:05', durationMs: 650, logDetail: '已挂接证据 EV-206 并向林致远发起人工终审验收审批。', outputSnippet: '验收预检：建议通过' },
    ],
    resultSummary: '14 份精工重科安全准入材料全部通过完整性与脱敏校验，建议人工终审通过后移交销售部。',
    deliverableArtifacts: [
      { id: 'art-3002-1', title: '精工重科_等保与数据隔离交付包_v1.2.pdf', format: 'PDF 合规交付包', summary: '含新版等保三级备案证明、数据隔离架构图与脱敏校验签章页。' },
      { id: 'art-3002-2', title: 'Veritas_14项交付标准核验清单.json', format: '结构化核验单', summary: '逐项对照交付标准并附校验时间戳。' },
    ],
    retryCount: 0, humanInterventions: [],
  },
  {
    id: 'EXEC-3003', workItemId: 'WI-1007', agentId: 'agt-followup', status: '失败',
    planSummary: '每晚定时轮询 ERP 结算单回执接口，筛选超过 12 小时未确认单据并生成财务催办清单。',
    proposedSubtasks: ['连接 ERP 结算网关获取当日回执', '筛选超期未确认单据', '推送催办清单'],
    highRiskWarning: '涉及 ERP 财务结算网关接口调用，连续失败 3 次后将自动熔断并交由人工处理。',
    approvedBy: '吴静', approvedAt: '2026-11-20 10:00', startedAt: '2026-11-25 20:00', progressPercent: 35,
    currentStepTitle: '调用 ERP 回执查询接口失败（504 Timeout）',
    steps: [
      { id: 'stp-3003-1', executionId: 'EXEC-3003', stepOrder: 1, title: '初始化 ERP Connector 鉴权令牌', status: '已完成', timestamp: '2026-11-25 20:00', durationMs: 420, logDetail: 'OAuth2 令牌刷新成功，作用域只读（reconcile:read）。' },
      { id: 'stp-3003-2', executionId: 'EXEC-3003', stepOrder: 2, title: '拉取 ERP 夜间对账单回执列表', status: '失败', timestamp: '2026-11-25 20:15', durationMs: 30012, logDetail: 'HTTP 504 Gateway Timeout（已自动重试 2 次均失败），上游依赖任务 WI-1004 尚未修复全表扫描问题。', outputSnippet: 'ERROR_CODE: ERP_GW_504 · 触发熔断保护', isHighRisk: true },
    ],
    failureReason: 'ERP 结算网关连续 3 次返回 504 Gateway Timeout（受 WI-1004 阻塞）', retryCount: 2, humanInterventions: [],
  },
];

export const SEED_EVIDENCE: Evidence[] = [
  { id: 'EV-201', type: '会议纪要', title: 'Q4 续费目标对齐会决议摘要', summary: '明确 28 家重点客户分层口径，将华东 3 家对账波动客户列为 Top 5 高层回访对象。', sourceSystem: '会议纪要', sourceExternalId: 'TMEET-701-118-009', createdAt: '2026-11-20 15:30', createdBy: '林致远', relatedWorkItemId: 'WI-1001', relatedProjectId: 'PRJ-104' },
  { id: 'EV-202', type: '执行产物', title: 'GitHub PR #1482 多租户隔离 64 项用例测试日志', summary: 'CI 构建 #8921 全部 64 项越权测试用例通过，零高危安全告警。', sourceSystem: 'GitHub', sourceExternalId: 'GH-PR-1482', createdAt: '2026-11-25 21:10', createdBy: 'Atlas · 执行 Agent', relatedWorkItemId: 'WI-1002', relatedProjectId: 'PRJ-102' },
  { id: 'EV-203', type: '原始信号', title: '立讯配套厂财务来函原件（差异 ¥1,240.50）', summary: '客户明确指出 3 笔部分退货冲红与税率两位截断导致 10 月账单差异。', sourceSystem: '邮件', sourceExternalId: 'MAIL-RFC-440219', createdAt: '2026-11-22 14:10', createdBy: 'Pulse · 信息采集 Agent', relatedWorkItemId: 'WI-1003', relatedProjectId: 'PRJ-101', relatedDiscoveryId: 'DISC-301' },
  { id: 'EV-204', type: '系统日志', title: 'ERP 对账导出接口慢查询与 504 网关追踪日志', summary: '单月 1.8 万行明细触发全表扫描，平均耗时 34.2 秒导致 504 断开。', sourceSystem: 'GitHub', sourceExternalId: 'GH-ISS-412', createdAt: '2026-11-21 16:30', createdBy: '赵凯', relatedWorkItemId: 'WI-1004', relatedProjectId: 'PRJ-101', relatedDiscoveryId: 'DISC-301' },
  { id: 'EV-205', type: '执行产物', title: '库存预警 Webhook 字段契约初稿', summary: '已定义 ERP 库存事件与内部 WorkItem 映射字段 14 项。', sourceSystem: '人工提交', sourceExternalId: 'MAN-2026-041', createdAt: '2026-11-24 16:20', createdBy: '何思敏', relatedWorkItemId: 'WI-1005', relatedProjectId: 'PRJ-103' },
  { id: 'EV-206', type: '验收记录', title: 'Veritas 验收 Agent 预检报告：14/14 项合规材料通过', summary: '已完成等保三级证书有效期核验与拓扑图脱敏检查，附校验快照。', sourceSystem: 'HAFlow Agent', sourceExternalId: 'EXEC-3002', createdAt: '2026-11-25 21:05', createdBy: 'Veritas · 验收 Agent', relatedWorkItemId: 'WI-1006', relatedProjectId: 'PRJ-102' },
  { id: 'EV-207', type: '系统日志', title: 'ERP Connector 熔断告警日志（504 Timeout × 3）', summary: '2026-11-25 20:15 连续 3 次请求 ERP 回执接口超时，自动停止重试。', sourceSystem: 'ERP', sourceExternalId: 'ERP-CRON-NIGHTLY-02', createdAt: '2026-11-25 20:15', createdBy: 'Beacon · 跟进 Agent', relatedWorkItemId: 'WI-1007', relatedProjectId: 'PRJ-101' },
  { id: 'EV-208', type: '验收记录', title: '企业连接器统一 Schema v1.0 架构评审会签单', summary: '研发部与产品部共同签收 8 大业务系统字段映射协议。', sourceSystem: 'GitHub', sourceExternalId: 'GH-PR-1431', createdAt: '2026-11-14 18:10', createdBy: '林致远', relatedWorkItemId: 'WI-1011', relatedProjectId: 'PRJ-103' },
  { id: 'EV-209', type: '验收记录', title: '28 家重点客户续费健康度基线签收纪要', summary: 'CEO 审阅确认客观分层基线，作为 Q4 运营部核心交付依据。', sourceSystem: '人工提交', sourceExternalId: 'MAN-2026-028', createdAt: '2026-11-09 16:40', createdBy: '沈明哲', relatedWorkItemId: 'WI-1012', relatedProjectId: 'PRJ-104' },
  { id: 'EV-210', type: '验收记录', title: '2026 年度等保三级备案电子证明归档回执', summary: '证书编号 DJBH-2026-310115-0882，已同步至销售部 CRM 资质库。', sourceSystem: 'OA', sourceExternalId: 'OA-SEC-202610-03', createdAt: '2026-11-17 17:20', createdBy: '林致远', relatedWorkItemId: 'WI-1013', relatedProjectId: 'PRJ-102' },
];

export const SEED_RISK_ALERTS: RiskAlert[] = [
  { id: 'RISK-401', workItemId: 'WI-1004', riskType: '已经延期', severity: '高', title: 'WI-1004 已逾期 2 天，且下游阻塞 2 项财务核心任务', reason: '原计划 2026-11-23 完成，当前仍在异步流式导出改造阶段；执行人赵凯当前负责多项核心交付，同时华东恒瑞精密已两次催问 11 月对账单。', aiSuggestion: '建议立即催办确认明日合入窗口，并将「50 并发压测与样本比对」重新分配给测试工程师孙悦分担，或由研发负责人陈墨介入协同。', detectedAt: '2026-11-24 09:00', status: '待处理', actionsTaken: [] },
  { id: 'RISK-402', workItemId: 'WI-1007', executionId: 'EXEC-3003', riskType: '执行失败', severity: '高', title: '跟进 Agent Beacon 调用 ERP 回执接口连续 3 次 504 失败', reason: 'ERP 结算网关响应超时（30s），Agent 已按安全策略触发熔断保护，避免高频重试压垮财务系统。', aiSuggestion: '建议先由财务部人工接管今日异常回执核查，待 WI-1004 修复上线后再点击「Agent 重试」恢复自动巡检。', detectedAt: '2026-11-25 20:15', status: '待处理', actionsTaken: [] },
  { id: 'RISK-403', workItemId: 'WI-1008', riskType: '依赖任务阻塞', severity: '高', title: '12 家华东大客户 11 月正式对账单签章被前置任务阻塞', reason: '前置依赖 WI-1004（导出超时修复）与 WI-1003（差异清单梳理）均未完成，距离月底结账窗口仅剩 4 天。', aiSuggestion: '建议优先调度执行 Agent 加速完成 WI-1003 差异核验，并对恒瑞精密等紧急客户启用分段导出应急方案。', detectedAt: '2026-11-25 10:15', status: '待处理', actionsTaken: [] },
  { id: 'RISK-404', workItemId: 'WI-1009', riskType: '长时间无进展', severity: '中', title: '华南区 6 家客户合同法务复核已逾期 1 天且连续 4 天无状态更新', reason: '任务停留在「等待协作」状态，最近一次更新停留在 2026-11-21，剩余 2 份补充协议法务反馈缺失。', aiSuggestion: '建议向负责人周明发送催办提醒，确认外部法务反馈卡点并重新明确截止日期。', detectedAt: '2026-11-25 08:30', status: '待处理', actionsTaken: [] },
  { id: 'RISK-405', workItemId: 'WI-1002', executionId: 'EXEC-3001', riskType: '即将延期', severity: '中', title: '多租户隔离回归核验距截止时间不足 24 小时', reason: '截止时间为 2026-11-26，当前执行 Agent 进度 75%，需及时关注最终交付物产出并预留人工验收时间。', aiSuggestion: '当前 Agent 运行正常，建议保持观察，预计 30 分钟内产出证据包后提醒研发负责人陈墨验收。', detectedAt: '2026-11-25 21:00', status: '处理中', actionsTaken: [{ id: 'ra-1', timestamp: '2026-11-25 21:05', actorName: 'Beacon · 跟进 Agent', actionType: '催办', note: '已向陈墨发送明日验收预提醒。' }] },
  { id: 'RISK-406', workItemId: 'WI-1010', riskType: '缺少交付标准', severity: '低', title: 'WI-1010 处于待确认状态且未填写明确的交付验收标准', reason: '缺少可量化验收条件会导致后续执行结果无法客观核验，违背企业工作事项七要素规范。', aiSuggestion: '建议通知运营部许晴补齐 SLA 响应时间量化指标与演练验收标准后再启动执行。', detectedAt: '2026-11-24 14:00', status: '待处理', actionsTaken: [] },
];

export const SEED_APPROVALS: Approval[] = [
  { id: 'APR-501', targetType: 'work_acceptance', targetId: 'WI-1006', title: '验收终审：精工重科等保三级测评与数据隔离交付包', requesterType: 'agent', requesterId: 'agt-qa', approverId: 'usr-lin', status: '待审批', createdAt: '2026-11-25 21:05' },
  { id: 'APR-502', targetType: 'discovery', targetId: 'DISC-301', title: 'AI 发现立项审批：跨区域 ERP 对账稳定性与口径一致性根治专项', requesterType: 'agent', requesterId: 'agt-analyze', approverId: 'usr-lin', status: '待审批', createdAt: '2026-11-25 20:55' },
  { id: 'APR-503', targetType: 'agent_plan', targetId: 'WI-1003', title: '高风险执行计划授权：允许 Atlas 只读扫描 12 家大客户 ERP 订单与回款明细', requesterType: 'agent', requesterId: 'agt-dispatch', approverId: 'usr-lin', status: '待审批', createdAt: '2026-11-25 19:40' },
];

export const SEED_EVENTS: AuditEvent[] = [
  { id: 'EVT-9001', timestamp: '2026-11-25 21:32', actorType: 'agent', actorId: 'agt-exec', actorName: 'Atlas · 执行 Agent', entityType: 'Execution', entityId: 'EXEC-3001', action: '推进执行步骤', detail: '完成 WI-1002 多租户隔离矩阵比对（64/64 通过），进入交付物封装阶段。', sourceRef: 'GH-PR-1482' },
  { id: 'EVT-9002', timestamp: '2026-11-25 21:05', actorType: 'agent', actorId: 'agt-qa', actorName: 'Veritas · 验收 Agent', entityType: 'WorkItem', entityId: 'WI-1006', action: '提交待验收', detail: '完成 14 份等保合规附件预检，挂接证据 EV-206 并推送给林致远终审。', sourceRef: 'EXEC-3002' },
  { id: 'EVT-9003', timestamp: '2026-11-25 20:55', actorType: 'agent', actorId: 'agt-analyze', actorName: 'Clarity · 任务分析 Agent', entityType: 'Discovery', entityId: 'DISC-301', action: '发现潜在专项项目', detail: '聚合 5 条跨系统对账超时与尾差信号，生成立项建议（含华北区反证说明）。' },
  { id: 'EVT-9004', timestamp: '2026-11-25 20:15', actorType: 'agent', actorId: 'agt-followup', actorName: 'Beacon · 跟进 Agent', entityType: 'Risk', entityId: 'RISK-402', action: '触发执行失败告警', detail: 'WI-1007 夜间巡检因 ERP 504 连续失败 3 次已自动熔断并上报风险中心。', sourceRef: 'ERP-CRON-NIGHTLY-02' },
  { id: 'EVT-9005', timestamp: '2026-11-25 19:13', actorType: 'agent', actorId: 'agt-analyze', actorName: 'Clarity · 任务分析 Agent', entityType: 'Signal', entityId: 'SIG-2026-091', action: '提取会议纪要七要素', detail: '从腾讯会议纪要抽取任务草案，标识「截止时间」「交付标准」缺失，待人工确认。', sourceRef: 'TMEET-884-219-063' },
];

export const SEED_METRIC_DEFINITIONS: MetricDefinition[] = [
  { id: 'MET-01', scope: 'personal', category: '工作投入', name: '承接工作复杂度加权点数', formula: 'Σ(个人负责或执行中 WorkItem 的 effortPoints)，区分低/中/高复杂度，不以单纯任务条数衡量投入', unit: '点', caveat: '仅反映已录入中枢的工作投入量，不直接等同于个人绩效评价。' },
  { id: 'MET-02', scope: 'personal', category: '执行过程', name: '人机协同覆盖率', formula: '(由 Agent 协同执行或含 Agent 子任务的个人工作事项 ÷ 个人总工作事项) × 100%', unit: '%', caveat: '用于观察 Agent 辅助降本增效情况，高覆盖率需同步核查验收质量。' },
  { id: 'MET-03', scope: 'personal', category: '交付结果', name: '按期验收通过率', formula: '(completedAt ≤ dueDate 且有完整验收记录的已完成任务 ÷ 已完成任务总数) × 100%', unit: '%', caveat: '基于明确交付标准与人工验收时间戳计算，不含已取消任务。' },
  { id: 'MET-04', scope: 'department', category: '交付结果', name: '部门任务完成率', formula: '(部门已完成 WorkItem 数 ÷ 部门非取消 WorkItem 总数) × 100%', unit: '%', caveat: '实时聚合自统一 WorkItem 模型，排除已取消事项。' },
  { id: 'MET-05', scope: 'department', category: '执行过程', name: '部门延期率', formula: '(未完成且 dueDate < 基准日 2026-11-25 的任务数 ÷ 部门活跃任务数) × 100%', unit: '%', caveat: '受跨部门前置阻塞影响的任务会在风险中心单独归因。' },
  { id: 'MET-06', scope: 'enterprise', category: '业务价值', name: '战略目标关联覆盖率', formula: '(已关联至企业 Q4 三大战略目标的项目下任务数 ÷ 全企业有效任务总数) × 100%', unit: '%', caveat: '用于衡量日常工作与企业季度战略的一致性，不代表最终财务实现额。' },
];
