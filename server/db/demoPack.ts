import type {
  Approval, Evidence, Execution, Organization, Project, ProjectMember, RiskAlert, Signal, TaskDependency, WorkItem,
} from '../../src/types/domain';
import { validateSevenElements } from '../skills/sevenElements';
import type { HAFlowDatabase } from './database';
import { nowTimestamp, shiftDate } from './seedBootstrap';
import { buildSolarPvDemoPackBundle, type DemoPackBundleData, type MemberProfilePatch } from './solarDemoPackData';

export type DemoPackId = 'enterprise_general' | 'solar_pv_ci';
export type DemoPackDeployMode = 'standard' | 'playable';
export interface DemoPackCatalogItem { id: DemoPackId; name: string; shortName: string; industry: string; description: string; }

export const DEMO_PACK_CATALOG: Record<DemoPackId, DemoPackCatalogItem> = {
  enterprise_general: {
    id: 'enterprise_general', name: '通用企业数字化协同演示数据包', shortName: '通用企业演示包',
    industry: '企业级数字化服务与智能制造',
    description: '包含 SAP-用友业财一体化、企微/腾讯会议 AI 采集、大客户 SLA 风控闭环等通用企业案例。',
  },
  solar_pv_ci: {
    id: 'solar_pv_ci', name: '工商业分布式光伏电站投资开发运营演示数据包', shortName: '工商业光伏演示包',
    industry: '新能源 · 工商业分布式光伏投资开发与运营',
    description: '包含宁夏 100MW 集中式并网、N 型组件采购与 EPC 对账、华东工商业分布式屋顶集群运维及光伏战略目标与岗位技能画像。',
  },
};

export const isValidDemoPackId = (value: unknown): value is DemoPackId => value === 'enterprise_general' || value === 'solar_pv_ci';
export const isValidDemoPackMode = (value: unknown): value is DemoPackDeployMode => value === 'standard' || value === 'playable';

export interface DemoPackDeployResult {
  ok: true; packId: DemoPackId; mode: DemoPackDeployMode; packName: string; deployedAt: string; projectsCount: number; meetingTasksCount: number;
  pendingSignalsCount: number;
  strategicGoalsCount: number; memberProfilesCount: number; discoveriesCount: number;
  projectIds: string[]; workItemIds: string[]; signalIds: string[];
  summary: {
    projects: Array<{ id: string; code: string; name: string; departmentId: string; strategicGoalId: string }>;
    tasks: Array<{ id: string; title: string; status: WorkItem['status']; projectId: string; ownerId: string }>;
  };
}

const PACK_STRATEGIC_GOALS: Organization['strategicGoals'] = [
  { id: 'sg-1', title: 'Q4 大客户续费率提升至 96% 以上', quarter: '2026 Q4', ownerDeptId: 'dept-ops', targetMetric: '重点客户交付满意度 ≥ 4.8 / 5.0，对账零误差' },
  { id: 'sg-2', title: 'ERP / 财务供应链核心链路自动化率突破 75%', quarter: '2026 Q4', ownerDeptId: 'dept-rd', targetMetric: '跨系统对账与审批耗时缩短 45%' },
  { id: 'sg-3', title: '华东与华南区新签大单冲刺 ¥2,400 万', quarter: '2026 Q4', ownerDeptId: 'dept-sales', targetMetric: '等保合规与定制交付响应周期 ≤ 5 个工作日' },
  { id: 'sg-4', title: '全员 AI 任务协同覆盖率与透明人效度量落地', quarter: '2026 Q4', ownerDeptId: 'dept-prod', targetMetric: '会议纪要七要素一次合规率 ≥ 95%，Agent 协同率 ≥ 40%' },
];

const mkProfile = (title: string, skills: string[], responsibilities: string[], weeklyCapacityPoints: number, availableHoursPerWeek: number): MemberProfilePatch => ({
  title, skills, responsibilities, weeklyCapacityPoints, availableHoursPerWeek,
});

const PACK_MEMBER_PROFILES: Record<string, MemberProfilePatch> = {
  'usr-shen': mkProfile('CEO / 总经理', ['企业战略', '经营治理', '大客户高层沟通', '合规审批', '组织价值度量', '风险决策'], ['企业战略目标统筹', '重大跨部门资源协调', '战略立项终审与经营复盘'], 16, 20),
  'usr-lin': mkProfile('产品总监', ['产品规划', 'ERP业务架构', '会议纪要抽取', '企业微信OAuth', '验收标准定义', '跨部门协调'], ['AI任务中枢产品规划', '现场采集与七要素门禁标准制定', '跨部门试点落地统筹'], 20, 36),
  'usr-he': mkProfile('高级产品经理', ['产品设计', '数据看板', '低代码流程', '企业微信免登', 'DAG编排', '客户需求调研'], ['四大管理看板与低代码画布设计', '企微/腾讯会议闭环需求落地与验收跟进'], 20, 38),
  'usr-chen': mkProfile('研发负责人', ['系统架构', 'SAP集成', '用友ERP', '高并发接口', '安全合规', '等保测评', '技术评审'], ['核心平台与连接器技术架构', '跨系统事务一致性与安全治理', '研发交付质量把控'], 20, 34),
  'usr-zhao': mkProfile('后端架构师', ['后端开发', 'API网关', 'SAP集成', '用友ERP', '字段映射', 'Webhook', '金蝶接口', '性能调优'], ['连接器引擎与字段映射规则研发', 'SAP/用友双向回写与事务补偿保障'], 18, 36),
  'usr-sun': mkProfile('测试与质量工程师', ['自动化测试', '接口回归', '质量保障', '性能压测', '等保安全测试', '工业PDA联调'], ['端到端自动化回归与验收核验', '连接器异常与压测缺陷复现'], 18, 40),
  'usr-zhou': mkProfile('大客户销售总监', ['大客户销售', '商机推进', '商务谈判', '续费管理', '合同评审', '战略客户协同'], ['华东华南大客户商机推进', '大客户续约谈判与高层对齐'], 20, 32),
  'usr-tang': mkProfile('华东区客户经理', ['客户沟通', '需求收集', '售前方案', 'CRM管理', '客户回访', '会议纪要整理'], ['华东制造大客户日常对接', '客户诉求采集与续费回访确认'], 18, 38),
  'usr-wu': mkProfile('财务经理', ['财务对账', '应收结算', '开票合规', 'ERP财务模块', '预算管控', '风控审计'], ['大客户月度对账与回款核销', '业财差异治理与合规终审'], 18, 34),
  'usr-song': mkProfile('高级结算专员', ['财务对账', '账单核销', '用友财务', '金蝶财务', '票据核验', '差异排查'], ['大客户账单明细核对', 'SAP/用友财务系统数据差异排查'], 18, 36),
  'usr-xu': mkProfile('运营与客户成功总监', ['客户成功', '交付管理', 'SLA监控', '工业PDA现场', '跨部门督办', '风险升级'], ['大客户交付SLA监管', '现场终端异常升级与跨部门督办'], 20, 34),
  'usr-ma': mkProfile('交付督办专员', ['交付督办', '工业PDA现场', '工单处理', '会议纪要整理', '企微协同', '钉钉协同'], ['一线工业PDA现场工单跟进', '会议纪要收集与催办落实'], 18, 40),
};

