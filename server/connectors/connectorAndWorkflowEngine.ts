import crypto from 'node:crypto';
import {
  Approval, RiskAlert, Signal, Source, TransactionRecord, WorkflowDefinition, WorkflowEdge,
  WorkflowNode, WorkflowRun, WorkflowRunNodeLog,
} from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { SecurityService } from '../security/auditAndRbac';
import { FieldCollectionSkill } from '../skills/fieldCollectionSkill';
import { getConnectorAdapter, listConnectorAdapters } from './adapters/vendorAdapters';
import { AdapterCredentialCheck, OutboundDispatchPayload, WebhookVerificationResult } from './adapters/types';
import { executeFieldMapping, TransactionManager } from './mappingAndTransaction';
import { evaluateOutboundUrlPolicy, OutboundUrlPolicyResult } from './urlPolicy';
import { evaluateConditionConfig, validateWorkflowDefinition } from './workflowValidator';
import type { WeaverOaService } from './weaverOaService';

export class WebhookSignatureError extends Error {
  public readonly statusCode = 401;
  constructor(message: string, public readonly algorithm: string) {
    super(message);
    this.name = 'WebhookSignatureError';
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
  requestPreview?: { method: string; url: string; headerKeys: string[] };
  message: string;
}

export interface ConnectorDiagnosticItem {
  id: string; code: string; name: string; vendor: string; protocol: string; authScheme: string;
  isIntranetSystem: boolean; connectionStatus: Source['connectionStatus']; credentialCheck: AdapterCredentialCheck;
  urlPolicy: OutboundUrlPolicyResult; syncSuccessRate: number; syncedEventCount: number; failedEventCount: number;
  lastSyncAt: string; recentSyncLogs: Source['recentSyncLogs'];
}

const ENV_ENDPOINT_MAP: Record<string, string> = {
  dingtalk: 'DINGTALK_WEBHOOK_URL', feishu: 'FEISHU_WEBHOOK_URL', wecom: 'WECOM_WEBHOOK_URL',
  sap: 'SAP_ODATA_URL', yonyou: 'YONYOU_API_URL', kingdee: 'KINGDEE_API_URL',
  'weaver-oa': 'WEAVER_OA_URL', 'tencent-meeting': 'TENCENT_MEETING_API_URL',
};

export class ConnectorManager {
  private readonly fetchImpl: typeof fetch;
  private weaverOaService?: WeaverOaService;
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly fieldCollection: FieldCollectionSkill,
    private readonly txManager: TransactionManager,
    private readonly security: SecurityService,
    options?: { fetchImpl?: typeof fetch; weaverOaService?: WeaverOaService }
  ) {
    this.fetchImpl = options?.fetchImpl || globalThis.fetch.bind(globalThis);
    this.weaverOaService = options?.weaverOaService;
  }

  public attachWeaverOaService(service: WeaverOaService): void {
    this.weaverOaService = service;
  }

  public getDiagnostics(allowlistOverride?: string[]): ConnectorDiagnosticItem[] {
    return this.db.getSources().map((s) => {
      const adapter = getConnectorAdapter(s.code || s.id);
      const cred = adapter
        ? adapter.checkCredentials(s)
        : { ready: false, productionVerified: false, missingEnvVars: s.requiredEnvVars || [], hasWebhookSecret: false, authScheme: '未注册适配器', detail: '未找到对应厂商适配器' };
      return {
        id: s.id, code: s.code || s.id, name: s.name, vendor: s.vendor,
        protocol: s.protocol || adapter?.defaultProtocol || 'REST API',
        authScheme: adapter?.authScheme || '未定义', isIntranetSystem: adapter?.isIntranetSystem ?? false,
        connectionStatus: cred.productionVerified ? '已连接' : cred.ready ? '待配置' : '待配置外部凭据',
        credentialCheck: cred, urlPolicy: evaluateOutboundUrlPolicy(this.resolveEffectiveEndpoint(s), allowlistOverride),
        syncSuccessRate: s.syncSuccessRate, syncedEventCount: s.syncedEventCount, failedEventCount: s.failedEventCount,
        lastSyncAt: s.lastSyncAt, recentSyncLogs: s.recentSyncLogs,
      };
    });
  }

  public listSupportedAdapters() {
    return listConnectorAdapters().map(({ code, sourceId, vendorName, defaultProtocol, authScheme, requiredEnvVars, webhookSecretEnvVar, isIntranetSystem }) =>
      ({ code, sourceId, vendorName, defaultProtocol, authScheme, requiredEnvVars, webhookSecretEnvVar, isIntranetSystem }));
  }

