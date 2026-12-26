import express, { Router } from 'express';
import {
  ApprovalDelegationGrantStatus,
  ApprovalTargetKind,
  DelegatedApprovalActionDecision,
  EmbedPreReviewFeedbackAction,
  FenceChannel,
  PaymentEvidenceInputItem,
  PaymentEvidenceStatus,
  PersonalApprovalBatchDecideItemInput,
  PersonalApprovalDecision,
  PersonalApprovalRuleConditions,
} from '../../src/types/domain';
import { PersonalApprovalAgentService } from '../agents/personalApprovalAgent';
import type { UnifiedElectronicFence } from '../agents/unifiedElectronicFence';
import {
  evaluateEmployeeExpenseRules,
  evaluateExpensePaymentRules,
  type E9FormValidationReport,
} from '../agents/weaverE9FormRules';
import {
  applyFieldMappingToObject,
  buildExpenseRuleInputFromContext,
  buildPaymentRuleInputFromContext,
} from '../connectors/weaverE9SetupAssistant';
import { WeaverOaService } from '../connectors/weaverOaService';
import type { E9WorkbenchService } from '../connectors/e9WorkbenchService';
import { HAFlowDatabase } from '../db/database';
import { KnowledgeHubService } from '../knowledge/knowledgeService';
import { SecurityService } from '../security/auditAndRbac';
import { handleRouteError } from './integrationAndAnalyticsRoutes';

