export interface EmbedSecurityPolicy {
  configured: boolean;
  allowedOrigins: string[];
  rejectedTokens: string[];
  frameAncestorsDirective: string;
}

function normalizeOriginToken(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '*') return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.pathname !== '/' && parsed.pathname !== '') return null;
    if (parsed.search || parsed.hash || parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * 解析 HAFLOW_EMBED_ALLOWED_ORIGINS（逗号分隔的 http(s)://host[:port] 白名单）。
 * 严格 Fail-Closed：拒绝通配符 * 与非法协议，未配置时仅允许 'self'。
 */
export function resolveEmbedSecurityPolicy(rawEnv?: string | null): EmbedSecurityPolicy {
  const raw = String(rawEnv ?? '').trim();
  const allowedSet = new Set<string>();
  const rejectedTokens: string[] = [];

  if (raw) {
    for (const token of raw.split(',')) {
      const cleaned = token.trim();
      if (!cleaned) continue;
      const normalized = normalizeOriginToken(cleaned);
      if (normalized) {
        allowedSet.add(normalized);
      } else {
        rejectedTokens.push(cleaned);
      }
    }
  }

  const allowedOrigins = Array.from(allowedSet);
  const frameAncestorsDirective =
    allowedOrigins.length > 0 ? `'self' ${allowedOrigins.join(' ')}` : `'self'`;

  return {
    configured: allowedOrigins.length > 0,
    allowedOrigins,
    rejectedTokens,
    frameAncestorsDirective,
  };
}

export function isEmbedOriginAllowed(
  origin: string | null | undefined,
  policy: EmbedSecurityPolicy,
  selfOrigin?: string | null
): boolean {
  if (!origin) return false;
  const normalized = normalizeOriginToken(origin);
  if (!normalized) return false;
  if (selfOrigin) {
    const normSelf = normalizeOriginToken(selfOrigin);
    if (normSelf && normalized === normSelf) return true;
  }
  return policy.allowedOrigins.includes(normalized);
}
