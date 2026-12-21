import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  Evidence,
  Execution,
  ExecutionStep,
  ExecutionStepInvocation,
  ToolAdapterSummary,
  WorkItem,
} from '../../src/types/domain';
import { ConnectorManager } from '../connectors/connectorAndWorkflowEngine';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { AuthContext, PermissionAction, SecurityService } from '../security/auditAndRbac';

export interface ToolAdapterRunContext {
  db: HAFlowDatabase;
  connectorManager?: ConnectorManager;
  execution: Execution;
  workItem: WorkItem;
  step: ExecutionStep;
  input: Record<string, unknown>;
  actorId: string;
  actorName: string;
  actorAuth?: AuthContext;
  signal: AbortSignal;
}

export interface ToolAdapterRunOutput {
  status: 'succeeded' | 'failed' | 'waiting_executor';
  summary: string;
  output?: Record<string, unknown>;
  errorCode?: string;
  errorMessage?: string;
  executorStatus?: ExecutionStep['executorStatus'];
}

export interface ToolAdapterDefinition {
  name: string;
  displayName: string;
  description: string;
  riskLevel: 'standard' | 'high';
  requiredPermissions: PermissionAction[];
  requiresExternalConnector: boolean;
  defaultTimeoutMs: number;
  execute: (ctx: ToolAdapterRunContext) => Promise<ToolAdapterRunOutput>;
}

export interface ToolDispatchResult {
  invocation: ExecutionStepInvocation;
  status: ExecutionStepInvocation['status'];
  summary: string;
  output?: Record<string, unknown>;
  evidenceId?: string;
  errorCode?: string;
  errorMessage?: string;
  durationMs: number;
  executorStatus: ExecutionStep['executorStatus'];
}

const FORBIDDEN_ARBITRARY_TOOL_PATTERN =
  /(^|[._:/-])(shell|bash|sh|zsh|cmd|powershell|pwsh|exec|execsync|spawn|child_process|eval|function|terminal|cli|sudo|rm|raw_sql|os_system|system_cmd)($|[._:/-])/i;

export function isForbiddenArbitraryCommandTool(toolName: string): boolean {
  const normalized = String(toolName || '').trim();
  return normalized ? FORBIDDEN_ARBITRARY_TOOL_PATTERN.test(normalized) : false;
}

export const BUILTIN_SAFE_INTERNAL_TOOLS = [
  'db.workitem.inspect',
  'db.dependency.audit',
  'db.signal.correlate',
  'db.workitem.update_subtask',
  'db.deliverable.generate',
] as const;

