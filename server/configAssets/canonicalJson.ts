import crypto from 'node:crypto';

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const SECRET_KEY_RE =
  /(secret|secrit|password|passwd|pwd|passphrase|token|apikey|api_key|api-key|privatekey|private_key|private_pem|accesskey|access_key|authheader|authorization|basicauth|basic_auth|oauth|bearer|cookie|sessionid|session_id|csrf|xsrf|jwt|credential|client_secret|clientsecret|app_secret|appsecret|corp_secret|corpsecret|signing_key|signingkey|webhook_secret|webhooksecret|cpk_private|spk_enc|encrypt_key|encryptkey|aes_key|aeskey|rsa_key|rsakey|ssh_key|sshkey|keystore|truststore|certificate|cert_pem|dsn|connectionstring|connection_string|jdbcurl|jdbc_url|hmac|signature_key|salt|otp|refreshtoken|refresh_token|idtoken|id_token)/i;

export const CUSTOMER_DATA_KEY_RE =
  /^(?:customer_?name|client_?name|company_?name|corp_?name|org_?name|organization|tenant_?name|tax_?no|tax_?id|buyer_?tax_?no|seller_?tax_?no|unified_?credit_?code|social_?credit_?code|credit_?code|supplier_?name|vendor_?name|vendor_?bank_?account|bank_?account|bank_?card|payment_?account|id_?card|identity_?no|mobile|phone|telephone|contact_?phone|contact_?email|contact_?name|email|home_?address|street_?address|company_?address|employee_?name|real_?name|applicant_?name|approver_?name|corp_?id|oa_?host|oa_?url|internal_?ip|internal_?host|invoice_?number|contract_?no|order_?no|biz_?sample|customer_?id_raw)$/i;

const SAFE_ENV_REF_KEYS = new Set(['authEnvVar', 'secretEnvVar']);
const FIELD_IDENTIFIER_RE = /^(?:field\d+|[a-z][a-zA-Z0-9_]{0,63})$/;
const PLACEHOLDER_TOKEN_RE = /^(?:\{\{[a-zA-Z0-9_.-]+\}\}|\$\{[A-Z0-9_]+\}|<REQUIRED_BINDING>)$/;

const SECRET_VALUE_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: '私钥 PEM 块', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/i },
  { label: '云/LLM API 密钥前缀', re: /\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|ghu_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[baprs]-[0-9A-Za-z-]{16,}|sq0atp-[0-9A-Za-z_-]{20,})\b/ },
  { label: 'Bearer 凭证值', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/i },
  { label: 'JWT 令牌', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { label: '内嵌连接串密码', re: /(?:postgres|postgresql|mysql|mariadb|mssql|oracle|mongodb|redis|amqp|https?):\/\/[^:\s/]+:[^@\s/]+@/i },
  { label: 'JDBC 内联密码', re: /\bjdbc:[^;\s]*password=[^;&\s]+/i },
  { label: 'URL 查询参数凭证', re: /[?&](?:access_token|token|api_key|apikey|secret|client_secret|appsecret|sig|signature|password|pwd)=[^&\s]{4,}/i },
];

const PII_VALUE_PATTERNS: ReadonlyArray<{ label: string; kind: 'pii_value' | 'internal_endpoint'; re: RegExp }> = [
  { label: '邮箱地址', kind: 'pii_value', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/ },
  { label: '中国大陆手机号', kind: 'pii_value', re: /(?<![0-9A-Za-z])1[3-9]\d{9}(?![0-9A-Za-z])/ },
  { label: '身份证号', kind: 'pii_value', re: /(?<![0-9A-Za-z])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![0-9A-Za-z])/ },
  { label: '统一社会信用代码', kind: 'pii_value', re: /(?<![A-Z0-9])[0-9A-HJ-NPQRTUWXY]{2}\d{6}[0-9A-HJ-NPQRTUWXY]{10}(?![A-Z0-9])/ },
  { label: '银行卡/收款账号', kind: 'pii_value', re: /(?<![0-9A-Za-z])\d{15,22}(?![0-9A-Za-z])/ },
  { label: '内网 IP 服务地址', kind: 'internal_endpoint', re: /https?:\/\/(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?::\d+)?/i },
];

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const CANONICAL_HASH_KEY_RE = /(?:^|\.)(?:manifestHash|contentHash|snapshotHash|baselineHash|pageBaselineHash|prevHash|entryHash|checksum)$/i;

const PATH_TRAVERSAL_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)|[\0]/;

export interface SecurityScanFinding {
  path: string;
  kind:
    | 'secret_key'
    | 'secret_value'
    | 'proto_pollution'
    | 'path_traversal'
    | 'depth_exceeded'
    | 'customer_data'
    | 'pii_value'
    | 'internal_endpoint';
  message: string;
}

