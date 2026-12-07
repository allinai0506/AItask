import crypto from 'node:crypto';
import type express from 'express';
import zlib from 'node:zlib';
import type { HAFlowDatabase } from '../db/database';
import type { EnterpriseLLMClient } from '../llm/llmClient';
import {
  extractSessionTokenFromRequest,
  isProductionEnv,
  type SecurityService,
} from '../security/auditAndRbac';

interface CachedHttpResponse {
  etag: string;
  rawBuf: Buffer;
  gzipBuf: Buffer | null;
  validUntilMs: number;
}

const EXACT_CACHEABLE_PATHS = new Set<string>([
  '/bootstrap',
  '/auth/me',
  '/workitems',
  '/projects',
  '/search',
  '/agent-rules',
  '/transactions',
  '/approval-agent/profile',
  '/connectors/catalog',
  '/connectors/diagnostics',
  '/connectors/tencent-meeting/config',
  '/connectors/weaver-oa/config',
  '/goal-agent/skills',
  '/goal-agent/missions',
  '/dashboards/diagnostics',
  '/dashboards/strategic',
  '/dashboards/department',
  '/dashboards/personal',
  '/rbac/delegations',
  '/rbac/sub-admins',
  '/rbac/resource-acls',
  '/rbac/abac-policies',
  '/rbac/sod-rules',
  '/rbac/governance-settings',
  '/rbac/access-reviews',
  '/rbac/change-requests',
  '/admin/platform/overview',
  '/admin/platform/governance',
  '/admin/platform/governance/dashboard',
  '/admin/platform/skills',
  '/admin/platform/action-templates',
  '/admin/db/status',
  '/knowledge/overview',
  '/knowledge/documents',
  '/knowledge/profiles',
  '/knowledge/rules',
  '/knowledge/templates',
  '/doc-studio/overview',
  '/doc-studio/reviews',
  '/doc-studio/drafts',
  '/doc-studio/documents',
]);

const PREFIX_CACHEABLE_PATHS = [
  '/workitems/',
  '/projects/',
  '/rbac/effective-access/',
];

const MAX_CACHE_ENTRIES = 512;
const MAX_CACHE_TTL_MS = 60_000;

export function isCacheableReadPath(routePath: string): boolean {
  if (EXACT_CACHEABLE_PATHS.has(routePath)) return true;
  for (const prefix of PREFIX_CACHEABLE_PATHS) {
    if (routePath.startsWith(prefix)) {
      // Avoid caching nested sub-actions that might have side effects
      const rest = routePath.slice(prefix.length);
      if (rest.length > 0 && !rest.includes('/')) return true;
    }
  }
  return false;
}

function buildEtag(mutationVersion: number, rbacVersion: number, rawBuf: Buffer): string {
  const hash = crypto.createHash('sha1').update(rawBuf).digest('base64url').slice(0, 12);
  return `W/"v${mutationVersion}-${rbacVersion}-${rawBuf.length}-${hash}"`;
}

