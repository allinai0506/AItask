/**
 * HAFlow Controlled Desktop Browser Shell — Main Process (Electron MIT)
 *
 * Architecture:
 *  - Left native `WebContentsView`: Loads legacy B/S ERP/OA (Weaver / Kingdee / Yonyou / FineReport)
 *    with persistent enterprise SSO cookies/sessions and ZERO `X-Frame-Options` / CSP iframe restrictions.
 *  - Right native `WebContentsView`: Loads the HAFlow Sidecar Copilot UI with strictly isolated IPC.
 *
 * Security Invariants (Hardcoded, non-overridable):
 *  1. `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true` on ALL views.
 *  2. Only `http:` and `https:` URLs matching `allowedHosts` may be loaded in the legacy view.
 *  3. All-frame DOM dehydration runs via `webFrameMain.framesInSubtree`, strictly masking password/UKey inputs.
 *  4. Write controls (submit/approve/post/pay/delete) are NEVER auto-clicked; only HITL-approved draft inputs can be filled.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, BaseWindow, WebContentsView, ipcMain } = require('electron');

const DEFAULT_POLICY = {
  policyName: 'HAFlow 默认受控浏览器策略',
  hubBaseUrl: 'http://localhost:3000',
  defaultLegacyUrl: 'http://localhost:3000',
  allowedHosts: ['localhost', '127.0.0.1'],
  sidecarWidthPx: 420,
  maxIframeDepth: 4,
  requireHitlForWrites: true,
  blockPasswordFields: true,
  disableDevTools: true,
  persistSessionPartition: 'persist:haflow-legacy-erp',
};

function loadEnterprisePolicy() {
  const candidates = [
    process.env.HAFLOW_BROWSER_POLICY_PATH,
    path.join(app.getPath('userData'), 'enterprise-policy.json'),
    path.join(__dirname, '..', 'enterprise-policy.json'),
    path.join(__dirname, '..', 'enterprise-policy.example.json'),
  ].filter(Boolean);

  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        const rawAllowed = Array.isArray(parsed.allowedHosts)
          ? parsed.allowedHosts
          : Array.isArray(parsed.allowedLegacyHosts)
            ? parsed.allowedLegacyHosts
            : DEFAULT_POLICY.allowedHosts;
        return {
          ...DEFAULT_POLICY,
          ...parsed,
          hubBaseUrl: String(parsed.hubBaseUrl || parsed.hubOrigin || DEFAULT_POLICY.hubBaseUrl).trim(),
          defaultLegacyUrl: String(parsed.defaultLegacyUrl || parsed.defaultStartUrl || DEFAULT_POLICY.defaultLegacyUrl).trim(),
          // Security locks cannot be turned off by policy files
          requireHitlForWrites: true,
          blockPasswordFields: true,
          allowedHosts:
            rawAllowed.length > 0
              ? rawAllowed.map((h) => String(h).trim().toLowerCase()).filter(Boolean)
              : DEFAULT_POLICY.allowedHosts,
        };
      }
    } catch {
      // Fallback to next candidate
    }
  }
  return DEFAULT_POLICY;
}

function isUrlAllowed(rawUrl, policy) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    if (parsed.username || parsed.password) {
      return false;
    }
    const hostname = parsed.hostname.toLowerCase();
    const hostWithPort = parsed.host.toLowerCase();
    return policy.allowedHosts.some((allowed) => {
      if (allowed.startsWith('*.')) {
        const suffix = allowed.slice(1);
        return hostname.endsWith(suffix) && hostname.length > suffix.length;
      }
      if (allowed.includes(':')) {
        return hostWithPort === allowed;
      }
      return hostname === allowed;
    });
  } catch {
    return false;
  }
}

function buildFrameDehydrationScript(framePath, frameDepth) {
  const safePath = JSON.stringify(framePath);
  const safeDepth = Number(frameDepth) || 0;
  return `(() => {
    const PASSWORD_RE = /(?:password|passwd|pwd|passcode|secret|pin|cvv|ukey|usbkey|ca_pin|token|密码|口令|密钥|证书口令)/i;
    const WRITE_RE = /(?:提交|审批|通过|批准|驳回|退回|过账|审核|下推|付款|支付|转账|结算|删除|作废|确认|submit|approve|reject|post|pay|transfer|delete|audit)/i;
    const isPwd = (el) => {
      const tag = (el.tagName || '').toLowerCase();
      if (tag !== 'input' && tag !== 'textarea') return false;
      const t = (el.getAttribute('type') || '').toLowerCase();
      if (t === 'password') return true;
      const meta = (el.name || '') + ' ' + (el.id || '') + ' ' + (el.getAttribute('placeholder') || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('data-fieldid') || '') + ' ' + (el.getAttribute('data-kdfield') || '') + ' ' + (el.getAttribute('attrcode') || '');
      return PASSWORD_RE.test(meta);
    };
    const els = document.querySelectorAll('input, button, select, textarea, a[href], [role="button"], [data-fieldid], [data-kdfield], [attrcode], [widgetname]');
    const nodes = [];
    let idx = 0;
    for (const el of els) {
      if (nodes.length >= 160) break;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (tag === 'input' && type === 'hidden') continue;
      idx += 1;
      el.setAttribute('data-haflow-idx', String(idx));
      const semanticKey = el.getAttribute('data-fieldid') || el.getAttribute('data-kdfield') || el.getAttribute('attrcode') || el.getAttribute('widgetname') || el.getAttribute('name') || el.id || '';
      const selector = el.id ? '#' + el.id : semanticKey ? tag + '[name="' + semanticKey + '"]' : tag + '[data-haflow-idx="' + idx + '"]';
      if (isPwd(el)) {
        nodes.push({ tag, type: 'password', label: '[MASKED_PASSWORD_FIELD]', semanticKey, selector, framePath: ${safePath} });
        continue;
      }
      const text = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
      const label = (el.getAttribute('data-label') || el.getAttribute('aria-label') || el.getAttribute('placeholder') || text || semanticKey).trim();
      const value = (tag === 'input' || tag === 'textarea' || tag === 'select') ? String(el.value || '').trim().slice(0, 120) : undefined;
      const requiresHitl = tag === 'button' || type === 'submit' || el.getAttribute('role') === 'button' || WRITE_RE.test(label);
      nodes.push({ tag, type: type || undefined, semanticKey: semanticKey || undefined, label, value, selector, framePath: ${safePath}, requiresHitl: requiresHitl || undefined });
    }
    // Build a sanitized structural HTML fingerprint snippet with ZERO script/style or password attribute values
    let safeHtmlSnippet = '';
    if (document.body) {
      const clone = document.body.cloneNode(true);
      clone.querySelectorAll('script, style, noscript').forEach((n) => n.remove());
      clone.querySelectorAll('input, textarea').forEach((n) => {
        if (isPwd(n)) {
          n.removeAttribute('value');
          n.textContent = '';
          n.setAttribute('data-haflow-masked', 'true');
        }
      });
      safeHtmlSnippet = String(clone.innerHTML || '').slice(0, 6000);
    }
    return {
      framePath: ${safePath},
      frameDepth: ${safeDepth},
      url: location.href,
      title: document.title || location.hostname,
      htmlSnippet: safeHtmlSnippet,
      nodes
    };
  })();`;
}

function buildTargetedDraftFillScript(selector, value) {
  const safeSel = JSON.stringify(String(selector || ''));
  const safeVal = JSON.stringify(String(value ?? ''));
  return `(() => {
    const PASSWORD_RE = /(?:password|passwd|pwd|passcode|secret|pin|cvv|ukey|usbkey|ca_pin|token|密码|口令|密钥)/i;
    const WRITE_RE = /(?:提交|审批|通过|批准|驳回|过账|审核|付款|支付|转账|删除|作废|submit|approve|reject|post|pay|delete)/i;
    const el = document.querySelector(${safeSel});
    if (!el) return { ok: false, error: '未在目标 iframe 定位到控件' };
    const tag = (el.tagName || '').toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    const meta = (el.name || '') + ' ' + (el.id || '') + ' ' + (el.getAttribute('placeholder') || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.innerText || '');
    if (type === 'password' || PASSWORD_RE.test(meta)) {
      return { ok: false, blocked: true, error: '安全硬拦截：禁止自动填充密码/口令/UKey 输入框' };
    }
    if (tag === 'button' || type === 'submit' || WRITE_RE.test(meta)) {
      return { ok: false, requiresHitl: true, error: '安全硬拦截：禁止自动点击提交/审批/付款类写操作控件' };
    }
    el.value = ${safeVal};
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true };
  })();`;
}

function computeSubtreeFramePaths(mainFrame, maxDepth) {
  const result = [];
  function walk(frame, currentPath, depth) {
    if (!frame || depth > maxDepth) return;
    result.push({ frame, framePath: currentPath, depth });
    const children = Array.isArray(frame.frames) ? frame.frames : [];
    children.forEach((child, index) => {
      const childName = child.name ? `#${child.name}` : '';
      walk(child, `${currentPath} > iframe[${index}]${childName}`, depth + 1);
    });
  }
  walk(mainFrame, 'top', 0);
  return result;
}

function createControlledBrowserWindow() {
  const policy = loadEnterprisePolicy();
  const win = new BaseWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: `HAFlow 受控桌面浏览器壳 — ${policy.policyName}`,
    autoHideMenuBar: true,
  });

  const legacyView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload-legacy.js'),
      partition: policy.persistSessionPartition,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  const sidecarView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload-sidecar.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  win.contentView.addChildView(legacyView);
  win.contentView.addChildView(sidecarView);

  const layoutViews = () => {
    const [width, height] = win.getContentSize();
    const sideWidth = Math.min(Math.max(340, Number(policy.sidecarWidthPx) || 420), Math.floor(width * 0.45));
    const legacyWidth = Math.max(480, width - sideWidth);
    legacyView.setBounds({ x: 0, y: 0, width: legacyWidth, height });
    sidecarView.setBounds({ x: legacyWidth, y: 0, width: width - legacyWidth, height });
  };

  win.on('resize', layoutViews);
  layoutViews();

  // Strictly enforce enterprise allowlist & http/https-only navigation in legacy view
  legacyView.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isUrlAllowed(targetUrl, policy)) {
      event.preventDefault();
      sidecarView.webContents.send('haflow:navigation-blocked', {
        url: targetUrl,
        reason: '目标地址不在企业受控白名单或非 http/https 协议，已拦截',
      });
    }
  });

  legacyView.webContents.setWindowOpenHandler(({ url }) => {
    if (isUrlAllowed(url, policy)) {
      legacyView.webContents.loadURL(url).catch(() => {});
    } else {
      sidecarView.webContents.send('haflow:navigation-blocked', {
        url,
        reason: '弹窗地址不在企业受控白名单，已拦截',
      });
    }
    return { action: 'deny' };
  });

  legacyView.webContents.on('did-navigate', (_event, url) => {
    sidecarView.webContents.send('haflow:navigation-changed', {
      url,
      title: legacyView.webContents.getTitle(),
    });
  });

  if (policy.disableDevTools) {
    legacyView.webContents.on('before-input-event', (event, input) => {
      if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
        event.preventDefault();
      }
    });
  }

  // Register strict IPC handlers for sidecar <-> legacy view coordination
  ipcMain.handle('haflow:get-policy', () => ({
    policyName: policy.policyName,
    hubBaseUrl: policy.hubBaseUrl,
    defaultLegacyUrl: policy.defaultLegacyUrl,
    allowedHosts: policy.allowedHosts,
    maxIframeDepth: policy.maxIframeDepth,
    requireHitlForWrites: true,
    blockPasswordFields: true,
  }));

  ipcMain.handle('haflow:navigate-legacy', async (_event, targetUrl) => {
    if (!isUrlAllowed(targetUrl, policy)) {
      return { ok: false, error: '目标域名不在企业受控白名单或协议不合法（仅允许 http/https）' };
    }
    await legacyView.webContents.loadURL(String(targetUrl));
    return { ok: true, url: String(targetUrl) };
  });

  ipcMain.handle('haflow:dehydrate-all-frames', async () => {
    const mainFrame = legacyView.webContents.mainFrame;
    if (!mainFrame) return { ok: false, error: '左侧业务窗口尚未加载完成' };
    const entries = computeSubtreeFramePaths(mainFrame, Number(policy.maxIframeDepth) || 4);
    const frames = [];
    for (const entry of entries.slice(0, 16)) {
      if (!isUrlAllowed(entry.frame.url, policy)) continue;
      try {
        const snapshot = await entry.frame.executeJavaScript(
          buildFrameDehydrationScript(entry.framePath, entry.depth),
          true
        );
        if (snapshot) frames.push(snapshot);
      } catch {
        // Ignore detached or cross-origin restricted frames gracefully
      }
    }
    return {
      ok: true,
      pageUrl: legacyView.webContents.getURL(),
      pageTitle: legacyView.webContents.getTitle(),
      frameCount: frames.length,
      frames,
    };
  });

  ipcMain.handle('haflow:apply-approved-draft', async (_event, payload) => {
    const targetFramePath = String(payload?.framePath || 'top');
    const selector = String(payload?.selector || '');
    const value = payload?.value;
    if (!selector) return { ok: false, error: '缺少目标控件 selector' };
    const mainFrame = legacyView.webContents.mainFrame;
    const entries = computeSubtreeFramePaths(mainFrame, Number(policy.maxIframeDepth) || 4);
    const matched = entries.find((item) => item.framePath === targetFramePath);
    if (!matched) {
      return { ok: false, error: `未找到目标 iframe: ${targetFramePath}` };
    }
    return matched.frame.executeJavaScript(buildTargetedDraftFillScript(selector, value), true);
  });

  // Load initial URLs
  sidecarView.webContents.loadFile(path.join(__dirname, 'sidecar.html')).catch(() => {});
  if (isUrlAllowed(policy.defaultLegacyUrl, policy)) {
    legacyView.webContents.loadURL(policy.defaultLegacyUrl).catch(() => {});
  }
}

app.whenReady().then(() => {
  createControlledBrowserWindow();
  app.on('activate', () => {
    if (BaseWindow.getAllWindows().length === 0) {
      createControlledBrowserWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
