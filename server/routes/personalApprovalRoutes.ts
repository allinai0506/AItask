import express, { Router } from 'express';
import {
  PersonalApprovalBatchDecideItemInput,
  PersonalApprovalDecision,
  PersonalApprovalRuleConditions,
} from '../../src/types/domain';
import { PersonalApprovalAgentService } from '../agents/personalApprovalAgent';
import { SecurityService } from '../security/auditAndRbac';
import { handleRouteError } from './integrationAndAnalyticsRoutes';

export function createPersonalApprovalRouter(deps: {
  security: SecurityService;
  approvalAgent: PersonalApprovalAgentService;
}): Router {
  const router = Router();
  const { security, approvalAgent } = deps;

  const handleRuleOwnershipError = (err: unknown, req: express.Request, res: express.Response, verb: string) => {
    if (err instanceof Error && /权限不足/.test(err.message)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'System', entityId: req.params.id,
        action: `越权${verb}他人个人审批规则被拦截`,
        detail: `${req.auth!.user.name} 尝试${verb}他人个人审批规则 ${req.params.id}，服务端返回 403。`,
        message: err.message,
      });
      return;
    }
    handleRouteError(err, res);
  };

  const buildRulePayload = (body: Record<string, unknown>, defaults: { priority: number; enabled: boolean; sourceOrigin?: unknown }) => ({
    name: String(body?.name || ''),
    description: typeof body?.description === 'string' ? body.description : '',
    enabled: defaults.enabled,
    priority: body?.priority !== undefined ? Number(body.priority) : defaults.priority,
    decision: String(body?.decision || 'must_review') as PersonalApprovalDecision,
    conditions: (body?.conditions || {}) as PersonalApprovalRuleConditions,
    suggestedNote: typeof body?.suggestedNote === 'string' ? body.suggestedNote : '',
    sourceOrigin: defaults.sourceOrigin as 'manual' | 'ai_compiled' | 'distilled' | undefined,
  });

  router.get('/approval-agent/profile', security.requireAuth, (req, res) => {
    try { res.json(approvalAgent.getOrInitProfileAndRules(req.auth!)); }
    catch (err) { handleRouteError(err, res); }
  });

  router.put('/approval-agent/profile', security.requireAuth, (req, res) => {
    try {
      const b = req.body || {};
      const profile = approvalAgent.updateProfile(req.auth!, {
        enabled: b.enabled, agentName: b.agentName, autonomyMode: b.autonomyMode,
        plainLanguagePreferences: b.plainLanguagePreferences, fallbackDecision: b.fallbackDecision,
        autoApproveMaxAmountWan: b.autoApproveMaxAmountWan, requireEvidenceForAcceptance: b.requireEvidenceForAcceptance,
        defaultApproveNote: b.defaultApproveNote, defaultRejectNote: b.defaultRejectNote,
      });
      res.json({ profile });
    } catch (err) { handleRouteError(err, res); }
  });

  router.post('/approval-agent/rules', security.requireAuth, (req, res) => {
    try {
      const rule = approvalAgent.createRule(req.auth!, buildRulePayload(req.body || {}, {
        priority: 50, enabled: req.body?.enabled !== false, sourceOrigin: req.body?.sourceOrigin,
      }));
      res.status(201).json({ rule });
    } catch (err) { handleRouteError(err, res); }
  });

  router.put('/approval-agent/rules/:id', security.requireAuth, (req, res) => {
    try {
      const b = req.body || {};
      const rule = approvalAgent.updateRule(req.auth!, req.params.id, {
        name: b.name, description: b.description, enabled: b.enabled, priority: b.priority,
        decision: b.decision, conditions: b.conditions, suggestedNote: b.suggestedNote,
      });
      res.json({ rule });
    } catch (err) { handleRuleOwnershipError(err, req, res, '修改'); }
  });

  router.delete('/approval-agent/rules/:id', security.requireAuth, (req, res) => {
    try {
      approvalAgent.deleteRule(req.auth!, req.params.id);
      res.json({ ok: true, id: req.params.id });
    } catch (err) { handleRuleOwnershipError(err, req, res, '删除'); }
  });

  router.get('/approval-agent/catalog', security.requireAuth, (req, res) => {
    try { res.json(approvalAgent.getProcessCatalog(req.auth!)); }
    catch (err) { handleRouteError(err, res); }
  });

  router.post('/approval-agent/rules/dry-run', security.requireAuth, (req, res) => {
    try {
      const b = req.body || {};
      const result = approvalAgent.dryRunRule(req.auth!, {
        id: typeof b.id === 'string' ? b.id : undefined,
        name: typeof b.name === 'string' ? b.name : undefined,
        priority: b.priority !== undefined ? Number(b.priority) : 30,
        decision: String(b.decision || 'must_review') as PersonalApprovalDecision,
        conditions: (b.conditions || {}) as PersonalApprovalRuleConditions,
      });
      res.json(result);
    } catch (err) { handleRouteError(err, res); }
  });

  router.post('/approval-agent/compile-preference', security.requireAuth, async (req, res) => {
    try { res.json(await approvalAgent.compilePreferencesToRules(req.auth!, String(req.body?.plainLanguagePreferences || ''))); }
    catch (err) { handleRouteError(err, res); }
  });

  router.post('/approval-agent/pre-review', security.requireAuth, async (req, res) => {
    try { res.json(await approvalAgent.runPreReview(req.auth!, { useAi: Boolean(req.body?.useAi), persistHits: req.body?.persistHits !== false })); }
    catch (err) { handleRouteError(err, res); }
  });

  router.post('/approval-agent/batch-decide', security.requireAuth, async (req, res) => {
    try {
      const result = await approvalAgent.batchDecide(req.auth!, {
        action: String(req.body?.action || '') as 'approve' | 'reject',
        items: (Array.isArray(req.body?.items) ? req.body.items : []) as PersonalApprovalBatchDecideItemInput[],
        noteOverride: typeof req.body?.noteOverride === 'string' ? req.body.noteOverride : undefined,
      });
      res.json(result);
    } catch (err) { handleRouteError(err, res); }
  });

  router.post('/approval-agent/distill-rule', security.requireAuth, (req, res) => {
    try {
      const rule = approvalAgent.createRule(req.auth!, buildRulePayload(req.body || {}, {
        priority: 25, enabled: true, sourceOrigin: 'distilled',
      }));
      res.status(201).json({ rule });
    } catch (err) { handleRouteError(err, res); }
  });

  return router;
}
