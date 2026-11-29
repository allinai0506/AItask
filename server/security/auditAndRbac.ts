import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  Approval,
  AuditEvent,
  Department,
  Evidence,
  Execution,
  Project,
  ProjectMember,
  ProjectMemberRole,
  RiskAlert,
  Role,
  RoleDataScope,
  Signal,
  Source,
  TaskDependency,
  TransactionRecord,
  User,
  WorkDiscovery,
  WorkItem,
  WorkflowDefinition,
  WorkflowRun,
} from '../../src/types/domain';
import { HAFlowDatabase, isProductionRuntime } from '../db/database';
import {
  hashPasswordWithSalt,
  nowTimestamp,
  verifyPasswordHash,
} from '../db/seedBootstrap';
import { readConfiguredSecret } from './runtimeConfig';

export type RoleCode = 'EXECUTIVE' | 'DEPT_LEAD' | 'INTEGRATION_ADMIN' | 'MEMBER';

export type ResourceType =
  | 'workitem'
  | 'project'
  | 'signal'
  | 'execution'
  | 'discovery'
  | 'risk'
  | 'connector'
  | 'workflow'
  | 'transaction'
  | 'analytics'
  | 'audit'
  | 'organization';

export type DataScopeType = RoleDataScope;

export type PermissionAction =
  | 'workitem:read'
  | 'workitem:write'
  | 'workitem:delete'
  | 'workitem:accept'
  | 'project:read'
  | 'project:write'
  | 'signal:read'
  | 'signal:write'
  | 'execution:read'
  | 'execution:control'
  | 'agent:execute_standard'
  | 'agent:execute_high_risk'
  | 'discovery:read'
  | 'discovery:synthesize'
  | 'discovery:approve'
  | 'risk:read'
  | 'risk:scan'
  | 'risk:manage'
  | 'connector:read'
  | 'connector:manage'
  | 'workflow:read'
  | 'workflow:manage'
  | 'workflow:approve'
  | 'transaction:read'
  | 'analytics:self'
  | 'analytics:department'
  | 'analytics:enterprise'
  | 'audit:read'
  | 'org:manage';

export const ALL_PERMISSION_ACTIONS: PermissionAction[] = [
  'workitem:read',
  'workitem:write',
  'workitem:delete',
  'workitem:accept',
  'project:read',
  'project:write',
  'signal:read',
  'signal:write',
  'execution:read',
  'execution:control',
  'agent:execute_standard',
  'agent:execute_high_risk',
  'discovery:read',
  'discovery:synthesize',
  'discovery:approve',
  'risk:read',
  'risk:scan',
  'risk:manage',
  'connector:read',
  'connector:manage',
  'workflow:read',
  'workflow:manage',
  'workflow:approve',
  'transaction:read',
  'analytics:self',
  'analytics:department',
  'analytics:enterprise',
  'audit:read',
  'org:manage',
];

export const VALID_PERMISSION_SET = new Set<string>(ALL_PERMISSION_ACTIONS);

export const DATA_SCOPE_LABELS: Record<DataScopeType, string> = {
  enterprise: '全企业授权范围',
  department: '仅授权所属部门范围',
  project: '仅授权参与项目 + 本人任务范围',
  integration: '仅系统集成管理 + 本人任务协同',
  self_department: '仅本部门只读 + 本人任务执行（严禁跨部门读取）',
};

const RESOURCE_ACTION_MAP: Record<ResourceType, PermissionAction[]> = {
  workitem: ['workitem:read', 'workitem:write', 'workitem:delete', 'workitem:accept'],
  project: ['project:read', 'project:write'],
  signal: ['signal:read', 'signal:write'],
  execution: ['execution:read', 'execution:control', 'agent:execute_standard', 'agent:execute_high_risk'],
  discovery: ['discovery:read', 'discovery:synthesize', 'discovery:approve'],
  risk: ['risk:read', 'risk:scan', 'risk:manage'],
  connector: ['connector:read', 'connector:manage'],
  workflow: ['workflow:read', 'workflow:manage', 'workflow:approve'],
  transaction: ['transaction:read'],
  analytics: ['analytics:self', 'analytics:department', 'analytics:enterprise'],
  audit: ['audit:read'],
  organization: ['org:manage'],
};

export interface RoleMatrixEntry {
  roleId?: string;
  roleCode: string;
  roleName: string;
  dataScope: DataScopeType;
  dataScopeLabel: string;
  isSystem?: boolean;
  resources: Record<ResourceType, { actions: PermissionAction[]; scopeRule: string }>;
}

