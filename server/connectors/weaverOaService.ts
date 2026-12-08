import crypto from 'node:crypto';
import {
  Signal,
  WeaverOaConfig,
  WeaverOaConfigResponse,
  WeaverOaEnvStatus,
  WeaverOaTestResult,
  WeaverRsaEncoding,
  WeaverTodoPullResult,
  WeaverWorkflowDetailResult,
  WeaverWorkflowItem,
} from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { SecurityService } from '../security/auditAndRbac';
import { readConfiguredSecret } from '../security/runtimeConfig';
import { FieldCollectionSkill } from '../skills/fieldCollectionSkill';
import { evaluateOutboundUrlPolicy, parseIntranetAllowlist } from './urlPolicy';

export interface WeaverOaEffectiveRuntime {
  config: WeaverOaConfig;
  apiBaseUrl: string;
  appId: string;
  defaultUserId: string;
  preSpk: string;
  preSecret: string;
  customCpk: string;
  webhookSecret: string;
  envStatus: WeaverOaEnvStatus;
}

export interface WeaverAuthHeadersResult {
  ok: boolean;
  mode: 'live_http' | 'external_env_required' | 'url_blocked' | 'disabled' | 'remote_error';
  apiBaseUrl?: string;
  headers?: Record<string, string>;
  registMode?: 'env_preregistered' | 'cached' | 'fresh_regist';
  missingItems?: string[];
  httpStatus?: number;
  message: string;
}

export interface WeaverApiCallResult {
  ok: boolean;
  mode: 'live_http' | 'external_env_required' | 'url_blocked' | 'disabled' | 'remote_error';
  httpStatus?: number;
  url?: string;
  latencyMs: number;
  registMode?: 'env_preregistered' | 'cached' | 'fresh_regist';
  data?: unknown;
  rawText?: string;
  missingItems?: string[];
  errorMessage?: string;
}

let cachedEphemeralCpkBase64: string | null = null;

/**
 * Normalizes a Weaver Ecology 9 `spk` (raw Base64 X.509 SPKI public key or PEM)
 * into a standard PEM string accepted by Node's `crypto.publicEncrypt`.
 */
export function normalizeWeaverSpkPem(rawSpk: string): string {
  const clean = (rawSpk || '').trim();
  if (!clean) throw new Error('泛微系统公钥 spk 为空');
  if (clean.includes('BEGIN PUBLIC KEY') || clean.includes('BEGIN RSA PUBLIC KEY')) {
    return clean;
  }
  const b64 = clean.replace(/\s+/g, '');
  const lines = b64.match(/.{1,64}/g) || [b64];
  return `-----BEGIN PUBLIC KEY-----\n${lines.join('\n')}\n-----END PUBLIC KEY-----`;
}

/**
 * Official Weaver Ecology 9 RSA encryption (RSA/ECB/PKCS1Padding).
 * Matches Java Hutool `new RSA(null, spk).encryptHex(...)` (default) and `.encryptBase64(...)`.
 */
export function encryptWeaverRsa(
  plainText: string,
  spk: string,
  encoding: WeaverRsaEncoding = 'hex'
): string {
  const pem = normalizeWeaverSpkPem(spk);
  const encrypted = crypto.publicEncrypt(
    {
      key: pem,
      padding: crypto.constants.RSA_PKCS1_PADDING,
    },
    Buffer.from(plainText, 'utf8')
  );
  return encoding === 'base64' ? encrypted.toString('base64') : encrypted.toString('hex');
}

/**
 * Generates a valid 2048-bit RSA public key in raw Base64 SPKI format for E9 `cpk` header
 * when `WEAVER_OA_CPK` is not explicitly provided.
 */
export function getOrGenerateWeaverClientCpk(): string {
  if (cachedEphemeralCpkBase64) return cachedEphemeralCpkBase64;
  const { publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  });
  cachedEphemeralCpkBase64 = (publicKey as Buffer).toString('base64');
  return cachedEphemeralCpkBase64;
}

function tryParseJson(raw: string): unknown {
  if (!raw || !raw.trim()) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isWeaverFalseStatus(status: unknown): boolean {
  return status === false || String(status ?? '').trim().toLowerCase() === 'false';
}

function isWeaverAuthExpiredResponse(httpStatus: number, parsed: unknown, rawText: string): boolean {
  if (httpStatus === 401) return true;
  const obj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  const code = String(obj?.code ?? obj?.errcode ?? '').toUpperCase();
  const msg = String(obj?.errMsg ?? obj?.msg ?? obj?.message ?? rawText ?? '').toLowerCase();
  if (code.includes('TOKEN') || code === 'NO_AUTH' || code === '401' || code === 'UNAUTHORIZED') {
    return true;
  }
  return (
    isWeaverFalseStatus(obj?.status) &&
    (msg.includes('token') || msg.includes('认证') || msg.includes('鉴权') || msg.includes('过期') || msg.includes('失效'))
  );
}

function isWeaverBusinessError(parsed: unknown): string | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  if (isWeaverFalseStatus(obj.status)) {
    return String(obj.msg || obj.message || obj.errMsg || '泛微接口返回 status=false');
  }
  if (obj.code !== undefined && obj.code !== null && String(obj.code).trim() !== '') {
    const codeStr = String(obj.code).trim().toUpperCase();
    if (codeStr !== 'SUCCESS' && codeStr !== '0' && codeStr !== '200' && codeStr !== 'OK') {
      const msg = String(obj.errMsg || obj.msg || obj.message || '').trim();
      return msg ? `泛微业务错误 (${codeStr})：${msg}` : `泛微业务错误 (${codeStr})`;
    }
  }
  return null;
}