  public async ingestWebhook(params: {
    connectorCode: string; payload: Record<string, unknown>; rawBody?: string;
    headers?: Record<string, string | string[] | undefined>; query?: Record<string, string | string[] | undefined>;
    idempotencyKey?: string; requireVerifiedSignature?: boolean; actorId: string; actorName: string;
  }): Promise<{ signal: Signal; mapped: Record<string, unknown>; externalPrimaryKey: string; deduplicated: boolean; signatureVerification: WebhookVerificationResult }> {
    const source = this.db.getSources().find((s) => s.code === params.connectorCode || s.id === params.connectorCode);
    if (!source) throw new Error(`未找到连接器 ${params.connectorCode}`);
    const adapter = getConnectorAdapter(source.code || source.id);
    if (!adapter) throw new Error(`连接器 ${source.name} 缺少厂商适配器实现`);

    const started = Date.now();
    const rawBody = params.rawBody ?? JSON.stringify(params.payload);
    const sigCheck = adapter.verifyWebhookSignature({ headers: params.headers || {}, query: params.query || {}, rawBody, payload: params.payload });
    if (!sigCheck.valid || (params.requireVerifiedSignature && sigCheck.mode !== 'verified')) {
      const reason = !sigCheck.valid ? sigCheck.reason : `匿名入站 Webhook 必须配置 ${adapter.webhookSecretEnvVar} 并通过 ${sigCheck.algorithm} 加密验签`;
      this.recordConnectorRun(source, '失败', 0, Date.now() - started, `Webhook 验签拒绝：${reason}`);
      this.security.recordAudit({
        actorType: 'system', actorId: params.actorId, actorName: params.actorName, category: '系统集成',
        entityType: 'Source', entityId: source.id, action: `${source.name} Webhook 验签失败`, result: '拒绝', detail: `${reason}（算法：${sigCheck.algorithm}）`,
      });
      throw new WebhookSignatureError(reason, sigCheck.algorithm);
    }

    if (adapter.code === 'weaver-oa' && sigCheck.mode === 'verified') {
      const rawSig = params.headers?.['x-weaver-signature'];
      const rawTs = params.headers?.['x-weaver-timestamp'];
      const sigStr = Array.isArray(rawSig) ? rawSig[0] : rawSig;
      const tsStr = Array.isArray(rawTs) ? rawTs[0] : rawTs;
      if (sigStr && tsStr) {
        const nonceHash = crypto.createHash('sha256').update(`wh:weaver:${tsStr}:${sigStr.toLowerCase()}`, 'utf8').digest('hex');
        if (!this.db.consumeWeaverWebhookNonce(nonceHash, 'weaver-oa', 10 * 60 * 1000)) {
          const reason = '检测到重复投递的泛微 OA Webhook 签名请求（防重放拦截）';
          this.recordConnectorRun(source, '失败', 0, Date.now() - started, reason);
          throw new WebhookSignatureError(reason, sigCheck.algorithm);
        }
      }
    }

    if (adapter.code === 'weaver-oa' && sigCheck.mode === 'verified') {
      const rawSig = params.headers?.['x-weaver-signature'];
      const rawTs = params.headers?.['x-weaver-timestamp'];
      const sigStr = Array.isArray(rawSig) ? rawSig[0] : rawSig;
      const tsStr = Array.isArray(rawTs) ? rawTs[0] : rawTs;
      if (sigStr && tsStr) {
        const nonceHash = crypto.createHash('sha256').update(`wh:weaver:${tsStr}:${sigStr.toLowerCase()}`, 'utf8').digest('hex');
        if (!this.db.consumeWeaverWebhookNonce(nonceHash, 'weaver-oa', 10 * 60 * 1000)) {
          const reason = '检测到重复投递的泛微 OA Webhook 签名请求（防重放拦截）';
          this.recordConnectorRun(source, '失败', 0, Date.now() - started, reason);
          throw new WebhookSignatureError(reason, sigCheck.algorithm);
        }
      }
    }

    const mapping = executeFieldMapping(params.payload, source.fieldMappings);
    if (!mapping.success) {
      this.recordConnectorRun(source, '失败', 0, Date.now() - started, `字段映射失败：${mapping.errors.join('；')}`);
      throw new Error(`入站字段映射校验失败：${mapping.errors.join('；')}`);
    }

    const externalPrimaryKey = adapter.extractExternalPrimaryKey(params.payload, mapping.mapped);
    if (!externalPrimaryKey) {
      const msg = `${source.name} 入站事件缺少外部业务主键 (sourceExternalId)，拒绝生成无法追溯的信号`;
      this.recordConnectorRun(source, '失败', 0, Date.now() - started, msg);
      throw new Error(msg);
    }

    const txRes = await this.txManager.executeIdempotent({
      idempotencyKey: params.idempotencyKey || `${adapter.code}:inbound:${externalPrimaryKey}`,
      operation: `connector.${adapter.code}.webhook.ingest`, sourceSystem: source.name, targetSystem: 'HAFlow Inbox',
      entityType: 'Signal', entityId: externalPrimaryKey, actorId: params.actorId, actorName: params.actorName,
      action: async () => {
        const signal = this.fieldCollection.ingestSignal({
          sourceId: source.id, sourceSystem: source.name, sourceExternalId: externalPrimaryKey,
          title: String(mapping.mapped.title || `${source.name} 入站工作信号`),
          rawContent: String(mapping.mapped.rawContent || rawBody), actorId: params.actorId, actorName: params.actorName,
        });
        this.recordConnectorRun(source, sigCheck.mode === 'verified' ? '成功' : '沙箱验证', 1, Date.now() - started,
          `[${adapter.code}] 通过 ${source.protocol} 接收事件（外部主键 ${externalPrimaryKey}，验签：${sigCheck.mode}），生成信号 ${signal.id}`);
        return { signal, mapped: mapping.mapped, externalPrimaryKey };
      },
    });
    return { ...txRes.result, deduplicated: txRes.deduplicated, signatureVerification: sigCheck };
  }

  public sendOutboundMessage = (params: {
    connectorId: string; entityId: string; title?: string; status: string; summary: string; recipient?: string;
    idempotencyKey?: string; actorId: string; actorName: string; allowlistOverride?: string[]; simulateFailure?: boolean;
  }): Promise<ConnectorDispatchResult> => this.dispatchOutbound({ ...params, kind: 'reminder_message' });

  public writebackStatus = (params: {
    connectorId: string; entityId: string; status: string; summary: string;
    idempotencyKey?: string; actorId: string; actorName: string; allowlistOverride?: string[]; simulateFailure?: boolean;
  }): Promise<ConnectorDispatchResult> => this.dispatchOutbound({ ...params, kind: 'status_writeback' });

