/**
 * Unified single-version thin loader & postMessage v2 protocol contract for Weaver Ecology 9 (E9).
 *
 * Security & Governance Guarantees:
 * - Loader contains ONLY minimal connection/display configuration (NO field mappings, NO rules,
 *   NO secrets, NO graylist workflow/user lists, NO full-page DOM scan, NO visual picker).
 * - Zero business write actions: strictly read-only advisory + explicit human-clicked comment draft fill.
 * - postMessage v2 validates exact origin, source window, message type, protocolVersion, and correlationId.
 * - Note on target E9 patch compatibility: global mounting (`WfForm` availability across E9 patches)
 *   must be verified on the customer's exact patch build (`外部环境待验证` until site check passes).
 */

export const E9_LOADER_VERSION = '2.0.0';
export const E9_PROTOCOL_VERSION = '2.0';

export type E9BridgeMode = 'iframe_drawer' | 'side_by_side';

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
      `IT 管理员在泛微 E9「Ecode 开发平台」新建唯一全局入口脚本（版本 v${E9_LOADER_VERSION}），粘贴下方极简加载器。`,
      `确认加载器内 HAFlow 地址为 ${safeBase}，且受信任来源仅包含客户 E9 正式访问域名（禁止填写通配符 *）。`,
      '如需单点登录桥接，由 IT 在统一认证/Ecode 中配置标准 SSO 地址（加载器不保存任何密钥或令牌）。',
      '保存并发布一次即可；后续新增第 2~301+ 条流程均在 HAFlow「实施工作台」零代码配置，无需重发 Ecode。',
    ],
    disableSteps: [
      '应急秒停（推荐）：在 HAFlow「实施工作台」点击顶部「全局紧急停用」，服务端立即停止下发全部运行配置，无需登录 E9。',
      '物理卸载/禁用：将 E9 Ecode 中唯一加载器的 CONFIG.ENABLED 设为 false 并保存，或直接停用该 Ecode 脚本节点，刷新页面后无残余按钮与抽屉。',
    ],
    patchHonestyNote:
      '兼容性说明：当前工程基于标准 E9 WfForm API（getBaseInfo/getFieldValue/changeFieldValue 等）编写；目标客户具体 E9 补丁版本的全局挂载行为与部分私有 API 返回结构须在现场完成冒烟核验（未核验前视为外部环境待验证）。',
  };
}