export const RBAC_POLICY_MATRIX: Record<RoleCode, RoleMatrixEntry> = {
  EXECUTIVE: {
    roleCode: 'EXECUTIVE',
    roleName: '企业高管',
    dataScope: 'enterprise',
    dataScopeLabel: '全企业授权范围',
    resources: {
      workitem: {
        actions: ['workitem:read', 'workitem:write', 'workitem:delete', 'workitem:accept'],
        scopeRule: '全企业所有部门工作事项',
      },
      project: {
        actions: ['project:read', 'project:write'],
        scopeRule: '全企业所有项目',
      },
      signal: {
        actions: ['signal:read', 'signal:write'],
        scopeRule: '全企业收件箱信号',
      },
      execution: {
        actions: ['execution:read', 'execution:control', 'agent:execute_standard', 'agent:execute_high_risk'],
        scopeRule: '全企业 Agent 调度、高风险授权及暂停/恢复/重试/接管',
      },
      discovery: {
        actions: ['discovery:read', 'discovery:synthesize', 'discovery:approve'],
        scopeRule: '全企业 AI 发现分析与审批立项',
      },
      risk: {
        actions: ['risk:read', 'risk:scan', 'risk:manage'],
        scopeRule: '全企业风险扫描、自动催办与干预处置',
      },
      connector: {
        actions: ['connector:read', 'connector:manage'],
        scopeRule: '全部企业连接器配置与回写',
      },
      workflow: {
        actions: ['workflow:read', 'workflow:manage', 'workflow:approve'],
        scopeRule: '全部低代码工作流编排、运行与审批',
      },
      transaction: {
        actions: ['transaction:read'],
        scopeRule: '全部跨系统事务账本与一致性检查',
      },
      analytics: {
        actions: ['analytics:self', 'analytics:department', 'analytics:enterprise'],
        scopeRule: '全企业经营看板与全员个人价值报告',
      },
      audit: {
        actions: ['audit:read'],
        scopeRule: '全企业不可变审计日志',
      },
      organization: {
        actions: ['org:manage'],
        scopeRule: '组织治理与非生产环境基准数据管理',
      },
    },
  },
  DEPT_LEAD: {
    roleCode: 'DEPT_LEAD',
    roleName: '部门负责人',
    dataScope: 'department',
    dataScopeLabel: '仅授权所属部门范围',
    resources: {
      workitem: {
        actions: ['workitem:read', 'workitem:write', 'workitem:delete', 'workitem:accept'],
        scopeRule: '仅限本部门工作事项（禁止跨部门读写/验收/删除）',
      },
      project: {
        actions: ['project:read', 'project:write'],
        scopeRule: '仅限本部门项目（禁止跨部门建项/改状态）',
      },
      signal: {
        actions: ['signal:read', 'signal:write'],
        scopeRule: '仅限关联本部门或本人采集的信号',
      },
      execution: {
        actions: ['execution:read', 'execution:control', 'agent:execute_standard', 'agent:execute_high_risk'],
        scopeRule: '仅限本部门任务的 Agent 执行、高风险启动与暂停/恢复/重试/接管',
      },
      discovery: {
        actions: ['discovery:read', 'discovery:synthesize', 'discovery:approve'],
        scopeRule: '仅限涉及本部门的 AI 工作发现查看与审批',
      },
      risk: {
        actions: ['risk:read', 'risk:scan', 'risk:manage'],
        scopeRule: '仅限本部门任务的风险扫描与处置',
      },
      connector: {
        actions: [],
        scopeRule: '禁止访问与配置企业连接器 (403)',
      },
      workflow: {
        actions: ['workflow:approve'],
        scopeRule: '仅允许审批指派给 DEPT_LEAD 的人工审批节点，禁止编排运行工作流',
      },
      transaction: {
        actions: [],
        scopeRule: '禁止读取跨系统事务账本 (403)',
      },
      analytics: {
        actions: ['analytics:self', 'analytics:department'],
        scopeRule: '仅限本部门效能诊断与本部门成员个人总结',
      },
      audit: {
        actions: ['audit:read'],
        scopeRule: '仅限本部门相关审计日志',
      },
      organization: {
        actions: [],
        scopeRule: '禁止系统级组织管理与库重置 (403)',
      },
    },
  },
  INTEGRATION_ADMIN: {
    roleCode: 'INTEGRATION_ADMIN',
    roleName: '系统集成管理员',
    dataScope: 'integration',
    dataScopeLabel: '仅系统集成管理 + 本人任务协同',
    resources: {
      workitem: {
        actions: ['workitem:read', 'workitem:write'],
        scopeRule: '仅可读取本部门/本人任务；写操作仅限本人负责或被指派任务，禁止验收与删除',
      },
      project: {
        actions: ['project:read'],
        scopeRule: '仅只读查看本部门项目，禁止建项/修改项目状态 (403)',
      },
      signal: {
        actions: ['signal:read', 'signal:write'],
        scopeRule: '仅限本人采集或本部门信号（不可跨部门转建任务）',
      },
      execution: {
        actions: ['execution:read', 'agent:execute_standard', 'agent:execute_high_risk'],
        scopeRule: '仅可读取本部门执行记录，且仅可对本人负责/被指派任务启动 Agent；禁止接管/暂停他人业务执行',
      },
      discovery: {
        actions: [],
        scopeRule: '禁止访问、分析或审批业务 AI 发现 (403)',
      },
      risk: {
        actions: ['risk:read'],
        scopeRule: '仅只读查看本部门风险，禁止业务风控扫描与人工处置 (403)',
      },
      connector: {
        actions: ['connector:read', 'connector:manage'],
        scopeRule: '授权范围内的连接器诊断、配置、映射测试、状态回写、消息发送与 Webhook 联调',
      },
      workflow: {
        actions: ['workflow:read', 'workflow:manage', 'workflow:approve'],
        scopeRule: '低代码工作流编排、发布、暂停/恢复、运行与集成节点审批',
      },
      transaction: {
        actions: ['transaction:read'],
        scopeRule: '跨系统事务账本与一致性监控',
      },
      analytics: {
        actions: ['analytics:self'],
        scopeRule: '仅限本人个人数据与个人总结（禁止读取他人个人绩效与全企业经营分析）',
      },
      audit: {
        actions: ['audit:read'],
        scopeRule: '仅限系统集成类审计日志与本人操作审计',
      },
      organization: {
        actions: [],
        scopeRule: '禁止系统级组织管理与库重置 (403)',
      },
    },
  },
  MEMBER: {
    roleCode: 'MEMBER',
    roleName: '核心执行成员',
    dataScope: 'self_department',
    dataScopeLabel: '仅本部门只读 + 本人任务执行（严禁跨部门读取）',
    resources: {
      workitem: {
        actions: ['workitem:read', 'workitem:write'],
        scopeRule: '仅可读取本部门任务（严禁读取他部门任务）；仅可创建本人负责的本部门任务及修改本人负责/被指派任务',
      },
      project: {
        actions: ['project:read'],
        scopeRule: '仅可读取本部门项目（严禁读取他部门项目与写操作）',
      },
      signal: {
        actions: ['signal:read', 'signal:write'],
        scopeRule: '仅限本人或本部门信号；转化任务仅限归属本部门与本人',
      },
      execution: {
        actions: ['execution:read', 'agent:execute_standard'],
        scopeRule: '仅可读取本部门执行记录（严禁读取他部门执行）；仅可对本人任务执行常规 Agent，禁止高风险启动及暂停/恢复/重试/接管',
      },
      discovery: {
        actions: ['discovery:read'],
        scopeRule: '仅只读查看涉及本部门的发现，禁止触发全库分析与审批立项 (403)',
      },
      risk: {
        actions: ['risk:read'],
        scopeRule: '仅只读查看本部门任务风险，禁止风控扫描、催办升级与人工处置 (403)',
      },
      connector: {
        actions: [],
        scopeRule: '禁止访问与操作企业连接器 (403)',
      },
      workflow: {
        actions: [],
        scopeRule: '禁止访问、编排、运行或审批低代码工作流 (403)',
      },
      transaction: {
        actions: [],
        scopeRule: '禁止访问跨系统事务账本 (403)',
      },
      analytics: {
        actions: ['analytics:self'],
        scopeRule: '仅限本人个人数据与个人总结（严禁读取其他部门或同事个人绩效数据）',
      },
      audit: {
        actions: [],
        scopeRule: '禁止读取审计日志 (403)',
      },
      organization: {
        actions: [],
        scopeRule: '禁止组织管理与库重置 (403)',
      },
    },
  },
};

function flattenRolePermissions(entry: RoleMatrixEntry): PermissionAction[] {
  const all = new Set<PermissionAction>();
  for (const res of Object.values(entry.resources)) {
    for (const act of res.actions) all.add(act);
  }
  return Array.from(all);
}

export const ROLE_PERMISSION_MATRIX: Record<string, PermissionAction[]> = {
  EXECUTIVE: flattenRolePermissions(RBAC_POLICY_MATRIX.EXECUTIVE),
  DEPT_LEAD: flattenRolePermissions(RBAC_POLICY_MATRIX.DEPT_LEAD),
  INTEGRATION_ADMIN: flattenRolePermissions(RBAC_POLICY_MATRIX.INTEGRATION_ADMIN),
  MEMBER: flattenRolePermissions(RBAC_POLICY_MATRIX.MEMBER),
};

export interface AuthContext {
  user: User;
  role: Role;
  permissions: PermissionAction[];
  token: string;
}

export type LoginResult =
  | {
      ok: true;
      token: string;
      user: User;
      role: Role;
      permissions: PermissionAction[];
      expiresAt: string;
      passwordMigrated: boolean;
    }
  | {
      ok: false;
      status: number;
      code:
        | 'PASSWORD_REQUIRED'
        | 'INVALID_CREDENTIALS'
        | 'AUTH_LOCKED'
        | 'DEMO_ACCOUNT_DISABLED_IN_PRODUCTION'
        | 'WEAK_PASSWORD_BLOCKED';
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
  demoAccounts?: Array<{
    id: string;
    name: string;
    email: string;
    title: string;
    roleName: string;
  }>;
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

const KNOWN_WEAK_PASSWORDS = new Set([
  'haflow123',
  '123456',
  '12345678',
  'password',
  'admin123',
  'admin',
  'qwerty',
  '11111111',
  'haflow@2026',
]);

export const SESSION_COOKIE_NAME = 'haflow_session';
const SIGNED_TOKEN_PREFIX = 'hf1';
const PROCESS_FALLBACK_SIGNING_KEY = crypto.randomBytes(32);

interface SignedSessionPayload {
  v: 1;
  uid: string;
  iat: number;
  exp: number;
  jti: string;
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

function isHttpsRequest(req: Request): boolean {
  const fwdProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return Boolean(req.secure || fwdProto === 'https');
}

export function setSessionCookie(req: Request, res: Response, token: string, ttlMinutes: number): void {
  const maxAgeSeconds = Math.max(60, Math.floor(ttlMinutes * 60));
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isHttpsRequest(req)) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.append('Set-Cookie', attrs.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (isHttpsRequest(req)) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.append('Set-Cookie', attrs.join('; '));
}

export function extractSessionTokenFromRequest(req: Request): {
  token: string;
  source: 'bearer' | 'cookie' | 'none';
} {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return { token: bearer, source: 'bearer' };
  }
  const cookies = parseCookieHeader(req.headers.cookie);
  const cookieToken = (cookies[SESSION_COOKIE_NAME] || '').trim();
  if (cookieToken) {
    return { token: cookieToken, source: 'cookie' };
  }
  return { token: '', source: 'none' };
}

function verifyCookieMutationCsrf(req: Request): { ok: true } | { ok: false; error: string } {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return { ok: true };
  }
  const originHeader = String(req.headers.origin || '').trim();
  const expectedHost = String(req.headers['x-forwarded-host'] || req.get('host') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();

  if (originHeader) {
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      if (!expectedHost || originHost !== expectedHost) {
        return { ok: false, error: '跨站请求被拒绝：Origin 与服务主机不匹配' };
      }
      return { ok: true };
    } catch {
      return { ok: false, error: '跨站请求被拒绝：非法 Origin 请求头' };
    }
  }

  const xRequestedWith = String(req.headers['x-requested-with'] || '').trim();
  if (!xRequestedWith) {
    return { ok: false, error: '跨站请求被拒绝：Cookie 认证写请求需携带同源 Origin 或 X-Requested-With 请求头' };
  }
  return { ok: true };
}