  private async dispatchOutbound(params: {
    kind: OutboundDispatchPayload['kind']; connectorId: string; entityId: string; title?: string; status: string;
    summary: string; recipient?: string; idempotencyKey?: string; actorId: string; actorName: string;
    allowlistOverride?: string[]; simulateFailure?: boolean;
  }): Promise<ConnectorDispatchResult> {
    const source = this.db.getSources().find((s) => s.id === params.connectorId || s.code === params.connectorId);
    if (!source) throw new Error(`未找到目标连接器 ${params.connectorId}`);
    const adapter = getConnectorAdapter(source.code || source.id);
    if (!adapter) throw new Error(`目标连接器 ${source.name} 缺少厂商适配器`);

    const started = Date.now();
    const idemKey = params.idempotencyKey || `${params.kind}:${adapter.code}:${params.entityId}:${params.status}`;
    const outboundPayload: OutboundDispatchPayload = {
      kind: params.kind, entityId: params.entityId, title: params.title, status: params.status,
      summary: params.summary, recipient: params.recipient, idempotencyKey: idemKey,
    };

    const execResult = await this.txManager.executeIdempotent<ConnectorDispatchResult>({
      idempotencyKey: idemKey, operation: `connector.${adapter.code}.${params.kind}`, sourceSystem: 'HAFlow',
      targetSystem: source.name, entityType: 'WorkItem', entityId: params.entityId, maxRetries: 2,
      actorId: params.actorId, actorName: params.actorName,
      action: async () => {
        if (params.simulateFailure) throw new Error(`模拟目标系统 ${source.name} 返回 503 Service Unavailable`);
        let req = adapter.buildOutboundRequest(outboundPayload, source);
        let credCheck = adapter.checkCredentials(source);
        // Unify Weaver OA outbound dispatch onto native E9 RSA auth when configured
        if (adapter.code === 'weaver-oa' && this.weaverOaService) {
          const wRt = this.weaverOaService.resolveRuntime();
          if (wRt.envStatus.restApiReady && wRt.config.enabled) {
            const authRes = await this.weaverOaService.buildAuthenticatedHeaders({ haflowUserId: params.actorId });
            if (authRes.ok && authRes.headers && authRes.apiBaseUrl) {
              req = {
                ...req,
                url: req.url && /^https?:\/\//i.test(req.url) && !req.url.includes('placeholder') ? req.url : `${authRes.apiBaseUrl}/api/workflow/paService/receiveNotice`,
                headers: {
                  ...authRes.headers,
                  'Content-Type': 'application/json',
                  'Idempotency-Key': outboundPayload.idempotencyKey,
                },
                protocolUsed: 'REST API',
                authSchemeUsed: 'Weaver Ecology 9 RSA (regist/applytoken/userid)',
              };
              credCheck = {
                ready: true,
                productionVerified: true,
                missingEnvVars: [],
                hasWebhookSecret: wRt.envStatus.webhookSecretConfigured,
                authScheme: req.authSchemeUsed,
                detail: '已使用泛微 E9 原生 RSA 动态鉴权头统一发送',
              };
            }
          }
        }
        const urlPolicy = evaluateOutboundUrlPolicy(req.url, params.allowlistOverride);
        const base = {
          connectorId: source.id, connectorCode: adapter.code, connectorName: source.name,
          protocolUsed: req.protocolUsed, authSchemeUsed: req.authSchemeUsed, urlPolicy,
        };
        const preview = { method: req.method, url: req.url.split('?')[0], headerKeys: Object.keys(req.headers) };

        if (!credCheck.ready) {
          const latencyMs = Date.now() - started;
          const message = `连接器「${source.name}」[${req.protocolUsed}] 报文已按厂商规范构造，但生产凭据未配置（缺失：${credCheck.missingEnvVars.join(', ')}），生产连接尚未验证，未伪造外发成功。`;
          this.recordConnectorRun(source, '沙箱验证', 0, latencyMs, message, '待配置外部凭据');
          return { ...base, delivered: false, productionVerified: false, mode: 'external_env_required', latencyMs, missingEnvVars: credCheck.missingEnvVars, requestPreview: preview, message };
        }
        if (!urlPolicy.allowed) {
          const latencyMs = Date.now() - started;
          const message = `出站地址安全策略拦截（${source.name}）：${urlPolicy.reason}`;
          this.recordConnectorRun(source, '失败', 0, latencyMs, message, '同步异常');
          this.security.recordAudit({
            actorType: 'system', actorId: params.actorId, actorName: params.actorName, category: '系统集成',
            entityType: 'Source', entityId: source.id, action: '出站地址白名单拦截', result: '拒绝', detail: message,
          });
          return { ...base, delivered: false, productionVerified: false, mode: 'url_blocked', latencyMs, message };
        }
        if (urlPolicy.targetType === 'jdbc') {
          const latencyMs = Date.now() - started;
          const message = `连接器「${source.name}」当前端点为 JDBC 连接串，请配置 REST 回写端点或外部 JDBC 代理后执行实时写入。`;
          this.recordConnectorRun(source, '沙箱验证', 0, latencyMs, message);
          return { ...base, delivered: false, productionVerified: false, mode: 'external_env_required', latencyMs, message };
        }

        const resp = await this.fetchImpl(req.url, { method: req.method, headers: req.headers, body: req.body });
        const rawRespBody = await resp.text().catch(() => '');
        const latencyMs = Date.now() - started;
        const parsed = adapter.parseOutboundResponse(resp.status, rawRespBody);
        if (!parsed.ok) {
          this.recordConnectorRun(source, '失败', 0, latencyMs, parsed.message, '同步异常');
          throw new Error(parsed.message);
        }

        const message = `已实时发送至 ${source.name} [${req.protocolUsed}]（${parsed.message}，通道：${urlPolicy.targetType}）`;
        this.recordConnectorRun(source, '成功', 1, latencyMs, message, '已连接');
        this.security.recordAudit({
          actorType: 'system', actorId: params.actorId, actorName: params.actorName, category: '系统集成',
          entityType: 'Source', entityId: source.id, action: params.kind === 'reminder_message' ? '外部消息实时发送成功' : '外部状态实时回写成功',
          result: '成功', detail: message, sourceRef: params.entityId,
        });
        return {
          ...base, delivered: true, productionVerified: true, mode: 'live_http', vendorCode: parsed.vendorCode,
          externalReceiptId: parsed.externalReceiptId, latencyMs, requestPreview: preview, message,
        };
      },
      compensate: async (err, txCtx) => {
        const actionsTaken: string[] = [];
        const affectedEntityIds: string[] = [source.id, params.entityId];
        this.recordConnectorRun(source, '失败', 0, Date.now() - started, `重试耗尽触发真实补偿（事务 ${txCtx.txId}）：${err.message}`, '同步异常');
        actionsTaken.push(`将连接器 ${source.name}(${source.id}) 同步状态更新为「同步异常」并落盘失败运行记录`);

        const evidenceId = `ev-comp-${txCtx.txId}`;
        const existingWi = this.db.getWorkItems().find((w) => w.id === params.entityId);
        this.db.upsertEvidence({
          id: evidenceId, type: '系统日志', title: `跨系统外发失败补偿凭证：${source.name} (${params.entityId})`,
          summary: `事务 ${txCtx.txId}（操作 ${txCtx.operation}）经 ${txCtx.attempts} 次尝试仍未送达外部系统，已回退连接器同步状态并登记待补推凭证。原异常：${err.message}`,
          sourceSystem: source.name, sourceExternalId: txCtx.txId, createdAt: nowTimestamp(), createdBy: params.actorName,
          relatedWorkItemId: existingWi?.id, relatedProjectId: existingWi?.projectId ?? undefined,
        });
        actionsTaken.push(`落盘补偿审计凭证 ${evidenceId}`);

        let riskId: string | undefined;
        if (existingWi) {
          riskId = `risk-sync-${txCtx.txId}`;
          this.db.upsertRiskAlert({
            id: riskId, workItemId: existingWi.id, riskType: '执行失败', severity: '中',
            title: `外部系统状态回写失败（已补偿登记）：${source.name}`,
            reason: `任务 ${existingWi.title} 向 ${source.name} 执行 ${params.kind} 失败（${err.message}），已触发补偿并标记待补推。`,
            aiSuggestion: `请检查连接器「${source.name}」连通性后，使用原幂等键 ${txCtx.idempotencyKey} 重新推送状态。`,
            detectedAt: nowTimestamp(), status: '待处理', actionsTaken: [],
          });
          affectedEntityIds.push(riskId);
          actionsTaken.push(`为任务 ${existingWi.id} 创建同步失败风险告警 ${riskId}`);
        }

        const verified = Boolean(this.db.getSources().find((s) => s.id === source.id)?.connectionStatus === '同步异常')
          && Boolean(this.db.getEvidence().find((e) => e.id === evidenceId))
          && (!riskId || this.db.getRiskAlerts().some((r) => r.id === riskId));
        return {
          executed: true, verified,
          summary: `已完成 ${source.name} 外发失败真实补偿（更新连接器状态为同步异常、写入凭证 ${evidenceId}${riskId ? ` 及告警 ${riskId}` : ''}），本地与外部状态已对齐待补推`,
          actionsTaken, affectedEntityIds, evidenceId,
          error: verified ? undefined : '补偿后落盘校验未通过（SQLite 状态核验不一致）',
        };
      },
    });
    return execResult.result;
  }

