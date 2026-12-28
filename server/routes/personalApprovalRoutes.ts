import express, { Router } from 'express';
import {
  ApprovalDelegationGrantStatus,
  ApprovalTargetKind,
  DelegatedApprovalActionDecision,
  E9AmountUnit,
  E9DataSourceConflictItem,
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
import {
  buildInvoiceEvidenceFindings,
  computeE9DecisionSnapshotV2,
  isDocumentTerminalOrReadonly,
  normalizeAmountToYuan,
  validateLiveRequestIdentity,
  type E9AttachmentCheckSummary,
  type E9WorkbenchService,
} from '../connectors/e9WorkbenchService';
import { computeE9PageBaselineHash, type E9PageBaselinePayload } from '../connectors/e9LoaderContract';
import { HAFlowDatabase } from '../db/database';
import { KnowledgeHubService } from '../knowledge/knowledgeService';
import { SecurityService } from '../security/auditAndRbac';
import { handleRouteError } from './integrationAndAnalyticsRoutes';

function parseBooleanLikeForConflict(raw: unknown): boolean | null {
  if (typeof raw === 'boolean') return raw;
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;
  if (['true', '1', 'yes', 'y', '是', '有', '含'].includes(s)) return true;
  if (['false', '0', 'no', 'n', '否', '无', '不含'].includes(s)) return false;
  return null;
}

function detectPageVsRestConflicts(params: {
  clientRawFields: Record<string, unknown>;
  clientAmountYuan: number | null;
  clientAmountWan: number | null;
  serverNormalizedFields: Record<string, unknown>;
  serverAmountYuan: number | null;
  fieldMap: Record<string, string>;
  fieldSpecs: Record<string, Record<string, unknown>>;
  hiddenFieldIds: Set<string>;
}): E9DataSourceConflictItem[] {
  const conflicts: E9DataSourceConflictItem[] = [];
  const {
    clientRawFields,
    clientAmountYuan,
    clientAmountWan,
    serverNormalizedFields,
    serverAmountYuan,
    fieldMap,
    fieldSpecs,
    hiddenFieldIds,
  } = params;

  const isHiddenSemantic = (semKey: string): boolean => {
    if (hiddenFieldIds.has(semKey)) return true;
    const phys = String(fieldMap[semKey] || '').trim();
    return Boolean(phys && hiddenFieldIds.has(phys));
  };

  // Build candidate page semantic values strictly for conflict detection (never used to pass rules!)
  const pageSem: Record<string, unknown> = {};
  const physToSem = new Map<string, string[]>();
  for (const [sem, physRaw] of Object.entries(fieldMap || {})) {
    const phys = String(physRaw || '').trim();
    if (!phys) continue;
    const list = physToSem.get(phys) || [];
    list.push(sem);
    physToSem.set(phys, list);
  }
  for (const [k, v] of Object.entries(clientRawFields || {})) {
    if (v === undefined || v === null || String(v).trim() === '') continue;
    if (hiddenFieldIds.has(k)) continue;
    const mapped = physToSem.get(k);
    if (mapped && mapped.length > 0) {
      for (const sem of mapped) {
        if (!isHiddenSemantic(sem)) pageSem[sem] = v;
      }
    } else if (!isHiddenSemantic(k)) {
      pageSem[k] = v;
    }
  }

  const pushConflict = (item: E9DataSourceConflictItem) => {
    if (!conflicts.some((c) => c.field === item.field)) {
      conflicts.push(item);
    }
  };

  // 1. Numeric critical fields (amount / currentPaymentYuan / contractAmountYuan / historicalPaidYuan)
  // Compare exact integer fen (Math.round(val * 100)) so 80000.01 vs 80000.00 is caught,
  // and flag conflict when one side parses as numeric while the other is non-empty unparseable (e.g. "待确认").
  const checkNumeric = (
    fieldKey: string,
    label: string,
    pageRaw: unknown,
    serverRaw: unknown,
    unit: E9AmountUnit | 'unknown'
  ) => {
    if (isHiddenSemantic(fieldKey)) return;
    const hasPage = pageRaw !== undefined && pageRaw !== null && String(pageRaw).trim() !== '';
    const hasServer = serverRaw !== undefined && serverRaw !== null && String(serverRaw).trim() !== '';
    if (!hasPage || !hasServer) return;
    const pNorm = normalizeAmountToYuan(pageRaw, unit);
    const sNorm = typeof serverRaw === 'number' ? { value: serverRaw } : normalizeAmountToYuan(serverRaw, unit);
    if (pNorm.value === null && sNorm.value === null) return;
    if (pNorm.value === null || sNorm.value === null) {
      pushConflict({
        field: fieldKey,
        label,
        pageValue: pNorm.value ?? String(pageRaw).trim(),
        serverValue: sNorm.value ?? String(serverRaw).trim(),
        reason: `页面${label}（${String(pageRaw).trim()}）与服务端 REST 返回（${sNorm.value ?? String(serverRaw).trim()}）不一致或无法解析。`,
      });
      return;
    }
    const pFen = Math.round(pNorm.value * 100);
    const sFen = Math.round(sNorm.value * 100);
    if (pFen !== sFen) {
      pushConflict({
        field: fieldKey,
        label,
        pageValue: pFen / 100,
        serverValue: sFen / 100,
        reason: `页面${label}（${pFen / 100}）与服务端 REST 返回（${sFen / 100}）不一致。`,
      });
    }
  };

  const amountUnit = ((fieldSpecs.amount?.unit || fieldSpecs.currentPaymentYuan?.unit || 'yuan') as E9AmountUnit | 'unknown');
  const pageAmtRaw =
    pageSem.currentPaymentYuan ??
    pageSem.amount ??
    (clientAmountYuan !== null && Number.isFinite(clientAmountYuan) ? clientAmountYuan : undefined) ??
    (clientAmountWan !== null && Number.isFinite(clientAmountWan) ? clientAmountWan * 10000 : undefined);
  const pageAmtUnit: E9AmountUnit | 'unknown' =
    pageSem.currentPaymentYuan !== undefined || pageSem.amount !== undefined
      ? amountUnit
      : 'yuan';
  const srvAmtVal =
    typeof serverNormalizedFields.currentPaymentYuan === 'number'
      ? serverNormalizedFields.currentPaymentYuan
      : typeof serverNormalizedFields.amount === 'number'
        ? serverNormalizedFields.amount
        : serverAmountYuan;
  if (srvAmtVal !== null && srvAmtVal !== undefined && pageAmtRaw !== undefined) {
    checkNumeric('amount', '本次付款/申请金额（元）', pageAmtRaw, srvAmtVal, pageAmtUnit);
  }
  checkNumeric(
    'contractAmountYuan',
    '合同总金额（元）',
    pageSem.contractAmountYuan,
    serverNormalizedFields.contractAmountYuan,
    (fieldSpecs.contractAmountYuan?.unit as E9AmountUnit | 'unknown') || 'yuan'
  );
  checkNumeric(
    'historicalPaidYuan',
    '历史已付金额（元）',
    pageSem.historicalPaidYuan,
    serverNormalizedFields.historicalPaidYuan,
    (fieldSpecs.historicalPaidYuan?.unit as E9AmountUnit | 'unknown') || 'yuan'
  );

  // 2. Boolean critical flags
  for (const [key, label] of [
    ['hasContract', '是否有合同'],
    ['isOutsourcing', '是否外包'],
  ] as const) {
    if (isHiddenSemantic(key)) continue;
    const pBool = parseBooleanLikeForConflict(pageSem[key]);
    const sBool = parseBooleanLikeForConflict(serverNormalizedFields[key]);
    if (pBool !== null && sBool !== null && pBool !== sBool) {
      pushConflict({
        field: key,
        label,
        pageValue: pBool,
        serverValue: sBool,
        reason: `页面${label}（${pBool ? '是' : '否'}）与服务端 REST 返回（${sBool ? '是' : '否'}）不一致。`,
      });
    }
  }

  // 3. Identity / contract / bank / paymentType string fields
  for (const [key, label, compact] of [
    ['contractNo', '合同编号', true],
    ['bankAccount', '收款银行账号', true],
    ['payeeName', '收款方名称', false],
    ['vendorName', '供应商名称', false],
    ['paymentType', '付款类型', false],
  ] as const) {
    if (isHiddenSemantic(key)) continue;
    const rawP = pageSem[key];
    const rawS = serverNormalizedFields[key];
    if (rawP === undefined || rawP === null || rawS === undefined || rawS === null) continue;
    const pStr = String(rawP).trim();
    const sStr = String(rawS).trim();
    if (!pStr || !sStr) continue;
    const cmpP = compact ? pStr.replace(/[\s\-_]/g, '') : pStr;
    const cmpS = compact ? sStr.replace(/[\s\-_]/g, '') : sStr;
    if (cmpP !== cmpS) {
      pushConflict({
        field: key,
        label,
        pageValue: pStr,
        serverValue: sStr,
        reason: `页面${label}（${pStr}）与服务端 REST 返回（${sStr}）不一致。`,
      });
    }
  }

  return conflicts;
}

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
      const clientAmountYuan =
        b.amountYuan !== undefined && b.amountYuan !== null && b.amountYuan !== '' ? Number(b.amountYuan) : null;
      const clientAmountWan =
        b.amountWan !== undefined && b.amountWan !== null && b.amountWan !== '' ? Number(b.amountWan) : null;
      let resolvedAmountYuan = clientAmountYuan;
      let resolvedAmountWan = clientAmountWan;
      let resolvedEvidenceCount = b.evidenceCount !== undefined ? Number(b.evidenceCount) : 0;
      let resolvedEvidenceStatus: PaymentEvidenceStatus | undefined =
        typeof b.evidenceStatus === 'string' && b.evidenceStatus.trim()
          ? (b.evidenceStatus.trim() as PaymentEvidenceStatus)
          : undefined;
      let resolvedEvidenceItems: PaymentEvidenceInputItem[] | undefined = Array.isArray(b.evidenceItems)
        ? (b.evidenceItems as PaymentEvidenceInputItem[])
        : undefined;
      const clientRawFormFields: Record<string, unknown> =
        b.formFields && typeof b.formFields === 'object' && !Array.isArray(b.formFields)
          ? { ...(b.formFields as Record<string, unknown>) }
          : {};
      const serverRestRawFields: Record<string, unknown> = {};
      const clientNodeId = typeof b.nodeId === 'string' ? b.nodeId.trim() : '';
      const clientProcessId = resolvedProcessId;
      const clientFormId = resolvedFormId;
      let serverLiveRequestId = '';
      let serverLiveNodeId = '';
      let serverLiveWorkflowId = '';
      let serverLiveFormId = '';
      let serverLiveOaStatus = '';
      let resolvedSelfE9UserId = '';
      let autoEnrichedFromE9 = false;
      let bindingMismatchCode: 'REQUEST_ID_MISMATCH' | 'WORKFLOW_REQUEST_MISMATCH' | 'FORM_REQUEST_MISMATCH' | null = null;
      let bindingMismatchMessage: string | undefined;
      let rawAttRefs: Array<{
        fileId: string;
        fileName?: string;
        fieldName?: string;
        fieldLabel?: string;
        source?: string;
        tableName?: string;
        rowIndex?: number;
      }> = [];
      let allowedAttRefsForSnapshot: typeof rawAttRefs = [];
      let blockedHiddenAttachmentCount = 0;
      let probedAttachmentCount: number | undefined;
      let hasAccessibleAttachment: boolean | undefined;
      let verifiedAttachmentItems: Array<Awaited<ReturnType<NonNullable<typeof e9Workbench>['verifyAttachmentBufferOrLive']>>> = [];
      let preReviewAttachmentCheck: E9AttachmentCheckSummary | undefined;
      const clientPageBaseline =
        b.pageBaseline && typeof b.pageBaseline === 'object' && !Array.isArray(b.pageBaseline)
          ? (b.pageBaseline as E9PageBaselinePayload)
          : undefined;
      const clientPageBaselineHash =
        typeof b.pageBaselineHash === 'string' && b.pageBaselineHash.trim()
          ? b.pageBaselineHash.trim()
          : clientPageBaseline
            ? computeE9PageBaselineHash(clientPageBaseline)
            : '';
      const serverComputedPageBaselineHash = clientPageBaseline
        ? computeE9PageBaselineHash(clientPageBaseline)
        : clientPageBaselineHash;

      // PHASE 1: Fetch authoritative live E9 document metadata & raw attachment references ONLY.
      // CRITICAL (P0-4): NEVER call probeAttachments or download/verify attachments before
      // validating request/workflow/form binding and resolving node-level field/attachment permissions!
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
          if (selfIdentity?.e9UserId) {
            resolvedSelfE9UserId = String(selfIdentity.e9UserId).trim();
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
            serverLiveRequestId = String(wf.requestId || '').trim();
            serverLiveWorkflowId = String(wf.workflowId || '').trim();
            serverLiveFormId = String(wf.formId || '').trim();
            serverLiveOaStatus = String(wf.status || '').trim();
            // P0-2: Enforce strict requestId / workflowId / formId binding via the single shared validator!
            const identityCheck = validateLiveRequestIdentity({
              expectedRequestId: rawExternalId,
              actualRequestId: serverLiveRequestId,
              expectedWorkflowId: clientProcessId || undefined,
              actualWorkflowId: serverLiveWorkflowId,
              expectedFormId: clientFormId || undefined,
              actualFormId: serverLiveFormId,
            });
            if (!identityCheck.ok) {
              bindingMismatchCode = identityCheck.code as
                | 'REQUEST_ID_MISMATCH'
                | 'WORKFLOW_REQUEST_MISMATCH'
                | 'FORM_REQUEST_MISMATCH';
              bindingMismatchMessage = identityCheck.reason;
            } else {
              if (!resolvedProcessId && serverLiveWorkflowId) resolvedProcessId = serverLiveWorkflowId;
              if (!resolvedProcessName && wf.workflowName) resolvedProcessName = wf.workflowName;
              if (!resolvedFormId && serverLiveFormId) resolvedFormId = serverLiveFormId;
              if (!resolvedIsBill && wf.isBill) resolvedIsBill = wf.isBill;
              if (serverLiveOaStatus) resolvedOaStatus = serverLiveOaStatus;
              if (wf.currentNodeId) serverLiveNodeId = String(wf.currentNodeId).trim();
              if (Array.isArray(wf.mainTableFields)) {
                for (const f of wf.mainTableFields) {
                  if (f.fieldName && f.fieldValue !== '') {
                    serverRestRawFields[f.fieldName] = f.fieldValue;
                  }
                }
              }
              rawAttRefs = Array.isArray(wf.attachments) ? wf.attachments : [];
            }
          }
        } catch {
          // Strict Fail-Closed: leave evidenceStatus undefined/unknown when live pull fails
        }
      }

      // Keep authoritative server REST fields strictly separated from client page fields!
      // When live E9 enrichment succeeded, NEVER let client formFields overwrite or mask REST values.
      const authoritativeRawFields: Record<string, unknown> = bindingMismatchCode
        ? {}
        : autoEnrichedFromE9
          ? { ...serverRestRawFields }
          : { ...clientRawFormFields };
      if (!bindingMismatchCode && b.detailFields && typeof b.detailFields === 'object' && !Array.isArray(b.detailFields)) {
        authoritativeRawFields.detailFields = b.detailFields;
      }

      // AUTHORITATIVE NODE RESOLUTION (P0-1):
      // When live E9 enrichment succeeded, resolve currentNodeId ONLY from the real E9 document.
      // Never allow client b.nodeId to unlock hidden fields when serverLiveNodeId is missing or differs!
      const authoritativeNodeId: string | undefined = autoEnrichedFromE9
        ? (serverLiveNodeId || undefined)
        : (clientNodeId || undefined);
      const extraHiddenNodeIds: string[] =
        autoEnrichedFromE9 && clientNodeId && serverLiveNodeId && clientNodeId !== serverLiveNodeId
          ? [clientNodeId]
          : [];
      const nodeIdMismatchWarning =
        extraHiddenNodeIds.length > 0
          ? `页面上报节点（${clientNodeId}）与泛微 E9 实机当前节点（${serverLiveNodeId}）不一致，已按并集严格拦截受限字段。`
          : undefined;

      // Apply saved Weaver E9 field mapping & locked published rules strictly (skip when binding mismatched!)
      const allowLegacyFormFallback = b.legacyMode === true;
      const lockedManifest = !bindingMismatchCode && e9Workbench && resolvedProcessId
        ? e9Workbench.resolveRuntimeManifest({
            auth: req.auth!,
            workflowId: resolvedProcessId,
            nodeId: authoritativeNodeId,
            formId: resolvedFormId || undefined,
          })
        : null;
      const lockedBundle =
        !bindingMismatchCode && e9Workbench && resolvedProcessId && lockedManifest?.allowed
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
      let nodePermissionConfirmed = true;
      let nodeResolutionNote: string | undefined;
      let effectiveNodeHiddenIds = new Set<string>();
      const lockedExtract = lockedBundle && e9Workbench
        ? e9Workbench.extractAuthorizedMappedFields({
            workflowId: resolvedProcessId,
            nodeId: authoritativeNodeId,
            extraHiddenNodeIds,
            rawFields: authoritativeRawFields,
            fieldMap: lockedBundle.fieldMap,
            allowSemanticKeys: false,
          })
        : null;
      if (lockedExtract) {
        nodePermissionConfirmed = lockedExtract.nodePermissionConfirmed;
        nodeResolutionNote = lockedExtract.nodeResolutionNote;
        effectiveNodeHiddenIds = e9Workbench!.resolveNodeFieldPolicy(resolvedProcessId, authoritativeNodeId, {
          extraNodeIds: extraHiddenNodeIds,
        }).hiddenFieldIds;
      }
      const mappedFields = lockedExtract
        ? lockedExtract.mappedFields
        : applyFieldMappingToObject(authoritativeRawFields, effectiveMappingForExtract);

      // When live E9 enrichment succeeded under a locked bundle, client top-level amountYuan/amountWan
      // must NOT act as trusted server amount (only for conflict detection below!).
      if (autoEnrichedFromE9 && lockedBundle) {
        resolvedAmountYuan = null;
        resolvedAmountWan = null;
      }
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

      // Defense in depth: strip any node-level hidden fields on legacy paths too (fail-closed!)
      if (!lockedBundle && e9Workbench && resolvedProcessId) {
        const legacyPolicy = e9Workbench.resolveNodeFieldPolicy(resolvedProcessId, authoritativeNodeId, {
          extraNodeIds: extraHiddenNodeIds,
        });
        nodePermissionConfirmed = legacyPolicy.nodePermissionConfirmed;
        nodeResolutionNote = legacyPolicy.note;
        effectiveNodeHiddenIds = legacyPolicy.hiddenFieldIds;
        for (const hKey of legacyPolicy.hiddenFieldIds) {
          delete mappedFields[hKey];
        }
      }

      // PHASE 3 & 4 (P0-4 / P1-1): Delegate attachment filtering, probing, download & verification
      // to the SINGLE shared pipeline on E9WorkbenchService (100% parity with workbench dry-run!).
      // Hidden attachments trigger ZERO probe requests and ZERO download requests.
      if (!bindingMismatchCode && rawAttRefs.length > 0 && weaverOaService && e9Workbench) {
        const collected = await e9Workbench.collectAuthorizedAttachmentEvidence({
          auth: req.auth!,
          requestId: rawExternalId,
          rawAttRefs,
          hiddenFieldIds: effectiveNodeHiddenIds,
          fieldMap: effectiveMappingForExtract?.fieldMap || {},
          fieldSpecs: lockedBundle?.fieldSpecs || {},
          nodePermissionConfirmed,
        });
        allowedAttRefsForSnapshot = collected.allowedAttRefs;
        blockedHiddenAttachmentCount = collected.blockedHiddenAttachmentCount;
        probedAttachmentCount = collected.probedAttachmentCount;
        hasAccessibleAttachment = collected.hasAccessibleAttachment;
        if (collected.resolvedEvidenceCount !== undefined) {
          resolvedEvidenceCount = collected.resolvedEvidenceCount;
        }
        if (collected.resolvedEvidenceItems) {
          resolvedEvidenceItems = collected.resolvedEvidenceItems;
        }
        if (collected.resolvedEvidenceStatus) {
          resolvedEvidenceStatus = collected.resolvedEvidenceStatus;
        }
        verifiedAttachmentItems = collected.verifiedAttachmentItems;
        preReviewAttachmentCheck = collected.attachmentCheck;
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
      let serverNormalizedForConflict: Record<string, unknown> = { ...mappedFields };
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
          nodeId: authoritativeNodeId,
        });
        formValidationReport = sharedEval.report;
        serverNormalizedForConflict = sharedEval.normalizedFields;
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

      // P0-3: Page vs. Server REST critical-field consistency guard
      const dataConflicts: E9DataSourceConflictItem[] = autoEnrichedFromE9
        ? detectPageVsRestConflicts({
            clientRawFields: clientRawFormFields,
            clientAmountYuan,
            clientAmountWan,
            serverNormalizedFields: serverNormalizedForConflict,
            serverAmountYuan: resolvedAmountYuan,
            fieldMap: effectiveMappingForExtract?.fieldMap || {},
            fieldSpecs: lockedBundle?.fieldSpecs || {},
            hiddenFieldIds: effectiveNodeHiddenIds,
          })
        : [];

      const guardFindings: E9FormValidationReport['findings'] = [];
      if (bindingMismatchCode && bindingMismatchMessage) {
        guardFindings.push({
          code: bindingMismatchCode,
          label: '流程与单据绑定校验',
          status: 'warning',
          detail: bindingMismatchMessage,
          nextAction: '请刷新泛微流程页面并确认单据所属流程后重新核验。',
        });
      }
      if (blockedHiddenAttachmentCount > 0) {
        guardFindings.push({
          code: 'HIDDEN_ATTACHMENT_BLOCKED',
          label: '节点受限附件权限拦截',
          status: 'unverified',
          detail: `当前节点配置禁止读取 ${blockedHiddenAttachmentCount} 份受限附件，系统未发起下载或探测请求，涉及附件的规则保持未核验。`,
          nextAction: '如业务确需核验该附件，请在节点权限核对无误后人工复核。',
        });
      }
      if (nodeIdMismatchWarning) {
        guardFindings.push({
          code: 'NODE_ID_MISMATCH',
          label: '审批节点一致性校验',
          status: 'warning',
          detail: nodeIdMismatchWarning,
          nextAction: '请刷新泛微流程页面后重新核验。',
        });
      }
      if (!nodePermissionConfirmed && nodeResolutionNote) {
        guardFindings.push({
          code: 'NODE_PERMISSION_UNCONFIRMED',
          label: '节点字段权限核验',
          status: 'unverified',
          detail: nodeResolutionNote,
          nextAction: '请补齐节点快照并确认 E9 返回 currentNodeId 后再读取受限字段。',
        });
      }
      if (dataConflicts.length > 0) {
        guardFindings.push({
          code: 'DATA_SOURCE_CONFLICT',
          label: '页面与服务端数据一致性',
          status: 'warning',
          detail: `检测到 ${dataConflicts.length} 项关键业务数据不一致：${dataConflicts.map((c) => c.reason).join(' ')}`,
          nextAction: '请刷新泛微流程页面或人工核对页面显示值与 E9 REST 返回值，确认一致后再审批。',
        });
      }
      // P0-4: Terminal/archived documents must be blocked regardless of nodeId match!
      const isTerminalDocument = isDocumentTerminalOrReadonly(resolvedOaStatus);
      if (isTerminalDocument) {
        guardFindings.push({
          code: 'DOCUMENT_TERMINAL_STATE',
          label: '单据生命周期状态校验',
          status: 'warning',
          detail: `单据当前业务状态为「${resolvedOaStatus}」，已归档/办结/撤销或作废，禁止生成通过建议或回填审批意见。`,
          nextAction: '请在泛微 OA 中确认单据状态；历史归档单据仅支持只读查阅。',
        });
      }
      // P0-3 / P1-1: Shared invoice honesty findings (abnormal invoices block even on low-amount/generic forms;
      // local-text-only invoices stay explicitly unverified without tax-bureau verification).
      if (verifiedAttachmentItems.length > 0) {
        guardFindings.push(...buildInvoiceEvidenceFindings(verifiedAttachmentItems));
      }
      if (guardFindings.length > 0) {
        const mergedFindings = [...guardFindings, ...(formValidationReport?.findings || [])];
        const hasIssue = mergedFindings.some((f) => f.status === 'missing' || f.status === 'warning');
        const hasUnverified = mergedFindings.some((f) => f.status === 'unverified');
        formValidationReport = {
          formKind: formValidationReport?.formKind || (inferredFormKind === 'employee_expense' ? 'employee_expense' : 'expense_payment'),
          overallStatus: hasIssue ? 'needs_action' : hasUnverified ? 'unverified' : 'pass',
          summary: bindingMismatchMessage
            ? bindingMismatchMessage
            : isTerminalDocument
              ? `单据当前业务状态为「${resolvedOaStatus}」，已归档/办结/撤销或作废，禁止建议通过或回填意见。`
              : dataConflicts.length > 0
                ? `页面数据与服务端 REST 数据不一致（${dataConflicts.map((c) => c.label).join('、')}），已禁止判定通过，请刷新或人工核对。`
                : guardFindings.map((g) => g.detail).join('；'),
          findings: mergedFindings,
        };
      }

      // P0-1: Compute unified deterministicGuard BEFORE evaluateExternalItem so the card,
      // opinion draft, reason, ledger row, and backfill text ALL share ONE final decision!
      const shouldForceMustReview = Boolean(
        bindingMismatchCode ||
        isTerminalDocument ||
        blockedHiddenAttachmentCount > 0 ||
        dataConflicts.length > 0 ||
        (formValidationReport && formValidationReport.overallStatus !== 'pass')
      );
      const deterministicGuard = shouldForceMustReview
        ? {
            forceMustReview: true,
            riskFlags: [
              ...(bindingMismatchCode ? ['流程单据绑定不一致'] : []),
              ...(isTerminalDocument ? ['单据已归档/终态'] : []),
              ...(blockedHiddenAttachmentCount > 0 ? ['受限附件已拦截'] : []),
              ...(dataConflicts.length > 0 ? ['页面与服务端数据不一致'] : []),
              ...(formValidationReport && formValidationReport.overallStatus !== 'pass' ? ['确定性规则未通过'] : []),
            ],
            reason: bindingMismatchMessage
              ? bindingMismatchMessage
              : formValidationReport?.summary
                ? `规则核验存在待确认或风险项（${formValidationReport.summary}），已按安全护栏升级为「必须亲审」。`
                : '存在待核实风险项，已升级为「必须亲审」。',
            suggestedNote: bindingMismatchMessage
              ? `暂不建议审批：${bindingMismatchMessage}`
              : isTerminalDocument
                ? `单据已处于终态（${resolvedOaStatus}），禁止回填审批意见。`
                : formValidationReport?.summary
                  ? `暂不建议直接通过：${formValidationReport.summary}，请核实后再作审批决定。`
                  : '暂不建议直接通过，请人工核实相关要素与附件后再作审批决定。',
          }
        : undefined;

      // P0-1 & P0-2: Bind this decision to a deterministic server-side v2 snapshot (fields + page baseline + attachment SHA-256 digests!)
      const snapshotV2 =
        autoEnrichedFromE9 && !bindingMismatchCode
          ? computeE9DecisionSnapshotV2({
              requestId: serverLiveRequestId || rawExternalId,
              workflowId: serverLiveWorkflowId || resolvedProcessId,
              formId: serverLiveFormId || resolvedFormId,
              nodeId: serverLiveNodeId,
              oaStatus: serverLiveOaStatus,
              userId: req.auth!.user.id,
              ...(resolvedSelfE9UserId ? { e9UserId: resolvedSelfE9UserId } : {}),
              configVersion: lockedManifest?.configVersion || '',
              pageBaselineHash: serverComputedPageBaselineHash,
              fields: mappedFields,
              fieldSpecs: lockedBundle?.fieldSpecs || {},
              verifiedAttachments: verifiedAttachmentItems,
            })
          : undefined;
      const snapshotHash = snapshotV2?.snapshotHash;
      const snapshotVersion = snapshotV2?.snapshotVersion;
      const snapshotPayloadJson = snapshotV2 ? JSON.stringify(snapshotV2.payload) : undefined;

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
          snapshotHash,
          snapshotVersion,
          snapshotPayloadJson,
          deterministicGuard,
        },
        knowledgeRefs
      );

      res.json({
        ...result,
        ...(snapshotHash ? { snapshotHash } : {}),
        ...(snapshotVersion ? { snapshotVersion } : {}),
        ...(serverComputedPageBaselineHash ? { pageBaselineHash: serverComputedPageBaselineHash } : {}),
        ...(preReviewAttachmentCheck ? { attachmentCheck: preReviewAttachmentCheck } : {}),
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
        ...(dataConflicts.length > 0 ? { dataConflicts } : {}),
        resolvedNodeId: authoritativeNodeId || null,
        nodePermissionConfirmed,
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
        verifiedReadBack: b.verifiedReadBack,
        attemptId: typeof b.attemptId === 'string' ? b.attemptId : undefined,
        opinionHash: typeof b.opinionHash === 'string' ? b.opinionHash : undefined,
        requestId: typeof b.requestId === 'string' ? b.requestId : undefined,
        reviseAfterAdoption: b.reviseAfterAdoption === true,
        revisionSeq: typeof b.revisionSeq === 'number' ? b.revisionSeq : undefined,
        expectedRevision: typeof b.expectedRevision === 'number' ? b.expectedRevision : undefined,
        verifyWeaverUser: e9Workbench
          ? (auth) => e9Workbench.resolveVerifiedSelfWeaverUserId(auth)
          : undefined,
      });
      res.json({ entry });
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('NOT_FOUND:')) {
        res.status(404).json({ error: err.message.slice('NOT_FOUND:'.length) });
        return;
      }
      if (err && typeof err === 'object' && 'statusCode' in err) {
        const sc = Number((err as { statusCode?: number }).statusCode);
        const extra = err as {
          code?: string;
          auditDenialAction?: string;
          auditDenialDetail?: string;
          currentAdoptedRevision?: number;
          currentAdoptedSeq?: number;
          currentAttemptId?: string | null;
          currentOpinionHash?: string | null;
        };
        const finalStatus = sc >= 400 && sc < 600 ? sc : 400;
        if (finalStatus === 403 && extra.auditDenialAction) {
          security.recordAudit({
            actorType: 'human',
            actorId: req.auth!.user.id,
            actorName: req.auth!.user.name,
            category: '权限变更',
            entityType: 'System',
            entityId: req.params.id,
            action: extra.auditDenialAction,
            result: '拒绝',
            detail: extra.auditDenialDetail || (err instanceof Error ? err.message : String(err)),
          });
        }
        res.status(finalStatus).json({
          error: err instanceof Error ? err.message : String(err),
          ...(extra.code ? { code: extra.code } : {}),
          ...(extra.currentAdoptedRevision !== undefined ? { currentAdoptedRevision: extra.currentAdoptedRevision } : {}),
          ...(extra.currentAdoptedSeq !== undefined ? { currentAdoptedSeq: extra.currentAdoptedSeq } : {}),
          ...(extra.currentAttemptId !== undefined ? { currentAttemptId: extra.currentAttemptId } : {}),
          ...(extra.currentOpinionHash !== undefined ? { currentOpinionHash: extra.currentOpinionHash } : {}),
        });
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