function buildEnterpriseGeneralDemoPackBundle(actor: { id: string; name: string }): DemoPackBundleData {
  const projects: Project[] = [
    {
      id: 'PRJ-PACK-01', dataOrigin: 'runtime_real', code: 'PRJ-DEMO-ERP-01', name: '华东智造大客户 SAP-用友业财一体化协同专项',
      objective: '打通华东核心制造客户 SAP 采购订单与用友财务对账全链路，实现字段自动映射、异常回滚与月度零误差结算。',
      ownerId: 'usr-chen', departmentId: 'dept-rd', memberIds: ['usr-chen', 'usr-zhao', 'usr-lin', 'usr-wu', 'usr-song', 'usr-sun'],
      startDate: shiftDate(-14), endDate: shiftDate(18), status: '进行中', priority: 'P0', strategicGoalId: 'sg-2',
      riskSummary: '11 月份历史差异账单待财务终审验收，SAP 生产凭据联调窗口已排期。',
      deliverables: [
        { id: 'del-pack-1a', title: 'SAP-用友双向字段映射规范与回归用例', status: '已交付', ownerId: 'usr-zhao' },
        { id: 'del-pack-1b', title: '11 月华东大客户对账差异核销合规报告', status: '编写中', ownerId: 'usr-wu' },
      ],
    },
    {
      id: 'PRJ-PACK-02', dataOrigin: 'runtime_real', code: 'PRJ-DEMO-AI-02', name: '企业微信 + 腾讯会议 AI 现场采集与智能派发落地项目',
      objective: '在产品、研发与交付团队上线企业微信 OAuth2 扫码免登、会议纪要多任务自动抽取及七要素合规门禁闭环。',
      ownerId: 'usr-lin', departmentId: 'dept-prod', memberIds: ['usr-lin', 'usr-he', 'usr-chen', 'usr-zhao', 'usr-xu', 'usr-ma'],
      startDate: shiftDate(-10), endDate: shiftDate(14), status: '进行中', priority: 'P1', strategicGoalId: 'sg-4',
      riskSummary: '试点运行良好，Agent DAG 编排与智能选人推荐已接入日常周会流程。',
      deliverables: [
        { id: 'del-pack-2a', title: '企业微信 OAuth2 扫码免登与通讯录映射清单', status: '已交付', ownerId: 'usr-he' },
        { id: 'del-pack-2b', title: '会议纪要多任务批量转单与七要素校验报告', status: '编写中', ownerId: 'usr-lin' },
      ],
    },
    {
      id: 'PRJ-PACK-03', dataOrigin: 'runtime_real', code: 'PRJ-DEMO-SLA-03', name: 'Q4 大客户 SLA 防流失与多端现场风控闭环专项',
      objective: '联动销售、运营、财务与高管视角，通过工业 PDA 现场回传、7 类风控自动扫描与战略看板实现大客户续约率 ≥96%。',
      ownerId: 'usr-xu', departmentId: 'dept-ops', memberIds: ['usr-xu', 'usr-ma', 'usr-zhou', 'usr-tang', 'usr-shen', 'usr-he'],
      startDate: shiftDate(-12), endDate: shiftDate(12), status: '有风险', priority: 'P0', strategicGoalId: 'sg-1',
      riskSummary: '华南制造基地工业 PDA 现场照片回传存在弱网超时阻塞，已触发高风险预警并排期处置。',
      deliverables: [
        { id: 'del-pack-3a', title: 'Q4 跨部门人效与战略对齐度量口径白皮书', status: '已交付', ownerId: 'usr-shen' },
        { id: 'del-pack-3b', title: '工业 PDA 弱网拍照压缩与断点续传优化方案', status: '编写中', ownerId: 'usr-ma' },
      ],
    },
  ];

  const mkSig = (
    id: string, sourceId: string, sourceSystem: Signal['sourceSystem'], sourceExternalId: string, title: string,
    rawContent: string, summary: string, receivedAt: string, relatedUserIds: string[], aiRecognizedIntent: string,
    aiConfidence: number, aiReasoning: string, suggestedTargetProjectId: string, convertedWorkItemId: string,
    h1: [string, string, string], h2: [string, string, string]
  ): Signal => ({
    id, dataOrigin: 'runtime_real', sourceId, sourceSystem, sourceExternalId, title, rawContent, summary, receivedAt,
    relatedUserIds, status: '已转化为任务', aiRecognizedIntent, aiConfidence, aiReasoning, aiSuggestedAction: '创建新任务',
    suggestedTargetProjectId, convertedWorkItemId,
    processingHistory: [
      { id: h1[0], timestamp: h1[1], actor: 'FieldSight 采集 Skill', action: '会议纪要七要素提取', detail: h1[2] },
      { id: h2[0], timestamp: h2[1], actor: actor.name, action: '一键转建正式任务', detail: h2[2] },
    ],
  });

  const signals: Signal[] = [
    mkSig('SIG-PACK-01', 'src-tm', '腾讯会议', 'TM-PACK-2026-01', '【会议纪要】华东智造大客户业财联席周会（SAP-用友接口对齐）',
      '会议结论：由研发负责人陈墨牵头、后端架构师赵凯执行，在 5 天内完成 SAP 采购订单与用友应收对账核心字段映射及状态回写联调，通过全部 12 项异常补偿用例校验。',
      '业财联席周会决议：完成 SAP 与用友字段映射及事务回写联调。', `${shiftDate(-10)} 10:30`, ['usr-chen', 'usr-zhao', 'usr-wu'],
      '跨系统接口联调与字段映射交付任务', 0.97, '纪要明确包含目标、责任人（陈墨/赵凯）、起止周期、验收标准与关联项目 PRJ-PACK-01，满足任务七要素。',
      'PRJ-PACK-01', 'WI-PACK-01',
      ['ph-pack-01a', `${shiftDate(-10)} 10:31`, '七要素完整度 7/7，自动匹配项目 PRJ-PACK-01。'],
      ['ph-pack-01b', `${shiftDate(-10)} 10:35`, '已转化并派发任务 WI-PACK-01。']),
    mkSig('SIG-PACK-02', 'src-tm', '腾讯会议', 'TM-PACK-2026-02', '【会议纪要】AI 现场采集与企业微信免登试点启动会',
      '会议结论：产品总监林致远负责、高级产品经理何思敏主执行，推进企业微信 OAuth2 扫码登录与腾讯会议多任务批量转单闭环，确保本周内完成端到端联调验收。',
      '试点启动会决议：上线企业微信 OAuth2 扫码免登与会议多任务批量转单闭环。', `${shiftDate(-5)} 14:15`, ['usr-lin', 'usr-he', 'usr-zhao'],
      '产品功能闭环与企微认证对接任务', 0.96, '明确指向 PRJ-PACK-02 跨部门试点项目，责任人与验收口径清晰，适合启动 Agent DAG 协同推进。',
      'PRJ-PACK-02', 'WI-PACK-02',
      ['ph-pack-02a', `${shiftDate(-5)} 14:16`, '识别到多任务协同依赖，推荐匹配何思敏执行。'],
      ['ph-pack-02b', `${shiftDate(-5)} 14:20`, '已转化任务 WI-PACK-02 并挂载 FlowPilot 调度计划。']),
    mkSig('SIG-PACK-03', 'src-wecom', '企业微信', 'WECOM-PACK-2026-03', '【会议纪要】财务月结与大客户应收对账专项例会',
      '会议结论：财务经理吴静牵头、宋雪执行，核验华东 3 家头部大客户 11 月用友与 SAP 对账差异账单，出具带凭证编号的合规验收报告并提交高管终审。',
      '财务例会决议：核验 11 月大客户对账差异并提交合规验收报告。', `${shiftDate(-6)} 16:00`, ['usr-wu', 'usr-song', 'usr-shen'],
      '财务差异核销与合规验收任务', 0.95, '涉及核心客户月结对账零误差战略目标，需进入待验收审批流由高管或财务负责人签批。',
      'PRJ-PACK-01', 'WI-PACK-03',
      ['ph-pack-03a', `${shiftDate(-6)} 16:02`, '提取七要素完整，已关联项目 PRJ-PACK-01。'],
      ['ph-pack-03b', `${shiftDate(-6)} 16:10`, '已转化任务 WI-PACK-03，现已提验等待审批。']),
    mkSig('SIG-PACK-04', 'src-tm', '腾讯会议', 'TM-PACK-2026-04', '【会议纪要】Q4 大客户 SLA 保卫战与工业 PDA 现场复盘会',
      '会议结论：运营总监许晴负责、马骁一线督办，紧急排查华南制造基地工业 PDA 现场拍照上传超时与弱网重试阻塞问题，要求输出根因定位与优化验收方案。',
      '现场复盘会决议：排查工业 PDA 弱网回传超时瓶颈，保障大客户 SLA。', `${shiftDate(-7)} 11:00`, ['usr-xu', 'usr-ma', 'usr-sun'],
      '高优现场阻塞排查与 SLA 风控任务', 0.96, '直接影响华南客户续费 SLA，已超过计划节点并触发风控告警，需立即升级干预。',
      'PRJ-PACK-03', 'WI-PACK-04',
      ['ph-pack-04a', `${shiftDate(-7)} 11:02`, '识别高危 SLA 风险，优先级标记为 P0。'],
      ['ph-pack-04b', `${shiftDate(-7)} 11:08`, '已转化任务 WI-PACK-04 并纳入风控巡检。']),
    mkSig('SIG-PACK-05', 'src-manual', '会议纪要', 'MEET-PACK-2026-05', '【会议纪要】Q4 跨部门经营战略与人效透明度量复盘会',
      '会议结论：总经理沈明哲牵头、销售总监周明协同，发布 Q4 跨部门人效贡献度、战略目标匹配度与延期根因度量口径，并完成首批核心项目基线盘点归档。',
      '季度战略复盘会决议：发布 Q4 跨部门人效与战略对齐度量口径并完成首轮盘点。', `${shiftDate(-11)} 09:30`, ['usr-shen', 'usr-zhou', 'usr-lin'],
      '企业级战略度量与经营基线落地任务', 0.98, '高管牵头跨部门度量治理事项，全部七要素齐全，直接支撑战略看板与组织价值诊断。',
      'PRJ-PACK-03', 'WI-PACK-05',
      ['ph-pack-05a', `${shiftDate(-11)} 09:35`, '七要素完整度 7/7，关联项目 PRJ-PACK-03。'],
      ['ph-pack-05b', `${shiftDate(-11)} 09:40`, '已转化并闭环归档任务 WI-PACK-05。']),
  ];

  const workItems: WorkItem[] = [
    {
      id: 'WI-PACK-01', dataOrigin: 'runtime_real', title: '完成 SAP 采购订单与用友对账字段映射及回写联调',
      description: '来自《华东智造大客户业财联席周会》纪要：打通 SAP OData 订单单据与用友应收明细的双向字段映射及幂等事务补偿。',
      sourceSystem: '腾讯会议', sourceExternalId: 'TM-PACK-2026-01', sourceSignalId: 'SIG-PACK-01',
      objective: '实现 SAP 采购订单与用友财务对账接口 100% 自动化映射与幂等回写，消除手工导表误差。',
      ownerId: 'usr-chen', assigneeType: 'human', assigneeId: 'usr-zhao', departmentId: 'dept-rd',
      startDate: shiftDate(-10), dueDate: shiftDate(-3), completedAt: shiftDate(-4), priority: 'P0',
      acceptanceCriteria: '12 组字段映射规则测试全部通过；异常补偿回滚演练零脏数据；测试工程师签字验收。',
      projectId: 'PRJ-PACK-01', status: '已完成', complexity: '高', effortPoints: 8, businessValueCategory: '研发效能',
      requiredSkills: ['SAP集成', '用友ERP', '字段映射'],
      subtasks: [
        { id: 'st-pack-1a', title: '配置 SAP-用友 JSON 字段映射与枚举规则', done: true, status: '已完成', assigneeType: 'human', assigneeId: 'usr-zhao', executionMode: 'serial' },
        { id: 'st-pack-1b', title: '执行低代码沙箱回写与事务补偿压测', done: true, status: '已完成', assigneeType: 'agent', assigneeId: 'agt-skill-schedule', executionMode: 'parallel' },
      ],
      comments: [{ id: 'cmt-pack-01', authorType: 'human', authorId: 'usr-zhao', content: '已完成 12 条字段映射规则与幂等事务补偿验证，提前 1 天交付。', createdAt: `${shiftDate(-4)} 17:40` }],
      attachments: [], evidenceIds: ['EVD-PACK-01'],
      acceptanceNote: '联调用例 100% 通过，回滚一致性校验正常，同意按期验收闭环。', acceptedBy: 'usr-chen',
      acceptedAt: `${shiftDate(-4)} 18:10`, lastUpdatedAt: `${shiftDate(-4)} 18:10`,
    },
    {
      id: 'WI-PACK-02', dataOrigin: 'runtime_real', title: '上线企业微信 OAuth2 扫码免登与会议多任务批量转单闭环',
      description: '来自《AI 现场采集与企业微信免登试点启动会》纪要：打通企微扫码认证、收件箱智能选人推荐与多任务一键批量转单。',
      sourceSystem: '腾讯会议', sourceExternalId: 'TM-PACK-2026-02', sourceSignalId: 'SIG-PACK-02',
      objective: '让业务团队实现“企业微信扫码进系统 → 上传会议纪要 → 批量派发合规任务”全链路 3 分钟内闭环。',
      ownerId: 'usr-lin', assigneeType: 'human', assigneeId: 'usr-he', departmentId: 'dept-prod',
      startDate: shiftDate(-5), dueDate: shiftDate(3), priority: 'P1',
      acceptanceCriteria: '企微 OAuth2 回调验签与单次交换码测试通过；会议多任务逐条标记与一键批量转单无阻塞。',
      projectId: 'PRJ-PACK-02', status: '进行中', complexity: '高', effortPoints: 8, businessValueCategory: '研发效能',
      requiredSkills: ['企业微信OAuth', '产品设计', 'DAG编排'],
      subtasks: [
        { id: 'st-pack-2a', title: '核验企业微信 OAuth2 回调与会话安全边界', done: true, status: '已完成', assigneeType: 'human', assigneeId: 'usr-he', executionMode: 'serial' },
        { id: 'st-pack-2b', title: '联动 FlowPilot 执行收件箱多任务派发回归', done: false, status: '进行中', assigneeType: 'agent', assigneeId: 'agt-skill-schedule', executionMode: 'serial' },
      ],
      comments: [{ id: 'cmt-pack-02', authorType: 'human', authorId: 'usr-he', content: '企业微信 OAuth2 与自动化测试已就绪，正在执行 Agent 调度联调。', createdAt: `${shiftDate(-1)} 15:20` }],
      attachments: [], evidenceIds: [], lastUpdatedAt: `${shiftDate(-1)} 15:20`,
    },
    {
      id: 'WI-PACK-03', dataOrigin: 'runtime_real', title: '核验 11 月华东大客户对账差异账单并提交合规验收报告',
      description: '来自《财务月结与大客户应收对账专项例会》纪要：比对 SAP 与用友 11 月应收差异明细，出具可追溯合规核销报告。',
      sourceSystem: '企业微信', sourceExternalId: 'WECOM-PACK-2026-03', sourceSignalId: 'SIG-PACK-03',
      objective: '完成华东 3 家核心客户 11 月份全部对账差异核销，确保开票与回款准确率达到 100%。',
      ownerId: 'usr-wu', assigneeType: 'human', assigneeId: 'usr-song', departmentId: 'dept-fin',
      startDate: shiftDate(-6), dueDate: shiftDate(2), priority: 'P1',
      acceptanceCriteria: '差异金额 100% 定位到源单据号；附合规核销明细表并通过企业高管终审签批。',
      projectId: 'PRJ-PACK-01', status: '待验收', complexity: '中', effortPoints: 6, businessValueCategory: '合规风控',
      requiredSkills: ['财务对账', '用友财务', '票据核验'],
      subtasks: [
        { id: 'st-pack-3a', title: '导出并逐笔核对 11 月 SAP/用友差异清单', done: true, status: '已完成', assigneeType: 'human', assigneeId: 'usr-song', executionMode: 'serial' },
        { id: 'st-pack-3b', title: '提交差异核销报告等待高管验收审批', done: true, status: '已完成', assigneeType: 'human', assigneeId: 'usr-wu', executionMode: 'serial' },
      ],
      comments: [{ id: 'cmt-pack-03', authorType: 'human', authorId: 'usr-wu', content: '3 家大客户 11 月对账差异已全部核销清晰，已提交验收单待沈总签批。', createdAt: `${shiftDate(0)} 09:45` }],
      attachments: [], evidenceIds: [], lastUpdatedAt: `${shiftDate(0)} 09:45`,
    },
    {
      id: 'WI-PACK-04', dataOrigin: 'runtime_real', title: '排查华南制造基地工业 PDA 现场工单拍照回传超时问题',
      description: '来自《Q4 大客户 SLA 保卫战与工业 PDA 现场复盘会》纪要：定位车间弱网环境下 PDA 现场交付物拍照回传超时阻塞根因。',
      sourceSystem: '腾讯会议', sourceExternalId: 'TM-PACK-2026-04', sourceSignalId: 'SIG-PACK-04',
      objective: '将工业 PDA 现场拍照上传成功率提升至 99% 以上，消除华南客户车间工单回传超时 SLA 风险。',
      ownerId: 'usr-xu', assigneeType: 'human', assigneeId: 'usr-ma', departmentId: 'dept-ops',
      startDate: shiftDate(-7), dueDate: shiftDate(-1), priority: 'P0',
      acceptanceCriteria: '复现弱网超时根因并给出图片压缩与重传方案；华南客户连续 48 小时现场回传零失败。',
      projectId: 'PRJ-PACK-03', status: '阻塞', complexity: '高', effortPoints: 6, businessValueCategory: '客户留存',
      requiredSkills: ['工业PDA现场', 'SLA监控', '工单处理'],
      subtasks: [
        { id: 'st-pack-4a', title: '采集华南车间弱网抓包与 PDA 上传耗时日志', done: true, status: '已完成', assigneeType: 'human', assigneeId: 'usr-ma', executionMode: 'serial' },
        { id: 'st-pack-4b', title: '联调服务端图片体积压缩与断点重试策略', done: false, status: '阻塞', assigneeType: 'human', assigneeId: 'usr-zhao', executionMode: 'serial' },
      ],
      comments: [{ id: 'cmt-pack-04', authorType: 'human', authorId: 'usr-ma', content: '车间 Wi-Fi 切换导致 6MB 原图上传中断，已标记阻塞等待研发协同加前端压缩。', createdAt: `${shiftDate(-1)} 19:10` }],
      attachments: [], evidenceIds: [], lastUpdatedAt: `${shiftDate(-1)} 19:10`,
    },
    {
      id: 'WI-PACK-05', dataOrigin: 'runtime_real', title: '发布 Q4 跨部门人效与战略对齐度量口径并完成首轮盘点',
      description: '来自《Q4 跨部门经营战略与人效透明度量复盘会》纪要：确立四大管理看板公开透明公式、战略对齐口径与首轮经营盘点基线。',
      sourceSystem: '会议纪要', sourceExternalId: 'MEET-PACK-2026-05', sourceSignalId: 'SIG-PACK-05',
      objective: '在全公司 6 个部门统一透明指标计算公式，支撑个人价值台账、部门效能排名与企业战略偏差预警。',
      ownerId: 'usr-shen', assigneeType: 'human', assigneeId: 'usr-zhou', departmentId: 'dept-exec',
      startDate: shiftDate(-11), dueDate: shiftDate(-2), completedAt: shiftDate(-2), priority: 'P1',
      acceptanceCriteria: '6 部门负责人确认透明口径公式；完成首轮战略目标对齐盘点并形成归档证据。',
      projectId: 'PRJ-PACK-03', status: '已完成', complexity: '中', effortPoints: 8, businessValueCategory: '营收增长',
      requiredSkills: ['企业战略', '组织价值度量', '大客户销售'],
      subtasks: [
        { id: 'st-pack-5a', title: '汇总 6 部门季度战略目标与负载基线指标', done: true, status: '已完成', assigneeType: 'human', assigneeId: 'usr-zhou', executionMode: 'serial' },
        { id: 'st-pack-5b', title: '正式发布透明公式并归档首轮盘点报告', done: true, status: '已完成', assigneeType: 'human', assigneeId: 'usr-shen', executionMode: 'serial' },
      ],
      comments: [{ id: 'cmt-pack-05', authorType: 'human', authorId: 'usr-shen', content: 'Q4 跨部门人效与战略对齐基线已完成盘点并生效，后续看板按此口径实时汇总。', createdAt: `${shiftDate(-2)} 16:30` }],
      attachments: [], evidenceIds: ['EVD-PACK-02'],
      acceptanceNote: '全部 6 个部门已确认口径并完成首轮基线归档。', acceptedBy: 'usr-shen',
      acceptedAt: `${shiftDate(-2)} 17:00`, lastUpdatedAt: `${shiftDate(-2)} 17:00`,
    },
  ];

  for (const wi of workItems) {
    const check = validateSevenElements(wi);
    if (!check.valid) throw new Error(`演示数据包任务 ${wi.id} 未通过七要素校验：${check.validationErrors.join('；')}`);
  }

  const executions: Execution[] = [
    {
      id: 'EXE-PACK-01', dataOrigin: 'runtime_real', workItemId: 'WI-PACK-01', agentId: 'agt-skill-schedule', status: '已完成',
      planSummary: '自动执行 SAP-用友字段映射回归校验、幂等事务对账检查与交付物证据归档。',
      proposedSubtasks: ['字段映射回归校验', '幂等事务一致性核验', '生成验收证据摘要'],
      startedAt: `${shiftDate(-5)} 10:00`, completedAt: `${shiftDate(-4)} 17:20`, progressPercent: 100, currentStepTitle: '全部 DAG 节点已执行完毕',
      steps: [
        { id: 'step-pack-1-1', executionId: 'EXE-PACK-01', stepOrder: 1, topoLevel: 0, title: '校验 SAP-用友 12 组字段映射规则与类型转换', executionMode: 'serial', status: '已完成', timestamp: `${shiftDate(-5)} 10:05`, durationMs: 1240, logDetail: '已通过内置白名单工具核验全部 12 组映射规则，无缺失必填字段。', outputSnippet: 'mapping_rules_passed=12/12' },
        { id: 'step-pack-1-2', executionId: 'EXE-PACK-01', stepOrder: 2, topoLevel: 1, title: '核验跨系统事务账本幂等键与补偿记录', executionMode: 'serial', dependsOnStepIds: ['step-pack-1-1'], status: '已完成', timestamp: `${shiftDate(-4)} 17:15`, durationMs: 980, logDetail: '已完成事务账本一致性检查，零悬挂事务。', outputSnippet: 'consistency_ok=true' },
      ],
      resultSummary: 'SAP-用友字段映射与事务一致性校验全部通过，已自动生成归档证据 EVD-PACK-01。', retryCount: 0, humanInterventions: [],
    },
    {
      id: 'EXE-PACK-02', dataOrigin: 'runtime_real', workItemId: 'WI-PACK-02', agentId: 'agt-skill-schedule', status: '执行中',
      planSummary: '协同推进企业微信 OAuth2 扫码认证联调与会议多任务批量转单验证（串行 + 并行 DAG）。',
      proposedSubtasks: ['核验企微回调与 CSRF 防重放', '并行执行多任务七要素回归', '汇总上线验收清单'],
      startedAt: `${shiftDate(-2)} 09:30`, progressPercent: 50, currentStepTitle: '并行执行多任务七要素门禁回归校验',
      steps: [
        { id: 'step-pack-2-1', executionId: 'EXE-PACK-02', stepOrder: 1, topoLevel: 0, title: '核验企业微信 OAuth2 单次交换码与审计留痕', executionMode: 'serial', status: '已完成', timestamp: `${shiftDate(-1)} 14:10`, durationMs: 860, logDetail: '已完成企微 OAuth2 回调防重放与 Fail-Closed 校验。', outputSnippet: 'wecom_oauth_verified=true' },
        { id: 'step-pack-2-2', executionId: 'EXE-PACK-02', stepOrder: 2, topoLevel: 1, title: '并行执行多任务七要素门禁回归校验', executionMode: 'parallel', dependsOnStepIds: ['step-pack-2-1'], status: '执行中', timestamp: `${shiftDate(0)} 09:00`, durationMs: 0, logDetail: '正在核验批量转单与智能选人推荐的闭环一致性。' },
      ],
      retryCount: 0, humanInterventions: [],
    },
  ];

  const evidenceList: Evidence[] = [
    { id: 'EVD-PACK-01', dataOrigin: 'runtime_real', type: '验收记录', title: 'SAP-用友业财字段映射与事务补偿验收报告', summary: '12 组字段映射用例 100% 通过，模拟目标失败触发真实补偿回滚零残留。', sourceSystem: 'HAFlow Agent', sourceExternalId: 'EXE-PACK-01', createdAt: `${shiftDate(-4)} 18:10`, createdBy: '陈墨', relatedWorkItemId: 'WI-PACK-01', relatedProjectId: 'PRJ-PACK-01' },
    { id: 'EVD-PACK-02', dataOrigin: 'runtime_real', type: '会议纪要', title: 'Q4 跨部门人效与战略对齐度量基线确认纪要', summary: '总经理办公室与 6 大业务部门共同确认透明指标公式与首轮战略对齐基线。', sourceSystem: '会议纪要', sourceExternalId: 'MEET-PACK-2026-05', createdAt: `${shiftDate(-2)} 17:00`, createdBy: '沈明哲', relatedWorkItemId: 'WI-PACK-05', relatedProjectId: 'PRJ-PACK-03' },
  ];

  const approvals: Approval[] = [{
    id: 'APR-PACK-01', targetType: 'work_acceptance', targetId: 'WI-PACK-03',
    title: '待验收审批：核验 11 月华东大客户对账差异账单并提交合规验收报告',
    requesterType: 'human', requesterId: 'usr-wu', approverId: 'usr-shen', status: '待审批',
    createdAt: `${shiftDate(0)} 09:46`, comment: '财务部已完成 3 家大客户对账差异核销，提请终审验收。',
  }];

  const riskAlerts: RiskAlert[] = [{
    id: 'RSK-PACK-01', dataOrigin: 'runtime_real', workItemId: 'WI-PACK-04', riskType: '依赖任务阻塞', severity: '高',
    title: '高优客户 SLA 任务已逾期并处于阻塞态（工业 PDA 弱网回传超时）',
    reason: 'WI-PACK-04 已超出截止日期 1 天且状态为「阻塞」，直接影响华南制造大客户 Q4 续约 SLA。',
    aiSuggestion: '建议由研发架构师赵凯协同马骁启用移动端图片压缩与断点重传，并向客户成功总监许晴同步升级进展。',
    detectedAt: `${shiftDate(0)} 08:30`, status: '待处理', actionsTaken: [],
  }];

  const dependencies: TaskDependency[] = [{
    id: 'DEP-PACK-01', fromWorkItemId: 'WI-PACK-01', toWorkItemId: 'WI-PACK-03', type: 'blocks',
    note: 'SAP-用友字段映射联调完成后方可完成 11 月大客户对账差异终审验收',
  }];

  return {
    organizationPatch: { name: '星海数智科技有限公司', industry: '企业级数字化服务与智能制造' },
    strategicGoals: PACK_STRATEGIC_GOALS, memberProfiles: PACK_MEMBER_PROFILES,
    projects, signals, workItems, executions, evidenceList, approvals, riskAlerts, dependencies, discoveries: [],
  };
}

