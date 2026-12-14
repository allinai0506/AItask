/**
 * HAFlow Controlled Desktop Browser — Sidecar Preload (Sandboxed)
 * Exposes only strictly allowlisted IPC channels via contextBridge.
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('haflowShell', Object.freeze({
  getPolicy: () => ipcRenderer.invoke('haflow:get-policy'),
  navigateLegacy: (url) => ipcRenderer.invoke('haflow:navigate-legacy', String(url || '')),
  dehydrateAllFrames: () => ipcRenderer.invoke('haflow:dehydrate-all-frames'),
  applyApprovedDraft: (payload) =>
    ipcRenderer.invoke('haflow:apply-approved-draft', {
      framePath: String(payload?.framePath || 'top'),
      selector: String(payload?.selector || ''),
      value: payload?.value,
    }),
  onNavigationChanged: (cb) => {
    const handler = (_event, info) => cb(info);
    ipcRenderer.on('haflow:navigation-changed', handler);
    return () => ipcRenderer.removeListener('haflow:navigation-changed', handler);
  },
  onNavigationBlocked: (cb) => {
    const handler = (_event, info) => cb(info);
    ipcRenderer.on('haflow:navigation-blocked', handler);
    return () => ipcRenderer.removeListener('haflow:navigation-blocked', handler);
  },
}));
