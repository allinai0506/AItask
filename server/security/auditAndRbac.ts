import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  Approval, AuditEvent, Department, Evidence, Execution, Project, ProjectMember, ProjectMemberRole,
  RiskAlert, Role, RoleDataScope, Signal, Source, TaskDependency, TransactionRecord, User,
  WorkDiscovery, WorkItem, WorkflowDefinition, WorkflowRun,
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
  | 'org:manage' | 'role:manage';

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
  'org:manage', 'role:manage',
];

export const VALID_PERMISSION_SET = new Set<string>(ALL_PERMISSION_ACTIONS);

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
  organization: ['org:manage', 'role:manage'],
};

export interface RoleMatrixEntry {
  roleId?: string;
  roleCode: string;
  roleName: string;
  dataScope: DataScopeType;
  dataScopeLabel: string;
  customDepartmentIds?: string[];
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
      organization: [['org:manage', 'role:manage'], '组织架构治理、角色权限策略配置与非生产环境基准数据管理'],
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
      organization: [[], '禁止系统级组织管理、角色策略修改与库重置 (403)'],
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

export interface AuthContext {
  user: User;
  role: Role;
  roles: Role[];
  permissions: PermissionAction[];
  token: string;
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
  constructor(private readonly db: HAFlowDatabase) {}

