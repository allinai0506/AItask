import express, { Router } from 'express';
import { EnterpriseSkillRegistry } from '../agents/enterpriseSkills';
import { ConnectorActionService } from '../platform/connectorActionService';
import { DeliveryAcceptanceService } from '../platform/deliveryAcceptanceService';
import { PlatformAdminService } from '../platform/platformAdminService';
import { SkillEvolutionService } from '../platform/skillEvolutionService';
import { SecurityService } from '../security/auditAndRbac';
import { auditHuman, resolveUserScope, wrap } from './integrationAndAnalyticsRoutes';

export function createPlatformAdminRouter(params: {
  security: SecurityService;
  platformAdmin: PlatformAdminService;
  skills: EnterpriseSkillRegistry;
  connectorActions: ConnectorActionService;
  skillEvolution?: SkillEvolutionService;
  deliveryAcceptance?: DeliveryAcceptanceService;
}): Router {
  const { security, platformAdmin, skills, connectorActions, skillEvolution, deliveryAcceptance } = params;
  const router = express.Router();
  const auth = security.requireAuth;
  const orgAdmin = security.requirePermission('org:manage');

  router.get('/admin/platform/overview', auth, wrap((_req, res) => {
    const builtinCount = skills.listSkills({ includeDisabled: true, isEnterpriseScope: true }).filter((s) => s.source === 'builtin').length;
    res.json(platformAdmin.getPlatformOverview(builtinCount));
  }));

  router.get('/admin/platform/skills', auth, wrap((req, res) => {
    const scope = resolveUserScope(req);
    res.json({
      catalog: skills.listSkills({ includeDisabled: true, departmentId: scope.userDepartmentId, isEnterpriseScope: scope.isEnterpriseScope }),
      customSkills: platformAdmin.listCustomSkills({ departmentId: scope.userDepartmentId, isEnterpriseScope: scope.isEnterpriseScope }),
    });
  }));

  router.post('/admin/platform/skills', auth, orgAdmin, wrap((req, res) => {
    const b = req.body || {};
    const created = platformAdmin.createCustomSkill({
      slug: typeof b.slug === 'string' ? b.slug : undefined,
      displayName: String(b.displayName || ''), category: b.category, description: String(b.description || ''),
      executionMode: b.executionMode || 'knowledge_evidence_check', riskLevel: b.riskLevel,
      requiresHumanApproval: b.requiresHumanApproval, enabled: b.enabled, inputFields: b.inputFields,
      boundBuckets: b.boundBuckets, boundRuleScenarios: b.boundRuleScenarios, boundProfileKinds: b.boundProfileKinds,
      boundTemplateId: b.boundTemplateId ?? null,
      boundActionTemplateIds: Array.isArray(b.boundActionTemplateIds) ? b.boundActionTemplateIds : [],
      boundMcpToolIds: Array.isArray(b.boundMcpToolIds) ? b.boundMcpToolIds : [],
      includeLedgerContext: Boolean(b.includeLedgerContext),
      instructions: typeof b.instructions === 'string' ? b.instructions : '',
      outputRequirements: typeof b.outputRequirements === 'string' ? b.outputRequirements : '',
      allowedRoleCodes: Array.isArray(b.allowedRoleCodes) ? b.allowedRoleCodes : [],
      departmentId: b.departmentId ?? null, version: typeof b.version === 'string' ? b.version : 'v1.0',
      actorName: req.auth!.user.name,
    });
    if (skillEvolution) {
      skillEvolution.snapshotCustomSkill(created.id, {
        changeSummary: typeof b.changeSummary === 'string' && b.changeSummary.trim() ? b.changeSummary.trim() : `初始创建版本 ${created.version}`,
        actorName: req.auth!.user.name,
      });
    }
    auditHuman(security, req, '权限变更', 'System', created.id, '新建自定义企业业务技能',
      `${req.auth!.user.name} 在技能工厂创建技能「${created.displayName}」(${created.skillName}，模式：${created.executionMode}，风险等级：${created.riskLevel})`);
    res.status(201).json(created);
  }));

  router.patch('/admin/platform/skills/:id', auth, orgAdmin, wrap((req, res) => {
    const b = req.body || {};
    const updated = platformAdmin.updateCustomSkill(req.params.id, {
      displayName: b.displayName, category: b.category, description: b.description, executionMode: b.executionMode,
      riskLevel: b.riskLevel, requiresHumanApproval: b.requiresHumanApproval, enabled: b.enabled,
      inputFields: b.inputFields, boundBuckets: b.boundBuckets, boundRuleScenarios: b.boundRuleScenarios,
      boundProfileKinds: b.boundProfileKinds, boundTemplateId: b.boundTemplateId,
      boundActionTemplateIds: b.boundActionTemplateIds, boundMcpToolIds: b.boundMcpToolIds, includeLedgerContext: b.includeLedgerContext,
      instructions: b.instructions, outputRequirements: b.outputRequirements, allowedRoleCodes: b.allowedRoleCodes,
      departmentId: b.departmentId, version: b.version, actorName: req.auth!.user.name,
    });
    if (skillEvolution) {
      skillEvolution.snapshotCustomSkill(updated.id, {
        changeSummary: typeof b.changeSummary === 'string' && b.changeSummary.trim() ? b.changeSummary.trim() : `更新技能配置（版本 ${updated.version}）`,
        actorName: req.auth!.user.name,
      });
    }
    auditHuman(security, req, '权限变更', 'System', updated.id, '更新自定义企业业务技能配置',
      `${req.auth!.user.name} 更新技能「${updated.displayName}」(${updated.skillName}，启用状态：${updated.enabled ? '已启用' : '已停用'})`);
    res.json(updated);
  }));

  router.delete('/admin/platform/skills/:id', auth, orgAdmin, wrap((req, res) => {
    const removed = platformAdmin.deleteCustomSkill(req.params.id);
    auditHuman(security, req, '权限变更', 'System', removed.id, '删除自定义企业业务技能',
      `${req.auth!.user.name} 删除自定义技能「${removed.displayName}」(${removed.skillName})`);
    res.json({ ok: true, id: removed.id });
  }));

  router.post('/admin/platform/skills/test', auth, orgAdmin, wrap(async (req, res) => {
    const skillName = String(req.body?.skillName || '').trim();
    if (!skillName) { res.status(400).json({ error: '缺少必填参数 skillName' }); return; }
    const testInput = req.body?.input && typeof req.body.input === 'object' ? (req.body.input as Record<string, unknown>) : {};
    const started = Date.now();
    const effective = security.resolveEffectiveDataAccess(req.auth!);
    const result = await skills.executeSkill(
      skillName, testInput,
      {
        ...resolveUserScope(req),
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        roleCode: req.auth!.role.code,
        maxConfidentialityLevel: effective.maxConfidentialityLevel,
        readableDepartmentIds: Array.from(effective.readDeptIds),
        isExternalContractor: req.auth!.user.employmentType === 'external',
        authContext: req.auth!,
      },
      { bypassDisabledCheck: true, channel: 'skill_factory_test' }
    );
    const durationMs = Math.max(1, Date.now() - started);
    auditHuman(security, req, 'Agent执行', 'System', skillName, '技能工厂沙箱试运行',
      `${req.auth!.user.name} 试运行技能 ${skillName}（耗时 ${durationMs}ms，命中证据 ${result.evidenceCount} 条）：${result.summary.slice(0, 140)}`,
      result.status === 'succeeded' ? '成功' : '失败');
    res.json({ skillName, durationMs, ...result });
  }));

  router.get('/admin/platform/governance', auth, wrap((_req, res) => {
    res.json(platformAdmin.getGovernancePolicy());
  }));

  router.get('/admin/platform/governance/dashboard', auth, wrap((_req, res) => {
    const allSkills = skills.listSkills({ includeDisabled: true, isEnterpriseScope: true });
    res.json(platformAdmin.getGovernanceDashboard(allSkills));
  }));

  router.post('/admin/platform/governance/simulate', auth, wrap((req, res) => {
    const b = req.body || {};
    const allSkills = skills.listSkills({ includeDisabled: true, isEnterpriseScope: true });
    const rawAmount = b.amountWan;
    const parsedAmount =
      rawAmount === undefined || rawAmount === null || rawAmount === '' ? null : Number(rawAmount);
    if (parsedAmount !== null && (!Number.isFinite(parsedAmount) || parsedAmount < 0 || parsedAmount > 1000000)) {
      res.status(400).json({ error: '校验金额必须为 0 ~ 1,000,000 之间的有效数字（万元）' });
      return;
    }
    const validActionTypes = new Set(['read_only', 'create_workitem', 'external_write', 'high_risk_approval']);
    const actionType = validActionTypes.has(String(b.actionType || ''))
      ? (String(b.actionType) as 'read_only' | 'create_workitem' | 'external_write' | 'high_risk_approval')
      : 'read_only';
    const result = platformAdmin.simulateGovernanceDecision(
      {
        roleCode: typeof b.roleCode === 'string' && b.roleCode.trim() ? b.roleCode.trim() : req.auth!.role.code,
        skillName: typeof b.skillName === 'string' && b.skillName.trim() ? b.skillName.trim() : undefined,
        amountWan: parsedAmount,
        actionType,
      },
      allSkills,
      (skill, roleCode) => skills.evaluateSkillPolicy(skill, roleCode)
    );
    res.json(result);
  }));

  router.patch('/admin/platform/governance', auth, orgAdmin, wrap((req, res) => {
    const b = req.body || {};
    const prev = platformAdmin.getGovernancePolicy();
    const updated = platformAdmin.updateGovernancePolicy({
      maxAutonomousRounds: b.maxAutonomousRounds, maxSkillsPerMission: b.maxSkillsPerMission,
      requireHumanApprovalForHighRisk: b.requireHumanApprovalForHighRisk,
      requireHumanApprovalForExternalWrite: b.requireHumanApprovalForExternalWrite,
      enforceStrictEvidenceGrounding: b.enforceStrictEvidenceGrounding,
      approvalAmountThresholdWan: b.approvalAmountThresholdWan,
      disabledSkillNames: b.disabledSkillNames, roleSkillAllowlist: b.roleSkillAllowlist, governanceNotes: b.governanceNotes,
    }, req.auth!.user.name);
    const newlyDisabled = updated.disabledSkillNames.filter((s) => !prev.disabledSkillNames.includes(s));
    const reEnabled = prev.disabledSkillNames.filter((s) => !updated.disabledSkillNames.includes(s));
    const restrictedRoleCount = Object.values(updated.roleSkillAllowlist).filter((l) => Array.isArray(l) && l.length > 0).length;
    const changeSummaryParts = [
      `最大自主轮次 ${updated.maxAutonomousRounds} 轮`,
      `单次技能上限 ${updated.maxSkillsPerMission} 次`,
      `人审金额红线 ${updated.approvalAmountThresholdWan} 万元`,
      `已熔断技能 ${updated.disabledSkillNames.length} 个`,
      `角色白名单收口 ${restrictedRoleCount} 个`,
    ];
    if (newlyDisabled.length > 0) changeSummaryParts.push(`新增熔断：${newlyDisabled.join('、')}`);
    if (reEnabled.length > 0) changeSummaryParts.push(`恢复启用：${reEnabled.join('、')}`);
    auditHuman(security, req, '权限变更', 'System', updated.id, '更新智能体治理与审批策略',
      `${req.auth!.user.name} 更新智能体治理策略：${changeSummaryParts.join('；')}。`);
    res.json(updated);
  }));

  router.get('/admin/platform/action-templates', auth, wrap((req, res) => {
    const connectorId = typeof req.query.connectorId === 'string' && req.query.connectorId.trim() ? req.query.connectorId.trim() : undefined;
    res.json({ items: connectorActions.listActionTemplates({ connectorId }) });
  }));

  router.get('/admin/platform/action-templates/presets', auth, wrap((_req, res) => {
    res.json({ presets: connectorActions.listPresetCatalog() });
  }));

  router.post('/admin/platform/action-templates/presets', auth, orgAdmin, wrap((req, res) => {
    const slugs = Array.isArray(req.body?.slugs) ? req.body.slugs.map((s: unknown) => String(s || '').trim()).filter(Boolean) : undefined;
    const result = connectorActions.installPresetTemplates({ slugs, actorName: req.auth!.user.name });
    auditHuman(
      security,
      req,
      '系统集成',
      'System',
      'preset-action-templates',
      '导入预置连接器动作模板',
      `${req.auth!.user.name} 导入 ${result.created.length} 套预置连接器动作模板（跳过已存在 ${result.skippedSlugs.length} 套）：${result.created.map((c) => c.displayName).join('、') || '无新增'}`
    );
    res.status(201).json(result);
  }));

  router.post('/admin/platform/action-templates', auth, orgAdmin, wrap((req, res) => {
    const b = req.body || {};
    const created = connectorActions.createActionTemplate({
      connectorId: String(b.connectorId || ''), slug: typeof b.slug === 'string' ? b.slug : undefined,
      displayName: String(b.displayName || ''), description: String(b.description || ''),
      actionKind: b.actionKind, httpMethod: b.httpMethod, pathTemplate: String(b.pathTemplate || ''),
      authMode: b.authMode, authEnvVar: typeof b.authEnvVar === 'string' ? b.authEnvVar : '',
      authHeaderName: typeof b.authHeaderName === 'string' ? b.authHeaderName : '',
      queryParams: b.queryParams, bodyTemplate: typeof b.bodyTemplate === 'string' ? b.bodyTemplate : '',
      responseExtractPaths: b.responseExtractPaths, timeoutMs: b.timeoutMs,
      requiresHumanApproval: b.requiresHumanApproval, enabled: b.enabled, actorName: req.auth!.user.name,
    });
    auditHuman(security, req, '系统集成', 'System', created.id, '新建连接器查询/动作模板',
      `${req.auth!.user.name} 为连接器「${created.connectorName}」新建模板「${created.displayName}」(${created.slug}，类型：${created.actionKind === 'write_action' ? '受控写入·需审批' : '只读查询'}，方法：${created.httpMethod}，认证变量：${created.authEnvVar || '无'})`);
    res.status(201).json(created);
  }));

  router.patch('/admin/platform/action-templates/:id', auth, orgAdmin, wrap((req, res) => {
    const b = req.body || {};
    const updated = connectorActions.updateActionTemplate(req.params.id, {
      connectorId: b.connectorId, displayName: b.displayName, description: b.description,
      actionKind: b.actionKind, httpMethod: b.httpMethod, pathTemplate: b.pathTemplate,
      authMode: b.authMode, authEnvVar: b.authEnvVar, authHeaderName: b.authHeaderName,
      queryParams: b.queryParams, bodyTemplate: b.bodyTemplate, responseExtractPaths: b.responseExtractPaths,
      timeoutMs: b.timeoutMs, requiresHumanApproval: b.requiresHumanApproval, enabled: b.enabled,
      actorName: req.auth!.user.name,
    });
    auditHuman(security, req, '系统集成', 'System', updated.id, '更新连接器查询/动作模板',
      `${req.auth!.user.name} 更新连接器模板「${updated.displayName}」(${updated.slug}，启用状态：${updated.enabled ? '已启用' : '已停用'})`);
    res.json(updated);
  }));

  router.delete('/admin/platform/action-templates/:id', auth, orgAdmin, wrap((req, res) => {
    const removed = connectorActions.deleteActionTemplate(req.params.id);
    auditHuman(security, req, '系统集成', 'System', removed.id, '删除连接器查询/动作模板',
      `${req.auth!.user.name} 删除连接器模板「${removed.displayName}」(${removed.slug})`);
    res.json({ ok: true, id: removed.id });
  }));

  router.post('/admin/platform/action-templates/:id/test', auth, orgAdmin, wrap(async (req, res) => {
    const paramsObj = req.body?.params && typeof req.body.params === 'object' ? (req.body.params as Record<string, unknown>) : {};
    const result = await connectorActions.executeActionTemplate(req.params.id, paramsObj, { allowWriteExecution: Boolean(req.body?.confirmWriteExecution) });
    auditHuman(security, req, '系统集成', 'System', result.actionTemplateId, '连接器查询/动作模板联调测试',
      `${req.auth!.user.name} 联调模板「${result.displayName}」(${result.slug}，模式：${result.mode}，耗时 ${result.latencyMs}ms)：${result.message.slice(0, 140)}`,
      result.delivered ? '成功' : '拒绝');
    res.json(result);
  }));

  // ---- Phase 4: Skill Version Snapshots, Rollback, Evals, Historical Replay & Feedback Traces ----
  const requireSkillEvolution = (res: express.Response): SkillEvolutionService | null => {
    if (!skillEvolution) {
      res.status(503).json({ error: '技能评估与进化服务未初始化' });
      return null;
    }
    return skillEvolution;
  };

  router.get('/admin/platform/skills/:id/versions', auth, wrap((req, res) => {
    const evo = requireSkillEvolution(res);
    if (!evo) return;
    res.json({ items: evo.listSkillVersions(req.params.id) });
  }));

  router.post('/admin/platform/skills/:id/versions/snapshot', auth, orgAdmin, wrap((req, res) => {
    const evo = requireSkillEvolution(res);
    if (!evo) return;
    const b = req.body || {};
    const snapshot = evo.snapshotCustomSkill(req.params.id, {
      versionOverride: typeof b.version === 'string' ? b.version : undefined,
      changeSummary: typeof b.changeSummary === 'string' ? b.changeSummary : undefined,
      markActive: b.markActive !== undefined ? Boolean(b.markActive) : true,
      actorName: req.auth!.user.name,
    });
    auditHuman(security, req, '权限变更', 'System', snapshot.id, '手动创建技能版本快照',
      `${req.auth!.user.name} 为技能 ${snapshot.skillName} 创建快照 ${snapshot.version}（${snapshot.changeSummary}）`);
    res.status(201).json(snapshot);
  }));

  router.post('/admin/platform/skills/:id/versions/:versionId/rollback', auth, orgAdmin, wrap((req, res) => {
    const evo = requireSkillEvolution(res);
    if (!evo) return;
    const result = evo.rollbackSkillToVersion(req.auth!, req.params.id, req.params.versionId);
    res.json(result);
  }));

  router.get('/admin/platform/skill-evals/overview', auth, wrap((req, res) => {
    const evo = requireSkillEvolution(res);
    if (!evo) return;
    const skillName = typeof req.query.skillName === 'string' && req.query.skillName.trim() ? req.query.skillName.trim() : undefined;
    res.json(evo.getEvolutionOverview(req.auth!, skillName));
  }));

  router.get('/admin/platform/skill-evals/cases', auth, wrap((req, res) => {
    const evo = requireSkillEvolution(res);
    if (!evo) return;
    const skillName = typeof req.query.skillName === 'string' && req.query.skillName.trim() ? req.query.skillName.trim() : undefined;
    res.json({ items: evo.listEvalCases(skillName) });
  }));

  router.post('/admin/platform/skill-evals/cases', auth, orgAdmin, wrap((req, res) => {
    const evo = requireSkillEvolution(res);
    if (!evo) return;
    const b = req.body || {};
    const created = evo.createEvalCase(req.auth!, {
      skillName: String(b.skillName || ''),
      title: String(b.title || ''),
      description: typeof b.description === 'string' ? b.description : undefined,
      input: b.input && typeof b.input === 'object' ? (b.input as Record<string, unknown>) : {},
      expectedStatus: b.expectedStatus === 'failed' ? 'failed' : 'succeeded',
      expectedKeywords: Array.isArray(b.expectedKeywords) ? b.expectedKeywords : [],
      forbiddenKeywords: Array.isArray(b.forbiddenKeywords) ? b.forbiddenKeywords : [],
      minEvidenceCount: b.minEvidenceCount !== undefined ? Number(b.minEvidenceCount) : 0,
      sourceOrigin: b.sourceOrigin,
      sourceTraceId: typeof b.sourceTraceId === 'string' ? b.sourceTraceId : null,
      enabled: b.enabled !== undefined ? Boolean(b.enabled) : true,
    });
    res.status(201).json(created);
  }));

  router.patch('/admin/platform/skill-evals/cases/:id', auth, orgAdmin, wrap((req, res) => {
    const evo = requireSkillEvolution(res);
    if (!evo) return;
    const b = req.body || {};
    const updated = evo.updateEvalCase(req.auth!, req.params.id, {
      title: b.title,
      description: b.description,
      input: b.input && typeof b.input === 'object' ? (b.input as Record<string, unknown>) : undefined,
      expectedStatus: b.expectedStatus,
      expectedKeywords: b.expectedKeywords,
      forbiddenKeywords: b.forbiddenKeywords,
      minEvidenceCount: b.minEvidenceCount,
      enabled: b.enabled,
    });
    res.json(updated);
  }));

  router.delete('/admin/platform/skill-evals/cases/:id', auth, orgAdmin, wrap((req, res) => {
    const evo = requireSkillEvolution(res);
    if (!evo) return;
    res.json(evo.deleteEvalCase(req.auth!, req.params.id));
  }));

  router.post('/admin/platform/skill-evals/run', auth, orgAdmin, wrap(async (req, res) => {
    const evo = requireSkillEvolution(res);
    if (!evo) return;
    const b = req.body || {};
    const run = await evo.runEvalSuite(req.auth!, {
      skillName: String(b.skillName || ''),
      caseIds: Array.isArray(b.caseIds) ? b.caseIds.map(String) : undefined,
      baselineRunId: typeof b.baselineRunId === 'string' && b.baselineRunId.trim() ? b.baselineRunId.trim() : undefined,
      minPassRate: b.minPassRate !== undefined ? Number(b.minPassRate) : undefined,
    });
    res.json(run);
  }));

  router.get('/admin/platform/skill-evals/runs', auth, wrap((req, res) => {
    const evo = requireSkillEvolution(res);
    if (!evo) return;
    const skillName = typeof req.query.skillName === 'string' && req.query.skillName.trim() ? req.query.skillName.trim() : undefined;
    const limit = req.query.limit !== undefined ? Number(req.query.limit) : 30;
    res.json({ items: evo.listEvalRuns(skillName, limit) });
  }));

  router.post('/admin/platform/skill-evals/replay', auth, orgAdmin, wrap(async (req, res) => {
    const evo = requireSkillEvolution(res);
    if (!evo) return;
    const b = req.body || {};
    const run = await evo.replayHistoricalTraces(req.auth!, {
      skillName: String(b.skillName || ''),
      traceIds: Array.isArray(b.traceIds) ? b.traceIds.map(String) : undefined,
      limit: b.limit !== undefined ? Number(b.limit) : undefined,
      minPassRate: b.minPassRate !== undefined ? Number(b.minPassRate) : undefined,
    });
    res.json(run);
  }));

  router.get('/admin/platform/skill-traces', auth, wrap((req, res) => {
    const evo = requireSkillEvolution(res);
    if (!evo) return;
    const skillName = typeof req.query.skillName === 'string' && req.query.skillName.trim() ? req.query.skillName.trim() : undefined;
    const status = req.query.status === 'succeeded' || req.query.status === 'failed' ? req.query.status : undefined;
    const feedbackLabel =
      req.query.feedbackLabel === 'helpful' || req.query.feedbackLabel === 'unhelpful' || req.query.feedbackLabel === 'corrected'
        ? req.query.feedbackLabel
        : undefined;
    const limit = req.query.limit !== undefined ? Number(req.query.limit) : 50;
    res.json({ items: evo.listTraces(req.auth!, { skillName, status, feedbackLabel, limit }) });
  }));

  router.post('/admin/platform/skill-traces/:id/feedback', auth, wrap((req, res) => {
    const evo = requireSkillEvolution(res);
    if (!evo) return;
    const b = req.body || {};
    const updated = evo.recordTraceFeedback(req.auth!, req.params.id, {
      label: b.label,
      note: typeof b.note === 'string' ? b.note : undefined,
    });
    res.json(updated);
  }));

  router.post('/admin/platform/skill-traces/:id/promote-eval', auth, orgAdmin, wrap((req, res) => {
    const evo = requireSkillEvolution(res);
    if (!evo) return;
    const b = req.body || {};
    const created = evo.promoteTraceToEvalCase(req.auth!, req.params.id, {
      title: typeof b.title === 'string' ? b.title : undefined,
      description: typeof b.description === 'string' ? b.description : undefined,
      expectedStatus: b.expectedStatus === 'failed' || b.expectedStatus === 'succeeded' ? b.expectedStatus : undefined,
      expectedKeywords: Array.isArray(b.expectedKeywords) ? b.expectedKeywords : undefined,
      forbiddenKeywords: Array.isArray(b.forbiddenKeywords) ? b.forbiddenKeywords : undefined,
      minEvidenceCount: b.minEvidenceCount !== undefined ? Number(b.minEvidenceCount) : undefined,
    });
    res.status(201).json(created);
  }));

  // ---- Phase 5: Standardized Customer Delivery & Acceptance Readiness ----
  const requireDelivery = (res: express.Response): DeliveryAcceptanceService | null => {
    if (!deliveryAcceptance) {
      res.status(503).json({ error: '客户交付与验收就绪服务未初始化' });
      return null;
    }
    return deliveryAcceptance;
  };

  router.get('/admin/platform/delivery/catalog', auth, wrap((_req, res) => {
    const svc = requireDelivery(res);
    if (!svc) return;
    res.json({
      activeProfile: svc.getActiveProfileSummary(),
      profiles: svc.getDeliveryCatalog(),
    });
  }));

  router.get('/admin/platform/delivery/readiness', auth, wrap((_req, res) => {
    const svc = requireDelivery(res);
    if (!svc) return;
    res.json(svc.evaluateReadiness());
  }));

  router.get('/admin/platform/delivery/checklist', auth, wrap((_req, res) => {
    const svc = requireDelivery(res);
    if (!svc) return;
    res.json({ items: svc.getChecklist() });
  }));

  router.patch('/admin/platform/delivery/checklist/:checkKey', auth, orgAdmin, wrap((req, res) => {
    const svc = requireDelivery(res);
    if (!svc) return;
    const b = req.body || {};
    const updated = svc.updateChecklistSignOff(req.auth!, req.params.checkKey, {
      status: b.status,
      evidenceSummary: typeof b.evidenceSummary === 'string' ? b.evidenceSummary : undefined,
      ownerName: typeof b.ownerName === 'string' ? b.ownerName : undefined,
      note: typeof b.note === 'string' ? b.note : undefined,
    });
    res.json(updated);
  }));

  router.get('/admin/platform/delivery/report', auth, wrap((_req, res) => {
    const svc = requireDelivery(res);
    if (!svc) return;
    res.json(svc.exportAcceptanceReport());
  }));

  return router;
}