export function isProductionEnv(): boolean {
  return isProductionRuntime();
}

export function validateStrongPassword(password: string, minLength = 8): string | null {
  if (!password || password.length < minLength) {
    return `密码长度至少需要 ${minLength} 位`;
  }
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
    return '密码必须同时包含字母和数字';
  }
  if (KNOWN_WEAK_PASSWORDS.has(password.toLowerCase())) {
    return '禁止使用系统默认或常见弱密码';
  }
  return null;
}

export class SecurityService {
  constructor(private readonly db: HAFlowDatabase) {}

  private resolveSessionSigningKey(): { key: Buffer; persistent: boolean } {
    const explicitSecret = readConfiguredSecret('SESSION_SECRET');
    if (explicitSecret) {
      return {
        key: crypto.createHmac('sha256', 'haflow-session-v1-secret').update(explicitSecret).digest(),
        persistent: true,
      };
    }
    const adminPass = readConfiguredSecret('ADMIN_INITIAL_PASSWORD');
    if (adminPass && adminPass.length >= 12) {
      return {
        key: crypto.createHmac('sha256', 'haflow-session-v1-admin-derived').update(adminPass).digest(),
        persistent: true,
      };
    }
    return {
      key: PROCESS_FALLBACK_SIGNING_KEY,
      persistent: false,
    };
  }

