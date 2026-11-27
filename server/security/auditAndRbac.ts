import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { AuditEvent, Role, User } from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import {
  hashPasswordWithSalt,
  nowTimestamp,
  verifyPasswordHash,
} from '../db/seedBootstrap';

export type PermissionAction =
  | 'workitem:read'
  | 'workitem:write'
  | 'workitem:delete'
  | 'workitem:accept'
  | 'signal:write'
  | 'discovery:approve'
  | 'project:write'
  | 'agent:execute_high_risk'
  | 'agent:execute_standard'
  | 'connector:manage'
  | 'workflow:manage'
  | 'analytics:enterprise'
  | 'analytics:department'
  | 'audit:read'
  | 'org:manage';

export const ROLE_PERMISSION_MATRIX: Record<string, PermissionAction[]> = {
  EXECUTIVE: [
    'workitem:read',
    'workitem:write',
    'workitem:delete',
    'workitem:accept',
    'signal:write',
    'discovery:approve',
    'project:write',
    'agent:execute_high_risk',
    'agent:execute_standard',
    'connector:manage',
    'workflow:manage',
    'analytics:enterprise',
    'analytics:department',
    'audit:read',
    'org:manage',
  ],
  DEPT_LEAD: [
    'workitem:read',
    'workitem:write',
    'workitem:delete',
    'workitem:accept',
    'signal:write',
    'discovery:approve',
    'project:write',
    'agent:execute_high_risk',
    'agent:execute_standard',
    'analytics:department',
    'audit:read',
  ],
  INTEGRATION_ADMIN: [
    'workitem:read',
    'workitem:write',
    'signal:write',
    'agent:execute_high_risk',
    'agent:execute_standard',
    'connector:manage',
    'workflow:manage',
    'analytics:department',
    'audit:read',
  ],
  MEMBER: [
    'workitem:read',
    'workitem:write',
    'signal:write',
    'agent:execute_standard',
  ],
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

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function isProductionEnv(): boolean {
  return process.env.NODE_ENV === 'production';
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
    const ev: AuditEvent = {
      id: `AUD-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      timestamp: nowTimestamp(),
      ...entry,
    };
    this.db.insertAuditLog(ev);
    return ev;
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
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashToken(token);
    const createdAtIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + this.getSessionTtlMinutes() * 60 * 1000).toISOString();

    this.db.db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_active_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, NULL)`
      )
      .run(tokenHash, found.id, createdAtIso, expiresAt, createdAtIso);

    const { passwordHash: _p, isDemoAccount: _d, mustChangePassword: _m, ...safeUser } = found;
    const permissions = ROLE_PERMISSION_MATRIX[role.code] || ROLE_PERMISSION_MATRIX.MEMBER;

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

  public logout(token: string, actor?: { id: string; name: string }): boolean {
    if (!token) return false;
    const tokenHash = hashToken(token);
    const info = this.db.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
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
    return Number(info.changes || 0) > 0;
  }

  public revokeAllSessionsForUser(userId: string, exceptToken?: string) {
    if (exceptToken) {
      const keepHash = hashToken(exceptToken);
      this.db.db
        .prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?')
        .run(userId, keepHash);
    } else {
      this.db.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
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
      return { ok: false, status: 401, error: '当前密码不正确' };
    }
    const strengthErr = validateStrongPassword(params.newPassword, isProductionEnv() ? 12 : 8);
    if (strengthErr) {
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
    if (!sess || sess.revoked_at) return null;

    const nowMs = Date.now();
    const expiresMs = new Date(sess.expires_at).getTime();
    if (!Number.isFinite(expiresMs) || expiresMs < nowMs) {
      this.db.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }

    // Enforce sliding idle timeout
    const lastActiveStr = sess.last_active_at || sess.created_at;
    const lastActiveMs = new Date(lastActiveStr).getTime();
    const idleLimitMs = this.getSessionIdleMinutes() * 60 * 1000;
    if (Number.isFinite(lastActiveMs) && nowMs - lastActiveMs > idleLimitMs) {
      this.db.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }

    // Touch last_active_at at most once per 60s
    if (!Number.isFinite(lastActiveMs) || nowMs - lastActiveMs > 60 * 1000) {
      this.db.db
        .prepare('UPDATE sessions SET last_active_at = ? WHERE token_hash = ?')
        .run(new Date(nowMs).toISOString(), tokenHash);
    }

    const user = this.db.getUsers().find((u) => u.id === sess.user_id && u.active);
    if (!user) return null;
    const role = this.db.getRoles().find((r) => r.id === user.roleId);
    if (!role) return null;
    const permissions = ROLE_PERMISSION_MATRIX[role.code] || ROLE_PERMISSION_MATRIX.MEMBER;
    return { user, role, permissions, token };
  }

  public hasPermission(ctx: AuthContext, action: PermissionAction): boolean {
    return ctx.permissions.includes(action);
  }

  public canAccessDepartmentScope(ctx: AuthContext, departmentId: string): boolean {
    if (ctx.role.code === 'EXECUTIVE' || ctx.role.code === 'INTEGRATION_ADMIN') return true;
    return ctx.user.departmentId === departmentId;
  }

  public canModifyWorkItem(ctx: AuthContext, ownerId: string, assigneeId: string, departmentId: string): boolean {
    if (ctx.role.code === 'EXECUTIVE') return true;
    if (ctx.role.code === 'DEPT_LEAD' && ctx.user.departmentId === departmentId) return true;
    return ctx.user.id === ownerId || ctx.user.id === assigneeId;
  }

  public requireAuth = (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const ctx = this.resolveSession(token);
    if (!ctx) {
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
