import {
  Approval,
  RiskAlert,
  Signal,
  Source,
  TransactionRecord,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNode,
  WorkflowRun,
  WorkflowRunNodeLog,
} from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { SecurityService } from '../security/auditAndRbac';
import { FieldCollectionSkill } from '../skills/fieldCollectionSkill';
import { getConnectorAdapter, listConnectorAdapters } from './adapters/vendorAdapters';
import {
  AdapterCredentialCheck,
  OutboundDispatchPayload,
  OutboundHttpRequest,
  WebhookVerificationResult,
} from './adapters/types';
import { executeFieldMapping, TransactionManager } from './mappingAndTransaction';
import { evaluateOutboundUrlPolicy, OutboundUrlPolicyResult } from './urlPolicy';
import { evaluateConditionConfig, validateWorkflowDefinition } from './workflowValidator';

export class WebhookSignatureError extends Error {
  public readonly statusCode = 401;
  public readonly algorithm: string;
  constructor(message: string, algorithm: string) {
    super(message);
    this.name = 'WebhookSignatureError';
    this.algorithm = algorithm;
  }
}

export interface ConnectorDispatchResult {
  delivered: boolean;
  productionVerified: boolean;
  mode: 'live_http' | 'external_env_required' | 'url_blocked' | 'error';
  connectorId: string;
  connectorCode: string;
  connectorName: string;
  protocolUsed: string;
  authSchemeUsed: string;
  vendorCode?: string | number;
  externalReceiptId?: string;
  latencyMs: number;
  missingEnvVars?: string[];
  urlPolicy?: OutboundUrlPolicyResult;
  requestPreview?: {
    method: string;
    url: string;
    headerKeys: string[];
  };
  message: string;
}

export interface ConnectorDiagnosticItem {
  id: string;
  code: string;
  name: string;
  vendor: string;
  protocol: string;
  authScheme: string;
  isIntranetSystem: boolean;
  connectionStatus: Source['connectionStatus'];
  credentialCheck: AdapterCredentialCheck;
  urlPolicy: OutboundUrlPolicyResult;
  syncSuccessRate: number;
  syncedEventCount: number;
  failedEventCount: number;
  lastSyncAt: string;
  recentSyncLogs: Source['recentSyncLogs'];
}