  private resolveEffectiveEndpoint(source: Source): string {
    const envVar = source.code ? ENV_ENDPOINT_MAP[source.code] : undefined;
    return (envVar && process.env[envVar]) || source.endpoint;
  }

  private recordConnectorRun(source: Source, status: '成功' | '失败' | '沙箱验证', eventsFetched: number, latencyMs: number, message: string, overrideConnectionStatus?: Source['connectionStatus']) {
    const latest = this.db.getSources().find((s) => s.id === source.id) || source;
    const ts = nowTimestamp();
    const synced = latest.syncedEventCount + (status === '失败' ? 0 : eventsFetched);
    const failed = latest.failedEventCount + (status === '失败' ? 1 : 0);
    this.db.upsertSource({
      ...latest, connectionStatus: overrideConnectionStatus ?? latest.connectionStatus, lastSyncAt: ts,
      syncedEventCount: synced, failedEventCount: failed,
      syncSuccessRate: Number(((synced / Math.max(synced + failed, 1)) * 100).toFixed(1)),
      avgLatencyMs: Math.round(((latest.avgLatencyMs || 120) * 4 + latencyMs) / 5),
      recentSyncLogs: [{ id: `sl-${Date.now()}-${Math.floor(Math.random() * 100)}`, timestamp: ts, status, eventsFetched, latencyMs, message }, ...latest.recentSyncLogs].slice(0, 25),
    });
  }
}

interface WorkflowExecutionContext {
  currentData: Record<string, unknown>;
  sideEffects: { createdSignalId?: string; createdRiskAlertIds: string[] };
  visitedNodeIds: string[];
  startedMs: number;
  idempotencyKey: string;
  simulateTargetFailure: boolean;
  initiatorId: string;
  initiatorName: string;
}

export class WorkflowEngine {
  constructor(private readonly db: HAFlowDatabase, private readonly connectorManager: ConnectorManager, private readonly security: SecurityService) {}

  private auditWf(actorId: string, actorName: string, wfId: string, action: string, detail: string, opts?: { category?: '系统集成' | '审批验收' | '异常告警'; result?: '成功' | '拒绝' | '失败'; actorType?: 'human' | 'system'; sourceRef?: string }) {
    this.security.recordAudit({
      actorType: opts?.actorType || 'human', actorId, actorName, category: opts?.category || '系统集成',
      entityType: 'Workflow', entityId: wfId, action, result: opts?.result || '成功', detail, sourceRef: opts?.sourceRef,
    });
  }