function buildLivePlayableMeetingSignals(packId: DemoPackId): Signal[] {
  const today = shiftDate(0);
  const plus3 = shiftDate(3);
  const plus7 = shiftDate(7);
  if (packId === 'solar_pv_ci') {
    return [
      {
        id: 'SIG-LIVE-01',
        dataOrigin: 'runtime_real',
        sourceId: 'src-tm',
        sourceSystem: '腾讯会议',
        sourceExternalId: 'TM-LIVE-PV-01',
        title: '【待拆解纪要】华东工商业光伏屋顶集群 Q4 并网保供与组件质检例会',
        rawContent: [
          `会议时间：${today} 09:30-10:30（腾讯会议）`,
          '参会人：沈明哲、林致远、陈墨、赵凯、孙悦、吴静、许晴',
          '关联项目：宁夏 100MW 集中式光伏电站全容量并网与涉网验收专项（PRJ-PACK-01）、N 型组件采购与 EPC 工程业财对账专项（PRJ-PACK-02）',
          '',
          '【会议决议与行动项】',
          `1. [P0] 宁夏 100MW 末批逆变器涉网性能测试报告电网备案：由陈墨牵头负责、孙悦具体执行，起止时间 ${today} 至 ${plus3}，目标是完成末批 16 台逆变器高穿/低穿测试报告整理并提交国网宁夏调度中心备案，验收标准为国网调度回执零补正项且全部测试曲线归档。`,
          `2. [P1] 6 家 EPC 承包商 12 月进度款防超付规则上线：由林致远负责、赵凯主开发，起止时间 ${today} 至 ${plus7}，目标是在 SAP-用友双向对账链路中启用“到货 EL 合格率 < 98% 自动阻断付款”规则，验收标准为通过 6 家 EPC 模拟超付拦截回归用例并由吴静签字确认。`,
        ].join('\n'),
        summary: '待现场 AI 拆解：含 2 条完整七要素行动项（宁夏逆变器涉网备案 + EPC 防超付规则上线），适合演示一键解析拆解与派发。',
        receivedAt: `${today} 10:35`,
        relatedUserIds: ['usr-chen', 'usr-sun', 'usr-lin', 'usr-zhao', 'usr-wu'],
        status: '待 AI 处理',
        aiRecognizedIntent: '待 AI 拆解的多任务光伏工程与业财联席会议纪要',
        aiConfidence: 0.96,
        aiReasoning: '演示剧本预置未拆解纪要：可直接点击「AI 解析拆解」触发大模型提取多任务七要素。',
        aiSuggestedAction: '创建新任务',
        suggestedTargetProjectId: 'PRJ-PACK-01',
        processingHistory: [
          { id: 'ph-live-pv-1', timestamp: `${today} 10:35`, actor: '演示剧本注入器', action: '写入待拆解会议纪要', detail: '已保持未拆解态，可直接演示「AI 解析拆解 → 七要素核验 → 转正式任务」。' },
        ],
      },
      {
        id: 'SIG-LIVE-02',
        dataOrigin: 'runtime_real',
        sourceId: 'src-wecom',
        sourceSystem: '企业微信',
        sourceExternalId: 'WECOM-LIVE-PV-02',
        title: '【七要素缺项演示】无锡高新区 12MW 厂房屋顶储能加装临时沟通纪要',
        rawContent: [
          `会议时间：${today} 11:00（企业微信语音转文字）`,
          '会议摘要：',
          '大客户反馈希望在无锡高新区 12MW 已投运屋顶光伏旁加装 2MWh 工商业储能柜用于峰谷套利，需要尽快做一套消防间距评估和收益测算方案给业主看看。',
          '（注：本次临时沟通尚未敲定牵头责任人、具体截止日期、优先级与验收标准，用于演示七要素门禁严格拦截并暂存「待确认」机制。）',
        ].join('\n'),
        summary: '待人工补全七要素：缺少责任人、起止日期与验收标准，适合现场演示「绝不静默补造、缺项暂存待确认」。',
        receivedAt: `${today} 11:10`,
        relatedUserIds: ['usr-zhou', 'usr-tang'],
        status: '待人工确认',
        aiRecognizedIntent: '缺少七要素的新增工商业储能加装评估需求',
        aiConfidence: 0.88,
        aiReasoning: '故意缺省责任人、截止日期与验收标准，用于演示直接转单时被七要素门禁拦截为「待确认」。',
        aiSuggestedAction: '创建新任务',
        suggestedTargetProjectId: 'PRJ-PACK-03',
        processingHistory: [
          { id: 'ph-live-pv-2', timestamp: `${today} 11:10`, actor: '演示剧本注入器', action: '写入缺项门禁测试纪要', detail: '可用于现场演示七要素缺项拦截（不填责任人/日期直接转单会暂存待确认）。' },
        ],
      },
    ];
  }

  return [
    {
      id: 'SIG-LIVE-01',
      dataOrigin: 'runtime_real',
      sourceId: 'src-tm',
      sourceSystem: '腾讯会议',
      sourceExternalId: 'TM-LIVE-GEN-01',
      title: '【待拆解纪要】Q4 大客户业财联调与工业 PDA 弱网优化产研例会',
      rawContent: [
        `会议时间：${today} 09:30-10:30（腾讯会议）`,
        '参会人：沈明哲、陈墨、赵凯、林致远、何思敏、吴静、许晴、马骁',
        '关联项目：华东智造大客户 SAP-用友业财一体化协同专项（PRJ-PACK-01）、Q4 大客户 SLA 防流失与多端现场风控闭环专项（PRJ-PACK-03）',
        '',
        '【会议决议与行动项】',
        `1. [P0] 工业 PDA 弱网图片压缩与断点续传上线：由陈墨牵头负责、赵凯主开发并协同马骁现场复测，起止时间 ${today} 至 ${plus3}，目标是将车间 6MB 原图在客户端压缩至 400KB 以内并支持断网自动续传，验收标准为华南制造基地连续 48 小时弱网回传成功率 ≥ 99.5% 且无超时告警。`,
        `2. [P1] 华东大客户 12 月 SAP-用友自动对账预检清单：由吴静负责、宋雪执行，起止时间 ${today} 至 ${plus7}，目标是提前梳理 3 家头部客户跨月在途发票与应收差异映射规则，验收标准为输出差异清单并完成 100% 源单据号溯源核对。`,
      ].join('\n'),
      summary: '待现场 AI 拆解：含 2 条完整七要素行动项（PDA 弱网优化 + SAP-用友预检），适合直接点击「AI 解析拆解」演示全链路。',
      receivedAt: `${today} 10:35`,
      relatedUserIds: ['usr-chen', 'usr-zhao', 'usr-ma', 'usr-wu', 'usr-song'],
      status: '待 AI 处理',
      aiRecognizedIntent: '待 AI 拆解的跨部门产研与财务周例会纪要',
      aiConfidence: 0.96,
      aiReasoning: '演示剧本预置未拆解纪要：可直接点击「AI 解析拆解」触发大模型提取多任务七要素。',
      aiSuggestedAction: '创建新任务',
      suggestedTargetProjectId: 'PRJ-PACK-01',
      processingHistory: [
        { id: 'ph-live-gen-1', timestamp: `${today} 10:35`, actor: '演示剧本注入器', action: '写入待拆解会议纪要', detail: '已保持未拆解态，可直接演示「AI 解析拆解 → 七要素核验 → 转正式任务」。' },
      ],
    },
    {
      id: 'SIG-LIVE-02',
      dataOrigin: 'runtime_real',
      sourceId: 'src-wecom',
      sourceSystem: '企业微信',
      sourceExternalId: 'WECOM-LIVE-GEN-02',
      title: '【七要素缺项演示】华南大客户等保三级复测临时沟通纪要',
      rawContent: [
        `会议时间：${today} 11:00（企业微信群聊纪要）`,
        '会议摘要：',
        '客户信息安全部临时提出希望在年底前补充一次等保三级接口渗透测试报告和日志留存说明，请团队尽快评估一下工作量并安排推进。',
        '（注：本次临时沟通尚未敲定牵头责任人、具体起止日期与量化验收标准，用于现场演示七要素合规门禁拦截并暂存「待确认」。）',
      ].join('\n'),
      summary: '待人工补全七要素：故意缺少责任人、日期与验收标准，用于现场演示「严禁静默补造、缺项暂存待确认」。',
      receivedAt: `${today} 11:10`,
      relatedUserIds: ['usr-zhou', 'usr-chen'],
      status: '待人工确认',
      aiRecognizedIntent: '缺少七要素的等保三级复测评估需求',
      aiConfidence: 0.87,
      aiReasoning: '故意缺省责任人、截止日期与验收标准，用于演示直接转单时被七要素门禁拦截为「待确认」。',
      aiSuggestedAction: '创建新任务',
      suggestedTargetProjectId: 'PRJ-PACK-03',
      processingHistory: [
        { id: 'ph-live-gen-2', timestamp: `${today} 11:10`, actor: '演示剧本注入器', action: '写入缺项门禁测试纪要', detail: '可用于现场演示七要素缺项拦截（不填责任人/日期直接转单会暂存待确认）。' },
      ],
    },
  ];
}

