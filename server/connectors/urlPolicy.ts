import net from 'node:net';

export interface OutboundUrlPolicyResult {
  allowed: boolean;
  targetType: 'public' | 'allowlisted_intranet' | 'jdbc' | 'blocked';
  matchedRule?: string;
  reason: string;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let acc = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    acc = ((acc << 8) | n) >>> 0;
  }
  return acc;
}

function isIpv4InCidr(ip: string, cidr: string): boolean {
  const [netIp, prefixStr] = cidr.split('/');
  if (!netIp || prefixStr === undefined) return false;
  const prefix = Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  const ipNum = ipv4ToInt(ip);
  const netNum = ipv4ToInt(netIp);
  if (ipNum === null || netNum === null) return false;
  const mask = prefix === 0 ? 0 : (~((1 << (32 - prefix)) - 1)) >>> 0;
  return (ipNum & mask) === (netNum & mask);
}

function isCloudMetadataHost(host: string): boolean {
  const h = host.toLowerCase();
  if (
    h === '169.254.169.254' ||
    h === 'metadata.google.internal' ||
    h === 'metadata.goog' ||
    h === '100.100.100.200' || // Alibaba Cloud ECS metadata
    h === '0.0.0.0' ||
    h === '::'
  ) {
    return true;
  }
  if (net.isIPv4(h) && isIpv4InCidr(h, '169.254.0.0/16')) {
    return true;
  }
  return false;
}

function isPrivateOrIntranetHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;
  if (net.isIPv4(h)) {
    return (
      isIpv4InCidr(h, '10.0.0.0/8') ||
      isIpv4InCidr(h, '172.16.0.0/12') ||
      isIpv4InCidr(h, '192.168.0.0/16') ||
      isIpv4InCidr(h, '127.0.0.0/8') ||
      isIpv4InCidr(h, '100.64.0.0/10')
    );
  }
  if (
    h.endsWith('.internal') ||
    h.endsWith('.local') ||
    h.endsWith('.corp') ||
    h.endsWith('.lan') ||
    !h.includes('.')
  ) {
    return true;
  }
  return false;
}

export function parseIntranetAllowlist(override?: string[]): string[] {
  if (Array.isArray(override)) {
    return override.map((s) => s.trim().toLowerCase()).filter(Boolean);
  }
  const raw = process.env.CONNECTOR_INTRANET_ALLOWLIST || '';
  return raw
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function matchAllowlistRule(host: string, rule: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  const r = rule.toLowerCase();
  if (!r) return false;
  // Never permit wildcard "*" to disable SSRF protection
  if (r === '*' || r === '*.*') return false;

  if (r.includes('/') && net.isIPv4(h)) {
    return isIpv4InCidr(h, r);
  }
  if (r.startsWith('*.')) {
    const suffix = r.slice(1); // ".enterprise.internal"
    return h.endsWith(suffix) && h.length > suffix.length;
  }
  if (r.startsWith('.')) {
    return h.endsWith(r) && h.length > r.length;
  }
  return h === r;
}

/**
 * Evaluates whether an enterprise connector endpoint is allowed for outbound dispatch.
 * - Unconditionally blocks cloud metadata & link-local addresses (SSRF protection).
 * - Permits public HTTPS/HTTP endpoints.
 * - Permits private RFC1918 IPs & enterprise intranet domains ONLY when explicitly configured
 *   in CONNECTOR_INTRANET_ALLOWLIST (exact host, wildcard suffix like *.xinghai.internal, or IPv4 CIDR).
 */
export function evaluateOutboundUrlPolicy(
  rawUrl: string,
  allowlistOverride?: string[]
): OutboundUrlPolicyResult {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { allowed: false, targetType: 'blocked', reason: '连接器端点 URL 为空' };
  }

  // Handle JDBC connection strings explicitly (used by Kingdee JDBC mode)
  if (trimmed.toLowerCase().startsWith('jdbc:')) {
    const hostMatch = trimmed.match(/\/\/([^/:?#]+)/);
    const host = hostMatch?.[1]?.toLowerCase() || '';
    if (!host || isCloudMetadataHost(host)) {
      return { allowed: false, targetType: 'blocked', reason: `JDBC 主机非法或命中元数据保护地址: ${host}` };
    }
    if (isPrivateOrIntranetHost(host)) {
      const rules = parseIntranetAllowlist(allowlistOverride);
      const matched = rules.find((rule) => matchAllowlistRule(host, rule));
      if (!matched) {
        return {
          allowed: false,
          targetType: 'blocked',
          reason: `内网 JDBC 主机 ${host} 未列入 CONNECTOR_INTRANET_ALLOWLIST 白名单`,
        };
      }
      return {
        allowed: true,
        targetType: 'jdbc',
        matchedRule: matched,
        reason: `内网 JDBC 主机 ${host} 命中白名单规则 "${matched}"`,
      };
    }
    return { allowed: true, targetType: 'jdbc', reason: `JDBC 主机 ${host} 校验通过` };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { allowed: false, targetType: 'blocked', reason: `非法 URL 格式: ${trimmed}` };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      allowed: false,
      targetType: 'blocked',
      reason: `不支持的协议 ${parsed.protocol}，仅允许 http:/https:`,
    };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (isCloudMetadataHost(host)) {
    return {
      allowed: false,
      targetType: 'blocked',
      reason: `安全拦截：禁止访问云元数据/链路本地保留地址 (${host})`,
    };
  }

  if (isPrivateOrIntranetHost(host)) {
    const rules = parseIntranetAllowlist(allowlistOverride);
    const matched = rules.find((rule) => matchAllowlistRule(host, rule));
    if (matched) {
      return {
        allowed: true,
        targetType: 'allowlisted_intranet',
        matchedRule: matched,
        reason: `内网地址 ${host} 已命中企业内网白名单规则 "${matched}"`,
      };
    }
    return {
      allowed: false,
      targetType: 'blocked',
      reason: `私有/内网地址 ${host} 未列入 CONNECTOR_INTRANET_ALLOWLIST 白名单（如需接入内网 ERP/OA，请在服务端配置白名单）`,
    };
  }

  return {
    allowed: true,
    targetType: 'public',
    reason: `公网端点 ${host} 校验通过`,
  };
}
