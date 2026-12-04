import crypto from 'node:crypto';
import {
  SEED_APPROVALS, SEED_DISCOVERIES, SEED_EVENTS, SEED_EVIDENCE, SEED_EXECUTIONS, SEED_METRIC_DEFINITIONS, SEED_RISK_ALERTS,
} from '../../src/data/seedAiAndGovernance';
import { SEED_AGENTS, SEED_DEPARTMENTS, SEED_ORGANIZATION, SEED_ROLES, SEED_USERS } from '../../src/data/seedOrgAndSources';
import { SEED_DEPENDENCIES, SEED_PROJECTS, SEED_SIGNALS, SEED_WORK_ITEMS } from '../../src/data/seedWorkAndProjects';
import { Agent, FieldMapping, Source, User, WorkflowDefinition } from '../../src/types/domain';

export const todayIso = (): string => new Date().toISOString().slice(0, 10);
export const shiftDate = (daysOffset: number): string => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysOffset);
  return d.toISOString().slice(0, 10);
};
export const nowTimestamp = (): string => new Date().toISOString().slice(0, 16).replace('T', ' ');

const LEGACY_STATIC_SALT = 'haflow-v2-enterprise';
export const DEV_DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

export const hashLegacyPassword = (password: string): string => crypto.scryptSync(password, LEGACY_STATIC_SALT, 32).toString('hex');

