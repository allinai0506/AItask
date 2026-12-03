import { Router } from 'express';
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

  // 1. Get current user's personal approval profile + rules
  router.get('/approval-agent/profile', security.requireAuth, (req, res) => {
    try {
      const data = approvalAgent.getOrInitProfileAndRules(req.auth!);
      res.json(data);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // 2. Update current user's personal approval preferences & plain-language habits
  router.put('/approval-agent/profile', security.requireAuth, (req, res) => {
    try {
      const profile = approvalAgent.updateProfile(req.auth!, {
        enabled: req.body?.enabled,
        agentName: req.body?.agentName,
        autonomyMode: req.body?.autonomyMode,
        plainLanguagePreferences: req.body?.plainLanguagePreferences,
        fallbackDecision: req.body?.fallbackDecision,
        autoApproveMaxAmountWan: req.body?.autoApproveMaxAmountWan,
        requireEvidenceForAcceptance: req.body?.requireEvidenceForAcceptance,
        defaultApproveNote: req.body?.defaultApproveNote,
        defaultRejectNote: req.body?.defaultRejectNote,
      });
      res.json({ profile });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // 3. Create a personal approval rule (manual / ai_compiled / distilled)
  router.post('/approval-agent/rules', security.requireAuth, (req, res) => {
    try {
      const rule = approvalAgent.createRule(req.auth!, {
        name: String(req.body?.name || ''),
        description: typeof req.body?.description === 'string' ? req.body.description : '',
        enabled: req.body?.enabled !== false,
        priority: req.body?.priority !== undefined ? Number(req.body.priority) : 50,
        decision: String(req.body?.decision || 'must_review') as PersonalApprovalDecision,
        conditions: (req.body?.conditions || {}) as PersonalApprovalRuleConditions,
        suggestedNote: typeof req.body?.suggestedNote === 'string' ? req.body.suggestedNote : '',
        sourceOrigin: req.body?.sourceOrigin,
      });
      res.status(201).json({ rule });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // 4. Update a personal approval rule (strictly owner-scoped)
  router.put('/approval-agent/rules/:id', security.requireAuth, (req, res) => {
    try {
      const rule = approvalAgent.updateRule(req.auth!, req.params.id, {
        name: req.body?.name,
        description: req.body?.description,
        enabled: req.body?.enabled,
        priority: req.body?.priority,
        decision: req.body?.decision,
        conditions: req.body?.conditions,
        suggestedNote: req.body?.suggestedNote,
      });
      res.json({ rule });
    } catch (err) {
      if (err instanceof Error && /权限不足/.test(err.message)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'System',
          entityId: req.params.id,
          action: '越权修改他人个人审批规则被拦截',
          detail: `${req.auth!.user.name} 尝试修改他人个人审批规则 ${req.params.id}，服务端返回 403。`,
          message: err.message,
        });
        return;
      }
      handleRouteError(err, res);
    }
  });

  // 5. Delete a personal approval rule (strictly owner-scoped)
  router.delete('/approval-agent/rules/:id', security.requireAuth, (req, res) => {
    try {
      approvalAgent.deleteRule(req.auth!, req.params.id);
      res.json({ ok: true, id: req.params.id });
    } catch (err) {
      if (err instanceof Error && /权限不足/.test(err.message)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'System',
          entityId: req.params.id,
          action: '越权删除他人个人审批规则被拦截',
          detail: `${req.auth!.user.name} 尝试删除他人个人审批规则 ${req.params.id}，服务端返回 403。`,
          message: err.message,
        });
        return;
      }
      handleRouteError(err, res);
    }
  });

  // 6. Compile plain-language preferences into structured rule drafts via real LLM (Fail-Closed 503 if unset)
  router.post('/approval-agent/compile-preference', security.requireAuth, async (req, res) => {
    try {
      const text = String(req.body?.plainLanguagePreferences || '');
      const compiled = await approvalAgent.compilePreferencesToRules(req.auth!, text);
      res.json(compiled);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // 7. Run rule + optional AI pre-review across all authorized pending approvals
  router.post('/approval-agent/pre-review', security.requireAuth, async (req, res) => {
    try {
      const useAi = Boolean(req.body?.useAi);
      const persistHits = req.body?.persistHits !== false;
      const result = await approvalAgent.runPreReview(req.auth!, { useAi, persistHits });
      res.json(result);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // 8. One-click batch approve / reject selected pending approvals (strict RBAC + audit per item)
  router.post('/approval-agent/batch-decide', security.requireAuth, async (req, res) => {
    try {
      const action = String(req.body?.action || '') as 'approve' | 'reject';
      const items = (Array.isArray(req.body?.items) ? req.body.items : []) as PersonalApprovalBatchDecideItemInput[];
      const noteOverride = typeof req.body?.noteOverride === 'string' ? req.body.noteOverride : undefined;
      const result = await approvalAgent.batchDecide(req.auth!, { action, items, noteOverride });
      res.json(result);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // 9. One-click distill a leader's actual decision into a permanent personal approval rule
  router.post('/approval-agent/distill-rule', security.requireAuth, (req, res) => {
    try {
      const rule = approvalAgent.createRule(req.auth!, {
        name: String(req.body?.name || ''),
        description: typeof req.body?.description === 'string' ? req.body.description : '',
        enabled: true,
        priority: req.body?.priority !== undefined ? Number(req.body.priority) : 25,
        decision: String(req.body?.decision || 'must_review') as PersonalApprovalDecision,
        conditions: (req.body?.conditions || {}) as PersonalApprovalRuleConditions,
        suggestedNote: typeof req.body?.suggestedNote === 'string' ? req.body.suggestedNote : '',
        sourceOrigin: 'distilled',
      });
      res.status(201).json({ rule });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  return router;
}