export class HotReadResponseCache {
  private entries = new Map<string, CachedHttpResponse>();
  private lastMutationVersion = -1;
  private lastRbacVersion = -1;

  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService,
    private readonly llm: EnterpriseLLMClient
  ) {}

  private ensureFreshGeneration() {
    if (
      this.db.mutationVersion !== this.lastMutationVersion ||
      this.db.rbacVersion !== this.lastRbacVersion
    ) {
      this.entries.clear();
      this.lastMutationVersion = this.db.mutationVersion;
      this.lastRbacVersion = this.db.rbacVersion;
    }
  }

  private getEnvSignature(): string {
    const llmStatus = this.llm.getStatus();
    const day = new Date().toISOString().slice(0, 10);
    return `${llmStatus.configured ? 1 : 0}:${llmStatus.provider}:${llmStatus.model}:${isProductionEnv() ? 1 : 0}:${day}`;
  }

  public buildKey(userId: string, roleId: string, originalUrl: string): string {
    return `${userId}|${roleId}|${originalUrl}|m${this.db.mutationVersion}|r${this.db.rbacVersion}|${this.getEnvSignature()}`;
  }

  public tryServe(
    req: express.Request,
    res: express.Response,
    acceptsGzip: boolean
  ): { handled: boolean; cacheable: boolean; startMutationVersion: number; startRbacVersion: number } {
    const startMutationVersion = this.db.mutationVersion;
    const startRbacVersion = this.db.rbacVersion;

    if (req.method !== 'GET' || !isCacheableReadPath(req.path)) {
      return { handled: false, cacheable: false, startMutationVersion, startRbacVersion };
    }

    this.ensureFreshGeneration();

    const { token } = extractSessionTokenFromRequest(req);
    if (!token) {
      return { handled: false, cacheable: false, startMutationVersion, startRbacVersion };
    }

    const ctx = this.security.resolveSession(token);
    if (!ctx) {
      return { handled: false, cacheable: false, startMutationVersion, startRbacVersion };
    }

    const key = this.buildKey(ctx.user.id, ctx.role.id, req.originalUrl);
    const hit = this.entries.get(key);
    const nowMs = Date.now();
    if (!hit || nowMs >= hit.validUntilMs) {
      if (hit) this.entries.delete(key);
      return { handled: false, cacheable: true, startMutationVersion, startRbacVersion };
    }

    res.setHeader('ETag', hit.etag);
    res.setHeader('Cache-Control', 'private, no-cache');
    if (hit.rawBuf.length >= 1024) {
      res.vary('Accept-Encoding');
    }

    const inm = req.headers['if-none-match'];
    if (typeof inm === 'string' && inm.trim() === hit.etag) {
      res.status(304).end();
      return { handled: true, cacheable: true, startMutationVersion, startRbacVersion };
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (acceptsGzip && hit.gzipBuf) {
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', String(hit.gzipBuf.length));
      res.end(hit.gzipBuf);
    } else {
      res.setHeader('Content-Length', String(hit.rawBuf.length));
      res.end(hit.rawBuf);
    }
    return { handled: true, cacheable: true, startMutationVersion, startRbacVersion };
  }

  public storeAndSend(
    req: express.Request,
    res: express.Response,
    rawBuf: Buffer,
    acceptsGzip: boolean,
    startMutationVersion: number,
    startRbacVersion: number
  ): boolean {
    if (
      res.statusCode !== 200 ||
      !req.auth ||
      this.db.mutationVersion !== startMutationVersion ||
      this.db.rbacVersion !== startRbacVersion
    ) {
      return false;
    }

    this.ensureFreshGeneration();
    const nowMs = Date.now();
    const etag = buildEtag(this.db.mutationVersion, this.db.rbacVersion, rawBuf);
    const gzipBuf = rawBuf.length >= 1024 ? zlib.gzipSync(rawBuf, { level: 1 }) : null;
    const userNextExpiry = this.security.getNextExpiryMsForUser(req.auth.user.id, nowMs);
    const validUntilMs = Math.min(nowMs + MAX_CACHE_TTL_MS, userNextExpiry);

    if (validUntilMs > nowMs) {
      if (this.entries.size >= MAX_CACHE_ENTRIES) {
        this.entries.clear();
      }
      const key = this.buildKey(req.auth.user.id, req.auth.role.id, req.originalUrl);
      this.entries.set(key, { etag, rawBuf, gzipBuf, validUntilMs });
    }

    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, no-cache');
    if (rawBuf.length >= 1024) {
      res.vary('Accept-Encoding');
    }

    const inm = req.headers['if-none-match'];
    if (typeof inm === 'string' && inm.trim() === etag) {
      res.status(304).end();
      return true;
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (acceptsGzip && gzipBuf) {
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', String(gzipBuf.length));
      res.end(gzipBuf);
    } else {
      res.setHeader('Content-Length', String(rawBuf.length));
      res.end(rawBuf);
    }
    return true;
  }

  public clear() {
    this.entries.clear();
  }
}
