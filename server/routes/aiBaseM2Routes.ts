import express, { Router } from 'express';
import { ConfidentialityLevel } from '../../src/types/domain';
import { AiGatewayRateLimitError, AiGatewayService } from '../aibase/aiGatewayService';
import {
  CsAppKind,
  CsDeliveryTier,
  CsDesktopAgentService,
  CsUiaStep,
  CsVisualFallbackModel,
} from '../aibase/csDesktopAgentService';
import { HybridRagService, LayoutBlockInput } from '../aibase/hybridRagService';
import { PythonSandboxService, SandboxDriverType, SandboxTaskType } from '../aibase/pythonSandboxService';
import { SemanticAggregationType, SemanticLayerService } from '../aibase/semanticLayerService';
import type { EnterpriseOntologyService } from '../aibase/enterpriseOntologyService';
import { SecurityService } from '../security/auditAndRbac';
import { handleRouteError } from './integrationAndAnalyticsRoutes';

const VALID_SANDBOX_DRIVERS = new Set<SandboxDriverType>(['local_isolated_python', 'docker_restricted', 'e2b_firecracker']);
const VALID_SANDBOX_TASKS = new Set<SandboxTaskType>([
  'attribution',
  'anomaly_detection',
  'trend_forecast',
  'chart_aggregation',
  'custom_safe_python',
]);

function handleM2Error(err: unknown, res: express.Response) {
  if (err instanceof AiGatewayRateLimitError) {
    res.status(429).json({ error: err.message, code: err.code });
    return;
  }
  const statusCode =
    err && typeof err === 'object' && 'statusCode' in err && typeof (err as { statusCode?: number }).statusCode === 'number'
      ? Number((err as { statusCode: number }).statusCode)
      : undefined;
  if (statusCode === 403 || statusCode === 404 || statusCode === 429 || statusCode === 503) {
    res.status(statusCode).json({ error: err instanceof Error ? err.message : String(err) });
    return;
  }
  handleRouteError(err, res);
}

