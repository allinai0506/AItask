import { AssigneeCandidate, AssigneeRecommendationResult, Department, Project, User, WorkItem } from '../../src/types/domain';
import { getUserWorkload } from '../../src/utils/metrics';

const SKILL_KEYWORDS: [string, RegExp][] = [
  ['财务对账', /对账|账单|结算|回款|开票|应收|财务|核销/i],
  ['用友ERP', /用友|yonbip|u8|erp/i],
  ['SAP集成', /sap|s\/4hana|odata/i],
  ['金蝶财务', /金蝶|k3|苍穹/i],
  ['后端开发', /后端|接口|api|数据库|服务|代码|微服务|网关/i],
  ['API网关', /网关|限流|并发|超时|504|路由/i],
  ['高并发接口', /高并发|压测|性能|吞吐|延迟|超时/i],
  ['自动化测试', /测试|回归|qa|用例|质量|缺陷|bug/i],
  ['等保安全测试', /等保|安全|漏洞|合规|审计|权限/i],
  ['产品规划', /产品|需求|prd|方案|架构|口径|规划/i],
  ['验收标准定义', /验收|交付标准|口径|规范/i],
  ['大客户销售', /销售|商机|大客户|续费|合同|商务|报价/i],
  ['客户成功', /客户成功|交付|sla|回访|满意度|培训/i],
  ['交付督办', /督办|催办|工单|会议纪要|跟进/i],
  ['低代码流程', /低代码|工作流|流程编排|连接器/i],
  ['企业战略', /战略|经营|预算|董事会/i],
];

export const MIN_QUALIFYING_SCORE = 48;

export function detectRequiredSkills(text: string, explicitSkills?: string[]): string[] {
  const detected = new Set<string>(explicitSkills || []);
  for (const [skill, re] of SKILL_KEYWORDS) {
    if (re.test(text)) detected.add(skill);
  }
  return Array.from(detected);
}

