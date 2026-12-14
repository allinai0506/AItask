/* global chrome */
/**
 * HAFlow B/S Copilot Content Script (M4 Multi-iframe + Domestic Vendor DOM Adapter + Hard Write Guard)
 * Security invariants:
 *  1. Strictly masks and skips password / secret / UKey / CVV fields (never read, never autofill).
 *  2. Hard-intercepts write actions (submit / approve / post / pay / delete) for HITL confirmation.
 *  3. Runs inside every iframe (`all_frames: true`) and computes deterministic `framePath` for targeted fill.
 *  4. Never stores or requests model API keys; all AI/MCP calls route through HAFlow server.
 */
(() => {
  const PASSWORD_RE = /(?:password|passwd|pwd|passcode|secret|pin|cvv|ukey|usbkey|ca_pin|token|密码|口令|密钥|证书口令)/i;
  const WRITE_RE = /(?:提交|审批|通过|批准|驳回|退回|过账|审核|下推|付款|支付|转账|结算|删除|作废|确认|submit|approve|reject|post|pay|transfer|delete|audit)/i;

  function computeFrameContext() {
    let depth = 0;
    const segments = [];
    let cursor = window;

    while (cursor !== window.top && depth < 8) {
      let label = `iframe[${depth}]`;
      try {
        const frameEl = cursor.frameElement;
        if (frameEl) {
          const id = frameEl.id ? `#${frameEl.id}` : '';
          const name = !id && frameEl.getAttribute('name') ? `[name="${frameEl.getAttribute('name')}"]` : '';
          const parentDoc = cursor.parent && cursor.parent.document;
          let siblingIdx = 0;
          if (parentDoc) {
            const siblings = Array.from(parentDoc.querySelectorAll('iframe, frame'));
            const foundIdx = siblings.indexOf(frameEl);
            if (foundIdx >= 0) siblingIdx = foundIdx;
          }
          label = `iframe[${siblingIdx}]${id || name}`;
        }
      } catch {
        // Cross-origin parent frame cannot expose frameElement; keep deterministic fallback label
        label = `cross-origin-iframe[${depth}]`;
      }
      segments.unshift(label);
      depth += 1;
      try {
        cursor = cursor.parent;
      } catch {
        break;
      }
    }

    return {
      isTopFrame: window === window.top,
      frameDepth: depth,
      framePath: segments.length > 0 ? `top > ${segments.join(' > ')}` : 'top',
    };
  }

  function detectVendorFingerprint() {
    const url = location.href || '';
    const title = document.title || '';
    if (
      /\/spa\/workflow\/|\/wui\/|ecology|weaver/i.test(url) ||
      document.querySelector('[data-fieldid], .wea-new-top-req-title, #bodyiframe, input[id^="field"]')
    ) {
      return { vendorCode: 'weaver_oa', vendorName: '泛微 OA (Ecology E9/E10)' };
    }
    if (
      /k3cloud|kingdee|bos\/bill/i.test(url) ||
      document.querySelector('[data-kdfield], .kd-bill-header, .kd-btn-audit, .kd-grid-row')
    ) {
      return { vendorCode: 'kingdee_cloud', vendorName: '金蝶云星空 / K3 Cloud' };
    }
    if (
      /nccloud|yonbip|u8cloud|yonyou/i.test(url) ||
      document.querySelector('[attrcode], .nc-bill-form-area, .u-button-primary, .lightapp-component-form')
    ) {
      return { vendorCode: 'yonyou_nc', vendorName: '用友 NC / U8C / YonBIP' };
    }
    if (
      /webroot\/decision|ReportServer|finereport/i.test(url) ||
      document.querySelector('.fr-trigger-text, .x-table, [widgetname]')
    ) {
      return { vendorCode: 'finereport', vendorName: '帆软 FineReport' };
    }
    return {
      vendorCode: 'generic_page_agent',
      vendorName: title ? `通用 B/S (${title.slice(0, 24)})` : '通用 B/S 系统',
    };
  }

  function isPasswordField(el) {
    if (!el || !el.tagName) return false;
    const tag = el.tagName.toLowerCase();
    if (tag !== 'input' && tag !== 'textarea') return false;
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (type === 'password') return true;
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (ac.includes('password') || ac.includes('cc-number') || ac.includes('cc-csc')) return true;
    const meta = `${el.name || ''} ${el.id || ''} ${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('data-fieldid') || ''} ${el.getAttribute('data-kdfield') || ''} ${el.getAttribute('attrcode') || ''}`;
    return PASSWORD_RE.test(meta);
  }

  function buildSelector(el, idx) {
    if (el.id) return `#${el.id}`;
    const vendorAnchor =
      el.getAttribute('data-fieldid')
        ? `[data-fieldid="${el.getAttribute('data-fieldid')}"]`
        : el.getAttribute('data-kdfield')
          ? `[data-kdfield="${el.getAttribute('data-kdfield')}"]`
          : el.getAttribute('attrcode')
            ? `[attrcode="${el.getAttribute('attrcode')}"]`
            : el.getAttribute('widgetname')
              ? `[widgetname="${el.getAttribute('widgetname')}"]`
              : '';
    if (vendorAnchor) return `${el.tagName.toLowerCase()}${vendorAnchor}`;
    if (el.getAttribute('name')) return `${el.tagName.toLowerCase()}[name="${el.getAttribute('name')}"]`;
    return `${el.tagName.toLowerCase()}[data-haflow-idx="${idx}"]`;
  }

  function resolveFieldSemanticKey(el) {
    return (
      el.getAttribute('data-fieldid') ||
      el.getAttribute('data-kdfield') ||
      el.getAttribute('attrcode') ||
      el.getAttribute('widgetname') ||
      el.getAttribute('name') ||
      el.id ||
      undefined
    );
  }

  function collectDehydratedNodes() {
    const frameCtx = computeFrameContext();
    const vendorHint = detectVendorFingerprint();
    const candidates = document.querySelectorAll(
      'input, button, select, textarea, a[href], h1, h2, h3, label, [role="button"], [data-fieldid], [data-kdfield], [attrcode], [widgetname]'
    );
    const seen = new Set();
    const nodes = [];
    let idx = 0;

    for (const el of candidates) {
      if (nodes.length >= 200) break;
      if (seen.has(el)) continue;
      seen.add(el);
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (tag === 'input' && type === 'hidden') continue;

      idx += 1;
      el.setAttribute('data-haflow-idx', String(idx));
      const selector = buildSelector(el, idx);
      const semanticKey = resolveFieldSemanticKey(el);

      if (isPasswordField(el)) {
        // Never read `.value` from password/secret/UKey inputs!
        nodes.push({
          tag,
          id: el.id || undefined,
          name: el.getAttribute('name') || undefined,
          semanticKey,
          type: 'password',
          label: '[MASKED_PASSWORD_FIELD]',
          selector,
          framePath: frameCtx.framePath,
        });
        continue;
      }

      const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      const label = (
        el.getAttribute('data-label') ||
        el.getAttribute('aria-label') ||
        el.getAttribute('placeholder') ||
        text ||
        semanticKey ||
        ''
      ).trim();
      const rawVal = tag === 'input' || tag === 'textarea' || tag === 'select' ? String(el.value || '').trim().slice(0, 120) : undefined;
      const isWriteControl = tag === 'button' || type === 'submit' || el.getAttribute('role') === 'button' || WRITE_RE.test(label);

      nodes.push({
        tag,
        id: el.id || undefined,
        name: el.getAttribute('name') || undefined,
        semanticKey,
        type: type || undefined,
        role: el.getAttribute('role') || undefined,
        label: label || undefined,
        text: text || undefined,
        placeholder: el.getAttribute('placeholder') || undefined,
        value: rawVal || undefined,
        selector,
        framePath: frameCtx.framePath,
        requiresHitl: isWriteControl || undefined,
      });
    }

    return {
      pageTitle: document.title || location.hostname,
      pageUrl: location.href,
      framePath: frameCtx.framePath,
      frameDepth: frameCtx.frameDepth,
      isTopFrame: frameCtx.isTopFrame,
      vendorHint,
      nodes,
    };
  }

  function applyDraftFillSafely(selector, value, targetFramePath) {
    const frameCtx = computeFrameContext();
    if (targetFramePath && targetFramePath !== frameCtx.framePath) {
      return { ok: false, skippedWrongFrame: true, framePath: frameCtx.framePath };
    }
    const el = document.querySelector(selector);
    if (!el) return { ok: false, error: `未在帧 ${frameCtx.framePath} 中定位到元素 ${selector}` };
    if (isPasswordField(el)) {
      return { ok: false, blocked: true, error: '安全硬拦截：禁止对密码/口令/UKey 框执行自动填充' };
    }
    const label = `${el.innerText || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('name') || ''} ${el.getAttribute('data-label') || ''}`;
    if (el.tagName.toLowerCase() === 'button' || WRITE_RE.test(label)) {
      return { ok: false, requiresHitl: true, error: '安全硬拦截：提交/审批/过账/付款按钮必须经人工确认卡放行' };
    }
    el.value = String(value ?? '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, selector, framePath: frameCtx.framePath };
  }

  /**
   * M3.3 W3C WebMCP reserved native discovery hook:
   * Checks navigator.modelContext or <link rel="webmcp-manifest"> / <meta name="webmcp-manifest">
   * before falling back to PageAgent DOM dehydration.
   */
  function detectWebMcpCapabilities() {
    const hasNativeApi = typeof navigator !== 'undefined' && typeof navigator.modelContext === 'object' && navigator.modelContext !== null;
    const linkEl = document.querySelector('link[rel="webmcp-manifest"]');
    const metaEl = document.querySelector('meta[name="webmcp-manifest"]');
    const manifestUrl = (linkEl && linkEl.getAttribute('href')) || (metaEl && metaEl.getAttribute('content')) || null;
    return {
      protocol: 'w3c-webmcp-draft-0.1',
      nativeModelContextSupported: hasNativeApi,
      manifestUrl,
      activeMode: hasNativeApi || manifestUrl ? 'webmcp_native' : 'page_agent_dom_fallback',
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;
    if (msg.type === 'HAFLOW_PROBE_WEBMCP') {
      sendResponse({ ok: true, webmcp: detectWebMcpCapabilities(), frameContext: computeFrameContext() });
      return true;
    }
    if (msg.type === 'HAFLOW_DEHYDRATE_DOM') {
      sendResponse({ ok: true, snapshot: collectDehydratedNodes(), webmcp: detectWebMcpCapabilities() });
      return true;
    }
    if (msg.type === 'HAFLOW_APPLY_APPROVED_DRAFT') {
      const result = applyDraftFillSafely(
        String(msg.selector || ''),
        msg.value,
        typeof msg.targetFramePath === 'string' ? msg.targetFramePath : undefined
      );
      if (result.skippedWrongFrame) return false;
      sendResponse(result);
      return true;
    }
    return false;
  });
})();
