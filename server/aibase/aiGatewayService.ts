import { evaluateOutboundUrlPolicy } from '../connectors/urlPolicy';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { EnterpriseLLMClient } from '../llm/llmClient';
import { SecurityService } from '../security/auditAndRbac';

export type AiGatewayMode = 'direct' | 'bifrost' | 'higress';

export interface AiGatewayPolicy {
  id: string;
  gatewayMode: AiGatewayMode;
  gatewayBaseUrl: string;
  piiRedactionEnabled: boolean;
  rpmLimitPerUser: number;
  dailyTokenQuota: number;
  failClosedOnGatewayError: boolean;
  allowedMcpOrigins: string[];
  updatedBy: string;
  updatedAt: string;
}

export interface PiiRedactionResult {
  redactedText: string;
  redactedCount: number;
  categories: string[];
}

export interface AiGatewayMetrics {
  totalRequests: number;
  piiRedactionsTotal: number;
  rateLimitBlocks: number;
  failClosedBlocks: number;
  activeRateBuckets: number;
  tokenUsageToday: number;
  dailyTokenQuota: number;
}

const VALID_GATEWAY_MODES = new Set<AiGatewayMode>(['direct', 'bifrost', 'higress']);
const POLICY_ROW_ID = 'default';

const PII_PATTERNS: Array<{ category: string; regex: RegExp; replacement: string }> = [
  // Secret keys / Bearer tokens first so they don't partially match other patterns
  {
    category: '凭证/密钥',
    regex: /\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._-]{16,})\b/g,
    replacement: '[REDACTED_SECRET]',
  },
  // Chinese 18-digit resident ID number
  {
    category: '身份证号',
    regex: /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g,
    replacement: '[REDACTED_ID_CARD]',
  },
  // Bank card (16-19 digits, optional spaces/hyphens in 4-digit groups)
  {
    category: '银行卡号',
    regex: /(?<!\d)(?:[3-6]\d{3}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}(?:[\s-]?\d{1,3})?)(?!\d)/g,
    replacement: '[REDACTED_BANK_CARD]',
  },
  // Mainland China mobile number
  {
    category: '手机号',
    regex: /(?<!\d)1[3-9]\d{9}(?!\d)/g,
    replacement: '[REDACTED_PHONE]',
  },
  // Email address
  {
    category: '电子邮箱',
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replacement: '[REDACTED_EMAIL]',
  },
  // Inline password assignment patterns
  {
    category: '口令字段',
    regex: /((?:password|passwd|pwd|secret|密码)\s*[:=：]\s*)([^\s,;'"}\]]{3,})/gi,
    replacement: '$1[REDACTED_PASSWORD]',
  },
];

export function redactPiiText(input: string): PiiRedactionResult {
  if (!input) return { redactedText: '', redactedCount: 0, categories: [] };
  let current = input;
  let redactedCount = 0;
  const hitCategories = new Set<string>();

  for (const rule of PII_PATTERNS) {
    const next = current.replace(rule.regex, (...args) => {
      redactedCount += 1;
      hitCategories.add(rule.category);
      if (rule.replacement.includes('$1') && typeof args[1] === 'string') {
        return `${args[1]}[REDACTED_PASSWORD]`;
      }
      return rule.replacement;
    });
    current = next;
  }

  return {
    redactedText: current,
    redactedCount,
    categories: Array.from(hitCategories),
  };
}

export class AiGatewayRateLimitError extends Error {
  public readonly statusCode = 429;
  public readonly code = 'AI_GATEWAY_RATE_LIMITED';
  constructor(message: string) {
    super(message);
    this.name = 'AiGatewayRateLimitError';
  }
}

export class AiGatewayService {
  private readonly userWindows = new Map<string, number[]>();
  private tokenUsageDay = new Date().toISOString().slice(0, 10);
  private tokenUsageToday = 0;
  private totalRequests = 0;
  private piiRedactionsTotal = 0;
  private rateLimitBlocks = 0;
  private failClosedBlocks = 0;

  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService,
    private readonly llmClient: EnterpriseLLMClient
  ) {
    this.ensureDefaultPolicy();
  }

  private ensureDefaultPolicy() {
    const existing = this.db.db.prepare('SELECT id FROM ai_gateway_policy WHERE id = ?').get(POLICY_ROW_ID);
    if (!existing) {
      this.db.db
        .prepare(
          `INSERT OR IGNORE INTO ai_gateway_policy
           (id, gateway_mode, gateway_base_url, pii_redaction_enabled, rpm_limit_per_user, daily_token_quota, fail_closed_on_gateway_error, allowed_mcp_origins_json, updated_by, updated_at)
           VALUES (?, 'direct', '', 1, 60, 200000, 1, '[]', 'system', ?)`
        )
        .run(POLICY_ROW_ID, nowTimestamp());
    }
  }

  public getPolicy(): AiGatewayPolicy {
    this.ensureDefaultPolicy();
    const row = this.db.db.prepare('SELECT * FROM ai_gateway_policy WHERE id = ?').get(POLICY_ROW_ID) as Record<string, unknown>;
    let allowedOrigins: string[] = [];
    try {
      const parsed = JSON.parse(String(row.allowed_mcp_origins_json || '[]'));
      if (Array.isArray(parsed)) allowedOrigins = parsed.map(String).filter(Boolean);
    } catch {
      allowedOrigins = [];
    }
    const modeRaw = String(row.gateway_mode || 'direct') as AiGatewayMode;
    return {
      id: String(row.id || POLICY_ROW_ID),
      gatewayMode: VALID_GATEWAY_MODES.has(modeRaw) ? modeRaw : 'direct',
      gatewayBaseUrl: String(row.gateway_base_url || ''),
      piiRedactionEnabled: Number(row.pii_redaction_enabled) !== 0,
      rpmLimitPerUser: Math.max(1, Number(row.rpm_limit_per_user) || 60),
      dailyTokenQuota: Math.max(1000, Number(row.daily_token_quota) || 200000),
      failClosedOnGatewayError: Number(row.fail_closed_on_gateway_error) !== 0,
      allowedMcpOrigins: allowedOrigins,
      updatedBy: String(row.updated_by || 'system'),
      updatedAt: String(row.updated_at || ''),
    };
  }

  public updatePolicy(
    patch: Partial<{
      gatewayMode: AiGatewayMode;
      gatewayBaseUrl: string;
      piiRedactionEnabled: boolean;
      rpmLimitPerUser: number;
      dailyTokenQuota: number;
      failClosedOnGatewayError: boolean;
      allowedMcpOrigins: string[];
    }>,
    actor: { id: string; name: string }
  ): AiGatewayPolicy {
    const current = this.getPolicy();
    const nextMode: AiGatewayMode =
      patch.gatewayMode && VALID_GATEWAY_MODES.has(patch.gatewayMode) ? patch.gatewayMode : current.gatewayMode;
    const nextUrl = patch.gatewayBaseUrl !== undefined ? String(patch.gatewayBaseUrl).trim().replace(/\/$/, '') : current.gatewayBaseUrl;

    if (nextUrl) {
      const urlCheck = evaluateOutboundUrlPolicy(nextUrl);
      if (!urlCheck.allowed) {
        throw new Error(`AI 网关地址未通过出站安全策略校验：${urlCheck.reason}`);
      }
    }
    if (nextMode !== 'direct' && !nextUrl) {
      throw new Error(`切换为 ${nextMode.toUpperCase()} 网关模式时，必须填写合法的网关基础地址（如 https://gateway.example.com/v1）`);
    }

    const nextPii = patch.piiRedactionEnabled !== undefined ? Boolean(patch.piiRedactionEnabled) : current.piiRedactionEnabled;
    const nextRpm = patch.rpmLimitPerUser !== undefined ? Math.max(1, Math.min(6000, Math.round(Number(patch.rpmLimitPerUser) || 60))) : current.rpmLimitPerUser;
    const nextQuota = patch.dailyTokenQuota !== undefined ? Math.max(1000, Math.min(50_000_000, Math.round(Number(patch.dailyTokenQuota) || 200000))) : current.dailyTokenQuota;
    const nextFailClosed = patch.failClosedOnGatewayError !== undefined ? Boolean(patch.failClosedOnGatewayError) : current.failClosedOnGatewayError;
    const nextOrigins = Array.isArray(patch.allowedMcpOrigins)
      ? patch.allowedMcpOrigins.map((s) => String(s).trim()).filter((s) => /^https?:\/\//i.test(s)).slice(0, 50)
      : current.allowedMcpOrigins;

    const ts = nowTimestamp();
    this.db.db
      .prepare(
        `UPDATE ai_gateway_policy
         SET gateway_mode = ?, gateway_base_url = ?, pii_redaction_enabled = ?, rpm_limit_per_user = ?,
             daily_token_quota = ?, fail_closed_on_gateway_error = ?, allowed_mcp_origins_json = ?,
             updated_by = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        nextMode,
        nextUrl,
        nextPii ? 1 : 0,
        nextRpm,
        nextQuota,
        nextFailClosed ? 1 : 0,
        JSON.stringify(nextOrigins),
        actor.name,
        ts,
        POLICY_ROW_ID
      );

    this.security.recordAudit({
      actorType: 'human',
      actorId: actor.id,
      actorName: actor.name,
      category: '系统集成',
      entityType: 'System',
      entityId: 'ai_gateway_policy',
      action: '更新统一 AI/MCP 网关策略',
      result: '成功',
      detail: `网关模式=${nextMode}，PII脱敏=${nextPii ? '开启' : '关闭'}，单用户限流=${nextRpm} RPM，日Token配额=${nextQuota}，Fail-Closed=${nextFailClosed ? '开启' : '关闭'}。`,
    });

    return this.getPolicy();
  }

  public enforceQuotaAndRateLimit(userId: string, estimatedTokens = 250): void {
    const policy = this.getPolicy();
    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    if (today !== this.tokenUsageDay) {
      this.tokenUsageDay = today;
      this.tokenUsageToday = 0;
    }

    const windowStart = now - 60_000;
    const hits = (this.userWindows.get(userId) || []).filter((ts) => ts >= windowStart);
    if (hits.length >= policy.rpmLimitPerUser) {
      this.rateLimitBlocks += 1;
      throw new AiGatewayRateLimitError(`已触发统一网关单用户限流（${policy.rpmLimitPerUser} 次/分钟），请稍后重试`);
    }

    if (this.tokenUsageToday + estimatedTokens > policy.dailyTokenQuota) {
      this.rateLimitBlocks += 1;
      throw new AiGatewayRateLimitError(`已达到租户每日 Token 配额上限（${policy.dailyTokenQuota}），请求已按策略拦截`);
    }

    hits.push(now);
    this.userWindows.set(userId, hits);
    this.tokenUsageToday += Math.max(1, Math.round(estimatedTokens));
    this.totalRequests += 1;
  }

  public applyPiiPolicy(text: string): PiiRedactionResult {
    const policy = this.getPolicy();
    if (!policy.piiRedactionEnabled) {
      return { redactedText: text, redactedCount: 0, categories: [] };
    }
    const res = redactPiiText(text);
    this.piiRedactionsTotal += res.redactedCount;
    return res;
  }

  public recordFailClosedBlock() {
    this.failClosedBlocks += 1;
  }

  public getOverview() {
    const policy = this.getPolicy();
    const llmStatus = this.llmClient.getStatus();
    const metrics: AiGatewayMetrics = {
      totalRequests: this.totalRequests,
      piiRedactionsTotal: this.piiRedactionsTotal,
      rateLimitBlocks: this.rateLimitBlocks,
      failClosedBlocks: this.failClosedBlocks,
      activeRateBuckets: this.userWindows.size,
      tokenUsageToday: this.tokenUsageToday,
      dailyTokenQuota: policy.dailyTokenQuota,
    };
    return {
      policy,
      llmStatus,
      // Explicitly confirm server-only secret custody (never returns secret values)
      secretCustody: {
        clientKeyExposureBlocked: true,
        serverManagedKeysOnly: true,
        supportedGateways: ['direct', 'bifrost', 'higress'],
        licenseCompliance: 'Apache 2.0 / MIT (零 AGPL)',
      },
      metrics,
    };
  }
}