export function recommendAssignees(params: {
  title: string;
  objective: string;
  requiredSkills?: string[];
  departmentId?: string;
  projectId?: string | null;
  estimatedEffortPoints?: number;
  users: User[];
  departments: Department[];
  projects: Project[];
  workItems: WorkItem[];
}): AssigneeRecommendationResult {
  const combinedText = `${params.title} ${params.objective} ${(params.requiredSkills || []).join(' ')}`;
  const requiredSkills = detectRequiredSkills(combinedText, params.requiredSkills);
  const project = params.projectId ? params.projects.find((p) => p.id === params.projectId) : undefined;
  const deptMap = new Map(params.departments.map((d) => [d.id, d]));
  const effort = params.estimatedEffortPoints ?? 5;

  const activeUsers = params.users.filter((u) => u.active);
  if (activeUsers.length === 0) {
    return { suitable: false, recommendedUserId: null, noSuitableReason: '当前组织内没有可用成员，无法推荐责任人。', requiredSkillsDetected: requiredSkills, candidates: [] };
  }

  const tokens = combinedText.split(/[\s,，。、；;：:（）()\-_/]+/).filter((t) => t.length >= 2);
  const candidates: AssigneeCandidate[] = activeUsers.map((user) => {
    const userSkills = user.skills || [];
    const workload = getUserWorkload(user, params.workItems);

    let matchedSkills: string[];
    let skillScore: number;
    if (requiredSkills.length > 0) {
      matchedSkills = requiredSkills.filter((req) => userSkills.some((us) => us.toLowerCase().includes(req.toLowerCase()) || req.toLowerCase().includes(us.toLowerCase())));
      skillScore = Math.round((matchedSkills.length / requiredSkills.length) * 35);
    } else {
      matchedSkills = userSkills.filter((us) => combinedText.includes(us));
      skillScore = matchedSkills.length > 0 ? Math.min(35, matchedSkills.length * 14) : 12;
    }

    const respBlob = `${user.title} ${(user.responsibilities || []).join(' ')}`;
    const responsibilityScore = Math.min(20, tokens.filter((tk) => respBlob.includes(tk)).length * 5 + (matchedSkills.length > 0 ? 6 : 0));

    const hasDeliverySamples = workload.onTimeRate !== null;
    const histRate = hasDeliverySamples ? Math.min(100, Math.max(0, workload.onTimeRate as number)) : 70;
    const historicalScore = Math.min(15, Math.round((histRate / 100) * 12) + Math.min(3, Math.floor((user.historicalCompletedCount || 0) / 15)));

    const projectedLoadPercent = Math.round(((workload.activePoints + effort) / Math.max(user.weeklyCapacityPoints, 1)) * 100);
    const availableHours = Math.max(0, Math.round((user.availableHoursPerWeek ?? 36) * (1 - workload.loadPercent / 125)));
    const workloadScore = projectedLoadPercent > 120 ? 0 : projectedLoadPercent > 100 ? 4 : projectedLoadPercent > 85 ? 10 : projectedLoadPercent > 65 ? 15 : 20;

    const isProjectMember = Boolean(project && (project.memberIds.includes(user.id) || project.ownerId === user.id));
    const isSameDept = Boolean(params.departmentId && user.departmentId === params.departmentId);
    const affinityScore = (isProjectMember ? 6 : 0) + (isSameDept ? 4 : 0);

    const totalScore = skillScore + responsibilityScore + historicalScore + workloadScore + affinityScore;
    const deptName = deptMap.get(user.departmentId)?.name || user.departmentId;
    const reasons: string[] = [
      matchedSkills.length > 0 ? `命中核心技能：${matchedSkills.join('、')}` : requiredSkills.length > 0 ? `未命中所需技能（需：${requiredSkills.join('、')}）` : '',
      isProjectMember ? `归属关联项目 ${project?.code} 成员` : '',
      isSameDept ? `归属目标部门「${deptName}」` : '',
      `当前负载 ${workload.loadPercent}%（可用约 ${availableHours}h/周）`,
      hasDeliverySamples ? `实测按期交付率 ${histRate}%` : '暂无已完成交付样本（按中性基线评估）',
    ].filter(Boolean);

    return {
      userId: user.id, userName: user.name, title: user.title, departmentName: deptName, totalScore,
      breakdown: { skillScore, responsibilityScore, historicalScore, workloadScore, affinityScore },
      currentLoadPercent: workload.loadPercent, availableHours, matchedSkills, reasons,
    };
  });

  candidates.sort((a, b) => b.totalScore - a.totalScore);
  const top = candidates[0];
  const zeroSkillMatch = (params.requiredSkills?.length || 0) > 0 && top.matchedSkills.length === 0;
  const severelyOverloaded = top.currentLoadPercent >= 120;

  if (!top || top.totalScore < MIN_QUALIFYING_SCORE || zeroSkillMatch || severelyOverloaded) {
    const reasons = [
      zeroSkillMatch ? `组织内暂无成员具备所需专业技能「${(params.requiredSkills || []).join('、')}」` : '',
      severelyOverloaded ? `最佳候选人 ${top.userName} 当前负载已达 ${top.currentLoadPercent}%，严重超载` : '',
      top && top.totalScore < MIN_QUALIFYING_SCORE ? `最高综合匹配分仅 ${top.totalScore} 分（低于准入门槛 ${MIN_QUALIFYING_SCORE} 分）` : '',
    ].filter(Boolean);
    return {
      suitable: false, recommendedUserId: null,
      noSuitableReason: `无合适人员：${reasons.join('；')}。系统拒绝随机派单，请人工协调跨部门借调或补充外部资源。`,
      requiredSkillsDetected: requiredSkills, candidates: candidates.slice(0, 5),
    };
  }

  return { suitable: true, recommendedUserId: top.userId, requiredSkillsDetected: requiredSkills, candidates: candidates.slice(0, 5) };
}
