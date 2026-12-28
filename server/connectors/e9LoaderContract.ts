/**
 * Unified single-version thin loader & postMessage v2 protocol contract for Weaver Ecology 9 (E9).
 *
 * Security & Governance Guarantees (Round 7 / loader v2.1.0 / rev 2026-12-e9-r7):
 * - Loader contains ONLY minimal connection/display configuration (NO field mappings, NO rules,
 *   NO secrets, NO graylist workflow/user lists, NO full-page DOM scan, NO visual picker).
 * - Zero business write actions: strictly read-only advisory + explicit human-clicked comment draft fill.
 * - postMessage v2 validates exact origin, source window, message type, protocolVersion, and correlationId.
 * - Mandatory capability negotiation: embed card downgrades un-upgraded loaders (v1 / 062e8ef4 / 3b539cc2)
 *   to read-only suggestion + manual copy BEFORE sending any write command.
 * - Zero DOM fallback for comment draft write or read-back: authoritative WfForm model read-back only.
 * - Exact overwrite challenge binding in host memory only (no original comment text logged or sent to server).
 * - Note on target E9 patch compatibility: global mounting (`WfForm` availability across E9 patches)
 *   must be verified on the customer's exact patch build (`外部环境待验证` until site check passes).
 */

export const E9_LOADER_VERSION = '2.1.0';
export const E9_PROTOCOL_VERSION = '2.0';
export const E9_PROTOCOL_REVISION = '2026-12-e9-r7';
export const E9_REQUIRED_BACKFILL_CAPABILITIES = [
  'page_state_reread',
  'overwrite_baseline_match',
  'authoritative_wfform_readback',
  'receipt_attempt_binding',
] as const;
export const E9_MAX_OPINION_LENGTH = 4000;
export type E9BackfillCapability = (typeof E9_REQUIRED_BACKFILL_CAPABILITIES)[number];

export type E9BridgeMode = 'iframe_drawer' | 'side_by_side';

export type E9PageFieldStateStatus = 'value' | 'empty' | 'missing' | 'read_error' | 'hidden';

export interface E9PageBaselineMainField {
  semanticKey: string;
  physicalFieldId: string;
  unit?: 'yuan' | 'wan' | 'unknown';
  status: E9PageFieldStateStatus;
  value: string;
}

export interface E9PageBaselineDetailRow {
  semanticKey: string;
  physicalFieldId: string;
  tableMark: string;
  rowIndex: string;
  unit?: 'yuan' | 'wan' | 'unknown';
  status: E9PageFieldStateStatus;
  value: string;
}

export interface E9PageBaselineAttachmentRef {
  semanticKey: string;
  physicalFieldId: string;
  fileId: string;
}

export interface E9PageBaselinePayload {
  main: E9PageBaselineMainField[];
  details: E9PageBaselineDetailRow[];
  attachments: E9PageBaselineAttachmentRef[];
  truncated?: boolean;
  readErrorCount?: number;
}

export interface E9LoaderConfig {
  enabled: boolean;
  haflowBaseUrl: string;
  trustedOrigins: string[];
  bridgeMode: E9BridgeMode;
  drawerWidth: number;
  defaultTab: 'approval' | 'docstudio';
  autoOpen: boolean;
  mobileAdaptive: boolean;
  ssoProviderUrl?: string;
}

export interface E9PostMessageEnvelope<T = Record<string, unknown>> {
  type: string;
  protocolVersion: string;
  correlationId: string;
  payload: T;
}

export interface E9MinimalLocator {
  requestId: string;
  workflowId: string;
  nodeId: string;
  formId: string;
  isBill: string;
  oaOrigin: string;
  pageHref?: string;
  commentWritableHint?: boolean;
}

export interface E9AllowedFieldPlanEntry {
  semanticKey: string;
  physicalFieldId: string;
  source: string;
  tableMark?: string;
  unit?: 'yuan' | 'wan' | 'unknown';
}

/**
 * Pure-JS SHA-256 (UTF-8) returning 64 lowercase hex chars.
 * Shared verbatim with the generated browser loader so synchronous pre-write checks
 * never depend on async SubtleCrypto or non-HTTPS origins.
 */