export interface SecurityScanOptions {
  maxDepth?: number;
  includeCustomerData?: boolean;
}

function isPlaceholderLike(val: unknown): boolean {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  return trimmed === '' || PLACEHOLDER_TOKEN_RE.test(trimmed);
}

function isInFieldMapSchema(curPath: string): boolean {
  return /(?:^|\.)(?:fieldMap|fieldSpecs)(?:\.|$)/.test(curPath);
}

function tryParseEmbeddedJson(str: string): unknown | undefined {
  const t = str.trim();
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    try {
      return JSON.parse(t);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Recursively sorts object keys so SHA-256 hashes stay identical regardless of property order.
 */
export function canonicalizeValue(value: unknown, depth = 0): unknown {
  if (depth > 20) {
    throw new Error('配置对象嵌套层级过深（超过 20 层），已拒绝处理');
  }
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item, depth + 1));
  }
  const src = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(src).sort()) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) continue;
    const v = src[key];
    if (v === undefined) continue;
    sorted[key] = canonicalizeValue(v, depth + 1);
  }
  return sorted;
}

export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

export function computeContentHash(value: unknown): string {
  return crypto.createHash('sha256').update(canonicalJsonStringify(value), 'utf8').digest('hex');
}

/**
 * Deeply clones plain JSON values while stripping prototype-pollution keys.
 */
export function sanitizeJsonInput<T = unknown>(input: unknown, maxDepth = 16): T {
  const walk = (val: unknown, depth: number): unknown => {
    if (depth > maxDepth) {
      throw new Error(`配置数据嵌套深度超过安全上限（${maxDepth}）`);
    }
    if (val === null || val === undefined) return val;
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return val;
    if (Array.isArray(val)) return val.map((item) => walk(item, depth + 1));
    if (typeof val === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (FORBIDDEN_PROTO_KEYS.has(k)) {
          throw new Error(`检测到危险属性名 "${k}"，已拒绝处理`);
        }
        if (v !== undefined) out[k] = walk(v, depth + 1);
      }
      return out;
    }
    return undefined;
  };
  return walk(input, 0) as T;
}

export function scanConfigSecurityIssues(value: unknown, optionsOrDepth: number | SecurityScanOptions = 14): SecurityScanFinding[] {
  const maxDepth = typeof optionsOrDepth === 'number' ? optionsOrDepth : (optionsOrDepth.maxDepth ?? 14);
  const includeCustomerData = typeof optionsOrDepth === 'object' && Boolean(optionsOrDepth.includeCustomerData);
  const findings: SecurityScanFinding[] = [];

  const scanStringValue = (node: string, curPath: string, depth: number) => {
    if (PATH_TRAVERSAL_RE.test(node) && (node.includes('..') || node.includes('\0'))) {
      findings.push({ path: curPath, kind: 'path_traversal', message: '检测到疑似路径穿越或非法空字节字符' });
    }
    for (const pat of SECRET_VALUE_PATTERNS) {
      if (pat.re.test(node)) {
        findings.push({ path: curPath, kind: 'secret_value', message: `检测到疑似敏感凭据内容（${pat.label}）` });
        break;
      }
    }
    const isCanonicalSha256Hash = CANONICAL_HASH_KEY_RE.test(curPath) && SHA256_HEX_RE.test(node.trim());
    if (includeCustomerData && !PLACEHOLDER_TOKEN_RE.test(node.trim()) && !isCanonicalSha256Hash) {
      for (const pat of PII_VALUE_PATTERNS) {
        if (pat.re.test(node)) {
          findings.push({ path: curPath, kind: pat.kind, message: `检测到疑似客户/组织敏感数据（${pat.label}）` });
          break;
        }
      }
    }
    // Also inspect embedded JSON strings so {"apiKey":"..."} cannot smuggle secrets
    const embedded = tryParseEmbeddedJson(node);
    if (embedded !== undefined && typeof embedded === 'object' && embedded !== null) {
      walk(embedded, `${curPath}<json>`, depth + 1);
    }
  };

  const walk = (node: unknown, curPath: string, depth: number) => {
    if (findings.length >= 40) return;
    if (depth > maxDepth) {
      findings.push({ path: curPath, kind: 'depth_exceeded', message: `配置嵌套深度超过 ${maxDepth} 层` });
      return;
    }
    if (typeof node === 'string') {
      scanStringValue(node, curPath, depth);
      return;
    }
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((item, idx) => walk(item, `${curPath}[${idx}]`, depth + 1));
      return;
    }
    for (const key of Object.getOwnPropertyNames(node)) {
      const childPath = curPath ? `${curPath}.${key}` : key;
      if (FORBIDDEN_PROTO_KEYS.has(key)) {
        findings.push({ path: childPath, kind: 'proto_pollution', message: `禁止包含危险原型属性 "${key}"` });
        continue;
      }
      const child = (node as Record<string, unknown>)[key];
      const hasNonEmptyValue =
        child !== null &&
        child !== undefined &&
        !isPlaceholderLike(child) &&
        (typeof child !== 'object' || Object.keys(child as object).length > 0);

      // Credential key check (allow safe env-var references if value itself passes secret value scan)
      if (SECRET_KEY_RE.test(key) && !SAFE_ENV_REF_KEYS.has(key)) {
        if (hasNonEmptyValue) {
          findings.push({
            path: childPath,
            kind: 'secret_key',
            message: `字段 "${key}" 疑似携带明文秘密或凭证值，配置资产与导出包严禁包含凭据`,
          });
          // Still recurse into nested objects/arrays to report any deeper violations if budget allows
          if (typeof child === 'object' && child !== null) {
            walk(child, childPath, depth + 1);
          }
          continue;
        }
      }

      // Customer / org / business sample key check (skip semantic field identifiers under fieldMap/fieldSpecs)
      if (includeCustomerData && CUSTOMER_DATA_KEY_RE.test(key) && hasNonEmptyValue) {
        const isFieldMapMapping =
          isInFieldMapSchema(curPath) &&
          ((typeof child === 'string' && FIELD_IDENTIFIER_RE.test(child.trim())) ||
            (typeof child === 'object' && child !== null && curPath.endsWith('fieldSpecs')));
        if (!isFieldMapMapping) {
          findings.push({
            path: childPath,
            kind: 'customer_data',
            message: `字段 "${key}" 疑似携带客户名称、组织信息或真实业务数据，跨客户复用包必须先脱敏或参数化`,
          });
          continue;
        }
      }

      walk(child, childPath, depth + 1);
    }
  };
  walk(value, '$', 0);
  return findings;
}

