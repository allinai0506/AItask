import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  AbacPolicy, AccessSimulationResult, Agent, AgentOboBoundary, Approval, AuditEvent, ConfidentialityLevel, DelegationScopeType, Department,
  EffectiveAccessReport, Evidence, Execution, PermissionDelegation, Project, ProjectMember, ProjectMemberRole,
  ResourceAclResourceType, RiskAlert, Role, RoleDataScope, Signal, SodConflictViolation, Source, SubAdminScopeSummary, TaskDependency,
  TransactionRecord, User, WorkDiscovery, WorkItem, WorkflowDefinition, WorkflowRun,
} from '../../src/types/domain';
import { HAFlowDatabase, isProductionRuntime } from '../db/database';
import { hashPasswordWithSalt, nowTimestamp, verifyPasswordHash } from '../db/seedBootstrap';
import { readConfiguredSecret } from './runtimeConfig';

export type RoleCode = 'EXECUTIVE' | 'DEPT_LEAD' | 'INTEGRATION_ADMIN' | 'MEMBER';
export type ResourceType =
  | 'workitem' | 'project' | 'signal' | 'execution' | 'discovery' | 'risk'
  | 'connector' | 'workflow' | 'transaction' | 'analytics' | 'audit' | 'organization';
export type DataScopeType = RoleDataScope;
export type PermissionAction =
  | 'workitem:read' | 'workitem:write' | 'workitem:delete' | 'workitem:accept'
  | 'doc:read' | 'doc:write' | 'doc:delete'
  | 'project:read' | 'project:write'
  | 'knowledge:read' | 'knowledge:write' | 'knowledge:delete'
  | 'signal:read' | 'signal:write'
  | 'execution:read' | 'execution:control' | 'agent:execute_standard' | 'agent:execute_high_risk'
  | 'discovery:read' | 'discovery:synthesize' | 'discovery:approve'
  | 'risk:read' | 'risk:scan' | 'risk:manage'
  | 'connector:read' | 'connector:manage'
  | 'workflow:read' | 'workflow:manage' | 'workflow:approve'
  | 'transaction:read'
  | 'analytics:self' | 'analytics:department' | 'analytics:enterprise' | 'data:export'
  | 'audit:read'
  | 'org:manage' | 'role:manage' | 'field:sensitive_read';

export const ALL_PERMISSION_ACTIONS: PermissionAction[] = [
  'workitem:read', 'workitem:write', 'workitem:delete', 'workitem:accept',
  'doc:read', 'doc:write', 'doc:delete',
  'project:read', 'project:write',
  'knowledge:read', 'knowledge:write', 'knowledge:delete',
  'signal:read', 'signal:write',
  'execution:read', 'execution:control', 'agent:execute_standard', 'agent:execute_high_risk',
  'discovery:read', 'discovery:synthesize', 'discovery:approve',
  'risk:read', 'risk:scan', 'risk:manage',
  'connector:read', 'connector:manage',
  'workflow:read', 'workflow:manage', 'workflow:approve',
  'transaction:read',
  'analytics:self', 'analytics:department', 'analytics:enterprise', 'data:export',
  'audit:read',
  'org:manage', 'role:manage', 'field:sensitive_read',
];

export const VALID_PERMISSION_SET = new Set<string>(ALL_PERMISSION_ACTIONS);

export const CONFIDENTIALITY_RANK: Record<ConfidentialityLevel, number> = {
  public: 0,
  confidential: 1,
  top_secret: 2,
};

export const CONFIDENTIALITY_LABELS: Record<ConfidentialityLevel, string> = {
  public: '普通（内部公开）',
  confidential: '机密（部门受控）',
  top_secret: '绝密（核心机密）',
};

const APPROVAL_DELEGATION_PERMS = new Set<PermissionAction>([
  'workitem:read', 'workitem:accept', 'discovery:read', 'discovery:approve',
  'workflow:read', 'workflow:approve', 'agent:execute_high_risk', 'risk:read', 'risk:manage',
]);

const NON_DELEGABLE_GOVERNANCE_PERMS = new Set<PermissionAction>(['org:manage', 'role:manage', 'audit:read']);

export const DATA_SCOPE_LABELS: Record<DataScopeType, string> = {
  enterprise: '全企业数据',
  dept_and_sub: '本部门及下级子部门',
  department: '仅本部门',
  custom_departments: '自定义指定部门',
  project: '仅参与项目 + 本人',
  self: '仅本人数据（同部门互不可见）',
  integration: '仅系统集成管理 + 本人任务协同',
  self_department: '仅本部门只读 + 本人任务执行（严禁跨部门读取）',
};

const RESOURCE_ACTION_MAP: Record<ResourceType, PermissionAction[]> = {
  workitem: ['workitem:read', 'workitem:write', 'workitem:delete', 'workitem:accept', 'doc:read', 'doc:write', 'doc:delete'],
  project: ['project:read', 'project:write', 'knowledge:read', 'knowledge:write', 'knowledge:delete'],
  signal: ['signal:read', 'signal:write'],
  execution: ['execution:read', 'execution:control', 'agent:execute_standard', 'agent:execute_high_risk'],
  discovery: ['discovery:read', 'discovery:synthesize', 'discovery:approve'],
  risk: ['risk:read', 'risk:scan', 'risk:manage'],
  connector: ['connector:read', 'connector:manage'],
  workflow: ['workflow:read', 'workflow:manage', 'workflow:approve'],
  transaction: ['transaction:read'],
  analytics: ['analytics:self', 'analytics:department', 'analytics:enterprise', 'data:export'],
  audit: ['audit:read'],
  organization: ['org:manage', 'role:manage', 'field:sensitive_read'],
};

export interface RoleMatrixEntry {
  roleId?: string;
  roleCode: string;
  roleName: string;
  dataScope: DataScopeType;
  dataScopeLabel: string;
  customDepartmentIds?: string[];
  maxConfidentialityLevel?: ConfidentialityLevel;
  isSystem?: boolean;
  resources: Record<ResourceType, { actions: PermissionAction[]; scopeRule: string }>;
}

const mkRes = (entries: Record<ResourceType, [PermissionAction[], string]>): RoleMatrixEntry['resources'] =>
  Object.fromEntries(Object.entries(entries).map(([k, [actions, scopeRule]]) => [k, { actions, scopeRule }])) as RoleMatrixEntry['resources'];

export const RBAC_POLICY_MATRIX: Record<RoleCode, RoleMatrixEntry> = {
  EXECUTIVE: {
    roleCode: 'EXECUTIVE', roleName: '企业高管', dataScope: 'enterprise', dataScopeLabel: DATA_SCOPE_LABELS.enterprise,
    resources: mkRes({
      workitem: [['workitem:read', 'workitem:write', 'workitem:delete', 'workitem:accept', 'doc:read', 'doc:write', 'doc:delete'], '全企业所有部门工作事项与智能文书'],
      project: [['project:read', 'project:write', 'knowledge:read', 'knowledge:write', 'knowledge:delete'], '全企业所有项目与企业知识库'],
      signal: [['signal:read', 'signal:write'], '全企业收件箱信号'],
      execution: [['execution:read', 'execution:control', 'agent:execute_standard', 'agent:execute_high_risk'], '全企业 Agent 调度、高风险授权及暂停/恢复/重试/接管'],
      discovery: [['discovery:read', 'discovery:synthesize', 'discovery:approve'], '全企业 AI 发现分析与审批立项'],
      risk: [['risk:read', 'risk:scan', 'risk:manage'], '全企业风险扫描、自动催办与干预处置'],
      connector: [['connector:read', 'connector:manage'], '全部企业连接器配置与回写'],
      workflow: [['workflow:read', 'workflow:manage', 'workflow:approve'], '全部低代码工作流编排、运行与审批'],
      transaction: [['transaction:read'], '全部跨系统事务账本与一致性检查'],
      analytics: [['analytics:self', 'analytics:department', 'analytics:enterprise', 'data:export'], '全企业经营看板、全员价值报告与数据导出'],
      audit: [['audit:read'], '全企业不可变审计日志'],
      organization: [['org:manage', 'role:manage', 'field:sensitive_read'], '组织架构治理、角色权限策略配置、敏感字段明文查看与非生产环境基准数据管理'],
    }),
  },
  DEPT_LEAD: {
    roleCode: 'DEPT_LEAD', roleName: '部门负责人', dataScope: 'department', dataScopeLabel: DATA_SCOPE_LABELS.department,
    resources: mkRes({
      workitem: [['workitem:read', 'workitem:write', 'workitem:delete', 'workitem:accept', 'doc:read', 'doc:write', 'doc:delete'], '仅限本部门工作事项与文书（禁止跨部门读写/验收/删除）'],
      project: [['project:read', 'project:write', 'knowledge:read', 'knowledge:write', 'knowledge:delete'], '仅限本部门项目与知识资产（禁止跨部门建项/改状态）'],
      signal: [['signal:read', 'signal:write'], '仅限关联本部门或本人采集的信号'],
      execution: [['execution:read', 'execution:control', 'agent:execute_standard', 'agent:execute_high_risk'], '仅限本部门任务的 Agent 执行、高风险启动与暂停/恢复/重试/接管'],
      discovery: [['discovery:read', 'discovery:synthesize', 'discovery:approve'], '仅限涉及本部门的 AI 工作发现查看与审批'],
      risk: [['risk:read', 'risk:scan', 'risk:manage'], '仅限本部门任务的风险扫描与处置'],
      connector: [[], '禁止访问与配置企业连接器 (403)'],
      workflow: [['workflow:approve'], '仅允许审批指派给 DEPT_LEAD 的人工审批节点，禁止编排运行工作流'],
      transaction: [[], '禁止读取跨系统事务账本 (403)'],
      analytics: [['analytics:self', 'analytics:department', 'data:export'], '仅限本部门效能诊断、本部门成员个人总结与本部门数据导出'],
      audit: [['audit:read'], '仅限本部门相关审计日志'],
      organization: [['field:sensitive_read'], '仅允许查看本部门成员敏感字段，禁止系统级组织与角色管理 (403)'],
    }),
  },
  INTEGRATION_ADMIN: {
    roleCode: 'INTEGRATION_ADMIN', roleName: '系统集成管理员', dataScope: 'integration', dataScopeLabel: DATA_SCOPE_LABELS.integration,
    resources: mkRes({
      workitem: [['workitem:read', 'workitem:write', 'doc:read', 'doc:write'], '仅可读取本部门/本人任务；写操作仅限本人负责或被指派任务，禁止验收与删除'],
      project: [['project:read', 'knowledge:read', 'knowledge:write'], '仅只读查看本部门项目与维护本部门知识，禁止建项/修改项目状态 (403)'],
      signal: [['signal:read', 'signal:write'], '仅限本人采集或本部门信号（不可跨部门转建任务）'],
      execution: [['execution:read', 'agent:execute_standard', 'agent:execute_high_risk'], '仅可读取本部门执行记录，且仅可对本人负责/被指派任务启动 Agent；禁止接管/暂停他人业务执行'],
      discovery: [[], '禁止访问、分析或审批业务 AI 发现 (403)'],
      risk: [['risk:read'], '仅只读查看本部门风险，禁止业务风控扫描与人工处置 (403)'],
      connector: [['connector:read', 'connector:manage'], '授权范围内的连接器诊断、配置、映射测试、状态回写、消息发送与 Webhook 联调'],
      workflow: [['workflow:read', 'workflow:manage', 'workflow:approve'], '低代码工作流编排、发布、暂停/恢复、运行与集成节点审批'],
      transaction: [['transaction:read'], '跨系统事务账本与一致性监控'],
      analytics: [['analytics:self'], '仅限本人个人数据与个人总结（禁止读取他人个人绩效与全企业经营分析）'],
      audit: [['audit:read'], '仅限系统集成类审计日志与本人操作审计'],
      organization: [[], '禁止系统级组织管理、角色策略修改与库重置 (403)'],
    }),
  },
  MEMBER: {
    roleCode: 'MEMBER', roleName: '核心执行成员', dataScope: 'self_department', dataScopeLabel: DATA_SCOPE_LABELS.self_department,
    resources: mkRes({
      workitem: [['workitem:read', 'workitem:write', 'doc:read', 'doc:write'], '仅可读取本部门任务（严禁读取他部门任务）；仅可创建本人负责的本部门任务及修改本人负责/被指派任务'],
      project: [['project:read', 'knowledge:read', 'knowledge:write'], '仅可读取本部门项目（严禁读取他部门项目与写操作）'],
      signal: [['signal:read', 'signal:write'], '仅限本人或本部门信号；转化任务仅限归属本部门与本人'],
      execution: [['execution:read', 'agent:execute_standard'], '仅可读取本部门执行记录（严禁读取他部门执行）；仅可对本人任务执行常规 Agent，禁止高风险启动及暂停/恢复/重试/接管'],
      discovery: [['discovery:read'], '仅只读查看涉及本部门的发现，禁止触发全库分析与审批立项 (403)'],
      risk: [['risk:read'], '仅只读查看本部门任务风险，禁止风控扫描、催办升级与人工处置 (403)'],
      connector: [[], '禁止访问与操作企业连接器 (403)'],
      workflow: [[], '禁止访问、编排、运行或审批低代码工作流 (403)'],
      transaction: [[], '禁止访问跨系统事务账本 (403)'],
      analytics: [['analytics:self'], '仅限本人个人数据与个人总结（严禁读取其他部门或同事个人绩效数据）'],
      audit: [[], '禁止读取审计日志 (403)'],
      organization: [[], '禁止组织管理、角色策略修改与库重置 (403)'],
    }),
  },
};

const flattenRolePermissions = (entry: RoleMatrixEntry): PermissionAction[] =>
  Array.from(new Set(Object.values(entry.resources).flatMap((r) => r.actions)));

export const ROLE_PERMISSION_MATRIX: Record<string, PermissionAction[]> = {
  EXECUTIVE: flattenRolePermissions(RBAC_POLICY_MATRIX.EXECUTIVE),
  DEPT_LEAD: flattenRolePermissions(RBAC_POLICY_MATRIX.DEPT_LEAD),
  INTEGRATION_ADMIN: flattenRolePermissions(RBAC_POLICY_MATRIX.INTEGRATION_ADMIN),
  MEMBER: flattenRolePermissions(RBAC_POLICY_MATRIX.MEMBER),
};

export interface EffectiveRoleBinding {
  role: Role;
  anchorDepartmentId: string;
  anchorDepartmentIds?: string[];
  scopeDepartmentIds?: string[];
  source: 'direct' | 'delegated';
  expiresAt?: string | null;
  delegatorUserId?: string;
  delegatorName?: string;
  delegationId?: string;
  delegationScopeType?: DelegationScopeType;
  effectivePermissions: PermissionAction[];
  effectiveClearance: ConfidentialityLevel;
}

export interface AuthContext {
  user: User;
  role: Role;
  roles: Role[];
  roleBindings?: EffectiveRoleBinding[];
  permissions: PermissionAction[];
  token: string;
}