  private resolveSessionSigningKey(): { key: Buffer; persistent: boolean } {
    const explicit = readConfiguredSecret('SESSION_SECRET');
    if (explicit) return { key: crypto.createHmac('sha256', 'haflow-session-v1-secret').update(explicit).digest(), persistent: true };
    const adminPass = readConfiguredSecret('ADMIN_INITIAL_PASSWORD');
    if (adminPass && adminPass.length >= 12) {
      return { key: crypto.createHmac('sha256', 'haflow-session-v1-admin-derived').update(adminPass).digest(), persistent: true };
    }
    return { key: PROCESS_FALLBACK_SIGNING_KEY, persistent: false };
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

  public resolveRolesForUser(user: User, allRoles?: Role[]): Role[] {
    const roles = allRoles || this.db.getRoles();
    const roleMap = new Map(roles.map((r) => [r.id, r]));
    const wantedIds = Array.from(new Set([user.roleId, ...(user.roleIds || [])].filter(Boolean)));
    const resolved = wantedIds.map((id) => roleMap.get(id)).filter((r): r is Role => Boolean(r));
    if (resolved.length > 0) return resolved;
    return roles[0] ? [roles[0]] : [];
  }

  public resolvePermissionsForRoles(roles: Role[]): PermissionAction[] {
    const merged = new Set<PermissionAction>();
    for (const r of roles) {
      for (const p of this.resolvePermissionsForRole(r)) merged.add(p);
    }
    return Array.from(merged);
  }

  private issueSessionRow(user: User, nowMs = Date.now()) {
    const userRoles = this.resolveRolesForUser(user);
    const role = userRoles[0];
    const expiresMs = nowMs + this.getSessionTtlMinutes() * 60 * 1000;
    const token = this.issueSignedSessionToken(user.id, nowMs, expiresMs);
    const createdAtIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(expiresMs).toISOString();
    this.db.db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_active_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)')
      .run(hashToken(token), user.id, createdAtIso, expiresAt, createdAtIso);
    return { token, role, roles: userRoles, permissions: this.resolvePermissionsForRoles(userRoles), expiresAt };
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
    const revokedAt = new Date().toISOString();
    if (exceptToken) {
      this.db.db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND token_hash != ? AND revoked_at IS NULL')
        .run(revokedAt, userId, hashToken(exceptToken));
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
    const sess = this.db.db.prepare('SELECT user_id, created_at, expires_at, last_active_at, revoked_at FROM sessions WHERE token_hash = ?').get(tokenHash) as
      | { user_id: string; created_at: string; expires_at: string; last_active_at: string | null; revoked_at: string | null } | undefined;

    let userId: string;
    if (sess) {
      if (sess.revoked_at) return null;
      const expiresMs = new Date(sess.expires_at).getTime();
      const lastActiveMs = new Date(sess.last_active_at || sess.created_at).getTime();
      const expired = !Number.isFinite(expiresMs) || expiresMs < nowMs;
      const idle = Number.isFinite(lastActiveMs) && nowMs - lastActiveMs > this.getSessionIdleMinutes() * 60 * 1000;
      if (expired || idle) {
        this.db.db.prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ?').run(new Date(nowMs).toISOString(), tokenHash);
        return null;
      }
      if (!Number.isFinite(lastActiveMs) || nowMs - lastActiveMs > 60_000) {
        this.db.db.prepare('UPDATE sessions SET last_active_at = ? WHERE token_hash = ?').run(new Date(nowMs).toISOString(), tokenHash);
      }
      userId = sess.user_id;
    } else {
      const signed = this.verifySignedSessionToken(token, nowMs);
      if (!signed) return null;
      userId = signed.uid;
      if (!this.db.getUsers().some((u) => u.id === userId && u.active)) return null;
      this.db.db.prepare('INSERT OR IGNORE INTO sessions (token_hash, user_id, created_at, expires_at, last_active_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)')
        .run(tokenHash, userId, new Date(signed.iat).toISOString(), new Date(signed.exp).toISOString(), new Date(nowMs).toISOString());
    }

    const user = this.db.getUsers().find((u) => u.id === userId && u.active);
    if (!user) return null;
    const roles = this.resolveRolesForUser(user);
    const primaryRole = roles[0];
    return primaryRole ? { user, role: primaryRole, roles, permissions: this.resolvePermissionsForRoles(roles), token } : null;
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
    const builtinDef = role.isSystem !== false ? RBAC_POLICY_MATRIX[role.code as RoleCode] : undefined;
    const isUneditedBuiltin = Boolean(
      builtinDef &&
      scope === builtinDef.dataScope &&
      ROLE_PERMISSION_MATRIX[role.code]?.length === perms.size &&
      ROLE_PERMISSION_MATRIX[role.code].every((p) => perms.has(p))
    );
    if (isUneditedBuiltin && builtinDef) {
      return { ...builtinDef, roleId: role.id, roleName: role.name, customDepartmentIds: customDeptIds, isSystem: true };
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
      isSystem: Boolean(role.isSystem),
      resources,
    };
  }

  public hasPermission = (ctx: AuthContext, action: PermissionAction): boolean => ctx.permissions.includes(action);

  public getPolicyMatrix(): RoleMatrixEntry[] {
    const dbRoles = this.db.getRoles();
    return dbRoles.length > 0
      ? dbRoles.map((r) => this.buildRoleMatrixEntry(r))
      : (['EXECUTIVE', 'DEPT_LEAD', 'INTEGRATION_ADMIN', 'MEMBER'] as RoleCode[]).map((c) => ({ ...RBAC_POLICY_MATRIX[c], isSystem: true }));
  }

  public getRolePolicy = (ctx: AuthContext): RoleMatrixEntry => this.buildRoleMatrixEntry(ctx.role);

  public resolveEffectiveDataAccess(ctx: AuthContext): {
    isEnterprise: boolean;
    manageDeptIds: Set<string>;
    readDeptIds: Set<string>;
    allowProjectRead: boolean;
    isStrictSelfOnly: boolean;
    hasIntegrationScope: boolean;
  } {
    const roles = ctx.roles && ctx.roles.length > 0 ? ctx.roles : [ctx.role];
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

    for (const r of roles) {
      const scope = this.resolveDataScopeForRole(r);
      if (scope !== 'self') hasNonSelfScope = true;
      if (scope === 'enterprise') {
        isEnterprise = true;
      } else if (scope === 'dept_and_sub') {
        for (const did of this.db.getDepartmentDescendantIds(ctx.user.departmentId)) {
          manageDeptIds.add(did);
          readDeptIds.add(did);
        }
      } else if (scope === 'department') {
        manageDeptIds.add(ctx.user.departmentId);
        readDeptIds.add(ctx.user.departmentId);
      } else if (scope === 'custom_departments') {
        const validIds = getValidDeptIds();
        for (const did of r.customDepartmentIds || []) {
          if (validIds.has(did)) {
            manageDeptIds.add(did);
            readDeptIds.add(did);
          }
        }
      } else if (scope === 'self_department') {
        readDeptIds.add(ctx.user.departmentId);
      } else if (scope === 'integration') {
        readDeptIds.add(ctx.user.departmentId);
        hasIntegrationScope = true;
      }
      // 'project' and 'self' intentionally do NOT add user.departmentId to readDeptIds
    }

    return {
      isEnterprise,
      manageDeptIds,
      readDeptIds,
      allowProjectRead: hasNonSelfScope,
      isStrictSelfOnly: !isEnterprise && !hasNonSelfScope,
      hasIntegrationScope,
    };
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

  public canReadWorkItem(ctx: AuthContext, wi: Pick<WorkItem, 'departmentId' | 'ownerId' | 'assigneeId'> & { projectId?: string | null; assigneeType?: string }): boolean {
    const access = this.resolveEffectiveDataAccess(ctx);
    if (access.isEnterprise) return true;
    if (wi.ownerId === ctx.user.id || (wi.assigneeType !== 'agent' && wi.assigneeId === ctx.user.id)) return true;
    if (access.readDeptIds.has(wi.departmentId)) return true;
    if (access.allowProjectRead && wi.projectId && this.getProjectMemberRole(ctx, wi.projectId) !== null) return true;
    return false;
  }

  public canModifyWorkItem(ctx: AuthContext, ownerId: string, assigneeId: string, departmentId: string, projectId?: string | null): boolean {
    const access = this.resolveEffectiveDataAccess(ctx);
    if (access.isEnterprise || access.manageDeptIds.has(departmentId)) return true;
    if (access.allowProjectRead) {
      const mRole = this.getProjectMemberRole(ctx, projectId);
      if (mRole === 'project_admin' || mRole === 'project_editor') return true;
    }
    return (ctx.user.id === ownerId || ctx.user.id === assigneeId) && (access.isStrictSelfOnly || access.readDeptIds.size === 0 || access.readDeptIds.has(departmentId) || ctx.user.departmentId === departmentId);
  }

  public canAcceptWorkItem = (ctx: AuthContext, wi: Pick<WorkItem, 'departmentId' | 'projectId'>): boolean =>
    this.canManageDepartment(ctx, wi.departmentId) || this.getProjectMemberRole(ctx, wi.projectId) === 'project_admin';

  public canCreateWorkItemInScope(
    ctx: AuthContext,
    target: { departmentId: string; ownerId?: string; projectId?: string | null },
    projects: Project[]
  ): { allowed: boolean; reason?: string } {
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

  public canReadProject = (ctx: AuthContext, prj: Pick<Project, 'departmentId'> & { id?: string; ownerId?: string }): boolean => {
    const access = this.resolveEffectiveDataAccess(ctx);
    if (access.isEnterprise) return true;
    if (prj.ownerId && prj.ownerId === ctx.user.id) return true;
    if (access.readDeptIds.has(prj.departmentId)) return true;
    if (access.allowProjectRead && prj.id && this.getProjectMemberRole(ctx, prj.id) !== null) return true;
    return false;
  };

  public canManageProject = (ctx: AuthContext, prj: Pick<Project, 'departmentId'> & { id?: string }): boolean =>
    this.canManageDepartment(ctx, prj.departmentId) || Boolean(prj.id && this.getProjectMemberRole(ctx, prj.id) === 'project_admin');

  public canReadExecution(ctx: AuthContext, ex: Execution, workItems: WorkItem[]): boolean {
    if (this.isEnterpriseScope(ctx)) return true;
    const wi = workItems.find((w) => w.id === ex.workItemId);
    return Boolean(wi && this.canReadWorkItem(ctx, wi));
  }

  public canExecuteWorkItem = (ctx: AuthContext, wi: WorkItem): boolean =>
    this.canModifyWorkItem(ctx, wi.ownerId, wi.assigneeId, wi.departmentId, wi.projectId);

  public canControlExecution = (ctx: AuthContext, wi: WorkItem): boolean =>
    this.hasPermission(ctx, 'execution:control') && this.canAcceptWorkItem(ctx, wi);

  public canReadPersonalData = (ctx: AuthContext, targetUser: Pick<User, 'id' | 'departmentId'>): boolean => {
    const access = this.resolveEffectiveDataAccess(ctx);
    return access.isEnterprise || targetUser.id === ctx.user.id || access.manageDeptIds.has(targetUser.departmentId);
  };

  public sanitizeUserForAuth(ctx: AuthContext, user: User): User {
    if (this.canReadPersonalData(ctx, user)) return user;
    return { ...user, weeklyCapacityPoints: 0, availableHoursPerWeek: undefined, historicalOnTimeRate: undefined, historicalCompletedCount: undefined };
  }

  public canReadSignal(ctx: AuthContext, sig: Signal, users: User[], workItems: WorkItem[], projects: Project[]): boolean {
    const access = this.resolveEffectiveDataAccess(ctx);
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
    const scopedUsers = new Set(users.filter((u) => access.readDeptIds.has(u.departmentId)).map((u) => u.id));
    if (sig.relatedUserIds.some((uid) => scopedUsers.has(uid))) return true;
    if (sig.sevenElementsDraft?.ownerId && scopedUsers.has(sig.sevenElementsDraft.ownerId)) return true;
    return sig.processingHistory.some((h) => {
      const actor = users.find((u) => u.name === h.actor);
      return Boolean(actor && access.readDeptIds.has(actor.departmentId));
    });
  }

  public canReadDiscovery(ctx: AuthContext, disc: WorkDiscovery, signals: Signal[], workItems: WorkItem[], projects: Project[], users: User[]): boolean {
    if (!this.hasPermission(ctx, 'discovery:read')) return false;
    const access = this.resolveEffectiveDataAccess(ctx);
    if (access.isEnterprise) return true;
    if (disc.suggestedProjectDraft?.departmentId && access.readDeptIds.has(disc.suggestedProjectDraft.departmentId)) return true;
    if (disc.suggestedWorkItemDraft?.departmentId && access.readDeptIds.has(disc.suggestedWorkItemDraft.departmentId)) return true;
    if (disc.relatedWorkItemIds.some((id) => {
      const wi = workItems.find((w) => w.id === id);
      return Boolean(wi && this.canReadWorkItem(ctx, wi));
    })) return true;
    return disc.relatedSignalIds.some((id) => {
      const sig = signals.find((s) => s.id === id);
      return Boolean(sig && this.canReadSignal(ctx, sig, users, workItems, projects));
    });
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
    if (access.isEnterprise) return raw;
    const projects = raw.projects.filter((p) => this.canReadProject(ctx, p));
    const projectIds = new Set(projects.map((p) => p.id));
    const projectMembers = raw.projectMembers.filter((m) => projectIds.has(m.projectId));
    const visibleDeptIds = new Set<string>([ctx.user.departmentId, ...access.readDeptIds, ...projects.map((p) => p.departmentId)]);
    const memberUserIds = new Set(projectMembers.map((m) => m.userId));
    const workItems = raw.workItems.filter((w) => this.canReadWorkItem(ctx, w));
    const workItemIds = new Set(workItems.map((w) => w.id));
    const discoveries = raw.discoveries.filter((d) => this.canReadDiscovery(ctx, d, raw.signals, raw.workItems, raw.projects, raw.users));
    const discoveryIds = new Set(discoveries.map((d) => d.id));
    const visibleUsers = access.isStrictSelfOnly
      ? raw.users.filter((u) => u.id === ctx.user.id)
      : raw.users.filter((u) => u.id === ctx.user.id || access.readDeptIds.has(u.departmentId) || memberUserIds.has(u.id));
    return {
      departments: raw.departments.filter((d) => visibleDeptIds.has(d.id)),
      users: visibleUsers.map((u) => this.sanitizeUserForAuth(ctx, u)),
      sources: this.hasPermission(ctx, 'connector:read') ? raw.sources : [],
      signals: raw.signals.filter((s) => this.canReadSignal(ctx, s, raw.users, raw.workItems, raw.projects)),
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
