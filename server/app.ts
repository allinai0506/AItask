import express from 'express';
import { Evidence, Priority, SevenElementsDraft, WorkItem, WorkItemStatus } from '../src/types/domain';
import { ExecutionRuntimeAndMasterAgent } from './agents/executionRuntime';
import { AutomatedRiskMonitor } from './agents/riskMonitor';
import { WorkDiscoveryEngine } from './agents/workDiscoveryEngine';
import { AnalyticsService } from './analytics/analyticsService';
import { ConnectorManager, WorkflowEngine } from './connectors/connectorAndWorkflowEngine';
import { TransactionManager } from './connectors/mappingAndTransaction';
import { HAFlowDatabase } from './db/database';
import { nowTimestamp, todayIso } from './db/seedBootstrap';
import { defaultLLMClient, EnterpriseLLMClient } from './llm/llmClient';
import { createIntegrationAndAnalyticsRouter, handleRouteError } from './routes/integrationAndAnalyticsRoutes';
import { isProductionEnv, SecurityService } from './security/auditAndRbac';
import { recommendAssignees } from './skills/assigneeMatcher';
import { FieldCollectionSkill } from './skills/fieldCollectionSkill';
import { validateSevenElements } from './skills/sevenElements';
import { TaskSchedulingSkill } from './skills/taskSchedulingSkill';

