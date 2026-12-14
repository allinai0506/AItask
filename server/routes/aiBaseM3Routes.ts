import express, { Router } from 'express';
import { McpBridgeService } from '../aibase/mcpBridgeService';
import { MultiTenantRebacService } from '../aibase/multiTenantRebacService';
import { TelemetryAndGateService } from '../aibase/telemetryAndGateService';
import { SecurityService } from '../security/auditAndRbac';
import { handleRouteError } from './integrationAndAnalyticsRoutes';

export function buildWebMcpManifest(mcpBridge: McpBridgeService, origin?: string) {
  const tools = mcpBridge.listTools(undefined, false).map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    accessMode: t.accessMode,
    readOnlyHint: t.accessMode === 'read',
    requiresHitlConfirmation: t.accessMode === 'write',
    inputSchema: t.inputSchema,
  }));

  return {
    schemaVersion: 'w3c-webmcp-draft-0.1',
    protocol: 'WebMCP',
    provider: 'HAFlow Enterprise AI Command Center',
    mcpRpcEndpoint: origin ? `${origin}/api/ai-base/mcp` : '/api/ai-base/mcp',
    authScheme: 'bearer_session_server_enforced',
    fallbackStrategy: 'page_agent_dom_dehydration',
    securityPolicy: {
      readAutoWriteHitl: true,
      passwordFieldsStrictlyMasked: true,
      serverSideIdentityImmutable: true,
    },
    tools,
  };
}

