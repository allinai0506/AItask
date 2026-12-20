/* global chrome */
(() => {
  const serverUrlEl = document.getElementById('serverUrl');
  const tokenEl = document.getElementById('bearerToken');
  const ticketEl = document.getElementById('embedTicket');
  const connStatusEl = document.getElementById('connStatus');

  // Tabs
  const tabApproval = document.getElementById('tabApproval');
  const tabM4 = document.getElementById('tabM4');
  const paneApproval = document.getElementById('paneApproval');
  const paneM4 = document.getElementById('paneM4');

  // Approval Copilot controls
  const apTitleEl = document.getElementById('apTitle');
  const apProcessEl = document.getElementById('apProcess');
  const apAmountEl = document.getElementById('apAmount');
  const apApplicantEl = document.getElementById('apApplicant');
  const apExternalIdEl = document.getElementById('apExternalId');
  const apContentEl = document.getElementById('apContent');
  const apStatusEl = document.getElementById('apStatus');
  const apResultEl = document.getElementById('apResult');
  const apDecisionBoxEl = document.getElementById('apDecisionBox');
  const apDecisionLabelEl = document.getElementById('apDecisionLabel');
  const apEngineLabelEl = document.getElementById('apEngineLabel');
  const apReasonEl = document.getElementById('apReason');
  const apRiskChipsEl = document.getElementById('apRiskChips');
  const apKnowledgeBoxEl = document.getElementById('apKnowledgeBox');
  const apKnowledgeListEl = document.getElementById('apKnowledgeList');
  const apOpinionEl = document.getElementById('apOpinion');

  // M4 Dehydrator & HITL controls
  const domMetaEl = document.getElementById('domMeta');
  const domTreeEl = document.getElementById('domTree');
  const hitlListEl = document.getElementById('hitlList');

  let lastDehydrated = null;
  let lastRemarkTarget = null; // { frameId, framePath, selector }
  let lastSourceSystem = '泛微OA';
  let lastLedgerId = null;
  let lastSuggestedNote = '';

  const DECISION_LABELS = {
    suggest_approve: '建议通过',
    suggest_reject: '建议退回',
    must_review: '必须亲审',
  };

  function setStatus(el, msg, isErr = false) {
    el.textContent = msg;
    el.className = isErr ? 'status err' : 'status';
  }

  function switchTab(mode) {
    const showApproval = mode === 'approval';
    tabApproval.classList.toggle('active', showApproval);
    tabM4.classList.toggle('active', !showApproval);
    paneApproval.classList.toggle('hidden', !showApproval);
    paneM4.classList.toggle('hidden', showApproval);
  }

  tabApproval.addEventListener('click', () => switchTab('approval'));
  tabM4.addEventListener('click', () => switchTab('m4'));

  async function loadConfig() {
    if (chrome.storage?.local) {
      const savedLocal = await chrome.storage.local.get(['haflowServerUrl']);
      if (savedLocal.haflowServerUrl) serverUrlEl.value = savedLocal.haflowServerUrl;
    }
    // Security invariant: Bearer session token is stored ONLY in chrome.storage.session (memory-only), never on disk.
    if (chrome.storage?.session) {
      const savedSession = await chrome.storage.session.get(['haflowBearerToken']);
      if (savedSession.haflowBearerToken) tokenEl.value = savedSession.haflowBearerToken;
    }
  }

  function getServerBase() {
    const base = String(serverUrlEl.value || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(base)) throw new Error('请输入合法的 http/https HAFlow 服务端地址');
    return base;
  }

  async function getConfig() {
    const base = getServerBase();
    const token = String(tokenEl.value || '').trim();
    if (!token) throw new Error('请先填入会话 Token 或使用一次性免登票据换票登录');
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

  function parseAmountWan(rawText) {
    if (!rawText) return '';
    const cleaned = String(rawText).replace(/,/g, '').trim();
    const wanMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*万/);
    if (wanMatch) return wanMatch[1];
    const numMatch = cleaned.match(/(\d+(?:\.\d+)?)/);
    if (!numMatch) return '';
    const num = Number(numMatch[1]);
    if (!Number.isFinite(num)) return '';
    return num >= 1000 ? String(Number((num / 10000).toFixed(4))) : String(num);
  }

  function extractRemarkCandidate(frames) {
    const remarkRe = /(?:remark|opinion|comment|签批|意见|批注|审批意见)/i;
    for (const f of frames) {
      const nodes = Array.isArray(f.nodes) ? f.nodes : [];
      for (const n of nodes) {
        if (n.type === 'password') continue;
        const tag = String(n.tag || '').toLowerCase();
        if (tag !== 'textarea' && tag !== 'input') continue;
        const meta = `${n.name || ''} ${n.id || ''} ${n.label || ''} ${n.placeholder || ''} ${n.semanticKey || ''}`;
        if (remarkRe.test(meta) && n.selector) {
          return { frameId: typeof f.frameId === 'number' ? f.frameId : 0, framePath: f.framePath || 'top', selector: n.selector };
        }
      }
    }
    return null;
  }

  function populateApprovalFromFrames(aggregated) {
    const frames = Array.isArray(aggregated.frames) ? aggregated.frames : [];
    const vendorName = aggregated.vendorHint?.vendorName || '泛微OA';
    lastSourceSystem = /泛微|weaver/i.test(vendorName) ? '泛微OA' : vendorName;
    lastRemarkTarget = extractRemarkCandidate(frames);

    const allNodes = frames.flatMap((f) => (Array.isArray(f.nodes) ? f.nodes : []));
    const findValue = (re) => {
      for (const n of allNodes) {
        if (n.type === 'password') continue;
        const meta = `${n.name || ''} ${n.id || ''} ${n.label || ''} ${n.semanticKey || ''}`;
        if (re.test(meta) && (n.value || n.text)) {
          return String(n.value || n.text).trim();
        }
      }
      return '';
    };

    const reqIdMatch = String(aggregated.pageUrl || '').match(/[?&]requestid=([^&#]+)/i);
    if (reqIdMatch) apExternalIdEl.value = decodeURIComponent(reqIdMatch[1]);
    else if (!apExternalIdEl.value) apExternalIdEl.value = findValue(/requestid|billno|单据号|编号/i);

    const titleFromDom = findValue(/requestname|workflow.?title|单据标题|标题/i);
    apTitleEl.value = (titleFromDom || aggregated.pageTitle || '').slice(0, 120);
    if (!apProcessEl.value) apProcessEl.value = findValue(/workflow.?name|process.?name|流程名称|流程/i);
    if (!apApplicantEl.value) apApplicantEl.value = findValue(/creatername|applicant|发起人|申请人/i);
    const amountCandidate = findValue(/amount|je|金额|合同额|总价|预算/i);
    if (amountCandidate) apAmountEl.value = parseAmountWan(amountCandidate);

    const summaryLines = [];
    for (const n of allNodes) {
      if (n.type === 'password' || summaryLines.length >= 25) continue;
      if (n.tag === 'button' || n.requiresHitl) continue;
      const val = String(n.value || '').trim();
      const lbl = String(n.label || '').trim();
      if (val && lbl && lbl !== val) summaryLines.push(`${lbl}: ${val}`);
      else if (n.text && n.text.length >= 6 && /^h[1-3]$/i.test(n.tag || '')) summaryLines.push(n.text);
    }
    apContentEl.value = summaryLines.join('\n').slice(0, 4000);
  }

  function renderPreReviewResult(data) {
    apResultEl.classList.remove('hidden');
    const item = data.item || {};
    const decision = item.decision || 'must_review';
    apDecisionBoxEl.className = `decision ${decision}`;
    apDecisionLabelEl.textContent = DECISION_LABELS[decision] || decision;
    apEngineLabelEl.textContent =
      item.engineSource === 'llm_preference'
        ? 'AI 深度预审'
        : item.engineSource === 'rule'
          ? '规则引擎命中'
          : '保守兜底';
    apReasonEl.textContent = item.reason || '';

    apRiskChipsEl.textContent = '';
    const flags = Array.isArray(item.riskFlags) ? item.riskFlags : [];
    for (const flag of flags) {
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.textContent = String(flag);
      apRiskChipsEl.appendChild(chip);
    }

    const refs = Array.isArray(data.matchedKnowledgeRefs) ? data.matchedKnowledgeRefs : [];
    apKnowledgeListEl.textContent = '';
    if (refs.length > 0) {
      apKnowledgeBoxEl.classList.remove('hidden');
      for (const r of refs) {
        const div = document.createElement('div');
        div.className = 'k-item';
        const st = document.createElement('strong');
        st.textContent = `${r.title} [${r.severity}]`;
        const sub = document.createElement('span');
        sub.textContent = r.policyRef || r.scenario || '';
        div.appendChild(st);
        div.appendChild(sub);
        apKnowledgeListEl.appendChild(div);
      }
    } else {
      apKnowledgeBoxEl.classList.add('hidden');
    }

    apOpinionEl.value = item.suggestedNote || '';
    lastLedgerId = data.ledgerId || null;
    lastSuggestedNote = String(item.suggestedNote || '').trim();
  }

  function reportCopilotFeedback(finalOpinion) {
    if (!lastLedgerId) return;
    const trimmed = String(finalOpinion || '').trim();
    const action = trimmed === lastSuggestedNote ? 'adopted_direct' : 'adopted_edited';
    void apiCall(`/approval-agent/embed-ledger/${encodeURIComponent(lastLedgerId)}/feedback`, {
      method: 'POST',
      body: { action, finalOpinion: trimmed || null },
    }).catch(() => {});
  }

  // ---- Connection & One-Time Ticket Exchange ----
  document.getElementById('btnExchangeTicket').addEventListener('click', async () => {
    try {
      const base = getServerBase();
      const ticket = String(ticketEl.value || '').trim();
      if (ticket.length < 20) throw new Error('请输入有效的一次性免登票据');
      const resp = await fetch(`${base}/api/auth/embed-exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'HAFlow-BS-Copilot' },
        body: JSON.stringify({ ticket, purpose: 'copilot_sidepanel' }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || `换票失败 (${resp.status})`);
      tokenEl.value = data.token;
      ticketEl.value = '';
      if (chrome.storage?.local) await chrome.storage.local.set({ haflowServerUrl: base });
      if (chrome.storage?.session) await chrome.storage.session.set({ haflowBearerToken: data.token });
      setStatus(connStatusEl, `免登换票成功 · 当前用户：${data.user?.name || '已认证'}（令牌仅存内存）`);
    } catch (err) {
      setStatus(connStatusEl, `换票失败：${err.message}`, true);
    }
  });

  document.getElementById('saveConn').addEventListener('click', async () => {
    try {
      const cfg = await getConfig();
      if (chrome.storage?.local) await chrome.storage.local.set({ haflowServerUrl: cfg.base });
      if (chrome.storage?.session) await chrome.storage.session.set({ haflowBearerToken: cfg.token });
      const caps = await apiCall('/system/capabilities');
      setStatus(
        connStatusEl,
        `连接成功 · 档位：${caps.profileId || 'full'} · 启用包：${(caps.enabledPacks || []).join(', ')}`
      );
      if (Array.isArray(caps.enabledPacks) && caps.enabledPacks.includes('pack-aibase')) {
        await refreshHitl().catch(() => {});
      }
    } catch (err) {
      setStatus(connStatusEl, `连接失败：${err.message}`, true);
    }
  });

  document.getElementById('btnOpenEmbedCard').addEventListener('click', async () => {
    try {
      const cfg = await getConfig();
      const ticketRes = await apiCall('/auth/embed-ticket', {
        method: 'POST',
        body: {
          purpose: 'embed_approval_card',
          externalId: apExternalIdEl.value.trim() || undefined,
        },
      });
      const url = new URL(`${cfg.base}${ticketRes.embedUrlPath || '/embed/approval-card'}`);
      url.searchParams.set('ticket', ticketRes.ticket);
      if (apExternalIdEl.value.trim()) url.searchParams.set('externalId', apExternalIdEl.value.trim());
      if (apTitleEl.value.trim()) url.searchParams.set('title', apTitleEl.value.trim());
      if (apProcessEl.value.trim()) url.searchParams.set('processName', apProcessEl.value.trim());
      if (apAmountEl.value.trim()) url.searchParams.set('amountWan', apAmountEl.value.trim());
      if (apApplicantEl.value.trim()) url.searchParams.set('applicant', apApplicantEl.value.trim());
      if (apContentEl.value.trim()) url.searchParams.set('content', apContentEl.value.trim().slice(0, 1200));
      if (chrome.tabs?.create) {
        await chrome.tabs.create({ url: url.toString() });
      }
      setStatus(connStatusEl, '已签发 60 秒单次免登票据并打开审批副驾卡片');
    } catch (err) {
      setStatus(connStatusEl, `打开失败：${err.message}`, true);
    }
  });

  document.getElementById('btnOpenEmbedDocStudio').addEventListener('click', async () => {
    try {
      const cfg = await getConfig();
      const ticketRes = await apiCall('/auth/embed-ticket', {
        method: 'POST',
        body: {
          purpose: 'embed_docstudio',
          externalId: apExternalIdEl.value.trim() || undefined,
        },
      });
      const url = new URL(`${cfg.base}${ticketRes.embedUrlPath || '/embed/docstudio'}`);
      url.searchParams.set('ticket', ticketRes.ticket);
      if (apTitleEl.value.trim()) url.searchParams.set('title', apTitleEl.value.trim());
      if (apContentEl.value.trim()) url.searchParams.set('sourceText', apContentEl.value.trim().slice(0, 1200));
      if (chrome.tabs?.create) {
        await chrome.tabs.create({ url: url.toString() });
      }
      setStatus(connStatusEl, '已签发 60 秒单次免登票据并打开合规审查卡片');
    } catch (err) {
      setStatus(connStatusEl, `打开失败：${err.message}`, true);
    }
  });

  // ---- Approval Copilot Actions ----
  document.getElementById('btnExtractApproval').addEventListener('click', async () => {
    try {
      const aggregated = await chrome.runtime.sendMessage({ type: 'HAFLOW_AGGREGATE_TAB_FRAMES' });
      if (!aggregated || !aggregated.ok || !Array.isArray(aggregated.frames) || aggregated.frames.length === 0) {
        throw new Error('当前页面未检测到可提取内容，请刷新目标 OA 页面后重试');
      }
      populateApprovalFromFrames(aggregated);
      setStatus(
        apStatusEl,
        `已识别「${aggregated.vendorHint?.vendorName || '通用页面'}」，穿透 ${aggregated.frameCount} 帧${lastRemarkTarget ? ' · 已定位原生意见框' : ' · 未自动定位意见框（回填将降级复制）'}`
      );
    } catch (err) {
      setStatus(apStatusEl, `提取失败：${err.message}`, true);
    }
  });

  async function runCopilotPreReview(useAi) {
    try {
      const title = apTitleEl.value.trim();
      if (!title) throw new Error('请先填写或读取审批单标题');
      setStatus(apStatusEl, useAi ? '正在请求 HAFlow 大模型深度研判...' : '正在执行个人规则与制度依据预审...');
      const data = await apiCall('/approval-agent/embed-pre-review', {
        method: 'POST',
        body: {
          externalId: apExternalIdEl.value.trim() || undefined,
          sourceSystem: lastSourceSystem || '泛微OA',
          title,
          processName: apProcessEl.value.trim() || undefined,
          applicant: apApplicantEl.value.trim() || undefined,
          amountWan: apAmountEl.value.trim() !== '' ? Number(apAmountEl.value) : null,
          detailText: apContentEl.value.trim(),
          useAi,
        },
      });
      renderPreReviewResult(data);
      if (useAi) {
        setStatus(apStatusEl, data.aiMessage || '深度 AI 研判完成', data.aiStatus !== 'completed');
      } else {
        setStatus(apStatusEl, '预审完成（最终提交仍需您在原 OA 页面人工点击）');
      }
    } catch (err) {
      setStatus(apStatusEl, `预审失败：${err.message}`, true);
    }
  }

  document.getElementById('btnRunPreReview').addEventListener('click', () => { void runCopilotPreReview(false); });
  document.getElementById('btnRunAiReview').addEventListener('click', () => { void runCopilotPreReview(true); });

  document.getElementById('btnCopyOpinion').addEventListener('click', async () => {
    const opinion = apOpinionEl.value.trim();
    if (!opinion) return;
    try {
      await navigator.clipboard.writeText(opinion);
      setStatus(apStatusEl, '已复制建议审批意见');
      reportCopilotFeedback(opinion);
    } catch {
      setStatus(apStatusEl, '剪贴板不可用，请手动复制', true);
    }
  });

  document.getElementById('btnFillPageOpinion').addEventListener('click', async () => {
    const opinion = apOpinionEl.value.trim();
    if (!opinion) {
      setStatus(apStatusEl, '请先生成或填写审批意见', true);
      return;
    }
    if (!lastRemarkTarget) {
      try {
        await navigator.clipboard.writeText(opinion);
        setStatus(apStatusEl, '未自动定位到原生意见框，已将意见复制到剪贴板');
        reportCopilotFeedback(opinion);
      } catch {
        setStatus(apStatusEl, '未自动定位到原生意见框，请手动复制', true);
      }
      return;
    }
    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'HAFLOW_DISPATCH_FRAME_DRAFT',
        frameId: lastRemarkTarget.frameId,
        targetFramePath: lastRemarkTarget.framePath,
        selector: lastRemarkTarget.selector,
        value: opinion,
      });
      if (resp && resp.ok) {
        setStatus(apStatusEl, `已安全回填至 ${lastRemarkTarget.framePath} → ${lastRemarkTarget.selector}，请核对后提交`);
        reportCopilotFeedback(opinion);
      } else {
        setStatus(apStatusEl, `回填被拦截或未成功：${resp?.error || '目标输入框不可写'}`, true);
      }
    } catch (err) {
      setStatus(apStatusEl, `回填失败：${err.message}`, true);
    }
  });

  // ---- Preserved M4 Multi-iframe Dehydration & HITL ----
  document.getElementById('btnDehydrate').addEventListener('click', async () => {
    try {
      const aggregated = await chrome.runtime.sendMessage({ type: 'HAFLOW_AGGREGATE_TAB_FRAMES' });
      if (aggregated && aggregated.ok && Array.isArray(aggregated.frames) && aggregated.frames.length > 0) {
        const result = await apiCall('/ai-base/m4/dehydrate-multiframe', {
          method: 'POST',
          body: {
            frames: aggregated.frames.map((f) => ({
              framePath: f.framePath || 'top',
              frameUrl: f.pageUrl || '',
              pageTitle: f.pageTitle || '',
              nodes: Array.isArray(f.nodes) ? f.nodes : [],
            })),
          },
        });
        lastDehydrated = {
          pageTitle: aggregated.pageTitle || result.matchedAdapter?.vendorName || '存量 B/S 页面',
          pageUrl: aggregated.pageUrl || '',
          dehydratedTree: result.dehydratedSummary || '',
          vendorName: result.matchedAdapter?.vendorName || '',
        };
        setStatus(
          domMetaEl,
          `命中 ${result.matchedAdapter?.vendorName || '通用'} · 穿透 ${result.frameCount} 帧（深度 ${result.maxDepthObserved}）` +
            ` · 控件 ${result.totalControls} · 密码屏蔽 ${result.maskedPasswordCount} · 写控件 ${result.writeControlCount}`
        );
        domTreeEl.textContent = result.dehydratedSummary || '(空页面)';
        return;
      }

      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error('未找到活动标签页');
      const snapResp = await chrome.tabs.sendMessage(tab.id, { type: 'HAFLOW_DEHYDRATE_DOM' });
      if (!snapResp?.ok) throw new Error('页面脚本未就绪，请刷新目标业务页面后重试');
      const result = await apiCall('/ai-base/bs/dehydrate', {
        method: 'POST',
        body: snapResp.snapshot,
      });
      lastDehydrated = result;
      setStatus(
        domMetaEl,
        `已脱水（顶层帧）：节省 ${result.tokenSavingPercent}% 字符 · 屏蔽密码框 ${result.maskedPasswordFields} 个 · 标注写控件 ${result.writeControlCount} 个`
      );
      domTreeEl.textContent = result.dehydratedTree || '(空页面)';
    } catch (err) {
      setStatus(domMetaEl, `提取失败：${err.message}`, true);
    }
  });

  document.getElementById('btnCaptureSignal').addEventListener('click', async () => {
    try {
      if (!lastDehydrated) throw new Error('请先点击「全帧穿透脱水」');
      const targetHost = (() => {
        try {
          return new URL(lastDehydrated.pageUrl || 'https://legacy.local').hostname;
        } catch {
          return lastDehydrated.vendorName || 'legacy.local';
        }
      })();
      const res = await apiCall('/ai-base/bs/capture-signal', {
        method: 'POST',
        body: {
          targetSystem: lastDehydrated.vendorName || targetHost,
          pageTitle: lastDehydrated.pageTitle,
          pageUrl: lastDehydrated.pageUrl,
          anomalySummary: `员工从老系统页面「${lastDehydrated.pageTitle}」手动采集业务异常，待 HAFlow 指挥中枢流转处理。`,
          dehydratedTree: lastDehydrated.dehydratedTree,
          createWorkItemDraft: false,
        },
      });
      setStatus(domMetaEl, `已送入 HAFlow 收件箱：信号 ${res.signal.id}`);
    } catch (err) {
      setStatus(domMetaEl, `采集失败：${err.message}`, true);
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
        box.className = 'hitl-item';

        const title = document.createElement('div');
        title.style.fontWeight = '600';
        title.textContent = `[${String(p.riskLevel || 'high').toUpperCase()}] ${p.summary}`;
        box.appendChild(title);

        const meta = document.createElement('div');
        meta.style.fontSize = '11px';
        meta.style.color = '#465b78';
        meta.textContent = `系统: ${p.targetSystem} · 动作: ${p.actionType} · 控件: ${p.targetSelector || '-'}`;
        box.appendChild(meta);

        const row = document.createElement('div');
        row.className = 'row';

        const btnOk = document.createElement('button');
        btnOk.type = 'button';
        btnOk.textContent = '人工确认放行';
        btnOk.addEventListener('click', async () => {
          await apiCall(`/ai-base/hitl/${encodeURIComponent(p.id)}/decide`, {
            method: 'POST',
            body: { approved: true, note: '浏览器侧边栏人工核对确认放行' },
          });
          await refreshHitl();
        });

        const btnNo = document.createElement('button');
        btnNo.type = 'button';
        btnNo.className = 'danger';
        btnNo.textContent = '驳回';
        btnNo.addEventListener('click', async () => {
          await apiCall(`/ai-base/hitl/${encodeURIComponent(p.id)}/decide`, {
            method: 'POST',
            body: { approved: false, note: '浏览器侧边栏人工驳回' },
          });
          await refreshHitl();
        });

        row.appendChild(btnOk);
        row.appendChild(btnNo);
        box.appendChild(row);
        hitlListEl.appendChild(box);
      }
    } catch (err) {
      hitlListEl.textContent = `刷新失败：${err.message}`;
    }
  }

  document.getElementById('btnRefreshHitl').addEventListener('click', () => { void refreshHitl(); });
  void loadConfig();
})();
