import crypto from 'node:crypto';
import { evaluateOutboundUrlPolicy } from '../connectors/urlPolicy';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { AuthContext, PermissionAction, SecurityService } from '../security/auditAndRbac';
import { validateSevenElements } from '../skills/sevenElements';
import type { UnifiedCapabilityBus } from '../agents/unifiedCapabilityBus';
import { buildCapabilityContextFromAuth } from '../agents/capabilityContracts';
import type { ConnectorActionService } from '../platform/connectorActionService';
import type { WeaverOaService } from '../connectors/weaverOaService';
import { AiGatewayService } from './aiGatewayService';
import { BsCopilotService, HitlActionProposal } from './bsCopilotService';
import { PythonSandboxService, SandboxTaskType } from './pythonSandboxService';
import { SemanticLayerService } from './semanticLayerService';
import type { EnterpriseOntologyService } from './enterpriseOntologyService';

export type McpToolSourceType = 'haflow_hub' | 'builtin_connector' | 'openapi_import';
export type McpToolAccessMode = 'read' | 'write';

export interface McpToolDefinition {
  id: string;
  name: string;
  title: string;
  description: string;
  sourceType: McpToolSourceType;
  connectorId?: string;
  actionTemplateId?: string;
  httpMethod: string;
  endpointUrl: string;
  accessMode: McpToolAccessMode;
  requiredPermission: string;
  inputSchema: Record<string, unknown>;
  enabled: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface McpInvokeResult {
  toolName: string;
  accessMode: McpToolAccessMode;
  executed: boolean;
  intercepted?: boolean;
  requiresHumanConfirmation?: boolean;
  externalEnvRequired?: boolean;
  strippedIdentityKeys: string[];
  injectedContext: {
    tenantId: string;
    userId: string;
    roleCode: string;
    departmentId: string;
    dataScope: string;
    maxConfidentialityLevel: string;
  };
  proposal?: HitlActionProposal;
  data?: unknown;
  message: string;
}

// Any identity/tenant/ACL keys supplied by an LLM or client are unconditionally stripped
// and overwritten with server-verified AuthContext values.
const FORBIDDEN_CALLER_IDENTITY_KEYS = new Set([
  'userid',
  'user_id',
  'tenantid',
  'tenant_id',
  'actorid',
  'actor_id',
  'role',
  'roleid',
  'role_id',
  'rolecode',
  'role_code',
  'departmentid',
  'department_id',
  'acl',
  'aclgroups',
  'acl_groups',
  'bypassrbac',
  'bypass_rbac',
  'confidentialitylevel',
  'confidentiality_level',
]);

const CONFIDENTIALITY_RANK: Record<string, number> = {
  public: 0,
  confidential: 1,
  top_secret: 2,
};

function sanitizeMcpToolName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
}