function resolveExternalConnectorTarget(db: HAFlowDatabase, connectorId: string) {
  const sources = db.getSources();
  return connectorId
    ? sources.find((s) => s.id === connectorId || s.code === connectorId)
    : sources.find((s) => Boolean(s.endpoint && /^https?:\/\//i.test(s.endpoint.trim())));
}

function mapConnectorDeliveryResult(
  connectorId: string,
  res: { mode: string; delivered: boolean; message: string; missingEnvVars?: string[]; protocolUsed?: string; externalReceiptId?: string; latencyMs?: number },
  failErrorCode: string,
  failSummary: string,
  failFallbackMsg: string,
  successSummary: string
): ToolAdapterRunOutput {
  if (res.mode === 'external_env_required') {
    return {
      status: 'waiting_executor',
      summary: res.message,
      errorCode: 'EXECUTOR_NOT_CONFIGURED',
      errorMessage: res.message,
      executorStatus: 'unconfigured_connector',
      output: { connectorId, mode: res.mode, missingEnvVars: res.missingEnvVars || [], delivered: false },
    };
  }
  if (!res.delivered) {
    return {
      status: 'failed',
      summary: failSummary,
      errorCode: failErrorCode,
      errorMessage: res.message || failFallbackMsg,
      output: { connectorId, delivered: false, mode: res.mode, message: res.message },
    };
  }
  return {
    status: 'succeeded',
    summary: successSummary,
    output: { connectorId, delivered: true, mode: res.mode, externalReceiptId: res.externalReceiptId || null, latencyMs: res.latencyMs },
  };
}

export class SandboxedToolExecutor {
  private readonly adapters = new Map<string, ToolAdapterDefinition>();
  private dynamicAdapterResolver?: (name: string) => ToolAdapterDefinition | undefined;

  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService,
    private connectorManager?: ConnectorManager
  ) {
    this.registerBuiltInAdapters();
  }

  public attachConnectorManager(connectorManager: ConnectorManager) {
    this.connectorManager = connectorManager;
  }

  public setDynamicAdapterResolver(resolver: (name: string) => ToolAdapterDefinition | undefined) {
    this.dynamicAdapterResolver = resolver;
  }

  public registerAdapter(adapter: ToolAdapterDefinition) {
    const name = String(adapter.name || '').trim();
    if (!name) throw new Error('工具适配器名称不能为空');
    if (isForbiddenArbitraryCommandTool(name)) throw new Error(`安全策略禁止注册无约束命令执行类工具：${name}`);
    this.adapters.set(name, { ...adapter, name });
  }

  public unregisterAdapter(name: string): boolean {
    return this.adapters.delete(name);
  }

  public getAdapter(name?: string): ToolAdapterDefinition | undefined {
    const clean = name ? name.trim() : '';
    if (!clean) return undefined;
    return this.adapters.get(clean) || this.dynamicAdapterResolver?.(clean);
  }

  public listAdapters(): ToolAdapterSummary[] {
    return Array.from(this.adapters.values()).map((a) => ({
      name: a.name,
      displayName: a.displayName,
      description: a.description,
      riskLevel: a.riskLevel,
      requiredPermissions: [...a.requiredPermissions],
      requiresExternalConnector: a.requiresExternalConnector,
      defaultTimeoutMs: a.defaultTimeoutMs,
    }));
  }

  public getWhitelistNames(): string[] {
    return Array.from(this.adapters.keys());
  }

  public isHighRiskTool(toolName?: string): boolean {
    return this.getAdapter(toolName)?.riskLevel === 'high';
  }

  private createStepEvidence(params: {
    execution: Execution;
    workItem: WorkItem;
    step: ExecutionStep;
    toolName: string;
    summary: string;
    output?: Record<string, unknown>;
    actorName: string;
    ts: string;
  }): Evidence {
    const evId = `EV-STEP-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex')}`;
    const ev: Evidence = {
      id: evId,
      type: '执行产物',
      title: `[${params.toolName}] ${params.step.title}`,
      summary: `${params.summary}${params.output ? `｜结构化输出键：${Object.keys(params.output).slice(0, 8).join(', ')}` : ''}`,
      sourceSystem: 'HAFlow Agent',
      sourceExternalId: `${params.execution.id}:${params.step.id}`,
      createdAt: params.ts,
      createdBy: params.actorName,
      relatedWorkItemId: params.workItem.id,
      relatedProjectId: params.workItem.projectId || undefined,
    };
    this.db.upsertEvidence(ev);
    const latestWi = this.db.getWorkItems().find((w) => w.id === params.workItem.id);
    if (latestWi && !latestWi.evidenceIds.includes(evId)) {
      this.db.upsertWorkItem({ ...latestWi, evidenceIds: [...latestWi.evidenceIds, evId], lastUpdatedAt: params.ts });
    }
    return ev;
  }

  public async executeStepTool(params: {
    execution: Execution;
    workItem: WorkItem;
    step: ExecutionStep;
    actorId: string;
    actorName: string;
    actorAuth?: AuthContext;
  }): Promise<ToolDispatchResult> {
    const startedAt = nowTimestamp();
    const startedPerf = performance.now();
    const attemptNo = (params.step.attemptCount || 0) + 1;
    const rawToolName = String(params.step.toolName || '').trim();
    const toolInput: Record<string, unknown> = {
      workItemId: params.workItem.id,
      projectId: params.workItem.projectId ?? null,
      stepId: params.step.id,
      stepTitle: params.step.title,
      ...(params.step.toolInput || {}),
    };

    const persistInvocation = (
      status: ExecutionStepInvocation['status'],
      opts: {
        summary: string;
        output?: Record<string, unknown>;
        evidenceId?: string;
        errorCode?: string;
        errorMessage?: string;
        executorStatus: ExecutionStep['executorStatus'];
      }
    ): ToolDispatchResult => {
      const completedAt = nowTimestamp();
      const durationMs = Math.max(1, Math.round(performance.now() - startedPerf));
      const inv: ExecutionStepInvocation = {
        id: `INV-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        executionId: params.execution.id,
        stepId: params.step.id,
        attemptNo,
        toolName: rawToolName || 'UNASSIGNED',
        toolInput,
        status,
        startedAt,
        completedAt,
        durationMs,
        output: opts.output,
        evidenceId: opts.evidenceId,
        errorCode: opts.errorCode,
        errorMessage: opts.errorMessage,
        actorId: params.actorId,
        actorName: params.actorName,
      };
      this.db.insertStepInvocation(inv);
      return { invocation: inv, status, durationMs, ...opts };
    };

    // 1. Block arbitrary shell/command execution attempts
    if (isForbiddenArbitraryCommandTool(rawToolName)) {
      const msg = `安全策略拦截：工具「${rawToolName}」属于禁止的无约束命令执行类别，严禁绕过白名单执行任意命令`;
      this.security.recordAudit({
        actorType: 'agent',
        actorId: params.execution.agentId,
        actorName: `${params.execution.agentId} (触发:${params.actorName})`,
        category: '权限变更',
        entityType: 'Execution',
        entityId: params.execution.id,
        action: '禁止无约束命令工具执行拦截',
        result: '拒绝',
        detail: `${msg}（步骤 ${params.step.id}）。`,
      });
      return persistInvocation('blocked_policy', {
        summary: msg,
        errorCode: 'FORBIDDEN_ARBITRARY_COMMAND',
        errorMessage: msg,
        executorStatus: 'blocked_policy',
      });
    }

    // 2. Fail-Closed executor check
    if (!rawToolName) {
      const msg = `步骤「${params.step.title}」未绑定已注册工具执行器，当前标记为等待执行器（禁止伪造完成）`;
      return persistInvocation('waiting_executor', { summary: msg, errorCode: 'EXECUTOR_NOT_CONFIGURED', errorMessage: msg, executorStatus: 'missing_executor' });
    }

    const adapter = this.getAdapter(rawToolName);
    if (!adapter) {
      const msg = `工具执行器「${rawToolName}」尚未注册到服务端白名单，当前标记为等待执行器（已注册白名单：${this.getWhitelistNames().join(', ')}）`;
      return persistInvocation('waiting_executor', { summary: msg, errorCode: 'EXECUTOR_NOT_CONFIGURED', errorMessage: msg, executorStatus: 'missing_executor' });
    }

    // 3. RBAC permission check
    if (params.actorAuth) {
      const missingPerms = adapter.requiredPermissions.filter((perm) => !this.security.hasPermission(params.actorAuth!, perm));
      if (missingPerms.length > 0) {
        const msg = `权限不足：调用工具适配器「${adapter.name}」需要权限 [${missingPerms.join(', ')}]，当前角色「${params.actorAuth.role.name}」未获授权`;
        this.security.recordAudit({
          actorType: 'human',
          actorId: params.actorAuth.user.id,
          actorName: params.actorAuth.user.name,
          category: '权限变更',
          entityType: 'Execution',
          entityId: params.execution.id,
          action: `工具适配器权限拦截 (${adapter.name})`,
          result: '拒绝',
          detail: msg,
        });
        return persistInvocation('permission_denied', { summary: msg, errorCode: 'TOOL_PERMISSION_DENIED', errorMessage: msg, executorStatus: 'blocked_policy' });
      }
    }

    // 4. Execute with AbortController timeout guard
    const requestedTimeout = Number(params.step.timeoutMs || adapter.defaultTimeoutMs || 15000);
    const timeoutMs = Math.min(60_000, Math.max(50, Number.isFinite(requestedTimeout) ? requestedTimeout : 15000));
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;

    try {
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error(`EXECUTION_TIMEOUT: 工具「${adapter.name}」执行超过 ${timeoutMs}ms 超时上限`));
        }, timeoutMs);
      });

      const runOutput = await Promise.race([
        adapter.execute({
          db: this.db,
          connectorManager: this.connectorManager,
          execution: params.execution,
          workItem: params.workItem,
          step: params.step,
          input: toolInput,
          actorId: params.actorId,
          actorName: params.actorName,
          actorAuth: params.actorAuth,
          signal: controller.signal,
        }),
        timeoutPromise,
      ]);

      if (timer) clearTimeout(timer);

      if (runOutput.status === 'waiting_executor') {
        return persistInvocation('waiting_executor', {
          summary: runOutput.summary,
          output: runOutput.output,
          errorCode: runOutput.errorCode || 'EXECUTOR_NOT_CONFIGURED',
          errorMessage: runOutput.errorMessage || runOutput.summary,
          executorStatus: runOutput.executorStatus || 'unconfigured_connector',
        });
      }
      if (runOutput.status === 'failed') {
        return persistInvocation('failed', {
          summary: runOutput.summary,
          output: runOutput.output,
          errorCode: runOutput.errorCode || 'TOOL_EXECUTION_FAILED',
          errorMessage: runOutput.errorMessage || runOutput.summary,
          executorStatus: runOutput.executorStatus || 'ready',
        });
      }

      const ev = this.createStepEvidence({
        execution: params.execution,
        workItem: params.workItem,
        step: params.step,
        toolName: adapter.name,
        summary: runOutput.summary,
        output: runOutput.output,
        actorName: `${params.execution.agentId} (${adapter.displayName})`,
        ts: nowTimestamp(),
      });
      return persistInvocation('succeeded', {
        summary: runOutput.summary,
        output: runOutput.output || { ok: true },
        evidenceId: ev.id,
        executorStatus: 'ready',
      });
    } catch (err) {
      if (timer) clearTimeout(timer);
      const rawMsg = err instanceof Error ? err.message : String(err);
      const isTimeout = rawMsg.includes('EXECUTION_TIMEOUT') || controller.signal.aborted;
      return persistInvocation(isTimeout ? 'timeout' : 'failed', {
        summary: rawMsg,
        errorCode: isTimeout ? 'EXECUTION_TIMEOUT' : 'TOOL_RUNTIME_EXCEPTION',
        errorMessage: rawMsg,
        executorStatus: 'ready',
      });
    }
  }

  private registerBuiltInAdapters() {
    this.registerAdapter({
      name: 'db.workitem.inspect',
      displayName: '工作事项数据库核查器',
      description: '从 SQLite 读取目标任务、所属项目、责任人、子任务与关联证据并输出客观基线核查结果',
      riskLevel: 'standard',
      requiredPermissions: ['workitem:read'],
      requiresExternalConnector: false,
      defaultTimeoutMs: 10_000,
      execute: async ({ db, workItem }) => {
        const latestWi = db.getWorkItems().find((w) => w.id === workItem.id);
        if (!latestWi) {
          return { status: 'failed', summary: `数据库中未找到工作事项 ${workItem.id}`, errorCode: 'WORKITEM_NOT_FOUND', errorMessage: `数据库中未找到工作事项 ${workItem.id}` };
        }
        const project = latestWi.projectId ? db.getProjects().find((p) => p.id === latestWi.projectId) : undefined;
        const owner = db.getUsers().find((u) => u.id === latestWi.ownerId);
        const evidenceList = db.getEvidence().filter((e) => e.relatedWorkItemId === latestWi.id || latestWi.evidenceIds.includes(e.id));
        const completedSubtasks = latestWi.subtasks.filter((s) => s.done).length;
        const output = {
          workItemId: latestWi.id, title: latestWi.title, status: latestWi.status, priority: latestWi.priority,
          ownerName: owner?.name || latestWi.ownerId, projectId: latestWi.projectId, projectName: project?.name || null,
          dateRange: `${latestWi.startDate} ~ ${latestWi.dueDate}`, subtaskTotal: latestWi.subtasks.length,
          subtaskCompleted: completedSubtasks, evidenceCount: evidenceList.length, acceptanceCriteriaLength: latestWi.acceptanceCriteria.length,
        };
        return {
          status: 'succeeded',
          summary: `已完成数据库基线核查：${latestWi.id}（责任人 ${output.ownerName}，项目 ${output.projectName || '无'}，子任务 ${completedSubtasks}/${latestWi.subtasks.length}，已有证据 ${evidenceList.length} 条）`,
          output,
        };
      },
    });

    this.registerAdapter({
      name: 'db.dependency.audit',
      displayName: '前置依赖与风险图谱审计器',
      description: '查询 SQLite 任务依赖关系表与风险告警表，核实上下游阻塞链路及未关闭风险',
      riskLevel: 'standard',
      requiredPermissions: ['workitem:read'],
      requiresExternalConnector: false,
      defaultTimeoutMs: 10_000,
      execute: async ({ db, workItem }) => {
        const allWis = db.getWorkItems();
        const deps = db.getDependencies();
        const upstream = deps.filter((d) => d.toWorkItemId === workItem.id).map((d) => {
          const src = allWis.find((w) => w.id === d.fromWorkItemId);
          return { dependencyId: d.id, fromWorkItemId: d.fromWorkItemId, type: d.type, status: src?.status || '未知', blocking: d.type === 'blocks' && src?.status !== '已完成' };
        });
        const downstream = deps.filter((d) => d.fromWorkItemId === workItem.id).map((d) => ({ dependencyId: d.id, toWorkItemId: d.toWorkItemId, type: d.type }));
        const activeRisks = db.getRiskAlerts().filter((r) => r.workItemId === workItem.id && r.status !== '已缓解');
        const activeBlockers = upstream.filter((u) => u.blocking);
        return {
          status: 'succeeded',
          summary: `依赖图谱审计完成：上游依赖 ${upstream.length} 项（阻塞中 ${activeBlockers.length} 项），下游影响 ${downstream.length} 项，关联活跃风险 ${activeRisks.length} 项`,
          output: {
            workItemId: workItem.id, upstreamCount: upstream.length, activeBlockerCount: activeBlockers.length,
            downstreamCount: downstream.length, activeRiskCount: activeRisks.length, upstream, downstream,
            activeRiskIds: activeRisks.map((r) => r.id),
          },
        };
      },
    });

    this.registerAdapter({
      name: 'db.signal.correlate',
      displayName: '多源信号关联检索器',
      description: '从 SQLite 信号表与证据表检索关联该任务及所属项目的原始多源信号与来源追踪号',
      riskLevel: 'standard',
      requiredPermissions: ['signal:read'],
      requiresExternalConnector: false,
      defaultTimeoutMs: 10_000,
      execute: async ({ db, workItem }) => {
        const relatedSignals = db.getSignals().filter(
          (s) => s.id === workItem.sourceSignalId || s.convertedWorkItemId === workItem.id || s.linkedWorkItemId === workItem.id || (workItem.projectId && s.linkedProjectId === workItem.projectId)
        );
        const sources = Array.from(new Set(relatedSignals.map((s) => s.sourceSystem)));
        return {
          status: 'succeeded',
          summary: `多源信号关联检索完成：命中 ${relatedSignals.length} 条真实数据库信号（来源：${sources.join('、') || workItem.sourceSystem}）`,
          output: {
            workItemId: workItem.id, correlatedSignalCount: relatedSignals.length, distinctSources: sources,
            signalIds: relatedSignals.map((s) => s.id), externalRefs: relatedSignals.map((s) => s.sourceExternalId),
          },
        };
      },
    });

    this.registerAdapter({
      name: 'db.workitem.update_subtask',
      displayName: '子任务状态落库更新器',
      description: '将当前执行步骤对应的工作事项子任务状态真实写入 SQLite 并校验落盘结果',
      riskLevel: 'standard',
      requiredPermissions: ['workitem:write'],
      requiresExternalConnector: false,
      defaultTimeoutMs: 10_000,
      execute: async ({ db, workItem, step }) => {
        const latestWi = db.getWorkItems().find((w) => w.id === workItem.id);
        if (!latestWi) {
          return { status: 'failed', summary: `未找到工作事项 ${workItem.id}`, errorCode: 'WORKITEM_NOT_FOUND', errorMessage: `未找到工作事项 ${workItem.id}` };
        }
        const ts = nowTimestamp();
        let matchedSubtaskId: string | null = null;
        const nextSubtasks = latestWi.subtasks.map((st) => {
          if (!matchedSubtaskId && (st.title === step.title || st.title === step.title.replace(/^\[重规划\]\s*/, '') || st.id === `st-${step.executionId}-${step.stepOrder}`)) {
            matchedSubtaskId = st.id;
            return { ...st, done: true, status: '已完成' as const };
          }
          return st;
        });
        db.upsertWorkItem({ ...latestWi, subtasks: nextSubtasks, lastUpdatedAt: ts });
        const doneCount = nextSubtasks.filter((s) => s.done).length;
        return {
          status: 'succeeded',
          summary: matchedSubtaskId
            ? `已真实更新子任务 ${matchedSubtaskId} 为「已完成」（总计 ${doneCount}/${nextSubtasks.length} 项完成）`
            : `已核验工作事项 ${latestWi.id} 子任务列表并同步落库时间戳（${doneCount}/${nextSubtasks.length} 项完成）`,
          output: { workItemId: latestWi.id, matchedSubtaskId, completedSubtasks: doneCount, totalSubtasks: nextSubtasks.length, updatedAt: ts },
        };
      },
    });

    this.registerAdapter({
      name: 'db.deliverable.generate',
      displayName: '交付物证据归档生成器',
      description: '汇总当前执行实例所有真实已完成的工具输出与 SQLite 证据链，生成可验收交付物清单',
      riskLevel: 'standard',
      requiredPermissions: ['workitem:write'],
      requiresExternalConnector: false,
      defaultTimeoutMs: 12_000,
      execute: async ({ db, execution, workItem }) => {
        const completedSteps = execution.steps.filter((s) => s.status === '已完成');
        const invocations = db.getStepInvocations(execution.id, 100).filter((i) => i.status === 'succeeded');
        const evidenceIds = Array.from(new Set([
          ...completedSteps.map((s) => s.evidenceId).filter((id): id is string => Boolean(id)),
          ...invocations.map((i) => i.evidenceId).filter((id): id is string => Boolean(id)),
        ]));
        return {
          status: 'succeeded',
          summary: `已汇总 ${completedSteps.length} 个已完成步骤与 ${evidenceIds.length} 条真实证据，生成可审计交付包供人工终审`,
          output: {
            executionId: execution.id, workItemId: workItem.id, acceptanceCriteria: workItem.acceptanceCriteria,
            verifiedStepCount: completedSteps.length, verifiedInvocationCount: invocations.length,
            linkedEvidenceIds: evidenceIds, generatedAt: nowTimestamp(),
          },
        };
      },
    });

    this.registerAdapter({
      name: 'connector.writeback',
      displayName: '外部业务系统状态回写器',
      description: '通过已配置的真实企业连接器向外部系统回写任务状态；未配置真实端点或生产凭据时进入等待执行器状态，严禁伪造成功',
      riskLevel: 'high',
      requiredPermissions: ['connector:manage'],
      requiresExternalConnector: true,
      defaultTimeoutMs: 15_000,
      execute: async ({ db, connectorManager, workItem, input, actorId, actorName }) => {
        const connectorId = String(input.connectorId || '').trim();
        const target = resolveExternalConnectorTarget(db, connectorId);
        if (!connectorManager || !target) {
          const msg = connectorId
            ? `未找到外部连接器「${connectorId}」，步骤进入等待执行器状态（禁止伪造回写成功）`
            : '当前未配置可用外部连接器，步骤进入等待执行器状态（禁止伪造回写成功）';
          return { status: 'waiting_executor', summary: msg, errorCode: 'EXECUTOR_NOT_CONFIGURED', errorMessage: msg, executorStatus: 'unconfigured_connector', output: { connectorId: connectorId || null, configured: false } };
        }
        const res = await connectorManager.writebackStatus({
          connectorId: target.id, entityId: workItem.id, status: String(input.status || workItem.status),
          summary: String(input.summary || `${workItem.title} 状态同步`), actorId, actorName,
        });
        return mapConnectorDeliveryResult(
          target.id, res, 'EXTERNAL_WRITEBACK_FAILED',
          `外部连接器「${target.name}」回写失败：${res.message || '外部系统未确认接收'}`,
          '外部系统返回 delivered=false',
          `外部连接器「${target.name}」回写成功（${res.protocolUsed}，已获外部系统确认）`
        );
      },
    });

    this.registerAdapter({
      name: 'connector.notify',
      displayName: '外部企业消息通知发送器',
      description: '通过已配置的钉钉/飞书/企微/Webhook 连接器发送真实外部消息；未配置真实凭据时标记为等待执行器',
      riskLevel: 'high',
      requiredPermissions: ['connector:manage'],
      requiresExternalConnector: true,
      defaultTimeoutMs: 15_000,
      execute: async ({ db, connectorManager, workItem, input, actorId, actorName }) => {
        const connectorId = String(input.connectorId || '').trim();
        const target = resolveExternalConnectorTarget(db, connectorId);
        if (!connectorManager || !target) {
          const msg = `外部消息通知连接器未配置（${connectorId || '默认通道'}），步骤进入等待执行器状态（禁止伪造发送成功）`;
          return { status: 'waiting_executor', summary: msg, errorCode: 'EXECUTOR_NOT_CONFIGURED', errorMessage: msg, executorStatus: 'unconfigured_connector', output: { connectorId: connectorId || null, configured: false } };
        }
        const res = await connectorManager.sendOutboundMessage({
          connectorId: target.id, entityId: workItem.id, title: String(input.title || `任务执行通知：${workItem.title}`),
          status: String(input.status || workItem.status), summary: String(input.summary || `任务 ${workItem.id} 执行进度通知`),
          recipient: input.recipient ? String(input.recipient) : undefined, actorId, actorName,
        });
        return mapConnectorDeliveryResult(
          target.id, res, 'EXTERNAL_NOTIFY_FAILED',
          `外部通知发送失败：${res.message || '外部通道返回 delivered=false'}`,
          '外部通道未确认送达',
          `外部通知已通过「${target.name}」真实送达并获确认（${res.protocolUsed}）`
        );
      },
    });
  }
}