/**
 * Generates the ONE canonical thin E9 loader script (v2.0.0).
 * Intentionally omits: field mappings, business rules, graylist workflow/user lists, secrets, DOM scanning.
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
    HAFLOW_BASE_URL: safeBase,
    TRUSTED_ORIGINS: Array.from(trustedSet),
    BRIDGE_MODE: params.bridgeMode === 'side_by_side' ? 'side_by_side' : 'iframe_drawer',
    DRAWER_WIDTH: Math.max(360, Math.min(560, Number(params.drawerWidth) || 440)),
    DEFAULT_TAB: params.defaultTab === 'docstudio' ? 'docstudio' : 'approval',
    AUTO_OPEN: Boolean(params.autoOpen),
    MOBILE_ADAPTIVE: params.mobileAdaptive !== false,
    SSO_PROVIDER_URL: ssoUrl,
  };

  return `/**
 * HAFlow × 泛微 E9 统一单版本极简加载器 v${E9_LOADER_VERSION}（协议 v${E9_PROTOCOL_VERSION}）
 * 地址：${safeBase}
 * 设计原则：
 *   1. 本脚本仅保存连接地址、受信任来源、桥接模式与协议版本；不包含任何字段映射、规则、灰度名单或密钥。
 *   2. 每次打开流程页时，仅上报最小定位信息（requestId/workflowId/nodeId/formId），由服务端校验灰度并下发允许读取的字段清单。
 *   3. 仅通过 WfForm 读取服务端明确授权的字段，禁止全页 DOM 扫描或读取隐藏敏感字段。
 *   4. 严格只读辅助：绝不调用审批同意、退回、提交、付款等业务写接口；仅在人工明确点击后回填意见草稿。
 *   5. 停用方式：在 HAFlow 控制台点击「全局紧急停用」，或将下方 CONFIG.ENABLED 改为 false 并保存。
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

  function makeCorrelationId() {
    return 'e9-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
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
    var formId = base && (base.formid !== undefined || base.formId !== undefined) ? String(base.formid ?? base.formId).trim() : '';
    var isBill = base && (base.isbill !== undefined || base.isBill !== undefined) ? String(base.isbill ?? base.isBill).trim() : '';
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
    };
  }
  function readSingleWfField(fieldId) {
    var wf = getWf();
    if (!wf || !fieldId) return '';
    var key = String(fieldId).trim();
    if (!key) return '';
    try {
      if (typeof wf.getFieldCurViewAttr === 'function') {
        var viewAttr = wf.getFieldCurViewAttr(key);
        if (String(viewAttr) === '4' || String(viewAttr) === 'hidden') return '';
      }
      if (typeof wf.getSelectShowName === 'function') {
        var s = wf.getSelectShowName(key);
        if (s !== null && s !== undefined && String(s).trim() !== '') return String(s).trim();
      }
      if (typeof wf.getBrowserShowName === 'function') {
        var b = wf.getBrowserShowName(key);
        if (b !== null && b !== undefined && String(b).trim() !== '') return String(b).trim();
      }
      if (typeof wf.getFieldValue === 'function') {
        var raw = wf.getFieldValue(key);
        return raw === null || raw === undefined ? '' : String(raw).trim();
      }
    } catch (_e) {}
    return '';
  }
  function readDetailByPlan(entry) {
    var wf = getWf();
    if (!wf || !entry.tableMark || typeof wf.getDetailAllRowIndexStr !== 'function') return [];
    var rows = [];
    try {
      var idxStr = String(wf.getDetailAllRowIndexStr(entry.tableMark) || '').trim();
      if (!idxStr) return [];
      var indices = idxStr.split(',').filter(Boolean).slice(0, 30);
      for (var i = 0; i < indices.length; i += 1) {
        var rIdx = indices[i];
        var val = readSingleWfField(entry.physicalFieldId + '_' + rIdx);
        rows.push({ rowIndex: rIdx, fieldId: entry.physicalFieldId, value: val });
      }
    } catch (_e) {}
    return rows;
  }
  function readAllowedFieldsOnly(plan) {
    var out = {};
    var detailOut = {};
    var attachmentRefs = [];
    var truncated = false;
    var items = Array.isArray(plan) ? plan : [];
    for (var i = 0; i < items.length; i += 1) {
      var entry = items[i];
      if (!entry || !entry.physicalFieldId || !entry.semanticKey) continue;
      if (entry.source === 'wfform_detail' && entry.tableMark) {
        var rows = readDetailByPlan(entry);
        if (rows.length >= 30) truncated = true;
        detailOut[entry.semanticKey] = rows;
        continue;
      }
      var val = readSingleWfField(entry.physicalFieldId);
      if (entry.source === 'attachment_field') {
        if (val) {
          var ids = val.split(/[\\s,;]+/).filter(function (part) { return /^[A-Za-z0-9_-]{1,64}$/.test(part); });
          for (var k = 0; k < ids.length; k += 1) {
            attachmentRefs.push({ fieldId: entry.physicalFieldId, semanticKey: entry.semanticKey, fileId: ids[k] });
          }
        }
        continue;
      }
      if (val !== '') out[entry.semanticKey] = val;
    }
    return { formFields: out, detailFields: detailOut, attachmentRefs: attachmentRefs, truncated: truncated };
  }
  function locateCommentInput(fieldId) {
    var targetId = String(fieldId || activeRemarkFieldId || 'remark').trim();
    if (!targetId) return null;
    var byId = document.getElementById(targetId);
    if (byId && (byId.tagName === 'TEXTAREA' || byId.tagName === 'INPUT')) return byId;
    var byName = document.querySelector('textarea[name="' + targetId.replace(/"/g, '') + '"], input[name="' + targetId.replace(/"/g, '') + '"]');
    return byName || null;
  }
  function isNodeReadOnly(locator) {
    if (!locator || !locator.commentWritableHint) return true;
    if (!activeCommentWritable) return true;
    var el = locateCommentInput(activeRemarkFieldId);
    if (el && (el.readOnly || el.disabled)) return true;
    return false;
  }
  function fillCommentDraftSafely(payload) {
    var opinion = payload && typeof payload.opinion === 'string' ? payload.opinion.trim() : '';
    if (!opinion) return { ok: false, reason: '意见草稿为空' };
    var locator = readMinimalLocator();
    if (payload.requestId && locator.requestId && String(payload.requestId) !== locator.requestId) {
      return { ok: false, reason: '当前单据已切换，已取消回填以防写错流程' };
    }
    if (payload.workflowId && locator.workflowId && String(payload.workflowId) !== locator.workflowId) {
      return { ok: false, reason: '当前流程已变化，已取消回填以防写错流程' };
    }
    if (payload.formId && locator.formId && String(payload.formId) !== locator.formId) {
      return { ok: false, reason: '当前表单已变化，已取消回填以防写错单据' };
    }
    if (payload.nodeId && locator.nodeId && String(payload.nodeId) !== locator.nodeId) {
      return { ok: false, reason: '当前节点已变化，已取消回填' };
    }
    if (payload.userId && locator.userId && String(payload.userId) !== locator.userId) {
      return { ok: false, reason: '当前登录账号不一致，已拒绝回填' };
    }
    if (payload.configVersion && activeConfigVersion && String(payload.configVersion) !== activeConfigVersion) {
      return { ok: false, reason: '配置版本已更新，请重新核验后再回填' };
    }
    if (isNodeReadOnly(locator)) {
      return { ok: false, reason: '当前为只读/归档节点，禁止回填签批意见' };
    }
    var fieldId = String(payload.remarkFieldId || activeRemarkFieldId || 'remark').trim();
    var wf = getWf();
    var readBackField = function () {
      var val = '';
      if (wf && typeof wf.getFieldValue === 'function') {
        try { val = String(wf.getFieldValue(fieldId) || '').trim(); } catch (_e) {}
      }
      var inputEl = locateCommentInput(fieldId);
      if (!val && inputEl) val = String(inputEl.value || '').trim();
      return val;
    };
    var existing = readBackField();
    var el = locateCommentInput(fieldId);
    if (existing && payload.overwriteConfirmed !== true) {
      return { ok: false, code: 'OVERWRITE_CONFIRM_REQUIRED', reason: '签批栏已有内容，需人工确认覆盖后才能回填', existingLength: existing.length };
    }
    var attempted = false;
    if (wf && typeof wf.changeFieldValue === 'function') {
      attempted = true;
      try {
        var ret = wf.changeFieldValue(fieldId, { value: opinion });
        var explicitFail = ret === false || (ret && typeof ret === 'object' && ret.ok === false);
        if (!explicitFail && readBackField() === opinion) {
          return { ok: true, verifiedReadBack: true, method: 'WfForm.changeFieldValue' };
        }
      } catch (_e) {}
    }
    if (el) {
      attempted = true;
      el.value = opinion;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      if (String(el.value || '').trim() === opinion) {
        return { ok: true, verifiedReadBack: true, method: 'comment_input_draft' };
      }
    }
    if (attempted) {
      return {
        ok: false,
        code: 'WRITE_NOT_VERIFIED',
        reason: '已尝试写入但签批意见栏内容未发生预期变化，未记录为已采纳，请复制草稿人工粘贴',
      };
    }
    return { ok: false, reason: '未定位到泛微签批意见框，请复制草稿后人工粘贴' };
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
  iframe.src = haflowOrigin + (activeTab === 'docstudio' ? '/embed/docstudio' : '/embed/approval-card') + '?parentOrigin=' + encodeURIComponent(window.location.origin) + '&protocolVersion=' + encodeURIComponent(CONFIG.PROTOCOL_VERSION);
  iframe.style.cssText = 'flex:1;width:100%;border:0';

  function postV2(type, correlationId, payload) {
    if (!iframe.contentWindow) return;
    iframe.contentWindow.postMessage({
      type: type,
      protocolVersion: CONFIG.PROTOCOL_VERSION,
      correlationId: correlationId || currentCorrelationId || makeCorrelationId(),
      payload: payload || {},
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
        showToast(p.reason || '当前流程未纳入灰度或已停用', true);
        return;
      }
      activeConfigVersion = String(p.configVersion || '');
      activeRemarkFieldId = String(p.remarkFieldId || 'remark');
      activeCommentWritable = Boolean(p.commentWritable);
      var extracted = readAllowedFieldsOnly(p.allowedFieldReadPlan);
      postV2('haflow:field-values', d.correlationId, {
        locator: readMinimalLocator(),
        configVersion: activeConfigVersion,
        formFields: extracted.formFields,
        detailFields: extracted.detailFields,
        attachmentRefs: extracted.attachmentRefs,
        truncated: extracted.truncated,
      });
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
      var res = fillCommentDraftSafely(d.payload || {});
      postV2('haflow:fill-opinion-result', d.correlationId, res);
      if (res.ok) showToast('已回填签批意见草稿，请人工核对后提交', false);
      else showToast(res.reason || '未执行回填', true);
    }
  });

  function checkRouteChange() {
    if (window.location.href === lastHref) return;
    lastHref = window.location.href;
    lastLocatorSig = '';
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
