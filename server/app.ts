import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { newWorkItemId } from './db/workItemIdentity';
import {
  AgentDistilledRule,
  CapabilityPackId,
  ConfidentialityLevel,
  DelegationScopeType,
  Department,
  Evidence,
  ExtensionConfigKey,
  PermissionDelegation,
  Priority,
  Project,
  ProjectMemberRole,
  Role,
  RoleDataScope,
  SevenElementsDraft,
  Signal,
  WorkItem,
  WorkItemStatus,
} from '../src/types/domain';
import { EnterpriseSkillRegistry } from './agents/enterpriseSkills';
import { ExecutionRuntimeAndMasterAgent } from './agents/executionRuntime';
import { GoalAgentEngine } from './agents/goalAgentEngine';
import { PersonalApprovalAgentService } from './agents/personalApprovalAgent';
import { AutomatedRiskMonitor } from './agents/riskMonitor';
import { UnifiedCapabilityBus } from './agents/unifiedCapabilityBus';
import { UnifiedElectronicFence } from './agents/unifiedElectronicFence';
import { WorkDiscoveryEngine } from './agents/workDiscoveryEngine';
import { AnalyticsService } from './analytics/analyticsService';
import { ConnectorManager, WorkflowEngine } from './connectors/connectorAndWorkflowEngine';
import { MailboxService } from './connectors/mailboxService';
import { TransactionManager } from './connectors/mappingAndTransaction';
import { WeaverOaService } from './connectors/weaverOaService';
import { HAFlowDatabase } from './db/database';
import {
  deployEnterpriseDemoPack,
  isValidDemoPackId,
  isValidDemoPackMode,
  type DemoPackDeployMode,
  type DemoPackId,
} from './db/demoPack';
import { generateIndustryDemoSample, isValidDemoSampleType } from './demo/demoSampleGenerator';
import { hashPasswordWithSalt, nowTimestamp, todayIso } from './db/seedBootstrap';
import { DocStudioService } from './docstudio/docStudioService';
import { KnowledgeHubService } from './knowledge/knowledgeService';
import { HotReadResponseCache } from './http/responseCache';
import { defaultLLMClient, EnterpriseLLMClient } from './llm/llmClient';
import { ConnectorActionService } from './platform/connectorActionService';
import { DeliveryAcceptanceService } from './platform/deliveryAcceptanceService';
import { PlatformAdminService } from './platform/platformAdminService';
import { SkillEvolutionService } from './platform/skillEvolutionService';
import { AiGatewayService } from './aibase/aiGatewayService';
import { BsCopilotService } from './aibase/bsCopilotService';
import { CsDesktopAgentService } from './aibase/csDesktopAgentService';
import { HybridRagService } from './aibase/hybridRagService';
import { McpBridgeService } from './aibase/mcpBridgeService';
import { MultiTenantRebacService } from './aibase/multiTenantRebacService';
import { PythonSandboxService } from './aibase/pythonSandboxService';
import { EnterpriseOntologyService } from './aibase/enterpriseOntologyService';
import { SemanticLayerService } from './aibase/semanticLayerService';
import { TelemetryAndGateService } from './aibase/telemetryAndGateService';
import { VendorDomAdapterService } from './aibase/vendorDomAdapterService';
import { createAiBaseM2Router } from './routes/aiBaseM2Routes';
import { buildWebMcpManifest, createAiBaseM3Router } from './routes/aiBaseM3Routes';
import { createAiBaseM4Router } from './routes/aiBaseM4Routes';
import { createAiBaseRouter } from './routes/aiBaseRoutes';
import { createDocStudioRouter } from './routes/docStudioRoutes';
import { createGoalAgentRouter } from './routes/goalAgentRoutes';
import {
  auditHuman,
  createIntegrationAndAnalyticsRouter,
  sanitizePriority,
  wrap,
} from './routes/integrationAndAnalyticsRoutes';
import { createKnowledgeHubRouter } from './routes/knowledgeRoutes';
import { createMailboxRouter } from './routes/mailboxRoutes';
import { createPersonalApprovalRouter } from './routes/personalApprovalRoutes';
import { ConfigAssetService } from './configAssets/configAssetService';
import { createConfigAssetRouter } from './routes/configAssetRoutes';
import {
  E9_LOADER_VERSION,
  E9_PROTOCOL_REVISION,
  E9_REQUIRED_BACKFILL_CAPABILITIES,
} from './connectors/e9LoaderContract';
import { E9WorkbenchService } from './connectors/e9WorkbenchService';
import { createE9WorkbenchRouter } from './routes/e9WorkbenchRoutes';
import { createPlatformAdminRouter } from './routes/platformAdminRoutes';
import { createRbacGovernanceRouter } from './routes/rbacGovernanceRoutes';
import {
  ALL_PERMISSION_ACTIONS,
  clearSessionCookie,
  CONFIDENTIALITY_LABELS,
  DATA_SCOPE_LABELS,
  extractSessionTokenFromRequest,
  isProductionEnv,
  maskEmailAddress,
  PermissionAction,
  SecurityService,
  setSessionCookie,
  VALID_PERMISSION_SET,
} from './security/auditAndRbac';
import { resolveEmbedSecurityPolicy } from './security/embedPolicy';
import { EmbedTicketService } from './security/embedTicketService';
import { validateRuntimeSecurityConfig } from './security/runtimeConfig';
import { WeComOAuthService } from './security/wecomOAuth';
import { DeliverableAcceptanceReviewer } from './skills/acceptanceReviewer';
import { recommendAssignees } from './skills/assigneeMatcher';
import { parseUploadedDocument, sanitizeDocumentFileName } from './skills/documentParser';
import { FieldCollectionSkill } from './skills/fieldCollectionSkill';
import {
  formatSevenElementsError,
  isFormalWorkItemStatus,
  isValidIsoDate,
  validateSevenElements,
  validateWorkItemSubtasks,
} from './skills/sevenElements';
import { TaskSchedulingSkill } from './skills/taskSchedulingSkill';
import { runScopedHybridSearch, SearchEntityFilter, SearchMode } from './search/hybridSearch';
import { CAPABILITY_PACK_CATALOG, resolveEnabledCapabilityPacks } from '../src/utils/capabilities';

const VALID_DATA_SCOPES = new Set<RoleDataScope>([
  'enterprise',
  'dept_and_sub',
  'department',
  'custom_departments',
  'project',
  'self',
  'integration',
  'self_department',
]);
const ROLE_CODE_PATTERN = /^[A-Z][A-Z0-9_]{2,31}$/;
const AVATAR_PALETTE = ['#1D4ED8', '#0F766E', '#7C3AED', '#B45309', '#BE123C', '#0369A1', '#4338CA'];
const VALID_RULE_STATUSES = new Set<AgentDistilledRule['status']>(['已发布生效', '待人工审核', '已停用']);
const ALLOWED_EXTENSION_KEYS = new Set<ExtensionConfigKey>(['bridge_storage', 'directory_sso']);
const FORBIDDEN_SECRET_KEY_REGEX = /(secret|password|passwd|token|apikey|api_key|privatekey|private_key|accesskey|access_key)/i;
const VALID_PROJECT_ROLES = new Set<ProjectMemberRole>(['project_admin', 'project_editor', 'project_viewer']);
const VALID_CONFIDENTIALITY_LEVELS = new Set<ConfidentialityLevel>(['public', 'confidential', 'top_secret']);
const VALID_DELEGATION_SCOPES = new Set<DelegationScopeType>(['all_approvals', 'department_management', 'role_permissions']);
const DELEGATION_SCOPE_LABELS: Record<DelegationScopeType, string> = {
  all_approvals: '审批代签（任务/流程/高风险审批）',
  department_management: '部门日常管理代管',
  role_permissions: '指定角色权限代理',
};
const MAX_DELEGATION_DAYS = 90;
const MAX_TEMP_GRANT_DAYS = 366;

function parseConfidentialityLevel(raw: unknown, fallback: ConfidentialityLevel = 'public'): ConfidentialityLevel | null {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const val = String(raw).trim() as ConfidentialityLevel;
  return VALID_CONFIDENTIALITY_LEVELS.has(val) ? val : null;
}

