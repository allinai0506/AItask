/**
 * HAFlow Controlled Desktop Browser — Sidecar UI Controller
 * Uses DOM textContent/createElement exclusively (zero innerHTML).
 */
'use strict';

(() => {
  const policySubtitle = document.getElementById('policySubtitle');
  const legacyUrlInput = document.getElementById('legacyUrl');
  const hubBaseUrlInput = document.getElementById('hubBaseUrl');
  const bearerTokenInput = document.getElementById('bearerToken');
  const statusBox = document.getElementById('statusBox');
  const resultList = document.getElementById('resultList');
  const btnNavigate = document.getElementById('btnNavigate');
  const btnDehydrate = document.getElementById('btnDehydrate');

  function setStatus(msg) {
    statusBox.textContent = String(msg || '');
  }

  function clearResults() {
    while (resultList.firstChild) {
      resultList.removeChild(resultList.firstChild);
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

  async function init() {
    if (!window.haflowShell) {
      setStatus('未检测到受控桌面桥接接口 (haflowShell)');
      return;
    }
    const policy = await window.haflowShell.getPolicy();
    policySubtitle.textContent = `${policy.policyName} · 允许域名: ${(policy.allowedHosts || []).join(', ')}`;
    legacyUrlInput.value = policy.defaultLegacyUrl || '';
    hubBaseUrlInput.value = policy.hubBaseUrl || 'http://localhost:3000';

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
    clearResults();
    const raw = await window.haflowShell.dehydrateAllFrames();
    if (!raw || !raw.ok) {
      setStatus(`穿透失败：${raw?.error || '未知错误'}`);
      return;
    }

    appendResultItem(
      `端侧捕获 ${raw.frameCount} 个帧`,
      `页面：${raw.pageTitle || raw.pageUrl}`
    );

    const token = String(bearerTokenInput.value || '').trim();
    const hubBase = String(hubBaseUrlInput.value || '').replace(/\/+$/, '');
    if (!token || !hubBase) {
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
      const resp = await fetch(`${hubBase}/api/ai-base/m4/dehydrate-multiframe`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          frames: (raw.frames || []).map((f) => ({
            framePath: f.framePath,
            frameUrl: f.url,
            pageTitle: f.title,
            rawHtml: f.htmlSnippet || '',
            nodes: Array.isArray(f.nodes) ? f.nodes : undefined,
          })),
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setStatus(`中枢解析返回 ${resp.status}：${data?.error || '请求失败'}`);
        return;
      }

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
    } catch (err) {
      setStatus(`连接 HAFlow 中枢失败：${err instanceof Error ? err.message : String(err)}`);
    }
  });

  void init();
})();