export function createHAFlowApp(options?: {
  dbPath?: string;
  llmClient?: EnterpriseLLMClient;
  fetchImpl?: typeof fetch;
}) {
  const db = new HAFlowDatabase(options?.dbPath);
  const llm = options?.llmClient || defaultLLMClient;
  const security = new SecurityService(db);
  const txManager = new TransactionManager(db, security);
  const fieldCollection = new FieldCollectionSkill(db, llm, security);
  const schedulingSkill = new TaskSchedulingSkill(db, llm, security);
  const discoveryEngine = new WorkDiscoveryEngine(db, llm, security);
  const runtime = new ExecutionRuntimeAndMasterAgent(db, llm, schedulingSkill, security, discoveryEngine);
  const connectorManager = new ConnectorManager(db, fieldCollection, txManager, security, {
    fetchImpl: options?.fetchImpl,
  });
  const riskMonitor = new AutomatedRiskMonitor(db, security, connectorManager);
  const workflowEngine = new WorkflowEngine(db, connectorManager, security);
  const analytics = new AnalyticsService(db, llm);

  const app = express();
  app.use(
    express.json({
      limit: '4mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    })
  );

  const api = express.Router();

  // ---- Health & LLM Status ----
  api.get('/health', (_req, res) => {
    res.json({
      ok: true,
      dbPath: db.dbPath,
      serverDate: todayIso(),
      llm: llm.getStatus(),
    });
  });

  // ---- Auth (Real Server-Side Password Authentication, Logout, Lockout & Session Management) ----
  api.get('/auth/status', (_req, res) => {
    res.json(security.getAuthRuntimeStatus());
  });

  api.get('/auth/directory', security.requireAuth, (_req, res) => {
    const roles = db.getRoles();
    const departments = db.getDepartments();
    const users = db.getUsers().map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      title: u.title,
      departmentId: u.departmentId,
      departmentName: departments.find((d) => d.id === u.departmentId)?.name || u.departmentId,
      roleId: u.roleId,
      roleName: roles.find((r) => r.id === u.roleId)?.name || u.roleId,
      roleCode: roles.find((r) => r.id === u.roleId)?.code || 'MEMBER',
    }));
    res.json({ users });
  });

  api.post('/auth/login', (req, res) => {
    const identifier = String(req.body?.identifier || req.body?.email || req.body?.userId || '').trim();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const clientIp = String(req.ip || req.socket?.remoteAddress || 'unknown');
    const result = security.login(identifier, password, clientIp);
    if (!result.ok) {
      res.status(result.status).json({
        error: result.error,
        code: result.code,
        retryAfterSeconds: result.retryAfterSeconds,
        remainingAttempts: result.remainingAttempts,
      });
      return;
    }
    res.json({
      token: result.token,
      user: result.user,
      role: result.role,
      permissions: result.permissions,
      expiresAt: result.expiresAt,
      passwordMigrated: result.passwordMigrated,
    });
  });

  api.post('/auth/logout', security.requireAuth, (req, res) => {
    security.logout(req.auth!.token, { id: req.auth!.user.id, name: req.auth!.user.name });
    res.json({ ok: true });
  });

  api.post('/auth/change-password', security.requireAuth, (req, res) => {
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    const result = security.changePassword({
      userId: req.auth!.user.id,
      currentPassword,
      newPassword,
      currentToken: req.auth!.token,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ ok: true });
  });

  api.post('/auth/claim-admin', (req, res) => {
    const newPassword = String(req.body?.newPassword || '');
    const result = security.claimProductionAdmin(newPassword);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.status(201).json({ ok: true, adminEmail: result.adminEmail });
  });

  api.get('/auth/me', security.requireAuth, (req, res) => {
    res.json({
      user: req.auth!.user,
      role: req.auth!.role,
      permissions: req.auth!.permissions,
    });
  });

  // ---- Full State Bootstrap (DB-backed, replaces localStorage) ----
  api.get('/bootstrap', security.requireAuth, (req, res) => {
    const canViewAudit = security.hasPermission(req.auth!, 'audit:read');
    res.json({
      organization: db.getOrganization(),
      departments: db.getDepartments(),
      roles: db.getRoles(),
      users: db.getUsers(),
      agents: db.getAgents(),
      sources: db.getSources(),
      signals: db.getSignals(),
      workItems: db.getWorkItems(),
      projects: db.getProjects(),
      dependencies: db.getDependencies(),
      executions: db.getExecutions(),
      evidence: db.getEvidence(),
      approvals: db.getApprovals(),
      events: canViewAudit ? db.getAuditLogs(120) : [],
      metricDefinitions: db.getMetricDefinitions(),
      discoveries: discoveryEngine.hydrateDiscoveriesFromDb(db.getDiscoveries()),
      riskAlerts: db.getRiskAlerts(),
      workflows: db.getWorkflows(),
      workflowRuns: db.getWorkflowRuns(30),
      transactions: db.getTransactions(40),
      llmStatus: llm.getStatus(),
      currentUser: req.auth!.user,
      currentRole: req.auth!.role,
      permissions: req.auth!.permissions,
    });
  });

  api.post('/admin/reset', security.requireAuth, security.requirePermission('org:manage'), (req, res) => {
    if (isProductionEnv()) {
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '权限变更',
        entityType: 'Auth',
        entityId: 'SYSTEM',
        action: '生产环境拦截数据库重置请求',
        result: '拒绝',
        detail: `${req.auth!.user.name} 尝试在生产环境重置数据库，服务端已强制拒绝。`,
      });
      res.status(403).json({ error: '生产环境禁止执行演示数据库重置操作' });
      return;
    }
    db.resetToSeedData();
    security.recordAudit({
      actorType: 'human',
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
      category: '权限变更',
      entityType: 'Auth',
      entityId: 'SYSTEM',
      action: '重置企业演示数据库',
      result: '成功',
      detail: `${req.auth!.user.name} 将服务端 SQLite 数据库恢复至基准状态。`,
    });
    res.json({ ok: true });
  });

  // ---- Signals & Field Information Collection Skill ----
  api.post('/signals/ingest', security.requireAuth, security.requirePermission('signal:write'), (req, res) => {
    try {
      const title = String(req.body?.title || '').trim();
      const rawContent = String(req.body?.rawContent || '').trim();
      if (!title || !rawContent) {
        res.status(400).json({ error: '信号标题和原始内容不能为空' });
        return;
      }
      const sig = fieldCollection.ingestSignal({
        sourceSystem: req.body.sourceSystem || '人工提交',
        sourceId: req.body.sourceId,
        sourceExternalId: req.body.sourceExternalId,
        title,
        rawContent,
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
      });
      res.status(201).json(sig);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/signals/upload-minutes', security.requireAuth, security.requirePermission('signal:write'), async (req, res) => {
    try {
      const fileName = String(req.body?.fileName || 'meeting-minutes.txt').replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_');
      const content = String(req.body?.content || '').trim();
      const sourceSystem = req.body?.sourceSystem === '腾讯会议' ? '腾讯会议' : '会议纪要';
      if (!content || content.length < 10) {
        res.status(400).json({ error: '上传的会议纪要内容过短，无法提取有效任务' });
        return;
      }
      const sig = fieldCollection.ingestSignal({
        sourceId: 'src-meeting',
        sourceSystem,
        sourceExternalId: `MIN-${Date.now().toString().slice(-6)}`,
        title: String(req.body?.title || `会议纪要上传：${fileName}`),
        rawContent: content,
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
      });

      if (req.body?.autoAnalyze) {
        const analyzed = await fieldCollection.analyzeSignalWithLLM(sig.id, req.auth!.user.id, req.auth!.user.name);
        res.status(201).json(analyzed);
        return;
      }
      res.status(201).json({ signal: sig });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/signals/:id/analyze', security.requireAuth, security.requirePermission('signal:write'), async (req, res) => {
    try {
      const result = await fieldCollection.analyzeSignalWithLLM(req.params.id, req.auth!.user.id, req.auth!.user.name);
      res.json(result);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/signals/:id/convert', security.requireAuth, security.requirePermission('workitem:write'), (req, res) => {
    try {
      const sig = db.getSignals().find((s) => s.id === req.params.id);
      if (!sig) {
        res.status(404).json({ error: '未找到信号' });
        return;
      }
      const draft = req.body?.draft as SevenElementsDraft;
      const projectId = req.body?.projectId ?? draft?.projectId ?? null;
      const users = db.getUsers();
      const projects = db.getProjects();

      const check = validateSevenElements(
        {
          objective: draft?.objective,
          ownerId: draft?.ownerId,
          startDate: draft?.startDate,
          dueDate: draft?.dueDate,
          priority: draft?.priority,
          acceptanceCriteria: draft?.acceptanceCriteria,
          projectId,
        },
        { users, projects }
      );
      if (!check.valid) {
        res.status(400).json({
          error: '任务七要素校验未通过，禁止创建正式可执行任务',
          missingFields: check.missingFields,
          uncertainFields: check.uncertainFields,
          validationErrors: check.validationErrors,
        });
        return;
      }

      const owner = users.find((u) => u.id === draft.ownerId)!;
      const ts = nowTimestamp();
      const wiId = `WI-${1015 + db.getWorkItems().length}`;
      const evId = `EV-${300 + db.getEvidence().length + 1}`;

      const workItem: WorkItem = {
        id: wiId,
        title: (draft.title || sig.title).trim(),
        description: `由统一收件箱信号 ${sig.id}（${sig.sourceSystem} · ${sig.sourceExternalId}）经现场信息采集 Skill 识别并人工核验七要素后创建。\n\n原始摘要：${sig.summary}`,
        sourceSystem: sig.sourceSystem,
        sourceExternalId: sig.sourceExternalId,
        sourceSignalId: sig.id,
        objective: draft.objective.trim(),
        ownerId: draft.ownerId,
        assigneeType: draft.assigneeType || 'human',
        assigneeId: draft.assigneeId || draft.ownerId,
        departmentId: owner.departmentId,
        startDate: draft.startDate,
        dueDate: draft.dueDate,
        priority: draft.priority,
        acceptanceCriteria: draft.acceptanceCriteria.trim(),
        projectId,
        status: '待开始',
        complexity: draft.priority === 'P0' ? '高' : '中',
        effortPoints: draft.priority === 'P0' ? 8 : 5,
        businessValueCategory: '客户留存',
        subtasks: [],
        comments: [],
        attachments: [],
        evidenceIds: [evId],
        lastUpdatedAt: ts,
      };

      const evidence: Evidence = {
        id: evId,
        type: sig.sourceSystem === '会议纪要' || sig.sourceSystem === '腾讯会议' ? '会议纪要' : '原始信号',
        title: `来源信号留档：${sig.title}`,
        summary: sig.summary,
        sourceSystem: sig.sourceSystem,
        sourceExternalId: sig.sourceExternalId,
        createdAt: ts,
        createdBy: req.auth!.user.name,
        relatedWorkItemId: wiId,
        relatedProjectId: projectId || undefined,
      };

      db.upsertWorkItem(workItem);
      db.upsertEvidence(evidence);
      db.upsertSignal({
        ...sig,
        status: '已转化为任务',
        convertedWorkItemId: wiId,
        sevenElementsDraft: { ...draft, projectId, missingFields: [], uncertainFields: [], validationErrors: [] },
        processingHistory: [
          ...sig.processingHistory,
          {
            id: `ph-${Date.now()}`,
            timestamp: ts,
            actor: req.auth!.user.name,
            action: '核验严格七要素并创建正式任务',
            detail: `已创建 ${wiId}（${workItem.startDate} ~ ${workItem.dueDate}），关联项目 ${projectId}，保留来源 ${sig.sourceExternalId}。`,
          },
        ],
      });

      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '任务创建',
        entityType: 'WorkItem',
        entityId: wiId,
        action: '信号转化为正式任务',
        result: '成功',
        detail: `通过严格七要素校验，从 ${sig.id} 创建正式任务「${workItem.title}」。`,
        sourceRef: sig.sourceExternalId,
      });

      res.status(201).json({ workItem, evidence });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/signals/:id/link-workitem', security.requireAuth, security.requirePermission('signal:write'), (req, res) => {
    const sig = db.getSignals().find((s) => s.id === req.params.id);
    const wi = db.getWorkItems().find((w) => w.id === req.body?.workItemId);
    if (!sig || !wi) {
      res.status(404).json({ error: '未找到信号或目标任务' });
      return;
    }
    const ts = nowTimestamp();
    const evId = `EV-${300 + db.getEvidence().length + 1}`;
    db.upsertEvidence({
      id: evId,
      type: '原始信号',
      title: `补充关联信号：${sig.title}`,
      summary: sig.summary,
      sourceSystem: sig.sourceSystem,
      sourceExternalId: sig.sourceExternalId,
      createdAt: ts,
      createdBy: req.auth!.user.name,
      relatedWorkItemId: wi.id,
      relatedProjectId: wi.projectId || undefined,
    });
    db.upsertWorkItem({ ...wi, evidenceIds: [...wi.evidenceIds, evId], lastUpdatedAt: ts });
    db.upsertSignal({
      ...sig,
      status: '已关联现有任务',
      linkedWorkItemId: wi.id,
      processingHistory: [
        ...sig.processingHistory,
        { id: `ph-${Date.now()}`, timestamp: ts, actor: req.auth!.user.name, action: '关联已有任务', detail: `挂载为证据 ${evId} 至 ${wi.id}` },
      ],
    });
    res.json({ ok: true, evidenceId: evId });
  });

  api.post('/signals/:id/link-project', security.requireAuth, security.requirePermission('signal:write'), (req, res) => {
    const sig = db.getSignals().find((s) => s.id === req.params.id);
    const prj = db.getProjects().find((p) => p.id === req.body?.projectId);
    if (!sig || !prj) {
      res.status(404).json({ error: '未找到信号或目标项目' });
      return;
    }
    const ts = nowTimestamp();
    const evId = `EV-${300 + db.getEvidence().length + 1}`;
    db.upsertEvidence({
      id: evId,
      type: '原始信号',
      title: `项目归档信号：${sig.title}`,
      summary: sig.summary,
      sourceSystem: sig.sourceSystem,
      sourceExternalId: sig.sourceExternalId,
      createdAt: ts,
      createdBy: req.auth!.user.name,
      relatedProjectId: prj.id,
    });
    db.upsertSignal({
      ...sig,
      status: '已关联现有任务',
      linkedProjectId: prj.id,
      processingHistory: [
        ...sig.processingHistory,
        { id: `ph-${Date.now()}`, timestamp: ts, actor: req.auth!.user.name, action: '关联已有项目', detail: `归档至项目 ${prj.id} (${prj.name})` },
      ],
    });
    res.json({ ok: true });
  });

  api.post('/signals/:id/merge', security.requireAuth, security.requirePermission('signal:write'), (req, res) => {
    const sig = db.getSignals().find((s) => s.id === req.params.id);
    const target = db.getSignals().find((s) => s.id === req.body?.targetSignalId);
    if (!sig || !target || sig.id === target.id) {
      res.status(400).json({ error: '无效的合并目标信号' });
      return;
    }
    const ts = nowTimestamp();
    db.upsertSignal({
      ...sig,
      status: '已忽略',
      mergedIntoSignalId: target.id,
      processingHistory: [
        ...sig.processingHistory,
        { id: `ph-${Date.now()}`, timestamp: ts, actor: req.auth!.user.name, action: '合并重复信息', detail: `合并入主信号 ${target.id}` },
      ],
    });
    db.upsertSignal({
      ...target,
      processingHistory: [
        ...target.processingHistory,
        { id: `ph-${Date.now() + 1}`, timestamp: ts, actor: req.auth!.user.name, action: '吸纳重复信号', detail: `吸纳 ${sig.id} (${sig.sourceExternalId})` },
      ],
    });
    res.json({ ok: true });
  });

  api.post('/signals/:id/ignore', security.requireAuth, security.requirePermission('signal:write'), (req, res) => {
    const sig = db.getSignals().find((s) => s.id === req.params.id);
    if (!sig) {
      res.status(404).json({ error: '未找到信号' });
      return;
    }
    const ts = nowTimestamp();
    db.upsertSignal({
      ...sig,
      status: '已忽略',
      processingHistory: [
        ...sig.processingHistory,
        { id: `ph-${Date.now()}`, timestamp: ts, actor: req.auth!.user.name, action: '标记无需处理', detail: req.body?.reason || '经复核无需转任务' },
      ],
    });
    res.json({ ok: true });
  });

  api.post('/signals/:id/transfer', security.requireAuth, security.requirePermission('signal:write'), (req, res) => {
    const sig = db.getSignals().find((s) => s.id === req.params.id);
    if (!sig) {
      res.status(404).json({ error: '未找到信号' });
      return;
    }
    const ts = nowTimestamp();
    const reviewer = db.getUsers().find((u) => u.id === req.body?.reviewerId);
    db.upsertSignal({
      ...sig,
      status: '待人工确认',
      assignedReviewerId: req.body?.reviewerId,
      processingHistory: [
        ...sig.processingHistory,
        { id: `ph-${Date.now()}`, timestamp: ts, actor: req.auth!.user.name, action: '转交人工判断', detail: `转交 ${reviewer?.name || req.body?.reviewerId}：${req.body?.note || ''}` },
      ],
    });
    res.json({ ok: true });
  });

  // ---- Work Items (Strict 7-Element Validation & State Machine) ----
  api.post('/workitems', security.requireAuth, security.requirePermission('workitem:write'), (req, res) => {
    try {
      const body = req.body as Partial<WorkItem>;
      const users = db.getUsers();
      const projects = db.getProjects();
      const desiredStatus: WorkItemStatus = body.status || '待开始';

      const check = validateSevenElements(
        {
          objective: body.objective,
          ownerId: body.ownerId,
          startDate: body.startDate,
          dueDate: body.dueDate,
          priority: body.priority || 'P1',
          acceptanceCriteria: body.acceptanceCriteria,
          projectId: body.projectId ?? null,
        },
        { users, projects }
      );

      // Block incomplete items from entering formal execution states ('待开始' / '进行中')
      if (!check.valid && desiredStatus !== '待确认') {
        res.status(400).json({
          error: '严格七要素不完整或存在逻辑错误，不允许创建正式可执行任务（可补齐要素或先存为「待确认」）',
          missingFields: check.missingFields,
          uncertainFields: check.uncertainFields,
          validationErrors: check.validationErrors,
        });
        return;
      }

      const owner = users.find((u) => u.id === body.ownerId) || req.auth!.user;
      const ts = nowTimestamp();
      const wiId = `WI-${1015 + db.getWorkItems().length}`;
      const newWi: WorkItem = {
        id: wiId,
        title: String(body.title || '').trim(),
        description: String(body.description || body.objective || '').trim(),
        sourceSystem: body.sourceSystem || '人工提交',
        sourceExternalId: body.sourceExternalId || `MAN-${Date.now().toString().slice(-6)}`,
        objective: String(body.objective || '').trim(),
        ownerId: body.ownerId || '',
        assigneeType: body.assigneeType || 'human',
        assigneeId: body.assigneeId || body.ownerId || '',
        departmentId: body.departmentId || owner.departmentId,
        startDate: body.startDate || '',
        dueDate: body.dueDate || '',
        priority: (body.priority || 'P1') as Priority,
        acceptanceCriteria: String(body.acceptanceCriteria || '').trim(),
        projectId: body.projectId ?? null,
        status: check.valid ? desiredStatus : '待确认',
        complexity: body.complexity || '中',
        effortPoints: Number(body.effortPoints) || 5,
        businessValueCategory: body.businessValueCategory || '研发效能',
        requiredSkills: body.requiredSkills || [],
        subtasks: body.subtasks || [],
        comments: [],
        attachments: [],
        evidenceIds: [],
        lastUpdatedAt: ts,
      };
      if (!newWi.title) {
        res.status(400).json({ error: '任务标题不能为空' });
        return;
      }
      db.upsertWorkItem(newWi);
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '任务创建',
        entityType: 'WorkItem',
        entityId: wiId,
        action: '创建工作事项',
        result: '成功',
        detail: `创建任务「${newWi.title}」（状态：${newWi.status}，周期：${newWi.startDate || '待定'} ~ ${newWi.dueDate || '待定'}）。`,
      });
      res.status(201).json(newWi);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.patch('/workitems/:id', security.requireAuth, security.requirePermission('workitem:write'), (req, res) => {
    try {
      const wi = db.getWorkItems().find((w) => w.id === req.params.id);
      if (!wi) {
        res.status(404).json({ error: '未找到工作事项' });
        return;
      }
      if (!security.canModifyWorkItem(req.auth!, wi.ownerId, wi.assigneeId, wi.departmentId)) {
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '权限变更',
          entityType: 'WorkItem',
          entityId: wi.id,
          action: '越权编辑任务被拦截',
          result: '拒绝',
          detail: `${req.auth!.user.name} 尝试编辑跨部门/非本人负责任务 ${wi.id}，服务端返回 403。`,
        });
        res.status(403).json({ error: '数据权限不足：仅任务责任人、执行人、所属部门主管或高管可修改此任务' });
        return;
      }

      const patch = (req.body?.patch || req.body) as Partial<WorkItem>;
      const merged: WorkItem = { ...wi, ...patch, lastUpdatedAt: nowTimestamp() };
      if (patch.status && patch.status !== wi.status) {
        runtime.assertStatusTransition(merged, patch.status);
      }
      if (merged.startDate && merged.dueDate && merged.startDate > merged.dueDate) {
        res.status(400).json({ error: '逻辑错误：开始时间不能晚于截止时间' });
        return;
      }
      if (patch.status === '已完成') {
        merged.completedAt = todayIso();
      }
      db.upsertWorkItem(merged);
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '任务编辑',
        entityType: 'WorkItem',
        entityId: wi.id,
        action: '更新工作事项',
        result: '成功',
        detail: req.body?.auditDetail || `更新 ${wi.id} 属性（状态：${merged.status}）。`,
      });
      res.json(merged);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.delete('/workitems/:id', security.requireAuth, security.requirePermission('workitem:delete'), (req, res) => {
    const wi = db.getWorkItems().find((w) => w.id === req.params.id);
    if (!wi) {
      res.status(404).json({ error: '未找到工作事项' });
      return;
    }
    if (!security.canAccessDepartmentScope(req.auth!, wi.departmentId)) {
      res.status(403).json({ error: '权限不足：无权删除其他部门的工作事项' });
      return;
    }
    db.deleteWorkItem(wi.id);
    security.recordAudit({
      actorType: 'human',
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
      category: '任务编辑',
      entityType: 'WorkItem',
      entityId: wi.id,
      action: '删除工作事项',
      result: '成功',
      detail: `删除工作事项 ${wi.id}（${wi.title}）。`,
    });
    res.json({ ok: true });
  });

  api.post('/workitems/:id/recommend-assignees', security.requireAuth, (req, res) => {
    const wi = db.getWorkItems().find((w) => w.id === req.params.id);
    if (!wi) {
      res.status(404).json({ error: '未找到工作事项' });
      return;
    }
    const result = recommendAssignees({
      title: wi.title,
      objective: wi.objective,
      requiredSkills: req.body?.requiredSkills || wi.requiredSkills,
      departmentId: wi.departmentId,
      projectId: wi.projectId,
      estimatedEffortPoints: wi.effortPoints,
      users: db.getUsers(),
      departments: db.getDepartments(),
      projects: db.getProjects(),
      workItems: db.getWorkItems(),
    });
    res.json(result);
  });

  api.post('/workitems/:id/plan', security.requireAuth, security.requirePermission('agent:execute_standard'), async (req, res) => {
    try {
      const plan = await schedulingSkill.generateDynamicPlan(req.params.id, req.auth!.user.id, req.auth!.user.name);
      res.json(plan);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/workitems/:id/accept', security.requireAuth, security.requirePermission('workitem:accept'), (req, res) => {
    try {
      const wi = db.getWorkItems().find((w) => w.id === req.params.id);
      if (!wi) {
        res.status(404).json({ error: '未找到工作事项' });
        return;
      }
      const approved = Boolean(req.body?.approved);
      const note = String(req.body?.note || '').trim();
      const ts = nowTimestamp();
      const evId = `EV-${300 + db.getEvidence().length + 1}`;
      const newStatus: WorkItemStatus = approved ? '已完成' : '进行中';

      db.upsertEvidence({
        id: evId,
        type: '验收记录',
        title: approved ? `人工验收通过：${wi.id}` : `验收退回修改：${wi.id}`,
        summary: note || (approved ? '已对照交付标准完成人工终审验收，准予闭环。' : '交付物未达标准，已退回修订。'),
        sourceSystem: '人工提交',
        sourceExternalId: `ACCEPT-${wi.id}`,
        createdAt: ts,
        createdBy: req.auth!.user.name,
        relatedWorkItemId: wi.id,
      });

      const updated: WorkItem = {
        ...wi,
        status: newStatus,
        completedAt: approved ? todayIso() : undefined,
        acceptanceNote: note,
        acceptedBy: approved ? req.auth!.user.name : undefined,
        acceptedAt: approved ? ts : undefined,
        evidenceIds: [...wi.evidenceIds, evId],
        lastUpdatedAt: ts,
      };
      db.upsertWorkItem(updated);

      for (const ex of db.getExecutions().filter((e) => e.workItemId === wi.id && e.status === '待验收')) {
        db.upsertExecution({ ...ex, status: approved ? '已完成' : '已暂停' });
      }
      for (const ap of db.getApprovals().filter((a) => a.targetType === 'work_acceptance' && a.targetId === wi.id)) {
        db.upsertApproval({ ...ap, status: approved ? '已批准' : '已驳回', decidedAt: ts, comment: note });
      }

      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '审批验收',
        entityType: 'WorkItem',
        entityId: wi.id,
        action: approved ? '任务验收通过' : '任务验收退回',
        result: '成功',
        detail: note || (approved ? '验收终审通过，状态流转至已完成。' : '验收驳回，退回继续执行。'),
      });

      res.json(updated);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/dependencies', security.requireAuth, security.requirePermission('workitem:write'), (req, res) => {
    const { fromWorkItemId, toWorkItemId, type, note } = req.body || {};
    if (!fromWorkItemId || !toWorkItemId || fromWorkItemId === toWorkItemId) {
      res.status(400).json({ error: '依赖任务参数无效' });
      return;
    }
    const dep = { id: `dep-${Date.now()}`, fromWorkItemId, toWorkItemId, type: type || 'blocks', note };
    db.upsertDependency(dep);
    res.status(201).json(dep);
  });

  api.delete('/dependencies/:id', security.requireAuth, security.requirePermission('workitem:write'), (req, res) => {
    db.deleteDependency(req.params.id);
    res.json({ ok: true });
  });

  // ---- Agent Executions (Start, Advance, Fail, Replan, Pause, Resume, Retry, Human Takeover) ----
  api.post('/executions/start', security.requireAuth, (req, res) => {
    try {
      const { workItemId, agentId, plan } = req.body || {};
      const agent = db.getAgents().find((a) => a.id === agentId);
      const isHighRisk = Boolean(agent?.requiresApprovalForHighRisk || plan?.highRiskWarning);
      if (isHighRisk && !security.hasPermission(req.auth!, 'agent:execute_high_risk')) {
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '权限变更',
          entityType: 'Execution',
          entityId: String(workItemId),
          action: '高风险 Agent 启动越权拦截',
          result: '拒绝',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）无高风险 Agent 授权权限，服务端返回 403。`,
        });
        res.status(403).json({ error: '权限不足：启动高风险 Agent 执行计划需要部门负责人、集成管理员或高管审批授权' });
        return;
      }

      const exec = runtime.startExecution({
        workItemId,
        agentId,
        plan,
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
      });
      res.status(201).json(exec);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/executions/:id/advance', security.requireAuth, async (req, res) => {
    try {
      const updated = await runtime.advanceExecutionStep(req.params.id, req.auth!.user.id, req.auth!.user.name);
      res.json(updated);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/executions/:id/fail', security.requireAuth, (req, res) => {
    try {
      const updated = runtime.failExecutionStep(
        req.params.id,
        String(req.body?.reason || '外部业务接口超时 504'),
        req.auth!.user.id,
        req.auth!.user.name
      );
      res.json(updated);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/executions/:id/replan', security.requireAuth, async (req, res) => {
    try {
      const updated = await runtime.replanExecution(req.params.id, req.auth!.user.id, req.auth!.user.name);
      res.json(updated);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/executions/:id/pause', security.requireAuth, (req, res) => {
    const ex = db.getExecutions().find((e) => e.id === req.params.id);
    if (!ex) {
      res.status(404).json({ error: '未找到执行实例' });
      return;
    }
    const ts = nowTimestamp();
    const updated = {
      ...ex,
      status: '已暂停' as const,
      humanInterventions: [
        ...ex.humanInterventions,
        { id: `hi-${Date.now()}`, timestamp: ts, userId: req.auth!.user.id, action: '暂停执行', note: req.body?.note || '人工暂停检查' },
      ],
    };
    db.upsertExecution(updated);
    res.json(updated);
  });

  api.post('/executions/:id/resume', security.requireAuth, (req, res) => {
    const ex = db.getExecutions().find((e) => e.id === req.params.id);
    if (!ex) {
      res.status(404).json({ error: '未找到执行实例' });
      return;
    }
    const ts = nowTimestamp();
    const updated = {
      ...ex,
      status: '执行中' as const,
      humanInterventions: [
        ...ex.humanInterventions,
        { id: `hi-${Date.now()}`, timestamp: ts, userId: req.auth!.user.id, action: '恢复执行', note: '人工复核后恢复执行' },
      ],
    };
    db.upsertExecution(updated);
    res.json(updated);
  });

  api.post('/executions/:id/retry', security.requireAuth, (req, res) => {
    const ex = db.getExecutions().find((e) => e.id === req.params.id);
    if (!ex) {
      res.status(404).json({ error: '未找到执行实例' });
      return;
    }
    const ts = nowTimestamp();
    const steps = ex.steps.map((s) => (s.status === '失败' ? { ...s, status: '执行中' as const, timestamp: ts } : s));
    const updated = {
      ...ex,
      status: '执行中' as const,
      retryCount: ex.retryCount + 1,
      failureReason: undefined,
      steps,
      humanInterventions: [
        ...ex.humanInterventions,
        { id: `hi-${Date.now()}`, timestamp: ts, userId: req.auth!.user.id, action: '触发重试', note: `第 ${ex.retryCount + 1} 次重试` },
      ],
    };
    db.upsertExecution(updated);
    const wi = db.getWorkItems().find((w) => w.id === ex.workItemId);
    if (wi) db.upsertWorkItem({ ...wi, status: '进行中', lastUpdatedAt: ts });
    res.json(updated);
  });

  api.post('/executions/:id/takeover', security.requireAuth, (req, res) => {
    const ex = db.getExecutions().find((e) => e.id === req.params.id);
    if (!ex) {
      res.status(404).json({ error: '未找到执行实例' });
      return;
    }
    const newHumanUserId = String(req.body?.newHumanUserId || req.auth!.user.id);
    const note = String(req.body?.note || '由人工接管后续执行');
    const ts = nowTimestamp();
    const updated = {
      ...ex,
      status: '已人工接管' as const,
      humanInterventions: [
        ...ex.humanInterventions,
        { id: `hi-${Date.now()}`, timestamp: ts, userId: req.auth!.user.id, action: '人工接管', note },
      ],
    };
    db.upsertExecution(updated);
    const wi = db.getWorkItems().find((w) => w.id === ex.workItemId);
    if (wi) {
      db.upsertWorkItem({
        ...wi,
        assigneeType: 'human',
        assigneeId: newHumanUserId,
        status: '进行中',
        lastUpdatedAt: ts,
      });
    }
    const agent = db.getAgents().find((a) => a.id === ex.agentId);
    if (agent) db.upsertAgent({ ...agent, status: '空闲', currentWorkItemId: null });
    res.json(updated);
  });

  api.use(
    createIntegrationAndAnalyticsRouter({
      db,
      llm,
      security,
      fieldCollection,
      schedulingSkill,
      discoveryEngine,
      runtime,
      riskMonitor,
      connectorManager,
      workflowEngine,
      txManager,
      analytics,
    })
  );

  app.use('/api', api);

  return {
    app,
    db,
    llm,
    security,
    fieldCollection,
    schedulingSkill,
    discoveryEngine,
    runtime,
    riskMonitor,
    connectorManager,
    workflowEngine,
    txManager,
    analytics,
  };
}