export function createAiBaseM2Router(params: {
  security: SecurityService;
  aiGateway: AiGatewayService;
  pythonSandbox: PythonSandboxService;
  semanticLayer: SemanticLayerService;
  enterpriseOntology?: EnterpriseOntologyService;
  hybridRag: HybridRagService;
  csDesktopAgent: CsDesktopAgentService;
}): Router {
  const { security, aiGateway, pythonSandbox, semanticLayer, enterpriseOntology, hybridRag, csDesktopAgent } = params;
  const router = express.Router();
  const auth = security.requireAuth;

  // ---- M2.1: Isolated Python Computation Sandbox ----
  router.get('/ai-base/m2/sandbox/overview', auth, (_req, res) => {
    try {
      res.json(pythonSandbox.getDriversOverview());
    } catch (err) {
      handleM2Error(err, res);
    }
  });

  router.post('/ai-base/m2/sandbox/run', auth, async (req, res) => {
    try {
      aiGateway.enforceQuotaAndRateLimit(req.auth!.user.id, 400);
      const rawDriver = String(req.body?.driver || 'local_isolated_python') as SandboxDriverType;
      const driver: SandboxDriverType = VALID_SANDBOX_DRIVERS.has(rawDriver) ? rawDriver : 'local_isolated_python';
      const rawTask = String(req.body?.taskType || '') as SandboxTaskType;
      if (!VALID_SANDBOX_TASKS.has(rawTask)) {
        res.status(400).json({ error: '无效的沙箱计算任务类型 (taskType)' });
        return;
      }
      const payload = req.body?.payload && typeof req.body.payload === 'object'
        ? (req.body.payload as Record<string, unknown>)
        : {};
      const result = await pythonSandbox.execute({ driver, taskType: rawTask, payload }, req.auth!);
      const httpStatus = result.run.status === 'blocked' ? 403 : 200;
      res.status(httpStatus).json(result);
    } catch (err) {
      handleM2Error(err, res);
    }
  });

  // ---- M2.2: Read-Only Analytical Snapshot & Light Semantic Layer ----
  router.get('/ai-base/m2/semantic/overview', auth, (_req, res) => {
    try {
      res.json(semanticLayer.getOverview());
    } catch (err) {
      handleM2Error(err, res);
    }
  });

  router.post('/ai-base/m2/semantic/sync', auth, security.requirePermission('connector:manage'), (req, res) => {
    try {
      const result = semanticLayer.syncReadOnlySnapshot({
        id: req.auth!.user.id,
        name: req.auth!.user.name,
      });
      res.json(result);
    } catch (err) {
      handleM2Error(err, res);
    }
  });

  router.post('/ai-base/m2/semantic/metrics', auth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const metric = semanticLayer.registerMetric(
        {
          metricKey: String(body.metricKey || ''),
          name: String(body.name || ''),
          cubeName: typeof body.cubeName === 'string' ? body.cubeName : undefined,
          version: typeof body.version === 'string' ? body.version : undefined,
          gitRuleRef: typeof body.gitRuleRef === 'string' ? body.gitRuleRef : undefined,
          formulaDesc: String(body.formulaDesc || ''),
          aggregationType: String(body.aggregationType || 'total_count') as SemanticAggregationType,
          allowedDimensions: Array.isArray(body.allowedDimensions) ? body.allowedDimensions.map(String) : undefined,
          unit: typeof body.unit === 'string' ? body.unit : undefined,
          ownerDept: typeof body.ownerDept === 'string' ? body.ownerDept : undefined,
        },
        { id: req.auth!.user.id, name: req.auth!.user.name }
      );
      res.status(201).json({ metric });
    } catch (err) {
      handleM2Error(err, res);
    }
  });

  router.post('/ai-base/m2/semantic/query', auth, (req, res) => {
    try {
      aiGateway.enforceQuotaAndRateLimit(req.auth!.user.id, 180);
      const metricKey = String(req.body?.metricKey || '').trim();
      if (!metricKey) {
        res.status(400).json({ error: '请指定要查询的锁定口径指标键名 (metricKey)' });
        return;
      }
      const result = semanticLayer.queryMetric(
        {
          metricKey,
          groupBy: typeof req.body?.groupBy === 'string' ? req.body.groupBy : undefined,
          priorityFilter: typeof req.body?.priorityFilter === 'string' ? req.body.priorityFilter : undefined,
          statusFilter: typeof req.body?.statusFilter === 'string' ? req.body.statusFilter : undefined,
        },
        req.auth!
      );
      res.json(result);
    } catch (err) {
      handleM2Error(err, res);
    }
  });

  // ---- Phase 3: Lightweight Enterprise Ontology ----
  router.get('/ai-base/m2/ontology/graph', auth, (req, res) => {
    try {
      if (!enterpriseOntology) { res.status(503).json({ error: '企业本体服务未就绪' }); return; }
      res.json(enterpriseOntology.getGraphSnapshot(req.auth!));
    } catch (err) { handleM2Error(err, res); }
  });

  router.get('/ai-base/m2/ontology/objects', auth, (req, res) => {
    try {
      if (!enterpriseOntology) { res.status(503).json({ error: '企业本体服务未就绪' }); return; }
      const includeDisabled = req.query.includeDisabled === 'true' && security.hasPermission(req.auth!, 'org:manage');
      res.json({ objects: enterpriseOntology.listObjectTypes(req.auth!, { includeDisabled }) });
    } catch (err) { handleM2Error(err, res); }
  });

  router.post('/ai-base/m2/ontology/objects', auth, security.requirePermission('org:manage'), (req, res) => {
    try {
      if (!enterpriseOntology) { res.status(503).json({ error: '企业本体服务未就绪' }); return; }
      const obj = enterpriseOntology.upsertObjectType(req.auth!, req.body || {});
      res.status(201).json({ object: obj });
    } catch (err) { handleM2Error(err, res); }
  });

  router.delete('/ai-base/m2/ontology/objects/:objectKey', auth, security.requirePermission('org:manage'), (req, res) => {
    try {
      if (!enterpriseOntology) { res.status(503).json({ error: '企业本体服务未就绪' }); return; }
      res.json(enterpriseOntology.deleteObjectType(req.auth!, req.params.objectKey));
    } catch (err) { handleM2Error(err, res); }
  });

  router.post('/ai-base/m2/ontology/relations', auth, security.requirePermission('org:manage'), (req, res) => {
    try {
      if (!enterpriseOntology) { res.status(503).json({ error: '企业本体服务未就绪' }); return; }
      const relation = enterpriseOntology.upsertRelation(req.auth!, req.body || {});
      res.status(201).json({ relation });
    } catch (err) { handleM2Error(err, res); }
  });

  router.delete('/ai-base/m2/ontology/relations/:relationKey', auth, security.requirePermission('org:manage'), (req, res) => {
    try {
      if (!enterpriseOntology) { res.status(503).json({ error: '企业本体服务未就绪' }); return; }
      res.json(enterpriseOntology.deleteRelation(req.auth!, req.params.relationKey));
    } catch (err) { handleM2Error(err, res); }
  });

  router.post('/ai-base/m2/ontology/links', auth, security.requirePermission('workitem:write'), (req, res) => {
    try {
      if (!enterpriseOntology) { res.status(503).json({ error: '企业本体服务未就绪' }); return; }
      const link = enterpriseOntology.upsertObjectLink(req.auth!, req.body || {});
      res.status(201).json({ link });
    } catch (err) { handleM2Error(err, res); }
  });

  router.post('/ai-base/m2/ontology/traverse', auth, (req, res) => {
    try {
      if (!enterpriseOntology) { res.status(503).json({ error: '企业本体服务未就绪' }); return; }
      const b = (req.body || {}) as Record<string, unknown>;
      const objectKey = String(b.objectKey || '').trim();
      if (!objectKey) { res.status(400).json({ error: '缺少必填参数 objectKey' }); return; }
      res.json(
        enterpriseOntology.traverseObject(req.auth!, {
          objectKey,
          entityId: typeof b.entityId === 'string' ? b.entityId : undefined,
          maxDepth: b.maxDepth !== undefined ? Number(b.maxDepth) : undefined,
        })
      );
    } catch (err) { handleM2Error(err, res); }
  });

  router.post('/ai-base/m2/ontology/validate', auth, async (req, res) => {
    try {
      if (!enterpriseOntology) { res.status(503).json({ error: '企业本体服务未就绪' }); return; }
      const b = (req.body || {}) as Record<string, unknown>;
      const objectKey = String(b.objectKey || '').trim();
      if (!objectKey) { res.status(400).json({ error: '缺少必填参数 objectKey' }); return; }
      const result = await enterpriseOntology.validateFederated(req.auth!, {
        objectKey,
        entityId: typeof b.entityId === 'string' ? b.entityId : undefined,
        maxDepth: b.maxDepth !== undefined ? Number(b.maxDepth) : undefined,
        invokeExternalBindings: Boolean(b.invokeExternalBindings),
        inputParams: b.inputParams && typeof b.inputParams === 'object' && !Array.isArray(b.inputParams)
          ? (b.inputParams as Record<string, unknown>)
          : undefined,
      });
      res.json(result);
    } catch (err) { handleM2Error(err, res); }
  });

  // ---- M2.3: Hybrid Document Retrieval (SHA-256 + BBox + Superseded Exclusion + Wide Table) ----
  router.get('/ai-base/m2/hybrid-rag/overview', auth, (_req, res) => {
    try {
      res.json(hybridRag.getOverview());
    } catch (err) {
      handleM2Error(err, res);
    }
  });

  router.post('/ai-base/m2/hybrid-rag/ingest', auth, security.requirePermission('connector:manage'), (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const result = hybridRag.ingestDocument(
        {
          docKey: String(body.docKey || ''),
          title: String(body.title || ''),
          version: typeof body.version === 'string' ? body.version : undefined,
          content: typeof body.content === 'string' ? body.content : undefined,
          blocks: Array.isArray(body.blocks) ? (body.blocks as LayoutBlockInput[]) : undefined,
          departmentId: typeof body.departmentId === 'string' ? body.departmentId : null,
          confidentialityLevel: typeof body.confidentialityLevel === 'string'
            ? (body.confidentialityLevel as ConfidentialityLevel)
            : 'public',
        },
        req.auth!
      );
      res.status(201).json(result);
    } catch (err) {
      handleM2Error(err, res);
    }
  });

  router.post('/ai-base/m2/hybrid-rag/search', auth, (req, res) => {
    try {
      aiGateway.enforceQuotaAndRateLimit(req.auth!.user.id, 180);
      const query = String(req.body?.query || '').trim();
      if (!query) {
        res.status(400).json({ error: '请输入混合检索问题或关键词 (query)' });
        return;
      }
      const topK = req.body?.topK !== undefined ? Number(req.body.topK) : 6;
      res.json(hybridRag.hybridSearch({ query, topK }, req.auth!));
    } catch (err) {
      handleM2Error(err, res);
    }
  });

  router.post('/ai-base/m2/hybrid-rag/wide-query', auth, (req, res) => {
    try {
      const metricKey = typeof req.body?.metricKey === 'string' ? req.body.metricKey : 'all';
      const period = typeof req.body?.period === 'string' ? req.body.period : undefined;
      res.json(hybridRag.queryWideTable({ metricKey, period }, req.auth!));
    } catch (err) {
      handleM2Error(err, res);
    }
  });

  // ---- M2.4: C/S Desktop Hybrid Agent Pilot (UFO²) ----
  router.get('/ai-base/m2/cs-agent/overview', auth, (_req, res) => {
    try {
      res.json(csDesktopAgent.getOverview());
    } catch (err) {
      handleM2Error(err, res);
    }
  });

  router.post('/ai-base/m2/cs-agent/scripts', auth, security.requirePermission('connector:manage'), (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const script = csDesktopAgent.createScript(
        {
          appName: String(body.appName || ''),
          appKind: String(body.appKind || 'win32_erp') as CsAppKind,
          deliveryTier: String(body.deliveryTier || 'pip_background') as CsDeliveryTier,
          name: String(body.name || ''),
          description: typeof body.description === 'string' ? body.description : undefined,
          visualFallbackModel: typeof body.visualFallbackModel === 'string'
            ? (body.visualFallbackModel as CsVisualFallbackModel)
            : undefined,
          uiaSteps: Array.isArray(body.uiaSteps) ? (body.uiaSteps as CsUiaStep[]) : [],
        },
        { id: req.auth!.user.id, name: req.auth!.user.name }
      );
      res.status(201).json({ script });
    } catch (err) {
      handleM2Error(err, res);
    }
  });

  router.post('/ai-base/m2/cs-agent/scripts/:id/simulate-run', auth, (req, res) => {
    try {
      aiGateway.enforceQuotaAndRateLimit(req.auth!.user.id, 200);
      const result = csDesktopAgent.executeScriptDryRun(
        req.params.id,
        {
          fieldValues: req.body?.fieldValues && typeof req.body.fieldValues === 'object'
            ? (req.body.fieldValues as Record<string, unknown>)
            : {},
          simulateDriftedAutomationIds: Array.isArray(req.body?.simulateDriftedAutomationIds)
            ? req.body.simulateDriftedAutomationIds.map(String)
            : [],
          linkedWorkItemId: typeof req.body?.linkedWorkItemId === 'string' ? req.body.linkedWorkItemId : undefined,
        },
        req.auth!
      );
      res.status(result.blockedByPasswordGuard ? 403 : 200).json(result);
    } catch (err) {
      handleM2Error(err, res);
    }
  });

  return router;
}