export function maskEmailAddress(email: string): string {
  const raw = String(email || '').trim();
  const at = raw.indexOf('@');
  if (at <= 0) return '***';
  const local = raw.slice(0, at);
  const domain = raw.slice(at);
  const prefix = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${prefix}***${domain}`;
}

export type LoginResult =
  | { ok: true; token: string; user: User; role: Role; roles: Role[]; permissions: PermissionAction[]; expiresAt: string; passwordMigrated: boolean }
  | {
      ok: false;
      status: number;
      code: 'PASSWORD_REQUIRED' | 'INVALID_CREDENTIALS' | 'AUTH_LOCKED' | 'DEMO_ACCOUNT_DISABLED_IN_PRODUCTION' | 'WEAK_PASSWORD_BLOCKED';
      error: string;
      retryAfterSeconds?: number;
      remainingAttempts?: number;
    };

export interface AuthRuntimeStatus {
  mode: 'production' | 'development' | 'test';
  allowTestAccounts: boolean;
  demoResetAllowed: boolean;
  requiresAdminClaim: boolean;
  sessionTtlMinutes: number;
  sessionIdleMinutes: number;
  demoAccounts?: Array<{ id: string; name: string; email: string; title: string; roleName: string }>;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

const MAX_FAILED_ATTEMPTS = 5;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;
const KNOWN_WEAK_PASSWORDS = new Set(['haflow123', '123456', '12345678', 'password', 'admin123', 'admin', 'qwerty', '11111111', 'haflow@2026']);

export const SESSION_COOKIE_NAME = 'haflow_session';
const SIGNED_TOKEN_PREFIX = 'hf1';
const PROCESS_FALLBACK_SIGNING_KEY = crypto.randomBytes(32);

interface SignedSessionPayload { v: 1; uid: string; iat: number; exp: number; jti: string; }

const hashToken = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (!key) continue;
    try { cookies[key] = decodeURIComponent(val); } catch { cookies[key] = val; }
  }
  return cookies;
}

const isHttpsRequest = (req: Request): boolean =>
  Boolean(req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https');

function appendCookie(req: Request, res: Response, pair: string, extra: string[]) {
  const attrs = [pair, 'Path=/', 'HttpOnly', ...extra, ...(isHttpsRequest(req) ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax'])];
  res.append('Set-Cookie', attrs.join('; '));
}

export const setSessionCookie = (req: Request, res: Response, token: string, ttlMinutes: number): void =>
  appendCookie(req, res, `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`, [`Max-Age=${Math.max(60, Math.floor(ttlMinutes * 60))}`]);

export const clearSessionCookie = (req: Request, res: Response): void =>
  appendCookie(req, res, `${SESSION_COOKIE_NAME}=`, ['Max-Age=0', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT']);

export function extractSessionTokenFromRequest(req: Request): { token: string; source: 'bearer' | 'cookie' | 'none' } {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    const bearer = auth.slice(7).trim();
    if (bearer) return { token: bearer, source: 'bearer' };
  }
  const cookieToken = (parseCookieHeader(req.headers.cookie)[SESSION_COOKIE_NAME] || '').trim();
  return cookieToken ? { token: cookieToken, source: 'cookie' } : { token: '', source: 'none' };
}

function verifyCookieMutationCsrf(req: Request): { ok: true } | { ok: false; error: string } {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return { ok: true };
  const originHeader = String(req.headers.origin || '').trim();
  const expectedHost = String(req.headers['x-forwarded-host'] || req.get('host') || '').split(',')[0].trim().toLowerCase();
  if (originHeader) {
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      return expectedHost && originHost === expectedHost
        ? { ok: true }
        : { ok: false, error: '跨站请求被拒绝：Origin 与服务主机不匹配' };
    } catch {
      return { ok: false, error: '跨站请求被拒绝：非法 Origin 请求头' };
    }
  }
  return String(req.headers['x-requested-with'] || '').trim()
    ? { ok: true }
    : { ok: false, error: '跨站请求被拒绝：Cookie 认证写请求需携带同源 Origin 或 X-Requested-With 请求头' };
}

export const isProductionEnv = (): boolean => isProductionRuntime();

export function validateStrongPassword(password: string, minLength = 8): string | null {
  if (!password || password.length < minLength) return `密码长度至少需要 ${minLength} 位`;
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) return '密码必须同时包含字母和数字';
  if (KNOWN_WEAK_PASSWORDS.has(password.toLowerCase())) return '禁止使用系统默认或常见弱密码';
  return null;
}

export class SecurityService {
  private signingKeyCache: { sig: string; value: { key: Buffer; persistent: boolean } } | null = null;
  private sessionCache = new Map<string, {
    userId: string;
    expiresMs: number;
    lastActiveMs: number;
    lastDbTouchMs: number;
    authCtx: AuthContext;
    rbacVersion: number;
    sessionVersion: number;
    validUntilMs: number;
  }>();
  private dataAccessCache = new WeakMap<AuthContext, {
    rbacVersion: number;
    value: {
      isEnterprise: boolean;
      manageDeptIds: Set<string>;
      readDeptIds: Set<string>;
      allowProjectRead: boolean;
      isStrictSelfOnly: boolean;
      hasIntegrationScope: boolean;
      maxConfidentialityLevel: ConfidentialityLevel;
    };
  }>();
  private policyMatrixCache: { rbacVersion: number; value: RoleMatrixEntry[] } | null = null;
  private subAdminScopeCache: { rbacVersion: number; map: Map<string, SubAdminScopeSummary | null> } = {
    rbacVersion: -1,
    map: new Map(),
  };

  constructor(private readonly db: HAFlowDatabase) {}

  public getNextExpiryMsForUser(userId: string, nowMs = Date.now()): number {
    let earliest = Number.POSITIVE_INFINITY;
    const consider = (iso?: string | null) => {
      if (!iso) return;
      const ms = Date.parse(iso);
      if (Number.isFinite(ms) && ms > nowMs && ms < earliest) earliest = ms;
    };
    const user = this.db.getUsers().find((u) => u.id === userId);
    if (user?.roleGrants) {
      for (const g of user.roleGrants) consider(g.expiresAt);
    }
    for (const del of this.db.getDelegations({ userId })) {
      if (del.status === 'active') {
        consider(del.startsAt);
        consider(del.expiresAt);
      }
    }
    for (const acl of this.db.getResourceAccessRules()) {
      consider(acl.expiresAt);
    }
    return earliest;
  }

  private resolveSessionSigningKey(): { key: Buffer; persistent: boolean } {
    const explicit = readConfiguredSecret('SESSION_SECRET');
    const adminPass = explicit ? '' : readConfiguredSecret('ADMIN_INITIAL_PASSWORD');
    const sig = `${explicit}\0${adminPass}`;
    if (this.signingKeyCache && this.signingKeyCache.sig === sig) {
      return this.signingKeyCache.value;
    }
    let value: { key: Buffer; persistent: boolean };
    if (explicit) {
      value = { key: crypto.createHmac('sha256', 'haflow-session-v1-secret').update(explicit).digest(), persistent: true };
    } else if (adminPass && adminPass.length >= 12) {
      value = { key: crypto.createHmac('sha256', 'haflow-session-v1-admin-derived').update(adminPass).digest(), persistent: true };
    } else {
      value = { key: PROCESS_FALLBACK_SIGNING_KEY, persistent: false };
    }
    this.signingKeyCache = { sig, value };
    return value;
  }

  private issueSignedSessionToken(userId: string, iat: number, exp: number): string {
    const payload: SignedSessionPayload = { v: 1, uid: userId, iat, exp, jti: crypto.randomBytes(16).toString('hex') };
    const signingInput = `${SIGNED_TOKEN_PREFIX}.${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}`;
    const sigB64 = crypto.createHmac('sha256', this.resolveSessionSigningKey().key).update(signingInput).digest('base64url');
    return `${signingInput}.${sigB64}`;
  }

  private verifySignedSessionToken(token: string, nowMs: number): SignedSessionPayload | null {
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== SIGNED_TOKEN_PREFIX || !parts[1] || !parts[2]) return null;
    const signingInput = `${SIGNED_TOKEN_PREFIX}.${parts[1]}`;
    const expectedSig = crypto.createHmac('sha256', this.resolveSessionSigningKey().key).update(signingInput).digest();
    let providedSig: Buffer;
    try { providedSig = Buffer.from(parts[2], 'base64url'); } catch { return null; }
    if (providedSig.length !== expectedSig.length || !crypto.timingSafeEqual(providedSig, expectedSig)) return null;
    try {
      const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Partial<SignedSessionPayload>;
      if (p.v !== 1 || typeof p.uid !== 'string' || !p.uid || typeof p.iat !== 'number' || !Number.isFinite(p.iat)
        || typeof p.exp !== 'number' || !Number.isFinite(p.exp) || typeof p.jti !== 'string' || !p.jti) return null;
      if (p.exp < nowMs || p.iat > nowMs + 60_000) return null;
      return p as SignedSessionPayload;
    } catch { return null; }
  }

  public getSessionTtlMinutes(): number {
    const raw = Number(process.env.SESSION_TTL_MINUTES);
    return Number.isFinite(raw) && raw >= 5 ? raw : 480;
  }

  public getSessionIdleMinutes(): number {
    const raw = Number(process.env.SESSION_IDLE_MINUTES);
    return Number.isFinite(raw) && raw >= 5 ? raw : 120;
  }

  public getAuthRuntimeStatus(): AuthRuntimeStatus {
    const isProd = isProductionEnv();
    const mode = isProd ? 'production' : process.env.NODE_ENV === 'test' ? 'test' : 'development';
    const admin = this.db.getUserWithPasswordByIdOrEmail('usr-shen');
    const envAdminPass = (process.env.ADMIN_INITIAL_PASSWORD || '').trim();
    const status: AuthRuntimeStatus = {
      mode, allowTestAccounts: !isProd, demoResetAllowed: !isProd,
      requiresAdminClaim: Boolean(isProd && !envAdminPass && admin && (!admin.passwordHash || admin.mustChangePassword)),
      sessionTtlMinutes: this.getSessionTtlMinutes(), sessionIdleMinutes: this.getSessionIdleMinutes(),
    };
    if (!isProd) {
      const roles = this.db.getRoles();
      const users = this.db.getUsers();
      status.demoAccounts = ['usr-shen', 'usr-lin', 'usr-chen', 'usr-he']
        .map((id) => users.find((u) => u.id === id))
        .filter((u): u is User => Boolean(u))
        .map((u) => ({ id: u.id, name: u.name, email: u.email, title: u.title, roleName: roles.find((r) => r.id === u.roleId)?.name || '成员' }));
    }
    return status;
  }

  public recordAudit(entry: Omit<AuditEvent, 'id' | 'timestamp'>): AuditEvent {
    const result: '成功' | '拒绝' | '失败' = entry.result === '拒绝' || entry.result === '失败' ? entry.result : '成功';
    return this.db.insertAuditLog({
      ...entry,
      id: `AUD-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      timestamp: nowTimestamp(),
      actorId: String(entry.actorId || 'system').trim() || 'system',
      actorName: String(entry.actorName || '系统').trim() || '系统',
      entityId: String(entry.entityId || 'SYSTEM').trim() || 'SYSTEM',
      action: String(entry.action || '未命名操作').trim() || '未命名操作',
      result,
      detail: String(entry.detail || entry.action || '操作已记录').trim() || '操作已记录',
    });
  }

  private getAttemptRecord(key: string) {
    const row = this.db.db.prepare('SELECT failed_count, first_failed_at_ms, locked_until_ms FROM auth_login_attempts WHERE attempt_key = ?').get(key) as
      | { failed_count: number; first_failed_at_ms: number; locked_until_ms: number } | undefined;
    return row ? { failedCount: Number(row.failed_count), firstFailedAtMs: Number(row.first_failed_at_ms), lockedUntilMs: Number(row.locked_until_ms) } : null;
  }

  private recordFailedAttempt(key: string, nowMs: number) {
    const ex = this.getAttemptRecord(key);
    const inWin = Boolean(ex && nowMs - ex.firstFailedAtMs <= ATTEMPT_WINDOW_MS);
    const failedCount = inWin ? ex!.failedCount + 1 : 1;
    const firstFailedAtMs = inWin ? ex!.firstFailedAtMs : nowMs;
    const lockedUntilMs = failedCount >= MAX_FAILED_ATTEMPTS ? nowMs + LOCKOUT_DURATION_MS : 0;
    this.db.db.prepare('INSERT OR REPLACE INTO auth_login_attempts (attempt_key, failed_count, first_failed_at_ms, locked_until_ms) VALUES (?, ?, ?, ?)')
      .run(key, failedCount, firstFailedAtMs, lockedUntilMs);
    return { failedCount, lockedUntilMs };
  }

  private clearFailedAttempts(key: string) {
    this.db.db.prepare('DELETE FROM auth_login_attempts WHERE attempt_key = ?').run(key);
  }

  public resolveRoleClearance(role: Role): ConfidentialityLevel {
    if (role.maxConfidentialityLevel === 'top_secret' || role.maxConfidentialityLevel === 'confidential' || role.maxConfidentialityLevel === 'public') {
      return role.maxConfidentialityLevel;
    }
    if (role.code === 'EXECUTIVE') return 'top_secret';
    if (role.code === 'MEMBER') return 'public';
    return 'confidential';
  }

  public resolveDirectRolesForUser(user: User, allRoles?: Role[], nowMs = Date.now()): {
    activeBindings: EffectiveRoleBinding[];
    expiredGrants: Array<{ roleId: string; roleName: string; expiresAt: string }>;
  } {
    const roles = allRoles || this.db.getRoles();
    const roleMap = new Map(roles.map((r) => [r.id, r]));
    const grants = user.roleGrants && user.roleGrants.length > 0
      ? user.roleGrants
      : (this.db.getUserRoleGrantsMap(nowMs).get(user.id) || [{ roleId: user.roleId, expiresAt: null, expired: false }]);

    const activeBindings: EffectiveRoleBinding[] = [];
    const expiredGrants: Array<{ roleId: string; roleName: string; expiresAt: string }> = [];
    const seen = new Set<string>();

    const userAnchorDepts = Array.from(
      new Set([user.departmentId, ...(user.secondaryDepartmentIds || [])].map((d) => String(d || '').trim()).filter(Boolean))
    );

    for (const g of grants) {
      if (!g.roleId || seen.has(g.roleId)) continue;
      seen.add(g.roleId);
      const role = roleMap.get(g.roleId);
      if (!role) continue;
      const expMs = g.expiresAt ? Date.parse(g.expiresAt) : NaN;
      if (g.expiresAt && Number.isFinite(expMs) && expMs <= nowMs) {
        expiredGrants.push({ roleId: role.id, roleName: role.name, expiresAt: g.expiresAt });
        continue;
      }
      const scopeDepartmentIds = Array.isArray(g.scopeDepartmentIds)
        ? Array.from(new Set(g.scopeDepartmentIds.map((d) => String(d || '').trim()).filter(Boolean)))
        : [];
      activeBindings.push({
        role,
        anchorDepartmentId: user.departmentId,
        anchorDepartmentIds: userAnchorDepts,
        scopeDepartmentIds,
        source: 'direct',
        expiresAt: g.expiresAt ?? null,
        effectivePermissions: this.resolvePermissionsForRole(role),
        effectiveClearance: this.resolveRoleClearance(role),
      });
    }

    // Fail-closed fallback if user has a primary roleId without an explicit grant row
    if (activeBindings.length === 0 && expiredGrants.length === 0) {
      const fallbackRole = roleMap.get(user.roleId) || roles[0];
      if (fallbackRole) {
        activeBindings.push({
          role: fallbackRole,
          anchorDepartmentId: user.departmentId,
          anchorDepartmentIds: userAnchorDepts,
          scopeDepartmentIds: [],
          source: 'direct',
          expiresAt: null,
          effectivePermissions: this.resolvePermissionsForRole(fallbackRole),
          effectiveClearance: this.resolveRoleClearance(fallbackRole),
        });
      }
    }

    return { activeBindings, expiredGrants };
  }

  public resolveEffectiveBindingsForUser(user: User, allRoles?: Role[], nowMs = Date.now()): {
    bindings: EffectiveRoleBinding[];
    expiredGrants: Array<{ roleId: string; roleName: string; expiresAt: string }>;
    incomingDelegations: Array<{ delegation: PermissionDelegation; delegator: User; role?: Role }>;
  } {
    const roles = allRoles || this.db.getRoles();
    const { activeBindings, expiredGrants } = this.resolveDirectRolesForUser(user, roles, nowMs);
    const bindings: EffectiveRoleBinding[] = [...activeBindings];
    const incomingDelegations: Array<{ delegation: PermissionDelegation; delegator: User; role?: Role }> = [];

    // 1-hop non-transitive active delegations
    const rawDelegations = this.db.getActiveDelegationsForDelegate(user.id, nowMs);
    if (rawDelegations.length > 0) {
      const allUsers = this.db.getUsers();
      const userMap = new Map(allUsers.map((u) => [u.id, u]));
      for (const del of rawDelegations) {
        if (del.delegatorUserId === user.id) continue;
        const delegator = userMap.get(del.delegatorUserId);
        if (!delegator || !delegator.active) continue;

        // Strictly 1-hop: compute delegator's DIRECT active bindings only
        const delegatorDirect = this.resolveDirectRolesForUser(delegator, roles, nowMs).activeBindings;
        if (delegatorDirect.length === 0) continue;
        const delegatorAnchorDepts = Array.from(
          new Set([delegator.departmentId, ...(delegator.secondaryDepartmentIds || [])].map((d) => String(d || '').trim()).filter(Boolean))
        );

        if (del.scopeType === 'role_permissions' && del.roleId) {
          const matched = delegatorDirect.find((b) => b.role.id === del.roleId);
          if (!matched) continue;
          const grantedPerms = matched.effectivePermissions.filter((p) => !NON_DELEGABLE_GOVERNANCE_PERMS.has(p));
          incomingDelegations.push({ delegation: del, delegator, role: matched.role });
          bindings.push({
            role: matched.role,
            anchorDepartmentId: delegator.departmentId,
            anchorDepartmentIds: delegatorAnchorDepts,
            scopeDepartmentIds: matched.scopeDepartmentIds || [],
            source: 'delegated',
            expiresAt: del.expiresAt,
            delegatorUserId: delegator.id,
            delegatorName: delegator.name,
            delegationId: del.id,
            delegationScopeType: del.scopeType,
            effectivePermissions: grantedPerms,
            effectiveClearance: matched.effectiveClearance === 'top_secret' ? 'confidential' : matched.effectiveClearance,
          });
        } else {
          const delegatorPerms = new Set<PermissionAction>();
          let highestClearance: ConfidentialityLevel = 'public';
          for (const b of delegatorDirect) {
            for (const p of b.effectivePermissions) delegatorPerms.add(p);
            if (CONFIDENTIALITY_RANK[b.effectiveClearance] > CONFIDENTIALITY_RANK[highestClearance]) {
              highestClearance = b.effectiveClearance;
            }
          }
          const filteredPerms = Array.from(delegatorPerms).filter((p) => {
            if (NON_DELEGABLE_GOVERNANCE_PERMS.has(p)) return false;
            if (del.scopeType === 'all_approvals') return APPROVAL_DELEGATION_PERMS.has(p);
            return true;
          });
          const primaryDelegatorRole = delegatorDirect[0].role;
          const delegatedRoleView: Role = {
            ...primaryDelegatorRole,
            name: `${primaryDelegatorRole.name}（代理）`,
          };
          incomingDelegations.push({ delegation: del, delegator, role: primaryDelegatorRole });
          bindings.push({
            role: delegatedRoleView,
            anchorDepartmentId: delegator.departmentId,
            anchorDepartmentIds: delegatorAnchorDepts,
            scopeDepartmentIds: delegatorDirect[0].scopeDepartmentIds || [],
            source: 'delegated',
            expiresAt: del.expiresAt,
            delegatorUserId: delegator.id,
            delegatorName: delegator.name,
            delegationId: del.id,
            delegationScopeType: del.scopeType,
            effectivePermissions: filteredPerms,
            effectiveClearance: highestClearance === 'top_secret' ? 'confidential' : highestClearance,
          });
        }
      }
    }

    // If all direct grants expired and no delegations exist, provide an inert fail-closed placeholder
    if (bindings.length === 0) {
      const expiredPlaceholder: Role = {
        id: 'role-expired-fallback',
        name: '临时权限已过期（最小受限）',
        code: 'EXPIRED_LOCKED',
        permissions: [],
        canApproveHighRiskAgent: false,
        canApproveDiscovery: false,
        description: '该账号临时角色均已到期，当前无业务操作权限',
        dataScope: 'self',
        dataScopeLabel: DATA_SCOPE_LABELS.self,
        maxConfidentialityLevel: 'public',
        isSystem: false,
      };
      bindings.push({
        role: expiredPlaceholder,
        anchorDepartmentId: user.departmentId,
        anchorDepartmentIds: [user.departmentId],
        scopeDepartmentIds: [],
        source: 'direct',
        expiresAt: null,
        effectivePermissions: [],
        effectiveClearance: 'public',
      });
    }

    return { bindings, expiredGrants, incomingDelegations };
  }

  public resolveRolesForUser(user: User, allRoles?: Role[], nowMs = Date.now()): Role[] {
    return this.resolveEffectiveBindingsForUser(user, allRoles, nowMs).bindings.map((b) => b.role);
  }

  public resolvePermissionsForRoles(roles: Role[]): PermissionAction[] {
    const merged = new Set<PermissionAction>();
    for (const r of roles) {
      for (const p of this.resolvePermissionsForRole(r)) merged.add(p);
    }
    return Array.from(merged);
  }

  public buildAuthContextForUser(user: User, token: string, nowMs = Date.now()): AuthContext | null {
    const { bindings } = this.resolveEffectiveBindingsForUser(user, undefined, nowMs);
    if (bindings.length === 0) return null;
    const permSet = new Set<PermissionAction>();
    for (const b of bindings) {
      for (const p of b.effectivePermissions) permSet.add(p);
    }
    const roles = bindings.map((b) => b.role);
    return {
      user,
      role: roles[0],
      roles,
      roleBindings: bindings,
      permissions: Array.from(permSet),
      token,
    };
  }

  private issueSessionRow(user: User, nowMs = Date.now()) {
    const ctx = this.buildAuthContextForUser(user, '', nowMs)!;
    const expiresMs = nowMs + this.getSessionTtlMinutes() * 60 * 1000;
    const token = this.issueSignedSessionToken(user.id, nowMs, expiresMs);
    const createdAtIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(expiresMs).toISOString();
    this.db.db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_active_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)')
      .run(hashToken(token), user.id, createdAtIso, expiresAt, createdAtIso);
    return { token, role: ctx.role, roles: ctx.roles, permissions: ctx.permissions, expiresAt };
  }

  public login(identifier: string, password?: string, clientIp = 'unknown'): LoginResult {
    const normalizedId = String(identifier || '').trim();
    const rawPassword = typeof password === 'string' ? password : '';
    if (!normalizedId || !rawPassword) {
      this.recordAudit({
        actorType: 'human', actorId: normalizedId || 'anonymous', actorName: normalizedId || '匿名访问者',
        category: '权限变更', entityType: 'Auth', entityId: normalizedId || 'LOGIN',
        action: '缺少密码的登录尝试被拒绝', result: '拒绝',
        detail: `来源 ${clientIp} 尝试使用账号「${normalizedId || '空'}」免密登录，已被服务端拦截。`,
      });
      return { ok: false, status: 400, code: 'PASSWORD_REQUIRED', error: '请输入企业账号（邮箱或工号）与登录密码，系统禁止仅凭用户 ID 免密登录' };
    }

    const nowMs = Date.now();
    const attemptKey = `id:${normalizedId.toLowerCase()}`;
    const existing = this.getAttemptRecord(attemptKey);
    if (existing && existing.lockedUntilMs > nowMs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((existing.lockedUntilMs - nowMs) / 1000));
      this.recordAudit({
        actorType: 'human', actorId: normalizedId, actorName: normalizedId, category: '权限变更',
        entityType: 'Auth', entityId: normalizedId, action: '账号锁定拦截登录尝试', result: '拒绝',
        detail: `账号 ${normalizedId}（来源 ${clientIp}）处于失败锁定窗口内，剩余 ${retryAfterSeconds} 秒。`,
      });
      return {
        ok: false, status: 429, code: 'AUTH_LOCKED', retryAfterSeconds,
        error: `登录失败次数过多，该账号已临时锁定，请 ${Math.ceil(retryAfterSeconds / 60)} 分钟后再试`,
      };
    }

    const found = this.db.getUserWithPasswordByIdOrEmail(normalizedId);
    if (!found || !found.active) {
      const fail = this.recordFailedAttempt(attemptKey, nowMs);
      const remaining = Math.max(0, MAX_FAILED_ATTEMPTS - fail.failedCount);
      const locked = fail.lockedUntilMs > nowMs;
      return {
        ok: false, status: locked ? 429 : 401, code: locked ? 'AUTH_LOCKED' : 'INVALID_CREDENTIALS',
        error: locked ? '连续登录失败次数过多，已触发 15 分钟安全锁定' : `账号或密码错误（剩余 ${remaining} 次尝试机会）`,
        remainingAttempts: remaining,
      };
    }

    if (isProductionEnv()) {
      const envAdminPass = (process.env.ADMIN_INITIAL_PASSWORD || '').trim();
      const usingEnvAdmin = found.id === 'usr-shen' && envAdminPass.length >= 12
        && rawPassword.length === envAdminPass.length
        && crypto.timingSafeEqual(Buffer.from(rawPassword, 'utf8'), Buffer.from(envAdminPass, 'utf8'));
      if (usingEnvAdmin) {
        this.db.updateUserPasswordHash(found.id, hashPasswordWithSalt(envAdminPass), { clearDemoFlags: true });
        found.passwordHash = this.db.getUserWithPasswordByIdOrEmail(found.id)!.passwordHash;
        found.isDemoAccount = false;
        found.mustChangePassword = false;
      } else if (found.isDemoAccount || !found.passwordHash) {
        this.recordAudit({
          actorType: 'human', actorId: found.id, actorName: found.name, category: '权限变更',
          entityType: 'Auth', entityId: found.id, action: '生产环境拦截测试/未初始化账号登录', result: '拒绝',
          detail: `生产环境拒绝演示账号 ${found.email} 登录；需通过 ADMIN_INITIAL_PASSWORD 或首次管理员强密码认领启用正式账号。`,
        });
        return {
          ok: false, status: 403, code: 'DEMO_ACCOUNT_DISABLED_IN_PRODUCTION',
          error: '生产环境禁止使用测试演示账号或默认弱密码登录，请使用正式强密码账号或先完成管理员首次密码设置',
        };
      } else if (KNOWN_WEAK_PASSWORDS.has(rawPassword.toLowerCase())) {
        return { ok: false, status: 403, code: 'WEAK_PASSWORD_BLOCKED', error: '生产环境禁止使用默认弱密码登录，请先重置为高强度密码' };
      }
    }

    const verified = verifyPasswordHash(rawPassword, found.passwordHash);
    if (!verified.valid) {
      const fail = this.recordFailedAttempt(attemptKey, nowMs);
      const remaining = Math.max(0, MAX_FAILED_ATTEMPTS - fail.failedCount);
      const locked = fail.lockedUntilMs > nowMs;
      this.recordAudit({
        actorType: 'human', actorId: found.id, actorName: found.name, category: '权限变更',
        entityType: 'Auth', entityId: found.id, action: locked ? '连续登录失败触发账号锁定' : '密码校验失败', result: '拒绝',
        detail: `${found.email}（来源 ${clientIp}）登录密码错误，当前窗口失败 ${fail.failedCount}/${MAX_FAILED_ATTEMPTS} 次。`,
      });
      return {
        ok: false, status: locked ? 429 : 401, code: locked ? 'AUTH_LOCKED' : 'INVALID_CREDENTIALS',
        error: locked ? '连续 5 次密码错误，该账号已临时锁定 15 分钟' : `账号或密码错误（剩余 ${remaining} 次尝试机会）`,
        remainingAttempts: remaining, retryAfterSeconds: locked ? Math.ceil(LOCKOUT_DURATION_MS / 1000) : undefined,
      };
    }

    this.clearFailedAttempts(attemptKey);
    let passwordMigrated = false;
    if (verified.needsMigration) {
      this.db.updateUserPasswordHash(found.id, hashPasswordWithSalt(rawPassword));
      passwordMigrated = true;
      this.recordAudit({
        actorType: 'system', actorId: 'auth-migrator', actorName: '身份认证服务', category: '权限变更',
        entityType: 'Auth', entityId: found.id, action: '旧版密码哈希自动迁移至独立随机盐', result: '成功',
        detail: `用户 ${found.email} 登录校验通过，密码摘要已平滑升级为独立随机盐 scrypt 哈希。`,
      });
    }

    const { passwordHash: _p, isDemoAccount: _d, mustChangePassword: _m, ...safeUser } = found;
    const { token, role, roles, permissions, expiresAt } = this.issueSessionRow(safeUser, nowMs);
    this.recordAudit({
      actorType: 'human', actorId: safeUser.id, actorName: safeUser.name, category: '权限变更',
      entityType: 'Auth', entityId: safeUser.id, action: '密码认证登录签发服务端会话', result: '成功',
      detail: `${safeUser.name}（${roles.map((r) => r.name).join(' + ')}，来源 ${clientIp}）通过服务端密码校验并建立会话（有效期至 ${expiresAt.slice(0, 19).replace('T', ' ')}）。`,
    });
    return { ok: true, token, user: safeUser, role, roles, permissions, expiresAt, passwordMigrated };
  }

  public createSessionForUser(user: User, options?: { authMethod?: string; clientIp?: string; detail?: string }):
    | { ok: true; token: string; user: User; role: Role; roles: Role[]; permissions: PermissionAction[]; expiresAt: string }
    | { ok: false; status: number; code: 'USER_INACTIVE'; error: string } {
    if (!user.active) return { ok: false, status: 403, code: 'USER_INACTIVE', error: '账号已停用，无法签发服务端会话' };
    const { token, role, roles, permissions, expiresAt } = this.issueSessionRow(user);
    const clientIp = options?.clientIp || 'unknown';
    this.recordAudit({
      actorType: 'human', actorId: user.id, actorName: user.name, category: '权限变更',
      entityType: 'Auth', entityId: user.id, action: options?.authMethod || '企业单点登录签发服务端会话', result: '成功',
      detail: options?.detail || `${user.name}（${roles.map((r) => r.name).join(' + ')}，来源 ${clientIp}）通过企业 OAuth2 校验并建立服务端会话（有效期至 ${expiresAt.slice(0, 19).replace('T', ' ')}）。`,
    });
    return { ok: true, token, user, role, roles, permissions, expiresAt };
  }

  public logout(token: string, actor?: { id: string; name: string }): boolean {
    if (!token) return false;
    const tokenHash = hashToken(token);
    this.sessionCache.delete(tokenHash);
    const revokedAt = new Date().toISOString();
    const info = this.db.db.prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL').run(revokedAt, tokenHash);
    let revoked = Number(info.changes || 0) > 0;
    if (!revoked) {
      const signed = this.verifySignedSessionToken(token, Date.now());
      if (signed && this.db.getUsers().some((u) => u.id === signed.uid)) {
        this.db.db.prepare('INSERT OR REPLACE INTO sessions (token_hash, user_id, created_at, expires_at, last_active_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(tokenHash, signed.uid, new Date(signed.iat).toISOString(), new Date(signed.exp).toISOString(), revokedAt, revokedAt);
        revoked = true;
      }
    }
    if (actor) {
      this.recordAudit({
        actorType: 'human', actorId: actor.id, actorName: actor.name, category: '权限变更',
        entityType: 'Auth', entityId: actor.id, action: '用户主动退出登录', result: '成功',
        detail: `${actor.name} 已主动注销服务端会话，原令牌立即失效。`,
      });
    }
    return revoked;
  }

  public revokeAllSessionsForUser(userId: string, exceptToken?: string) {
    const exceptHash = exceptToken ? hashToken(exceptToken) : null;
    for (const [k, v] of this.sessionCache.entries()) {
      if (v.userId === userId && k !== exceptHash) this.sessionCache.delete(k);
    }
    const revokedAt = new Date().toISOString();
    if (exceptToken) {
      this.db.db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND token_hash != ? AND revoked_at IS NULL')
        .run(revokedAt, userId, exceptHash!);
    } else {
      this.db.db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(revokedAt, userId);
    }
  }

  public changePassword(params: { userId: string; currentPassword: string; newPassword: string; currentToken?: string }):
    | { ok: true } | { ok: false; status: number; error: string } {
    const found = this.db.getUserWithPasswordByIdOrEmail(params.userId);
    if (!found || !found.active) return { ok: false, status: 404, error: '未找到用户账号' };
    if (!verifyPasswordHash(params.currentPassword, found.passwordHash).valid) {
      this.recordAudit({
        actorType: 'human', actorId: found.id, actorName: found.name, category: '权限变更',
        entityType: 'Auth', entityId: found.id, action: '修改密码失败（原密码校验未通过）', result: '拒绝',
        detail: `${found.name} 尝试修改登录密码，但原密码校验失败，已拒绝。`,
      });
      return { ok: false, status: 401, error: '当前密码不正确' };
    }
    const strengthErr = validateStrongPassword(params.newPassword, isProductionEnv() ? 12 : 8);
    if (strengthErr) {
      this.recordAudit({
        actorType: 'human', actorId: found.id, actorName: found.name, category: '权限变更',
        entityType: 'Auth', entityId: found.id, action: '修改密码失败（新密码强度不达标）', result: '拒绝',
        detail: `${found.name} 提交的新密码未通过安全策略校验：${strengthErr}`,
      });
      return { ok: false, status: 400, error: strengthErr };
    }
    this.db.updateUserPasswordHash(found.id, hashPasswordWithSalt(params.newPassword), { clearDemoFlags: true });
    this.revokeAllSessionsForUser(found.id, params.currentToken);
    this.recordAudit({
      actorType: 'human', actorId: found.id, actorName: found.name, category: '权限变更',
      entityType: 'Auth', entityId: found.id, action: '修改登录密码并轮换随机盐', result: '成功',
      detail: `${found.name} 已修改密码并注销其他终端的历史会话。`,
    });
    return { ok: true };
  }

  public claimProductionAdmin(newPassword: string): { ok: true; adminEmail: string } | { ok: false; status: number; error: string } {
    if (!isProductionEnv()) return { ok: false, status: 400, error: '仅生产环境首次初始化时允许执行管理员认领' };
    if ((process.env.ADMIN_INITIAL_PASSWORD || '').trim()) {
      return { ok: false, status: 403, error: '已通过环境变量 ADMIN_INITIAL_PASSWORD 配置管理员密码，认领入口已锁定' };
    }
    const admin = this.db.getUserWithPasswordByIdOrEmail('usr-shen');
    if (!admin) return { ok: false, status: 404, error: '未找到系统管理员账号' };
    if (admin.passwordHash && !admin.mustChangePassword && !admin.isDemoAccount) {
      return { ok: false, status: 403, error: '系统管理员密码已完成首次设置，认领入口已永久锁定' };
    }
    const strengthErr = validateStrongPassword(newPassword, 12);
    if (strengthErr) return { ok: false, status: 400, error: `管理员强密码不符合要求：${strengthErr}` };
    this.db.updateUserPasswordHash(admin.id, hashPasswordWithSalt(newPassword), { clearDemoFlags: true });
    this.recordAudit({
      actorType: 'human', actorId: admin.id, actorName: admin.name, category: '权限变更',
      entityType: 'Auth', entityId: admin.id, action: '生产环境首次认领并设置管理员强密码', result: '成功',
      detail: `管理员 ${admin.email} 已完成生产环境首次强密码设置，认领入口现已锁定。`,
    });
    return { ok: true, adminEmail: admin.email };
  }

  public resolveSession(token: string): AuthContext | null {
    if (!token) return null;
    const nowMs = Date.now();
    const tokenHash = hashToken(token);
    const idleLimitMs = this.getSessionIdleMinutes() * 60 * 1000;
    const cached = this.sessionCache.get(tokenHash);
    if (
      cached &&
      cached.rbacVersion === this.db.rbacVersion &&
      cached.sessionVersion === this.db.sessionVersion &&
      nowMs < cached.validUntilMs
    ) {
      const expired = !Number.isFinite(cached.expiresMs) || cached.expiresMs < nowMs;
      const idle = Number.isFinite(cached.lastActiveMs) && nowMs - cached.lastActiveMs > idleLimitMs;
      if (expired || idle) {
        this.sessionCache.delete(tokenHash);
        this.db.db.prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ?').run(new Date(nowMs).toISOString(), tokenHash);
        return null;
      }
      cached.lastActiveMs = nowMs;
      if (nowMs - cached.lastDbTouchMs > 60_000) {
        cached.lastDbTouchMs = nowMs;
        this.db.db.prepare('/* haflow:heartbeat */ UPDATE sessions SET last_active_at = ? WHERE token_hash = ?').run(new Date(nowMs).toISOString(), tokenHash);
      }
      return cached.authCtx;
    }

    const sess = this.db.db.prepare('SELECT user_id, created_at, expires_at, last_active_at, revoked_at FROM sessions WHERE token_hash = ?').get(tokenHash) as
      | { user_id: string; created_at: string; expires_at: string; last_active_at: string | null; revoked_at: string | null } | undefined;

    let userId: string;
    let expiresMs: number;
    let lastActiveMs: number;
    if (sess) {
      if (sess.revoked_at) {
        this.sessionCache.delete(tokenHash);
        return null;
      }
      expiresMs = new Date(sess.expires_at).getTime();
      lastActiveMs = new Date(sess.last_active_at || sess.created_at).getTime();
      const expired = !Number.isFinite(expiresMs) || expiresMs < nowMs;
      const idle = Number.isFinite(lastActiveMs) && nowMs - lastActiveMs > idleLimitMs;
      if (expired || idle) {
        this.sessionCache.delete(tokenHash);
        this.db.db.prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ?').run(new Date(nowMs).toISOString(), tokenHash);
        return null;
      }
      if (!Number.isFinite(lastActiveMs) || nowMs - lastActiveMs > 60_000) {
        this.db.db.prepare('/* haflow:heartbeat */ UPDATE sessions SET last_active_at = ? WHERE token_hash = ?').run(new Date(nowMs).toISOString(), tokenHash);
        lastActiveMs = nowMs;
      }
      userId = sess.user_id;
    } else {
      const signed = this.verifySignedSessionToken(token, nowMs);
      if (!signed) return null;
      userId = signed.uid;
      expiresMs = signed.exp;
      lastActiveMs = nowMs;
      if (!this.db.getUsers().some((u) => u.id === userId && u.active)) return null;
      this.db.db.prepare('INSERT OR IGNORE INTO sessions (token_hash, user_id, created_at, expires_at, last_active_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)')
        .run(tokenHash, userId, new Date(signed.iat).toISOString(), new Date(signed.exp).toISOString(), new Date(nowMs).toISOString());
    }

    const user = this.db.getUsers().find((u) => u.id === userId && u.active);
    if (!user) return null;
    const authCtx = this.buildAuthContextForUser(user, token, nowMs);
    if (!authCtx) return null;

    if (this.sessionCache.size >= 256) this.sessionCache.clear();
    this.sessionCache.set(tokenHash, {
      userId,
      expiresMs,
      lastActiveMs: nowMs,
      lastDbTouchMs: lastActiveMs,
      authCtx,
      rbacVersion: this.db.rbacVersion,
      sessionVersion: this.db.sessionVersion,
      validUntilMs: Math.min(expiresMs, this.getNextExpiryMsForUser(userId, nowMs)),
    });
    return authCtx;
  }

  public resolvePermissionsForRole(role: Role): PermissionAction[] {
    const validFromDb = Array.from(
      new Set((role.permissions || []).filter((p): p is PermissionAction => VALID_PERMISSION_SET.has(p)))
    );
    if (validFromDb.length > 0) {
      if (role.code === 'EXECUTIVE') {
        if (!validFromDb.includes('org:manage')) validFromDb.push('org:manage');
        if (!validFromDb.includes('role:manage')) validFromDb.push('role:manage');
      }
      return validFromDb;
    }
    if (role.isSystem !== false && ROLE_PERMISSION_MATRIX[role.code]) {
      return ROLE_PERMISSION_MATRIX[role.code];
    }
    return [];
  }

  public resolveDataScopeForRole(role: Role): DataScopeType {
    if (role.dataScope && DATA_SCOPE_LABELS[role.dataScope]) return role.dataScope;
    return RBAC_POLICY_MATRIX[role.code as RoleCode]?.dataScope || 'self_department';
  }

  public buildRoleMatrixEntry(role: Role): RoleMatrixEntry {
    const perms = new Set(this.resolvePermissionsForRole(role));
    const scope = this.resolveDataScopeForRole(role);
    const scopeLabel = role.dataScopeLabel || DATA_SCOPE_LABELS[scope];
    const customDeptIds = role.customDepartmentIds || [];
    const maxClearance = this.resolveRoleClearance(role);
    const builtinDef = role.isSystem !== false ? RBAC_POLICY_MATRIX[role.code as RoleCode] : undefined;
    const isUneditedBuiltin = Boolean(
      builtinDef &&
      scope === builtinDef.dataScope &&
      ROLE_PERMISSION_MATRIX[role.code]?.length === perms.size &&
      ROLE_PERMISSION_MATRIX[role.code].every((p) => perms.has(p))
    );
    if (isUneditedBuiltin && builtinDef) {
      return {
        ...builtinDef,
        roleId: role.id,
        roleName: role.name,
        customDepartmentIds: customDeptIds,
        maxConfidentialityLevel: maxClearance,
        isSystem: true,
      };
    }
    const resources = Object.fromEntries(
      (Object.entries(RESOURCE_ACTION_MAP) as Array<[ResourceType, PermissionAction[]]>).map(([k, acts]) => {
        const granted = acts.filter((a) => perms.has(a));
        const customSuffix = scope === 'custom_departments' && customDeptIds.length > 0 ? ` · ${customDeptIds.length} 个部门` : '';
        return [
          k,
          {
            actions: granted,
            scopeRule: granted.length > 0 ? `策略授权（${scopeLabel}${customSuffix}）` : '禁止访问 (403)',
          },
        ];
      })
    ) as RoleMatrixEntry['resources'];
    return {
      roleId: role.id,
      roleCode: role.code,
      roleName: role.name,
      dataScope: scope,
      dataScopeLabel: scopeLabel,
      customDepartmentIds: customDeptIds,
      maxConfidentialityLevel: maxClearance,
      isSystem: Boolean(role.isSystem),
      resources,
    };
  }

  public hasPermission = (ctx: AuthContext, action: PermissionAction): boolean => ctx.permissions.includes(action);

  public getPolicyMatrix(): RoleMatrixEntry[] {
    if (this.policyMatrixCache && this.policyMatrixCache.rbacVersion === this.db.rbacVersion) {
      return this.policyMatrixCache.value;
    }
    const dbRoles = this.db.getRoles();
    const value = dbRoles.length > 0
      ? dbRoles.map((r) => this.buildRoleMatrixEntry(r))
      : (['EXECUTIVE', 'DEPT_LEAD', 'INTEGRATION_ADMIN', 'MEMBER'] as RoleCode[]).map((c) => ({ ...RBAC_POLICY_MATRIX[c], isSystem: true }));
    this.policyMatrixCache = { rbacVersion: this.db.rbacVersion, value };
    return value;
  }

  public getRolePolicy = (ctx: AuthContext): RoleMatrixEntry => this.buildRoleMatrixEntry(ctx.role);

  public resolveEffectiveClearance(ctx: AuthContext): ConfidentialityLevel {
    const bindings = ctx.roleBindings;
    if (bindings && bindings.length > 0) {
      let highest: ConfidentialityLevel = 'public';
      for (const b of bindings) {
        if (CONFIDENTIALITY_RANK[b.effectiveClearance] > CONFIDENTIALITY_RANK[highest]) {
          highest = b.effectiveClearance;
        }
      }
      return highest;
    }
    const roles = ctx.roles && ctx.roles.length > 0 ? ctx.roles : [ctx.role];
    let highest: ConfidentialityLevel = 'public';
    for (const r of roles) {
      const lvl = this.resolveRoleClearance(r);
      if (CONFIDENTIALITY_RANK[lvl] > CONFIDENTIALITY_RANK[highest]) highest = lvl;
    }
    return highest;
  }

  public canMeetConfidentiality(ctx: AuthContext, level?: ConfidentialityLevel): boolean {
    const required = level || 'public';
    return CONFIDENTIALITY_RANK[this.resolveEffectiveClearance(ctx)] >= CONFIDENTIALITY_RANK[required];
  }

  public evaluateSodConflicts(roles: Role[]): SodConflictViolation[] {
    const uniqueRoles: Role[] = [];
    const seen = new Set<string>();
    for (const r of roles) {
      if (!r || seen.has(r.id)) continue;
      seen.add(r.id);
      uniqueRoles.push(r);
    }
    if (uniqueRoles.length < 2) return [];
    const enabledRules = this.db.getSodConflictRules({ onlyEnabled: true });
    if (enabledRules.length === 0) return [];
    const permsByRoleId = new Map<string, Set<string>>();
    for (const r of uniqueRoles) {
      permsByRoleId.set(r.id, new Set(this.resolvePermissionsForRole(r)));
    }
    const violations: SodConflictViolation[] = [];

    for (const rule of enabledRules) {
      if (rule.ruleType === 'role_pair') {
        const leftMatch = uniqueRoles.find((r) => r.id === rule.leftValue || r.code === rule.leftValue);
        const rightMatch = uniqueRoles.find(
          (r) => (r.id === rule.rightValue || r.code === rule.rightValue) && r.id !== leftMatch?.id
        );
        if (leftMatch && rightMatch) {
          violations.push({
            ruleId: rule.id,
            ruleName: rule.name,
            ruleType: rule.ruleType,
            leftRoleName: leftMatch.name,
            rightRoleName: rightMatch.name,
            reason: `触碰角色互斥规则「${rule.name}」：成员不可同时兼任「${leftMatch.name}」与「${rightMatch.name}」`,
          });
        }
      } else {
        // permission_pair: detect two distinct roles where one grants leftValue and the other grants rightValue
        let found: { left: Role; right: Role } | null = null;
        for (let i = 0; i < uniqueRoles.length && !found; i++) {
          for (let j = i + 1; j < uniqueRoles.length && !found; j++) {
            const rA = uniqueRoles[i];
            const rB = uniqueRoles[j];
            const pA = permsByRoleId.get(rA.id)!;
            const pB = permsByRoleId.get(rB.id)!;
            if (pA.has(rule.leftValue) && pB.has(rule.rightValue)) {
              found = { left: rA, right: rB };
            } else if (pB.has(rule.leftValue) && pA.has(rule.rightValue)) {
              found = { left: rB, right: rA };
            }
          }
        }
        if (found) {
          violations.push({
            ruleId: rule.id,
            ruleName: rule.name,
            ruleType: rule.ruleType,
            leftRoleName: found.left.name,
            rightRoleName: found.right.name,
            reason: `触碰权限互斥规则「${rule.name}」：角色「${found.left.name}」(${rule.leftValue}) 与「${found.right.name}」(${rule.rightValue}) 不可叠加授予同一成员`,
          });
        }
      }
    }

    return violations;
  }

  public resolveEffectiveDataAccess(ctx: AuthContext): {
    isEnterprise: boolean;
    manageDeptIds: Set<string>;
    readDeptIds: Set<string>;
    allowProjectRead: boolean;
    isStrictSelfOnly: boolean;
    hasIntegrationScope: boolean;
    maxConfidentialityLevel: ConfidentialityLevel;
  } {
    const cached = this.dataAccessCache.get(ctx);
    if (cached && cached.rbacVersion === this.db.rbacVersion) {
      return cached.value;
    }
    const defaultUserAnchors = Array.from(
      new Set([ctx.user.departmentId, ...(ctx.user.secondaryDepartmentIds || [])].filter(Boolean))
    );
    const bindings: Array<{
      role: Role;
      anchorDepartmentId: string;
      anchorDepartmentIds?: string[];
      scopeDepartmentIds?: string[];
    }> =
      ctx.roleBindings && ctx.roleBindings.length > 0
        ? ctx.roleBindings
        : (ctx.roles && ctx.roles.length > 0 ? ctx.roles : [ctx.role]).map((r) => ({
            role: r,
            anchorDepartmentId: ctx.user.departmentId,
            anchorDepartmentIds: defaultUserAnchors,
            scopeDepartmentIds: [],
          }));
    let isEnterprise = false;
    let hasNonSelfScope = false;
    let hasIntegrationScope = false;
    const manageDeptIds = new Set<string>();
    const readDeptIds = new Set<string>();
    let validDeptIdsCache: Set<string> | null = null;
    const getValidDeptIds = () => {
      if (!validDeptIdsCache) validDeptIdsCache = new Set(this.db.getDepartments().map((d) => d.id));
      return validDeptIdsCache;
    };

    for (const binding of bindings) {
      const r = binding.role;
      const scope = this.resolveDataScopeForRole(r);
      const validIds = getValidDeptIds();
      const explicitScopeIds = (binding.scopeDepartmentIds || []).filter((did) => validIds.has(did));
      const baseAnchors =
        binding.anchorDepartmentIds && binding.anchorDepartmentIds.length > 0
          ? binding.anchorDepartmentIds
          : [binding.anchorDepartmentId];
      const effectiveAnchors = explicitScopeIds.length > 0 ? explicitScopeIds : baseAnchors;

      if (scope !== 'self') hasNonSelfScope = true;
      if (scope === 'enterprise') {
        if (explicitScopeIds.length > 0) {
          for (const did of explicitScopeIds) {
            for (const desc of this.db.getDepartmentDescendantIds(did)) {
              manageDeptIds.add(desc);
              readDeptIds.add(desc);
            }
          }
        } else {
          isEnterprise = true;
        }
      } else if (scope === 'dept_and_sub') {
        for (const anchor of effectiveAnchors) {
          for (const did of this.db.getDepartmentDescendantIds(anchor)) {
            manageDeptIds.add(did);
            readDeptIds.add(did);
          }
        }
      } else if (scope === 'department') {
        for (const anchor of effectiveAnchors) {
          manageDeptIds.add(anchor);
          readDeptIds.add(anchor);
        }
      } else if (scope === 'custom_departments') {
        const targetDepts = explicitScopeIds.length > 0 ? explicitScopeIds : (r.customDepartmentIds || []);
        for (const did of targetDepts) {
          if (validIds.has(did)) {
            manageDeptIds.add(did);
            readDeptIds.add(did);
          }
        }
      } else if (scope === 'self_department') {
        for (const anchor of effectiveAnchors) {
          readDeptIds.add(anchor);
        }
      } else if (scope === 'integration') {
        for (const anchor of effectiveAnchors) {
          readDeptIds.add(anchor);
        }
        hasIntegrationScope = true;
      }
    }

    const value = {
      isEnterprise,
      manageDeptIds,
      readDeptIds,
      allowProjectRead: hasNonSelfScope,
      isStrictSelfOnly: !isEnterprise && !hasNonSelfScope,
      hasIntegrationScope,
      maxConfidentialityLevel: this.resolveEffectiveClearance(ctx),
    };
    this.dataAccessCache.set(ctx, { rbacVersion: this.db.rbacVersion, value });
    return value;
  }

  public isEnterpriseScope = (ctx: AuthContext): boolean => this.resolveEffectiveDataAccess(ctx).isEnterprise;

  public isDepartmentManagerScope = (ctx: AuthContext): boolean => {
    const access = this.resolveEffectiveDataAccess(ctx);
    return access.isEnterprise || access.manageDeptIds.size > 0;
  };

  public getProjectMemberRole = (ctx: AuthContext, projectId?: string | null): ProjectMemberRole | null =>
    projectId ? (this.db.getProjectMembership(projectId, ctx.user.id)?.projectRole ?? null) : null;

  public getAuthorizedDepartmentIds = (ctx: AuthContext): string[] | null => {
    const access = this.resolveEffectiveDataAccess(ctx);
    return access.isEnterprise ? null : Array.from(access.readDeptIds);
  };

  public getManageableDepartmentIds = (ctx: AuthContext): string[] | null => {
    const access = this.resolveEffectiveDataAccess(ctx);
    return access.isEnterprise ? null : Array.from(access.manageDeptIds);
  };

  public canAccessDepartmentScope = (ctx: AuthContext, departmentId: string): boolean => {
    const access = this.resolveEffectiveDataAccess(ctx);
    return access.isEnterprise || access.readDeptIds.has(departmentId);
  };

  public canManageDepartment = (ctx: AuthContext, departmentId: string): boolean => {
    const access = this.resolveEffectiveDataAccess(ctx);
    return access.isEnterprise || access.manageDeptIds.has(departmentId);
  };

  public resolveSubAdminScope(userId: string): SubAdminScopeSummary | null {
    if (this.subAdminScopeCache.rbacVersion !== this.db.rbacVersion) {
      this.subAdminScopeCache = { rbacVersion: this.db.rbacVersion, map: new Map() };
    }
    if (this.subAdminScopeCache.map.has(userId)) {
      return this.subAdminScopeCache.map.get(userId) ?? null;
    }
    const active = this.db.getActiveSubAdminsForUser(userId);
    if (active.length === 0) {
      this.subAdminScopeCache.map.set(userId, null);
      return null;
    }
    const allDepts = this.db.getDepartments();
    const deptMap = new Map(allDepts.map((d) => [d.id, d]));
    const rootSet = new Set<string>();
    const scopeDeptSet = new Set<string>();
    let canManageDepartments = false;
    let canManageUsers = false;
    let canAssignRoles = false;
    let maxAssignableClearance: 'public' | 'confidential' = 'public';
    let hasUnrestrictedRoleList = false;
    const allowedRoleSet = new Set<string>();

    for (const row of active) {
      if (row.canManageDepartments) canManageDepartments = true;
      if (row.canManageUsers) canManageUsers = true;
      if (row.canAssignRoles) canAssignRoles = true;
      if (row.maxAssignableClearance === 'confidential') maxAssignableClearance = 'confidential';
      if (row.allowedRoleIds.length === 0) {
        hasUnrestrictedRoleList = true;
      } else {
        for (const rid of row.allowedRoleIds) allowedRoleSet.add(rid);
      }
      for (const rootId of row.scopeRootDepartmentIds) {
        if (!deptMap.has(rootId)) continue;
        rootSet.add(rootId);
        for (const did of this.db.getDepartmentDescendantIds(rootId)) {
          scopeDeptSet.add(did);
        }
      }
    }

    if (scopeDeptSet.size === 0) {
      this.subAdminScopeCache.map.set(userId, null);
      return null;
    }
    const scopeDepartments = Array.from(scopeDeptSet)
      .map((id) => deptMap.get(id))
      .filter((d): d is Department => Boolean(d))
      .map((d) => ({ id: d.id, name: d.name, code: d.code }));

    const result: SubAdminScopeSummary = {
      assignmentIds: active.map((a) => a.id),
      scopeRootDepartmentIds: Array.from(rootSet),
      scopeDepartmentIds: Array.from(scopeDeptSet),
      scopeDepartments,
      canManageDepartments,
      canManageUsers,
      canAssignRoles,
      allowedRoleIds: hasUnrestrictedRoleList ? [] : Array.from(allowedRoleSet),
      maxAssignableClearance,
    };
    this.subAdminScopeCache.map.set(userId, result);
    return result;
  }

  public isGlobalGovernanceUser(user: User): boolean {
    const roles = this.db.getRoles();
    const roleMap = new Map(roles.map((r) => [r.id, r]));
    const rids = user.roleIds && user.roleIds.length > 0 ? user.roleIds : [user.roleId];
    for (const rid of rids) {
      const r = roleMap.get(rid);
      if (!r) continue;
      if (r.code === 'EXECUTIVE') return true;
      const perms = this.resolvePermissionsForRole(r);
      if (perms.some((p) => NON_DELEGABLE_GOVERNANCE_PERMS.has(p))) return true;
    }
    return false;
  }

  public canSubAdminAssignRole(scope: SubAdminScopeSummary, role: Role): { allowed: boolean; reason?: string } {
    if (role.code === 'EXECUTIVE') {
      return { allowed: false, reason: '分级子管理员禁止授予企业高管/全局管理员角色（防越权提权）' };
    }
    const perms = this.resolvePermissionsForRole(role);
    const forbiddenPerm = perms.find((p) => NON_DELEGABLE_GOVERNANCE_PERMS.has(p));
    if (forbiddenPerm) {
      return { allowed: false, reason: `分级子管理员禁止授予包含全局三员治理权限（${forbiddenPerm}）的角色「${role.name}」` };
    }
    const dataScope = this.resolveDataScopeForRole(role);
    if (dataScope === 'enterprise') {
      return { allowed: false, reason: `分级子管理员禁止授予全企业数据范围角色「${role.name}」` };
    }
    if (dataScope === 'custom_departments') {
      const scopeSet = new Set(scope.scopeDepartmentIds);
      const outside = (role.customDepartmentIds || []).filter((did) => !scopeSet.has(did));
      if (outside.length > 0) {
        return { allowed: false, reason: `角色「${role.name}」包含超出子公司管辖范围的部门（${outside.join(', ')}）` };
      }
    }
    const roleClearance = this.resolveRoleClearance(role);
    if (CONFIDENTIALITY_RANK[roleClearance] > CONFIDENTIALITY_RANK[scope.maxAssignableClearance]) {
      return {
        allowed: false,
        reason: `角色「${role.name}」密级上限（${CONFIDENTIALITY_LABELS[roleClearance]}）超过子管理员可授上限（${CONFIDENTIALITY_LABELS[scope.maxAssignableClearance]}）`,
      };
    }
    if (scope.allowedRoleIds.length > 0 && !scope.allowedRoleIds.includes(role.id)) {
      return { allowed: false, reason: `角色「${role.name}」不在当前子管理员的可授角色白名单内` };
    }
    return { allowed: true };
  }

  public checkOrgOrSubAdminAuthority(
    ctx: AuthContext,
    capability: 'departments' | 'users' | 'roles'
  ): { allowed: true; isGlobal: true; scope: null } | { allowed: true; isGlobal: false; scope: SubAdminScopeSummary } | { allowed: false } {
    if (capability === 'roles' && this.hasPermission(ctx, 'role:manage')) {
      return { allowed: true, isGlobal: true, scope: null };
    }
    if ((capability === 'departments' || capability === 'users') && this.hasPermission(ctx, 'org:manage')) {
      return { allowed: true, isGlobal: true, scope: null };
    }
    const scope = this.resolveSubAdminScope(ctx.user.id);
    if (!scope) return { allowed: false };
    if (capability === 'departments' && scope.canManageDepartments) return { allowed: true, isGlobal: false, scope };
    if (capability === 'users' && scope.canManageUsers) return { allowed: true, isGlobal: false, scope };
    if (capability === 'roles' && scope.canAssignRoles) return { allowed: true, isGlobal: false, scope };
    return { allowed: false };
  }

  private matchesAbacPolicy(
    ctx: AuthContext,
    policy: AbacPolicy,
    resource: {
      resourceType: ResourceAclResourceType;
      departmentId?: string | null;
      confidentialityLevel?: ConfidentialityLevel;
      priority?: string;
      tags?: string[];
    },
    mode: 'read' | 'write'
  ): boolean {
    if (policy.resourceType !== 'all' && policy.resourceType !== resource.resourceType) return false;
    const c = policy.conditions || {};
    const hasPredicate = Boolean(
      (c.userDepartmentIds && c.userDepartmentIds.length > 0) ||
      (c.userRoleCodes && c.userRoleCodes.length > 0) ||
      (c.userSkillsAny && c.userSkillsAny.length > 0) ||
      c.minClearance ||
      (c.resourceConfidentialityIn && c.resourceConfidentialityIn.length > 0) ||
      (c.resourceDepartmentIds && c.resourceDepartmentIds.length > 0) ||
      (c.resourcePrioritiesIn && c.resourcePrioritiesIn.length > 0) ||
      (c.resourceTagsAny && c.resourceTagsAny.length > 0)
    );
    if (!hasPredicate) return false;

    const modes = c.accessModes && c.accessModes.length > 0
      ? c.accessModes
      : policy.effect === 'deny'
        ? ['read', 'write']
        : ['read'];
    if (!modes.includes(mode)) return false;

    if (c.userDepartmentIds && c.userDepartmentIds.length > 0) {
      const allowedUserDepts = new Set<string>();
      for (const did of c.userDepartmentIds) {
        if (c.includeSubDepartments) {
          for (const sub of this.db.getDepartmentDescendantIds(did)) allowedUserDepts.add(sub);
        } else {
          allowedUserDepts.add(did);
        }
      }
      if (!allowedUserDepts.has(ctx.user.departmentId)) return false;
    }

    if (c.userRoleCodes && c.userRoleCodes.length > 0) {
      const userCodes = new Set(ctx.roles.map((r) => r.code));
      if (!c.userRoleCodes.some((code) => userCodes.has(code))) return false;
    }

    if (c.userSkillsAny && c.userSkillsAny.length > 0) {
      const skills = new Set((ctx.user.skills || []).map((s) => s.toLowerCase()));
      if (!c.userSkillsAny.some((s) => skills.has(s.toLowerCase()))) return false;
    }

    if (c.minClearance) {
      if (CONFIDENTIALITY_RANK[this.resolveEffectiveClearance(ctx)] < CONFIDENTIALITY_RANK[c.minClearance]) {
        return false;
      }
    }

    if (c.resourceConfidentialityIn && c.resourceConfidentialityIn.length > 0) {
      const resLevel = resource.confidentialityLevel || 'public';
      if (!c.resourceConfidentialityIn.includes(resLevel)) return false;
    }

    if (c.resourceDepartmentIds && c.resourceDepartmentIds.length > 0) {
      if (!resource.departmentId || !c.resourceDepartmentIds.includes(resource.departmentId)) return false;
    }

    if (c.resourcePrioritiesIn && c.resourcePrioritiesIn.length > 0) {
      if (!resource.priority || !c.resourcePrioritiesIn.includes(resource.priority)) return false;
    }

    if (c.resourceTagsAny && c.resourceTagsAny.length > 0) {
      const resTags = new Set((resource.tags || []).map((t) => t.toLowerCase()));
      if (!c.resourceTagsAny.some((t) => resTags.has(t.toLowerCase()))) return false;
    }

    return true;
  }

  public evaluateResourceAccessDecision(
    ctx: AuthContext,
    resource: {
      resourceType: ResourceAclResourceType;
      resourceId?: string | null;
      departmentId?: string | null;
      confidentialityLevel?: ConfidentialityLevel;
      priority?: string;
      tags?: string[];
    },
    mode: 'read' | 'write',
    nowMs = Date.now()
  ): { decision: 'allow' | 'deny' | 'none'; reason?: string; matchedRuleId?: string } {
    const activeAcls = resource.resourceId
      ? this.db.getResourceAccessRules({
          resourceType: resource.resourceType,
          resourceId: resource.resourceId,
          onlyActiveAtMs: nowMs,
        })
      : [];
    const matchingAcls = activeAcls.filter(
      (r) =>
        (r.subjectType === 'user' && r.subjectId === ctx.user.id) ||
        (r.subjectType === 'department' && r.subjectId === ctx.user.departmentId)
    );

    // 1. Explicit resource-level DENY always overrides (deny read also denies write)
    const denyAcl = matchingAcls.find((r) => r.effect === 'deny' && (r.accessLevel === 'read' || mode === 'write'));
    if (denyAcl) {
      return {
        decision: 'deny',
        matchedRuleId: denyAcl.id,
        reason: `命中资源级黑名单拒绝策略（${denyAcl.subjectType === 'user' ? '人员' : '部门'}维度${denyAcl.reason ? `：${denyAcl.reason}` : ''}）`,
      };
    }

    // 2. Enabled ABAC DENY policies always override
    const abacPolicies = this.db.getAbacPolicies({ onlyEnabled: true, resourceType: resource.resourceType });
    const denyAbac = abacPolicies.find((p) => p.effect === 'deny' && this.matchesAbacPolicy(ctx, p, resource, mode));
    if (denyAbac) {
      return {
        decision: 'deny',
        matchedRuleId: denyAbac.id,
        reason: `命中 ABAC 属性拒绝策略「${denyAbac.name}」`,
      };
    }

    // 3. Explicit resource-level ALLOW (whitelist exception)
    const allowAcl = matchingAcls.find((r) => r.effect === 'allow' && (mode === 'read' || r.accessLevel === 'write'));
    if (allowAcl) {
      return {
        decision: 'allow',
        matchedRuleId: allowAcl.id,
        reason: `命中资源级白名单特例放行（${allowAcl.subjectType === 'user' ? '人员' : '部门'}白名单 · ${allowAcl.accessLevel === 'write' ? '读写' : '只读'}${allowAcl.reason ? `：${allowAcl.reason}` : ''}）`,
      };
    }

    // 4. Enabled ABAC ALLOW policies (top_secret still guarded unless policy specifies minClearance or user holds clearance)
    const allowAbac = abacPolicies.find((p) => {
      if (p.effect !== 'allow') return false;
      if (!this.matchesAbacPolicy(ctx, p, resource, mode)) return false;
      if (resource.confidentialityLevel === 'top_secret' && !p.conditions.minClearance && !this.canMeetConfidentiality(ctx, 'top_secret')) {
        return false;
      }
      return true;
    });
    if (allowAbac) {
      return {
        decision: 'allow',
        matchedRuleId: allowAbac.id,
        reason: `命中 ABAC 属性放行策略「${allowAbac.name}」`,
      };
    }

    return { decision: 'none' };
  }

  public canReadWorkItem(
    ctx: AuthContext,
    wi: Pick<WorkItem, 'departmentId' | 'ownerId' | 'assigneeId'> & {
      id?: string;
      projectId?: string | null;
      assigneeType?: string;
      confidentialityLevel?: ConfidentialityLevel;
      priority?: string;
      tags?: string[];
    }
  ): boolean {
    const acl = this.evaluateResourceAccessDecision(
      ctx,
      {
        resourceType: 'workitem',
        resourceId: wi.id,
        departmentId: wi.departmentId,
        confidentialityLevel: wi.confidentialityLevel,
        priority: wi.priority,
        tags: wi.tags,
      },
      'read'
    );
    if (acl.decision === 'deny') return false;
    if (acl.decision === 'allow') return true;
    const isDirectParticipant = wi.ownerId === ctx.user.id || (wi.assigneeType !== 'agent' && wi.assigneeId === ctx.user.id);
    if (!isDirectParticipant && !this.canMeetConfidentiality(ctx, wi.confidentialityLevel)) return false;
    const access = this.resolveEffectiveDataAccess(ctx);
    if (access.isEnterprise) return true;
    if (isDirectParticipant) return true;
    if (access.readDeptIds.has(wi.departmentId)) return true;
    if (access.allowProjectRead && wi.projectId && this.getProjectMemberRole(ctx, wi.projectId) !== null) return true;
    return false;
  }

  public canModifyWorkItem(
    ctx: AuthContext,
    ownerId: string,
    assigneeId: string,
    departmentId: string,
    projectId?: string | null,
    confidentialityLevel?: ConfidentialityLevel,
    meta?: { workItemId?: string; priority?: string; tags?: string[] }
  ): boolean {
    const acl = this.evaluateResourceAccessDecision(
      ctx,
      {
        resourceType: 'workitem',
        resourceId: meta?.workItemId,
        departmentId,
        confidentialityLevel,
        priority: meta?.priority,
        tags: meta?.tags,
      },
      'write'
    );
    if (acl.decision === 'deny') return false;
    if (acl.decision === 'allow') return true;
    const isDirectParticipant = ctx.user.id === ownerId || ctx.user.id === assigneeId;
    if (!isDirectParticipant && !this.canMeetConfidentiality(ctx, confidentialityLevel)) return false;
    const access = this.resolveEffectiveDataAccess(ctx);
    if (access.isEnterprise || access.manageDeptIds.has(departmentId)) return true;
    if (access.allowProjectRead) {
      const mRole = this.getProjectMemberRole(ctx, projectId);
      if (mRole === 'project_admin' || mRole === 'project_editor') return true;
    }
    return isDirectParticipant && (access.isStrictSelfOnly || access.readDeptIds.size === 0 || access.readDeptIds.has(departmentId) || ctx.user.departmentId === departmentId);
  }

  public canAcceptWorkItem = (
    ctx: AuthContext,
    wi: Pick<WorkItem, 'departmentId' | 'projectId'> & { id?: string; confidentialityLevel?: ConfidentialityLevel; priority?: string; tags?: string[] }
  ): boolean => {
    const acl = this.evaluateResourceAccessDecision(
      ctx,
      {
        resourceType: 'workitem',
        resourceId: wi.id,
        departmentId: wi.departmentId,
        confidentialityLevel: wi.confidentialityLevel,
        priority: wi.priority,
        tags: wi.tags,
      },
      'write'
    );
    if (acl.decision === 'deny') return false;
    if (acl.decision === 'allow') return true;
    return this.canMeetConfidentiality(ctx, wi.confidentialityLevel) && (this.canManageDepartment(ctx, wi.departmentId) || this.getProjectMemberRole(ctx, wi.projectId) === 'project_admin');
  };

  public canCreateWorkItemInScope(
    ctx: AuthContext,
    target: { departmentId: string; ownerId?: string; projectId?: string | null; confidentialityLevel?: ConfidentialityLevel },
    projects: Project[]
  ): { allowed: boolean; reason?: string } {
    if (target.confidentialityLevel && !this.canMeetConfidentiality(ctx, target.confidentialityLevel)) {
      return {
        allowed: false,
        reason: `密级权限不足：当前密级上限为「${CONFIDENTIALITY_LABELS[this.resolveEffectiveClearance(ctx)]}」，无法创建「${CONFIDENTIALITY_LABELS[target.confidentialityLevel]}」密级事项`,
      };
    }
    const access = this.resolveEffectiveDataAccess(ctx);
    if (access.isEnterprise) return { allowed: true };
    if (target.projectId) {
      const prj = projects.find((p) => p.id === target.projectId);
      const mRole = access.allowProjectRead ? this.getProjectMemberRole(ctx, target.projectId) : null;
      if (prj && (mRole === 'project_admin' || mRole === 'project_editor')) return { allowed: true };
      if (prj && !access.manageDeptIds.has(prj.departmentId) && prj.departmentId !== ctx.user.departmentId) {
        return { allowed: false, reason: `数据权限不足：无权将任务关联至未授权部门项目 ${prj.id}` };
      }
      if (prj && access.isStrictSelfOnly && prj.ownerId !== ctx.user.id) {
        return { allowed: false, reason: `数据权限不足：仅本人数据范围角色无权向他人项目 ${prj.id} 建单` };
      }
    }
    if (access.manageDeptIds.has(target.departmentId)) {
      return { allowed: true };
    }
    if (target.departmentId !== ctx.user.departmentId) {
      return { allowed: false, reason: `数据权限不足：角色「${ctx.role.name}」仅允许在授权部门范围内创建任务，禁止跨部门建单` };
    }
    if (target.ownerId && target.ownerId !== ctx.user.id) {
      return { allowed: false, reason: `数据权限不足：角色「${ctx.role.name}」创建任务时仅允许指定本人为责任人` };
    }
    return { allowed: true };
  }

  public canReadProject = (
    ctx: AuthContext,
    prj: Pick<Project, 'departmentId'> & { id?: string; ownerId?: string; confidentialityLevel?: ConfidentialityLevel; priority?: string }
  ): boolean => {
    const acl = this.evaluateResourceAccessDecision(
      ctx,
      {
        resourceType: 'project',
        resourceId: prj.id,
        departmentId: prj.departmentId,
        confidentialityLevel: prj.confidentialityLevel,
        priority: prj.priority,
      },
      'read'
    );
    if (acl.decision === 'deny') return false;
    if (acl.decision === 'allow') return true;
    const isOwner = Boolean(prj.ownerId && prj.ownerId === ctx.user.id);
    if (!isOwner && !this.canMeetConfidentiality(ctx, prj.confidentialityLevel)) return false;
    const access = this.resolveEffectiveDataAccess(ctx);
    if (access.isEnterprise) return true;
    if (isOwner) return true;
    if (access.readDeptIds.has(prj.departmentId)) return true;
    if (access.allowProjectRead && prj.id && this.getProjectMemberRole(ctx, prj.id) !== null) return true;
    return false;
  };

  public canManageProject = (
    ctx: AuthContext,
    prj: Pick<Project, 'departmentId'> & { id?: string; confidentialityLevel?: ConfidentialityLevel; priority?: string }
  ): boolean => {
    const acl = this.evaluateResourceAccessDecision(
      ctx,
      {
        resourceType: 'project',
        resourceId: prj.id,
        departmentId: prj.departmentId,
        confidentialityLevel: prj.confidentialityLevel,
        priority: prj.priority,
      },
      'write'
    );
    if (acl.decision === 'deny') return false;
    if (acl.decision === 'allow') return true;
    return this.canMeetConfidentiality(ctx, prj.confidentialityLevel) && (this.canManageDepartment(ctx, prj.departmentId) || Boolean(prj.id && this.getProjectMemberRole(ctx, prj.id) === 'project_admin'));
  };

  public canReadKnowledgeDocument(
    ctx: AuthContext,
    doc: { id: string; departmentId?: string | null; tags?: string[]; confidentialityLevel?: ConfidentialityLevel }
  ): boolean {
    const acl = this.evaluateResourceAccessDecision(
      ctx,
      {
        resourceType: 'knowledge_doc',
        resourceId: doc.id,
        departmentId: doc.departmentId ?? null,
        confidentialityLevel: doc.confidentialityLevel,
        tags: doc.tags,
      },
      'read'
    );
    if (acl.decision === 'deny') return false;
    if (acl.decision === 'allow') return true;
    if (!this.canMeetConfidentiality(ctx, doc.confidentialityLevel)) return false;
    const access = this.resolveEffectiveDataAccess(ctx);
    if (!doc.departmentId) {
      // External contractors are isolated from global company-wide public knowledge docs unless enterprise scope or explicit ACL allow
      if (ctx.user.employmentType === 'external' && !access.isEnterprise) return false;
      return true;
    }
    const userOwnDepts = new Set([ctx.user.departmentId, ...(ctx.user.secondaryDepartmentIds || [])]);
    return access.isEnterprise || access.readDeptIds.has(doc.departmentId) || userOwnDepts.has(doc.departmentId);
  }

  public canModifyKnowledgeDocument(
    ctx: AuthContext,
    doc: { id: string; departmentId?: string | null; tags?: string[]; confidentialityLevel?: ConfidentialityLevel }
  ): boolean {
    const acl = this.evaluateResourceAccessDecision(
      ctx,
      {
        resourceType: 'knowledge_doc',
        resourceId: doc.id,
        departmentId: doc.departmentId ?? null,
        confidentialityLevel: doc.confidentialityLevel,
        tags: doc.tags,
      },
      'write'
    );
    if (acl.decision === 'deny') return false;
    if (acl.decision === 'allow') return true;
    if (!this.canMeetConfidentiality(ctx, doc.confidentialityLevel)) return false;
    if (!doc.departmentId) return true;
    const access = this.resolveEffectiveDataAccess(ctx);
    return access.isEnterprise || access.manageDeptIds.has(doc.departmentId) || doc.departmentId === ctx.user.departmentId;
  }

  public resolveAgentOboBoundary(
    ctx: AuthContext,
    agent?: Pick<Agent, 'id' | 'name' | 'maxConfidentialityLevel' | 'enforceCallerObo'> | null
  ): AgentOboBoundary {
    const access = this.resolveEffectiveDataAccess(ctx);
    const callerClearance = access.maxConfidentialityLevel;
    const agentMax: ConfidentialityLevel = agent?.maxConfidentialityLevel || 'confidential';
    const enforceCallerObo = agent?.enforceCallerObo !== false;
    const effectiveMaxConfidentiality: ConfidentialityLevel =
      CONFIDENTIALITY_RANK[callerClearance] <= CONFIDENTIALITY_RANK[agentMax]
        ? callerClearance
        : agentMax;
    const readableDepartmentIds = Array.from(
      new Set([...Array.from(access.readDeptIds), ctx.user.departmentId, ...(ctx.user.secondaryDepartmentIds || [])])
    );
    return {
      agentId: agent?.id || 'agt-master',
      agentName: agent?.name || 'Master Orchestrator Agent',
      enforceCallerObo,
      callerClearance,
      agentMaxConfidentiality: agentMax,
      effectiveMaxConfidentiality: enforceCallerObo ? effectiveMaxConfidentiality : agentMax,
      isEnterpriseScope: access.isEnterprise,
      isExternalContractor: ctx.user.employmentType === 'external',
      readableDepartmentIds,
    };
  }

  public resolveAgentOboBoundaryForAgentId(ctx: AuthContext, agentId?: string | null): AgentOboBoundary {
    const agents = this.db.getAgents();
    const matched =
      (agentId ? agents.find((a) => a.id === agentId) : undefined) ||
      agents.find((a) => a.tier === 'master') ||
      agents[0] ||
      null;
    return this.resolveAgentOboBoundary(ctx, matched);
  }

  public canAgentAccessConfidentiality(
    ctx: AuthContext,
    agent: Pick<Agent, 'id' | 'name' | 'maxConfidentialityLevel' | 'enforceCallerObo'> | null | undefined,
    requiredLevel?: ConfidentialityLevel | null
  ): { allowed: boolean; boundary: AgentOboBoundary; reason?: string } {
    const boundary = this.resolveAgentOboBoundary(ctx, agent);
    const needed: ConfidentialityLevel = requiredLevel || 'public';
    const allowed = CONFIDENTIALITY_RANK[boundary.effectiveMaxConfidentiality] >= CONFIDENTIALITY_RANK[needed];
    if (allowed) return { allowed: true, boundary };
    return {
      allowed: false,
      boundary,
      reason: `AI 智能体 OBO 密级封顶拦截：目标数据为「${CONFIDENTIALITY_LABELS[needed]}」，但当前有效上限为「${CONFIDENTIALITY_LABELS[boundary.effectiveMaxConfidentiality]}」（调用人上限「${CONFIDENTIALITY_LABELS[boundary.callerClearance]}」 ∩ 智能体「${boundary.agentName}」上限「${CONFIDENTIALITY_LABELS[boundary.agentMaxConfidentiality]}」）`,
    };
  }

  public canReadExecution(ctx: AuthContext, ex: Execution, workItems: WorkItem[]): boolean {
    const wi = workItems.find((w) => w.id === ex.workItemId);
    if (wi) return this.canReadWorkItem(ctx, wi);
    return this.isEnterpriseScope(ctx);
  }

  public canExecuteWorkItem = (ctx: AuthContext, wi: WorkItem): boolean =>
    this.canModifyWorkItem(ctx, wi.ownerId, wi.assigneeId, wi.departmentId, wi.projectId, wi.confidentialityLevel, {
      workItemId: wi.id,
      priority: wi.priority,
      tags: wi.tags,
    });

  public canControlExecution = (ctx: AuthContext, wi: WorkItem): boolean =>
    this.hasPermission(ctx, 'execution:control') && this.canAcceptWorkItem(ctx, wi);

  public canReadPersonalData = (ctx: AuthContext, targetUser: Pick<User, 'id' | 'departmentId'>): boolean => {
    const access = this.resolveEffectiveDataAccess(ctx);
    return access.isEnterprise || targetUser.id === ctx.user.id || access.manageDeptIds.has(targetUser.departmentId);
  };

  public sanitizeUserForAuth(ctx: AuthContext, user: User): User {
    if (user.id === ctx.user.id) return user;
    const canViewSensitive = this.hasPermission(ctx, 'field:sensitive_read');
    const canReadPerf = this.canReadPersonalData(ctx, user);
    if (canViewSensitive && canReadPerf) return user;
    return {
      ...user,
      email: canViewSensitive ? user.email : maskEmailAddress(user.email),
      weeklyCapacityPoints: canReadPerf ? user.weeklyCapacityPoints : 0,
      availableHoursPerWeek: canReadPerf ? user.availableHoursPerWeek : undefined,
      historicalOnTimeRate: canReadPerf ? user.historicalOnTimeRate : undefined,
      historicalCompletedCount: canReadPerf ? user.historicalCompletedCount : undefined,
    };
  }

  private canReadSignalIndexed(
    ctx: AuthContext,
    sig: Signal,
    access: ReturnType<SecurityService['resolveEffectiveDataAccess']>,
    indexes: {
      readableWorkItemIds: Set<string>;
      readableProjectIds: Set<string>;
      scopedUserIds: Set<string>;
      scopedUserNames: Set<string>;
      mailboxMeta?: Map<string, { scope: 'personal' | 'company'; ownerUserId: string; departmentId: string | null }>;
    }
  ): boolean {
    if (sig.sourceId && sig.sourceId.startsWith('mailbox:')) {
      const mbId = sig.sourceId.slice('mailbox:'.length);
      const mb = indexes.mailboxMeta?.get(mbId) ?? this.getMailboxAccessMeta(mbId);
      if (mb?.scope === 'personal') {
        if (mb.ownerUserId === ctx.user.id || sig.assignedReviewerId === ctx.user.id || sig.relatedUserIds.includes(ctx.user.id)) return true;
        if (sig.convertedWorkItemId && indexes.readableWorkItemIds.has(sig.convertedWorkItemId)) return true;
        if (sig.linkedWorkItemId && indexes.readableWorkItemIds.has(sig.linkedWorkItemId)) return true;
        return false;
      }
      if (mb?.scope === 'company') {
        if (access.isEnterprise || sig.assignedReviewerId === ctx.user.id || sig.relatedUserIds.includes(ctx.user.id)) return true;
        if (!mb.departmentId) return this.hasPermission(ctx, 'signal:read') || this.hasPermission(ctx, 'signal:write');
        if (access.readDeptIds.has(mb.departmentId)) return true;
      }
    }
    if (access.isEnterprise || sig.assignedReviewerId === ctx.user.id || sig.relatedUserIds.includes(ctx.user.id)) return true;
    if (sig.convertedWorkItemId && indexes.readableWorkItemIds.has(sig.convertedWorkItemId)) return true;
    if (sig.linkedWorkItemId && indexes.readableWorkItemIds.has(sig.linkedWorkItemId)) return true;
    const prjId = sig.linkedProjectId || sig.suggestedTargetProjectId || sig.sevenElementsDraft?.projectId;
    if (prjId && indexes.readableProjectIds.has(prjId)) return true;
    if (access.readDeptIds.size === 0) return false;
    if (sig.relatedUserIds.some((uid) => indexes.scopedUserIds.has(uid))) return true;
    if (sig.sevenElementsDraft?.ownerId && indexes.scopedUserIds.has(sig.sevenElementsDraft.ownerId)) return true;
    return sig.processingHistory.some((h) => indexes.scopedUserNames.has(h.actor));
  }

  private getMailboxAccessMeta(mailboxId: string): { scope: 'personal' | 'company'; ownerUserId: string; departmentId: string | null } | null {
    try {
      const row = this.db.db
        .prepare('SELECT scope, owner_user_id, department_id FROM mailboxes WHERE id = ? LIMIT 1')
        .get(mailboxId) as { scope?: string; owner_user_id?: string; department_id?: string | null } | undefined;
      if (!row || (row.scope !== 'personal' && row.scope !== 'company') || !row.owner_user_id) return null;
      return {
        scope: row.scope,
        ownerUserId: String(row.owner_user_id),
        departmentId: row.department_id ? String(row.department_id) : null,
      };
    } catch {
      return null;
    }
  }

  private loadAllMailboxAccessMeta(): Map<string, { scope: 'personal' | 'company'; ownerUserId: string; departmentId: string | null }> {
    const map = new Map<string, { scope: 'personal' | 'company'; ownerUserId: string; departmentId: string | null }>();
    try {
      const rows = this.db.db
        .prepare('SELECT id, scope, owner_user_id, department_id FROM mailboxes')
        .all() as Array<{ id: string; scope: string; owner_user_id: string; department_id: string | null }>;
      for (const r of rows) {
        if ((r.scope === 'personal' || r.scope === 'company') && r.owner_user_id) {
          map.set(String(r.id), {
            scope: r.scope,
            ownerUserId: String(r.owner_user_id),
            departmentId: r.department_id ? String(r.department_id) : null,
          });
        }
      }
    } catch {
      // table may not exist in legacy unit-test snapshots
    }
    return map;
  }

  public canReadSignal(ctx: AuthContext, sig: Signal, users: User[], workItems: WorkItem[], projects: Project[]): boolean {
    const access = this.resolveEffectiveDataAccess(ctx);
    if (sig.sourceId && sig.sourceId.startsWith('mailbox:')) {
      const mbId = sig.sourceId.slice('mailbox:'.length);
      const mb = this.getMailboxAccessMeta(mbId);
      if (mb?.scope === 'personal') {
        if (mb.ownerUserId === ctx.user.id || sig.assignedReviewerId === ctx.user.id || sig.relatedUserIds.includes(ctx.user.id)) return true;
        for (const wiId of [sig.convertedWorkItemId, sig.linkedWorkItemId]) {
          const wi = wiId ? workItems.find((w) => w.id === wiId) : undefined;
          if (wi && this.canReadWorkItem(ctx, wi)) return true;
        }
        return false;
      }
      if (mb?.scope === 'company') {
        if (access.isEnterprise || sig.assignedReviewerId === ctx.user.id || sig.relatedUserIds.includes(ctx.user.id)) return true;
        if (!mb.departmentId) return this.hasPermission(ctx, 'signal:read') || this.hasPermission(ctx, 'signal:write');
        if (access.readDeptIds.has(mb.departmentId)) return true;
      }
    }
    if (access.isEnterprise || sig.assignedReviewerId === ctx.user.id || sig.relatedUserIds.includes(ctx.user.id)) return true;
    for (const wiId of [sig.convertedWorkItemId, sig.linkedWorkItemId]) {
      const wi = wiId ? workItems.find((w) => w.id === wiId) : undefined;
      if (wi && this.canReadWorkItem(ctx, wi)) return true;
    }
    const prjId = sig.linkedProjectId || sig.suggestedTargetProjectId || sig.sevenElementsDraft?.projectId;
    if (prjId) {
      const prj = projects.find((p) => p.id === prjId);
      if (prj && this.canReadProject(ctx, prj)) return true;
    }
    if (access.readDeptIds.size === 0) return false;
    const scopedUsers = new Set<string>();
    const scopedUserNames = new Set<string>();
    for (const u of users) {
      if (access.readDeptIds.has(u.departmentId)) {
        scopedUsers.add(u.id);
        scopedUserNames.add(u.name);
      }
    }
    if (sig.relatedUserIds.some((uid) => scopedUsers.has(uid))) return true;
    if (sig.sevenElementsDraft?.ownerId && scopedUsers.has(sig.sevenElementsDraft.ownerId)) return true;
    return sig.processingHistory.some((h) => scopedUserNames.has(h.actor));
  }

  public canReadDiscovery(ctx: AuthContext, disc: WorkDiscovery, signals: Signal[], workItems: WorkItem[], projects: Project[], users: User[]): boolean {
    if (!this.hasPermission(ctx, 'discovery:read')) return false;
    const access = this.resolveEffectiveDataAccess(ctx);
    if (access.isEnterprise) return true;
    if (disc.suggestedProjectDraft?.departmentId && access.readDeptIds.has(disc.suggestedProjectDraft.departmentId)) return true;
    if (disc.suggestedWorkItemDraft?.departmentId && access.readDeptIds.has(disc.suggestedWorkItemDraft.departmentId)) return true;
    if (disc.relatedWorkItemIds.length > 0) {
      const wiById = new Map(workItems.map((w) => [w.id, w]));
      if (disc.relatedWorkItemIds.some((id) => {
        const wi = wiById.get(id);
        return Boolean(wi && this.canReadWorkItem(ctx, wi));
      })) return true;
    }
    if (disc.relatedSignalIds.length > 0) {
      const sigById = new Map(signals.map((s) => [s.id, s]));
      return disc.relatedSignalIds.some((id) => {
        const sig = sigById.get(id);
        return Boolean(sig && this.canReadSignal(ctx, sig, users, workItems, projects));
      });
    }
    return false;
  }

  public filterAuditLogs(ctx: AuthContext, logs: AuditEvent[], users: User[], workItems: WorkItem[], projects: Project[]): AuditEvent[] {
    if (!this.hasPermission(ctx, 'audit:read')) return [];
    const access = this.resolveEffectiveDataAccess(ctx);
    if (access.isEnterprise) return logs;
    if (access.hasIntegrationScope && access.manageDeptIds.size === 0) {
      return logs.filter((ev) => ev.category === '系统集成' || ev.entityType === 'Source' || ev.entityType === 'Workflow' || ev.actorId === ctx.user.id);
    }
    if (access.readDeptIds.size === 0) {
      return logs.filter((ev) => ev.actorId === ctx.user.id);
    }
    const scopedUsers = new Set(users.filter((u) => access.readDeptIds.has(u.departmentId)).map((u) => u.id));
    const scopedItems = new Set(workItems.filter((w) => access.readDeptIds.has(w.departmentId)).map((w) => w.id));
    const scopedProjects = new Set(projects.filter((p) => access.readDeptIds.has(p.departmentId)).map((p) => p.id));
    return logs.filter((ev) =>
      ev.actorId === ctx.user.id || scopedUsers.has(ev.actorId)
      || (ev.entityType === 'WorkItem' && scopedItems.has(ev.entityId))
      || (ev.entityType === 'Project' && scopedProjects.has(ev.entityId))
    );
  }

  public filterBootstrapForAuth(
    ctx: AuthContext,
    raw: {
      departments: Department[]; users: User[]; sources: Source[]; signals: Signal[]; workItems: WorkItem[];
      projects: Project[]; projectMembers: ProjectMember[]; dependencies: TaskDependency[]; executions: Execution[];
      evidence: Evidence[]; approvals: Approval[]; events: AuditEvent[]; discoveries: WorkDiscovery[];
      riskAlerts: RiskAlert[]; workflows: WorkflowDefinition[]; workflowRuns: WorkflowRun[]; transactions: TransactionRecord[];
    }
  ) {
    const access = this.resolveEffectiveDataAccess(ctx);
    if (access.isEnterprise) {
      const projects = raw.projects.filter((p) => this.canReadProject(ctx, p));
      const projectIds = new Set(projects.map((p) => p.id));
      const workItems = raw.workItems.filter((w) => this.canReadWorkItem(ctx, w));
      const workItemIds = new Set(workItems.map((w) => w.id));
      return {
        ...raw,
        users: raw.users.map((u) => this.sanitizeUserForAuth(ctx, u)),
        projects,
        projectMembers: raw.projectMembers.filter((m) => projectIds.has(m.projectId)),
        workItems,
        dependencies: raw.dependencies.filter((d) => workItemIds.has(d.fromWorkItemId) && workItemIds.has(d.toWorkItemId)),
        executions: raw.executions.filter((e) => workItemIds.has(e.workItemId)),
        riskAlerts: raw.riskAlerts.filter((r) => workItemIds.has(r.workItemId)),
      };
    }
    const projects = raw.projects.filter((p) => this.canReadProject(ctx, p));
    const projectIds = new Set(projects.map((p) => p.id));
    const projectMembers = raw.projectMembers.filter((m) => projectIds.has(m.projectId));
    const subAdminScope = this.resolveSubAdminScope(ctx.user.id);
    const subAdminDeptIds = subAdminScope ? subAdminScope.scopeDepartmentIds : [];
    const subAdminDeptSet = new Set(subAdminDeptIds);
    const userSecondaryDepts = ctx.user.secondaryDepartmentIds || [];
    const visibleDeptIds = new Set<string>([
      ctx.user.departmentId,
      ...userSecondaryDepts,
      ...access.readDeptIds,
      ...subAdminDeptIds,
      ...projects.map((p) => p.departmentId),
    ]);
    const memberUserIds = new Set(projectMembers.map((m) => m.userId));
    const workItems = raw.workItems.filter((w) => this.canReadWorkItem(ctx, w));
    const workItemIds = new Set(workItems.map((w) => w.id));

    // Pre-build O(1) lookup sets once so signals & discoveries filter in linear O(S + D) time instead of O(D * S * (W + U))
    const scopedUserIds = new Set<string>();
    const scopedUserNames = new Set<string>();
    if (access.readDeptIds.size > 0) {
      for (const u of raw.users) {
        if (access.readDeptIds.has(u.departmentId)) {
          scopedUserIds.add(u.id);
          scopedUserNames.add(u.name);
        }
      }
    }
    const signalIndexes = {
      readableWorkItemIds: workItemIds,
      readableProjectIds: projectIds,
      scopedUserIds,
      scopedUserNames,
      mailboxMeta: this.loadAllMailboxAccessMeta(),
    };
    const signals = raw.signals.filter((s) => this.canReadSignalIndexed(ctx, s, access, signalIndexes));
    const readableSignalIds = new Set(signals.map((s) => s.id));
    const canReadDiscPerm = this.hasPermission(ctx, 'discovery:read');
    const discoveries = !canReadDiscPerm
      ? []
      : raw.discoveries.filter((d) =>
          Boolean(d.suggestedProjectDraft?.departmentId && access.readDeptIds.has(d.suggestedProjectDraft.departmentId))
          || Boolean(d.suggestedWorkItemDraft?.departmentId && access.readDeptIds.has(d.suggestedWorkItemDraft.departmentId))
          || d.relatedWorkItemIds.some((id) => workItemIds.has(id))
          || d.relatedSignalIds.some((id) => readableSignalIds.has(id))
        );
    const discoveryIds = new Set(discoveries.map((d) => d.id));
    const isExternal = ctx.user.employmentType === 'external';
    const userOwnDepts = new Set([ctx.user.departmentId, ...userSecondaryDepts]);
    const visibleUsers = access.isStrictSelfOnly && subAdminDeptSet.size === 0
      ? raw.users.filter((u) => u.id === ctx.user.id || (ctx.user.directManagerId && u.id === ctx.user.directManagerId))
      : isExternal
        ? raw.users.filter(
            (u) =>
              u.id === ctx.user.id ||
              (ctx.user.directManagerId && u.id === ctx.user.directManagerId) ||
              userOwnDepts.has(u.departmentId) ||
              memberUserIds.has(u.id)
          )
        : raw.users.filter(
            (u) =>
              u.id === ctx.user.id ||
              (ctx.user.directManagerId && u.id === ctx.user.directManagerId) ||
              access.readDeptIds.has(u.departmentId) ||
              (u.secondaryDepartmentIds || []).some((sd) => access.readDeptIds.has(sd)) ||
              subAdminDeptSet.has(u.departmentId) ||
              memberUserIds.has(u.id)
          );
    return {
      departments: raw.departments.filter((d) => visibleDeptIds.has(d.id)),
      users: visibleUsers.map((u) => this.sanitizeUserForAuth(ctx, u)),
      sources: this.hasPermission(ctx, 'connector:read') ? raw.sources : [],
      signals,
      workItems, projects, projectMembers,
      dependencies: raw.dependencies.filter((d) => workItemIds.has(d.fromWorkItemId) && workItemIds.has(d.toWorkItemId)),
      executions: raw.executions.filter((e) => workItemIds.has(e.workItemId)),
      evidence: raw.evidence.filter((ev) =>
        (ev.relatedWorkItemId && workItemIds.has(ev.relatedWorkItemId)) || (ev.relatedProjectId && projectIds.has(ev.relatedProjectId))
        || (ev.relatedDiscoveryId && discoveryIds.has(ev.relatedDiscoveryId)) || ev.createdBy === ctx.user.name
      ),
      approvals: raw.approvals.filter((ap) =>
        ap.approverId === ctx.user.id || ap.requesterId === ctx.user.id
        || (ap.targetType === 'work_acceptance' && workItemIds.has(ap.targetId)) || (ap.targetType === 'discovery' && discoveryIds.has(ap.targetId))
      ),
      events: this.filterAuditLogs(ctx, raw.events, raw.users, raw.workItems, raw.projects),
      discoveries,
      riskAlerts: raw.riskAlerts.filter((r) => workItemIds.has(r.workItemId)),
      workflows: this.hasPermission(ctx, 'workflow:read') ? raw.workflows : [],
      workflowRuns: this.hasPermission(ctx, 'workflow:read') ? raw.workflowRuns : [],
      transactions: this.hasPermission(ctx, 'transaction:read') ? raw.transactions : [],
    };
  }

  public buildEffectiveAccessReport(targetUser: User, nowMs = Date.now()): EffectiveAccessReport {
    const allDepts = this.db.getDepartments();
    const deptMap = new Map(allDepts.map((d) => [d.id, d]));
    const { bindings, expiredGrants, incomingDelegations } = this.resolveEffectiveBindingsForUser(targetUser, undefined, nowMs);
    const ctx = this.buildAuthContextForUser(targetUser, '', nowMs)!;
    const access = this.resolveEffectiveDataAccess(ctx);
    const manageableDepartments = (access.isEnterprise ? allDepts : allDepts.filter((d) => access.manageDeptIds.has(d.id)))
      .map((d) => ({ id: d.id, name: d.name, code: d.code }));
    const readableDepartments = (access.isEnterprise ? allDepts : allDepts.filter((d) => access.readDeptIds.has(d.id)))
      .map((d) => ({ id: d.id, name: d.name, code: d.code }));

    const directManager = targetUser.directManagerId
      ? this.db.getUsers().find((u) => u.id === targetUser.directManagerId) || null
      : null;
    const secondaryDeptIds = targetUser.secondaryDepartmentIds || [];

    return {
      user: {
        id: targetUser.id,
        name: targetUser.name,
        email: targetUser.email,
        title: targetUser.title,
        departmentId: targetUser.departmentId,
        departmentName: deptMap.get(targetUser.departmentId)?.name || targetUser.departmentId,
        secondaryDepartmentIds: secondaryDeptIds,
        secondaryDepartmentNames: secondaryDeptIds.map((id) => deptMap.get(id)?.name || id),
        directManagerId: targetUser.directManagerId ?? null,
        directManagerName: directManager?.name ?? null,
        employmentType: targetUser.employmentType || 'internal',
        active: targetUser.active,
      },
      activeRoles: bindings.map((b) => {
        const scope = this.resolveDataScopeForRole(b.role);
        const scopeDeptIds = b.scopeDepartmentIds || [];
        return {
          id: b.role.id,
          name: b.role.name,
          code: b.role.code,
          dataScope: scope,
          dataScopeLabel: b.role.dataScopeLabel || DATA_SCOPE_LABELS[scope],
          maxConfidentialityLevel: b.effectiveClearance,
          expiresAt: b.expiresAt ?? null,
          scopeDepartmentIds: scopeDeptIds,
          scopeDepartmentNames: scopeDeptIds.map((id) => deptMap.get(id)?.name || id),
          source: b.source,
          delegatorName: b.delegatorName,
        };
      }),
      expiredGrants,
      incomingDelegations: incomingDelegations.map(({ delegation, delegator, role }) => ({
        id: delegation.id,
        delegatorUserId: delegator.id,
        delegatorName: delegator.name,
        scopeType: delegation.scopeType,
        roleName: role?.name ?? null,
        reason: delegation.reason,
        startsAt: delegation.startsAt,
        expiresAt: delegation.expiresAt,
      })),
      subAdminScope: this.resolveSubAdminScope(targetUser.id),
      permissions: ctx.permissions,
      maxConfidentialityLevel: access.maxConfidentialityLevel,
      canViewSensitiveFields: ctx.permissions.includes('field:sensitive_read'),
      isEnterpriseScope: access.isEnterprise,
      isStrictSelfOnly: access.isStrictSelfOnly,
      manageableDepartments,
      readableDepartments,
    };
  }

  public simulateAccess(
    targetUser: User,
    query: {
      targetType: 'permission' | 'department' | 'workitem' | 'project' | 'knowledge_doc';
      permission?: string;
      departmentId?: string;
      workItemId?: string;
      projectId?: string;
      knowledgeDocId?: string;
      mode?: 'read' | 'write';
    }
  ): AccessSimulationResult {
    const ctx = this.buildAuthContextForUser(targetUser, '')!;
    const access = this.resolveEffectiveDataAccess(ctx);
    const effectiveScopes = Array.from(new Set(ctx.roles.map((r) => DATA_SCOPE_LABELS[this.resolveDataScopeForRole(r)])));
    const reasons: string[] = [];

    if (!targetUser.active) {
      return {
        allowed: false,
        targetType: query.targetType,
        summary: `拒绝：成员「${targetUser.name}」账号已停用`,
        reasons: ['账号当前处于停用状态，所有访问请求均会被服务端拒绝。'],
        effectiveClearance: access.maxConfidentialityLevel,
        effectiveScopes,
      };
    }

    if (query.targetType === 'permission') {
      const action = String(query.permission || '').trim() as PermissionAction;
      const allowed = ctx.permissions.includes(action);
      const matchingBindings = (ctx.roleBindings || []).filter((b) => b.effectivePermissions.includes(action));
      if (allowed) {
        reasons.push(
          `命中授权来源：${matchingBindings.map((b) => (b.source === 'delegated' ? `${b.delegatorName}代理委托(${b.role.name})` : b.role.name)).join('、') || ctx.role.name}`
        );
      } else {
        reasons.push(`当前生效的 ${ctx.roles.length} 个角色均未包含动作权限 ${action}。`);
      }
      return {
        allowed,
        targetType: 'permission',
        summary: allowed ? `允许执行动作 ${action}` : `拒绝执行动作 ${action}`,
        reasons,
        effectiveClearance: access.maxConfidentialityLevel,
        effectiveScopes,
      };
    }

    if (query.targetType === 'department') {
      const deptId = String(query.departmentId || '').trim();
      const dept = this.db.getDepartments().find((d) => d.id === deptId);
      if (!dept) {
        return {
          allowed: false,
          targetType: 'department',
          summary: `目标部门 ${deptId} 不存在`,
          reasons: ['未在组织架构树中找到该部门节点。'],
          effectiveClearance: access.maxConfidentialityLevel,
          effectiveScopes,
        };
      }
      const mode = query.mode || 'read';
      const allowed = mode === 'write' ? this.canManageDepartment(ctx, dept.id) : this.canAccessDepartmentScope(ctx, dept.id);
      if (access.isEnterprise) {
        reasons.push('持有「全企业数据」范围角色，覆盖所有部门。');
      } else if (allowed) {
        reasons.push(`部门「${dept.name}」位于成员有效${mode === 'write' ? '管理' : '可读'}部门集合内（含多级子部门树/自定义多部门/代理委托并集）。`);
      } else {
        reasons.push(`部门「${dept.name}」不在成员有效${mode === 'write' ? '管理' : '可读'}部门集合内。`);
      }
      return {
        allowed,
        targetType: 'department',
        summary: allowed ? `允许${mode === 'write' ? '管理' : '查看'}部门「${dept.name}」` : `拒绝${mode === 'write' ? '管理' : '查看'}部门「${dept.name}」`,
        reasons,
        effectiveClearance: access.maxConfidentialityLevel,
        effectiveScopes,
      };
    }

    if (query.targetType === 'workitem') {
      const wi = this.db.getWorkItems().find((w) => w.id === query.workItemId);
      if (!wi) {
        return {
          allowed: false,
          targetType: 'workitem',
          summary: `目标任务 ${query.workItemId || ''} 不存在`,
          reasons: ['未找到该工作事项。'],
          effectiveClearance: access.maxConfidentialityLevel,
          effectiveScopes,
        };
      }
      const mode = query.mode || 'read';
      const hasActionPerm = this.hasPermission(ctx, mode === 'write' ? 'workitem:write' : 'workitem:read');
      const level = wi.confidentialityLevel || 'public';
      const aclDecision = this.evaluateResourceAccessDecision(
        ctx,
        { resourceType: 'workitem', resourceId: wi.id, departmentId: wi.departmentId, confidentialityLevel: level, priority: wi.priority, tags: wi.tags },
        mode
      );
      const scopeOk = mode === 'write'
        ? this.canModifyWorkItem(ctx, wi.ownerId, wi.assigneeId, wi.departmentId, wi.projectId, level, { workItemId: wi.id, priority: wi.priority, tags: wi.tags })
        : this.canReadWorkItem(ctx, wi);
      const allowed = hasActionPerm && scopeOk;
      if (!hasActionPerm) reasons.push(`缺少功能权限：${mode === 'write' ? 'workitem:write' : 'workitem:read'}。`);
      if (aclDecision.decision === 'deny' && aclDecision.reason) {
        reasons.push(`强制拒绝覆盖：${aclDecision.reason}。`);
      } else if (aclDecision.decision === 'allow' && aclDecision.reason) {
        reasons.push(`特例/ABAC 放行：${aclDecision.reason}。`);
      } else {
        const isParticipant = wi.ownerId === targetUser.id || (wi.assigneeType !== 'agent' && wi.assigneeId === targetUser.id);
        const clearanceOk = isParticipant || this.canMeetConfidentiality(ctx, level);
        if (!clearanceOk) {
          reasons.push(`密级拦截：任务密级为「${CONFIDENTIALITY_LABELS[level]}」，高于成员密级上限「${CONFIDENTIALITY_LABELS[access.maxConfidentialityLevel]}」。`);
        } else if (!scopeOk) {
          reasons.push(`数据范围隔离：成员无权${mode === 'write' ? '编辑' : '查看'}部门 ${wi.departmentId} 下非本人参与的任务。`);
        } else if (allowed) {
          reasons.push(`功能权限、密级上限（${CONFIDENTIALITY_LABELS[access.maxConfidentialityLevel]} ≥ ${CONFIDENTIALITY_LABELS[level]}）与数据范围均校验通过。`);
        }
      }
      return {
        allowed,
        targetType: 'workitem',
        summary: allowed ? `允许${mode === 'write' ? '编辑' : '查看'}任务「${wi.title}」` : `拒绝${mode === 'write' ? '编辑' : '查看'}任务「${wi.title}」`,
        reasons,
        effectiveClearance: access.maxConfidentialityLevel,
        effectiveScopes,
      };
    }

    if (query.targetType === 'knowledge_doc') {
      const docRow = this.db.db.prepare('SELECT id, title, department_id, tags_json FROM knowledge_documents WHERE id = ?')
        .get(String(query.knowledgeDocId || '').trim()) as { id: string; title: string; department_id: string | null; tags_json: string | null } | undefined;
      if (!docRow) {
        return {
          allowed: false,
          targetType: 'knowledge_doc',
          summary: `目标知识文档 ${query.knowledgeDocId || ''} 不存在`,
          reasons: ['未在知识库中找到该文档。'],
          effectiveClearance: access.maxConfidentialityLevel,
          effectiveScopes,
        };
      }
      let tags: string[] = [];
      try { tags = docRow.tags_json ? JSON.parse(docRow.tags_json) : []; } catch { tags = []; }
      const mode = query.mode || 'read';
      const hasActionPerm = this.hasPermission(ctx, mode === 'write' ? 'knowledge:write' : 'knowledge:read');
      const aclDecision = this.evaluateResourceAccessDecision(
        ctx,
        { resourceType: 'knowledge_doc', resourceId: docRow.id, departmentId: docRow.department_id, tags },
        mode
      );
      const scopeOk = mode === 'write'
        ? this.canModifyKnowledgeDocument(ctx, { id: docRow.id, departmentId: docRow.department_id, tags })
        : this.canReadKnowledgeDocument(ctx, { id: docRow.id, departmentId: docRow.department_id, tags });
      const allowed = hasActionPerm && scopeOk;
      if (!hasActionPerm) reasons.push(`缺少功能权限：${mode === 'write' ? 'knowledge:write' : 'knowledge:read'}。`);
      if (aclDecision.decision === 'deny' && aclDecision.reason) {
        reasons.push(`强制拒绝覆盖：${aclDecision.reason}。`);
      } else if (aclDecision.decision === 'allow' && aclDecision.reason) {
        reasons.push(`特例/ABAC 放行：${aclDecision.reason}。`);
      } else if (!scopeOk) {
        reasons.push(`部门隔离：该知识文档归属部门 ${docRow.department_id}，不在成员可见范围内。`);
      } else if (allowed) {
        reasons.push('功能权限与知识库归属范围校验通过。');
      }
      return {
        allowed,
        targetType: 'knowledge_doc',
        summary: allowed ? `允许${mode === 'write' ? '编辑' : '查看'}知识文档「${docRow.title}」` : `拒绝${mode === 'write' ? '编辑' : '查看'}知识文档「${docRow.title}」`,
        reasons,
        effectiveClearance: access.maxConfidentialityLevel,
        effectiveScopes,
      };
    }

    const prj = this.db.getProjects().find((p) => p.id === query.projectId);
    if (!prj) {
      return {
        allowed: false,
        targetType: 'project',
        summary: `目标项目 ${query.projectId || ''} 不存在`,
        reasons: ['未找到该项目。'],
        effectiveClearance: access.maxConfidentialityLevel,
        effectiveScopes,
      };
    }
    const mode = query.mode || 'read';
    const hasActionPerm = this.hasPermission(ctx, mode === 'write' ? 'project:write' : 'project:read');
    const level = prj.confidentialityLevel || 'public';
    const aclDecision = this.evaluateResourceAccessDecision(
      ctx,
      { resourceType: 'project', resourceId: prj.id, departmentId: prj.departmentId, confidentialityLevel: level, priority: prj.priority },
      mode
    );
    const scopeOk = mode === 'write' ? this.canManageProject(ctx, prj) : this.canReadProject(ctx, prj);
    const allowed = hasActionPerm && scopeOk;
    if (!hasActionPerm) reasons.push(`缺少功能权限：${mode === 'write' ? 'project:write' : 'project:read'}。`);
    if (aclDecision.decision === 'deny' && aclDecision.reason) {
      reasons.push(`强制拒绝覆盖：${aclDecision.reason}。`);
    } else if (aclDecision.decision === 'allow' && aclDecision.reason) {
      reasons.push(`特例/ABAC 放行：${aclDecision.reason}。`);
    } else {
      const clearanceOk = prj.ownerId === targetUser.id || this.canMeetConfidentiality(ctx, level);
      if (!clearanceOk) {
        reasons.push(`密级拦截：项目密级为「${CONFIDENTIALITY_LABELS[level]}」，高于成员密级上限「${CONFIDENTIALITY_LABELS[access.maxConfidentialityLevel]}」。`);
      } else if (!scopeOk) {
        reasons.push(`数据范围隔离：成员既不在项目所属部门 ${prj.departmentId} 授权范围内，也未加入该项目成员 ACL。`);
      } else if (allowed) {
        reasons.push(`功能权限、密级上限（${CONFIDENTIALITY_LABELS[access.maxConfidentialityLevel]} ≥ ${CONFIDENTIALITY_LABELS[level]}）与项目访问范围均校验通过。`);
      }
    }
    return {
      allowed,
      targetType: 'project',
      summary: allowed ? `允许${mode === 'write' ? '管理' : '查看'}项目「${prj.name}」` : `拒绝${mode === 'write' ? '管理' : '查看'}项目「${prj.name}」`,
      reasons,
      effectiveClearance: access.maxConfidentialityLevel,
      effectiveScopes,
    };
  }

  public denyWithAudit(
    res: Response,
    ctx: AuthContext,
    opts: { entityType: AuditEvent['entityType']; entityId: string; action: string; detail: string; message: string }
  ) {
    this.recordAudit({
      actorType: 'human', actorId: ctx.user.id, actorName: ctx.user.name, category: '权限变更',
      entityType: opts.entityType, entityId: opts.entityId, action: opts.action, result: '拒绝', detail: opts.detail,
    });
    res.status(403).json({ error: opts.message, code: 'FORBIDDEN' });
  }

  public requireAuth = (req: Request, res: Response, next: NextFunction) => {
    const { token, source } = extractSessionTokenFromRequest(req);
    if (source === 'cookie') {
      const csrfCheck = verifyCookieMutationCsrf(req);
      if (!csrfCheck.ok) { res.status(403).json({ error: csrfCheck.error, code: 'CSRF_FORBIDDEN' }); return; }
    }
    const ctx = this.resolveSession(token);
    if (!ctx) {
      if (source === 'cookie') clearSessionCookie(req, res);
      res.status(401).json({ error: '未登录或服务端会话已失效，请重新登录', code: 'UNAUTHORIZED' });
      return;
    }
    req.auth = ctx;
    next();
  };

  public requirePermission = (action: PermissionAction) => (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth) { res.status(401).json({ error: '未认证请求', code: 'UNAUTHORIZED' }); return; }
    if (!this.hasPermission(req.auth, action)) {
      this.recordAudit({
        actorType: 'human', actorId: req.auth.user.id, actorName: req.auth.user.name, category: '权限变更',
        entityType: 'Auth', entityId: req.path, action: `越权操作拦截 (${action})`, result: '拒绝',
        detail: `${req.auth.user.name}（角色：${req.auth.roles.map((r) => r.name).join(' + ')}）尝试执行受限操作 ${action}，服务端已返回 403 拦截。`,
      });
      res.status(403).json({ error: `权限不足：当前账号无权执行操作 ${action}`, code: 'FORBIDDEN', requiredPermission: action });
      return;
    }
    next();
  };

  public requireAnyPermission = (...actions: PermissionAction[]) => (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth) { res.status(401).json({ error: '未认证请求', code: 'UNAUTHORIZED' }); return; }
    if (!actions.some((action) => this.hasPermission(req.auth!, action))) {
      const label = actions.join(' / ');
      this.recordAudit({
        actorType: 'human', actorId: req.auth.user.id, actorName: req.auth.user.name, category: '权限变更',
        entityType: 'Auth', entityId: req.path, action: `越权操作拦截 (${label})`, result: '拒绝',
        detail: `${req.auth.user.name}（角色：${req.auth.roles.map((r) => r.name).join(' + ')}）尝试执行受限操作 ${label}，服务端已返回 403 拦截。`,
      });
      res.status(403).json({ error: `权限不足：需要具备 ${label} 任一权限`, code: 'FORBIDDEN', requiredPermissions: actions });
      return;
    }
    next();
  };
}