  private issueSignedSessionToken(userId: string, issuedAtMs: number, expiresAtMs: number): string {
    const payload: SignedSessionPayload = {
      v: 1,
      uid: userId,
      iat: issuedAtMs,
      exp: expiresAtMs,
      jti: crypto.randomBytes(16).toString('hex'),
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signingInput = `${SIGNED_TOKEN_PREFIX}.${payloadB64}`;
    const { key } = this.resolveSessionSigningKey();
    const sigB64 = crypto.createHmac('sha256', key).update(signingInput).digest('base64url');
    return `${signingInput}.${sigB64}`;
  }

  private verifySignedSessionToken(token: string, nowMs: number): SignedSessionPayload | null {
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== SIGNED_TOKEN_PREFIX) return null;
    const [, payloadB64, sigB64] = parts;
    if (!payloadB64 || !sigB64) return null;

    const signingInput = `${SIGNED_TOKEN_PREFIX}.${payloadB64}`;
    const { key } = this.resolveSessionSigningKey();
    const expectedSig = crypto.createHmac('sha256', key).update(signingInput).digest();
    let providedSig: Buffer;
    try {
      providedSig = Buffer.from(sigB64, 'base64url');
    } catch {
      return null;
    }
    if (providedSig.length !== expectedSig.length || !crypto.timingSafeEqual(providedSig, expectedSig)) {
      return null;
    }

    try {
      const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Partial<SignedSessionPayload>;
      if (
        parsed.v !== 1 ||
        typeof parsed.uid !== 'string' ||
        !parsed.uid ||
        typeof parsed.iat !== 'number' ||
        !Number.isFinite(parsed.iat) ||
        typeof parsed.exp !== 'number' ||
        !Number.isFinite(parsed.exp) ||
        typeof parsed.jti !== 'string' ||
        !parsed.jti
      ) {
        return null;
      }
      if (parsed.exp < nowMs || parsed.iat > nowMs + 60_000) {
        return null;
      }
      return parsed as SignedSessionPayload;
    } catch {
      return null;
    }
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
    const mode = isProd
      ? 'production'
      : process.env.NODE_ENV === 'test'
        ? 'test'
        : 'development';

    const admin = this.db.getUserWithPasswordByIdOrEmail('usr-shen');
    const envAdminPass = (process.env.ADMIN_INITIAL_PASSWORD || '').trim();
    const requiresAdminClaim = Boolean(
      isProd && !envAdminPass && admin && (!admin.passwordHash || admin.mustChangePassword)
    );

    const status: AuthRuntimeStatus = {
      mode,
      allowTestAccounts: !isProd,
      demoResetAllowed: !isProd,
      requiresAdminClaim,
      sessionTtlMinutes: this.getSessionTtlMinutes(),
      sessionIdleMinutes: this.getSessionIdleMinutes(),
    };

    // Only expose non-sensitive test account identifiers in development/test (NEVER in production)
    if (!isProd) {
      const roles = this.db.getRoles();
      const users = this.db.getUsers();
      const showcaseIds = ['usr-shen', 'usr-lin', 'usr-chen', 'usr-he'];
      status.demoAccounts = showcaseIds
        .map((id) => users.find((u) => u.id === id))
        .filter((u): u is User => Boolean(u))
        .map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          title: u.title,
          roleName: roles.find((r) => r.id === u.roleId)?.name || '成员',
        }));
    }

    return status;
  }

  public recordAudit(entry: Omit<AuditEvent, 'id' | 'timestamp'>): AuditEvent {
    const normalizedResult: '成功' | '拒绝' | '失败' =
      entry.result === '拒绝' || entry.result === '失败' ? entry.result : '成功';
    const ev: AuditEvent = {
      ...entry,
      id: `AUD-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      timestamp: nowTimestamp(),
      actorId: String(entry.actorId || 'system').trim() || 'system',
      actorName: String(entry.actorName || '系统').trim() || '系统',
      entityId: String(entry.entityId || 'SYSTEM').trim() || 'SYSTEM',
      action: String(entry.action || '未命名操作').trim() || '未命名操作',
      result: normalizedResult,
      detail: String(entry.detail || entry.action || '操作已记录').trim() || '操作已记录',
    };
    return this.db.insertAuditLog(ev);
  }

  private getAttemptRecord(key: string): {
    failedCount: number;
    firstFailedAtMs: number;
    lockedUntilMs: number;
  } | null {
    const row = this.db.db
      .prepare(
        'SELECT failed_count, first_failed_at_ms, locked_until_ms FROM auth_login_attempts WHERE attempt_key = ?'
      )
      .get(key) as
      | { failed_count: number; first_failed_at_ms: number; locked_until_ms: number }
      | undefined;
    if (!row) return null;
    return {
      failedCount: Number(row.failed_count),
      firstFailedAtMs: Number(row.first_failed_at_ms),
      lockedUntilMs: Number(row.locked_until_ms),
    };
  }

  private recordFailedAttempt(key: string, nowMs: number): { failedCount: number; lockedUntilMs: number } {
    const existing = this.getAttemptRecord(key);
    let failedCount = 1;
    let firstFailedAtMs = nowMs;

    if (existing && nowMs - existing.firstFailedAtMs <= ATTEMPT_WINDOW_MS) {
      failedCount = existing.failedCount + 1;
      firstFailedAtMs = existing.firstFailedAtMs;
    }

    const lockedUntilMs = failedCount >= MAX_FAILED_ATTEMPTS ? nowMs + LOCKOUT_DURATION_MS : 0;
    this.db.db
      .prepare(
        `INSERT OR REPLACE INTO auth_login_attempts (attempt_key, failed_count, first_failed_at_ms, locked_until_ms)
         VALUES (?, ?, ?, ?)`
      )
      .run(key, failedCount, firstFailedAtMs, lockedUntilMs);

    return { failedCount, lockedUntilMs };
  }

  private clearFailedAttempts(key: string) {
    this.db.db.prepare('DELETE FROM auth_login_attempts WHERE attempt_key = ?').run(key);
  }

  public login(identifier: string, password?: string, clientIp = 'unknown'): LoginResult {
    const normalizedId = String(identifier || '').trim();
    const rawPassword = typeof password === 'string' ? password : '';

    // 1. STRICT RULE: Passwordless login by userId is completely prohibited
    if (!normalizedId || !rawPassword) {
      this.recordAudit({
        actorType: 'human',
        actorId: normalizedId || 'anonymous',
        actorName: normalizedId || '匿名访问者',
        category: '权限变更',
        entityType: 'Auth',
        entityId: normalizedId || 'LOGIN',
        action: '缺少密码的登录尝试被拒绝',
        result: '拒绝',
        detail: `来源 ${clientIp} 尝试使用账号「${normalizedId || '空'}」免密登录，已被服务端拦截。`,
      });
      return {
        ok: false,
        status: 400,
        code: 'PASSWORD_REQUIRED',
        error: '请输入企业账号（邮箱或工号）与登录密码，系统禁止仅凭用户 ID 免密登录',
      };
    }

    const nowMs = Date.now();
    const attemptKey = `id:${normalizedId.toLowerCase()}`;
    const existingAttempt = this.getAttemptRecord(attemptKey);
    if (existingAttempt && existingAttempt.lockedUntilMs > nowMs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((existingAttempt.lockedUntilMs - nowMs) / 1000));
      this.recordAudit({
        actorType: 'human',
        actorId: normalizedId,
        actorName: normalizedId,
        category: '权限变更',
        entityType: 'Auth',
        entityId: normalizedId,
        action: '账号锁定拦截登录尝试',
        result: '拒绝',
        detail: `账号 ${normalizedId}（来源 ${clientIp}）处于失败锁定窗口内，剩余 ${retryAfterSeconds} 秒。`,
      });
      return {
        ok: false,
        status: 429,
        code: 'AUTH_LOCKED',
        error: `登录失败次数过多，该账号已临时锁定，请 ${Math.ceil(retryAfterSeconds / 60)} 分钟后再试`,
        retryAfterSeconds,
      };
    }

    const found = this.db.getUserWithPasswordByIdOrEmail(normalizedId);
    const isProd = isProductionEnv();

    if (!found || !found.active) {
      const fail = this.recordFailedAttempt(attemptKey, nowMs);
      const remaining = Math.max(0, MAX_FAILED_ATTEMPTS - fail.failedCount);
      return {
        ok: false,
        status: fail.lockedUntilMs > nowMs ? 429 : 401,
        code: fail.lockedUntilMs > nowMs ? 'AUTH_LOCKED' : 'INVALID_CREDENTIALS',
        error:
          fail.lockedUntilMs > nowMs
            ? '连续登录失败次数过多，已触发 15 分钟安全锁定'
            : `账号或密码错误（剩余 ${remaining} 次尝试机会）`,
        remainingAttempts: remaining,
      };
    }

    // 2. Production guard: block demo/test accounts and weak default passwords in production
    if (isProd) {
      const envAdminPass = (process.env.ADMIN_INITIAL_PASSWORD || '').trim();
      const usingConfiguredEnvAdmin =
        found.id === 'usr-shen' &&
        envAdminPass.length >= 12 &&
        rawPassword.length === envAdminPass.length &&
        crypto.timingSafeEqual(Buffer.from(rawPassword, 'utf8'), Buffer.from(envAdminPass, 'utf8'));

      if (usingConfiguredEnvAdmin) {
        // Sync env-configured strong admin password cleanly to DB with unique random salt
        this.db.updateUserPasswordHash(found.id, hashPasswordWithSalt(envAdminPass), {
          clearDemoFlags: true,
        });
        found.passwordHash = this.db.getUserWithPasswordByIdOrEmail(found.id)!.passwordHash;
        found.isDemoAccount = false;
        found.mustChangePassword = false;
      } else if (found.isDemoAccount || !found.passwordHash) {
        this.recordAudit({
          actorType: 'human',
          actorId: found.id,
          actorName: found.name,
          category: '权限变更',
          entityType: 'Auth',
          entityId: found.id,
          action: '生产环境拦截测试/未初始化账号登录',
          result: '拒绝',
          detail: `生产环境拒绝演示账号 ${found.email} 登录；需通过 ADMIN_INITIAL_PASSWORD 或首次管理员强密码认领启用正式账号。`,
        });
        return {
          ok: false,
          status: 403,
          code: 'DEMO_ACCOUNT_DISABLED_IN_PRODUCTION',
          error: '生产环境禁止使用测试演示账号或默认弱密码登录，请使用正式强密码账号或先完成管理员首次密码设置',
        };
      } else if (KNOWN_WEAK_PASSWORDS.has(rawPassword.toLowerCase())) {
        return {
          ok: false,
          status: 403,
          code: 'WEAK_PASSWORD_BLOCKED',
          error: '生产环境禁止使用默认弱密码登录，请先重置为高强度密码',
        };
      }
    }

    // 3. Verify password hash (supports per-user random salt + transparent legacy static-salt migration)
    const verified = verifyPasswordHash(rawPassword, found.passwordHash);
    if (!verified.valid) {
      const fail = this.recordFailedAttempt(attemptKey, nowMs);
      const remaining = Math.max(0, MAX_FAILED_ATTEMPTS - fail.failedCount);
      this.recordAudit({
        actorType: 'human',
        actorId: found.id,
        actorName: found.name,
        category: '权限变更',
        entityType: 'Auth',
        entityId: found.id,
        action: fail.lockedUntilMs > nowMs ? '连续登录失败触发账号锁定' : '密码校验失败',
        result: '拒绝',
        detail: `${found.email}（来源 ${clientIp}）登录密码错误，当前窗口失败 ${fail.failedCount}/${MAX_FAILED_ATTEMPTS} 次。`,
      });
      return {
        ok: false,
        status: fail.lockedUntilMs > nowMs ? 429 : 401,
        code: fail.lockedUntilMs > nowMs ? 'AUTH_LOCKED' : 'INVALID_CREDENTIALS',
        error:
          fail.lockedUntilMs > nowMs
            ? '连续 5 次密码错误，该账号已临时锁定 15 分钟'
            : `账号或密码错误（剩余 ${remaining} 次尝试机会）`,
        remainingAttempts: remaining,
        retryAfterSeconds: fail.lockedUntilMs > nowMs ? Math.ceil(LOCKOUT_DURATION_MS / 1000) : undefined,
      };
    }

    this.clearFailedAttempts(attemptKey);

    let passwordMigrated = false;
    if (verified.needsMigration) {
      const upgradedHash = hashPasswordWithSalt(rawPassword);
      this.db.updateUserPasswordHash(found.id, upgradedHash);
      passwordMigrated = true;
      this.recordAudit({
        actorType: 'system',
        actorId: 'auth-migrator',
        actorName: '身份认证服务',
        category: '权限变更',
        entityType: 'Auth',
        entityId: found.id,
        action: '旧版密码哈希自动迁移至独立随机盐',
        result: '成功',
        detail: `用户 ${found.email} 登录校验通过，密码摘要已平滑升级为独立随机盐 scrypt 哈希。`,
      });
    }

    const roles = this.db.getRoles();
    const role = roles.find((r) => r.id === found.roleId) || roles[0];
    const expiresMs = nowMs + this.getSessionTtlMinutes() * 60 * 1000;
    const token = this.issueSignedSessionToken(found.id, nowMs, expiresMs);
    const tokenHash = hashToken(token);
    const createdAtIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(expiresMs).toISOString();

    this.db.db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_active_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, NULL)`
      )
      .run(tokenHash, found.id, createdAtIso, expiresAt, createdAtIso);

    const { passwordHash: _p, isDemoAccount: _d, mustChangePassword: _m, ...safeUser } = found;
    const permissions = this.resolvePermissionsForRole(role);

    this.recordAudit({
      actorType: 'human',
      actorId: safeUser.id,
      actorName: safeUser.name,
      category: '权限变更',
      entityType: 'Auth',
      entityId: safeUser.id,
      action: '密码认证登录签发服务端会话',
      result: '成功',
      detail: `${safeUser.name}（${role.name}，来源 ${clientIp}）通过服务端密码校验并建立会话（有效期至 ${expiresAt.slice(0, 19).replace('T', ' ')}）。`,
    });

    return {
      ok: true,
      token,
      user: safeUser,
      role,
      permissions,
      expiresAt,
      passwordMigrated,
    };
  }

  public createSessionForUser(
    user: User,
    options?: { authMethod?: string; clientIp?: string; detail?: string }
  ):
    | {
        ok: true;
        token: string;
        user: User;
        role: Role;
        permissions: PermissionAction[];
        expiresAt: string;
      }
    | { ok: false; status: number; code: 'USER_INACTIVE'; error: string } {
    if (!user.active) {
      return {
        ok: false,
        status: 403,
        code: 'USER_INACTIVE',
        error: '账号已停用，无法签发服务端会话',
      };
    }

    const nowMs = Date.now();
    const roles = this.db.getRoles();
    const role = roles.find((r) => r.id === user.roleId) || roles[0];
    const expiresMs = nowMs + this.getSessionTtlMinutes() * 60 * 1000;
    const token = this.issueSignedSessionToken(user.id, nowMs, expiresMs);
    const tokenHash = hashToken(token);
    const createdAtIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(expiresMs).toISOString();

    this.db.db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_active_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, NULL)`
      )
      .run(tokenHash, user.id, createdAtIso, expiresAt, createdAtIso);

    const permissions = this.resolvePermissionsForRole(role);
    const clientIp = options?.clientIp || 'unknown';
    this.recordAudit({
      actorType: 'human',
      actorId: user.id,
      actorName: user.name,
      category: '权限变更',
      entityType: 'Auth',
      entityId: user.id,
      action: options?.authMethod || '企业单点登录签发服务端会话',
      result: '成功',
      detail:
        options?.detail ||
        `${user.name}（${role.name}，来源 ${clientIp}）通过企业 OAuth2 校验并建立服务端会话（有效期至 ${expiresAt.slice(0, 19).replace('T', ' ')}）。`,
    });

    return {
      ok: true,
      token,
      user,
      role,
      permissions,
      expiresAt,
    };
  }

  public logout(token: string, actor?: { id: string; name: string }): boolean {
    if (!token) return false;
    const tokenHash = hashToken(token);
    const revokedAt = new Date().toISOString();
    const info = this.db.db
      .prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL')
      .run(revokedAt, tokenHash);
    let revoked = Number(info.changes || 0) > 0;
    if (!revoked) {
      const signed = this.verifySignedSessionToken(token, Date.now());
      if (signed) {
        const userExists = this.db.getUsers().some((u) => u.id === signed.uid);
        if (userExists) {
          this.db.db
            .prepare(
              `INSERT OR REPLACE INTO sessions (token_hash, user_id, created_at, expires_at, last_active_at, revoked_at)
               VALUES (?, ?, ?, ?, ?, ?)`
            )
            .run(
              tokenHash,
              signed.uid,
              new Date(signed.iat).toISOString(),
              new Date(signed.exp).toISOString(),
              revokedAt,
              revokedAt
            );
          revoked = true;
        }
      }
    }
    if (actor) {
      this.recordAudit({
        actorType: 'human',
        actorId: actor.id,
        actorName: actor.name,
        category: '权限变更',
        entityType: 'Auth',
        entityId: actor.id,
        action: '用户主动退出登录',
        result: '成功',
        detail: `${actor.name} 已主动注销服务端会话，原令牌立即失效。`,
      });
    }
    return revoked;
  }

  public revokeAllSessionsForUser(userId: string, exceptToken?: string) {
    const revokedAt = new Date().toISOString();
    if (exceptToken) {
      const keepHash = hashToken(exceptToken);
      this.db.db
        .prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND token_hash != ? AND revoked_at IS NULL')
        .run(revokedAt, userId, keepHash);
    } else {
      this.db.db
        .prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
        .run(revokedAt, userId);
    }
  }

  public changePassword(params: {
    userId: string;
    currentPassword: string;
    newPassword: string;
    currentToken?: string;
  }): { ok: true } | { ok: false; status: number; error: string } {
    const found = this.db.getUserWithPasswordByIdOrEmail(params.userId);
    if (!found || !found.active) {
      return { ok: false, status: 404, error: '未找到用户账号' };
    }
    const verified = verifyPasswordHash(params.currentPassword, found.passwordHash);
    if (!verified.valid) {
      this.recordAudit({
        actorType: 'human',
        actorId: found.id,
        actorName: found.name,
        category: '权限变更',
        entityType: 'Auth',
        entityId: found.id,
        action: '修改密码失败（原密码校验未通过）',
        result: '拒绝',
        detail: `${found.name} 尝试修改登录密码，但原密码校验失败，已拒绝。`,
      });
      return { ok: false, status: 401, error: '当前密码不正确' };
    }
    const strengthErr = validateStrongPassword(params.newPassword, isProductionEnv() ? 12 : 8);
    if (strengthErr) {
      this.recordAudit({
        actorType: 'human',
        actorId: found.id,
        actorName: found.name,
        category: '权限变更',
        entityType: 'Auth',
        entityId: found.id,
        action: '修改密码失败（新密码强度不达标）',
        result: '拒绝',
        detail: `${found.name} 提交的新密码未通过安全策略校验：${strengthErr}`,
      });
      return { ok: false, status: 400, error: strengthErr };
    }

    const nextHash = hashPasswordWithSalt(params.newPassword);
    this.db.updateUserPasswordHash(found.id, nextHash, { clearDemoFlags: true });
    this.revokeAllSessionsForUser(found.id, params.currentToken);
    this.recordAudit({
      actorType: 'human',
      actorId: found.id,
      actorName: found.name,
      category: '权限变更',
      entityType: 'Auth',
      entityId: found.id,
      action: '修改登录密码并轮换随机盐',
      result: '成功',
      detail: `${found.name} 已修改密码并注销其他终端的历史会话。`,
    });
    return { ok: true };
  }

  public claimProductionAdmin(
    newPassword: string
  ): { ok: true; adminEmail: string } | { ok: false; status: number; error: string } {
    if (!isProductionEnv()) {
      return { ok: false, status: 400, error: '仅生产环境首次初始化时允许执行管理员认领' };
    }
    if ((process.env.ADMIN_INITIAL_PASSWORD || '').trim()) {
      return { ok: false, status: 403, error: '已通过环境变量 ADMIN_INITIAL_PASSWORD 配置管理员密码，认领入口已锁定' };
    }
    const admin = this.db.getUserWithPasswordByIdOrEmail('usr-shen');
    if (!admin) {
      return { ok: false, status: 404, error: '未找到系统管理员账号' };
    }
    if (admin.passwordHash && !admin.mustChangePassword && !admin.isDemoAccount) {
      return { ok: false, status: 403, error: '系统管理员密码已完成首次设置，认领入口已永久锁定' };
    }
    const strengthErr = validateStrongPassword(newPassword, 12);
    if (strengthErr) {
      return { ok: false, status: 400, error: `管理员强密码不符合要求：${strengthErr}` };
    }

    this.db.updateUserPasswordHash(admin.id, hashPasswordWithSalt(newPassword), { clearDemoFlags: true });
    this.recordAudit({
      actorType: 'human',
      actorId: admin.id,
      actorName: admin.name,
      category: '权限变更',
      entityType: 'Auth',
      entityId: admin.id,
      action: '生产环境首次认领并设置管理员强密码',
      result: '成功',
      detail: `管理员 ${admin.email} 已完成生产环境首次强密码设置，认领入口现已锁定。`,
    });
    return { ok: true, adminEmail: admin.email };
  }

  public resolveSession(token: string): AuthContext | null {
    if (!token) return null;
    const nowMs = Date.now();
    const tokenHash = hashToken(token);
    const sess = this.db.db
      .prepare('SELECT user_id, created_at, expires_at, last_active_at, revoked_at FROM sessions WHERE token_hash = ?')
      .get(tokenHash) as
      | {
          user_id: string;
          created_at: string;
          expires_at: string;
          last_active_at: string | null;
          revoked_at: string | null;
        }
      | undefined;

    let userId: string;

    if (sess) {
      if (sess.revoked_at) return null;

      const expiresMs = new Date(sess.expires_at).getTime();
      if (!Number.isFinite(expiresMs) || expiresMs < nowMs) {
        this.db.db
          .prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ?')
          .run(new Date(nowMs).toISOString(), tokenHash);
        return null;
      }

      // Enforce sliding idle timeout
      const lastActiveStr = sess.last_active_at || sess.created_at;
      const lastActiveMs = new Date(lastActiveStr).getTime();
      const idleLimitMs = this.getSessionIdleMinutes() * 60 * 1000;
      if (Number.isFinite(lastActiveMs) && nowMs - lastActiveMs > idleLimitMs) {
        this.db.db
          .prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ?')
          .run(new Date(nowMs).toISOString(), tokenHash);
        return null;
      }

      // Touch last_active_at at most once per 60s
      if (!Number.isFinite(lastActiveMs) || nowMs - lastActiveMs > 60 * 1000) {
        this.db.db
          .prepare('UPDATE sessions SET last_active_at = ? WHERE token_hash = ?')
          .run(new Date(nowMs).toISOString(), tokenHash);
      }

      userId = sess.user_id;
    } else {
      // Cold-start / ephemeral-disk recovery (e.g. Cloud Run scale-to-zero):
      // Verify server-signed HMAC token and auto-hydrate into local SQLite sessions table.
      const signed = this.verifySignedSessionToken(token, nowMs);
      if (!signed) return null;
      userId = signed.uid;

      const candidateUser = this.db.getUsers().find((u) => u.id === userId && u.active);
      if (!candidateUser) return null;

      const nowIso = new Date(nowMs).toISOString();
      this.db.db
        .prepare(
          `INSERT OR IGNORE INTO sessions (token_hash, user_id, created_at, expires_at, last_active_at, revoked_at)
           VALUES (?, ?, ?, ?, ?, NULL)`
        )
        .run(
          tokenHash,
          userId,
          new Date(signed.iat).toISOString(),
          new Date(signed.exp).toISOString(),
          nowIso
        );
    }

    const user = this.db.getUsers().find((u) => u.id === userId && u.active);
    if (!user) return null;
    const role = this.db.getRoles().find((r) => r.id === user.roleId);
    if (!role) return null;
    const permissions = this.resolvePermissionsForRole(role);
    return { user, role, permissions, token };
  }

  public resolvePermissionsForRole(role: Role): PermissionAction[] {
    if (role.isSystem !== false && ROLE_PERMISSION_MATRIX[role.code]) {
      return ROLE_PERMISSION_MATRIX[role.code];
    }
    const valid = (role.permissions || []).filter((p): p is PermissionAction => VALID_PERMISSION_SET.has(p));
    return Array.from(new Set(valid));
  }

  public resolveDataScopeForRole(role: Role): DataScopeType {
    if (role.dataScope && DATA_SCOPE_LABELS[role.dataScope]) {
      return role.dataScope;
    }
    const builtin = RBAC_POLICY_MATRIX[role.code as RoleCode];
    return builtin ? builtin.dataScope : 'self_department';
  }

  public buildRoleMatrixEntry(role: Role): RoleMatrixEntry {
    if (role.isSystem !== false && RBAC_POLICY_MATRIX[role.code as RoleCode]) {
      return {
        ...RBAC_POLICY_MATRIX[role.code as RoleCode],
        roleId: role.id,
        isSystem: true,
      };
    }
    const perms = new Set(this.resolvePermissionsForRole(role));
    const scope = this.resolveDataScopeForRole(role);
    const scopeLabel = role.dataScopeLabel || DATA_SCOPE_LABELS[scope];
    const resources = {} as Record<ResourceType, { actions: PermissionAction[]; scopeRule: string }>;
    for (const [resKey, candidateActions] of Object.entries(RESOURCE_ACTION_MAP) as Array<
      [ResourceType, PermissionAction[]]
    >) {
      const granted = candidateActions.filter((a) => perms.has(a));
      resources[resKey] = {
        actions: granted,
        scopeRule: granted.length > 0 ? `自定义角色授权（${scopeLabel}）` : '禁止访问 (403)',
      };
    }
    return {
      roleId: role.id,
      roleCode: role.code,
      roleName: role.name,
      dataScope: scope,
      dataScopeLabel: scopeLabel,
      isSystem: Boolean(role.isSystem),
      resources,
    };
  }

  public hasPermission(ctx: AuthContext, action: PermissionAction): boolean {
    return ctx.permissions.includes(action);
  }

  public getPolicyMatrix(): RoleMatrixEntry[] {
    const dbRoles = this.db.getRoles();
    if (dbRoles.length > 0) {
      return dbRoles.map((r) => this.buildRoleMatrixEntry(r));
    }
    return [
      { ...RBAC_POLICY_MATRIX.EXECUTIVE, isSystem: true },
      { ...RBAC_POLICY_MATRIX.DEPT_LEAD, isSystem: true },
      { ...RBAC_POLICY_MATRIX.INTEGRATION_ADMIN, isSystem: true },
      { ...RBAC_POLICY_MATRIX.MEMBER, isSystem: true },
    ];
  }

  public getRolePolicy(ctx: AuthContext): RoleMatrixEntry {
    return this.buildRoleMatrixEntry(ctx.role);
  }

  public isEnterpriseScope(ctx: AuthContext): boolean {
    return ctx.role.code === 'EXECUTIVE' || this.resolveDataScopeForRole(ctx.role) === 'enterprise';
  }

  public isDepartmentManagerScope(ctx: AuthContext): boolean {
    return ctx.role.code === 'DEPT_LEAD' || this.resolveDataScopeForRole(ctx.role) === 'department';
  }

  public getProjectMemberRole(ctx: AuthContext, projectId?: string | null): ProjectMemberRole | null {
    if (!projectId) return null;
    return this.db.getProjectMembership(projectId, ctx.user.id)?.projectRole ?? null;
  }

  public getAuthorizedDepartmentIds(ctx: AuthContext): string[] | null {
    if (this.isEnterpriseScope(ctx)) return null; // enterprise-wide
    return [ctx.user.departmentId];
  }

  public canAccessDepartmentScope(ctx: AuthContext, departmentId: string): boolean {
    if (this.isEnterpriseScope(ctx)) return true;
    return ctx.user.departmentId === departmentId;
  }

  /** Strictly for managerial operations on department data (enterprise or authorized department scope only) */
  public canManageDepartment(ctx: AuthContext, departmentId: string): boolean {
    if (this.isEnterpriseScope(ctx)) return true;
    if (this.isDepartmentManagerScope(ctx)) return ctx.user.departmentId === departmentId;
    return false;
  }

  public canReadWorkItem(
    ctx: AuthContext,
    wi: Pick<WorkItem, 'departmentId' | 'ownerId' | 'assigneeId'> & { projectId?: string | null }
  ): boolean {
    if (this.isEnterpriseScope(ctx)) return true;
    if (wi.departmentId === ctx.user.departmentId) return true;
    if (wi.projectId && this.getProjectMemberRole(ctx, wi.projectId) !== null) return true;
    return false;
  }

  public canModifyWorkItem(
    ctx: AuthContext,
    ownerId: string,
    assigneeId: string,
    departmentId: string,
    projectId?: string | null
  ): boolean {
    if (this.isEnterpriseScope(ctx)) return true;
    if (this.isDepartmentManagerScope(ctx) && ctx.user.departmentId === departmentId) return true;
    if (projectId) {
      const memberRole = this.getProjectMemberRole(ctx, projectId);
      if (memberRole === 'project_admin' || memberRole === 'project_editor') return true;
    }
    // MEMBER and INTEGRATION_ADMIN may only modify tasks inside their own department where they are owner/assignee
    return (
      ctx.user.departmentId === departmentId &&
      (ctx.user.id === ownerId || ctx.user.id === assigneeId)
    );
  }

  public canAcceptWorkItem(
    ctx: AuthContext,
    wi: Pick<WorkItem, 'departmentId' | 'projectId'>
  ): boolean {
    if (this.canManageDepartment(ctx, wi.departmentId)) return true;
    if (wi.projectId && this.getProjectMemberRole(ctx, wi.projectId) === 'project_admin') return true;
    return false;
  }

  public canCreateWorkItemInScope(
    ctx: AuthContext,
    target: { departmentId: string; ownerId?: string; projectId?: string | null },
    projects: Project[]
  ): { allowed: boolean; reason?: string } {
    if (this.isEnterpriseScope(ctx)) return { allowed: true };

    if (target.projectId) {
      const prj = projects.find((p) => p.id === target.projectId);
      const memberRole = this.getProjectMemberRole(ctx, target.projectId);
      if (prj && (memberRole === 'project_admin' || memberRole === 'project_editor')) {
        return { allowed: true };
      }
      if (prj && prj.departmentId !== ctx.user.departmentId) {
        return {
          allowed: false,
          reason: `数据权限不足：无权将任务关联至其他部门项目 ${prj.id}`,
        };
      }
    }

    if (target.departmentId !== ctx.user.departmentId) {
      return {
        allowed: false,
        reason: `数据权限不足：角色「${ctx.role.name}」仅允许在本部门内创建任务，禁止跨部门建单`,
      };
    }
    const scope = this.resolveDataScopeForRole(ctx.role);
    if (
      (scope === 'self_department' || scope === 'integration' || scope === 'project') &&
      target.ownerId &&
      target.ownerId !== ctx.user.id
    ) {
      return {
        allowed: false,
        reason: `数据权限不足：角色「${ctx.role.name}」创建任务时仅允许指定本人为责任人`,
      };
    }
    return { allowed: true };
  }

  public canReadProject(ctx: AuthContext, prj: Pick<Project, 'departmentId'> & { id?: string }): boolean {
    if (this.isEnterpriseScope(ctx)) return true;
    if (prj.departmentId === ctx.user.departmentId) return true;
    if (prj.id && this.getProjectMemberRole(ctx, prj.id) !== null) return true;
    return false;
  }

  public canManageProject(ctx: AuthContext, prj: Pick<Project, 'departmentId'> & { id?: string }): boolean {
    if (this.canManageDepartment(ctx, prj.departmentId)) return true;
    if (prj.id && this.getProjectMemberRole(ctx, prj.id) === 'project_admin') return true;
    return false;
  }

  public canReadExecution(ctx: AuthContext, ex: Execution, workItems: WorkItem[]): boolean {
    if (this.isEnterpriseScope(ctx)) return true;
    const wi = workItems.find((w) => w.id === ex.workItemId);
    if (!wi) return false;
    return this.canReadWorkItem(ctx, wi);
  }

  /** Object-level check for starting/planning/advancing Agent execution on a WorkItem */
  public canExecuteWorkItem(ctx: AuthContext, wi: WorkItem): boolean {
    if (this.isEnterpriseScope(ctx)) return true;
    if (this.isDepartmentManagerScope(ctx) && wi.departmentId === ctx.user.departmentId) return true;
    if (wi.projectId) {
      const memberRole = this.getProjectMemberRole(ctx, wi.projectId);
      if (memberRole === 'project_admin' || memberRole === 'project_editor') return true;
    }
    return (
      wi.departmentId === ctx.user.departmentId &&
      (wi.ownerId === ctx.user.id || wi.assigneeId === ctx.user.id)
    );
  }

  /** Object-level check for supervisory execution controls (pause, resume, retry, replan, fail, takeover) */
  public canControlExecution(ctx: AuthContext, wi: WorkItem): boolean {
    if (!this.hasPermission(ctx, 'execution:control')) return false;
    if (this.canManageDepartment(ctx, wi.departmentId)) return true;
    if (wi.projectId && this.getProjectMemberRole(ctx, wi.projectId) === 'project_admin') return true;
    return false;
  }

  public canReadPersonalData(ctx: AuthContext, targetUser: Pick<User, 'id' | 'departmentId'>): boolean {
    if (this.isEnterpriseScope(ctx)) return true;
    if (targetUser.id === ctx.user.id) return true;
    if (this.isDepartmentManagerScope(ctx)) return targetUser.departmentId === ctx.user.departmentId;
    return false;
  }

  public sanitizeUserForAuth(ctx: AuthContext, user: User): User {
    if (this.canReadPersonalData(ctx, user)) {
      return user;
    }
    // Redact personal performance/capacity metrics for non-self peers visible inside same department directory
    return {
      ...user,
      weeklyCapacityPoints: 0,
      availableHoursPerWeek: undefined,
      historicalOnTimeRate: undefined,
      historicalCompletedCount: undefined,
    };
  }

  public canReadSignal(
    ctx: AuthContext,
    sig: Signal,
    users: User[],
    workItems: WorkItem[],
    projects: Project[]
  ): boolean {
    if (ctx.role.code === 'EXECUTIVE') return true;
    if (sig.assignedReviewerId === ctx.user.id) return true;
    if (sig.relatedUserIds.includes(ctx.user.id)) return true;

    const deptUserIds = new Set(users.filter((u) => u.departmentId === ctx.user.departmentId).map((u) => u.id));
    if (sig.relatedUserIds.some((uid) => deptUserIds.has(uid))) return true;

    if (sig.convertedWorkItemId) {
      const wi = workItems.find((w) => w.id === sig.convertedWorkItemId);
      if (wi && wi.departmentId === ctx.user.departmentId) return true;
    }
    if (sig.linkedWorkItemId) {
      const wi = workItems.find((w) => w.id === sig.linkedWorkItemId);
      if (wi && wi.departmentId === ctx.user.departmentId) return true;
    }
    const prjId = sig.linkedProjectId || sig.suggestedTargetProjectId || sig.sevenElementsDraft?.projectId;
    if (prjId) {
      const prj = projects.find((p) => p.id === prjId);
      if (prj && prj.departmentId === ctx.user.departmentId) return true;
    }
    if (sig.sevenElementsDraft?.ownerId && deptUserIds.has(sig.sevenElementsDraft.ownerId)) {
      return true;
    }
    // Check if actor from this department ingested/uploaded the signal
    if (
      sig.processingHistory.some((h) => {
        const actor = users.find((u) => u.name === h.actor);
        return actor && actor.departmentId === ctx.user.departmentId;
      })
    ) {
      return true;
    }
    return false;
  }

  public canReadDiscovery(
    ctx: AuthContext,
    disc: WorkDiscovery,
    signals: Signal[],
    workItems: WorkItem[],
    projects: Project[],
    users: User[]
  ): boolean {
    if (!this.hasPermission(ctx, 'discovery:read')) return false;
    if (ctx.role.code === 'EXECUTIVE') return true;

    if (disc.suggestedProjectDraft?.departmentId === ctx.user.departmentId) return true;
    if (disc.suggestedWorkItemDraft?.departmentId === ctx.user.departmentId) return true;

    if (
      disc.relatedWorkItemIds.some((id) => {
        const wi = workItems.find((w) => w.id === id);
        return wi && wi.departmentId === ctx.user.departmentId;
      })
    ) {
      return true;
    }
    if (
      disc.relatedSignalIds.some((id) => {
        const sig = signals.find((s) => s.id === id);
        return sig && this.canReadSignal(ctx, sig, users, workItems, projects);
      })
    ) {
      return true;
    }
    return false;
  }

  public filterAuditLogs(
    ctx: AuthContext,
    logs: AuditEvent[],
    users: User[],
    workItems: WorkItem[],
    projects: Project[]
  ): AuditEvent[] {
    if (!this.hasPermission(ctx, 'audit:read')) return [];
    if (ctx.role.code === 'EXECUTIVE') return logs;
    if (ctx.role.code === 'INTEGRATION_ADMIN') {
      return logs.filter(
        (ev) =>
          ev.category === '系统集成' ||
          ev.entityType === 'Source' ||
          ev.entityType === 'Workflow' ||
          ev.actorId === ctx.user.id
      );
    }
    // DEPT_LEAD: only audit events relating to their department's users, tasks, or projects
    const deptUserIds = new Set(users.filter((u) => u.departmentId === ctx.user.departmentId).map((u) => u.id));
    const deptWorkItemIds = new Set(workItems.filter((w) => w.departmentId === ctx.user.departmentId).map((w) => w.id));
    const deptProjectIds = new Set(projects.filter((p) => p.departmentId === ctx.user.departmentId).map((p) => p.id));
    return logs.filter((ev) => {
      if (deptUserIds.has(ev.actorId)) return true;
      if (ev.entityType === 'WorkItem' && deptWorkItemIds.has(ev.entityId)) return true;
      if (ev.entityType === 'Project' && deptProjectIds.has(ev.entityId)) return true;
      return false;
    });
  }

  public filterBootstrapForAuth(
    ctx: AuthContext,
    raw: {
      departments: Department[];
      users: User[];
      sources: Source[];
      signals: Signal[];
      workItems: WorkItem[];
      projects: Project[];
      projectMembers: ProjectMember[];
      dependencies: TaskDependency[];
      executions: Execution[];
      evidence: Evidence[];
      approvals: Approval[];
      events: AuditEvent[];
      discoveries: WorkDiscovery[];
      riskAlerts: RiskAlert[];
      workflows: WorkflowDefinition[];
      workflowRuns: WorkflowRun[];
      transactions: TransactionRecord[];
    }
  ) {
    if (this.isEnterpriseScope(ctx)) {
      return raw;
    }

    const visibleProjects = raw.projects.filter((p) => this.canReadProject(ctx, p));
    const visibleProjectIds = new Set(visibleProjects.map((p) => p.id));
    const visibleProjectMembers = raw.projectMembers.filter((m) => visibleProjectIds.has(m.projectId));

    const visibleDeptIds = new Set<string>([
      ctx.user.departmentId,
      ...visibleProjects.map((p) => p.departmentId),
    ]);
    const visibleDepartments = raw.departments.filter((d) => visibleDeptIds.has(d.id));
    const memberUserIds = new Set(visibleProjectMembers.map((m) => m.userId));
    const visibleUsers = raw.users
      .filter((u) => u.departmentId === ctx.user.departmentId || memberUserIds.has(u.id))
      .map((u) => this.sanitizeUserForAuth(ctx, u));

    const visibleWorkItems = raw.workItems.filter((w) => this.canReadWorkItem(ctx, w));
    const visibleWorkItemIds = new Set(visibleWorkItems.map((w) => w.id));

    const visibleDependencies = raw.dependencies.filter(
      (d) => visibleWorkItemIds.has(d.fromWorkItemId) && visibleWorkItemIds.has(d.toWorkItemId)
    );
    const visibleExecutions = raw.executions.filter((e) => visibleWorkItemIds.has(e.workItemId));
    const visibleSignals = raw.signals.filter((s) =>
      this.canReadSignal(ctx, s, raw.users, raw.workItems, raw.projects)
    );
    const visibleDiscoveries = raw.discoveries.filter((d) =>
      this.canReadDiscovery(ctx, d, raw.signals, raw.workItems, raw.projects, raw.users)
    );
    const visibleDiscoveryIds = new Set(visibleDiscoveries.map((d) => d.id));
    const visibleRiskAlerts = raw.riskAlerts.filter((r) => visibleWorkItemIds.has(r.workItemId));

    const visibleEvidence = raw.evidence.filter((ev) => {
      if (ev.relatedWorkItemId && visibleWorkItemIds.has(ev.relatedWorkItemId)) return true;
      if (ev.relatedProjectId && visibleProjectIds.has(ev.relatedProjectId)) return true;
      if (ev.relatedDiscoveryId && visibleDiscoveryIds.has(ev.relatedDiscoveryId)) return true;
      return ev.createdBy === ctx.user.name;
    });

    const visibleApprovals = raw.approvals.filter((ap) => {
      if (ap.approverId === ctx.user.id || ap.requesterId === ctx.user.id) return true;
      if (ap.targetType === 'work_acceptance' && visibleWorkItemIds.has(ap.targetId)) return true;
      if (ap.targetType === 'discovery' && visibleDiscoveryIds.has(ap.targetId)) return true;
      return false;
    });

    const visibleSources = this.hasPermission(ctx, 'connector:read') ? raw.sources : [];
    const visibleWorkflows = this.hasPermission(ctx, 'workflow:read') ? raw.workflows : [];
    const visibleWorkflowRuns = this.hasPermission(ctx, 'workflow:read') ? raw.workflowRuns : [];
    const visibleTransactions = this.hasPermission(ctx, 'transaction:read') ? raw.transactions : [];
    const visibleEvents = this.filterAuditLogs(ctx, raw.events, raw.users, raw.workItems, raw.projects);

    return {
      departments: visibleDepartments,
      users: visibleUsers,
      sources: visibleSources,
      signals: visibleSignals,
      workItems: visibleWorkItems,
      projects: visibleProjects,
      projectMembers: visibleProjectMembers,
      dependencies: visibleDependencies,
      executions: visibleExecutions,
      evidence: visibleEvidence,
      approvals: visibleApprovals,
      events: visibleEvents,
      discoveries: visibleDiscoveries,
      riskAlerts: visibleRiskAlerts,
      workflows: visibleWorkflows,
      workflowRuns: visibleWorkflowRuns,
      transactions: visibleTransactions,
    };
  }

  public denyWithAudit(
    res: Response,
    ctx: AuthContext,
    opts: {
      entityType: AuditEvent['entityType'];
      entityId: string;
      action: string;
      detail: string;
      message: string;
    }
  ) {
    this.recordAudit({
      actorType: 'human',
      actorId: ctx.user.id,
      actorName: ctx.user.name,
      category: '权限变更',
      entityType: opts.entityType,
      entityId: opts.entityId,
      action: opts.action,
      result: '拒绝',
      detail: opts.detail,
    });
    res.status(403).json({
      error: opts.message,
      code: 'FORBIDDEN',
    });
  }

  public requireAuth = (req: Request, res: Response, next: NextFunction) => {
    const { token, source } = extractSessionTokenFromRequest(req);
    if (source === 'cookie') {
      const csrfCheck = verifyCookieMutationCsrf(req);
      if (!csrfCheck.ok) {
        res.status(403).json({ error: csrfCheck.error, code: 'CSRF_FORBIDDEN' });
        return;
      }
    }
    const ctx = this.resolveSession(token);
    if (!ctx) {
      if (source === 'cookie') {
        clearSessionCookie(req, res);
      }
      res.status(401).json({ error: '未登录或服务端会话已失效，请重新登录', code: 'UNAUTHORIZED' });
      return;
    }
    req.auth = ctx;
    next();
  };

  public requirePermission = (action: PermissionAction) => {
    return (req: Request, res: Response, next: NextFunction) => {
      if (!req.auth) {
        res.status(401).json({ error: '未认证请求', code: 'UNAUTHORIZED' });
        return;
      }
      if (!this.hasPermission(req.auth, action)) {
        this.recordAudit({
          actorType: 'human',
          actorId: req.auth.user.id,
          actorName: req.auth.user.name,
          category: '权限变更',
          entityType: 'Auth',
          entityId: req.path,
          action: `越权操作拦截 (${action})`,
          result: '拒绝',
          detail: `${req.auth.user.name}（角色：${req.auth.role.name}）尝试执行受限操作 ${action}，服务端已返回 403 拦截。`,
        });
        res.status(403).json({
          error: `权限不足：当前角色「${req.auth.role.name}」无权执行操作 ${action}`,
          code: 'FORBIDDEN',
          requiredPermission: action,
        });
        return;
      }
      next();
    };
  };
}