/**
 * Strips nested secrets, credentials, customer/org identifiers, PII, and internal endpoints
 * when abstracting a customer asset into a reusable template.
 */
export function stripSecretsForTemplate(value: unknown): {
  sanitized: unknown;
  removedPaths: string[];
  removedSecretPaths: string[];
  removedCustomerDataPaths: string[];
} {
  const removedSecretPaths: string[] = [];
  const removedCustomerDataPaths: string[] = [];

  const recordSecret = (p: string) => {
    if (!removedSecretPaths.includes(p)) removedSecretPaths.push(p);
  };
  const recordCustomer = (p: string) => {
    if (!removedCustomerDataPaths.includes(p)) removedCustomerDataPaths.push(p);
  };

  const walk = (node: unknown, curPath: string, depth: number): unknown => {
    if (depth > 14) return null;
    if (typeof node === 'string') {
      if (PLACEHOLDER_TOKEN_RE.test(node.trim())) return node;
      // Check embedded JSON string first
      const embedded = tryParseEmbeddedJson(node);
      if (embedded !== undefined && typeof embedded === 'object' && embedded !== null) {
        const beforeSecrets = removedSecretPaths.length;
        const beforeCustomer = removedCustomerDataPaths.length;
        const cleaned = walk(embedded, `${curPath}<json>`, depth + 1);
        if (removedSecretPaths.length > beforeSecrets || removedCustomerDataPaths.length > beforeCustomer) {
          return JSON.stringify(cleaned);
        }
        return node;
      }
      for (const pat of SECRET_VALUE_PATTERNS) {
        if (pat.re.test(node)) {
          recordSecret(curPath);
          return '<REQUIRED_BINDING>';
        }
      }
      for (const pat of PII_VALUE_PATTERNS) {
        if (pat.re.test(node)) {
          recordCustomer(curPath);
          return '<REQUIRED_BINDING>';
        }
      }
      return node;
    }
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) {
      return node.map((item, idx) => walk(item, `${curPath}[${idx}]`, depth + 1));
    }
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
      if (FORBIDDEN_PROTO_KEYS.has(key)) continue;
      const childPath = curPath ? `${curPath}.${key}` : key;
      const nonEmpty = val !== '' && val !== null && val !== undefined && !isPlaceholderLike(val);

      if (SECRET_KEY_RE.test(key) && !SAFE_ENV_REF_KEYS.has(key)) {
        if (nonEmpty) {
          recordSecret(childPath);
          // Also scan nested objects so child secret paths are visible in audit output
          if (typeof val === 'object') {
            walk(val, childPath, depth + 1);
          }
          out[key] = '';
        } else {
          out[key] = val;
        }
        continue;
      }

      if (CUSTOMER_DATA_KEY_RE.test(key) && nonEmpty) {
        const isFieldMapMapping =
          isInFieldMapSchema(curPath) &&
          ((typeof val === 'string' && FIELD_IDENTIFIER_RE.test(val.trim())) ||
            (typeof val === 'object' && val !== null && curPath.endsWith('fieldSpecs')));
        if (!isFieldMapMapping) {
          recordCustomer(childPath);
          out[key] = '';
          continue;
        }
      }

      out[key] = walk(val, childPath, depth + 1);
    }
    return out;
  };

  const sanitized = walk(value, '$', 0);
  const removedPaths = [...removedSecretPaths, ...removedCustomerDataPaths];
  return { sanitized, removedPaths, removedSecretPaths, removedCustomerDataPaths };
}