export function createAiBaseM3Router(params: {
  security: SecurityService;
  multiTenantRebac: MultiTenantRebacService;
  telemetryAndGate: TelemetryAndGateService;
  mcpBridge: McpBridgeService;
}): Router {
  const { security, multiTenantRebac, telemetryAndGate, mcpBridge } = params;
  const router = express.Router();
  const auth = security.requireAuth;

  // ---- M3.1: Group Multi-Tenant & OpenFGA-Compatible ReBAC + HR Lifecycle Revocation ----
  router.get('/ai-base/m3/multitenant/overview', auth, (_req, res) => {
    try {
      res.json(multiTenantRebac.getOverview());
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/ai-base/m3/multitenant/subsidiaries', auth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const sub = multiTenantRebac.createSubsidiary(
        {
          code: String(req.body?.code || ''),
          name: String(req.body?.name || ''),
          isolationMode: req.body?.isolationMode === 'matrix_shared' ? 'matrix_shared' : 'strict_tenant',
        },
        { id: req.auth!.user.id, name: req.auth!.user.name }
      );
      res.status(201).json({ subsidiary: sub });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/ai-base/m3/multitenant/tuples', auth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const tuple = multiTenantRebac.grantTuple(
        {
          tenantId: String(req.body?.tenantId || ''),
          subject: String(req.body?.subject || ''),
          relation: String(req.body?.relation || ''),
          objectRef: String(req.body?.objectRef || ''),
          effect: req.body?.effect === 'deny' ? 'deny' : 'allow',
          expiresAt: typeof req.body?.expiresAt === 'string' ? req.body.expiresAt : undefined,
        },
        { id: req.auth!.user.id, name: req.auth!.user.name }
      );
      res.status(201).json({ tuple });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/ai-base/m3/multitenant/check', auth, (req, res) => {
    try {
      const result = multiTenantRebac.checkRelation({
        tenantId: String(req.body?.tenantId || ''),
        subject: String(req.body?.subject || ''),
        relation: String(req.body?.relation || ''),
        objectRef: String(req.body?.objectRef || ''),
      });
      res.json(result);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/ai-base/m3/multitenant/hr-lifecycle', auth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const rawType = String(req.body?.eventType || 'offboard');
      const eventType = rawType === 'transfer' ? 'transfer' : rawType === 'suspend' ? 'suspend' : 'offboard';
      const userId = String(req.body?.userId || '').trim();
      if (!userId) {
        res.status(400).json({ error: '请指定变更员工 ID (userId)' });
        return;
      }
      const result = multiTenantRebac.processHrLifecycleEvent(
        {
          eventType,
          userId,
          toDepartmentId: typeof req.body?.toDepartmentId === 'string' ? req.body.toDepartmentId : undefined,
          reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
        },
        { id: req.auth!.user.id, name: req.auth!.user.name }
      );
      res.json(result);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // ---- M3.2: OpenTelemetry Stage Latency Observability & Automated CI Quality Gate ----
  router.get('/ai-base/m3/observability/overview', auth, (_req, res) => {
    try {
      res.json(telemetryAndGate.getObservabilityOverview());
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.get('/ai-base/m3/observability/prometheus', auth, (_req, res) => {
    try {
      res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
      res.send(telemetryAndGate.exportPrometheusMetrics());
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/ai-base/m3/quality-gate/run', auth, async (req, res) => {
    try {
      const triggerSource = req.body?.triggerSource === 'ci_pipeline' ? 'ci_pipeline' : 'manual';
      const report = await telemetryAndGate.runAutomatedQualityGate({ triggerSource }, req.auth!);
      res.json(report);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // ---- M3.3: W3C WebMCP Native Discovery & Private Deployment Package Catalog ----
  router.get('/ai-base/m3/webmcp/manifest', auth, (req, res) => {
    try {
      const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
      const host = String(req.headers['x-forwarded-host'] || req.get('host') || '').split(',')[0].trim();
      const origin = host ? `${proto}://${host}` : undefined;
      res.json(buildWebMcpManifest(mcpBridge, origin));
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.get('/ai-base/m3/deployment/packages', auth, (_req, res) => {
    res.json({
      tiers: [
        {
          id: 'private_mvp_5pack',
          name: '标准轻量版 5 件套（Docker Compose 单机 30 分钟离线交付）',
          path: 'deploy/private-mvp-5pack/docker-compose.yml',
          hardwareBaseline: '单台 8C 16G–32G 普通 Linux（零 KVM 嵌套虚拟化依赖）',
          units: [
            '1. 统一 AI/MCP 网关（Bifrost 或 Higress 单容器二选一）',
            '2. HAFlow 指挥中枢 + MCP 编排服务（Node.js 22）',
            '3. 统一数据底座（PostgreSQL 16 + SQLite WAL / 进程内 DuckDB 兼容）',
            '4. 轻量无网只读隔离 Python 沙箱容器（--network=none --read-only）',
            '5. B/S 端侧 MV3 浏览器扩展 + GPO 静默分发包',
          ],
          verifyScript: 'deploy/private-mvp-5pack/offline-verify.sh',
          licenseCompliance: '100% Apache 2.0 / MIT / PostgreSQL（0 AGPL 组件）',
        },
        {
          id: 'private_enterprise_cluster',
          name: '大型集团集群扩展版（Docker Compose + Kubernetes Helm Chart）',
          path: 'deploy/helm/haflow-ai-base/',
          hardwareBaseline: 'Kubernetes 1.28+ 集群（按真实触发条件启用可选扩展件）',
          optionalExtensions: [
            'OpenFGA 多子公司矩阵鉴权（extensions.openfga.enabled）',
            'ClickHouse 千万行多维数仓（extensions.clickhouse.enabled）',
            'Qdrant + Docling/PaddleOCR-VL 重型文档检索（extensions.qdrant.enabled）',
            'OpenTelemetry Collector 全链路追踪（extensions.otelCollector.enabled）',
            'E2B Firecracker KVM 沙箱（仅裸金属/KVM 节点按需开启）',
          ],
          verifyScript: 'helm template haflow deploy/helm/haflow-ai-base -f deploy/helm/haflow-ai-base/values-enterprise.yaml',
          licenseCompliance: '100% Apache 2.0 / MIT / PostgreSQL（0 AGPL 组件）',
        },
      ],
    });
  });

  return router;
}
