import crypto from 'node:crypto';
import {
  Signal,
  WeaverAttachmentProbeItem,
  WeaverAttachmentProbeResult,
  WeaverOaConfig,
  WeaverOaConfigResponse,
  WeaverOaEnvStatus,
  WeaverOaTestResult,
  WeaverOrgSyncResult,
  WeaverOrgUserRecord,
  WeaverRsaEncoding,
  WeaverTodoPullResult,
  WeaverWorkflowAttachmentRef,
  WeaverWorkflowDetailResult,
  WeaverWorkflowDetailTable,
  WeaverWorkflowFieldValue,
  WeaverWorkflowItem,
  WeaverWorkflowListCategory,
  WeaverWorkflowLogsResult,
  WeaverWorkflowRequestLog,
} from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { SecurityService } from '../security/auditAndRbac';
import { MAX_DOCUMENT_BYTES } from '../skills/documentParser';
import { isProductionMode, readConfiguredSecret } from '../security/runtimeConfig';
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
  userId?: string;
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
const ephemeralStateKey = crypto.randomBytes(32);

function resolveAuthStateKey(): { key: Buffer; mode: 'env_key' | 'ephemeral_key' } {
  const configured = readConfiguredSecret('WEAVER_AUTH_STATE_KEY') || readConfiguredSecret('SESSION_SECRET');
  if (configured) {
    return {
      key: crypto.createHash('sha256').update(`haflow-weaver-auth:${configured}`, 'utf8').digest(),
      mode: 'env_key',
    };
  }
  return { key: ephemeralStateKey, mode: 'ephemeral_key' };
}

