import express, { Router } from 'express';
import { Priority } from '../../src/types/domain';
import { AiGatewayMode, AiGatewayRateLimitError, AiGatewayService, redactPiiText } from '../aibase/aiGatewayService';
import { BsCopilotService, HitlActionType, HitlChannel, RawDomElementNode } from '../aibase/bsCopilotService';
import { McpBridgeService } from '../aibase/mcpBridgeService';
import { SecurityService } from '../security/auditAndRbac';
import { handleRouteError } from './integrationAndAnalyticsRoutes';

const VALID_HITL_CHANNELS = new Set<HitlChannel>(['bs_extension', 'mcp_tool', 'web_simulator']);
const VALID_HITL_ACTIONS = new Set<HitlActionType>(['fill_draft', 'submit', 'approve', 'post', 'pay', 'delete', 'mcp_write']);

function handleAiBaseError(err: unknown, res: express.Response) {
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

export function createAiBaseRouter(params: {
  security: SecurityService;
  aiGateway: AiGatewayService;
  mcpBridge: McpBridgeService;
  bsCopilot: BsCopilotService;
}): Router {
  const { security, aiGateway, mcpBridge, bsCopilot } = params;
  const router = express.Router();
  const auth = security.requireAuth;

  // ---- M1.1: Unified AI/MCP Gateway ----
  router.get('/ai-base/gateway/overview', auth, (_req, res) => {
    try {
      res.json(aiGateway.getOverview());
    } catch (err) {
      handleAiBaseError(err, res);
    }
  });

  router.put('/ai-base/gateway/policy', auth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const updated = aiGateway.updatePolicy(
        {
          gatewayMode: typeof body.gatewayMode === 'string' ? (body.gatewayMode as AiGatewayMode) : undefined,
          gatewayBaseUrl: typeof body.gatewayBaseUrl === 'string' ? body.gatewayBaseUrl : undefined,
          piiRedactionEnabled: typeof body.piiRedactionEnabled === 'boolean' ? body.piiRedactionEnabled : undefined,
          rpmLimitPerUser: body.rpmLimitPerUser !== undefined ? Number(body.rpmLimitPerUser) : undefined,
          dailyTokenQuota: body.dailyTokenQuota !== undefined ? Number(body.dailyTokenQuota) : undefined,
          failClosedOnGatewayError: typeof body.failClosedOnGatewayError === 'boolean' ? body.failClosedOnGatewayError : undefined,
          allowedMcpOrigins: Array.isArray(body.allowedMcpOrigins) ? body.allowedMcpOrigins.map(String) : undefined,
        },
        { id: req.auth!.user.id, name: req.auth!.user.name }
      );
      res.json({ policy: updated, overview: aiGateway.getOverview() });
    } catch (err) {
      handleAiBaseError(err, res);
    }
  });

  router.post('/ai-base/gateway/pii-test', auth, (req, res) => {
    try {
      const text = String(req.body?.text || '').slice(0, 8000);
      if (!text.trim()) {
        res.status(400).json({ error: '请输入待测试的文本内容' });
        return;
      }
      res.json(redactPiiText(text));
    } catch (err) {
      handleAiBaseError(err, res);
    }
  });

  // ---- M1.2: Standardized MCP Tool Registry & Bridge ----
  router.get('/ai-base/mcp/tools', auth, (req, res) => {
    try {
      const includeDisabled = req.query.includeDisabled === 'true' && req.auth!.permissions.includes('org:manage');
      res.json({
        tools: mcpBridge.listTools(req.auth!, includeDisabled),
        protocolVersion: '2024-11-05',
      });
    } catch (err) {
      handleAiBaseError(err, res);
    }
  });

  router.post('/ai-base/mcp/import-openapi', auth, security.requirePermission('connector:manage'), (req, res) => {
    try {
      const systemPrefix = String(req.body?.systemPrefix || '').trim();
      const rawSpec = req.body?.spec;
      let specObj: Record<string, unknown>;
      if (typeof rawSpec === 'string') {
        try {
          specObj = JSON.parse(rawSpec) as Record<string, unknown>;
        } catch {
          res.status(400).json({ error: 'OpenAPI JSON 格式解析失败，请检查语法' });
          return;
        }
      } else if (rawSpec && typeof rawSpec === 'object') {
        specObj = rawSpec as Record<string, unknown>;
      } else {
        res.status(400).json({ error: '请提供有效的 OpenAPI / Swagger JSON 规范内容' });
        return;
      }

      const result = mcpBridge.importOpenApiSpec(
        {
          systemPrefix,
          spec: specObj,
          connectorId: typeof req.body?.connectorId === 'string' ? req.body.connectorId : undefined,
        },
        { id: req.auth!.user.id, name: req.auth!.user.name }
      );
      res.status(201).json(result);
    } catch (err) {
      handleAiBaseError(err, res);
    }
  });

  router.delete('/ai-base/mcp/tools/:id', auth, security.requirePermission('connector:manage'), (req, res) => {
    try {
      const deleted = mcpBridge.deleteTool(req.params.id, { id: req.auth!.user.id, name: req.auth!.user.name });
      if (!deleted) {
        res.status(404).json({ error: '未找到指定的 MCP 工具' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      handleAiBaseError(err, res);
    }
  });

  router.post('/ai-base/mcp/invoke', auth, async (req, res) => {
    try {
      const toolName = String(req.body?.toolName || '').trim();
      if (!toolName) {
        res.status(400).json({ error: '请指定要调用的 MCP 工具名称 (toolName)' });
        return;
      }
      const args = (req.body?.arguments && typeof req.body.arguments === 'object' ? req.body.arguments : {}) as Record<string, unknown>;
      const result = await mcpBridge.invokeTool(toolName, args, req.auth!);
      res.json(result);
    } catch (err) {
      handleAiBaseError(err, res);
    }
  });

  // Standard MCP JSON-RPC 2.0 endpoint (initialize / tools/list / tools/call)
  router.post('/ai-base/mcp', auth, async (req, res) => {
    try {
      const rpc = await mcpBridge.handleJsonRpc(req.body || {}, req.auth!);
      res.json(rpc);
    } catch (err) {
      handleAiBaseError(err, res);
    }
  });

  // ---- M1.3 & M1.4: B/S Sidecar Copilot, DOM Dehydration, HITL Write Interception & Hub Dual-Loop ----
  router.post('/ai-base/bs/dehydrate', auth, (req, res) => {
    try {
      aiGateway.enforceQuotaAndRateLimit(req.auth!.user.id, 120);
      const rawHtml = typeof req.body?.rawHtml === 'string' ? req.body.rawHtml.slice(0, 200_000) : undefined;
      const nodes = Array.isArray(req.body?.nodes) ? (req.body.nodes as RawDomElementNode[]) : undefined;
      if (!rawHtml && (!nodes || nodes.length === 0)) {
        res.status(400).json({ error: '请提供待脱水的页面 HTML (rawHtml) 或结构化 DOM 节点列表 (nodes)' });
        return;
      }
      const result = bsCopilot.dehydrateDomSnapshot({
        pageTitle: typeof req.body?.pageTitle === 'string' ? req.body.pageTitle : undefined,
        pageUrl: typeof req.body?.pageUrl === 'string' ? req.body.pageUrl : undefined,
        rawHtml,
        nodes,
      });
      res.json(result);
    } catch (err) {
      handleAiBaseError(err, res);
    }
  });

  router.get('/ai-base/hitl/proposals', auth, (req, res) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status : 'all';
      res.json({ proposals: bsCopilot.listProposals(req.auth!, status) });
    } catch (err) {
      handleAiBaseError(err, res);
    }
  });

  router.post('/ai-base/hitl/propose', auth, (req, res) => {
    try {
      aiGateway.enforceQuotaAndRateLimit(req.auth!.user.id, 150);
      const rawChannel = String(req.body?.channel || 'bs_extension') as HitlChannel;
      const rawAction = String(req.body?.actionType || 'submit') as HitlActionType;
      const channel: HitlChannel = VALID_HITL_CHANNELS.has(rawChannel) ? rawChannel : 'bs_extension';
      const actionType: HitlActionType = VALID_HITL_ACTIONS.has(rawAction) ? rawAction : 'submit';
      const summary = String(req.body?.summary || '').trim();
      if (!summary) {
        res.status(400).json({ error: '请提供待确认写操作的摘要说明 (summary)' });
        return;
      }
      const result = bsCopilot.proposeHitlAction(
        {
          channel,
          actionType,
          targetSystem: String(req.body?.targetSystem || '存量 B/S 系统'),
          pageUrl: typeof req.body?.pageUrl === 'string' ? req.body.pageUrl : undefined,
          targetSelector: typeof req.body?.targetSelector === 'string' ? req.body.targetSelector : undefined,
          targetLabel: typeof req.body?.targetLabel === 'string' ? req.body.targetLabel : undefined,
          summary,
          payload: req.body?.payload && typeof req.body.payload === 'object' ? (req.body.payload as Record<string, unknown>) : {},
          linkedWorkItemId: typeof req.body?.linkedWorkItemId === 'string' ? req.body.linkedWorkItemId : undefined,
        },
        req.auth!
      );
      res.status(result.blocked ? 403 : 201).json(result);
    } catch (err) {
      handleAiBaseError(err, res);
    }
  });

  router.post('/ai-base/hitl/:id/decide', auth, (req, res) => {
    try {
      const approved = Boolean(req.body?.approved);
      const note = typeof req.body?.note === 'string' ? req.body.note : undefined;
      const result = bsCopilot.decideHitlProposal(req.params.id, { approved, note }, req.auth!);
      res.json(result);
    } catch (err) {
      handleAiBaseError(err, res);
    }
  });

  router.post('/ai-base/bs/capture-signal', auth, security.requirePermission('signal:write'), (req, res) => {
    try {
      const anomalySummary = String(req.body?.anomalySummary || '').trim();
      if (!anomalySummary) {
        res.status(400).json({ error: '请填写从页面采集到的异常摘要 (anomalySummary)' });
        return;
      }
      const se = req.body?.sevenElements && typeof req.body.sevenElements === 'object'
        ? (req.body.sevenElements as Record<string, unknown>)
        : undefined;
      const result = bsCopilot.capturePageSignalToHub(
        {
          targetSystem: String(req.body?.targetSystem || 'ERP'),
          pageTitle: String(req.body?.pageTitle || '端侧异常采集'),
          pageUrl: typeof req.body?.pageUrl === 'string' ? req.body.pageUrl : undefined,
          anomalySummary,
          dehydratedTree: typeof req.body?.dehydratedTree === 'string' ? req.body.dehydratedTree : undefined,
          createWorkItemDraft: Boolean(req.body?.createWorkItemDraft),
          sevenElements: se
            ? {
                objective: typeof se.objective === 'string' ? se.objective : undefined,
                ownerId: typeof se.ownerId === 'string' ? se.ownerId : undefined,
                startDate: typeof se.startDate === 'string' ? se.startDate : undefined,
                dueDate: typeof se.dueDate === 'string' ? se.dueDate : undefined,
                priority: typeof se.priority === 'string' ? (se.priority as Priority) : undefined,
                acceptanceCriteria: typeof se.acceptanceCriteria === 'string' ? se.acceptanceCriteria : undefined,
                projectId: typeof se.projectId === 'string' ? se.projectId : null,
              }
            : undefined,
        },
        req.auth!
      );
      res.status(201).json(result);
    } catch (err) {
      handleAiBaseError(err, res);
    }
  });

  return router;
}
