import {
  AssigneeCandidate,
  AssigneeRecommendationResult,
  Department,
  Project,
  User,
  WorkItem,
} from '../../src/types/domain';
import { getUserWorkload } from '../../src/utils/metrics';

const SKILL_KEYWORDS: { skill: string; patterns: RegExp[] }[] = [
  { skill: '财务对账', patterns: [/对账|账单|结算|回款|开票|应收|财务|核销/i] },
  { skill: '用友ERP', patterns: [/用友|yonbip|u8|erp/i] },
  { skill: 'SAP集成', patterns: [/sap|s\/4hana|odata/i] },
  { skill: '金蝶财务', patterns: [/金蝶|k3|苍穹/i] },
  { skill: '后端开发', patterns: [/后端|接口|api|数据库|服务|代码|微服务|网关/i] },
  { skill: 'API网关', patterns: [/网关|限流|并发|超时|504|路由/i] },
  { skill: '高并发接口', patterns: [/高并发|压测|性能|吞吐|延迟|超时/i] },
  { skill: '自动化测试', patterns: [/测试|回归|qa|用例|质量|缺陷|bug/i] },
  { skill: '等保安全测试', patterns: [/等保|安全|漏洞|合规|审计|权限/i] },
  { skill: '产品规划', patterns: [/产品|需求|prd|方案|架构|口径|规划/i] },
  { skill: '验收标准定义', patterns: [/验收|交付标准|口径|规范/i] },
  { skill: '大客户销售', patterns: [/销售|商机|大客户|续费|合同|商务|报价/i] },
  { skill: '客户成功', patterns: [/客户成功|交付|sla|回访|满意度|培训/i] },
  { skill: '交付督办', patterns: [/督办|催办|工单|会议纪要|跟进/i] },
  { skill: '低代码流程', patterns: [/低代码|工作流|流程编排|连接器/i] },
  { skill: '企业战略', patterns: [/战略|经营|预算|董事会/i] },
];

export const MIN_QUALIFYING_SCORE = 48;

