import crypto from 'node:crypto';
import {
  Signal,
  TencentMeetingConfig,
  TencentMeetingConfigResponse,
  TencentMeetingEnvStatus,
  TencentMeetingPullResult,
  TencentMeetingTestResult,
} from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { SecurityService } from '../security/auditAndRbac';
import { readConfiguredSecret } from '../security/runtimeConfig';
import { FieldCollectionSkill } from '../skills/fieldCollectionSkill';
import { evaluateOutboundUrlPolicy, parseIntranetAllowlist } from './urlPolicy';

/**
 * Official Tencent Meeting Open API (REST API + Webhook) integration service.
 *
 * Protocol fidelity:
 * - REST API Signature:
 *     headerString = `X-TC-Key=${secretId}&X-TC-Nonce=${nonce}&X-TC-Timestamp=${timestamp}` (ascending ASCII)
 *     stringToSign = `${METHOD}\n${headerString}\n${requestUriWithQuery}\n${bodyString}`
 *     X-TC-Signature = Base64(lowercaseHex(HMAC-SHA256(secretKey, stringToSign)))
 *     Headers: Content-Type, AppId, SdkId (optional), X-TC-Key, X-TC-Timestamp, X-TC-Nonce, X-TC-Registered=1, X-TC-Signature
 * - Webhook GET URL Handshake:
 *     SHA1(sort([token, timestamp, nonce, check_str]).join('')) === signature (timingSafeEqual)
 *     Decodes check_str via AES-256-CBC (when EncodingAESKey configured & ciphertext valid) or Base64 UTF-8 plaintext.
 * - Webhook POST Event Verification & Two-Stage Pull:
 *     Verifies SHA1 signature, decodes payload JSON, detects `recording.trans-completed` / `recording.completed`,
 *     pulls transcript via `/v1/records/transcripts/details`, ingests Signal idempotently, and optionally triggers LLM extraction.
 * - Strict Fail-Closed:
 *     Never fabricates meeting transcripts or connection success when server credentials are missing.
 */

export interface TencentMeetingEffectiveRuntime {
  config: TencentMeetingConfig;
  apiBaseUrl: string;
  appId: string;
  sdkId: string;
  defaultOperatorId: string;
  secretId: string;
  secretKey: string;
  webhookToken: string;
  webhookAesKey: string;
  envStatus: TencentMeetingEnvStatus;
}

export interface TencentMeetingApiCallResult {
  ok: boolean;
  httpStatus?: number;
  url?: string;
  latencyMs: number;
  data?: Record<string, unknown>;
  errorCode?: number;
  errorMessage?: string;
  blockedByPolicy?: boolean;
}

function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function readHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      if (Array.isArray(v)) return v[0] ?? '';
      return v ?? '';
    }
  }
  return '';
}

function normalizeMeetingCode(raw: string): string {
  return raw.replace(/[\s-]+/g, '').trim();
}

function formatMsToTimestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Computes official Tencent Meeting REST API signature:
 *   HMAC-SHA256(secretKey, stringToSign) -> lowercase hex -> UTF-8 Base64.
 */
export function computeTencentMeetingRestSignature(params: {
  method: string;
  uriWithQuery: string;
  bodyString: string;
  secretId: string;
  secretKey: string;
  timestamp: string;
  nonce: string;
}): string {
  const headerString = `X-TC-Key=${params.secretId}&X-TC-Nonce=${params.nonce}&X-TC-Timestamp=${params.timestamp}`;
  const body = params.method.toUpperCase() === 'GET' ? '' : params.bodyString;
  const stringToSign = `${params.method.toUpperCase()}\n${headerString}\n${params.uriWithQuery}\n${body}`;
  const hexDigest = crypto
    .createHmac('sha256', params.secretKey)
    .update(stringToSign, 'utf8')
    .digest('hex');
  return Buffer.from(hexDigest, 'utf8').toString('base64');
}

export function buildTencentMeetingRestHeaders(params: {
  method: string;
  uriWithQuery: string;
  bodyString?: string;
  appId: string;
  sdkId?: string;
  secretId: string;
  secretKey: string;
  timestamp?: string;
  nonce?: string;
}): Record<string, string> {
  const timestamp = params.timestamp || String(Math.floor(Date.now() / 1000));
  const nonce = params.nonce || String(crypto.randomInt(100000, 999999999));
  const bodyString = params.bodyString || '';
  const signature = computeTencentMeetingRestSignature({
    method: params.method,
    uriWithQuery: params.uriWithQuery,
    bodyString,
    secretId: params.secretId,
    secretKey: params.secretKey,
    timestamp,
    nonce,
  });

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    AppId: params.appId,
    'X-TC-Key': params.secretId,
    'X-TC-Timestamp': timestamp,
    'X-TC-Nonce': nonce,
    'X-TC-Registered': '1',
    'X-TC-Signature': signature,
  };
  if (params.sdkId && params.sdkId.trim()) {
    headers.SdkId = params.sdkId.trim();
  }
  return headers;
}

/**
 * Computes official Tencent Meeting Webhook SHA1 signature:
 *   SHA1(sort([token, timestamp, nonce, data]).join(''))
 */
export function computeTencentMeetingWebhookSha1(
  token: string,
  timestamp: string,
  nonce: string,
  data: string
): string {
  const sorted = [token, timestamp, nonce, data].sort().join('');
  return crypto.createHash('sha1').update(sorted, 'utf8').digest('hex');
}

/**
 * Decodes Tencent Meeting Webhook `check_str` or `payload`:
 * - Supports AES-256-CBC decryption when `encodingAesKey` (43-char Base64 key) is provided and ciphertext matches
 *   Tencent standard envelope (16 random bytes + 4-byte big-endian msgLen + msg + trailing appId/padding).
 * - Falls back cleanly to standard Base64 UTF-8 decoding (used in Tencent Meeting default Base64 callback mode).
 */
