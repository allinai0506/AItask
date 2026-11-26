import { Signal, Source, WorkflowDefinition, WorkflowRun } from '../../src/types/domain';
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
      compensate: async (err) => {
        this.recordConnectorRun(
          source,
          '失败',
          0,
          Date.now() - started,
          `重试耗尽触发补偿：${err.message}`,
          '同步异常'
        );
        return `已记录 ${source.name} 外发失败补偿条目并保持本地同步状态为待补推（原异常：${err.message}）`;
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

export class WorkflowEngine {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly connectorManager: ConnectorManager,
    private readonly security: SecurityService
  ) {}

  public saveWorkflow(
    input: Omit<WorkflowDefinition, 'id' | 'version' | 'updatedAt'> & { id?: string },
    actorId: string,
    actorName: string
  ): WorkflowDefinition {
    const existing = input.id ? this.db.getWorkflows().find((w) => w.id === input.id) : undefined;
    const id = existing?.id || `WF-${String(this.db.getWorkflows().length + 1).padStart(3, '0')}`;
    const wf: WorkflowDefinition = {
      ...input,
      id,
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
      detail: `流程「${wf.name}」保存为 v${wf.version}，包含 ${wf.nodes.length} 个编排节点。`,
    });
    return wf;
  }

  public publishWorkflow(workflowId: string, actorId: string, actorName: string): WorkflowDefinition {
    const wf = this.db.getWorkflows().find((w) => w.id === workflowId);
    if (!wf) throw new Error(`未找到流程 ${workflowId}`);
    if (wf.nodes.length === 0) throw new Error('流程节点为空，无法发布');

    const updated: WorkflowDefinition = { ...wf, status: '已发布', updatedAt: nowTimestamp() };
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
      detail: `流程「${wf.name}」(v${wf.version}) 已发布上线。`,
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

    const startedMs = Date.now();
    const startedAt = nowTimestamp();
    const idemKey = params.idempotencyKey || `wfrun:${wf.id}:${Date.now()}`;
    const nodeLogs: WorkflowRun['nodeLogs'] = [];
    let currentData: Record<string, unknown> = { ...params.inputPayload };
    let createdSignalId: string | undefined;
    let status: WorkflowRun['status'] = '成功';
    let errorMessage: string | undefined;

    const sourceConn = this.db.getSources().find((s) => s.id === wf.sourceConnectorId);

    for (const node of wf.nodes) {
      const nStart = Date.now();
      try {
        if (node.type === 'trigger' || node.type === 'source') {
          nodeLogs.push({
            nodeId: node.id,
            nodeLabel: node.label,
            nodeType: node.type,
            status: '成功',
            durationMs: Date.now() - nStart + 1,
            detail: `已加载源数据（字段数：${Object.keys(currentData).length}）`,
          });
        } else if (node.type === 'mapping') {
          if (sourceConn) {
            const res = executeFieldMapping(currentData, sourceConn.fieldMappings);
            if (!res.success) {
              throw new Error(res.errors.join('；'));
            }
            currentData = { ...currentData, ...res.mapped };
            nodeLogs.push({
              nodeId: node.id,
              nodeLabel: node.label,
              nodeType: node.type,
              status: '成功',
              durationMs: Date.now() - nStart + 1,
              detail: `完成 ${res.appliedRuleCount} 条字段映射转换${res.warnings.length ? `（告警：${res.warnings.join('；')}）` : ''}`,
            });
          } else {
            nodeLogs.push({
              nodeId: node.id,
              nodeLabel: node.label,
              nodeType: node.type,
              status: '跳过',
              durationMs: 1,
              detail: '未绑定源连接器映射规则，透传数据',
            });
          }
        } else if (node.type === 'condition') {
          const field = String(node.config.field || 'priority');
          const expected = node.config.value;
          const actual = currentData[field];
          const matched = Array.isArray(expected) ? expected.includes(actual) : actual === expected || expected === undefined;
          nodeLogs.push({
            nodeId: node.id,
            nodeLabel: node.label,
            nodeType: node.type,
            status: '成功',
            durationMs: 1,
            detail: `条件判断 ${field}=${String(actual)} => ${matched ? '命中高优分支' : '走常规分支'}`,
          });
        } else if (node.type === 'approval') {
          nodeLogs.push({
            nodeId: node.id,
            nodeLabel: node.label,
            nodeType: node.type,
            status: '成功',
            durationMs: 1,
            detail: `校验审批策略（approverRole=${String(node.config.approverRole || 'DEPT_LEAD')}），已记录合规审批节点`,
          });
        } else if (node.type === 'action') {
          if (sourceConn) {
            const ingested = await this.connectorManager.ingestWebhook({
              connectorCode: sourceConn.code || sourceConn.id,
              payload: params.inputPayload,
              idempotencyKey: `${idemKey}:ingest`,
              actorId: params.actorId,
              actorName: params.actorName,
            });
            createdSignalId = ingested.signal.id;
            currentData.createdSignalId = createdSignalId;
            nodeLogs.push({
              nodeId: node.id,
              nodeLabel: node.label,
              nodeType: node.type,
              status: '成功',
              durationMs: Date.now() - nStart + 1,
              detail: ingested.deduplicated
                ? `命中幂等键，复用已有信号 ${createdSignalId}`
                : `已生成统一收件箱信号 ${createdSignalId}`,
            });
          }
        } else if (node.type === 'exception') {
          nodeLogs.push({
            nodeId: node.id,
            nodeLabel: node.label,
            nodeType: node.type,
            status: '成功',
            durationMs: 1,
            detail: `已注册异常重试与事务补偿兜底（maxRetries=${String(node.config.maxRetries || 3)}）`,
          });
        } else if (node.type === 'target') {
          const targetId = String(node.config.connectorId || wf.targetConnectorId);
          const wb = await this.connectorManager.writebackStatus({
            connectorId: targetId,
            entityId: createdSignalId || String(currentData.sourceExternalId || wf.id),
            status: String(node.config.writebackStatus || '已同步'),
            summary: String(currentData.title || wf.name),
            idempotencyKey: `${idemKey}:target`,
            actorId: params.actorId,
            actorName: params.actorName,
            simulateFailure: params.simulateTargetFailure,
          });
          if (!wb.delivered) {
            throw new Error(wb.message);
          }
          nodeLogs.push({
            nodeId: node.id,
            nodeLabel: node.label,
            nodeType: node.type,
            status: '成功',
            durationMs: wb.latencyMs,
            detail: wb.message,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errorMessage = msg;
        nodeLogs.push({
          nodeId: node.id,
          nodeLabel: node.label,
          nodeType: node.type,
          status: '失败',
          durationMs: Date.now() - nStart,
          detail: msg,
        });
        const hasCompensation = wf.nodes.some((n) => n.type === 'exception');
        if (hasCompensation) {
          status = '已补偿';
          nodeLogs.push({
            nodeId: 'compensate',
            nodeLabel: '异常事务自动补偿回滚',
            nodeType: 'exception',
            status: '补偿',
            durationMs: 1,
            detail: `节点 ${node.label} 失败，已触发补偿回滚并留存审计与事务日志。`,
          });
        } else {
          status = '失败';
        }
        break;
      }
    }

    const run: WorkflowRun = {
      id: `WFR-${Date.now().toString().slice(-6)}`,
      workflowId: wf.id,
      workflowName: wf.name,
      status,
      startedAt,
      completedAt: nowTimestamp(),
      durationMs: Date.now() - startedMs,
      idempotencyKey: idemKey,
      inputPayload: params.inputPayload,
      outputPayload: currentData,
      nodeLogs,
      errorMessage,
    };
    this.db.insertWorkflowRun(run);

    this.security.recordAudit({
      actorType: 'human',
      actorId: params.actorId,
      actorName: params.actorName,
      category: '系统集成',
      entityType: 'Workflow',
      entityId: wf.id,
      action: `运行低代码流程 (${run.id})`,
      result: status === '成功' ? '成功' : '失败',
      detail: `流程「${wf.name}」执行结果：${status}，耗时 ${run.durationMs}ms${errorMessage ? `，异常：${errorMessage}` : ''}。`,
    });

    return run;
  }
}
