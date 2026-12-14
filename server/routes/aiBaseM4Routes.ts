import express, { Router } from 'express';
import { FrameSnapshotInput, VendorDomAdapterService } from '../aibase/vendorDomAdapterService';
import { SecurityService } from '../security/auditAndRbac';
import { handleRouteError } from './integrationAndAnalyticsRoutes';

function parseStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item || '').trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw
      .split(/[\n,，]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function normalizeFrameInputs(rawFrames: unknown): FrameSnapshotInput[] {
  if (!Array.isArray(rawFrames)) return [];
  return rawFrames.slice(0, 20).map((f) => {
    const obj = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
    return {
      framePath: String(obj.framePath || 'top'),
      frameUrl: typeof obj.frameUrl === 'string' ? obj.frameUrl : typeof obj.url === 'string' ? obj.url : undefined,
      pageTitle: typeof obj.pageTitle === 'string' ? obj.pageTitle : typeof obj.title === 'string' ? obj.title : undefined,
      rawHtml: typeof obj.rawHtml === 'string' ? obj.rawHtml : typeof obj.html === 'string' ? obj.html : undefined,
      nodes: Array.isArray(obj.nodes) ? (obj.nodes as FrameSnapshotInput['nodes']) : undefined,
    };
  });
}

export function createAiBaseM4Router(params: {
  security: SecurityService;
  vendorDomAdapters: VendorDomAdapterService;
}): Router {
  const { security, vendorDomAdapters } = params;
  const router = express.Router();
  const auth = security.requireAuth;

  router.get('/ai-base/m4/overview', auth, (_req, res) => {
    try {
      res.json(vendorDomAdapters.getOverview());
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/ai-base/m4/adapters', auth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const adapter = vendorDomAdapters.upsertAdapter(
        {
          vendorCode: String(req.body?.vendorCode || ''),
          vendorName: String(req.body?.vendorName || ''),
          productVersions: typeof req.body?.productVersions === 'string' ? req.body.productVersions : undefined,
          urlPatterns: parseStringArray(req.body?.urlPatterns),
          domFingerprints: parseStringArray(req.body?.domFingerprints),
          iframeSelectors: parseStringArray(req.body?.iframeSelectors),
          fieldAnchorAttrs: parseStringArray(req.body?.fieldAnchorAttrs),
          tableRowSelectors: parseStringArray(req.body?.tableRowSelectors),
          writeButtonKeywords: parseStringArray(req.body?.writeButtonKeywords),
          notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
          enabled: req.body?.enabled !== false,
        },
        { id: req.auth!.user.id, name: req.auth!.user.name }
      );
      res.status(201).json({ adapter });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.put('/ai-base/m4/browser-policy', auth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const policy = vendorDomAdapters.updateControlledBrowserPolicy(
        {
          hubOrigin: typeof req.body?.hubOrigin === 'string' ? req.body.hubOrigin : undefined,
          allowedLegacyHosts:
            req.body?.allowedLegacyHosts !== undefined ? parseStringArray(req.body.allowedLegacyHosts) : undefined,
          defaultStartUrl: typeof req.body?.defaultStartUrl === 'string' ? req.body.defaultStartUrl : undefined,
          sidecarWidthPx: req.body?.sidecarWidthPx !== undefined ? Number(req.body.sidecarWidthPx) : undefined,
          enableWebMcpProbe:
            req.body?.enableWebMcpProbe !== undefined ? Boolean(req.body.enableWebMcpProbe) : undefined,
          maxIframeDepth: req.body?.maxIframeDepth !== undefined ? Number(req.body.maxIframeDepth) : undefined,
        },
        { id: req.auth!.user.id, name: req.auth!.user.name }
      );
      res.json({ policy });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.get('/ai-base/m4/browser-policy/export', auth, (_req, res) => {
    try {
      const policy = vendorDomAdapters.getControlledBrowserPolicy();
      res.json({
        fileName: 'enterprise-policy.json',
        policyConfig: {
          policyName: 'HAFlow 企业受控桌面浏览器策略（由指挥中枢导出）',
          hubBaseUrl: policy.hubOrigin,
          defaultLegacyUrl: policy.defaultStartUrl || policy.hubOrigin,
          allowedHosts: policy.allowedLegacyHosts,
          sidecarWidthPx: policy.sidecarWidthPx,
          maxIframeDepth: policy.maxIframeDepth,
          enableWebMcpProbe: policy.enableWebMcpProbe,
          requireHitlForWrites: true,
          blockPasswordFields: true,
          disableDevTools: true,
          persistSessionPartition: 'persist:haflow-legacy-erp',
          exportedAt: policy.updatedAt,
        },
      });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/ai-base/m4/dehydrate-multiframe', auth, (req, res) => {
    try {
      const frames = normalizeFrameInputs(req.body?.frames);
      const forceVendorCode = typeof req.body?.forceVendorCode === 'string' ? req.body.forceVendorCode : undefined;
      const result = vendorDomAdapters.dehydrateMultiFrameSnapshot({
        frames,
        forceVendorCode,
      });
      res.json(result);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/ai-base/m4/simulate-preset', auth, (req, res) => {
    try {
      const presetId = String(req.body?.presetId || '').trim();
      if (!presetId) {
        res.status(400).json({ error: '请指定仿真演练样例 presetId' });
        return;
      }
      const triggerWriteHitl = Boolean(req.body?.triggerWriteHitl);
      const result = vendorDomAdapters.simulatePresetAndGuardWrite(
        { presetId, triggerWriteHitl },
        req.auth!
      );
      res.json(result);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  return router;
}
