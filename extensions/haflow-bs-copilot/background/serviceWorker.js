/* global chrome */
/**
 * HAFlow B/S Copilot MV3 Service Worker (M4 Multi-iframe Aggregator)
 * Opens side panel on toolbar click and aggregates dehydrated snapshots across all frames
 * in the active legacy ERP/OA tab via `chrome.webNavigation.getAllFrames`.
 */
chrome.action.onClicked.addListener((tab) => {
  if (tab && tab.windowId && chrome.sidePanel) {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  }
});

async function sendMessageToFrame(tabId, frameId, payload) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, payload, { frameId }, (resp) => {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(resp || null);
      });
    } catch {
      resolve(null);
    }
  });
}

async function aggregateAllFrames(tabId) {
  let frames = [{ frameId: 0 }];
  if (chrome.webNavigation && typeof chrome.webNavigation.getAllFrames === 'function') {
    try {
      const detected = await chrome.webNavigation.getAllFrames({ tabId });
      if (Array.isArray(detected) && detected.length > 0) {
        frames = detected.filter((f) => !f.errorOccurred && /^https?:\/\//i.test(String(f.url || '')));
      }
    } catch {
      frames = [{ frameId: 0 }];
    }
  }

  const results = [];
  for (const f of frames.slice(0, 16)) {
    const resp = await sendMessageToFrame(tabId, f.frameId, { type: 'HAFLOW_DEHYDRATE_DOM' });
    if (resp && resp.ok && resp.snapshot) {
      results.push({
        frameId: f.frameId,
        ...resp.snapshot,
        webmcp: resp.webmcp,
      });
    }
  }

  const primary = results.find((r) => r.isTopFrame) || results[0] || null;
  const vendorHint =
    results.find((r) => r.vendorHint && r.vendorHint.vendorCode !== 'generic_page_agent')?.vendorHint ||
    primary?.vendorHint ||
    { vendorCode: 'generic_page_agent', vendorName: '通用 B/S 系统' };

  return {
    ok: true,
    tabId,
    frameCount: results.length,
    vendorHint,
    pageTitle: primary?.pageTitle || '',
    pageUrl: primary?.pageUrl || '',
    frames: results,
  };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  if (msg.type === 'HAFLOW_AGGREGATE_TAB_FRAMES') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const activeTab = tabs && tabs[0];
      if (!activeTab || typeof activeTab.id !== 'number') {
        sendResponse({ ok: false, error: '未找到当前活动标签页' });
        return;
      }
      aggregateAllFrames(activeTab.id)
        .then((data) => sendResponse(data))
        .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : '跨帧聚合失败' }));
    });
    return true;
  }

  if (msg.type === 'HAFLOW_DISPATCH_FRAME_DRAFT') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const activeTab = tabs && tabs[0];
      if (!activeTab || typeof activeTab.id !== 'number') {
        sendResponse({ ok: false, error: '未找到当前活动标签页' });
        return;
      }
      const frameId = typeof msg.frameId === 'number' ? msg.frameId : 0;
      sendMessageToFrame(activeTab.id, frameId, {
        type: 'HAFLOW_APPLY_APPROVED_DRAFT',
        selector: msg.selector,
        value: msg.value,
        targetFramePath: msg.targetFramePath,
      }).then((resp) => sendResponse(resp || { ok: false, error: '目标 iframe 未响应' }));
    });
    return true;
  }

  return false;
});
