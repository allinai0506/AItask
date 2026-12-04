import { Agent, Department, Organization, Role, User } from '../types/domain';

export const SEED_ORGANIZATION: Organization = {
  id: 'org-xinghai',
  name: '星海智造科技有限公司',
  code: 'XINGHAI-TECH',
  industry: '工业数字化与企业供应链 SaaS',
  strategicGoals: [
    {
      id: 'sg-1',
      title: 'Q4 大客户续费率提升至 96% 以上',
      quarter: '2026 Q4',
      ownerDeptId: 'dept-ops',
      targetMetric: '重点客户交付满意度 ≥ 4.8 / 5.0，对账零误差',
    },
    {
      id: 'sg-2',
      title: 'ERP / 财务供应链核心链路自动化率突破 75%',
      quarter: '2026 Q4',
      ownerDeptId: 'dept-rd',
      targetMetric: '跨系统对账与审批耗时缩短 45%',
    },
    {
      id: 'sg-3',
      title: '华东与华南区新签大单冲刺 ¥2,400 万',
      quarter: '2026 Q4',
      ownerDeptId: 'dept-sales',
      targetMetric: '等保合规与定制交付响应周期 ≤ 5 个工作日',
    },
  ],
};

export const SEED_DEPARTMENTS: Department[] = [
  { id: 'dept-exec', organizationId: 'org-xinghai', name: '总经理办公室', code: 'EXEC', managerId: 'usr-shen', description: '统筹企业战略目标、重大跨部门资源协调与经营复盘', capacityHoursPerWeek: 80 },
  { id: 'dept-prod', organizationId: 'org-xinghai', name: '产品部', code: 'PROD', managerId: 'usr-lin', description: '负责企业级任务中枢、ERP 集成需求设计与验收标准制定', capacityHoursPerWeek: 120 },
  { id: 'dept-rd', organizationId: 'org-xinghai', name: '研发部', code: 'RD', managerId: 'usr-chen', description: '核心平台架构、连接器引擎、高并发接口与质量保障', capacityHoursPerWeek: 200 },
  { id: 'dept-sales', organizationId: 'org-xinghai', name: '销售部', code: 'SALES', managerId: 'usr-zhou', description: '华东/华南大客户商机推进、合同评审与客户高层关系维护', capacityHoursPerWeek: 120 },
  { id: 'dept-fin', organizationId: 'org-xinghai', name: '财务部', code: 'FIN', managerId: 'usr-wu', description: '回款核销、大客户月度对账、开票合规与预算管控', capacityHoursPerWeek: 100 },
  { id: 'dept-ops', organizationId: 'org-xinghai', name: '运营部', code: 'OPS', managerId: 'usr-xu', description: '大客户成功交付、工单 SLA 监管与跨部门协作督办', capacityHoursPerWeek: 120 },
];

export const SEED_ROLES: Role[] = [
  { id: 'role-exec', name: '企业高管', code: 'EXECUTIVE', permissions: ['查看全企业驾驶舱', '审批战略级立项', '配置组织与权限', '查看全部审计证据'], canApproveHighRiskAgent: true, canApproveDiscovery: true, description: '具备全局经营视图与最高级别决策授权权限' },
  { id: 'role-dept-lead', name: '部门负责人', code: 'DEPT_LEAD', permissions: ['管理本部门任务与项目', '审批 Agent 高风险计划', '批准 AI 工作发现', '查看部门经营分析'], canApproveHighRiskAgent: true, canApproveDiscovery: true, description: '负责部门任务编排、负载平衡、风险接管与交付验收' },
  { id: 'role-ic', name: '核心执行成员', code: 'MEMBER', permissions: ['处理收件箱信号', '创建与更新工作事项', '调用授权范围内 Agent', '提交验收证据'], canApproveHighRiskAgent: false, canApproveDiscovery: false, description: '日常业务执行与人机协同主力角色' },
  { id: 'role-ops-admin', name: '系统集成管理员', code: 'INTEGRATION_ADMIN', permissions: ['配置企业连接器', '维护字段映射规则', '管理 Agent 权限边界', '处理同步异常'], canApproveHighRiskAgent: true, canApproveDiscovery: false, description: '负责外部业务系统接入与 HAFlow Runtime 权限治理' },
];

