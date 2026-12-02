import crypto from 'node:crypto';
import {
  ConnectorActionAuthMode,
  ConnectorActionHttpMethod,
  ConnectorActionKind,
  ConnectorActionLastStatus,
  ConnectorActionTemplate,
  ConnectorActionTestResult,
  CustomSkillInputField,
} from '../../src/types/domain';
import { evaluateOutboundUrlPolicy } from '../connectors/urlPolicy';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';

export const VALID_ACTION_KINDS: ConnectorActionKind[] = ['read_query', 'write_action'];
export const VALID_HTTP_METHODS: ConnectorActionHttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH'];
export const VALID_AUTH_MODES: ConnectorActionAuthMode[] = [
  'none',
  'bearer_env',
  'api_key_header_env',
  'basic_env',
];

const SLUG_PATTERN = /^[a-z][a-z0-9_]{2,40}$/;
const ENV_VAR_NAME_PATTERN = /^[A-Z][A-Z0-9_]{2,60}$/;
const HEADER_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9-]{1,48}$/;
const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function makeId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function isPlaceholderSecret(val: string): boolean {
  const v = val.trim().toLowerCase();
  if (!v) return true;
  return (
    v === 'changeme' ||
    v === 'replace_me' ||
    v === 'your_api_key' ||
    v === 'your_token_here' ||
    v.startsWith('your_') ||
    v.includes('placeholder') ||
    v.includes('example_secret')
  );
}

export function readValidEnvSecret(envVarName: string): string | null {
  const clean = (envVarName || '').trim();
  if (!clean || !ENV_VAR_NAME_PATTERN.test(clean)) return null;
  const raw = process.env[clean];
  if (!raw || isPlaceholderSecret(raw)) return null;
  return raw.trim();
}

function extractByDotPath(obj: unknown, dotPath: string): unknown {
  const parts = dotPath
    .split('.')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return undefined;

  let current: unknown = obj;
  for (const part of parts) {
    if (FORBIDDEN_PATH_SEGMENTS.has(part)) return undefined;
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const idx = Number(part);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return undefined;
      current = current[idx];
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return current;
}

function resolveTemplateUrl(
  baseEndpoint: string,
  pathTemplate: string,
  params: Record<string, unknown>
): string {
  const substituteParam = (_match: string, rawKey: string): string => {
    const key = String(rawKey || '').trim();
    const rawVal = params[key];
    const str = rawVal === undefined || rawVal === null ? '' : String(rawVal).trim();
    if (str.includes('..') || str.includes('\\')) {
      throw Object.assign(new Error(`参数 ${key} 包含非法路径字符`), { statusCode: 400 });
    }
    return encodeURIComponent(str);
  };

  const renderedPath = pathTemplate.trim().replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, substituteParam);
  if (/^https?:\/\//i.test(renderedPath)) {
    return renderedPath;
  }

  const trimmedBase = (baseEndpoint || '').trim().replace(/\/+$/, '');
  if (!trimmedBase || !/^https?:\/\//i.test(trimmedBase)) {
    return '';
  }
  const normalizedPath = renderedPath.startsWith('/') ? renderedPath : `/${renderedPath}`;
  return `${trimmedBase}${normalizedPath}`;
}

function renderJsonBodyTemplate(
  bodyTemplate: string,
  params: Record<string, unknown>
): string | undefined {
  const trimmed = bodyTemplate.trim();
  if (!trimmed) return undefined;

  const rendered = trimmed.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, rawKey) => {
    const key = String(rawKey || '').trim();
    const val = params[key];
    const str = val === undefined || val === null ? '' : String(val);
    // Safely escape for JSON string contexts
    return JSON.stringify(str).slice(1, -1);
  });

  // Validate resulting JSON is well-formed
  try {
    JSON.parse(rendered);
  } catch {
    throw Object.assign(new Error('请求体 JSON 模板渲染后格式无效，请检查模板语法'), {
      statusCode: 400,
    });
  }
  return rendered;
}