export function computeSha256Hex(input: string): string {
  const s = String(input ?? '');
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i += 1) {
    let code = s.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i += 1;
      }
    }
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  bytes.push((highBits >>> 24) & 0xff, (highBits >>> 16) & 0xff, (highBits >>> 8) & 0xff, highBits & 0xff);
  bytes.push((lowBits >>> 24) & 0xff, (lowBits >>> 16) & 0xff, (lowBits >>> 8) & 0xff, lowBits & 0xff);

  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const ror = (v: number, n: number) => (v >>> n) | (v << (32 - n));
  const w = new Array<number>(64);
  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      const idx = offset + i * 4;
      w[i] = ((bytes[idx] << 24) | (bytes[idx + 1] << 16) | (bytes[idx + 2] << 8) | bytes[idx + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = ror(w[i - 15], 7) ^ ror(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = ror(w[i - 2], 17) ^ ror(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = ror(e, 6) ^ ror(e, 11) ^ ror(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = ror(a, 2) ^ ror(a, 13) ^ ror(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => x.toString(16).padStart(8, '0')).join('');
}

/**
 * Normalizes ONLY line endings (\r\n / \r -> \n) and outer whitespace.
 * Preserves internal spacing, punctuation, case, and Unicode characters verbatim.
 */
export function normalizeOpinionText(raw: unknown): string {
  return String(raw ?? '').replace(/\r\n?/g, '\n').trim();
}

export function normalizePageValueForBaseline(raw: unknown, unit?: 'yuan' | 'wan' | 'unknown'): string {
  const s = String(raw ?? '').replace(/\r\n?/g, '\n').trim();
  if (unit === 'yuan' || unit === 'wan') {
    const cleaned = s.replace(/[,，￥¥\s]/g, '').replace(/(万元|万|元)$/, '');
    if (/^[+-]?\d+(?:\.\d+)?$/.test(cleaned)) {
      const sign = cleaned.startsWith('-') ? '-' : '';
      const unsigned = cleaned.replace(/^[+-]/, '');
      const parts = unsigned.split('.');
      const intPart = parts[0] || '0';
      const fracPart = parts[1] || '';
      const shift = unit === 'wan' ? 6 : 2;
      const paddedFrac = (fracPart + '0000000').slice(0, shift);
      const extraFrac = fracPart.slice(shift);
      if (/^0*$/.test(extraFrac)) {
        const combined = (intPart + paddedFrac).replace(/^0+(?=\d)/, '') || '0';
        return `fen:${sign && combined !== '0' ? sign : ''}${combined}`;
      }
      return `dec:${sign}${intPart}.${fracPart.replace(/0+$/, '') || '0'}`;
    }
  }
  return `str:${s}`;
}

export function computeE9PageBaselineHash(baseline: E9PageBaselinePayload | null | undefined): string {
  const safe = baseline || { main: [], details: [], attachments: [] };
  const main = (Array.isArray(safe.main) ? safe.main : [])
    .map((m) => ({
      s: String(m.semanticKey || '').trim(),
      p: String(m.physicalFieldId || '').trim(),
      st: String(m.status || 'missing').trim(),
      v: m.status === 'value' ? normalizePageValueForBaseline(m.value, m.unit) : '',
    }))
    .sort((a, b) => `${a.s}:${a.p}`.localeCompare(`${b.s}:${b.p}`));
  const details = (Array.isArray(safe.details) ? safe.details : [])
    .map((d) => ({
      s: String(d.semanticKey || '').trim(),
      p: String(d.physicalFieldId || '').trim(),
      t: String(d.tableMark || '').trim(),
      r: String(d.rowIndex || '').trim(),
      st: String(d.status || 'missing').trim(),
      v: d.status === 'value' ? normalizePageValueForBaseline(d.value, d.unit) : '',
    }))
    .sort((a, b) => `${a.s}:${a.t}:${a.r}:${a.p}`.localeCompare(`${b.s}:${b.t}:${b.r}:${b.p}`));
  const attachments = (Array.isArray(safe.attachments) ? safe.attachments : [])
    .map((a) => ({
      s: String(a.semanticKey || '').trim(),
      p: String(a.physicalFieldId || '').trim(),
      f: String(a.fileId || '').trim(),
    }))
    .sort((a, b) => `${a.s}:${a.p}:${a.f}`.localeCompare(`${b.s}:${b.p}:${b.f}`));
  return computeSha256Hex(
    JSON.stringify({
      main,
      details,
      attachments,
      truncated: Boolean(safe.truncated),
      readErrorCount: Number(safe.readErrorCount || 0),
    })
  ).slice(0, 32);
}

export function hasRequiredE9BackfillCapabilities(caps: unknown): boolean {
  if (!Array.isArray(caps)) return false;
  const set = new Set(caps.map((c) => String(c || '').trim()));
  return E9_REQUIRED_BACKFILL_CAPABILITIES.every((req) => set.has(req));
}

export function isValidE9Envelope(data: unknown, expectedType?: string): data is E9PostMessageEnvelope {
  if (!data || typeof data !== 'object') return false;
  const obj = data as Record<string, unknown>;
  if (typeof obj.type !== 'string' || !obj.type.startsWith('haflow:')) return false;
  if (expectedType && obj.type !== expectedType) return false;
  if (obj.protocolVersion !== E9_PROTOCOL_VERSION) return false;
  if (typeof obj.correlationId !== 'string' || obj.correlationId.trim().length < 4 || obj.correlationId.length > 128) {
    return false;
  }
  if (obj.payload !== undefined && (typeof obj.payload !== 'object' || obj.payload === null)) return false;
  return true;
}

export function sanitizeOriginForAllowlist(rawUrl: string): string | null {
  const s = String(rawUrl || '').trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

export function safeJsonForInlineScript(val: unknown): string {
  return JSON.stringify(val, null, 2)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function buildE9InstallAndDisableGuide(haflowBaseUrl: string): {
  installSteps: string[];
  disableSteps: string[];
  patchHonestyNote: string;
} {
  const safeBase = sanitizeOriginForAllowlist(haflowBaseUrl) || 'https://haflow.example.com';
  return {
    installSteps: [
      `IT 管理员在泛微 E9「Ecode 开发平台」新建或一次性升级唯一全局入口脚本至 v${E9_LOADER_VERSION}（协议修订 ${E9_PROTOCOL_REVISION}），粘贴下方极简加载器。`,
      `确认加载器内 HAFlow 地址为 ${safeBase}，且受信任来源仅包含客户 E9 正式访问域名（禁止填写通配符 *）。`,
      '如需单点登录桥接，由 IT 在统一认证/Ecode 中配置标准 SSO 地址（加载器不保存任何密钥或令牌）。',
      '升级后保存并发布一次即可；旧版加载器（v1 / 2.0.0）在升级前会自动降级为只读建议 + 人工复制，绝不伪造回填采纳；后续新增或变更流程仍无需重发 Ecode。',
    ],
    disableSteps: [
      '应急秒停（推荐）：在 HAFlow「实施工作台」点击顶部「全局紧急停用」，服务端立即停止下发全部运行配置，无需登录 E9。',
      '物理卸载/禁用：将 E9 Ecode 中唯一加载器的 CONFIG.ENABLED 设为 false 并保存，或直接停用该 Ecode 脚本节点，刷新页面后无残余按钮与抽屉。',
    ],
    patchHonestyNote:
      '兼容性说明：当前工程基于标准 E9 WfForm API（getBaseInfo/getFieldValue/changeFieldValue 等）编写；目标客户具体 E9 补丁版本的全局挂载行为、异步模型同步耗时与部分私有 API 返回结构须在现场完成冒烟核验（未核验前视为外部环境待验证）。',
  };
}

/**
 * Generates the ONE canonical thin E9 loader script (v2.1.0, rev 2026-12-e9-r7).
 * Intentionally omits: field mappings, business rules, graylist workflow/user lists, secrets, DOM scanning, DOM fallback writes.
 */
export function generateThinE9LoaderScript(params: {
  haflowBaseUrl: string;
  trustedOrigins?: string[];
  bridgeMode?: E9BridgeMode;
  drawerWidth?: number;
  defaultTab?: 'approval' | 'docstudio';
  autoOpen?: boolean;
  mobileAdaptive?: boolean;
  ssoProviderUrl?: string;
}): string {
  const safeBase = sanitizeOriginForAllowlist(params.haflowBaseUrl) || 'https://haflow.example.com';
  const trustedSet = new Set<string>([safeBase]);
  for (const o of params.trustedOrigins || []) {
    const clean = sanitizeOriginForAllowlist(o);
    if (clean) trustedSet.add(clean);
  }
  const rawSsoUrl = String(params.ssoProviderUrl || '').trim();
  const isSafeRelativeSso =
    rawSsoUrl.startsWith('/') &&
    !rawSsoUrl.startsWith('//') &&
    !/[\s<>"'`\\]/.test(rawSsoUrl);
  const ssoUrl = isSafeRelativeSso || sanitizeOriginForAllowlist(rawSsoUrl) ? rawSsoUrl : '';

  const loaderConfig = {
    ENABLED: true,
    LOADER_VERSION: E9_LOADER_VERSION,
    PROTOCOL_VERSION: E9_PROTOCOL_VERSION,
    PROTOCOL_REVISION: E9_PROTOCOL_REVISION,
    CAPABILITIES: Array.from(E9_REQUIRED_BACKFILL_CAPABILITIES),
    HAFLOW_BASE_URL: safeBase,
    TRUSTED_ORIGINS: Array.from(trustedSet),
    BRIDGE_MODE: params.bridgeMode === 'side_by_side' ? 'side_by_side' : 'iframe_drawer',
    DRAWER_WIDTH: Math.max(360, Math.min(560, Number(params.drawerWidth) || 440)),
    DEFAULT_TAB: params.defaultTab === 'docstudio' ? 'docstudio' : 'approval',
    AUTO_OPEN: Boolean(params.autoOpen),
    MOBILE_ADAPTIVE: params.mobileAdaptive !== false,
    SSO_PROVIDER_URL: ssoUrl,
    MAX_OPINION_LENGTH: E9_MAX_OPINION_LENGTH,
  };

  return `/**
 * HAFlow × 泛微 E9 统一单版本极简加载器 v${E9_LOADER_VERSION}（协议 v${E9_PROTOCOL_VERSION} / 修订 ${E9_PROTOCOL_REVISION}）
 * 地址：${safeBase}
 * 设计原则：
 *   1. 本脚本仅保存连接地址、受信任来源、桥接模式、协议修订与能力声明；不包含任何字段映射、规则、灰度名单或密钥。
 *   2. 每次打开流程页时，仅上报最小定位信息（requestId/workflowId/nodeId/formId），由服务端校验灰度并下发允许读取的字段清单。
 *   3. 仅通过 WfForm 读取服务端明确授权的主表与明细字段，禁止全页 DOM 扫描或读取隐藏敏感字段；写前同步重读基线。
 *   4. 严格只读辅助：绝不调用审批同意、退回、提交、付款等业务写接口；仅在人工明确点击后通过 WfForm 回填意见草稿并严格回读验证，禁止 DOM textarea 兜底。
 *   5. 覆盖确认严格绑定宿主内存原文与 SHA-256 指纹（不上传原文、不落日志），任一改动均立即作废并要求重新确认。
 *   6. 停用方式：在 HAFlow 控制台点击「全局紧急停用」，或将下方 CONFIG.ENABLED 改为 false 并保存。
 * 兼容性说明：目标 E9 补丁版本的 WfForm 全局挂载行为需在客户现场核验（外部环境待验证）。
 */
(function () {
  'use strict';
  if (window.__HAFLOW_E9_LOADER_V2_MOUNTED__) return;

  var CONFIG = ${safeJsonForInlineScript(loaderConfig)};
  if (!CONFIG.ENABLED) return;

  var parsedBase;
  try {
    parsedBase = new URL(CONFIG.HAFLOW_BASE_URL);
    if (parsedBase.protocol !== 'https:' && parsedBase.protocol !== 'http:') return;
  } catch (_e) {
    return;
  }
  var haflowOrigin = parsedBase.origin;
  var trustedOrigins = {};
  (Array.isArray(CONFIG.TRUSTED_ORIGINS) ? CONFIG.TRUSTED_ORIGINS : [haflowOrigin]).forEach(function (o) {
    try {
      var u = new URL(String(o));
      if (u.protocol === 'https:' || u.protocol === 'http:') trustedOrigins[u.origin] = true;
    } catch (_e) {}
  });
  trustedOrigins[haflowOrigin] = true;
  window.__HAFLOW_E9_LOADER_V2_MOUNTED__ = true;

  var isOpen = Boolean(CONFIG.AUTO_OPEN);
  var activeTab = CONFIG.DEFAULT_TAB === 'docstudio' ? 'docstudio' : 'approval';
  var frameReady = false;
  var currentCorrelationId = '';
  var lastHref = window.location.href;
  var lastLocatorSig = '';
  var activeConfigVersion = '';
  var activeRemarkFieldId = 'remark';
  var activeCommentWritable = false;
  var activeReadPlan = [];
  var pendingOverwrites = {};
  var OVERWRITE_CHALLENGE_TTL_MS = 5 * 60 * 1000;
  var READBACK_RETRY_DELAYS_MS = [0, 100, 250, 450];

  function makeId(prefix) {
    return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }
  function makeCorrelationId() {
    return makeId('e9');
  }
  function clearPendingOverwrites() {
    pendingOverwrites = {};
  }
  function sha256Hex(input) {
    var s = String(input === null || input === undefined ? '' : input);
    var bytes = [];
    for (var i = 0; i < s.length; i += 1) {
      var code = s.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
        var next = s.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
          i += 1;
        }
      }
      if (code < 0x80) bytes.push(code);
      else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
    var bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    var highBits = Math.floor(bitLen / 0x100000000);
    var lowBits = bitLen >>> 0;
    bytes.push((highBits >>> 24) & 0xff, (highBits >>> 16) & 0xff, (highBits >>> 8) & 0xff, highBits & 0xff);
    bytes.push((lowBits >>> 24) & 0xff, (lowBits >>> 16) & 0xff, (lowBits >>> 8) & 0xff, lowBits & 0xff);
    var K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    var h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    var h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    function ror(v, n) { return (v >>> n) | (v << (32 - n)); }
    var w = new Array(64);
    for (var offset = 0; offset < bytes.length; offset += 64) {
      for (var j = 0; j < 16; j += 1) {
        var idx = offset + j * 4;
        w[j] = ((bytes[idx] << 24) | (bytes[idx + 1] << 16) | (bytes[idx + 2] << 8) | bytes[idx + 3]) >>> 0;
      }
      for (var m = 16; m < 64; m += 1) {
        var s0 = ror(w[m - 15], 7) ^ ror(w[m - 15], 18) ^ (w[m - 15] >>> 3);
        var s1 = ror(w[m - 2], 17) ^ ror(w[m - 2], 19) ^ (w[m - 2] >>> 10);
        w[m] = (w[m - 16] + s0 + w[m - 7] + s1) >>> 0;
      }
      var a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (var k = 0; k < 64; k += 1) {
        var S1 = ror(e, 6) ^ ror(e, 11) ^ ror(e, 25);
        var ch = (e & f) ^ (~e & g);
        var temp1 = (h + S1 + ch + K[k] + w[k]) >>> 0;
        var S0 = ror(a, 2) ^ ror(a, 13) ^ ror(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map(function (x) { return ('00000000' + x.toString(16)).slice(-8); }).join('');
  }
  function normalizeOpinionText(raw) {
    return String(raw === null || raw === undefined ? '' : raw).replace(/\\r\\n?/g, '\\n').trim();
  }
  function normalizePageValueForBaseline(raw, unit) {
    var s = normalizeOpinionText(raw);
    if (unit === 'yuan' || unit === 'wan') {
      var cleaned = s.replace(/[,，￥¥\\s]/g, '').replace(/(万元|万|元)$/, '');
      if (/^[+-]?\\d+(?:\\.\\d+)?$/.test(cleaned)) {
        var sign = cleaned.charAt(0) === '-' ? '-' : '';
        var unsigned = cleaned.replace(/^[+-]/, '');
        var parts = unsigned.split('.');
        var intPart = parts[0] || '0';
        var fracPart = parts[1] || '';
        var shift = unit === 'wan' ? 6 : 2;
        var paddedFrac = (fracPart + '0000000').slice(0, shift);
        var extraFrac = fracPart.slice(shift);
        if (/^0*$/.test(extraFrac)) {
          var combined = (intPart + paddedFrac).replace(/^0+(?=\\d)/, '') || '0';
          return 'fen:' + (sign && combined !== '0' ? sign : '') + combined;
        }
        return 'dec:' + sign + intPart + '.' + (fracPart.replace(/0+$/, '') || '0');
      }
    }
    return 'str:' + s;
  }
  function computePageBaselineHash(baseline) {
    var safe = baseline || { main: [], details: [], attachments: [] };
    var main = (Array.isArray(safe.main) ? safe.main : []).map(function (m) {
      return {
        s: String(m.semanticKey || '').trim(),
        p: String(m.physicalFieldId || '').trim(),
        st: String(m.status || 'missing').trim(),
        v: m.status === 'value' ? normalizePageValueForBaseline(m.value, m.unit) : ''
      };
    }).sort(function (a, b) { return (a.s + ':' + a.p).localeCompare(b.s + ':' + b.p); });
    var details = (Array.isArray(safe.details) ? safe.details : []).map(function (d) {
      return {
        s: String(d.semanticKey || '').trim(),
        p: String(d.physicalFieldId || '').trim(),
        t: String(d.tableMark || '').trim(),
        r: String(d.rowIndex || '').trim(),
        st: String(d.status || 'missing').trim(),
        v: d.status === 'value' ? normalizePageValueForBaseline(d.value, d.unit) : ''
      };
    }).sort(function (a, b) { return (a.s + ':' + a.t + ':' + a.r + ':' + a.p).localeCompare(b.s + ':' + b.t + ':' + b.r + ':' + b.p); });
    var attachments = (Array.isArray(safe.attachments) ? safe.attachments : []).map(function (a) {
      return {
        s: String(a.semanticKey || '').trim(),
        p: String(a.physicalFieldId || '').trim(),
        f: String(a.fileId || '').trim()
      };
    }).sort(function (a, b) { return (a.s + ':' + a.p + ':' + a.f).localeCompare(b.s + ':' + b.p + ':' + b.f); });
    return sha256Hex(JSON.stringify({
      main: main,
      details: details,
      attachments: attachments,
      truncated: Boolean(safe.truncated),
      readErrorCount: Number(safe.readErrorCount || 0)
    })).slice(0, 32);
  }
  function getWf() {
    return window.WfForm && typeof window.WfForm === 'object' ? window.WfForm : null;
  }
  function getBaseInfo() {
    var wf = getWf();
    try {
      return wf && typeof wf.getBaseInfo === 'function' ? (wf.getBaseInfo() || null) : null;
    } catch (_e) {
      return null;
    }
  }
  function queryParam(name) {
    try {
      var v = new URLSearchParams(window.location.search).get(name);
      if (v) return v;
      var h = window.location.hash || '';
      var i = h.indexOf('?');
      return i >= 0 ? (new URLSearchParams(h.slice(i + 1)).get(name) || '') : '';
    } catch (_e) {
      return '';
    }
  }
  function readMinimalLocator() {
    var base = getBaseInfo();
    var requestId = String((base && (base.requestid || base.requestId)) || queryParam('requestid') || '').trim();
    var workflowId = String((base && (base.workflowid || base.workflowId)) || queryParam('workflowid') || '').trim();
    var nodeId = String((base && (base.nodeid || base.nodeId)) || queryParam('nodeid') || '').trim();
    var formId = base && (base.formid !== undefined || base.formId !== undefined) ? String(base.formid !== undefined ? base.formid : base.formId).trim() : '';
    var isBill = base && (base.isbill !== undefined || base.isBill !== undefined) ? String(base.isbill !== undefined ? base.isbill : base.isBill).trim() : '';
    var userId = String((base && (base.currentuserid || base.userid)) || '').trim();
    var isViewOnly = Boolean(
      (base && (String(base.nodetype) === '3' || base.readonly === true || base.isview === true || base.isView === '1')) ||
      queryParam('isview') === '1'
    );
    return {
      requestId: requestId,
      workflowId: workflowId,
      nodeId: nodeId,
      formId: formId,
      isBill: isBill,
      userId: userId,
      oaOrigin: window.location.origin,
      commentWritableHint: !isViewOnly,
      hasWfForm: Boolean(getWf()),
      loaderVersion: CONFIG.LOADER_VERSION,
      protocolRevision: CONFIG.PROTOCOL_REVISION,
      capabilities: CONFIG.CAPABILITIES.slice()
    };
  }
  function readSingleWfFieldWithState(fieldId) {
    var wf = getWf();
    var key = String(fieldId || '').trim();
    if (!wf || !key) return { status: 'missing', value: '' };
    try {
      if (typeof wf.getFieldCurViewAttr === 'function') {
        var viewAttr = wf.getFieldCurViewAttr(key);
        if (String(viewAttr) === '4' || String(viewAttr) === 'hidden') return { status: 'hidden', value: '' };
      }
      if (typeof wf.getSelectShowName === 'function') {
        var s = wf.getSelectShowName(key);
        if (s !== null && s !== undefined && String(s).trim() !== '') return { status: 'value', value: String(s).trim() };
      }
      if (typeof wf.getBrowserShowName === 'function') {
        var b = wf.getBrowserShowName(key);
        if (b !== null && b !== undefined && String(b).trim() !== '') return { status: 'value', value: String(b).trim() };
      }
      if (typeof wf.getFieldValue === 'function') {
        var raw = wf.getFieldValue(key);
        if (raw === undefined) return { status: 'missing', value: '' };
        if (raw === null) return { status: 'empty', value: '' };
        var str = normalizeOpinionText(raw);
        return str === '' ? { status: 'empty', value: '' } : { status: 'value', value: str };
      }
      return { status: 'missing', value: '' };
    } catch (_e) {
      return { status: 'read_error', value: '' };
    }
  }
  function readDetailByPlanWithState(entry) {
    var wf = getWf();
    if (!wf || !entry.tableMark || typeof wf.getDetailAllRowIndexStr !== 'function') {
      return { rows: [], baselineRows: [], truncated: false, readErrorCount: 0 };
    }
    var rows = [];
    var baselineRows = [];
    var truncated = false;
    var readErrorCount = 0;
    try {
      var idxStr = String(wf.getDetailAllRowIndexStr(entry.tableMark) || '').trim();
      if (!idxStr) return { rows: rows, baselineRows: baselineRows, truncated: false, readErrorCount: 0 };
      var allIndices = idxStr.split(',').filter(Boolean);
      if (allIndices.length > 30) truncated = true;
      var indices = allIndices.slice(0, 30);
      for (var i = 0; i < indices.length; i += 1) {
        var rIdx = String(indices[i]).trim();
        var st = readSingleWfFieldWithState(entry.physicalFieldId + '_' + rIdx);
        if (st.status === 'read_error') readErrorCount += 1;
        rows.push({ rowIndex: rIdx, fieldId: entry.physicalFieldId, value: st.status === 'value' ? st.value : '', status: st.status });
        baselineRows.push({
          semanticKey: entry.semanticKey,
          physicalFieldId: entry.physicalFieldId,
          tableMark: entry.tableMark,
          rowIndex: rIdx,
          unit: entry.unit || 'unknown',
          status: st.status,
          value: st.status === 'value' ? st.value : ''
        });
      }
    } catch (_e) {
      readErrorCount += 1;
    }
    return { rows: rows, baselineRows: baselineRows, truncated: truncated, readErrorCount: readErrorCount };
  }
  function readAllowedFieldsWithState(plan) {
    var out = {};
    var detailOut = {};
    var attachmentRefs = [];
    var baselineMain = [];
    var baselineDetails = [];
    var baselineAttachments = [];
    var truncated = false;
    var readErrorCount = 0;
    var items = Array.isArray(plan) ? plan : [];
    for (var i = 0; i < items.length; i += 1) {
      var entry = items[i];
      if (!entry || !entry.physicalFieldId || !entry.semanticKey) continue;
      if (entry.source === 'wfform_detail' && entry.tableMark) {
        var dRes = readDetailByPlanWithState(entry);
        if (dRes.truncated) truncated = true;
        readErrorCount += dRes.readErrorCount;
        detailOut[entry.semanticKey] = dRes.rows;
        for (var j = 0; j < dRes.baselineRows.length; j += 1) {
          baselineDetails.push(dRes.baselineRows[j]);
        }
        continue;
      }
      var st = readSingleWfFieldWithState(entry.physicalFieldId);
      if (st.status === 'read_error') readErrorCount += 1;
      if (entry.source === 'attachment_field') {
        if (st.status === 'value' && st.value) {
          var ids = st.value.split(/[\\s,;]+/).filter(function (part) { return /^[A-Za-z0-9_-]{1,64}$/.test(part); });
          for (var k = 0; k < ids.length; k += 1) {
            attachmentRefs.push({ fieldId: entry.physicalFieldId, semanticKey: entry.semanticKey, fileId: ids[k] });
            baselineAttachments.push({ fieldId: entry.physicalFieldId, physicalFieldId: entry.physicalFieldId, semanticKey: entry.semanticKey, fileId: ids[k] });
          }
        }
        baselineMain.push({
          semanticKey: entry.semanticKey,
          physicalFieldId: entry.physicalFieldId,
          unit: entry.unit || 'unknown',
          status: st.status,
          value: st.status === 'value' ? st.value : ''
        });
        continue;
      }
      baselineMain.push({
        semanticKey: entry.semanticKey,
        physicalFieldId: entry.physicalFieldId,
        unit: entry.unit || 'unknown',
        status: st.status,
        value: st.status === 'value' ? st.value : ''
      });
      if (st.status === 'value' && st.value !== '') out[entry.semanticKey] = st.value;
    }
    var pageBaseline = {
      main: baselineMain,
      details: baselineDetails,
      attachments: baselineAttachments,
      truncated: truncated,
      readErrorCount: readErrorCount
    };
    return {
      formFields: out,
      detailFields: detailOut,
      attachmentRefs: attachmentRefs,
      pageBaseline: pageBaseline,
      pageBaselineHash: computePageBaselineHash(pageBaseline),
      truncated: truncated,
      readErrorCount: readErrorCount
    };
  }
  function isNodeReadOnly(locator) {
    if (!locator || !locator.commentWritableHint) return true;
    if (!activeCommentWritable) return true;
    return false;
  }
  function readAuthoritativeWfComment(fieldId) {
    var wf = getWf();
    if (!wf || typeof wf.getFieldValue !== 'function') {
      return { ok: false, value: '' };
    }
    try {
      var raw = wf.getFieldValue(fieldId);
      if (raw === undefined) return { ok: false, value: '' };
      return { ok: true, value: normalizeOpinionText(raw) };
    } catch (_e) {
      return { ok: false, value: '' };
    }
  }
  function verifyReceiptBase(payload, locator) {
    return {
      attemptId: payload && payload.attemptId ? String(payload.attemptId) : '',
      ledgerId: payload && payload.ledgerId ? String(payload.ledgerId) : '',
      requestId: locator.requestId || (payload && payload.requestId ? String(payload.requestId) : ''),
      workflowId: locator.workflowId || (payload && payload.workflowId ? String(payload.workflowId) : ''),
      formId: locator.formId || (payload && payload.formId ? String(payload.formId) : ''),
      nodeId: locator.nodeId || (payload && payload.nodeId ? String(payload.nodeId) : ''),
      remarkFieldId: String((payload && payload.remarkFieldId) || activeRemarkFieldId || 'remark').trim(),
      opinionHash: payload && payload.opinionHash ? String(payload.opinionHash) : ''
    };
  }
  function fillCommentDraftSafely(payload, done) {
    var opinion = normalizeOpinionText(payload && payload.opinion);
    var locator = readMinimalLocator();
    var receiptBase = verifyReceiptBase(payload, locator);
    function finish(extra) {
      var out = {};
      for (var k in receiptBase) out[k] = receiptBase[k];
      for (var j in extra) out[j] = extra[j];
      done(out);
    }
    if (!opinion) return finish({ ok: false, verifiedReadBack: false, code: 'EMPTY_OPINION', reason: '意见草稿为空' });
    var maxOpinionLen = (typeof CONFIG !== 'undefined' && Number(CONFIG.MAX_OPINION_LENGTH) > 0) ? Number(CONFIG.MAX_OPINION_LENGTH) : 4000;
    if (opinion.length > maxOpinionLen) {
      return finish({ ok: false, verifiedReadBack: false, code: 'OPINION_TOO_LONG', reason: '审批意见超过 ' + maxOpinionLen + ' 字上限，已阻止写入以保证台账完整记录' });
    }
    var computedOpinionHash = sha256Hex(opinion);
    if (receiptBase.opinionHash && receiptBase.opinionHash !== computedOpinionHash) {
      return finish({ ok: false, verifiedReadBack: false, code: 'OPINION_HASH_MISMATCH', reason: '回填意见指纹不一致，已阻止写入' });
    }
    receiptBase.opinionHash = computedOpinionHash;

    if (payload.requestId && (!locator.requestId || String(payload.requestId) !== locator.requestId)) {
      return finish({ ok: false, verifiedReadBack: false, code: 'REQUEST_MISMATCH', reason: '当前单据已切换或无法确认单据 ID，已取消回填以防写错流程', shouldReReview: true });
    }
    if (payload.workflowId && (!locator.workflowId || String(payload.workflowId) !== locator.workflowId)) {
      return finish({ ok: false, verifiedReadBack: false, code: 'WORKFLOW_MISMATCH', reason: '当前流程已变化或无法确认流程 ID，已取消回填', shouldReReview: true });
    }
    if (payload.formId && (!locator.formId || String(payload.formId) !== locator.formId)) {
      return finish({ ok: false, verifiedReadBack: false, code: 'FORM_MISMATCH', reason: '当前表单已变化或无法确认表单 ID，已取消回填', shouldReReview: true });
    }
    if (payload.nodeId && (!locator.nodeId || String(payload.nodeId) !== locator.nodeId)) {
      return finish({ ok: false, verifiedReadBack: false, code: 'NODE_MISMATCH', reason: '当前节点已变化或无法确认节点 ID，已取消回填', shouldReReview: true });
    }
    if (payload.userId && locator.userId && String(payload.userId) !== locator.userId) {
      return finish({ ok: false, verifiedReadBack: false, code: 'USER_MISMATCH', reason: '当前登录账号不一致，已拒绝回填' });
    }
    if (payload.configVersion && activeConfigVersion && String(payload.configVersion) !== activeConfigVersion) {
      return finish({ ok: false, verifiedReadBack: false, code: 'CONFIG_VERSION_CHANGED', reason: '配置版本已更新，请重新核验后再回填', shouldReReview: true });
    }
    if (isNodeReadOnly(locator)) {
      return finish({ ok: false, verifiedReadBack: false, code: 'NODE_READONLY', reason: '当前为只读/归档节点，禁止回填签批意见' });
    }

    // Synchronous page-baseline re-read right BEFORE any WfForm write (catches edits during async HTTP wait!)
    if (payload.expectedPageBaselineHash) {
      var fresh = readAllowedFieldsWithState(activeReadPlan);
      if (fresh.readErrorCount > 0) {
        clearPendingOverwrites();
        return finish({
          ok: false,
          verifiedReadBack: false,
          code: 'PAGE_STATE_UNVERIFIABLE',
          reason: '写前重读页面授权字段发生读取错误，无法确认眼前面板未变更，已停止回填。',
          shouldReReview: true,
          locator: locator,
          formFields: fresh.formFields,
          detailFields: fresh.detailFields,
          attachmentRefs: fresh.attachmentRefs,
          pageBaseline: fresh.pageBaseline,
          pageBaselineHash: fresh.pageBaselineHash
        });
      }
      if (fresh.pageBaselineHash !== String(payload.expectedPageBaselineHash)) {
        clearPendingOverwrites();
        return finish({
          ok: false,
          verifiedReadBack: false,
          code: 'PAGE_STATE_CHANGED',
          reason: '检测到写前页面授权字段已发生变化，旧意见已作废，正在按当前最新页面值重新核验。',
          shouldReReview: true,
          locator: locator,
          formFields: fresh.formFields,
          detailFields: fresh.detailFields,
          attachmentRefs: fresh.attachmentRefs,
          pageBaseline: fresh.pageBaseline,
          pageBaselineHash: fresh.pageBaselineHash
        });
      }
    } else if (Array.isArray(activeReadPlan) && activeReadPlan.length > 0) {
      return finish({
        ok: false,
        verifiedReadBack: false,
        code: 'PAGE_BASELINE_REQUIRED',
        reason: '缺少预审页面基线指纹，拒绝执行意见回填，请重新核验。',
        shouldReReview: true
      });
    }

    var fieldId = receiptBase.remarkFieldId;
    var wf = getWf();
    // STRICT NO DOM FALLBACK: Require authoritative WfForm.changeFieldValue AND WfForm.getFieldValue.
    if (!wf || typeof wf.changeFieldValue !== 'function' || typeof wf.getFieldValue !== 'function') {
      return finish({
        ok: false,
        verifiedReadBack: false,
        code: 'WFFORM_UNAVAILABLE',
        reason: '当前页面缺少可靠的 WfForm.changeFieldValue / getFieldValue 接口，已禁止回退 DOM 写入；请复制建议意见后人工粘贴。'
      });
    }

    var beforeRead = readAuthoritativeWfComment(fieldId);
    if (!beforeRead.ok) {
      return finish({
        ok: false,
        verifiedReadBack: false,
        code: 'WFFORM_READ_FAILED',
        reason: '无法通过 WfForm 读取签批栏当前内容，已停止写入以防覆盖未确认草稿。'
      });
    }
    var existing = beforeRead.value;
    var existingHash = existing ? sha256Hex(existing) : '';

    if (existing) {
      var challengeId = payload.overwriteChallengeId ? String(payload.overwriteChallengeId) : '';
      var challengeHash = payload.overwriteBaselineHash ? String(payload.overwriteBaselineHash) : '';
      if (payload.overwriteConfirmed !== true || !challengeId) {
        var newChallengeId = makeId('ow');
        pendingOverwrites[newChallengeId] = {
          existingText: existing,
          existingHash: existingHash,
          requestId: receiptBase.requestId,
          workflowId: receiptBase.workflowId,
          formId: receiptBase.formId,
          nodeId: receiptBase.nodeId,
          fieldId: fieldId,
          opinionHash: receiptBase.opinionHash,
          createdAt: Date.now()
        };
        return finish({
          ok: false,
          verifiedReadBack: false,
          code: 'OVERWRITE_CONFIRM_REQUIRED',
          reason: '签批栏已有内容，请人工确认覆盖当前原文后再回填',
          existingLength: existing.length,
          overwriteChallengeId: newChallengeId,
          overwriteBaselineHash: existingHash
        });
      }
      var ch = pendingOverwrites[challengeId];
      // Single-use challenge: consume immediately regardless of pass or failure.
      delete pendingOverwrites[challengeId];
      if (!ch || Date.now() - ch.createdAt > OVERWRITE_CHALLENGE_TTL_MS) {
        return finish({
          ok: false,
          verifiedReadBack: false,
          code: 'OVERWRITE_CHALLENGE_EXPIRED',
          reason: '覆盖确认已过期或已失效，请重新点击回填并确认当前签批栏原文。'
        });
      }
      if (
        ch.requestId !== receiptBase.requestId ||
        ch.workflowId !== receiptBase.workflowId ||
        ch.formId !== receiptBase.formId ||
        ch.nodeId !== receiptBase.nodeId ||
        ch.fieldId !== fieldId
      ) {
        return finish({
          ok: false,
          verifiedReadBack: false,
          code: 'OVERWRITE_CONTEXT_MISMATCH',
          reason: '单据、流程、节点或签批字段已变更，旧覆盖确认已作废。',
          shouldReReview: true
        });
      }
      if (ch.opinionHash !== receiptBase.opinionHash) {
        return finish({
          ok: false,
          verifiedReadBack: false,
          code: 'OVERWRITE_OPINION_CHANGED',
          reason: '待写入的目标意见草稿已修改，请重新点击回填并确认覆盖。'
        });
      }
      if ((challengeHash && challengeHash !== ch.existingHash) || existingHash !== ch.existingHash || existing !== ch.existingText) {
        return finish({
          ok: false,
          verifiedReadBack: false,
          code: 'OVERWRITE_BASELINE_CHANGED',
          reason: '签批栏原文在确认期间已被修改，已停止覆盖以保护您的最新输入。'
        });
      }
    } else if (payload.overwriteConfirmed === true && payload.overwriteChallengeId) {
      // Challenge existed for non-empty text, but field was cleared before confirmation -> reject stale overwrite!
      var staleId = String(payload.overwriteChallengeId);
      var hadChallenge = Boolean(pendingOverwrites[staleId]);
      delete pendingOverwrites[staleId];
      return finish({
        ok: false,
        verifiedReadBack: false,
        code: 'OVERWRITE_BASELINE_CHANGED',
        reason: hadChallenge
          ? '签批栏原文已被清空或变更，旧覆盖确认已失效，请重新点击回填。'
          : '覆盖确认已失效，请重新点击回填。'
      });
    }

    // Single write attempt ONLY (never double-write on delayed async model sync!)
    var explicitFail = false;
    try {
      var ret = wf.changeFieldValue(fieldId, { value: opinion });
      explicitFail = ret === false || (ret && typeof ret === 'object' && ret.ok === false);
    } catch (_e) {
      return finish({
        ok: false,
        verifiedReadBack: false,
        code: 'WFFORM_WRITE_REJECTED',
        reason: 'WfForm.changeFieldValue 执行异常，未记录为已采纳，请人工核对签批栏内容或手动复制。'
      });
    }
    if (explicitFail) {
      return finish({
        ok: false,
        verifiedReadBack: false,
        code: 'WFFORM_WRITE_REJECTED',
        reason: 'WfForm.changeFieldValue 拒绝写入（未回退 DOM），未记录为已采纳，请复制草稿人工粘贴。'
      });
    }

    // Bounded read-only retry on WfForm.getFieldValue ONLY for async model synchronization (no re-write, no DOM fallback).
    var initialUserId = String(locator.userId || '').trim();
    var payloadUserId = String((payload && payload.userId) || '').trim();
    var initialIsBill = String(locator.isBill || '').trim();
    var attemptIdx = 0;
    function pollReadBack() {
      var delay = READBACK_RETRY_DELAYS_MS[attemptIdx];
      var check = function () {
        var curLoc = readMinimalLocator();
        if (
          !curLoc.requestId ||
          curLoc.requestId !== receiptBase.requestId ||
          (receiptBase.workflowId && curLoc.workflowId !== receiptBase.workflowId) ||
          (receiptBase.formId && curLoc.formId !== receiptBase.formId) ||
          (receiptBase.nodeId && curLoc.nodeId !== receiptBase.nodeId) ||
          (initialIsBill && curLoc.isBill !== initialIsBill) ||
          (initialUserId && curLoc.userId !== initialUserId) ||
          (payloadUserId && curLoc.userId && curLoc.userId !== payloadUserId)
        ) {
          return finish({
            ok: false,
            verifiedReadBack: false,
            code: 'READBACK_CONTEXT_CHANGED',
            reason: '回读验证期间检测到单据、流程、节点、表单或账号已切换或身份字段缺失，已拒绝将其他单据的签批意见作为本次回填成功证据；请返回原单据人工核对签批栏。'
          });
        }
        var after = readAuthoritativeWfComment(fieldId);
        if (after.ok && after.value === opinion) {
          return finish({
            ok: true,
            verifiedReadBack: true,
            method: 'WfForm.changeFieldValue'
          });
        }
        attemptIdx += 1;
        if (attemptIdx < READBACK_RETRY_DELAYS_MS.length) {
          pollReadBack();
          return;
        }
        var reason = !after.ok
          ? '已调用 WfForm 写入，但无法通过 WfForm.getFieldValue 完成回读验证，未记录为已采纳；请人工核对签批栏（未自动清空或重写）。'
          : after.value === ''
            ? '已调用 WfForm 写入，但 WfForm 模型回读仍为空（未采用 DOM 兜底），未记录为已采纳；请人工核对签批栏。'
            : '已调用 WfForm 写入，但 WfForm 模型回读全文与目标意见不一致（可能被截断或修改），未记录为已采纳；请人工核对签批栏（未自动回滚）。';
        return finish({
          ok: false,
          verifiedReadBack: false,
          code: 'WRITE_NOT_VERIFIED',
          reason: reason
        });
      };
      if (delay === 0) check();
      else window.setTimeout(check, delay);
    }
    pollReadBack();
  }

  function showToast(msg, isWarn) {
    var old = document.getElementById('haflow-e9-toast');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var div = document.createElement('div');
    div.id = 'haflow-e9-toast';
    div.textContent = msg;
    div.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:2147483002;padding:9px 16px;border-radius:8px;font-size:12px;color:#fff;background:' + (isWarn ? '#b45309' : '#0f172a') + ';box-shadow:0 8px 24px rgba(0,0,0,.22);max-width:80vw';
    document.body.appendChild(div);
    window.setTimeout(function () { if (div.parentNode) div.parentNode.removeChild(div); }, 3600);
  }

  var btn = document.createElement('button');
  btn.id = 'haflow-e9-toggle-btn';
  btn.type = 'button';
  btn.textContent = 'HAFlow 预审';
  btn.style.cssText = 'position:fixed;right:20px;bottom:28px;z-index:2147483000;background:#0d306f;color:#fff;border:0;border-radius:999px;padding:10px 18px;font-size:13px;font-weight:600;cursor:pointer;box-shadow:0 6px 20px rgba(13,48,111,.28)';

  var drawer = document.createElement('div');
  drawer.id = 'haflow-e9-drawer';
  drawer.style.cssText = 'position:fixed;top:0;right:0;height:100vh;width:' + CONFIG.DRAWER_WIDTH + 'px;max-width:100vw;z-index:2147483001;background:#fff;border-left:1px solid #e2e8f0;box-shadow:-12px 0 32px rgba(15,23,42,.14);display:none;flex-direction:column';

  var hdr = document.createElement('div');
  hdr.style.cssText = 'height:44px;padding:0 12px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid #e2e8f0;background:#f8fafc;font-size:12px;color:#0f172a';
  var titleSpan = document.createElement('span');
  titleSpan.textContent = 'HAFlow 审批辅助 · 加载器 v' + CONFIG.LOADER_VERSION;
  titleSpan.style.fontWeight = '600';
  var actions = document.createElement('div');
  actions.style.cssText = 'display:flex;gap:6px';
  function mkBtn(label, onClick) {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = 'padding:4px 8px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#334155;font-size:11px;cursor:pointer';
    b.addEventListener('click', onClick);
    return b;
  }
  var iframe = document.createElement('iframe');
  iframe.id = 'haflow-copilot-frame';
  iframe.title = 'HAFlow 审批辅助';
  iframe.src = haflowOrigin + (activeTab === 'docstudio' ? '/embed/docstudio' : '/embed/approval-card') + '?parentOrigin=' + encodeURIComponent(window.location.origin) + '&protocolVersion=' + encodeURIComponent(CONFIG.PROTOCOL_VERSION) + '&loaderVersion=' + encodeURIComponent(CONFIG.LOADER_VERSION) + '&protocolRevision=' + encodeURIComponent(CONFIG.PROTOCOL_REVISION);
  iframe.style.cssText = 'flex:1;width:100%;border:0';

  function postV2(type, correlationId, payload) {
    if (!iframe.contentWindow) return;
    iframe.contentWindow.postMessage({
      type: type,
      protocolVersion: CONFIG.PROTOCOL_VERSION,
      protocolRevision: CONFIG.PROTOCOL_REVISION,
      loaderVersion: CONFIG.LOADER_VERSION,
      correlationId: correlationId || currentCorrelationId || makeCorrelationId(),
      payload: payload || {}
    }, haflowOrigin);
  }
  function sendLocateRequest(force) {
    if (!frameReady || !iframe.contentWindow) return;
    var loc = readMinimalLocator();
    var sig = JSON.stringify([loc.requestId, loc.workflowId, loc.nodeId, loc.formId, loc.userId]);
    if (!force && sig === lastLocatorSig) return;
    lastLocatorSig = sig;
    currentCorrelationId = makeCorrelationId();
    activeConfigVersion = '';
    activeCommentWritable = false;
    activeReadPlan = [];
    clearPendingOverwrites();
    postV2('haflow:locate-request', currentCorrelationId, loc);
  }
  function applyLayout() {
    var mobile = CONFIG.MOBILE_ADAPTIVE && window.innerWidth <= 768;
    drawer.style.width = mobile ? '100vw' : CONFIG.DRAWER_WIDTH + 'px';
    drawer.style.display = isOpen ? 'flex' : 'none';
  }
  actions.appendChild(mkBtn('重读', function () { sendLocateRequest(true); }));
  actions.appendChild(mkBtn('收起', function () { isOpen = false; applyLayout(); }));
  hdr.appendChild(titleSpan);
  hdr.appendChild(actions);
  drawer.appendChild(hdr);
  drawer.appendChild(iframe);

  btn.addEventListener('click', function () {
    isOpen = !isOpen;
    applyLayout();
    if (isOpen && frameReady) sendLocateRequest(true);
  });
  window.addEventListener('resize', applyLayout);

  window.addEventListener('message', function (ev) {
    if (!trustedOrigins[ev.origin] || ev.source !== iframe.contentWindow) return;
    var d = ev.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'haflow:embed-ready') {
      frameReady = true;
      sendLocateRequest(true);
      return;
    }
    if (d.protocolVersion !== CONFIG.PROTOCOL_VERSION || typeof d.correlationId !== 'string') return;
    if (d.correlationId !== currentCorrelationId && d.type !== 'haflow:embed-close') return;

    if (d.type === 'haflow:field-read-plan') {
      var p = d.payload || {};
      if (p.allowed === false) {
        activeCommentWritable = false;
        activeReadPlan = [];
        clearPendingOverwrites();
        showToast(p.reason || '当前流程未纳入灰度或已停用', true);
        return;
      }
      activeConfigVersion = String(p.configVersion || '');
      activeRemarkFieldId = String(p.remarkFieldId || 'remark');
      activeCommentWritable = Boolean(p.commentWritable);
      activeReadPlan = Array.isArray(p.allowedFieldReadPlan) ? p.allowedFieldReadPlan.slice() : [];
      clearPendingOverwrites();
      var extracted = readAllowedFieldsWithState(activeReadPlan);
      postV2('haflow:field-values', d.correlationId, {
        locator: readMinimalLocator(),
        configVersion: activeConfigVersion,
        formFields: extracted.formFields,
        detailFields: extracted.detailFields,
        attachmentRefs: extracted.attachmentRefs,
        pageBaseline: extracted.pageBaseline,
        pageBaselineHash: extracted.pageBaselineHash,
        readErrorCount: extracted.readErrorCount,
        truncated: extracted.truncated
      });
      return;
    }
    if (d.type === 'haflow:reread-page-request') {
      var reLoc = readMinimalLocator();
      var reExtracted = readAllowedFieldsWithState(activeReadPlan);
      var reComment = readAuthoritativeWfComment(activeRemarkFieldId);
      postV2('haflow:reread-page-result', d.correlationId, {
        rereadId: d.payload && d.payload.rereadId ? String(d.payload.rereadId) : '',
        locator: reLoc,
        configVersion: activeConfigVersion,
        formFields: reExtracted.formFields,
        detailFields: reExtracted.detailFields,
        attachmentRefs: reExtracted.attachmentRefs,
        pageBaseline: reExtracted.pageBaseline,
        pageBaselineHash: reExtracted.pageBaselineHash,
        readErrorCount: reExtracted.readErrorCount,
        truncated: reExtracted.truncated,
        commentState: reComment.ok
          ? { status: 'ok', hash: sha256Hex(reComment.value), length: reComment.value.length }
          : { status: 'unreadable', hash: '', length: 0 }
      });
      return;
    }
    if (d.type === 'haflow:overwrite-cancel') {
      if (d.payload && d.payload.overwriteChallengeId) {
        delete pendingOverwrites[String(d.payload.overwriteChallengeId)];
      } else {
        clearPendingOverwrites();
      }
      return;
    }
    if (d.type === 'haflow:request-refresh') {
      sendLocateRequest(true);
      return;
    }
    if (d.type === 'haflow:embed-close') {
      isOpen = false;
      applyLayout();
      return;
    }
    if (d.type === 'haflow:fill-opinion-request') {
      var reqCorrId = d.correlationId;
      fillCommentDraftSafely(d.payload || {}, function (res) {
        postV2('haflow:fill-opinion-result', reqCorrId, res);
        if (res.ok && res.verifiedReadBack === true) showToast('已通过 WfForm 回填并回读确认意见草稿，请人工核对后提交', false);
        else showToast(res.reason || '未执行回填', true);
      });
    }
  });

  function checkRouteChange() {
    if (window.location.href === lastHref) return;
    lastHref = window.location.href;
    lastLocatorSig = '';
    clearPendingOverwrites();
    if (frameReady) {
      currentCorrelationId = makeCorrelationId();
      postV2('haflow:context-reset', currentCorrelationId, { reason: 'spa_route_changed' });
      window.setTimeout(function () { sendLocateRequest(true); }, 180);
    }
  }
  window.addEventListener('hashchange', checkRouteChange);
  window.addEventListener('popstate', checkRouteChange);
  window.setInterval(checkRouteChange, 1200);

  function mount() {
    if (!document.body) return;
    document.body.appendChild(btn);
    document.body.appendChild(drawer);
    applyLayout();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
`;
}
