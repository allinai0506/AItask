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
import { normalizeAmountToYuan, type E9WorkbenchService } from '../connectors/e9WorkbenchService';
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
      let serverLiveNodeId = '';
      let serverLiveWorkflowId = '';
      let serverLiveFormId = '';
      let autoEnrichedFromE9 = false;
      let bindingMismatchCode: 'WORKFLOW_REQUEST_MISMATCH' | 'FORM_REQUEST_MISMATCH' | null = null;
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
      let blockedHiddenAttachmentCount = 0;
      let probedAttachmentCount: number | undefined;
      let hasAccessibleAttachment: boolean | undefined;
      let verifiedAttachmentItems: Array<Awaited<ReturnType<NonNullable<typeof e9Workbench>['verifyAttachmentBufferOrLive']>>> = [];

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
          const detailRes = await weaverOaService.getWorkflowRequest({
            requestId: rawExternalId,
            ...(selfIdentity?.e9UserId ? { userId: selfIdentity.e9UserId } : {}),
            actorId: req.auth!.user.id,
            actorName: req.auth!.user.name,
          });
          if (detailRes.ok && detailRes.workflow) {
            autoEnrichedFromE9 = true;
            const wf = detailRes.workflow;
            serverLiveWorkflowId = String(wf.workflowId || '').trim();
            serverLiveFormId = String(wf.formId || '').trim();
            // P0-3 Scenario A: Enforce strict workflowId / formId binding against the live E9 document!
            if (clientProcessId && serverLiveWorkflowId && clientProcessId !== serverLiveWorkflowId) {
              bindingMismatchCode = 'WORKFLOW_REQUEST_MISMATCH';
              bindingMismatchMessage = `单据 #${rawExternalId} 实际归属流程（#${serverLiveWorkflowId}）与页面上报流程（#${clientProcessId}）不一致，已阻止套用错误流程规则与附件核验。`;
            } else if (clientFormId && serverLiveFormId && clientFormId !== serverLiveFormId) {
              bindingMismatchCode = 'FORM_REQUEST_MISMATCH';
              bindingMismatchMessage = `单据 #${rawExternalId} 实际表单（${serverLiveFormId}）与页面上报表单（${clientFormId}）不一致，已阻止套用错误表单规则与附件核验。`;
            } else {
              if (!resolvedProcessId && serverLiveWorkflowId) resolvedProcessId = serverLiveWorkflowId;
              if (!resolvedProcessName && wf.workflowName) resolvedProcessName = wf.workflowName;
              if (!resolvedFormId && serverLiveFormId) resolvedFormId = serverLiveFormId;
              if (!resolvedIsBill && wf.isBill) resolvedIsBill = wf.isBill;
              if (!resolvedOaStatus && wf.status) resolvedOaStatus = wf.status;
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

      // PHASE 3 & 4 (P0-4): Filter attachments strictly by node & fieldSpecs hidden permissions
      // BEFORE issuing ANY probeAttachments or downloadAttachment/verifyAttachmentBufferOrLive request!
      // Hidden attachments MUST produce 0 probe requests and 0 download requests.
      if (!bindingMismatchCode && rawAttRefs.length > 0 && weaverOaService) {
        const hiddenForAtt = new Set<string>(effectiveNodeHiddenIds);
        const physToSemForAtt = new Map<string, string[]>();
        const activeMap = effectiveMappingForExtract?.fieldMap || {};
        const activeSpecs = lockedBundle?.fieldSpecs || {};
        for (const [sem, physRaw] of Object.entries(activeMap)) {
          const phys = String(physRaw || '').trim();
          if (phys) {
            const arr = physToSemForAtt.get(phys) || [];
            arr.push(sem);
            physToSemForAtt.set(phys, arr);
          }
          if (activeSpecs[sem]?.visibility === 'hidden') {
            hiddenForAtt.add(sem);
            if (phys) hiddenForAtt.add(phys);
          }
        }
        const allowedAttRefs = rawAttRefs.filter((ref) => {
          const fName = String(ref.fieldName || '').trim();
          const fLabel = String(ref.fieldLabel || '').trim();
          if (fName && hiddenForAtt.has(fName)) {
            blockedHiddenAttachmentCount += 1;
            return false;
          }
          if (fLabel && hiddenForAtt.has(fLabel)) {
            blockedHiddenAttachmentCount += 1;
            return false;
          }
          if (fName) {
            const mappedSems = physToSemForAtt.get(fName) || [];
            if (mappedSems.some((sem) => hiddenForAtt.has(sem))) {
              blockedHiddenAttachmentCount += 1;
              return false;
            }
          }
          if (!nodePermissionConfirmed && hiddenForAtt.size > 0 && !fName) {
            blockedHiddenAttachmentCount += 1;
            return false;
          }
          return true;
        });

        if (allowedAttRefs.length > 0) {
          const fileIds = allowedAttRefs.map((a) => a.fileId).filter(Boolean).slice(0, 12);
          try {
            const probeRes = await weaverOaService.probeAttachments({
              fileIds,
              actorId: req.auth!.user.id,
              actorName: req.auth!.user.name,
            });
            if (probeRes.ok && Array.isArray(probeRes.items)) {
              probedAttachmentCount = probeRes.items.filter((it) => it.status === 'accessible').length;
              hasAccessibleAttachment = probedAttachmentCount > 0;
              resolvedEvidenceCount = probedAttachmentCount;
              resolvedEvidenceItems = probeRes.items.map((it) => {
                const ref = allowedAttRefs.find((a) => a.fileId === it.fileId);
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
          } catch {
            // Fail-closed: leave evidenceStatus unknown
          }
          if (e9Workbench) {
            const boundIds = allowedAttRefs.map((a) => a.fileId).filter(Boolean);
            const verifyTargets = allowedAttRefs.filter((a) => Boolean(a.fileId)).slice(0, 6);
            verifiedAttachmentItems = await Promise.all(
              verifyTargets.map((ref) => {
                const labelText = `${ref.fileName || ''} ${ref.fieldLabel || ''}`;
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
                  fieldId: ref.fieldName || ref.fieldLabel || 'attachment',
                  boundFileIdsForRequest: boundIds,
                  category,
                });
              })
            );
          }
        } else if (blockedHiddenAttachmentCount > 0) {
          resolvedEvidenceCount = 0;
          resolvedEvidenceStatus = 'unauthorized';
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
      if (guardFindings.length > 0) {
        const mergedFindings = [...guardFindings, ...(formValidationReport?.findings || [])];
        const hasIssue = mergedFindings.some((f) => f.status === 'missing' || f.status === 'warning');
        const hasUnverified = mergedFindings.some((f) => f.status === 'unverified');
        formValidationReport = {
          formKind: formValidationReport?.formKind || (inferredFormKind === 'employee_expense' ? 'employee_expense' : 'expense_payment'),
          overallStatus: hasIssue ? 'needs_action' : hasUnverified ? 'unverified' : 'pass',
          summary: bindingMismatchMessage
            ? bindingMismatchMessage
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
        blockedHiddenAttachmentCount > 0 ||
        dataConflicts.length > 0 ||
        (formValidationReport && formValidationReport.overallStatus !== 'pass')
      );
      const deterministicGuard = shouldForceMustReview
        ? {
            forceMustReview: true,
            riskFlags: [
              ...(bindingMismatchCode ? ['流程单据绑定不一致'] : []),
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
              : formValidationReport?.summary
                ? `暂不建议直接通过：${formValidationReport.summary}，请核实后再作审批决定。`
                : '暂不建议直接通过，请人工核实相关要素与附件后再作审批决定。',
          }
        : undefined;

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
          deterministicGuard,
        },
        knowledgeRefs
      );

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