export function decodeTencentMeetingWebhookBlob(encoded: string, encodingAesKey?: string): string {
  const clean = encoded.trim();
  if (encodingAesKey && encodingAesKey.trim().length >= 32) {
    try {
      const normalizedKey = encodingAesKey.trim().endsWith('=')
        ? encodingAesKey.trim()
        : `${encodingAesKey.trim()}=`;
      const aesKey = Buffer.from(normalizedKey, 'base64');
      if (aesKey.length === 32) {
        const iv = aesKey.subarray(0, 16);
        const cipherBuf = Buffer.from(clean, 'base64');
        if (cipherBuf.length >= 32 && cipherBuf.length % 16 === 0) {
          const decipher = crypto.createDecipheriv('aes-256-cbc', aesKey, iv);
          decipher.setAutoPadding(false);
          let decrypted = Buffer.concat([decipher.update(cipherBuf), decipher.final()]);
          // Strip PKCS#7 padding if valid (1..32)
          const pad = decrypted[decrypted.length - 1];
          if (pad >= 1 && pad <= 32) {
            decrypted = decrypted.subarray(0, decrypted.length - pad);
          }
          if (decrypted.length > 20) {
            const msgLen = decrypted.readUInt32BE(16);
            if (msgLen > 0 && 20 + msgLen <= decrypted.length) {
              return decrypted.subarray(20, 20 + msgLen).toString('utf8');
            }
          }
        }
      }
    } catch {
      // Fall through to standard Base64 decoding if callback mode is plaintext Base64
    }
  }
  return Buffer.from(clean, 'base64').toString('utf8');
}

