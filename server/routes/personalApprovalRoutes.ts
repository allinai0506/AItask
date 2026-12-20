import express, { Router } from 'express';
import {
  EmbedPreReviewFeedbackAction,
  PersonalApprovalBatchDecideItemInput,
  PersonalApprovalDecision,
  PersonalApprovalRuleConditions,
} from '../../src/types/domain';
import { PersonalApprovalAgentService } from '../agents/personalApprovalAgent';
import { KnowledgeHubService } from '../knowledge/knowledgeService';
import { SecurityService } from '../security/auditAndRbac';
import { handleRouteError } from './integrationAndAnalyticsRoutes';

export function createPersonalApprovalRouter(deps: {
  security: SecurityService;
  approvalAgent: PersonalApprovalAgentService;
  knowledge?: KnowledgeHubService;
  knowledgeEnabled?: boolean;
}): Router {
  const router = Router();
  const { security, approvalAgent, knowledge, knowledgeEnabled } = deps;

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

  router.post('/approval-agent/embed-pre-review', security.requireAuth, async (req, res) => {
    try {
      const b = req.body || {};
      const title = String(b.title || '').trim();
      if (!title) {
        res.status(400).json({ error: '请提供审批单标题（title）' });
        return;
      }
      const detailText = String(b.detailText ?? b.content ?? '').trim();
      let knowledgeRefs: Array<{
        id: string;
        title: string;
        scenario: string;
        severity: string;
        policyRef: string;
        suggestedClause: string;
        updatedAt?: string;
      }> = [];

      if (knowledgeEnabled && knowledge && security.hasPermission(req.auth!, 'knowledge:read')) {
        const access = security.resolveEffectiveDataAccess(req.auth!);
        const deptIds = Array.from(
          new Set([...Array.from(access.readDeptIds), req.auth!.user.departmentId, ...(req.auth!.user.secondaryDepartmentIds || [])])
        );
        const rules = knowledge.listRules(
          { isEnterpriseScope: access.isEnterprise, userDepartmentId: req.auth!.user.departmentId, readableDepartmentIds: deptIds },
          { includeInactive: false }
        );
        const text = `${title}\n${String(b.processName || '')}\n${detailText}`.toLowerCase();
        const terms = Array.from(
          new Set(
            text
              .split(/[\s,，。；;、/()（）【】[\]:：]+/)
              .map((t) => t.trim())
              .filter((t) => t.length >= 2)
          )
        );
        knowledgeRefs = rules
          .filter((r) => r.status === '已启用')
          .map((r) => {
            const ruleText = `${r.title} ${r.scenario} ${r.checkCriteria} ${r.policyRef}`.toLowerCase();
            let score = 0;
            for (const kw of terms) {
              if (ruleText.includes(kw)) score += kw.length >= 3 ? 2 : 1;
            }
            for (const anchor of ['合同', '采购', '付款', '报价', '预算', '印章', '授权', '赔付', '违约', '招投标', '用印', '报销']) {
              if (text.includes(anchor) && ruleText.includes(anchor)) score += 3;
            }
            return { rule: r, score };
          })
          .filter((entry) => entry.score >= 2)
          .sort((a, b2) => b2.score - a.score)
          .slice(0, 4)
          .map(({ rule }) => ({
            id: rule.id,
            title: rule.title,
            scenario: rule.scenario,
            severity: rule.severity,
            policyRef: rule.policyRef,
            suggestedClause: rule.suggestedClause,
            updatedAt: rule.updatedAt,
          }));
      }

      const result = await approvalAgent.evaluateExternalItem(
        req.auth!,
        {
          externalId: typeof b.externalId === 'string' ? b.externalId : undefined,
          title,
          detailText,
          sourceSystem: typeof b.sourceSystem === 'string' ? b.sourceSystem : '泛微OA',
          processId: typeof b.processId === 'string' ? b.processId : undefined,
          processName: typeof b.processName === 'string' ? b.processName : undefined,
          formName: typeof b.formName === 'string' ? b.formName : undefined,
          applicant: typeof b.applicant === 'string' ? b.applicant : undefined,
          ownerName: typeof b.ownerName === 'string' ? b.ownerName : undefined,
          amountWan: b.amountWan !== undefined && b.amountWan !== null && b.amountWan !== '' ? Number(b.amountWan) : null,
          amountYuan: b.amountYuan !== undefined && b.amountYuan !== null && b.amountYuan !== '' ? Number(b.amountYuan) : null,
          priority: b.priority,
          evidenceCount: b.evidenceCount !== undefined ? Number(b.evidenceCount) : 0,
          evidenceStatus: typeof b.evidenceStatus === 'string' ? b.evidenceStatus : undefined,
          evidenceItems: Array.isArray(b.evidenceItems) ? b.evidenceItems : undefined,
          contactOwner: typeof b.contactOwner === 'string' ? b.contactOwner : undefined,
          returnUrl: typeof b.returnUrl === 'string' ? b.returnUrl : undefined,
          oaStatus: typeof b.oaStatus === 'string' ? b.oaStatus : undefined,
          paymentReviewMode: Boolean(b.paymentReviewMode),
          isOverdue: Boolean(b.isOverdue),
          formFields: b.formFields && typeof b.formFields === 'object' ? (b.formFields as Record<string, unknown>) : undefined,
          useAi: Boolean(b.useAi),
        },
        knowledgeRefs
      );
      res.json(result);
    } catch (err) {
      handleRouteError(err, res);
    }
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

  router.get('/approval-agent/embed-ledger', security.requireAuth, (req, res) => {
    try {
      const rawScope = String(req.query?.scope || 'self').trim();
      const scope: 'self' | 'enterprise' = rawScope === 'enterprise' ? 'enterprise' : 'self';
      const rawDecision = String(req.query?.decision || '').trim();
      const decision: PersonalApprovalDecision | undefined =
        rawDecision === 'suggest_approve' || rawDecision === 'suggest_reject' || rawDecision === 'must_review'
          ? rawDecision
          : undefined;
      const rawFb = String(req.query?.feedbackAction || '').trim();
      const feedbackAction: EmbedPreReviewFeedbackAction | 'pending' | undefined =
        rawFb === 'adopted_direct' || rawFb === 'adopted_edited' || rawFb === 'ignored' || rawFb === 'pending'
          ? rawFb
          : undefined;
      const limit = req.query?.limit !== undefined ? Number(req.query.limit) : undefined;
      res.json(approvalAgent.getEmbedLedgerAndStats(req.auth!, { scope, decision, feedbackAction, limit }));
    } catch (err) {
      if (err instanceof Error && /权限不足/.test(err.message)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'System',
          entityId: 'embed_prereview_ledger',
          action: '越权访问全企业预审 ROI 汇总被拦截',
          detail: `${req.auth!.user.name} 尝试访问全企业预审 ROI 汇总，服务端返回 403。`,
          message: err.message,
        });
        return;
      }
      handleRouteError(err, res);
    }
  });

  router.post('/approval-agent/embed-ledger/:id/feedback', security.requireAuth, (req, res) => {
    try {
      const b = req.body || {};
      const entry = approvalAgent.recordEmbedFeedback(req.auth!, req.params.id, {
        action: String(b.action || ''),
        finalOpinion: typeof b.finalOpinion === 'string' ? b.finalOpinion : null,
      });
      res.json({ entry });
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('NOT_FOUND:')) {
        res.status(404).json({ error: err.message.slice('NOT_FOUND:'.length) });
        return;
      }
      if (err instanceof Error && /权限不足/.test(err.message)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'System',
          entityId: req.params.id,
          action: '越权提交他人预审台账反馈被拦截',
          detail: `${req.auth!.user.name} 尝试修改他人预审台账 ${req.params.id} 反馈，服务端返回 403。`,
          message: err.message,
        });
        return;
      }
      handleRouteError(err, res);
    }
  });

  router.post('/approval-agent/embed-ledger/:id/distill-rule', security.requireAuth, (req, res) => {
    try {
      const b = req.body || {};
      const result = approvalAgent.distillRuleFromEmbedLedger(req.auth!, req.params.id, {
        name: typeof b.name === 'string' ? b.name : undefined,
        description: typeof b.description === 'string' ? b.description : undefined,
        priority: b.priority !== undefined ? Number(b.priority) : undefined,
        decision: typeof b.decision === 'string' ? (b.decision as PersonalApprovalDecision) : undefined,
        conditions: b.conditions && typeof b.conditions === 'object' ? (b.conditions as PersonalApprovalRuleConditions) : undefined,
        suggestedNote: typeof b.suggestedNote === 'string' ? b.suggestedNote : undefined,
      });
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('NOT_FOUND:')) {
        res.status(404).json({ error: err.message.slice('NOT_FOUND:'.length) });
        return;
      }
      if (err instanceof Error && /权限不足/.test(err.message)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'System',
          entityId: req.params.id,
          action: '越权从他人预审台账沉淀规则被拦截',
          detail: `${req.auth!.user.name} 尝试从他人预审台账 ${req.params.id} 沉淀规则，服务端返回 403。`,
          message: err.message,
        });
        return;
      }
      handleRouteError(err, res);
    }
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
