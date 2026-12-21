import crypto from 'node:crypto';
import {
  Evidence,
  GoalAgentFinding,
  GoalAgentFocusArea,
  GoalAgentMission,
  GoalAgentMissionStatus,
  GoalAgentProposedAction,
  GoalAgentStep,
  Priority,
  WorkItem,
} from '../../src/types/domain';
import { ConnectorManager } from '../connectors/connectorAndWorkflowEngine';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { EnterpriseLLMClient } from '../llm/llmClient';
import { validateSevenElements } from '../skills/sevenElements';
import { PlatformAdminService } from '../platform/platformAdminService';
import { SecurityService } from '../security/auditAndRbac';
import { buildCapabilityContextFromScope } from './capabilityContracts';
import { EnterpriseSkillRegistry, EnterpriseSkillScope } from './enterpriseSkills';
import { extractAmountInWan } from './personalApprovalAgent';
import type { UnifiedCapabilityBus } from './unifiedCapabilityBus';
import type { EnterpriseOntologyService } from '../aibase/enterpriseOntologyService';

const safeJsonParse = <T>(raw: unknown, fallback: T): T => {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
};
const makeId = (prefix: string) => `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

export const VALID_FOCUS_AREAS: GoalAgentFocusArea[] = [
  '采购与合同体检', '跨系统异常排查', '招投标合规筹备', '综合经营专项',
];

interface AgentNextStepDecision {
  decision: 'call_skill' | 'finalize';
  planSummary?: string;
  thought: string;
  replanReason?: string;
  skillName?: string;
  skillInput?: Record<string, unknown>;
}

interface AgentFinalSynthesis {
  planSummary: string;
  executiveReport: string;
  findings: Array<{ category: string; severity: '高' | '中' | '低'; title: string; evidenceSummary: string; recommendation: string; sources: string[] }>;
  proposedActions: Array<{ actionType: 'create_workitem_todo' | 'send_external_reminder'; title: string; detail: string; payload: Record<string, unknown> }>;
}

type DeptScope = { isEnterpriseScope: boolean; userDepartmentId: string };

export class GoalAgentEngine {
  private capabilityBus?: UnifiedCapabilityBus;
  private enterpriseOntology?: EnterpriseOntologyService;

  constructor(
    private readonly db: HAFlowDatabase,
    private readonly llm: EnterpriseLLMClient,
    private readonly skills: EnterpriseSkillRegistry,
    private readonly connectorManager?: ConnectorManager,
    private readonly platformAdmin?: PlatformAdminService,
    private readonly security?: SecurityService
  ) {}

  public attachCapabilityBus(bus: UnifiedCapabilityBus) {
    this.capabilityBus = bus;
  }

  public attachOntologyService(ontology: EnterpriseOntologyService) {
    this.enterpriseOntology = ontology;
  }

  private canAccessDepartment(recordDeptId: string | null, scope: DeptScope): boolean {
    return scope.isEnterpriseScope || !recordDeptId || recordDeptId === scope.userDepartmentId;
  }

  public listMissions(scope: DeptScope): GoalAgentMission[] {
    const rows = this.db.db.prepare('SELECT * FROM agent_goal_missions ORDER BY created_at DESC, id DESC').all() as Record<string, unknown>[];
    return rows.map((r) => this.mapRow(r)).filter((m) => this.canAccessDepartment(m.departmentId, scope));
  }

  public getMissionById(id: string): GoalAgentMission | null {
    const row = this.db.db.prepare('SELECT * FROM agent_goal_missions WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapRow(row) : null;
  }

  public async runMission(params: {
    goalText: string;
    focusArea: GoalAgentFocusArea;
    scope: EnterpriseSkillScope;
    departmentId: string | null;
  }): Promise<GoalAgentMission> {
    const policy = this.platformAdmin?.getGovernancePolicy();
    const maxRounds = policy ? Math.min(5, Math.max(1, policy.maxAutonomousRounds)) : 3;
    const maxSkillsPerMission = policy ? Math.min(8, Math.max(1, policy.maxSkillsPerMission)) : 5;

    const busCtx = buildCapabilityContextFromScope(params.scope, 'goal_agent', {
      authContext: params.scope.authContext,
    });
    const unifiedCatalog = this.capabilityBus
      ? this.capabilityBus.listCapabilities(busCtx, {
          includeSources: ['builtin_skill', 'custom_skill', 'mcp_builtin', 'mcp_openapi'],
          accessMode: 'read',
          excludeNames: ['action.propose_rectification'],
        })
      : this.skills
          .listSkills({ roleCode: params.scope.roleCode, departmentId: params.scope.userDepartmentId, isEnterpriseScope: params.scope.isEnterpriseScope, includeDisabled: false })
          .filter((s) => s.name !== 'action.propose_rectification')
          .map((s) => ({
            name: s.name,
            displayName: s.displayName,
            description: s.description,
            source: (s.source === 'custom' ? 'custom_skill' : 'builtin_skill') as 'custom_skill' | 'builtin_skill',
            inputSchema: {
              type: 'object',
              properties: Object.fromEntries((s.inputFields || []).map((f) => [f.key, { description: `${f.label}${f.required ? ',必填' : ''}` }])),
              required: (s.inputFields || []).filter((f) => f.required).map((f) => f.key),
            } as Record<string, unknown>,
          }));

    const catalogPrompt = unifiedCatalog.length > 0
      ? unifiedCatalog.map((c) => {
          const schema = (c.inputSchema || {}) as Record<string, unknown>;
          const props = (schema.properties || {}) as Record<string, { description?: string }>;
          const requiredKeys = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
          const propKeys = Object.keys(props);
          const fieldsHint = propKeys.length
            ? ` | 参数字段：${propKeys.map((k) => `${k}(${props[k]?.description || k}${requiredKeys.has(k) ? ',必填' : ''})`).join('、')}`
            : '';
          const tag = c.source === 'custom_skill' ? '【企业自建技能】' : c.source === 'builtin_skill' ? '【系统技能】' : '【MCP 只读工具】';
          return `- skillName="${c.name}" ${tag}（${c.displayName}）：${c.description}${fieldsHint}`;
        }).join('\n')
      : '（当前角色无可用业务技能或 MCP 工具，请直接返回 decision="finalize" 并如实说明）';

    const governanceConstraintBlock = policy
      ? `【企业智能体治理策略红线】\n- 最大自主规划轮次：${maxRounds} 轮；单次任务最多调用技能：${maxSkillsPerMission} 次\n- 高风险动作强制人工审批：${policy.requireHumanApprovalForHighRisk ? '是' : '否'}；外部写入强制审批：${policy.requireHumanApprovalForExternalWrite ? '是' : '否'}\n- 金额审批触发阈值：涉及合同/付款/预算 >= ${policy.approvalAmountThresholdWan} 万元时必须列为待人工批准动作\n- 严格证据溯源：${policy.enforceStrictEvidenceGrounding ? '开启（每条结论必须注明真实证据来源，绝不编造）' : '标准'}\n- 治理补充章程：${policy.governanceNotes || '无'}`
      : '';
    const ontologyContextBlock = this.enterpriseOntology
      ? this.enterpriseOntology.buildPromptContext(params.scope.authContext)
      : '';

    const steps: GoalAgentStep[] = [];
    const observations: Array<{ round: number; skillName: string; summary: string; data: Record<string, unknown> }> = [];
    let planSummary = '';
    let llmModel = '';

    for (let round = 1; round <= maxRounds && steps.length < maxSkillsPerMission; round++) {
      const obsContext = observations.length === 0
        ? '尚未调用任何业务技能，请规划第一步最核心的信息采集与对账动作（如有匹配的企业自建专属技能请优先考虑）。'
        : observations.map((o) => `【第 ${o.round} 轮观察 · ${o.skillName}】\n摘要：${o.summary}\n结构化证据：${JSON.stringify(o.data).slice(0, 3200)}`).join('\n\n');

      const stepRes = await this.llm.generateJson<AgentNextStepDecision>({
        systemInstruction: `你是 HAFlow 企业级目标驱动自主智能体（Master Goal Agent）。
