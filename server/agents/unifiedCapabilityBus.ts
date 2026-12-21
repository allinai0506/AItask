import {
  CustomSkillInputField,
  EnterpriseSkillInfo,
} from '../../src/types/domain';
import type { McpBridgeService, McpToolDefinition } from '../aibase/mcpBridgeService';
import type { PermissionAction, SecurityService } from '../security/auditAndRbac';
import {
  CapabilityAccessMode,
  CapabilityExecutionContext,
  CapabilityRiskLevel,
  CapabilitySource,
  toEnterpriseSkillScope,
  UnifiedCapabilityDescriptor,
  UnifiedCapabilityResult,
} from './capabilityContracts';
import type { EnterpriseSkillRegistry } from './enterpriseSkills';
import { isForbiddenArbitraryCommandTool, SandboxedToolExecutor, ToolAdapterDefinition } from './toolExecutor';
import type { UnifiedElectronicFence } from './unifiedElectronicFence';

export interface ListCapabilitiesOptions {
  includeSources?: CapabilitySource[];
  accessMode?: CapabilityAccessMode;
  includeDisabled?: boolean;
  excludeNames?: string[];
}

function buildInputSchemaFromFields(fields?: CustomSkillInputField[]): Record<string, unknown> {
  if (!fields || fields.length === 0) {
    return { type: 'object', properties: {} };
  }
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const f of fields) {
    properties[f.key] = {
      type: 'string',
      description: `${f.label}${f.placeholder ? `（${f.placeholder}）` : ''}`,
    };
    if (f.required) required.push(f.key);
  }
  return required.length > 0
    ? { type: 'object', properties, required }
    : { type: 'object', properties };
}

function skillInfoToDescriptor(skill: EnterpriseSkillInfo): UnifiedCapabilityDescriptor {
  const source: CapabilitySource = skill.source === 'custom' ? 'custom_skill' : 'builtin_skill';
  const accessMode: CapabilityAccessMode =
    skill.name === 'action.propose_rectification' || skill.executionMode === 'proposed_action_guard'
      ? 'write'
      : 'read';
  const requiredPermissions: PermissionAction[] =
    skill.name === 'doc.compliance_review' ||
    skill.name === 'doc.zero_hallucination_draft' ||
    skill.name === 'action.propose_rectification'
      ? ['workitem:write']
      : ['workitem:read'];
  return {
    id: `skill:${skill.name}`,
    name: skill.name,
    source,
    displayName: skill.displayName,
    description: skill.description,
    category: skill.category,
    inputSchema: buildInputSchemaFromFields(skill.inputFields),
    accessMode,
    riskLevel: skill.riskLevel,
    requiresHumanApproval: skill.requiresHumanApproval,
    requiredPermissions,
    allowedRoleCodes: skill.allowedRoleCodes ? [...skill.allowedRoleCodes] : [],
    departmentId: null,
    enabled: skill.enabled !== false,
    version: skill.version || 'v1.0',
    timeoutMs: skill.name === 'doc.compliance_review' ? 30_000 : 15_000,
    requiresExternalConnector: skill.executionMode === 'connector_action_query',
  };
}

function mcpToolToDescriptor(tool: McpToolDefinition): UnifiedCapabilityDescriptor {
  const source: CapabilitySource = tool.sourceType === 'openapi_import' ? 'mcp_openapi' : 'mcp_builtin';
  const riskLevel: CapabilityRiskLevel = tool.accessMode === 'write' ? 'high' : 'standard';
  return {
    id: `mcp:${tool.name}`,
    name: tool.name,
    source,
    displayName: tool.title,
    description: tool.description,
    category: tool.sourceType === 'openapi_import' ? '外部 MCP 工具' : '底座 MCP 工具',
    inputSchema: tool.inputSchema || { type: 'object', properties: {} },
    accessMode: tool.accessMode,
    riskLevel,
    requiresHumanApproval: tool.accessMode === 'write',
    requiredPermissions: [tool.requiredPermission as PermissionAction],
    allowedRoleCodes: [],
    departmentId: null,
    enabled: tool.enabled,
    version: 'v1.0',
    timeoutMs: tool.sourceType === 'openapi_import' ? 15_000 : 10_000,
    requiresExternalConnector: tool.sourceType === 'openapi_import',
  };
}