export class ConnectorManager {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly db: HAFlowDatabase,
    private readonly fieldCollection: FieldCollectionSkill,
    private readonly txManager: TransactionManager,
    private readonly security: SecurityService,
    options?: { fetchImpl?: typeof fetch }
  ) {
    this.fetchImpl = options?.fetchImpl || globalThis.fetch.bind(globalThis);
  }

  public getDiagnostics(allowlistOverride?: string[]): ConnectorDiagnosticItem[] {
    const sources = this.db.getSources();
    return sources.map((source) => {
      const adapter = getConnectorAdapter(source.code || source.id);
      const cred = adapter
        ? adapter.checkCredentials(source)
        : {
            ready: false,
            productionVerified: false,
            missingEnvVars: source.requiredEnvVars || [],
            hasWebhookSecret: false,
            authScheme: '未注册适配器',
            detail: '未找到对应厂商适配器',
          };
      const effectiveUrl = this.resolveEffectiveEndpoint(source);
      const urlPolicy = evaluateOutboundUrlPolicy(effectiveUrl, allowlistOverride);
      return {
        id: source.id,
        code: source.code || source.id,
        name: source.name,
        vendor: source.vendor,
        protocol: source.protocol || adapter?.defaultProtocol || 'REST API',
        authScheme: adapter?.authScheme || '未定义',
        isIntranetSystem: adapter?.isIntranetSystem ?? false,
        connectionStatus: cred.productionVerified ? '已连接' : cred.ready ? '待配置' : '待配置外部凭据',
        credentialCheck: cred,
        urlPolicy,
        syncSuccessRate: source.syncSuccessRate,
        syncedEventCount: source.syncedEventCount,
        failedEventCount: source.failedEventCount,
        lastSyncAt: source.lastSyncAt,
        recentSyncLogs: source.recentSyncLogs,
      };
    });
  }

  public listSupportedAdapters() {
    return listConnectorAdapters().map((a) => ({
      code: a.code,
      sourceId: a.sourceId,
      vendorName: a.vendorName,
      defaultProtocol: a.defaultProtocol,
      authScheme: a.authScheme,
      requiredEnvVars: a.requiredEnvVars,
      webhookSecretEnvVar: a.webhookSecretEnvVar,
      isIntranetSystem: a.isIntranetSystem,
    }));
  }

  public async ingestWebhook(params: {
    connectorCode: string;
    payload: Record<string, unknown>;
    rawBody?: string;
    headers?: Record<string, string | string[] | undefined>;
    query?: Record<string, string | string[] | undefined>;
    idempotencyKey?: string;
    requireVerifiedSignature?: boolean;
    actorId: string;
    actorName: string;
  }): Promise<{
    signal: Signal;
    mapped: Record<string, unknown>;
    externalPrimaryKey: string;
    deduplicated: boolean;
    signatureVerification: WebhookVerificationResult;
  }> {
    const source = this.db
      .getSources()
      .find((s) => s.code === params.connectorCode || s.id === params.connectorCode);
    if (!source) {
      throw new Error(`未找到连接器 ${params.connectorCode}`);
    }
    const adapter = getConnectorAdapter(source.code || source.id);
    if (!adapter) {
      throw new Error(`连接器 ${source.name} 缺少厂商适配器实现`);
    }

    const started = Date.now();
    const rawBody = params.rawBody ?? JSON.stringify(params.payload);

    // 1. Vendor-specific Webhook cryptographic signature verification
    const sigCheck = adapter.verifyWebhookSignature({
      headers: params.headers || {},
      query: params.query || {},
      rawBody,
      payload: params.payload,
    });
    if (!sigCheck.valid || (params.requireVerifiedSignature && sigCheck.mode !== 'verified')) {
      const rejectReason = !sigCheck.valid
        ? sigCheck.reason
        : `匿名入站 Webhook 必须配置 ${adapter.webhookSecretEnvVar} 并通过 ${sigCheck.algorithm} 加密验签`;
      this.recordConnectorRun(source, '失败', 0, Date.now() - started, `Webhook 验签拒绝：${rejectReason}`);
      this.security.recordAudit({
        actorType: 'system',
        actorId: params.actorId,
        actorName: params.actorName,
        category: '系统集成',
        entityType: 'Source',
        entityId: source.id,
        action: `${source.name} Webhook 验签失败`,
        result: '拒绝',
        detail: `${rejectReason}（算法：${sigCheck.algorithm}）`,
      });
      throw new WebhookSignatureError(rejectReason, sigCheck.algorithm);
    }

    // 2. Field Mapping & Validation
    const mapping = executeFieldMapping(params.payload, source.fieldMappings);
    if (!mapping.success) {
      this.recordConnectorRun(
        source,
        '失败',
        0,
        Date.now() - started,
        `字段映射失败：${mapping.errors.join('；')}`
      );
      throw new Error(`入站字段映射校验失败：${mapping.errors.join('；')}`);
    }

    // 3. Preserve External Primary Key verbatim
    const externalPrimaryKey = adapter.extractExternalPrimaryKey(params.payload, mapping.mapped);
    if (!externalPrimaryKey) {
      const msg = `${source.name} 入站事件缺少外部业务主键 (sourceExternalId)，拒绝生成无法追溯的信号`;
      this.recordConnectorRun(source, '失败', 0, Date.now() - started, msg);
      throw new Error(msg);
    }

    // 4. Atomic Idempotent Ingestion
    const idemKey = params.idempotencyKey || `${adapter.code}:inbound:${externalPrimaryKey}`;

    const txRes = await this.txManager.executeIdempotent({
      idempotencyKey: idemKey,
      operation: `connector.${adapter.code}.webhook.ingest`,
      sourceSystem: source.name,
      targetSystem: 'HAFlow Inbox',
      entityType: 'Signal',
      entityId: externalPrimaryKey,
      actorId: params.actorId,
      actorName: params.actorName,
      action: async () => {
        const signal = this.fieldCollection.ingestSignal({
          sourceId: source.id,
          sourceSystem: source.name,
          sourceExternalId: externalPrimaryKey,
          title: String(mapping.mapped.title || `${source.name} 入站工作信号`),
          rawContent: String(mapping.mapped.rawContent || rawBody),
          actorId: params.actorId,
          actorName: params.actorName,
        });
        this.recordConnectorRun(
          source,
          sigCheck.mode === 'verified' ? '成功' : '沙箱验证',
          1,
          Date.now() - started,
          `[${adapter.code}] 通过 ${source.protocol} 接收事件（外部主键 ${externalPrimaryKey}，验签：${sigCheck.mode}），生成信号 ${signal.id}`
        );
        return { signal, mapped: mapping.mapped, externalPrimaryKey };
      },
    });

    return {
      ...txRes.result,
      deduplicated: txRes.deduplicated,
      signatureVerification: sigCheck,
    };
  }

  public async sendOutboundMessage(params: {
    connectorId: string;
    entityId: string;
    title?: string;
    status: string;
    summary: string;
    recipient?: string;
    idempotencyKey?: string;
    actorId: string;
    actorName: string;
    allowlistOverride?: string[];
    simulateFailure?: boolean;
  }): Promise<ConnectorDispatchResult> {
    return this.dispatchOutbound({
      ...params,
      kind: 'reminder_message',
    });
  }

  public async writebackStatus(params: {
    connectorId: string;
    entityId: string;
    status: string;
    summary: string;
    idempotencyKey?: string;
    actorId: string;
    actorName: string;
    allowlistOverride?: string[];
    simulateFailure?: boolean;
  }): Promise<ConnectorDispatchResult> {
    return this.dispatchOutbound({
      ...params,
      kind: 'status_writeback',
    });
  }

  private async dispatchOutbound(params: {
    kind: OutboundDispatchPayload['kind'];
    connectorId: string;
    entityId: string;
    title?: string;
    status: string;
    summary: string;
    recipient?: string;
    idempotencyKey?: string;
    actorId: string;
    actorName: string;
    allowlistOverride?: string[];
    simulateFailure?: boolean;
  }): Promise<ConnectorDispatchResult> {
    const source = this.db
      .getSources()
      .find((s) => s.id === params.connectorId || s.code === params.connectorId);
    if (!source) throw new Error(`未找到目标连接器 ${params.connectorId}`);

    const adapter = getConnectorAdapter(source.code || source.id);
    if (!adapter) throw new Error(`目标连接器 ${source.name} 缺少厂商适配器`);

    const started = Date.now();
    const idemKey =
      params.idempotencyKey || `${params.kind}:${adapter.code}:${params.entityId}:${params.status}`;

    const outboundPayload: OutboundDispatchPayload = {
      kind: params.kind,
      entityId: params.entityId,
      title: params.title,
      status: params.status,
      summary: params.summary,
      recipient: params.recipient,
      idempotencyKey: idemKey,
    };

    const execResult = await this.txManager.executeIdempotent<ConnectorDispatchResult>({
      idempotencyKey: idemKey,
      operation: `connector.${adapter.code}.${params.kind}`,
      sourceSystem: 'HAFlow',
      targetSystem: source.name,
      entityType: 'WorkItem',
      entityId: params.entityId,
      maxRetries: 2,
      actorId: params.actorId,
      actorName: params.actorName,
      action: async () => {
        if (params.simulateFailure) {
          throw new Error(`模拟目标系统 ${source.name} 返回 503 Service Unavailable`);
        }

        const outboundReq: OutboundHttpRequest = adapter.buildOutboundRequest(outboundPayload, source);
        const credCheck = adapter.checkCredentials(source);
        const urlPolicy = evaluateOutboundUrlPolicy(outboundReq.url, params.allowlistOverride);

        // 1. Honest external credentials boundary: NEVER fake live delivery without credentials
        if (!credCheck.ready) {
          const latencyMs = Date.now() - started;
          const msg = `连接器「${source.name}」[${outboundReq.protocolUsed}] 报文已按厂商规范构造，但生产凭据未配置（缺失：${credCheck.missingEnvVars.join(', ')}），生产连接尚未验证，未伪造外发成功。`;
          this.recordConnectorRun(source, '沙箱验证', 0, latencyMs, msg, '待配置外部凭据');
          return {
            delivered: false,
            productionVerified: false,
            mode: 'external_env_required',
            connectorId: source.id,
            connectorCode: adapter.code,
            connectorName: source.name,
            protocolUsed: outboundReq.protocolUsed,
            authSchemeUsed: outboundReq.authSchemeUsed,
            latencyMs,
            missingEnvVars: credCheck.missingEnvVars,
            urlPolicy,
            requestPreview: {
              method: outboundReq.method,
              url: outboundReq.url.split('?')[0],
              headerKeys: Object.keys(outboundReq.headers),
            },
            message: msg,
          };
        }

        // 2. Enterprise Intranet Allowlist & SSRF Policy check
        if (!urlPolicy.allowed) {
          const latencyMs = Date.now() - started;
          const msg = `出站地址安全策略拦截（${source.name}）：${urlPolicy.reason}`;
          this.recordConnectorRun(source, '失败', 0, latencyMs, msg, '同步异常');
          this.security.recordAudit({
            actorType: 'system',
            actorId: params.actorId,
            actorName: params.actorName,
            category: '系统集成',
            entityType: 'Source',
            entityId: source.id,
            action: '出站地址白名单拦截',
            result: '拒绝',
            detail: msg,
          });
          return {
            delivered: false,
            productionVerified: false,
            mode: 'url_blocked',
            connectorId: source.id,
            connectorCode: adapter.code,
            connectorName: source.name,
            protocolUsed: outboundReq.protocolUsed,
            authSchemeUsed: outboundReq.authSchemeUsed,
            latencyMs,
            urlPolicy,
            message: msg,
          };
        }

        if (urlPolicy.targetType === 'jdbc') {
          const latencyMs = Date.now() - started;
          const msg = `连接器「${source.name}」当前端点为 JDBC 连接串，请配置 REST 回写端点或外部 JDBC 代理后执行实时写入。`;
          this.recordConnectorRun(source, '沙箱验证', 0, latencyMs, msg);
          return {
            delivered: false,
            productionVerified: false,
            mode: 'external_env_required',
            connectorId: source.id,
            connectorCode: adapter.code,
            connectorName: source.name,
            protocolUsed: outboundReq.protocolUsed,
            authSchemeUsed: outboundReq.authSchemeUsed,
            latencyMs,
            urlPolicy,
            message: msg,
          };
        }

        // 3. Real HTTP Dispatch with vendor-specific headers & payload
        const resp = await this.fetchImpl(outboundReq.url, {
          method: outboundReq.method,
          headers: outboundReq.headers,
          body: outboundReq.body,
        });
        const rawRespBody = await resp.text().catch(() => '');
        const latencyMs = Date.now() - started;

        // 4. Vendor-specific business response parsing (catches HTTP 200 + business errcode != 0)
        const parsed = adapter.parseOutboundResponse(resp.status, rawRespBody);
        if (!parsed.ok) {
          this.recordConnectorRun(source, '失败', 0, latencyMs, parsed.message, '同步异常');
          throw new Error(parsed.message);
        }

        const successMsg = `已实时发送至 ${source.name} [${outboundReq.protocolUsed}]（${parsed.message}，通道：${urlPolicy.targetType}）`;
        this.recordConnectorRun(source, '成功', 1, latencyMs, successMsg, '已连接');
        this.security.recordAudit({
          actorType: 'system',
          actorId: params.actorId,
          actorName: params.actorName,
          category: '系统集成',
          entityType: 'Source',
          entityId: source.id,
          action: params.kind === 'reminder_message' ? '外部消息实时发送成功' : '外部状态实时回写成功',
          result: '成功',
          detail: successMsg,
          sourceRef: params.entityId,
        });

        return {
          delivered: true,
          productionVerified: true,
          mode: 'live_http',
          connectorId: source.id,
          connectorCode: adapter.code,
          connectorName: source.name,
          protocolUsed: outboundReq.protocolUsed,
          authSchemeUsed: outboundReq.authSchemeUsed,
          vendorCode: parsed.vendorCode,
          externalReceiptId: parsed.externalReceiptId,
          latencyMs,
          urlPolicy,
          requestPreview: {
            method: outboundReq.method,
            url: outboundReq.url.split('?')[0],
            headerKeys: Object.keys(outboundReq.headers),
          },
          message: successMsg,
        };
      },
      compensate: async (err, txCtx) => {
        const actionsTaken: string[] = [];
        const affectedEntityIds: string[] = [source.id, params.entityId];

        // 1. Real SQLite mutation: transition connector source state to '同步异常' and record failed run
        this.recordConnectorRun(
          source,
          '失败',
          0,
          Date.now() - started,
          `重试耗尽触发真实补偿（事务 ${txCtx.txId}）：${err.message}`,
          '同步异常'
        );
        actionsTaken.push(`将连接器 ${source.name}(${source.id}) 同步状态更新为「同步异常」并落盘失败运行记录`);

        // 2. Real SQLite mutation: persist compensation evidence linked to entity
        const evidenceId = `ev-comp-${txCtx.txId}`;
        const existingWorkItem = this.db.getWorkItems().find((w) => w.id === params.entityId);
        this.db.upsertEvidence({
          id: evidenceId,
          type: '系统日志',
          title: `跨系统外发失败补偿凭证：${source.name} (${params.entityId})`,
          summary: `事务 ${txCtx.txId}（操作 ${txCtx.operation}）经 ${txCtx.attempts} 次尝试仍未送达外部系统，已回退连接器同步状态并登记待补推凭证。原异常：${err.message}`,
          sourceSystem: source.name,
          sourceExternalId: txCtx.txId,
          createdAt: nowTimestamp(),
          createdBy: params.actorName,
          relatedWorkItemId: existingWorkItem?.id,
          relatedProjectId: existingWorkItem?.projectId ?? undefined,
        });
        actionsTaken.push(`落盘补偿审计凭证 ${evidenceId}`);

        // 3. Real SQLite mutation: create high-priority risk alert for manual/scheduled re-push if WorkItem exists
        let riskId: string | undefined;
        if (existingWorkItem) {
          riskId = `risk-sync-${txCtx.txId}`;
          this.db.upsertRiskAlert({
            id: riskId,
            workItemId: existingWorkItem.id,
            riskType: '执行失败',
            severity: '中',
            title: `外部系统状态回写失败（已补偿登记）：${source.name}`,
            reason: `任务 ${existingWorkItem.title} 向 ${source.name} 执行 ${params.kind} 失败（${err.message}），已触发补偿并标记待补推。`,
            aiSuggestion: `请检查连接器「${source.name}」连通性后，使用原幂等键 ${txCtx.idempotencyKey} 重新推送状态。`,
            detectedAt: nowTimestamp(),
            status: '待处理',
            actionsTaken: [],
          });
          affectedEntityIds.push(riskId);
          actionsTaken.push(`为任务 ${existingWorkItem.id} 创建同步失败风险告警 ${riskId}`);
        }

        // 4. Verify persisted SQLite mutations before claiming rollback succeeded
        const verifiedSource = this.db.getSources().find((s) => s.id === source.id);
        const verifiedEvidence = this.db.getEvidence().find((e) => e.id === evidenceId);
        const verifiedRisk = riskId ? this.db.getRiskAlerts().some((r) => r.id === riskId) : true;
        const verified =
          Boolean(verifiedSource && verifiedSource.connectionStatus === '同步异常') &&
          Boolean(verifiedEvidence) &&
          verifiedRisk;

        return {
          executed: true,
          verified,
          summary: `已完成 ${source.name} 外发失败真实补偿（更新连接器状态为同步异常、写入凭证 ${evidenceId}${riskId ? ` 及告警 ${riskId}` : ''}），本地与外部状态已对齐待补推`,
          actionsTaken,
          affectedEntityIds,
          evidenceId,
          error: verified ? undefined : '补偿后落盘校验未通过（SQLite 状态核验不一致）',
        };
      },
    });

    return execResult.result;
  }

  private resolveEffectiveEndpoint(source: Source): string {
    switch (source.code) {
      case 'dingtalk':
        return process.env.DINGTALK_WEBHOOK_URL || source.endpoint;
      case 'feishu':
        return process.env.FEISHU_WEBHOOK_URL || source.endpoint;
      case 'wecom':
        return process.env.WECOM_WEBHOOK_URL || source.endpoint;
      case 'sap':
        return process.env.SAP_ODATA_URL || source.endpoint;
      case 'yonyou':
        return process.env.YONYOU_API_URL || source.endpoint;
      case 'kingdee':
        return process.env.KINGDEE_API_URL || source.endpoint;
      case 'weaver-oa':
        return process.env.WEAVER_OA_URL || source.endpoint;
      case 'tencent-meeting':
        return process.env.TENCENT_MEETING_API_URL || source.endpoint;
      default:
        return source.endpoint;
    }
  }

  private recordConnectorRun(
    source: Source,
    status: '成功' | '失败' | '沙箱验证',
    eventsFetched: number,
    latencyMs: number,
    message: string,
    overrideConnectionStatus?: Source['connectionStatus']
  ) {
    const latest = this.db.getSources().find((s) => s.id === source.id) || source;
    const ts = nowTimestamp();
    const synced = latest.syncedEventCount + (status === '失败' ? 0 : eventsFetched);
    const failed = latest.failedEventCount + (status === '失败' ? 1 : 0);
    const total = Math.max(synced + failed, 1);
    const rate = Number(((synced / total) * 100).toFixed(1));
    const avgLatency = Math.round(((latest.avgLatencyMs || 120) * 4 + latencyMs) / 5);

    this.db.upsertSource({
      ...latest,
      connectionStatus: overrideConnectionStatus ?? latest.connectionStatus,
      lastSyncAt: ts,
      syncedEventCount: synced,
      failedEventCount: failed,
      syncSuccessRate: rate,
      avgLatencyMs: avgLatency,
      recentSyncLogs: [
        { id: `sl-${Date.now()}-${Math.floor(Math.random() * 100)}`, timestamp: ts, status, eventsFetched, latencyMs, message },
        ...latest.recentSyncLogs,
      ].slice(0, 25),
    });
  }
}