你的工作方式是「观察真实证据 -> 选择白名单企业技能（含系统内置与企业自建技能） -> 根据新发现动态追加排查（Replan） -> 证据充分后汇总结论与待人工批准动作」。
严格要求：
1. 只能从下方白名单 skillName 中选择技能；禁止调用任何未列出或已停用的技能。
2. 若企业已配置与当前业务高度相关的【企业自建技能】（custom.*），优先调用它并按其参数字段传参；若第 1 轮发现具体高风险合同、客户/供应商简称或特定异常，下一轮应主动调用 knowledge.search_and_resolve 或对应企业技能深挖，并在 replanReason 中说明动态追加排查的原因。
3. 当证据已充分或已无需继续查询时，返回 decision="finalize"。
4. 输出严格 JSON：{ "decision": "call_skill" | "finalize", "planSummary": "...", "thought": "...", "replanReason": "...", "skillName": "...", "skillInput": { ... } }。
${governanceConstraintBlock}${ontologyContextBlock ? `\n\n${ontologyContextBlock}` : ''}`,
        userPrompt: `企业目标（第 ${round}/${maxRounds} 轮规划）：\n${params.goalText}\n专项领域：${params.focusArea}\n\n【可调用的白名单企业业务技能】\n${catalogPrompt}\n\n【已获取的真实观察证据】\n${obsContext}`,
      });

      llmModel = stepRes.model;
      const decision = stepRes.data;
      if (decision?.planSummary && !planSummary) planSummary = String(decision.planSummary).trim().slice(0, 600);
      if (!decision || decision.decision === 'finalize' || !decision.skillName) break;

      const capabilityMeta = this.capabilityBus
        ? this.capabilityBus.getCapability(decision.skillName, busCtx, { includeDisabled: false })
        : this.skills.getSkillMeta(decision.skillName, { roleCode: params.scope.roleCode, includeDisabled: false });
      const skillInput = decision.skillInput && typeof decision.skillInput === 'object' ? decision.skillInput : {};
      const replanReason = decision.replanReason ? String(decision.replanReason).slice(0, 300) : undefined;

      if (!capabilityMeta) {
        const blockReason = `安全沙箱已拦截未授权或已停用能力：${decision.skillName}`;
        this.security?.recordAudit({
          actorType: 'agent',
          actorId: params.scope.actorId || 'goal-agent',
          actorName: params.scope.actorName || '目标自主智能体',
          category: 'Agent执行',
          entityType: 'System',
          entityId: String(decision.skillName),
          action: 'AI治理策略拦截技能调用',
          result: '拒绝',
          detail: `${blockReason}（触发角色：${params.scope.roleCode || '未知'}，专项：${params.focusArea}）`,
        });
        steps.push({
          round, thought: String(decision.thought || '尝试调用业务技能').slice(0, 500),
          skillName: String(decision.skillName), skillDisplayName: '未白名单/已停用能力（已拦截）',
          skillInput, status: 'failed', observationSummary: blockReason,
          evidenceCount: 0, evidenceRefs: [], replanReason, durationMs: 0, executedAt: nowTimestamp(),
        });
        break;
      }

      const started = Date.now();
      const execOut = this.capabilityBus
        ? await this.capabilityBus.invoke(capabilityMeta.name, skillInput, busCtx)
        : await this.skills.executeSkill(capabilityMeta.name, skillInput, params.scope);
      const stepStatus = execOut.status === 'succeeded' ? 'succeeded' : 'failed';
      steps.push({
        round, thought: String(decision.thought || `调用 ${capabilityMeta.displayName}`).slice(0, 500),
        skillName: capabilityMeta.name, skillDisplayName: capabilityMeta.displayName, skillInput,
        status: stepStatus, observationSummary: execOut.summary,
        evidenceCount: execOut.evidenceCount, evidenceRefs: execOut.evidenceRefs, replanReason,
        durationMs: Math.max(1, Date.now() - started), executedAt: nowTimestamp(),
      });
      observations.push({ round, skillName: capabilityMeta.name, summary: execOut.summary, data: execOut.data });
    }

    const obsDigest = observations.map((o) => `=== 第 ${o.round} 轮 (${o.skillName}) ===\n${o.summary}\n${JSON.stringify(o.data).slice(0, 3600)}`).join('\n\n');
    const synthRes = await this.llm.generateJson<AgentFinalSynthesis>({
      systemInstruction: `你是企业级首席运营与风控参谋 Agent。请基于下方真实调用企业业务技能获取的观察数据，生成一份给企业领导审阅的证据链研判报告与待批准执行动作清单。
