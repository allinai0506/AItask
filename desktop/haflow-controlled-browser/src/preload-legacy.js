/**
 * HAFlow Controlled Desktop Browser — Legacy View Preload (Sandboxed)
 * Exposes zero Node.js APIs to legacy ERP/OA web pages.
 * Only provides a passive W3C WebMCP probe helper on a frozen namespace.
 */
'use strict';

const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('__haflowControlledShellMeta', Object.freeze({
  shellChannel: 'controlled_browser',
  passwordMaskingEnforced: true,
  hitlWriteGuardEnforced: true,
}));