  public saveWorkflow(input: Omit<WorkflowDefinition, 'id' | 'version' | 'updatedAt' | 'edges'> & { id?: string; edges?: WorkflowEdge[] }, actorId: string, actorName: string): WorkflowDefinition {
    const val = validateWorkflowDefinition({ name: input.name, sourceConnectorId: input.sourceConnectorId, targetConnectorId: input.targetConnectorId, nodes: input.nodes, edges: input.edges || [] }, this.db.getSources());
    if (!val.valid) throw new Error(`工作流配置校验失败：${val.errors.join('；')}`);
    const existing = input.id ? this.db.getWorkflows().find((w) => w.id === input.id) : undefined;
    const wf: WorkflowDefinition = {
      ...input, id: existing?.id || `WF-${String(this.db.getWorkflows().length + 1).padStart(3, '0')}`,
      edges: val.normalizedEdges, version: existing ? existing.version + 1 : 1, updatedAt: nowTimestamp(), createdBy: existing?.createdBy || actorId,
    };
    this.db.upsertWorkflow(wf);
    this.auditWf(actorId, actorName, wf.id, existing ? '更新低代码集成流程' : '创建低代码集成流程', `流程「${wf.name}」保存为 v${wf.version}，包含 ${wf.nodes.length} 个编排节点、${wf.edges.length} 条关系连线。`);
    return wf;
  }

  private transitionStatus(workflowId: string, targetStatus: WorkflowDefinition['status'], actorId: string, actorName: string, action: string, detailFn: (wf: WorkflowDefinition) => string, validate = false): WorkflowDefinition {
    const wf = this.db.getWorkflows().find((w) => w.id === workflowId);
    if (!wf) throw new Error(`未找到流程 ${workflowId}`);
    let edges = wf.edges;
    if (validate) {
      const val = validateWorkflowDefinition(wf, this.db.getSources());
      if (!val.valid) throw new Error(`流程校验未通过，无法${targetStatus === '已发布' ? '发布' : '操作'}：${val.errors.join('；')}`);
      edges = val.normalizedEdges;
    }
    const updated: WorkflowDefinition = { ...wf, edges, status: targetStatus, updatedAt: nowTimestamp() };
    this.db.upsertWorkflow(updated);
    this.auditWf(actorId, actorName, wf.id, action, detailFn(wf));
    return updated;
  }

  public publishWorkflow = (workflowId: string, actorId: string, actorName: string) =>
    this.transitionStatus(workflowId, '已发布', actorId, actorName, '发布低代码集成流程', (wf) => `流程「${wf.name}」(v${wf.version}) 已通过图谱与参数校验并发布上线。`, true);
  public pauseWorkflow = (workflowId: string, actorId: string, actorName: string) =>
    this.transitionStatus(workflowId, '已暂停', actorId, actorName, '暂停低代码集成流程', (wf) => `流程「${wf.name}」(v${wf.version}) 已暂停，禁止触发新的运行实例。`);
  public resumeWorkflow = (workflowId: string, actorId: string, actorName: string) =>
    this.transitionStatus(workflowId, '已发布', actorId, actorName, '恢复低代码集成流程', (wf) => `流程「${wf.name}」(v${wf.version}) 已恢复为已发布状态。`, true);

  public async executeWorkflow(params: { workflowId: string; inputPayload: Record<string, unknown>; idempotencyKey?: string; simulateTargetFailure?: boolean; actorId: string; actorName: string }): Promise<WorkflowRun> {
    const wf = this.db.getWorkflows().find((w) => w.id === params.workflowId);
    if (!wf) throw new Error(`未找到流程 ${params.workflowId}`);
    if (wf.status === '已暂停' || wf.status === '已停用') throw new Error(`流程「${wf.name}」当前状态为「${wf.status}」，已禁止运行，请先恢复发布`);
    const val = validateWorkflowDefinition(wf, this.db.getSources());
    if (!val.valid) throw new Error(`工作流定义校验失败，无法运行：${val.errors.join('；')}`);
    const normalizedWf: WorkflowDefinition = { ...wf, edges: val.normalizedEdges };
    const triggerNode = normalizedWf.nodes.find((n) => n.type === 'trigger');
    if (!triggerNode) throw new Error('工作流缺少触发器入口节点 (type="trigger")');

    const startedMs = Date.now(), startedAt = nowTimestamp();
    const idemKey = params.idempotencyKey || `wfrun:${wf.id}:${startedMs}`;
    const ctx: WorkflowExecutionContext = {
      currentData: { ...params.inputPayload }, sideEffects: { createdRiskAlertIds: [] }, visitedNodeIds: [],
      startedMs, idempotencyKey: idemKey, simulateTargetFailure: Boolean(params.simulateTargetFailure),
      initiatorId: params.actorId, initiatorName: params.actorName,
    };
    const run: WorkflowRun = {
      id: `WFR-${String(startedMs).slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`,
      workflowId: normalizedWf.id, workflowName: normalizedWf.name, status: '成功', startedAt, completedAt: startedAt,
      durationMs: 0, idempotencyKey: idemKey, inputPayload: params.inputPayload, outputPayload: ctx.currentData, nodeLogs: [],
    };
    return this.executeGraphFromNode({ wf: normalizedWf, run, ctx, startNodeId: triggerNode.id, actorId: params.actorId, actorName: params.actorName, auditAction: `运行低代码流程 (${run.id})` });
  }