/**
 * UnifiedCapabilityBus converges EnterpriseSkillRegistry (builtin + dynamic custom.*),
 * McpBridgeService (builtin + OpenAPI-imported mcp.*), and SandboxedToolExecutor
 * behind one policy-enforced, OBO-preserving catalog and invocation interface.
 */
export class UnifiedCapabilityBus {
  private mcpBridge?: McpBridgeService;
  private toolExecutor?: SandboxedToolExecutor;
  private electronicFence?: UnifiedElectronicFence;

  constructor(
    private readonly enterpriseSkills: EnterpriseSkillRegistry,
    private readonly security?: SecurityService
  ) {}

  public attachMcpBridge(mcpBridge: McpBridgeService) {
    this.mcpBridge = mcpBridge;
  }

  public attachElectronicFence(fence: UnifiedElectronicFence) {
    this.electronicFence = fence;
  }

  public attachToolExecutor(toolExecutor: SandboxedToolExecutor) {
    this.toolExecutor = toolExecutor;
    toolExecutor.setDynamicAdapterResolver((name) => this.resolveDagAdapter(name));
  }

  private evaluatePolicy(desc: UnifiedCapabilityDescriptor, roleCode?: string) {
    const pseudoSkill: EnterpriseSkillInfo = {
      name: desc.name,
      displayName: desc.displayName,
      category: '企业自定义',
      description: desc.description,
      riskLevel: desc.riskLevel === 'critical' ? 'high' : desc.riskLevel,
      requiresHumanApproval: desc.requiresHumanApproval,
      enabled: desc.enabled,
      allowedRoleCodes: desc.allowedRoleCodes.length ? desc.allowedRoleCodes : undefined,
      source: desc.source === 'custom_skill' ? 'custom' : 'builtin',
    };
    return this.enterpriseSkills.evaluateSkillPolicy(pseudoSkill, roleCode);
  }

  private recordDeniedAudit(
    ctx: CapabilityExecutionContext,
    capabilityName: string,
    reason: string,
    action = '统一能力总线策略拦截'
  ) {
    this.security?.recordAudit({
      actorType: ctx.agentId ? 'agent' : 'human',
      actorId: ctx.actorId || 'unknown',
      actorName: ctx.actorName || '未知调用方',
      category: 'Agent执行',
      entityType: ctx.executionId ? 'Execution' : 'System',
      entityId: ctx.executionId || capabilityName,
      action,
      result: '拒绝',
      detail: `${reason}（渠道：${ctx.callerChannel}，能力：${capabilityName}，角色：${ctx.roleCode || '未知'}）`,
    });
  }

  public listCapabilities(
    ctx: CapabilityExecutionContext,
    options?: ListCapabilitiesOptions
  ): UnifiedCapabilityDescriptor[] {
    const includeSources = options?.includeSources
      ? new Set<CapabilitySource>(options.includeSources)
      : null;
    const exclude = new Set(options?.excludeNames || []);
    const includeDisabled = Boolean(options?.includeDisabled);
    const seen = new Set<string>();
    const out: UnifiedCapabilityDescriptor[] = [];

    const pushIfEligible = (desc: UnifiedCapabilityDescriptor) => {
      if (seen.has(desc.name) || exclude.has(desc.name)) return;
      if (includeSources && !includeSources.has(desc.source)) return;
      if (options?.accessMode && desc.accessMode !== options.accessMode) return;
      if (!includeDisabled && !this.evaluatePolicy(desc, ctx.roleCode).allowed) return;
      seen.add(desc.name);
      out.push(desc);
    };

    // 1. Enterprise Skills (builtin + live custom.* from PlatformAdminService)
    const skillItems = this.enterpriseSkills.listSkills({
      roleCode: ctx.roleCode,
      departmentId: ctx.departmentId,
      isEnterpriseScope: ctx.isEnterpriseScope,
      includeDisabled: true,
    });
    for (const s of skillItems) {
      pushIfEligible(skillInfoToDescriptor(s));
    }

    // 2. MCP Tools (builtin + OpenAPI-imported)
    if (this.mcpBridge) {
      const mcpTools = this.mcpBridge.listTools(
        includeDisabled ? undefined : ctx.authContext,
        includeDisabled
      );
      for (const t of mcpTools) {
        const desc = mcpToolToDescriptor(t);
        if (!includeDisabled && !ctx.authContext && t.requiredPermission) {
          // Without AuthContext, keep MCP tool hidden in normal listing to avoid advertising uncallable tools
          continue;
        }
        pushIfEligible(desc);
      }
    }

    // 3. Static DAG Tool Adapters (only when requested or unrestricted)
    if (this.toolExecutor && (!includeSources || includeSources.has('builtin_tool'))) {
      for (const a of this.toolExecutor.listAdapters()) {
        if (seen.has(a.name)) continue;
        pushIfEligible({
          id: `tool:${a.name}`,
          name: a.name,
          source: 'builtin_tool',
          displayName: a.displayName,
          description: a.description,
          category: '底座工具适配器',
          inputSchema: { type: 'object', properties: {} },
          accessMode: a.requiresExternalConnector ? 'write' : 'read',
          riskLevel: a.riskLevel,
          requiresHumanApproval: a.riskLevel === 'high',
          requiredPermissions: [...a.requiredPermissions] as PermissionAction[],
          allowedRoleCodes: [],
          departmentId: null,
          enabled: true,
          version: 'v1.0',
          timeoutMs: a.defaultTimeoutMs,
          requiresExternalConnector: a.requiresExternalConnector,
        });
      }
    }

    return out;
  }