export interface UpsertConnectorActionInput {
  connectorId: string;
  slug?: string;
  displayName: string;
  description: string;
  actionKind?: ConnectorActionKind;
  httpMethod?: ConnectorActionHttpMethod;
  pathTemplate: string;
  authMode?: ConnectorActionAuthMode;
  authEnvVar?: string;
  authHeaderName?: string;
  queryParams?: CustomSkillInputField[];
  bodyTemplate?: string;
  responseExtractPaths?: string[];
  timeoutMs?: number;
  requiresHumanApproval?: boolean;
  enabled?: boolean;
  actorName: string;
}

export class ConnectorActionService {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly db: HAFlowDatabase,
    options?: { fetchImpl?: typeof fetch }
  ) {
    this.fetchImpl = options?.fetchImpl || globalThis.fetch.bind(globalThis);
  }

  public listActionTemplates(options?: {
    connectorId?: string;
    enabledOnly?: boolean;
    actionKind?: ConnectorActionKind;
  }): ConnectorActionTemplate[] {
    const rows = this.db.db
      .prepare('SELECT * FROM connector_action_templates ORDER BY updated_at DESC, id DESC')
      .all() as Record<string, unknown>[];

    const sourceMap = new Map(this.db.getSources().map((s) => [s.id, s]));

    return rows
      .map((r) => this.mapRow(r, sourceMap))
      .filter((t) => {
        if (options?.connectorId && t.connectorId !== options.connectorId) return false;
        if (options?.enabledOnly && !t.enabled) return false;
        if (options?.actionKind && t.actionKind !== options.actionKind) return false;
        return true;
      });
  }

  public getActionTemplateById(id: string): ConnectorActionTemplate | null {
    const row = this.db.db
      .prepare('SELECT * FROM connector_action_templates WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const sourceMap = new Map(this.db.getSources().map((s) => [s.id, s]));
    return this.mapRow(row, sourceMap);
  }

  public getBoundActionTemplateIdsForSkill(skillId: string): string[] {
    const rows = this.db.db
      .prepare(
        'SELECT action_template_id FROM custom_skill_action_bindings WHERE skill_id = ? ORDER BY action_template_id ASC'
      )
      .all(skillId) as Array<{ action_template_id: string }>;
    return rows.map((r) => String(r.action_template_id));
  }

  public setSkillActionBindings(skillId: string, actionTemplateIds: string[]): string[] {
    const validIds = new Set(this.listActionTemplates().map((t) => t.id));
    const cleaned = Array.from(
      new Set(
        actionTemplateIds
          .map((id) => String(id).trim())
          .filter((id) => validIds.has(id))
      )
    );

    this.db.db.prepare('DELETE FROM custom_skill_action_bindings WHERE skill_id = ?').run(skillId);
    const stmt = this.db.db.prepare(
      'INSERT OR IGNORE INTO custom_skill_action_bindings (skill_id, action_template_id) VALUES (?, ?)'
    );
    for (const actionId of cleaned) {
      stmt.run(skillId, actionId);
    }
    return cleaned;
  }

  private sanitizeParams(raw: unknown): CustomSkillInputField[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: CustomSkillInputField[] = [];
    for (const item of raw.slice(0, 12)) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const key = String(obj.key || '')
        .trim()
        .replace(/[^a-zA-Z0-9_]/g, '')
        .slice(0, 32);
      const label = String(obj.label || '').trim().slice(0, 48);
      if (!key || !label || seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        label,
        required: Boolean(obj.required),
        placeholder: obj.placeholder ? String(obj.placeholder).trim().slice(0, 120) : undefined,
      });
    }
    return out;
  }

  private sanitizeExtractPaths(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    return Array.from(
      new Set(
        raw
          .map((p) => String(p || '').trim())
          .filter((p) => /^[a-zA-Z0-9_.-]{1,80}$/.test(p))
          .filter((p) => !p.split('.').some((seg) => FORBIDDEN_PATH_SEGMENTS.has(seg)))
      )
    ).slice(0, 16);
  }

  private normalizeSlug(raw: string | undefined, fallbackName: string): string {
    const candidate = (raw || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '');
    if (candidate && SLUG_PATTERN.test(candidate)) {
      return candidate;
    }
    const ascii = fallbackName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 20);
    const base = ascii && /^[a-z]/.test(ascii) ? ascii : 'action';
    return `${base}_${crypto.randomBytes(3).toString('hex')}`;
  }

  public createActionTemplate(input: UpsertConnectorActionInput): ConnectorActionTemplate {
    const connectorId = String(input.connectorId || '').trim();
    const connector = this.db.getSources().find((s) => s.id === connectorId);
    if (!connector) {
      throw Object.assign(new Error('所选外部连接器不存在'), { statusCode: 400 });
    }

    const displayName = String(input.displayName || '').trim();
    if (displayName.length < 2 || displayName.length > 60) {
      throw Object.assign(new Error('动作模板名称须为 2~60 个字符'), { statusCode: 400 });
    }
    const description = String(input.description || '').trim();
    if (description.length < 4 || description.length > 400) {
      throw Object.assign(new Error('动作模板业务说明须为 4~400 个字符'), { statusCode: 400 });
    }

    const actionKind: ConnectorActionKind = VALID_ACTION_KINDS.includes(
      input.actionKind || 'read_query'
    )
      ? (input.actionKind || 'read_query')
      : 'read_query';

    const httpMethod: ConnectorActionHttpMethod = VALID_HTTP_METHODS.includes(
      input.httpMethod || 'GET'
    )
      ? (input.httpMethod || 'GET')
      : 'GET';

    const pathTemplate = String(input.pathTemplate || '').trim();
    if (!pathTemplate || pathTemplate.length > 300) {
      throw Object.assign(new Error('接口路径模板不能为空且不超过 300 个字符'), { statusCode: 400 });
    }
    if (!pathTemplate.startsWith('/') && !/^https?:\/\//i.test(pathTemplate)) {
      throw Object.assign(new Error('接口路径必须以 / 开头（相对连接器地址）或以 https:// 开头'), {
        statusCode: 400,
      });
    }

    const authMode: ConnectorActionAuthMode = VALID_AUTH_MODES.includes(
      input.authMode || 'bearer_env'
    )
      ? (input.authMode || 'bearer_env')
      : 'bearer_env';

    const authEnvVar = String(input.authEnvVar || '').trim().toUpperCase();
    if (authMode !== 'none') {
      if (!authEnvVar || !ENV_VAR_NAME_PATTERN.test(authEnvVar)) {
        throw Object.assign(
          new Error(
            '认证模式仅允许绑定服务端环境变量名（如 KINGDEE_API_TOKEN，全大写字母/数字/下划线），严禁直接填入明文密钥'
          ),
          { statusCode: 400 }
        );
      }
    }

    const authHeaderName = String(input.authHeaderName || 'Authorization').trim() || 'Authorization';
    if (!HEADER_NAME_PATTERN.test(authHeaderName)) {
      throw Object.assign(new Error('认证请求头名称格式不合法'), { statusCode: 400 });
    }

    const slug = this.normalizeSlug(input.slug, displayName);
    const dup = this.db.db
      .prepare('SELECT id FROM connector_action_templates WHERE slug = ?')
      .get(slug) as { id: string } | undefined;
    if (dup) {
      throw Object.assign(new Error(`动作模板标识 ${slug} 已存在，请更换标识`), { statusCode: 409 });
    }

    const timeoutMs = Math.min(25000, Math.max(1000, Math.round(Number(input.timeoutMs ?? 8000))));
    // Security invariant: write_action ALWAYS enforces requiresHumanApproval = true
    const requiresHumanApproval =
      actionKind === 'write_action' ? true : Boolean(input.requiresHumanApproval);

    const queryParams = this.sanitizeParams(input.queryParams);
    const responseExtractPaths = this.sanitizeExtractPaths(input.responseExtractPaths);
    const bodyTemplate = String(input.bodyTemplate || '').trim().slice(0, 4000);
    const id = makeId('CAT');
    const ts = nowTimestamp();

    this.db.db
      .prepare(
        `INSERT INTO connector_action_templates (
          id, connector_id, slug, display_name, description, action_kind,
          http_method, path_template, auth_mode, auth_env_var, auth_header_name,
          query_params_json, body_template, response_extract_paths_json,
          timeout_ms, requires_human_approval, enabled,
          call_count, last_called_at, last_status,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, '未测试', ?, ?, ?)`
      )
      .run(
        id,
        connectorId,
        slug,
        displayName,
        description,
        actionKind,
        httpMethod,
        pathTemplate,
        authMode,
        authMode === 'none' ? '' : authEnvVar,
        authHeaderName,
        JSON.stringify(queryParams),
        bodyTemplate,
        JSON.stringify(responseExtractPaths),
        timeoutMs,
        requiresHumanApproval ? 1 : 0,
        input.enabled === false ? 0 : 1,
        input.actorName,
        ts,
        ts
      );

    return this.getActionTemplateById(id)!;
  }

  public updateActionTemplate(
    id: string,
    patch: Partial<UpsertConnectorActionInput>
  ): ConnectorActionTemplate {
    const existing = this.getActionTemplateById(id);
    if (!existing) {
      throw Object.assign(new Error('未找到指定连接器动作模板'), { statusCode: 404 });
    }

    const connectorId =
      patch.connectorId !== undefined ? String(patch.connectorId).trim() : existing.connectorId;
    if (!this.db.getSources().some((s) => s.id === connectorId)) {
      throw Object.assign(new Error('所选外部连接器不存在'), { statusCode: 400 });
    }

    const displayName =
      patch.displayName !== undefined ? String(patch.displayName).trim() : existing.displayName;
    if (displayName.length < 2 || displayName.length > 60) {
      throw Object.assign(new Error('动作模板名称须为 2~60 个字符'), { statusCode: 400 });
    }

    const description =
      patch.description !== undefined ? String(patch.description).trim() : existing.description;
    if (description.length < 4 || description.length > 400) {
      throw Object.assign(new Error('动作模板业务说明须为 4~400 个字符'), { statusCode: 400 });
    }

    const actionKind: ConnectorActionKind =
      patch.actionKind !== undefined && VALID_ACTION_KINDS.includes(patch.actionKind)
        ? patch.actionKind
        : existing.actionKind;

    const httpMethod: ConnectorActionHttpMethod =
      patch.httpMethod !== undefined && VALID_HTTP_METHODS.includes(patch.httpMethod)
        ? patch.httpMethod
        : existing.httpMethod;

    const pathTemplate =
      patch.pathTemplate !== undefined ? String(patch.pathTemplate).trim() : existing.pathTemplate;
    if (
      !pathTemplate ||
      pathTemplate.length > 300 ||
      (!pathTemplate.startsWith('/') && !/^https?:\/\//i.test(pathTemplate))
    ) {
      throw Object.assign(new Error('接口路径必须以 / 或 https:// 开头且不超过 300 字符'), {
        statusCode: 400,
      });
    }

    const authMode: ConnectorActionAuthMode =
      patch.authMode !== undefined && VALID_AUTH_MODES.includes(patch.authMode)
        ? patch.authMode
        : existing.authMode;

    const authEnvVar =
      patch.authEnvVar !== undefined
        ? String(patch.authEnvVar).trim().toUpperCase()
        : existing.authEnvVar;

    if (authMode !== 'none' && (!authEnvVar || !ENV_VAR_NAME_PATTERN.test(authEnvVar))) {
      throw Object.assign(
        new Error('认证模式仅允许绑定服务端环境变量名（如 KINGDEE_API_TOKEN），严禁填入明文密钥'),
        { statusCode: 400 }
      );
    }

    const authHeaderName =
      patch.authHeaderName !== undefined
        ? String(patch.authHeaderName).trim() || 'Authorization'
        : existing.authHeaderName;
    if (!HEADER_NAME_PATTERN.test(authHeaderName)) {
      throw Object.assign(new Error('认证请求头名称格式不合法'), { statusCode: 400 });
    }

    const queryParams =
      patch.queryParams !== undefined
        ? this.sanitizeParams(patch.queryParams)
        : existing.queryParams;
    const bodyTemplate =
      patch.bodyTemplate !== undefined
        ? String(patch.bodyTemplate).trim().slice(0, 4000)
        : existing.bodyTemplate;
    const responseExtractPaths =
      patch.responseExtractPaths !== undefined
        ? this.sanitizeExtractPaths(patch.responseExtractPaths)
        : existing.responseExtractPaths;
    const timeoutMs =
      patch.timeoutMs !== undefined
        ? Math.min(25000, Math.max(1000, Math.round(Number(patch.timeoutMs))))
        : existing.timeoutMs;
    const requiresHumanApproval =
      actionKind === 'write_action'
        ? true
        : patch.requiresHumanApproval !== undefined
          ? Boolean(patch.requiresHumanApproval)
          : existing.requiresHumanApproval;
    const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled;

    const ts = nowTimestamp();
    this.db.db
      .prepare(
        `UPDATE connector_action_templates
         SET connector_id = ?, display_name = ?, description = ?, action_kind = ?,
             http_method = ?, path_template = ?, auth_mode = ?, auth_env_var = ?, auth_header_name = ?,
             query_params_json = ?, body_template = ?, response_extract_paths_json = ?,
             timeout_ms = ?, requires_human_approval = ?, enabled = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        connectorId,
        displayName,
        description,
        actionKind,
        httpMethod,
        pathTemplate,
        authMode,
        authMode === 'none' ? '' : authEnvVar,
        authHeaderName,
        JSON.stringify(queryParams),
        bodyTemplate,
        JSON.stringify(responseExtractPaths),
        timeoutMs,
        requiresHumanApproval ? 1 : 0,
        enabled ? 1 : 0,
        ts,
        id
      );

    return this.getActionTemplateById(id)!;
  }

  public deleteActionTemplate(id: string): ConnectorActionTemplate {
    const existing = this.getActionTemplateById(id);
    if (!existing) {
      throw Object.assign(new Error('未找到指定连接器动作模板'), { statusCode: 404 });
    }
    this.db.db
      .prepare('DELETE FROM custom_skill_action_bindings WHERE action_template_id = ?')
      .run(id);
    this.db.db.prepare('DELETE FROM connector_action_templates WHERE id = ?').run(id);
    return existing;
  }

  private recordCallOutcome(id: string, status: ConnectorActionLastStatus): void {
    const ts = nowTimestamp();
    this.db.db
      .prepare(
        `UPDATE connector_action_templates
         SET call_count = call_count + 1, last_called_at = ?, last_status = ?
         WHERE id = ?`
      )
      .run(ts, status, id);
  }

  /**
   * Executes a Connector Action Template with strict SSRF protection, Fail-Closed credential checks,
   * and mandatory Human-Approval protection on write actions.
   */
  public async executeActionTemplate(
    id: string,
    params: Record<string, unknown>,
    options?: { allowWriteExecution?: boolean; allowlistOverride?: string[] }
  ): Promise<ConnectorActionTestResult> {
    const tpl = this.getActionTemplateById(id);
    if (!tpl) {
      throw Object.assign(new Error('未找到指定连接器动作模板'), { statusCode: 404 });
    }

    const started = Date.now();

    // 1. Write-action guard: never auto-execute write actions during autonomous reads
    if (tpl.actionKind === 'write_action' && !options?.allowWriteExecution) {
      return {
        actionTemplateId: tpl.id,
        slug: tpl.slug,
        displayName: tpl.displayName,
        actionKind: tpl.actionKind,
        delivered: false,
        mode: 'approval_required',
        latencyMs: Math.max(1, Date.now() - started),
        resolvedUrl: '',
        extractedFields: {},
        message: `受控写入动作「${tpl.displayName}」强制需要人工审批确认，自主查询阶段禁止自动写回外部系统。`,
      };
    }

    // 2. Resolve URL safely and validate against Outbound SSRF / Intranet Allowlist Policy
    const resolvedUrl = resolveTemplateUrl(tpl.connectorEndpoint, tpl.pathTemplate, params);
    const urlPolicy = evaluateOutboundUrlPolicy(resolvedUrl, options?.allowlistOverride);
    if (!urlPolicy.allowed) {
      this.recordCallOutcome(tpl.id, '地址受策略拦截');
      return {
        actionTemplateId: tpl.id,
        slug: tpl.slug,
        displayName: tpl.displayName,
        actionKind: tpl.actionKind,
        delivered: false,
        mode: 'url_blocked',
        latencyMs: Math.max(1, Date.now() - started),
        resolvedUrl,
        urlPolicyReason: urlPolicy.reason,
        extractedFields: {},
        message: `出站 URL 安全策略已拦截：${urlPolicy.reason}`,
      };
    }

    // 3. Fail-Closed server-side credential check (never fakes success or data!)
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (tpl.authMode !== 'none') {
      const secret = readValidEnvSecret(tpl.authEnvVar);
      if (!secret) {
        this.recordCallOutcome(tpl.id, '待配置外部凭据');
        return {
          actionTemplateId: tpl.id,
          slug: tpl.slug,
          displayName: tpl.displayName,
          actionKind: tpl.actionKind,
          delivered: false,
          mode: 'external_env_required',
          latencyMs: Math.max(1, Date.now() - started),
          resolvedUrl,
          missingEnvVars: [tpl.authEnvVar || 'AUTH_ENV_VAR'],
          extractedFields: {},
          message: `外部凭据未就绪：请在服务端配置环境变量 ${tpl.authEnvVar} 后再发起真实调用（绝不伪造外部系统返回数据）。`,
        };
      }

      if (tpl.authMode === 'bearer_env') {
        headers[tpl.authHeaderName || 'Authorization'] = `Bearer ${secret}`;
      } else if (tpl.authMode === 'basic_env') {
        headers[tpl.authHeaderName || 'Authorization'] = `Basic ${Buffer.from(secret).toString('base64')}`;
      } else {
        headers[tpl.authHeaderName || 'X-Api-Key'] = secret;
      }
    }

    // 4. Prepare body for non-GET methods
    let bodyStr: string | undefined;
    if (tpl.httpMethod !== 'GET' && tpl.bodyTemplate) {
      bodyStr = renderJsonBodyTemplate(tpl.bodyTemplate, params);
      headers['Content-Type'] = 'application/json';
    }

    // 5. Execute real outbound HTTP request with strict AbortController timeout
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), tpl.timeoutMs);

    try {
      const resp = await this.fetchImpl(resolvedUrl, {
        method: tpl.httpMethod,
        headers,
        body: bodyStr,
        signal: controller.signal,
      });

      const text = await resp.text();
      const latencyMs = Math.max(1, Date.now() - started);

      let parsedJson: unknown = null;
      try {
        parsedJson = text ? JSON.parse(text) : null;
      } catch {
        parsedJson = null;
      }

      if (!resp.ok) {
        this.recordCallOutcome(tpl.id, '调用失败');
        return {
          actionTemplateId: tpl.id,
          slug: tpl.slug,
          displayName: tpl.displayName,
          actionKind: tpl.actionKind,
          delivered: false,
          mode: 'error',
          httpStatus: resp.status,
          latencyMs,
          resolvedUrl,
          extractedFields: {},
          rawPreview: text.slice(0, 600),
          message: `外部接口返回错误状态码 HTTP ${resp.status}`,
        };
      }

      const extractedFields: Record<string, unknown> = {};
      if (parsedJson !== null && tpl.responseExtractPaths.length > 0) {
        for (const p of tpl.responseExtractPaths) {
          const v = extractByDotPath(parsedJson, p);
          if (v !== undefined) {
            extractedFields[p] = v;
          }
        }
      } else if (parsedJson !== null && typeof parsedJson === 'object') {
        // Default compact summary keys if no extract path was configured
        for (const [k, v] of Object.entries(parsedJson as Record<string, unknown>).slice(0, 8)) {
          if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
            extractedFields[k] = v;
          }
        }
      }

      this.recordCallOutcome(tpl.id, '联调成功');
      return {
        actionTemplateId: tpl.id,
        slug: tpl.slug,
        displayName: tpl.displayName,
        actionKind: tpl.actionKind,
        delivered: true,
        mode: 'live_http',
        httpStatus: resp.status,
        latencyMs,
        resolvedUrl,
        extractedFields,
        rawPreview: text.slice(0, 1200),
        message: `已实时调用「${tpl.connectorName}」(${tpl.httpMethod} HTTP ${resp.status}，耗时 ${latencyMs}ms)，提取 ${Object.keys(extractedFields).length} 项业务字段。`,
      };
    } catch (err) {
      const latencyMs = Math.max(1, Date.now() - started);
      this.recordCallOutcome(tpl.id, '调用失败');
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        actionTemplateId: tpl.id,
        slug: tpl.slug,
        displayName: tpl.displayName,
        actionKind: tpl.actionKind,
        delivered: false,
        mode: 'error',
        latencyMs,
        resolvedUrl,
        extractedFields: {},
        message: `外部接口调用失败：${errMsg}`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private mapRow(
    r: Record<string, unknown>,
    sourceMap: Map<string, { id: string; name: string; endpoint: string }>
  ): ConnectorActionTemplate {
    const connectorId = String(r.connector_id || '');
    const source = sourceMap.get(connectorId);
    const authMode = (VALID_AUTH_MODES.includes(String(r.auth_mode) as ConnectorActionAuthMode)
      ? String(r.auth_mode)
      : 'bearer_env') as ConnectorActionAuthMode;
    const authEnvVar = String(r.auth_env_var || '');
    const envVarConfigured = authMode === 'none' ? true : Boolean(readValidEnvSecret(authEnvVar));

    return {
      id: String(r.id),
      connectorId,
      connectorName: source?.name || connectorId,
      connectorEndpoint: source?.endpoint || '',
      slug: String(r.slug || ''),
      displayName: String(r.display_name || ''),
      description: String(r.description || ''),
      actionKind: (String(r.action_kind) === 'write_action'
        ? 'write_action'
        : 'read_query') as ConnectorActionKind,
      httpMethod: (VALID_HTTP_METHODS.includes(String(r.http_method) as ConnectorActionHttpMethod)
        ? String(r.http_method)
        : 'GET') as ConnectorActionHttpMethod,
      pathTemplate: String(r.path_template || ''),
      authMode,
      authEnvVar,
      authHeaderName: String(r.auth_header_name || 'Authorization'),
      envVarConfigured,
      queryParams: safeJsonParse<CustomSkillInputField[]>(r.query_params_json, []),
      bodyTemplate: String(r.body_template || ''),
      responseExtractPaths: safeJsonParse<string[]>(r.response_extract_paths_json, []),
      timeoutMs: Number(r.timeout_ms || 8000),
      requiresHumanApproval: Number(r.requires_human_approval) === 1,
      enabled: Number(r.enabled) === 1,
      callCount: Number(r.call_count || 0),
      lastCalledAt: r.last_called_at ? String(r.last_called_at) : null,
      lastStatus: String(r.last_status || '未测试') as ConnectorActionLastStatus,
      createdBy: String(r.created_by || 'system'),
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }
}
