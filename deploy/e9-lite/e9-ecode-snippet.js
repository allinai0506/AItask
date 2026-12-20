/**
 * HAFlow × 泛微 OA E9 原位审批副驾挂载脚本（Ecode / 流程自定义代码块模板）
 *
 * v2 升级要点：
 *   1. 优先接入泛微官方 window.WfForm API（getBaseInfo / getFieldValue / getDetailAllRowIndexStr / changeFieldValue），
 *      DOM 选择器仅作为无 WfForm 时的只读兜底，并显式上报 contextSource，绝不伪造可信 workflowId/requestId。
 *   2. 支持 E9 React SPA 无刷新切换单据（hashchange / popstate / pushState / replaceState / URL 轮询守卫）。
 *   3. 支持显式 FIELD_MAP（真实 fieldXXXX -> 业务语义字段）与明细表（detail_1/detail_2）采集、附件元数据透传。
 *   4. 意见回填支持 WfForm.changeFieldValue -> 原生 textarea -> 富文本 contenteditable -> 剪贴板兜底。
 *   5. 仅做只读预审辅助与意见草稿回填，严禁自动触发提交/同意/退回/付款等写操作。
 */
(function () {
  'use strict';

  var CONFIG = {
    // 10 秒应急回滚开关：改成 false 并保存即可全站隐藏，不留残余 DOM
    ENABLED: true,
    HAFLOW_BASE_URL: 'https://haflow.corp.internal',
    DRAWER_WIDTH: '440px',
    DEFAULT_TAB: 'approval', // 'approval' | 'docstudio'
    AUTO_OPEN: false,
    // 移动端（EM7 / 窄屏 <= 640px）自动切换为底部抽屉
    MOBILE_ADAPTIVE: true,
    // 灰度发布白名单：留空代表全量放开；填写后仅匹配流程/人员可见
    GRAY_RELEASE: {
      workflowIds: [],
      userIds: [],
    },
    // 未显式标注“万/元”时的裸数值默认单位（泛微付款/报销表单默认均为元）
    AMOUNT_UNIT: 'yuan', // 'yuan' | 'wan'
    // 可选：由企业门户/E9 后端提供的异步票据函数，入参为 purpose（'embed_approval_card' | 'embed_docstudio'），返回一次性 ticket 字符串
    EMBED_TICKET_PROVIDER: null,
    // 可选：针对具体流程配置的真实泛微 E9 字段 ID 映射（可用 e9-field-probe.js 导出）
    FIELD_MAP: {
      // title: 'field10001',
      // applicant: 'field10002',
      // department: 'field10003',
      // amount: 'field10004',
      // paymentType: 'field10005',
      // hasContract: 'field10006',
      // contractAmountYuan: 'field10007',
      // paymentRatio: 'field10008',
      // content: 'field10009',
      // oaStatus: 'field10010',
      // ownerName: 'field10011',
      // remarkFieldId: 'remark',
      // attachmentFieldIds: ['field10020', 'field10021'],
      // detailTables: { expenseLines: 'detail_1', invoiceLines: 'detail_2' },
    },
    SELECTORS: {
      requestIdInput: 'input[name="requestid"], #requestid',
      workflowIdInput: 'input[name="workflowid"], #workflowid',
      nodeIdInput: 'input[name="nodeid"], #nodeid',
      title: '#requestname, input[name="requestname"], .wea-req-workflow-title',
      processName: '.wea-req-workflow-name, .workflow-name, #workflowname',
      applicant: '[data-field="applicant"], .req-creator, #creatername',
      department: '[data-field="department"], .req-dept, #departmentname',
      amount: '[data-field="amount"], input[name*="amount"], input[name*="je"], input[data-role="amount"]',
      content: '[data-field="content"], .req-form-body, #maindata, .wea-req-form-content',
      remarkTextarea: 'textarea[name="remark"], #remark, textarea.wea-req-remark-textarea',
      remarkRichText: '.wea-req-remark [contenteditable="true"], .edui-body-container[contenteditable="true"], .cke_editable[contenteditable="true"]',
    },
  };

  if (!CONFIG.ENABLED) return;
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
  var lastObservedHref = window.location.href;
  var lastContextSignature = '';
  var routeDebounceTimer = null;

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

  function readQueryParam(name) {
    try {
      var searchVal = new URLSearchParams(window.location.search).get(name);
      if (searchVal) return searchVal;
      var hash = window.location.hash || '';
      var qIdx = hash.indexOf('?');
      if (qIdx >= 0) {
        return new URLSearchParams(hash.slice(qIdx + 1)).get(name) || '';
      }
      return '';
    } catch (_err) {
      return '';
    }
  }

  function getWfForm() {
    return window.WfForm && typeof window.WfForm === 'object' ? window.WfForm : null;
  }

  function safeWfBaseInfo() {
    var wf = getWfForm();
    if (!wf || typeof wf.getBaseInfo !== 'function') return null;
    try {
      var info = wf.getBaseInfo();
      return info && typeof info === 'object' ? info : null;
    } catch (_err) {
      return null;
    }
  }

  function safeWfFieldValue(fieldId) {
    var wf = getWfForm();
    if (!wf || !fieldId || typeof wf.getFieldValue !== 'function') return '';
    try {
      var val = wf.getFieldValue(String(fieldId));
      return val === null || val === undefined ? '' : String(val).trim();
    } catch (_err) {
      return '';
    }
  }

  function safeWfFieldShowValue(fieldId) {
    var wf = getWfForm();
    if (!wf || !fieldId) return '';
    var key = String(fieldId);
    if (typeof wf.getSelectShowName === 'function') {
      try {
        var optText = wf.getSelectShowName(key);
        if (optText !== null && optText !== undefined && String(optText).trim() !== '') {
          return String(optText).trim();
        }
      } catch (_err) {
        // fallback below
      }
    }
    if (typeof wf.getBrowserShowName === 'function') {
      try {
        var shown = wf.getBrowserShowName(key);
        if (shown !== null && shown !== undefined && String(shown).trim() !== '') {
          return String(shown).trim();
        }
      } catch (_err) {
        // fallback to raw field value
      }
    }
    return safeWfFieldValue(key);
  }

  function isGrayAllowed() {
    var g = CONFIG.GRAY_RELEASE || {};
    var wfList = Array.isArray(g.workflowIds) ? g.workflowIds : [];
    var uList = Array.isArray(g.userIds) ? g.userIds : [];
    var baseInfo = safeWfBaseInfo();
    var wfId = (baseInfo && baseInfo.workflowid !== undefined ? String(baseInfo.workflowid).trim() : '') || readQueryParam('workflowid');
    var uId = String(
      (baseInfo && (baseInfo.currentuserid || baseInfo.userid)) ||
      window._weaver_curuserid ||
      readQueryParam('f_weaver_belongto_userid') ||
      ''
    ).trim();
    if (wfList.length > 0 && (!wfId || wfList.indexOf(wfId) === -1)) return false;
    if (uList.length > 0 && (!uId || uList.indexOf(uId) === -1)) return false;
    return true;
  }

  function extractDetailTableRows(tableMark, maxRows) {
    var wf = getWfForm();
    if (!wf || !tableMark || typeof wf.getDetailAllRowIndexStr !== 'function') return [];
    var limit = Math.max(1, Math.min(50, maxRows || 30));
    try {
      var idxStr = String(wf.getDetailAllRowIndexStr(tableMark) || '').trim();
      if (!idxStr) return [];
      var rowIndices = idxStr.split(',').filter(Boolean).slice(0, limit);
      var rows = [];
      var allFieldIds = [];
      if (typeof wf.getDetailAllRowFieldIds === 'function') {
        try {
          allFieldIds = wf.getDetailAllRowFieldIds(tableMark) || [];
        } catch (_e1) {
          allFieldIds = [];
        }
      }
      for (var i = 0; i < rowIndices.length; i += 1) {
        var rIdx = rowIndices[i];
        var rowData = { rowIndex: rIdx };
        for (var j = 0; j < allFieldIds.length; j += 1) {
          var fid = String(allFieldIds[j]);
          var key = fid + '_' + rIdx;
          var val = safeWfFieldShowValue(key);
          if (val !== '') rowData[fid] = val;
        }
        rows.push(rowData);
      }
      return rows;
    } catch (_err) {
      return [];
    }
  }

  function extractAttachmentRefsFromFieldIds(fieldIds) {
    if (!Array.isArray(fieldIds) || fieldIds.length === 0) return [];
    var refs = [];
    for (var i = 0; i < fieldIds.length; i += 1) {
      var fid = String(fieldIds[i] || '').trim();
      if (!fid) continue;
      var raw = safeWfFieldValue(fid);
      if (!raw) continue;
      // 泛微 E9 附件字段常见格式为逗号分隔的 docid / imagefileid 数字 ID
      var ids = raw.split(/[\s,;]+/).filter(function (part) {
        return /^[A-Za-z0-9_-]{1,64}$/.test(part);
      });
      for (var k = 0; k < ids.length; k += 1) {
        refs.push({
          fieldId: fid,
          fileId: ids[k],
          source: 'wfform_field',
        });
      }
    }
    return refs;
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

  function extractMappedField(mapKey, selectorKey) {
    var fieldId = CONFIG.FIELD_MAP && CONFIG.FIELD_MAP[mapKey];
    if (fieldId) {
      var wfVal = safeWfFieldShowValue(fieldId);
      if (wfVal !== '') return wfVal;
    }
    if (selectorKey && CONFIG.SELECTORS[selectorKey]) {
      return readElementText(queryFirst(CONFIG.SELECTORS[selectorKey]));
    }
    return '';
  }

  function extractApprovalContext() {
    var baseInfo = safeWfBaseInfo();
    var contextSource = baseInfo ? 'wfform' : 'dom_fallback';

    var requestId =
      (baseInfo && baseInfo.requestid !== undefined ? String(baseInfo.requestid).trim() : '') ||
      readQueryParam('requestid') ||
      readElementText(queryFirst(CONFIG.SELECTORS.requestIdInput));

    var processId =
      (baseInfo && baseInfo.workflowid !== undefined ? String(baseInfo.workflowid).trim() : '') ||
      readQueryParam('workflowid') ||
      readElementText(queryFirst(CONFIG.SELECTORS.workflowIdInput));

    var nodeId =
      (baseInfo && baseInfo.nodeid !== undefined ? String(baseInfo.nodeid).trim() : '') ||
      readQueryParam('nodeid') ||
      readElementText(queryFirst(CONFIG.SELECTORS.nodeIdInput));

    var title = extractMappedField('title', 'title') || document.title || '泛微 E9 审批单';
    var processName = extractMappedField('processName', 'processName') || '';
    var applicant = extractMappedField('applicant', 'applicant');
    var department = extractMappedField('department', 'department');
    var parsedAmount = parseAmount(extractMappedField('amount', 'amount'));
    var rawContent = extractMappedField('content', 'content');
    var content = rawContent.length > 6000 ? rawContent.slice(0, 6000) : rawContent;

    var oaStatus = extractMappedField('oaStatus');
    var ownerName = extractMappedField('ownerName');
    var paymentType = extractMappedField('paymentType');
    var hasContractRaw = extractMappedField('hasContract');
    var contractAmountRaw = extractMappedField('contractAmountYuan');
    var paymentRatioRaw = extractMappedField('paymentRatio');

    var attachmentRefs = extractAttachmentRefsFromFieldIds(CONFIG.FIELD_MAP.attachmentFieldIds);
    var detailTables = {};
    if (CONFIG.FIELD_MAP && CONFIG.FIELD_MAP.detailTables && typeof CONFIG.FIELD_MAP.detailTables === 'object') {
      Object.keys(CONFIG.FIELD_MAP.detailTables).forEach(function (alias) {
        var tableMark = CONFIG.FIELD_MAP.detailTables[alias];
        var rows = extractDetailTableRows(tableMark, 30);
        if (rows.length > 0) detailTables[alias] = rows;
      });
    }

    var payload = {
      sourceSystem: 'weaver_oa_e9',
      contextSource: contextSource,
      externalId: requestId || '',
      title: title,
      processName: processName || '未识别流程名称',
      content: content,
      returnUrl: window.location.href,
    };
    if (!requestId) payload.unverifiedReason = '未读取到可信 requestid，请核对 WfForm.getBaseInfo() 或 URL 参数';
    if (processId) payload.processId = processId;
    if (nodeId) payload.nodeId = nodeId;
    if (baseInfo && baseInfo.isbill !== undefined) payload.isBill = String(baseInfo.isbill);
    if (baseInfo && baseInfo.formid !== undefined) payload.formId = String(baseInfo.formid);
    if (applicant) payload.applicant = applicant;
    if (department) payload.department = department;
    if (oaStatus) payload.oaStatus = oaStatus;
    if (ownerName) payload.ownerName = ownerName;
    if (paymentType) payload.paymentType = paymentType;
    if (hasContractRaw) payload.hasContract = /^(1|true|是|yes|有)$/i.test(hasContractRaw);
    if (contractAmountRaw) {
      var contractParsed = parseAmount(contractAmountRaw);
      if (typeof contractParsed.amountYuan === 'number') payload.contractAmountYuan = contractParsed.amountYuan;
    }
    if (paymentRatioRaw) {
      var ratioNum = Number(String(paymentRatioRaw).replace(/%/g, '').trim());
      if (Number.isFinite(ratioNum)) payload.paymentRatio = ratioNum;
    }
    if (typeof parsedAmount.amountYuan === 'number' && Number.isFinite(parsedAmount.amountYuan)) {
      payload.amountYuan = parsedAmount.amountYuan;
    }
    if (typeof parsedAmount.amountWan === 'number' && Number.isFinite(parsedAmount.amountWan)) {
      payload.amountWan = parsedAmount.amountWan;
    }
    if (attachmentRefs.length > 0) {
      payload.attachmentRefs = attachmentRefs;
    }
    if (Object.keys(detailTables).length > 0) {
      payload.detailTables = detailTables;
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

  function fillOpinionIntoHost(opinion) {
    // 1. 优先尝试泛微官方 WfForm.changeFieldValue（需配置 FIELD_MAP.remarkFieldId）
    var wf = getWfForm();
    var remarkFieldId = CONFIG.FIELD_MAP && CONFIG.FIELD_MAP.remarkFieldId;
    if (wf && remarkFieldId && typeof wf.changeFieldValue === 'function') {
      try {
        wf.changeFieldValue(String(remarkFieldId), { value: opinion });
        return { ok: true, method: 'wfform' };
      } catch (_err) {
        // fallback below
      }
    }
    // 2. 原生 textarea
    var textarea = queryFirst(CONFIG.SELECTORS.remarkTextarea);
    if (textarea && textarea.tagName && textarea.tagName.toLowerCase() === 'textarea') {
      setNativeTextareaValue(textarea, opinion);
      textarea.focus();
      return { ok: true, method: 'textarea' };
    }
    // 3. 富文本编辑器（使用 textContent 安全写入，零 innerHTML）
    var richEditor = queryFirst(CONFIG.SELECTORS.remarkRichText);
    if (richEditor) {
      richEditor.focus();
      try {
        richEditor.textContent = opinion;
        richEditor.dispatchEvent(new Event('input', { bubbles: true }));
        richEditor.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true, method: 'richtext' };
      } catch (_err) {
        // fallback to clipboard
      }
    }
    return { ok: false, method: 'none' };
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

  function pushContext(force) {
    if (!iframe.contentWindow) return;
    var payload = activeTab === 'docstudio' ? extractDocContext() : extractApprovalContext();
    var signature = JSON.stringify(payload);
    if (!force && signature === lastContextSignature) return;
    lastContextSignature = signature;
    iframe.contentWindow.postMessage(
      {
        type: activeTab === 'docstudio' ? 'haflow:doc-context' : 'haflow:approval-context',
        payload: payload,
      },
      haflowOrigin
    );
  }

  function scheduleRouteRefresh() {
    if (routeDebounceTimer) window.clearTimeout(routeDebounceTimer);
    routeDebounceTimer = window.setTimeout(function () {
      if (frameReady) {
        pushContext(false);
      }
    }, 350);
  }

  function onLocationMaybeChanged() {
    if (window.location.href === lastObservedHref) return;
    lastObservedHref = window.location.href;
    lastContextSignature = '';
    refreshGrayVisibility();
    scheduleRouteRefresh();
  }

  function installSpaRouteWatchers() {
    window.addEventListener('hashchange', onLocationMaybeChanged);
    window.addEventListener('popstate', onLocationMaybeChanged);
    ['pushState', 'replaceState'].forEach(function (methodName) {
      var orig = window.history && window.history[methodName];
      if (typeof orig !== 'function') return;
      window.history[methodName] = function () {
        var ret = orig.apply(this, arguments);
        onLocationMaybeChanged();
        return ret;
      };
    });
    window.setInterval(onLocationMaybeChanged, 1200);
  }

  function switchTab(nextTab) {
    var normalized = nextTab === 'docstudio' ? 'docstudio' : 'approval';
    if (normalized === activeTab) return;
    activeTab = normalized;
    frameReady = false;
    lastContextSignature = '';
    paintTabs();
    iframe.src = buildEmbedUrl(activeTab);
  }

  function applyResponsiveLayout() {
    var isMobile = Boolean(CONFIG.MOBILE_ADAPTIVE) && window.innerWidth <= 640;
    if (isMobile) {
      drawer.style.top = 'auto';
      drawer.style.bottom = '0';
      drawer.style.left = '0';
      drawer.style.right = '0';
      drawer.style.width = '100vw';
      drawer.style.height = '78vh';
      drawer.style.borderLeft = '0';
      drawer.style.borderTop = '1px solid #cbd5e1';
      drawer.style.borderRadius = '14px 14px 0 0';
      drawer.style.transform = isOpen ? 'translateY(0)' : 'translateY(105%)';
    } else {
      drawer.style.top = '0';
      drawer.style.bottom = 'auto';
      drawer.style.left = 'auto';
      drawer.style.right = '0';
      drawer.style.width = CONFIG.DRAWER_WIDTH;
      drawer.style.height = '100vh';
      drawer.style.borderTop = '0';
      drawer.style.borderLeft = '1px solid #cbd5e1';
      drawer.style.borderRadius = '0';
      drawer.style.transform = isOpen ? 'translateX(0)' : 'translateX(100%)';
    }
  }

  function refreshGrayVisibility() {
    var allowed = isGrayAllowed();
    toggleBtn.style.display = allowed ? 'inline-flex' : 'none';
    if (!allowed) isOpen = false;
    drawer.style.display = allowed ? 'flex' : 'none';
    applyResponsiveLayout();
  }

  function setDrawerOpen(nextOpen, targetTab) {
    if (targetTab === 'approval' || targetTab === 'docstudio') {
      switchTab(targetTab);
    }
    isOpen = Boolean(nextOpen);
    applyResponsiveLayout();
    if (isOpen && frameReady) {
      pushContext(true);
    }
  }

  window.addEventListener('resize', applyResponsiveLayout);

  toggleBtn.addEventListener('click', function () {
    setDrawerOpen(!isOpen);
  });
  closeBtn.addEventListener('click', function () {
    setDrawerOpen(false);
  });
  syncBtn.addEventListener('click', function () {
    pushContext(true);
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
          .finally(function () { pushContext(true); });
        return;
      }
      pushContext(true);
      return;
    }

    if (data.type === 'haflow:request-refresh') {
      pushContext(true);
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
      var result = fillOpinionIntoHost(opinion);
      if (result.ok) {
        showToast(
          (data.type === 'haflow:fill-review-opinion'
            ? '已将合规审查意见回填到泛微签批栏（'
            : '已将建议意见回填到泛微签批栏（') + result.method + '），请核对后提交',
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
    refreshGrayVisibility();
    installSpaRouteWatchers();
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
    pushContext: function () { pushContext(true); },
    extractContext: extractApprovalContext,
    updateFieldMap: function (nextMap) {
      if (nextMap && typeof nextMap === 'object') {
        CONFIG.FIELD_MAP = Object.assign({}, CONFIG.FIELD_MAP, nextMap);
        lastContextSignature = '';
        if (frameReady) pushContext(true);
      }
    },
  };
})();