export function deployEnterpriseDemoPack(
  db: HAFlowDatabase,
  actor: { id: string; name: string },
  packId: DemoPackId = 'enterprise_general',
  mode: DemoPackDeployMode = 'standard'
): DemoPackDeployResult {
  const ts = nowTimestamp();
  const org = db.getOrganization();
  const userIdsSet = new Set(db.getUsers().map((u) => u.id));
  const catalogItem = DEMO_PACK_CATALOG[packId];
  const bundle = packId === 'solar_pv_ci' ? buildSolarPvDemoPackBundle(actor) : buildEnterpriseGeneralDemoPackBundle(actor);
  const livePlayableSignals = mode === 'playable' ? buildLivePlayableMeetingSignals(packId) : [];
  const allSignals = [...bundle.signals, ...livePlayableSignals];

  const existingExtraGoals = (org.strategicGoals || []).filter((g) => !bundle.strategicGoals.some((pg) => pg.id === g.id));
  const mergedStrategicGoals = [...bundle.strategicGoals, ...existingExtraGoals];

  for (const wi of bundle.workItems) {
    const check = validateSevenElements(wi);
    if (!check.valid) throw new Error(`演示数据包任务 ${wi.id} 未通过七要素校验：${check.validationErrors.join('；')}`);
  }

  const projectMembers: ProjectMember[] = [];
  for (const prj of bundle.projects) {
    for (const uid of prj.memberIds) {
      if (!userIdsSet.has(uid)) continue;
      projectMembers.push({
        id: `pm-${prj.id.toLowerCase()}-${uid}`, projectId: prj.id, userId: uid,
        projectRole: uid === prj.ownerId ? 'project_admin' : 'project_editor', grantedBy: actor.id, createdAt: ts,
      });
    }
  }

  db.db.exec('BEGIN');
  try {
    if (packId === 'solar_pv_ci') {
      const cleanupSql = [
        `DELETE FROM risk_notifications WHERE risk_id IN (SELECT id FROM risk_alerts WHERE data_origin = 'seed_demo')`,
        `DELETE FROM risk_alerts WHERE data_origin = 'seed_demo'`,
        `DELETE FROM discoveries WHERE data_origin = 'seed_demo'`,
        `DELETE FROM approvals WHERE target_id IN (SELECT id FROM work_items WHERE data_origin = 'seed_demo')`,
        `DELETE FROM approvals WHERE target_id IN (SELECT id FROM executions WHERE data_origin = 'seed_demo')`,
        `DELETE FROM evidence_meta WHERE evidence_id IN (SELECT id FROM evidence WHERE data_origin = 'seed_demo')`,
        `DELETE FROM evidence WHERE data_origin = 'seed_demo'`,
        `DELETE FROM execution_step_invocations WHERE execution_id IN (SELECT id FROM executions WHERE data_origin = 'seed_demo')`,
        `DELETE FROM executions WHERE data_origin = 'seed_demo'`,
        `DELETE FROM task_dependencies WHERE from_work_item_id IN (SELECT id FROM work_items WHERE data_origin = 'seed_demo') OR to_work_item_id IN (SELECT id FROM work_items WHERE data_origin = 'seed_demo')`,
        `DELETE FROM work_items WHERE data_origin = 'seed_demo'`,
        `DELETE FROM signals WHERE data_origin = 'seed_demo'`,
        `DELETE FROM project_members WHERE project_id IN (SELECT id FROM projects WHERE data_origin = 'seed_demo')`,
        `DELETE FROM projects WHERE data_origin = 'seed_demo'`,
      ];
      for (const sql of cleanupSql) db.db.exec(sql);
    } else {
      db.db.prepare('DELETE FROM signals WHERE id = ?').run('SIG-PACK-06');
      db.db.prepare('DELETE FROM discoveries WHERE id IN (?, ?)').run('DISC-PACK-01', 'DISC-PACK-02');
    }

    if (mode !== 'playable') {
      db.db.prepare('DELETE FROM signals WHERE id IN (?, ?)').run('SIG-LIVE-01', 'SIG-LIVE-02');
    }

    db.db.prepare('DELETE FROM project_members WHERE project_id IN (?, ?, ?)').run('PRJ-PACK-01', 'PRJ-PACK-02', 'PRJ-PACK-03');
    db.db.prepare('UPDATE organizations SET name = ?, industry = ? WHERE id = ?').run(bundle.organizationPatch.name, bundle.organizationPatch.industry, org.id);
    db.updateOrganizationStrategicGoals(org.id, mergedStrategicGoals);

    let updatedProfilesCount = 0;
    for (const [uid, profile] of Object.entries(bundle.memberProfiles)) {
      if (userIdsSet.has(uid) && db.updateUserProfile(uid, profile)) updatedProfilesCount += 1;
    }

    for (const prj of bundle.projects) db.upsertProject(prj);
    for (const pm of projectMembers) db.upsertProjectMember(pm);
    for (const sig of allSignals) db.upsertSignal(sig);
    for (const wi of bundle.workItems) db.upsertWorkItem(wi);
    for (const ex of bundle.executions) db.upsertExecution(ex);
    for (const ev of bundle.evidenceList) db.upsertEvidence(ev);
    for (const ap of bundle.approvals) db.upsertApproval(ap);
    for (const rk of bundle.riskAlerts) db.upsertRiskAlert(rk);
    for (const dep of bundle.dependencies) db.upsertDependency(dep);
    for (const disc of bundle.discoveries) db.upsertDiscovery(disc);

    db.db.exec('COMMIT');
    db.checkpointWal();

    return {
      ok: true, packId, mode, packName: catalogItem.name, deployedAt: ts,
      projectsCount: bundle.projects.length, meetingTasksCount: bundle.workItems.length,
      pendingSignalsCount: allSignals.filter((s) => s.status === '待 AI 处理' || s.status === '待人工确认').length,
      strategicGoalsCount: mergedStrategicGoals.length, memberProfilesCount: updatedProfilesCount,
      discoveriesCount: bundle.discoveries.length,
      projectIds: bundle.projects.map((p) => p.id), workItemIds: bundle.workItems.map((w) => w.id),
      signalIds: allSignals.map((s) => s.id),
      summary: {
        projects: bundle.projects.map((p) => ({ id: p.id, code: p.code, name: p.name, departmentId: p.departmentId, strategicGoalId: p.strategicGoalId })),
        tasks: bundle.workItems.map((w) => ({ id: w.id, title: w.title, status: w.status, projectId: w.projectId || '', ownerId: w.ownerId })),
      },
    };
  } catch (err) {
    db.db.exec('ROLLBACK');
    throw err;
  }
}