  public async resolveWorkflowApproval(params: { runId: string; approved: boolean; comment?: string; actorId: string; actorName: string; actorRoleCode: string }): Promise<WorkflowRun> {
    const existingRun = this.db.getWorkflowRuns(200).find((r) => r.id === params.runId);
    if (!existingRun) throw new Error(`未找到工作流运行记录 ${params.runId}`);
    if (existingRun.status !== '等待审批' || !existingRun.pendingNodeId) throw new Error(`工作流运行记录 ${params.runId} 当前状态为「${existingRun.status}」，不处于待审批挂起状态`);
    const wf = this.db.getWorkflows().find((w) => w.id === existingRun.workflowId);
    if (!wf) throw new Error(`未找到关联工作流 ${existingRun.workflowId}`);
    const normalizedWf: WorkflowDefinition = { ...wf, edges: validateWorkflowDefinition(wf, this.db.getSources()).normalizedEdges };
    const approvalNode = normalizedWf.nodes.find((n) => n.id === existingRun.pendingNodeId);
    if (!approvalNode) throw new Error(`未找到挂起的审批节点 ${existingRun.pendingNodeId}`);

    const requiredRole = String(approvalNode.config.approverRole || 'DEPT_LEAD');
    const designatedId = approvalNode.config.approverId ? String(approvalNode.config.approverId) : undefined;
    if (params.actorRoleCode !== 'EXECUTIVE' && params.actorRoleCode !== requiredRole && params.actorId !== designatedId) {
      this.auditWf(params.actorId, params.actorName, wf.id, `工作流审批越权拦截 (${existingRun.id})`,
        `审批节点「${approvalNode.label}」要求角色 ${requiredRole}，当前角色 ${params.actorRoleCode} 无权审批。`, { category: '审批验收', result: '拒绝' });
      throw new Error(`权限不足：审批节点「${approvalNode.label}」要求角色 ${requiredRole} 或企业管理者权限`);
    }

    if (existingRun.pendingApprovalId) {
      const ap = this.db.getApprovals().find((a) => a.id === existingRun.pendingApprovalId);
      if (ap) {
        this.db.upsertApproval({ ...ap, approverId: params.actorId, status: params.approved ? '已批准' : '已驳回', decidedAt: nowTimestamp(), comment: params.comment || (params.approved ? '批准继续执行' : '审批驳回') });
      }
    }

    const ctx: WorkflowExecutionContext = (this.db.getWorkflowRunContext(existingRun.id) as unknown as WorkflowExecutionContext | null) || {
      currentData: { ...(existingRun.outputPayload || existingRun.inputPayload) }, sideEffects: { createdRiskAlertIds: [] },
      visitedNodeIds: existingRun.nodeLogs.map((l) => l.nodeId), startedMs: Date.now(), idempotencyKey: existingRun.idempotencyKey,
      simulateTargetFailure: false, initiatorId: params.actorId, initiatorName: params.actorName,
    };
    const run: WorkflowRun = { ...existingRun, nodeLogs: [...existingRun.nodeLogs], pendingNodeId: undefined, pendingApprovalId: undefined };
    const outgoing = normalizedWf.edges.filter((e) => e.source === approvalNode.id);

    run.nodeLogs.push({
      nodeId: approvalNode.id, nodeLabel: approvalNode.label, nodeType: 'approval', status: params.approved ? '成功' : '已驳回', durationMs: 1,
      detail: params.approved ? `审批人 ${params.actorName} 已批准：${params.comment || '同意继续执行'}` : `审批人 ${params.actorName} 驳回申请：${params.comment || '审批未通过'}`,
    });
    ctx.currentData.approvalDecision = params.approved ? 'approved' : 'rejected';
    ctx.currentData.approvalComment = params.comment || '';
    if (params.approved) ctx.currentData.approvedBy = params.actorId;

    const nextEdge = params.approved
      ? outgoing.find((e) => e.branch === 'approved') || outgoing.find((e) => e.branch === 'default')
      : outgoing.find((e) => e.branch === 'rejected');

    if (nextEdge) {
      return this.executeGraphFromNode({
        wf: normalizedWf, run, ctx, startNodeId: nextEdge.target, actorId: params.actorId, actorName: params.actorName,
        auditAction: params.approved ? `批准并恢复运行工作流 (${run.id})` : `驳回工作流审批并执行驳回分支 (${run.id})`,
        finalStatusOverride: params.approved ? undefined : '已驳回',
      });
    }

    run.status = params.approved ? '成功' : '已驳回';
    run.completedAt = nowTimestamp();
    run.durationMs = Math.max(1, Date.now() - ctx.startedMs);
    run.outputPayload = ctx.currentData;
    this.db.insertWorkflowRun(run, undefined);
    this.auditWf(params.actorId, params.actorName, wf.id, `${params.approved ? '批准' : '驳回'}工作流审批 (${run.id})`,
      params.approved ? `审批人 ${params.actorName} 批准后无后续节点，流程顺利结束。` : `审批人 ${params.actorName} 驳回了「${wf.name}」的节点「${approvalNode.label}」，流程终止为已驳回。`,
      { category: '审批验收' });
    return run;
  }