function encryptAuthSecret(plain: string): string {
  if (!plain) return '';
  const { key } = resolveAuthStateKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

function decryptAuthSecret(encoded: string): string {
  if (!encoded || !encoded.startsWith('v1:')) return '';
  try {
    const parts = encoded.split(':');
    if (parts.length !== 4) return '';
    const { key } = resolveAuthStateKey();
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const ct = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

function isSafeFileId(id: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test((id || '').trim());
}

function sanitizeDownloadFilename(rawName: string, fallbackId: string): string {
  const cleaned = String(rawName || '')
    .replace(/[\r\n"/\\:*?<>|]/g, '_')
    .trim()
    .slice(0, 120);
  return cleaned || `weaver-file-${fallbackId}`;
}

function parseContentDispositionFilename(headerVal: string | null): string | undefined {
  if (!headerVal) return undefined;
  const utf8Match = headerVal.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      return utf8Match[1].trim();
    }
  }
  const plainMatch = headerVal.match(/filename\s*=\s*"?([^";]+)"?/i);
  return plainMatch?.[1]?.trim() || undefined;
}

const WORKFLOW_LIST_ENDPOINTS: Record<WeaverWorkflowListCategory, { path: string; label: string }> = {
  todo: { path: '/api/workflow/paService/getToDoWorkflowRequestList', label: '待办流程' },
  handled: { path: '/api/workflow/paService/getHandledWorkflowRequestList', label: '已办流程' },
  done: { path: '/api/workflow/paService/getDoneWorkflowRequestList', label: '办结流程' },
  my: { path: '/api/workflow/paService/getMyWorkflowRequestList', label: '我发起的流程' },
  forwarded: { path: '/api/workflow/paService/getBeForwardedWorkflowRequestList', label: '抄送流程' },
};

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

function extractAttachmentRefsFromField(
  f: Record<string, unknown>,
  meta: {
    fieldName: string;
    fieldLabel?: string;
    source: 'main_table' | 'detail_table';
    tableName?: string;
    rowIndex?: number;
  }
): WeaverWorkflowAttachmentRef[] {
  const refs: WeaverWorkflowAttachmentRef[] = [];
  const seen = new Set<string>();
  const pushRef = (fileId: string, docId?: string, fileName?: string) => {
    const cleanId = (fileId || '').trim();
    if (!cleanId || !isSafeFileId(cleanId) || seen.has(cleanId)) return;
    seen.add(cleanId);
    refs.push({
      fileId: cleanId,
      docId: docId && isSafeFileId(docId) ? docId.trim() : undefined,
      fileName: fileName ? fileName.trim().slice(0, 160) : undefined,
      fieldName: meta.fieldName,
      fieldLabel: meta.fieldLabel,
      source: meta.source,
      tableName: meta.tableName,
      rowIndex: meta.rowIndex,
    });
  };

  // Structured attachment arrays returned by newer E9 patches
  const candidateArrays = [f.attachmentList, f.attachments, f.files, f.fileList];
  for (const arr of candidateArrays) {
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const fid = String(obj.imagefileid ?? obj.imageFileId ?? obj.fileId ?? obj.fileid ?? obj.docid ?? obj.docId ?? '').trim();
      const did = String(obj.docid ?? obj.docId ?? '').trim() || undefined;
      const fname = String(obj.filename ?? obj.fileName ?? obj.docsubject ?? obj.name ?? '').trim() || undefined;
      pushRef(fid, did, fname);
    }
  }

  // Scalar Weaver E9 attachment fields (fieldType 6/7/file or explicit imageFileId/docIds properties)
  const fieldType = String(f.fieldType ?? f.fieldHtmlType ?? '').trim().toLowerCase();
  const fieldValue = String(f.fieldValue ?? f.value ?? '').trim();
  const fieldShowValue = String(f.fieldShowValue ?? '').trim();
  const isAttachmentTyped =
    fieldType === '6' ||
    fieldType === 'file' ||
    fieldType === 'upload' ||
    fieldType === 'doc' ||
    /附件|发票|凭证|合同原件|验收/.test(meta.fieldLabel || '') ||
    /attach|file|invoice|doc/i.test(meta.fieldName);

  const explicitFileId = String(f.imagefileid ?? f.imageFileId ?? f.fileId ?? '').trim();
  if (explicitFileId) {
    for (const part of explicitFileId.split(/[\s,;]+/)) {
      pushRef(part, String(f.docId ?? f.docid ?? '').trim() || undefined, fieldShowValue || undefined);
    }
  }

  if (fieldValue && isAttachmentTyped) {
    // Extract safe numeric/alphanumeric fileid= or docid= from link text without any HTML parsing
    const queryMatches = `${fieldValue} ${fieldShowValue}`.matchAll(/(?:imagefileid|fileid|docid)=(\d{1,24})/gi);
    for (const m of queryMatches) {
      if (m[1]) pushRef(m[1], undefined, undefined);
    }
    if (refs.length === 0 && /^[0-9,\s]+$/.test(fieldValue)) {
      const ids = fieldValue.split(/[\s,]+/).filter((x) => /^\d{1,24}$/.test(x));
      const names = fieldShowValue && !/^[0-9,\s]+$/.test(fieldShowValue) ? fieldShowValue.split(/[,，]/).map((s) => s.trim()) : [];
      ids.forEach((id, idx) => pushRef(id, id, names[idx]));
    }
  }

  return refs;
}

export function parseFieldList(rawFields: unknown, maxFields = 200): WeaverWorkflowFieldValue[] {
  if (!Array.isArray(rawFields)) return [];
  const out: WeaverWorkflowFieldValue[] = [];
  for (const rawField of rawFields.slice(0, maxFields)) {
    if (!rawField || typeof rawField !== 'object') continue;
    const f = rawField as Record<string, unknown>;
    const fieldName = String(f.fieldName || f.name || '').trim();
    const fieldValue = String(f.fieldShowValue ?? f.fieldValue ?? f.value ?? '').trim();
    const fieldLabel = String(f.fieldShowName || f.fieldLabel || '').trim() || undefined;
    const fieldType = String(f.fieldType ?? f.fieldHtmlType ?? '').trim() || undefined;
    if (fieldName) {
      out.push({ fieldName, fieldLabel, fieldValue, fieldType });
    }
  }
  return out;
}

function parseWorkflowItem(raw: Record<string, unknown>): WeaverWorkflowItem {
  const wfBase = (raw.workflowBaseInfo || raw.workflowBase || {}) as Record<string, unknown>;
  const mainTable = (raw.workflowMainTableInfo || {}) as Record<string, unknown>;
  const records = Array.isArray(mainTable.requestRecords)
    ? (mainTable.requestRecords as Array<Record<string, unknown>>)
    : [];
  const mainTableFields: WeaverWorkflowFieldValue[] = [];
  const attachments: WeaverWorkflowAttachmentRef[] = [];
  const seenFileIds = new Set<string>();

  const appendAttachments = (items: WeaverWorkflowAttachmentRef[]) => {
    for (const item of items) {
      if (seenFileIds.has(item.fileId)) continue;
      seenFileIds.add(item.fileId);
      attachments.push(item);
    }
  };

  for (const rec of records.slice(0, 1)) {
    const rawFields = Array.isArray(rec.workflowRequestTableFields)
      ? (rec.workflowRequestTableFields as Array<Record<string, unknown>>)
      : [];
    // Support real E9 forms with 35–80+ main-table fields (previously truncated at 30)
    mainTableFields.push(...parseFieldList(rawFields, 200));
    for (const f of rawFields.slice(0, 200)) {
      const fieldName = String(f.fieldName || f.name || '').trim();
      if (!fieldName) continue;
      const fieldLabel = String(f.fieldShowName || f.fieldLabel || '').trim() || undefined;
      appendAttachments(
        extractAttachmentRefsFromField(f, { fieldName, fieldLabel, source: 'main_table' })
      );
    }
  }

  // Parse detail tables (workflowDetailTableInfos or detailData across E9 patch variants)
  const rawDetailInfos = Array.isArray(raw.workflowDetailTableInfos)
    ? (raw.workflowDetailTableInfos as Array<Record<string, unknown>>)
    : Array.isArray(raw.detailData)
      ? (raw.detailData as Array<Record<string, unknown>>)
      : [];
  const detailTables: WeaverWorkflowDetailTable[] = [];
  rawDetailInfos.slice(0, 10).forEach((dt, tableIndex) => {
    const tableName = String(dt.tableDBName || dt.tableName || dt.title || `detail_${tableIndex + 1}`).trim();
    const rawRows = Array.isArray(dt.workflowRequestTableRecords)
      ? (dt.workflowRequestTableRecords as Array<Record<string, unknown>>)
      : Array.isArray(dt.rows)
        ? (dt.rows as Array<Record<string, unknown>>)
        : [];
    const rows = rawRows.slice(0, 100).map((rowObj, idx) => {
      const recordOrder = Number(rowObj.recordOrder ?? rowObj.rowIndex ?? idx);
      const rawRowFields = Array.isArray(rowObj.workflowRequestTableFields)
        ? (rowObj.workflowRequestTableFields as Array<Record<string, unknown>>)
        : Array.isArray(rowObj.fields)
          ? (rowObj.fields as Array<Record<string, unknown>>)
          : [];
      for (const f of rawRowFields.slice(0, 120)) {
        const fieldName = String(f.fieldName || f.name || '').trim();
        if (!fieldName) continue;
        const fieldLabel = String(f.fieldShowName || f.fieldLabel || '').trim() || undefined;
        appendAttachments(
          extractAttachmentRefsFromField(f, {
            fieldName,
            fieldLabel,
            source: 'detail_table',
            tableName,
            rowIndex: Number.isFinite(recordOrder) ? recordOrder : idx,
          })
        );
      }
      return {
        recordOrder: Number.isFinite(recordOrder) ? recordOrder : idx,
        fields: parseFieldList(rawRowFields, 120),
      };
    }).filter((r) => r.fields.length > 0);
    if (rows.length > 0) {
      detailTables.push({ tableIndex, tableName, rows });
    }
  });

  return {
    requestId: String(raw.requestId ?? raw.requestid ?? '').trim(),
    requestName: String(raw.requestName ?? raw.requestname ?? raw.title ?? '').trim() || `泛微流程 ${String(raw.requestId ?? '')}`,
    workflowId: String(wfBase.workflowId ?? raw.workflowId ?? raw.workflowid ?? '').trim() || undefined,
    workflowName: String(wfBase.workflowName ?? raw.workflowName ?? raw.workflowname ?? '').trim() || undefined,
    formId: String(wfBase.formId ?? wfBase.formid ?? raw.formId ?? raw.formid ?? '').trim() || undefined,
    isBill: String(wfBase.isBill ?? wfBase.isbill ?? raw.isBill ?? raw.isbill ?? '').trim() || undefined,
    status: String(raw.status ?? raw.currentStatus ?? '').trim() || undefined,
    currentNodeId: String(raw.currentNodeId ?? raw.nodeId ?? raw.nodeid ?? '').trim() || undefined,
    currentNodeName: String(raw.currentNodeName ?? raw.nodeName ?? '').trim() || undefined,
    creatorId: String(raw.creatorId ?? raw.creater ?? '').trim() || undefined,
    creatorName: String(raw.creatorName ?? raw.createrName ?? '').trim() || undefined,
    createTime: String(raw.createTime ?? raw.createdate ?? '').trim() || undefined,
    lastOperateTime: String(raw.lastOperateTime ?? raw.lastoperatedate ?? '').trim() || undefined,
    requestLevel: raw.requestLevel !== undefined ? String(raw.requestLevel) : undefined,
    mainTableFields: mainTableFields.length > 0 ? mainTableFields : undefined,
    detailTables: detailTables.length > 0 ? detailTables : undefined,
    attachments: attachments.length > 0 ? attachments : undefined,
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
  private inFlightRegist: Promise<{
    ok: boolean;
    mode: 'live_http' | 'url_blocked' | 'remote_error';
    spk?: string;
    secrit?: string;
    registMode?: 'env_preregistered' | 'cached' | 'fresh_regist';
    httpStatus?: number;
    errorMessage?: string;
  }> | null = null;
  private inFlightToken: Promise<{
    ok: boolean;
    mode: 'live_http' | 'url_blocked' | 'remote_error';
    token?: string;
    spk?: string;
    secrit?: string;
    registMode?: 'env_preregistered' | 'cached' | 'fresh_regist';
    httpStatus?: number;
    errorMessage?: string;
  }> | null = null;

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
    this.db.deleteWeaverAuthState();
  }

  private hydrateAuthStateFromDb(cacheKey: string): void {
    const persisted = this.db.getWeaverAuthState(cacheKey);
    if (!persisted) return;
    if (!this.cachedRegist && persisted.spkEnc && persisted.secritEnc) {
      const spk = decryptAuthSecret(persisted.spkEnc);
      const secrit = decryptAuthSecret(persisted.secritEnc);
      if (spk && secrit) {
        this.cachedRegist = { cacheKey, spk, secrit, source: persisted.source };
      }
    }
    if (!this.cachedToken && persisted.tokenEnc && persisted.tokenExpiresAtMs > Date.now() + 10_000) {
      const token = decryptAuthSecret(persisted.tokenEnc);
      if (token) {
        this.cachedToken = { cacheKey, token, expiresAtMs: persisted.tokenExpiresAtMs };
      }
    }
  }

  private persistAuthStateToDb(cacheKey: string, cpkPublicB64: string): void {
    const keyInfo = resolveAuthStateKey();
    const reg = this.cachedRegist && this.cachedRegist.cacheKey === cacheKey ? this.cachedRegist : null;
    const tok = this.cachedToken && this.cachedToken.cacheKey === cacheKey ? this.cachedToken : null;
    if (!reg && !tok) return;
    this.db.upsertWeaverAuthState({
      cacheKey,
      cpkPublicB64,
      spkEnc: reg ? encryptAuthSecret(reg.spk) : '',
      secritEnc: reg ? encryptAuthSecret(reg.secrit) : '',
      tokenEnc: tok ? encryptAuthSecret(tok.token) : '',
      tokenExpiresAtMs: tok ? tok.expiresAtMs : 0,
      keyMode: keyInfo.mode,
      source: reg?.source || 'fresh_regist',
    });
  }

  public resolveEffectiveWeaverUserId(params?: {
    explicitUserId?: string;
    haflowUserId?: string;
    strictUniqueSelfMapping?: boolean;
  }): {
    ok: boolean;
    userId?: string;
    source: 'explicit' | 'mapped' | 'default' | 'blocked';
    reason?: string;
  } {
    const rt = this.resolveRuntime();
    const explicit = (params?.explicitUserId || '').trim();
    if (explicit && !params?.strictUniqueSelfMapping) {
      return { ok: true, userId: explicit, source: 'explicit' };
    }
    if (params?.haflowUserId) {
      const all = this.db.listWeaverUserMappings();
      const selfRows = all.filter((m) => m.haflowUserId === params.haflowUserId && String(m.e9UserId || '').trim() !== '');
      if (selfRows.length > 1) {
        return {
          ok: false,
          source: 'blocked',
          reason: '检测到当前账号存在多条泛微 E9 人员映射，存在身份歧义，已阻断访问。',
        };
      }
      if (selfRows.length === 1) {
        const targetId = String(selfRows[0].e9UserId).trim();
        const sharedOwners = all.filter((m) => String(m.e9UserId || '').trim() === targetId);
        if (sharedOwners.length > 1 && (params.strictUniqueSelfMapping || rt.config.strictUserMapping)) {
          return {
            ok: false,
            source: 'blocked',
            reason: `泛微 E9 账号 #${targetId} 被多个 HAFlow 账号重复绑定，已阻断访问。`,
          };
        }
        return { ok: true, userId: targetId, source: 'mapped' };
      }
    }
    if (params?.strictUniqueSelfMapping || rt.config.strictUserMapping || (isProductionMode() && rt.defaultUserId === '1')) {
      return {
        ok: false,
        source: 'blocked',
        reason: '当前账号未绑定泛微 E9 人员映射（strictUserMapping / 生产最小权限门禁已拦截回退管理员 userid=1）',
      };
    }
    return { ok: true, userId: rt.defaultUserId, source: 'default' };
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
    const ssoSharedSecret = readConfiguredSecret('WEAVER_SSO_SHARED_SECRET');

    const apiBaseUrl = (config.apiBaseUrl || envUrl).trim().replace(/\/+$/, '');
    const appId = (config.appId || envAppId).trim();
    const defaultUserId = (config.defaultUserId || envUserId || '1').trim() || '1';
    const cacheKey = `${apiBaseUrl}|${appId}|${config.rsaEncoding}`;
    this.hydrateAuthStateFromDb(cacheKey);
    const hasValidCachedToken = Boolean(
      this.cachedToken &&
      this.cachedToken.cacheKey === cacheKey &&
      Date.now() < this.cachedToken.expiresAtMs - 10_000
    );
    const keyInfo = resolveAuthStateKey();
    const persistedRow = this.db.getWeaverAuthState(cacheKey);
    const mappedUserCount = this.db.listWeaverUserMappings().filter((m) => m.active).length;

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
        ssoSharedSecretConfigured: Boolean(ssoSharedSecret),
        authStateKeyMode: keyInfo.mode,
        authStatePersisted: Boolean(persistedRow && (persistedRow.spkEnc || persistedRow.tokenEnc)),
        spkHeaderEnabled: Boolean(config.sendSpkHeader),
        strictUserMappingEnabled: Boolean(config.strictUserMapping),
        defaultUserFallbackWarning: defaultUserId === '1' && !config.strictUserMapping,
        mappedUserCount,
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
      ssoExchangePath: '/api/auth/weaver-sso/exchange',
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
        paServiceBodyFormat:
          input.paServiceBodyFormat === 'json' || input.paServiceBodyFormat === 'form'
            ? input.paServiceBodyFormat
            : cur.paServiceBodyFormat === 'json'
              ? 'json'
              : 'form',
        tokenTtlSeconds:
          input.tokenTtlSeconds !== undefined
            ? Math.min(86400, Math.max(300, Math.round(Number(input.tokenTtlSeconds) || 1800)))
            : cur.tokenTtlSeconds,
        skipSession: input.skipSession !== undefined ? Boolean(input.skipSession) : cur.skipSession,
        sendSpkHeader: input.sendSpkHeader !== undefined ? Boolean(input.sendSpkHeader) : Boolean(cur.sendSpkHeader),
        strictUserMapping:
          input.strictUserMapping !== undefined ? Boolean(input.strictUserMapping) : Boolean(cur.strictUserMapping),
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
      detail: `地址=${next.apiBaseUrl || '沿用环境变量'}，AppID=${next.appId ? '已配置' : '空'}，默认用户ID=${next.defaultUserId}，RSA编码=${next.rsaEncoding}，paService编码=${next.paServiceBodyFormat || 'form'}，skipsession=${next.skipSession ? 1 : 0}。`,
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
    this.hydrateAuthStateFromDb(cacheKey);
    if (!options?.forceReRegister && this.cachedRegist && this.cachedRegist.cacheKey === cacheKey) {
      return { ok: true, mode: 'live_http', spk: this.cachedRegist.spk, secrit: this.cachedRegist.secrit, registMode: 'cached' };
    }
    if (!options?.forceReRegister && this.inFlightRegist) {
      return this.inFlightRegist;
    }

    const doRegist = async () => {
      const registUrl = `${rt.apiBaseUrl}/api/ec/dev/auth/regist`;
      const urlCheck = evaluateOutboundUrlPolicy(registUrl, parseIntranetAllowlist());
      if (!urlCheck.allowed) {
        return { ok: false, mode: 'url_blocked' as const, errorMessage: `出站 URL 安全策略已拦截：${urlCheck.reason}` };
      }

      const persisted = this.db.getWeaverAuthState(cacheKey);
      const cpk = rt.customCpk || persisted?.cpkPublicB64 || getOrGenerateWeaverClientCpk();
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
            mode: 'remote_error' as const,
            httpStatus: resp.status,
            errorMessage: `泛微 regist 注册接口返回 HTTP ${resp.status}：${rawText.slice(0, 180)}`,
          };
        }
        if (!parsed || isWeaverFalseStatus(parsed.status)) {
          return {
            ok: false,
            mode: 'remote_error' as const,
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
            mode: 'remote_error' as const,
            httpStatus: resp.status,
            errorMessage: '泛微 regist 注册响应缺少 spk 或 secrit 字段（请确认 ECOLOGY_BIZ_EC 已登记 AppID 且白名单已放行 /api/ec/dev/auth/regist）',
          };
        }
        this.cachedRegist = { cacheKey, spk, secrit, source: 'fresh_regist' };
        this.persistAuthStateToDb(cacheKey, cpk);
        return { ok: true, mode: 'live_http' as const, spk, secrit, registMode: 'fresh_regist' as const, httpStatus: resp.status };
      } catch (err) {
        return {
          ok: false,
          mode: 'remote_error' as const,
          errorMessage: `调用泛微 regist 注册接口失败：${err instanceof Error ? err.message : String(err)}`,
        };
      }
    };

    const p = doRegist();
    this.inFlightRegist = p;
    try {
      return await p;
    } finally {
      if (this.inFlightRegist === p) this.inFlightRegist = null;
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
      const persisted = this.db.getWeaverAuthState(cacheKey);
      this.persistAuthStateToDb(cacheKey, rt.customCpk || persisted?.cpkPublicB64 || getOrGenerateWeaverClientCpk());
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
    haflowUserId?: string;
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
    const resolvedUser = this.resolveEffectiveWeaverUserId({
      explicitUserId: options?.userId,
      haflowUserId: options?.haflowUserId,
    });
    const missing = [...rt.envStatus.missingForRestApi];
    if (!resolvedUser.ok || !resolvedUser.userId) {
      if (missing.length === 0) {
        return {
          ok: false,
          mode: 'external_env_required',
          missingItems: ['泛微 E9 人员映射（请在配置页绑定当前用户的 E9 UserID）'],
          message: resolvedUser.reason || '当前用户缺少泛微 E9 人员映射，拒绝回退管理员账号。',
        };
      }
      missing.push('OA 操作人 UserID（人员映射或默认用户 ID）');
    }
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
      encryptedUserId = encryptWeaverRsa(resolvedUser.userId!, tokenRes.spk, rt.config.rsaEncoding);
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
    if (rt.config.sendSpkHeader) headers.spk = tokenRes.spk;
    if (rt.config.skipSession) headers.skipsession = '1';

    return {
      ok: true,
      mode: 'live_http',
      apiBaseUrl: rt.apiBaseUrl,
      userId: resolvedUser.userId,
      headers,
      registMode: tokenRes.registMode,
      message: '泛微 E9 动态鉴权头生成成功',
    };
  }

  private buildPaServiceBody(fields: Record<string, string>): {
    formBody?: Record<string, string>;
    jsonBody?: Record<string, unknown>;
  } {
    const fmt = this.resolveRuntime().config.paServiceBodyFormat === 'json' ? 'json' : 'form';
    if (fmt === 'json') {
      const jsonBody: Record<string, unknown> = { ...fields };
      if (fields.pageNo !== undefined) jsonBody.pageNo = Number(fields.pageNo) || 1;
      if (fields.pageSize !== undefined) jsonBody.pageSize = Number(fields.pageSize) || 10;
      if (typeof fields.conditions === 'string') {
        try {
          jsonBody.conditions = JSON.parse(fields.conditions);
        } catch {
          // keep original string if not valid JSON
        }
      }
      return { jsonBody };
    }
    return { formBody: fields };
  }

  public async callWeaverApi(params: {
    method: 'GET' | 'POST';
    pathWithQuery: string;
    formBody?: Record<string, string>;
    jsonBody?: Record<string, unknown>;
    userId?: string;
    haflowUserId?: string;
    retryOnAuthError?: boolean;
  }): Promise<WeaverApiCallResult> {
    const started = Date.now();
    const attempt = async (forceRefresh: boolean): Promise<WeaverApiCallResult & { authExpired?: boolean }> => {
      const authRes = await this.buildAuthenticatedHeaders({
        userId: params.userId,
        haflowUserId: params.haflowUserId,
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
      ...this.buildPaServiceBody({ pageNo: '1', pageSize: '1' }),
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
    requireReturnedId?: boolean;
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
      haflowUserId: params.actorId,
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
    const workflow = parseWorkflowItem(params.requireReturnedId ? payloadObj : { requestId: reqId, ...payloadObj });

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
    return this.pullWorkflowListByCategory({ ...params, category: 'todo' });
  }

  public async pullWorkflowListByCategory(params: {
    category: WeaverWorkflowListCategory;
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
    const endpointMeta = WORKFLOW_LIST_ENDPOINTS[params.category] || WORKFLOW_LIST_ENDPOINTS.todo;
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
      pathWithQuery: endpointMeta.path,
      ...this.buildPaServiceBody(formBody),
      userId: params.userId,
      haflowUserId: params.actorId,
    });
    const latencyMs = Math.max(1, Date.now() - started);
    if (!res.ok) {
      return {
        ok: false,
        mode: res.mode,
        httpStatus: res.httpStatus,
        latencyMs,
        category: params.category,
        missingItems: res.missingItems,
        items: [],
        message: res.errorMessage || `拉取泛微 E9 ${endpointMeta.label}列表失败`,
      };
    }

    const root = (res.data && typeof res.data === 'object' ? res.data : {}) as Record<string, unknown>;
    const dataObj = root.data && typeof root.data === 'object' && !Array.isArray(root.data)
      ? (root.data as Record<string, unknown>)
      : null;
    const rawList: Array<Record<string, unknown>> = Array.isArray(root.data)
      ? (root.data as Array<Record<string, unknown>>)
      : Array.isArray(res.data)
        ? (res.data as Array<Record<string, unknown>>)
        : Array.isArray(dataObj?.list)
          ? (dataObj!.list as Array<Record<string, unknown>>)
          : Array.isArray(dataObj?.records)
            ? (dataObj!.records as Array<Record<string, unknown>>)
            : [];
    const items = rawList
      .map((entry) => parseWorkflowItem(entry))
      .filter((item) => Boolean(item.requestId));
    const totalSize = Number(root.totalSize ?? root.total ?? root.count ?? dataObj?.totalSize ?? dataObj?.total ?? items.length);

    const shouldIngest = params.category === 'todo' && (params.ingestToInbox ?? rt.config.autoIngestTodos);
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
      action: shouldIngest ? '拉取泛微 E9 待办流程并写入收件箱' : `实时查询泛微 E9 ${endpointMeta.label}列表`,
      result: '成功',
      detail: `category=${params.category}，返回 ${items.length} 条（总数 ${totalSize}），新入收件箱 ${ingestedCount} 条，幂等复用 ${deduplicatedCount} 条。`,
    });

    return {
      ok: true,
      mode: 'live_http',
      httpStatus: res.httpStatus,
      latencyMs,
      category: params.category,
      totalSize,
      items,
      ingestedCount: shouldIngest ? ingestedCount : undefined,
      deduplicatedCount: shouldIngest ? deduplicatedCount : undefined,
      signals: shouldIngest ? signals : undefined,
      message: shouldIngest
        ? `已从泛微 E9 拉取 ${items.length} 条待办流程（新写入收件箱 ${ingestedCount} 条，幂等跳过 ${deduplicatedCount} 条）。`
        : `已实时查询到 ${items.length} 条泛微 E9 ${endpointMeta.label}（总计 ${totalSize} 条）。`,
    };
  }

  public async getWorkflowRequestLogs(params: {
    requestId: string;
    userId?: string;
    actorId: string;
    actorName: string;
  }): Promise<WeaverWorkflowLogsResult> {
    const started = Date.now();
    const reqId = (params.requestId || '').trim();
    if (!reqId || !isSafeFileId(reqId)) {
      throw new Error('请输入合法的泛微流程请求 ID（requestId）');
    }
    const res = await this.callWeaverApi({
      method: 'GET',
      pathWithQuery: `/api/workflow/paService/getWorkflowRequestLogs?requestId=${encodeURIComponent(reqId)}`,
      userId: params.userId,
      haflowUserId: params.actorId,
    });
    const latencyMs = Math.max(1, Date.now() - started);
    if (!res.ok) {
      return {
        ok: false,
        mode: res.mode,
        httpStatus: res.httpStatus,
        latencyMs,
        missingItems: res.missingItems,
        logs: [],
        message: res.errorMessage || '查询泛微 E9 审批流转意见失败',
      };
    }

    const root = (res.data && typeof res.data === 'object' ? res.data : {}) as Record<string, unknown>;
    const rawLogs: Array<Record<string, unknown>> = Array.isArray(root.data)
      ? (root.data as Array<Record<string, unknown>>)
      : Array.isArray(root.logs)
        ? (root.logs as Array<Record<string, unknown>>)
        : [];
    const logs: WeaverWorkflowRequestLog[] = rawLogs.slice(0, 200).map((entry) => ({
      logId: String(entry.logId ?? entry.logid ?? '').trim() || undefined,
      nodeId: String(entry.nodeId ?? entry.nodeid ?? '').trim() || undefined,
      nodeName: String(entry.nodeName ?? entry.nodename ?? '').trim() || undefined,
      operatorId: String(entry.operatorId ?? entry.operator ?? '').trim() || undefined,
      operatorName: String(entry.operatorName ?? entry.operatorname ?? '').trim() || undefined,
      operatorDept: String(entry.operatorDept ?? entry.deptName ?? '').trim() || undefined,
      operateType: String(entry.operateType ?? entry.logtype ?? '').trim() || undefined,
      operateTime: String(entry.operateTime ?? entry.operatedate ?? '').trim() || undefined,
      remark: String(entry.remark ?? entry.opinion ?? '').trim() || undefined,
      receivedPersons: String(entry.receivedPersons ?? entry.receivedpersons ?? '').trim() || undefined,
    }));

    return {
      ok: true,
      mode: 'live_http',
      httpStatus: res.httpStatus,
      latencyMs,
      logs,
      message: `已获取流程 ${reqId} 的 ${logs.length} 条审批流转意见记录。`,
    };
  }

  public async probeAttachments(params: {
    fileIds: string[];
    userId?: string;
    actorId: string;
    actorName: string;
  }): Promise<WeaverAttachmentProbeResult> {
    const started = Date.now();
    const cleanedIds = Array.from(
      new Set((params.fileIds || []).map((id) => String(id || '').trim()).filter(isSafeFileId))
    ).slice(0, 20);
    if (cleanedIds.length === 0) {
      return {
        ok: false,
        mode: 'remote_error',
        latencyMs: 1,
        items: [],
        message: '请至少提供一个合法的泛微附件 fileId',
      };
    }

    const authRes = await this.buildAuthenticatedHeaders({
      userId: params.userId,
      haflowUserId: params.actorId,
    });
    if (!authRes.ok || !authRes.headers || !authRes.apiBaseUrl) {
      return {
        ok: false,
        mode: authRes.mode,
        latencyMs: Math.max(1, Date.now() - started),
        missingItems: authRes.missingItems,
        items: cleanedIds.map((fileId) => ({
          fileId,
          status: 'unverified',
          reason: authRes.message,
        })),
        message: authRes.message,
      };
    }

    const resolvedUser = this.resolveEffectiveWeaverUserId({
      explicitUserId: params.userId,
      haflowUserId: params.actorId,
    });
    const belongToQuery =
      resolvedUser.ok && resolvedUser.userId && resolvedUser.source !== 'default'
        ? `&f_weaver_belongto_userid=${encodeURIComponent(resolvedUser.userId)}`
        : '';

    const items: WeaverAttachmentProbeItem[] = [];
    for (const fileId of cleanedIds) {
      const targetUrl = `${authRes.apiBaseUrl}/weaver/weaver.file.FileDownload?fileid=${encodeURIComponent(fileId)}${belongToQuery}`;
      const urlCheck = evaluateOutboundUrlPolicy(targetUrl, parseIntranetAllowlist());
      if (!urlCheck.allowed) {
        items.push({ fileId, status: 'unverified', reason: `出站 URL 安全策略已拦截：${urlCheck.reason}` });
        continue;
      }
      try {
        let probeMethod: 'HEAD' | 'GET_RANGE' = 'HEAD';
        let resp: Response;
        try {
          resp = await this.fetchImpl(targetUrl, {
            method: 'HEAD',
            headers: authRes.headers,
            redirect: 'manual',
            signal: AbortSignal.timeout(8000),
          });
          if (resp.status === 405 || resp.status === 501) {
            probeMethod = 'GET_RANGE';
            resp = await this.fetchImpl(targetUrl, {
              method: 'GET',
              headers: { ...authRes.headers, Range: 'bytes=0-0' },
              redirect: 'manual',
              signal: AbortSignal.timeout(8000),
            });
          }
        } catch (headErr) {
          const msg = headErr instanceof Error ? headErr.message : String(headErr);
          if (/method|head|405|501/i.test(msg)) {
            probeMethod = 'GET_RANGE';
            resp = await this.fetchImpl(targetUrl, {
              method: 'GET',
              headers: { ...authRes.headers, Range: 'bytes=0-0' },
              redirect: 'manual',
              signal: AbortSignal.timeout(8000),
            });
          } else {
            throw headErr;
          }
        }

        // Release response body promptly when using Range GET fallback
        if (probeMethod === 'GET_RANGE' && resp.body && typeof resp.body.cancel === 'function') {
          try {
            await resp.body.cancel();
          } catch {
            // ignore cancellation errors
          }
        }

        const contentType = String(resp.headers.get('content-type') || '').toLowerCase();
        const contentRange = String(resp.headers.get('content-range') || '');
        const rangeTotalMatch = contentRange.match(/\/(\d+)\s*$/);
        const contentLengthRaw = rangeTotalMatch
          ? Number(rangeTotalMatch[1])
          : Number(resp.headers.get('content-length'));
        const contentLength = Number.isFinite(contentLengthRaw) && contentLengthRaw >= 0 ? contentLengthRaw : undefined;
        const fileName = parseContentDispositionFilename(resp.headers.get('content-disposition'));
        const isReadableStatus = resp.status === 206 || resp.ok;

        if (resp.status === 404) {
          items.push({ fileId, status: 'missing', httpStatus: 404, probeMethod, reason: '泛微返回 404，附件不存在或已删除' });
        } else if (resp.status === 401 || resp.status === 403 || (resp.status >= 300 && resp.status < 400)) {
          items.push({
            fileId,
            status: 'unverified',
            httpStatus: resp.status,
            probeMethod,
            reason: `附件鉴权未通过或发生登录重定向（HTTP ${resp.status}），无法确认是否存在或无权读取（部分老版本需改走 DOC API 或配置免登放行）`,
          });
        } else if (isReadableStatus && !contentType.includes('text/html')) {
          items.push({
            fileId,
            status: 'accessible',
            httpStatus: resp.status,
            probeMethod,
            contentType: contentType || 'application/octet-stream',
            contentLength,
            fileName,
            proxyPath: `/api/connectors/weaver-oa/attachments/${encodeURIComponent(fileId)}/download`,
          });
        } else if (isReadableStatus && contentType.includes('text/html')) {
          items.push({
            fileId,
            status: 'unverified',
            httpStatus: resp.status,
            probeMethod,
            contentType,
            reason: '泛微返回了 HTML 页面（疑似登录页或错误页），按未核验处理',
          });
        } else {
          items.push({
            fileId,
            status: 'unverified',
            httpStatus: resp.status,
            probeMethod,
            reason: `泛微附件探测返回 HTTP ${resp.status}，无法确认可读性`,
          });
        }
      } catch (err) {
        items.push({
          fileId,
          status: 'unverified',
          reason: `连接泛微附件接口失败：${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }

    const accessibleCount = items.filter((i) => i.status === 'accessible').length;
    const missingCount = items.filter((i) => i.status === 'missing').length;
    const unverifiedCount = items.filter((i) => i.status === 'unverified').length;

    return {
      ok: true,
      mode: 'live_http',
      latencyMs: Math.max(1, Date.now() - started),
      items,
      message: `已完成 ${items.length} 个泛微附件探测：可访问 ${accessibleCount} 个，确认缺失 ${missingCount} 个，未核验 ${unverifiedCount} 个。`,
    };
  }

  public async downloadAttachment(params: {
    fileId: string;
    userId?: string;
    actorId: string;
    actorName: string;
  }): Promise<
    | { ok: true; contentType: string; fileName: string; body: Buffer; contentVersion?: string }
    | { ok: false; status: number; mode: 'external_env_required' | 'url_blocked' | 'disabled' | 'remote_error'; message: string }
  > {
    const fileId = String(params.fileId || '').trim();
    if (!isSafeFileId(fileId)) {
      return { ok: false, status: 400, mode: 'remote_error', message: '非法的泛微附件 fileId' };
    }
    const authRes = await this.buildAuthenticatedHeaders({
      userId: params.userId,
      haflowUserId: params.actorId,
    });
    if (!authRes.ok || !authRes.headers || !authRes.apiBaseUrl) {
      return {
        ok: false,
        status: authRes.mode === 'external_env_required' ? 503 : 400,
        mode: authRes.mode === 'live_http' ? 'remote_error' : authRes.mode,
        message: authRes.message,
      };
    }

    const belongToParam = authRes.userId ? `&f_weaver_belongto_userid=${encodeURIComponent(authRes.userId)}` : '';
    const targetUrl = `${authRes.apiBaseUrl}/weaver/weaver.file.FileDownload?fileid=${encodeURIComponent(fileId)}${belongToParam}`;
    const urlCheck = evaluateOutboundUrlPolicy(targetUrl, parseIntranetAllowlist());
    if (!urlCheck.allowed) {
      return { ok: false, status: 400, mode: 'url_blocked', message: `出站 URL 安全策略已拦截：${urlCheck.reason}` };
    }

    try {
      const resp = await this.fetchImpl(targetUrl, {
        method: 'GET',
        headers: authRes.headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(15000),
      });
      const contentType = String(resp.headers.get('content-type') || 'application/octet-stream');
      if (resp.status === 404) {
        return { ok: false, status: 404, mode: 'remote_error', message: '泛微附件不存在或已删除' };
      }
      if (resp.status === 401 || resp.status === 403 || (resp.status >= 300 && resp.status < 400)) {
        return { ok: false, status: 403, mode: 'remote_error', message: '无权读取该泛微附件或登录态失效' };
      }
      if (!resp.ok) {
        return { ok: false, status: 502, mode: 'remote_error', message: `泛微附件下载失败 HTTP ${resp.status}` };
      }
      if (contentType.toLowerCase().includes('text/html')) {
        return { ok: false, status: 502, mode: 'remote_error', message: '泛微返回 HTML 页面而非文件流，拒绝透传' };
      }
      const maxBytes = MAX_DOCUMENT_BYTES;
      const arrBuf = await resp.arrayBuffer();
      if (arrBuf.byteLength > maxBytes) {
        return { ok: false, status: 413, mode: 'remote_error', message: `附件超过单文件 ${Math.round(maxBytes / (1024 * 1024))}MB 统一代理与解析上限，请回泛微原单下载` };
      }
      const fileName = sanitizeDownloadFilename(
        parseContentDispositionFilename(resp.headers.get('content-disposition')) || '',
        fileId
      );
      this.security.recordAudit({
        actorType: 'human',
        actorId: params.actorId,
        actorName: params.actorName,
        category: '系统集成',
        entityType: 'Source',
        entityId: 'src-weaver-oa',
        action: '经代理只读查看泛微 E9 附件',
        result: '成功',
        detail: `fileId=${fileId}，fileName=${fileName}，bytes=${arrBuf.byteLength}。`,
      });
      const contentVersionRaw = resp.headers.get('etag') || resp.headers.get('x-content-version') || '';
      const contentVersion = contentVersionRaw.trim() || undefined;
      return {
        ok: true,
        contentType,
        fileName,
        body: Buffer.from(arrBuf),
        ...(contentVersion ? { contentVersion } : {}),
      };
    } catch (err) {
      return {
        ok: false,
        status: 502,
        mode: 'remote_error',
        message: `下载泛微附件失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  public async syncOrgUsers(params: {
    pageNo?: number;
    pageSize?: number;
    userId?: string;
    actorId: string;
    actorName: string;
  }): Promise<WeaverOrgSyncResult> {
    const started = Date.now();
    const pageNo = Math.min(100, Math.max(1, Math.round(Number(params.pageNo) || 1)));
    const pageSize = Math.min(200, Math.max(1, Math.round(Number(params.pageSize) || 50)));
    const res = await this.callWeaverApi({
      method: 'POST',
      pathWithQuery: '/api/hrm/resful/getHrmResource',
      formBody: { curpage: String(pageNo), pagesize: String(pageSize) },
      userId: params.userId,
      haflowUserId: params.actorId,
    });
    const latencyMs = Math.max(1, Date.now() - started);
    if (!res.ok) {
      return {
        ok: false,
        mode: res.mode,
        httpStatus: res.httpStatus,
        latencyMs,
        missingItems: res.missingItems,
        users: [],
        matchedMappingCount: 0,
        message: `${res.errorMessage || '同步泛微 E9 组织人员失败'}（提示：/api/hrm/resful/getHrmResource 为可选探测接口，非所有 E9 补丁版自带；若返回 404/401 请改用第 2 步「CSV / Excel 批量导入」兜底，或按客户现场对接 HrmService WebService / ESB。）`,
      };
    }
    const root = (res.data && typeof res.data === 'object' ? res.data : {}) as Record<string, unknown>;
    const rawList: Array<Record<string, unknown>> = Array.isArray(root.data)
      ? (root.data as Array<Record<string, unknown>>)
      : Array.isArray(root.dataList)
        ? (root.dataList as Array<Record<string, unknown>>)
        : [];
    const users: WeaverOrgUserRecord[] = rawList
      .map((u) => ({
        e9UserId: String(u.id ?? u.userId ?? u.userid ?? '').trim(),
        workcode: String(u.workcode ?? u.jobNumber ?? '').trim() || undefined,
        loginId: String(u.loginid ?? u.loginId ?? '').trim() || undefined,
        name: String(u.lastname ?? u.name ?? u.userName ?? '').trim() || '未命名员工',
        departmentName: String(u.departmentname ?? u.departmentName ?? '').trim() || undefined,
        email: String(u.email ?? '').trim() || undefined,
        mobile: String(u.mobile ?? '').trim() || undefined,
        status: String(u.status ?? '').trim() || undefined,
      }))
      .filter((u) => Boolean(u.e9UserId));

    const mappings = this.db.listWeaverUserMappings();
    let matchedMappingCount = 0;
    for (const u of users) {
      const m = mappings.find(
        (x) =>
          x.e9UserId === u.e9UserId ||
          (u.workcode && x.e9Workcode === u.workcode) ||
          (u.loginId && x.e9LoginId.toLowerCase() === u.loginId.toLowerCase())
      );
      if (m) matchedMappingCount += 1;
    }

    return {
      ok: true,
      mode: 'live_http',
      httpStatus: res.httpStatus,
      latencyMs,
      users,
      matchedMappingCount,
      message: `已获取泛微 E9 人员 ${users.length} 名，其中命中本地映射 ${matchedMappingCount} 名。`,
    };
  }

  /**
   * Human-confirmed-only controlled workflow action gateway.
   * Strictly rejects autonomous execution unless humanConfirmed === true
   * OR backed by a formal UnifiedElectronicFence-verified delegation grant proof.
   */
  public async executeControlledWorkflowAction(params: {
    action: 'submit' | 'reject';
    requestId: string;
    remark: string;
    humanConfirmed: boolean;
    delegation?: {
      delegatedApproved: true;
      grantId: string;
      fenceLogId: string;
      grantorUserId: string;
    };
    userId?: string;
    actorId: string;
    actorName: string;
  }): Promise<WeaverApiCallResult> {
    const hasDelegationProof = Boolean(
      params.delegation &&
        params.delegation.delegatedApproved === true &&
        params.delegation.grantId &&
        params.delegation.fenceLogId &&
        params.delegation.grantorUserId === params.actorId
    );
    if (params.humanConfirmed !== true && !hasDelegationProof) {
      return {
        ok: false,
        mode: 'remote_error',
        latencyMs: 1,
        errorMessage: '安全门禁拦截：泛微 E9 提交/退回操作必须经人工显式确认（humanConfirmed=true）或持有通过电子围栏核验的正式代理授权书，严禁无授权自动执行',
      };
    }
    const reqId = String(params.requestId || '').trim();
    if (!reqId || !isSafeFileId(reqId)) {
      return {
        ok: false,
        mode: 'remote_error',
        latencyMs: 1,
        errorMessage: '请输入合法的泛微流程请求 ID（requestId）',
      };
    }
    const endpoint =
      params.action === 'reject'
        ? '/api/workflow/paService/rejectRequest'
        : '/api/workflow/paService/submitRequest';
    const res = await this.callWeaverApi({
      method: 'POST',
      pathWithQuery: endpoint,
      ...this.buildPaServiceBody({
        requestId: reqId,
        remark: String(params.remark || '').slice(0, 2000),
      }),
      userId: params.userId,
      haflowUserId: params.actorId,
    });
    const isDelegated = hasDelegationProof && params.humanConfirmed !== true;
    this.security.recordAudit({
      actorType: isDelegated ? 'agent' : 'human',
      actorId: isDelegated ? `personal-approval-agent:${params.actorId}` : params.actorId,
      actorName: isDelegated ? `授权审批代理（代 ${params.actorName}）` : params.actorName,
      category: '系统集成',
      entityType: 'Source',
      entityId: 'src-weaver-oa',
      action: isDelegated
        ? params.action === 'reject'
          ? '授权代理退回泛微 E9 流程'
          : '授权代理提交泛微 E9 流程'
        : params.action === 'reject'
          ? '人工确认退回泛微 E9 流程'
          : '人工确认提交泛微 E9 流程',
      result: res.ok ? '成功' : '失败',
      detail: `requestId=${reqId}，mode=${res.mode}${
        isDelegated && params.delegation
          ? `，grantId=${params.delegation.grantId}，fenceLogId=${params.delegation.fenceLogId}`
          : ''
      }，${res.ok ? '已发送至泛微 E9' : res.errorMessage || '调用失败'}`,
    });
    return res;
  }

  /**
   * Verifies a signed server-to-server inbound Weaver E9 SSO assertion and resolves
   * the mapped active HAFlow user. Rejects stale timestamps, replayed nonces, and unmapped users.
   */
  public verifyInboundSsoAssertion(payload: {
    workcode?: string;
    loginId?: string;
    e9UserId?: string;
    timestamp?: string | number;
    nonce?: string;
    signature?: string;
  }):
    | { ok: true; haflowUserId: string; e9UserId: string; mappingSource: string }
    | { ok: false; status: number; code: string; error: string } {
    const secret = readConfiguredSecret('WEAVER_SSO_SHARED_SECRET');
    if (!secret) {
      return {
        ok: false,
        status: 503,
        code: 'WEAVER_SSO_NOT_CONFIGURED',
        error: '泛微 E9 入站 SSO 未配置：请在服务端设置 WEAVER_SSO_SHARED_SECRET',
      };
    }
    const tsRaw = String(payload.timestamp ?? '').trim();
    const nonce = String(payload.nonce ?? '').trim();
    const sig = String(payload.signature ?? '').trim();
    const e9UserId = String(payload.e9UserId ?? '').trim();
    const workcode = String(payload.workcode ?? '').trim();
    const loginId = String(payload.loginId ?? '').trim();
    if (!tsRaw || !nonce || !sig || (!e9UserId && !workcode && !loginId)) {
      return {
        ok: false,
        status: 400,
        code: 'WEAVER_SSO_INVALID_PAYLOAD',
        error: 'SSO 断言缺少必要字段（e9UserId/workcode/loginId、timestamp、nonce、signature）',
      };
    }
    const tsNum = Number(tsRaw);
    const tsMs = tsNum > 1e12 ? tsNum : tsNum * 1000;
    if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 5 * 60 * 1000) {
      return {
        ok: false,
        status: 401,
        code: 'WEAVER_SSO_TIMESTAMP_EXPIRED',
        error: 'SSO 断言时间戳超出 ±5 分钟有效窗口',
      };
    }

    const canonical = `${e9UserId}|${workcode}|${loginId}|${tsRaw}|${nonce}`;
    const expected = crypto.createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
    const actualBuf = Buffer.from(sig.toLowerCase(), 'utf8');
    const expectedBuf = Buffer.from(expected.toLowerCase(), 'utf8');
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      return {
        ok: false,
        status: 401,
        code: 'WEAVER_SSO_SIGNATURE_INVALID',
        error: 'SSO 断言签名校验失败',
      };
    }

    const nonceHash = crypto.createHash('sha256').update(`sso:${nonce}:${sig.toLowerCase()}`, 'utf8').digest('hex');
    if (!this.db.consumeWeaverWebhookNonce(nonceHash, 'weaver-sso', 10 * 60 * 1000)) {
      return {
        ok: false,
        status: 401,
        code: 'WEAVER_SSO_REPLAY_DETECTED',
        error: '检测到重放的 SSO 断言 nonce',
      };
    }

    const mapping = this.db.findWeaverUserMappingByE9Identity({ e9UserId, workcode, loginId });
    if (!mapping) {
      return {
        ok: false,
        status: 403,
        code: 'WEAVER_USER_NOT_MAPPED',
        error: '该泛微 E9 账号尚未在 HAFlow 绑定有效用户映射（拒绝自动创建高权限账号）',
      };
    }

    return {
      ok: true,
      haflowUserId: mapping.haflowUserId,
      e9UserId: mapping.e9UserId,
      mappingSource: e9UserId ? 'e9UserId' : workcode ? 'workcode' : 'loginId',
    };
  }
}
