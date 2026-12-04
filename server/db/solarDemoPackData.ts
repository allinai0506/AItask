import type {
  Approval, Evidence, Execution, Organization, Project, RiskAlert, Signal, TaskDependency, WorkDiscovery, WorkItem,
} from '../../src/types/domain';
import { shiftDate } from './seedBootstrap';

export interface MemberProfilePatch {
  title: string; skills: string[]; responsibilities: string[]; weeklyCapacityPoints: number; availableHoursPerWeek: number;
}

export interface DemoPackBundleData {
  organizationPatch: { name: string; industry: string };
  strategicGoals: Organization['strategicGoals'];
  memberProfiles: Record<string, MemberProfilePatch>;
  projects: Project[]; signals: Signal[]; workItems: WorkItem[]; executions: Execution[];
  evidenceList: Evidence[]; approvals: Approval[]; riskAlerts: RiskAlert[];
  dependencies: TaskDependency[]; discoveries: WorkDiscovery[];
}

const SOLAR_PV_STRATEGIC_GOALS: Organization['strategicGoals'] = [
  { id: 'sg-1', title: '华东与华南工商业分布式屋顶集群 PR 能效与 PPA 电费回款双达标', quarter: '2026 Q4', ownerDeptId: 'dept-ops', targetMetric: '800MW+ 在运屋顶平均 PR ≥ 82.5%，月度 PPA 电费对账零误差、回款率 ≥ 98%' },
  { id: 'sg-2', title: 'N 型组件集采与 EPC 工程结算全链路业财自动化率突破 75%', quarter: '2026 Q4', ownerDeptId: 'dept-rd', targetMetric: 'SAP / 用友 ERP 与 EPC 进度款、N 型组件到货核销周期缩短 45%' },
  { id: 'sg-3', title: '年度新签工商业 PPA 及大型并网装机冲刺 300MW', quarter: '2026 Q4', ownerDeptId: 'dept-sales', targetMetric: '宁夏 100MW 集中式全容量并网，核心工商业资产达标国际无追索项目融资标准' },
  { id: 'sg-4', title: '全员 AI 电站开发运维协同与 HSE 零事故红线闭环落地', quarter: '2026 Q4', ownerDeptId: 'dept-prod', targetMetric: '工程/运维例会七要素一次合规率 ≥ 95%，高空与并网高风险审批 100% 留痕' },
];

const mkP = (title: string, skills: string[], responsibilities: string[], weeklyCapacityPoints: number, availableHoursPerWeek: number): MemberProfilePatch => ({
  title, skills, responsibilities, weeklyCapacityPoints, availableHoursPerWeek,
});

const SOLAR_PV_MEMBER_PROFILES: Record<string, MemberProfilePatch> = {
  'usr-shen': mkP('电站资产运营总裁', ['新能源投资战略', '无追索项目融资', 'PPA大客户高层谈判', 'HSE治理红线', '绿电资产经营', '重大风险决策'], ['工商业分布式光伏年度装机与收益统筹', '重大并网项目与融资终审', '跨区域资产能效与安全治理复盘'], 16, 20),
  'usr-lin': mkP('光伏数字化与工程管理总监', ['EPC工程统筹', 'N型组件集采', '工商业屋顶方案', '企业微信OAuth', '七要素合规门禁', '跨部门协调'], ['N型TOPCon组件采购与EPC对账体系建设', '电站开发运维AI中枢落地', '跨部门工程交付标准制定'], 20, 36),
  'usr-he': mkP('电站数字化高级产品经理', ['SCADA/PR能效看板', 'EPC对账流程', 'PPA收益测算', '屋顶荷载评估', 'DAG编排', '业主需求调研'], ['电站 PR 能效与资产经营四大看板设计', 'N型组件到货与EPC业财对账低代码流程闭环'], 20, 38),
  'usr-chen': mkP('并网工程与系统架构负责人', ['集中式并网', '升压站倒送电', 'SCADA涉网联调', 'SAP集成', '用友ERP', '电网安全合规', '技术评审'], ['宁夏 100MW 光伏电站全容量并网与涉网验收', 'SCADA 与 ERP 跨系统数据一致性与安全架构'], 20, 34),
  'usr-zhao': mkP('电力集成与 ERP 架构师', ['SCADA网关', 'SAP集成', '用友ERP', '字段映射', 'EPC对账自动化', 'Webhook', 'N型组件接口', '性能调优'], ['宁夏升压站 SCADA 涉网协议联调', 'SAP 采购订单与用友 EPC 结算字段映射及事务补偿'], 18, 36),
  'usr-sun': mkP('光伏质量与并网测试工程师', ['涉网性能测试', 'EL隐裂抽检', '逆变器联调', 'HSE质量巡检', '工业PDA弱网测试', '自动化回归'], ['N 型 TOPCon 组件到货 EL 隐裂与功率抽检', '宁夏升压站涉网试验验证与屋顶运维 PDA 回归测试'], 18, 40),
  'usr-zhou': mkP('工商业大客户开发总监', ['世界500强PPA开发', '合同能源管理', '工商业屋顶拓展', '绿电I-REC交易', '无追索融资对接', '商务谈判'], ['华东华南跨国制造企业 PPA 装机拓展', '绿电/I-REC 综合能源大单签约与高层对齐'], 20, 32),
  'usr-tang': mkP('华东区电站开发经理', ['屋顶踏勘', 'TPO/PVC防水夹具', '彩钢瓦荷载复核', 'PPA电价测算', '业主对接', '会议纪要整理'], ['苏州/昆山/宁波等园区厂房屋顶踏勘立项', '屋顶荷载报告收集、PPA 报价与业主签约跟进'], 18, 38),
  'usr-wu': mkP('项目融资与 EPC 财务经理', ['无追索项目融资', 'EPC进度款核销', 'PPA电费对账', 'N型组件价差审计', 'ERP财务模块', '税务合规'], ['N 型组件集采价差与 EPC 承包商月度结算终审', '800MW+ 在运电站 PPA 电费应收对账与融资合规'], 18, 34),
  'usr-song': mkP('高级结算与对账专员', ['EPC结算核验', '组件到货单对账', '用友财务', 'SAP对账', 'PPA电费单核销', '差异排查'], ['6 家核心 EPC 承包商工程进度款与组件到货单核对', 'SAP/用友业财对账差异明细排查与凭证归档'], 18, 36),
  'usr-xu': mkP('华东屋顶集群运维总监', ['分布式集群运维', 'PR能效监控', '逆变器故障督办', '工业PDA红外巡检', 'HSE高空作业监管', '风险升级'], ['华东工商业分布式屋顶集群 PR 能效达标保障', '逆变器组串异常与 HSE 高空运维风险升级督办'], 20, 34),
  'usr-ma': mkP('现场运维与 PDA 督办专员', ['屋顶现场巡检', '工业PDA热斑拍照', '组串故障工单', 'HSE班前检查', '企微协同', '催办落实'], ['一线屋顶电站红外热斑巡检与 PDA 证据回传', '逆变器清洗消缺工单跟进与例会纪要催办落实'], 18, 40),
};

