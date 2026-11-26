import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { AuditEvent, Role, User } from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { hashPassword, nowTimestamp } from '../db/seedBootstrap';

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

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export class SecurityService {
  constructor(private readonly db: HAFlowDatabase) {}

  public recordAudit(entry: Omit<AuditEvent, 'id' | 'timestamp'>): AuditEvent {
    const ev: AuditEvent = {
      id: `AUD-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      timestamp: nowTimestamp(),
      ...entry,
    };
    this.db.insertAuditLog(ev);
    return ev;
  }

  public login(identifier: string, password?: string): { token: string; user: User; role: Role; permissions: PermissionAction[] } | null {
    const found = this.db.getUserWithPasswordByIdOrEmail(identifier);
    if (!found || !found.active) return null;

    if (password !== undefined) {
      const providedHash = hashPassword(password);
      const a = Buffer.from(providedHash, 'hex');
      const b = Buffer.from(found.passwordHash, 'hex');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return null;
      }
    }

    const roles = this.db.getRoles();
    const role = roles.find((r) => r.id === found.roleId) || roles[0];
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashToken(token);
    const createdAt = nowTimestamp();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    this.db.db
      .prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(tokenHash, found.id, createdAt, expiresAt);

    const { passwordHash: _ignored, ...safeUser } = found;
    const permissions = ROLE_PERMISSION_MATRIX[role.code] || ROLE_PERMISSION_MATRIX.MEMBER;

    this.recordAudit({
      actorType: 'human',
      actorId: safeUser.id,
      actorName: safeUser.name,
      category: '权限变更',
      entityType: 'Auth',
      entityId: safeUser.id,
      action: '用户登录签发服务端会话',
      result: '成功',
      detail: `${safeUser.name}（${role.name}）通过服务端会话鉴权登录系统。`,
    });

    return { token, user: safeUser, role, permissions };
  }

  public resolveSession(token: string): AuthContext | null {
    if (!token) return null;
    const tokenHash = hashToken(token);
    const sess = this.db.db
      .prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?')
      .get(tokenHash) as { user_id: string; expires_at: string } | undefined;
    if (!sess) return null;
    if (new Date(sess.expires_at).getTime() < Date.now()) {
      this.db.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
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