export const SEED_USERS: User[] = [
  { id: 'usr-shen', name: '沈明哲', email: 'shen.mz@xinghai.cn', title: 'CEO / 总经理', departmentId: 'dept-exec', roleId: 'role-exec', initials: '沈', avatarColor: '#1E293B', weeklyCapacityPoints: 16, active: true },
  { id: 'usr-lin', name: '林致远', email: 'lin.zy@xinghai.cn', title: '产品总监', departmentId: 'dept-prod', roleId: 'role-dept-lead', initials: '林', avatarColor: '#2563EB', weeklyCapacityPoints: 20, active: true },
  { id: 'usr-he', name: '何思敏', email: 'he.sm@xinghai.cn', title: '高级产品经理', departmentId: 'dept-prod', roleId: 'role-ic', initials: '何', avatarColor: '#0284C7', weeklyCapacityPoints: 20, active: true },
  { id: 'usr-chen', name: '陈墨', email: 'chen.mo@xinghai.cn', title: '研发负责人', departmentId: 'dept-rd', roleId: 'role-dept-lead', initials: '陈', avatarColor: '#4F46E5', weeklyCapacityPoints: 20, active: true },
  { id: 'usr-zhao', name: '赵凯', email: 'zhao.kai@xinghai.cn', title: '后端架构师', departmentId: 'dept-rd', roleId: 'role-ops-admin', initials: '赵', avatarColor: '#4338CA', weeklyCapacityPoints: 18, active: true },
  { id: 'usr-sun', name: '孙悦', email: 'sun.yue@xinghai.cn', title: '测试与质量工程师', departmentId: 'dept-rd', roleId: 'role-ic', initials: '孙', avatarColor: '#6366F1', weeklyCapacityPoints: 18, active: true },
  { id: 'usr-zhou', name: '周明', email: 'zhou.ming@xinghai.cn', title: '大客户销售总监', departmentId: 'dept-sales', roleId: 'role-dept-lead', initials: '周', avatarColor: '#0D9488', weeklyCapacityPoints: 20, active: true },
  { id: 'usr-tang', name: '唐嘉豪', email: 'tang.jh@xinghai.cn', title: '华东区客户经理', departmentId: 'dept-sales', roleId: 'role-ic', initials: '唐', avatarColor: '#0F766E', weeklyCapacityPoints: 18, active: true },
  { id: 'usr-wu', name: '吴静', email: 'wu.jing@xinghai.cn', title: '财务经理', departmentId: 'dept-fin', roleId: 'role-dept-lead', initials: '吴', avatarColor: '#B45309', weeklyCapacityPoints: 18, active: true },
  { id: 'usr-song', name: '宋雪', email: 'song.xue@xinghai.cn', title: '高级结算专员', departmentId: 'dept-fin', roleId: 'role-ic', initials: '宋', avatarColor: '#D97706', weeklyCapacityPoints: 18, active: true },
  { id: 'usr-xu', name: '许晴', email: 'xu.qing@xinghai.cn', title: '运营与客户成功总监', departmentId: 'dept-ops', roleId: 'role-dept-lead', initials: '许', avatarColor: '#7C3AED', weeklyCapacityPoints: 20, active: true },
  { id: 'usr-ma', name: '马骁', email: 'ma.xiao@xinghai.cn', title: '交付督办专员', departmentId: 'dept-ops', roleId: 'role-ic', initials: '马', avatarColor: '#6D28D9', weeklyCapacityPoints: 18, active: true },
  { id: 'usr-lwr', name: '卢文融', email: 'lwr@iboran.com', title: '企业数字化负责人', departmentId: 'dept-exec', roleId: 'role-dept-lead', initials: '卢', avatarColor: '#0F766E', weeklyCapacityPoints: 20, active: true },
];