  private async executeGraphFromNode(params: {
    wf: WorkflowDefinition; run: WorkflowRun; ctx: WorkflowExecutionContext; startNodeId: string;
    actorId: string; actorName: string; auditAction: string; finalStatusOverride?: WorkflowRun['status'];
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
      if (ctx.visitedNodeIds.includes(node.id)) { run.errorMessage = `检测到运行时环路，节点 ${node.id} 被重复访问`; finalStatus = '失败'; break; }
      ctx.visitedNodeIds.push(node.id);
      const outgoing = wf.edges.filter((e) => e.source === node.id);
      const nextDefault = () => outgoing.find((e) => e.branch === 'default')?.target ?? null;
      const nStart = Date.now();
      const pushLog = (status: WorkflowRunNodeLog['status'], detail: string, durationMs = Math.max(1, Date.now() - nStart)) =>
        run.nodeLogs.push({ nodeId: node.id, nodeLabel: node.label, nodeType: node.type, status, durationMs, detail });

      try {
        if (node.type === 'trigger' || node.type === 'source') {
          if (node.type === 'source' && node.config.connectorId) {
            const bound = this.db.getSources().find((s) => s.id === String(node.config.connectorId));
            if (bound) ctx.currentData._sourceConnectorName = bound.name;
          }
          pushLog('成功', `已加载源数据（字段数：${Object.keys(ctx.currentData).length}）`);
          currentNodeId = nextDefault();
        } else if (node.type === 'mapping') {
          if (sourceConn) {
            const res = executeFieldMapping(ctx.currentData, sourceConn.fieldMappings);
            if (!res.success) throw new Error(res.errors.join('；'));
            ctx.currentData = { ...ctx.currentData, ...res.mapped };
            pushLog('成功', `完成 ${res.appliedRuleCount} 条字段映射转换${res.warnings.length ? `（告警：${res.warnings.join('；')}）` : ''}`);
          } else {
            pushLog('跳过', '未绑定源连接器映射规则，透传数据', 1);
          }
          currentNodeId = nextDefault();
        } else if (node.type === 'condition') {
          const evalRes = evaluateConditionConfig(node.config, ctx.currentData);
          pushLog('成功', evalRes.summary);
          const chosenBranch = evalRes.matched ? 'true' : 'false';
          const untakenBranch = evalRes.matched ? 'false' : 'true';
          const chosenEdge = outgoing.find((e) => e.branch === chosenBranch) || (evalRes.matched ? outgoing.find((e) => e.branch === 'default') : undefined);
          for (const skippedEdge of outgoing.filter((e) => e.branch === untakenBranch)) {
            const sn = nodeMap.get(skippedEdge.target);
            if (sn) run.nodeLogs.push({ nodeId: sn.id, nodeLabel: sn.label, nodeType: sn.type, status: '跳过', durationMs: 0, detail: `条件分支判定走 ${chosenBranch.toUpperCase()}，已跳过 ${untakenBranch.toUpperCase()} 分支节点` });
          }
          currentNodeId = chosenEdge?.target ?? null;
        } else if (node.type === 'approval') {
          const approverRole = String(node.config.approverRole || 'DEPT_LEAD');
          const approvalId = `AP-WF-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`;
          this.db.upsertApproval({
            id: approvalId, targetType: 'workflow_approval', targetId: run.id, title: `工作流人工审批：${wf.name} · ${node.label}`,
            requesterType: 'human', requesterId: ctx.initiatorId,
            approverId: node.config.approverId ? String(node.config.approverId) : this.pickApproverUserId(approverRole),
            status: '待审批', createdAt: nowTimestamp(), comment: `要求角色：${approverRole}`,
          } as Approval);
          pushLog('等待审批', `已挂起等待真实人工审批（审批单 ${approvalId}，要求角色 ${approverRole}）`);
          run.status = '等待审批'; run.pendingNodeId = node.id; run.pendingApprovalId = approvalId;
          run.completedAt = nowTimestamp(); run.durationMs = Math.max(1, Date.now() - ctx.startedMs); run.outputPayload = ctx.currentData;
          this.db.insertWorkflowRun(run, ctx as unknown as Record<string, unknown>);
          this.auditWf(params.actorId, params.actorName, wf.id, `工作流挂起等待审批 (${run.id})`,
            `流程「${wf.name}」执行至节点「${node.label}」挂起，生成审批单 ${approvalId}（要求角色 ${approverRole}）。`, { category: '审批验收' });
          return run;
        } else if (node.type === 'action') {
          const actionType = String(node.config.actionType || 'create_signal');
          if (actionType === 'create_signal') {
            if (!sourceConn) throw new Error('动作节点 create_signal 需要绑定有效的源连接器');
            const ingested = await this.connectorManager.ingestWebhook({
              connectorCode: sourceConn.code || sourceConn.id, payload: run.inputPayload,
              idempotencyKey: `${ctx.idempotencyKey}:ingest:${node.id}`, actorId: params.actorId, actorName: params.actorName,
            });
            ctx.currentData.createdSignalId = ingested.signal.id;
            if (!ingested.deduplicated) ctx.sideEffects.createdSignalId = ingested.signal.id;
            pushLog('成功', ingested.deduplicated ? `命中幂等键，复用已有信号 ${ingested.signal.id}` : `已写入收件箱生成信号 ${ingested.signal.id}`);
          } else if (actionType === 'send_message') {
            const msgRes = await this.connectorManager.sendOutboundMessage({
              connectorId: String(node.config.connectorId || wf.targetConnectorId),
              entityId: ctx.sideEffects.createdSignalId || String(ctx.currentData.sourceExternalId || wf.id),
              title: String(ctx.currentData.title || wf.name), status: String(node.config.messageStatus || '工作流通知'),
              summary: String(node.config.messageTemplate || ctx.currentData.rawContent || wf.name),
              idempotencyKey: `${ctx.idempotencyKey}:msg:${node.id}`, actorId: params.actorId, actorName: params.actorName, simulateFailure: ctx.simulateTargetFailure,
            });
            if (!msgRes.delivered) throw new Error(msgRes.message);
            pushLog('成功', msgRes.message, msgRes.latencyMs);
          } else if (actionType === 'tag_context') {
            const tags = node.config.tags && typeof node.config.tags === 'object'
              ? (node.config.tags as Record<string, unknown>) : { [String(node.config.tagKey || 'workflowTag')]: node.config.tagValue ?? node.label };
            ctx.currentData = { ...ctx.currentData, ...tags };
            pushLog('成功', `已写入分支业务标记：${JSON.stringify(tags)}`);
          } else {
            throw new Error(`不支持的动作类型：${actionType}`);
          }
          currentNodeId = nextDefault();
        } else if (node.type === 'exception') {
          pushLog('跳过', '异常补偿节点仅在关联节点发生失败时通过 on_error 边触发', 0);
          currentNodeId = nextDefault();
        } else if (node.type === 'target') {
          const wb = await this.connectorManager.writebackStatus({
            connectorId: String(node.config.connectorId || wf.targetConnectorId),
            entityId: ctx.sideEffects.createdSignalId || String(ctx.currentData.sourceExternalId || wf.id),
            status: String(node.config.writebackStatus || '已同步'), summary: String(ctx.currentData.title || wf.name),
            idempotencyKey: `${ctx.idempotencyKey}:target:${node.id}`, actorId: params.actorId, actorName: params.actorName, simulateFailure: ctx.simulateTargetFailure,
          });
          if (!wb.delivered) throw new Error(wb.message);
          ctx.currentData.targetWriteback = { connectorId: wb.connectorId, mode: wb.mode, externalReceiptId: wb.externalReceiptId, delivered: wb.delivered };
          pushLog('成功', wb.message, wb.latencyMs);
          currentNodeId = nextDefault();
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        run.errorMessage = msg;
        pushLog('失败', msg);
        const directErrEdge = outgoing.find((e) => e.branch === 'on_error');
        const directErrNode = directErrEdge ? nodeMap.get(directErrEdge.target) : undefined;
        const exceptionNode = directErrNode?.type === 'exception' ? directErrNode : wf.nodes.find((n) => n.type === 'exception');
        if (exceptionNode) {
          const comp = this.executeRealCompensation({ wf, run, ctx, failedNode: node, exceptionNode, errorMessage: msg, actorId: params.actorId, actorName: params.actorName });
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
    this.auditWf(params.actorId, params.actorName, wf.id, params.auditAction,
      `流程「${wf.name}」执行结果：${finalStatus}，耗时 ${run.durationMs}ms${run.errorMessage ? `，异常：${run.errorMessage}` : ''}${run.compensationSummary ? `，补偿：${run.compensationSummary}` : ''}。`,
      { result: finalStatus === '成功' ? '成功' : '失败' });
    return run;
  }

  private executeRealCompensation(params: {
    wf: WorkflowDefinition; run: WorkflowRun; ctx: WorkflowExecutionContext; failedNode: WorkflowNode;
    exceptionNode: WorkflowNode; errorMessage: string; actorId: string; actorName: string;
  }): { success: boolean; summary: string; log: WorkflowRunNodeLog } {
    const { wf, run, ctx, failedNode, exceptionNode, errorMessage } = params;
    const compStart = Date.now();
    const compAction = String(exceptionNode.config.compensationAction || 'rollback_all');
    try {
      if (exceptionNode.config.simulateCompensationFailure === true) throw new Error('模拟补偿回滚执行失败（目标回滚接口不可用）');
      const actionsExecuted: string[] = [];
      const ts = nowTimestamp();

      if ((compAction === 'rollback_signal' || compAction === 'rollback_all') && ctx.sideEffects.createdSignalId) {
        const sig = this.db.getSignals().find((s) => s.id === ctx.sideEffects.createdSignalId);
        if (sig) {
          this.db.upsertSignal({
            ...sig, status: '已忽略',
            failureReason: `工作流 ${wf.id} (${run.id}) 在节点「${failedNode.label}」失败，已执行自动补偿回滚：${errorMessage}`,
            processingHistory: [...sig.processingHistory, { id: `sph-comp-${Date.now()}`, timestamp: ts, actor: `WorkflowEngine (${wf.id})`, action: '异常补偿回滚', detail: `因下游节点「${failedNode.label}」失败，已自动撤销该信号并标记为已忽略。` }],
          });
          actionsExecuted.push(`已回滚并作废本流程新建信号 ${sig.id}（状态更新为已忽略）`);
        }
      }

      if (compAction === 'create_risk_alert' || exceptionNode.config.createRiskAlert === true) {
        const alertId = `RSK-WF-${Date.now().toString().slice(-6)}`;
        this.db.upsertRiskAlert({
          id: alertId, workItemId: String(ctx.currentData.workItemId || '') || this.db.getWorkItems()[0]?.id || 'WI-WORKFLOW',
          riskType: '执行失败', severity: '高', title: `工作流「${wf.name}」执行失败并触发补偿`, reason: `节点「${failedNode.label}」失败：${errorMessage}`,
          aiSuggestion: '请核查目标连接器凭据/网络白名单并人工确认补偿结果后重跑。', detectedAt: ts, status: '待处理', actionsTaken: [],
        } as RiskAlert);
        ctx.sideEffects.createdRiskAlertIds.push(alertId);
        actionsExecuted.push(`已生成高优异常告警 ${alertId}`);
      }

      const txId = `TX-COMP-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`;
      const summaryText = actionsExecuted.length > 0
        ? `${actionsExecuted.join('；')}；已写入补偿事务流水 ${txId}`
        : `节点「${failedNode.label}」失败前未产生待撤销的本地写入，已登记补偿事务流水 ${txId} 以阻断脏状态`;
      const maxRetries = Number(exceptionNode.config.maxRetries ?? 2);
      this.db.upsertTransaction({
        id: txId, idempotencyKey: `${ctx.idempotencyKey}:compensate:${exceptionNode.id}`, operation: `workflow.${wf.id}.compensate`,
        sourceSystem: wf.name, targetSystem: failedNode.label, entityType: ctx.sideEffects.createdSignalId ? 'Signal' : 'WorkflowRun',
        entityId: ctx.sideEffects.createdSignalId || run.id, status: '已补偿回滚', retryCount: maxRetries, maxRetries,
        compensationAction: summaryText, errorDetail: errorMessage, createdAt: ts, updatedAt: ts,
      } as TransactionRecord);
      this.auditWf(params.actorId, params.actorName, wf.id, `工作流执行真实补偿回滚 (${run.id})`, summaryText, { category: '异常告警', actorType: 'system', sourceRef: txId });
      return { success: true, summary: summaryText, log: { nodeId: exceptionNode.id, nodeLabel: exceptionNode.label, nodeType: 'exception', status: '补偿', durationMs: Math.max(1, Date.now() - compStart), detail: summaryText } };
    } catch (compErr) {
      const compMsg = compErr instanceof Error ? compErr.message : String(compErr);
      return { success: false, summary: `补偿回滚失败：${compMsg}`, log: { nodeId: exceptionNode.id, nodeLabel: exceptionNode.label, nodeType: 'exception', status: '失败', durationMs: Math.max(1, Date.now() - compStart), detail: `补偿动作执行失败：${compMsg}` } };
    }
  }

  private pickApproverUserId(approverRole: string): string {
    const matchedRole = this.db.getRoles().find((r) => r.code === approverRole);
    const users = this.db.getUsers();
    const candidate = matchedRole ? users.find((u) => u.roleId === matchedRole.id) : undefined;
    return candidate?.id || users.find((u) => u.id === 'usr-shen')?.id || users[0]?.id || 'usr-shen';
  }
}
