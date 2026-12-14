/* global chrome */
chrome.action.onClicked.addListener((tab) => {
  if (tab && tab.windowId && chrome.sidePanel) {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  }
});
