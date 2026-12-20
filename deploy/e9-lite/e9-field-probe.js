/**
 * HAFlow × 泛微 OA E9 表单字段只读排查脚本（DevTools Console）
 *
 * 使用方式：
 *   1. 在 Chrome / Edge 中打开任意一张泛微 E9 流程审批单页面。
 *   2. 按 F12 打开开发者工具 → 切换到「Console（控制台）」面板。
 *   3. 粘贴本脚本全部内容并回车。
 *   4. 将控制台输出的 SELECTORS JSON 块复制到 deploy/e9-lite/e9-ecode-snippet.js 顶部 CONFIG.SELECTORS 中。
 *
 * 安全说明：
 *   - 100% 只读诊断：不修改任何表单值、不发起任何网络请求、不监听键盘或提交事件。
 *   - 严格跳过并屏蔽所有 password / secret / pin / cvv / ukey / token / 密码 / 口令 字段值。
 */
(function () {
  'use strict';

  var PASSWORD_RE = /(?:password|passwd|pwd|passcode|secret|pin|cvv|ukey|usbkey|ca_pin|token|密码|口令|密钥|证书口令)/i;

  function isSensitive(el) {
    if (!el || !el.tagName) return false;
    var tag = el.tagName.toLowerCase();
    var type = (el.getAttribute('type') || '').toLowerCase();
    if (type === 'password') return true;
    if (tag !== 'input' && tag !== 'textarea') return false;
    var ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (ac.indexOf('password') >= 0 || ac.indexOf('cc-csc') >= 0) return true;
    var meta = [
      el.name || '',
      el.id || '',
      el.getAttribute('placeholder') || '',
      el.getAttribute('aria-label') || '',
      el.getAttribute('data-fieldid') || '',
    ].join(' ');
    return PASSWORD_RE.test(meta);
  }

  function safePreview(el) {
    if (isSensitive(el)) return '[MASKED_SENSITIVE]';
    var raw = '';
    if (typeof el.value === 'string' && el.value.trim()) {
      raw = el.value.trim();
    } else {
      raw = (el.textContent || '').replace(/\s+/g, ' ').trim();
    }
    return raw.length > 48 ? raw.slice(0, 48) + '…' : raw;
  }

  function bestSelector(el) {
    if (!el) return null;
    var tag = el.tagName.toLowerCase();
    if (el.id) return '#' + el.id;
    var fieldId = el.getAttribute('data-fieldid');
    if (fieldId) return tag + '[data-fieldid="' + fieldId + '"]';
    if (el.getAttribute('name')) return tag + '[name="' + el.getAttribute('name') + '"]';
    if (el.classList && el.classList.length > 0) {
      var cls = Array.prototype.slice.call(el.classList, 0, 2).join('.');
      return tag + '.' + cls;
    }
    return tag;
  }

  function collectDocs() {
    var docs = [{ label: 'top', doc: document }];
    var frames = document.querySelectorAll('iframe, frame');
    for (var i = 0; i < frames.length; i += 1) {
      try {
        var f = frames[i];
        if (f.contentDocument && f.contentDocument.body) {
          docs.push({
            label: 'iframe#' + (f.id || f.name || i),
            doc: f.contentDocument,
          });
        }
      } catch (_err) {
        docs.push({
          label: 'cross-origin-iframe[' + i + '] (无法同源读取)',
          doc: null,
        });
      }
    }
    return docs;
  }

  var MATCHERS = {
    requestIdInput: ['input[name="requestid"]', '#requestid', 'input[id*="requestid"]'],
    title: ['#requestname', 'input[name="requestname"]', '.wea-req-workflow-title', '.wea-new-top-req-title'],
    processName: ['.wea-req-workflow-name', '.workflow-name', '#workflowname', '[class*="workflow-name"]'],
    applicant: ['[data-field="applicant"]', '.req-creator', '#creatername', '[data-fieldid*="creater"]'],
    department: ['[data-field="department"]', '.req-dept', '#departmentname'],
    amount: ['[data-field="amount"]', 'input[name*="amount"]', 'input[name*="je"]', 'input[data-role="amount"]', '[data-fieldid*="je"]'],
    content: ['[data-field="content"]', '.req-form-body', '#maindata', '.wea-req-form-content', '#bodyiframe'],
    remarkTextarea: ['textarea[name="remark"]', '#remark', 'textarea.wea-req-remark-textarea', 'textarea[placeholder*="意见"]'],
  };

  var docs = collectDocs();
  var detectedSelectors = {};
  var summaryRows = [];
  var customFieldRows = [];

  Object.keys(MATCHERS).forEach(function (key) {
    var candidates = MATCHERS[key];
    var found = null;
    for (var d = 0; d < docs.length && !found; d += 1) {
      var entry = docs[d];
      if (!entry.doc) continue;
      for (var c = 0; c < candidates.length; c += 1) {
        var el = null;
        try {
          el = entry.doc.querySelector(candidates[c]);
        } catch (_err) {
          el = null;
        }
        if (el && !isSensitive(el)) {
          found = {
            selector: bestSelector(el),
            frame: entry.label,
            preview: safePreview(el),
          };
          break;
        }
      }
    }
    detectedSelectors[key] = found ? found.selector : candidates.join(', ');
    summaryRows.push({
      配置项: key,
      是否命中: found ? '✓ 已命中' : '✗ 未命中(请手工核对)',
      所在帧: found ? found.frame : '-',
      推荐选择器: found ? found.selector : candidates[0],
      脱敏预览: found ? found.preview : '',
    });
  });

  // 额外扫描泛微 E9 常见的自定义 fieldXXXX 表单字段，方便人工识别金额/标题/正文控件
  for (var di = 0; di < docs.length; di += 1) {
    var docEntry = docs[di];
    if (!docEntry.doc) continue;
    var els = docEntry.doc.querySelectorAll('input[id^="field"], textarea[id^="field"], [data-fieldid]');
    for (var j = 0; j < els.length && customFieldRows.length < 25; j += 1) {
      var node = els[j];
      var type = (node.getAttribute('type') || '').toLowerCase();
      if (type === 'hidden') continue;
      if (isSensitive(node)) continue;
      customFieldRows.push({
        所在帧: docEntry.label,
        标签: node.tagName.toLowerCase(),
        选择器: bestSelector(node),
        fieldid: node.getAttribute('data-fieldid') || node.id || node.name || '-',
        脱敏预览: safePreview(node),
      });
    }
  }

  var wfBase = null;
  var wfDetailSummary = [];
  if (window.WfForm && typeof window.WfForm === 'object') {
    try {
      wfBase = typeof window.WfForm.getBaseInfo === 'function' ? window.WfForm.getBaseInfo() : null;
    } catch (_err) {
      wfBase = null;
    }
    if (typeof window.WfForm.getDetailAllRowIndexStr === 'function') {
      ['detail_1', 'detail_2', 'detail_3', 'detail_4'].forEach(function (mark) {
        try {
          var rowStr = String(window.WfForm.getDetailAllRowIndexStr(mark) || '').trim();
          if (rowStr) {
            wfDetailSummary.push({ 明细表: mark, 行索引: rowStr });
          }
        } catch (_err) {
          // ignore unavailable detail table marks
        }
      });
    }
  }

  console.group('[HAFlow] 泛微 OA E9 表单字段只读诊断报告');
  console.log('检测到 window.WfForm：', Boolean(window.WfForm), wfBase || '未返回 baseInfo');
  if (wfDetailSummary.length > 0) {
    console.log('检测到明细表行索引：');
    console.table(wfDetailSummary);
  }
  console.log('检测到帧数量：', docs.length, docs.map(function (x) { return x.label; }));
  console.table(summaryRows);
  if (customFieldRows.length > 0) {
    console.log('发现以下泛微 E9 自定义表单字段（最多展示 25 个）：');
    console.table(customFieldRows);
  }
  console.log('可直接粘贴至 deploy/e9-lite/e9-ecode-snippet.js -> CONFIG.SELECTORS：');
  console.log(JSON.stringify(detectedSelectors, null, 2));
  console.groupEnd();
})();