export class TencentMeetingService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService,
    private readonly fieldCollection: FieldCollectionSkill
  ) {}

  public resolveRuntime(): TencentMeetingEffectiveRuntime {
    const config = this.db.getTencentMeetingConfig();
    const envApiUrl = (process.env.TENCENT_MEETING_API_URL || '').trim().replace(/\/+$/, '');
    const envAppId = (process.env.TENCENT_MEETING_APP_ID || '').trim();
    const envSdkId = (process.env.TENCENT_MEETING_SDK_ID || '').trim();
    const envOperatorId = (process.env.TENCENT_MEETING_OPERATOR_ID || '').trim();

    const secretId = readConfiguredSecret('TENCENT_MEETING_SECRET_ID');
    const secretKey = readConfiguredSecret('TENCENT_MEETING_SECRET_KEY');
    const webhookToken = readConfiguredSecret('TENCENT_MEETING_WEBHOOK_TOKEN');
    const webhookAesKey = readConfiguredSecret('TENCENT_MEETING_WEBHOOK_AES_KEY');

    const apiBaseUrl = (config.apiBaseUrl || envApiUrl || 'https://api.meeting.qq.com')
      .trim()
      .replace(/\/+$/, '');
    const appId = (config.appId || envAppId).trim();
    const sdkId = (config.sdkId || envSdkId).trim();
    const defaultOperatorId = (config.defaultOperatorId || envOperatorId).trim();

    const missingForRestPull: string[] = [];
    if (!appId) missingForRestPull.push('企业 AppId（界面配置或 TENCENT_MEETING_APP_ID）');
    if (!secretId) missingForRestPull.push('TENCENT_MEETING_SECRET_ID（服务端环境变量）');
    if (!secretKey) missingForRestPull.push('TENCENT_MEETING_SECRET_KEY（服务端环境变量）');
    if (!defaultOperatorId) {
      missingForRestPull.push('默认操作人 ID（界面配置或 TENCENT_MEETING_OPERATOR_ID，拉取时也可临时输入）');
    }

    const missingForWebhook: string[] = [];
    if (!webhookToken) missingForWebhook.push('TENCENT_MEETING_WEBHOOK_TOKEN（服务端环境变量）');

    const envStatus: TencentMeetingEnvStatus = {
      secretIdConfigured: Boolean(secretId),
      secretKeyConfigured: Boolean(secretKey),
      appIdConfigured: Boolean(appId),
      sdkIdConfigured: Boolean(sdkId),
      operatorIdConfigured: Boolean(defaultOperatorId),
      webhookTokenConfigured: Boolean(webhookToken),
      webhookAesKeyConfigured: Boolean(webhookAesKey),
      apiBaseUrlEnvConfigured: Boolean(envApiUrl),
      restApiReady: Boolean(appId && secretId && secretKey),
      webhookReady: Boolean(webhookToken),
      missingForRestPull,
      missingForWebhook,
    };

    return {
      config,
      apiBaseUrl,
      appId,
      sdkId,
      defaultOperatorId,
      secretId,
      secretKey,
      webhookToken,
      webhookAesKey,
      envStatus,
    };
  }

  public getPublicConfigResponse(): TencentMeetingConfigResponse {
    const rt = this.resolveRuntime();
    return {
      config: rt.config,
      effective: {
        apiBaseUrl: rt.apiBaseUrl,
        appId: rt.appId,
        sdkId: rt.sdkId,
        defaultOperatorId: rt.defaultOperatorId,
      },
      envStatus: rt.envStatus,
      webhookCallbackPath: '/api/webhooks/tencent-meeting',
    };
  }

  public saveConfig(
    input: Partial<Omit<TencentMeetingConfig, 'updatedBy' | 'updatedAt'>>,
    actorId: string,
    actorName: string
  ): TencentMeetingConfigResponse {
    const current = this.db.getTencentMeetingConfig();
    const apiBaseUrl =
      input.apiBaseUrl !== undefined ? String(input.apiBaseUrl).trim().replace(/\/+$/, '') : current.apiBaseUrl;

    if (!apiBaseUrl || (!apiBaseUrl.startsWith('https://') && !apiBaseUrl.startsWith('http://'))) {
      throw new Error('腾讯会议 API 网关地址必须以 https:// 或 http:// 开头');
    }
    // Validate base URL structure & SSRF policy upfront (blocks cloud metadata / unauthorized intranet)
    const urlCheck = evaluateOutboundUrlPolicy(apiBaseUrl, parseIntranetAllowlist());
    if (!urlCheck.allowed) {
      throw new Error(`API 网关地址未通过安全策略校验：${urlCheck.reason}`);
    }

    const next = this.db.upsertTencentMeetingConfig(
      {
        enabled: input.enabled !== undefined ? Boolean(input.enabled) : current.enabled,
        apiBaseUrl,
        appId: input.appId !== undefined ? String(input.appId).trim() : current.appId,
        sdkId: input.sdkId !== undefined ? String(input.sdkId).trim() : current.sdkId,
        defaultOperatorId:
          input.defaultOperatorId !== undefined
            ? String(input.defaultOperatorId).trim()
            : current.defaultOperatorId,
        operatorIdType:
          input.operatorIdType === 2 || input.operatorIdType === 3 || input.operatorIdType === 1
            ? input.operatorIdType
            : current.operatorIdType,
        defaultLookbackDays:
          input.defaultLookbackDays !== undefined
            ? Math.min(31, Math.max(1, Math.round(Number(input.defaultLookbackDays) || 14)))
            : current.defaultLookbackDays,
        autoPullOnWebhook:
          input.autoPullOnWebhook !== undefined
            ? Boolean(input.autoPullOnWebhook)
            : current.autoPullOnWebhook,
        autoAnalyzeOnSync:
          input.autoAnalyzeOnSync !== undefined
            ? Boolean(input.autoAnalyzeOnSync)
            : current.autoAnalyzeOnSync,
      },
      actorId
    );

    // Keep Source record (`src-meeting`) endpoint & status cleanly aligned
    const src = this.db.getSources().find((s) => s.id === 'src-meeting' || s.code === 'tencent-meeting');
    if (src) {
      const rt = this.resolveRuntime();
      this.db.upsertSource({
        ...src,
        endpoint: `${next.apiBaseUrl}/v1/meetings`,
        connectionStatus: rt.envStatus.restApiReady ? '已连接' : '待配置外部凭据',
      });
    }

    this.security.recordAudit({
      actorType: 'human',
      actorId,
      actorName,
      category: '系统集成',
      entityType: 'Source',
      entityId: 'src-meeting',
      action: '保存腾讯会议对接配置',
      result: '成功',
      detail: `网关=${next.apiBaseUrl}，AppId=${next.appId ? '已填' : '空'}，默认操作人=${next.defaultOperatorId || '空'}，回溯=${next.defaultLookbackDays}天，Webhook自动回拉=${next.autoPullOnWebhook}，自动AI拆解=${next.autoAnalyzeOnSync}。`,
    });

    return this.getPublicConfigResponse();
  }

  /**
   * Executes a real signed HTTP call to Tencent Meeting REST API with SSRF guard and timeout.
   */
  public async callTencentApi(params: {
    method: 'GET' | 'POST';
    pathWithQuery: string;
    body?: Record<string, unknown>;
    runtime?: TencentMeetingEffectiveRuntime;
  }): Promise<TencentMeetingApiCallResult> {
    const started = Date.now();
    const rt = params.runtime || this.resolveRuntime();
    const fullUrl = `${rt.apiBaseUrl}${params.pathWithQuery.startsWith('/') ? '' : '/'}${params.pathWithQuery}`;

    const urlCheck = evaluateOutboundUrlPolicy(fullUrl, parseIntranetAllowlist());
    if (!urlCheck.allowed) {
      return {
        ok: false,
        url: fullUrl,
        latencyMs: Date.now() - started,
        blockedByPolicy: true,
        errorMessage: `出站请求被安全策略拦截：${urlCheck.reason}`,
      };
    }

    const bodyString = params.method === 'GET' || !params.body ? '' : JSON.stringify(params.body);
    const headers = buildTencentMeetingRestHeaders({
      method: params.method,
      uriWithQuery: params.pathWithQuery,
      bodyString,
      appId: rt.appId,
      sdkId: rt.sdkId,
      secretId: rt.secretId,
      secretKey: rt.secretKey,
    });

    try {
      const res = await fetch(fullUrl, {
        method: params.method,
        headers,
        body: params.method === 'GET' ? undefined : bodyString,
        signal: AbortSignal.timeout(12000),
      });
      const rawText = await res.text();
      let parsed: Record<string, unknown> | undefined;
      try {
        parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
      } catch {
        parsed = undefined;
      }

      if (!res.ok) {
        const errInfo = parsed?.error_info as { error_code?: number; message?: string } | undefined;
        return {
          ok: false,
          httpStatus: res.status,
          url: fullUrl,
          latencyMs: Date.now() - started,
          data: parsed,
          errorCode: errInfo?.error_code,
          errorMessage:
            errInfo?.message || `腾讯会议 API 返回 HTTP ${res.status}：${rawText.slice(0, 180)}`,
        };
      }

      if (parsed?.error_info) {
        const errInfo = parsed.error_info as { error_code?: number; message?: string };
        return {
          ok: false,
          httpStatus: res.status,
          url: fullUrl,
          latencyMs: Date.now() - started,
          data: parsed,
          errorCode: errInfo.error_code,
          errorMessage: `腾讯会议业务错误 (${String(errInfo.error_code ?? '')})：${errInfo.message || '未知错误'}`,
        };
      }

      return {
        ok: true,
        httpStatus: res.status,
        url: fullUrl,
        latencyMs: Date.now() - started,
        data: parsed || {},
      };
    } catch (err) {
      return {
        ok: false,
        url: fullUrl,
        latencyMs: Date.now() - started,
        errorMessage: `连接腾讯会议 API 失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  /**
   * Real live connectivity & signature verification against Tencent Meeting `/v1/records`.
   */
  public async testConnection(
    actorId: string,
    actorName: string,
    overrideOperatorId?: string
  ): Promise<TencentMeetingTestResult> {
    const started = Date.now();
    const rt = this.resolveRuntime();

    if (!rt.config.enabled) {
      return {
        ok: false,
        mode: 'disabled',
        latencyMs: Date.now() - started,
        message: '腾讯会议云端对接当前处于停用状态，请先开启「启用腾讯会议云端对接」开关后再测试。',
      };
    }

    const operatorId = (overrideOperatorId || rt.defaultOperatorId).trim();
    const missing: string[] = [];
    if (!rt.appId) missing.push('企业 AppId（界面配置或 TENCENT_MEETING_APP_ID）');
    if (!rt.secretId) missing.push('TENCENT_MEETING_SECRET_ID（服务端环境变量）');
    if (!rt.secretKey) missing.push('TENCENT_MEETING_SECRET_KEY（服务端环境变量）');
    if (!operatorId) missing.push('默认操作人 ID（operator_id）');

    if (missing.length > 0) {
      return {
        ok: false,
        mode: 'external_env_required',
        latencyMs: Date.now() - started,
        missingItems: missing,
        message: `缺少真实联调所需配置：${missing.join('、')}。配置完成后即可立即验证连通性。`,
      };
    }

    const endTime = Math.floor(Date.now() / 1000);
    const startTime = endTime - Math.min(31, rt.config.defaultLookbackDays) * 86400;
    const qs = new URLSearchParams({
      operator_id: operatorId,
      operator_id_type: String(rt.config.operatorIdType),
      start_time: String(startTime),
      end_time: String(endTime),
      page: '1',
      page_size: '1',
    });

    const apiRes = await this.callTencentApi({
      method: 'GET',
      pathWithQuery: `/v1/records?${qs.toString()}`,
      runtime: rt,
    });

    if (apiRes.blockedByPolicy) {
      return {
        ok: false,
        mode: 'url_blocked',
        latencyMs: apiRes.latencyMs,
        message: apiRes.errorMessage || 'API 地址被安全策略拦截',
      };
    }

    if (!apiRes.ok) {
      this.security.recordAudit({
        actorType: 'human',
        actorId,
        actorName,
        category: '系统集成',
        entityType: 'Source',
        entityId: 'src-meeting',
        action: '腾讯会议 API 连通性测试失败',
        result: '失败',
        detail: apiRes.errorMessage || '未知错误',
      });
      return {
        ok: false,
        mode: 'remote_error',
        httpStatus: apiRes.httpStatus,
        latencyMs: apiRes.latencyMs,
        message: apiRes.errorMessage || '腾讯会议 API 调用失败',
      };
    }

    const totalCount = Number(apiRes.data?.total_count ?? 0);
    this.security.recordAudit({
      actorType: 'human',
      actorId,
      actorName,
      category: '系统集成',
      entityType: 'Source',
      entityId: 'src-meeting',
      action: '腾讯会议 API 连通性测试通过',
      result: '成功',
      detail: `HTTP ${apiRes.httpStatus}，耗时 ${apiRes.latencyMs}ms，近期录制记录数=${totalCount}。`,
    });

    return {
      ok: true,
      mode: 'live_http',
      httpStatus: apiRes.httpStatus,
      latencyMs: apiRes.latencyMs,
      recordsSampleCount: totalCount,
      message: `腾讯会议官方 REST API 鉴权与连通性验证通过（HTTP ${apiRes.httpStatus}，近 ${rt.config.defaultLookbackDays} 天可查询到 ${totalCount} 条云录制）。`,
    };
  }

  /**
   * Formats Tencent Meeting `/v1/records/transcripts/details` response into structured Chinese minutes text.
   */
  public formatTranscriptText(params: {
    subject: string;
    meetingCode: string;
    meetingId: string;
    recordFileId: string;
    detailsData: Record<string, unknown>;
    aiSummaryText?: string;
  }): { text: string; paragraphCount: number } {
    const minutesObj = (params.detailsData.minutes || params.detailsData) as Record<string, unknown>;
    const keywords = Array.isArray(minutesObj.keywords)
      ? minutesObj.keywords.map((k) => String(k)).filter(Boolean)
      : [];
    const paragraphs = Array.isArray(minutesObj.paragraphs)
      ? (minutesObj.paragraphs as Array<Record<string, unknown>>)
      : [];

    const lines: string[] = [
      '【腾讯会议云端转写纪要】',
      `会议主题：${params.subject || `腾讯会议 ${params.meetingCode}`}`,
      `会议号：${params.meetingCode || '未提供'} | 会议ID：${params.meetingId} | 录制文件ID：${params.recordFileId}`,
    ];
    if (keywords.length > 0) {
      lines.push(`核心关键词：${keywords.join('、')}`);
    }
    if (params.aiSummaryText && params.aiSummaryText.trim()) {
      lines.push('', '【腾讯会议智能纪要摘要】', params.aiSummaryText.trim());
    }
    lines.push('', '【会议逐字稿正文】');

    let count = 0;
    for (const p of paragraphs) {
      const speakerInfo = (p.speaker_info || {}) as Record<string, unknown>;
      const speaker =
        String(speakerInfo.username || speakerInfo.userid || p.speaker || '参会人').trim() ||
        '参会人';
      const startMs = Number(p.start_time ?? 0);

      let paragraphText = '';
      if (Array.isArray(p.sentences)) {
        const sentenceParts: string[] = [];
        for (const s of p.sentences as Array<Record<string, unknown>>) {
          if (Array.isArray(s.words)) {
            sentenceParts.push(
              (s.words as Array<Record<string, unknown>>)
                .map((w) => String(w.text ?? ''))
                .join('')
            );
          } else if (typeof s.text === 'string') {
            sentenceParts.push(s.text);
          }
        }
        paragraphText = sentenceParts.join('');
      } else if (typeof p.text === 'string') {
        paragraphText = p.text;
      }

      const cleaned = paragraphText.trim();
      if (cleaned) {
        count += 1;
        lines.push(`[${formatMsToTimestamp(startMs)}] ${speaker}：${cleaned}`);
      }
    }

    if (count === 0 && typeof minutesObj.transcript === 'string' && minutesObj.transcript.trim()) {
      count = 1;
      lines.push(minutesObj.transcript.trim());
    }

    return { text: lines.join('\n'), paragraphCount: count };
  }

  /**
   * Real 3-step official pull by meetingCode (or explicit meetingId + recordFileId):
   * 1. Query `/v1/records` (and fallback `/v1/meetings?meeting_code=...`) to resolve `meeting_id`, `subject`, `record_file_id`.
   * 2. Fetch transcript details via `/v1/records/transcripts/details`.
   * 3. Ingest idempotently into HAFlow `Signal` inbox (`TMEET-${code}-${recordFileId}`).
   * 4. Optionally run `fieldCollection.analyzeSignalWithLLM` (strictly Fail-Closed if LLM key missing).
   */
  public async pullMinutesByMeetingCode(params: {
    meetingCode?: string;
    meetingId?: string;
    recordFileId?: string;
    operatorId?: string;
    daysBack?: number;
    autoAnalyze?: boolean;
    actorId: string;
    actorName: string;
  }): Promise<TencentMeetingPullResult> {
    const started = Date.now();
    const rt = this.resolveRuntime();

    if (!rt.config.enabled) {
      return {
        ok: false,
        mode: 'disabled',
        latencyMs: Date.now() - started,
        message: '腾讯会议云端对接已停用，请在「系统管理与配置中心 → 腾讯会议云纪要」启用后再拉取。',
      };
    }

    const meetingCode = normalizeMeetingCode(params.meetingCode || '');
    let meetingId = (params.meetingId || '').trim();
    let recordFileId = (params.recordFileId || '').trim();
    const operatorId = (params.operatorId || rt.defaultOperatorId).trim();

    if (!meetingCode && !(meetingId && recordFileId)) {
      throw new Error('请输入 9 位腾讯会议号（或同时提供 meetingId 与 recordFileId）');
    }

    const missing: string[] = [];
    if (!rt.appId) missing.push('企业 AppId（界面配置或 TENCENT_MEETING_APP_ID）');
    if (!rt.secretId) missing.push('TENCENT_MEETING_SECRET_ID（服务端环境变量）');
    if (!rt.secretKey) missing.push('TENCENT_MEETING_SECRET_KEY（服务端环境变量）');
    if (!operatorId) missing.push('操作人 ID（operator_id）');

    if (missing.length > 0) {
      return {
        ok: false,
        mode: 'external_env_required',
        missingItems: missing,
        meetingCode,
        latencyMs: Date.now() - started,
        message: `尚未完成腾讯会议密钥或参数配置，无法向腾讯会议拉取纪要。请补齐：${missing.join('、')}。`,
      };
    }

    const lookbackDays = Math.min(
      31,
      Math.max(1, Math.round(Number(params.daysBack || rt.config.defaultLookbackDays) || 14))
    );
    const endTime = Math.floor(Date.now() / 1000);
    const startTime = endTime - lookbackDays * 86400;

    let subject = '';
    let resolvedCode = meetingCode;

    // Step 1: Resolve meeting_id & record_file_id via official `/v1/records` (and fallback `/v1/meetings`)
    if (!meetingId || !recordFileId) {
      const recQs = new URLSearchParams({
        operator_id: operatorId,
        operator_id_type: String(rt.config.operatorIdType),
        start_time: String(startTime),
        end_time: String(endTime),
        page: '1',
        page_size: '20',
      });
      if (meetingCode) recQs.set('meeting_code', meetingCode);
      if (meetingId) recQs.set('meeting_id', meetingId);

      let recRes = await this.callTencentApi({
        method: 'GET',
        pathWithQuery: `/v1/records?${recQs.toString()}`,
        runtime: rt,
      });

      if (recRes.blockedByPolicy) {
        return {
          ok: false,
          mode: 'url_blocked',
          meetingCode,
          latencyMs: Date.now() - started,
          message: recRes.errorMessage || 'API 地址受安全策略拦截',
        };
      }
      if (!recRes.ok) {
        return {
          ok: false,
          mode: 'remote_error',
          meetingCode,
          latencyMs: Date.now() - started,
          message: recRes.errorMessage || '查询腾讯会议云录制列表失败',
        };
      }

      let recordMeetings = Array.isArray(recRes.data?.record_meetings)
        ? (recRes.data!.record_meetings as Array<Record<string, unknown>>)
        : [];

      // If `/v1/records?meeting_code=...` returned empty, look up `meeting_id` via `/v1/meetings?meeting_code=...` first
      if (recordMeetings.length === 0 && meetingCode && !meetingId) {
        const mtQs = new URLSearchParams({
          meeting_code: meetingCode,
          userid: operatorId,
          instanceid: '1',
          operator_id: operatorId,
          operator_id_type: String(rt.config.operatorIdType),
        });
        const mtRes = await this.callTencentApi({
          method: 'GET',
          pathWithQuery: `/v1/meetings?${mtQs.toString()}`,
          runtime: rt,
        });
        if (mtRes.ok && Array.isArray(mtRes.data?.meeting_info_list) && mtRes.data!.meeting_info_list.length > 0) {
          const info = mtRes.data!.meeting_info_list[0] as Record<string, unknown>;
          meetingId = String(info.meeting_id || '').trim();
          subject = String(info.subject || '').trim();
          if (meetingId) {
            const retryQs = new URLSearchParams({
              operator_id: operatorId,
              operator_id_type: String(rt.config.operatorIdType),
              start_time: String(startTime),
              end_time: String(endTime),
              meeting_id: meetingId,
              page: '1',
              page_size: '20',
            });
            recRes = await this.callTencentApi({
              method: 'GET',
              pathWithQuery: `/v1/records?${retryQs.toString()}`,
              runtime: rt,
            });
            if (recRes.ok && Array.isArray(recRes.data?.record_meetings)) {
              recordMeetings = recRes.data!.record_meetings as Array<Record<string, unknown>>;
            }
          }
        }
      }

      if (recordMeetings.length === 0) {
        return {
          ok: false,
          mode: 'not_found',
          meetingCode,
          meetingId: meetingId || undefined,
          latencyMs: Date.now() - started,
          message: `在近 ${lookbackDays} 天内未查到会议号「${meetingCode}」对应的云录制记录。请确认会议已开启云录制/自动转写、已结束且操作人「${operatorId}」拥有查看权限。`,
        };
      }

      // Pick the latest matching meeting & recording file
      const matchedMeeting =
        recordMeetings.find(
          (m) =>
            (!meetingCode || normalizeMeetingCode(String(m.meeting_code || '')) === meetingCode) &&
            Array.isArray(m.record_files) &&
            m.record_files.length > 0
        ) || recordMeetings[0];

      meetingId = meetingId || String(matchedMeeting.meeting_id || '').trim();
      resolvedCode = resolvedCode || normalizeMeetingCode(String(matchedMeeting.meeting_code || ''));
      subject = subject || String(matchedMeeting.subject || '').trim();

      const files = Array.isArray(matchedMeeting.record_files)
        ? (matchedMeeting.record_files as Array<Record<string, unknown>>)
        : [];
      const chosenFile =
        (recordFileId
          ? files.find((f) => String(f.record_file_id || '') === recordFileId)
          : files[files.length - 1]) || files[0];

      recordFileId = recordFileId || String(chosenFile?.record_file_id || '').trim();

      if (!meetingId || !recordFileId) {
        return {
          ok: false,
          mode: 'not_found',
          meetingCode: resolvedCode,
          meetingId: meetingId || undefined,
          latencyMs: Date.now() - started,
          message: `已找到会议「${subject || resolvedCode}」，但该场会议暂未生成可拉取的云录制文件（record_file_id 为空）。`,
        };
      }
    }

    // Step 2: Pull full transcript details from official `/v1/records/transcripts/details`
    const allParagraphs: Array<Record<string, unknown>> = [];
    let collectedKeywords: string[] = [];
    let rawFallbackTranscript = '';
    let nextPid: string | undefined = '0';
    let pagesFetched = 0;

    while (nextPid !== undefined && pagesFetched < 10) {
      pagesFetched += 1;
      const trQs = new URLSearchParams({
        meeting_id: meetingId,
        record_file_id: recordFileId,
        operator_id: operatorId,
        operator_id_type: String(rt.config.operatorIdType),
        pid: nextPid,
        limit: '100',
      });
      const trRes = await this.callTencentApi({
        method: 'GET',
        pathWithQuery: `/v1/records/transcripts/details?${trQs.toString()}`,
        runtime: rt,
      });

      if (trRes.blockedByPolicy) {
        return {
          ok: false,
          mode: 'url_blocked',
          meetingCode: resolvedCode,
          meetingId,
          recordFileId,
          latencyMs: Date.now() - started,
          message: trRes.errorMessage || '出站请求被安全策略拦截',
        };
      }
      if (!trRes.ok) {
        return {
          ok: false,
          mode: 'remote_error',
          meetingCode: resolvedCode,
          meetingId,
          recordFileId,
          latencyMs: Date.now() - started,
          message: trRes.errorMessage || '拉取腾讯会议录制转写详情失败',
        };
      }

      const minutesObj = (trRes.data?.minutes || trRes.data || {}) as Record<string, unknown>;
      if (Array.isArray(minutesObj.keywords) && collectedKeywords.length === 0) {
        collectedKeywords = minutesObj.keywords.map((k) => String(k)).filter(Boolean);
      }
      if (Array.isArray(minutesObj.paragraphs)) {
        allParagraphs.push(...(minutesObj.paragraphs as Array<Record<string, unknown>>));
      }
      if (!rawFallbackTranscript && typeof minutesObj.transcript === 'string') {
        rawFallbackTranscript = minutesObj.transcript;
      }

      const hasMore = Boolean(trRes.data?.more);
      const lastPid =
        allParagraphs.length > 0 ? String(allParagraphs[allParagraphs.length - 1].pid ?? '') : '';
      if (hasMore && lastPid && lastPid !== nextPid) {
        nextPid = lastPid;
      } else {
        nextPid = undefined;
      }
    }

    const formatted = this.formatTranscriptText({
      subject: subject || `腾讯会议 ${resolvedCode || meetingId}`,
      meetingCode: resolvedCode,
      meetingId,
      recordFileId,
      detailsData: {
        minutes: {
          keywords: collectedKeywords,
          paragraphs: allParagraphs,
          transcript: rawFallbackTranscript,
        },
      },
    });

    if (formatted.paragraphCount === 0) {
      return {
        ok: false,
        mode: 'not_found',
        meetingCode: resolvedCode,
        meetingId,
        recordFileId,
        subject: subject || undefined,
        latencyMs: Date.now() - started,
        message: '已查询到云录制文件，但转写逐字稿内容为空（可能仍在转写生成中或未开启语音转写）。',
      };
    }

    // Step 3: Idempotent Signal Ingestion
    const externalKey = `TMEET-${resolvedCode || meetingId}-${recordFileId}`;
    const existingSignal = this.db
      .getSignals()
      .find((s) => s.sourceExternalId === externalKey);

    let signal: Signal;
    let deduplicated = false;
    if (existingSignal) {
      signal = existingSignal;
      deduplicated = true;
    } else {
      signal = this.fieldCollection.ingestSignal({
        sourceId: 'src-meeting',
        sourceSystem: '腾讯会议',
        sourceExternalId: externalKey,
        title: `腾讯会议纪要：${subject || resolvedCode || meetingId}`,
        rawContent: formatted.text,
        actorId: params.actorId,
        actorName: params.actorName,
      });
    }

    // Step 4: Optional Automatic AI 7-Element Task Extraction
    const shouldAnalyze =
      params.autoAnalyze !== undefined ? params.autoAnalyze : rt.config.autoAnalyzeOnSync;
    let llmAnalyzed = false;
    let llmMessage: string | undefined;
    let extractedDraftCount = signal.extractedDrafts?.length || 0;

    if (shouldAnalyze && (!deduplicated || extractedDraftCount === 0)) {
      try {
        const analyzed = await this.fieldCollection.analyzeSignalWithLLM(
          signal.id,
          params.actorId,
          params.actorName
        );
        signal = analyzed.signal;
        llmAnalyzed = true;
        extractedDraftCount = analyzed.analysis.extractedDrafts.length;
        llmMessage = `已自动通过大模型拆解出 ${analyzed.analysis.extractedDrafts.length} 条任务草稿并完成七要素校验`;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        llmAnalyzed = false;
        llmMessage = `纪要已成功拉取入库，但自动 AI 拆解未执行：${errMsg}`;
      }
    }

    this.security.recordAudit({
      actorType: params.actorId.startsWith('webhook:') ? 'system' : 'human',
      actorId: params.actorId,
      actorName: params.actorName,
      category: '系统集成',
      entityType: 'Signal',
      entityId: signal.id,
      action: deduplicated ? '腾讯会议纪要幂等复用已拉取记录' : '按会议号拉取腾讯会议云端转写纪要',
      result: '成功',
      detail: `会议号=${resolvedCode || '无'}，meeting_id=${meetingId}，record_file_id=${recordFileId}，段落=${formatted.paragraphCount}，自动AI拆解=${llmAnalyzed}（草稿 ${extractedDraftCount} 条）。`,
    });

    return {
      ok: true,
      mode: 'live_http',
      message: deduplicated
        ? `该场会议录制此前已拉取过（信号 ${signal.id}），已直接复用防重复。`
        : `已从腾讯会议成功拉取「${subject || resolvedCode}」共 ${formatted.paragraphCount} 段转写纪要并生成待办信号 ${signal.id}。`,
      meetingCode: resolvedCode,
      meetingId,
      recordFileId,
      subject: subject || undefined,
      deduplicated,
      transcriptChars: formatted.text.length,
      paragraphCount: formatted.paragraphCount,
      signal,
      llmAnalyzed,
      llmMessage,
      extractedDraftCount,
      latencyMs: Date.now() - started,
    };
  }

  /**
   * Handles official Tencent Meeting GET URL validity handshake:
   *   GET /api/webhooks/tencent-meeting?check_str=<encoded>
   *   Headers: timestamp, nonce, signature
   */
  public verifyWebhookGetHandshake(params: {
    headers: Record<string, string | string[] | undefined>;
    checkStr: string;
  }): { ok: boolean; status: number; plainText?: string; error?: string } {
    const rt = this.resolveRuntime();
    if (!rt.webhookToken) {
      return {
        ok: false,
        status: 503,
        error: '未配置服务端环境变量 TENCENT_MEETING_WEBHOOK_TOKEN，拒绝通过 Webhook 校验',
      };
    }

    const timestamp = readHeader(params.headers, 'timestamp') || readHeader(params.headers, 'x-tc-timestamp');
    const nonce = readHeader(params.headers, 'nonce') || readHeader(params.headers, 'x-tc-nonce');
    const signature = readHeader(params.headers, 'signature') || readHeader(params.headers, 'x-tc-signature');
    const checkStr = params.checkStr || '';

    if (!timestamp || !nonce || !signature || !checkStr) {
      return {
        ok: false,
        status: 400,
        error: '缺少腾讯会议 Webhook 校验必填参数（timestamp / nonce / signature / check_str）',
      };
    }

    const expected = computeTencentMeetingWebhookSha1(rt.webhookToken, timestamp, nonce, checkStr);
    if (!safeEqualString(signature.toLowerCase(), expected.toLowerCase())) {
      this.security.recordAudit({
        actorType: 'system',
        actorId: 'webhook:tencent-meeting',
        actorName: 'Tencent Meeting Webhook',
        category: '系统集成',
        entityType: 'Source',
        entityId: 'src-meeting',
        action: '腾讯会议 Webhook GET 握手验签失败',
        result: '拒绝',
        detail: 'SHA1 签名比对不一致，已拒绝回调 URL 校验请求。',
      });
      return {
        ok: false,
        status: 401,
        error: '腾讯会议 Webhook SHA1 签名校验失败',
      };
    }

    const decoded = decodeTencentMeetingWebhookBlob(checkStr, rt.webhookAesKey);
    this.security.recordAudit({
      actorType: 'system',
      actorId: 'webhook:tencent-meeting',
      actorName: 'Tencent Meeting Webhook',
      category: '系统集成',
      entityType: 'Source',
      entityId: 'src-meeting',
      action: '腾讯会议 Webhook GET 握手校验通过',
      result: '成功',
      detail: 'SHA1 验签与 check_str 解码成功，已返回原始明文完成 URL 有效性认证。',
    });
    return { ok: true, status: 200, plainText: decoded };
  }

  /**
   * Attempts to decode an official Tencent Meeting POST webhook envelope (`{ payload: "<base64/aes>" }`)
   * and trigger automatic two-stage REST API transcript pull when a recording completion event arrives.
   */
  public async tryHandleOfficialRecordingWebhook(params: {
    headers: Record<string, string | string[] | undefined>;
    rawBody: string;
    bodyObj: Record<string, unknown>;
    requireVerifiedSignature: boolean;
    actorId: string;
    actorName: string;
  }): Promise<{
    handled: boolean;
    status: number;
    result?: Record<string, unknown>;
    error?: string;
  }> {
    const encodedPayload =
      typeof params.bodyObj.payload === 'string' && params.bodyObj.payload.trim()
        ? params.bodyObj.payload.trim()
        : '';
    const isDirectEvent =
      typeof params.bodyObj.event === 'string' &&
      (params.bodyObj.event.startsWith('recording.') || params.bodyObj.event.startsWith('meeting.'));

    // Only intercept official Tencent Meeting event envelopes; let legacy flat `{ meeting_code, subject, transcript }` pass through
    if (!encodedPayload && !isDirectEvent) {
      return { handled: false, status: 200 };
    }

    const rt = this.resolveRuntime();
    const timestamp = readHeader(params.headers, 'timestamp') || readHeader(params.headers, 'x-tc-timestamp');
    const nonce = readHeader(params.headers, 'nonce') || readHeader(params.headers, 'x-tc-nonce');
    const signature = readHeader(params.headers, 'signature') || readHeader(params.headers, 'x-tc-signature');

    if (params.requireVerifiedSignature) {
      if (!rt.webhookToken) {
        return {
          handled: true,
          status: 401,
          error: '匿名腾讯会议回调必须配置 TENCENT_MEETING_WEBHOOK_TOKEN 并通过 SHA1 验签',
        };
      }
      if (!timestamp || !nonce || !signature) {
        return {
          handled: true,
          status: 401,
          error: '腾讯会议 Webhook 回调缺少 timestamp / nonce / signature 请求头',
        };
      }
      // Tencent Meeting signs either the `payload` field or raw body string
      const expectedPayloadSig = encodedPayload
        ? computeTencentMeetingWebhookSha1(rt.webhookToken, timestamp, nonce, encodedPayload)
        : '';
      const expectedRawSig = computeTencentMeetingWebhookSha1(
        rt.webhookToken,
        timestamp,
        nonce,
        params.rawBody
      );
      const valid =
        (Boolean(expectedPayloadSig) &&
          safeEqualString(signature.toLowerCase(), expectedPayloadSig.toLowerCase())) ||
        safeEqualString(signature.toLowerCase(), expectedRawSig.toLowerCase());
      if (!valid) {
        return {
          handled: true,
          status: 401,
          error: '腾讯会议 Webhook POST 事件 SHA1 签名校验失败',
        };
      }
    }

    let eventJson: Record<string, unknown> = params.bodyObj;
    if (encodedPayload) {
      const decodedStr = decodeTencentMeetingWebhookBlob(encodedPayload, rt.webhookAesKey);
      try {
        eventJson = JSON.parse(decodedStr) as Record<string, unknown>;
      } catch {
        return {
          handled: true,
          status: 400,
          error: '腾讯会议 Webhook payload 解码后不是有效 JSON',
        };
      }
    }

    const eventName = String(eventJson.event || '');
    const eventItems = Array.isArray(eventJson.payload)
      ? (eventJson.payload as Array<Record<string, unknown>>)
      : [];

    if (
      eventName === 'recording.trans-completed' ||
      eventName === 'recording.completed' ||
      eventName === 'recording.file-completed'
    ) {
      if (!rt.config.autoPullOnWebhook) {
        return {
          handled: true,
          status: 200,
          result: {
            code: 0,
            event: eventName,
            pulled: false,
            message: '已接收腾讯会议录制完成事件；当前配置已关闭「收到 Webhook 自动回拉逐字稿」。',
          },
        };
      }

      const firstItem = eventItems[0] || {};
      const meetingInfo = (firstItem.meeting_info || firstItem) as Record<string, unknown>;
      const recFiles = Array.isArray(firstItem.recording_files)
        ? (firstItem.recording_files as Array<Record<string, unknown>>)
        : Array.isArray(meetingInfo.recording_files)
          ? (meetingInfo.recording_files as Array<Record<string, unknown>>)
          : [];
      const meetingId = String(meetingInfo.meeting_id || '').trim();
      const meetingCode = normalizeMeetingCode(String(meetingInfo.meeting_code || ''));
      const recordFileId = String(
        recFiles[0]?.record_file_id || firstItem.record_file_id || ''
      ).trim();
      const operatorFromEvent = String(
        (firstItem.operator as Record<string, unknown> | undefined)?.userid ||
          (meetingInfo.creator as Record<string, unknown> | undefined)?.userid ||
          ''
      ).trim();

      const pullResult = await this.pullMinutesByMeetingCode({
        meetingCode,
        meetingId,
        recordFileId,
        operatorId: operatorFromEvent || rt.defaultOperatorId,
        autoAnalyze: rt.config.autoAnalyzeOnSync,
        actorId: params.actorId,
        actorName: params.actorName,
      });

      return {
        handled: true,
        status: pullResult.ok ? 200 : pullResult.mode === 'external_env_required' ? 503 : 200,
        result: {
          code: pullResult.ok ? 0 : 1,
          event: eventName,
          pullResult,
        },
      };
    }

    // Acknowledge other valid Tencent Meeting lifecycle events (e.g. meeting.end) cleanly
    return {
      handled: true,
      status: 200,
      result: {
        code: 0,
        event: eventName || 'unknown',
        message: `已校验并接收腾讯会议事件「${eventName || 'unknown'}」，等待云录制转写完成事件后自动拉取纪要。`,
      },
    };
  }
}