function parseWorkflowItem(raw: Record<string, unknown>): WeaverWorkflowItem {
  const wfBase = (raw.workflowBaseInfo || raw.workflowBase || {}) as Record<string, unknown>;
  const mainTable = (raw.workflowMainTableInfo || {}) as Record<string, unknown>;
  const records = Array.isArray(mainTable.requestRecords)
    ? (mainTable.requestRecords as Array<Record<string, unknown>>)
    : [];
  const mainTableFields: Array<{ fieldName: string; fieldLabel?: string; fieldValue: string }> = [];
  for (const rec of records.slice(0, 1)) {
    const fields = Array.isArray(rec.workflowRequestTableFields)
      ? (rec.workflowRequestTableFields as Array<Record<string, unknown>>)
      : [];
    for (const f of fields.slice(0, 30)) {
      const fieldName = String(f.fieldName || f.name || '').trim();
      const fieldValue = String(f.fieldShowValue ?? f.fieldValue ?? f.value ?? '').trim();
      const fieldLabel = String(f.fieldShowName || f.fieldLabel || '').trim() || undefined;
      if (fieldName && fieldValue !== '') {
        mainTableFields.push({ fieldName, fieldLabel, fieldValue });
      }
    }
  }

  return {
    requestId: String(raw.requestId ?? raw.requestid ?? '').trim(),
    requestName: String(raw.requestName ?? raw.requestname ?? raw.title ?? '').trim() || `泛微流程 ${String(raw.requestId ?? '')}`,
    workflowId: String(wfBase.workflowId ?? raw.workflowId ?? '').trim() || undefined,
    workflowName: String(wfBase.workflowName ?? raw.workflowName ?? '').trim() || undefined,
    status: String(raw.status ?? raw.currentStatus ?? '').trim() || undefined,
    currentNodeName: String(raw.currentNodeName ?? raw.nodeName ?? '').trim() || undefined,
    creatorId: String(raw.creatorId ?? raw.creater ?? '').trim() || undefined,
    creatorName: String(raw.creatorName ?? raw.createrName ?? '').trim() || undefined,
    createTime: String(raw.createTime ?? raw.createdate ?? '').trim() || undefined,
    lastOperateTime: String(raw.lastOperateTime ?? raw.lastoperatedate ?? '').trim() || undefined,
    requestLevel: raw.requestLevel !== undefined ? String(raw.requestLevel) : undefined,
    mainTableFields: mainTableFields.length > 0 ? mainTableFields : undefined,
  };
}

function redactSecrets(text: string, secrets: Array<string | undefined>): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 4) out = out.split(s).join('***');
  }
  return out;
}

