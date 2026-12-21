import type { ConfidentialityLevel } from '../../src/types/domain';
import type { AuthContext, PermissionAction, SecurityService } from '../security/auditAndRbac';
import type { EnterpriseSkillScope } from './enterpriseSkills';

export type CapabilitySource =
  | 'builtin_tool'
  | 'builtin_skill'
  | 'custom_skill'
  | 'mcp_builtin'
  | 'mcp_openapi';

export type CapabilityCallerChannel =
  | 'dag_runtime'
  | 'goal_agent'
  | 'approval_agent'
  | 'mcp_rpc'
  | 'embed_card'
  | 'admin_test';

export type CapabilityAccessMode = 'read' | 'write';
export type CapabilityRiskLevel = 'standard' | 'high' | 'critical';

/**
 * Unified server-verified execution context propagated across
 * DAG Runtime, Goal Agent, Enterprise Skills, and MCP Bridge.
 * Prevents silent role/clearance drops when crossing engine boundaries.
 */
export interface CapabilityExecutionContext {
  tenantId: string;
  actorId: string;
  actorName: string;
  roleCode: string;
  departmentId: string;
  readableDepartmentIds: string[];
  isEnterpriseScope: boolean;
  maxConfidentialityLevel: ConfidentialityLevel;
  isExternalContractor: boolean;
  authContext?: AuthContext;
  callerChannel: CapabilityCallerChannel;
  agentId?: string;
  agentName?: string;
  executionId?: string;
  workItemId?: string;
  allowWriteExecution?: boolean;
  bypassDisabledCheck?: boolean;
  skipBusRecursion?: boolean;
  signal?: AbortSignal;
}

export interface UnifiedCapabilityDescriptor {
  id: string;
  name: string;
  source: CapabilitySource;
  displayName: string;
  description: string;
  category: string;
  inputSchema: Record<string, unknown>;
  accessMode: CapabilityAccessMode;
  riskLevel: CapabilityRiskLevel;
  requiresHumanApproval: boolean;
  requiredPermissions: PermissionAction[];
  allowedRoleCodes: string[];
  departmentId: string | null;
  enabled: boolean;
  version: string;
  timeoutMs: number;
  requiresExternalConnector: boolean;
}

export interface UnifiedCapabilityResult {
  status: 'succeeded' | 'failed' | 'waiting_executor' | 'blocked_policy' | 'permission_denied';
  source: CapabilitySource;
  capabilityName: string;
  summary: string;
  evidenceCount: number;
  evidenceRefs: string[];
  data: Record<string, unknown>;
  errorCode?: string;
  errorMessage?: string;
  externalEnvRequired?: boolean;
  requiresHumanConfirmation?: boolean;
  durationMs: number;
}

/**
 * Builds a strict, non-degrading CapabilityExecutionContext from a server-verified AuthContext.
 * Intersects caller clearance with the target agent's OBO boundary when agentId is provided.
 */
export function buildCapabilityContextFromAuth(
  auth: AuthContext,
  security: SecurityService,
  options: {
    tenantId?: string;
    callerChannel: CapabilityCallerChannel;
    agentId?: string;
    executionId?: string;
    workItemId?: string;
    allowWriteExecution?: boolean;
    bypassDisabledCheck?: boolean;
    skipBusRecursion?: boolean;
    signal?: AbortSignal;
  }
): CapabilityExecutionContext {
  const effective = security.resolveEffectiveDataAccess(auth);
  const obo = options.agentId
    ? security.resolveAgentOboBoundaryForAgentId(auth, options.agentId)
    : undefined;
  return {
    tenantId: options.tenantId || 'default',
    actorId: auth.user.id,
    actorName: auth.user.name,
    roleCode: auth.role.code,
    departmentId: auth.user.departmentId,
    readableDepartmentIds: obo
      ? [...obo.readableDepartmentIds]
      : Array.from(effective.readDeptIds),
    isEnterpriseScope: obo ? obo.isEnterpriseScope : effective.isEnterprise,
    maxConfidentialityLevel: obo
      ? obo.effectiveMaxConfidentiality
      : effective.maxConfidentialityLevel,
    isExternalContractor: obo
      ? obo.isExternalContractor
      : auth.user.employmentType === 'external',
    authContext: auth,
    callerChannel: options.callerChannel,
    agentId: obo?.agentId || options.agentId,
    agentName: obo?.agentName,
    executionId: options.executionId,
    workItemId: options.workItemId,
    allowWriteExecution: Boolean(options.allowWriteExecution),
    bypassDisabledCheck: Boolean(options.bypassDisabledCheck),
    skipBusRecursion: Boolean(options.skipBusRecursion),
    signal: options.signal,
  };
}

/**
 * Converts a legacy EnterpriseSkillScope into a CapabilityExecutionContext.
 * Fails closed to least-privilege ('public' / 'MEMBER') if role or clearance is absent.
 */
export function buildCapabilityContextFromScope(
  scope: EnterpriseSkillScope,
  callerChannel: CapabilityCallerChannel,
  extras?: Partial<Pick<CapabilityExecutionContext, 'tenantId' | 'authContext' | 'executionId' | 'workItemId' | 'allowWriteExecution' | 'bypassDisabledCheck' | 'skipBusRecursion' | 'signal'>>
): CapabilityExecutionContext {
  return {
    tenantId: extras?.tenantId || 'default',
    actorId: scope.actorId || 'unknown',
    actorName: scope.actorName || '未知调用方',
    roleCode: (scope.roleCode || 'MEMBER').trim().toUpperCase(),
    departmentId: scope.userDepartmentId || '',
    readableDepartmentIds: scope.readableDepartmentIds ? [...scope.readableDepartmentIds] : (scope.userDepartmentId ? [scope.userDepartmentId] : []),
    isEnterpriseScope: Boolean(scope.isEnterpriseScope),
    maxConfidentialityLevel: scope.maxConfidentialityLevel || 'public',
    isExternalContractor: Boolean(scope.isExternalContractor),
    authContext: extras?.authContext,
    callerChannel,
    agentId: scope.agentId,
    agentName: scope.agentName,
    executionId: extras?.executionId,
    workItemId: extras?.workItemId,
    allowWriteExecution: Boolean(extras?.allowWriteExecution),
    bypassDisabledCheck: Boolean(extras?.bypassDisabledCheck),
    skipBusRecursion: Boolean(extras?.skipBusRecursion),
    signal: extras?.signal,
  };
}

/**
 * Projects a CapabilityExecutionContext back onto EnterpriseSkillScope with all security fields preserved.
 */
export function toEnterpriseSkillScope(ctx: CapabilityExecutionContext): EnterpriseSkillScope {
  return {
    isEnterpriseScope: ctx.isEnterpriseScope,
    userDepartmentId: ctx.departmentId,
    actorId: ctx.actorId,
    actorName: ctx.actorName,
    roleCode: ctx.roleCode,
    maxConfidentialityLevel: ctx.maxConfidentialityLevel,
    readableDepartmentIds: [...ctx.readableDepartmentIds],
    isExternalContractor: ctx.isExternalContractor,
    authContext: ctx.authContext,
    agentId: ctx.agentId,
    agentName: ctx.agentName,
  };
}
