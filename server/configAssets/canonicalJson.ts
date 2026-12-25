import crypto from 'node:crypto';

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const SECRET_KEY_RE =
  /(secret|secrit|password|passwd|pwd|token|apikey|api_key|privatekey|private_key|accesskey|access_key|authheader|authorization|cookie|credential|client_secret|signing_key|webhook_secret|cpk_private|spk_enc)/i;

const SECRET_VALUE_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: '私钥 PEM 块', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i },
  { label: '云/LLM API 密钥前缀', re: /\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|xoxb-[0-9A-Za-z-]{16,})\b/ },
  { label: 'Bearer 凭证值', re: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/i },
  { label: '内嵌连接串密码', re: /(?:postgres|mysql|mongodb|redis):\/\/[^:\s/]+:[^@\s/]+@/i },
];

const PATH_TRAVERSAL_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)|[\0]/;

export interface SecurityScanFinding {
  path: string;
  kind: 'secret_key' | 'secret_value' | 'proto_pollution' | 'path_traversal' | 'depth_exceeded';
  message: string;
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

export function scanConfigSecurityIssues(value: unknown, maxDepth = 14): SecurityScanFinding[] {
  const findings: SecurityScanFinding[] = [];
  const walk = (node: unknown, curPath: string, depth: number) => {
    if (findings.length >= 30) return;
    if (depth > maxDepth) {
      findings.push({ path: curPath, kind: 'depth_exceeded', message: `配置嵌套深度超过 ${maxDepth} 层` });
      return;
    }
    if (typeof node === 'string') {
      if (PATH_TRAVERSAL_RE.test(node) && (node.includes('..') || node.includes('\0'))) {
        findings.push({ path: curPath, kind: 'path_traversal', message: '检测到疑似路径穿越或非法空字节字符' });
      }
      for (const pat of SECRET_VALUE_PATTERNS) {
        if (pat.re.test(node)) {
          findings.push({ path: curPath, kind: 'secret_value', message: `检测到疑似敏感凭据内容（${pat.label}）` });
          break;
        }
      }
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
      // Allow empty strings / env-var references / placeholder template tokens like {{secret_env_var}}
      if (SECRET_KEY_RE.test(key) && key !== 'authEnvVar' && key !== 'secretEnvVar') {
        const strVal = typeof child === 'string' ? child.trim() : '';
        const isPlaceholder =
          strVal === '' ||
          /^\{\{[a-zA-Z0-9_.-]+\}\}$/.test(strVal) ||
          /^\$\{[A-Z0-9_]+\}$/.test(strVal) ||
          strVal === '<REQUIRED_BINDING>';
        if (child !== null && child !== undefined && !isPlaceholder && (typeof child !== 'object' || Object.keys(child as object).length > 0)) {
          findings.push({
            path: childPath,
            kind: 'secret_key',
            message: `字段 "${key}" 疑似携带明文秘密或凭证值，配置资产与导出包严禁包含凭据`,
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
 * Strips known secret keys from an object when abstracting a customer asset into a reusable template.
 */
export function stripSecretsForTemplate(value: unknown): { sanitized: unknown; removedPaths: string[] } {
  const removedPaths: string[] = [];
  const walk = (node: unknown, curPath: string, depth: number): unknown => {
    if (depth > 14) return null;
    if (typeof node === 'string') {
      for (const pat of SECRET_VALUE_PATTERNS) {
        if (pat.re.test(node)) {
          removedPaths.push(curPath);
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
      if (SECRET_KEY_RE.test(key) && key !== 'authEnvVar' && key !== 'secretEnvVar') {
        if (val !== '' && val !== null && val !== undefined) {
          removedPaths.push(childPath);
          out[key] = '';
        }
        continue;
      }
      out[key] = walk(val, childPath, depth + 1);
    }
    return out;
  };
  return { sanitized: walk(value, '$', 0), removedPaths };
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