export interface DiffEntry {
  path: string;
  kind: 'added' | 'removed' | 'modified';
  before?: unknown;
  after?: unknown;
}

export function computeStructuredDiff(left: unknown, right: unknown, basePath = ''): DiffEntry[] {
  const entries: DiffEntry[] = [];
  const push = (e: DiffEntry) => {
    if (entries.length < 300) entries.push(e);
  };

  const walk = (a: unknown, b: unknown, cur: string, depth: number) => {
    if (depth > 12) return;
    if (a === b) return;
    if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
      push({ path: cur || '$', kind: 'modified', before: a, after: b });
      return;
    }
    if (Array.isArray(a) || Array.isArray(b)) {
      if (canonicalJsonStringify(a) !== canonicalJsonStringify(b)) {
        push({ path: cur || '$', kind: 'modified', before: a, after: b });
      }
      return;
    }
    const objA = a as Record<string, unknown>;
    const objB = b as Record<string, unknown>;
    const keys = new Set([...Object.keys(objA), ...Object.keys(objB)]);
    for (const key of Array.from(keys).sort()) {
      const next = cur ? `${cur}.${key}` : key;
      const inA = Object.prototype.hasOwnProperty.call(objA, key);
      const inB = Object.prototype.hasOwnProperty.call(objB, key);
      if (inA && !inB) {
        push({ path: next, kind: 'removed', before: objA[key] });
      } else if (!inA && inB) {
        push({ path: next, kind: 'added', after: objB[key] });
      } else {
        walk(objA[key], objB[key], next, depth + 1);
      }
    }
  };
  walk(left, right, basePath, 0);
  return entries;
}

export function compareSemverLike(a: string, b: string): number {
  const parse = (s: string) =>
    String(s || '0.0.0')
      .replace(/^v/i, '')
      .split(/[.+-]/)
      .slice(0, 3)
      .map((n) => (Number.isFinite(Number(n)) ? Number(n) : 0));
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function bumpPatchVersion(current: string): string {
  const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(current || 'v1.0.0').trim());
  if (!m) return `${current || 'v1.0'}.1`;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3] || 0) + 1;
  return `v${major}.${minor}.${patch}`;
}

export function bumpMinorVersion(current: string): string {
  const m = /^v?(\d+)\.(\d+)/.exec(String(current || 'v1.0.0').trim());
  if (!m) return 'v1.1.0';
  return `v${Number(m[1])}.${Number(m[2]) + 1}.0`;
}

/**
 * Resolves {{param_key}} placeholders inside strings of a JSON structure using bound parameter values.
 */
export function resolveParameterPlaceholders(
  content: unknown,
  bindings: Record<string, unknown>
): { resolved: unknown; unresolvedKeys: string[] } {
  const unresolved = new Set<string>();
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') {
      const exact = /^\{\{([a-zA-Z0-9_.-]+)\}\}$/.exec(node.trim());
      if (exact) {
        const key = exact[1];
        if (Object.prototype.hasOwnProperty.call(bindings, key) && bindings[key] !== undefined && bindings[key] !== '') {
          return bindings[key];
        }
        unresolved.add(key);
        return node;
      }
      return node.replace(/\{\{([a-zA-Z0-9_.-]+)\}\}/g, (_all, key: string) => {
        if (Object.prototype.hasOwnProperty.call(bindings, key) && bindings[key] !== undefined && bindings[key] !== '') {
          return String(bindings[key]);
        }
        unresolved.add(key);
        return `{{${key}}}`;
      });
    }
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(walk);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
      out[k] = walk(v);
    }
    return out;
  };
  return { resolved: walk(content), unresolvedKeys: Array.from(unresolved) };
}