  public getCapability(
    name: string,
    ctx: CapabilityExecutionContext,
    options?: { includeDisabled?: boolean }
  ): UnifiedCapabilityDescriptor | undefined {
    const clean = String(name || '').trim();
    if (!clean) return undefined;
    const includeDisabled = Boolean(options?.includeDisabled);
    const list = this.listCapabilities(ctx, { includeDisabled });
    return list.find((c) => c.name === clean);
  }

  public async invoke(
    name: string,
    input: Record<string, unknown>,
    ctx: CapabilityExecutionContext
  ): Promise<UnifiedCapabilityResult> {
    const started = Date.now();
    const capabilityName = String(name || '').trim();
    const safeInput = input && typeof input === 'object' ? input : {};

    if (!capabilityName || isForbiddenArbitraryCommandTool(capabilityName)) {
      const reason = `安全策略拦截：禁止调用无约束命令或空标识能力「${capabilityName || 'empty'}」`;
      this.recordDeniedAudit(ctx, capabilityName || 'empty', reason, '禁止无约束命令工具执行拦截');
      return {
        status: 'blocked_policy',
        source: 'builtin_tool',
        capabilityName,
        summary: reason,
        evidenceCount: 0,
        evidenceRefs: [],
        data: { error: 'FORBIDDEN_ARBITRARY_COMMAND' },
        errorCode: 'FORBIDDEN_ARBITRARY_COMMAND',
        errorMessage: reason,
        durationMs: Math.max(1, Date.now() - started),
      };
    }

    // Lookup full descriptor (including disabled) so kill-switch returns an explicit policy block
    const skillMeta = this.enterpriseSkills.getSkillMeta(capabilityName, { includeDisabled: true });
    if (skillMeta) {
      const desc = skillInfoToDescriptor(skillMeta);
      if (this.electronicFence) {
        const fenceChannel =
          ctx.callerChannel === 'dag_runtime'
            ? 'dag_runtime'
            : ctx.callerChannel === 'goal_agent'
              ? 'goal_agent'
              : ctx.callerChannel === 'mcp_rpc'
                ? 'mcp_rpc'
                : 'capability_bus';
        const fenceRes = this.electronicFence.evaluate({
          channel: fenceChannel,
          actorId: ctx.actorId,
          actorName: ctx.actorName,
          roleCode: ctx.roleCode,
          actionName: desc.name,
          displayName: desc.displayName,
          riskLevel: desc.riskLevel,
          accessMode: desc.accessMode,
          requiresExternalConnector: desc.requiresExternalConnector,
          allowedRoleCodes: desc.allowedRoleCodes,
          bypassDisabledCheck: ctx.bypassDisabledCheck,
          capabilitySource: desc.source === 'custom_skill' ? 'custom' : 'builtin',
          targetId: ctx.workItemId || ctx.executionId,
        });
        if (fenceRes.outcome === 'deny') {
          this.recordDeniedAudit(ctx, capabilityName, fenceRes.reason, 'AI治理策略拦截技能调用');
          return {
            status: 'blocked_policy',
            source: desc.source,
            capabilityName,
            summary: fenceRes.reason,
            evidenceCount: 0,
            evidenceRefs: [],
            data: {
              error: fenceRes.triggeredRules[0]?.ruleCode || 'SKILL_DISABLED_OR_FORBIDDEN',
              ruleCode: fenceRes.triggeredRules[0]?.ruleCode,
              fenceLogId: fenceRes.logId,
            },
            errorCode: 'SKILL_DISABLED_OR_FORBIDDEN',
            errorMessage: fenceRes.reason,
            durationMs: Math.max(1, Date.now() - started),
          };
        }
      } else if (!ctx.bypassDisabledCheck) {
        const policy = this.evaluatePolicy(desc, ctx.roleCode);
        if (!policy.allowed) {
          const reason = policy.reason || `能力「${desc.displayName}」已被治理策略拦截`;
          this.recordDeniedAudit(ctx, capabilityName, reason, 'AI治理策略拦截技能调用');
          return {
            status: 'blocked_policy',
            source: desc.source,
            capabilityName,
            summary: reason,
            evidenceCount: 0,
            evidenceRefs: [],
            data: { error: 'SKILL_DISABLED_OR_FORBIDDEN', ruleCode: policy.ruleCode },
            errorCode: 'SKILL_DISABLED_OR_FORBIDDEN',
            errorMessage: reason,
            durationMs: Math.max(1, Date.now() - started),
          };
        }
      }
      const res = await this.enterpriseSkills.executeSkill(
        capabilityName,
        safeInput,
        toEnterpriseSkillScope(ctx),
        { bypassDisabledCheck: ctx.bypassDisabledCheck }
      );
      return {
        status: res.status === 'succeeded' ? 'succeeded' : 'failed',
        source: desc.source,
        capabilityName,
        summary: res.summary,
        evidenceCount: res.evidenceCount,
        evidenceRefs: res.evidenceRefs,
        data: res.data,
        errorCode: res.status === 'failed' ? String(res.data?.error || 'SKILL_EXECUTION_FAILED') : undefined,
        errorMessage: res.status === 'failed' ? res.summary : undefined,
        durationMs: Math.max(1, Date.now() - started),
      };
    }

    if (this.mcpBridge && !ctx.skipBusRecursion) {
      const mcpTool = this.mcpBridge.getToolByName(capabilityName, true);
      if (mcpTool) {
        const desc = mcpToolToDescriptor(mcpTool);
        if (this.electronicFence) {
          const fenceChannel =
            ctx.callerChannel === 'dag_runtime'
              ? 'dag_runtime'
              : ctx.callerChannel === 'goal_agent'
                ? 'goal_agent'
                : 'mcp_rpc';
          const fenceRes = this.electronicFence.evaluate({
            channel: fenceChannel,
            actorId: ctx.actorId,
            actorName: ctx.actorName,
            roleCode: ctx.roleCode,
            actionName: desc.name,
            displayName: desc.displayName,
            riskLevel: desc.riskLevel,
            accessMode: desc.accessMode,
            requiresExternalConnector: desc.requiresExternalConnector,
            allowedRoleCodes: desc.allowedRoleCodes,
            bypassDisabledCheck: ctx.bypassDisabledCheck,
            capabilitySource: 'builtin',
            targetId: ctx.workItemId || ctx.executionId,
          });
          if (fenceRes.outcome === 'deny') {
            this.recordDeniedAudit(ctx, capabilityName, fenceRes.reason, 'AI治理策略拦截 MCP 调用');
            return {
              status: 'blocked_policy',
              source: desc.source,
              capabilityName,
              summary: fenceRes.reason,
              evidenceCount: 0,
              evidenceRefs: [],
              data: {
                error: 'MCP_DISABLED_OR_FORBIDDEN',
                ruleCode: fenceRes.triggeredRules[0]?.ruleCode,
                fenceLogId: fenceRes.logId,
              },
              errorCode: 'MCP_DISABLED_OR_FORBIDDEN',
              errorMessage: fenceRes.reason,
              durationMs: Math.max(1, Date.now() - started),
            };
          }
        } else if (!ctx.bypassDisabledCheck) {
          const policy = this.evaluatePolicy(desc, ctx.roleCode);
          if (!policy.allowed) {
            const reason = policy.reason || `MCP 工具「${desc.displayName}」已被治理策略停用或拒绝`;
            this.recordDeniedAudit(ctx, capabilityName, reason, 'AI治理策略拦截 MCP 调用');
            return {
              status: 'blocked_policy',
              source: desc.source,
              capabilityName,
              summary: reason,
              evidenceCount: 0,
              evidenceRefs: [],
              data: { error: 'MCP_DISABLED_OR_FORBIDDEN', ruleCode: policy.ruleCode },
              errorCode: 'MCP_DISABLED_OR_FORBIDDEN',
              errorMessage: reason,
              durationMs: Math.max(1, Date.now() - started),
            };
          }
        }
        if (!ctx.authContext) {
          const reason = `权限不足：调用 MCP 工具「${capabilityName}」需要经过服务端验证的调用者身份（AuthContext）`;
          this.recordDeniedAudit(ctx, capabilityName, reason, 'MCP 缺少身份上下文拦截');
          return {
            status: 'permission_denied',
            source: desc.source,
            capabilityName,
            summary: reason,
            evidenceCount: 0,
            evidenceRefs: [],
            data: { error: 'AUTH_CONTEXT_REQUIRED' },
            errorCode: 'AUTH_CONTEXT_REQUIRED',
            errorMessage: reason,
            durationMs: Math.max(1, Date.now() - started),
          };
        }
        try {
          const mcpRes = await this.mcpBridge.invokeTool(capabilityName, safeInput, ctx.authContext, {
            skipBusCheck: true,
          });
          if (mcpRes.requiresHumanConfirmation) {
            return {
              status: 'waiting_executor',
              source: desc.source,
              capabilityName,
              summary: mcpRes.message,
              evidenceCount: 0,
              evidenceRefs: mcpRes.proposal ? [`HITL 提案 ${mcpRes.proposal.id}`] : [],
              data: (mcpRes as unknown) as Record<string, unknown>,
              errorCode: 'HITL_CONFIRMATION_REQUIRED',
              errorMessage: mcpRes.message,
              requiresHumanConfirmation: true,
              durationMs: Math.max(1, Date.now() - started),
            };
          }
          if (mcpRes.externalEnvRequired) {
            return {
              status: 'waiting_executor',
              source: desc.source,
              capabilityName,
              summary: mcpRes.message,
              evidenceCount: 0,
              evidenceRefs: [`外部工具 ${capabilityName}（external_env_required）`],
              data: (mcpRes as unknown) as Record<string, unknown>,
              errorCode: 'EXTERNAL_ENV_REQUIRED',
              errorMessage: mcpRes.message,
              externalEnvRequired: true,
              durationMs: Math.max(1, Date.now() - started),
            };
          }
          const dataObj = mcpRes.data && typeof mcpRes.data === 'object'
            ? (mcpRes.data as Record<string, unknown>)
            : { result: mcpRes.data };
          return {
            status: mcpRes.executed ? 'succeeded' : 'failed',
            source: desc.source,
            capabilityName,
            summary: mcpRes.message,
            evidenceCount: mcpRes.executed ? 1 : 0,
            evidenceRefs: mcpRes.executed ? [`MCP 工具「${desc.displayName}」(${capabilityName})`] : [],
            data: dataObj,
            errorCode: mcpRes.executed ? undefined : 'MCP_EXECUTION_FAILED',
            errorMessage: mcpRes.executed ? undefined : mcpRes.message,
            durationMs: Math.max(1, Date.now() - started),
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const statusCode = (err as { statusCode?: number })?.statusCode;
          return {
            status: statusCode === 403 ? 'permission_denied' : 'failed',
            source: desc.source,
            capabilityName,
            summary: msg,
            evidenceCount: 0,
            evidenceRefs: [],
            data: { error: statusCode === 403 ? 'PERMISSION_DENIED' : 'MCP_INVOKE_ERROR', message: msg },
            errorCode: statusCode === 403 ? 'PERMISSION_DENIED' : 'MCP_INVOKE_ERROR',
            errorMessage: msg,
            durationMs: Math.max(1, Date.now() - started),
          };
        }
      }
    }

    const notFoundMsg = `统一能力总线拒绝执行未注册能力：${capabilityName}`;
    this.recordDeniedAudit(ctx, capabilityName, notFoundMsg, 'AI治理策略拦截未白名单能力');
    return {
      status: 'blocked_policy',
      source: 'builtin_tool',
      capabilityName,
      summary: notFoundMsg,
      evidenceCount: 0,
      evidenceRefs: [],
      data: { error: 'CAPABILITY_NOT_FOUND', capabilityName },
      errorCode: 'CAPABILITY_NOT_FOUND',
      errorMessage: notFoundMsg,
      durationMs: Math.max(1, Date.now() - started),
    };
  }

  /**
   * Dynamically resolves custom.* skills and mcp.* tools into SandboxedToolExecutor adapters
   * so DAG plans can invoke newly created skills/MCP tools immediately without static registration.
   */
  public resolveDagAdapter(name: string): ToolAdapterDefinition | undefined {
    const clean = String(name || '').trim();
    if (!clean || isForbiddenArbitraryCommandTool(clean)) return undefined;

    const skillMeta = this.enterpriseSkills.getSkillMeta(clean, { includeDisabled: true });
    if (skillMeta) {
      const desc = skillInfoToDescriptor(skillMeta);
      return this.wrapDescriptorAsDagAdapter(desc);
    }

    const mcpTool = this.mcpBridge?.getToolByName(clean, true);
    if (mcpTool) {
      const desc = mcpToolToDescriptor(mcpTool);
      return this.wrapDescriptorAsDagAdapter(desc);
    }

    return undefined;
  }

  private wrapDescriptorAsDagAdapter(desc: UnifiedCapabilityDescriptor): ToolAdapterDefinition {
    return {
      name: desc.name,
      displayName: desc.displayName,
      description: desc.description,
      riskLevel: desc.riskLevel === 'critical' ? 'high' : desc.riskLevel,
      requiredPermissions: [...desc.requiredPermissions],
      requiresExternalConnector: desc.requiresExternalConnector,
      defaultTimeoutMs: desc.timeoutMs,
      execute: async ({ workItem, execution, input, actorId, actorName, actorAuth, signal }) => {
        const ctx: CapabilityExecutionContext = actorAuth && this.security
          ? {
              tenantId: 'default',
              actorId: actorAuth.user.id,
              actorName: actorAuth.user.name,
              roleCode: actorAuth.role.code,
              departmentId: actorAuth.user.departmentId,
              readableDepartmentIds: Array.from(this.security.resolveEffectiveDataAccess(actorAuth).readDeptIds),
              isEnterpriseScope: this.security.resolveEffectiveDataAccess(actorAuth).isEnterprise,
              maxConfidentialityLevel: this.security.resolveEffectiveDataAccess(actorAuth).maxConfidentialityLevel,
              isExternalContractor: actorAuth.user.employmentType === 'external',
              authContext: actorAuth,
              callerChannel: 'dag_runtime',
              agentId: execution.agentId,
              executionId: execution.id,
              workItemId: workItem.id,
              signal,
            }
          : {
              // Least-privilege Fail-Closed fallback when background/system caller lacks AuthContext
              tenantId: 'default',
              actorId,
              actorName,
              roleCode: 'MEMBER',
              departmentId: workItem.departmentId,
              readableDepartmentIds: [workItem.departmentId],
              isEnterpriseScope: false,
              maxConfidentialityLevel: 'public',
              isExternalContractor: false,
              callerChannel: 'dag_runtime',
              agentId: execution.agentId,
              executionId: execution.id,
              workItemId: workItem.id,
              signal,
            };

        const res = await this.invoke(desc.name, input, ctx);
        if (res.status === 'succeeded') {
          return { status: 'succeeded', summary: res.summary, output: res.data };
        }
        if (res.status === 'waiting_executor') {
          return {
            status: 'waiting_executor',
            summary: res.summary,
            output: res.data,
            errorCode: res.errorCode || 'EXECUTOR_NOT_CONFIGURED',
            errorMessage: res.errorMessage || res.summary,
            executorStatus: res.externalEnvRequired ? 'unconfigured_connector' : 'missing_executor',
          };
        }
        return {
          status: 'failed',
          summary: res.summary,
          output: res.data,
          errorCode: res.errorCode || 'CAPABILITY_EXECUTION_FAILED',
          errorMessage: res.errorMessage || res.summary,
          executorStatus: res.status === 'blocked_policy' || res.status === 'permission_denied' ? 'blocked_policy' : 'ready',
        };
      },
    };
  }
}