export function detectRequiredSkills(text: string, explicitSkills?: string[]): string[] {
  const detected = new Set<string>(explicitSkills || []);
  for (const entry of SKILL_KEYWORDS) {
    if (entry.patterns.some((re) => re.test(text))) {
      detected.add(entry.skill);
    }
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
    return {
      suitable: false,
      recommendedUserId: null,
      noSuitableReason: '当前组织内没有可用成员，无法推荐责任人。',
      requiredSkillsDetected: requiredSkills,
      candidates: [],
    };
  }

  const candidates: AssigneeCandidate[] = activeUsers.map((user) => {
    const userSkills = user.skills || [];
    const userResps = user.responsibilities || [];
    const workload = getUserWorkload(user, params.workItems);

    // 1. Skill Match Score (0 - 35)
    let matchedSkills: string[] = [];
    let skillScore = 0;
    if (requiredSkills.length > 0) {
      matchedSkills = requiredSkills.filter((req) =>
        userSkills.some(
          (us) =>
            us.toLowerCase().includes(req.toLowerCase()) ||
            req.toLowerCase().includes(us.toLowerCase())
        )
      );
      skillScore = Math.round((matchedSkills.length / requiredSkills.length) * 35);
    } else {
      // Check free-text overlap if no standard skill tag matched
      const overlap = userSkills.filter((us) => combinedText.includes(us));
      matchedSkills = overlap;
      skillScore = overlap.length > 0 ? Math.min(35, overlap.length * 14) : 12;
    }

    // 2. Role & Responsibility Match Score (0 - 20)
    const respBlob = `${user.title} ${userResps.join(' ')}`;
    const tokens = combinedText
      .split(/[\s,，。、；;：:（）()\-_/]+/)
      .filter((t) => t.length >= 2);
    const respHits = tokens.filter((tk) => respBlob.includes(tk)).length;
    const responsibilityScore = Math.min(20, respHits * 5 + (matchedSkills.length > 0 ? 6 : 0));

    // 3. Historical Completion Performance (0 - 15)
    const hasDeliverySamples = workload.onTimeRate !== null;
    const histRate = hasDeliverySamples
      ? Math.min(100, Math.max(0, workload.onTimeRate as number))
      : 70; // 暂无已完成记录时取中性基线，不虚报 100%
    const expBonus = Math.min(3, Math.floor((user.historicalCompletedCount || 0) / 15));
    const historicalScore = Math.min(15, Math.round((histRate / 100) * 12) + expBonus);

    // 4. Current Workload & Available Hours (0 - 20)
    const projectedLoadPercent = Math.round(
      ((workload.activePoints + effort) / Math.max(user.weeklyCapacityPoints, 1)) * 100
    );
    const baseHours = user.availableHoursPerWeek ?? 36;
    const availableHours = Math.max(0, Math.round(baseHours * (1 - workload.loadPercent / 125)));
    let workloadScore = 20;
    if (projectedLoadPercent > 120) workloadScore = 0;
    else if (projectedLoadPercent > 100) workloadScore = 4;
    else if (projectedLoadPercent > 85) workloadScore = 10;
    else if (projectedLoadPercent > 65) workloadScore = 15;

    // 5. Department & Project Membership Affinity (0 - 10)
    let affinityScore = 0;
    const isProjectMember = Boolean(project && (project.memberIds.includes(user.id) || project.ownerId === user.id));
    const isSameDept = Boolean(params.departmentId && user.departmentId === params.departmentId);
    if (isProjectMember) affinityScore += 6;
    if (isSameDept) affinityScore += 4;

    const totalScore = skillScore + responsibilityScore + historicalScore + workloadScore + affinityScore;

    const reasons: string[] = [];
    if (matchedSkills.length > 0) reasons.push(`命中核心技能：${matchedSkills.join('、')}`);
    else if (requiredSkills.length > 0) reasons.push(`未命中所需技能（需：${requiredSkills.join('、')}）`);
    if (isProjectMember) reasons.push(`归属关联项目 ${project?.code} 成员`);
    if (isSameDept) reasons.push(`归属目标部门「${deptMap.get(user.departmentId)?.name || user.departmentId}」`);
    reasons.push(`当前负载 ${workload.loadPercent}%（可用约 ${availableHours}h/周）`);
    reasons.push(hasDeliverySamples ? `实测按期交付率 ${histRate}%` : '暂无已完成交付样本（按中性基线评估）');

    return {
      userId: user.id,
      userName: user.name,
      title: user.title,
      departmentName: deptMap.get(user.departmentId)?.name || user.departmentId,
      totalScore,
      breakdown: {
        skillScore,
        responsibilityScore,
        historicalScore,
        workloadScore,
        affinityScore,
      },
      currentLoadPercent: workload.loadPercent,
      availableHours,
      matchedSkills,
      reasons,
    };
  });

  candidates.sort((a, b) => b.totalScore - a.totalScore);
  const top = candidates[0];

  // Explicit "no suitable assignee" guard:
  // Fail if top score < threshold OR required explicit skills had 0 matches across everyone OR top candidate is severely overloaded
  const hasExplicitSkills = (params.requiredSkills?.length || 0) > 0;
  const zeroSkillMatch = hasExplicitSkills && top.matchedSkills.length === 0;
  const severelyOverloaded = top.currentLoadPercent >= 120;

  if (!top || top.totalScore < MIN_QUALIFYING_SCORE || zeroSkillMatch || severelyOverloaded) {
    const reasons: string[] = [];
    if (zeroSkillMatch) {
      reasons.push(`组织内暂无成员具备所需专业技能「${(params.requiredSkills || []).join('、')}」`);
    }
    if (severelyOverloaded) {
      reasons.push(`最佳候选人 ${top.userName} 当前负载已达 ${top.currentLoadPercent}%，严重超载`);
    }
    if (top && top.totalScore < MIN_QUALIFYING_SCORE) {
      reasons.push(`最高综合匹配分仅 ${top.totalScore} 分（低于准入门槛 ${MIN_QUALIFYING_SCORE} 分）`);
    }
    return {
      suitable: false,
      recommendedUserId: null,
      noSuitableReason: `无合适人员：${reasons.join('；')}。系统拒绝随机派单，请人工协调跨部门借调或补充外部资源。`,
      requiredSkillsDetected: requiredSkills,
      candidates: candidates.slice(0, 5),
    };
  }

  return {
    suitable: true,
    recommendedUserId: top.userId,
    requiredSkillsDetected: requiredSkills,
    candidates: candidates.slice(0, 5),
  };
}
