import express, { Router } from 'express';
import { Priority, Project, Source, WorkItem, WorkItemStatus } from '../../src/types/domain';
import { ExecutionRuntimeAndMasterAgent } from '../agents/executionRuntime';
import { AutomatedRiskMonitor } from '../agents/riskMonitor';
import { AnalyticsService } from '../analytics/analyticsService';
import {
  ConnectorManager,
  WebhookSignatureError,
  WorkflowEngine,
} from '../connectors/connectorAndWorkflowEngine';
import { executeFieldMapping, TransactionManager } from '../connectors/mappingAndTransaction';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp, todayIso } from '../db/seedBootstrap';
import { EnterpriseLLMClient, LLMConfigurationError, LLMInvocationError } from '../llm/llmClient';
import { SecurityService } from '../security/auditAndRbac';
import { recommendAssignees } from '../skills/assigneeMatcher';
import { FieldCollectionSkill } from '../skills/fieldCollectionSkill';
import { validateSevenElements } from '../skills/sevenElements';
import { TaskSchedulingSkill } from '../skills/taskSchedulingSkill';

export interface RouteServices {
  db: HAFlowDatabase;
  llm: EnterpriseLLMClient;
  security: SecurityService;
  fieldCollection: FieldCollectionSkill;
  schedulingSkill: TaskSchedulingSkill;
  runtime: ExecutionRuntimeAndMasterAgent;
  riskMonitor: AutomatedRiskMonitor;
  connectorManager: ConnectorManager;
  workflowEngine: WorkflowEngine;
  txManager: TransactionManager;
  analytics: AnalyticsService;
}

export function handleRouteError(err: unknown, res: express.Response) {
  if (err instanceof WebhookSignatureError) {
    res.status(401).json({
      error: err.message,
      code: 'WEBHOOK_SIGNATURE_INVALID',
      algorithm: err.algorithm,
    });
    return;
  }
  if (err instanceof LLMConfigurationError) {
    res.status(503).json({ error: err.message, code: 'LLM_NOT_CONFIGURED' });
    return;
  }
  if (err instanceof LLMInvocationError) {
    res.status(502).json({ error: err.message, code: 'LLM_INVOCATION_FAILED' });
    return;
  }
  const msg = err instanceof Error ? err.message : String(err);
  const status = /权限不足/.test(msg) ? 403 : /未找到/.test(msg) ? 404 : 400;
  res.status(status).json({ error: msg });
}