/** RFC 9110 §12.5.3 compliant Accept-Encoding parser for gzip negotiation (fixes I6b). */
export function acceptsGzipEncoding(header: string | undefined): boolean {
  if (!header) return false;
  let explicitGzipQ: number | null = null;
  let wildcardQ: number | null = null;
  for (const rawPart of header.split(',')) {
    const part = rawPart.trim().toLowerCase();
    if (!part) continue;
    const [encodingRaw, ...params] = part.split(';').map((s) => s.trim());
    let q = 1;
    for (const p of params) {
      const m = /^q\s*=\s*([0-9.]+)$/.exec(p);
      if (m) {
        const parsed = Number(m[1]);
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    if (encodingRaw === 'gzip' || encodingRaw === 'x-gzip') explicitGzipQ = explicitGzipQ === null ? q : Math.max(explicitGzipQ, q);
    else if (encodingRaw === '*') wildcardQ = wildcardQ === null ? q : Math.max(wildcardQ, q);
  }
  return explicitGzipQ !== null ? explicitGzipQ > 0 : wildcardQ !== null && wildcardQ > 0;
}

function findForbiddenSecretKey(obj: unknown, depth = 0): string | null {
  if (depth > 8) return 'max_nesting_depth_exceeded';
  if (!obj || typeof obj !== 'object') return null;
  if (Array.isArray(obj)) {
    for (const item of obj) { const hit = findForbiddenSecretKey(item, depth + 1); if (hit) return hit; }
    return null;
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (FORBIDDEN_SECRET_KEY_REGEX.test(k)) return k;
    const hit = findForbiddenSecretKey(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}

const pickBackupMeta = (b: {
  backupId: string; fileName: string; createdAt: string; label: string; sizeBytes: number;
  sha256: string; appliedMigrationsCount: number; latestMigration: string | null;
  auditLogCount: number; workItemCount: number; integrityOk: boolean;
}) => ({
  backupId: b.backupId, fileName: b.fileName, createdAt: b.createdAt, label: b.label, sizeBytes: b.sizeBytes,
  sha256: b.sha256, appliedMigrationsCount: b.appliedMigrationsCount, latestMigration: b.latestMigration,
  auditLogCount: b.auditLogCount, workItemCount: b.workItemCount, integrityOk: b.integrityOk,
});

export function createHAFlowApp(options?: {
  dbPath?: string;
  llmClient?: EnterpriseLLMClient;
  fetchImpl?: typeof fetch;
  documentParser?: typeof parseUploadedDocument;
  isShuttingDown?: () => boolean;
  checkStaticAssets?: boolean;
  enabledPacks?: string;
  embedAllowedOrigins?: string;
}) {
  const startedAtMs = Date.now();
  const capabilities = resolveEnabledCapabilityPacks(
    options?.enabledPacks !== undefined ? options.enabledPacks : process.env.HAFLOW_ENABLED_PACKS
  );
  const embedPolicy = resolveEmbedSecurityPolicy(
    options?.embedAllowedOrigins !== undefined ? options.embedAllowedOrigins : process.env.HAFLOW_EMBED_ALLOWED_ORIGINS
  );
  const enabledPackSet = new Set<CapabilityPackId>(capabilities.enabledPacks);
  const hasPack = (pack: CapabilityPackId) => enabledPackSet.has(pack);
  const db = new HAFlowDatabase(options?.dbPath);
  const llm = options?.llmClient || defaultLLMClient;
  const parseDoc = options?.documentParser || parseUploadedDocument;
  const security = new SecurityService(db);
  const txManager = new TransactionManager(db, security);
  const fieldCollection = new FieldCollectionSkill(db, llm, security);
  const mailboxService = new MailboxService(db, security, fieldCollection, {
    enableAutoPolling: options?.dbPath === undefined && process.env.NODE_ENV !== 'test',
  });
  const schedulingSkill = new TaskSchedulingSkill(db, llm, security);
  const discoveryEngine = new WorkDiscoveryEngine(db, llm, security);
  const connectorManager = new ConnectorManager(db, fieldCollection, txManager, security, { fetchImpl: options?.fetchImpl });
  const runtime = new ExecutionRuntimeAndMasterAgent(db, llm, schedulingSkill, security, discoveryEngine, connectorManager);
  const recoveryReport = runtime.recoverPersistedExecutions();
  const riskMonitor = new AutomatedRiskMonitor(db, security, connectorManager);
  const workflowEngine = new WorkflowEngine(db, connectorManager, security);
  const analytics = new AnalyticsService(db, llm);
  const knowledge = new KnowledgeHubService(db, llm);
  const docStudio = new DocStudioService(db, knowledge, llm);
  const weaverOaService = new WeaverOaService(db, security, fieldCollection, { fetchImpl: options?.fetchImpl });
  connectorManager.attachWeaverOaService(weaverOaService);
  const connectorActions = new ConnectorActionService(db, { fetchImpl: options?.fetchImpl, weaverOaService });
  const platformAdmin = new PlatformAdminService(db, knowledge, llm, connectorActions);
  const enterpriseSkills = new EnterpriseSkillRegistry(db, knowledge, docStudio, connectorManager, platformAdmin, llm, connectorActions, security);
  enterpriseSkills.registerOntoToolExecutor(runtime.toolExecutor);
  const goalAgent = new GoalAgentEngine(db, llm, enterpriseSkills, connectorManager, platformAdmin, security);
  const approvalAgent = new PersonalApprovalAgentService(db, llm, security, runtime, workflowEngine, platformAdmin);
  const acceptanceReviewer = new DeliverableAcceptanceReviewer(db, llm, security);
  const wecomOAuth = new WeComOAuthService(db, security, { fetchImpl: options?.fetchImpl });
  const embedTickets = new EmbedTicketService(db, security, embedPolicy);
  const aiGateway = new AiGatewayService(db, security, llm);
  const bsCopilot = new BsCopilotService(db, security, aiGateway);
  const pythonSandbox = new PythonSandboxService(db, security);
  const semanticLayer = new SemanticLayerService(db, security);
  const enterpriseOntology = new EnterpriseOntologyService(db, security);
  const hybridRag = new HybridRagService(db, security);
  const csDesktopAgent = new CsDesktopAgentService(db, security, bsCopilot);
  const mcpBridge = new McpBridgeService(db, security, aiGateway, bsCopilot);
  mcpBridge.attachM2Services({ semanticLayer, pythonSandbox });
  mcpBridge.attachOntologyService(enterpriseOntology);
  mcpBridge.attachConnectorServices({ connectorActions, weaverOaService });
  enterpriseOntology.attachDataServices({ connectorActions, weaverOaService, mcpBridge, knowledge });
  enterpriseSkills.attachMcpBridge(mcpBridge);
  enterpriseSkills.attachOntologyService(enterpriseOntology);
  const skillEvolution = new SkillEvolutionService(db, platformAdmin, enterpriseSkills, security);
  enterpriseSkills.setTraceRecorder((trace) => skillEvolution.recordTrace(trace));
  const deliveryAcceptance = new DeliveryAcceptanceService(
    db,
    security,
    capabilities,
    embedPolicy,
    llm,
    weaverOaService
  );
  const configAssets = new ConfigAssetService(db, security, {
    isLlmConfigured: () => llm.getStatus().configured,
    getConnectorHealth: () => {
      const weaverRuntime = weaverOaService.resolveRuntime();
      const map: Record<string, { configured: boolean; available: boolean; message?: string }> = {
        weaver_oa_e9: {
          configured: Boolean(weaverRuntime.apiBaseUrl && weaverRuntime.appId),
          available: Boolean(weaverRuntime.config.enabled && weaverRuntime.apiBaseUrl && weaverRuntime.appId),
          message: !weaverRuntime.apiBaseUrl || !weaverRuntime.appId ? '外部凭据未配置（external_env_required）' : weaverRuntime.config.enabled ? '已启用' : '连接器已禁用',
        },
      };
      for (const s of db.getSources()) {
        map[s.id] = {
          configured: s.connectionStatus !== '待配置' && s.connectionStatus !== '待配置外部凭据',
          available: s.connectionStatus === '已连接',
          message: `连接器状态：${s.connectionStatus}`,
        };
        if (s.code) map[s.code] = map[s.id];
      }
      return map;
    },
  });
  configAssets.ensureBuiltinTemplates();
  const e9Workbench = new E9WorkbenchService(db, security, configAssets, {
    isLlmConfigured: () => llm.getStatus().configured,
    getWeaverOaService: () => weaverOaService,
  });
  const capabilityBus = new UnifiedCapabilityBus(enterpriseSkills, security);
  const electronicFence = new UnifiedElectronicFence(db, platformAdmin, enterpriseSkills, security);
  capabilityBus.attachMcpBridge(mcpBridge);
  capabilityBus.attachElectronicFence(electronicFence);
  capabilityBus.attachToolExecutor(runtime.toolExecutor);
  approvalAgent.attachElectronicFence(electronicFence);
  approvalAgent.attachWeaverOaService(weaverOaService);
  goalAgent.attachCapabilityBus(capabilityBus);
  goalAgent.attachOntologyService(enterpriseOntology);
  mcpBridge.attachCapabilityBus(capabilityBus);
  const multiTenantRebac = new MultiTenantRebacService(db, security);
  const telemetryAndGate = new TelemetryAndGateService(db, security, {
    mcpBridge,
    semanticLayer,
    hybridRag,
    pythonSandbox,
  });
  const vendorDomAdapters = new VendorDomAdapterService(db, security, aiGateway, bsCopilot);
  if (typeof llm.setGatewayInterceptor === 'function') {
    llm.setGatewayInterceptor({
      beforePrompt: (prompt) => aiGateway.applyPiiPolicy(prompt).redactedText,
      resolveGatewayOverride: () => {
        const p = aiGateway.getPolicy();
        return p.gatewayMode !== 'direct' && p.gatewayBaseUrl ? { mode: p.gatewayMode, baseUrl: p.gatewayBaseUrl } : null;
      },
      onFailClosed: () => aiGateway.recordFailClosedBlock(),
    });
  }

  const auth = security.requireAuth;
  const orgAdmin = security.requirePermission('org:manage');
  const roleAdmin = security.requirePermission('role:manage');
  const checkDraining = () => Boolean(options?.isShuttingDown?.());
  const resolveOrigin = (req: express.Request): string | undefined => {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.get('host') || '').split(',')[0].trim();
    return host ? `${proto}://${host}` : undefined;
  };
  const clientIpOf = (req: express.Request) => String(req.ip || req.socket?.remoteAddress || 'unknown');

  const app = express();
  app.use(express.json({
    limit: '12mb',
    verify: (req, _res, buf) => {
      if (req.url && req.url.includes('webhook')) {
        (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      }
    },
  }));

  // Strictly scope CSP frame-ancestors to /embed/* routes so the main workspace remains unaffected
  app.use((req, res, next) => {
    if (req.path === '/embed' || req.path.startsWith('/embed/')) {
      res.setHeader('Content-Security-Policy', `frame-ancestors ${embedPolicy.frameAncestorsDirective}`);
    }
    next();
  });

  // Read-only allowlisted preview documents for the local /e9-forms Weaver E9 form layout showcase
  const E9_DEMO_DOCS: Record<string, { title: string; body: string }> = {
    'accept-proof-e9-pay': {
      title: '项目服务验收证明（本地演示原件）',
      body: [
        '【本地演示文件 · 非真实客户单据】',
        '文档类型：项目服务验收证明',
        '对应流程：费用款项支付（wf_expense_pay_e9）',
        '演示单号：FKSQ-20260807-0012',
        '供应商：星云机电维保有限公司',
        '验收内容：2026 年 Q2 园区配电与空调例行巡检保养已完成，各项运行指标正常。',
        '验收结论：验收合格，具备合同约定付款节点条件。',
        '验收日期：2026-08-05',
      ].join('\n'),
    },
    'contract-e9-pay': {
      title: '年度维保框架合同节选（本地演示原件）',
      body: [
        '【本地演示文件 · 非真实客户合同】',
        '合同编号：HT-2026-YW-018',
        '合同总价（含税）：120,000.00 元',
        '付款节点：分季度验收合格后 15 个工作日内支付当期服务费。',
        '必要附件：服务验收证明、增值税专用发票、对账单。',
      ].join('\n'),
    },
  };
  app.get('/demo/e9-attachments/:docId', (req, res) => {
    const docId = String(req.params.docId || '').trim();
    const doc = Object.prototype.hasOwnProperty.call(E9_DEMO_DOCS, docId) ? E9_DEMO_DOCS[docId] : null;
    if (!doc) {
      res.status(404).type('text/plain; charset=utf-8').send('未找到对应的演示原件');
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.type('text/plain; charset=utf-8').send(`${doc.title}\n${'='.repeat(36)}\n${doc.body}\n`);
  });

  const responseCache = new HotReadResponseCache(db, security, llm);
  // W3C WebMCP standard public tool discovery descriptor (only active when pack-aibase is enabled)
  app.get('/.well-known/webmcp.json', (req, res) => {
    if (!hasPack('pack-aibase')) {
      res.status(404).json({
        error: `当前部署模式（${capabilities.profileLabel}）未启用能力包 pack-aibase`,
        code: 'CAPABILITY_PACK_DISABLED',
        pack: 'pack-aibase',
      });
      return;
    }
    res.json(buildWebMcpManifest(mcpBridge, resolveOrigin(req)));
  });
  const api = express.Router();
  api.use(telemetryAndGate.createTracingMiddleware());

  // Server-side capability pack enforcement (Fail-Closed: disabled packs return 404 CAPABILITY_PACK_DISABLED)
  const denyDisabledPack = (res: express.Response, pack: CapabilityPackId) => {
    const meta = CAPABILITY_PACK_CATALOG[pack];
    res.status(404).json({
      error: `当前部署模式（${capabilities.profileLabel}）未启用能力包「${meta?.name || pack}」（${pack}）`,
      code: 'CAPABILITY_PACK_DISABLED',
      pack,
      enabledPacks: capabilities.enabledPacks,
    });
  };
  api.use((req, res, next) => {
    const p = req.path;
    if (
      p === '/system/capabilities' ||
      p.startsWith('/health') ||
      p.startsWith('/auth') ||
      p === '/bootstrap' ||
      p === '/search' ||
      p.startsWith('/rbac') ||
      p.startsWith('/organization') ||
      p.startsWith('/departments') ||
      p.startsWith('/users') ||
      p.startsWith('/directory-sync') ||
      p.startsWith('/extension-configs') ||
      p.startsWith('/audit-logs') ||
      p.startsWith('/admin/db') ||
      p.startsWith('/config-assets') ||
      p === '/admin/reset'
    ) {
      return next();
    }
    if (p.startsWith('/approval-agent') || p.startsWith('/demo/e9-forms')) {
      if (!hasPack('pack-approval')) { denyDisabledPack(res, 'pack-approval'); return; }
      return next();
    }
    if (
      p.startsWith('/connectors/weaver-oa') ||
      p === '/connectors/catalog' ||
      p === '/connectors/diagnostics' ||
      p === '/webhooks/weaver-oa'
    ) {
      if (!hasPack('pack-approval') && !hasPack('pack-agents')) { denyDisabledPack(res, 'pack-approval'); return; }
      return next();
    }
    if (p === '/documents/parse') {
      if (!hasPack('pack-tasks') && !hasPack('pack-knowledge') && !hasPack('pack-approval')) {
        denyDisabledPack(res, 'pack-knowledge');
        return;
      }
      return next();
    }
    if (
      p.startsWith('/workitems') ||
      p.startsWith('/projects') ||
      p.startsWith('/signals') ||
      p.startsWith('/mailboxes') ||
      p.startsWith('/dependencies') ||
      p.startsWith('/risks') ||
      p.startsWith('/dashboards') ||
      p.startsWith('/analytics') ||
      p.startsWith('/discoveries') ||
      p.startsWith('/assignees')
    ) {
      if (!hasPack('pack-tasks')) { denyDisabledPack(res, 'pack-tasks'); return; }
      return next();
    }
    if (p.startsWith('/knowledge') || p.startsWith('/doc-studio')) {
      if (!hasPack('pack-knowledge')) { denyDisabledPack(res, 'pack-knowledge'); return; }
      return next();
    }
    if (
      p.startsWith('/goal-agent') ||
      p.startsWith('/executions') ||
      p.startsWith('/agents/') ||
      p.startsWith('/agent-rules') ||
      p.startsWith('/workflows') ||
      p.startsWith('/workflow-runs') ||
      p.startsWith('/transactions') ||
      p.startsWith('/connectors') ||
      p.startsWith('/webhooks')
    ) {
      if (!hasPack('pack-agents')) { denyDisabledPack(res, 'pack-agents'); return; }
      return next();
    }
    if (p.startsWith('/ai-base')) {
      if (!hasPack('pack-aibase')) { denyDisabledPack(res, 'pack-aibase'); return; }
      return next();
    }
    next();
  });

  // Proxy-safe error translation (opt-in via X-HAFlow-Proxy-Safe-Errors: 1) + Hot-GET ETag/pre-compressed cache + RFC 9110 gzip negotiation
  api.use((req, res, next) => {
    const proxySafe = req.header('x-haflow-proxy-safe-errors') === '1';
    const isHead = req.method === 'HEAD';
    const acceptsGzip = !isHead && acceptsGzipEncoding(req.header('accept-encoding'));
    const cacheCheck = isHead
      ? { handled: false, cacheable: false, startMutationVersion: db.mutationVersion, startRbacVersion: db.rbacVersion }
      : responseCache.tryServe(req, res, acceptsGzip);
    if (cacheCheck.handled) return;

    const originalJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (proxySafe && (res.statusCode === 403 || res.statusCode === 502 || res.statusCode === 503 || res.statusCode === 504)) {
        res.setHeader('X-HAFlow-Original-Status', String(res.statusCode));
        res.status(422);
      }
      const noBody = res.statusCode < 200 || res.statusCode === 204 || res.statusCode === 304;
      if (!isHead && !noBody && !res.headersSent) {
        const jsonStr = JSON.stringify(body);
        if (jsonStr) {
          const rawBuf = Buffer.from(jsonStr, 'utf8');
          if (cacheCheck.cacheable && res.statusCode === 200) {
            if (responseCache.storeAndSend(req, res, rawBuf, acceptsGzip, cacheCheck.startMutationVersion, cacheCheck.startRbacVersion)) {
              return res;
            }
          }
          if (rawBuf.length >= 1024) {
            res.vary('Accept-Encoding');
            if (acceptsGzip) {
              const compressed = zlib.gzipSync(rawBuf, { level: 1 });
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.setHeader('Content-Encoding', 'gzip');
              res.setHeader('Content-Length', String(compressed.length));
              return res.end(compressed);
            }
          }
        }
      }
      return originalJson(body);
    }) as typeof res.json;
    next();
  });

  // ---- Health Probes ----
  api.get('/health/live', (_req, res) => {
    const draining = checkDraining();
    res.status(draining ? 503 : 200).json({ ok: !draining, status: draining ? 'shutting_down' : 'alive', uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000), checkedAt: nowTimestamp() });
  });

  api.get('/health/ready', (_req, res) => {
    const draining = checkDraining();
    const dbDiag = db.getPersistenceDiagnostics({ runIntegrityCheck: false });
    const staticAssetsOk = !options?.checkStaticAssets || !isProductionEnv() || fs.existsSync(path.resolve(process.cwd(), 'dist', 'index.html'));
    const ready = !draining && dbDiag.ok && staticAssetsOk;
    res.status(ready ? 200 : 503).json({
      ok: ready, status: draining ? 'draining' : ready ? 'ready' : 'not_ready',
      uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
      db: { ok: dbDiag.ok, persistenceMode: dbDiag.persistenceMode, journalMode: dbDiag.journalMode, appliedMigrationsCount: dbDiag.appliedMigrationsCount, latestMigration: dbDiag.latestMigration },
      staticAssetsOk, checkedAt: dbDiag.checkedAt,
    });
  });

  api.get('/health', (_req, res) => {
    const draining = checkDraining();
    const dbDiag = db.getPersistenceDiagnostics({ runIntegrityCheck: false });
    const sec = validateRuntimeSecurityConfig({ dbPath: db.dbPath, strictProduction: false });
    const staticAssetsOk = !options?.checkStaticAssets || !isProductionEnv() || fs.existsSync(path.resolve(process.cwd(), 'dist', 'index.html'));
    const ok = !draining && dbDiag.ok && staticAssetsOk;
    res.status(ok ? 200 : 503).json({
      ok, status: draining ? 'draining' : ok ? 'healthy' : 'degraded',
      env: isProductionEnv() ? 'production' : process.env.NODE_ENV || 'development',
      uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
      dbPath: isProductionEnv() ? dbDiag.dbFileName : db.dbPath, serverDate: todayIso(),
      persistence: {
        ok: dbDiag.ok, mode: dbDiag.persistenceMode, journalMode: dbDiag.journalMode, foreignKeys: dbDiag.foreignKeys,
        synchronousMode: dbDiag.synchronousMode, busyTimeoutMs: dbDiag.busyTimeoutMs,
        appliedMigrationsCount: dbDiag.appliedMigrationsCount, latestMigration: dbDiag.latestMigration,
        dbSizeBytes: dbDiag.dbSizeBytes, walSizeBytes: dbDiag.walSizeBytes,
      },
      recovery: recoveryReport, llm: llm.getStatus(),
      securityPosture: {
        ok: sec.ok, demoAccountsDisabled: sec.summary.demoAccountsDisabled, strictWebhookSignature: sec.summary.strictWebhookSignature,
        adminInitialPasswordConfigured: sec.summary.adminInitialPasswordConfigured, warningCount: sec.warnings.length, errorCount: sec.errors.length,
      },
      capabilities: {
        profileId: capabilities.profileId,
        profileLabel: capabilities.profileLabel,
        isLite: capabilities.isLite,
        enabledPacks: capabilities.enabledPacks,
      },
    });
  });

  // Public non-sensitive capability manifest (drives dynamic frontend pruning & Lite deployment verification)
  api.get('/system/capabilities', (_req, res) => {
    res.json({
      ...capabilities,
      embed: embedPolicy,
    });
  });

  // ---- DB Backup & Verification ----
  api.get('/admin/db/status', auth, orgAdmin, (_req, res) => {
    res.json({
      diagnostics: db.getPersistenceDiagnostics({ runIntegrityCheck: true }),
      securityConfig: validateRuntimeSecurityConfig({ dbPath: db.dbPath, strictProduction: isProductionEnv() }),
      recovery: recoveryReport, backups: db.listBackups().map(pickBackupMeta),
    });
  });

  api.post('/admin/db/backup', auth, orgAdmin, wrap((req, res) => {
    const meta = db.createBackup({ label: typeof req.body?.label === 'string' ? req.body.label : 'manual' });
    auditHuman(security, req, '系统集成', 'System', meta.backupId, '执行 SQLite 在线热备份',
      `已生成校验通过的快照 ${meta.fileName}（${meta.sizeBytes} 字节，SHA-256: ${meta.sha256.slice(0, 12)}…，含 ${meta.workItemCount} 条任务与 ${meta.auditLogCount} 条审计记录）。`);
    res.status(201).json(pickBackupMeta(meta));
  }));

  api.post('/admin/db/verify-backup', auth, orgAdmin, (req, res) => {
    try {
      const fileName = String(req.body?.fileName || '').trim();
      if (!fileName) { res.status(400).json({ error: '缺少必要参数 fileName' }); return; }
      const r = db.verifyBackup(fileName);
      auditHuman(security, req, '系统集成', 'System', fileName, '校验数据库备份快照完整性',
        r.valid ? `备份 ${fileName} 通过 SHA-256 与 SQLite integrity_check（迁移数 ${r.appliedMigrationsCount}，审计记录 ${r.auditLogCount} 条）。` : `备份 ${fileName} 校验失败：${r.errors.join('；')}`,
        r.valid ? '成功' : '失败');
      res.status(r.valid ? 200 : 422).json({
        valid: r.valid, fileName: r.fileName, sizeBytes: r.sizeBytes, sha256: r.sha256, checksumMatched: r.checksumMatched,
        integrityOk: r.integrityOk, requiredTablesPresent: r.requiredTablesPresent, missingTables: r.missingTables,
        appliedMigrationsCount: r.appliedMigrationsCount, latestMigration: r.latestMigration,
        auditLogCount: r.auditLogCount, workItemCount: r.workItemCount, errors: r.errors,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Auth & WeCom OAuth2 ----
  api.get('/auth/status', (req, res) => {
    res.json({ ...security.getAuthRuntimeStatus(), wecomOAuth: wecomOAuth.getPublicStatus(resolveOrigin(req)) });
  });

  api.get('/auth/session', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { token, source } = extractSessionTokenFromRequest(req);
    const ctx = security.resolveSession(token);
    if (!ctx) { if (source === 'cookie') clearSessionCookie(req, res); res.json({ authenticated: false }); return; }
    res.json({ authenticated: true, token: ctx.token, user: ctx.user, role: ctx.role, roles: ctx.roles, permissions: ctx.permissions });
  });

  api.get('/auth/wecom/url', (req, res) => {
    const result = wecomOAuth.createAuthorizationUrl({ reqOrigin: resolveOrigin(req), openerOrigin: typeof req.query.openerOrigin === 'string' ? req.query.openerOrigin : undefined });
    res.setHeader('Cache-Control', 'no-store');
    if (!result.ok) { res.status(result.status).json({ error: result.error, code: result.code, missingEnvVars: result.missingEnvVars, callbackUrl: result.callbackUrl }); return; }
    res.json({ url: result.url, embedUrl: result.embedUrl, callbackUrl: result.callbackUrl, pollToken: result.pollToken });
  });

  api.get('/auth/wecom/poll', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(wecomOAuth.pollAuthorizationResult(typeof req.query.pollToken === 'string' ? req.query.pollToken : ''));
  });

  api.post('/auth/wecom/complete', async (req, res) => {
    const result = await wecomOAuth.handleCallback({ code: String(req.body?.code || '').trim(), state: String(req.body?.state || '').trim(), clientIp: clientIpOf(req) });
    res.setHeader('Cache-Control', 'no-store');
    if (!result.ok) { res.status(400).json({ error: result.error, code: result.code }); return; }
    res.json({ ok: true, exchangeCode: result.exchangeCode, userName: result.userName });
  });

  const handleWeComCb = async (req: express.Request, res: express.Response) => {
    const result = await wecomOAuth.handleCallback({ code: typeof req.query.code === 'string' ? req.query.code : '', state: typeof req.query.state === 'string' ? req.query.state : '', clientIp: clientIpOf(req) });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.status(result.ok ? 200 : 400).send(wecomOAuth.renderCallbackHtml(result));
  };
  api.get('/auth/wecom/callback', (req, res) => { void handleWeComCb(req, res); });
  api.get('/auth/wecom/callback/', (req, res) => { void handleWeComCb(req, res); });

  api.post('/auth/wecom/exchange', (req, res) => {
    const result = wecomOAuth.exchangeCodeForSession(String(req.body?.exchangeCode || '').trim(), clientIpOf(req));
    if (!result.ok) { res.status(result.status).json({ error: result.error, code: result.code }); return; }
    setSessionCookie(req, res, result.token, security.getSessionTtlMinutes());
    res.json({ token: result.token, user: result.user, role: result.role, roles: result.roles, permissions: result.permissions, expiresAt: result.expiresAt, authMethod: 'wecom_oauth2' });
  });

  // ---- One-Time Embed SSO Ticket (Phase 3: E9 iframe & Browser Copilot Sidepanel) ----
  api.post('/auth/embed-ticket', auth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const b = req.body || {};
    const result = embedTickets.issueTicket(req.auth!, {
      purpose: b.purpose,
      targetOrigin: b.targetOrigin,
      externalId: b.externalId,
      selfOrigin: resolveOrigin(req),
      clientIp: clientIpOf(req),
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error, code: result.code });
      return;
    }
    res.status(201).json({
      ticket: result.ticket,
      expiresAt: result.expiresAt,
      expiresInSeconds: result.expiresInSeconds,
      purpose: result.purpose,
      targetOrigin: result.targetOrigin,
      embedUrlPath: result.embedUrlPath,
    });
  });

  api.post('/auth/embed-exchange', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const b = req.body || {};
    const requestOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : null;
    const result = embedTickets.exchangeTicket({
      ticket: b.ticket,
      purpose: b.purpose,
      requestOrigin,
      clientIp: clientIpOf(req),
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error, code: result.code });
      return;
    }
    setSessionCookie(req, res, result.token, security.getSessionTtlMinutes());
    res.json({
      token: result.token,
      user: result.user,
      role: result.role,
      roles: result.roles,
      permissions: result.permissions,
      expiresAt: result.expiresAt,
      authMethod: 'embed_ticket',
      purpose: result.purpose,
    });
  });

  // ---- Inbound Weaver E9 Signed SSO Bridge (E9 backend -> HAFlow session or 60s embed ticket) ----
  api.post('/auth/weaver-sso/exchange', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const b = (req.body || {}) as Record<string, unknown>;
    const verified = weaverOaService.verifyInboundSsoAssertion({
      e9UserId: typeof b.e9UserId === 'string' ? b.e9UserId : undefined,
      workcode: typeof b.workcode === 'string' ? b.workcode : undefined,
      loginId: typeof b.loginId === 'string' ? b.loginId : undefined,
      timestamp: typeof b.timestamp === 'string' || typeof b.timestamp === 'number' ? b.timestamp : undefined,
      nonce: typeof b.nonce === 'string' ? b.nonce : undefined,
      signature: typeof b.signature === 'string' ? b.signature : undefined,
    });
    if (!verified.ok) {
      res.status(verified.status).json({ error: verified.error, code: verified.code });
      return;
    }
    const targetUser = db.getUsers().find((u) => u.id === verified.haflowUserId && u.active);
    if (!targetUser) {
      res.status(403).json({ error: '映射的 HAFlow 账号不存在或已停用', code: 'USER_INACTIVE' });
      return;
    }
    const sessionRes = security.createSessionForUser(targetUser, {
      authMethod: '泛微 E9 入站 SSO 断言换票',
      clientIp: clientIpOf(req),
      detail: `${targetUser.name} 通过泛微 E9 HMAC 断言（${verified.mappingSource}，e9UserId=${verified.e9UserId}）换取服务端会话。`,
    });
    if (!sessionRes.ok) {
      res.status(sessionRes.status).json({ error: sessionRes.error, code: sessionRes.code });
      return;
    }
    const issueEmbed = Boolean(b.issueEmbedTicket);
    let embedTicket: { ticket: string; expiresAt: string; expiresInSeconds: number; embedUrlPath: string } | undefined;
    if (issueEmbed) {
      const authCtx = {
        token: sessionRes.token,
        user: sessionRes.user,
        role: sessionRes.role,
        roles: sessionRes.roles,
        permissions: sessionRes.permissions,
        expiresAt: sessionRes.expiresAt,
      };
      const tRes = embedTickets.issueTicket(authCtx, {
        purpose: b.purpose,
        targetOrigin: b.targetOrigin,
        externalId: b.externalId,
        selfOrigin: resolveOrigin(req),
        clientIp: clientIpOf(req),
      });
      if (!tRes.ok) {
        res.status(tRes.status).json({ error: tRes.error, code: tRes.code });
        return;
      }
      embedTicket = {
        ticket: tRes.ticket,
        expiresAt: tRes.expiresAt,
        expiresInSeconds: tRes.expiresInSeconds,
        embedUrlPath: tRes.embedUrlPath,
      };
    }
    setSessionCookie(req, res, sessionRes.token, security.getSessionTtlMinutes());
    res.json({
      token: sessionRes.token,
      user: sessionRes.user,
      role: sessionRes.role,
      roles: sessionRes.roles,
      permissions: sessionRes.permissions,
      expiresAt: sessionRes.expiresAt,
      authMethod: 'weaver_e9_sso',
      e9UserId: verified.e9UserId,
      embedTicket,
    });
  });

  api.get('/auth/rbac-matrix', auth, (req, res) => {
    res.json({ currentRole: security.getRolePolicy(req.auth!), matrix: security.getPolicyMatrix(), allPermissionActions: ALL_PERMISSION_ACTIONS });
  });

  // ---- RBAC Roles & User Role Assignment (三员分立：role:manage 独立管控角色与授权) ----
  const normalizeCustomDeptIds = (raw: unknown, scope: RoleDataScope): { ok: true; ids: string[] } | { ok: false; error: string } => {
    if (scope !== 'custom_departments') return { ok: true, ids: [] };
    if (!Array.isArray(raw)) return { ok: false, error: '选择「自定义指定部门」数据范围时，必须提供 customDepartmentIds 数组' };
    const deptIds = new Set(db.getDepartments().map((d) => d.id));
    const cleaned = Array.from(new Set(raw.map((x) => String(x || '').trim()).filter(Boolean)));
    if (cleaned.length === 0) return { ok: false, error: '「自定义指定部门」至少需要选择 1 个授权部门' };
    const missing = cleaned.filter((id) => !deptIds.has(id));
    if (missing.length > 0) return { ok: false, error: `包含不存在的部门 ID：${missing.join(', ')}` };
    return { ok: true, ids: cleaned };
  };

  const countPermanentActiveExecUsers = (excludeUserId?: string): number => {
    const execRoleIds = new Set(db.getRoles().filter((r) => r.code === 'EXECUTIVE').map((r) => r.id));
    return db.getUsers().filter((u) => {
      if (!u.active || (excludeUserId && u.id === excludeUserId)) return false;
      if (u.roleGrants && u.roleGrants.length > 0) {
        return u.roleGrants.some((g) => execRoleIds.has(g.roleId) && !g.expiresAt);
      }
      const rids = u.roleIds && u.roleIds.length > 0 ? u.roleIds : [u.roleId];
      return rids.some((rid) => execRoleIds.has(rid));
    }).length;
  };

  api.post('/rbac/roles', auth, roleAdmin, wrap((req, res) => {
    const name = String(req.body?.name || '').trim();
    const code = String(req.body?.code || '').trim().toUpperCase();
    const description = String(req.body?.description || '').trim();
    const dataScope = String(req.body?.dataScope || 'department').trim() as RoleDataScope;
    const maxConfidentialityLevel = parseConfidentialityLevel(req.body?.maxConfidentialityLevel, 'confidential');
    const rawPerms = Array.isArray(req.body?.permissions) ? req.body.permissions : [];
    if (!name || name.length > 40) { res.status(400).json({ error: '角色名称不能为空且不超过 40 字' }); return; }
    if (!ROLE_CODE_PATTERN.test(code)) { res.status(400).json({ error: '角色编码须为 3-32 位大写字母、数字或下划线（以字母开头，如 PROJECT_PMO）' }); return; }
    if (!VALID_DATA_SCOPES.has(dataScope)) { res.status(400).json({ error: '无效的数据隔离范围' }); return; }
    if (!maxConfidentialityLevel) { res.status(400).json({ error: '无效的密级访问上限（仅支持 public / confidential / top_secret）' }); return; }
    const customDeptCheck = normalizeCustomDeptIds(req.body?.customDepartmentIds, dataScope);
    if (!customDeptCheck.ok) { res.status(400).json({ error: customDeptCheck.error }); return; }
    if (db.getRoles().some((r) => r.code.toUpperCase() === code)) { res.status(409).json({ error: `角色编码 ${code} 已存在` }); return; }
    const invalidPerms = rawPerms.filter((p: unknown) => !VALID_PERMISSION_SET.has(String(p) as PermissionAction));
    if (invalidPerms.length > 0) { res.status(400).json({ error: `包含未授权或非法的权限项：${invalidPerms.join(', ')}` }); return; }
    const permissions = Array.from(new Set(rawPerms.map((p: unknown) => String(p)))) as PermissionAction[];
    if (permissions.length === 0) { res.status(400).json({ error: '自定义角色至少需要勾选 1 项权限' }); return; }
    const role: Role = {
      id: `role-custom-${Date.now().toString(36)}`, name, code, description: description || `${name}（自定义角色）`,
      permissions, dataScope, dataScopeLabel: DATA_SCOPE_LABELS[dataScope], customDepartmentIds: customDeptCheck.ids,
      maxConfidentialityLevel,
      canApproveHighRiskAgent: permissions.includes('agent:execute_high_risk'),
      canApproveDiscovery: permissions.includes('discovery:approve'), isSystem: false,
    };
    db.upsertRole(role);
    auditHuman(security, req, '权限变更', 'Auth', role.id, '新建自定义 RBAC 角色',
      `${req.auth!.user.name} 创建自定义角色「${role.name}」(${role.code}，数据域：${role.dataScopeLabel}${customDeptCheck.ids.length ? ` [${customDeptCheck.ids.join(',')}]` : ''}，密级上限：${CONFIDENTIALITY_LABELS[maxConfidentialityLevel]}，共 ${permissions.length} 项权限)。`);
    res.status(201).json({ role, matrix: security.getPolicyMatrix() });
  }));

  api.patch('/rbac/roles/:id', auth, roleAdmin, wrap((req, res) => {
    const existing = db.getRoles().find((r) => r.id === req.params.id);
    if (!existing) { res.status(404).json({ error: '未找到指定角色' }); return; }
    const name = req.body?.name !== undefined ? String(req.body.name).trim() : existing.name;
    const description = req.body?.description !== undefined ? String(req.body.description).trim() : existing.description;
    const dataScope = (req.body?.dataScope !== undefined ? String(req.body.dataScope).trim() : existing.dataScope || 'department') as RoleDataScope;
    const parsedClearance = req.body?.maxConfidentialityLevel !== undefined
      ? parseConfidentialityLevel(req.body.maxConfidentialityLevel, 'confidential')
      : (existing.maxConfidentialityLevel || (existing.code === 'EXECUTIVE' ? 'top_secret' : existing.code === 'MEMBER' ? 'public' : 'confidential'));
    if (!name || name.length > 40) { res.status(400).json({ error: '角色名称不能为空且不超过 40 字' }); return; }
    if (!VALID_DATA_SCOPES.has(dataScope)) { res.status(400).json({ error: '无效的数据隔离范围' }); return; }
    if (!parsedClearance) { res.status(400).json({ error: '无效的密级访问上限（仅支持 public / confidential / top_secret）' }); return; }
    const finalScope: RoleDataScope = existing.code === 'EXECUTIVE' ? 'enterprise' : dataScope;
    const finalClearance: ConfidentialityLevel = existing.code === 'EXECUTIVE' ? 'top_secret' : parsedClearance;
    const rawCustomDepts = req.body?.customDepartmentIds !== undefined ? req.body.customDepartmentIds : existing.customDepartmentIds;
    const customDeptCheck = normalizeCustomDeptIds(rawCustomDepts, finalScope);
    if (!customDeptCheck.ok) { res.status(400).json({ error: customDeptCheck.error }); return; }
    let permissions = security.resolvePermissionsForRole(existing) as string[];
    if (req.body?.permissions !== undefined) {
      if (!Array.isArray(req.body.permissions)) { res.status(400).json({ error: 'permissions 必须为字符串数组' }); return; }
      const invalid = req.body.permissions.filter((p: unknown) => !VALID_PERMISSION_SET.has(String(p) as PermissionAction));
      if (invalid.length > 0) { res.status(400).json({ error: `包含非法权限项：${invalid.join(', ')}` }); return; }
      permissions = Array.from(new Set(req.body.permissions.map((p: unknown) => String(p))));
      if (permissions.length === 0) { res.status(400).json({ error: '角色至少需保留 1 项权限' }); return; }
    }
    if (existing.code === 'EXECUTIVE' && (!permissions.includes('org:manage') || !permissions.includes('role:manage'))) {
      res.status(400).json({ error: '系统内置高管角色（EXECUTIVE）不可撤销 org:manage 与 role:manage 核心治理权限' }); return;
    }
    const updated: Role = {
      ...existing, name, description, dataScope: finalScope, dataScopeLabel: DATA_SCOPE_LABELS[finalScope],
      customDepartmentIds: customDeptCheck.ids, maxConfidentialityLevel: finalClearance, permissions,
      canApproveHighRiskAgent: permissions.includes('agent:execute_high_risk'), canApproveDiscovery: permissions.includes('discovery:approve'),
    };
    db.upsertRole(updated);
    auditHuman(security, req, '权限变更', 'Auth', updated.id, '更新 RBAC 角色权限策略',
      `${req.auth!.user.name} 更新角色「${updated.name}」(${updated.code})，数据域：${updated.dataScopeLabel}${customDeptCheck.ids.length ? ` [${customDeptCheck.ids.join(',')}]` : ''}，密级上限：${CONFIDENTIALITY_LABELS[finalClearance]}，权限数 ${updated.permissions.length}。`);
    res.json({ role: updated, matrix: security.getPolicyMatrix() });
  }));

  api.delete('/rbac/roles/:id', auth, roleAdmin, wrap((req, res) => {
    const existing = db.getRoles().find((r) => r.id === req.params.id);
    if (!existing) { res.status(404).json({ error: '未找到指定角色' }); return; }
    if (existing.isSystem) { res.status(400).json({ error: `系统内置角色「${existing.name}」不可删除` }); return; }
    const bound = db.getUsers().filter((u) => {
      const rids = u.roleIds && u.roleIds.length > 0 ? u.roleIds : [u.roleId];
      return rids.includes(existing.id);
    });
    if (bound.length > 0) { res.status(409).json({ error: `角色「${existing.name}」仍绑定了 ${bound.length} 名成员（如 ${bound[0].name}），请先调整成员角色后再删除` }); return; }
    db.deleteRole(existing.id);
    auditHuman(security, req, '权限变更', 'Auth', existing.id, '删除自定义 RBAC 角色', `${req.auth!.user.name} 删除了自定义角色「${existing.name}」(${existing.code})。`);
    res.json({ ok: true, matrix: security.getPolicyMatrix() });
  }));

  const parseRoleGrantsInput = (
    body: Record<string, unknown>,
    roleMap: Map<string, Role>
  ): { ok: true; grants: Array<{ roleId: string; expiresAt: string | null; scopeDepartmentIds: string[] }>; roles: Role[] } | { ok: false; error: string } => {
    const validDeptIds = new Set(db.getDepartments().map((d) => d.id));
    const rawGrants: Array<{ roleId: string; expiresAt: string | null; scopeDepartmentIds: string[] }> = [];
    if (Array.isArray(body?.roleGrants) && body.roleGrants.length > 0) {
      for (const item of body.roleGrants as Array<Record<string, unknown>>) {
        const rid = String(item?.roleId || '').trim();
        if (!rid) continue;
        const rawExp = item?.expiresAt;
        const expiresAt = rawExp === null || rawExp === undefined || String(rawExp).trim() === '' ? null : String(rawExp).trim();
        const rawScopes = Array.isArray(item?.scopeDepartmentIds)
          ? Array.from(new Set((item.scopeDepartmentIds as unknown[]).map((x) => String(x || '').trim()).filter(Boolean)))
          : [];
        const invalidScopeDept = rawScopes.find((did) => !validDeptIds.has(did));
        if (invalidScopeDept) return { ok: false, error: `角色作用域中指定的部门不存在：${invalidScopeDept}` };
        rawGrants.push({ roleId: rid, expiresAt, scopeDepartmentIds: rawScopes });
      }
    } else if (Array.isArray(body?.roleIds) && body.roleIds.length > 0) {
      for (const x of body.roleIds as unknown[]) {
        const rid = String(x || '').trim();
        if (rid) rawGrants.push({ roleId: rid, expiresAt: null, scopeDepartmentIds: [] });
      }
    } else if (typeof body?.roleId === 'string' && body.roleId.trim()) {
      rawGrants.push({ roleId: body.roleId.trim(), expiresAt: null, scopeDepartmentIds: [] });
    }
    const dedup = new Map<string, { expiresAt: string | null; scopeDepartmentIds: string[] }>();
    const nowMs = Date.now();
    const maxFutureMs = nowMs + MAX_TEMP_GRANT_DAYS * 24 * 60 * 60 * 1000;
    for (const g of rawGrants) {
      if (g.expiresAt !== null) {
        const parsedMs = Date.parse(g.expiresAt);
        if (!Number.isFinite(parsedMs)) return { ok: false, error: `临时授权到期时间格式无效：${g.expiresAt}` };
        if (parsedMs <= nowMs) return { ok: false, error: '临时授权到期时间必须晚于当前时间' };
        if (parsedMs > maxFutureMs) return { ok: false, error: '临时角色授权有效期最长不超过 365 天' };
        dedup.set(g.roleId, { expiresAt: new Date(parsedMs).toISOString(), scopeDepartmentIds: g.scopeDepartmentIds });
      } else {
        dedup.set(g.roleId, { expiresAt: null, scopeDepartmentIds: g.scopeDepartmentIds });
      }
    }
    const grants = Array.from(dedup.entries()).map(([roleId, cfg]) => ({
      roleId,
      expiresAt: cfg.expiresAt,
      scopeDepartmentIds: cfg.scopeDepartmentIds,
    }));
    if (grants.length === 0 || grants.length > 10) return { ok: false, error: '每名成员须绑定 1 ~ 10 个有效角色' };
    const roles = grants.map((g) => roleMap.get(g.roleId)).filter((r): r is Role => Boolean(r));
    if (roles.length !== grants.length) return { ok: false, error: '包含不存在的角色 ID' };
    return { ok: true, grants, roles };
  };

  const handleAssignUserRoles = (req: express.Request, res: express.Response, mode: 'single' | 'multi') => {
    const authz = security.checkOrgOrSubAdminAuthority(req.auth!, 'roles');
    if (!authz.allowed) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth', entityId: req.params.id, action: '越权调整成员角色被拦截',
        detail: `${req.auth!.user.name} 尝试调整成员 ${req.params.id} 的角色，既无全局 role:manage 也无有效子管理员角色委派权。`,
        message: '权限不足：需要「角色与权限策略管理 (role:manage)」或子公司分级子管理员角色授权权限',
      });
      return;
    }
    const targetUser = db.getUsers().find((u) => u.id === req.params.id);
    if (!targetUser) { res.status(404).json({ error: '未找到目标成员' }); return; }
    const roleMap = new Map(db.getRoles().map((r) => [r.id, r]));
    const parsed = parseRoleGrantsInput((req.body || {}) as Record<string, unknown>, roleMap);
    if (!parsed.ok) { res.status(400).json({ error: parsed.error }); return; }

    if (!authz.isGlobal) {
      if (targetUser.id === req.auth!.user.id) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Auth', entityId: targetUser.id, action: '分级子管理员禁止自我赋权拦截',
          detail: `子管理员 ${req.auth!.user.name} 尝试修改自身角色集合，已拒绝。`,
          message: '权限不足：分级子管理员禁止修改本人角色（防自我提权）',
        });
        return;
      }
      if (!authz.scope.scopeDepartmentIds.includes(targetUser.departmentId)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Auth', entityId: targetUser.id, action: '分级子管理员越界授权拦截',
          detail: `子管理员 ${req.auth!.user.name} 尝试调整非管辖子公司部门（${targetUser.departmentId}）成员 ${targetUser.name} 的角色，已拒绝。`,
          message: '子公司分级边界拦截：目标成员不在您管辖的子公司/部门子树内',
        });
        return;
      }
      if (security.isGlobalGovernanceUser(targetUser)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Auth', entityId: targetUser.id, action: '分级子管理员禁止修改全局管理员拦截',
          detail: `子管理员 ${req.auth!.user.name} 尝试修改全局治理账号 ${targetUser.name} 的角色，已拒绝。`,
          message: '权限不足：分级子管理员禁止修改全局高管或三员治理账号的角色',
        });
        return;
      }
      for (const r of parsed.roles) {
        const check = security.canSubAdminAssignRole(authz.scope, r);
        if (!check.allowed) {
          security.denyWithAudit(res, req.auth!, {
            entityType: 'Auth', entityId: targetUser.id, action: '分级子管理员超权授角拦截',
            detail: `子管理员 ${req.auth!.user.name} 尝试授予成员 ${targetUser.name} 角色「${r.name}」：${check.reason}`,
            message: check.reason || '分级子管理员无权授予该角色',
          });
          return;
        }
      }
      // Scoped Role Binding boundary check for sub-admins: every scopeDepartmentId must stay inside sub-admin subtree
      for (const g of parsed.grants) {
        const outOfBoundsDept = g.scopeDepartmentIds.find((did) => !authz.scope.scopeDepartmentIds.includes(did));
        if (outOfBoundsDept) {
          security.denyWithAudit(res, req.auth!, {
            entityType: 'Auth', entityId: targetUser.id, action: '分级子管理员越界角色作用域绑定拦截',
            detail: `子管理员 ${req.auth!.user.name} 尝试为成员 ${targetUser.name} 绑定超出管辖子树的部门作用域 ${outOfBoundsDept}，已拒绝。`,
            message: '子公司分级边界拦截：角色绑定的部门作用域必须全部位于您管辖的子公司子树内',
          });
          return;
        }
      }
    }

    // Separation of Duties (SoD) hard mutual exclusion check
    const sodViolations = security.evaluateSodConflicts(parsed.roles);
    if (sodViolations.length > 0) {
      auditHuman(
        security, req, '权限变更', 'Auth', targetUser.id,
        '角色互斥拦截（SoD）：禁止兼任冲突角色',
        `${req.auth!.user.name} 尝试为成员 ${targetUser.name} 配置互斥角色组合，系统已拦截：${sodViolations.map((v) => v.reason).join('；')}`,
        '拒绝'
      );
      res.status(409).json({
        code: 'SOD_CONFLICT',
        error: sodViolations[0].reason,
        violations: sodViolations,
      });
      return;
    }

    const govSettings = db.getRbacGovernanceSettings();
    if (govSettings.requireDualApprovalForHighRisk) {
      const touchesHighRisk = parsed.roles.some((r) => {
        const perms = security.resolvePermissionsForRole(r);
        return (
          r.code === 'EXECUTIVE' ||
          security.resolveRoleClearance(r) === 'top_secret' ||
          perms.some((p) => p === 'org:manage' || p === 'role:manage' || p === 'audit:read')
        );
      });
      if (touchesHighRisk) {
        res.status(409).json({
          code: 'APPROVAL_REQUIRED',
          error: '企业已开启「高危权限变更双人复核」开关：涉及高管/三员治理/绝密密级的角色授权禁止直接生效，请通过「权限变更审批单」提交双人复核',
        });
        return;
      }
    }

    const hadPermExec = (targetUser.roleGrants && targetUser.roleGrants.length > 0)
      ? targetUser.roleGrants.some((g) => roleMap.get(g.roleId)?.code === 'EXECUTIVE' && !g.expiresAt)
      : (targetUser.roleIds || [targetUser.roleId]).some((id) => roleMap.get(id)?.code === 'EXECUTIVE');
    const keepsPermExec = parsed.grants.some((g) => roleMap.get(g.roleId)?.code === 'EXECUTIVE' && !g.expiresAt);
    if (hadPermExec && !keepsPermExec && countPermanentActiveExecUsers(targetUser.id) === 0) {
      res.status(400).json({ error: '系统至少需要保留一名永久有效的启用状态企业高管（EXECUTIVE）账号，防止到期后权限锁死' }); return;
    }
    db.setUserRoles(targetUser.id, parsed.grants, req.auth!.user.id);
    const updatedUser = db.getUsers().find((u) => u.id === targetUser.id)!;
    auditHuman(
      security, req, '权限变更', 'Auth', targetUser.id,
      mode === 'single' ? '变更成员 RBAC 角色' : '配置成员多角色权限叠加',
      `${req.auth!.user.name}${authz.isGlobal ? '' : '（子公司分级子管理员）'} 为成员 ${targetUser.name} 配置角色集合：${parsed.grants.map((g) => {
        const r = roleMap.get(g.roleId)!;
        const scopeNote = g.scopeDepartmentIds.length > 0 ? `·作用域[${g.scopeDepartmentIds.join(',')}]` : '';
        return g.expiresAt
          ? `${r.name}(${r.code}${scopeNote}·临时至 ${g.expiresAt.slice(0, 16).replace('T', ' ')})`
          : `${r.name}(${r.code}${scopeNote})`;
      }).join(' + ')}。`
    );
    res.json({ user: updatedUser, role: parsed.roles[0], roles: parsed.roles });
  };

  api.patch('/users/:id/role', auth, wrap((req, res) => handleAssignUserRoles(req, res, 'single')));
  api.patch('/users/:id/roles', auth, wrap((req, res) => handleAssignUserRoles(req, res, 'multi')));

  // ---- Phase 2: Acting Permission Delegations (代理委托) ----
  api.get('/rbac/delegations', auth, (req, res) => {
    const canViewAll = security.hasPermission(req.auth!, 'role:manage') || security.hasPermission(req.auth!, 'audit:read');
    const raw = canViewAll ? db.getDelegations() : db.getDelegations({ userId: req.auth!.user.id });
    const userMap = new Map(db.getUsers().map((u) => [u.id, u]));
    const deptMap = new Map(db.getDepartments().map((d) => [d.id, d.name]));
    const roleMap = new Map(db.getRoles().map((r) => [r.id, r]));
    const nowMs = Date.now();
    const delegations = raw.map((d) => {
      const delegator = userMap.get(d.delegatorUserId);
      const delegate = userMap.get(d.delegateUserId);
      const startsMs = Date.parse(d.startsAt);
      const expiresMs = Date.parse(d.expiresAt);
      let effectiveStatus: 'active' | 'scheduled' | 'expired' | 'revoked' = 'active';
      if (d.status !== 'active') effectiveStatus = 'revoked';
      else if (Number.isFinite(expiresMs) && expiresMs <= nowMs) effectiveStatus = 'expired';
      else if (Number.isFinite(startsMs) && startsMs > nowMs) effectiveStatus = 'scheduled';
      return {
        ...d,
        effectiveStatus,
        scopeLabel: DELEGATION_SCOPE_LABELS[d.scopeType] || d.scopeType,
        delegatorName: delegator?.name || d.delegatorUserId,
        delegatorTitle: delegator?.title || '',
        delegatorDepartmentName: delegator ? (deptMap.get(delegator.departmentId) || delegator.departmentId) : '',
        delegateName: delegate?.name || d.delegateUserId,
        delegateTitle: delegate?.title || '',
        delegateDepartmentName: delegate ? (deptMap.get(delegate.departmentId) || delegate.departmentId) : '',
        roleName: d.roleId ? (roleMap.get(d.roleId)?.name || d.roleId) : null,
      };
    });
    res.json({ delegations });
  });

  api.post('/rbac/delegations', auth, wrap((req, res) => {
    const delegatorUserId = String(req.body?.delegatorUserId || req.auth!.user.id).trim();
    const delegateUserId = String(req.body?.delegateUserId || '').trim();
    const scopeType = String(req.body?.scopeType || 'all_approvals').trim() as DelegationScopeType;
    const roleId = req.body?.roleId ? String(req.body.roleId).trim() : null;
    const reason = String(req.body?.reason || '').trim();
    const startsAtRaw = req.body?.startsAt ? String(req.body.startsAt).trim() : new Date().toISOString();
    const expiresAtRaw = String(req.body?.expiresAt || '').trim();

    const isRoleManager = security.hasPermission(req.auth!, 'role:manage');
    if (!isRoleManager && delegatorUserId !== req.auth!.user.id) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth', entityId: delegatorUserId, action: '越权替他人创建代理委托被拦截',
        detail: `${req.auth!.user.name} 尝试替 ${delegatorUserId} 创建权限代理委托，缺少 role:manage 权限，服务端返回 403。`,
        message: '权限不足：仅权限管理员可替他人配置代理委托，普通成员仅可委托本人权限',
      });
      return;
    }
    if (!delegateUserId) { res.status(400).json({ error: '必须指定受托人（delegateUserId）' }); return; }
    if (delegatorUserId === delegateUserId) { res.status(400).json({ error: '不能将权限代理委托给自己' }); return; }
    if (!VALID_DELEGATION_SCOPES.has(scopeType)) { res.status(400).json({ error: '无效的代理范围类型' }); return; }
    if (reason.length < 2 || reason.length > 200) { res.status(400).json({ error: '请填写 2~200 字的代理委托事由（如请假/出差代管）' }); return; }

    const users = db.getUsers();
    const delegator = users.find((u) => u.id === delegatorUserId && u.active);
    const delegate = users.find((u) => u.id === delegateUserId && u.active);
    if (!delegator) { res.status(404).json({ error: '委托人不存在或已停用' }); return; }
    if (!delegate) { res.status(404).json({ error: '受托人不存在或已停用' }); return; }

    const startsMs = Date.parse(startsAtRaw);
    const expiresMs = Date.parse(expiresAtRaw);
    const nowMs = Date.now();
    if (!Number.isFinite(startsMs) || !Number.isFinite(expiresMs)) {
      res.status(400).json({ error: '起止时间格式无效，请提供标准 ISO 时间' }); return;
    }
    if (startsMs >= expiresMs) { res.status(400).json({ error: '代理结束时间必须晚于开始时间' }); return; }
    if (expiresMs <= nowMs) { res.status(400).json({ error: '代理结束时间必须晚于当前时间' }); return; }
    if (expiresMs - startsMs > MAX_DELEGATION_DAYS * 24 * 60 * 60 * 1000) {
      res.status(400).json({ error: `单次代理委托有效期最长不超过 ${MAX_DELEGATION_DAYS} 天` }); return;
    }

    // Prevent circular active delegation (B already delegates to A)
    const reverseActive = db.getActiveDelegationsForDelegate(delegator.id, nowMs).some((d) => d.delegatorUserId === delegate.id);
    if (reverseActive) {
      res.status(400).json({ error: '检测到循环代理委托：受托人当前已将权限委托给委托人，禁止形成代理闭环' }); return;
    }

    let verifiedRoleId: string | null = null;
    if (scopeType === 'role_permissions') {
      if (!roleId) { res.status(400).json({ error: '选择「指定角色权限代理」时必须指定 roleId' }); return; }
      const targetRole = db.getRoles().find((r) => r.id === roleId);
      if (!targetRole) { res.status(400).json({ error: '指定的代理角色不存在' }); return; }
      const delegatorDirectRoles = security.resolveDirectRolesForUser(delegator, undefined, nowMs).activeBindings.map((x) => x.role.id);
      if (!delegatorDirectRoles.includes(targetRole.id)) {
        res.status(400).json({ error: `委托人「${delegator.name}」当前并未持有生效中的角色「${targetRole.name}」，禁止超权委托` }); return;
      }
      // Prevent indirect SoD conflict via role delegation
      const delegateDirectRoles = security.resolveDirectRolesForUser(delegate, undefined, nowMs).activeBindings.map((x) => x.role);
      const delegationSod = security.evaluateSodConflicts([...delegateDirectRoles, targetRole]);
      if (delegationSod.length > 0) {
        auditHuman(
          security, req, '权限变更', 'Auth', delegate.id,
          '代理委托触碰角色互斥拦截（SoD）',
          `${req.auth!.user.name} 尝试将角色「${targetRole.name}」代理给 ${delegate.name}，触碰互斥规则：${delegationSod[0].reason}`,
          '拒绝'
        );
        res.status(409).json({
          code: 'SOD_CONFLICT',
          error: `代理委托被互斥规则拦截：${delegationSod[0].reason}`,
          violations: delegationSod,
        });
        return;
      }
      verifiedRoleId = targetRole.id;
    }

    const delegation: PermissionDelegation = {
      id: `del-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      delegatorUserId: delegator.id,
      delegateUserId: delegate.id,
      scopeType,
      roleId: verifiedRoleId,
      reason,
      startsAt: new Date(startsMs).toISOString(),
      expiresAt: new Date(expiresMs).toISOString(),
      status: 'active',
      createdBy: req.auth!.user.id,
      createdAt: new Date().toISOString(),
      revokedBy: null,
      revokedAt: null,
    };
    const saved = db.createDelegation(delegation);
    auditHuman(security, req, '权限变更', 'Auth', saved.id, '创建代理委托',
      `${req.auth!.user.name} 创建代理委托：由「${delegator.name}」委托给「${delegate.name}」，范围「${DELEGATION_SCOPE_LABELS[scopeType]}」，有效期 ${saved.startsAt.slice(0, 16).replace('T', ' ')} ~ ${saved.expiresAt.slice(0, 16).replace('T', ' ')}，事由：${reason}（自动排除三员治理权限且密级封顶为机密、单跳不传递）。`);
    res.status(201).json({ delegation: saved });
  }));

  api.post('/rbac/delegations/:id/revoke', auth, wrap((req, res) => {
    const existing = db.getDelegations().find((d) => d.id === req.params.id);
    if (!existing) { res.status(404).json({ error: '未找到指定代理委托记录' }); return; }
    const canRevoke = security.hasPermission(req.auth!, 'role:manage') ||
      existing.delegatorUserId === req.auth!.user.id ||
      existing.createdBy === req.auth!.user.id;
    if (!canRevoke) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth', entityId: existing.id, action: '越权撤销代理委托被拦截',
        detail: `${req.auth!.user.name} 尝试撤销他人代理委托 ${existing.id}，服务端返回 403。`,
        message: '权限不足：仅委托人本人或权限管理员可提前撤销代理委托',
      });
      return;
    }
    if (existing.status !== 'active') { res.status(400).json({ error: '该代理委托已处于非生效状态，无需重复撤销' }); return; }
    const revoked = db.revokeDelegation(existing.id, req.auth!.user.id);
    auditHuman(security, req, '权限变更', 'Auth', existing.id, '撤销代理委托',
      `${req.auth!.user.name} 提前撤销了代理委托 ${existing.id}（委托人 ${existing.delegatorUserId} -> 受托人 ${existing.delegateUserId}），代理权限已立即失效。`);
    res.json({ delegation: revoked });
  }));

  // ---- Phase 2: Effective Access Inspector & Simulator (有效权限全景诊断与访问模拟) ----
  api.get('/rbac/effective-access/:userId', auth, (req, res) => {
    const targetUserId = String(req.params.userId || '').trim();
    const canInspectAny = security.hasPermission(req.auth!, 'role:manage') || security.hasPermission(req.auth!, 'audit:read');
    if (!canInspectAny && targetUserId !== req.auth!.user.id) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth', entityId: targetUserId, action: '越权查看他人有效权限诊断被拦截',
        detail: `${req.auth!.user.name} 尝试查询成员 ${targetUserId} 的有效权限诊断报告，缺少 role:manage 或 audit:read 权限，服务端返回 403。`,
        message: '权限不足：仅权限管理员或安全审计员可诊断其他成员的有效权限',
      });
      return;
    }
    const targetUser = db.getUsers().find((u) => u.id === targetUserId);
    if (!targetUser) { res.status(404).json({ error: '未找到目标成员' }); return; }
    res.json({ report: security.buildEffectiveAccessReport(targetUser) });
  });

  api.post('/rbac/simulate-access', auth, (req, res) => {
    const targetUserId = String(req.body?.userId || req.auth!.user.id).trim();
    const canInspectAny = security.hasPermission(req.auth!, 'role:manage') || security.hasPermission(req.auth!, 'audit:read');
    if (!canInspectAny && targetUserId !== req.auth!.user.id) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth', entityId: targetUserId, action: '越权模拟他人访问权限被拦截',
        detail: `${req.auth!.user.name} 尝试模拟成员 ${targetUserId} 的资源访问判定，缺少 role:manage 或 audit:read 权限，服务端返回 403。`,
        message: '权限不足：仅权限管理员或安全审计员可模拟其他成员的权限访问',
      });
      return;
    }
    const targetUser = db.getUsers().find((u) => u.id === targetUserId);
    if (!targetUser) { res.status(404).json({ error: '未找到目标成员' }); return; }
    const targetType = String(req.body?.targetType || 'permission').trim() as 'permission' | 'department' | 'workitem' | 'project' | 'knowledge_doc';
    if (!['permission', 'department', 'workitem', 'project', 'knowledge_doc'].includes(targetType)) {
      res.status(400).json({ error: 'targetType 仅支持 permission / department / workitem / project / knowledge_doc' }); return;
    }
    const mode = req.body?.mode === 'write' ? 'write' : 'read';
    const result = security.simulateAccess(targetUser, {
      targetType,
      permission: typeof req.body?.permission === 'string' ? req.body.permission : undefined,
      departmentId: typeof req.body?.departmentId === 'string' ? req.body.departmentId : undefined,
      workItemId: typeof req.body?.workItemId === 'string' ? req.body.workItemId : undefined,
      projectId: typeof req.body?.projectId === 'string' ? req.body.projectId : undefined,
      knowledgeDocId: typeof req.body?.knowledgeDocId === 'string' ? req.body.knowledgeDocId : undefined,
      mode,
    });
    // Prevent non-privileged self-probe from leaking titles of unreadable confidential/top_secret resources
    if (!canInspectAny && !result.allowed && (targetType === 'workitem' || targetType === 'project' || targetType === 'knowledge_doc')) {
      result.summary = `拒绝${mode === 'write' ? '编辑' : '查看'}指定${targetType === 'workitem' ? '工作事项' : targetType === 'project' ? '项目' : '知识文档'}`;
    }
    res.json({ result });
  });

  api.patch('/organization/strategic-goals', auth, orgAdmin, wrap((req, res) => {
    const rawGoals = req.body?.strategicGoals;
    if (!Array.isArray(rawGoals) || rawGoals.length === 0) { res.status(400).json({ error: '企业战略目标列表不能为空，至少保留 1 项战略目标' }); return; }
    if (rawGoals.length > 30) { res.status(400).json({ error: '战略目标数量不能超过 30 项' }); return; }
    const deptIdSet = new Set(db.getDepartments().map((d) => d.id));
    const seenIds = new Set<string>();
    const normalized: Array<{ id: string; title: string; quarter: string; ownerDeptId: string; targetMetric: string }> = [];
    for (let i = 0; i < rawGoals.length; i += 1) {
      const item = rawGoals[i] as Record<string, unknown>;
      const id = String(item?.id || `sg-${Date.now().toString(36)}-${i + 1}`).trim();
      const title = String(item?.title || '').trim();
      const quarter = String(item?.quarter || '').trim();
      const ownerDeptId = String(item?.ownerDeptId || '').trim();
      const targetMetric = String(item?.targetMetric || '').trim();
      if (!id || id.length > 48 || seenIds.has(id)) { res.status(400).json({ error: `第 ${i + 1} 条战略目标 ID 无效或重复` }); return; }
      if (!title || title.length > 120) { res.status(400).json({ error: `第 ${i + 1} 条战略目标名称不能为空且不超过 120 字` }); return; }
      if (!quarter || quarter.length > 32) { res.status(400).json({ error: `战略目标「${title}」缺少有效周期（如 2026 Q4）` }); return; }
      if (!deptIdSet.has(ownerDeptId)) { res.status(400).json({ error: `战略目标「${title}」指定的归属部门 ${ownerDeptId} 不存在` }); return; }
      if (!targetMetric || targetMetric.length > 200) { res.status(400).json({ error: `战略目标「${title}」缺少衡量指标且不超过 200 字` }); return; }
      seenIds.add(id);
      normalized.push({ id, title, quarter, ownerDeptId, targetMetric });
    }
    const refMissing = db.getProjects().find((p) => p.strategicGoalId && !seenIds.has(p.strategicGoalId));
    if (refMissing) {
      res.status(409).json({ error: `战略目标 ${refMissing.strategicGoalId} 仍被项目「${refMissing.name}」(${refMissing.code}) 关联，请先调整项目归属后再删除` });
      return;
    }
    const updatedOrg = db.updateOrganizationStrategicGoals(db.getOrganization().id, normalized);
    auditHuman(security, req, '权限变更', 'System', updatedOrg.id, '维护企业战略目标清单',
      `${req.auth!.user.name} 更新了企业战略目标配置，当前共 ${updatedOrg.strategicGoals.length} 项战略目标（${updatedOrg.strategicGoals.map((g) => g.title).slice(0, 3).join('、')}）。`);
    res.json({ organization: updatedOrg });
  }));

  api.patch('/users/:id/profile', auth, wrap((req, res) => {
    const targetUser = db.getUsers().find((u) => u.id === req.params.id);
    if (!targetUser) { res.status(404).json({ error: '未找到目标成员' }); return; }
    const allowed = security.hasPermission(req.auth!, 'org:manage') ||
      (security.isDepartmentManagerScope(req.auth!) && security.canManageDepartment(req.auth!, targetUser.departmentId));
    if (!allowed) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth', entityId: targetUser.id, action: '越权修改成员技能或工时配置被拦截',
        detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试修改 ${targetUser.name} 的技能/工时画像，服务端返回 403。`,
        message: '权限不足：仅企业管理员或该成员所属部门负责人可维护成员技能与工时负载参数',
      });
      return;
    }
    const patch: { title?: string; skills?: string[]; responsibilities?: string[]; weeklyCapacityPoints?: number; availableHoursPerWeek?: number } = {};
    if (req.body?.title !== undefined) {
      const t = String(req.body.title).trim();
      if (!t || t.length > 60) { res.status(400).json({ error: '岗位名称不能为空且不超过 60 字' }); return; }
      patch.title = t;
    }
    if (req.body?.skills !== undefined) {
      if (!Array.isArray(req.body.skills)) { res.status(400).json({ error: 'skills 必须为字符串数组' }); return; }
      const cleaned = Array.from(new Set<string>((req.body.skills as unknown[]).map((s) => String(s ?? '').trim()).filter(Boolean)));
      if (cleaned.length > 20 || cleaned.some((s) => s.length > 40)) { res.status(400).json({ error: '专业技能标签最多 20 项，且每项不超过 40 字' }); return; }
      patch.skills = cleaned;
    }
    if (req.body?.responsibilities !== undefined) {
      if (!Array.isArray(req.body.responsibilities)) { res.status(400).json({ error: 'responsibilities 必须为字符串数组' }); return; }
      const cleaned = Array.from(new Set<string>((req.body.responsibilities as unknown[]).map((s) => String(s ?? '').trim()).filter(Boolean)));
      if (cleaned.length > 15 || cleaned.some((s) => s.length > 80)) { res.status(400).json({ error: '岗位职责标签最多 15 项，且每项不超过 80 字' }); return; }
      patch.responsibilities = cleaned;
    }
    if (req.body?.weeklyCapacityPoints !== undefined) {
      const pts = Number(req.body.weeklyCapacityPoints);
      if (!Number.isFinite(pts) || !Number.isInteger(pts) || pts < 1 || pts > 100) { res.status(400).json({ error: '每周容量点数须为 1 ~ 100 之间的整数' }); return; }
      patch.weeklyCapacityPoints = pts;
    }
    if (req.body?.availableHoursPerWeek !== undefined) {
      const hrs = Number(req.body.availableHoursPerWeek);
      if (!Number.isFinite(hrs) || hrs < 1 || hrs > 80) { res.status(400).json({ error: '每周可用工时须在 1 ~ 80 小时之间' }); return; }
      patch.availableHoursPerWeek = Math.round(hrs * 10) / 10;
    }
    const updatedUser = db.updateUserProfile(targetUser.id, patch);
    if (!updatedUser) { res.status(404).json({ error: '未找到目标成员' }); return; }
    auditHuman(security, req, '权限变更', 'Auth', updatedUser.id, '更新成员技能与工时能力画像',
      `${req.auth!.user.name} 更新了 ${updatedUser.name} 的能力画像：技能 [${(updatedUser.skills || []).join('、') || '无'}]，周容量 ${updatedUser.weeklyCapacityPoints} 点 / ${updatedUser.availableHoursPerWeek ?? 36}h。`);
    res.json({ user: updatedUser });
  }));

  // ---- Departments CRUD (支持多级组织架构树 + 防环校验 + 子公司分级子管理员边界) ----
  api.post('/departments', auth, wrap((req, res) => {
    const authz = security.checkOrgOrSubAdminAuthority(req.auth!, 'departments');
    if (!authz.allowed) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth', entityId: 'departments', action: '越权新增组织部门被拦截',
        detail: `${req.auth!.user.name} 尝试新增部门，缺少 org:manage 或子管理员部门管理权。`,
        message: '权限不足：需要「组织架构管理 (org:manage)」或子公司分级子管理员权限',
      });
      return;
    }
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
    const managerId = typeof req.body?.managerId === 'string' ? req.body.managerId.trim() : '';
    const parentDepartmentId = typeof req.body?.parentDepartmentId === 'string' && req.body.parentDepartmentId.trim()
      ? req.body.parentDepartmentId.trim()
      : null;
    const description = typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 300) : '';
    const cap = Number(req.body?.capacityHoursPerWeek ?? 160);
    if (!name || name.length > 60) { res.status(400).json({ error: '部门名称为必填项，且不超过 60 字' }); return; }
    if (!code || !/^[A-Z0-9_-]{2,24}$/.test(code)) { res.status(400).json({ error: '部门编码须为 2~24 位大写字母、数字或连字符' }); return; }
    if (!Number.isFinite(cap) || cap < 10 || cap > 5000) { res.status(400).json({ error: '部门周容量工时须在 10 ~ 5000 小时之间' }); return; }
    const allDepts = db.getDepartments();
    if (allDepts.some((d) => d.code.toUpperCase() === code || d.name === name)) { res.status(409).json({ error: `部门名称「${name}」或编码「${code}」已存在` }); return; }
    if (parentDepartmentId && !allDepts.some((d) => d.id === parentDepartmentId)) { res.status(400).json({ error: '指定的上级部门不存在' }); return; }
    if (!authz.isGlobal) {
      if (!parentDepartmentId || !authz.scope.scopeDepartmentIds.includes(parentDepartmentId)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'System', entityId: parentDepartmentId || 'ROOT', action: '分级子管理员越界建部门拦截',
          detail: `子管理员 ${req.auth!.user.name} 尝试在非管辖节点（${parentDepartmentId || '顶级'}）下创建部门「${name}」，已拒绝。`,
          message: '子公司分级边界拦截：分级子管理员仅可在管辖子公司/部门子树下创建下级部门',
        });
        return;
      }
    }
    if (managerId && !db.getUsers().some((u) => u.id === managerId)) { res.status(400).json({ error: '指定的部门负责人不存在' }); return; }
    const saved = db.upsertDepartment({
      id: `dept-${code.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString().slice(-3)}`,
      organizationId: db.getOrganization().id, parentDepartmentId, name, code, managerId: managerId || req.auth!.user.id,
      description: description || `${name}业务协同与任务交付团队`, capacityHoursPerWeek: Math.round(cap),
    });
    auditHuman(security, req, '权限变更', 'System', saved.id, '新增组织部门',
      `${req.auth!.user.name}${authz.isGlobal ? '' : '（分级子管理员）'} 新增部门「${saved.name}」(${saved.code}${saved.parentDepartmentId ? `，上级部门 ${saved.parentDepartmentId}` : '，一级部门'})，周容量 ${saved.capacityHoursPerWeek}h。`);
    res.status(201).json({ department: saved });
  }));

  api.patch('/departments/:id', auth, wrap((req, res) => {
    const authz = security.checkOrgOrSubAdminAuthority(req.auth!, 'departments');
    if (!authz.allowed) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth', entityId: req.params.id, action: '越权编辑组织部门被拦截',
        detail: `${req.auth!.user.name} 尝试编辑部门 ${req.params.id}，缺少 org:manage 或子管理员部门管理权。`,
        message: '权限不足：需要「组织架构管理 (org:manage)」或子公司分级子管理员权限',
      });
      return;
    }
    const allDepts = db.getDepartments();
    const target = allDepts.find((d) => d.id === req.params.id);
    if (!target) { res.status(404).json({ error: '未找到指定部门' }); return; }
    const nextName = req.body?.name !== undefined ? String(req.body.name).trim() : target.name;
    const nextCode = req.body?.code !== undefined ? String(req.body.code).trim().toUpperCase() : target.code;
    const nextManagerId = req.body?.managerId !== undefined ? String(req.body.managerId).trim() : target.managerId;
    const nextParentId = req.body?.parentDepartmentId !== undefined
      ? (typeof req.body.parentDepartmentId === 'string' && req.body.parentDepartmentId.trim() ? req.body.parentDepartmentId.trim() : null)
      : (target.parentDepartmentId ?? null);
    const nextDesc = req.body?.description !== undefined ? String(req.body.description).trim().slice(0, 300) : target.description;
    const nextCap = req.body?.capacityHoursPerWeek !== undefined ? Number(req.body.capacityHoursPerWeek) : target.capacityHoursPerWeek;
    if (!authz.isGlobal) {
      if (!authz.scope.scopeDepartmentIds.includes(target.id)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'System', entityId: target.id, action: '分级子管理员越界编辑部门拦截',
          detail: `子管理员 ${req.auth!.user.name} 尝试编辑管辖边界外部门 ${target.id}，已拒绝。`,
          message: '子公司分级边界拦截：无权编辑管辖子公司以外的部门',
        });
        return;
      }
      const parentChanged = nextParentId !== (target.parentDepartmentId ?? null);
      if (parentChanged) {
        if (authz.scope.scopeRootDepartmentIds.includes(target.id)) {
          res.status(403).json({ error: '子公司分级边界拦截：禁止调整管辖根部门的上级归属' }); return;
        }
        if (!nextParentId || !authz.scope.scopeDepartmentIds.includes(nextParentId)) {
          res.status(403).json({ error: '子公司分级边界拦截：不能将下属部门移出管辖子公司子树' }); return;
        }
      }
    }
    if (!nextName || nextName.length > 60) { res.status(400).json({ error: '部门名称不能为空且不超过 60 字' }); return; }
    if (!nextCode || !/^[A-Z0-9_-]{2,24}$/.test(nextCode)) { res.status(400).json({ error: '部门编码须为 2~24 位大写字母、数字或连字符' }); return; }
    if (!Number.isFinite(nextCap) || nextCap < 10 || nextCap > 5000) { res.status(400).json({ error: '部门周容量工时须在 10 ~ 5000 小时之间' }); return; }
    const dup = allDepts.find((d) => d.id !== target.id && (d.code.toUpperCase() === nextCode || d.name === nextName));
    if (dup) { res.status(409).json({ error: `部门名称或编码与「${dup.name}」冲突` }); return; }
    if (nextParentId) {
      if (!allDepts.some((d) => d.id === nextParentId)) { res.status(400).json({ error: '指定的上级部门不存在' }); return; }
      if (db.wouldCreateDepartmentCycle(target.id, nextParentId)) { res.status(400).json({ error: '组织层级非法：不能将部门的上级设为自身或其下级子部门' }); return; }
    }
    if (nextManagerId && !db.getUsers().some((u) => u.id === nextManagerId)) { res.status(400).json({ error: '指定的部门负责人不存在' }); return; }
    const saved = db.upsertDepartment({
      ...target, parentDepartmentId: nextParentId, name: nextName, code: nextCode,
      managerId: nextManagerId, description: nextDesc, capacityHoursPerWeek: Math.round(nextCap),
    });
    auditHuman(security, req, '权限变更', 'System', saved.id, '编辑组织部门信息',
      `${req.auth!.user.name} 更新部门「${saved.name}」(${saved.code}，上级：${saved.parentDepartmentId || '根组织'})，周容量 ${saved.capacityHoursPerWeek}h。`);
    res.json({ department: saved });
  }));

  api.delete('/departments/:id', auth, wrap((req, res) => {
    const authz = security.checkOrgOrSubAdminAuthority(req.auth!, 'departments');
    if (!authz.allowed) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth', entityId: req.params.id, action: '越权删除组织部门被拦截',
        detail: `${req.auth!.user.name} 尝试删除部门 ${req.params.id}，缺少 org:manage 或子管理员部门管理权。`,
        message: '权限不足：需要「组织架构管理 (org:manage)」或子公司分级子管理员权限',
      });
      return;
    }
    const allDepts = db.getDepartments();
    const target = allDepts.find((d) => d.id === req.params.id);
    if (!target) { res.status(404).json({ error: '未找到指定部门' }); return; }
    if (!authz.isGlobal) {
      if (!authz.scope.scopeDepartmentIds.includes(target.id)) {
        res.status(403).json({ error: '子公司分级边界拦截：无权删除管辖子公司以外的部门' }); return;
      }
      if (authz.scope.scopeRootDepartmentIds.includes(target.id)) {
        res.status(403).json({ error: '子公司分级边界拦截：分级子管理员禁止删除自身管辖根部门' }); return;
      }
    }
    const childDepts = allDepts.filter((d) => d.parentDepartmentId === target.id);
    if (childDepts.length > 0) { res.status(409).json({ error: `部门「${target.name}」下仍有 ${childDepts.length} 个下级子部门（如 ${childDepts[0].name}），请先调整或删除子部门` }); return; }
    const boundUsers = db.getUsers().filter((u) => u.departmentId === target.id);
    if (boundUsers.length > 0) { res.status(409).json({ error: `部门「${target.name}」下仍有 ${boundUsers.length} 名成员，请先调动或移除成员后再删除部门` }); return; }
    const boundProjects = db.getProjects().filter((p) => p.departmentId === target.id);
    if (boundProjects.length > 0) { res.status(409).json({ error: `部门「${target.name}」仍关联 ${boundProjects.length} 个项目，禁止直接删除` }); return; }
    const boundItems = db.getWorkItems().filter((w) => w.departmentId === target.id);
    if (boundItems.length > 0) { res.status(409).json({ error: `部门「${target.name}」仍关联 ${boundItems.length} 条工作事项，禁止直接删除` }); return; }
    db.deleteDepartment(target.id);
    auditHuman(security, req, '权限变更', 'System', target.id, '删除组织部门', `${req.auth!.user.name} 删除了空部门「${target.name}」(${target.code})。`);
    res.json({ ok: true, id: target.id });
  }));

  // ---- Users CRUD, JML Derived-Access Preview & Directory Sync (含多部门/汇报线/外包隔离/SoD/JML 联动) ----
  api.get('/users/:id/derived-access', auth, wrap((req, res) => {
    const authz = security.checkOrgOrSubAdminAuthority(req.auth!, 'users');
    const canView = authz.allowed || security.hasPermission(req.auth!, 'role:manage') || security.hasPermission(req.auth!, 'audit:read');
    if (!canView) {
      res.status(403).json({ error: '权限不足：无权查看成员派生权限摘要' });
      return;
    }
    const target = db.getUsers().find((u) => u.id === req.params.id);
    if (!target) { res.status(404).json({ error: '未找到目标成员' }); return; }
    if (authz.allowed && !authz.isGlobal && !security.hasPermission(req.auth!, 'role:manage') && !security.hasPermission(req.auth!, 'audit:read')) {
      if (!authz.scope.scopeDepartmentIds.includes(target.departmentId)) {
        res.status(403).json({ error: '子公司分级边界拦截：无权查看管辖子树外成员的派生权限' });
        return;
      }
    }
    res.json({ summary: db.getUserDerivedAccessSummary(target.id) });
  }));

  api.post('/users', auth, wrap((req, res) => {
    const authz = security.checkOrgOrSubAdminAuthority(req.auth!, 'users');
    if (!authz.allowed) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth', entityId: 'users', action: '越权新增成员被拦截',
        detail: `${req.auth!.user.name} 尝试新增组织成员，缺少 org:manage 或子管理员成员管理权。`,
        message: '权限不足：需要「组织架构管理 (org:manage)」或子公司分级子管理员权限',
      });
      return;
    }
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const departmentId = typeof req.body?.departmentId === 'string' ? req.body.departmentId.trim() : '';
    const rawSecondaryDepts = Array.isArray(req.body?.secondaryDepartmentIds)
      ? Array.from(new Set((req.body.secondaryDepartmentIds as unknown[]).map((x) => String(x || '').trim()).filter((id) => id && id !== departmentId)))
      : [];
    const directManagerId = typeof req.body?.directManagerId === 'string' && req.body.directManagerId.trim()
      ? req.body.directManagerId.trim()
      : null;
    const employmentType = req.body?.employmentType === 'external' ? 'external' : 'internal';
    const parsedPostGrants: Array<{ roleId: string; expiresAt: string | null; scopeDepartmentIds: string[] }> | null =
      Array.isArray(req.body?.roleGrants) && req.body.roleGrants.length > 0
        ? (req.body.roleGrants as Array<Record<string, unknown>>)
            .map((g) => ({
              roleId: String(g?.roleId || '').trim(),
              expiresAt: typeof g?.expiresAt === 'string' && g.expiresAt.trim() ? g.expiresAt.trim() : null,
              scopeDepartmentIds: Array.isArray(g?.scopeDepartmentIds)
                ? Array.from(new Set((g.scopeDepartmentIds as unknown[]).map((d) => String(d || '').trim()).filter(Boolean)))
                : [],
            }))
            .filter((g) => g.roleId)
        : null;
    const rawRoleIds: string[] = parsedPostGrants
      ? parsedPostGrants.map((g) => g.roleId)
      : Array.isArray(req.body?.roleIds) && req.body.roleIds.length > 0
        ? (req.body.roleIds as unknown[]).map((x) => String(x || '').trim()).filter(Boolean)
        : [typeof req.body?.roleId === 'string' && req.body.roleId.trim() ? req.body.roleId.trim() : 'role-ic'];
    const roleIds = Array.from(new Set(rawRoleIds));
    const roleId = roleIds[0] || 'role-ic';
    const wPts = Number(req.body?.weeklyCapacityPoints ?? 14);
    const hrs = Number(req.body?.availableHoursPerWeek ?? 36);
    const skills = Array.isArray(req.body?.skills) ? req.body.skills.map((s: unknown) => String(s).trim()).filter(Boolean).slice(0, 20) : [];
    const responsibilities = Array.isArray(req.body?.responsibilities) ? req.body.responsibilities.map((s: unknown) => String(s).trim()).filter(Boolean).slice(0, 12) : [];
    const defaultPwd = (typeof req.body?.initialPassword === 'string' ? req.body.initialPassword : '').trim() || process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

    if (!name || name.length > 40) { res.status(400).json({ error: '成员姓名为必填项且不超过 40 字' }); return; }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { res.status(400).json({ error: '请输入合法的企业邮箱地址' }); return; }
    if (!title || title.length > 60) { res.status(400).json({ error: '岗位头衔为必填项且不超过 60 字' }); return; }
    const validDeptIds = new Set(db.getDepartments().map((d) => d.id));
    if (!validDeptIds.has(departmentId)) { res.status(400).json({ error: '所选所属部门不存在' }); return; }
    if (rawSecondaryDepts.some((did) => !validDeptIds.has(did))) { res.status(400).json({ error: '所选兼职部门包含不存在的部门 ID' }); return; }
    if (parsedPostGrants?.some((g) => g.scopeDepartmentIds.some((did) => !validDeptIds.has(did)))) {
      res.status(400).json({ error: '角色按人绑定的作用域包含不存在的部门 ID' }); return;
    }
    if (directManagerId && !db.getUsers().some((u) => u.id === directManagerId)) { res.status(400).json({ error: '所选直属汇报上级不存在' }); return; }
    const allRoles = db.getRoles();
    const roleMap = new Map(allRoles.map((r) => [r.id, r]));
    if (roleIds.length === 0 || roleIds.some((rid) => !roleMap.has(rid))) { res.status(400).json({ error: '所选 RBAC 角色不存在' }); return; }
    if (!authz.isGlobal) {
      if (
        !authz.scope.scopeDepartmentIds.includes(departmentId) ||
        rawSecondaryDepts.some((did) => !authz.scope.scopeDepartmentIds.includes(did)) ||
        parsedPostGrants?.some((g) => g.scopeDepartmentIds.some((did) => !authz.scope.scopeDepartmentIds.includes(did)))
      ) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Auth', entityId: departmentId, action: '分级子管理员越界新增成员拦截',
          detail: `子管理员 ${req.auth!.user.name} 尝试在非管辖部门 ${departmentId}（或兼职/角色作用域部门）新增成员 ${name}，已拒绝。`,
          message: '子公司分级边界拦截：主部门、兼职部门与角色作用域部门均须位于您管辖的子公司/部门子树内',
        });
        return;
      }
      for (const rid of roleIds) {
        const check = security.canSubAdminAssignRole(authz.scope, roleMap.get(rid)!);
        if (!check.allowed) {
          security.denyWithAudit(res, req.auth!, {
            entityType: 'Auth', entityId: rid, action: '分级子管理员新增成员超权授角拦截',
            detail: `子管理员 ${req.auth!.user.name} 尝试为新成员 ${name} 分配受限角色 ${rid}：${check.reason}`,
            message: check.reason || '分级子管理员无权授予该角色',
          });
          return;
        }
      }
    }
    const sodViolations = security.evaluateSodConflicts(roleIds.map((rid) => roleMap.get(rid)!));
    if (sodViolations.length > 0) {
      res.status(409).json({ code: 'SOD_CONFLICT', error: sodViolations[0].reason, violations: sodViolations });
      return;
    }
    if (db.getUsers().some((u) => u.email.toLowerCase() === email)) { res.status(409).json({ error: `邮箱 ${email} 已被其他成员使用` }); return; }
    if (!Number.isFinite(wPts) || wPts < 1 || wPts > 60) { res.status(400).json({ error: '周容量点数须在 1 ~ 60 之间' }); return; }
    if (!Number.isFinite(hrs) || hrs < 1 || hrs > 80) { res.status(400).json({ error: '每周可用工时须在 1 ~ 80 之间' }); return; }
    if (defaultPwd.length < 8) { res.status(400).json({ error: '初始密码长度至少为 8 位' }); return; }

    let created = db.createUser({
      id: `usr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name, email, passwordHash: hashPasswordWithSalt(defaultPwd), title, departmentId,
      secondaryDepartmentIds: rawSecondaryDepts, directManagerId, employmentType,
      roleId, roleIds,
      initials: name.slice(0, 1), avatarColor: AVATAR_PALETTE[db.getUsers().length % AVATAR_PALETTE.length],
      weeklyCapacityPoints: Math.round(wPts), availableHoursPerWeek: Math.round(hrs * 10) / 10,
      skills, responsibilities, active: true, mustChangePassword: true,
    });
    if (parsedPostGrants && parsedPostGrants.length > 0) {
      db.setUserRoles(created.id, parsedPostGrants, req.auth!.user.id);
      created = db.getUsers().find((u) => u.id === created.id) || created;
    }
    auditHuman(security, req, '权限变更', 'Auth', created.id, '新增组织成员',
      `${req.auth!.user.name}${authz.isGlobal ? '' : '（分级子管理员）'} 新增成员 ${created.name}（${created.email}，身份=${employmentType === 'external' ? '外包/外部协作者' : '内部员工'}，主部门=${created.departmentId}${rawSecondaryDepts.length > 0 ? `，兼职部门=${rawSecondaryDepts.join(',')}` : ''}，角色=${roleIds.join(',')}）。`);
    res.status(201).json({ user: created });
  }));

  api.patch('/users/:id', auth, wrap((req, res) => {
    const authz = security.checkOrgOrSubAdminAuthority(req.auth!, 'users');
    if (!authz.allowed) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth', entityId: req.params.id, action: '越权编辑成员信息被拦截',
        detail: `${req.auth!.user.name} 尝试编辑成员 ${req.params.id}，缺少 org:manage 或子管理员成员管理权。`,
        message: '权限不足：需要「组织架构管理 (org:manage)」或子公司分级子管理员权限',
      });
      return;
    }
    const allUsers = db.getUsers();
    const target = allUsers.find((u) => u.id === req.params.id);
    if (!target) { res.status(404).json({ error: '未找到目标成员' }); return; }
    const nextName = req.body?.name !== undefined ? String(req.body.name).trim() : target.name;
    const nextTitle = req.body?.title !== undefined ? String(req.body.title).trim() : target.title;
    const nextDept = req.body?.departmentId !== undefined ? String(req.body.departmentId).trim() : target.departmentId;
    const nextSecondaryDepts = req.body?.secondaryDepartmentIds !== undefined
      ? (Array.isArray(req.body.secondaryDepartmentIds)
          ? Array.from(new Set((req.body.secondaryDepartmentIds as unknown[]).map((x) => String(x || '').trim()).filter((id) => id && id !== nextDept)))
          : [])
      : (target.secondaryDepartmentIds || []).filter((id) => id !== nextDept);
    const nextDirectManagerId = req.body?.directManagerId !== undefined
      ? (typeof req.body.directManagerId === 'string' && req.body.directManagerId.trim() ? req.body.directManagerId.trim() : null)
      : (target.directManagerId ?? null);
    const nextEmploymentType = req.body?.employmentType !== undefined
      ? (req.body.employmentType === 'external' ? 'external' : 'internal')
      : (target.employmentType || 'internal');
    const currentRoleIds = target.roleIds && target.roleIds.length > 0 ? target.roleIds : [target.roleId];
    const parsedPatchGrants: Array<{ roleId: string; expiresAt: string | null; scopeDepartmentIds: string[] }> | null =
      Array.isArray(req.body?.roleGrants) && req.body.roleGrants.length > 0
        ? (req.body.roleGrants as Array<Record<string, unknown>>)
            .map((g) => ({
              roleId: String(g?.roleId || '').trim(),
              expiresAt: typeof g?.expiresAt === 'string' && g.expiresAt.trim() ? g.expiresAt.trim() : null,
              scopeDepartmentIds: Array.isArray(g?.scopeDepartmentIds)
                ? Array.from(new Set((g.scopeDepartmentIds as unknown[]).map((d) => String(d || '').trim()).filter(Boolean)))
                : [],
            }))
            .filter((g) => g.roleId)
        : null;
    const hasRoleMutation = parsedPatchGrants !== null || req.body?.roleIds !== undefined || req.body?.roleId !== undefined;
    const nextRoleIds = parsedPatchGrants
      ? Array.from(new Set(parsedPatchGrants.map((g) => g.roleId)))
      : Array.isArray(req.body?.roleIds)
        ? Array.from(new Set((req.body.roleIds as unknown[]).map((x) => String(x || '').trim()).filter(Boolean)))
        : req.body?.roleId !== undefined
          ? [String(req.body.roleId).trim()].filter(Boolean)
          : currentRoleIds;
    const nextActive = req.body?.active !== undefined ? Boolean(req.body.active) : target.active;
    if (!nextName || nextName.length > 40) { res.status(400).json({ error: '成员姓名不能为空且不超过 40 字' }); return; }
    if (!nextTitle || nextTitle.length > 60) { res.status(400).json({ error: '岗位头衔不能为空且不超过 60 字' }); return; }
    const validDeptIds = new Set(db.getDepartments().map((d) => d.id));
    if (!validDeptIds.has(nextDept)) { res.status(400).json({ error: '所选所属部门不存在' }); return; }
    if (nextSecondaryDepts.some((did) => !validDeptIds.has(did))) { res.status(400).json({ error: '所选兼职部门包含不存在的部门 ID' }); return; }
    if (nextDirectManagerId) {
      if (nextDirectManagerId === target.id) { res.status(400).json({ error: '直属汇报上级不可设为成员本人' }); return; }
      const userMap = new Map(allUsers.map((u) => [u.id, u]));
      if (!userMap.has(nextDirectManagerId)) { res.status(400).json({ error: '所选直属汇报上级不存在' }); return; }
      // Prevent reporting line cycles
      let cursor: string | null | undefined = nextDirectManagerId;
      const visited = new Set<string>([target.id]);
      while (cursor) {
        if (visited.has(cursor)) { res.status(400).json({ error: '直属汇报线检测到循环上级关系，请重新指定汇报人' }); return; }
        visited.add(cursor);
        cursor = userMap.get(cursor)?.directManagerId;
      }
    }
    const allRoles = db.getRoles();
    const roleMap = new Map(allRoles.map((r) => [r.id, r]));
    if (nextRoleIds.length === 0 || nextRoleIds.some((rid) => !roleMap.has(rid))) { res.status(400).json({ error: '所选 RBAC 角色不存在' }); return; }
    if (parsedPatchGrants?.some((g) => g.scopeDepartmentIds.some((did) => !validDeptIds.has(did)))) {
      res.status(400).json({ error: '角色按人绑定的作用域包含不存在的部门 ID' }); return;
    }
    const rolesChanged =
      parsedPatchGrants !== null ||
      nextRoleIds.length !== currentRoleIds.length ||
      nextRoleIds.some((id, idx) => currentRoleIds[idx] !== id);
    if (!authz.isGlobal) {
      if (
        !authz.scope.scopeDepartmentIds.includes(target.departmentId) ||
        !authz.scope.scopeDepartmentIds.includes(nextDept) ||
        nextSecondaryDepts.some((did) => !authz.scope.scopeDepartmentIds.includes(did))
      ) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Auth', entityId: target.id, action: '分级子管理员越界编辑成员拦截',
          detail: `子管理员 ${req.auth!.user.name} 尝试编辑或调离管辖子树外成员 ${target.name}（${target.departmentId} -> ${nextDept}），已拒绝。`,
          message: '子公司分级边界拦截：仅可管理管辖子公司/部门子树内的成员，且主/兼职部门均禁止跨子公司调动',
        });
        return;
      }
      if (security.isGlobalGovernanceUser(target)) {
        res.status(403).json({ error: '权限不足：分级子管理员禁止修改或停用全局管理员账号' }); return;
      }
      if (hasRoleMutation && rolesChanged) {
        if (!authz.scope.canAssignRoles || target.id === req.auth!.user.id) {
          res.status(403).json({ error: '权限不足：当前子管理员无权修改该成员角色' }); return;
        }
        for (const rid of nextRoleIds) {
          const check = security.canSubAdminAssignRole(authz.scope, roleMap.get(rid)!);
          if (!check.allowed) { res.status(403).json({ error: check.reason || '分级子管理员无权授予该角色' }); return; }
        }
      }
    } else if (hasRoleMutation && rolesChanged && !security.hasPermission(req.auth!, 'role:manage')) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth', entityId: target.id, action: '三员分立拦截：缺少 role:manage 越权修改成员角色',
        detail: `${req.auth!.user.name} 仅具备 org:manage 但缺少 role:manage，尝试修改 ${target.name} 的角色集合，已拒绝。`,
        message: '权限不足（三员分立）：调整成员角色需要「角色与权限策略管理 (role:manage)」权限',
      });
      return;
    }
    if (hasRoleMutation && rolesChanged) {
      const sodViolations = security.evaluateSodConflicts(nextRoleIds.map((rid) => roleMap.get(rid)!));
      if (sodViolations.length > 0) {
        res.status(409).json({ code: 'SOD_CONFLICT', error: sodViolations[0].reason, violations: sodViolations });
        return;
      }
    }
    const hadExec = currentRoleIds.some((rid) => roleMap.get(rid)?.code === 'EXECUTIVE');
    const keepsExec = nextRoleIds.some((rid) => roleMap.get(rid)?.code === 'EXECUTIVE');
    if (hadExec && !(keepsExec && nextActive) && countPermanentActiveExecUsers(target.id) === 0) {
      res.status(400).json({ error: '系统至少须保留一名启用的企业高管/管理员，禁止停用或降权最后一名管理员' }); return;
    }
    if (target.id === req.auth!.user.id && !nextActive) { res.status(400).json({ error: '不能停用当前正在登录的管理员账号' }); return; }

    const isDeactivating = target.active && !nextActive;
    const isDepartmentTransfer = nextDept !== target.departmentId;
    const wantsTransferCleanup = Boolean(req.body?.cleanupDerivedAccess);

    let updated = db.updateUserOrg(
      target.id,
      {
        name: nextName,
        title: nextTitle,
        departmentId: nextDept,
        secondaryDepartmentIds: nextSecondaryDepts,
        directManagerId: nextDirectManagerId,
        employmentType: nextEmploymentType,
        ...(hasRoleMutation && rolesChanged && !parsedPatchGrants ? { roleId: nextRoleIds[0], roleIds: nextRoleIds } : {}),
        active: nextActive,
      },
      req.auth!.user.id
    );
    if (!updated) { res.status(404).json({ error: '未找到目标成员' }); return; }
    if (hasRoleMutation && parsedPatchGrants && parsedPatchGrants.length > 0) {
      db.setUserRoles(target.id, parsedPatchGrants, req.auth!.user.id);
      updated = db.getUsers().find((u) => u.id === target.id) || updated;
    }

    let jmlCleanup = null;
    if (!nextActive) {
      security.revokeAllSessionsForUser(target.id);
    }
    if (isDeactivating) {
      jmlCleanup = db.cleanupUserDerivedAccess(target.id, req.auth!.user.id, {
        revokeSubAdmins: true,
        revokeDelegations: true,
        deleteResourceAllowlists: req.body?.cleanupDerivedAccess !== false,
        clearScopedRoles: false,
      });
    } else if (isDepartmentTransfer && wantsTransferCleanup) {
      jmlCleanup = db.cleanupUserDerivedAccess(target.id, req.auth!.user.id, {
        revokeSubAdmins: true,
        revokeDelegations: true,
        deleteResourceAllowlists: true,
        clearScopedRoles: true,
      });
    }

    const jmlSummaryText = jmlCleanup
      ? `；JML 自动清权（撤销子管理员=${jmlCleanup.revokedSubAdminCount}，撤销代理=${jmlCleanup.revokedDelegationCount}，清理资源白名单=${jmlCleanup.deletedResourceAllowlistCount}，清空作用域绑定=${jmlCleanup.clearedScopedRoleCount}）`
      : '';
    auditHuman(security, req, '权限变更', 'Auth', updated.id,
      isDeactivating ? '停用账号并执行离职自动清权（JML）' : isDepartmentTransfer && wantsTransferCleanup ? '跨部门调岗并自动清理原部门派生权限（JML）' : '变更成员组织归属/角色/状态',
      `${req.auth!.user.name} 更新成员 ${updated.name}：主部门=${updated.departmentId}${nextSecondaryDepts.length > 0 ? `，兼职部门=${nextSecondaryDepts.join(',')}` : ''}，身份=${nextEmploymentType === 'external' ? '外包/外部协作者' : '内部员工'}，状态=${updated.active ? '启用' : '已停用'}${jmlSummaryText}。`);
    res.json({ user: db.getUsers().find((u) => u.id === updated.id) || updated, jmlCleanup });
  }));

  api.delete('/users/:id', auth, wrap((req, res) => {
    const authz = security.checkOrgOrSubAdminAuthority(req.auth!, 'users');
    if (!authz.allowed) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth', entityId: req.params.id, action: '越权删除成员被拦截',
        detail: `${req.auth!.user.name} 尝试删除成员 ${req.params.id}，缺少 org:manage 或子管理员成员管理权。`,
        message: '权限不足：需要「组织架构管理 (org:manage)」或子公司分级子管理员权限',
      });
      return;
    }
    const target = db.getUsers().find((u) => u.id === req.params.id);
    if (!target) { res.status(404).json({ error: '未找到目标成员' }); return; }
    if (target.id === req.auth!.user.id) { res.status(400).json({ error: '禁止删除当前登录账号' }); return; }
    if (!authz.isGlobal) {
      if (!authz.scope.scopeDepartmentIds.includes(target.departmentId)) {
        res.status(403).json({ error: '子公司分级边界拦截：无权删除管辖子公司以外的成员' }); return;
      }
      if (security.isGlobalGovernanceUser(target)) {
        res.status(403).json({ error: '权限不足：分级子管理员禁止删除全局管理员账号' }); return;
      }
    }
    const roleMap = new Map(db.getRoles().map((r) => [r.id, r]));
    const targetIsExec = (target.roleIds || [target.roleId]).some((rid) => roleMap.get(rid)?.code === 'EXECUTIVE');
    if (targetIsExec && countPermanentActiveExecUsers(target.id) === 0) {
      res.status(400).json({ error: '禁止删除最后一名活跃企业管理员' }); return;
    }
    const hasWork = db.getWorkItems().some((w) => w.ownerId === target.id || (w.assigneeType === 'human' && w.assigneeId === target.id)) ||
      db.getProjects().some((p) => p.ownerId === target.id);
    if (hasWork) {
      res.status(409).json({ error: `成员「${target.name}」仍关联历史或进行中的任务/项目，为保障审计与责任追溯不可硬删除，请使用「停用账号」` });
      return;
    }
    db.deleteUser(target.id);
    auditHuman(security, req, '权限变更', 'Auth', target.id, '删除组织成员', `${req.auth!.user.name} 删除了无关联业务记录的成员「${target.name}」(${target.email})。`);
    res.json({ ok: true, id: target.id });
  }));

  api.post('/directory-sync/apply', auth, orgAdmin, wrap((req, res) => {
    const providerId = typeof req.body?.providerId === 'string' ? req.body.providerId.trim() : 'custom';
    const providerName = typeof req.body?.providerName === 'string' ? req.body.providerName.trim() : '企业通讯录';
    const rawChanges = Array.isArray(req.body?.changes) ? req.body.changes : [];
    if (rawChanges.length === 0 || rawChanges.length > 50) { res.status(400).json({ error: '请提供 1 ~ 50 条待应用的通讯录增量变更' }); return; }
    const org = db.getOrganization(), allRoles = db.getRoles();
    const memberRole = allRoles.find((r) => r.code === 'MEMBER') || allRoles[0];
    const defaultPwd = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
    const createdDepartments: string[] = [], createdUsers: string[] = [], movedUsers: string[] = [], deactivatedUsers: string[] = [], appliedIds: string[] = [];

    const ensureDept = (deptName: string, codeHint?: string): Department => {
      const cleanName = deptName.trim() || '协同运营部';
      const existing = db.getDepartments().find((d) => d.name === cleanName || d.id === cleanName);
      if (existing) return existing;
      const normCode = (codeHint || cleanName).replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 10) || `SYNC${Date.now().toString().slice(-4)}`;
      const uniqueCode = db.getDepartments().some((d) => d.code === normCode) ? `${normCode.slice(0, 8)}${Date.now().toString().slice(-2)}` : normCode;
      const created = db.upsertDepartment({
        id: `dept-sync-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        organizationId: org.id, name: cleanName, code: uniqueCode, managerId: req.auth!.user.id,
        description: `由 ${providerName} 通讯录增量同步自动创建`, capacityHoursPerWeek: 120,
      });
      createdDepartments.push(created.name);
      return created;
    };

    for (const item of rawChanges) {
      const diffId = String(item?.id || '').trim(), changeType = String(item?.changeType || '').trim();
      const targetName = String(item?.targetName || '').trim(), departmentName = String(item?.departmentName || '').trim(), detail = String(item?.detail || '').trim();
      if (!targetName) continue;
      const cleanName = targetName.split(/[（(]/)[0].trim();
      if (changeType === '新增部门') { ensureDept(targetName); }
      else if (changeType === '新增成员') {
        const dept = ensureDept(departmentName);
        const emailMatch = detail.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
        const email = (typeof item?.email === 'string' && item.email.trim() ? item.email.trim() : emailMatch?.[1] || `${diffId.toLowerCase().replace(/[^a-z0-9]/g, '') || Date.now()}@xinghai.cn`).toLowerCase();
        const title = typeof item?.title === 'string' && item.title.trim() ? item.title.trim() : targetName.match(/[（(]([^）)]+)[）)]/)?.[1] || '协同专员';
        const ex = db.getUsers().find((u) => u.email.toLowerCase() === email || u.name === cleanName);
        if (!ex) {
          const u = db.createUser({
            id: `usr-sync-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
            name: cleanName, email, passwordHash: hashPasswordWithSalt(defaultPwd), title, departmentId: dept.id, roleId: memberRole.id,
            initials: cleanName.slice(0, 1), avatarColor: AVATAR_PALETTE[db.getUsers().length % AVATAR_PALETTE.length],
            weeklyCapacityPoints: 14, availableHoursPerWeek: 36, skills: ['跨系统协同'], responsibilities: [`来自 ${providerName} 增量同步入职`],
            active: true, mustChangePassword: true,
          });
          createdUsers.push(u.name);
        } else db.updateUserOrg(ex.id, { departmentId: dept.id, title, active: true });
      } else if (changeType === '部门调动') {
        const dept = ensureDept(departmentName.includes('→') ? departmentName.split('→').pop()!.trim() : departmentName);
        const ex = db.getUsers().find((u) => u.name === cleanName || u.id === targetName);
        if (ex) { db.updateUserOrg(ex.id, { departmentId: dept.id }); movedUsers.push(`${ex.name}→${dept.name}`); }
      } else if (changeType === '离职待停用') {
        const ex = db.getUsers().find((u) => u.name === cleanName || u.id === targetName);
        if (ex && ex.id !== req.auth!.user.id) {
          const isExec = allRoles.find((r) => r.id === ex.roleId)?.code === 'EXECUTIVE';
          const otherExecs = db.getUsers().filter((u) => u.id !== ex.id && u.active && allRoles.find((r) => r.id === u.roleId)?.code === 'EXECUTIVE');
          if (!isExec || otherExecs.length > 0) {
            db.updateUserOrg(ex.id, { active: false });
            security.revokeAllSessionsForUser(ex.id);
            deactivatedUsers.push(ex.name);
          }
        }
      }
      if (diffId) appliedIds.push(diffId);
    }

    const prevExt = (db.getExtensionConfig('directory_sso')?.config || {}) as Record<string, unknown>;
    const mergedApplied = Array.from(new Set([...(Array.isArray(prevExt.appliedDiffIds) ? prevExt.appliedDiffIds.map(String) : []), ...appliedIds]));
    db.upsertExtensionConfig('directory_sso', { ...prevExt, appliedDiffIds: mergedApplied, lastAppliedProvider: providerId, lastAppliedAt: nowTimestamp() }, req.auth!.user.id);
    auditHuman(security, req, '权限变更', 'System', `directory_sync:${providerId}`, '通讯录增量同步落库组织架构',
      `${req.auth!.user.name} 应用了 ${providerName} 通讯录增量：新增部门 ${createdDepartments.length} 个、新增成员 ${createdUsers.length} 人、调动 ${movedUsers.length} 人、停用 ${deactivatedUsers.length} 人。`);
    res.json({ ok: true, providerId, createdDepartments, createdUsers, movedUsers, deactivatedUsers, appliedIds: mergedApplied });
  }));

  api.get('/auth/directory', auth, (req, res) => {
    const roles = db.getRoles(), departments = db.getDepartments();
    const isEnterprise = security.isEnterpriseScope(req.auth!);
    const canSeeSensitive = security.hasPermission(req.auth!, 'field:sensitive_read');
    const users = db.getUsers().filter((u) => isEnterprise || security.canAccessDepartmentScope(req.auth!, u.departmentId) || u.id === req.auth!.user.id).map((u) => {
      const roleIds = u.roleIds && u.roleIds.length > 0 ? u.roleIds : [u.roleId];
      const primaryRole = roles.find((r) => r.id === roleIds[0]);
      return {
        id: u.id, name: u.name,
        email: canSeeSensitive || u.id === req.auth!.user.id ? u.email : maskEmailAddress(u.email),
        title: u.title, departmentId: u.departmentId,
        departmentName: departments.find((d) => d.id === u.departmentId)?.name || u.departmentId,
        roleId: roleIds[0], roleIds,
        roleName: primaryRole?.name || roleIds[0],
        roleCode: primaryRole?.code || 'MEMBER',
      };
    });
    res.json({ users });
  });

  api.post('/auth/login', (req, res) => {
    const result = security.login(String(req.body?.identifier || req.body?.email || req.body?.userId || '').trim(), typeof req.body?.password === 'string' ? req.body.password : '', clientIpOf(req));
    if (!result.ok) { res.status(result.status).json({ error: result.error, code: result.code, retryAfterSeconds: result.retryAfterSeconds, remainingAttempts: result.remainingAttempts }); return; }
    setSessionCookie(req, res, result.token, security.getSessionTtlMinutes());
    res.json({ token: result.token, user: result.user, role: result.role, roles: result.roles, permissions: result.permissions, expiresAt: result.expiresAt, passwordMigrated: result.passwordMigrated });
  });

  api.post('/auth/logout', auth, (req, res) => {
    security.logout(req.auth!.token, { id: req.auth!.user.id, name: req.auth!.user.name });
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  api.post('/auth/change-password', auth, (req, res) => {
    const result = security.changePassword({ userId: req.auth!.user.id, currentPassword: String(req.body?.currentPassword || ''), newPassword: String(req.body?.newPassword || ''), currentToken: req.auth!.token });
    if (!result.ok) { res.status(result.status).json({ error: result.error }); return; }
    res.json({ ok: true });
  });

  api.post('/auth/claim-admin', (req, res) => {
    const result = security.claimProductionAdmin(String(req.body?.newPassword || ''));
    if (!result.ok) { res.status(result.status).json({ error: result.error }); return; }
    res.status(201).json({ ok: true, adminEmail: result.adminEmail });
  });

  api.get('/auth/me', auth, (req, res) => {
    res.json({
      user: req.auth!.user,
      role: req.auth!.role,
      roles: req.auth!.roles,
      permissions: req.auth!.permissions,
      subAdminScope: security.resolveSubAdminScope(req.auth!.user.id),
    });
  });

  // ---- Bootstrap & Search ----
  const buildScopedData = (reqAuth: NonNullable<express.Request['auth']>, includeFullOps: boolean) =>
    security.filterBootstrapForAuth(reqAuth, {
      departments: db.getDepartments(), users: db.getUsers(), sources: db.getSources(), signals: db.getSignals(),
      workItems: db.getWorkItems(), projects: db.getProjects(), projectMembers: db.getProjectMembers(),
      dependencies: db.getDependencies(), executions: db.getExecutions(), evidence: db.getEvidence(), approvals: db.getApprovals(),
      events: includeFullOps && security.hasPermission(reqAuth, 'audit:read') ? db.getAuditLogs(150) : [],
      discoveries: discoveryEngine.hydrateDiscoveriesFromDb(db.getDiscoveries()), riskAlerts: db.getRiskAlerts(),
      workflows: includeFullOps ? db.getWorkflows() : [], workflowRuns: includeFullOps ? db.getWorkflowRuns(30) : [],
      transactions: includeFullOps ? db.getTransactions(40) : [],
    });

  api.get('/bootstrap', auth, (req, res) => {
    const canViewAudit = security.hasPermission(req.auth!, 'audit:read');
    const tasksOn = hasPack('pack-tasks');
    const agentsOn = hasPack('pack-agents');
    const approvalOn = hasPack('pack-approval');
    const filtered = buildScopedData(req.auth!, true);
    const rawOrg = db.getOrganization();
    const scopedOrg = !tasksOn
      ? { ...rawOrg, strategicGoals: [] }
      : security.isEnterpriseScope(req.auth!) ? rawOrg
        : security.isDepartmentManagerScope(req.auth!)
          ? { ...rawOrg, strategicGoals: rawOrg.strategicGoals.filter((g) => security.canAccessDepartmentScope(req.auth!, g.ownerDeptId) || filtered.projects.some((p) => p.strategicGoalId === g.id)) }
          : { ...rawOrg, strategicGoals: [] };
    const canReadBridge = security.hasPermission(req.auth!, 'connector:read') || security.hasPermission(req.auth!, 'org:manage');
    const resolvedRoles = db.getRoles().map((r) => ({ ...r, permissions: security.resolvePermissionsForRole(r) }));
    const scopedSources = agentsOn
      ? filtered.sources
      : approvalOn
        ? filtered.sources.filter((s) => s.id === 'src-weaver-oa' || s.code === 'weaver-oa')
        : [];
    res.json({
      organization: scopedOrg, departments: filtered.departments, roles: resolvedRoles, users: filtered.users,
      agents: agentsOn ? db.getAgents() : [],
      sources: scopedSources,
      signals: tasksOn ? filtered.signals : [],
      workItems: tasksOn ? filtered.workItems : [],
      projects: tasksOn ? filtered.projects : [],
      projectMembers: tasksOn ? filtered.projectMembers : [],
      dependencies: tasksOn ? filtered.dependencies : [],
      executions: agentsOn ? filtered.executions : [],
      evidence: tasksOn || agentsOn || approvalOn ? filtered.evidence : [],
      approvals: approvalOn || tasksOn ? filtered.approvals : [],
      events: filtered.events,
      metricDefinitions: tasksOn ? db.getMetricDefinitions() : [],
      discoveries: tasksOn ? filtered.discoveries : [],
      riskAlerts: tasksOn ? filtered.riskAlerts : [],
      workflows: agentsOn ? filtered.workflows : [],
      workflowRuns: agentsOn ? filtered.workflowRuns : [],
      transactions: agentsOn ? filtered.transactions : [],
      agentDistilledRules: agentsOn ? db.getAgentDistilledRules() : [],
      bridgePanelConfig: canReadBridge ? db.getExtensionConfig('bridge_storage')?.config || null : null,
      directorySsoConfig: security.hasPermission(req.auth!, 'org:manage') ? db.getExtensionConfig('directory_sso')?.config || null : null,
      llmStatus: llm.getStatus(), auditIntegrity: canViewAudit ? db.verifyAuditLogIntegrity() : null,
      rbacMatrix: security.getPolicyMatrix(), allPermissionActions: ALL_PERMISSION_ACTIONS,
      capabilities,
      currentUser: req.auth!.user, currentRole: req.auth!.role, currentRoles: req.auth!.roles, permissions: req.auth!.permissions,
    });
  });

  api.get('/search', auth, (req, res) => {
    const filtered = buildScopedData(req.auth!, false);
    res.json(runScopedHybridSearch({
      query: typeof req.query.q === 'string' ? req.query.q : '',
      mode: (req.query.mode === 'keyword' ? 'keyword' : 'semantic') as SearchMode,
      entity: (typeof req.query.entity === 'string' ? req.query.entity : 'all') as SearchEntityFilter,
      limit: req.query.limit ? Number(req.query.limit) : undefined,
      dataScope: DATA_SCOPE_LABELS[req.auth!.role.dataScope || 'self_department'] || req.auth!.role.name,
      workItems: filtered.workItems, signals: filtered.signals, evidence: filtered.evidence,
      discoveries: filtered.discoveries, projects: filtered.projects, riskAlerts: filtered.riskAlerts,
    }));
  });

  // ---- Agent Distilled Rules ----
  const canManageAgentRules = (a: NonNullable<express.Request['auth']>) =>
    security.hasPermission(a, 'execution:control') || security.hasPermission(a, 'org:manage');

  api.get('/agent-rules', auth, (_req, res) => { res.json({ rules: db.getAgentDistilledRules() }); });

  api.post('/agent-rules', auth, (req, res) => {
    if (!canManageAgentRules(req.auth!)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'System', entityId: 'agent_distilled_rules', action: '越权新增 Agent 经验规则被拦截', detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试新增 Agent 经验规则，缺少 execution:control 或 org:manage 权限。`, message: '权限不足：仅管理员或具备执行控制权限的角色可沉淀/维护 Agent 规则' });
      return;
    }
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const targetAgent = typeof req.body?.targetAgent === 'string' ? req.body.targetAgent.trim() : '';
    const condition = typeof req.body?.condition === 'string' ? req.body.condition.trim() : '';
    const action = typeof req.body?.action === 'string' ? req.body.action.trim() : '';
    const status = (req.body?.status || '待人工审核') as AgentDistilledRule['status'];
    const sourceSampleId = typeof req.body?.sourceSampleId === 'string' ? req.body.sourceSampleId.trim().slice(0, 120) : undefined;
    if (!title || title.length > 120 || !targetAgent || targetAgent.length > 80 || !condition || condition.length > 500 || !action || action.length > 500) {
      res.status(400).json({ error: '规则标题、生效范围、触发条件与约束动作均为必填项，且不得超出长度限制' }); return;
    }
    if (!VALID_RULE_STATUSES.has(status)) { res.status(400).json({ error: '非法的规则状态' }); return; }
    const existing = db.getAgentDistilledRules();
    if (sourceSampleId && existing.some((r) => r.sourceSampleId === sourceSampleId)) { res.status(409).json({ error: '该纠偏样本已提炼过规则，请勿重复创建' }); return; }
    const conf = Number(req.body?.confidence ?? 92), hits = Number(req.body?.hitCount ?? 0);
    const saved = db.upsertAgentDistilledRule({
      id: `RULE-${String(existing.length + 1).padStart(3, '0')}-${Date.now().toString().slice(-4)}`,
      title, targetAgent, condition, action,
      confidence: Number.isFinite(conf) ? Math.max(0, Math.min(100, Math.round(conf))) : 92,
      hitCount: Number.isFinite(hits) ? Math.max(0, Math.round(hits)) : 0,
      status, version: typeof req.body?.version === 'string' && req.body.version.trim() ? req.body.version.trim().slice(0, 32) : 'v1.0',
      sourceRef: typeof req.body?.sourceRef === 'string' ? req.body.sourceRef.trim().slice(0, 120) : undefined,
      sourceSampleId, createdBy: req.auth!.user.id, updatedAt: nowTimestamp(),
    });
    auditHuman(security, req, 'Agent执行', 'System', saved.id, '新增 Agent 经验规则', `${req.auth!.user.name} 沉淀 Agent 经验规则「${saved.title}」（状态：${saved.status}，范围：${saved.targetAgent}）。`);
    res.status(201).json(saved);
  });

  api.patch('/agent-rules/:id', auth, (req, res) => {
    if (!canManageAgentRules(req.auth!)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'System', entityId: String(req.params.id), action: '越权更新 Agent 经验规则被拦截', detail: `${req.auth!.user.name} 尝试修改 Agent 规则 ${req.params.id}，缺少权限。`, message: '权限不足：无权变更 Agent 经验规则状态' });
      return;
    }
    const existing = db.getAgentDistilledRules().find((r) => r.id === String(req.params.id));
    if (!existing) { res.status(404).json({ error: '未找到指定 Agent 规则' }); return; }
    const nextStatus = req.body?.status !== undefined ? (req.body.status as AgentDistilledRule['status']) : existing.status;
    if (!VALID_RULE_STATUSES.has(nextStatus)) { res.status(400).json({ error: '非法的规则状态' }); return; }
    const updated = db.upsertAgentDistilledRule({
      ...existing,
      title: typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim().slice(0, 120) : existing.title,
      condition: typeof req.body?.condition === 'string' && req.body.condition.trim() ? req.body.condition.trim().slice(0, 500) : existing.condition,
      action: typeof req.body?.action === 'string' && req.body.action.trim() ? req.body.action.trim().slice(0, 500) : existing.action,
      status: nextStatus, updatedAt: nowTimestamp(),
    });
    auditHuman(security, req, 'Agent执行', 'System', updated.id, '更新 Agent 经验规则状态', `${req.auth!.user.name} 将规则「${updated.title}」状态更新为「${updated.status}」。`);
    res.json(updated);
  });

  api.delete('/agent-rules/:id', auth, (req, res) => {
    if (!canManageAgentRules(req.auth!)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'System', entityId: String(req.params.id), action: '越权删除 Agent 经验规则被拦截', detail: `${req.auth!.user.name} 尝试删除 Agent 规则 ${req.params.id}，缺少权限。`, message: '权限不足：无权删除 Agent 经验规则' });
      return;
    }
    const existing = db.getAgentDistilledRules().find((r) => r.id === String(req.params.id));
    if (!existing) { res.status(404).json({ error: '未找到指定 Agent 规则' }); return; }
    db.deleteAgentDistilledRule(existing.id);
    auditHuman(security, req, 'Agent执行', 'System', existing.id, '删除 Agent 经验规则', `${req.auth!.user.name} 删除了 Agent 经验规则「${existing.title}」。`);
    res.json({ ok: true, id: existing.id });
  });

  // ---- Non-Secret Extension Configs ----
  api.get('/extension-configs/:key', auth, (req, res) => {
    const key = String(req.params.key) as ExtensionConfigKey;
    if (!ALLOWED_EXTENSION_KEYS.has(key)) { res.status(400).json({ error: '不支持的扩展配置键' }); return; }
    const allowed = key === 'directory_sso' ? security.hasPermission(req.auth!, 'org:manage') : security.hasPermission(req.auth!, 'connector:read') || security.hasPermission(req.auth!, 'org:manage');
    if (!allowed) {
      security.denyWithAudit(res, req.auth!, { entityType: 'System', entityId: `ext_config:${key}`, action: '越权读取系统扩展配置被拦截', detail: `${req.auth!.user.name} 尝试读取扩展配置 ${key}，权限不足。`, message: '权限不足：无法查看该系统扩展配置' });
      return;
    }
    const row = db.getExtensionConfig(key);
    res.json({ configKey: key, config: row?.config || null, updatedBy: row?.updatedBy || null, updatedAt: row?.updatedAt || null });
  });

  api.put('/extension-configs/:key', auth, (req, res) => {
    const key = String(req.params.key) as ExtensionConfigKey;
    if (!ALLOWED_EXTENSION_KEYS.has(key)) { res.status(400).json({ error: '不支持的扩展配置键' }); return; }
    const allowed = key === 'directory_sso' ? security.hasPermission(req.auth!, 'org:manage') : security.hasPermission(req.auth!, 'connector:manage') || security.hasPermission(req.auth!, 'org:manage');
    if (!allowed) {
      security.denyWithAudit(res, req.auth!, { entityType: 'System', entityId: `ext_config:${key}`, action: '越权修改系统扩展配置被拦截', detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试修改扩展配置 ${key}，已被服务端拒绝。`, message: '权限不足：无权保存该系统扩展配置' });
      return;
    }
    const payload = req.body?.config;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) { res.status(400).json({ error: 'config 必须为非空 JSON 对象' }); return; }
    const forbiddenKey = findForbiddenSecretKey(payload);
    if (forbiddenKey) { res.status(400).json({ error: `安全拦截：禁止在扩展配置中保存敏感密钥字段 (${forbiddenKey})，所有凭据必须通过服务端环境变量注入` }); return; }
    if (JSON.stringify(payload).length > 16384) { res.status(400).json({ error: '扩展配置体超过 16KB 限制' }); return; }
    const saved = db.upsertExtensionConfig(key, payload as Record<string, unknown>, req.auth!.user.id);
    auditHuman(security, req, key === 'directory_sso' ? '权限变更' : '系统集成', 'System', `ext_config:${key}`,
      key === 'directory_sso' ? '保存通讯录同步与 SSO 非敏感配置' : '保存桥接与存储架构非敏感配置',
      `${req.auth!.user.name} 更新并持久化了扩展配置 ${key}（已校验不含任何明文密钥）。`);
    res.json(saved);
  });

  // ---- Append-Only Audit Logs ----
  api.get('/audit-logs', auth, security.requirePermission('audit:read'), (req, res) => {
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 150));
    const category = typeof req.query.category === 'string' && req.query.category.trim() ? req.query.category.trim() : undefined;
    const resultFilter = typeof req.query.result === 'string' && req.query.result.trim() ? req.query.result.trim() : undefined;
    const entityType = typeof req.query.entityType === 'string' && req.query.entityType.trim() ? req.query.entityType.trim() : undefined;
    let visible = security.filterAuditLogs(req.auth!, db.getAuditLogs(limit, category), db.getUsers(), db.getWorkItems(), db.getProjects());
    if (resultFilter) visible = visible.filter((e) => e.result === resultFilter);
    if (entityType) visible = visible.filter((e) => e.entityType === entityType);
    res.json({ logs: visible, events: visible, total: visible.length, integrity: db.verifyAuditLogIntegrity() });
  });

  api.get('/audit-logs/integrity', auth, security.requirePermission('audit:read'), (_req, res) => {
    res.json(db.verifyAuditLogIntegrity({ forceRecompute: true }));
  });

  const blockAuditMutation: express.RequestHandler = (req, res) => {
    auditHuman(security, req, '权限变更', 'Auth', `AUDIT:${req.params.id ? String(req.params.id) : 'ALL'}`,
      `尝试 ${req.method} 篡改或删除审计日志被拦截`,
      `${req.auth!.user.name}（${req.auth!.role.name}）尝试调用 ${req.method} ${req.originalUrl} 修改/删除审计记录，已被只追加安全策略强制拦截。`, '拒绝');
    res.status(405).json({ error: '审计日志受只追加保护，严禁修改或删除历史记录', code: 'AUDIT_APPEND_ONLY' });
  };
  for (const p of ['/audit-logs', '/audit-logs/:id']) { api.put(p, auth, blockAuditMutation); api.patch(p, auth, blockAuditMutation); api.delete(p, auth, blockAuditMutation); }

  // ---- Direct Resource Reads & Project Membership ----
  api.get('/workitems', auth, security.requirePermission('workitem:read'), (req, res) => {
    res.json({ workItems: db.getWorkItems().filter((w) => security.canReadWorkItem(req.auth!, w)) });
  });

  api.get('/workitems/:id', auth, security.requirePermission('workitem:read'), (req, res) => {
    const wi = db.getWorkItems().find((w) => w.id === req.params.id);
    if (!wi) { res.status(404).json({ error: '未找到工作事项' }); return; }
    if (!security.canReadWorkItem(req.auth!, wi)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'WorkItem', entityId: wi.id, action: '越权读取跨部门任务被拦截', detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试读取跨部门任务 ${wi.id}（所属 ${wi.departmentId}），服务端返回 403。`, message: '数据权限不足：无权读取其他部门的工作事项' });
      return;
    }
    res.json(wi);
  });

  api.get('/projects', auth, security.requirePermission('project:read'), (req, res) => {
    res.json({ projects: db.getProjects().filter((p) => security.canReadProject(req.auth!, p)) });
  });

  api.get('/projects/:id', auth, security.requirePermission('project:read'), (req, res) => {
    const prj = db.getProjects().find((p) => p.id === req.params.id);
    if (!prj) { res.status(404).json({ error: '未找到项目' }); return; }
    if (!security.canReadProject(req.auth!, prj)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'Project', entityId: prj.id, action: '越权读取跨部门项目被拦截', detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试读取跨部门项目 ${prj.id}（所属 ${prj.departmentId}），服务端返回 403。`, message: '数据权限不足：无权读取其他部门的项目数据' });
      return;
    }
    res.json(prj);
  });

  const requireProjectAdmin = (req: express.Request, res: express.Response, action: string, detailFn: (p: Project) => string, message: string): Project | null => {
    const prj = db.getProjects().find((p) => p.id === req.params.id);
    if (!prj) { res.status(404).json({ error: '未找到项目' }); return null; }
    if (!security.canManageProject(req.auth!, prj) && !security.hasPermission(req.auth!, 'org:manage')) {
      security.denyWithAudit(res, req.auth!, { entityType: 'Project', entityId: prj.id, action, detail: detailFn(prj), message });
      return null;
    }
    return prj;
  };

  api.get('/projects/:id/members', auth, security.requirePermission('project:read'), (req, res) => {
    const prj = db.getProjects().find((p) => p.id === req.params.id);
    if (!prj) { res.status(404).json({ error: '未找到项目' }); return; }
    if (!security.canReadProject(req.auth!, prj)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'Project', entityId: prj.id, action: '越权读取跨部门项目成员被拦截', detail: `${req.auth!.user.name} 尝试查看未授权项目 ${prj.id} 的成员列表，服务端返回 403。`, message: '数据权限不足：无权查看该项目的授权成员' });
      return;
    }
    const users = db.getUsers(), departments = db.getDepartments();
    res.json({
      members: db.getProjectMembers(prj.id).map((m) => {
        const u = users.find((x) => x.id === m.userId);
        return { ...m, userName: u?.name || m.userId, userTitle: u?.title || '', departmentId: u?.departmentId || '', departmentName: departments.find((d) => d.id === u?.departmentId)?.name || u?.departmentId || '' };
      }),
    });
  });

  api.get('/projects/:id/eligible-members', auth, (req, res) => {
    const prj = requireProjectAdmin(req, res, '越权查询项目候选成员被拦截', (p) => `${req.auth!.user.name} 无权管理项目 ${p.id} 的成员授权，服务端返回 403。`, '权限不足：仅项目管理员、所属部门负责人或系统管理员可配置项目成员');
    if (!prj) return;
    const departments = db.getDepartments();
    res.json({ candidates: db.getUsers().filter((u) => u.active).map((u) => ({ id: u.id, name: u.name, title: u.title, departmentId: u.departmentId, departmentName: departments.find((d) => d.id === u.departmentId)?.name || u.departmentId })) });
  });

  api.post('/projects/:id/members', auth, wrap((req, res) => {
    const prj = requireProjectAdmin(req, res, '越权添加项目跨部门成员被拦截', (p) => `${req.auth!.user.name} 尝试修改项目 ${p.id} 成员权限，服务端返回 403。`, '权限不足：仅项目管理员、所属部门负责人或企业高管可授予项目级权限');
    if (!prj) return;
    const targetUser = db.getUsers().find((u) => u.id === String(req.body?.userId || '').trim() && u.active);
    const projectRole = String(req.body?.projectRole || 'project_viewer').trim() as ProjectMemberRole;
    if (!targetUser) { res.status(400).json({ error: '目标成员不存在或已停用' }); return; }
    if (!VALID_PROJECT_ROLES.has(projectRole)) { res.status(400).json({ error: '无效的项目级角色（仅支持 project_admin / project_editor / project_viewer）' }); return; }
    const member = { id: `pm-${prj.id}-${targetUser.id}`, projectId: prj.id, userId: targetUser.id, projectRole, grantedBy: req.auth!.user.name, createdAt: nowTimestamp() };
    db.upsertProjectMember(member);
    if (!prj.memberIds.includes(targetUser.id)) db.upsertProject({ ...prj, memberIds: [...prj.memberIds, targetUser.id] });
    auditHuman(security, req, '权限变更', 'Project', prj.id, '授予项目级跨部门成员权限', `${req.auth!.user.name} 授予成员 ${targetUser.name}（${targetUser.departmentId}）在项目 ${prj.id}（${prj.name}）中的 ${projectRole} 权限。`);
    res.status(201).json({ member });
  }));

  api.delete('/projects/:id/members/:userId', auth, wrap((req, res) => {
    const prj = requireProjectAdmin(req, res, '越权移除项目成员被拦截', (p) => `${req.auth!.user.name} 尝试移除项目 ${p.id} 的成员 ${req.params.userId}，服务端返回 403。`, '权限不足：仅项目管理员、所属部门负责人或企业高管可撤销项目级权限');
    if (!prj) return;
    const targetUser = db.getUsers().find((u) => u.id === req.params.userId);
    db.deleteProjectMember(prj.id, req.params.userId);
    if (prj.memberIds.includes(req.params.userId) && prj.ownerId !== req.params.userId) {
      db.upsertProject({ ...prj, memberIds: prj.memberIds.filter((id) => id !== req.params.userId) });
    }
    auditHuman(security, req, '权限变更', 'Project', prj.id, '撤销项目级成员权限', `${req.auth!.user.name} 撤销成员 ${targetUser?.name || req.params.userId} 在项目 ${prj.id}（${prj.name}）的显式项目授权。`);
    res.json({ ok: true });
  }));

  // ---- Executions Read ----
  api.get('/executions', auth, security.requirePermission('execution:read'), (req, res) => {
    const workItems = db.getWorkItems();
    res.json({ executions: db.getExecutions().filter((e) => security.canReadExecution(req.auth!, e, workItems)) });
  });
  api.get('/executions/tools', auth, security.requirePermission('agent:execute_standard'), (_req, res) => {
    res.json({ tools: runtime.listToolAdapters() });
  });
  api.get('/executions/:id', auth, security.requirePermission('execution:read'), (req, res) => {
    const ex = db.getExecutions().find((e) => e.id === req.params.id);
    if (!ex) { res.status(404).json({ error: '未找到执行实例' }); return; }
    if (!security.canReadExecution(req.auth!, ex, db.getWorkItems())) {
      security.denyWithAudit(res, req.auth!, { entityType: 'Execution', entityId: ex.id, action: '越权读取跨部门执行记录被拦截', detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试读取跨部门执行记录 ${ex.id}，服务端返回 403。`, message: '数据权限不足：无权读取其他部门的 Agent 执行记录' });
      return;
    }
    res.json(ex);
  });
  api.get('/executions/:id/invocations', auth, security.requirePermission('execution:read'), (req, res) => {
    const ex = db.getExecutions().find((e) => e.id === req.params.id);
    if (!ex) { res.status(404).json({ error: '未找到执行实例' }); return; }
    if (!security.canReadExecution(req.auth!, ex, db.getWorkItems())) {
      security.denyWithAudit(res, req.auth!, { entityType: 'Execution', entityId: ex.id, action: '越权读取跨部门工具调用记录被拦截', detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试读取跨部门执行实例 ${ex.id} 的工具调用记录，服务端返回 403。`, message: '数据权限不足：无权读取其他部门的 Agent 工具调用记录' });
      return;
    }
    res.json({ invocations: db.getStepInvocations(ex.id, 100) });
  });

  // ---- Admin Reset & Demo Pack ----
  api.post('/admin/reset', auth, orgAdmin, wrap((req, res) => {
    if (isProductionEnv()) {
      auditHuman(security, req, '权限变更', 'Auth', 'SYSTEM', '生产环境拦截数据库重置请求', `${req.auth!.user.name} 尝试在生产环境重置演示数据库，服务端已强制拒绝并写入审计日志。`, '拒绝');
      res.status(403).json({ error: '生产环境禁止执行演示数据库重置操作', code: 'PRODUCTION_RESET_FORBIDDEN' });
      return;
    }
    const { preservedAuditCount } = db.resetToSeedData();
    const auditEv = auditHuman(security, req, '权限变更', 'Auth', 'SYSTEM', '重置企业演示数据库（保留审计历史）',
      `${req.auth!.user.name} 将演示业务数据恢复至基准状态，历史审计日志（${preservedAuditCount} 条）受只追加保护已完整保留。`);
    res.json({ ok: true, preservedAuditCount, auditEventId: auditEv.id });
  }));

  api.post('/admin/deploy-demo-pack', auth, orgAdmin, wrap((req, res) => {
    if (isProductionEnv()) {
      auditHuman(security, req, '权限变更', 'Auth', 'SYSTEM', '生产环境拦截一键部署演示数据包请求', `${req.auth!.user.name} 尝试在生产环境部署演示数据包，服务端已强制拒绝并写入审计日志。`, '拒绝');
      res.status(403).json({ error: '生产环境禁止部署演示数据包，请通过真实业务入口录入数据', code: 'PRODUCTION_DEMO_PACK_FORBIDDEN' });
      return;
    }
    const rawPackId = req.body?.packId;
    let packId: DemoPackId = 'enterprise_general';
    if (rawPackId !== undefined && rawPackId !== null && String(rawPackId).trim() !== '') {
      if (!isValidDemoPackId(rawPackId)) { res.status(400).json({ error: '不支持的演示数据包类型，仅允许 enterprise_general 或 solar_pv_ci', code: 'INVALID_DEMO_PACK_ID' }); return; }
      packId = rawPackId;
    }
    const rawMode = req.body?.mode;
    let mode: DemoPackDeployMode = 'standard';
    if (rawMode !== undefined && rawMode !== null && String(rawMode).trim() !== '') {
      if (!isValidDemoPackMode(rawMode)) { res.status(400).json({ error: '不支持的部署模式，仅允许 standard 或 playable', code: 'INVALID_DEMO_PACK_MODE' }); return; }
      mode = rawMode;
    }
    const result = deployEnterpriseDemoPack(db, { id: req.auth!.user.id, name: req.auth!.user.name }, packId, mode);
    const auditEv = auditHuman(security, req, '系统集成', 'System', 'DEMO_PACK', '一键部署企业演示数据包',
      `${req.auth!.user.name} 已一键部署【${result.packName}】（${result.packId} / ${result.mode}）：${result.projectsCount} 个跨部门项目案例、${result.meetingTasksCount} 条会议纪要合规任务、${result.pendingSignalsCount} 条待处理演示信号、${result.strategicGoalsCount} 项战略目标及 ${result.memberProfilesCount} 名成员技能画像，看板即刻可视。`);
    res.status(201).json({ ...result, auditEventId: auditEv.id });
  }));

  api.post('/demo/generate-sample', auth, wrap(async (req, res) => {
    if (isProductionEnv()) {
      auditHuman(security, req, '权限变更', 'Auth', 'SYSTEM', '生产环境拦截 AI 演示样例生成请求', `${req.auth!.user.name} 尝试在生产环境生成行业演示样例，服务端已强制拒绝。`, '拒绝');
      res.status(403).json({ error: '生产环境禁止生成合成演示样例', code: 'PRODUCTION_DEMO_SAMPLE_FORBIDDEN' });
      return;
    }
    const industry = String(req.body?.industry || '').trim();
    const sampleType = req.body?.sampleType;
    const scenarioHint = typeof req.body?.scenarioHint === 'string' ? req.body.scenarioHint.trim().slice(0, 200) : undefined;
    const injectToInbox = Boolean(req.body?.injectToInbox);

    if (industry.length < 2 || industry.length > 60) {
      res.status(400).json({ error: '请输入 2-60 字的目标客户行业名称', code: 'INVALID_INDUSTRY' });
      return;
    }
    if (!isValidDemoSampleType(sampleType)) {
      res.status(400).json({ error: '不支持的样例类型', code: 'INVALID_SAMPLE_TYPE' });
      return;
    }
    if (injectToInbox && !req.auth!.permissions.includes('signal:write')) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Signal',
        entityId: 'DEMO_SAMPLE',
        action: '无权限将行业样例写入收件箱被拦截',
        detail: `${req.auth!.user.name} 缺少 signal:write 权限，无法将生成样例写入收件箱。`,
        message: '权限不足：需要信号录入权限（signal:write）才能写入收件箱',
      });
      return;
    }

    const sample = await generateIndustryDemoSample(db, llm, { industry, sampleType, scenarioHint });
    let injectedSignal: Signal | null = null;
    if (injectToInbox && (sampleType === 'meeting_minutes' || sampleType === 'manual_signal')) {
      injectedSignal = fieldCollection.ingestSignal({
        sourceSystem: sampleType === 'meeting_minutes' ? '会议纪要' : '人工提交',
        title: sample.title,
        rawContent: sample.content,
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
      });
      auditHuman(security, req, '系统集成', 'Signal', injectedSignal.id, 'AI 生成并注入行业演示信号',
        `${req.auth!.user.name} 基于行业「${industry}」通过 ${sample.model} 生成演示素材并注入收件箱信号 ${injectedSignal.id}。`);
    }
    res.status(201).json({ sample, injectedSignal });
  }));

  // ---- Signals & Document Parsing ----
  api.post('/signals/ingest', auth, security.requirePermission('signal:write'), wrap((req, res) => {
    const title = String(req.body?.title || '').trim(), rawContent = String(req.body?.rawContent || '').trim();
    if (!title || !rawContent) { res.status(400).json({ error: '信号标题和原始内容不能为空' }); return; }
    res.status(201).json(fieldCollection.ingestSignal({
      sourceSystem: req.body.sourceSystem || '人工提交', sourceId: req.body.sourceId, sourceExternalId: req.body.sourceExternalId,
      title, rawContent, actorId: req.auth!.user.id, actorName: req.auth!.user.name,
    }));
  }));

  api.post('/documents/parse', auth, wrap(async (req, res) => {
    const fileName = String(req.body?.fileName || '').trim(), fileBase64 = typeof req.body?.fileBase64 === 'string' ? req.body.fileBase64 : '';
    if (!fileName || !fileBase64) { res.status(400).json({ error: '缺少必要参数 fileName 或 fileBase64' }); return; }
    res.json(await parseUploadedDocument({ fileName, fileBase64 }));
  }));

  api.post('/signals/upload-minutes', auth, security.requirePermission('signal:write'), wrap(async (req, res) => {
    let fileName = sanitizeDocumentFileName(String(req.body?.fileName || 'meeting-minutes.txt'));
    let content = String(req.body?.content || '').trim();
    let parsedMeta: { format?: string; fileSize?: number; pageCount?: number } | undefined;
    if (typeof req.body?.fileBase64 === 'string' && req.body.fileBase64.trim()) {
      const parsed = await parseUploadedDocument({ fileName, fileBase64: req.body.fileBase64 });
      fileName = parsed.fileName; content = parsed.text;
      parsedMeta = { format: parsed.format, fileSize: parsed.fileSize, pageCount: parsed.pageCount };
    }
    if (!content || content.length < 10) { res.status(400).json({ error: '上传的会议纪要内容过短，无法提取有效任务' }); return; }
    const sig = fieldCollection.ingestSignal({
      sourceId: 'src-meeting', sourceSystem: req.body?.sourceSystem === '腾讯会议' ? '腾讯会议' : '会议纪要',
      sourceExternalId: `MIN-${Date.now().toString().slice(-6)}`,
      title: String(req.body?.title || `会议纪要上传：${fileName}`), rawContent: content,
      actorId: req.auth!.user.id, actorName: req.auth!.user.name,
    });
    if (req.body?.autoAnalyze) {
      res.status(201).json({ ...(await fieldCollection.analyzeSignalWithLLM(sig.id, req.auth!.user.id, req.auth!.user.name)), parsedDocument: parsedMeta });
      return;
    }
    res.status(201).json({ signal: sig, parsedDocument: parsedMeta });
  }));

  api.post('/signals/:id/analyze', auth, security.requirePermission('signal:write'), wrap(async (req, res) => {
    const sig = db.getSignals().find((s) => s.id === req.params.id);
    if (!sig) { res.status(404).json({ error: '未找到信号' }); return; }
    if (!security.canReadSignal(req.auth!, sig, db.getUsers(), db.getWorkItems(), db.getProjects())) {
      security.denyWithAudit(res, req.auth!, { entityType: 'Signal', entityId: sig.id, action: '越权解析跨部门信号被拦截', detail: `${req.auth!.user.name} 尝试解析未授权信号 ${sig.id}，服务端返回 403。`, message: '数据权限不足：无权操作其他部门的信号' });
      return;
    }
    res.json(await fieldCollection.analyzeSignalWithLLM(req.params.id, req.auth!.user.id, req.auth!.user.name));
  }));

  api.post('/signals/:id/convert', auth, security.requirePermission('workitem:write'), wrap((req, res) => {
    const sig = db.getSignals().find((s) => s.id === req.params.id);
    if (!sig) { res.status(404).json({ error: '未找到信号' }); return; }
    const draft = (req.body?.draft || {}) as Partial<SevenElementsDraft>;
    const rawProjectId = req.body?.projectId !== undefined ? req.body.projectId : draft?.projectId ?? null;
    const projectId = rawProjectId ? String(rawProjectId).trim() : null;
    const allowPending = Boolean(req.body?.allowPendingConfirmation) || req.body?.status === '待确认';
    const requestedStatus = req.body?.status as WorkItemStatus | undefined;
    const users = db.getUsers(), projects = db.getProjects();
    if (!security.canReadSignal(req.auth!, sig, users, db.getWorkItems(), projects)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'Signal', entityId: sig.id, action: '越权转化跨部门信号被拦截', detail: `${req.auth!.user.name} 尝试将未授权信号 ${sig.id} 转化为任务，服务端返回 403。`, message: '数据权限不足：无权转化其他部门的信号' });
      return;
    }
    const check = validateSevenElements(
      { objective: draft?.objective, ownerId: draft?.ownerId, startDate: draft?.startDate, dueDate: draft?.dueDate, priority: draft?.priority, acceptanceCriteria: draft?.acceptanceCriteria, projectId },
      { users, projects }
    );
    if (!check.valid && (isFormalWorkItemStatus(requestedStatus) || !allowPending)) {
      res.status(400).json({ error: '任务七要素校验未通过，禁止创建正式可执行任务（可补齐七要素或选择暂存为「待确认」）', missingFields: check.missingFields, uncertainFields: check.uncertainFields, validationErrors: check.validationErrors });
      return;
    }
    const validOwner = users.find((u) => u.id === String(draft?.ownerId || '').trim() && u.active);
    const validProject = projectId ? projects.find((p) => p.id === projectId) : undefined;
    const scopeDeptId = validOwner?.departmentId || validProject?.departmentId || req.auth!.user.departmentId;
    const scopeCheck = security.canCreateWorkItemInScope(req.auth!, { departmentId: scopeDeptId, ownerId: validOwner?.id || req.auth!.user.id, projectId: validProject ? validProject.id : null }, projects);
    if (!scopeCheck.allowed) {
      security.denyWithAudit(res, req.auth!, { entityType: 'WorkItem', entityId: sig.id, action: '信号转任务越权建单拦截', detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试通过信号 ${sig.id} 在未授权范围创建任务：${scopeCheck.reason}`, message: scopeCheck.reason || '数据权限不足：无权在目标部门或项目下创建任务' });
      return;
    }
    const ts = nowTimestamp(), wiId = newWorkItemId(), evId = `EV-${300 + db.getEvidence().length + 1}`;
    const priority = sanitizePriority(draft?.priority);
    const workItem: WorkItem = {
      id: wiId, title: String(draft?.title || sig.title).trim(),
      description: check.valid
        ? `由统一收件箱信号 ${sig.id}（${sig.sourceSystem} · ${sig.sourceExternalId}）经现场信息采集 Skill 识别并人工核验七要素后创建。\n\n原始摘要：${sig.summary}`
        : `由统一收件箱信号 ${sig.id}（${sig.sourceSystem} · ${sig.sourceExternalId}）暂存为「待确认」任务（七要素尚未齐全，禁止直接进入正式执行）。\n\n原始摘要：${sig.summary}`,
      sourceSystem: sig.sourceSystem, sourceExternalId: sig.sourceExternalId, sourceSignalId: sig.id,
      objective: String(draft?.objective || '').trim(), ownerId: validOwner ? validOwner.id : '',
      assigneeType: draft?.assigneeType === 'agent' ? 'agent' : 'human',
      assigneeId: String(draft?.assigneeId || (validOwner ? validOwner.id : '')).trim(),
      departmentId: scopeDeptId, startDate: String(draft?.startDate || '').trim(), dueDate: String(draft?.dueDate || '').trim(),
      priority, acceptanceCriteria: String(draft?.acceptanceCriteria || '').trim(),
      projectId: validProject ? validProject.id : null, status: check.valid ? (requestedStatus || '待开始') : '待确认',
      complexity: priority === 'P0' ? '高' : '中', effortPoints: priority === 'P0' ? 8 : 5, businessValueCategory: '客户留存',
      subtasks: [], comments: [], attachments: [], evidenceIds: [evId], lastUpdatedAt: ts,
    };
    const evidence: Evidence = {
      id: evId, type: sig.sourceSystem === '会议纪要' || sig.sourceSystem === '腾讯会议' ? '会议纪要' : '原始信号',
      title: `来源信号留档：${sig.title}`, summary: sig.summary, sourceSystem: sig.sourceSystem, sourceExternalId: sig.sourceExternalId,
      createdAt: ts, createdBy: req.auth!.user.name, relatedWorkItemId: wiId, relatedProjectId: workItem.projectId || undefined,
    };
    db.upsertWorkItem(workItem);
    db.upsertEvidence(evidence);
    db.upsertSignal({
      ...sig, status: check.valid ? '已转化为任务' : '待人工确认', convertedWorkItemId: wiId,
      sevenElementsDraft: {
        title: workItem.title, objective: workItem.objective, ownerId: workItem.ownerId, assigneeType: workItem.assigneeType, assigneeId: workItem.assigneeId,
        startDate: workItem.startDate, dueDate: workItem.dueDate, priority: workItem.priority, acceptanceCriteria: workItem.acceptanceCriteria, projectId: workItem.projectId,
        missingFields: check.missingFields, uncertainFields: check.uncertainFields, validationErrors: check.validationErrors,
      },
      processingHistory: [...sig.processingHistory, {
        id: `ph-${Date.now()}`, timestamp: ts, actor: req.auth!.user.name,
        action: check.valid ? '核验严格七要素并创建正式任务' : '七要素未齐全，暂存为「待确认」任务',
        detail: check.valid ? `已创建 ${wiId}（${workItem.startDate} ~ ${workItem.dueDate}），关联项目 ${workItem.projectId}，保留来源 ${sig.sourceExternalId}。`
          : `已暂存为「待确认」任务 ${wiId}（未编造缺失字段）；${formatSevenElementsError(check, '待补齐项')}。`,
      }],
    });
    auditHuman(security, req, '任务创建', 'WorkItem', wiId, check.valid ? '信号转化为正式任务' : '信号暂存为待确认任务',
      check.valid ? `通过严格七要素校验，从 ${sig.id} 创建正式任务「${workItem.title}」。` : `信号 ${sig.id} 七要素未齐，已以「待确认」状态暂存为 ${wiId}（零静默填充）。`,
      '成功', sig.sourceExternalId);
    res.status(201).json({ workItem, evidence, pendingConfirmation: !check.valid, validation: check });
  }));

  api.post('/signals/:id/convert-batch', auth, security.requirePermission('workitem:write'), wrap((req, res) => {
    const sig = db.getSignals().find((s) => s.id === req.params.id);
    if (!sig) { res.status(404).json({ error: '未找到信号' }); return; }
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    if (rawItems.length === 0) { res.status(400).json({ error: '请至少勾选 1 条待办草案后再执行批量生成' }); return; }
    if (rawItems.length > 30) { res.status(400).json({ error: '单次批量生成最多支持 30 条任务，请分批提交' }); return; }
    const users = db.getUsers(), projects = db.getProjects();
    if (!security.canReadSignal(req.auth!, sig, users, db.getWorkItems(), projects)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'Signal', entityId: sig.id, action: '越权批量转化跨部门信号被拦截', detail: `${req.auth!.user.name} 尝试将未授权信号 ${sig.id} 批量转化为任务，服务端返回 403。`, message: '数据权限不足：无权批量转化其他部门的信号' });
      return;
    }
    const ts = nowTimestamp();
    let nextEvSeq = 300 + db.getEvidence().length + 1;
    const created: WorkItem[] = [], createdDraftIndices: Array<{ draftIndex: number; workItemId: string; status: WorkItemStatus }> = [], skipped: Array<{ draftIndex: number; title: string; reason: string }> = [];
    let formalCount = 0, pendingCount = 0;

    for (let i = 0; i < rawItems.length; i += 1) {
      const entry = rawItems[i] as { draftIndex?: number; draft?: Partial<SevenElementsDraft>; allowPendingConfirmation?: boolean };
      const draftIndex = typeof entry?.draftIndex === 'number' ? entry.draftIndex : i;
      const draft = (entry?.draft || {}) as Partial<SevenElementsDraft>;
      const title = String(draft?.title || '').trim();
      if (!title) { skipped.push({ draftIndex, title: `待办 #${draftIndex + 1}`, reason: '任务标题为空' }); continue; }
      const projectId = draft?.projectId ? String(draft.projectId).trim() : null;
      const check = validateSevenElements({ objective: draft?.objective, ownerId: draft?.ownerId, startDate: draft?.startDate, dueDate: draft?.dueDate, priority: draft?.priority, acceptanceCriteria: draft?.acceptanceCriteria, projectId }, { users, projects });
      if (check.validationErrors.length > 0) { skipped.push({ draftIndex, title, reason: check.validationErrors.join('；') }); continue; }
      if (!check.valid && !entry?.allowPendingConfirmation) { skipped.push({ draftIndex, title, reason: formatSevenElementsError(check, '七要素未齐全') }); continue; }
      const validOwner = users.find((u) => u.id === String(draft?.ownerId || '').trim() && u.active);
      const validProject = projectId ? projects.find((p) => p.id === projectId) : undefined;
      const scopeDeptId = validOwner?.departmentId || validProject?.departmentId || req.auth!.user.departmentId;
      const scopeCheck = security.canCreateWorkItemInScope(req.auth!, { departmentId: scopeDeptId, ownerId: validOwner?.id || req.auth!.user.id, projectId: validProject ? validProject.id : null }, projects);
      if (!scopeCheck.allowed) { skipped.push({ draftIndex, title, reason: scopeCheck.reason || '数据权限不足：无权在目标部门或项目下创建任务' }); continue; }

      const wiId = newWorkItemId(), evId = `EV-${nextEvSeq++}`;
      const finalStatus: WorkItemStatus = check.valid ? '待开始' : '待确认';
      const priority = sanitizePriority(draft?.priority);
      const excerptNote = draft?.sourceExcerpt ? `\n\n会议原文摘录：${String(draft.sourceExcerpt).trim().slice(0, 220)}` : '';
      const workItem: WorkItem = {
        id: wiId, title,
        description: check.valid
          ? `由同一会议/信号 ${sig.id}（${sig.title} · ${sig.sourceExternalId}）经 AI 批量拆解并核验七要素后创建。${excerptNote}`
          : `由同一会议/信号 ${sig.id}（${sig.title} · ${sig.sourceExternalId}）批量暂存为「待确认」任务（七要素尚未齐全，禁止直接进入正式执行）。${excerptNote}`,
        sourceSystem: sig.sourceSystem, sourceExternalId: sig.sourceExternalId, sourceSignalId: sig.id,
        objective: String(draft?.objective || '').trim(), ownerId: validOwner ? validOwner.id : '',
        assigneeType: draft?.assigneeType === 'agent' ? 'agent' : 'human',
        assigneeId: String(draft?.assigneeId || (validOwner ? validOwner.id : '')).trim(),
        departmentId: scopeDeptId, startDate: String(draft?.startDate || '').trim(), dueDate: String(draft?.dueDate || '').trim(),
        priority, acceptanceCriteria: String(draft?.acceptanceCriteria || '').trim(),
        projectId: validProject ? validProject.id : null, status: finalStatus,
        complexity: priority === 'P0' ? '高' : '中', effortPoints: priority === 'P0' ? 8 : 5, businessValueCategory: '客户留存',
        subtasks: [], comments: [], attachments: [], evidenceIds: [evId], lastUpdatedAt: ts,
      };
      db.upsertWorkItem(workItem);
      db.upsertEvidence({
        id: evId, type: sig.sourceSystem === '会议纪要' || sig.sourceSystem === '腾讯会议' ? '会议纪要' : '原始信号',
        title: `会议纪要拆单留档：${sig.title} → ${title}`,
        summary: draft?.sourceExcerpt ? String(draft.sourceExcerpt).trim().slice(0, 220) : sig.summary,
        sourceSystem: sig.sourceSystem, sourceExternalId: sig.sourceExternalId, createdAt: ts, createdBy: req.auth!.user.name,
        relatedWorkItemId: wiId, relatedProjectId: workItem.projectId || undefined,
      });
      created.push(workItem);
      createdDraftIndices.push({ draftIndex, workItemId: wiId, status: finalStatus });
      if (check.valid) formalCount += 1; else pendingCount += 1;
    }

    if (created.length === 0) {
      res.status(400).json({ error: skipped.length > 0 ? `未能生成任务：${skipped[0].title}（${skipped[0].reason}）` : '没有可生成的有效待办草案', skipped });
      return;
    }
    const createdIdsLabel = created.map((w) => w.id).join('、');
    const updatedSignal: Signal = {
      ...sig, status: formalCount > 0 ? '已转化为任务' : '待人工确认', convertedWorkItemId: created[0].id,
      processingHistory: [...sig.processingHistory, {
        id: `ph-${Date.now()}`, timestamp: ts, actor: req.auth!.user.name, action: `会议纪要批量拆解生成 ${created.length} 条任务`,
        detail: `共生成正式任务 ${formalCount} 条、待确认暂存 ${pendingCount} 条（任务编号：${createdIdsLabel}），均已关联至同一会议信号 ${sig.id}${skipped.length > 0 ? `；跳过 ${skipped.length} 条未就绪项` : ''}。`,
      }],
    };
    db.upsertSignal(updatedSignal);
    auditHuman(security, req, '任务创建', 'Signal', sig.id, `会议纪要批量拆单创建 ${created.length} 条任务`,
      `${req.auth!.user.name} 将会议/信号 ${sig.id}（「${sig.title}」）批量转化为 ${created.length} 条任务（正式 ${formalCount} 条，待确认 ${pendingCount} 条：${createdIdsLabel}）。`,
      '成功', sig.sourceExternalId);
    res.status(201).json({ created, createdDraftIndices, formalCount, pendingCount, skipped, signal: updatedSignal });
  }));

  api.post('/signals/:id/link-workitem', auth, security.requirePermission('signal:write'), (req, res) => {
    const sig = db.getSignals().find((s) => s.id === req.params.id), wi = db.getWorkItems().find((w) => w.id === req.body?.workItemId);
    if (!sig || !wi) { res.status(404).json({ error: '未找到信号或目标任务' }); return; }
    if (!security.canReadSignal(req.auth!, sig, db.getUsers(), db.getWorkItems(), db.getProjects()) || !security.canModifyWorkItem(req.auth!, wi.ownerId, wi.assigneeId, wi.departmentId, wi.projectId, wi.confidentialityLevel, { workItemId: wi.id, priority: wi.priority, tags: wi.tags })) {
      security.denyWithAudit(res, req.auth!, { entityType: 'Signal', entityId: sig.id, action: '越权关联信号至任务被拦截', detail: `${req.auth!.user.name} 尝试将信号 ${sig.id} 关联至无权限任务 ${wi.id}，服务端返回 403。`, message: '数据权限不足：无权修改目标工作事项或操作该信号' });
      return;
    }
    const ts = nowTimestamp(), evId = `EV-${300 + db.getEvidence().length + 1}`;
    db.upsertEvidence({ id: evId, type: '原始信号', title: `补充关联信号：${sig.title}`, summary: sig.summary, sourceSystem: sig.sourceSystem, sourceExternalId: sig.sourceExternalId, createdAt: ts, createdBy: req.auth!.user.name, relatedWorkItemId: wi.id, relatedProjectId: wi.projectId || undefined });
    db.upsertWorkItem({ ...wi, evidenceIds: [...wi.evidenceIds, evId], lastUpdatedAt: ts });
    db.upsertSignal({ ...sig, status: '已关联现有任务', linkedWorkItemId: wi.id, processingHistory: [...sig.processingHistory, { id: `ph-${Date.now()}`, timestamp: ts, actor: req.auth!.user.name, action: '关联已有任务', detail: `挂载为证据 ${evId} 至 ${wi.id}` }] });
    auditHuman(security, req, '任务编辑', 'Signal', sig.id, '信号关联已有任务', `${req.auth!.user.name} 将信号 ${sig.id}（${sig.title}）挂载为任务 ${wi.id} 的补充证据 ${evId}。`, '成功', sig.sourceExternalId);
    res.json({ ok: true, evidenceId: evId });
  });

  api.post('/signals/:id/link-project', auth, security.requirePermission('signal:write'), (req, res) => {
    const sig = db.getSignals().find((s) => s.id === req.params.id), prj = db.getProjects().find((p) => p.id === req.body?.projectId);
    if (!sig || !prj) { res.status(404).json({ error: '未找到信号或目标项目' }); return; }
    if (!security.canReadSignal(req.auth!, sig, db.getUsers(), db.getWorkItems(), db.getProjects()) || !security.canReadProject(req.auth!, prj)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'Signal', entityId: sig.id, action: '越权关联信号至跨部门项目被拦截', detail: `${req.auth!.user.name} 尝试将信号 ${sig.id} 归档至跨部门项目 ${prj.id}，服务端返回 403。`, message: '数据权限不足：无权将信号关联至其他部门项目' });
      return;
    }
    const ts = nowTimestamp(), evId = `EV-${300 + db.getEvidence().length + 1}`;
    db.upsertEvidence({ id: evId, type: '原始信号', title: `项目归档信号：${sig.title}`, summary: sig.summary, sourceSystem: sig.sourceSystem, sourceExternalId: sig.sourceExternalId, createdAt: ts, createdBy: req.auth!.user.name, relatedProjectId: prj.id });
    db.upsertSignal({ ...sig, status: '已关联现有任务', linkedProjectId: prj.id, processingHistory: [...sig.processingHistory, { id: `ph-${Date.now()}`, timestamp: ts, actor: req.auth!.user.name, action: '关联已有项目', detail: `归档至项目 ${prj.id} (${prj.name})` }] });
    auditHuman(security, req, '任务编辑', 'Signal', sig.id, '信号关联已有项目', `${req.auth!.user.name} 将信号 ${sig.id}（${sig.title}）归档为项目 ${prj.id}（${prj.name}）的证据 ${evId}。`, '成功', sig.sourceExternalId);
    res.json({ ok: true });
  });

  api.post('/signals/:id/merge', auth, security.requirePermission('signal:write'), (req, res) => {
    const sig = db.getSignals().find((s) => s.id === req.params.id), target = db.getSignals().find((s) => s.id === req.body?.targetSignalId);
    if (!sig || !target || sig.id === target.id) { res.status(400).json({ error: '无效的合并目标信号' }); return; }
    const users = db.getUsers(), workItems = db.getWorkItems(), projects = db.getProjects();
    if (!security.canReadSignal(req.auth!, sig, users, workItems, projects) || !security.canReadSignal(req.auth!, target, users, workItems, projects)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'Signal', entityId: sig.id, action: '越权合并信号被拦截', detail: `${req.auth!.user.name} 尝试合并未授权信号 ${sig.id} -> ${target.id}，服务端返回 403。`, message: '数据权限不足：无权合并其他部门的信号' });
      return;
    }
    const ts = nowTimestamp();
    db.upsertSignal({ ...sig, status: '已忽略', mergedIntoSignalId: target.id, processingHistory: [...sig.processingHistory, { id: `ph-${Date.now()}`, timestamp: ts, actor: req.auth!.user.name, action: '合并重复信息', detail: `合并入主信号 ${target.id}` }] });
    db.upsertSignal({ ...target, processingHistory: [...target.processingHistory, { id: `ph-${Date.now() + 1}`, timestamp: ts, actor: req.auth!.user.name, action: '吸纳重复信号', detail: `吸纳 ${sig.id} (${sig.sourceExternalId})` }] });
    auditHuman(security, req, '任务编辑', 'Signal', sig.id, '合并重复信号', `${req.auth!.user.name} 将重复信号 ${sig.id} 合并入主信号 ${target.id}（${target.title}）。`, '成功', sig.sourceExternalId);
    res.json({ ok: true });
  });

  api.post('/signals/:id/ignore', auth, security.requirePermission('signal:write'), (req, res) => {
    const sig = db.getSignals().find((s) => s.id === req.params.id);
    if (!sig) { res.status(404).json({ error: '未找到信号' }); return; }
    if (!security.canReadSignal(req.auth!, sig, db.getUsers(), db.getWorkItems(), db.getProjects())) {
      security.denyWithAudit(res, req.auth!, { entityType: 'Signal', entityId: sig.id, action: '越权忽略信号被拦截', detail: `${req.auth!.user.name} 尝试忽略未授权信号 ${sig.id}，服务端返回 403。`, message: '数据权限不足：无权忽略其他部门的信号' });
      return;
    }
    const reason = req.body?.reason || '经复核无需转任务';
    db.upsertSignal({ ...sig, status: '已忽略', processingHistory: [...sig.processingHistory, { id: `ph-${Date.now()}`, timestamp: nowTimestamp(), actor: req.auth!.user.name, action: '标记无需处理', detail: reason }] });
    auditHuman(security, req, '任务编辑', 'Signal', sig.id, '忽略信号', `${req.auth!.user.name} 将信号 ${sig.id}（${sig.title}）标记为已忽略：${reason}`, '成功', sig.sourceExternalId);
    res.json({ ok: true });
  });

  api.post('/signals/:id/transfer', auth, security.requirePermission('signal:write'), (req, res) => {
    const sig = db.getSignals().find((s) => s.id === req.params.id);
    if (!sig) { res.status(404).json({ error: '未找到信号' }); return; }
    if (!security.canReadSignal(req.auth!, sig, db.getUsers(), db.getWorkItems(), db.getProjects())) {
      security.denyWithAudit(res, req.auth!, { entityType: 'Signal', entityId: sig.id, action: '越权转交信号被拦截', detail: `${req.auth!.user.name} 尝试转交未授权信号 ${sig.id}，服务端返回 403。`, message: '数据权限不足：无权转交其他部门的信号' });
      return;
    }
    const reviewer = db.getUsers().find((u) => u.id === req.body?.reviewerId);
    if (reviewer && !security.canAccessDepartmentScope(req.auth!, reviewer.departmentId)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'Signal', entityId: sig.id, action: '越权跨部门转交信号被拦截', detail: `${req.auth!.user.name} 尝试将信号 ${sig.id} 转交给跨部门成员 ${reviewer.name}，服务端返回 403。`, message: '数据权限不足：仅允许在授权部门范围内转交复核人' });
      return;
    }
    db.upsertSignal({ ...sig, status: '待人工确认', assignedReviewerId: req.body?.reviewerId, processingHistory: [...sig.processingHistory, { id: `ph-${Date.now()}`, timestamp: nowTimestamp(), actor: req.auth!.user.name, action: '转交人工判断', detail: `转交 ${reviewer?.name || req.body?.reviewerId}：${req.body?.note || ''}` }] });
    auditHuman(security, req, '任务派发', 'Signal', sig.id, '转交信号复核', `${req.auth!.user.name} 将信号 ${sig.id} 转交 ${reviewer?.name || req.body?.reviewerId || '指定复核人'} 复核：${req.body?.note || '请确认处理方式'}`, '成功', sig.sourceExternalId);
    res.json({ ok: true });
  });

  // ---- WorkItems CRUD, Deliverables, Acceptance & Dependencies ----
  api.post('/workitems', auth, security.requirePermission('workitem:write'), wrap((req, res) => {
    const body = (req.body || {}) as Partial<WorkItem> & { allowPendingConfirmation?: boolean };
    const users = db.getUsers(), projects = db.getProjects();
    const rawProjectId = body.projectId ? String(body.projectId).trim() : null;
    const check = validateSevenElements({ objective: body.objective, ownerId: body.ownerId, startDate: body.startDate, dueDate: body.dueDate, priority: body.priority, acceptanceCriteria: body.acceptanceCriteria, projectId: rawProjectId }, { users, projects });
    if (!check.valid && (isFormalWorkItemStatus(body.status) || (body.status !== '待确认' && !body.allowPendingConfirmation))) {
      auditHuman(security, req, '任务创建', 'WorkItem', 'NEW', '严格七要素校验拒绝创建正式任务',
        `${req.auth!.user.name} 提交的任务「${String(body.title || '未命名').trim()}」缺少必要七要素（${[...check.missingFields, ...check.uncertainFields].join('、') || check.validationErrors.join('；')}），已被拒绝进入正式状态。`, '拒绝');
      res.status(400).json({ error: '严格七要素不完整或存在逻辑错误，不允许创建正式可执行任务（禁止静默编造，可补齐要素或先存为「待确认」）', missingFields: check.missingFields, uncertainFields: check.uncertainFields, validationErrors: check.validationErrors });
      return;
    }
    const subtaskErrors = validateWorkItemSubtasks(body.subtasks, { users });
    if (subtaskErrors.length > 0) { res.status(400).json({ error: '子任务项校验未通过', validationErrors: subtaskErrors }); return; }
    const validOwner = users.find((u) => u.id === String(body.ownerId || '').trim() && u.active);
    const validProject = rawProjectId ? projects.find((p) => p.id === rawProjectId) : undefined;
    const confidentialityLevel = parseConfidentialityLevel(body.confidentialityLevel, 'public');
    if (!confidentialityLevel) { res.status(400).json({ error: '无效的事项密级（仅支持 public / confidential / top_secret）' }); return; }
    if (!security.canMeetConfidentiality(req.auth!, confidentialityLevel)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'WorkItem', entityId: 'NEW', action: '越权创建超密级工作事项被拦截',
        detail: `${req.auth!.user.name} 尝试创建密级为「${CONFIDENTIALITY_LABELS[confidentialityLevel]}」的工作事项，超出当前账号密级上限，服务端返回 403。`,
        message: `密级权限不足：无法创建高于当前账号密级上限的「${CONFIDENTIALITY_LABELS[confidentialityLevel]}」工作事项`,
      });
      return;
    }
    const targetDepartmentId = body.departmentId || validOwner?.departmentId || validProject?.departmentId || req.auth!.user.departmentId;
    const createScope = security.canCreateWorkItemInScope(req.auth!, { departmentId: targetDepartmentId, ownerId: validOwner?.id || req.auth!.user.id, projectId: validProject ? validProject.id : null, confidentialityLevel }, projects);
    if (!createScope.allowed) {
      security.denyWithAudit(res, req.auth!, { entityType: 'WorkItem', entityId: 'NEW', action: '越权跨部门创建任务被拦截', detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试在未授权部门/项目创建任务：${createScope.reason}`, message: createScope.reason || '数据权限不足：禁止跨部门创建任务' });
      return;
    }
    const title = String(body.title || '').trim();
    if (!title) { res.status(400).json({ error: '任务标题不能为空' }); return; }
    const wiId = newWorkItemId();
    const newWi: WorkItem = {
      id: wiId, title, description: String(body.description || body.objective || '').trim(),
      sourceSystem: body.sourceSystem || '人工提交', sourceExternalId: body.sourceExternalId || `MAN-${Date.now().toString().slice(-6)}`,
      objective: String(body.objective || '').trim(), ownerId: validOwner ? validOwner.id : '',
      assigneeType: body.assigneeType || 'human', assigneeId: String(body.assigneeId || (validOwner ? validOwner.id : '')).trim(),
      departmentId: targetDepartmentId, startDate: String(body.startDate || '').trim(), dueDate: String(body.dueDate || '').trim(),
      priority: sanitizePriority(body.priority), acceptanceCriteria: String(body.acceptanceCriteria || '').trim(),
      projectId: validProject ? validProject.id : null, status: check.valid ? (body.status || '待开始') : '待确认',
      confidentialityLevel,
      complexity: body.complexity || '中', effortPoints: Number(body.effortPoints) || 5, businessValueCategory: body.businessValueCategory || '研发效能',
      requiredSkills: body.requiredSkills || [], subtasks: body.subtasks || [], comments: [], attachments: [], evidenceIds: [], lastUpdatedAt: nowTimestamp(),
    };
    db.upsertWorkItem(newWi);
    auditHuman(security, req, '任务创建', 'WorkItem', wiId, newWi.status === '待确认' ? '创建待确认工作事项' : '创建工作事项',
      `创建任务「${newWi.title}」（状态：${newWi.status}，密级：${CONFIDENTIALITY_LABELS[confidentialityLevel]}，周期：${newWi.startDate || '未填'} ~ ${newWi.dueDate || '未填'}）。`);
    res.status(201).json(newWi);
  }));

  api.patch('/workitems/:id', auth, security.requirePermission('workitem:write'), wrap((req, res) => {
    const wi = db.getWorkItems().find((w) => w.id === req.params.id);
    if (!wi) { res.status(404).json({ error: '未找到工作事项' }); return; }
    if (!security.canModifyWorkItem(req.auth!, wi.ownerId, wi.assigneeId, wi.departmentId, wi.projectId, wi.confidentialityLevel, { workItemId: wi.id, priority: wi.priority, tags: wi.tags })) {
      auditHuman(security, req, '权限变更', 'WorkItem', wi.id, '越权编辑任务被拦截', `${req.auth!.user.name} 尝试编辑跨部门/超密级/非本人负责任务 ${wi.id}，服务端返回 403。`, '拒绝');
      res.status(403).json({ error: '数据权限不足或密级不达标：无权修改此工作事项' });
      return;
    }
    const patch = (req.body?.patch || req.body) as Partial<WorkItem>;
    const users = db.getUsers(), projects = db.getProjects();
    if (patch.confidentialityLevel !== undefined) {
      const nextLevel = parseConfidentialityLevel(patch.confidentialityLevel, 'public');
      if (!nextLevel) { res.status(400).json({ error: '无效的事项密级（仅支持 public / confidential / top_secret）' }); return; }
      if (!security.canMeetConfidentiality(req.auth!, nextLevel)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'WorkItem', entityId: wi.id, action: '越权提高工作事项密级被拦截',
          detail: `${req.auth!.user.name} 尝试将任务 ${wi.id} 密级修改为「${CONFIDENTIALITY_LABELS[nextLevel]}」，超出当前密级上限，服务端返回 403。`,
          message: `密级权限不足：无法将任务密级设置为「${CONFIDENTIALITY_LABELS[nextLevel]}」`,
        });
        return;
      }
      patch.confidentialityLevel = nextLevel;
    }
    if (patch.departmentId && !security.canManageDepartment(req.auth!, patch.departmentId)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'WorkItem', entityId: wi.id, action: '越权篡改任务所属部门被拦截', detail: `${req.auth!.user.name} 尝试将任务 ${wi.id} 转移至未授权部门 ${patch.departmentId}，服务端返回 403。`, message: '数据权限不足：无权将任务转移至其他部门' });
      return;
    }
    if (patch.projectId) {
      const targetPrj = projects.find((p) => p.id === patch.projectId);
      if (targetPrj && !security.canReadProject(req.auth!, targetPrj)) {
        security.denyWithAudit(res, req.auth!, { entityType: 'WorkItem', entityId: wi.id, action: '越权修改任务关联项目被拦截', detail: `${req.auth!.user.name} 尝试将任务 ${wi.id} 挂载至跨部门项目 ${targetPrj.id}，服务端返回 403。`, message: '数据权限不足：无权关联其他部门的项目' });
        return;
      }
    }
    const merged: WorkItem = { ...wi, ...patch, lastUpdatedAt: nowTimestamp() };
    if (patch.status && patch.status !== wi.status) runtime.assertStatusTransition({ ...merged, status: wi.status }, patch.status);
    if (isFormalWorkItemStatus(merged.status)) {
      const sevenCheck = validateSevenElements({ objective: merged.objective, ownerId: merged.ownerId, startDate: merged.startDate, dueDate: merged.dueDate, priority: merged.priority, acceptanceCriteria: merged.acceptanceCriteria, projectId: merged.projectId }, { users, projects });
      if (!sevenCheck.valid) {
        res.status(400).json({ error: formatSevenElementsError(sevenCheck, `正式任务（状态：${merged.status}）必须保持严格七要素完整，禁止清空或写入待定值`), missingFields: sevenCheck.missingFields, uncertainFields: sevenCheck.uncertainFields, validationErrors: sevenCheck.validationErrors });
        return;
      }
    } else {
      if (merged.startDate && !isValidIsoDate(merged.startDate)) { res.status(400).json({ error: '开始时间格式无效，必须为有效 YYYY-MM-DD 日期' }); return; }
      if (merged.dueDate && !isValidIsoDate(merged.dueDate)) { res.status(400).json({ error: '截止时间格式无效，必须为有效 YYYY-MM-DD 日期' }); return; }
      if (merged.startDate && merged.dueDate && merged.startDate > merged.dueDate) { res.status(400).json({ error: '逻辑错误：开始时间不能晚于截止时间' }); return; }
    }
    if (patch.subtasks !== undefined) {
      const subtaskErrors = validateWorkItemSubtasks(merged.subtasks, { users });
      if (subtaskErrors.length > 0) { res.status(400).json({ error: '子任务项校验未通过', validationErrors: subtaskErrors }); return; }
    }
    if (patch.status === '已完成') merged.completedAt = todayIso();
    db.upsertWorkItem(merged);
    auditHuman(security, req, '任务编辑', 'WorkItem', wi.id, '更新工作事项', req.body?.auditDetail || `更新 ${wi.id} 属性（状态：${merged.status}）。`);
    res.json(merged);
  }));

  api.delete('/workitems/:id', auth, security.requirePermission('workitem:delete'), (req, res) => {
    const wi = db.getWorkItems().find((w) => w.id === req.params.id);
    if (!wi) { res.status(404).json({ error: '未找到工作事项' }); return; }
    if (!security.canManageDepartment(req.auth!, wi.departmentId) || !security.canMeetConfidentiality(req.auth!, wi.confidentialityLevel)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'WorkItem', entityId: wi.id, action: '越权删除跨部门/超密级任务被拦截', detail: `${req.auth!.user.name} 尝试删除跨部门或超密级任务 ${wi.id}，服务端返回 403。`, message: '权限不足：无权删除其他部门或超出密级的工作事项' });
      return;
    }
    db.deleteWorkItem(wi.id);
    auditHuman(security, req, '任务编辑', 'WorkItem', wi.id, '删除工作事项', `删除工作事项 ${wi.id}（${wi.title}）。`);
    res.json({ ok: true });
  });

  api.post('/workitems/:id/recommend-assignees', auth, security.requirePermission('workitem:read'), (req, res) => {
    const wi = db.getWorkItems().find((w) => w.id === req.params.id);
    if (!wi) { res.status(404).json({ error: '未找到工作事项' }); return; }
    if (!security.canReadWorkItem(req.auth!, wi)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'WorkItem', entityId: wi.id, action: '越权查询跨部门任务匹配建议被拦截', detail: `${req.auth!.user.name} 尝试查询跨部门任务 ${wi.id} 的责任人推荐，服务端返回 403。`, message: '数据权限不足：无权读取其他部门工作事项' });
      return;
    }
    const isEnterprise = req.auth!.role.code === 'EXECUTIVE';
    res.json(recommendAssignees({
      title: wi.title, objective: wi.objective, requiredSkills: req.body?.requiredSkills || wi.requiredSkills,
      departmentId: wi.departmentId, projectId: wi.projectId, estimatedEffortPoints: wi.effortPoints,
      users: isEnterprise ? db.getUsers() : db.getUsers().filter((u) => u.departmentId === req.auth!.user.departmentId),
      departments: db.getDepartments(), projects: db.getProjects(),
      workItems: db.getWorkItems().filter((w) => isEnterprise || w.departmentId === req.auth!.user.departmentId),
    }));
  });

  api.post('/workitems/:id/plan', auth, security.requirePermission('agent:execute_standard'), wrap(async (req, res) => {
    const wi = db.getWorkItems().find((w) => w.id === req.params.id);
    if (!wi) { res.status(404).json({ error: '未找到工作事项' }); return; }
    if (!security.canExecuteWorkItem(req.auth!, wi)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'WorkItem', entityId: wi.id, action: '越权生成跨部门/非本人任务执行计划被拦截', detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试为未授权任务 ${wi.id} 生成 Agent 计划，服务端返回 403。`, message: '数据权限不足：无权为其他部门或非本人负责的任务生成 Agent 执行计划' });
      return;
    }
    res.json(await schedulingSkill.generateDynamicPlan(req.params.id, req.auth!.user.id, req.auth!.user.name));
  }));

  api.post('/workitems/:id/deliverables', auth, security.requirePermission('workitem:write'), wrap(async (req, res) => {
    const wi = db.getWorkItemById(req.params.id);
    if (!wi) { res.status(404).json({ error: '未找到工作事项' }); return; }
    if (!security.canModifyWorkItem(req.auth!, wi.ownerId, wi.assigneeId, wi.departmentId, wi.projectId, wi.confidentialityLevel, { workItemId: wi.id, priority: wi.priority, tags: wi.tags })) {
      security.denyWithAudit(res, req.auth!, { entityType: 'WorkItem', entityId: wi.id, action: '越权提交任务交付物被拦截', detail: `${req.auth!.user.name} 尝试向未授权任务 ${wi.id} 提交交付物，服务端返回 403。`, message: '数据权限不足：无权向该工作事项提交交付物' });
      return;
    }
    let fileName: string | undefined, fileSize: number | undefined;
    let extractedText = String(req.body?.content || '').trim();
    if (typeof req.body?.fileBase64 === 'string' && req.body.fileBase64.trim()) {
      const rawFileName = String(req.body?.fileName || 'deliverable.txt').replace(/[/\\]/g, '_').trim();
      if (/\.(jpe?g|png|webp)$/i.test(rawFileName)) {
        const buf = Buffer.from(req.body.fileBase64.replace(/^data:[^;]+;base64,/i, '').trim(), 'base64');
        if (!buf.length || buf.length > 8 * 1024 * 1024) { res.status(400).json({ error: '现场图片体积无效或超过 8 MB 限制' }); return; }
        const okHeader = (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) ||
          (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ||
          (buf.length >= 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP');
        if (!okHeader) { res.status(400).json({ error: '图片文件头校验失败：仅支持标准 JPG / PNG / WEBP 现场照片' }); return; }
        fileName = rawFileName; fileSize = buf.length;
        if (!extractedText) extractedText = `现场拍照/图片证据：${rawFileName}（${Math.max(1, Math.round(buf.length / 1024))} KB）`;
      } else {
        const parsed = await parseDoc({ fileName: rawFileName, fileBase64: req.body.fileBase64 });
        fileName = parsed.fileName; fileSize = parsed.fileSize; extractedText = parsed.text;
      }
    }
    const title = String(req.body?.title || (fileName ? `交付物附件：${fileName}` : '')).trim();
    const summary = String(req.body?.summary || (extractedText ? extractedText.slice(0, 240) : '')).trim();
    if (!title || (!extractedText && !summary)) { res.status(400).json({ error: '请上传交付物文档（.docx/.pdf/.txt/.md/.jpg/.png）或填写交付物标题与正文内容' }); return; }

    // Re-read the latest work item after async document parsing so we verify existence/auth
    // and never overwrite concurrent status/acceptance/field updates with a stale snapshot.
    const latestWi = db.getWorkItemById(req.params.id);
    if (!latestWi) { res.status(404).json({ error: '未找到工作事项（可能已在解析期间被删除）' }); return; }
    if (!security.canModifyWorkItem(req.auth!, latestWi.ownerId, latestWi.assigneeId, latestWi.departmentId, latestWi.projectId, latestWi.confidentialityLevel, { workItemId: latestWi.id, priority: latestWi.priority, tags: latestWi.tags })) {
      security.denyWithAudit(res, req.auth!, { entityType: 'WorkItem', entityId: latestWi.id, action: '越权提交任务交付物被拦截', detail: `${req.auth!.user.name} 尝试向未授权任务 ${latestWi.id} 提交交付物，服务端返回 403。`, message: '数据权限不足：无权向该工作事项提交交付物' });
      return;
    }

    const ts = nowTimestamp();
    const uniq = crypto.randomBytes(2).toString('hex');
    const evId = `EV-DEL-${Date.now().toString().slice(-6)}-${uniq}`;
    const evidence: Evidence = {
      id: evId, type: '交付物附件', title, summary, sourceSystem: '人工提交',
      sourceExternalId: fileName ? `FILE:${fileName}` : `DEL-${latestWi.id}`, createdAt: ts, createdBy: req.auth!.user.name,
      relatedWorkItemId: latestWi.id, relatedProjectId: latestWi.projectId ?? undefined, fileName, fileSize, extractedText: extractedText || summary,
    };
    const fmtSize = (b?: number) => !b || b <= 0 ? '1 KB' : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;
    const attachment = fileName
      ? { id: `att-${Date.now().toString(36)}-${uniq}`, name: fileName, size: fmtSize(fileSize), type: fileName.split('.').pop()?.toUpperCase() || 'DOC', uploadedAt: ts, uploadedBy: req.auth!.user.name }
      : undefined;
    const updatedWi = db.appendWorkItemEvidenceAndAttachment({
      workItemId: latestWi.id,
      evidence,
      attachment,
      lastUpdatedAt: ts,
    });
    if (!updatedWi) { res.status(404).json({ error: '未找到工作事项（可能已在解析期间被删除）' }); return; }
    auditHuman(security, req, '任务编辑', 'WorkItem', latestWi.id, '提交任务交付物',
      `${req.auth!.user.name} 为任务 ${latestWi.id} 提交交付物「${title}」${fileName ? `（文件：${fileName}，${fileSize ?? 0} 字节）` : ''}，留证 ${evId}。`);
    res.status(201).json({ evidence, workItem: updatedWi });
  }));

  api.post('/workitems/:id/ai-acceptance-review', auth, wrap(async (req, res) => {
    const wi = db.getWorkItemById(req.params.id);
    if (!wi) { res.status(404).json({ error: '未找到工作事项' }); return; }
    if (!security.canAcceptWorkItem(req.auth!, wi) && !security.canModifyWorkItem(req.auth!, wi.ownerId, wi.assigneeId, wi.departmentId, wi.projectId, wi.confidentialityLevel, { workItemId: wi.id, priority: wi.priority, tags: wi.tags })) {
      security.denyWithAudit(res, req.auth!, { entityType: 'WorkItem', entityId: wi.id, action: '越权发起交付物 AI 验收辅审被拦截', detail: `${req.auth!.user.name} 尝试对未授权任务 ${wi.id} 发起 AI 验收辅审，服务端返回 403。`, message: '数据权限不足：无权对该工作事项发起 AI 验收辅审' });
      return;
    }
    let deliverableContent = typeof req.body?.deliverableContent === 'string' ? req.body.deliverableContent.trim() : '';
    let deliverableFileName = typeof req.body?.fileName === 'string' ? sanitizeDocumentFileName(req.body.fileName) : undefined;
    if (typeof req.body?.fileBase64 === 'string' && req.body.fileBase64.trim()) {
      const parsed = await parseDoc({ fileName: deliverableFileName || 'deliverable.txt', fileBase64: req.body.fileBase64 });
      deliverableFileName = parsed.fileName; deliverableContent = parsed.text;
    }
    const latestWi = db.getWorkItemById(req.params.id);
    if (!latestWi) { res.status(404).json({ error: '未找到工作事项' }); return; }
    res.status(201).json(await acceptanceReviewer.reviewWorkItemDeliverables({
      workItem: latestWi, actorId: req.auth!.user.id, actorName: req.auth!.user.name,
      deliverableTitle: typeof req.body?.deliverableTitle === 'string' ? req.body.deliverableTitle.trim() : undefined,
      deliverableContent, deliverableFileName,
    }));
  }));

  api.post('/workitems/:id/accept', auth, security.requirePermission('workitem:accept'), wrap((req, res) => {
    const wi = db.getWorkItems().find((w) => w.id === req.params.id);
    if (!wi) { res.status(404).json({ error: '未找到工作事项' }); return; }
    if (!security.canAcceptWorkItem(req.auth!, wi)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'WorkItem', entityId: wi.id, action: '越权验收跨部门任务被拦截', detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试验收跨部门任务 ${wi.id}（所属 ${wi.departmentId}），服务端返回 403。`, message: '数据权限不足：仅允许所属部门负责人、项目管理员或企业高管验收该工作事项' });
      return;
    }
    const approved = Boolean(req.body?.approved), note = String(req.body?.note || '').trim();
    const ts = nowTimestamp(), evId = `EV-${300 + db.getEvidence().length + 1}`, newStatus: WorkItemStatus = approved ? '已完成' : '进行中';
    if (wi.status !== '待验收') { res.status(400).json({ error: `非法验收操作：仅「待验收」状态的工作事项可执行人工验收，当前状态为「${wi.status}」` }); return; }
    const acceptCheck = validateSevenElements({ objective: wi.objective, ownerId: wi.ownerId, startDate: wi.startDate, dueDate: wi.dueDate, priority: wi.priority, acceptanceCriteria: wi.acceptanceCriteria, projectId: wi.projectId }, { users: db.getUsers(), projects: db.getProjects() });
    if (!acceptCheck.valid) {
      res.status(400).json({ error: formatSevenElementsError(acceptCheck, `任务七要素不完整，拒绝验收并流转至「${newStatus}」`), missingFields: acceptCheck.missingFields, uncertainFields: acceptCheck.uncertainFields, validationErrors: acceptCheck.validationErrors });
      return;
    }
    runtime.assertStatusTransition(wi, newStatus);
    db.upsertEvidence({ id: evId, type: '验收记录', title: approved ? `人工验收通过：${wi.id}` : `验收退回修改：${wi.id}`, summary: note || (approved ? '已对照交付标准完成人工终审验收，准予闭环。' : '交付物未达标准，已退回修订。'), sourceSystem: '人工提交', sourceExternalId: `ACCEPT-${wi.id}`, createdAt: ts, createdBy: req.auth!.user.name, relatedWorkItemId: wi.id });
    const updated: WorkItem = { ...wi, status: newStatus, completedAt: approved ? todayIso() : undefined, acceptanceNote: note, acceptedBy: approved ? req.auth!.user.name : undefined, acceptedAt: approved ? ts : undefined, evidenceIds: [...wi.evidenceIds, evId], lastUpdatedAt: ts };
    db.upsertWorkItem(updated);
    for (const ex of db.getExecutions().filter((e) => e.workItemId === wi.id && e.status === '待验收')) db.upsertExecution({ ...ex, status: approved ? '已完成' : '已暂停' });
    for (const ap of db.getApprovals().filter((a) => a.targetType === 'work_acceptance' && a.targetId === wi.id)) db.upsertApproval({ ...ap, status: approved ? '已批准' : '已驳回', decidedAt: ts, comment: note });
    auditHuman(security, req, '审批验收', 'WorkItem', wi.id, approved ? '任务验收通过' : '任务验收退回', note || (approved ? '验收终审通过，状态流转至已完成。' : '验收驳回，退回继续执行。'));
    res.json(updated);
  }));

  api.post('/dependencies', auth, security.requirePermission('workitem:write'), (req, res) => {
    const { fromWorkItemId, toWorkItemId, type, note } = req.body || {};
    if (!fromWorkItemId || !toWorkItemId || fromWorkItemId === toWorkItemId) { res.status(400).json({ error: '依赖任务参数无效' }); return; }
    const allWis = db.getWorkItems(), fromWi = allWis.find((w) => w.id === fromWorkItemId), toWi = allWis.find((w) => w.id === toWorkItemId);
    if (!fromWi || !toWi) { res.status(404).json({ error: '未找到关联的工作事项' }); return; }
    if (!security.canModifyWorkItem(req.auth!, fromWi.ownerId, fromWi.assigneeId, fromWi.departmentId, fromWi.projectId, fromWi.confidentialityLevel, { workItemId: fromWi.id, priority: fromWi.priority, tags: fromWi.tags }) && !security.canModifyWorkItem(req.auth!, toWi.ownerId, toWi.assigneeId, toWi.departmentId, toWi.projectId, toWi.confidentialityLevel, { workItemId: toWi.id, priority: toWi.priority, tags: toWi.tags })) {
      security.denyWithAudit(res, req.auth!, { entityType: 'WorkItem', entityId: `${fromWorkItemId}->${toWorkItemId}`, action: '越权创建任务依赖被拦截', detail: `${req.auth!.user.name} 尝试为无权限任务 ${fromWorkItemId} -> ${toWorkItemId} 建立依赖，服务端返回 403。`, message: '数据权限不足：无权修改他部门或他人负责任务的依赖关系' });
      return;
    }
    if (!security.canReadWorkItem(req.auth!, fromWi) || !security.canReadWorkItem(req.auth!, toWi)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'WorkItem', entityId: `${fromWorkItemId}->${toWorkItemId}`, action: '越权跨部门关联依赖被拦截', detail: `${req.auth!.user.name} 尝试关联不可访问部门的任务依赖，服务端返回 403。`, message: '数据权限不足：无权关联其他部门的任务' });
      return;
    }
    const dep = { id: `dep-${Date.now()}`, fromWorkItemId, toWorkItemId, type: type || 'blocks', note };
    db.upsertDependency(dep);
    auditHuman(security, req, '任务编辑', 'WorkItem', `${fromWorkItemId}->${toWorkItemId}`, '创建任务依赖关系', `${req.auth!.user.name} 建立依赖 ${dep.id}：${fromWorkItemId} (${dep.type}) -> ${toWorkItemId}${note ? `（${note}）` : ''}。`);
    res.status(201).json(dep);
  });

  api.delete('/dependencies/:id', auth, security.requirePermission('workitem:write'), (req, res) => {
    const dep = db.getDependencies().find((d) => d.id === req.params.id);
    if (!dep) { res.status(404).json({ error: '未找到依赖关系' }); return; }
    const allWis = db.getWorkItems(), fromWi = allWis.find((w) => w.id === dep.fromWorkItemId), toWi = allWis.find((w) => w.id === dep.toWorkItemId);
    const allowed = (fromWi && security.canModifyWorkItem(req.auth!, fromWi.ownerId, fromWi.assigneeId, fromWi.departmentId, fromWi.projectId, fromWi.confidentialityLevel, { workItemId: fromWi.id, priority: fromWi.priority, tags: fromWi.tags })) ||
      (toWi && security.canModifyWorkItem(req.auth!, toWi.ownerId, toWi.assigneeId, toWi.departmentId, toWi.projectId, toWi.confidentialityLevel, { workItemId: toWi.id, priority: toWi.priority, tags: toWi.tags }));
    if (!allowed) {
      security.denyWithAudit(res, req.auth!, { entityType: 'WorkItem', entityId: dep.id, action: '越权删除任务依赖被拦截', detail: `${req.auth!.user.name} 尝试删除无权限依赖 ${dep.id}，服务端返回 403。`, message: '数据权限不足：无权删除该任务依赖关系' });
      return;
    }
    db.deleteDependency(req.params.id);
    auditHuman(security, req, '任务编辑', 'WorkItem', `${dep.fromWorkItemId}->${dep.toWorkItemId}`, '删除任务依赖关系', `${req.auth!.user.name} 删除依赖 ${dep.id}（${dep.fromWorkItemId} -> ${dep.toWorkItemId}）。`);
    res.json({ ok: true });
  });

  // ---- Agent Execution Control ----
  const guardExecControl = (req: express.Request, res: express.Response, action: string, detailFn: (exId: string) => string, message: string, useExecutePerm = false) => {
    const ex = db.getExecutions().find((e) => e.id === req.params.id);
    if (!ex) { res.status(404).json({ error: '未找到执行实例' }); return null; }
    const wi = db.getWorkItems().find((w) => w.id === ex.workItemId);
    const ok = wi && (useExecutePerm ? security.canExecuteWorkItem(req.auth!, wi) : security.canControlExecution(req.auth!, wi));
    if (!ok) {
      security.denyWithAudit(res, req.auth!, { entityType: 'Execution', entityId: ex.id, action, detail: detailFn(ex.id), message });
      return null;
    }
    return { ex, wi };
  };

  api.get('/agents/:id/obo-boundary', auth, wrap((req, res) => {
    const agent = db.getAgents().find((a) => a.id === req.params.id);
    if (!agent) { res.status(404).json({ error: `未找到智能体 ${req.params.id}` }); return; }
    res.json({ boundary: security.resolveAgentOboBoundary(req.auth!, agent) });
  }));

  api.patch('/agents/:id/security-policy', auth, security.requireAnyPermission('role:manage', 'org:manage'), wrap((req, res) => {
    const existing = db.getAgents().find((a) => a.id === req.params.id);
    if (!existing) { res.status(404).json({ error: `未找到智能体 ${req.params.id}` }); return; }
    const rawLevel = req.body?.maxConfidentialityLevel;
    const validLevels = new Set(['public', 'confidential', 'top_secret']);
    if (rawLevel !== undefined && !validLevels.has(String(rawLevel))) {
      res.status(400).json({ error: '密级上限仅支持 public / confidential / top_secret' });
      return;
    }
    const updated = db.updateAgentSecurityPolicy(existing.id, {
      maxConfidentialityLevel: rawLevel ? (String(rawLevel) as 'public' | 'confidential' | 'top_secret') : undefined,
      enforceCallerObo: req.body?.enforceCallerObo !== undefined ? Boolean(req.body.enforceCallerObo) : undefined,
    });
    auditHuman(
      security,
      req,
      '权限变更',
      'Auth',
      existing.id,
      '更新 AI 智能体 OBO 密级与继承护栏',
      `${req.auth!.user.name} 将智能体「${existing.name}」安全护栏调整为：密级上限=${updated?.maxConfidentialityLevel}，强制 OBO 继承=${updated?.enforceCallerObo}`
    );
    res.json({ agent: updated });
  }));

  api.post('/executions/start', auth, security.requirePermission('agent:execute_standard'), wrap((req, res) => {
    const { workItemId, agentId, plan } = req.body || {};
    const wi = db.getWorkItems().find((w) => w.id === workItemId);
    if (!wi) { res.status(404).json({ error: `未找到工作事项 ${workItemId}` }); return; }
    const agent = db.getAgents().find((a) => a.id === agentId);
    if ((agent?.requiresApprovalForHighRisk || plan?.highRiskWarning) && !security.hasPermission(req.auth!, 'agent:execute_high_risk')) {
      security.denyWithAudit(res, req.auth!, { entityType: 'Execution', entityId: String(workItemId), action: '高风险 Agent 启动越权拦截', detail: `${req.auth!.user.name}（${req.auth!.role.name}）无高风险 Agent 授权权限，服务端返回 403。`, message: '权限不足：启动高风险 Agent 执行计划需要部门负责人、集成管理员或高管审批授权' });
      return;
    }
    if (!security.canExecuteWorkItem(req.auth!, wi)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'Execution', entityId: wi.id, action: '越权启动跨部门/非本人任务执行被拦截', detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试启动未授权任务 ${wi.id} 的 Agent 执行，服务端返回 403。`, message: '数据权限不足：无权启动其他部门或非本人负责任务的 Agent 执行' });
      return;
    }
    const oboCheck = security.canAgentAccessConfidentiality(req.auth!, agent, wi.confidentialityLevel);
    if (!oboCheck.allowed) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Execution',
        entityId: wi.id,
        action: 'AI 智能体 OBO 密级封顶拦截',
        detail: `${req.auth!.user.name} 尝试调用智能体「${oboCheck.boundary.agentName}」执行工作事项 ${wi.id}（密级=${wi.confidentialityLevel || 'public'}），触发 OBO 封顶拒绝：${oboCheck.reason}`,
        message: oboCheck.reason || 'AI 智能体 OBO 密级封顶拦截：超出智能体或调用人有效密级上限',
      });
      return;
    }
    res.status(201).json(runtime.startExecution({ workItemId, agentId, plan, actorId: req.auth!.user.id, actorName: req.auth!.user.name }));
  }));

  api.post('/executions/:id/advance', auth, security.requirePermission('agent:execute_standard'), wrap(async (req, res) => {
    if (!guardExecControl(req, res, '越权推进执行步骤被拦截', (id) => `${req.auth!.user.name}（${req.auth!.role.name}）尝试推进未授权执行实例 ${id}，服务端返回 403。`, '数据权限不足：无权推进该执行实例', true)) return;
    res.json(await runtime.advanceExecutionStep(req.params.id, req.auth!.user.id, req.auth!.user.name, req.auth!));
  }));

  api.post('/executions/:id/steps/:stepId/approve', auth, security.requirePermission('agent:execute_high_risk'), wrap((req, res) => {
    if (!guardExecControl(req, res, '越权审批高风险执行步骤被拦截', (id) => `${req.auth!.user.name}（${req.auth!.role.name}）尝试审批跨部门执行实例 ${id} 的高风险步骤 ${req.params.stepId}，服务端返回 403。`, '权限不足：无权审批其他部门的高风险执行步骤')) return;
    res.json(runtime.approveHighRiskStep({ executionId: req.params.id, stepId: req.params.stepId, approved: req.body?.approved !== false, comment: typeof req.body?.comment === 'string' ? req.body.comment : undefined, actorId: req.auth!.user.id, actorName: req.auth!.user.name }));
  }));

  api.post('/executions/:id/fail', auth, security.requirePermission('execution:control'), wrap((req, res) => {
    if (!guardExecControl(req, res, '越权注入执行异常被拦截', (id) => `${req.auth!.user.name}（${req.auth!.role.name}）尝试操作跨部门执行实例 ${id}，服务端返回 403。`, '权限不足：无权控制其他部门的执行实例')) return;
    res.json(runtime.failExecutionStep(req.params.id, String(req.body?.reason || '外部业务接口超时 504'), req.auth!.user.id, req.auth!.user.name));
  }));

  api.post('/executions/:id/replan', auth, security.requirePermission('execution:control'), wrap(async (req, res) => {
    if (!guardExecControl(req, res, '越权重规划执行实例被拦截', (id) => `${req.auth!.user.name}（${req.auth!.role.name}）尝试重规划跨部门执行实例 ${id}，服务端返回 403。`, '权限不足：无权重规划其他部门的执行实例')) return;
    res.json(await runtime.replanExecution(req.params.id, req.auth!.user.id, req.auth!.user.name));
  }));

  api.post('/executions/:id/pause', auth, security.requirePermission('execution:control'), wrap((req, res) => {
    if (!guardExecControl(req, res, '越权暂停执行被拦截', (id) => `${req.auth!.user.name}（${req.auth!.role.name}）尝试暂停跨部门执行实例 ${id}，服务端返回 403。`, '权限不足：仅授权部门负责人或企业高管可暂停该执行实例')) return;
    res.json(runtime.pauseExecution({ executionId: req.params.id, note: typeof req.body?.note === 'string' ? req.body.note : undefined, actorId: req.auth!.user.id, actorName: req.auth!.user.name }));
  }));

  api.post('/executions/:id/resume', auth, security.requirePermission('execution:control'), wrap((req, res) => {
    if (!guardExecControl(req, res, '越权恢复执行被拦截', (id) => `${req.auth!.user.name}（${req.auth!.role.name}）尝试恢复跨部门执行实例 ${id}，服务端返回 403。`, '权限不足：仅授权部门负责人或企业高管可恢复该执行实例')) return;
    res.json(runtime.resumeExecution({ executionId: req.params.id, note: typeof req.body?.note === 'string' ? req.body.note : undefined, actorId: req.auth!.user.id, actorName: req.auth!.user.name }));
  }));

  api.post('/executions/:id/retry', auth, security.requirePermission('execution:control'), wrap((req, res) => {
    const hit = guardExecControl(req, res, '越权重试执行被拦截', (id) => `${req.auth!.user.name}（${req.auth!.role.name}）尝试重试跨部门执行实例 ${id}，服务端返回 403。`, '权限不足：仅授权部门负责人或企业高管可重试该执行实例');
    if (!hit) return;
    const retryCheck = validateSevenElements({ objective: hit.wi.objective, ownerId: hit.wi.ownerId, startDate: hit.wi.startDate, dueDate: hit.wi.dueDate, priority: hit.wi.priority, acceptanceCriteria: hit.wi.acceptanceCriteria, projectId: hit.wi.projectId }, { users: db.getUsers(), projects: db.getProjects() });
    if (!retryCheck.valid) {
      res.status(400).json({ error: formatSevenElementsError(retryCheck, '任务七要素不完整，禁止重试并进入进行中状态'), missingFields: retryCheck.missingFields, uncertainFields: retryCheck.uncertainFields, validationErrors: retryCheck.validationErrors });
      return;
    }
    res.json(runtime.retryExecution({ executionId: req.params.id, actorId: req.auth!.user.id, actorName: req.auth!.user.name }));
  }));

  api.post('/executions/:id/takeover', auth, security.requirePermission('execution:control'), wrap((req, res) => {
    const hit = guardExecControl(req, res, '越权人工接管执行被拦截', (id) => `${req.auth!.user.name}（${req.auth!.role.name}）尝试人工接管跨部门执行实例 ${id}，服务端返回 403。`, '权限不足：仅授权部门负责人或企业高管可人工接管该执行实例');
    if (!hit) return;
    const newHumanUserId = String(req.body?.newHumanUserId || req.auth!.user.id);
    const targetHuman = db.getUsers().find((u) => u.id === newHumanUserId && u.active);
    if (!targetHuman) { res.status(400).json({ error: '指定的接管人不存在或已停用' }); return; }
    if (!security.canAccessDepartmentScope(req.auth!, targetHuman.departmentId)) {
      security.denyWithAudit(res, req.auth!, { entityType: 'Execution', entityId: hit.ex.id, action: '越权跨部门指派接管人被拦截', detail: `${req.auth!.user.name} 尝试将执行实例 ${hit.ex.id} 移交跨部门成员 ${targetHuman.name}，服务端返回 403。`, message: '数据权限不足：仅允许指派授权部门内成员接管任务' });
      return;
    }
    res.json(runtime.takeoverExecution({ executionId: req.params.id, newHumanUserId, note: typeof req.body?.note === 'string' ? req.body.note : undefined, actorId: req.auth!.user.id, actorName: req.auth!.user.name }));
  }));

  // ---- Mount Domain Routers (strictly gated by HAFLOW_ENABLED_PACKS) ----
  if (hasPack('pack-tasks') || hasPack('pack-approval') || hasPack('pack-agents')) {
    api.use(createIntegrationAndAnalyticsRouter({ db, llm, security, fieldCollection, schedulingSkill, discoveryEngine, runtime, riskMonitor, connectorManager, workflowEngine, txManager, analytics, weaverOaService, embedPolicy }));
  }
  if (hasPack('pack-tasks')) {
    api.use(createMailboxRouter({ security, mailboxService }));
  }
  if (hasPack('pack-knowledge')) {
    api.use(createKnowledgeHubRouter({ db, security, knowledge }));
    api.use(createDocStudioRouter({ db, security, docStudio }));
  }
  if (hasPack('pack-agents')) {
    api.use(createGoalAgentRouter({ security, skills: enterpriseSkills, goalAgent }));
  }
  api.use(createPlatformAdminRouter({ security, platformAdmin, skills: enterpriseSkills, connectorActions, skillEvolution, deliveryAcceptance }));
  api.use(createConfigAssetRouter({ security, configAssets }));
  api.use(createE9WorkbenchRouter({ security, e9Workbench }));
  if (hasPack('pack-approval')) {
    const E9_DEMO_WORKFLOW_IDS = new Set(['wf_employee_expense_e9', 'wf_expense_pay_e9']);
    const E9_DEMO_CONFIG_VERSION = 'e9-forms-demo-v2';
    const E9_DEMO_NODE_ID = 'n_demo_approve';

    api.post('/demo/e9-forms/resolve-manifest', security.requireAuth, (req, res) => {
      if (isProductionEnv()) {
        res.status(403).json({
          allowed: false,
          code: 'DEMO_DISABLED_IN_PRODUCTION',
          reason: '生产环境已禁用 /e9-forms 本地演示协议接口。',
        });
        return;
      }
      const b = (req.body || {}) as Record<string, unknown>;
      const workflowId = String(b.workflowId || '').trim();
      const nodeId = String(b.nodeId || E9_DEMO_NODE_ID).trim() || E9_DEMO_NODE_ID;
      if (!E9_DEMO_WORKFLOW_IDS.has(workflowId)) {
        res.status(400).json({
          allowed: false,
          code: 'DEMO_WORKFLOW_NOT_ALLOWED',
          reason: '该接口仅支持本地演示表单（wf_employee_expense_e9 / wf_expense_pay_e9）。',
          allowedFieldReadPlan: [],
        });
        return;
      }
      const isExpense = workflowId === 'wf_employee_expense_e9';
      res.json({
        allowed: true,
        demoShowcase: true,
        protocolVersion: '2.0',
        protocolRevision: E9_PROTOCOL_REVISION,
        loaderVersion: E9_LOADER_VERSION,
        requiredBackfillCapabilities: Array.from(E9_REQUIRED_BACKFILL_CAPABILITIES),
        configVersion: E9_DEMO_CONFIG_VERSION,
        workflowId,
        nodeId,
        remarkFieldId: 'remark',
        commentWritable: isExpense,
        allowedFieldReadPlan: [
          { semanticKey: 'title', physicalFieldId: 'requestname', source: 'wfform_main' },
          { semanticKey: 'amount', physicalFieldId: 'amount_yuan', source: 'wfform_main' },
        ],
      });
    });

    api.post('/demo/e9-forms/check-backfill', security.requireAuth, (req, res) => {
      if (isProductionEnv()) {
        res.status(403).json({
          allowed: false,
          code: 'DEMO_DISABLED_IN_PRODUCTION',
          reason: '生产环境已禁用 /e9-forms 本地演示回填校验接口。',
          commentWritable: false,
        });
        return;
      }
      const b = (req.body || {}) as Record<string, unknown>;
      const requestId = String(b.requestId || '').trim();
      const workflowId = String(b.workflowId || '').trim();
      const nodeId = String(b.nodeId || '').trim();
      const configVersion = String(b.configVersion || '').trim();
      const ledgerId = String(b.ledgerId || '').trim();
      if (workflowId !== 'wf_employee_expense_e9') {
        res.json({
          allowed: false,
          code: 'DEMO_READ_ONLY_WORKFLOW',
          reason: '当前演示表单为只读核验模式，不支持意见回填。',
          workflowId,
          commentWritable: false,
        });
        return;
      }
      if (nodeId !== E9_DEMO_NODE_ID || configVersion !== E9_DEMO_CONFIG_VERSION) {
        res.json({
          allowed: false,
          code: 'DEMO_CONTEXT_MISMATCH',
          reason: '演示表单节点或配置版本已变化，请刷新页面后重试。',
          workflowId,
          commentWritable: false,
          shouldReReview: true,
        });
        return;
      }
      if (ledgerId) {
        const row = db.getEmbedPreReviewLedgerById(ledgerId, 'demo');
        if (!row || row.userId !== req.auth!.user.id || (requestId && row.externalId && row.externalId !== requestId)) {
          res.status(403).json({
            allowed: false,
            code: 'LEDGER_SCOPE_MISMATCH',
            reason: '演示预审记录归属或单号校验未通过，已阻止回填。',
            workflowId,
            commentWritable: false,
          });
          return;
        }
      }
      res.json({
        allowed: true,
        demoShowcase: true,
        workflowId,
        currentNodeId: E9_DEMO_NODE_ID,
        commentWritable: true,
        reason: '本地演示表单校验通过（未连接真实泛微 E9 流程引擎）。',
      });
    });

    api.post('/demo/e9-forms/pre-review', security.requireAuth, async (req, res) => {
      if (isProductionEnv()) {
        res.status(403).json({
          error: '生产环境已禁用 /e9-forms 本地演示预审接口。',
          code: 'DEMO_DISABLED_IN_PRODUCTION',
        });
        return;
      }
      try {
        const b = (req.body || {}) as Record<string, unknown>;
        const processId = String(b.processId || '').trim();
        if (processId && !E9_DEMO_WORKFLOW_IDS.has(processId)) {
          res.status(400).json({
            error: '该接口仅支持本地演示表单（wf_employee_expense_e9 / wf_expense_pay_e9）。',
            code: 'DEMO_WORKFLOW_NOT_ALLOWED',
          });
          return;
        }
        const title = String(b.title || '').trim();
        if (!title) {
          res.status(400).json({ error: '缺少审批单标题（title）' });
          return;
        }
        const amountYuan =
          b.amountYuan !== null && b.amountYuan !== undefined && Number.isFinite(Number(b.amountYuan))
            ? Number(b.amountYuan)
            : null;
        const amountWan =
          b.amountWan !== null && b.amountWan !== undefined && Number.isFinite(Number(b.amountWan))
            ? Number(b.amountWan)
            : null;
        const pageBaselineHash = typeof b.pageBaselineHash === 'string' ? b.pageBaselineHash.trim() : '';
        const evidenceItems = Array.isArray(b.evidenceItems)
          ? (b.evidenceItems as Parameters<typeof approvalAgent.evaluateExternalItem>[1]['evidenceItems'])
          : undefined;
        const result = await approvalAgent.evaluateExternalItem(
          req.auth!,
          {
            externalId: typeof b.externalId === 'string' ? b.externalId.trim() || undefined : undefined,
            title,
            detailText: typeof b.detailText === 'string' ? b.detailText : undefined,
            sourceSystem: '泛微OA（本地演示）',
            processId: processId || undefined,
            processName: typeof b.processName === 'string' ? b.processName : undefined,
            formName: typeof b.formName === 'string' ? b.formName : undefined,
            applicant: typeof b.applicant === 'string' ? b.applicant : undefined,
            ownerName: typeof b.ownerName === 'string' ? b.ownerName : undefined,
            amountWan,
            amountYuan,
            priority: b.priority as Parameters<typeof approvalAgent.evaluateExternalItem>[1]['priority'],
            evidenceCount: Number.isFinite(Number(b.evidenceCount)) ? Number(b.evidenceCount) : 0,
            evidenceStatus: b.evidenceStatus as Parameters<typeof approvalAgent.evaluateExternalItem>[1]['evidenceStatus'],
            evidenceItems,
            contactOwner: typeof b.contactOwner === 'string' ? b.contactOwner : undefined,
            returnUrl: typeof b.returnUrl === 'string' ? b.returnUrl : undefined,
            oaStatus: typeof b.oaStatus === 'string' ? b.oaStatus : undefined,
            paymentReviewMode: Boolean(b.paymentReviewMode),
            isOverdue: Boolean(b.isOverdue),
            formFields:
              b.formFields && typeof b.formFields === 'object' && !Array.isArray(b.formFields)
                ? (b.formFields as Record<string, unknown>)
                : undefined,
            useAi: Boolean(b.useAi),
            persistLedger: true,
            ledgerKind: 'demo',
            snapshotVersion: 'v2',
            snapshotHash: pageBaselineHash || undefined,
          },
          []
        );
        res.json({
          ...result,
          ...(pageBaselineHash ? { pageBaselineHash } : {}),
          demoShowcase: true,
          ledgerWritten: true,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : '演示预审执行失败';
        res.status(400).json({ error: message });
      }
    });

    api.post('/demo/e9-forms/ledger/:id/feedback', security.requireAuth, (req, res) => {
      if (isProductionEnv()) {
        res.status(403).json({
          error: '生产环境已禁用 /e9-forms 本地演示台账接口。',
          code: 'DEMO_DISABLED_IN_PRODUCTION',
        });
        return;
      }
      try {
        const b = (req.body || {}) as Record<string, unknown>;
        const entry = approvalAgent.recordEmbedFeedback(req.auth!, req.params.id, {
          action: String(b.action || ''),
          finalOpinion: typeof b.finalOpinion === 'string' ? b.finalOpinion : null,
          verifiedReadBack: b.verifiedReadBack,
          attemptId: typeof b.attemptId === 'string' ? b.attemptId : undefined,
          opinionHash: typeof b.opinionHash === 'string' ? b.opinionHash : undefined,
          requestId: typeof b.requestId === 'string' ? b.requestId : undefined,
          reviseAfterAdoption: b.reviseAfterAdoption === true,
          revisionSeq: typeof b.revisionSeq === 'number' ? b.revisionSeq : undefined,
          expectedRevision: typeof b.expectedRevision === 'number' ? b.expectedRevision : undefined,
          ledgerKind: 'demo',
        });
        res.json({ entry, demoShowcase: true });
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('NOT_FOUND:')) {
          res.status(404).json({ error: err.message.slice('NOT_FOUND:'.length) });
          return;
        }
        if (err && typeof err === 'object' && 'statusCode' in err) {
          const sc = Number((err as { statusCode?: number }).statusCode);
          const extra = err as {
            code?: string;
            currentAdoptedRevision?: number;
            currentAdoptedSeq?: number;
            currentAttemptId?: string | null;
            currentOpinionHash?: string | null;
          };
          const finalStatus = sc >= 400 && sc < 600 ? sc : 400;
          res.status(finalStatus).json({
            error: err instanceof Error ? err.message : String(err),
            ...(extra.code ? { code: extra.code } : {}),
            ...(extra.currentAdoptedRevision !== undefined ? { currentAdoptedRevision: extra.currentAdoptedRevision } : {}),
            ...(extra.currentAdoptedSeq !== undefined ? { currentAdoptedSeq: extra.currentAdoptedSeq } : {}),
            ...(extra.currentAttemptId !== undefined ? { currentAttemptId: extra.currentAttemptId } : {}),
            ...(extra.currentOpinionHash !== undefined ? { currentOpinionHash: extra.currentOpinionHash } : {}),
          });
          return;
        }
        if (err instanceof Error && /权限不足/.test(err.message)) {
          res.status(403).json({ error: err.message });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : '演示台账反馈失败' });
      }
    });

    api.get('/demo/e9-forms/ledger', security.requireAuth, (req, res) => {
      if (isProductionEnv()) {
        res.status(403).json({
          error: '生产环境已禁用 /e9-forms 本地演示台账接口。',
          code: 'DEMO_DISABLED_IN_PRODUCTION',
        });
        return;
      }
      const limit = req.query.limit ? Number(req.query.limit) : undefined;
      const decision = typeof req.query.decision === 'string' ? req.query.decision.trim() : '';
      const feedbackAction = typeof req.query.feedbackAction === 'string' ? req.query.feedbackAction.trim() : '';
      res.json({
        ...approvalAgent.getEmbedLedgerAndStats(req.auth!, {
          scope: 'self',
          ledgerKind: 'demo',
          decision: (decision || undefined) as NonNullable<Parameters<typeof approvalAgent.getEmbedLedgerAndStats>[1]>['decision'],
          feedbackAction: (feedbackAction || undefined) as NonNullable<Parameters<typeof approvalAgent.getEmbedLedgerAndStats>[1]>['feedbackAction'],
          limit: limit && Number.isFinite(limit) ? limit : undefined,
        }),
        demoShowcase: true,
      });
    });

    api.use(
      createPersonalApprovalRouter({
        security,
        approvalAgent,
        electronicFence,
        knowledge,
        knowledgeEnabled: hasPack('pack-knowledge'),
        db,
        weaverOaService,
        e9Workbench,
      })
    );
  }
  api.use(createRbacGovernanceRouter({ db, security, countPermanentActiveExecUsers }));
  if (hasPack('pack-aibase')) {
    api.use(createAiBaseRouter({ security, aiGateway, mcpBridge, bsCopilot }));
    api.use(createAiBaseM2Router({ security, aiGateway, pythonSandbox, semanticLayer, enterpriseOntology, hybridRag, csDesktopAgent }));
    api.use(createAiBaseM3Router({ security, multiTenantRebac, telemetryAndGate, mcpBridge }));
    api.use(createAiBaseM4Router({ security, vendorDomAdapters }));
  }

  api.use((_req, res) => { res.status(404).json({ error: 'API 接口不存在，请检查路径或刷新页面后重试', code: 'API_NOT_FOUND' }); });
  app.use('/api', api);

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.parse.failed') {
      res.status(400).json({ error: '请求体 JSON 格式错误，请检查语法后重试' }); return;
    }
    const status = err && typeof err === 'object' && 'status' in err && typeof (err as { status?: number }).status === 'number' ? Number((err as { status: number }).status) : 500;
    const message = status >= 500 && isProductionEnv() ? '服务器内部异常，请稍后重试或检查服务端日志' : err instanceof Error ? err.message : '服务器处理请求时发生异常';
    res.status(status).json({ error: message });
  });

  return {
    app, db, llm, security, fieldCollection, schedulingSkill, discoveryEngine, runtime, riskMonitor,
    connectorManager, workflowEngine, txManager, analytics, knowledge, docStudio, weaverOaService, connectorActions,
    platformAdmin, skillEvolution, deliveryAcceptance, configAssets, enterpriseSkills, capabilityBus, electronicFence, goalAgent, approvalAgent, aiGateway, bsCopilot, mcpBridge,
    pythonSandbox, semanticLayer, enterpriseOntology, hybridRag, csDesktopAgent, multiTenantRebac, telemetryAndGate, recoveryReport, embedPolicy, embedTickets,
  };
}