export function hashPasswordWithSalt(password: string, explicitSalt?: string): string {
  const salt = explicitSalt || crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${crypto.scryptSync(password, salt, 32).toString('hex')}`;
}

export function verifyPasswordHash(password: string, storedHash: string): { valid: boolean; needsMigration: boolean } {
  if (!storedHash) return { valid: false, needsMigration: false };
  if (storedHash.startsWith('scrypt$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 3 || !parts[1] || !parts[2]) return { valid: false, needsMigration: false };
    const derived = crypto.scryptSync(password, parts[1], 32);
    const expected = Buffer.from(parts[2], 'hex');
    return derived.length === expected.length ? { valid: crypto.timingSafeEqual(derived, expected), needsMigration: false } : { valid: false, needsMigration: false };
  }
  const legacyDerived = Buffer.from(hashLegacyPassword(password), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  if (legacyDerived.length !== expected.length) return { valid: false, needsMigration: false };
  const valid = crypto.timingSafeEqual(legacyDerived, expected);
  return { valid, needsMigration: valid };
}

/** @deprecated Use hashPasswordWithSalt for all new hashes */
export const hashPassword = (password: string, salt?: string): string => hashPasswordWithSalt(password, salt);

function rebaseDateStr(raw: string | undefined): string {
  if (!raw) return todayIso();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (!m) return todayIso();
  const diffDays = Math.round((Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - Date.UTC(2026, 10, 25)) / 86400000);
  const shifted = shiftDate(diffDays);
  return raw.length > 10 ? `${shifted}${raw.slice(10)}` : shifted;
}

type SkillTuple = [string[], string[], number, number, number];
const USER_SKILLS_TUPLES: Record<string, SkillTuple> = {
  'usr-shen': [['企业战略', '经营治理', '大客户高层沟通', '合规审批', '风险决策'], ['企业战略目标统筹', '重大跨部门资源协调', '战略立项终审'], 18, 98, 34],
  'usr-lin': [['产品规划', 'ERP业务架构', '需求分析', '验收标准定义', '跨部门协调', '合同条款'], ['企业任务中枢产品规划', 'ERP集成方案与验收标准制定', '部门任务统筹'], 36, 96, 42],
  'usr-he': [['产品设计', '数据看板', '低代码流程', '客户需求调研', 'PRD编写', '交互原型'], ['看板与工作流产品设计', '客户需求拆解与验收跟进'], 38, 94, 31],
  'usr-chen': [['系统架构', '高并发接口', 'SAP集成', '用友ERP', '安全合规', '等保测评', '技术评审'], ['核心平台技术架构', '跨系统连接器与安全治理', '研发交付质量把控'], 32, 95, 48],
  'usr-zhao': [['后端开发', 'API网关', '数据库优化', 'Webhook', 'SAP集成', '用友ERP', '金蝶接口', '性能调优'], ['连接器引擎与API网关研发', '跨系统数据同步与事务一致性保障'], 34, 93, 39],
  'usr-sun': [['自动化测试', '接口回归', '质量保障', '性能压测', '等保安全测试', '验收核验'], ['接口与端到端质量验收', '回归测试与异常复现'], 40, 97, 44],
  'usr-zhou': [['大客户销售', '商机推进', '商务谈判', '续费管理', '合同评审'], ['华东华南大客户商机推进', '大单商务谈判与客户高层维护'], 30, 91, 29],
  'usr-tang': [['客户沟通', '需求收集', '售前方案', 'CRM管理', '客户回访'], ['华东区大客户日常跟进', '客户诉求采集与回访确认'], 38, 90, 25],
  'usr-wu': [['财务对账', '应收结算', '开票合规', 'ERP财务模块', '预算管控', '风控审计'], ['大客户月度对账与回款核销', '财务合规审批与差异治理'], 34, 98, 51],
  'usr-song': [['财务对账', '账单核销', 'Excel报表', '金蝶财务', '用友财务', '票据核验'], ['大客户账单明细核对', 'ERP/财务系统数据差异排查'], 36, 95, 37],
  'usr-xu': [['客户成功', '交付管理', 'SLA监控', '跨部门督办', '风险升级', '客户培训'], ['大客户交付SLA监管', '跨部门协同督办与客户满意度提升'], 34, 96, 45],
  'usr-ma': [['交付督办', '工单处理', '会议纪要整理', '钉钉协同', '飞书协同', '客户回访'], ['一线交付工单跟进', '会议纪要收集与任务催办落实'], 40, 92, 33],
  'usr-lwr': [['企业协同', '企业微信集成', '项目管理', '跨部门统筹', '流程治理'], ['企业级任务中枢推进', '企业微信协同与跨部门项目管理'], 36, 96, 28],
};

export function buildEnrichedUsers(): (User & { passwordHash: string; isDemoAccount: boolean; mustChangePassword: boolean })[] {
  const isProd = process.env.NODE_ENV === 'production';
  const prodAdminPass = (process.env.ADMIN_INITIAL_PASSWORD || '').trim();
  const devPass = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
  return SEED_USERS.map((u) => {
    const [skills, responsibilities, availableHoursPerWeek, historicalOnTimeRate, historicalCompletedCount] =
      USER_SKILLS_TUPLES[u.id] || [['任务协同'], ['日常业务执行'], 36, 92, 15];
    const isProdAdmin = isProd && u.id === 'usr-shen' && prodAdminPass.length >= 12;
    return {
      ...u, availableHoursPerWeek, skills, responsibilities, historicalOnTimeRate, historicalCompletedCount,
      passwordHash: isProdAdmin ? hashPasswordWithSalt(prodAdminPass) : isProd ? '' : hashPasswordWithSalt(devPass),
      isDemoAccount: !isProdAdmin,
      mustChangePassword: !isProdAdmin,
    };
  });
}

export function buildEnterpriseAgents(): Agent[] {
  const ts = nowTimestamp();
  const mkCore = (
    id: string, name: string, code: string, role: Agent['role'], tier: Agent['tier'], departmentId: string,
    responsibility: string, capabilities: string[], totalExecutions: number, successCount: number,
    requiresApprovalForHighRisk: boolean, allowedActions: string[], inputBoundary: string, outputBoundary: string
  ): Agent => ({
    id, name, code, role, tier, departmentId, responsibility, capabilities, status: '运行中', currentWorkItemId: null,
    totalExecutions, successCount, lastExecutedAt: ts, requiresApprovalForHighRisk, allowedActions, inputBoundary, outputBoundary,
  });
  const coreAgents: Agent[] = [
    mkCore(
      'agt-master', 'Orchestrator · 全局调度主 Agent', 'AGT-MASTER-00', '全局调度主 Agent', 'master', 'dept-exec',
      '企业任务中枢核心大脑：统筹任务理解、调用现场信息采集 Skill 与任务调度推进 Skill、编排 7 类专业 Agent 协同执行、把控状态流转与风险升级。',
      ['全局意图编排', '核心 Skill 路由调度', '跨部门工作发现', '异常重规划决策', '价值洞察总结'], 842, 829, true,
      ['调用所有注册 Skill', '协调专业 Agent', '发起人工授权与升级'],
      '多源信号、WorkItem、组织能力图谱、连接器事件', '结构化编排决策、任务计划、工作发现、风险干预方案'
    ),
    mkCore(
      'agt-skill-collect', 'FieldSight · 现场信息采集 Skill Agent', 'SKILL-COLLECT-01', '现场信息采集 Skill Agent', 'skill', 'dept-ops',
      '独立可编排核心 Skill：面向腾讯会议纪要、线下会议文件上传、工单、外部待办及人工录入，执行多任务提取、查重归并、上下文关联与严格七要素补全校验。',
      ['多源非结构化文本解析', '单文档多任务提取', '严格七要素缺失/不确定识别', '历史任务查重与来源留痕'], 496, 485, false,
      ['解析原始信号与会议文件', '输出多任务七要素草案', '标记缺失项阻断不完整任务'],
      '会议转写、上传纪要文件、连接器信号、工单文本', '标准化 Signal、多任务七要素草案、缺失与不确定项清单'
    ),
    mkCore(
      'agt-skill-schedule', 'FlowPilot · 任务调度推进 Skill Agent', 'SKILL-SCHEDULE-02', '任务调度推进 Skill Agent', 'skill', 'dept-rd',
      '独立可编排核心 Skill：动态拆解串行/并行/条件分支子任务 DAG、运行多维算法智能匹配责任人、编排人机协同执行、失败自动重规划与自动化风险催办闭环。',
      ['动态 DAG 子任务拆解', '多维度智能责任人匹配', '失败自动重规划', '7类风险自动检测与催办升级'], 538, 521, true,
      ['生成/重规划执行计划', '推荐候选责任人', '触发自动催办与升级通知'],
      '完整七要素 WorkItem、组织技能与负载画像、执行遥测状态', 'DAG 执行计划、候选责任人评分报告、自动化风控干预动作'
    ),
  ];
  return [
    ...coreAgents,
    ...SEED_AGENTS.map((a) => ({
      ...a, tier: 'specialist' as const, lastExecutedAt: rebaseDateStr(a.lastExecutedAt),
      inputBoundary: '由主 Agent 或核心 Skill 委派的专项任务上下文',
      outputBoundary: '带可追溯证据的专项执行产物与状态回报',
    })),
  ];
}

export function buildEnterpriseSources(): Source[] {
  const ts = nowTimestamp();
  const mk = (
    id: string, code: string, name: Source['name'], vendor: string, protocol: Source['protocol'], connected: boolean,
    requiredEnvVars: string[], integrationMode: string, endpoint: string,
    stats: [number, number, number, number, number], fieldMappings: FieldMapping[],
    log: [string, number, number, string]
  ): Source => ({
    id, code, name, vendor, protocol, connectionStatus: connected ? '已连接' : '待配置外部凭据',
    requiredEnvVars, integrationMode, endpoint, lastSyncAt: ts,
    syncSuccessRate: stats[0], avgLatencyMs: stats[1], syncedEventCount: stats[2], failedEventCount: stats[3], syncIntervalMinutes: stats[4],
    supportsWriteback: true, fieldMappings,
    recentSyncLogs: [{ id: log[0], timestamp: ts, status: '沙箱验证', eventsFetched: log[1], latencyMs: log[2], message: log[3] }],
  });

  return [
    mk('src-dingtalk', 'dingtalk', '钉钉', 'Alibaba DingTalk Open API', 'Webhook', Boolean(process.env.DINGTALK_WEBHOOK_URL),
      ['DINGTALK_APP_KEY', 'DINGTALK_APP_SECRET', 'DINGTALK_WEBHOOK_URL'], 'Webhook + REST API (双向消息与审批回写)',
      process.env.DINGTALK_WEBHOOK_URL || 'https://oapi.dingtalk.com/v2/events/work-signals', [99.4, 118, 482, 3, 2],
      [
        { externalField: 'msg.conversationId', externalType: 'string', internalField: 'sourceExternalId', transformRule: '前缀 DT-MSG-', targetType: 'string', required: true, onError: 'fail' },
        { externalField: 'msg.title', externalType: 'string', internalField: 'title', transformRule: '直接映射标题', targetType: 'string', defaultValue: '钉钉群协同信号', required: true, onError: 'default' },
        { externalField: 'msg.text.content', externalType: 'string', internalField: 'rawContent', transformRule: '保留原始正文', targetType: 'string', required: true, onError: 'fail' },
        { externalField: 'priorityCode', externalType: 'enum', internalField: 'priority', transformRule: '枚举映射', targetType: 'string', enumMap: { urgent: 'P0', high: 'P1', normal: 'P2', low: 'P3' }, defaultValue: 'P2', onError: 'default' },
      ],
      ['sl-dt-1', 4, 112, '适配器契约与入站 Webhook 校验就绪；生产外发需配置 DINGTALK_WEBHOOK_URL']),
    mk('src-feishu', 'feishu', '飞书', 'Lark / Feishu Open Platform', 'Webhook', Boolean(process.env.FEISHU_WEBHOOK_URL),
      ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_WEBHOOK_URL'], 'Webhook + REST API (群消息/文档纪要/卡片催办)',
      process.env.FEISHU_WEBHOOK_URL || 'https://open.feishu.cn/open-apis/im/v1/messages', [99.1, 132, 274, 2, 2],
      [
        { externalField: 'header.event_id', externalType: 'string', internalField: 'sourceExternalId', transformRule: '飞书事件唯一ID', targetType: 'string', required: true, onError: 'fail' },
        { externalField: 'event.message.subject', externalType: 'string', internalField: 'title', transformRule: '提取消息主题', targetType: 'string', defaultValue: '飞书协同消息', required: true, onError: 'default' },
        { externalField: 'event.message.content', externalType: 'string', internalField: 'rawContent', transformRule: '正文提取', targetType: 'string', required: true, onError: 'fail' },
      ],
      ['sl-fs-1', 3, 128, '飞书事件回调与卡片回写协议就绪；生产环境需配置 FEISHU_WEBHOOK_URL']),
    mk('src-wecom', 'wecom', '企业微信', 'Tencent WeCom API', 'Webhook', Boolean(process.env.WECOM_WEBHOOK_URL),
      ['WECOM_CORP_ID', 'WECOM_AGENT_SECRET', 'WECOM_WEBHOOK_URL'], 'Webhook + REST API (外部客户群信号与审批推送)',
      process.env.WECOM_WEBHOOK_URL || 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send', [98.8, 145, 316, 4, 5],
      [
        { externalField: 'ExternalChatId', externalType: 'string', internalField: 'sourceExternalId', transformRule: '关联客户群ID', targetType: 'string', required: true, onError: 'fail' },
        { externalField: 'Title', externalType: 'string', internalField: 'title', transformRule: '客户反馈标题', targetType: 'string', defaultValue: '企微客户群反馈', onError: 'default' },
        { externalField: 'Content', externalType: 'string', internalField: 'rawContent', transformRule: '保留客户反馈原文', targetType: 'string', required: true, onError: 'fail' },
      ],
      ['sl-wc-1', 3, 140, '企业微信入站/回写适配器就绪；生产外发需配置 WECOM_WEBHOOK_URL']),
    mk('src-sap', 'sap', 'SAP', 'SAP S/4HANA OData / RFC / SOAP Gateway', 'Web Service (SOAP)', Boolean(process.env.SAP_ODATA_URL),
      ['SAP_ODATA_URL', 'SAP_CLIENT_ID', 'SAP_API_TOKEN'], 'Web Service (SOAP/OData) + 幂等回写',
      process.env.SAP_ODATA_URL || 'https://sap-gw.enterprise.internal/sap/opu/odata/sap/API_SALES_ORDER_SRV', [98.5, 265, 198, 3, 10],
      [
        { externalField: 'SalesOrder', externalType: 'string', internalField: 'sourceExternalId', transformRule: '严格保留 SAP 凭证号', targetType: 'string', required: true, onError: 'fail' },
        { externalField: 'OrderTitle', externalType: 'string', internalField: 'title', transformRule: '映射单据主题', targetType: 'string', required: true, onError: 'fail' },
        { externalField: 'DeliveryBlockReason', externalType: 'string', internalField: 'rawContent', transformRule: '提取冻结原因与金额明细', targetType: 'string', required: true, onError: 'fail' },
        { externalField: 'RequestedDeliveryDate', externalType: 'date', internalField: 'dueDate', transformRule: 'ISO日期转换', targetType: 'date', onError: 'skip' },
      ],
      ['sl-sap-1', 2, 260, 'SAP SOAP/OData 映射与幂等回写引擎就绪；需配置 SAP_ODATA_URL 与鉴权凭据']),
    mk('src-yonyou', 'yonyou', '用友', '用友 YonBIP / U8C Open API', 'REST API', Boolean(process.env.YONYOU_API_URL),
      ['YONYOU_API_URL', 'YONYOU_APP_KEY', 'YONYOU_APP_SECRET'], 'REST API + Webhook 对账异常采集与状态回写',
      process.env.YONYOU_API_URL || 'https://erp-gw.xinghai.internal/yonbip/v1/reconcile/events', [95.2, 210, 165, 8, 10],
      [
        { externalField: 'billNo', externalType: 'string', internalField: 'sourceExternalId', transformRule: '严格保留用友单据号', targetType: 'string', required: true, onError: 'fail' },
        { externalField: 'billTitle', externalType: 'string', internalField: 'title', transformRule: '对账单标题', targetType: 'string', defaultValue: '用友ERP对账异常', onError: 'default' },
        { externalField: 'exceptionDesc', externalType: 'string', internalField: 'rawContent', transformRule: '差异码与金额明细', targetType: 'string', required: true, onError: 'fail' },
        { externalField: 'severityLevel', externalType: 'enum', internalField: 'priority', transformRule: '级别枚举映射', targetType: 'string', enumMap: { '1': 'P0', '2': 'P1', '3': 'P2', '4': 'P3' }, defaultValue: 'P1', onError: 'default' },
      ],
      ['sl-yy-1', 5, 205, '用友 YonBIP 对账单映射与补偿事务已就绪；生产调用需配置 YONYOU_API_URL']),
    mk('src-kingdee', 'kingdee', '金蝶', '金蝶云·苍穹 / K3 Cloud JDBC & REST', 'JDBC', Boolean(process.env.KINGDEE_API_URL),
      ['KINGDEE_API_URL', 'KINGDEE_ACCT_ID', 'KINGDEE_APP_SECRET'], 'JDBC 只读视图增量轮询 + REST 状态回写',
      process.env.KINGDEE_API_URL || 'jdbc:kingdee://k3cloud.enterprise.internal:1433/AIS_FINANCE', [98.1, 185, 142, 3, 15],
      [
        { externalField: 'FBILLNO', externalType: 'string', internalField: 'sourceExternalId', transformRule: '保留金蝶凭证编号', targetType: 'string', required: true, onError: 'fail' },
        { externalField: 'FSUBJECT', externalType: 'string', internalField: 'title', transformRule: '提取凭证摘要', targetType: 'string', required: true, onError: 'fail' },
        { externalField: 'FNOTE', externalType: 'string', internalField: 'rawContent', transformRule: '提取财务异常备注', targetType: 'string', required: true, onError: 'fail' },
      ],
      ['sl-kd-1', 2, 180, '金蝶 JDBC 增量适配器契约就绪；生产访问需配置 KINGDEE_API_URL 与只读凭据']),
    mk('src-weaver-oa', 'weaver-oa', '泛微OA', '泛微 Ecology / e-Builder 非侵入式与 REST 适配器', '非侵入式 UI 适配', Boolean(process.env.WEAVER_OA_URL),
      ['WEAVER_OA_URL', 'WEAVER_APP_ID', 'WEAVER_TOKEN'], 'REST API + 非侵入式 UI 表单适配 (老旧流程兼容)',
      process.env.WEAVER_OA_URL || 'https://oa.xinghai.internal/api/workflow/instances', [97.6, 195, 209, 5, 5],
      [
        { externalField: 'requestId', externalType: 'number', internalField: 'sourceExternalId', transformRule: '格式化为 OA-REQ-{id}', targetType: 'string', required: true, onError: 'fail' },
        { externalField: 'workflowName', externalType: 'string', internalField: 'title', transformRule: '流程标题映射', targetType: 'string', required: true, onError: 'fail' },
        { externalField: 'formSummary', externalType: 'string', internalField: 'rawContent', transformRule: '非侵入式表单字段抽取', targetType: 'string', required: true, onError: 'fail' },
      ],
      ['sl-oa-1', 2, 190, '泛微 OA 流程适配与非侵入式表单抽取就绪；生产连接需配置 WEAVER_OA_URL']),
    mk('src-meeting', 'tencent-meeting', '腾讯会议', 'Tencent Meeting Cloud Transcript & File Upload', '文件上传',
      Boolean(process.env.TENCENT_MEETING_SECRET_ID && process.env.TENCENT_MEETING_SECRET_KEY),
      ['TENCENT_MEETING_SECRET_ID', 'TENCENT_MEETING_SECRET_KEY'], '会议转写 Webhook (TC3-HMAC-SHA256) + 线下纪要文件上传解析',
      process.env.TENCENT_MEETING_API_URL || 'https://api.meeting.qq.com/v1/meetings', [99.6, 95, 94, 0, 5],
      [
        { externalField: 'meeting_code', externalType: 'string', internalField: 'sourceExternalId', transformRule: '保留会议号 TMEET-{code}', targetType: 'string', required: true, onError: 'fail' },
        { externalField: 'subject', externalType: 'string', internalField: 'title', transformRule: '会议主题', targetType: 'string', required: true, onError: 'default', defaultValue: '会议纪要待提取' },
        { externalField: 'transcript', externalType: 'string', internalField: 'rawContent', transformRule: '转写正文交现场信息采集Skill提取多任务', targetType: 'string', required: true, onError: 'fail' },
      ],
      ['sl-tm-1', 1, 88, '本地纪要上传解析可用；腾讯会议云端 Webhook/API 需配置 TENCENT_MEETING_SECRET_ID/KEY']),
  ];
}

export function buildInitialWorkflows(): WorkflowDefinition[] {
  const ts = nowTimestamp();
  return [
    {
      id: 'WF-001', name: 'ERP 对账异常自动采集成单与钉钉催办流',
      description: '接收用友/SAP 对账差异事件 → 字段映射转换 → 优先级条件分支 → 高优走人工审批 / 常规走直通标记 → 写入收件箱与钉钉回写 → 失败触发真实回滚补偿',
      status: '已发布', triggerType: 'webhook', sourceConnectorId: 'src-yonyou', targetConnectorId: 'src-dingtalk',
      version: 2, updatedAt: ts, createdBy: 'usr-zhao',
      nodes: [
        { id: 'n-1', type: 'trigger', label: '用友 ERP Webhook 触发', config: { eventType: 'reconcile.exception' } },
        { id: 'n-2', type: 'source', label: '拉取源系统单据上下文', config: { connectorId: 'src-yonyou' } },
        { id: 'n-3', type: 'mapping', label: '字段映射与枚举转换', config: { useConnectorMapping: true } },
        { id: 'n-4', type: 'condition', label: '高优先级对账差异分支', config: { field: 'priority', operator: 'in', value: ['P0', 'P1'] } },
        { id: 'n-5', type: 'approval', label: '高风险财务差异人工复核', config: { approverRole: 'DEPT_LEAD' } },
        { id: 'n-6', type: 'action', label: '写入统一收件箱并触发采集 Skill', config: { actionType: 'create_signal' } },
        { id: 'n-7', type: 'exception', label: '失败重试与事务补偿策略', config: { maxRetries: 2, compensationAction: 'rollback_all' } },
        { id: 'n-8', type: 'target', label: '回写钉钉交付协同群通知', config: { connectorId: 'src-dingtalk', writebackStatus: '已建单追踪' } },
        { id: 'n-9', type: 'action', label: '常规优先级标记归档', config: { actionType: 'tag_context', tags: { route: 'standard_archive', requiresEscalation: false } } },
      ],
      edges: [
        { id: 'e-1', source: 'n-1', target: 'n-2', branch: 'default' },
        { id: 'e-2', source: 'n-2', target: 'n-3', branch: 'default' },
        { id: 'e-3', source: 'n-3', target: 'n-4', branch: 'default' },
        { id: 'e-4', source: 'n-4', target: 'n-5', branch: 'true', label: 'P0/P1 高优需复核' },
        { id: 'e-5', source: 'n-4', target: 'n-9', branch: 'false', label: 'P2/P3 常规归档' },
        { id: 'e-6', source: 'n-5', target: 'n-6', branch: 'approved', label: '复核批准' },
        { id: 'e-7', source: 'n-6', target: 'n-8', branch: 'default' },
        { id: 'e-8', source: 'n-8', target: 'n-7', branch: 'on_error', label: '回写失败触发补偿' },
      ],
    },
    {
      id: 'WF-002', name: '泛微 OA 合同审批驳回同步至飞书与任务中心',
      description: '监听泛微 OA 驳回节点 → 表单字段非侵入式抽取 → 自动生成合规整改待办 → 飞书卡片通知责任人（失败补偿回滚）',
      status: '已发布', triggerType: 'event', sourceConnectorId: 'src-weaver-oa', targetConnectorId: 'src-feishu',
      version: 1, updatedAt: ts, createdBy: 'usr-lin',
      nodes: [
        { id: 'n-21', type: 'trigger', label: '泛微 OA 节点驳回事件', config: { eventType: 'oa.node.rejected' } },
        { id: 'n-22', type: 'mapping', label: 'OA 表单字段映射', config: { useConnectorMapping: true } },
        { id: 'n-23', type: 'action', label: '创建待确认整改信号', config: { actionType: 'create_signal' } },
        { id: 'n-24', type: 'target', label: '推送飞书卡片给责任人', config: { connectorId: 'src-feishu', writebackStatus: '待整改' } },
        { id: 'n-25', type: 'exception', label: '飞书推送失败自动回滚信号', config: { maxRetries: 2, compensationAction: 'rollback_signal' } },
      ],
      edges: [
        { id: 'e-21', source: 'n-21', target: 'n-22', branch: 'default' },
        { id: 'e-22', source: 'n-22', target: 'n-23', branch: 'default' },
        { id: 'e-23', source: 'n-23', target: 'n-24', branch: 'default' },
        { id: 'e-24', source: 'n-24', target: 'n-25', branch: 'on_error', label: '推送失败补偿' },
      ],
    },
  ];
}

export function buildRebasedSeedBundle() {
  return {
    organization: SEED_ORGANIZATION,
    departments: SEED_DEPARTMENTS,
    roles: SEED_ROLES,
    users: buildEnrichedUsers(),
    agents: buildEnterpriseAgents(),
    sources: buildEnterpriseSources(),
    projects: SEED_PROJECTS.map((p) => ({ ...p, startDate: rebaseDateStr(p.startDate), endDate: rebaseDateStr(p.endDate) })),
    signals: SEED_SIGNALS.map((s) => ({
      ...s,
      receivedAt: rebaseDateStr(s.receivedAt),
      sevenElementsDraft: s.sevenElementsDraft
        ? {
            ...s.sevenElementsDraft,
            startDate: todayIso(),
            dueDate: s.sevenElementsDraft.dueDate ? rebaseDateStr(s.sevenElementsDraft.dueDate) : '',
            projectId: s.suggestedTargetProjectId || null,
            uncertainFields: [],
            validationErrors: [],
          }
        : undefined,
      processingHistory: s.processingHistory.map((ph) => ({ ...ph, timestamp: rebaseDateStr(ph.timestamp) })),
    })),
    workItems: SEED_WORK_ITEMS.map((w) => ({
      ...w,
      startDate: rebaseDateStr(w.startDate),
      dueDate: rebaseDateStr(w.dueDate),
      completedAt: w.completedAt ? rebaseDateStr(w.completedAt) : undefined,
      acceptedAt: w.acceptedAt ? rebaseDateStr(w.acceptedAt) : undefined,
      lastUpdatedAt: rebaseDateStr(w.lastUpdatedAt),
      requiredSkills: inferSeedSkills(w.title, w.departmentId),
    })),
    dependencies: SEED_DEPENDENCIES,
    executions: SEED_EXECUTIONS.map((ex) => ({
      ...ex,
      approvedAt: ex.approvedAt ? rebaseDateStr(ex.approvedAt) : undefined,
      startedAt: rebaseDateStr(ex.startedAt),
      completedAt: ex.completedAt ? rebaseDateStr(ex.completedAt) : undefined,
      steps: ex.steps.map((st) => ({ ...st, timestamp: rebaseDateStr(st.timestamp) })),
      humanInterventions: ex.humanInterventions.map((h) => ({ ...h, timestamp: rebaseDateStr(h.timestamp) })),
    })),
    evidence: SEED_EVIDENCE.map((e) => ({ ...e, createdAt: rebaseDateStr(e.createdAt) })),
    approvals: SEED_APPROVALS.map((a) => ({ ...a, createdAt: rebaseDateStr(a.createdAt), decidedAt: a.decidedAt ? rebaseDateStr(a.decidedAt) : undefined })),
    discoveries: SEED_DISCOVERIES.map((d) => ({
      ...d,
      createdAt: rebaseDateStr(d.createdAt),
      suggestedProjectDraft: d.suggestedProjectDraft
        ? { ...d.suggestedProjectDraft, subtasks: d.suggestedProjectDraft.subtasks.map((st) => ({ ...st, startDate: todayIso(), dueDate: rebaseDateStr(st.dueDate) })) }
        : undefined,
      suggestedWorkItemDraft: d.suggestedWorkItemDraft
        ? { ...d.suggestedWorkItemDraft, startDate: todayIso(), dueDate: rebaseDateStr(d.suggestedWorkItemDraft.dueDate) }
        : undefined,
    })),
    riskAlerts: SEED_RISK_ALERTS.map((r) => ({
      ...r,
      detectedAt: rebaseDateStr(r.detectedAt),
      actionsTaken: r.actionsTaken.map((a) => ({ ...a, timestamp: rebaseDateStr(a.timestamp) })),
    })),
    events: SEED_EVENTS.map((ev) => ({ ...ev, timestamp: rebaseDateStr(ev.timestamp), category: '任务编辑' as const, result: '成功' as const })),
    metricDefinitions: SEED_METRIC_DEFINITIONS,
    workflows: buildInitialWorkflows(),
  };
}

function inferSeedSkills(title: string, deptId: string): string[] {
  const skills: string[] = [];
  if (/ERP|对账|结算|账单|回款/i.test(title)) skills.push('财务对账', '用友ERP');
  if (/接口|网关|并发|限流|API|架构/i.test(title)) skills.push('后端开发', 'API网关', '高并发接口');
  if (/测试|压测|回归|等保|安全/i.test(title)) skills.push('自动化测试', '等保安全测试');
  if (/客户|续费|回访|商机|合同/i.test(title)) skills.push('大客户销售', '客户成功');
  if (/看板|产品|方案|标准|PRD/i.test(title)) skills.push('产品规划', '验收标准定义');
  if (skills.length === 0) {
    const fallback: Record<string, string> = { 'dept-rd': '后端开发', 'dept-fin': '财务对账', 'dept-sales': '大客户销售', 'dept-ops': '客户成功' };
    skills.push(fallback[deptId] || '产品规划');
  }
  return skills;
}