export const SEED_AGENTS: Agent[] = [
  { id: 'agt-ingest', name: 'Pulse · 信息采集 Agent', code: 'AGT-INGEST-01', role: '信息采集 Agent', departmentId: 'dept-rd', responsibility: '监听钉钉、企微、ERP、CRM、GitHub、邮件与会议纪要信号，保留原始业务 ID 与上下文并结构化入库。', capabilities: ['多源信号抓取', '原始业务 ID 保留', '重复指纹预判', '附件元数据抽取'], status: '运行中', currentWorkItemId: null, totalExecutions: 1420, successCount: 1409, lastExecutedAt: '2026-11-25 21:40', requiresApprovalForHighRisk: false, allowedActions: ['读取外部连接器事件', '写入 Inbox Signal 队列'] },
  { id: 'agt-analyze', name: 'Clarity · 任务分析 Agent', code: 'AGT-ANALYZE-02', role: '任务分析 Agent', departmentId: 'dept-prod', responsibility: '对原始信号进行意图识别、工作七要素抽取、历史任务查重及关联项目匹配。', capabilities: ['七要素结构化提取', '重复问题聚类', '跨系统因果关联', '反证检索提示'], status: '运行中', currentWorkItemId: null, totalExecutions: 618, successCount: 594, lastExecutedAt: '2026-11-25 21:18', requiresApprovalForHighRisk: false, allowedActions: ['生成 Signal 解析草案', '发起 Work Discovery 建议'] },
  { id: 'agt-decompose', name: 'Structa · 任务拆解 Agent', code: 'AGT-DECOMP-03', role: '任务拆解 Agent', departmentId: 'dept-prod', responsibility: '将复杂需求或跨部门工作事项拆解为可独立验收的子任务、前置依赖和交付检查清单。', capabilities: ['WBS 子任务拆解', '依赖链路识别', '交付标准补全建议', '工时复杂度评估'], status: '空闲', currentWorkItemId: null, totalExecutions: 214, successCount: 205, lastExecutedAt: '2026-11-25 18:05', requiresApprovalForHighRisk: false, allowedActions: ['生成子任务草案', '建议依赖关系'] },
  { id: 'agt-dispatch', name: 'Router · 调度 Agent', code: 'AGT-DISPATCH-04', role: '调度 Agent', departmentId: 'dept-ops', responsibility: '综合成员当前负载、技能归属与任务优先级，推荐最佳人机执行组合并触发高风险审批流。', capabilities: ['负载感知派单', '人机分工推荐', '高风险授权拦截', '跨部门协同编排'], status: '空闲', currentWorkItemId: null, totalExecutions: 386, successCount: 377, lastExecutedAt: '2026-11-25 19:50', requiresApprovalForHighRisk: true, allowedActions: ['推荐执行者', '发起人工授权审批'] },
  { id: 'agt-exec', name: 'Atlas · 执行 Agent', code: 'AGT-EXEC-05', role: '执行 Agent', departmentId: 'dept-rd', responsibility: '在明确授权范围内自动执行数据核对、接口测试、文档起草、字段映射生成与证据打包。', capabilities: ['跨系统数据核对', '接口规范与测试用例生成', '报表对比分析', '交付物自动封装'], status: '运行中', currentWorkItemId: 'WI-1002', totalExecutions: 312, successCount: 289, lastExecutedAt: '2026-11-25 21:32', requiresApprovalForHighRisk: true, allowedActions: ['只读查询业务数据', '生成分析报告与脚本', '提交待验收交付物'] },
  { id: 'agt-followup', name: 'Beacon · 跟进 Agent', code: 'AGT-FOLLOW-06', role: '跟进 Agent', departmentId: 'dept-ops', responsibility: '持续监测任务延期风险、依赖阻塞与长时无进展状态，自动生成风险预警与催办建议。', capabilities: ['延期趋势预警', '依赖阻塞传播分析', '静默任务探测', '自动催办草拟'], status: '异常', currentWorkItemId: 'WI-1007', totalExecutions: 504, successCount: 482, lastExecutedAt: '2026-11-25 20:15', requiresApprovalForHighRisk: true, allowedActions: ['生成 RiskAlert', '起草催办通知'] },
  { id: 'agt-qa', name: 'Veritas · 验收 Agent', code: 'AGT-VERIFY-07', role: '验收 Agent', departmentId: 'dept-rd', responsibility: '对照 WorkItem 的交付标准逐条核验执行产物与证据完整性，输出验收预检结论供人类终审。', capabilities: ['交付标准逐条比对', '证据链完整性校验', '差异项高亮标注', '验收报告汇总'], status: '等待审批', currentWorkItemId: 'WI-1006', totalExecutions: 198, successCount: 193, lastExecutedAt: '2026-11-25 21:05', requiresApprovalForHighRisk: false, allowedActions: ['输出验收预检报告', '标记缺失证据'] },
];