interface WorkflowExecutionContext {
  currentData: Record<string, unknown>;
  sideEffects: {
    createdSignalId?: string;
    createdRiskAlertIds: string[];
  };
  visitedNodeIds: string[];
  startedMs: number;
  idempotencyKey: string;
  simulateTargetFailure: boolean;
  initiatorId: string;
  initiatorName: string;
}

export class WorkflowEngine {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly connectorManager: ConnectorManager,
    private readonly security: SecurityService
  ) {}

  public saveWorkflow(
    input: Omit<WorkflowDefinition, 'id' | 'version' | 'updatedAt' | 'edges'> & {
      id?: string;
      edges?: WorkflowEdge[];
    },
    actorId: string,
    actorName: string
  ): WorkflowDefinition {
    const validation = validateWorkflowDefinition(
      {
        name: input.name,
        sourceConnectorId: input.sourceConnectorId,
        targetConnectorId: input.targetConnectorId,
        nodes: input.nodes,
        edges: input.edges || [],
      },
      this.db.getSources()
    );
    if (!validation.valid) {
      throw new Error(`工作流配置校验失败：${validation.errors.join('；')}`);
    }

    const existing = input.id ? this.db.getWorkflows().find((w) => w.id === input.id) : undefined;
    const id = existing?.id || `WF-${String(this.db.getWorkflows().length + 1).padStart(3, '0')}`;
    const wf: WorkflowDefinition = {
      ...input,
      id,
      edges: validation.normalizedEdges,
      version: existing ? existing.version + 1 : 1,
      updatedAt: nowTimestamp(),
      createdBy: existing?.createdBy || actorId,
    };
    this.db.upsertWorkflow(wf);
    this.security.recordAudit({
      actorType: 'human',
      actorId,
      actorName,
      category: '系统集成',
      entityType: 'Workflow',
      entityId: wf.id,
      action: existing ? '更新低代码集成流程' : '创建低代码集成流程',
      result: '成功',
      detail: `流程「${wf.name}」保存为 v${wf.version}，包含 ${wf.nodes.length} 个编排节点、${wf.edges.length} 条关系连线。`,
    });
    return wf;
  }

  public publishWorkflow(workflowId: string, actorId: string, actorName: string): WorkflowDefinition {
    const wf = this.db.getWorkflows().find((w) => w.id === workflowId);
    if (!wf) throw new Error(`未找到流程 ${workflowId}`);

    const validation = validateWorkflowDefinition(wf, this.db.getSources());
    if (!validation.valid) {
      throw new Error(`流程校验未通过，无法发布：${validation.errors.join('；')}`);
    }

    const updated: WorkflowDefinition = {
      ...wf,
      edges: validation.normalizedEdges,
      status: '已发布',
      updatedAt: nowTimestamp(),
    };
    this.db.upsertWorkflow(updated);
    this.security.recordAudit({
      actorType: 'human',
      actorId,
      actorName,
      category: '系统集成',
      entityType: 'Workflow',
      entityId: wf.id,
      action: '发布低代码集成流程',
      result: '成功',
      detail: `流程「${wf.name}」(v${wf.version}) 已通过图谱与参数校验并发布上线。`,
    });
    return updated;
  }

  public pauseWorkflow(workflowId: string, actorId: string, actorName: string): WorkflowDefinition {
    const wf = this.db.getWorkflows().find((w) => w.id === workflowId);
    if (!wf) throw new Error(`未找到流程 ${workflowId}`);

    const updated: WorkflowDefinition = { ...wf, status: '已暂停', updatedAt: nowTimestamp() };
    this.db.upsertWorkflow(updated);
    this.security.recordAudit({
      actorType: 'human',
      actorId,
      actorName,
      category: '系统集成',
      entityType: 'Workflow',
      entityId: wf.id,
      action: '暂停低代码集成流程',
      result: '成功',
      detail: `流程「${wf.name}」(v${wf.version}) 已暂停，禁止触发新的运行实例。`,
    });
    return updated;
  }

  public resumeWorkflow(workflowId: string, actorId: string, actorName: string): WorkflowDefinition {
    const wf = this.db.getWorkflows().find((w) => w.id === workflowId);
    if (!wf) throw new Error(`未找到流程 ${workflowId}`);

    const validation = validateWorkflowDefinition(wf, this.db.getSources());
    if (!validation.valid) {
      throw new Error(`流程校验未通过，无法恢复发布：${validation.errors.join('；')}`);
    }

    const updated: WorkflowDefinition = {
      ...wf,
      edges: validation.normalizedEdges,
      status: '已发布',
      updatedAt: nowTimestamp(),
    };
    this.db.upsertWorkflow(updated);
    this.security.recordAudit({
      actorType: 'human',
      actorId,
      actorName,
      category: '系统集成',
      entityType: 'Workflow',
      entityId: wf.id,
      action: '恢复低代码集成流程',
      result: '成功',
      detail: `流程「${wf.name}」(v${wf.version}) 已恢复为已发布状态。`,
    });
    return updated;
  }

  public async executeWorkflow(params: {
    workflowId: string;
    inputPayload: Record<string, unknown>;
    idempotencyKey?: string;
    simulateTargetFailure?: boolean;
    actorId: string;
    actorName: string;
  }): Promise<WorkflowRun> {
    const wf = this.db.getWorkflows().find((w) => w.id === params.workflowId);
    if (!wf) throw new Error(`未找到流程 ${params.workflowId}`);
    if (wf.status === '已暂停' || wf.status === '已停用') {
      throw new Error(`流程「${wf.name}」当前状态为「${wf.status}」，已禁止运行，请先恢复发布`);
    }

    const validation = validateWorkflowDefinition(wf, this.db.getSources());
    if (!validation.valid) {
      throw new Error(`工作流定义校验失败，无法运行：${validation.errors.join('；')}`);
    }

    const normalizedWf: WorkflowDefinition = { ...wf, edges: validation.normalizedEdges };
    const triggerNode = normalizedWf.nodes.find((n) => n.type === 'trigger');
    if (!triggerNode) {
      throw new Error('工作流缺少触发器入口节点 (type="trigger")');
    }

    const runId = `WFR-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`;
    const startedMs = Date.now();
    const startedAt = nowTimestamp();
    const idemKey = params.idempotencyKey || `wfrun:${wf.id}:${Date.now()}`;

    const ctx: WorkflowExecutionContext = {
      currentData: { ...params.inputPayload },
      sideEffects: { createdRiskAlertIds: [] },
      visitedNodeIds: [],
      startedMs,
      idempotencyKey: idemKey,
      simulateTargetFailure: Boolean(params.simulateTargetFailure),
      initiatorId: params.actorId,
      initiatorName: params.actorName,
    };

    const run: WorkflowRun = {
      id: runId,
      workflowId: normalizedWf.id,
      workflowName: normalizedWf.name,
      status: '成功',
      startedAt,
      completedAt: startedAt,
      durationMs: 0,
      idempotencyKey: idemKey,
      inputPayload: params.inputPayload,
      outputPayload: ctx.currentData,
      nodeLogs: [],
    };

    return this.executeGraphFromNode({
      wf: normalizedWf,
      run,
      ctx,
      startNodeId: triggerNode.id,
      actorId: params.actorId,
      actorName: params.actorName,
      auditAction: `运行低代码流程 (${run.id})`,
    });
  }

  public async resolveWorkflowApproval(params: {
    runId: string;
    approved: boolean;
    comment?: string;
    actorId: string;
    actorName: string;
    actorRoleCode: string;
  }): Promise<WorkflowRun> {
    const existingRun = this.db.getWorkflowRuns(200).find((r) => r.id === params.runId);
    if (!existingRun) {
      throw new Error(`未找到工作流运行记录 ${params.runId}`);
    }
    if (existingRun.status !== '等待审批' || !existingRun.pendingNodeId) {
      throw new Error(`工作流运行记录 ${params.runId} 当前状态为「${existingRun.status}」，不处于待审批挂起状态`);
    }

    const wf = this.db.getWorkflows().find((w) => w.id === existingRun.workflowId);
    if (!wf) {
      throw new Error(`未找到关联工作流 ${existingRun.workflowId}`);
    }
    const validation = validateWorkflowDefinition(wf, this.db.getSources());
    const normalizedWf: WorkflowDefinition = { ...wf, edges: validation.normalizedEdges };

    const approvalNode = normalizedWf.nodes.find((n) => n.id === existingRun.pendingNodeId);
    if (!approvalNode) {
      throw new Error(`未找到挂起的审批节点 ${existingRun.pendingNodeId}`);
    }

    const requiredRole = String(approvalNode.config.approverRole || 'DEPT_LEAD');
    const designatedApproverId = approvalNode.config.approverId ? String(approvalNode.config.approverId) : undefined;
    const isAuthorized =
      params.actorRoleCode === 'EXECUTIVE' ||
      params.actorRoleCode === requiredRole ||
      (designatedApproverId !== undefined && params.actorId === designatedApproverId);

    if (!isAuthorized) {
      this.security.recordAudit({
        actorType: 'human',
        actorId: params.actorId,
        actorName: params.actorName,
        category: '审批验收',
        entityType: 'Workflow',
        entityId: wf.id,
        action: `工作流审批越权拦截 (${existingRun.id})`,
        result: '拒绝',
        detail: `审批节点「${approvalNode.label}」要求角色 ${requiredRole}，当前角色 ${params.actorRoleCode} 无权审批。`,
      });
      throw new Error(`权限不足：审批节点「${approvalNode.label}」要求角色 ${requiredRole} 或企业管理者权限`);
    }

    // Update persisted Approval entity in SQLite
    const approvalId = existingRun.pendingApprovalId;
    if (approvalId) {
      const existingAp = this.db.getApprovals().find((a) => a.id === approvalId);
      if (existingAp) {
        this.db.upsertApproval({
          ...existingAp,
          approverId: params.actorId,
          status: params.approved ? '已批准' : '已驳回',
          decidedAt: nowTimestamp(),
          comment: params.comment || (params.approved ? '批准继续执行' : '审批驳回'),
        });
      }
    }

    const savedCtx = this.db.getWorkflowRunContext(existingRun.id) as unknown as WorkflowExecutionContext | null;
    const ctx: WorkflowExecutionContext = savedCtx || {
      currentData: { ...(existingRun.outputPayload || existingRun.inputPayload) },
      sideEffects: { createdRiskAlertIds: [] },
      visitedNodeIds: existingRun.nodeLogs.map((l) => l.nodeId),
      startedMs: Date.now(),
      idempotencyKey: existingRun.idempotencyKey,
      simulateTargetFailure: false,
      initiatorId: params.actorId,
      initiatorName: params.actorName,
    };

    const run: WorkflowRun = {
      ...existingRun,
      nodeLogs: [...existingRun.nodeLogs],
      pendingNodeId: undefined,
      pendingApprovalId: undefined,
    };

    const outgoing = normalizedWf.edges.filter((e) => e.source === approvalNode.id);

    if (!params.approved) {
      run.nodeLogs.push({
        nodeId: approvalNode.id,
        nodeLabel: approvalNode.label,
        nodeType: 'approval',
        status: '已驳回',
        durationMs: 1,
        detail: `审批人 ${params.actorName} 驳回申请：${params.comment || '审批未通过'}`,
      });
      ctx.currentData.approvalDecision = 'rejected';
      ctx.currentData.approvalComment = params.comment || '';

      const rejectedEdge = outgoing.find((e) => e.branch === 'rejected');
      if (rejectedEdge) {
        return this.executeGraphFromNode({
          wf: normalizedWf,
          run,
          ctx,
          startNodeId: rejectedEdge.target,
          actorId: params.actorId,
          actorName: params.actorName,
          auditAction: `驳回工作流审批并执行驳回分支 (${run.id})`,
          finalStatusOverride: '已驳回',
        });
      }

      run.status = '已驳回';
      run.completedAt = nowTimestamp();
      run.durationMs = Math.max(1, Date.now() - ctx.startedMs);
      run.outputPayload = ctx.currentData;
      this.db.insertWorkflowRun(run, undefined);
      this.security.recordAudit({
        actorType: 'human',
        actorId: params.actorId,
        actorName: params.actorName,
        category: '审批验收',
        entityType: 'Workflow',
        entityId: wf.id,
        action: `驳回工作流审批 (${run.id})`,
        result: '成功',
        detail: `审批人 ${params.actorName} 驳回了「${wf.name}」的节点「${approvalNode.label}」，流程终止为已驳回。`,
      });
      return run;
    }

    // Approved -> resume along 'approved' or 'default' edge
    run.nodeLogs.push({
      nodeId: approvalNode.id,
      nodeLabel: approvalNode.label,
      nodeType: 'approval',
      status: '成功',
      durationMs: 1,
      detail: `审批人 ${params.actorName} 已批准：${params.comment || '同意继续执行'}`,
    });
    ctx.currentData.approvalDecision = 'approved';
    ctx.currentData.approvedBy = params.actorId;
    ctx.currentData.approvalComment = params.comment || '';

    const approvedEdge =
      outgoing.find((e) => e.branch === 'approved') || outgoing.find((e) => e.branch === 'default');

    if (!approvedEdge) {
      run.status = '成功';
      run.completedAt = nowTimestamp();
      run.durationMs = Math.max(1, Date.now() - ctx.startedMs);
      run.outputPayload = ctx.currentData;
      this.db.insertWorkflowRun(run, undefined);
      this.security.recordAudit({
        actorType: 'human',
        actorId: params.actorId,
        actorName: params.actorName,
        category: '审批验收',
        entityType: 'Workflow',
        entityId: wf.id,
        action: `批准工作流审批 (${run.id})`,
        result: '成功',
        detail: `审批人 ${params.actorName} 批准后无后续节点，流程顺利结束。`,
      });
      return run;
    }

    return this.executeGraphFromNode({
      wf: normalizedWf,
      run,
      ctx,
      startNodeId: approvedEdge.target,
      actorId: params.actorId,
      actorName: params.actorName,
      auditAction: `批准并恢复运行工作流 (${run.id})`,
    });
  }

  private async executeGraphFromNode(params: {
    wf: WorkflowDefinition;
    run: WorkflowRun;
    ctx: WorkflowExecutionContext;
    startNodeId: string;
    actorId: string;
    actorName: string;
    auditAction: string;
    finalStatusOverride?: WorkflowRun['status'];
  }): Promise<WorkflowRun> {
    const { wf, run, ctx } = params;
    const nodeMap = new Map<string, WorkflowNode>(wf.nodes.map((n) => [n.id, n]));
    const sourceConn = this.db.getSources().find((s) => s.id === wf.sourceConnectorId);

    const maxSteps = Math.max(wf.nodes.length * 2, 20);
    let stepCount = 0;
    let currentNodeId: string | null = params.startNodeId;
    let finalStatus: WorkflowRun['status'] = params.finalStatusOverride || '成功';

    while (currentNodeId && stepCount < maxSteps) {
      stepCount += 1;
      const node = nodeMap.get(currentNodeId);
      if (!node) break;

      if (ctx.visitedNodeIds.includes(node.id)) {
        run.errorMessage = `检测到运行时环路，节点 ${node.id} 被重复访问`;
        finalStatus = '失败';
        break;
      }
      ctx.visitedNodeIds.push(node.id);

      const outgoing = wf.edges.filter((e) => e.source === node.id);
      const nStart = Date.now();

      try {
        if (node.type === 'trigger' || node.type === 'source') {
          if (node.type === 'source' && node.config.connectorId) {
            const bound = this.db.getSources().find((s) => s.id === String(node.config.connectorId));
            if (bound) ctx.currentData._sourceConnectorName = bound.name;
          }
          run.nodeLogs.push({
            nodeId: node.id,
            nodeLabel: node.label,
            nodeType: node.type,
            status: '成功',
            durationMs: Math.max(1, Date.now() - nStart),
            detail: `已加载源数据（字段数：${Object.keys(ctx.currentData).length}）`,
          });
          currentNodeId = outgoing.find((e) => e.branch === 'default')?.target ?? null;
        } else if (node.type === 'mapping') {
          if (sourceConn) {
            const res = executeFieldMapping(ctx.currentData, sourceConn.fieldMappings);
            if (!res.success) {
              throw new Error(res.errors.join('；'));
            }
            ctx.currentData = { ...ctx.currentData, ...res.mapped };
            run.nodeLogs.push({
              nodeId: node.id,
              nodeLabel: node.label,
              nodeType: node.type,
              status: '成功',
              durationMs: Math.max(1, Date.now() - nStart),
              detail: `完成 ${res.appliedRuleCount} 条字段映射转换${res.warnings.length ? `（告警：${res.warnings.join('；')}）` : ''}`,
            });
          } else {
            run.nodeLogs.push({
              nodeId: node.id,
              nodeLabel: node.label,
              nodeType: node.type,
              status: '跳过',
              durationMs: 1,
              detail: '未绑定源连接器映射规则，透传数据',
            });
          }
          currentNodeId = outgoing.find((e) => e.branch === 'default')?.target ?? null;
        } else if (node.type === 'condition') {
          const evalRes = evaluateConditionConfig(node.config, ctx.currentData);
          run.nodeLogs.push({
            nodeId: node.id,
            nodeLabel: node.label,
            nodeType: node.type,
            status: '成功',
            durationMs: Math.max(1, Date.now() - nStart),
            detail: evalRes.summary,
          });

          const chosenBranch = evalRes.matched ? 'true' : 'false';
          const untakenBranch = evalRes.matched ? 'false' : 'true';
          const chosenEdge =
            outgoing.find((e) => e.branch === chosenBranch) ||
            (evalRes.matched ? outgoing.find((e) => e.branch === 'default') : undefined);

          // Explicitly record immediate untaken branch targets as skipped for observability
          for (const skippedEdge of outgoing.filter((e) => e.branch === untakenBranch)) {
            const skippedNode = nodeMap.get(skippedEdge.target);
            if (skippedNode) {
              run.nodeLogs.push({
                nodeId: skippedNode.id,
                nodeLabel: skippedNode.label,
                nodeType: skippedNode.type,
                status: '跳过',
                durationMs: 0,
                detail: `条件分支判定走 ${chosenBranch.toUpperCase()}，已跳过 ${untakenBranch.toUpperCase()} 分支节点`,
              });
            }
          }

          currentNodeId = chosenEdge?.target ?? null;
        } else if (node.type === 'approval') {
          const approverRole = String(node.config.approverRole || 'DEPT_LEAD');
          const designatedApproverId = node.config.approverId
            ? String(node.config.approverId)
            : this.pickApproverUserId(approverRole);
          const approvalId = `AP-WF-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`;

          const approvalRecord: Approval = {
            id: approvalId,
            targetType: 'workflow_approval',
            targetId: run.id,
            title: `工作流人工审批：${wf.name} · ${node.label}`,
            requesterType: 'human',
            requesterId: ctx.initiatorId,
            approverId: designatedApproverId,
            status: '待审批',
            createdAt: nowTimestamp(),
            comment: `要求角色：${approverRole}`,
          };
          this.db.upsertApproval(approvalRecord);

          run.nodeLogs.push({
            nodeId: node.id,
            nodeLabel: node.label,
            nodeType: 'approval',
            status: '等待审批',
            durationMs: Math.max(1, Date.now() - nStart),
            detail: `已挂起等待真实人工审批（审批单 ${approvalId}，要求角色 ${approverRole}）`,
          });

          run.status = '等待审批';
          run.pendingNodeId = node.id;
          run.pendingApprovalId = approvalId;
          run.completedAt = nowTimestamp();
          run.durationMs = Math.max(1, Date.now() - ctx.startedMs);
          run.outputPayload = ctx.currentData;

          this.db.insertWorkflowRun(run, ctx as unknown as Record<string, unknown>);
          this.security.recordAudit({
            actorType: 'human',
            actorId: params.actorId,
            actorName: params.actorName,
            category: '审批验收',
            entityType: 'Workflow',
            entityId: wf.id,
            action: `工作流挂起等待审批 (${run.id})`,
            result: '成功',
            detail: `流程「${wf.name}」执行至节点「${node.label}」挂起，生成审批单 ${approvalId}（要求角色 ${approverRole}）。`,
          });
          return run;
        } else if (node.type === 'action') {
          const actionType = String(node.config.actionType || 'create_signal');
          if (actionType === 'create_signal') {
            if (!sourceConn) {
              throw new Error('动作节点 create_signal 需要绑定有效的源连接器');
            }
            const ingested = await this.connectorManager.ingestWebhook({
              connectorCode: sourceConn.code || sourceConn.id,
              payload: run.inputPayload,
              idempotencyKey: `${ctx.idempotencyKey}:ingest:${node.id}`,
              actorId: params.actorId,
              actorName: params.actorName,
            });
            ctx.currentData.createdSignalId = ingested.signal.id;
            if (!ingested.deduplicated) {
              ctx.sideEffects.createdSignalId = ingested.signal.id;
            }
            run.nodeLogs.push({
              nodeId: node.id,
              nodeLabel: node.label,
              nodeType: node.type,
              status: '成功',
              durationMs: Math.max(1, Date.now() - nStart),
              detail: ingested.deduplicated
                ? `命中幂等键，复用已有信号 ${ingested.signal.id}`
                : `已写入收件箱生成信号 ${ingested.signal.id}`,
            });
          } else if (actionType === 'send_message') {
            const connId = String(node.config.connectorId || wf.targetConnectorId);
            const msgRes = await this.connectorManager.sendOutboundMessage({
              connectorId: connId,
              entityId:
                ctx.sideEffects.createdSignalId || String(ctx.currentData.sourceExternalId || wf.id),
              title: String(ctx.currentData.title || wf.name),
              status: String(node.config.messageStatus || '工作流通知'),
              summary: String(node.config.messageTemplate || ctx.currentData.rawContent || wf.name),
              idempotencyKey: `${ctx.idempotencyKey}:msg:${node.id}`,
              actorId: params.actorId,
              actorName: params.actorName,
              simulateFailure: ctx.simulateTargetFailure,
            });
            if (!msgRes.delivered) {
              throw new Error(msgRes.message);
            }
            run.nodeLogs.push({
              nodeId: node.id,
              nodeLabel: node.label,
              nodeType: node.type,
              status: '成功',
              durationMs: msgRes.latencyMs,
              detail: msgRes.message,
            });
          } else if (actionType === 'tag_context') {
            const tags =
              node.config.tags && typeof node.config.tags === 'object'
                ? (node.config.tags as Record<string, unknown>)
                : { [String(node.config.tagKey || 'workflowTag')]: node.config.tagValue ?? node.label };
            ctx.currentData = { ...ctx.currentData, ...tags };
            run.nodeLogs.push({
              nodeId: node.id,
              nodeLabel: node.label,
              nodeType: node.type,
              status: '成功',
              durationMs: Math.max(1, Date.now() - nStart),
              detail: `已写入分支业务标记：${JSON.stringify(tags)}`,
            });
          } else {
            throw new Error(`不支持的动作类型：${actionType}`);
          }
          currentNodeId = outgoing.find((e) => e.branch === 'default')?.target ?? null;
        } else if (node.type === 'exception') {
          run.nodeLogs.push({
            nodeId: node.id,
            nodeLabel: node.label,
            nodeType: node.type,
            status: '跳过',
            durationMs: 0,
            detail: '异常补偿节点仅在关联节点发生失败时通过 on_error 边触发',
          });
          currentNodeId = outgoing.find((e) => e.branch === 'default')?.target ?? null;
        } else if (node.type === 'target') {
          const targetId = String(node.config.connectorId || wf.targetConnectorId);
          const wb = await this.connectorManager.writebackStatus({
            connectorId: targetId,
            entityId:
              ctx.sideEffects.createdSignalId || String(ctx.currentData.sourceExternalId || wf.id),
            status: String(node.config.writebackStatus || '已同步'),
            summary: String(ctx.currentData.title || wf.name),
            idempotencyKey: `${ctx.idempotencyKey}:target:${node.id}`,
            actorId: params.actorId,
            actorName: params.actorName,
            simulateFailure: ctx.simulateTargetFailure,
          });
          // STRICT: delivered=false MUST NEVER mark the workflow run as '成功'
          if (!wb.delivered) {
            throw new Error(wb.message);
          }
          ctx.currentData.targetWriteback = {
            connectorId: wb.connectorId,
            mode: wb.mode,
            externalReceiptId: wb.externalReceiptId,
            delivered: wb.delivered,
          };
          run.nodeLogs.push({
            nodeId: node.id,
            nodeLabel: node.label,
            nodeType: node.type,
            status: '成功',
            durationMs: wb.latencyMs,
            detail: wb.message,
          });
          currentNodeId = outgoing.find((e) => e.branch === 'default')?.target ?? null;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        run.errorMessage = msg;
        run.nodeLogs.push({
          nodeId: node.id,
          nodeLabel: node.label,
          nodeType: node.type,
          status: '失败',
          durationMs: Math.max(1, Date.now() - nStart),
          detail: msg,
        });

        // Locate explicit on_error edge from failing node first, then workflow-level exception node
        const directErrEdge = outgoing.find((e) => e.branch === 'on_error');
        const directErrNode = directErrEdge ? nodeMap.get(directErrEdge.target) : undefined;
        const fallbackErrNode = wf.nodes.find((n) => n.type === 'exception');
        const exceptionNode =
          directErrNode && directErrNode.type === 'exception' ? directErrNode : fallbackErrNode;

        if (exceptionNode) {
          const comp = this.executeRealCompensation({
            wf,
            run,
            ctx,
            failedNode: node,
            exceptionNode,
            errorMessage: msg,
            actorId: params.actorId,
            actorName: params.actorName,
          });
          run.compensationSummary = comp.summary;
          run.nodeLogs.push(comp.log);
          finalStatus = comp.success ? '已补偿' : '失败';
        } else {
          finalStatus = '失败';
        }
        break;
      }
    }

    run.status = finalStatus;
    run.completedAt = nowTimestamp();
    run.durationMs = Math.max(1, Date.now() - ctx.startedMs);
    run.outputPayload = ctx.currentData;
    this.db.insertWorkflowRun(run, undefined);

    this.security.recordAudit({
      actorType: 'human',
      actorId: params.actorId,
      actorName: params.actorName,
      category: '系统集成',
      entityType: 'Workflow',
      entityId: wf.id,
      action: params.auditAction,
      result: finalStatus === '成功' ? '成功' : '失败',
      detail: `流程「${wf.name}」执行结果：${finalStatus}，耗时 ${run.durationMs}ms${
        run.errorMessage ? `，异常：${run.errorMessage}` : ''
      }${run.compensationSummary ? `，补偿：${run.compensationSummary}` : ''}。`,
    });

    return run;
  }

  private executeRealCompensation(params: {
    wf: WorkflowDefinition;
    run: WorkflowRun;
    ctx: WorkflowExecutionContext;
    failedNode: WorkflowNode;
    exceptionNode: WorkflowNode;
    errorMessage: string;
    actorId: string;
    actorName: string;
  }): { success: boolean; summary: string; log: WorkflowRunNodeLog } {
    const { wf, run, ctx, failedNode, exceptionNode, errorMessage } = params;
    const compStart = Date.now();
    const compAction = String(exceptionNode.config.compensationAction || 'rollback_all');

    try {
      if (exceptionNode.config.simulateCompensationFailure === true) {
        throw new Error('模拟补偿回滚执行失败（目标回滚接口不可用）');
      }

      const actionsExecuted: string[] = [];
      const ts = nowTimestamp();

      // 1. Real database rollback of Signal created earlier in this workflow run
      if (
        (compAction === 'rollback_signal' || compAction === 'rollback_all') &&
        ctx.sideEffects.createdSignalId
      ) {
        const createdSig = this.db.getSignals().find((s) => s.id === ctx.sideEffects.createdSignalId);
        if (createdSig) {
          this.db.upsertSignal({
            ...createdSig,
            status: '已忽略',
            failureReason: `工作流 ${wf.id} (${run.id}) 在节点「${failedNode.label}」失败，已执行自动补偿回滚：${errorMessage}`,
            processingHistory: [
              ...createdSig.processingHistory,
              {
                id: `sph-comp-${Date.now()}`,
                timestamp: ts,
                actor: `WorkflowEngine (${wf.id})`,
                action: '异常补偿回滚',
                detail: `因下游节点「${failedNode.label}」失败，已自动撤销该信号并标记为已忽略。`,
              },
            ],
          });
          actionsExecuted.push(`已回滚并作废本流程新建信号 ${createdSig.id}（状态更新为已忽略）`);
        }
      }

      // 2. Real RiskAlert creation when configured
      if (compAction === 'create_risk_alert' || exceptionNode.config.createRiskAlert === true) {
        const alertId = `RSK-WF-${Date.now().toString().slice(-6)}`;
        const linkedWorkItemId =
          String(ctx.currentData.workItemId || '') || this.db.getWorkItems()[0]?.id || 'WI-WORKFLOW';
        const alert: RiskAlert = {
          id: alertId,
          workItemId: linkedWorkItemId,
          riskType: '执行失败',
          severity: '高',
          title: `工作流「${wf.name}」执行失败并触发补偿`,
          reason: `节点「${failedNode.label}」失败：${errorMessage}`,
          aiSuggestion: '请核查目标连接器凭据/网络白名单并人工确认补偿结果后重跑。',
          detectedAt: ts,
          status: '待处理',
          actionsTaken: [],
        };
        this.db.upsertRiskAlert(alert);
        ctx.sideEffects.createdRiskAlertIds.push(alertId);
        actionsExecuted.push(`已生成高优异常告警 ${alertId}`);
      }

      // 3. Real persisted TransactionRecord documenting rollback in transaction_journal
      const txId = `TX-COMP-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`;
      const rolledEntityId = ctx.sideEffects.createdSignalId || run.id;
      const summaryText =
        actionsExecuted.length > 0
          ? `${actionsExecuted.join('；')}；已写入补偿事务流水 ${txId}`
          : `节点「${failedNode.label}」失败前未产生待撤销的本地写入，已登记补偿事务流水 ${txId} 以阻断脏状态`;

      const txRecord: TransactionRecord = {
        id: txId,
        idempotencyKey: `${ctx.idempotencyKey}:compensate:${exceptionNode.id}`,
        operation: `workflow.${wf.id}.compensate`,
        sourceSystem: wf.name,
        targetSystem: failedNode.label,
        entityType: ctx.sideEffects.createdSignalId ? 'Signal' : 'WorkflowRun',
        entityId: rolledEntityId,
        status: '已补偿回滚',
        retryCount: Number(exceptionNode.config.maxRetries ?? 2),
        maxRetries: Number(exceptionNode.config.maxRetries ?? 2),
        compensationAction: summaryText,
        errorDetail: errorMessage,
        createdAt: ts,
        updatedAt: ts,
      };
      this.db.upsertTransaction(txRecord);

      this.security.recordAudit({
        actorType: 'system',
        actorId: params.actorId,
        actorName: params.actorName,
        category: '异常告警',
        entityType: 'Workflow',
        entityId: wf.id,
        action: `工作流执行真实补偿回滚 (${run.id})`,
        result: '成功',
        detail: summaryText,
        sourceRef: txId,
      });

      return {
        success: true,
        summary: summaryText,
        log: {
          nodeId: exceptionNode.id,
          nodeLabel: exceptionNode.label,
          nodeType: 'exception',
          status: '补偿',
          durationMs: Math.max(1, Date.now() - compStart),
          detail: summaryText,
        },
      };
    } catch (compErr) {
      const compMsg = compErr instanceof Error ? compErr.message : String(compErr);
      return {
        success: false,
        summary: `补偿回滚失败：${compMsg}`,
        log: {
          nodeId: exceptionNode.id,
          nodeLabel: exceptionNode.label,
          nodeType: 'exception',
          status: '失败',
          durationMs: Math.max(1, Date.now() - compStart),
          detail: `补偿动作执行失败：${compMsg}`,
        },
      };
    }
  }

  private pickApproverUserId(approverRole: string): string {
    const roles = this.db.getRoles();
    const matchedRole = roles.find((r) => r.code === approverRole);
    const users = this.db.getUsers();
    if (matchedRole) {
      const candidate = users.find((u) => u.roleId === matchedRole.id);
      if (candidate) return candidate.id;
    }
    return users.find((u) => u.id === 'usr-shen')?.id || users[0]?.id || 'usr-shen';
  }
}
