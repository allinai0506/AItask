import express, { Router } from 'express';
import { GoalAgentFocusArea } from '../../src/types/domain';
import { EnterpriseSkillRegistry } from '../agents/enterpriseSkills';
import { GoalAgentEngine, VALID_FOCUS_AREAS } from '../agents/goalAgentEngine';
import { SecurityService } from '../security/auditAndRbac';
import { handleRouteError } from './integrationAndAnalyticsRoutes';

const resolveUserScope = (req: express.Request) => {
  const roles = req.auth!.roles && req.auth!.roles.length > 0 ? req.auth!.roles : [req.auth!.role];
  return {
    isEnterpriseScope: roles.some((r) => r.dataScope === 'enterprise' || (r.code === 'EXECUTIVE' && !r.dataScope)),
    userDepartmentId: req.auth!.user.departmentId,
  };
};

export function createGoalAgentRouter(params: {
  security: SecurityService;
  skills: EnterpriseSkillRegistry;
  goalAgent: GoalAgentEngine;
}): Router {
  const { security, skills, goalAgent } = params;
  const router = express.Router();

  const loadScopedMission = (req: express.Request, res: express.Response, forbiddenMsg: string) => {
    const scope = resolveUserScope(req);
    const existing = goalAgent.getMissionById(req.params.id);
    if (!existing) { res.status(404).json({ error: '未找到指定自主排查任务' }); return null; }
    if (existing.departmentId && !scope.isEnterpriseScope && existing.departmentId !== scope.userDepartmentId) {
      res.status(403).json({ error: forbiddenMsg });
      return null;
    }
    return existing;
  };

  router.get('/goal-agent/skills', security.requireAuth, (req, res) => {
    try {
      const scope = resolveUserScope(req);
      res.json({
        skills: skills.listSkills({ roleCode: req.auth!.role.code, departmentId: scope.userDepartmentId, isEnterpriseScope: scope.isEnterpriseScope, includeDisabled: false }),
        connectorBoundary: skills.getConnectorBoundaryStatus(),
      });
    } catch (err) { handleRouteError(err, res); }
  });

  router.get('/goal-agent/missions', security.requireAuth, (req, res) => {
    try { res.json({ missions: goalAgent.listMissions(resolveUserScope(req)) }); }
    catch (err) { handleRouteError(err, res); }
  });

  router.post('/goal-agent/missions/run', security.requireAuth, security.requirePermission('workitem:write'), async (req, res) => {
    try {
      const scope = resolveUserScope(req);
      const goalText = String(req.body?.goalText || '').trim();
      if (goalText.length < 6) { res.status(400).json({ error: '请输入清晰的企业业务目标（至少 6 个字）' }); return; }
      const rawFocus = String(req.body?.focusArea || '综合经营专项').trim() as GoalAgentFocusArea;
      const focusArea = VALID_FOCUS_AREAS.includes(rawFocus) ? rawFocus : '综合经营专项';
      const requestedDept = req.body?.departmentId ? String(req.body.departmentId).trim() : null;
      if (requestedDept && !scope.isEnterpriseScope && requestedDept !== scope.userDepartmentId) {
        res.status(403).json({ error: '数据权限不足：无权发起跨部门自主排查任务' });
        return;
      }
      const agentId = typeof req.body?.agentId === 'string' && req.body.agentId.trim() ? req.body.agentId.trim() : undefined;
      const obo = security.resolveAgentOboBoundaryForAgentId(req.auth!, agentId);

      const mission = await goalAgent.runMission({
        goalText, focusArea,
        scope: {
          ...scope,
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          roleCode: req.auth!.role.code,
          maxConfidentialityLevel: obo.effectiveMaxConfidentiality,
          readableDepartmentIds: obo.readableDepartmentIds,
          isExternalContractor: obo.isExternalContractor,
          agentId: obo.agentId,
          agentName: obo.agentName,
          authContext: req.auth!,
        },
        departmentId: requestedDept || (scope.isEnterpriseScope ? null : scope.userDepartmentId),
      });

      security.recordAudit({
        actorType: 'human', actorId: req.auth!.user.id, actorName: req.auth!.user.name,
        category: 'Agent执行', entityType: 'System', entityId: mission.id,
        action: '发起目标驱动自主智能体排查', result: '成功',
        detail: `目标「${mission.goalText.slice(0, 80)}」执行 ${mission.steps.length} 轮技能调用（OBO 有效密级：${obo.effectiveMaxConfidentiality} = 调用人 ${obo.callerClearance} ∩ ${obo.agentName} ${obo.agentMaxConfidentiality}），输出 ${mission.findings.length} 项证据发现与 ${mission.proposedActions.length} 项待批动作（模型：${mission.llmModel}）`,
      });
      res.status(201).json(mission);
    } catch (err) { handleRouteError(err, res); }
  });

  router.post('/goal-agent/missions/:id/actions/:actionId/decide', security.requireAuth, security.requirePermission('workitem:write'), async (req, res) => {
    try {
      const existing = loadScopedMission(req, res, '数据权限不足：无权审批跨部门自主任务的动作提案');
      if (!existing) return;

      const decision = req.body?.decision === 'reject' ? 'reject' : 'approve';
      const outcome = await goalAgent.decideProposedAction({
        missionId: existing.id, actionId: req.params.actionId, decision,
        ownerId: typeof req.body?.ownerId === 'string' ? req.body.ownerId : undefined,
        projectId: typeof req.body?.projectId === 'string' ? req.body.projectId : undefined,
        startDate: typeof req.body?.startDate === 'string' ? req.body.startDate : undefined,
        dueDate: typeof req.body?.dueDate === 'string' ? req.body.dueDate : undefined,
        note: typeof req.body?.note === 'string' ? req.body.note : undefined,
        actorId: req.auth!.user.id, actorName: req.auth!.user.name, userDepartmentId: req.auth!.user.departmentId,
      });

      security.recordAudit({
        actorType: 'human', actorId: req.auth!.user.id, actorName: req.auth!.user.name,
        category: '审批验收', entityType: outcome.createdWorkItem ? 'WorkItem' : 'System',
        entityId: outcome.createdWorkItem?.id || existing.id,
        action: decision === 'approve' ? '批准执行智能体动作提案' : '驳回智能体动作提案', result: '成功',
        detail: `${decision === 'approve' ? '批准' : '驳回'}「${outcome.action.title}」→ 结果：${outcome.action.status}（${outcome.action.executionNote || ''}）`,
      });
      res.json(outcome);
    } catch (err) { handleRouteError(err, res); }
  });

  router.delete('/goal-agent/missions/:id', security.requireAuth, security.requirePermission('project:write'), (req, res) => {
    try {
      const existing = loadScopedMission(req, res, '数据权限不足：无权删除跨部门自主排查任务');
      if (!existing) return;
      goalAgent.deleteMission(existing.id);
      security.recordAudit({
        actorType: 'human', actorId: req.auth!.user.id, actorName: req.auth!.user.name,
        category: '任务编辑', entityType: 'System', entityId: existing.id,
        action: '删除自主智能体任务记录', result: '成功',
        detail: `删除自主排查记录「${existing.goalText.slice(0, 60)}」`,
      });
      res.json({ ok: true, id: existing.id });
    } catch (err) { handleRouteError(err, res); }
  });

  return router;
}