铁律：
1. 所有结论必须严格来自已观察到的真实记录，严禁编造任何未出现在观察数据中的合同金额、日期、人名或外部 ERP 单号。
2. findings 中每条发现的 severity 仅允许取值：「高」「中」「低」。
3. proposedActions 中仅允许两种受控动作类型：
   - "create_workitem_todo"（建议创建整改/督办待办；payload 可含 title, objective, priority, acceptanceCriteria）
   - "send_external_reminder"（建议发送风险预警通知；payload 可含 title, summary）
4. 输出严格 JSON：{ "planSummary": "...", "executiveReport": "Markdown报告...", "findings": [...], "proposedActions": [...] }。
${governanceConstraintBlock}`,
      userPrompt: `企业业务目标：${params.goalText}\n专项领域：${params.focusArea}\n\n【已真实采集的跨系统与知识库证据】\n${obsDigest || '本轮未采集到特定异常记录，请基于现状给出核查结论与建议。'}`,
    });

    llmModel = synthRes.model || llmModel;
    const synth = synthRes.data;
    const finalPlanSummary = String(synth?.planSummary || planSummary || '已完成跨系统核对与知识库联合排查').slice(0, 600);

    const findings: GoalAgentFinding[] = (Array.isArray(synth?.findings) ? synth.findings : [])
      .filter((f) => f && typeof f.title === 'string' && f.title.trim())
      .slice(0, 12)
      .map((f, idx) => ({
        id: `MF-${idx + 1}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        category: String(f.category || '业务风险').trim().slice(0, 60),
        severity: f.severity === '高' || f.severity === '中' || f.severity === '低' ? f.severity : '中',
        title: f.title.trim().slice(0, 140),
        evidenceSummary: String(f.evidenceSummary || '').trim().slice(0, 1000),
        recommendation: String(f.recommendation || '').trim().slice(0, 1000),
        sources: Array.isArray(f.sources) ? f.sources.map((s) => String(s).trim()).filter(Boolean).slice(0, 6) : ['跨系统台账'],
      }));

    const proposedActions: GoalAgentProposedAction[] = (Array.isArray(synth?.proposedActions) ? synth.proposedActions : [])
      .filter((a) => a && typeof a.title === 'string' && a.title.trim())
      .slice(0, 6)
      .map((a, idx) => {
        const actionType = a.actionType === 'send_external_reminder' ? 'send_external_reminder' : 'create_workitem_todo';
        const payload = a.payload && typeof a.payload === 'object' ? a.payload : {};
        const extractedWan = extractAmountInWan(`${a.title} ${a.detail || ''} ${JSON.stringify(payload)}`);
        const exceedsAmount =
          policy &&
          extractedWan !== null &&
          (policy.approvalAmountThresholdWan === 0 || extractedWan >= policy.approvalAmountThresholdWan);
        const triggersExternalGuard = Boolean(policy?.requireHumanApprovalForExternalWrite && actionType === 'send_external_reminder');
        const triggersHighRiskGuard = Boolean(policy?.requireHumanApprovalForHighRisk);
        const riskLevel: 'standard' | 'high' = exceedsAmount || triggersExternalGuard || triggersHighRiskGuard ? 'high' : 'standard';
        const guardTags: string[] = [];
        if (exceedsAmount && policy) guardTags.push(`涉及 ${extractedWan} 万元 ≥ 治理阈值 ${policy.approvalAmountThresholdWan} 万元`);
        if (triggersExternalGuard) guardTags.push('外部系统写操作人审拦截');
        const detailBase = String(a.detail || '').trim();
        const detail = guardTags.length > 0 ? `${detailBase}${detailBase ? ' ' : ''}【AI治理命中：${guardTags.join('；')}】`.slice(0, 800) : detailBase.slice(0, 800);
        return {
          id: `ACT-${idx + 1}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
          actionType,
          title: a.title.trim().slice(0, 140),
          detail,
          riskLevel,
          status: '待批准',
          payload,
        };
      });

    const status: GoalAgentMissionStatus = proposedActions.length > 0 ? '待人工批准动作' : '已完成';
    const id = makeId('MSN');
    const ts = nowTimestamp();

    this.db.db
      .prepare(
        `INSERT INTO agent_goal_missions (
          id, goal_text, focus_area, status, plan_summary, steps_json, findings_json,
          executive_report, proposed_actions_json, connector_boundary_note, llm_model,
          department_id, data_origin, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'live_business', ?, ?, ?)`
      )
      .run(
        id, params.goalText.trim().slice(0, 1000), params.focusArea, status, finalPlanSummary,
        JSON.stringify(steps), JSON.stringify(findings),
        String(synth?.executiveReport || `# ${params.goalText}\n\n已完成核查，共识别 ${findings.length} 项重点事项。`),
        JSON.stringify(proposedActions), this.skills.getConnectorBoundaryStatus().boundaryNote,
        llmModel, params.departmentId, params.scope.actorName, ts, ts
      );

    return this.getMissionById(id)!;
  }

  public async decideProposedAction(params: {
    missionId: string;
    actionId: string;
    decision: 'approve' | 'reject';
    ownerId?: string;
    projectId?: string;
    startDate?: string;
    dueDate?: string;
    note?: string;
    actorId: string;
    actorName: string;
    userDepartmentId: string;
  }): Promise<{
    mission: GoalAgentMission;
    action: GoalAgentProposedAction;
    createdWorkItem?: WorkItem;
    sevenElementsComplete?: boolean;
    missingFields?: string[];
  }> {
    const mission = this.getMissionById(params.missionId);
    if (!mission) throw Object.assign(new Error('未找到指定自主任务记录'), { statusCode: 404 });
    const targetIdx = mission.proposedActions.findIndex((a) => a.id === params.actionId);
    if (targetIdx < 0) throw Object.assign(new Error('未找到指定待批准动作'), { statusCode: 404 });

    const target = mission.proposedActions[targetIdx];
    if (target.status !== '待批准') {
      throw Object.assign(new Error(`该动作已处理（当前状态：${target.status}），不可重复审批`), { statusCode: 409 });
    }

    const ts = nowTimestamp();
    let updatedAction: GoalAgentProposedAction;
    let createdWorkItem: WorkItem | undefined;
    let sevenElementsComplete: boolean | undefined;
    let missingFields: string[] | undefined;

    if (params.decision === 'reject') {
      updatedAction = { ...target, status: '已驳回', executionNote: (params.note || '').trim() || '人工驳回，未执行', decidedBy: params.actorName, decidedAt: ts };
    } else if (target.actionType === 'create_workitem_todo') {
      const payload = target.payload || {};
      const title = String(payload.title || target.title).trim().slice(0, 120);
      const objective = String(payload.objective || target.detail || title).trim();
      const rawPriority = String(payload.priority || 'P1').trim();
      const priority: Priority = ['P0', 'P1', 'P2', 'P3'].includes(rawPriority) ? (rawPriority as Priority) : 'P1';
      const acceptanceCriteria = String(payload.acceptanceCriteria || '完成问题整改并通过对应业务/法务负责人复核确认').trim();

      const ownerId = (params.ownerId || '').trim();
      const startDate = (params.startDate || '').trim();
      const dueDate = (params.dueDate || '').trim();
      const projectId = params.projectId?.trim() || null;

      const users = this.db.getUsers();
      const projects = this.db.getProjects();
      const check = validateSevenElements({ objective, ownerId, startDate, dueDate, priority, acceptanceCriteria, projectId }, { users, projects });
      sevenElementsComplete = check.valid;
      missingFields = check.missingFields;

      const validOwner = users.find((u) => u.id === ownerId && u.active);
      const validProject = projects.find((p) => p.id === projectId);
      const wiId = `WI-AGT-${Date.now().toString().slice(-6)}`;
      const evId = `EV-AGT-${Date.now().toString().slice(-6)}`;

      const workItem: WorkItem = {
        id: wiId, title,
        description: `由「目标自主智能体」专项排查生成，经 ${params.actorName} 人工批准后创建。\n\n原目标：${mission.goalText}\n动作说明：${target.detail}`,
        sourceSystem: '人工', sourceExternalId: mission.id, objective,
        ownerId: validOwner ? validOwner.id : '', assigneeType: 'human', assigneeId: validOwner ? validOwner.id : '',
        departmentId: mission.departmentId || params.userDepartmentId, startDate, dueDate, priority, acceptanceCriteria,
        projectId: validProject ? validProject.id : null, status: check.valid ? '待开始' : '待确认',
        complexity: priority === 'P0' ? '高' : '中', effortPoints: priority === 'P0' ? 5 : 3,
        businessValueCategory: '合规风控', subtasks: [], comments: [], attachments: [], evidenceIds: [evId], lastUpdatedAt: ts,
      };
      const evidence: Evidence = {
        id: evId, type: '执行产物', title: `自主智能体排查依据：${mission.focusArea}`, summary: mission.planSummary,
        sourceSystem: 'HAFlow Agent', sourceExternalId: mission.id, createdAt: ts, createdBy: params.actorName,
        relatedWorkItemId: wiId, relatedProjectId: workItem.projectId || undefined,
      };
      this.db.upsertWorkItem(workItem);
      this.db.upsertEvidence(evidence);
      createdWorkItem = workItem;

      updatedAction = {
        ...target, status: '已批准执行', linkedWorkItemId: wiId,
        executionNote: check.valid ? '已核验七要素并正式创建「待开始」任务' : `已严格按七要素门禁暂存为「待确认」任务（尚缺：${check.missingFields.join('、')}，未编造默认值）`,
        decidedBy: params.actorName, decidedAt: ts,
      };
    } else {
      const targetConnector = this.db.getSources().find((s) => Boolean(s.endpoint && /^https?:\/\//i.test(s.endpoint.trim())));
      if (!this.connectorManager || !targetConnector) {
        updatedAction = {
          ...target, status: '待配置外部连接器',
          executionNote: '当前尚未配置可用的真实外部消息连接器（钉钉/飞书/企微/Webhook），已标记为「待配置外部连接器」，绝不伪造发送成功。',
          decidedBy: params.actorName, decidedAt: ts,
        };
      } else {
        const res = await this.connectorManager.sendOutboundMessage({
          connectorId: targetConnector.id, entityId: mission.id,
          title: String(target.payload?.title || target.title), status: '风险预警',
          summary: String(target.payload?.summary || target.detail), actorId: params.actorId, actorName: params.actorName,
        });
        updatedAction = res.mode === 'external_env_required' || !res.delivered
          ? { ...target, status: '待配置外部连接器', executionNote: res.message || '外部连接器凭据未就绪，未实际送达（已如实标注）', decidedBy: params.actorName, decidedAt: ts }
          : { ...target, status: '已批准执行', executionNote: `已通过「${targetConnector.name}」真实送达外部系统（${res.protocolUsed}）`, decidedBy: params.actorName, decidedAt: ts };
      }
    }

    const nextActions = mission.proposedActions.map((a, idx) => (idx === targetIdx ? updatedAction : a));
    const nextMissionStatus: GoalAgentMissionStatus = nextActions.some((a) => a.status === '待批准') ? '待人工批准动作' : '已完成';
    this.db.db.prepare('UPDATE agent_goal_missions SET proposed_actions_json = ?, status = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(nextActions), nextMissionStatus, ts, mission.id);

    return { mission: this.getMissionById(mission.id)!, action: updatedAction, createdWorkItem, sevenElementsComplete, missingFields };
  }

  public deleteMission(id: string): boolean {
    return Number(this.db.db.prepare('DELETE FROM agent_goal_missions WHERE id = ?').run(id).changes) > 0;
  }

  private mapRow(r: Record<string, unknown>): GoalAgentMission {
    return {
      id: String(r.id), goalText: String(r.goal_text || ''),
      focusArea: (VALID_FOCUS_AREAS.includes(String(r.focus_area) as GoalAgentFocusArea) ? String(r.focus_area) : '综合经营专项') as GoalAgentFocusArea,
      status: String(r.status || '已完成') as GoalAgentMissionStatus, planSummary: String(r.plan_summary || ''),
      steps: safeJsonParse<GoalAgentStep[]>(r.steps_json, []), findings: safeJsonParse<GoalAgentFinding[]>(r.findings_json, []),
      executiveReport: String(r.executive_report || ''), proposedActions: safeJsonParse<GoalAgentProposedAction[]>(r.proposed_actions_json, []),
      connectorBoundaryNote: String(r.connector_boundary_note || ''), llmModel: String(r.llm_model || ''),
      departmentId: r.department_id ? String(r.department_id) : null,
      dataOrigin: String(r.data_origin || 'live_business') as 'live_business' | 'seed_demo',
      createdBy: String(r.created_by || 'system'), createdAt: String(r.created_at || ''), updatedAt: String(r.updated_at || ''),
    };
  }
}
