import crypto from 'node:crypto';
import type { Role, User } from '../../src/types/domain';
import type { HAFlowDatabase } from '../db/database';
import type { AuthContext, PermissionAction, SecurityService } from './auditAndRbac';
import { type EmbedSecurityPolicy, isEmbedOriginAllowed } from './embedPolicy';

export type EmbedTicketPurpose = 'embed_approval_card' | 'embed_docstudio' | 'copilot_sidepanel';

export const EMBED_TICKET_TTL_MS = 60 * 1000;
export const MAX_PENDING_EMBED_TICKETS = 5000;

interface PendingEmbedTicketEntry {
  userId: string;
  purpose: EmbedTicketPurpose;
  targetOrigin: string | null;
  externalId: string | null;
  createdAtMs: number;
  expiresAtMs: number;
}

const VALID_PURPOSES = new Set<EmbedTicketPurpose>(['embed_approval_card', 'embed_docstudio', 'copilot_sidepanel']);

function hashTicket(rawTicket: string): string {
  return crypto.createHash('sha256').update(rawTicket).digest('hex');
}

function normalizeHttpOrigin(raw?: string | null): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.pathname !== '/' && parsed.pathname !== '') return null;
    if (parsed.search || parsed.hash || parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * 一次性短期嵌入免登票据服务（阶段 3）
 * 安全不变量：
 *   1. 服务端仅以 SHA-256 摘要索引票据，明文票据仅在签发响应返回一次、绝不入库或写日志。
 *   2. 严格绑定签发者 req.auth.user.id，忽略任何客户端传入的 userId。
 *   3. 固定 60 秒短期有效、单次原子核销（校验前立即删除），严防重放。
 *   4. 若指定 targetOrigin，强制走 HAFLOW_EMBED_ALLOWED_ORIGINS 白名单与同源校验。
 */
export class EmbedTicketService {
  private readonly pendingTickets = new Map<string, PendingEmbedTicketEntry>();

  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService,
    private readonly embedPolicy: EmbedSecurityPolicy
  ) {}

  private pruneExpired(nowMs = Date.now()) {
    for (const [digest, entry] of this.pendingTickets) {
      if (nowMs >= entry.expiresAtMs) {
        this.pendingTickets.delete(digest);
      }
    }
    if (this.pendingTickets.size > MAX_PENDING_EMBED_TICKETS) {
      const overflow = this.pendingTickets.size - MAX_PENDING_EMBED_TICKETS;
      let removed = 0;
      for (const digest of this.pendingTickets.keys()) {
        this.pendingTickets.delete(digest);
        removed += 1;
        if (removed >= overflow) break;
      }
    }
  }

  public issueTicket(
    auth: AuthContext,
    input: {
      purpose?: unknown;
      targetOrigin?: unknown;
      externalId?: unknown;
      selfOrigin?: string | null;
      clientIp?: string;
    }
  ):
    | {
        ok: true;
        ticket: string;
        expiresAt: string;
        expiresInSeconds: number;
        purpose: EmbedTicketPurpose;
        targetOrigin: string | null;
        embedUrlPath: string;
      }
    | {
        ok: false;
        status: number;
        code: 'INVALID_PURPOSE' | 'EMBED_ORIGIN_NOT_ALLOWED' | 'USER_INACTIVE';
        error: string;
      } {
    this.pruneExpired();

    if (!auth.user.active) {
      return { ok: false, status: 403, code: 'USER_INACTIVE', error: '当前账号已停用，无法签发嵌入免登票据' };
    }

    const rawPurpose = String(input.purpose || 'embed_approval_card').trim() as EmbedTicketPurpose;
    if (!VALID_PURPOSES.has(rawPurpose)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_PURPOSE',
        error: '票据用途（purpose）仅支持 embed_approval_card、embed_docstudio 或 copilot_sidepanel',
      };
    }

    let boundOrigin: string | null = null;
    const rawOrigin = input.targetOrigin !== undefined && input.targetOrigin !== null ? String(input.targetOrigin).trim() : '';
    if (rawOrigin) {
      const normalized = normalizeHttpOrigin(rawOrigin);
      if (!normalized || !isEmbedOriginAllowed(normalized, this.embedPolicy, input.selfOrigin)) {
        return {
          ok: false,
          status: 403,
          code: 'EMBED_ORIGIN_NOT_ALLOWED',
          error: '目标宿主来源不在 HAFLOW_EMBED_ALLOWED_ORIGINS 允许列表中，拒绝签发免登票据',
        };
      }
      boundOrigin = normalized;
    }

    const externalId =
      typeof input.externalId === 'string' && input.externalId.trim()
        ? input.externalId.trim().slice(0, 80)
        : null;

    const ticket = crypto.randomBytes(24).toString('base64url');
    const digest = hashTicket(ticket);
    const nowMs = Date.now();
    const expiresAtMs = nowMs + EMBED_TICKET_TTL_MS;

    this.pendingTickets.set(digest, {
      userId: auth.user.id,
      purpose: rawPurpose,
      targetOrigin: boundOrigin,
      externalId,
      createdAtMs: nowMs,
      expiresAtMs,
    });

    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '权限变更',
      entityType: 'Auth',
      entityId: auth.user.id,
      action: '签发一次性嵌入免登票据',
      result: '成功',
      detail: `${auth.user.name} 签发短期免登票据（用途：${rawPurpose}${boundOrigin ? `，目标来源：${boundOrigin}` : ''}${externalId ? `，单据：${externalId}` : ''}，来源IP：${input.clientIp || 'unknown'}，60 秒单次有效）。`,
    });

    return {
      ok: true,
      ticket,
      expiresAt: new Date(expiresAtMs).toISOString(),
      expiresInSeconds: Math.floor(EMBED_TICKET_TTL_MS / 1000),
      purpose: rawPurpose,
      targetOrigin: boundOrigin,
      embedUrlPath: rawPurpose === 'embed_docstudio' ? '/embed/docstudio' : '/embed/approval-card',
    };
  }

  public exchangeTicket(input: {
    ticket: unknown;
    purpose?: unknown;
    requestOrigin?: string | null;
    clientIp?: string;
  }):
    | {
        ok: true;
        token: string;
        user: User;
        role: Role;
        roles: Role[];
        permissions: PermissionAction[];
        expiresAt: string;
        purpose: EmbedTicketPurpose;
      }
    | {
        ok: false;
        status: number;
        code:
          | 'EMBED_TICKET_INVALID'
          | 'EMBED_TICKET_EXPIRED'
          | 'EMBED_TICKET_PURPOSE_MISMATCH'
          | 'EMBED_ORIGIN_NOT_ALLOWED'
          | 'USER_INACTIVE';
        error: string;
      } {
    this.pruneExpired();

    const rawTicket = typeof input.ticket === 'string' ? input.ticket.trim() : '';
    if (!rawTicket || rawTicket.length < 20 || rawTicket.length > 128) {
      return {
        ok: false,
        status: 401,
        code: 'EMBED_TICKET_INVALID',
        error: '免登票据无效或已被使用',
      };
    }

    const digest = hashTicket(rawTicket);
    const entry = this.pendingTickets.get(digest);
    // Atomic single-use delete before any validation check to prevent replay attacks
    if (entry) {
      this.pendingTickets.delete(digest);
    }

    if (!entry) {
      return {
        ok: false,
        status: 401,
        code: 'EMBED_TICKET_INVALID',
        error: '免登票据无效、已过期或已被使用',
      };
    }

    if (Date.now() >= entry.expiresAtMs) {
      return {
        ok: false,
        status: 401,
        code: 'EMBED_TICKET_EXPIRED',
        error: '免登票据已超过 60 秒有效期，请重新发起免登',
      };
    }

    if (input.purpose !== undefined && input.purpose !== null && String(input.purpose).trim() !== '') {
      const requestedPurpose = String(input.purpose).trim();
      if (requestedPurpose !== entry.purpose) {
        return {
          ok: false,
          status: 403,
          code: 'EMBED_TICKET_PURPOSE_MISMATCH',
          error: '免登票据用途不匹配，已作废',
        };
      }
    }

    if (entry.targetOrigin && input.requestOrigin) {
      const reqOrigin = normalizeHttpOrigin(input.requestOrigin);
      if (!reqOrigin || reqOrigin !== entry.targetOrigin) {
        return {
          ok: false,
          status: 403,
          code: 'EMBED_ORIGIN_NOT_ALLOWED',
          error: '免登票据绑定来源与当前请求来源不一致，已作废',
        };
      }
    }

    const user = this.db.getUsers().find((u) => u.id === entry.userId);
    if (!user || !user.active) {
      return {
        ok: false,
        status: 403,
        code: 'USER_INACTIVE',
        error: '账号不存在或已停用，无法换发会话',
      };
    }

    const sessionResult = this.security.createSessionForUser(user, {
      authMethod: '一次性嵌入免登票据换发会话',
      clientIp: input.clientIp || 'unknown',
      detail: `${user.name} 使用单次嵌入免登票据换发会话（用途：${entry.purpose}${entry.externalId ? `，单据：${entry.externalId}` : ''}，来源IP：${input.clientIp || 'unknown'}）。`,
    });

    if (!sessionResult.ok) {
      return sessionResult;
    }

    return {
      ok: true,
      token: sessionResult.token,
      user: sessionResult.user,
      role: sessionResult.role,
      roles: sessionResult.roles,
      permissions: sessionResult.permissions,
      expiresAt: sessionResult.expiresAt,
      purpose: entry.purpose,
    };
  }
}
