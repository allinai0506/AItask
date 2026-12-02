import express, { Router } from 'express';
import { EnterpriseSkillRegistry } from '../agents/enterpriseSkills';
import { PlatformAdminService } from '../platform/platformAdminService';
import { SecurityService } from '../security/auditAndRbac';
import { handleRouteError } from './integrationAndAnalyticsRoutes';

function resolveUserScope(req: express.Request): {
  isEnterpriseScope: boolean;
  userDepartmentId: string;
} {
  const role = req.auth!.role;
  const user = req.auth!.user;
  return {
    isEnterpriseScope: role.dataScope === 'enterprise' || role.code === 'EXECUTIVE',
    userDepartmentId: user.departmentId,
  };
}

export function createPlatformAdminRouter(params: {
  security: SecurityService;
  platformAdmin: PlatformAdminService;
  skills: EnterpriseSkillRegistry;
}): Router {
  const { security, platformAdmin, skills } = params;
  const router = express.Router();

  // Unified Platform Admin Readiness Overview (zero fake metrics; real SQLite + runtime status)
  router.get('/admin/platform/overview', security.requireAuth, (_req, res) => {
    try {
      const builtinCount = skills
        .listSkills({ includeDisabled: true, isEnterpriseScope: true })
        .filter((s) => s.source === 'builtin').length;
      res.json(platformAdmin.getPlatformOverview(builtinCount));
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // List all built-in + custom enterprise skills with governance state
  router.get('/admin/platform/skills', security.requireAuth, (req, res) => {
    try {
      const scope = resolveUserScope(req);
      const customSkills = platformAdmin.listCustomSkills({
        departmentId: scope.userDepartmentId,
        isEnterpriseScope: scope.isEnterpriseScope,
      });
      const catalog = skills.listSkills({
        includeDisabled: true,
        departmentId: scope.userDepartmentId,
        isEnterpriseScope: scope.isEnterpriseScope,
      });
      res.json({
        catalog,
        customSkills,
      });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // Create a new declarative Custom Enterprise Skill (org:manage required)
  router.post(
    '/admin/platform/skills',
    security.requireAuth,
    security.requirePermission('org:manage'),
    (req, res) => {
      try {
        const body = req.body || {};
        const created = platformAdmin.createCustomSkill({
          slug: typeof body.slug === 'string' ? body.slug : undefined,
          displayName: String(body.displayName || ''),
          category: body.category,
          description: String(body.description || ''),
          executionMode: body.executionMode || 'knowledge_evidence_check',
          riskLevel: body.riskLevel,
          requiresHumanApproval: body.requiresHumanApproval,
          enabled: body.enabled,
          inputFields: body.inputFields,
          boundBuckets: body.boundBuckets,
          boundRuleScenarios: body.boundRuleScenarios,
          boundProfileKinds: body.boundProfileKinds,
          boundTemplateId: body.boundTemplateId ?? null,
          includeLedgerContext: Boolean(body.includeLedgerContext),
          instructions: typeof body.instructions === 'string' ? body.instructions : '',
          outputRequirements: typeof body.outputRequirements === 'string' ? body.outputRequirements : '',
          allowedRoleCodes: Array.isArray(body.allowedRoleCodes) ? body.allowedRoleCodes : [],
          departmentId: body.departmentId ?? null,
          version: typeof body.version === 'string' ? body.version : 'v1.0',
          actorName: req.auth!.user.name,
        });

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '权限变更',
          entityType: 'System',
          entityId: created.id,
          action: '新建自定义企业业务技能',
          result: '成功',
          detail: `${req.auth!.user.name} 在技能工厂创建技能「${created.displayName}」(${created.skillName}，模式：${created.executionMode}，风险等级：${created.riskLevel})`,
        });

        res.status(201).json(created);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  // Update a declarative Custom Enterprise Skill (org:manage required)
  router.patch(
    '/admin/platform/skills/:id',
    security.requireAuth,
    security.requirePermission('org:manage'),
    (req, res) => {
      try {
        const body = req.body || {};
        const updated = platformAdmin.updateCustomSkill(req.params.id, {
          displayName: body.displayName,
          category: body.category,
          description: body.description,
          executionMode: body.executionMode,
          riskLevel: body.riskLevel,
          requiresHumanApproval: body.requiresHumanApproval,
          enabled: body.enabled,
          inputFields: body.inputFields,
          boundBuckets: body.boundBuckets,
          boundRuleScenarios: body.boundRuleScenarios,
          boundProfileKinds: body.boundProfileKinds,
          boundTemplateId: body.boundTemplateId,
          includeLedgerContext: body.includeLedgerContext,
          instructions: body.instructions,
          outputRequirements: body.outputRequirements,
          allowedRoleCodes: body.allowedRoleCodes,
          departmentId: body.departmentId,
          version: body.version,
          actorName: req.auth!.user.name,
        });

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '权限变更',
          entityType: 'System',
          entityId: updated.id,
          action: '更新自定义企业业务技能配置',
          result: '成功',
          detail: `${req.auth!.user.name} 更新技能「${updated.displayName}」(${updated.skillName}，启用状态：${updated.enabled ? '已启用' : '已停用'})`,
        });

        res.json(updated);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  // Delete a declarative Custom Enterprise Skill (org:manage required)
  router.delete(
    '/admin/platform/skills/:id',
    security.requireAuth,
    security.requirePermission('org:manage'),
    (req, res) => {
      try {
        const removed = platformAdmin.deleteCustomSkill(req.params.id);
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '权限变更',
          entityType: 'System',
          entityId: removed.id,
          action: '删除自定义企业业务技能',
          result: '成功',
          detail: `${req.auth!.user.name} 删除自定义技能「${removed.displayName}」(${removed.skillName})`,
        });
        res.json({ ok: true, id: removed.id });
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  // Sandbox Dry-Run Test for any custom or built-in skill (org:manage required)
  router.post(
    '/admin/platform/skills/test',
    security.requireAuth,
    security.requirePermission('org:manage'),
    async (req, res) => {
      try {
        const skillName = String(req.body?.skillName || '').trim();
        if (!skillName) {
          res.status(400).json({ error: '缺少必填参数 skillName' });
          return;
        }
        const testInput =
          req.body?.input && typeof req.body.input === 'object'
            ? (req.body.input as Record<string, unknown>)
            : {};
        const scope = resolveUserScope(req);
        const started = Date.now();
        const result = await skills.executeSkill(
          skillName,
          testInput,
          {
            ...scope,
            actorId: req.auth!.user.id,
            actorName: req.auth!.user.name,
            roleCode: req.auth!.role.code,
          },
          { bypassDisabledCheck: true }
        );
        const durationMs = Math.max(1, Date.now() - started);

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: 'Agent执行',
          entityType: 'System',
          entityId: skillName,
          action: '技能工厂沙箱试运行',
          result: result.status === 'succeeded' ? '成功' : '失败',
          detail: `${req.auth!.user.name} 试运行技能 ${skillName}（耗时 ${durationMs}ms，命中证据 ${result.evidenceCount} 条）：${result.summary.slice(0, 140)}`,
        });

        res.json({
          skillName,
          durationMs,
          ...result,
        });
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  // Get Agent Governance & Approval Policy
  router.get('/admin/platform/governance', security.requireAuth, (_req, res) => {
    try {
      res.json(platformAdmin.getGovernancePolicy());
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // Update Agent Governance & Approval Policy (org:manage required)
  router.patch(
    '/admin/platform/governance',
    security.requireAuth,
    security.requirePermission('org:manage'),
    (req, res) => {
      try {
        const body = req.body || {};
        const updated = platformAdmin.updateGovernancePolicy(
          {
            maxAutonomousRounds: body.maxAutonomousRounds,
            maxSkillsPerMission: body.maxSkillsPerMission,
            requireHumanApprovalForHighRisk: body.requireHumanApprovalForHighRisk,
            requireHumanApprovalForExternalWrite: body.requireHumanApprovalForExternalWrite,
            enforceStrictEvidenceGrounding: body.enforceStrictEvidenceGrounding,
            approvalAmountThresholdWan: body.approvalAmountThresholdWan,
            disabledSkillNames: body.disabledSkillNames,
            roleSkillAllowlist: body.roleSkillAllowlist,
            governanceNotes: body.governanceNotes,
          },
          req.auth!.user.name
        );

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '权限变更',
          entityType: 'System',
          entityId: updated.id,
          action: '更新智能体治理与审批策略',
          result: '成功',
          detail: `${req.auth!.user.name} 更新智能体治理策略：最大自主轮次 ${updated.maxAutonomousRounds} 轮、单次技能上限 ${updated.maxSkillsPerMission} 次、金额审批阈值 ${updated.approvalAmountThresholdWan} 万元、已停用技能 ${updated.disabledSkillNames.length} 个。`,
        });

        res.json(updated);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  return router;
}
