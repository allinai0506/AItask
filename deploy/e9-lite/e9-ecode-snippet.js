/**
 * HAFlow × 泛微 OA E9 原位审批副驾挂载脚本（Ecode / 流程自定义代码块模板）
 *
 * 使用方式：
 *   1. 将下方 HAFLOW_BASE_URL 改为您的 HAFlow 服务地址（例如 https://haflow.corp.internal）。
 *   2. 在 HAFlow 服务端配置环境变量：HAFLOW_EMBED_ALLOWED_ORIGINS=https://oa.corp.internal
 *   3. 将本脚本粘贴至泛微 E9「Ecode 开发平台」或指定流程表单的自定义代码块中保存生效。
 *   4. 按实际表单字段 DOM 选择器微调 SELECTORS（默认已兼容常见 E9 requestname / remark 字段）。
 *
 * 安全说明：
 *   - 零外部依赖、零 innerHTML 拼接、零硬编码密钥。
 *   - 仅与配置的 HAFlow 精确 origin 通信，严格校验 event.origin 与 event.source。
 *   - 回填意见仅写入泛微原生审批意见框并触发 input/change 事件，最终提交仍由审批人在泛微内点击。
 */
(function () {
  'use strict';

  var CONFIG = {
    HAFLOW_BASE_URL: 'https://haflow.corp.internal',
    DRAWER_WIDTH: '440px',
    DEFAULT_TAB: 'approval', // 'approval' | 'docstudio'
    AUTO_OPEN: false,
    // 未显式标注“万/元”时的裸数值默认单位（泛微付款/报销表单默认均为元）
    AMOUNT_UNIT: 'yuan', // 'yuan' | 'wan'
    // 可选：由企业门户/E9 后端提供的异步票据函数，入参为 purpose（'embed_approval_card' | 'embed_docstudio'），返回一次性 ticket 字符串
    EMBED_TICKET_PROVIDER: null,
    SELECTORS: {
      requestIdInput: 'input[name="requestid"], #requestid',
      title: '#requestname, input[name="requestname"], .wea-req-workflow-title',
      processName: '.wea-req-workflow-name, .workflow-name, #workflowname',
      applicant: '[data-field="applicant"], .req-creator, #creatername',
      department: '[data-field="department"], .req-dept, #departmentname',
      amount: '[data-field="amount"], input[name*="amount"], input[name*="je"], input[data-role="amount"]',
      content: '[data-field="content"], .req-form-body, #maindata, .wea-req-form-content',
      remarkTextarea: 'textarea[name="remark"], #remark, textarea.wea-req-remark-textarea',
    },
  };

  if (window.__HAFLOW_E9_COPILOT_MOUNTED__) return;

  var haflowOrigin;
  try {
    var parsedUrl = new URL(CONFIG.HAFLOW_BASE_URL);
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      throw new Error('仅支持 http/https 协议');
    }
    haflowOrigin = parsedUrl.origin;
  } catch (err) {
    console.warn('[HAFlow E9 Copilot] HAFLOW_BASE_URL 配置无效：', err);
    return;
  }

  window.__HAFLOW_E9_COPILOT_MOUNTED__ = true;

  var isOpen = Boolean(CONFIG.AUTO_OPEN);
  var activeTab = CONFIG.DEFAULT_TAB === 'docstudio' ? 'docstudio' : 'approval';
  var frameReady = false;

  function queryFirst(selectorList) {
    if (!selectorList) return null;
    try {
      return document.querySelector(selectorList);
    } catch (_err) {
      return null;
    }
  }

  function readElementText(el) {
    if (!el) return '';
    if (typeof el.value === 'string' && el.value.trim()) return el.value.trim();
    return (el.textContent || '').trim();
  }

  function parseAmount(rawText) {
    if (!rawText) return { amountYuan: undefined, amountWan: undefined };
    var cleaned = String(rawText).replace(/,/g, '').trim();
    var wanMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*万/);
    if (wanMatch) {
      var wanNum = Number(wanMatch[1]);
      if (!Number.isFinite(wanNum)) return { amountYuan: undefined, amountWan: undefined };
      return {
        amountYuan: Number((wanNum * 10000).toFixed(2)),
        amountWan: Number(wanNum.toFixed(4)),
      };
    }
    var numMatch = cleaned.match(/(\d+(?:\.\d+)?)/);
    if (!numMatch) return { amountYuan: undefined, amountWan: undefined };
    var rawNum = Number(numMatch[1]);
    if (!Number.isFinite(rawNum)) return { amountYuan: undefined, amountWan: undefined };
    var hasYuanMarker = /元|¥|￥|rmb|cny/i.test(cleaned);
    var unitIsYuan = hasYuanMarker || CONFIG.AMOUNT_UNIT !== 'wan';
    if (unitIsYuan) {
      return {
        amountYuan: Number(rawNum.toFixed(2)),
        amountWan: Number((rawNum / 10000).toFixed(4)),
      };
    }
    return {
      amountYuan: Number((rawNum * 10000).toFixed(2)),
      amountWan: Number(rawNum.toFixed(4)),
    };
  }

  function readQueryParam(name) {
    try {
      return new URLSearchParams(window.location.search).get(name) || '';
    } catch (_err) {
      return '';
    }
  }

  function extractApprovalContext() {
    var requestId =
      readQueryParam('requestid') ||
      readElementText(queryFirst(CONFIG.SELECTORS.requestIdInput)) ||
      'E9-' + Date.now();
    var title = readElementText(queryFirst(CONFIG.SELECTORS.title)) || document.title || '泛微 E9 审批单';
    var processName = readElementText(queryFirst(CONFIG.SELECTORS.processName)) || '泛微 E9 流程审批';
    var applicant = readElementText(queryFirst(CONFIG.SELECTORS.applicant));
    var department = readElementText(queryFirst(CONFIG.SELECTORS.department));
    var parsedAmount = parseAmount(readElementText(queryFirst(CONFIG.SELECTORS.amount)));
    var rawContent = readElementText(queryFirst(CONFIG.SELECTORS.content));
    var content = rawContent.length > 6000 ? rawContent.slice(0, 6000) : rawContent;

    var payload = {
      sourceSystem: 'weaver_oa_e9',
      externalId: requestId,
      title: title,
      processName: processName,
      content: content,
    };
    if (applicant) payload.applicant = applicant;
    if (department) payload.department = department;
    if (typeof parsedAmount.amountYuan === 'number' && Number.isFinite(parsedAmount.amountYuan)) {
      payload.amountYuan = parsedAmount.amountYuan;
    }
    if (typeof parsedAmount.amountWan === 'number' && Number.isFinite(parsedAmount.amountWan)) {
      payload.amountWan = parsedAmount.amountWan;
    }
    return payload;
  }

  function inferDocScenario(text) {
    var s = String(text || '');
    if (/招标/.test(s)) return '招标文件核查';
    if (/标书|投标/.test(s)) return '标书合规检查';
    if (/epc|施工|工程/i.test(s)) return 'EPC工程合同';
    if (/销售|客户/.test(s)) return '销售合同';
    if (/采购|合同|付款|供应商/.test(s)) return '采购合同';
    return '通用文书';
  }

  function extractDocContext() {
    var approval = extractApprovalContext();
    return {
      title: approval.title,
      scenario: inferDocScenario(approval.processName + ' ' + approval.title),
      sourceText: approval.content || approval.title,
    };
  }

  function buildEmbedUrl(tab) {
    var path = tab === 'docstudio' ? '/embed/docstudio' : '/embed/approval-card';
    return haflowOrigin + path + '?parentOrigin=' + encodeURIComponent(window.location.origin);
  }

  function setNativeTextareaValue(textarea, value) {
    var descriptor = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value');
    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(textarea, value);
    } else {
      textarea.value = value;
    }
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function showToast(message, isWarning) {
    var existing = document.getElementById('haflow-e9-copilot-toast');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    var toast = document.createElement('div');
    toast.id = 'haflow-e9-copilot-toast';
    toast.textContent = message;
    toast.style.position = 'fixed';
    toast.style.right = '24px';
    toast.style.bottom = '84px';
    toast.style.zIndex = '2147483002';
    toast.style.padding = '8px 14px';
    toast.style.borderRadius = '8px';
    toast.style.fontSize = '12px';
    toast.style.fontFamily = 'system-ui, -apple-system, sans-serif';
    toast.style.color = '#ffffff';
    toast.style.backgroundColor = isWarning ? '#b45309' : '#0f766e';
    toast.style.boxShadow = '0 8px 24px rgba(15, 23, 42, 0.2)';
    document.body.appendChild(toast);
    window.setTimeout(function () {
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 3200);
  }

  var toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.textContent = 'AI 审批预审';
  toggleBtn.setAttribute('aria-label', '打开 HAFlow 审批预审副驾');
  toggleBtn.style.position = 'fixed';
  toggleBtn.style.right = '20px';
  toggleBtn.style.bottom = '24px';
  toggleBtn.style.zIndex = '2147483000';
  toggleBtn.style.padding = '10px 16px';
  toggleBtn.style.border = '1px solid #334155';
  toggleBtn.style.borderRadius = '999px';
  toggleBtn.style.backgroundColor = '#0f172a';
  toggleBtn.style.color = '#f8fafc';
  toggleBtn.style.fontSize = '13px';
  toggleBtn.style.fontWeight = '600';
  toggleBtn.style.cursor = 'pointer';
  toggleBtn.style.boxShadow = '0 8px 24px rgba(15, 23, 42, 0.24)';

  var drawer = document.createElement('aside');
  drawer.setAttribute('aria-label', 'HAFlow 泛微 E9 智能审批副驾');
  drawer.style.position = 'fixed';
  drawer.style.top = '0';
  drawer.style.right = '0';
  drawer.style.height = '100vh';
  drawer.style.width = CONFIG.DRAWER_WIDTH;
  drawer.style.maxWidth = '100vw';
  drawer.style.zIndex = '2147483001';
  drawer.style.backgroundColor = '#f4f6f9';
  drawer.style.borderLeft = '1px solid #cbd5e1';
  drawer.style.boxShadow = '-12px 0 36px rgba(15, 23, 42, 0.16)';
  drawer.style.display = 'flex';
  drawer.style.flexDirection = 'column';
  drawer.style.transform = isOpen ? 'translateX(0)' : 'translateX(100%)';
  drawer.style.transition = 'transform 180ms ease';

  var header = document.createElement('div');
  header.style.display = 'flex';
  header.style.alignItems = 'center';
  header.style.justifyContent = 'space-between';
  header.style.padding = '8px 12px';
  header.style.backgroundColor = '#ffffff';
  header.style.borderBottom = '1px solid #e2e8f0';
  header.style.fontFamily = 'system-ui, -apple-system, sans-serif';

  var headerTitle = document.createElement('span');
  headerTitle.textContent = 'HAFlow · E9 原位审批副驾';
  headerTitle.style.fontSize = '12px';
  headerTitle.style.fontWeight = '600';
  headerTitle.style.color = '#0f172a';

  var headerActions = document.createElement('div');
  headerActions.style.display = 'flex';
  headerActions.style.alignItems = 'center';
  headerActions.style.gap = '6px';

  var syncBtn = document.createElement('button');
  syncBtn.type = 'button';
  syncBtn.textContent = '重读单据';
  syncBtn.style.fontSize = '11px';
  syncBtn.style.padding = '4px 8px';
  syncBtn.style.borderRadius = '6px';
  syncBtn.style.border = '1px solid #cbd5e1';
  syncBtn.style.backgroundColor = '#ffffff';
  syncBtn.style.color = '#334155';
  syncBtn.style.cursor = 'pointer';

  var closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.textContent = '收起';
  closeBtn.style.fontSize = '11px';
  closeBtn.style.padding = '4px 8px';
  closeBtn.style.borderRadius = '6px';
  closeBtn.style.border = '1px solid #cbd5e1';
  closeBtn.style.backgroundColor = '#f8fafc';
  closeBtn.style.color = '#334155';
  closeBtn.style.cursor = 'pointer';

  headerActions.appendChild(syncBtn);
  headerActions.appendChild(closeBtn);
  header.appendChild(headerTitle);
  header.appendChild(headerActions);

  var tabBar = document.createElement('div');
  tabBar.style.display = 'flex';
  tabBar.style.gap = '6px';
  tabBar.style.padding = '6px 12px';
  tabBar.style.backgroundColor = '#f8fafc';
  tabBar.style.borderBottom = '1px solid #e2e8f0';
  tabBar.style.fontFamily = 'system-ui, -apple-system, sans-serif';

  function makeTabBtn(label, tabKey) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    btn.style.flex = '1';
    btn.style.fontSize = '12px';
    btn.style.fontWeight = '600';
    btn.style.padding = '5px 8px';
    btn.style.borderRadius = '6px';
    btn.style.border = '1px solid #cbd5e1';
    btn.style.cursor = 'pointer';
    btn.addEventListener('click', function () {
      switchTab(tabKey);
    });
    return btn;
  }

  var tabApprovalBtn = makeTabBtn('审批预审', 'approval');
  var tabDocBtn = makeTabBtn('合规审查', 'docstudio');
  tabBar.appendChild(tabApprovalBtn);
  tabBar.appendChild(tabDocBtn);

  function paintTabs() {
    var isAp = activeTab === 'approval';
    tabApprovalBtn.style.backgroundColor = isAp ? '#0d306f' : '#ffffff';
    tabApprovalBtn.style.color = isAp ? '#ffffff' : '#334155';
    tabApprovalBtn.style.borderColor = isAp ? '#0d306f' : '#cbd5e1';
    tabDocBtn.style.backgroundColor = !isAp ? '#0d306f' : '#ffffff';
    tabDocBtn.style.color = !isAp ? '#ffffff' : '#334155';
    tabDocBtn.style.borderColor = !isAp ? '#0d306f' : '#cbd5e1';
    headerTitle.textContent = isAp ? 'HAFlow · E9 审批预审副驾' : 'HAFlow · E9 合规审查副驾';
  }
  paintTabs();

  var iframe = document.createElement('iframe');
  iframe.title = 'HAFlow 泛微 E9 智能副驾卡片';
  iframe.src = buildEmbedUrl(activeTab);
  iframe.style.flex = '1';
  iframe.style.width = '100%';
  iframe.style.border = '0';
  iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');

  drawer.appendChild(header);
  drawer.appendChild(tabBar);
  drawer.appendChild(iframe);

  function pushContext() {
    if (!iframe.contentWindow) return;
    if (activeTab === 'docstudio') {
      iframe.contentWindow.postMessage(
        { type: 'haflow:doc-context', payload: extractDocContext() },
        haflowOrigin
      );
      return;
    }
    iframe.contentWindow.postMessage(
      { type: 'haflow:approval-context', payload: extractApprovalContext() },
      haflowOrigin
    );
  }

  function switchTab(nextTab) {
    var normalized = nextTab === 'docstudio' ? 'docstudio' : 'approval';
    if (normalized === activeTab) return;
    activeTab = normalized;
    frameReady = false;
    paintTabs();
    iframe.src = buildEmbedUrl(activeTab);
  }

  function setDrawerOpen(nextOpen, targetTab) {
    if (targetTab === 'approval' || targetTab === 'docstudio') {
      switchTab(targetTab);
    }
    isOpen = Boolean(nextOpen);
    drawer.style.transform = isOpen ? 'translateX(0)' : 'translateX(100%)';
    if (isOpen && frameReady) {
      pushContext();
    }
  }

  toggleBtn.addEventListener('click', function () {
    setDrawerOpen(!isOpen);
  });
  closeBtn.addEventListener('click', function () {
    setDrawerOpen(false);
  });
  syncBtn.addEventListener('click', function () {
    pushContext();
    showToast('已重新同步当前单据到 HAFlow 副驾', false);
  });

  window.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && isOpen) {
      setDrawerOpen(false);
    }
  });

  window.addEventListener('message', function (event) {
    if (event.origin !== haflowOrigin) return;
    if (event.source !== iframe.contentWindow) return;
    var data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'haflow:embed-ready') {
      frameReady = true;
      if (typeof CONFIG.EMBED_TICKET_PROVIDER === 'function') {
        var ticketPurpose = activeTab === 'docstudio' ? 'embed_docstudio' : 'embed_approval_card';
        Promise.resolve()
          .then(function () { return CONFIG.EMBED_TICKET_PROVIDER(ticketPurpose); })
          .then(function (ticket) {
            if (ticket && typeof ticket === 'string' && iframe.contentWindow) {
              iframe.contentWindow.postMessage(
                { type: 'haflow:auth-ticket', payload: { ticket: ticket } },
                haflowOrigin
              );
            }
          })
          .catch(function (err) {
            console.warn('[HAFlow E9 Copilot] 获取免登票据失败：', err);
          })
          .finally(pushContext);
        return;
      }
      pushContext();
      return;
    }

    if (data.type === 'haflow:request-refresh') {
      pushContext();
      return;
    }

    if (data.type === 'haflow:embed-close') {
      setDrawerOpen(false);
      return;
    }

    if (data.type === 'haflow:fill-opinion' || data.type === 'haflow:fill-review-opinion') {
      var opinion = data.payload && typeof data.payload.opinion === 'string'
        ? data.payload.opinion.trim()
        : '';
      if (!opinion) {
        showToast('未收到可回填的意见文本', true);
        return;
      }
      var target = queryFirst(CONFIG.SELECTORS.remarkTextarea);
      if (target) {
        setNativeTextareaValue(target, opinion);
        target.focus();
        showToast(
          data.type === 'haflow:fill-review-opinion'
            ? '已将合规审查意见回填到泛微签批栏，请核对后提交'
            : '已将建议意见回填到泛微签批栏，请核对后提交',
          false
        );
      } else {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard.writeText(opinion).catch(function () {});
        }
        showToast('未找到泛微意见输入框，建议已尝试复制到剪贴板', true);
      }
    }
  });

  function mount() {
    if (!document.body) return;
    document.body.appendChild(toggleBtn);
    document.body.appendChild(drawer);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount);
  } else {
    mount();
  }

  window.HAFlowE9Copilot = {
    open: function (tab) { setDrawerOpen(true, tab); },
    close: function () { setDrawerOpen(false); },
    switchTab: switchTab,
    pushContext: pushContext,
  };
})();