export function createPersonalApprovalRouter(deps: {
  security: SecurityService;
  approvalAgent: PersonalApprovalAgentService;
  electronicFence?: UnifiedElectronicFence;
  knowledge?: KnowledgeHubService;
  knowledgeEnabled?: boolean;
  db?: HAFlowDatabase;
  weaverOaService?: WeaverOaService;
  e9Workbench?: E9WorkbenchService;
}): Router {
  const router = Router();
  const { security, approvalAgent, electronicFence, knowledge, knowledgeEnabled, db, weaverOaService, e9Workbench } = deps;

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

      const rawSource = typeof b.sourceSystem === 'string' ? b.sourceSystem.trim() : '泛微OA';
      const isWeaverSource = /weaver|泛微|ecology|\be9\b/i.test(rawSource);
      const rawExternalId = typeof b.externalId === 'string' ? b.externalId.trim() : '';
      let resolvedProcessId = typeof b.processId === 'string' ? b.processId.trim() : '';
      let resolvedProcessName = typeof b.processName === 'string' ? b.processName.trim() : '';
      let resolvedFormId = typeof b.formId === 'string' ? b.formId.trim() : '';
      let resolvedIsBill = typeof b.isBill === 'string' ? b.isBill.trim() : '';
      let resolvedOaStatus = typeof b.oaStatus === 'string' ? b.oaStatus.trim() : '';
      let resolvedAmountYuan =
        b.amountYuan !== undefined && b.amountYuan !== null && b.amountYuan !== '' ? Number(b.amountYuan) : null;
      let resolvedAmountWan =
        b.amountWan !== undefined && b.amountWan !== null && b.amountWan !== '' ? Number(b.amountWan) : null;
      let resolvedEvidenceCount = b.evidenceCount !== undefined ? Number(b.evidenceCount) : 0;
      let resolvedEvidenceStatus: PaymentEvidenceStatus | undefined =
        typeof b.evidenceStatus === 'string' && b.evidenceStatus.trim()
          ? (b.evidenceStatus.trim() as PaymentEvidenceStatus)
          : undefined;
      let resolvedEvidenceItems: PaymentEvidenceInputItem[] | undefined = Array.isArray(b.evidenceItems)
        ? (b.evidenceItems as PaymentEvidenceInputItem[])
        : undefined;
      let rawFormFields: Record<string, unknown> =
        b.formFields && typeof b.formFields === 'object' && !Array.isArray(b.formFields)
          ? { ...(b.formFields as Record<string, unknown>) }
          : {};
      let autoEnrichedFromE9 = false;
      let probedAttachmentCount: number | undefined;
      let hasAccessibleAttachment: boolean | undefined;
      let verifiedAttachmentItems: Array<Awaited<ReturnType<NonNullable<typeof e9Workbench>['verifyAttachmentBufferOrLive']>>> = [];

      // Best-effort live enrichment from Weaver E9 when REST OpenAPI is already configured and caller sends a numeric requestId
      const shouldAutoEnrich =
        Boolean(weaverOaService) &&
        isWeaverSource &&
        /^\d{1,20}$/.test(rawExternalId) &&
        b.autoEnrichFromE9 !== false &&
        (!resolvedEvidenceStatus && !resolvedEvidenceItems) &&
        Boolean(weaverOaService?.getPublicConfigResponse().envStatus.restApiReady);

      if (shouldAutoEnrich && weaverOaService) {
        try {
          const selfIdentity = e9Workbench ? e9Workbench.resolveVerifiedSelfWeaverUserId(req.auth!) : null;
          if (e9Workbench && (!selfIdentity?.ok || !selfIdentity.e9UserId)) {
            throw new Error(selfIdentity?.reason || 'UNMAPPED_E9_IDENTITY');
          }
          const detailRes = await weaverOaService.getWorkflowRequest({
            requestId: rawExternalId,
            ...(selfIdentity?.e9UserId ? { userId: selfIdentity.e9UserId } : {}),
            actorId: req.auth!.user.id,
            actorName: req.auth!.user.name,
          });
          if (detailRes.ok && detailRes.workflow) {
            autoEnrichedFromE9 = true;
            const wf = detailRes.workflow;
            if (!resolvedProcessId && wf.workflowId) resolvedProcessId = wf.workflowId;
            if (!resolvedProcessName && wf.workflowName) resolvedProcessName = wf.workflowName;
            if (!resolvedFormId && wf.formId) resolvedFormId = wf.formId;
            if (!resolvedIsBill && wf.isBill) resolvedIsBill = wf.isBill;
            if (!resolvedOaStatus && wf.status) resolvedOaStatus = wf.status;
            if (Array.isArray(wf.mainTableFields)) {
              for (const f of wf.mainTableFields) {
                if (f.fieldName && rawFormFields[f.fieldName] === undefined && f.fieldValue !== '') {
                  rawFormFields[f.fieldName] = f.fieldValue;
                }
              }
            }
            const attRefs = Array.isArray(wf.attachments) ? wf.attachments : [];
            if (attRefs.length > 0) {
              const fileIds = attRefs.map((a) => a.fileId).filter(Boolean).slice(0, 12);
              const probeRes = await weaverOaService.probeAttachments({
                fileIds,
                actorId: req.auth!.user.id,
                actorName: req.auth!.user.name,
              });
              if (probeRes.ok && Array.isArray(probeRes.items)) {
                probedAttachmentCount = probeRes.items.filter((it) => it.status === 'accessible').length;
                hasAccessibleAttachment = probedAttachmentCount > 0;
                resolvedEvidenceCount = probeRes.items.filter((it) => it.status === 'accessible').length;
                resolvedEvidenceItems = probeRes.items.map((it) => {
                  const ref = attRefs.find((a) => a.fileId === it.fileId);
                  const isUnauthorized = Boolean(it.reason && /无权|未授权|403|401/.test(it.reason));
                  return {
                    id: it.fileId,
                    name: ref?.fileName || ref?.fieldLabel || `泛微附件 #${it.fileId}`,
                    category: ref?.fieldLabel || undefined,
                    url: it.status === 'accessible'
                      ? `/api/connectors/weaver-oa/attachments/${encodeURIComponent(it.fileId)}/download`
                      : null,
                    authorized: !isUnauthorized,
                    readStatus: it.status === 'accessible'
                      ? 'ok'
                      : isUnauthorized
                        ? 'unauthorized'
                        : it.status === 'missing'
                          ? 'failed'
                          : 'unknown',
                  };
                });
                if (probeRes.items.some((it) => it.status === 'accessible')) {
                  resolvedEvidenceStatus = 'available';
                } else if (probeRes.items.every((it) => it.status === 'missing')) {
                  resolvedEvidenceStatus = 'missing';
                } else {
                  resolvedEvidenceStatus = 'unknown';
                }
              }
              // Server-side content verification via verifyAttachmentBufferOrLive (invoice detection never trusts client flags!)
              if (e9Workbench) {
                const boundIds = attRefs.map((a) => a.fileId).filter(Boolean);
                const verifyTargets = attRefs
                  .filter((a) => Boolean(a.fileId))
                  .slice(0, 6);
                verifiedAttachmentItems = await Promise.all(
                  verifyTargets.map((ref) => {
                    const labelText = `${ref.fileName || ''} ${ref.fieldLabel || ''}`;
                    // Candidate classification ONLY — filename/field label never prove invoice authenticity;
                    // server-side analyzeInvoiceAuthenticity in verifyAttachmentBufferOrLive decides strictly from parsed content.
                    const category: 'invoice' | 'contract' | 'acceptance' | 'other' = /发票|invoice|税票|电子票/i.test(labelText)
                      ? 'invoice'
                      : /合同|agreement|contract/i.test(labelText)
                        ? 'contract'
                        : /验收|acceptance/i.test(labelText)
                          ? 'acceptance'
                          : 'other';
                    return e9Workbench.verifyAttachmentBufferOrLive({
                      auth: req.auth!,
                      requestId: rawExternalId,
                      fileId: ref.fileId,
                      fileName: ref.fileName || undefined,
                      fieldId: ref.fieldLabel || 'attachment',
                      boundFileIdsForRequest: boundIds,
                      category,
                    });
                  })
                );
              }
            }
          }
        } catch {
          // Strict Fail-Closed: leave evidenceStatus undefined/unknown when live pull fails
        }
      }

      // Include optional detailFields pushed by v2 host loader without clobbering main table values
      if (b.detailFields && typeof b.detailFields === 'object' && !Array.isArray(b.detailFields)) {
        rawFormFields.detailFields = b.detailFields;
      }

      // Apply saved Weaver E9 field mapping & locked published rules strictly:
      // 1. Prefer exact immutable locked published binding from e9Workbench when present.
      //    If an active binding exists (or kill-switch / gray-exclusion / unmapped identity blocks it),
      //    NEVER bypass it by falling back to legacy mappings!
      // 2. Otherwise fall back to exact workflowId match in legacy mapping table.
      // 3. NEVER silently fall back to formId! Same formId only produces reuseRecommendation;
      //    legacy fallback is allowed ONLY when caller explicitly sends legacyMode: true.
      const allowLegacyFormFallback = b.legacyMode === true;
      const lockedManifest = e9Workbench && resolvedProcessId
        ? e9Workbench.resolveRuntimeManifest({
            auth: req.auth!,
            workflowId: resolvedProcessId,
            nodeId: typeof b.nodeId === 'string' ? b.nodeId : undefined,
            formId: resolvedFormId || undefined,
          })
        : null;
      const lockedBundle =
        e9Workbench && resolvedProcessId && lockedManifest?.allowed
          ? e9Workbench.getLockedExecutionBundle(resolvedProcessId, req.auth!)
          : null;
      const hasWorkbenchBinding = Boolean(
        e9Workbench && resolvedProcessId && (lockedBundle || lockedManifest?.bindingMode === 'blocked' || lockedManifest?.bindingMode === 'kill_switch' || lockedManifest?.bindingMode === 'gray_excluded')
      );

      const exactMapping = !hasWorkbenchBinding && db && resolvedProcessId ? db.getWeaverFieldMapping(resolvedProcessId) : null;
      const formCandidateMapping =
        !hasWorkbenchBinding && !exactMapping && db && resolvedFormId
          ? db.findWeaverFieldMappingByFormId(resolvedFormId, resolvedIsBill || undefined)
          : null;
      const formFallbackMapping = allowLegacyFormFallback ? formCandidateMapping : null;
      const savedMapping = exactMapping || formFallbackMapping;

      const bindingMode: 'locked_published' | 'legacy_exact' | 'legacy_form_fallback' | 'blocked' | 'gray_excluded' | 'kill_switch' | 'unconfigured' =
        lockedBundle
          ? 'locked_published'
          : lockedManifest?.bindingMode === 'kill_switch'
            ? 'kill_switch'
            : lockedManifest?.bindingMode === 'gray_excluded'
              ? 'gray_excluded'
              : lockedManifest?.bindingMode === 'blocked'
                ? 'blocked'
                : exactMapping
                  ? 'legacy_exact'
                  : formFallbackMapping
                    ? 'legacy_form_fallback'
                    : 'unconfigured';
      const mappingMatchedBy: 'workflow_id' | 'form_id_fallback' | null = lockedBundle
        ? 'workflow_id'
        : exactMapping
          ? 'workflow_id'
          : formFallbackMapping
            ? 'form_id_fallback'
            : null;
      const reuseRecommendation =
        !lockedBundle && !savedMapping && formCandidateMapping
          ? {
              sourceWorkflowId: formCandidateMapping.workflowId,
              sourceWorkflowName: formCandidateMapping.workflowName,
              formId: formCandidateMapping.formId || resolvedFormId,
              reason: `发现同表单（formId=${resolvedFormId}）历史配置，仅推荐克隆复用；运行时默认不自动套用。`,
            }
          : lockedManifest?.reuseRecommendation || null;

      // Apply either the exact immutable locked fieldMap OR legacy savedMapping
      const effectiveMappingForExtract = lockedBundle
        ? {
            workflowId: lockedBundle.binding.workflowId,
            workflowName: resolvedProcessName || lockedBundle.binding.workflowId,
            processCode: `e9.process.${lockedBundle.binding.workflowId}`,
            formKind: lockedBundle.formKind,
            fieldMap: lockedBundle.fieldMap,
            detailTables: lockedBundle.detailTables,
            attachmentFieldIds: lockedBundle.attachmentFieldIds,
            remarkFieldId: lockedBundle.remarkFieldId,
            formId: resolvedFormId,
            isBill: resolvedIsBill,
            clonedFromWorkflowId: '',
            updatedBy: lockedBundle.binding.publishedBy,
            updatedAt: lockedBundle.binding.publishedAt,
          }
        : savedMapping;
      const mappedFields = lockedBundle && e9Workbench
        ? e9Workbench.extractAuthorizedMappedFields({
            workflowId: resolvedProcessId,
            nodeId: typeof b.nodeId === 'string' ? b.nodeId : undefined,
            rawFields: rawFormFields,
            fieldMap: lockedBundle.fieldMap,
            allowSemanticKeys: false,
          }).mappedFields
        : applyFieldMappingToObject(rawFormFields, effectiveMappingForExtract);
      if (!lockedBundle && resolvedAmountYuan === null && mappedFields.amount !== undefined) {
        const parsedAmt = Number(String(mappedFields.amount).replace(/[,，￥¥元\s]/g, ''));
        if (Number.isFinite(parsedAmt)) {
          resolvedAmountYuan = parsedAmt;
          if (resolvedAmountWan === null) resolvedAmountWan = Number((parsedAmt / 10000).toFixed(4));
        }
      }

      // Determine & run deterministic E9 form validation rules
      const explicitFormKind =
        b.formKind === 'employee_expense' || b.formKind === 'expense_payment' ? b.formKind : null;
      const mappedFormKind =
        savedMapping?.formKind === 'employee_expense' || savedMapping?.formKind === 'expense_payment'
          ? savedMapping.formKind
          : null;
      const inferredFormKind =
        explicitFormKind ||
        mappedFormKind ||
        (b.paymentReviewMode ? 'expense_payment' : null) ||
        (/员工通用费用报销|费用报销/.test(`${resolvedProcessName} ${title}`) ? 'employee_expense' : null) ||
        (/费用款项支付|付款申请|对公付款/.test(`${resolvedProcessName} ${title}`) ? 'expense_payment' : null);

      // Defense in depth: strip any node-level hidden fields on legacy paths too
      if (!lockedBundle && e9Workbench && resolvedProcessId && typeof b.nodeId === 'string' && b.nodeId.trim()) {
        const nodeHidden = e9Workbench.getNodeHiddenFieldIds(resolvedProcessId, b.nodeId.trim());
        for (const hKey of nodeHidden) {
          delete mappedFields[hKey];
        }
      }

      const isDryRun = b.dryRun === true;
      // CRITICAL SECURITY GUARD:
      // 1. Accessible attachment count (e.g. readable contract PDF) MUST NEVER satisfy invoice verification!
      // 2. Client-supplied b.hasVerifiedInvoice === true MUST NEVER be trusted!
      // 3. Only server-side verifyAttachmentBufferOrLive + hasVerifiedInvoiceFromAttachments may return true.
      const serverVerifiedInvoice: boolean | undefined =
        e9Workbench && verifiedAttachmentItems.length > 0
          ? (() => {
              const resolved = e9Workbench.resolveVerifiedInvoiceStatus(verifiedAttachmentItems);
              if (resolved !== undefined) return resolved;
              return b.hasVerifiedInvoice === false ? false : undefined;
            })()
          : b.hasVerifiedInvoice === false
            ? false
            : undefined;

      let formValidationReport: E9FormValidationReport | undefined;
      if (lockedBundle && e9Workbench) {
        // Formal pre-review executes the EXACT immutable locked rule bundle using the SINGLE shared evaluator!
        const sharedEval = e9Workbench.evaluateWithRuleBundle({
          formKind: lockedBundle.formKind,
          rules: lockedBundle.rules,
          fieldSpecs: lockedBundle.fieldSpecs,
          rawFields: mappedFields,
          amountYuan: resolvedAmountYuan,
          paperAttachmentCount: probedAttachmentCount,
          hasVerifiedInvoice: serverVerifiedInvoice,
          nodeId: typeof b.nodeId === 'string' ? b.nodeId : undefined,
        });
        formValidationReport = sharedEval.report;
        // Authoritatively sync converted amount (e.g., 6 wan -> 60000 yuan) for downstream evaluation & ROI ledger.
        const hasAmtUnitWarn = sharedEval.unitWarnings.some(
          (w) => w.code === 'UNIT_CHECK_AMOUNT' || w.code === 'UNIT_CHECK_CURRENTPAYMENTYUAN'
        );
        if (hasAmtUnitWarn) {
          resolvedAmountYuan = null;
          resolvedAmountWan = null;
        } else {
          const normAmt = sharedEval.normalizedFields.currentPaymentYuan ?? sharedEval.normalizedFields.amount;
          if (typeof normAmt === 'number' && Number.isFinite(normAmt)) {
            resolvedAmountYuan = normAmt;
            resolvedAmountWan = Number((normAmt / 10000).toFixed(4));
          }
        }
      } else if (bindingMode === 'blocked' || bindingMode === 'kill_switch' || bindingMode === 'gray_excluded') {
        // Fail-closed: surface blocking reason clearly instead of falling back to legacy rules
        formValidationReport = {
          formKind: 'expense_payment',
          overallStatus: 'unverified',
          summary: lockedManifest?.reason || '当前流程运行配置已停用、被拦截或不在灰度范围内（Fail-Closed）。',
          findings: [
            {
              code: `WORKBENCH_${bindingMode.toUpperCase()}`,
              label: '运行配置访问门禁',
              status: 'unverified',
              detail: lockedManifest?.reason || '未授权下发已发布规则快照，已拒绝回退至旧版规则。',
            },
          ],
        };
      } else if (inferredFormKind === 'expense_payment') {
        const ruleInput = buildPaymentRuleInputFromContext({
          fields: mappedFields,
          amountYuan: resolvedAmountYuan,
          invoiceCount: undefined,
          hasVerifiedInvoice: serverVerifiedInvoice,
        });
        const hasSignalData =
          ruleInput.paymentType !== undefined ||
          ruleInput.hasContract !== undefined ||
          ruleInput.contractAmountYuan !== undefined ||
          ruleInput.bankAccount !== undefined ||
          ruleInput.paymentRemark !== undefined ||
          ruleInput.isOutsourcing !== undefined;
        if (hasSignalData || explicitFormKind || mappedFormKind) {
          formValidationReport = evaluateExpensePaymentRules(ruleInput);
        }
      } else if (inferredFormKind === 'employee_expense') {
        const ruleInput = buildExpenseRuleInputFromContext({
          fields: mappedFields,
          paperAttachmentCount: probedAttachmentCount,
        });
        const hasSignalData =
          ruleInput.withinStandard !== undefined ||
          ruleInput.hasPettyCash !== undefined ||
          ruleInput.linkedRequests !== undefined ||
          (ruleInput.invoiceRows && ruleInput.invoiceRows.length > 0);
        if (hasSignalData || explicitFormKind || mappedFormKind) {
          formValidationReport = evaluateEmployeeExpenseRules(ruleInput);
        }
      }

      const result = await approvalAgent.evaluateExternalItem(
        req.auth!,
        {
          externalId: rawExternalId || undefined,
          title,
          detailText,
          sourceSystem: rawSource || '泛微OA',
          processId: resolvedProcessId || undefined,
          processName: resolvedProcessName || undefined,
          formName: typeof b.formName === 'string' ? b.formName : undefined,
          applicant: typeof b.applicant === 'string' ? b.applicant : undefined,
          ownerName: typeof b.ownerName === 'string' ? b.ownerName : undefined,
          amountWan: resolvedAmountWan,
          amountYuan: resolvedAmountYuan,
          priority: b.priority,
          evidenceCount: resolvedEvidenceCount,
          evidenceStatus: resolvedEvidenceStatus,
          evidenceItems: resolvedEvidenceItems,
          contactOwner: typeof b.contactOwner === 'string' ? b.contactOwner : undefined,
          returnUrl: typeof b.returnUrl === 'string' ? b.returnUrl : undefined,
          oaStatus: resolvedOaStatus || undefined,
          paymentReviewMode: Boolean(b.paymentReviewMode),
          isOverdue: Boolean(b.isOverdue),
          formFields: Object.keys(mappedFields).length > 0 ? mappedFields : undefined,
          useAi: Boolean(b.useAi),
          persistLedger: !isDryRun,
        },
        knowledgeRefs
      );

      // Monotonic safety guard: deterministic missing/warning/unverified findings CANNOT be downgraded to suggest_approve
      if (
        formValidationReport &&
        formValidationReport.overallStatus !== 'pass' &&
        result.item.decision === 'suggest_approve'
      ) {
        result.item.decision = 'must_review';
        result.item.reason = `规则核验存在待确认或风险项（${formValidationReport.summary}），已按安全护栏禁止降级为建议通过。`;
      }

      res.json({
        ...result,
        bindingMode,
        dryRun: isDryRun,
        ledgerWritten: !isDryRun,
        ...(lockedBundle
          ? {
              activeProcessVersion: lockedBundle.binding.processVersion,
              activeRuleVersion: lockedBundle.binding.ruleVersion,
              activeSnapshotId: lockedBundle.binding.snapshotId,
            }
          : {}),
        ...(reuseRecommendation ? { reuseRecommendation } : {}),
        ...(formValidationReport ? { formValidationReport } : {}),
        ...(lockedBundle
          ? {
              appliedFieldMapping: {
                workflowId: lockedBundle.binding.workflowId,
                workflowName: resolvedProcessName || lockedBundle.binding.workflowId,
                formKind: lockedBundle.formKind,
                formId: resolvedFormId || undefined,
                matchedBy: 'workflow_id' as const,
                mappedFieldCount: Object.keys(lockedBundle.fieldMap).length,
              },
            }
          : savedMapping
            ? {
                appliedFieldMapping: {
                  workflowId: savedMapping.workflowId,
                  workflowName: savedMapping.workflowName,
                  formKind: savedMapping.formKind,
                  formId: savedMapping.formId || undefined,
                  matchedBy: mappingMatchedBy || 'workflow_id',
                  mappedFieldCount: Object.keys(savedMapping.fieldMap).length,
                },
              }
            : {}),
        ...(autoEnrichedFromE9 ? { autoEnrichedFromE9: true } : {}),
        ...(hasAccessibleAttachment === true && serverVerifiedInvoice === undefined
          ? { invoiceVerificationNote: '已检测到可读附件，但未通过发票内容核验；可读合同或通用附件不会满足发票规则。' }
          : {}),
      });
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

  // ---- Phase 2: Formal Approval Delegation Grants & Unified Electronic Fence Logs ----
  router.get('/approval-agent/delegation-grants', security.requireAuth, (req, res) => {
    try {
      if (!electronicFence) { res.status(503).json({ error: '电子围栏服务未就绪' }); return; }
      const scope: 'self' | 'enterprise' = String(req.query?.scope || 'self') === 'enterprise' ? 'enterprise' : 'self';
      const rawStatus = String(req.query?.status || '').trim();
      const status: ApprovalDelegationGrantStatus | undefined =
        rawStatus === 'active' || rawStatus === 'revoked' || rawStatus === 'expired' || rawStatus === 'suspended'
          ? rawStatus
          : undefined;
      res.json({ grants: electronicFence.listGrants(req.auth!, { scope, status }) });
    } catch (err) { handleRouteError(err, res); }
  });

  router.post('/approval-agent/delegation-grants', security.requireAuth, (req, res) => {
    try {
      if (!electronicFence) { res.status(503).json({ error: '电子围栏服务未就绪' }); return; }
      const b = (req.body || {}) as Record<string, unknown>;
      const grant = electronicFence.createGrant(req.auth!, {
        grantName: String(b.grantName || ''),
        agentId: typeof b.agentId === 'string' ? b.agentId : undefined,
        allowedTargetKinds: (Array.isArray(b.allowedTargetKinds) ? b.allowedTargetKinds : []) as ApprovalTargetKind[],
        allowedSystemKeys: Array.isArray(b.allowedSystemKeys) ? (b.allowedSystemKeys as string[]) : undefined,
        allowedProcessCodes: Array.isArray(b.allowedProcessCodes) ? (b.allowedProcessCodes as string[]) : undefined,
        allowedDecisions: Array.isArray(b.allowedDecisions) ? (b.allowedDecisions as DelegatedApprovalActionDecision[]) : undefined,
        maxAmountWan: Number(b.maxAmountWan),
        maxDailyActions: b.maxDailyActions !== undefined ? Number(b.maxDailyActions) : undefined,
        maxDailyAmountWan: b.maxDailyAmountWan !== undefined ? Number(b.maxDailyAmountWan) : undefined,
        requireEvidenceCount: b.requireEvidenceCount !== undefined ? Number(b.requireEvidenceCount) : undefined,
        minConfidence: b.minConfidence !== undefined ? Number(b.minConfidence) : undefined,
        requireZeroRiskFlags: b.requireZeroRiskFlags !== undefined ? Boolean(b.requireZeroRiskFlags) : true,
        validFrom: typeof b.validFrom === 'string' ? b.validFrom : undefined,
        validUntil: String(b.validUntil || ''),
      });
      res.status(201).json({ grant });
    } catch (err) { handleRouteError(err, res); }
  });

  router.post('/approval-agent/delegation-grants/:id/revoke', security.requireAuth, (req, res) => {
    try {
      if (!electronicFence) { res.status(503).json({ error: '电子围栏服务未就绪' }); return; }
      const grant = electronicFence.revokeGrant(
        req.auth!,
        req.params.id,
        typeof req.body?.reason === 'string' ? req.body.reason : undefined
      );
      res.json({ grant });
    } catch (err) { handleRouteError(err, res); }
  });

  router.post('/approval-agent/delegated-execute', security.requireAuth, async (req, res) => {
    try {
      const b = (req.body || {}) as Record<string, unknown>;
      const result = await approvalAgent.executeDelegatedApprovals(req.auth!, {
        grantId: String(b.grantId || ''),
        items: (Array.isArray(b.items) ? b.items : []) as Parameters<
          PersonalApprovalAgentService['executeDelegatedApprovals']
        >[1]['items'],
      });
      res.json(result);
    } catch (err) { handleRouteError(err, res); }
  });

  router.get('/approval-agent/delegated-executions', security.requireAuth, (req, res) => {
    try {
      if (!electronicFence) { res.status(503).json({ error: '电子围栏服务未就绪' }); return; }
      const scope: 'self' | 'enterprise' = String(req.query?.scope || 'self') === 'enterprise' ? 'enterprise' : 'self';
      const grantId = typeof req.query?.grantId === 'string' && req.query.grantId.trim() ? req.query.grantId.trim() : undefined;
      const limit = req.query?.limit !== undefined ? Number(req.query.limit) : undefined;
      res.json({ executions: electronicFence.getDelegatedExecutions(req.auth!, { scope, grantId, limit }) });
    } catch (err) { handleRouteError(err, res); }
  });

  router.get('/approval-agent/fence-logs', security.requireAuth, (req, res) => {
    try {
      if (!electronicFence) { res.status(503).json({ error: '电子围栏服务未就绪' }); return; }
      const scope: 'self' | 'enterprise' = String(req.query?.scope || 'self') === 'enterprise' ? 'enterprise' : 'self';
      const grantId = typeof req.query?.grantId === 'string' && req.query.grantId.trim() ? req.query.grantId.trim() : undefined;
      const rawCh = String(req.query?.channel || '').trim();
      const channel: FenceChannel | undefined =
        rawCh === 'capability_bus' ||
        rawCh === 'delegated_approval' ||
        rawCh === 'mcp_rpc' ||
        rawCh === 'dag_runtime' ||
        rawCh === 'goal_agent' ||
        rawCh === 'weaver_e9'
          ? rawCh
          : undefined;
      const limit = req.query?.limit !== undefined ? Number(req.query.limit) : undefined;
      res.json({ logs: electronicFence.getRecentDecisionLogs(req.auth!, { scope, grantId, channel, limit }) });
    } catch (err) { handleRouteError(err, res); }
  });

  return router;
}