export class WeaverOaService {
  private readonly fetchImpl: typeof fetch;
  private cachedRegist: {
    cacheKey: string;
    spk: string;
    secrit: string;
    source: 'env_preregistered' | 'fresh_regist';
  } | null = null;
  private cachedToken: {
    cacheKey: string;
    token: string;
    expiresAtMs: number;
  } | null = null;

  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService,
    private readonly fieldCollection: FieldCollectionSkill,
    options?: { fetchImpl?: typeof fetch }
  ) {
    this.fetchImpl = options?.fetchImpl || globalThis.fetch.bind(globalThis);
  }

  public clearAuthCache(): void {
    this.cachedRegist = null;
    this.cachedToken = null;
  }

  public resolveRuntime(): WeaverOaEffectiveRuntime {
    const config = this.db.getWeaverOaConfig();
    const envUrl = (process.env.WEAVER_OA_URL || '').trim().replace(/\/+$/, '');
    const envAppId = (process.env.WEAVER_APP_ID || '').trim();
    const envUserId = (process.env.WEAVER_OA_DEFAULT_USER_ID || '').trim();
    const preSpk = readConfiguredSecret('WEAVER_OA_SPK');
    const preSecret = readConfiguredSecret('WEAVER_OA_SECRET');
    const customCpk = readConfiguredSecret('WEAVER_OA_CPK');
    const webhookSecret = readConfiguredSecret('WEAVER_TOKEN');

    const apiBaseUrl = (config.apiBaseUrl || envUrl).trim().replace(/\/+$/, '');
    const appId = (config.appId || envAppId).trim();
    const defaultUserId = (config.defaultUserId || envUserId || '1').trim() || '1';
    const cacheKey = `${apiBaseUrl}|${appId}|${config.rsaEncoding}`;
    const hasValidCachedToken = Boolean(
      this.cachedToken &&
      this.cachedToken.cacheKey === cacheKey &&
      Date.now() < this.cachedToken.expiresAtMs - 10_000
    );

    const missingForRestApi = [
      !apiBaseUrl && '泛微 OA 服务地址（界面配置或环境变量 WEAVER_OA_URL）',
      !appId && '泛微许可证 AppID（界面配置或环境变量 WEAVER_APP_ID，需已在 ECOLOGY_BIZ_EC 注册）',
    ].filter(Boolean) as string[];

    return {
      config,
      apiBaseUrl,
      appId,
      defaultUserId,
      preSpk,
      preSecret,
      customCpk,
      webhookSecret,
      envStatus: {
        apiBaseUrlConfigured: Boolean(apiBaseUrl),
        appIdConfigured: Boolean(appId),
        defaultUserIdConfigured: Boolean(defaultUserId),
        preRegisteredKeyPairConfigured: Boolean(preSpk && preSecret),
        customCpkConfigured: Boolean(customCpk),
        webhookSecretConfigured: Boolean(webhookSecret),
        tokenCached: hasValidCachedToken,
        tokenExpiresAt: hasValidCachedToken && this.cachedToken
          ? new Date(this.cachedToken.expiresAtMs).toISOString()
          : null,
        restApiReady: Boolean(apiBaseUrl && appId),
        missingForRestApi,
      },
    };
  }

  public getPublicConfigResponse(): WeaverOaConfigResponse {
    const rt = this.resolveRuntime();
    return {
      config: rt.config,
      effective: {
        apiBaseUrl: rt.apiBaseUrl,
        appId: rt.appId,
        defaultUserId: rt.defaultUserId,
      },
      envStatus: rt.envStatus,
      webhookCallbackPath: '/api/webhooks/weaver-oa',
    };
  }

  public saveConfig(
    input: Partial<Omit<WeaverOaConfig, 'updatedBy' | 'updatedAt'>>,
    actorId: string,
    actorName: string
  ): WeaverOaConfigResponse {
    const cur = this.db.getWeaverOaConfig();
    const apiBaseUrl =
      input.apiBaseUrl !== undefined
        ? String(input.apiBaseUrl).trim().replace(/\/+$/, '')
        : cur.apiBaseUrl;
    if (apiBaseUrl) {
      if (!apiBaseUrl.startsWith('https://') && !apiBaseUrl.startsWith('http://')) {
        throw new Error('泛微 OA 服务地址必须以 http:// 或 https:// 开头');
      }
      const urlCheck = evaluateOutboundUrlPolicy(apiBaseUrl, parseIntranetAllowlist());
      if (!urlCheck.allowed) {
        throw new Error(`泛微 OA 服务地址未通过安全策略校验：${urlCheck.reason}`);
      }
    }

    const next = this.db.upsertWeaverOaConfig(
      {
        enabled: input.enabled !== undefined ? Boolean(input.enabled) : cur.enabled,
        apiBaseUrl,
        appId: input.appId !== undefined ? String(input.appId).trim() : cur.appId,
        defaultUserId:
          input.defaultUserId !== undefined
            ? String(input.defaultUserId).trim() || '1'
            : cur.defaultUserId,
        rsaEncoding:
          input.rsaEncoding === 'base64' || input.rsaEncoding === 'hex'
            ? input.rsaEncoding
            : cur.rsaEncoding,
        tokenTtlSeconds:
          input.tokenTtlSeconds !== undefined
            ? Math.min(86400, Math.max(300, Math.round(Number(input.tokenTtlSeconds) || 1800)))
            : cur.tokenTtlSeconds,
        skipSession: input.skipSession !== undefined ? Boolean(input.skipSession) : cur.skipSession,
        autoIngestTodos:
          input.autoIngestTodos !== undefined ? Boolean(input.autoIngestTodos) : cur.autoIngestTodos,
        autoAnalyzeOnSync:
          input.autoAnalyzeOnSync !== undefined
            ? Boolean(input.autoAnalyzeOnSync)
            : cur.autoAnalyzeOnSync,
      },
      actorId
    );

    if (
      next.apiBaseUrl !== cur.apiBaseUrl ||
      next.appId !== cur.appId ||
      next.rsaEncoding !== cur.rsaEncoding
    ) {
      this.clearAuthCache();
    }

    const rt = this.resolveRuntime();
    const src = this.db.getSources().find((s) => s.id === 'src-weaver-oa' || s.code === 'weaver-oa');
    if (src) {
      this.db.upsertSource({
        ...src,
        endpoint: rt.apiBaseUrl || src.endpoint,
        protocol: 'REST API',
        connectionStatus: rt.envStatus.restApiReady ? '已连接' : '待配置外部凭据',
      });
    }

    this.security.recordAudit({
      actorType: 'human',
      actorId,
      actorName,
      category: '系统集成',
      entityType: 'Source',
      entityId: 'src-weaver-oa',
      action: '保存泛微 E9 原生 REST 对接配置',
      result: '成功',
      detail: `地址=${next.apiBaseUrl || '沿用环境变量'}，AppID=${next.appId ? '已配置' : '空'}，默认用户ID=${next.defaultUserId}，RSA编码=${next.rsaEncoding}，skipsession=${next.skipSession ? 1 : 0}。`,
    });

    return this.getPublicConfigResponse();
  }

  private async ensureRegistered(
    rt: WeaverOaEffectiveRuntime,
    options?: { forceReRegister?: boolean }
  ): Promise<{
    ok: boolean;
    mode: 'live_http' | 'url_blocked' | 'remote_error';
    spk?: string;
    secrit?: string;
    registMode?: 'env_preregistered' | 'cached' | 'fresh_regist';
    httpStatus?: number;
    errorMessage?: string;
  }> {
    const cacheKey = `${rt.apiBaseUrl}|${rt.appId}|${rt.config.rsaEncoding}`;
    if (!options?.forceReRegister && rt.preSpk && rt.preSecret) {
      return { ok: true, mode: 'live_http', spk: rt.preSpk, secrit: rt.preSecret, registMode: 'env_preregistered' };
    }
    if (!options?.forceReRegister && this.cachedRegist && this.cachedRegist.cacheKey === cacheKey) {
      return { ok: true, mode: 'live_http', spk: this.cachedRegist.spk, secrit: this.cachedRegist.secrit, registMode: 'cached' };
    }

    const registUrl = `${rt.apiBaseUrl}/api/ec/dev/auth/regist`;
    const urlCheck = evaluateOutboundUrlPolicy(registUrl, parseIntranetAllowlist());
    if (!urlCheck.allowed) {
      return { ok: false, mode: 'url_blocked', errorMessage: `出站 URL 安全策略已拦截：${urlCheck.reason}` };
    }

    const cpk = rt.customCpk || getOrGenerateWeaverClientCpk();
    try {
      const resp = await this.fetchImpl(registUrl, {
        method: 'POST',
        headers: {
          appid: rt.appId,
          cpk,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(12000),
      });
      const rawText = await resp.text();
      const parsed = tryParseJson(rawText) as Record<string, unknown> | null;
      if (!resp.ok) {
        return {
          ok: false,
          mode: 'remote_error',
          httpStatus: resp.status,
          errorMessage: `泛微 regist 注册接口返回 HTTP ${resp.status}：${rawText.slice(0, 180)}`,
        };
      }
      if (!parsed || isWeaverFalseStatus(parsed.status)) {
        return {
          ok: false,
          mode: 'remote_error',
          httpStatus: resp.status,
          errorMessage: `泛微 regist 注册被拒绝：${String(parsed?.msg || parsed?.message || parsed?.errMsg || rawText.slice(0, 180))}`,
        };
      }
      const spk = String(parsed.spk || '').trim();
      // Note: Official Weaver E9 intentionally spells the returned field "secrit"
      const secrit = String(parsed.secrit ?? parsed.secret ?? '').trim();
      if (!spk || !secrit) {
        return {
          ok: false,
          mode: 'remote_error',
          httpStatus: resp.status,
          errorMessage: '泛微 regist 注册响应缺少 spk 或 secrit 字段（请确认 ECOLOGY_BIZ_EC 已登记 AppID 且白名单已放行 /api/ec/dev/auth/regist）',
        };
      }
      this.cachedRegist = { cacheKey, spk, secrit, source: 'fresh_regist' };
      return { ok: true, mode: 'live_http', spk, secrit, registMode: 'fresh_regist', httpStatus: resp.status };
    } catch (err) {
      return {
        ok: false,
        mode: 'remote_error',
        errorMessage: `调用泛微 regist 注册接口失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  private async ensureToken(
    rt: WeaverOaEffectiveRuntime,
    options?: { forceRefresh?: boolean; forceReRegister?: boolean }
  ): Promise<{
    ok: boolean;
    mode: 'live_http' | 'url_blocked' | 'remote_error';
    token?: string;
    spk?: string;
    secrit?: string;
    registMode?: 'env_preregistered' | 'cached' | 'fresh_regist';
    httpStatus?: number;
    errorMessage?: string;
  }> {
    const reg = await this.ensureRegistered(rt, { forceReRegister: options?.forceReRegister });
    if (!reg.ok || !reg.spk || !reg.secrit) {
      return reg;
    }

    const cacheKey = `${rt.apiBaseUrl}|${rt.appId}|${rt.config.rsaEncoding}`;
    if (
      !options?.forceRefresh &&
      !options?.forceReRegister &&
      this.cachedToken &&
      this.cachedToken.cacheKey === cacheKey &&
      Date.now() < this.cachedToken.expiresAtMs - 60_000
    ) {
      return {
        ok: true,
        mode: 'live_http',
        token: this.cachedToken.token,
        spk: reg.spk,
        secrit: reg.secrit,
        registMode: reg.registMode,
      };
    }

    let encryptedSecret: string;
    try {
      encryptedSecret = encryptWeaverRsa(reg.secrit, reg.spk, rt.config.rsaEncoding);
    } catch (err) {
      return {
        ok: false,
        mode: 'remote_error',
        errorMessage: `使用泛微公钥 spk 执行 RSA/PKCS1 加密失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const tokenUrl = `${rt.apiBaseUrl}/api/ec/dev/auth/applytoken`;
    const urlCheck = evaluateOutboundUrlPolicy(tokenUrl, parseIntranetAllowlist());
    if (!urlCheck.allowed) {
      return { ok: false, mode: 'url_blocked', errorMessage: `出站 URL 安全策略已拦截：${urlCheck.reason}` };
    }

    try {
      const resp = await this.fetchImpl(tokenUrl, {
        method: 'POST',
        headers: {
          appid: rt.appId,
          secret: encryptedSecret,
          time: String(rt.config.tokenTtlSeconds),
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(12000),
      });
      const rawText = await resp.text();
      const parsed = tryParseJson(rawText) as Record<string, unknown> | null;
      if (!resp.ok) {
        return {
          ok: false,
          mode: 'remote_error',
          httpStatus: resp.status,
          errorMessage: redactSecrets(
            `泛微 applytoken 获取令牌失败 HTTP ${resp.status}：${rawText.slice(0, 180)}`,
            [reg.secrit, encryptedSecret]
          ),
        };
      }
      if (!parsed || isWeaverFalseStatus(parsed.status)) {
        return {
          ok: false,
          mode: 'remote_error',
          httpStatus: resp.status,
          errorMessage: redactSecrets(
            `泛微 applytoken 鉴权被拒绝：${String(parsed?.msg || parsed?.message || parsed?.errMsg || rawText.slice(0, 180))}（可尝试切换 RSA 编码格式 hex/base64）`,
            [reg.secrit, encryptedSecret]
          ),
        };
      }
      const dataObj = (parsed.data && typeof parsed.data === 'object' ? parsed.data : null) as Record<string, unknown> | null;
      const token = String(parsed.token ?? parsed.access_token ?? dataObj?.token ?? '').trim();
      if (!token) {
        return {
          ok: false,
          mode: 'remote_error',
          httpStatus: resp.status,
          errorMessage: '泛微 applytoken 响应未包含 token 字段',
        };
      }
      this.cachedToken = {
        cacheKey,
        token,
        expiresAtMs: Date.now() + rt.config.tokenTtlSeconds * 1000,
      };
      return {
        ok: true,
        mode: 'live_http',
        token,
        spk: reg.spk,
        secrit: reg.secrit,
        registMode: reg.registMode,
        httpStatus: resp.status,
      };
    } catch (err) {
      return {
        ok: false,
        mode: 'remote_error',
        errorMessage: redactSecrets(
          `调用泛微 applytoken 接口失败：${err instanceof Error ? err.message : String(err)}`,
          [reg.secrit, encryptedSecret]
        ),
      };
    }
  }

  /**
   * Builds live Weaver E9 REST headers (`appid`, `token`, RSA-encrypted `userid`, optional `skipsession=1`).
   * Used both by native Weaver workflow methods and by ConnectorActionService (`weaver_e9_rsa_env`).
   */
  public async buildAuthenticatedHeaders(options?: {
    userId?: string;
    forceRefresh?: boolean;
    forceReRegister?: boolean;
  }): Promise<WeaverAuthHeadersResult> {
    const rt = this.resolveRuntime();
    if (!rt.config.enabled) {
      return {
        ok: false,
        mode: 'disabled',
        message: '泛微 E9 原生对接当前处于停用状态，请先在「系统管理 → 泛微 OA 配置」开启后再调用。',
      };
    }
    const targetUserId = (options?.userId || rt.defaultUserId || '').trim();
    const missing = [...rt.envStatus.missingForRestApi];
    if (!targetUserId) missing.push('OA 操作人 UserID（默认用户 ID）');
    if (missing.length > 0) {
      return {
        ok: false,
        mode: 'external_env_required',
        missingItems: missing,
        message: `泛微 E9 尚未配置完整：缺少 ${missing.join('、')}（严禁伪造外部 OA 数据）。`,
      };
    }

    const tokenRes = await this.ensureToken(rt, {
      forceRefresh: options?.forceRefresh,
      forceReRegister: options?.forceReRegister,
    });
    if (!tokenRes.ok || !tokenRes.token || !tokenRes.spk) {
      return {
        ok: false,
        mode: tokenRes.mode,
        httpStatus: tokenRes.httpStatus,
        message: tokenRes.errorMessage || '泛微 E9 动态鉴权失败',
      };
    }

    let encryptedUserId: string;
    try {
      encryptedUserId = encryptWeaverRsa(targetUserId, tokenRes.spk, rt.config.rsaEncoding);
    } catch (err) {
      return {
        ok: false,
        mode: 'remote_error',
        message: `加密泛微操作人 userid 失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const headers: Record<string, string> = {
      appid: rt.appId,
      token: tokenRes.token,
      userid: encryptedUserId,
      Accept: 'application/json',
    };
    if (rt.config.skipSession) headers.skipsession = '1';

    return {
      ok: true,
      mode: 'live_http',
      apiBaseUrl: rt.apiBaseUrl,
      headers,
      registMode: tokenRes.registMode,
      message: '泛微 E9 动态鉴权头生成成功',
    };
  }

  public async callWeaverApi(params: {
    method: 'GET' | 'POST';
    pathWithQuery: string;
    formBody?: Record<string, string>;
    jsonBody?: Record<string, unknown>;
    userId?: string;
    retryOnAuthError?: boolean;
  }): Promise<WeaverApiCallResult> {
    const started = Date.now();
    const attempt = async (forceRefresh: boolean): Promise<WeaverApiCallResult & { authExpired?: boolean }> => {
      const authRes = await this.buildAuthenticatedHeaders({
        userId: params.userId,
        forceRefresh,
      });
      if (!authRes.ok || !authRes.headers || !authRes.apiBaseUrl) {
        return {
          ok: false,
          mode: authRes.mode,
          httpStatus: authRes.httpStatus,
          latencyMs: Math.max(1, Date.now() - started),
          missingItems: authRes.missingItems,
          errorMessage: authRes.message,
        };
      }

      const fullUrl = /^https?:\/\//i.test(params.pathWithQuery)
        ? params.pathWithQuery
        : `${authRes.apiBaseUrl}${params.pathWithQuery.startsWith('/') ? '' : '/'}${params.pathWithQuery}`;
      const urlCheck = evaluateOutboundUrlPolicy(fullUrl, parseIntranetAllowlist());
      if (!urlCheck.allowed) {
        return {
          ok: false,
          mode: 'url_blocked',
          url: fullUrl,
          latencyMs: Math.max(1, Date.now() - started),
          errorMessage: `出站 URL 安全策略已拦截：${urlCheck.reason}`,
        };
      }

      const headers: Record<string, string> = { ...authRes.headers };
      let body: string | undefined;
      if (params.method === 'POST') {
        if (params.formBody) {
          headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
          body = new URLSearchParams(params.formBody).toString();
        } else if (params.jsonBody) {
          headers['Content-Type'] = 'application/json; charset=UTF-8';
          body = JSON.stringify(params.jsonBody);
        }
      }

      try {
        const resp = await this.fetchImpl(fullUrl, {
          method: params.method,
          headers,
          body,
          signal: AbortSignal.timeout(12000),
        });
        const rawText = await resp.text();
        const parsed = tryParseJson(rawText);
        if (isWeaverAuthExpiredResponse(resp.status, parsed, rawText)) {
          return {
            ok: false,
            mode: 'remote_error',
            httpStatus: resp.status,
            url: fullUrl,
            latencyMs: Math.max(1, Date.now() - started),
            registMode: authRes.registMode,
            data: parsed,
            rawText,
            authExpired: true,
            errorMessage: `泛微令牌已失效或未授权 (HTTP ${resp.status})`,
          };
        }
        if (!resp.ok) {
          return {
            ok: false,
            mode: 'remote_error',
            httpStatus: resp.status,
            url: fullUrl,
            latencyMs: Math.max(1, Date.now() - started),
            registMode: authRes.registMode,
            data: parsed,
            rawText,
            errorMessage: redactSecrets(
              `泛微接口返回 HTTP ${resp.status}：${rawText.slice(0, 200)}`,
              [headers.token, headers.userid]
            ),
          };
        }
        const bizErr = isWeaverBusinessError(parsed);
        if (bizErr) {
          return {
            ok: false,
            mode: 'remote_error',
            httpStatus: resp.status,
            url: fullUrl,
            latencyMs: Math.max(1, Date.now() - started),
            registMode: authRes.registMode,
            data: parsed,
            rawText,
            errorMessage: redactSecrets(bizErr, [headers.token, headers.userid]),
          };
        }
        return {
          ok: true,
          mode: 'live_http',
          httpStatus: resp.status,
          url: fullUrl,
          latencyMs: Math.max(1, Date.now() - started),
          registMode: authRes.registMode,
          data: parsed ?? rawText,
          rawText,
        };
      } catch (err) {
        return {
          ok: false,
          mode: 'remote_error',
          url: fullUrl,
          latencyMs: Math.max(1, Date.now() - started),
          registMode: authRes.registMode,
          errorMessage: redactSecrets(
            `连接泛微 E9 接口失败：${err instanceof Error ? err.message : String(err)}`,
            [headers.token, headers.userid]
          ),
        };
      }
    };

    const first = await attempt(false);
    if (!first.ok && first.authExpired && params.retryOnAuthError !== false) {
      this.cachedToken = null;
      return await attempt(true);
    }
    return first;
  }

  public async testConnection(
    actorId: string,
    actorName: string,
    options?: { userId?: string; forceRefresh?: boolean; forceReRegister?: boolean }
  ): Promise<WeaverOaTestResult> {
    const started = Date.now();
    const authRes = await this.buildAuthenticatedHeaders({
      userId: options?.userId,
      forceRefresh: options?.forceRefresh ?? true,
      forceReRegister: options?.forceReRegister,
    });
    if (!authRes.ok) {
      this.security.recordAudit({
        actorType: 'human',
        actorId,
        actorName,
        category: '系统集成',
        entityType: 'Source',
        entityId: 'src-weaver-oa',
        action: '泛微 E9 原生 RSA 握手测试未通过',
        result: '失败',
        detail: authRes.message,
      });
      return {
        ok: false,
        mode: authRes.mode,
        httpStatus: authRes.httpStatus,
        latencyMs: Math.max(1, Date.now() - started),
        missingItems: authRes.missingItems,
        tokenObtained: false,
        message: authRes.message,
      };
    }

    // Probe standard E9 paService to verify userid RSA decryption + paService permission end-to-end
    const probeRes = await this.callWeaverApi({
      method: 'POST',
      pathWithQuery: '/api/workflow/paService/getToDoWorkflowRequestList',
      formBody: { pageNo: '1', pageSize: '1' },
      userId: options?.userId,
      retryOnAuthError: false,
    });

    const latencyMs = Math.max(1, Date.now() - started);
    if (!probeRes.ok) {
      this.security.recordAudit({
        actorType: 'human',
        actorId,
        actorName,
        category: '系统集成',
        entityType: 'Source',
        entityId: 'src-weaver-oa',
        action: '泛微 E9 鉴权通过但待办接口探测失败',
        result: '失败',
        detail: probeRes.errorMessage || 'paService 探测失败',
      });
      return {
        ok: false,
        mode: probeRes.mode,
        httpStatus: probeRes.httpStatus,
        latencyMs,
        registMode: authRes.registMode,
        tokenObtained: true,
        todoProbeOk: false,
        message: `RSA 握手与 Token 换取已成功，但探测 paService 待办接口失败：${probeRes.errorMessage || '未知错误'}`,
      };
    }

    const parsedObj = (probeRes.data && typeof probeRes.data === 'object' ? probeRes.data : {}) as Record<string, unknown>;
    const listRaw = Array.isArray(parsedObj.data)
      ? parsedObj.data
      : Array.isArray(probeRes.data)
        ? probeRes.data
        : [];
    const totalSize = Number(parsedObj.totalSize ?? listRaw.length ?? 0);

    const src = this.db.getSources().find((s) => s.id === 'src-weaver-oa' || s.code === 'weaver-oa');
    if (src) {
      this.db.upsertSource({
        ...src,
        connectionStatus: '已连接',
        recentSyncLogs: [
          {
            id: `SYNC-${Date.now()}`,
            timestamp: nowTimestamp(),
            status: '成功' as const,
            eventsFetched: totalSize,
            latencyMs,
            message: `实时泛微 E9 RSA 握手与 paService 探测通过（耗时 ${latencyMs}ms，待办数=${totalSize}）`,
          },
          ...src.recentSyncLogs,
        ].slice(0, 10),
      });
    }

    this.security.recordAudit({
      actorType: 'human',
      actorId,
      actorName,
      category: '系统集成',
      entityType: 'Source',
      entityId: 'src-weaver-oa',
      action: '泛微 E9 原生 RSA 握手与业务接口连通性验证通过',
      result: '成功',
      detail: `registMode=${authRes.registMode}，HTTP ${probeRes.httpStatus}，耗时 ${latencyMs}ms，可查询待办数=${totalSize}。`,
    });

    return {
      ok: true,
      mode: 'live_http',
      httpStatus: probeRes.httpStatus,
      latencyMs,
      registMode: authRes.registMode,
      tokenObtained: true,
      todoProbeOk: true,
      todoSampleCount: totalSize,
      message: `泛微 E9 原生 RSA 鉴权握手与 paService 业务接口验证通过（HTTP ${probeRes.httpStatus}，耗时 ${latencyMs}ms，当前操作人待办流程 ${totalSize} 条）。`,
    };
  }

  public async getWorkflowRequest(params: {
    requestId: string;
    userId?: string;
    actorId: string;
    actorName: string;
  }): Promise<WeaverWorkflowDetailResult> {
    const started = Date.now();
    const reqId = (params.requestId || '').trim();
    if (!reqId || !/^[A-Za-z0-9_-]{1,64}$/.test(reqId)) {
      throw new Error('请输入合法的泛微流程请求 ID（requestId，仅支持字母、数字、下划线或短横线）');
    }

    const res = await this.callWeaverApi({
      method: 'GET',
      pathWithQuery: `/api/workflow/paService/getWorkflowRequest?requestId=${encodeURIComponent(reqId)}`,
      userId: params.userId,
    });
    const latencyMs = Math.max(1, Date.now() - started);
    if (!res.ok) {
      return {
        ok: false,
        mode: res.mode,
        httpStatus: res.httpStatus,
        latencyMs,
        missingItems: res.missingItems,
        rawPreview: res.rawText?.slice(0, 600),
        message: res.errorMessage || '查询泛微流程详情失败',
      };
    }

    const root = (res.data && typeof res.data === 'object' ? res.data : {}) as Record<string, unknown>;
    const payloadObj = (root.data && typeof root.data === 'object' && !Array.isArray(root.data)
      ? root.data
      : root) as Record<string, unknown>;
    const workflow = parseWorkflowItem({ requestId: reqId, ...payloadObj });

    this.security.recordAudit({
      actorType: 'human',
      actorId: params.actorId,
      actorName: params.actorName,
      category: '系统集成',
      entityType: 'Source',
      entityId: 'src-weaver-oa',
      action: '实时查询泛微 E9 流程详情',
      result: '成功',
      detail: `requestId=${reqId}，标题=${workflow.requestName}，状态=${workflow.status || '未知'}，节点=${workflow.currentNodeName || '未知'}。`,
    });

    return {
      ok: true,
      mode: 'live_http',
      httpStatus: res.httpStatus,
      latencyMs,
      workflow,
      rawPreview: res.rawText?.slice(0, 1200),
      message: `已实时获取泛微流程「${workflow.requestName}」（ID: ${workflow.requestId}，当前节点：${workflow.currentNodeName || '未返回'}，状态：${workflow.status || '未返回'}）。`,
    };
  }

  public async pullToDoWorkflows(params: {
    userId?: string;
    pageNo?: number;
    pageSize?: number;
    workflowId?: string;
    ingestToInbox?: boolean;
    autoAnalyze?: boolean;
    actorId: string;
    actorName: string;
  }): Promise<WeaverTodoPullResult> {
    const started = Date.now();
    const rt = this.resolveRuntime();
    const pageNo = Math.min(100, Math.max(1, Math.round(Number(params.pageNo) || 1)));
    const pageSize = Math.min(50, Math.max(1, Math.round(Number(params.pageSize) || 10)));
    const formBody: Record<string, string> = {
      pageNo: String(pageNo),
      pageSize: String(pageSize),
    };
    const wfId = (params.workflowId || '').trim();
    if (wfId) {
      formBody.conditions = JSON.stringify({ workflowId: wfId });
    }

    const res = await this.callWeaverApi({
      method: 'POST',
      pathWithQuery: '/api/workflow/paService/getToDoWorkflowRequestList',
      formBody,
      userId: params.userId,
    });
    const latencyMs = Math.max(1, Date.now() - started);
    if (!res.ok) {
      return {
        ok: false,
        mode: res.mode,
        httpStatus: res.httpStatus,
        latencyMs,
        missingItems: res.missingItems,
        items: [],
        message: res.errorMessage || '拉取泛微 E9 待办流程列表失败',
      };
    }

    const root = (res.data && typeof res.data === 'object' ? res.data : {}) as Record<string, unknown>;
    const rawList: Array<Record<string, unknown>> = Array.isArray(root.data)
      ? (root.data as Array<Record<string, unknown>>)
      : Array.isArray(res.data)
        ? (res.data as Array<Record<string, unknown>>)
        : Array.isArray((root.data as Record<string, unknown> | undefined)?.list)
          ? ((root.data as Record<string, unknown>).list as Array<Record<string, unknown>>)
          : [];
    const items = rawList
      .map((entry) => parseWorkflowItem(entry))
      .filter((item) => Boolean(item.requestId));
    const totalSize = Number(root.totalSize ?? root.total ?? items.length);

    const shouldIngest = params.ingestToInbox ?? rt.config.autoIngestTodos;
    const shouldAnalyze = params.autoAnalyze ?? rt.config.autoAnalyzeOnSync;
    let ingestedCount = 0;
    let deduplicatedCount = 0;
    const signals: Signal[] = [];

    if (shouldIngest && items.length > 0) {
      const existingByExternalId = new Map(this.db.getSignals().map((s) => [s.sourceExternalId, s]));
      const newlyIngestedSlots: Array<{ index: number; signalId: string }> = [];

      for (const item of items) {
        const externalKey = `WEAVER-E9-REQ-${item.requestId}`;
        const existing = existingByExternalId.get(externalKey);
        if (existing) {
          deduplicatedCount += 1;
          signals.push(existing);
          continue;
        }
        const summaryLines = [
          '【泛微 Ecology 9 待办流程同步】',
          `流程标题：${item.requestName}`,
          `流程请求 ID：${item.requestId}`,
          item.workflowName ? `流程类型：${item.workflowName} (${item.workflowId || ''})` : '',
          item.currentNodeName ? `当前审批节点：${item.currentNodeName}` : '',
          item.creatorName ? `发起人：${item.creatorName}` : '',
          item.createTime ? `发起时间：${item.createTime}` : '',
          item.status ? `当前状态：${item.status}` : '',
        ].filter(Boolean);
        const sig = this.fieldCollection.ingestSignal({
          sourceId: 'src-weaver-oa',
          sourceSystem: '泛微OA',
          sourceExternalId: externalKey,
          title: `泛微OA待办：${item.requestName}`,
          rawContent: summaryLines.join('\n'),
          actorId: params.actorId,
          actorName: params.actorName,
        });
        existingByExternalId.set(externalKey, sig);
        ingestedCount += 1;
        const slotIndex = signals.push(sig) - 1;
        if (shouldAnalyze) {
          newlyIngestedSlots.push({ index: slotIndex, signalId: sig.id });
        }
      }

      if (shouldAnalyze && newlyIngestedSlots.length > 0) {
        let cursor = 0;
        const workerCount = Math.min(4, newlyIngestedSlots.length);
        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (cursor < newlyIngestedSlots.length) {
              const slot = newlyIngestedSlots[cursor++];
              try {
                const analyzed = await this.fieldCollection.analyzeSignalWithLLM(
                  slot.signalId,
                  params.actorId,
                  params.actorName
                );
                signals[slot.index] = analyzed.signal;
              } catch {
                // Keep ingested signal even if LLM is not configured (Fail-Closed)
              }
            }
          })
        );
      }
    }

    this.security.recordAudit({
      actorType: 'human',
      actorId: params.actorId,
      actorName: params.actorName,
      category: '系统集成',
      entityType: 'Source',
      entityId: 'src-weaver-oa',
      action: shouldIngest ? '拉取泛微 E9 待办流程并写入收件箱' : '实时查询泛微 E9 待办流程列表',
      result: '成功',
      detail: `返回 ${items.length} 条（总数 ${totalSize}），新入收件箱 ${ingestedCount} 条，幂等复用 ${deduplicatedCount} 条。`,
    });

    return {
      ok: true,
      mode: 'live_http',
      httpStatus: res.httpStatus,
      latencyMs,
      totalSize,
      items,
      ingestedCount: shouldIngest ? ingestedCount : undefined,
      deduplicatedCount: shouldIngest ? deduplicatedCount : undefined,
      signals: shouldIngest ? signals : undefined,
      message: shouldIngest
        ? `已从泛微 E9 拉取 ${items.length} 条待办流程（新写入收件箱 ${ingestedCount} 条，幂等跳过 ${deduplicatedCount} 条）。`
        : `已实时查询到 ${items.length} 条泛微 E9 待办流程（总计 ${totalSize} 条）。`,
    };
  }
}