export function createIntegrationAndAnalyticsRouter(svc: RouteServices): Router {
  const router = Router();
  const { db, security, runtime, riskMonitor, connectorManager, workflowEngine, txManager, analytics } = svc;

  // ---- Risks & Automated Follow-up ----
  router.get('/risks/notifications', security.requireAuth, (req, res) => {
    const riskId = typeof req.query.riskId === 'string' ? req.query.riskId : undefined;
    const limit = Math.min(200, Number(req.query.limit) || 80);
    res.json({ notifications: db.getRiskNotifications(riskId, limit) });
  });

  router.post('/risks/scan', security.requireAuth, async (req, res) => {
    try {
      const summary = await riskMonitor.scanAndFollowUp({
        autoRemind: Boolean(req.body?.autoRemind),
        connectorId: typeof req.body?.connectorId === 'string' ? req.body.connectorId : undefined,
        cooldownMinutes:
          req.body?.cooldownMinutes !== undefined ? Number(req.body.cooldownMinutes) : undefined,
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
      });
      res.json(summary);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/risks/:id/action', security.requireAuth, async (req, res) => {
    try {
      const updated = await riskMonitor.executeRiskAction({
        riskId: req.params.id,
        actionType: req.body.actionType,
        note: req.body.note || '',
        newAssigneeId: req.body.newAssigneeId,
        acceptanceCriteria: req.body.acceptanceCriteria,
        connectorId: typeof req.body?.connectorId === 'string' ? req.body.connectorId : undefined,
        cooldownMinutes:
          req.body?.cooldownMinutes !== undefined ? Number(req.body.cooldownMinutes) : undefined,
        force: Boolean(req.body?.force),
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        actorAuth: req.auth!,
      });
      res.json(updated);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // ---- Connectors, Adapters, Mapping Engine & Webhooks ----
  router.get('/connectors/diagnostics', security.requireAuth, (_req, res) => {
    res.json({
      connectors: connectorManager.getDiagnostics(),
      adapters: connectorManager.listSupportedAdapters(),
    });
  });

  router.post('/connectors/:id/test-mapping', security.requireAuth, (req, res) => {
    try {
      const source = db.getSources().find((s) => s.id === req.params.id || s.code === req.params.id);
      if (!source) {
        res.status(404).json({ error: '未找到连接器' });
        return;
      }
      const rules = Array.isArray(req.body?.rules) ? req.body.rules : source.fieldMappings;
      const payload = (req.body?.payload || {}) as Record<string, unknown>;
      const result = executeFieldMapping(payload, rules);
      res.json(result);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.patch(
    '/connectors/:id',
    security.requireAuth,
    security.requirePermission('connector:manage'),
    (req, res) => {
      try {
        const source = db.getSources().find((s) => s.id === req.params.id);
        if (!source) {
          res.status(404).json({ error: '未找到连接器' });
          return;
        }
        const patch = req.body as Partial<Source>;
        const updated: Source = {
          ...source,
          endpoint: patch.endpoint ?? source.endpoint,
          protocol: patch.protocol ?? source.protocol,
          syncIntervalMinutes: patch.syncIntervalMinutes ?? source.syncIntervalMinutes,
          fieldMappings: patch.fieldMappings ?? source.fieldMappings,
          integrationMode: patch.integrationMode ?? source.integrationMode,
        };
        db.upsertSource(updated);
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '系统集成',
          entityType: 'Source',
          entityId: updated.id,
          action: '更新连接器配置与字段映射',
          result: '成功',
          detail: `更新了 ${updated.name} 的接入协议 (${updated.protocol}) 与字段映射配置。`,
        });
        res.json(updated);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/connectors/:id/writeback',
    security.requireAuth,
    security.requirePermission('connector:manage'),
    async (req, res) => {
      try {
        const result = await connectorManager.writebackStatus({
          connectorId: req.params.id,
          entityId: String(req.body.entityId || 'WI-TEST'),
          status: String(req.body.status || '进行中'),
          summary: String(req.body.summary || '任务状态同步'),
          idempotencyKey: req.headers['idempotency-key'] as string | undefined,
          simulateFailure: Boolean(req.body.simulateFailure),
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
        });
        res.json(result);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/connectors/:id/send-message',
    security.requireAuth,
    security.requirePermission('connector:manage'),
    async (req, res) => {
      try {
        const result = await connectorManager.sendOutboundMessage({
          connectorId: req.params.id,
          entityId: String(req.body.entityId || 'MSG-TEST'),
          title: req.body.title ? String(req.body.title) : undefined,
          status: String(req.body.status || '催办通知'),
          summary: String(req.body.summary || '请及时处理关联工作事项'),
          recipient: req.body.recipient ? String(req.body.recipient) : undefined,
          idempotencyKey: req.headers['idempotency-key'] as string | undefined,
          simulateFailure: Boolean(req.body.simulateFailure),
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
        });
        res.json(result);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post('/webhooks/:connectorCode', async (req, res) => {
    try {
      // Allow either authenticated operator OR external vendor webhook with verified cryptographic signature
      const authHeader = req.headers.authorization || '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const authCtx = token ? security.resolveSession(token) : null;
      const rawBody = (req as express.Request & { rawBody?: string }).rawBody ?? JSON.stringify(req.body || {});

      const result = await connectorManager.ingestWebhook({
        connectorCode: req.params.connectorCode,
        payload: (req.body || {}) as Record<string, unknown>,
        rawBody,
        headers: req.headers as Record<string, string | string[] | undefined>,
        query: req.query as Record<string, string | string[] | undefined>,
        idempotencyKey: (req.headers['idempotency-key'] as string) || req.body?.idempotencyKey,
        requireVerifiedSignature: !authCtx,
        actorId: authCtx?.user.id || `webhook:${req.params.connectorCode}`,
        actorName: authCtx?.user.name || `${req.params.connectorCode} Webhook`,
      });

      res.status(result.deduplicated ? 200 : 201).json(result);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // ---- Low-Code Visual Workflows ----
  router.get('/workflows', security.requireAuth, (_req, res) => {
    res.json({ workflows: db.getWorkflows(), runs: db.getWorkflowRuns(30) });
  });

  router.post(
    '/workflows',
    security.requireAuth,
    security.requirePermission('workflow:manage'),
    (req, res) => {
      try {
        const wf = workflowEngine.saveWorkflow(req.body, req.auth!.user.id, req.auth!.user.name);
        res.status(201).json(wf);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/workflows/:id/publish',
    security.requireAuth,
    security.requirePermission('workflow:manage'),
    (req, res) => {
      try {
        const wf = workflowEngine.publishWorkflow(req.params.id, req.auth!.user.id, req.auth!.user.name);
        res.json(wf);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/workflows/:id/pause',
    security.requireAuth,
    security.requirePermission('workflow:manage'),
    (req, res) => {
      try {
        const wf = workflowEngine.pauseWorkflow(req.params.id, req.auth!.user.id, req.auth!.user.name);
        res.json(wf);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/workflows/:id/resume',
    security.requireAuth,
    security.requirePermission('workflow:manage'),
    (req, res) => {
      try {
        const wf = workflowEngine.resumeWorkflow(req.params.id, req.auth!.user.id, req.auth!.user.name);
        res.json(wf);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/workflows/:id/run',
    security.requireAuth,
    security.requirePermission('workflow:manage'),
    async (req, res) => {
      try {
        const run = await workflowEngine.executeWorkflow({
          workflowId: req.params.id,
          inputPayload: (req.body?.inputPayload || {}) as Record<string, unknown>,
          idempotencyKey: (req.headers['idempotency-key'] as string) || req.body?.idempotencyKey,
          simulateTargetFailure: Boolean(req.body?.simulateTargetFailure),
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
        });
        res.json(run);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post('/workflow-runs/:runId/approve', security.requireAuth, async (req, res) => {
    try {
      const approved = Boolean(req.body?.approved);
      const comment = typeof req.body?.comment === 'string' ? req.body.comment : undefined;
      const run = await workflowEngine.resolveWorkflowApproval({
        runId: req.params.runId,
        approved,
        comment,
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        actorRoleCode: req.auth!.role.code,
      });
      res.json(run);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // ---- Cross-System Transactions & Consistency ----
  router.get('/transactions', security.requireAuth, (_req, res) => {
    res.json({
      transactions: db.getTransactions(50),
      consistency: txManager.checkConsistency(),
    });
  });

  // ---- Analytics & AI Personal Summary ----
  router.get('/analytics/diagnostics', security.requireAuth, (_req, res) => {
    res.json(analytics.getDiagnosticsSnapshot());
  });

  router.post('/analytics/personal-summary', security.requireAuth, async (req, res) => {
    try {
      const targetUserId = String(req.body?.userId || req.auth!.user.id);
      if (targetUserId !== req.auth!.user.id && !security.hasPermission(req.auth!, 'analytics:department')) {
        res.status(403).json({ error: '权限不足：无法生成他人的个人价值总结报告' });
        return;
      }
      const report = await analytics.generatePersonalSummaryWithLLM(targetUserId);
      res.json(report);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // ---- Audit Logs ----
  router.get(
    '/audit-logs',
    security.requireAuth,
    security.requirePermission('audit:read'),
    (req, res) => {
      const category = typeof req.query.category === 'string' ? req.query.category : undefined;
      const limit = Math.min(300, Number(req.query.limit) || 120);
      res.json({ logs: db.getAuditLogs(limit, category) });
    }
  );

  // ---- Discoveries ----
  router.post('/discoveries/synthesize', security.requireAuth, async (req, res) => {
    try {
      const created = await runtime.synthesizeDiscoveriesWithLLM(req.auth!.user.id, req.auth!.user.name);
      res.status(201).json({ created });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post(
    '/discoveries/:id/approve-project',
    security.requireAuth,
    security.requirePermission('discovery:approve'),
    (req, res) => {
      try {
        const disc = db.getDiscoveries().find((d) => d.id === req.params.id);
        if (!disc) {
          res.status(404).json({ error: '未找到工作发现' });
          return;
        }
        const draft = req.body?.customProject || disc.suggestedProjectDraft;
        if (!draft) {
          res.status(400).json({ error: '该发现缺少项目立项草案' });
          return;
        }
        const ts = nowTimestamp();
        const projects = db.getProjects();
        const prjId = `PRJ-${101 + projects.length}`;
        const newProject: Project = {
          id: prjId,
          code: prjId,
          name: draft.name,
          objective: draft.objective,
          ownerId: draft.ownerId,
          departmentId: draft.departmentId,
          memberIds: Array.from(new Set([draft.ownerId, ...(draft.subtasks || []).map((s: { ownerId: string }) => s.ownerId)])),
          startDate: todayIso(),
          endDate: draft.endDate || todayIso(),
          status: '进行中',
          priority: draft.priority || disc.priority,
          strategicGoalId: 'sg-2',
          riskSummary: disc.hasCounterEvidence ? `立项反证提示：${disc.counterEvidenceDetail}` : '由 AI 工作发现批准立项',
          deliverables: (draft.subtasks || []).map((st: { title: string; ownerId: string }, idx: number) => ({
            id: `del-${prjId}-${idx + 1}`,
            title: st.title,
            status: '未开始' as const,
            ownerId: st.ownerId,
          })),
          originDiscoveryId: disc.id,
        };
        db.upsertProject(newProject);

        const existingItems = db.getWorkItems();
        const createdItems: WorkItem[] = (draft.subtasks || []).map(
          (
            st: {
              title: string;
              objective: string;
              departmentId: string;
              ownerId: string;
              assigneeType: 'human' | 'agent';
              assigneeId: string;
              startDate?: string;
              dueDate: string;
              acceptanceCriteria: string;
            },
            idx: number
          ) => {
            const wi: WorkItem = {
              id: `WI-${1015 + existingItems.length + idx}`,
              title: st.title,
              description: `由 AI 工作发现 ${disc.id} 批准立项（${prjId}）后生成的协同子任务。`,
              sourceSystem: '人工提交',
              sourceExternalId: `${disc.id}-SUB-${idx + 1}`,
              objective: st.objective,
              ownerId: st.ownerId,
              assigneeType: st.assigneeType,
              assigneeId: st.assigneeId,
              departmentId: st.departmentId,
              startDate: st.startDate || todayIso(),
              dueDate: st.dueDate,
              priority: draft.priority || disc.priority,
              acceptanceCriteria: st.acceptanceCriteria,
              projectId: prjId,
              status: '待开始',
              complexity: '中',
              effortPoints: 5,
              businessValueCategory: '客户留存',
              subtasks: [],
              comments: [],
              attachments: [],
              evidenceIds: [],
              lastUpdatedAt: ts,
            };
            db.upsertWorkItem(wi);
            return wi;
          }
        );

        db.upsertDiscovery({
          ...disc,
          status: '已批准',
          createdProjectId: prjId,
          decisionNote: `${req.auth!.user.name} 批准立项 ${prjId} 并生成 ${createdItems.length} 项子任务`,
        });

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '审批验收',
          entityType: 'Project',
          entityId: prjId,
          action: '批准 AI 工作发现并立项',
          result: '成功',
          detail: `批准 ${disc.id} 创建项目「${newProject.name}」及 ${createdItems.length} 项子任务。`,
          sourceRef: disc.id,
        });

        res.status(201).json({ project: newProject, workItems: createdItems });
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/discoveries/:id/approve-task',
    security.requireAuth,
    security.requirePermission('discovery:approve'),
    (req, res) => {
      try {
        const disc = db.getDiscoveries().find((d) => d.id === req.params.id);
        if (!disc) {
          res.status(404).json({ error: '未找到工作发现' });
          return;
        }
        const ts = nowTimestamp();
        const draft = disc.suggestedWorkItemDraft;
        const wiId = `WI-${1015 + db.getWorkItems().length}`;
        const defaultProjectId = draft?.projectId || db.getProjects()[0]?.id || null;
        const wi: WorkItem = {
          id: wiId,
          title: draft?.title || disc.title,
          description: `由 AI 发现 ${disc.id} 批准创建的正式工作事项。\n${disc.problemSummary}`,
          sourceSystem: '人工提交',
          sourceExternalId: disc.id,
          objective: draft?.objective || disc.suggestedActionLabel,
          ownerId: draft?.ownerId || req.auth!.user.id,
          assigneeType: draft?.assigneeType || 'human',
          assigneeId: draft?.assigneeId || req.auth!.user.id,
          departmentId: draft?.departmentId || req.auth!.user.departmentId,
          startDate: draft?.startDate || todayIso(),
          dueDate: draft?.dueDate || todayIso(),
          priority: (draft?.priority || disc.priority) as Priority,
          acceptanceCriteria: draft?.acceptanceCriteria || '完成问题闭环并附验收证据。',
          projectId: defaultProjectId,
          status: '待开始',
          complexity: '中',
          effortPoints: 5,
          businessValueCategory: '研发效能',
          subtasks: [],
          comments: [],
          attachments: [],
          evidenceIds: [],
          lastUpdatedAt: ts,
        };
        db.upsertWorkItem(wi);
        db.upsertDiscovery({
          ...disc,
          status: '已批准',
          createdWorkItemId: wiId,
          decisionNote: `${req.auth!.user.name} 批准转为任务 ${wiId}`,
        });
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '审批验收',
          entityType: 'WorkItem',
          entityId: wiId,
          action: '批准 AI 发现创建任务',
          result: '成功',
          detail: `基于 ${disc.id} 创建任务 ${wiId}。`,
        });
        res.status(201).json(wi);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post('/discoveries/:id/ignore', security.requireAuth, (req, res) => {
    const disc = db.getDiscoveries().find((d) => d.id === req.params.id);
    if (!disc) {
      res.status(404).json({ error: '未找到工作发现' });
      return;
    }
    const updated = {
      ...disc,
      status: '已忽略' as const,
      decisionNote: `${req.auth!.user.name} 忽略：${req.body?.reason || '暂不立项'}`,
    };
    db.upsertDiscovery(updated);
    res.json(updated);
  });

  // ---- Projects ----
  router.post(
    '/projects',
    security.requireAuth,
    security.requirePermission('project:write'),
    (req, res) => {
      try {
        const prjId = `PRJ-${101 + db.getProjects().length}`;
        const prj: Project = {
          id: prjId,
          code: prjId,
          name: String(req.body.name || '').trim(),
          objective: String(req.body.objective || '').trim(),
          ownerId: String(req.body.ownerId || req.auth!.user.id),
          departmentId: String(req.body.departmentId || req.auth!.user.departmentId),
          memberIds: [String(req.body.ownerId || req.auth!.user.id)],
          startDate: String(req.body.startDate || todayIso()),
          endDate: String(req.body.endDate || todayIso()),
          status: '进行中',
          priority: (req.body.priority || 'P1') as Priority,
          strategicGoalId: String(req.body.strategicGoalId || 'sg-1'),
          riskSummary: '暂无重大风险',
          deliverables: [],
        };
        if (!prj.name || !prj.objective) {
          res.status(400).json({ error: '项目名称与目标不能为空' });
          return;
        }
        if (prj.startDate > prj.endDate) {
          res.status(400).json({ error: '项目开始时间不能晚于结束时间' });
          return;
        }
        db.upsertProject(prj);
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '任务创建',
          entityType: 'Project',
          entityId: prj.id,
          action: '创建企业项目',
          result: '成功',
          detail: `新建项目「${prj.name}」(${prj.startDate} ~ ${prj.endDate})。`,
        });
        res.status(201).json(prj);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.patch(
    '/projects/:id/status',
    security.requireAuth,
    security.requirePermission('project:write'),
    (req, res) => {
      const prj = db.getProjects().find((p) => p.id === req.params.id);
      if (!prj) {
        res.status(404).json({ error: '未找到项目' });
        return;
      }
      const updated: Project = { ...prj, status: req.body.status };
      db.upsertProject(updated);
      res.json(updated);
    }
  );

  // ---- Smart Assignee Recommendation standalone helper ----
  router.post('/assignees/recommend', security.requireAuth, (req, res) => {
    const result = recommendAssignees({
      title: String(req.body?.title || ''),
      objective: String(req.body?.objective || ''),
      requiredSkills: Array.isArray(req.body?.requiredSkills) ? req.body.requiredSkills : undefined,
      departmentId: req.body?.departmentId,
      projectId: req.body?.projectId,
      estimatedEffortPoints: Number(req.body?.estimatedEffortPoints) || 5,
      users: db.getUsers(),
      departments: db.getDepartments(),
      projects: db.getProjects(),
      workItems: db.getWorkItems(),
    });
    res.json(result);
  });

  // Suppress unused import lint if needed
  void (validateSevenElements as unknown);
  void (({} as WorkItemStatus));

  return router;
}
