/* global chrome */
/**
 * HAFlow B/S Copilot Content Script (PageAgent-style DOM Dehydrator + Hard Write Guard)
 * Security invariants:
 *  1. Strictly masks and skips password / secret / UKey / CVV fields (never read, never autofill).
 *  2. Hard-intercepts write actions (submit / approve / post / pay / delete) for HITL confirmation.
 *  3. Never stores or requests model API keys; all AI/MCP calls route through HAFlow server.
 */
(() => {
  const PASSWORD_RE = /(?:password|passwd|pwd|passcode|secret|pin|cvv|ukey|token|密码|口令|密钥)/i;
  const WRITE_RE = /(?:提交|审批|通过|批准|驳回|过账|付款|支付|转账|删除|作废|确认|submit|approve|reject|post|pay|transfer|delete)/i;

  function isPasswordField(el) {
    if (!el || !el.tagName) return false;
    const tag = el.tagName.toLowerCase();
    if (tag !== 'input' && tag !== 'textarea') return false;
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (type === 'password') return true;
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (ac.includes('password') || ac.includes('cc-number') || ac.includes('cc-csc')) return true;
    const meta = `${el.name || ''} ${el.id || ''} ${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''}`;
    return PASSWORD_RE.test(meta);
  }

  function buildSelector(el, idx) {
    if (el.id) return `#${el.id}`;
    if (el.getAttribute('name')) return `${el.tagName.toLowerCase()}[name="${el.getAttribute('name')}"]`;
    return `${el.tagName.toLowerCase()}[data-haflow-idx="${idx}"]`;
  }

  function collectDehydratedNodes() {
    const candidates = document.querySelectorAll('input, button, select, textarea, a[href], h1, h2, h3, label, [role="button"]');
    const nodes = [];
    let idx = 0;

    for (const el of candidates) {
      if (nodes.length >= 200) break;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (tag === 'input' && type === 'hidden') continue;

      idx += 1;
      el.setAttribute('data-haflow-idx', String(idx));
      const selector = buildSelector(el, idx);

      if (isPasswordField(el)) {
        // Never read `.value` from password/secret inputs!
        nodes.push({
          tag,
          id: el.id || undefined,
          name: el.getAttribute('name') || undefined,
          type: 'password',
          label: '[MASKED_PASSWORD_FIELD]',
          selector,
        });
        continue;
      }

      const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      const label = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || text || el.getAttribute('name') || el.id || '').trim();
      const rawVal = tag === 'input' || tag === 'textarea' || tag === 'select' ? String(el.value || '').trim().slice(0, 120) : undefined;

      nodes.push({
        tag,
        id: el.id || undefined,
        name: el.getAttribute('name') || undefined,
        type: type || undefined,
        role: el.getAttribute('role') || undefined,
        label: label || undefined,
        text: text || undefined,
        placeholder: el.getAttribute('placeholder') || undefined,
        value: rawVal || undefined,
        selector,
      });
    }

    return {
      pageTitle: document.title || location.hostname,
      pageUrl: location.href,
      nodes,
    };
  }

  function applyDraftFillSafely(selector, value) {
    const el = document.querySelector(selector);
    if (!el) return { ok: false, error: `未定位到元素 ${selector}` };
    if (isPasswordField(el)) {
      return { ok: false, blocked: true, error: '安全硬拦截：禁止对密码/口令框执行自动填充' };
    }
    const label = `${el.innerText || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('name') || ''}`;
    if (el.tagName.toLowerCase() === 'button' || WRITE_RE.test(label)) {
      return { ok: false, requiresHitl: true, error: '安全硬拦截：提交/审批/过账/付款按钮必须经人工确认卡放行' };
    }
    el.value = String(value ?? '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, selector };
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
      sendResponse({ ok: true, webmcp: detectWebMcpCapabilities() });
      return true;
    }
    if (msg.type === 'HAFLOW_DEHYDRATE_DOM') {
      sendResponse({ ok: true, snapshot: collectDehydratedNodes(), webmcp: detectWebMcpCapabilities() });
      return true;
    }
    if (msg.type === 'HAFLOW_APPLY_APPROVED_DRAFT') {
      sendResponse(applyDraftFillSafely(String(msg.selector || ''), msg.value));
      return true;
    }
    return false;
  });
})();
