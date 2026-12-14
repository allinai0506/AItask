/**
 * HAFlow Controlled Desktop Browser — Sidecar UI Controller
 * Uses DOM textContent/createElement exclusively (never assigns HTML markup).
 * Strictly pins outbound API calls to the enterprise-policy `hubBaseUrl` origin.
 */
'use strict';

(() => {
  const policySubtitle = document.getElementById('policySubtitle');
  const legacyUrlInput = document.getElementById('legacyUrl');
  const hubBaseUrlInput = document.getElementById('hubBaseUrl');
  const bearerTokenInput = document.getElementById('bearerToken');
  const statusBox = document.getElementById('statusBox');
  const resultList = document.getElementById('resultList');
  const hitlList = document.getElementById('hitlList');
  const btnNavigate = document.getElementById('btnNavigate');
  const btnDehydrate = document.getElementById('btnDehydrate');
  const btnCaptureSignal = document.getElementById('btnCaptureSignal');
  const btnRefreshHitl = document.getElementById('btnRefreshHitl');

  let lockedHubBase = 'http://localhost:3000';
  let lastSnapshotMeta = null;

  function setStatus(msg) {
    statusBox.textContent = String(msg || '');
  }

  function clearEl(el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function appendResultItem(title, detail) {
    const div = document.createElement('div');
    div.className = 'item';
    const strong = document.createElement('strong');
    strong.textContent = title;
    const p = document.createElement('div');
    p.textContent = detail;
    div.appendChild(strong);
    div.appendChild(p);
    resultList.appendChild(div);
  }

  async function hubApi(path, options = {}) {
    const token = String(bearerTokenInput.value || '').trim();
    if (!token) throw new Error('请先输入当前员工的 Bearer 会话令牌');
    const parsed = new URL(lockedHubBase);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('企业策略中的 HAFlow 中枢地址协议非法');
    }
    const resp = await fetch(`${lockedHubBase}/api${path}`, {
      method: options.method || 'GET',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Requested-With': 'HAFlow-Controlled-Browser',
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data?.error || `中枢返回 HTTP ${resp.status}`);
    return data;
  }

  async function refreshHitl() {
    clearEl(hitlList);
    try {
      const data = await hubApi('/ai-base/hitl/proposals?status=pending_confirmation');
      const items = Array.isArray(data.proposals) ? data.proposals : [];
      if (items.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'item';
        empty.textContent = '当前无待人工确认的写操作提案。';
        hitlList.appendChild(empty);
        return;
      }
      items.forEach((p) => {
        const card = document.createElement('div');
        card.className = 'hitl-item';

        const title = document.createElement('strong');
        title.textContent = `[${String(p.riskLevel || 'high').toUpperCase()}] ${p.summary}`;
        card.appendChild(title);

        const meta = document.createElement('div');
        meta.textContent = `系统：${p.targetSystem} · 动作：${p.actionType} · 定位：${p.targetSelector || '-'}`;
        card.appendChild(meta);

        const row = document.createElement('div');
        row.className = 'row';

        const btnApprove = document.createElement('button');
        btnApprove.type = 'button';
        btnApprove.textContent = '人工确认放行';
        btnApprove.addEventListener('click', async () => {
          try {
            await hubApi(`/ai-base/hitl/${encodeURIComponent(p.id)}/decide`, {
              method: 'POST',
              body: { approved: true, note: '受控桌面浏览器壳人工确认放行' },
            });
            setStatus(`已放行 HITL 提案 ${p.id}`);
            await refreshHitl();
          } catch (err) {
            setStatus(`放行失败：${err instanceof Error ? err.message : String(err)}`);
          }
        });

        const btnReject = document.createElement('button');
        btnReject.type = 'button';
        btnReject.className = 'danger';
        btnReject.textContent = '驳回';
        btnReject.addEventListener('click', async () => {
          try {
            await hubApi(`/ai-base/hitl/${encodeURIComponent(p.id)}/decide`, {
              method: 'POST',
              body: { approved: false, note: '受控桌面浏览器壳人工驳回' },
            });
            setStatus(`已驳回 HITL 提案 ${p.id}`);
            await refreshHitl();
          } catch (err) {
            setStatus(`驳回失败：${err instanceof Error ? err.message : String(err)}`);
          }
        });

        row.appendChild(btnApprove);
        row.appendChild(btnReject);
        card.appendChild(row);
        hitlList.appendChild(card);
      });
    } catch (err) {
      const msg = document.createElement('div');
      msg.className = 'item';
      msg.textContent = `加载待确认提案失败：${err instanceof Error ? err.message : String(err)}`;
      hitlList.appendChild(msg);
    }
  }

  async function init() {
    if (!window.haflowShell) {
      setStatus('未检测到受控桌面桥接接口 (haflowShell)');
      return;
    }
    const policy = await window.haflowShell.getPolicy();
    lockedHubBase = String(policy.hubBaseUrl || 'http://localhost:3000').trim().replace(/\/+$/, '');
    policySubtitle.textContent = `${policy.policyName} · 允许域名: ${(policy.allowedHosts || []).join(', ')}`;
    legacyUrlInput.value = policy.defaultLegacyUrl || '';
    hubBaseUrlInput.value = lockedHubBase;

    window.haflowShell.onNavigationChanged((info) => {
      if (info && info.url) legacyUrlInput.value = info.url;
      setStatus(`左侧已加载：${info?.title || info?.url || ''}`);
    });
    window.haflowShell.onNavigationBlocked((info) => {
      setStatus(`安全拦截：${info?.reason || '地址不在白名单'} (${info?.url || ''})`);
    });
  }

  btnNavigate.addEventListener('click', async () => {
    const res = await window.haflowShell.navigateLegacy(legacyUrlInput.value);
    if (!res.ok) {
      setStatus(`跳转被拒绝：${res.error}`);
    }
  });

  btnDehydrate.addEventListener('click', async () => {
    setStatus('正在穿透主页面及所有受控 iframe 提取语义表单...');
    clearEl(resultList);
    const raw = await window.haflowShell.dehydrateAllFrames();
    if (!raw || !raw.ok) {
      setStatus(`穿透失败：${raw?.error || '未知错误'}`);
      return;
    }

    appendResultItem(`端侧捕获 ${raw.frameCount} 个帧`, `页面：${raw.pageTitle || raw.pageUrl}`);

    const token = String(bearerTokenInput.value || '').trim();
    if (!token) {
      (raw.frames || []).forEach((f) => {
        appendResultItem(
          `帧 ${f.framePath} (深度 ${f.frameDepth})`,
          `提取控件 ${(f.nodes || []).length} 个（未填 Bearer Token，仅本地展示）`
        );
      });
      setStatus('已完成端侧多帧穿透（如需匹配 HAFlow 厂商适配器库与 PII 脱敏，请填写登录 Token）。');
      return;
    }

    try {
      const data = await hubApi('/ai-base/m4/dehydrate-multiframe', {
        method: 'POST',
        body: {
          frames: (raw.frames || []).map((f) => ({
            framePath: f.framePath,
            frameUrl: f.url,
            pageTitle: f.title,
            rawHtml: f.htmlSnippet || '',
            nodes: Array.isArray(f.nodes) ? f.nodes : undefined,
          })),
        },
      });

      lastSnapshotMeta = {
        targetSystem: data.matchedAdapter?.vendorName || '存量 B/S 系统',
        pageTitle: raw.pageTitle || data.matchedAdapter?.vendorName || '老系统页面',
        pageUrl: raw.pageUrl || '',
        dehydratedTree: data.dehydratedSummary || '',
      };

      appendResultItem(
        `命中厂商适配器：${data.matchedAdapter?.vendorName || data.matchedAdapter?.vendorCode || '通用'}`,
        `穿透帧数 ${data.frameCount} · 提取控件 ${data.totalControls || 0} · 脱敏密码框 ${data.maskedPasswordCount || 0} · 拦截写按钮 ${data.writeControlCount || 0}`
      );
      (data.controls || []).slice(0, 12).forEach((ctrl) => {
        appendResultItem(
          `${ctrl.label || ctrl.vendorFieldId || ctrl.selector} [${ctrl.framePath}]`,
          `值：${ctrl.isPasswordMasked ? '[已脱敏]' : ctrl.valuePreview || '(空)'}${ctrl.isWriteControl ? ' · 写操作需 HITL 确认' : ''}`
        );
      });
      setStatus('已完成全层级 iframe 穿透、厂商适配与 PII 脱敏。');
      await refreshHitl();
    } catch (err) {
      setStatus(`连接 HAFlow 中枢失败：${err instanceof Error ? err.message : String(err)}`);
    }
  });

  btnCaptureSignal.addEventListener('click', async () => {
    if (!lastSnapshotMeta) {
      setStatus('请先执行「全层级 iframe 穿透脱水」再采集异常至收件箱。');
      return;
    }
    try {
      const res = await hubApi('/ai-base/bs/capture-signal', {
        method: 'POST',
        body: {
          targetSystem: lastSnapshotMeta.targetSystem,
          pageTitle: lastSnapshotMeta.pageTitle,
          pageUrl: lastSnapshotMeta.pageUrl,
          anomalySummary: `受控桌面壳从「${lastSnapshotMeta.pageTitle}」采集异常上下文，送入 HAFlow 收件箱流转。`,
          dehydratedTree: lastSnapshotMeta.dehydratedTree,
          createWorkItemDraft: false,
        },
      });
      setStatus(`已送入 HAFlow 收件箱：信号 ${res.signal?.id || ''}`);
    } catch (err) {
      setStatus(`采集失败：${err instanceof Error ? err.message : String(err)}`);
    }
  });

  btnRefreshHitl.addEventListener('click', () => {
    void refreshHitl();
  });

  void init();
})();
