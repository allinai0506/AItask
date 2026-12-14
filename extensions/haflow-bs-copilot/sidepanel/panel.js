/* global chrome */
(() => {
  const serverUrlEl = document.getElementById('serverUrl');
  const tokenEl = document.getElementById('bearerToken');
  const connStatusEl = document.getElementById('connStatus');
  const domMetaEl = document.getElementById('domMeta');
  const domTreeEl = document.getElementById('domTree');
  const hitlListEl = document.getElementById('hitlList');

  let lastDehydrated = null;

  async function loadConfig() {
    const store = chrome.storage?.session || chrome.storage?.local;
    if (!store) return;
    const saved = await store.get(['haflowServerUrl', 'haflowBearerToken']);
    if (saved.haflowServerUrl) serverUrlEl.value = saved.haflowServerUrl;
    if (saved.haflowBearerToken) tokenEl.value = saved.haflowBearerToken;
  }

  async function getConfig() {
    const base = String(serverUrlEl.value || '').trim().replace(/\/$/, '');
    const token = String(tokenEl.value || '').trim();
    if (!/^https?:\/\//i.test(base)) throw new Error('请输入合法的 http/https HAFlow 服务端地址');
    if (!token) throw new Error('请输入当前员工的 Bearer 会话 Token');
    return { base, token };
  }

  async function apiCall(path, options = {}) {
    const { base, token } = await getConfig();
    const resp = await fetch(`${base}/api${path}`, {
      method: options.method || 'GET',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Requested-With': 'HAFlow-BS-Copilot',
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `请求失败 (${resp.status})`);
    return data;
  }

  document.getElementById('saveConn').addEventListener('click', async () => {
    try {
      const cfg = await getConfig();
      const store = chrome.storage?.session || chrome.storage?.local;
      if (store) await store.set({ haflowServerUrl: cfg.base, haflowBearerToken: cfg.token });
      const gw = await apiCall('/ai-base/gateway/overview');
      connStatusEl.textContent = `连接成功 · 网关模式: ${gw.policy.gatewayMode} · PII脱敏: ${gw.policy.piiRedactionEnabled ? '开启' : '关闭'}`;
      await refreshHitl();
    } catch (err) {
      connStatusEl.textContent = `连接失败：${err.message}`;
    }
  });

  document.getElementById('btnDehydrate').addEventListener('click', async () => {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error('未找到活动标签页');
      const snapResp = await chrome.tabs.sendMessage(tab.id, { type: 'HAFLOW_DEHYDRATE_DOM' });
      if (!snapResp?.ok) throw new Error('页面脚本未就绪，请刷新目标业务页面后重试');
      const result = await apiCall('/ai-base/bs/dehydrate', {
        method: 'POST',
        body: snapResp.snapshot,
      });
      lastDehydrated = result;
      domMetaEl.textContent = `已脱水：节省 ${result.tokenSavingPercent}% 字符 · 屏蔽密码框 ${result.maskedPasswordFields} 个 · 标注写控件 ${result.writeControlCount} 个`;
      domTreeEl.textContent = result.dehydratedTree || '(空页面)';
    } catch (err) {
      domMetaEl.textContent = `提取失败：${err.message}`;
    }
  });

  document.getElementById('btnCaptureSignal').addEventListener('click', async () => {
    try {
      if (!lastDehydrated) throw new Error('请先点击「提取当前页语义树」');
      const res = await apiCall('/ai-base/bs/capture-signal', {
        method: 'POST',
        body: {
          targetSystem: new URL(lastDehydrated.pageUrl || 'https://legacy.local').hostname,
          pageTitle: lastDehydrated.pageTitle,
          pageUrl: lastDehydrated.pageUrl,
          anomalySummary: `员工从老系统页面「${lastDehydrated.pageTitle}」手动采集业务异常，待 HAFlow 指挥中枢流转处理。`,
          dehydratedTree: lastDehydrated.dehydratedTree,
          createWorkItemDraft: false,
        },
      });
      domMetaEl.textContent = `已送入 HAFlow 收件箱：信号 ${res.signal.id}`;
    } catch (err) {
      domMetaEl.textContent = `采集失败：${err.message}`;
    }
  });

  async function refreshHitl() {
    try {
      const data = await apiCall('/ai-base/hitl/proposals?status=pending_confirmation');
      hitlListEl.textContent = '';
      const list = Array.isArray(data.proposals) ? data.proposals : [];
      if (list.length === 0) {
        const empty = document.createElement('div');
        empty.textContent = '当前无待人工确认的端侧写操作。';
        hitlListEl.appendChild(empty);
        return;
      }
      for (const p of list) {
        const box = document.createElement('div');
        box.style.border = '1px solid #f59e0b';
        box.style.borderRadius = '8px';
        box.style.padding = '8px';
        box.style.marginTop = '8px';
        box.style.background = '#fffbeb';

        const title = document.createElement('div');
        title.style.fontWeight = '600';
        title.textContent = `[${p.riskLevel.toUpperCase()}] ${p.summary}`;
        box.appendChild(title);

        const meta = document.createElement('div');
        meta.style.fontSize = '11px';
        meta.style.color = '#465b78';
        meta.textContent = `系统: ${p.targetSystem} · 动作: ${p.actionType} · 控件: ${p.targetSelector || '-'}`;
        box.appendChild(meta);

        const btnOk = document.createElement('button');
        btnOk.textContent = '人工确认放行';
        btnOk.addEventListener('click', async () => {
          await apiCall(`/ai-base/hitl/${encodeURIComponent(p.id)}/decide`, {
            method: 'POST',
            body: { approved: true, note: '浏览器侧边栏人工核对确认放行' },
          });
          await refreshHitl();
        });

        const btnNo = document.createElement('button');
        btnNo.className = 'danger';
        btnNo.textContent = '驳回';
        btnNo.addEventListener('click', async () => {
          await apiCall(`/ai-base/hitl/${encodeURIComponent(p.id)}/decide`, {
            method: 'POST',
            body: { approved: false, note: '浏览器侧边栏人工驳回' },
          });
          await refreshHitl();
        });

        box.appendChild(btnOk);
        box.appendChild(btnNo);
        hitlListEl.appendChild(box);
      }
    } catch (err) {
      hitlListEl.textContent = `刷新失败：${err.message}`;
    }
  }

  document.getElementById('btnRefreshHitl').addEventListener('click', () => { void refreshHitl(); });
  void loadConfig();
})();