export function buildSolarPvDemoPackBundle(actor: { id: string; name: string }): DemoPackBundleData {
  const projects: Project[] = [
    {
      id: 'PRJ-PACK-01', dataOrigin: 'runtime_real', code: 'PRJ-PV-NX-100MW', name: '宁夏 100MW 集中式光伏电站全容量并网与涉网验收专项',
      objective: '按电网调度窗口完成宁夏 100MW 集中式光伏电站 110kV 升压站倒送电、AGC/AVC 涉网试验与 SCADA 数据联调，确保全容量一次并网投运。',
      ownerId: 'usr-chen', departmentId: 'dept-rd', memberIds: ['usr-chen', 'usr-zhao', 'usr-sun', 'usr-lin', 'usr-zhou', 'usr-shen'],
      startDate: shiftDate(-14), endDate: shiftDate(18), status: '进行中', priority: 'P0', strategicGoalId: 'sg-3',
      riskSummary: '升压站倒送电与 SCADA 联调已验收闭环，待完成末批逆变器涉网性能测试报告电网备案。',
      deliverables: [
        { id: 'del-pv-1a', title: '110kV 升压站倒送电与 SCADA 遥测遥信联调验收报告', status: '已交付', ownerId: 'usr-zhao' },
        { id: 'del-pv-1b', title: '宁夏电网 AGC/AVC 涉网性能测试与全容量并网备案包', status: '编写中', ownerId: 'usr-sun' },
      ],
    },
    {
      id: 'PRJ-PACK-02', dataOrigin: 'runtime_real', code: 'PRJ-PV-EPC-02', name: 'N 型组件采购与 EPC 工程业财对账专项',
      objective: '打通 N 型 TOPCon 双面组件框架集采订单、到货 EL 抽检单与 6 家 EPC 承包商工程进度款在 SAP/用友 ERP 中的自动对账闭环，消除价差与重复付款风险。',
      ownerId: 'usr-lin', departmentId: 'dept-prod', memberIds: ['usr-lin', 'usr-he', 'usr-zhao', 'usr-wu', 'usr-song', 'usr-sun'],
      startDate: shiftDate(-10), endDate: shiftDate(14), status: '进行中', priority: 'P1', strategicGoalId: 'sg-2',
      riskSummary: '11 月 6 家 EPC 承包商结算差异单与 N 型组件价差核销单已提请财务及总裁终审验收。',
      deliverables: [
        { id: 'del-pv-2a', title: 'N 型组件采购到货与 EPC 进度款 SAP-用友双向对账流程', status: '编写中', ownerId: 'usr-he' },
        { id: 'del-pv-2b', title: '11 月 N 型组件采购价差与 6 家 EPC 结算差异合规核销报告', status: '编写中', ownerId: 'usr-wu' },
      ],
    },
    {
      id: 'PRJ-PACK-03', dataOrigin: 'runtime_real', code: 'PRJ-PV-EC-OM-03', name: '华东工商业分布式屋顶集群运维与 PR 能效保卫专项',
      objective: '覆盖苏浙沪皖 800MW+ 在运工商业厂房屋顶（彩钢瓦/TPO 单层屋面），通过 SCADA 组串低效预警、工业 PDA 红外热斑巡检与 HSE 零事故闭环，保障集群 PR ≥ 82.5% 及 PPA 回款率 ≥ 98%。',
      ownerId: 'usr-xu', departmentId: 'dept-ops', memberIds: ['usr-xu', 'usr-ma', 'usr-zhou', 'usr-tang', 'usr-shen', 'usr-he'],
      startDate: shiftDate(-12), endDate: shiftDate(12), status: '有风险', priority: 'P0', strategicGoalId: 'sg-1',
      riskSummary: '华东园区 3 号彩钢瓦屋顶 4 路逆变器组串 PR 下跌 9.4%，工业 PDA 屋顶弱网回传红外热斑照片超时阻塞，已触发高优风控预警。',
      deliverables: [
        { id: 'del-pv-3a', title: 'Q4 工商业分布式光伏开发转化率、PR 能效与人效度量基线', status: '已交付', ownerId: 'usr-shen' },
        { id: 'del-pv-3b', title: '华东 3 号屋顶逆变器组串消缺与 PDA 弱网红外照片续传方案', status: '编写中', ownerId: 'usr-ma' },
      ],
    },
  ];

  const signals: Signal[] = [
    {
      id: 'SIG-PACK-01', dataOrigin: 'runtime_real', sourceId: 'src-tm', sourceSystem: '腾讯会议', sourceExternalId: 'TM-PV-2026-01',
      title: '【会议纪要】宁夏 100MW 集中式光伏电站并网调度联席周会',
      rawContent: '会议结论：由并网负责人陈墨牵头、电力集成架构师赵凯主执行，在电网倒送电窗口前完成 110kV 升压站倒送电确认与 SCADA 480 点遥测遥信数据联调，确保零丢包并通过国网调度中心验收。',
      summary: '宁夏并网周会决议：完成 110kV 升压站倒送电与 SCADA 涉网数据联调验收。', receivedAt: `${shiftDate(-10)} 10:30`,
      relatedUserIds: ['usr-chen', 'usr-zhao', 'usr-sun'], status: '已转化为任务', aiRecognizedIntent: '集中式光伏并网倒送电与 SCADA 联调交付任务',
      aiConfidence: 0.98, aiReasoning: '纪要包含明确并网目标、责任人（陈墨/赵凯）、窗口起止日期、调度验收标准与关联项目 PRJ-PACK-01，完整满足七要素。',
      aiSuggestedAction: '创建新任务', suggestedTargetProjectId: 'PRJ-PACK-01', convertedWorkItemId: 'WI-PACK-01',
      processingHistory: [
        { id: 'ph-pv-01a', timestamp: `${shiftDate(-10)} 10:31`, actor: 'FieldSight 采集 Skill', action: '光伏例会七要素提取', detail: '七要素完整度 7/7，自动关联项目 PRJ-PV-NX-100MW。' },
        { id: 'ph-pv-01b', timestamp: `${shiftDate(-10)} 10:35`, actor: actor.name, action: '一键转建正式任务', detail: '已转化并派发任务 WI-PACK-01。' },
      ],
    },
    {
      id: 'SIG-PACK-02', dataOrigin: 'runtime_real', sourceId: 'src-tm', sourceSystem: '腾讯会议', sourceExternalId: 'TM-PV-2026-02',
      title: '【会议纪要】N 型 TOPCon 组件年度集采与 EPC 对账流程启动会',
      rawContent: '会议结论：由工程数字化总监林致远牵头、高级产品经理何思敏主执行，打通 SAP 组件框架采购单、现场 EL 隐裂抽检入库单与用友 EPC 工程进度款的自动核销规则，杜绝超付和手工台账错漏。',
      summary: '采购工程联席会决议：上线 N 型组件到货单与 EPC 进度款 SAP-用友自动对账闭环。', receivedAt: `${shiftDate(-5)} 14:15`,
      relatedUserIds: ['usr-lin', 'usr-he', 'usr-zhao'], status: '已转化为任务', aiRecognizedIntent: 'N 型组件供应链与 EPC 业财对账流程建设任务',
      aiConfidence: 0.96, aiReasoning: '明确关联 PRJ-PACK-02 专项，责任人、截止时间与自动化验收指标清晰，适合通过 Agent DAG 编排验证。',
      aiSuggestedAction: '创建新任务', suggestedTargetProjectId: 'PRJ-PACK-02', convertedWorkItemId: 'WI-PACK-02',
      processingHistory: [
        { id: 'ph-pv-02a', timestamp: `${shiftDate(-5)} 14:16`, actor: 'FieldSight 采集 Skill', action: '光伏例会七要素提取', detail: '识别跨 SAP/用友业财对账需求，推荐何思敏主执行。' },
        { id: 'ph-pv-02b', timestamp: `${shiftDate(-5)} 14:20`, actor: actor.name, action: '一键转建正式任务', detail: '已转化任务 WI-PACK-02 并启动 FlowPilot DAG 校验。' },
      ],
    },
    {
      id: 'SIG-PACK-03', dataOrigin: 'runtime_real', sourceId: 'src-wecom', sourceSystem: '企业微信', sourceExternalId: 'WECOM-PV-2026-03',
      title: '【会议纪要】11 月 N 型组件价差核销与 6 家 EPC 承包商月结审计会',
      rawContent: '会议结论：由项目融资财务经理吴静牵头、高级结算专员宋雪执行，逐笔核验 11 月 N 型 580W+ 组件硅料联动调价价差与 6 家 EPC 承包商里程碑结算单差异，输出符合无追索项目融资审计要求的合规验收报告并提请总裁终审。',
      summary: '财务结算例会决议：核验 11 月 N 型组件价差与 6 家 EPC 结算差异并提请终审。', receivedAt: `${shiftDate(-6)} 16:00`,
      relatedUserIds: ['usr-wu', 'usr-song', 'usr-shen'], status: '已转化为任务', aiRecognizedIntent: 'N 型组件采购价差与 EPC 工程结算终审验收任务',
      aiConfidence: 0.96, aiReasoning: '涉及大额 EPC 进度款支付与国际银行融资审计合规，需进入待验收审批流由高管签批。',
      aiSuggestedAction: '创建新任务', suggestedTargetProjectId: 'PRJ-PACK-02', convertedWorkItemId: 'WI-PACK-03',
      processingHistory: [
        { id: 'ph-pv-03a', timestamp: `${shiftDate(-6)} 16:02`, actor: 'FieldSight 采集 Skill', action: '企微会议纪要提取', detail: '七要素完整，已关联项目 PRJ-PV-EPC-02。' },
        { id: 'ph-pv-03b', timestamp: `${shiftDate(-6)} 16:10`, actor: actor.name, action: '一键转建正式任务', detail: '已转化任务 WI-PACK-03，现已提交验收审批单。' },
      ],
    },
    {
      id: 'SIG-PACK-04', dataOrigin: 'runtime_real', sourceId: 'src-tm', sourceSystem: '腾讯会议', sourceExternalId: 'TM-PV-2026-04',
      title: '【会议纪要】华东工商业屋顶集群运维复盘与 PR 异常应急处置会',
      rawContent: '会议结论：由华东运维总监许晴负责、现场督办马骁执行，紧急排查华东园区 3 号彩钢瓦屋顶 4 路逆变器组串 PR 下跌及工业 PDA 屋顶金属屏蔽弱网区红外热斑照片回传超时阻塞问题，在严守 HSE 高空作业许可前提下完成消缺并恢复 PR ≥ 82.5%。',
      summary: '华东运维复盘会决议：排查 3 号屋顶组串低效与工业 PDA 弱网红外照片回传阻塞。', receivedAt: `${shiftDate(-7)} 11:00`,
      relatedUserIds: ['usr-xu', 'usr-ma', 'usr-sun'], status: '已转化为任务', aiRecognizedIntent: '华东屋顶光伏高优 PR 跌落与现场 PDA 阻塞风控任务',
      aiConfidence: 0.97, aiReasoning: '直接影响世界 500 强业主园区发电量与 PPA 电费收益，已超期且状态阻塞，触发 P0 级风控升级。',
      aiSuggestedAction: '创建新任务', suggestedTargetProjectId: 'PRJ-PACK-03', convertedWorkItemId: 'WI-PACK-04',
      processingHistory: [
        { id: 'ph-pv-04a', timestamp: `${shiftDate(-7)} 11:02`, actor: 'FieldSight 采集 Skill', action: '光伏例会七要素提取', detail: '识别 PR 发电量损失与 HSE 现场风险，优先级标记 P0。' },
        { id: 'ph-pv-04b', timestamp: `${shiftDate(-7)} 11:08`, actor: actor.name, action: '一键转建正式任务', detail: '已转化任务 WI-PACK-04 并纳入自动风控巡检。' },
      ],
    },
    {
      id: 'SIG-PACK-05', dataOrigin: 'runtime_real', sourceId: 'src-manual', sourceSystem: '会议纪要', sourceExternalId: 'MEET-PV-2026-05',
      title: '【会议纪要】Q4 工商业光伏开发转化率、PR 能效与跨部门人效经营复盘会',
      rawContent: '会议结论：由电站资产运营总裁沈明哲牵头、工商业大客户开发总监周明协同，发布 Q4 工商业 PPA 装机转化率、800MW+ 在运屋顶 PR 能效达标率及开发-工程-运维跨部门人效透明度量口径，并归档首轮资产基线报告。',
      summary: '季度经营复盘会决议：发布 Q4 工商业光伏开发转化、PR 能效与跨部门人效度量基线。', receivedAt: `${shiftDate(-11)} 09:30`,
      relatedUserIds: ['usr-shen', 'usr-zhou', 'usr-lin'], status: '已转化为任务', aiRecognizedIntent: '新能源资产经营指标与组织人效基线治理任务',
      aiConfidence: 0.98, aiReasoning: '高管牵头跨部门战略度量落地任务，七要素完整，直接支撑企业战略看板与组织价值诊断。',
      aiSuggestedAction: '创建新任务', suggestedTargetProjectId: 'PRJ-PACK-03', convertedWorkItemId: 'WI-PACK-05',
      processingHistory: [
        { id: 'ph-pv-05a', timestamp: `${shiftDate(-11)} 09:35`, actor: 'FieldSight 采集 Skill', action: '经营会议七要素提取', detail: '七要素完整度 7/7，关联项目 PRJ-PV-EC-OM-03。' },
        { id: 'ph-pv-05b', timestamp: `${shiftDate(-11)} 09:40`, actor: actor.name, action: '一键转建正式任务', detail: '已转化并闭环归档任务 WI-PACK-05。' },
      ],
    },
    {
      id: 'SIG-PACK-06', dataOrigin: 'runtime_real', sourceId: 'src-wecom', sourceSystem: '企业微信', sourceExternalId: 'WECOM-PV-2026-06',
      title: '【待处理】苏州工业园区 18MW 汽车零部件厂房 TPO 屋面分布式光伏踏勘与 PPA 报价立项申请',
      rawContent: '华东区开发经理唐宁反馈：苏州工业园区某德资汽车零部件制造基地拟开放 16 万平米 TPO 单层防水屋面（预计装机 18MW，年消纳率 92%，同步需匹配 I-REC 国际绿证）。请工程与风控部门在 5 个工作日内完成屋面结构荷载复核、专利免穿孔防水夹具适配评估，并输出 20 年期 PPA 电价折扣测算方案，由周明审核后提交立项。',
      summary: '苏州 18MW 德资厂房 TPO 屋面光伏开发商机：待完成荷载复核、免穿孔防水方案及 20 年期 PPA 报价。', receivedAt: `${shiftDate(0)} 09:20`,
      relatedUserIds: ['usr-tang', 'usr-zhou', 'usr-lin', 'usr-wu'], status: '待人工确认', aiRecognizedIntent: '工商业分布式光伏新项目踏勘与 PPA 报价立项',
      aiConfidence: 0.95, aiReasoning: '已识别 18MW TPO 屋面装机规模、屋顶荷载与免穿孔防水技术要求及 5 个工作日时限，建议一键提取七要素并转化为正式立项任务。',
      aiSuggestedAction: '创建新任务', suggestedTargetProjectId: 'PRJ-PACK-03',
      processingHistory: [{ id: 'ph-pv-06a', timestamp: `${shiftDate(0)} 09:21`, actor: 'FieldSight 采集 Skill', action: '企微商机信号接入', detail: '检测到高价值 18MW 工商业屋顶 PPA 开发信号，等待业务确认转单。' }],
    },
  ];

  const workItems: WorkItem[] = [
    {
      id: 'WI-PACK-01', dataOrigin: 'runtime_real', title: '完成宁夏 100MW 光伏升压站倒送电与 SCADA 涉网数据联调',
      description: '来自《宁夏 100MW 集中式光伏电站并网调度联席周会》纪要：完成 110kV 升压站一次设备倒送电核验及 480 点 SCADA 遥测/遥信涉网通信联调。',
      sourceSystem: '腾讯会议', sourceExternalId: 'TM-PV-2026-01', sourceSignalId: 'SIG-PACK-01',
      objective: '确保宁夏 100MW 光伏电站 110kV 升压站一次倒送电成功，SCADA 涉网数据毫秒级稳定上送国网调度中心。',
      ownerId: 'usr-chen', assigneeType: 'human', assigneeId: 'usr-zhao', departmentId: 'dept-rd',
      startDate: shiftDate(-10), dueDate: shiftDate(-3), completedAt: shiftDate(-4), priority: 'P0',
      acceptanceCriteria: '110kV 升压站倒送电零故障；480 点 SCADA 遥测遥信核对准确率 100%；电网调度值班员与测试工程师双签验收。',
      projectId: 'PRJ-PACK-01', status: '已完成', complexity: '高', effortPoints: 8, businessValueCategory: '营收增长',
      requiredSkills: ['集中式并网', 'SCADA网关', '涉网性能测试'],
      subtasks: [
        { id: 'st-pack-1a', title: '核验 110kV 升压站继电保护定值与倒送电操作票', done: true, status: '已完成', assigneeType: 'human', assigneeId: 'usr-zhao', executionMode: 'serial' },
        { id: 'st-pack-1b', title: '执行 SCADA 480 点涉网通信报文一致性与丢包压测', done: true, status: '已完成', assigneeType: 'agent', assigneeId: 'agt-skill-schedule', executionMode: 'parallel' },
      ],
      comments: [{ id: 'cmt-pack-01', authorType: 'human', authorId: 'usr-zhao', content: '宁夏 100MW 升压站已完成一次倒送电，480 点 SCADA 遥测遥信全部核对通过，提前 1 天闭环。', createdAt: `${shiftDate(-4)} 17:40` }],
      attachments: [], evidenceIds: ['EVD-PACK-01'],
      acceptanceNote: '倒送电与 SCADA 涉网联调 100% 达标，无告警残留，同意按期验收闭环。', acceptedBy: 'usr-chen',
      acceptedAt: `${shiftDate(-4)} 18:10`, lastUpdatedAt: `${shiftDate(-4)} 18:10`,
    },
    {
      id: 'WI-PACK-02', dataOrigin: 'runtime_real', title: '打通 N 型 TOPCon 组件到货单与 EPC 进度款 SAP-用友自动对账闭环',
      description: '来自《N 型 TOPCon 组件年度集采与 EPC 对账流程启动会》纪要：打通 SAP 组件框架集采订单、组件 EL 抽检入库单与用友 EPC 进度款支付单的字段映射及事务回滚校验。',
      sourceSystem: '腾讯会议', sourceExternalId: 'TM-PV-2026-02', sourceSignalId: 'SIG-PACK-02',
      objective: '实现 N 型组件采购到货与 EPC 工程里程碑结算的跨系统自动勾稽与防超付卡点，核销效率提升 45%。',
      ownerId: 'usr-lin', assigneeType: 'human', assigneeId: 'usr-he', departmentId: 'dept-prod',
      startDate: shiftDate(-5), dueDate: shiftDate(5), priority: 'P1',
      acceptanceCriteria: 'SAP 组件批次号、实际瓦数与用友 EPC 合同里程碑 12 组字段映射 100% 通过；超付拦截卡点触发人工审批；财务与工程双签确认。',
      projectId: 'PRJ-PACK-02', status: '进行中', complexity: '高', effortPoints: 8, businessValueCategory: '成本优化',
      requiredSkills: ['EPC对账流程', 'SAP集成', '用友ERP'],
      subtasks: [
        { id: 'st-pack-2a', title: '定义 N 型组件批次瓦数与 EPC 节点进度款映射口径', done: true, status: '已完成', assigneeType: 'human', assigneeId: 'usr-he', executionMode: 'serial' },
        { id: 'st-pack-2b', title: '并行校验 6 家 EPC 承包商结算规则与超付审批卡点', done: false, status: '进行中', assigneeType: 'agent', assigneeId: 'agt-skill-schedule', executionMode: 'parallel' },
      ],
      comments: [{ id: 'cmt-pack-02', authorType: 'human', authorId: 'usr-he', content: '已完成 SAP 组件到货字段映射，正在通过 Agent DAG 并行核验 6 家 EPC 承包商的结算卡点规则。', createdAt: `${shiftDate(-1)} 16:20` }],
      attachments: [], evidenceIds: [], lastUpdatedAt: `${shiftDate(-1)} 16:20`,
    },
    {
      id: 'WI-PACK-03', dataOrigin: 'runtime_real', title: '核验 11 月 N 型组件采购价差与 6 家 EPC 承包商结算差异并提交终审',
      description: '来自《11 月 N 型组件价差核销与 6 家 EPC 承包商月结审计会》纪要：逐笔核对 11 月 N 型组件硅料联动调价价差及 6 家 EPC 承包商进度款差异，出具符合无追索项目融资审计要求的报告。',
      sourceSystem: '企业微信', sourceExternalId: 'WECOM-PV-2026-03', sourceSignalId: 'SIG-PACK-03',
      objective: '清零 11 月 N 型组件集采与 EPC 工程结算账单差异，确保无追索项目融资提款审计一次通过。',
      ownerId: 'usr-wu', assigneeType: 'human', assigneeId: 'usr-song', departmentId: 'dept-fin',
      startDate: shiftDate(-6), dueDate: shiftDate(3), priority: 'P1',
      acceptanceCriteria: '6 家 EPC 承包商及 42MW 组件到货价差全部平账（差异率 = 0%）；附带 SAP/用友双系统凭证编号并通过总裁验收审批。',
      projectId: 'PRJ-PACK-02', status: '待验收', complexity: '中', effortPoints: 5, businessValueCategory: '合规风控',
      requiredSkills: ['EPC进度款核销', 'N型组件价差审计', '用友财务'],
      subtasks: [
        { id: 'st-pack-3a', title: '完成 42MW N 型组件批次瓦数与硅料调价价差核对', done: true, status: '已完成', assigneeType: 'human', assigneeId: 'usr-song', executionMode: 'serial' },
        { id: 'st-pack-3b', title: '汇总 6 家 EPC 承包商结算差异凭证并提交终审验收', done: true, status: '已完成', assigneeType: 'human', assigneeId: 'usr-wu', executionMode: 'serial' },
      ],
      comments: [{ id: 'cmt-pack-03', authorType: 'human', authorId: 'usr-song', content: '6 家 EPC 承包商 11 月结算差异（合计 ¥186.4 万）已全部定位并完成调账平账，请沈总审批验收。', createdAt: `${shiftDate(0)} 09:45` }],
      attachments: [], evidenceIds: [], lastUpdatedAt: `${shiftDate(0)} 09:45`,
    },
    {
      id: 'WI-PACK-04', dataOrigin: 'runtime_real', title: '处置华东园区 3 号屋顶逆变器组串低效与工业 PDA 弱网热斑照片回传阻塞',
      description: '来自《华东工商业屋顶集群运维复盘与 PR 异常应急处置会》纪要：定位华东某世界 500 强汽车厂房 3 号彩钢瓦屋顶 4 路组串 PR 下跌 9.4% 根因，并解决屋顶金属屏蔽弱网区工业 PDA 红外热斑拍照上传超时阻塞。',
      sourceSystem: '腾讯会议', sourceExternalId: 'TM-PV-2026-04', sourceSignalId: 'SIG-PACK-04',
      objective: '恢复华东 3 号屋顶逆变器组串发电 PR 至 83.2% 以上，实现工业 PDA 屋顶红外热斑现场照片弱网断点续传 100% 成功。',
      ownerId: 'usr-xu', assigneeType: 'human', assigneeId: 'usr-ma', departmentId: 'dept-ops',
      startDate: shiftDate(-7), dueDate: shiftDate(-1), priority: 'P0',
      acceptanceCriteria: '严格完成 HSE 高空作业许可签批；4 路低效组串消缺后 PR ≥ 82.5%；工业 PDA 红外照片在 4G 弱网下 ≤ 3 秒完成压缩续传并入库。',
      projectId: 'PRJ-PACK-03', status: '阻塞', complexity: '高', effortPoints: 5, businessValueCategory: '客户留存',
      requiredSkills: ['分布式集群运维', '工业PDA热斑拍照', 'HSE高空作业监管'],
      subtasks: [
        { id: 'st-pack-4a', title: '完成 HSE 高空安全交底并排查 3 号屋顶 4 路组串热斑与接线盒', done: true, status: '已完成', assigneeType: 'human', assigneeId: 'usr-ma', executionMode: 'serial' },
        { id: 'st-pack-4b', title: '优化工业 PDA 红外原图前端压缩与弱网断点续传并完成现场复测', done: false, status: '阻塞', assigneeType: 'human', assigneeId: 'usr-ma', executionMode: 'serial' },
      ],
      comments: [{ id: 'cmt-pack-04', authorType: 'human', authorId: 'usr-ma', content: '现场已定位 2 块热斑组件与 1 路 MC4 接头虚接，但彩钢瓦屋顶弱网区 PDA 上传 6MB 红外照片频繁超时，需架构组协同启用压缩续传。', createdAt: `${shiftDate(-1)} 15:10` }],
      attachments: [], evidenceIds: [], lastUpdatedAt: `${shiftDate(-1)} 15:10`,
    },
    {
      id: 'WI-PACK-05', dataOrigin: 'runtime_real', title: '发布 Q4 工商业分布式光伏开发转化率、PR 能效与跨部门人效度量基线',
      description: '来自《Q4 工商业光伏开发转化率、PR 能效与跨部门人效经营复盘会》纪要：固化开发-工程-运维-财务四大链路透明指标公式，完成 800MW+ 在运屋顶及 300MW 新签目标首轮对齐基线。',
      sourceSystem: '会议纪要', sourceExternalId: 'MEET-PV-2026-05', sourceSignalId: 'SIG-PACK-05',
      objective: '建立工商业分布式光伏全生命周期透明度量体系，实现装机转化、发电 PR 与跨部门交付人效实时可视。',
      ownerId: 'usr-shen', assigneeType: 'human', assigneeId: 'usr-zhou', departmentId: 'dept-exec',
      startDate: shiftDate(-11), dueDate: shiftDate(-2), completedAt: shiftDate(-2), priority: 'P1',
      acceptanceCriteria: '6 大部门负责人确认光伏开发/EPC/运维人效公式；完成 Q4 战略目标对齐盘点并归档正式纪要证据。',
      projectId: 'PRJ-PACK-03', status: '已完成', complexity: '中', effortPoints: 8, businessValueCategory: '营收增长',
      requiredSkills: ['新能源投资战略', '世界500强PPA开发', '绿电资产经营'],
      subtasks: [
        { id: 'st-pack-5a', title: '汇总华东/华南屋顶 PR 能效与 PPA 装机转化基线数据', done: true, status: '已完成', assigneeType: 'human', assigneeId: 'usr-zhou', executionMode: 'serial' },
        { id: 'st-pack-5b', title: '正式发布光伏经营透明公式并归档首轮战略基线报告', done: true, status: '已完成', assigneeType: 'human', assigneeId: 'usr-shen', executionMode: 'serial' },
      ],
      comments: [{ id: 'cmt-pack-05', authorType: 'human', authorId: 'usr-shen', content: 'Q4 工商业分布式光伏开发转化、PR 能效与跨部门人效基线已正式发布，四大看板实时按此口径聚合。', createdAt: `${shiftDate(-2)} 16:30` }],
      attachments: [], evidenceIds: ['EVD-PACK-02'],
      acceptanceNote: '全部 6 个业务部门已签字确认光伏经营度量口径并完成基线归档。', acceptedBy: 'usr-shen',
      acceptedAt: `${shiftDate(-2)} 17:00`, lastUpdatedAt: `${shiftDate(-2)} 17:00`,
    },
  ];

  const executions: Execution[] = [
    {
      id: 'EXE-PACK-01', dataOrigin: 'runtime_real', workItemId: 'WI-PACK-01', agentId: 'agt-skill-schedule', status: '已完成',
      planSummary: '自动执行宁夏 100MW 光伏升压站 SCADA 480 点遥测遥信核验、涉网报文一致性巡检与并网证据归档。',
      proposedSubtasks: ['SCADA 480 点位映射核验', '升压站倒送电联调记录归档', '生成并网验收摘要'],
      startedAt: `${shiftDate(-5)} 10:00`, completedAt: `${shiftDate(-4)} 17:20`, progressPercent: 100, currentStepTitle: '全部 DAG 节点已执行完毕',
      steps: [
        { id: 'step-pack-1-1', executionId: 'EXE-PACK-01', stepOrder: 1, topoLevel: 0, title: '核验宁夏 100MW 升压站 480 点 SCADA 遥测/遥信映射表', executionMode: 'serial', status: '已完成', timestamp: `${shiftDate(-5)} 10:05`, durationMs: 1180, logDetail: '已通过内置白名单校验工具核验 480 个点位定义与国网调度规范一致，零缺失必填字段。', outputSnippet: 'scada_points_verified=480/480' },
        { id: 'step-pack-1-2', executionId: 'EXE-PACK-01', stepOrder: 2, topoLevel: 1, title: '汇总升压站倒送电操作票与涉网联调证据链', executionMode: 'serial', dependsOnStepIds: ['step-pack-1-1'], status: '已完成', timestamp: `${shiftDate(-4)} 17:15`, durationMs: 920, logDetail: '倒送电一次成功，AGC/AVC 遥调指令响应时延 ≤ 180ms，已归档证据 EVD-PACK-01。', outputSnippet: 'grid_sync_ok=true' },
      ],
      resultSummary: '宁夏 100MW 光伏升压站倒送电与 SCADA 480 点涉网联调全部达标，已自动生成并网验收证据 EVD-PACK-01。', retryCount: 0, humanInterventions: [],
    },
    {
      id: 'EXE-PACK-02', dataOrigin: 'runtime_real', workItemId: 'WI-PACK-02', agentId: 'agt-skill-schedule', status: '执行中',
      planSummary: '协同推进 N 型 TOPCon 组件到货单与 6 家 EPC 承包商进度款 SAP-用友双向自动对账验证（串行 + 并行 DAG）。',
      proposedSubtasks: ['核验组件批次瓦数映射', '并行校验 6 家 EPC 超付拦截卡点', '汇总财务终审清单'],
      startedAt: `${shiftDate(-2)} 09:30`, progressPercent: 50, currentStepTitle: '并行校验 6 家 EPC 承包商结算规则与超付审批卡点',
      steps: [
        { id: 'step-pack-2-1', executionId: 'EXE-PACK-02', stepOrder: 1, topoLevel: 0, title: '核验 SAP N 型 580W+ 组件批次瓦数与用友到货单字段映射', executionMode: 'serial', status: '已完成', timestamp: `${shiftDate(-1)} 14:10`, durationMs: 890, logDetail: '已完成 12 组组件批次与 EPC 合同里程碑映射及幂等事务防重放校验。', outputSnippet: 'pv_erp_mapping_verified=12/12' },
        { id: 'step-pack-2-2', executionId: 'EXE-PACK-02', stepOrder: 2, topoLevel: 1, title: '并行校验 6 家 EPC 承包商结算规则与超付审批卡点', executionMode: 'parallel', dependsOnStepIds: ['step-pack-2-1'], status: '执行中', timestamp: `${shiftDate(0)} 09:00`, durationMs: 0, logDetail: '正在交叉核验 6 家 EPC 承包商 11 月工程形象进度与组件到货核销一致性。' },
      ],
      retryCount: 0, humanInterventions: [],
    },
  ];

  const evidenceList: Evidence[] = [
    { id: 'EVD-PACK-01', dataOrigin: 'runtime_real', type: '验收记录', title: '宁夏 100MW 光伏升压站倒送电与 SCADA 480 点涉网联调验收报告', summary: '110kV 升压站一次倒送电成功，480 点遥测遥信核对准确率 100%，满足全容量并网调度技术规范。', sourceSystem: 'HAFlow Agent', sourceExternalId: 'EXE-PACK-01', createdAt: `${shiftDate(-4)} 18:10`, createdBy: '陈墨', relatedWorkItemId: 'WI-PACK-01', relatedProjectId: 'PRJ-PACK-01' },
    { id: 'EVD-PACK-02', dataOrigin: 'runtime_real', type: '会议纪要', title: 'Q4 工商业分布式光伏开发转化、PR 能效与跨部门人效基线确认纪要', summary: '总裁办与开发、工程、运维、财务、研发 6 部门共同确认 800MW+ 在运屋顶 PR 与 300MW 装机目标透明口径。', sourceSystem: '会议纪要', sourceExternalId: 'MEET-PV-2026-05', createdAt: `${shiftDate(-2)} 17:00`, createdBy: '沈明哲', relatedWorkItemId: 'WI-PACK-05', relatedProjectId: 'PRJ-PACK-03' },
  ];

  const approvals: Approval[] = [{
    id: 'APR-PACK-01', targetType: 'work_acceptance', targetId: 'WI-PACK-03',
    title: '待验收审批：11 月 N 型组件采购价差与 6 家 EPC 承包商结算差异终审报告',
    requesterType: 'human', requesterId: 'usr-wu', approverId: 'usr-shen', status: '待审批',
    createdAt: `${shiftDate(0)} 09:46`, comment: '项目融资与财务部已完成 42MW N 型组件价差与 6 家 EPC 承包商结算差异平账（差异率 0%），提请总裁终审签批。',
  }];

  const riskAlerts: RiskAlert[] = [{
    id: 'RSK-PACK-01', dataOrigin: 'runtime_real', workItemId: 'WI-PACK-04', riskType: '依赖任务阻塞', severity: '高',
    title: '华东 3 号屋顶组串 PR 下跌 9.4% 且 PDA 弱网热斑证据回传逾期阻塞',
    reason: 'WI-PACK-04 已超出截止日期 1 天且处于「阻塞」状态，影响华东核心工商业业主发电收益与集群 PR ≥ 82.5% 年度红线。',
    aiSuggestion: '建议电力集成架构师赵凯协同运维专员马骁开启工业 PDA 红外照片前端压缩与弱网续传，并同步向华东运维总监许晴升级督办消缺。',
    detectedAt: `${shiftDate(0)} 08:30`, status: '待处理', actionsTaken: [],
  }];

  const dependencies: TaskDependency[] = [{
    id: 'DEP-PACK-01', fromWorkItemId: 'WI-PACK-02', toWorkItemId: 'WI-PACK-03', type: 'blocks',
    note: 'N 型组件到货与 EPC 进度款 SAP-用友映射核验完成后，方可签发 11 月 6 家 EPC 承包商结算差异终审验收',
  }];

  const discoveries: WorkDiscovery[] = [
    {
      id: 'DISC-PACK-01', dataOrigin: 'runtime_real', category: '潜在专项项目', title: '华东 5 座老旧彩钢瓦屋面防水夹具渗漏风险聚簇',
      problemSummary: 'AI 跨系统扫描近 14 天华东运维企微群与工业 PDA 巡检工单，发现苏州、嘉兴、无锡 5 座投运超 3 年的彩钢瓦工商业厂房屋面在连续降雨后高频出现夹具胶条老化渗水预警，存在业主投诉与屋顶停机风险。',
      relatedSignalIds: ['SIG-PACK-04', 'SIG-PACK-06'], relatedWorkItemIds: ['WI-PACK-04'], sourceSystems: ['企业微信', '腾讯会议'],
      evidenceChain: [
        { kind: 'signal', id: 'SIG-PACK-04', sourceSystem: '腾讯会议', sourceExternalId: 'TM-PV-2026-04', title: '华东工商业屋顶集群运维复盘与 PR 异常应急处置会', excerpt: '3 号彩钢瓦屋顶现场巡检同步记录到 2 处屋面夹具胶条老化与接线盒进水隐患。', status: '已转化为任务', timestamp: `${shiftDate(-7)} 11:00` },
        { kind: 'work_item', id: 'WI-PACK-04', sourceSystem: 'HAFlow 任务中心', title: '处置华东园区 3 号屋顶逆变器组串低效与工业 PDA 弱网热斑照片回传阻塞', excerpt: '当前处于 P0 阻塞状态，直接关联华东集群 PR 能效保卫专项（PRJ-PACK-03）。', status: '阻塞', timestamp: `${shiftDate(-1)} 15:10` },
      ],
      factVerification: { verifiedSignalCount: 2, verifiedWorkItemCount: 1, verifiedDependencyCount: 0, distinctSourceCount: 2, strippedHallucinatedIds: [], analyzedAt: `${shiftDate(0)} 08:45` },
      evidenceSummary: '关联 2 条企微/例会信号与 1 条 P0 现场阻塞工单，涉及华东 5 座高价值工商业屋顶资产。',
      aiReasoning: '同类彩钢瓦防水夹具隐患在多座屋顶重复出现，零散工单修补成本高，建议立项专项集中更换免穿孔防水密封组件。',
      suggestedActionType: '创建项目', suggestedActionLabel: '一键立项「华东彩钢瓦屋面免穿孔防水加固专项」',
      suggestedProjectDraft: {
        name: '华东 5 座彩钢瓦厂房屋面免穿孔防水加固与 HSE 巡检专项', code: 'PRJ-PV-EC-WP-04',
        objective: '在梅雨季前完成华东 5 座老旧彩钢瓦屋顶防水夹具巡检加固，杜绝业主厂房渗漏与组串绝缘故障。',
        departmentId: 'dept-ops', ownerId: 'usr-xu', priority: 'P0', startDate: shiftDate(1), endDate: shiftDate(21),
        subtasks: [
          { title: '完成华东 5 座彩钢瓦屋面渗漏点 PDA 红外与防水勘测建档', objective: '输出 5 座屋面逐一渗漏点位清单与加固物料预算', departmentId: 'dept-ops', ownerId: 'usr-xu', assigneeType: 'human', assigneeId: 'usr-ma', startDate: shiftDate(1), dueDate: shiftDate(7), acceptanceCriteria: '5 座屋面全部完成 PDA 拍照建档并通过运维总监复核' },
          { title: '组织免穿孔防水夹具更换与 HSE 高空作业零事故闭环验收', objective: '完成全部隐患点防水加固并复测组串绝缘阻值达标', departmentId: 'dept-ops', ownerId: 'usr-xu', assigneeType: 'human', assigneeId: 'usr-sun', startDate: shiftDate(8), dueDate: shiftDate(21), acceptanceCriteria: 'HSE 高空作业 100% 留痕，淋水试验零渗漏且业主签字确认' },
        ],
      },
      impactScope: '华东区 5 座在运工商业屋顶电站（合计约 46MW，年电费收益约 ¥2,100 万）', priority: 'P0', confidence: 0.93, hasCounterEvidence: false, status: '待评估', createdAt: `${shiftDate(0)} 08:45`,
    },
    {
      id: 'DISC-PACK-02', dataOrigin: 'runtime_real', category: '依赖与阻塞风险', title: 'N 型组件 EL 隐裂抽检返工可能引发 2 家 EPC 结算里程碑顺延',
      problemSummary: 'AI 交叉分析 N 型组件采购与 EPC 对账专项（PRJ-PACK-02）信号与依赖链路，发现组件批次到货抽检与用友 EPC 进度款核销存在前置强依赖，若 EL 隐裂抽检返工超过 3 天将导致 2 家 EPC 承包商月结延期。',
      relatedSignalIds: ['SIG-PACK-02', 'SIG-PACK-03'], relatedWorkItemIds: ['WI-PACK-02', 'WI-PACK-03'], relatedDependencyIds: ['DEP-PACK-01'],
      sourceSystems: ['腾讯会议', '企业微信'],
      evidenceChain: [
        { kind: 'signal', id: 'SIG-PACK-02', sourceSystem: '腾讯会议', sourceExternalId: 'TM-PV-2026-02', title: 'N 型 TOPCon 组件年度集采与 EPC 对账流程启动会', excerpt: '要求 SAP 组件框架采购单与现场 EL 隐裂抽检入库单自动勾稽用友 EPC 进度款。', status: '已转化为任务', timestamp: `${shiftDate(-5)} 14:15` },
        { kind: 'dependency', id: 'DEP-PACK-01', sourceSystem: 'HAFlow 依赖图', title: 'WI-PACK-02 阻塞 WI-PACK-03', excerpt: 'SAP-用友自动对账映射完成后方可完成 11 月 6 家 EPC 承包商结算差异终审验收。', timestamp: `${shiftDate(-5)} 14:25` },
      ],
      factVerification: { verifiedSignalCount: 2, verifiedWorkItemCount: 2, verifiedDependencyCount: 1, distinctSourceCount: 2, strippedHallucinatedIds: [], analyzedAt: `${shiftDate(0)} 09:05` },
      evidenceSummary: '基于任务依赖 DEP-PACK-01 与 2 条业财例会信号识别出的前置结算顺延风险。',
      aiReasoning: '建议为 N 型组件到货 EL 隐裂抽检建立前置快速预警任务，提前锁定 2 家核心 EPC 结算窗口，避免融资提款延期。',
      suggestedActionType: '创建任务', suggestedActionLabel: '生成「N 型组件到货 EL 隐裂快速抽检与 EPC 结算保供」任务',
      suggestedWorkItemDraft: {
        title: '完成 N 型组件批次 EL 隐裂快速抽检并同步 EPC 结算保供清单',
        objective: '在 48 小时内完成待核销批次 N 型 TOPCon 组件 EL 隐裂复检，保障 2 家 EPC 承包商按期完成月结提款。',
        departmentId: 'dept-rd', ownerId: 'usr-lin', assigneeType: 'human', assigneeId: 'usr-sun',
        startDate: shiftDate(0), dueDate: shiftDate(3), priority: 'P1',
        acceptanceCriteria: '完成 100% 抽检批次 EL 报告上传并在 SAP/用友同步放行标记，无隐裂不良组件流入屋顶安装。',
        projectId: 'PRJ-PACK-02',
      },
      impactScope: 'N 型组件采购与 EPC 对账专项（PRJ-PACK-02），涉及 2 家核心 EPC 承包商月结', priority: 'P1', confidence: 0.89, hasCounterEvidence: false, status: '待评估', createdAt: `${shiftDate(0)} 09:05`,
    },
  ];

  return {
    organizationPatch: { name: '工商业分布式光伏资产运营中心（光伏演示沙箱）', industry: '新能源 · 工商业分布式光伏投资开发与运营' },
    strategicGoals: SOLAR_PV_STRATEGIC_GOALS, memberProfiles: SOLAR_PV_MEMBER_PROFILES,
    projects, signals, workItems, executions, evidenceList, approvals, riskAlerts, dependencies, discoveries,
  };
}