function mapToolRow(r: Record<string, unknown>): McpToolDefinition {
  let inputSchema: Record<string, unknown> = { type: 'object', properties: {} };
  try {
    const parsed = JSON.parse(String(r.input_schema_json || '{}'));
    if (parsed && typeof parsed === 'object') inputSchema = parsed as Record<string, unknown>;
  } catch {
    inputSchema = { type: 'object', properties: {} };
  }
  return {
    id: String(r.id),
    name: String(r.name),
    title: String(r.title),
    description: String(r.description),
    sourceType: String(r.source_type) as McpToolSourceType,
    connectorId: r.connector_id ? String(r.connector_id) : undefined,
    actionTemplateId: r.action_template_id ? String(r.action_template_id) : undefined,
    httpMethod: String(r.http_method || 'GET'),
    endpointUrl: String(r.endpoint_url || ''),
    accessMode: String(r.access_mode) === 'write' ? 'write' : 'read',
    requiredPermission: String(r.required_permission || 'workitem:read'),
    inputSchema,
    enabled: Number(r.enabled) !== 0,
    createdBy: String(r.created_by || 'system'),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export class McpBridgeService {
  private semanticLayer?: SemanticLayerService;
  private enterpriseOntology?: EnterpriseOntologyService;
  private pythonSandbox?: PythonSandboxService;
  private connectorActions?: ConnectorActionService;
  private weaverOaService?: WeaverOaService;
  private capabilityBus?: UnifiedCapabilityBus;

  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService,
    private readonly aiGateway: AiGatewayService,
    private readonly bsCopilot: BsCopilotService
  ) {
    this.seedBuiltinTools();
  }

  public attachM2Services(services: {
    semanticLayer: SemanticLayerService;
    pythonSandbox: PythonSandboxService;
  }) {
    this.semanticLayer = services.semanticLayer;
    this.pythonSandbox = services.pythonSandbox;
    this.seedBuiltinTools();
  }

  public attachOntologyService(ontology: EnterpriseOntologyService) {
    this.enterpriseOntology = ontology;
    this.seedBuiltinTools();
  }

  public attachConnectorServices(services: {
    connectorActions?: ConnectorActionService;
    weaverOaService?: WeaverOaService;
  }) {
    this.connectorActions = services.connectorActions;
    this.weaverOaService = services.weaverOaService;
  }

  public attachCapabilityBus(bus: UnifiedCapabilityBus) {
    this.capabilityBus = bus;
  }

  private seedBuiltinTools() {
    const ts = nowTimestamp();
    const builtins: Array<Omit<McpToolDefinition, 'createdBy' | 'createdAt' | 'updatedAt' | 'enabled'>> = [
      {
        id: 'mcp-haflow-workitems-list',
        name: 'haflow.workitems.list',
        title: '查询授权工作事项',
        description: '按当前登录用户的数据权限范围（RBAC/ABAC/ACL）只读查询工作事项，支持状态与关键词过滤。',
        sourceType: 'haflow_hub',
        httpMethod: 'GET',
        endpointUrl: 'internal://haflow/workitems',
        accessMode: 'read',
        requiredPermission: 'workitem:read',
        inputSchema: {
          type: 'object',
          properties: {
            status: { type: 'string', description: '可选状态过滤，如 进行中 / 待验收 / 阻塞' },
            keyword: { type: 'string', description: '可选标题或目标关键词' },
            limit: { type: 'integer', description: '返回条数上限（默认 20，最大 50）' },
          },
        },
      },
      {
        id: 'mcp-haflow-workitems-summary',
        name: 'haflow.workitems.summary',
        title: '授权任务聚合统计',
        description: '返回当前用户权限范围内的任务总数、逾期数、阻塞数与状态分布（避免大模型心算）。',
        sourceType: 'haflow_hub',
        httpMethod: 'GET',
        endpointUrl: 'internal://haflow/workitems/summary',
        accessMode: 'read',
        requiredPermission: 'workitem:read',
        inputSchema: { type: 'object', properties: {} },
      },
      {
        id: 'mcp-haflow-semantic-query',
        name: 'haflow.semantic.query',
        title: '轻语义层锁定口径问数 (M2.2)',
        description: '从只读分析镜像库按 Cube Core + Git 锁定口径指标查询数据（支持部门/状态/优先级切分，绝不直连生产交易表）。',
        sourceType: 'haflow_hub',
        httpMethod: 'GET',
        endpointUrl: 'internal://haflow/m2/semantic/query',
        accessMode: 'read',
        requiredPermission: 'workitem:read',
        inputSchema: {
          type: 'object',
          properties: {
            metricKey: { type: 'string', description: '锁定口径指标键名，如 workitem_completion_rate / overdue_workitem_count' },
            groupBy: { type: 'string', description: '可选分组维度，如 department_name / priority / project_name' },
          },
          required: ['metricKey'],
        },
      },
      {
        id: 'mcp-haflow-ontology-inspect',
        name: 'haflow.ontology.inspect',
        title: '企业本体对象与关系图查询 (Phase 3)',
        description: '查询当前角色可见的企业本体对象及其多跳实例图（支持 1~3 跳实例 BFS 与可执行联邦校验：基数冲突/发票防重/金额勾稽/数据源探针），严格按密级与角色过滤。',
        sourceType: 'haflow_hub',
        httpMethod: 'GET',
        endpointUrl: 'internal://haflow/m2/ontology/traverse',
        accessMode: 'read',
        requiredPermission: 'workitem:read',
        inputSchema: {
          type: 'object',
          properties: {
            objectKey: { type: 'string', description: '可选起始对象标识，如 contract / payment / supplier；不传则返回全图快照' },
            entityId: { type: 'string', description: '可选具体业务实例编号（如 HT-2026-018）' },
            maxDepth: { type: 'number', description: '遍历跳数（1~3，默认 2）' },
            mode: { type: 'string', description: '可选：traverse（默认）| federated_validate（执行基数/防重/金额勾稽/数据源联邦校验）' },
            invokeExternalBindings: { type: 'boolean', description: '可选：联邦校验模式下是否探测外部只读连接器/E9（默认 false）' },
          },
        },
      },
      {
        id: 'mcp-haflow-sandbox-analyze',
        name: 'haflow.sandbox.analyze',
        title: '隔离 Python 沙箱可信计算 (M2.1)',
        description: '在无网受限 Python 3 沙箱中执行归因拆解、异常检测或趋势预测，杜绝大模型心算，返回可复现 SHA-256 哈希。',
        sourceType: 'haflow_hub',
        httpMethod: 'GET',
        endpointUrl: 'internal://haflow/m2/sandbox/run',
        accessMode: 'read',
        requiredPermission: 'workitem:read',
        inputSchema: {
          type: 'object',
          properties: {
            taskType: { type: 'string', description: 'attribution | anomaly_detection | trend_forecast | chart_aggregation' },
            payload: { type: 'object', description: '输入数据对象' },
          },
          required: ['taskType', 'payload'],
        },
      },
      {
        id: 'mcp-haflow-knowledge-search',
        name: 'haflow.knowledge.search',
        title: '现行制度与知识库检索',
        description: '仅检索「现行有效」且符合当前用户部门与密级授权的知识文档，严格排除「已废止」文档。',
        sourceType: 'haflow_hub',
        httpMethod: 'GET',
        endpointUrl: 'internal://haflow/knowledge/search',
        accessMode: 'read',
        requiredPermission: 'workitem:read',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '检索关键词（如 采购红线 / 审批额度 / 合同条款）' },
            limit: { type: 'integer', description: '返回条数上限（默认 10）' },
          },
          required: ['query'],
        },
      },
      {
        id: 'mcp-haflow-risks-active',
        name: 'haflow.risks.active',
        title: '活跃风险告警查询',
        description: '只读查询与当前用户可见工作事项关联的活跃风险告警列表。',
        sourceType: 'haflow_hub',
        httpMethod: 'GET',
        endpointUrl: 'internal://haflow/risks/active',
        accessMode: 'read',
        requiredPermission: 'workitem:read',
        inputSchema: { type: 'object', properties: {} },
      },
      {
        id: 'mcp-haflow-connectors-status',
        name: 'haflow.connectors.status',
        title: '企业连接器配置与就绪状态',
        description: '只读返回企业连接器目录与真实外部凭据配置状态（严禁伪造外部连通成功）。',
        sourceType: 'builtin_connector',
        httpMethod: 'GET',
        endpointUrl: 'internal://haflow/connectors/status',
        accessMode: 'read',
        requiredPermission: 'connector:read',
        inputSchema: { type: 'object', properties: {} },
      },
      {
        id: 'mcp-haflow-workitems-create-draft',
        name: 'haflow.workitems.create_draft',
        title: '发起新建工作事项提案（强制 HITL）',
        description: '写操作工具：校验七要素并生成 HITL 人工确认提案卡，严禁未经人工确认直接落库建单。',
        sourceType: 'haflow_hub',
        httpMethod: 'POST',
        endpointUrl: 'internal://haflow/workitems',
        accessMode: 'write',
        requiredPermission: 'workitem:write',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            objective: { type: 'string' },
            ownerId: { type: 'string' },
            projectId: { type: 'string' },
            startDate: { type: 'string' },
            dueDate: { type: 'string' },
            priority: { type: 'string' },
            acceptanceCriteria: { type: 'string' },
          },
          required: ['title'],
        },
      },
    ];

    const stmt = this.db.db.prepare(
      `INSERT OR IGNORE INTO mcp_tools
       (id, name, title, description, source_type, connector_id, http_method, endpoint_url, access_mode, required_permission, input_schema_json, enabled, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 1, 'system', ?, ?)`
    );
    for (const t of builtins) {
      stmt.run(
        t.id,
        t.name,
        t.title,
        t.description,
        t.sourceType,
        t.httpMethod,
        t.endpointUrl,
        t.accessMode,
        t.requiredPermission,
        JSON.stringify(t.inputSchema),
        ts,
        ts
      );
    }
  }

  public listTools(auth?: AuthContext, includeDisabled = false): McpToolDefinition[] {
    this.seedBuiltinTools();
    const rows = includeDisabled
      ? (this.db.db.prepare('SELECT * FROM mcp_tools ORDER BY source_type ASC, name ASC').all() as Record<string, unknown>[])
      : (this.db.db.prepare('SELECT * FROM mcp_tools WHERE enabled = 1 ORDER BY source_type ASC, name ASC').all() as Record<string, unknown>[]);
    const tools = rows.map(mapToolRow);
    if (!auth) return tools;
    return tools.filter((t) => auth.permissions.includes(t.requiredPermission as PermissionAction));
  }

  public getToolById(toolId: string): McpToolDefinition | undefined {
    this.seedBuiltinTools();
    const row = this.db.db.prepare('SELECT * FROM mcp_tools WHERE id = ?').get(toolId) as Record<string, unknown> | undefined;
    return row ? mapToolRow(row) : undefined;
  }

  public getToolByName(toolName: string, includeDisabled = false): McpToolDefinition | undefined {
    this.seedBuiltinTools();
    const row = includeDisabled
      ? (this.db.db.prepare('SELECT * FROM mcp_tools WHERE name = ?').get(toolName) as Record<string, unknown> | undefined)
      : (this.db.db.prepare('SELECT * FROM mcp_tools WHERE name = ? AND enabled = 1').get(toolName) as Record<string, unknown> | undefined);
    return row ? mapToolRow(row) : undefined;
  }

  public linkToolToActionTemplate(toolId: string, actionTemplateId: string | null): McpToolDefinition | undefined {
    const existing = this.getToolById(toolId);
    if (!existing) return undefined;
    const clean = actionTemplateId ? String(actionTemplateId).trim() : null;
    this.db.db
      .prepare('UPDATE mcp_tools SET action_template_id = ?, updated_at = ? WHERE id = ?')
      .run(clean, nowTimestamp(), toolId);
    return this.getToolById(toolId);
  }

  public importOpenApiSpec(
    params: {
      systemPrefix: string;
      spec: Record<string, unknown>;
      connectorId?: string;
    },
    actor: { id: string; name: string }
  ): { imported: McpToolDefinition[]; rejectedEndpoints: Array<{ path: string; reason: string }> } {
    const spec = params.spec;
    if (!spec || typeof spec !== 'object' || !spec.paths || typeof spec.paths !== 'object') {
      throw new Error('无效的 OpenAPI/Swagger JSON：缺少 paths 定义');
    }

    const prefix = sanitizeMcpToolName(params.systemPrefix || String((spec.info as { title?: string } | undefined)?.title || 'ext'));
    if (!prefix) throw new Error('请提供有效的系统前缀标识（如 erp_sap / oa_weaver）');

    // Resolve base URL from OpenAPI 3 servers[0].url or Swagger 2 host+basePath
    let baseUrl = '';
    const servers = spec.servers as Array<{ url?: string }> | undefined;
    if (Array.isArray(servers) && servers[0]?.url) {
      baseUrl = String(servers[0].url).trim().replace(/\/$/, '');
    } else if (typeof spec.host === 'string' && spec.host.trim()) {
      const schemes = Array.isArray(spec.schemes) && spec.schemes[0] ? String(spec.schemes[0]) : 'https';
      const basePath = typeof spec.basePath === 'string' ? spec.basePath.trim() : '';
      baseUrl = `${schemes}://${spec.host.trim()}${basePath}`.replace(/\/$/, '');
    }

    if (!baseUrl) {
      throw new Error('OpenAPI 文档缺少有效的 servers[0].url 或 host 基础地址');
    }

    const basePolicy = evaluateOutboundUrlPolicy(baseUrl);
    if (!basePolicy.allowed) {
      throw new Error(`OpenAPI 服务端点被出站安全策略拒绝：${basePolicy.reason}`);
    }

    const imported: McpToolDefinition[] = [];
    const rejectedEndpoints: Array<{ path: string; reason: string }> = [];
    const ts = nowTimestamp();
    const pathsObj = spec.paths as Record<string, Record<string, unknown>>;

    for (const [rawPath, methodsObj] of Object.entries(pathsObj)) {
      if (!methodsObj || typeof methodsObj !== 'object') continue;
      for (const [rawMethod, opRaw] of Object.entries(methodsObj)) {
        const method = rawMethod.toUpperCase();
        if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method)) continue;
        const op = (opRaw && typeof opRaw === 'object' ? opRaw : {}) as Record<string, unknown>;
        const fullUrl = `${baseUrl}${rawPath.startsWith('/') ? rawPath : `/${rawPath}`}`;
        const urlCheck = evaluateOutboundUrlPolicy(fullUrl);
        if (!urlCheck.allowed) {
          rejectedEndpoints.push({ path: `${method} ${rawPath}`, reason: urlCheck.reason });
          continue;
        }

        const opId = typeof op.operationId === 'string' && op.operationId.trim()
          ? sanitizeMcpToolName(op.operationId)
          : sanitizeMcpToolName(`${method.toLowerCase()}_${rawPath.replace(/[{}]/g, '')}`);
        const toolName = `${prefix}.${opId}`.slice(0, 96);
        const accessMode: McpToolAccessMode = method === 'GET' || method === 'HEAD' ? 'read' : 'write';
        const title = String(op.summary || op.operationId || `${method} ${rawPath}`).trim().slice(0, 120);
        const description = String(op.description || op.summary || `OpenAPI 自动封装 MCP 工具：${method} ${fullUrl}`).trim().slice(0, 400);
        const requiredPermission = accessMode === 'read' ? 'connector:read' : 'connector:manage';

        const properties: Record<string, unknown> = {};
        if (Array.isArray(op.parameters)) {
          for (const p of op.parameters as Array<Record<string, unknown>>) {
            if (p && typeof p.name === 'string') {
              properties[p.name] = {
                type: (p.schema as { type?: string } | undefined)?.type || 'string',
                description: String(p.description || `${p.in || 'query'} 参数`),
              };
            }
          }
        }
        const inputSchema = { type: 'object', properties };
        const id = `mcp-oa-${crypto.createHash('sha1').update(toolName).digest('hex').slice(0, 12)}`;

        this.db.db
          .prepare(
            `INSERT INTO mcp_tools
             (id, name, title, description, source_type, connector_id, http_method, endpoint_url, access_mode, required_permission, input_schema_json, enabled, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'openapi_import', ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
             ON CONFLICT(name) DO UPDATE SET
               title = excluded.title,
               description = excluded.description,
               http_method = excluded.http_method,
               endpoint_url = excluded.endpoint_url,
               access_mode = excluded.access_mode,
               required_permission = excluded.required_permission,
               input_schema_json = excluded.input_schema_json,
               updated_at = excluded.updated_at`
          )
          .run(
            id,
            toolName,
            title,
            description,
            params.connectorId || null,
            method,
            fullUrl,
            accessMode,
            requiredPermission,
            JSON.stringify(inputSchema),
            actor.name,
            ts,
            ts
          );

        const saved = this.db.db.prepare('SELECT * FROM mcp_tools WHERE name = ?').get(toolName) as Record<string, unknown>;
        if (saved) imported.push(mapToolRow(saved));
      }
    }

    this.security.recordAudit({
      actorType: 'human',
      actorId: actor.id,
      actorName: actor.name,
      category: '系统集成',
      entityType: 'System',
      entityId: `openapi:${prefix}`,
      action: '导入 OpenAPI 封装标准 MCP 工具',
      result: '成功',
      detail: `${actor.name} 从 OpenAPI 规范（${baseUrl}）注册了 ${imported.length} 个 MCP 工具（拦截非法端点 ${rejectedEndpoints.length} 个）。`,
    });

    return { imported, rejectedEndpoints };
  }

  public deleteTool(toolId: string, actor: { id: string; name: string }): boolean {
    const existing = this.db.db.prepare('SELECT * FROM mcp_tools WHERE id = ?').get(toolId) as Record<string, unknown> | undefined;
    if (!existing) return false;
    if (String(existing.source_type) === 'haflow_hub') {
      throw new Error('内置指挥中枢核心 MCP 工具不允许删除');
    }
    this.db.db.prepare('DELETE FROM mcp_tools WHERE id = ?').run(toolId);
    this.security.recordAudit({
      actorType: 'human',
      actorId: actor.id,
      actorName: actor.name,
      category: '系统集成',
      entityType: 'System',
      entityId: toolId,
      action: '删除自定义 MCP 工具',
      result: '成功',
      detail: `${actor.name} 删除了 MCP 工具 ${String(existing.name)}。`,
    });
    return true;
  }

  public async invokeTool(
    toolName: string,
    rawArgs: Record<string, unknown> | undefined,
    auth: AuthContext,
    options?: { skipBusCheck?: boolean }
  ): Promise<McpInvokeResult> {
    this.seedBuiltinTools();
    this.aiGateway.enforceQuotaAndRateLimit(auth.user.id, 300);

    const row = this.db.db.prepare('SELECT * FROM mcp_tools WHERE name = ? AND enabled = 1').get(toolName) as Record<string, unknown> | undefined;
    if (!row) {
      if (this.capabilityBus && !options?.skipBusCheck) {
        const ctx = buildCapabilityContextFromAuth(auth, this.security, {
          callerChannel: 'mcp_rpc',
          skipBusRecursion: true,
        });
        const busRes = await this.capabilityBus.invoke(toolName, rawArgs || {}, ctx);
        if (busRes.errorCode === 'CAPABILITY_NOT_FOUND') {
          throw new Error(`未找到已启用的 MCP 工具：${toolName}`);
        }
        return {
          toolName,
          accessMode: 'read',
          executed: busRes.status === 'succeeded',
          intercepted: busRes.status === 'blocked_policy' || busRes.status === 'permission_denied',
          requiresHumanConfirmation: busRes.requiresHumanConfirmation,
          externalEnvRequired: busRes.externalEnvRequired,
          strippedIdentityKeys: [],
          injectedContext: {
            tenantId: ctx.tenantId,
            userId: ctx.actorId,
            roleCode: ctx.roleCode,
            departmentId: ctx.departmentId,
            dataScope: ctx.isEnterpriseScope ? 'enterprise' : 'department',
            maxConfidentialityLevel: ctx.maxConfidentialityLevel,
          },
          data: busRes.data,
          message: busRes.summary,
        };
      }
      throw new Error(`未找到已启用的 MCP 工具：${toolName}`);
    }
    const tool = mapToolRow(row);

    if (!auth.permissions.includes(tool.requiredPermission as PermissionAction)) {
      this.security.recordAudit({
        actorType: 'human',
        actorId: auth.user.id,
        actorName: auth.user.name,
        category: '权限变更',
        entityType: 'System',
        entityId: tool.name,
        action: '越权调用 MCP 工具被拦截',
        result: '拒绝',
        detail: `${auth.user.name}（${auth.role.name}）缺少权限 ${tool.requiredPermission}，尝试调用 MCP 工具 ${tool.name} 被服务端拦截。`,
      });
      const err = new Error(`权限不足：调用 MCP 工具 ${tool.name} 需要 ${tool.requiredPermission} 权限`) as Error & { statusCode?: number };
      err.statusCode = 403;
      throw err;
    }

    // Enforce global kill-switch / governance role allowlist even when called directly via /ai-base/mcp
    if (this.capabilityBus && !options?.skipBusCheck) {
      const ctx = buildCapabilityContextFromAuth(auth, this.security, { callerChannel: 'mcp_rpc' });
      const eligible = this.capabilityBus.getCapability(tool.name, ctx, { includeDisabled: false });
      if (!eligible) {
        this.security.recordAudit({
          actorType: 'human',
          actorId: auth.user.id,
          actorName: auth.user.name,
          category: 'Agent执行',
          entityType: 'System',
          entityId: tool.name,
          action: 'AI治理策略拦截 MCP 调用',
          result: '拒绝',
          detail: `${auth.user.name}（${auth.role.code}）调用 MCP 工具 ${tool.name} 被统一治理策略拦截。`,
        });
        const err = new Error(`治理策略拦截：MCP 工具 ${tool.name} 已被停用或未向当前角色开放`) as Error & { statusCode?: number };
        err.statusCode = 403;
        throw err;
      }
    }

    // Strip any caller/model-supplied identity/tenant/ACL overrides (immutable server injection!)
    const sanitizedArgs: Record<string, unknown> = {};
    const strippedIdentityKeys: string[] = [];
    if (rawArgs && typeof rawArgs === 'object') {
      for (const [k, v] of Object.entries(rawArgs)) {
        if (FORBIDDEN_CALLER_IDENTITY_KEYS.has(k.toLowerCase())) {
          strippedIdentityKeys.push(k);
        } else {
          sanitizedArgs[k] = v;
        }
      }
    }

    const org = this.db.getOrganization();
    const effective = this.security.resolveEffectiveDataAccess(auth);
    const injectedContext = {
      tenantId: org.id,
      userId: auth.user.id,
      roleCode: auth.role.code,
      departmentId: auth.user.departmentId,
      dataScope: effective.isEnterprise ? 'enterprise' : (auth.role.dataScope || 'department'),
      maxConfidentialityLevel: effective.maxConfidentialityLevel,
    };

    // Hard write-interception: ALL write MCP tools must go through HITL confirmation card!
    if (tool.accessMode === 'write') {
      let extraCheck: Record<string, unknown> = {};
      if (tool.name === 'haflow.workitems.create_draft') {
        const sevenCheck = validateSevenElements(
          {
            objective: typeof sanitizedArgs.objective === 'string' ? sanitizedArgs.objective : undefined,
            ownerId: typeof sanitizedArgs.ownerId === 'string' ? sanitizedArgs.ownerId : undefined,
            startDate: typeof sanitizedArgs.startDate === 'string' ? sanitizedArgs.startDate : undefined,
            dueDate: typeof sanitizedArgs.dueDate === 'string' ? sanitizedArgs.dueDate : undefined,
            priority: typeof sanitizedArgs.priority === 'string' ? sanitizedArgs.priority : undefined,
            acceptanceCriteria: typeof sanitizedArgs.acceptanceCriteria === 'string' ? sanitizedArgs.acceptanceCriteria : undefined,
            projectId: typeof sanitizedArgs.projectId === 'string' ? sanitizedArgs.projectId : null,
          },
          { users: this.db.getUsers(), projects: this.db.getProjects() }
        );
        extraCheck = {
          sevenElementsValid: sevenCheck.valid,
          missingFields: sevenCheck.missingFields,
          validationErrors: sevenCheck.validationErrors,
        };
      }

      const hitl = this.bsCopilot.proposeHitlAction(
        {
          channel: 'mcp_tool',
          actionType: 'mcp_write',
          targetSystem: tool.sourceType === 'openapi_import' ? tool.endpointUrl : 'HAFlow 指挥中枢',
          pageUrl: tool.endpointUrl.startsWith('http') ? tool.endpointUrl : '',
          targetSelector: `mcp:${tool.name}`,
          targetLabel: tool.title,
          summary: `MCP 写工具「${tool.title} (${tool.name})」等待人工确认`,
          payload: { toolName: tool.name, args: sanitizedArgs, ...extraCheck },
        },
        auth
      );

      return {
        toolName: tool.name,
        accessMode: 'write',
        executed: false,
        intercepted: true,
        requiresHumanConfirmation: true,
        strippedIdentityKeys,
        injectedContext,
        proposal: hitl.proposal,
        message: hitl.reason,
      };
    }

    // Built-in RBAC-scoped read tools
    if (tool.name === 'haflow.workitems.list') {
      const statusFilter = typeof sanitizedArgs.status === 'string' ? sanitizedArgs.status.trim() : '';
      const keyword = typeof sanitizedArgs.keyword === 'string' ? sanitizedArgs.keyword.trim().toLowerCase() : '';
      const limit = Math.max(1, Math.min(50, Number(sanitizedArgs.limit) || 20));
      const scoped = this.db
        .getWorkItems()
        .filter((w) => this.security.canReadWorkItem(auth, w))
        .filter((w) => (!statusFilter || w.status === statusFilter))
        .filter((w) => (!keyword || `${w.title} ${w.objective}`.toLowerCase().includes(keyword)))
        .slice(0, limit)
        .map((w) => ({
          id: w.id,
          title: w.title,
          status: w.status,
          priority: w.priority,
          departmentId: w.departmentId,
          ownerId: w.ownerId,
          dueDate: w.dueDate,
          confidentialityLevel: w.confidentialityLevel || 'public',
        }));

      return {
        toolName: tool.name,
        accessMode: 'read',
        executed: true,
        strippedIdentityKeys,
        injectedContext,
        data: { count: scoped.length, items: scoped },
        message: `已按服务端不可变身份与数据权限返回 ${scoped.length} 条授权工作事项`,
      };
    }

    if (tool.name === 'haflow.workitems.summary') {
      const scoped = this.db.getWorkItems().filter((w) => this.security.canReadWorkItem(auth, w));
      const today = new Date().toISOString().slice(0, 10);
      const byStatus: Record<string, number> = {};
      let overdue = 0;
      for (const w of scoped) {
        byStatus[w.status] = (byStatus[w.status] || 0) + 1;
        if (w.dueDate && w.dueDate < today && w.status !== '已完成' && w.status !== '已取消') overdue += 1;
      }
      return {
        toolName: tool.name,
        accessMode: 'read',
        executed: true,
        strippedIdentityKeys,
        injectedContext,
        data: { total: scoped.length, overdue, blocked: byStatus['阻塞'] || 0, byStatus },
        message: `已聚合统计 ${scoped.length} 条授权工作事项`,
      };
    }

    if (tool.name === 'haflow.knowledge.search') {
      const query = String(sanitizedArgs.query || '').trim().toLowerCase();
      const limit = Math.max(1, Math.min(20, Number(sanitizedArgs.limit) || 10));
      const callerClearanceRank = CONFIDENTIALITY_RANK[effective.maxConfidentialityLevel] ?? 0;

      // Strictly filter status = '现行有效' (ZERO obsolete document recall!), department scope, and clearance level!
      const rows = this.db.db
        .prepare(
          `SELECT id, bucket, title, version, status, department_id, confidentiality_level, raw_content, effective_date
           FROM knowledge_documents
           WHERE status = '现行有效'
           ORDER BY updated_at DESC`
        )
        .all() as Array<Record<string, unknown>>;

      const matches = rows
        .filter((d) => {
          const docDept = d.department_id ? String(d.department_id) : null;
          if (docDept && !effective.isEnterprise && !effective.readDeptIds.has(docDept)) return false;
          const docConf = String(d.confidentiality_level || 'public');
          const docRank = CONFIDENTIALITY_RANK[docConf] ?? 0;
          if (docRank > callerClearanceRank) return false;
          if (!query) return true;
          const hay = `${String(d.title || '')} ${String(d.raw_content || '')} ${String(d.bucket || '')}`.toLowerCase();
          return hay.includes(query);
        })
        .slice(0, limit)
        .map((d) => ({
          id: String(d.id),
          bucket: String(d.bucket),
          title: String(d.title),
          version: String(d.version),
          status: String(d.status),
          effectiveDate: String(d.effective_date || ''),
          snippet: this.aiGateway.applyPiiPolicy(String(d.raw_content || '').slice(0, 260)).redactedText,
        }));

      return {
        toolName: tool.name,
        accessMode: 'read',
        executed: true,
        strippedIdentityKeys,
        injectedContext,
        data: { query, count: matches.length, obsoleteExcluded: true, items: matches },
        message: `已检索到 ${matches.length} 份现行有效且授权可见的知识文档（已强制排除所有废止文档）`,
      };
    }

    if (tool.name === 'haflow.risks.active') {
      const readableIds = new Set(
        this.db
          .getWorkItems()
          .filter((w) => this.security.canReadWorkItem(auth, w))
          .map((w) => w.id)
      );
      const activeRisks = this.db
        .getRiskAlerts()
        .filter((r) => r.status !== '已缓解' && readableIds.has(r.workItemId))
        .map((r) => ({
          id: r.id,
          workItemId: r.workItemId,
          type: r.riskType,
          severity: r.severity,
          title: r.title,
          status: r.status,
        }));
      return {
        toolName: tool.name,
        accessMode: 'read',
        executed: true,
        strippedIdentityKeys,
        injectedContext,
        data: { count: activeRisks.length, items: activeRisks },
        message: `已返回 ${activeRisks.length} 条授权可见的活跃风险告警`,
      };
    }

    if (tool.name === 'haflow.connectors.status') {
      const sources = this.db.getSources().map((s) => ({
        id: s.id,
        name: s.name,
        vendor: s.vendor,
        protocol: s.protocol,
        status: s.connectionStatus,
        endpoint: s.endpoint,
      }));
      return {
        toolName: tool.name,
        accessMode: 'read',
        executed: true,
        strippedIdentityKeys,
        injectedContext,
        data: { count: sources.length, connectors: sources },
        message: `已返回 ${sources.length} 个企业连接器状态`,
      };
    }

    if (tool.name === 'haflow.semantic.query' && this.semanticLayer) {
      const metricKey = String(sanitizedArgs.metricKey || 'workitem_completion_rate');
      const groupBy = typeof sanitizedArgs.groupBy === 'string' ? sanitizedArgs.groupBy : undefined;
      const semRes = this.semanticLayer.queryMetric({ metricKey, groupBy }, auth);
      return {
        toolName: tool.name,
        accessMode: 'read',
        executed: true,
        strippedIdentityKeys,
        injectedContext,
        data: semRes,
        message: `已通过轻语义层从只读分析库按锁定口径「${semRes.metric.name}」返回精确结果`,
      };
    }

    if (tool.name === 'haflow.ontology.inspect' && this.enterpriseOntology) {
      const objectKey = typeof sanitizedArgs.objectKey === 'string' && sanitizedArgs.objectKey.trim()
        ? sanitizedArgs.objectKey.trim()
        : undefined;
      if (objectKey) {
        const entityId = typeof sanitizedArgs.entityId === 'string' ? sanitizedArgs.entityId : undefined;
        const maxDepth = sanitizedArgs.maxDepth !== undefined ? Number(sanitizedArgs.maxDepth) : 2;
        const mode = sanitizedArgs.mode === 'federated_validate' ? 'federated_validate' : 'traverse';
        if (mode === 'federated_validate') {
          const valRes = await this.enterpriseOntology.validateFederated(auth, {
            objectKey,
            entityId,
            maxDepth,
            invokeExternalBindings: Boolean(sanitizedArgs.invokeExternalBindings),
          });
          return {
            toolName: tool.name,
            accessMode: 'read',
            executed: true,
            strippedIdentityKeys,
            injectedContext,
            data: valRes,
            message: valRes.summary,
          };
        }
        const trav = this.enterpriseOntology.traverseObject(auth, { objectKey, entityId, maxDepth });
        return {
          toolName: tool.name,
          accessMode: 'read',
          executed: true,
          strippedIdentityKeys,
          injectedContext,
          data: trav,
          message: `已按密级与角色权限多跳遍历本体对象「${objectKey}」，可达 ${trav.reachableObjects.length} 个对象、${trav.instanceNodes?.length ?? 0} 个实例节点、${trav.instanceLinks.length} 条实例关联`,
        };
      }
      const snapshot = this.enterpriseOntology.getGraphSnapshot(auth);
      return {
        toolName: tool.name,
        accessMode: 'read',
        executed: true,
        strippedIdentityKeys,
        injectedContext,
        data: snapshot,
        message: `已返回当前角色可见的企业本体图谱（${snapshot.stats.objectCount} 个对象，${snapshot.stats.relationCount} 条关系）`,
      };
    }

    if (tool.name === 'haflow.sandbox.analyze' && this.pythonSandbox) {
      const taskType = String(sanitizedArgs.taskType || 'attribution') as SandboxTaskType;
      const payload =
        sanitizedArgs.payload && typeof sanitizedArgs.payload === 'object'
          ? (sanitizedArgs.payload as Record<string, unknown>)
          : {};
      const runRes = await this.pythonSandbox.execute({ taskType, payload }, auth);
      return {
        toolName: tool.name,
        accessMode: 'read',
        executed: runRes.run.status === 'succeeded',
        strippedIdentityKeys,
        injectedContext,
        data: runRes,
        message:
          runRes.run.status === 'succeeded'
            ? `隔离 Python 沙箱计算完成（可复现哈希：${runRes.run.inputHash}）`
            : `沙箱执行未通过：${runRes.run.errorMessage || runRes.run.status}`,
      };
    }

    // External OpenAPI read tool: strict SSRF + delegate to ConnectorActionService / WeaverOaService (Fail-Closed!)
    const urlCheck = evaluateOutboundUrlPolicy(tool.endpointUrl);
    if (!urlCheck.allowed) {
      throw new Error(`外部 MCP 端点被出站安全策略阻断：${urlCheck.reason}`);
    }

    if (this.connectorActions) {
      let targetTemplateId = tool.actionTemplateId || '';
      if (!targetTemplateId && tool.connectorId) {
        const candidates = this.connectorActions.listActionTemplates({
          connectorId: tool.connectorId,
          enabledOnly: true,
          actionKind: 'read_query',
        });
        const toolPath = (() => {
          try { return new URL(tool.endpointUrl).pathname; } catch { return ''; }
        })();
        const matched = candidates.find(
          (tpl) => tpl.httpMethod === tool.httpMethod && toolPath && tpl.pathTemplate.split('?')[0] === toolPath
        );
        if (matched) targetTemplateId = matched.id;
      }
      if (targetTemplateId) {
        const actionRes = await this.connectorActions.executeActionTemplate(
          targetTemplateId,
          sanitizedArgs,
          { allowWriteExecution: false }
        );
        const isEnvPending = actionRes.mode === 'external_env_required';
        return {
          toolName: tool.name,
          accessMode: 'read',
          executed: actionRes.delivered,
          intercepted: actionRes.mode === 'url_blocked' || actionRes.mode === 'approval_required',
          requiresHumanConfirmation: actionRes.mode === 'approval_required',
          externalEnvRequired: isEnvPending,
          strippedIdentityKeys,
          injectedContext,
          data: {
            actionTemplateId: actionRes.actionTemplateId,
            mode: actionRes.mode,
            httpStatus: actionRes.httpStatus,
            latencyMs: actionRes.latencyMs,
            extractedFields: actionRes.extractedFields,
            missingEnvVars: actionRes.missingEnvVars,
            reason: actionRes.delivered ? 'live_http' : actionRes.mode,
          },
          message: actionRes.message,
        };
      }
    }

    return {
      toolName: tool.name,
      accessMode: 'read',
      executed: false,
      externalEnvRequired: true,
      strippedIdentityKeys,
      injectedContext,
      data: {
        endpointUrl: tool.endpointUrl,
        httpMethod: tool.httpMethod,
        connectorId: tool.connectorId || null,
        actionTemplateId: tool.actionTemplateId || null,
        reason: 'external_env_required',
      },
      message: `外部 OpenAPI 工具 ${tool.name} 已通过出站安全校验，但未绑定已配置凭据的连接器模板（Fail-Closed：external_env_required，未伪造调用成功）`,
    };
  }

  public async handleJsonRpc(
    body: { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> },
    auth: AuthContext
  ): Promise<Record<string, unknown>> {
    const id = body.id ?? null;
    const method = String(body.method || '');

    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          serverInfo: { name: 'haflow-ai-base-mcp', version: '1.0.0-m1' },
          capabilities: { tools: {} },
        },
      };
    }

    if (method === 'tools/list') {
      const mcpTools = this.listTools(auth, false).map((t) => ({
        name: t.name,
        description: `[${t.accessMode === 'write' ? '写操作-需HITL确认' : '只读'}] ${t.description}`,
        inputSchema: t.inputSchema,
      }));
      if (this.capabilityBus) {
        const ctx = buildCapabilityContextFromAuth(auth, this.security, { callerChannel: 'mcp_rpc' });
        const mcpNames = new Set(mcpTools.map((t) => t.name));
        const skillsAsTools = this.capabilityBus
          .listCapabilities(ctx, { includeSources: ['builtin_skill', 'custom_skill'] })
          .filter((c) => !mcpNames.has(c.name))
          .map((c) => ({
            name: c.name,
            description: `[${c.accessMode === 'write' ? '写操作-需HITL确认' : '只读'}·技能] ${c.description}`,
            inputSchema: c.inputSchema,
          }));
        return { jsonrpc: '2.0', id, result: { tools: [...mcpTools, ...skillsAsTools] } };
      }
      return { jsonrpc: '2.0', id, result: { tools: mcpTools } };
    }

    if (method === 'tools/call') {
      const params = body.params || {};
      const name = String(params.name || '').trim();
      const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
      const result = await this.invokeTool(name, args, auth);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          structuredContent: result,
          isError: false,
        },
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Unsupported MCP method: ${method}` },
    };
  }
}
