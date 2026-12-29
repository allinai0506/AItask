import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Edit3,
  KeyRound,
  LogOut,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiRequestError, apiRequest, getMemoryAuthToken, setMemoryAuthToken } from '../../services/apiClient';
import type {
  E9DataSourceConflictItem,
  EmbedPreReviewFeedbackAction,
  PaymentEvidenceInputItem,
  PaymentEvidenceStatus,
  PaymentPreReviewResult,
  PersonalApprovalDecision,
  PersonalApprovalPreReviewItem,
  Priority,
  SystemCapabilitiesPayload,
  WeaverFormValidationReportView,
} from '../../types/domain';
import { isPackEnabled } from '../../utils/capabilities';
import {
  E9_MAX_OPINION_LENGTH,
  computeSha256Hex,
  hasRequiredE9BackfillCapabilities,
  normalizeOpinionText,
} from '../../utils/e9Protocol';
import {
  type E9ConfirmedBackfillOp,
  allocateDispatchSeq,
  applyFeedbackConflict,
  canReattachDispatchedAttempt,
  applyFeedbackFailure,
  applyFeedbackSuccess,
  applyFeedbackUnverified,
  applyIgnoredSuccess,
  beginFeedbackRetry,
  beginIgnoreAction,
  clearAllLedgerSync,
  clearLedgerSyncForUser,
  createE9LedgerSyncStore,
  getActivePendingOp,
  getLatestConfirmedOp,
  getLedgerRecord,
  hasConfirmedOrPendingBackfill,
  listHistoricalPendingOpsForBill,
  listOtherBillPendingSummaries,
  registerConfirmedBackfill,
  verifyAdoptionFeedbackReceipt,
  verifyIgnoredFeedbackReceipt,
} from '../../utils/e9LedgerSyncState';
import { btnPrimary, btnSecondary, inputCls } from '../shared/ui';
import { ReadOnlyPaymentPreReviewCard } from './ReadOnlyPaymentPreReviewCard';

// Module-level in-memory store scoped by (userId, sourceScope, requestId, ledgerId).
// Never persisted to localStorage/sessionStorage/URL; cleared on logout, user switch, or 401 invalidation.
const ledgerSyncStore = createE9LedgerSyncStore();

interface EmbedApprovalContext {
  externalId: string;
  title: string;
  content: string;
  sourceSystem: string;
  processId: string;
  processName: string;
  formId?: string;
  formName: string;
  applicant: string;
  amountWan: string;
  amountYuan: string;
  priority: '' | Priority;
  evidenceCount: number;
  evidenceStatus?: PaymentEvidenceStatus;
  evidenceItems?: PaymentEvidenceInputItem[];
  contactOwner: string;
  returnUrl: string;
  oaStatus: string;
  paymentReviewMode: boolean;
  isOverdue: boolean;
  formFields?: Record<string, unknown>;
  detailFields?: Record<string, unknown>;
  attachmentRefs?: unknown[];
  nodeId?: string;
  pageBaseline?: Record<string, unknown>;
  pageBaselineHash?: string;
}

interface KnowledgeRefItem {
  id: string;
  title: string;
  scenario: string;
  severity: string;
  policyRef: string;
  suggestedClause: string;
  updatedAt?: string;
}

interface EmbedPreReviewResponse {
  ledgerId?: string;
  snapshotHash?: string;
  snapshotVersion?: string;
  pageBaselineHash?: string;
  bindingMode?: string;
  activeProcessVersion?: string | null;
  activeRuleVersion?: string | null;
  item: PersonalApprovalPreReviewItem;
  profile: {
    agentName: string;
    enabled: boolean;
    autoApproveMaxAmountWan: number;
    requireEvidenceForAcceptance: boolean;
  };
  matchedKnowledgeRefs: KnowledgeRefItem[];
  paymentPreReview?: PaymentPreReviewResult;
  formValidationReport?: WeaverFormValidationReportView;
  appliedFieldMapping?: {
    workflowId: string;
    workflowName: string;
    formKind: string;
    mappedFieldCount: number;
  };
  autoEnrichedFromE9?: boolean;
  dataConflicts?: E9DataSourceConflictItem[];
  resolvedNodeId?: string | null;
  nodePermissionConfirmed?: boolean;
  aiStatus: 'completed' | 'skipped' | 'not_configured' | 'failed';
  aiMessage: string;
  llmConfigured: boolean;
}

const EMPTY_CONTEXT: EmbedApprovalContext = {
  externalId: '',
  title: '',
  content: '',
  sourceSystem: '泛微OA',
  processId: '',
  processName: '',
  formName: '',
  applicant: '',
  amountWan: '',
  amountYuan: '',
  priority: '',
  evidenceCount: 0,
  contactOwner: '',
  returnUrl: '',
  oaStatus: '',
  paymentReviewMode: false,
  isOverdue: false,
};

function parseEvidenceStatus(raw: unknown): PaymentEvidenceStatus | undefined {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (s === 'available' || s === 'missing' || s === 'unreadable' || s === 'unauthorized' || s === 'unknown') {
    return s;
  }
  return undefined;
}

function normalizeOrigin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

function readContextFromSearch(): {
  ctx: EmbedApprovalContext;
  parentOrigin: string | null;
  hasSeed: boolean;
  ticket: string | null;
  demoHost: string | null;
} {
  const params = new URLSearchParams(window.location.search);
  const title = (params.get('title') || '').trim();
  const externalId = (params.get('externalId') || params.get('requestid') || '').trim();
  const content = (params.get('content') || params.get('detailText') || '').trim();
  const processName = (params.get('processName') || '').trim();
  const processId = (params.get('processId') || params.get('workflowid') || '').trim();
  const formName = (params.get('formName') || '').trim();
  const applicant = (params.get('applicant') || params.get('ownerName') || '').trim();
  const sourceSystem = (params.get('sourceSystem') || '泛微OA').trim() || '泛微OA';
  const amountWan = (params.get('amountWan') || '').trim();
  const amountYuan = (params.get('amountYuan') || '').trim();
  const rawPriority = (params.get('priority') || '').trim().toUpperCase();
  const priority: '' | Priority =
    rawPriority === 'P0' || rawPriority === 'P1' || rawPriority === 'P2' || rawPriority === 'P3' ? rawPriority : '';
  const evidenceCount = Math.max(0, Number.parseInt(params.get('evidenceCount') || '0', 10) || 0);
  const evidenceStatus = parseEvidenceStatus(params.get('evidenceStatus'));
  const contactOwner = (params.get('contactOwner') || '').trim();
  const returnUrl = (params.get('returnUrl') || '').trim();
  const oaStatus = (params.get('oaStatus') || '').trim();
  const paymentReviewMode = params.get('paymentReviewMode') === '1' || params.get('paymentReviewMode') === 'true';
  const isOverdue = params.get('isOverdue') === '1' || params.get('isOverdue') === 'true';
  const parentOrigin = normalizeOrigin(params.get('parentOrigin'));
  const rawTicket = (params.get('ticket') || '').trim();
  const ticket = rawTicket.length >= 20 ? rawTicket : null;
  const rawDemoHost = (params.get('demoHost') || '').trim();
  const demoHost = rawDemoHost === 'e9-forms' ? 'e9-forms' : null;

  return {
    ctx: {
      externalId,
      title,
      content,
      sourceSystem,
      processId,
      processName,
      formName,
      applicant,
      amountWan,
      amountYuan,
      priority,
      evidenceCount,
      evidenceStatus,
      contactOwner,
      returnUrl,
      oaStatus,
      paymentReviewMode,
      isOverdue,
    },
    parentOrigin,
    hasSeed: Boolean(title),
    ticket,
    demoHost,
  };
}

const DECISION_META: Record<
  PersonalApprovalDecision,
  { label: string; toneClass: string; badgeClass: string; icon: typeof CheckCircle2 }
> = {
  suggest_approve: {
    label: '建议通过',
    toneClass: 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]',
    badgeClass: 'bg-[#0D9478] text-white',
    icon: CheckCircle2,
  },
  suggest_reject: {
    label: '建议退回',
    toneClass: 'bg-[#FFF1F2] border-[#FECDD3] text-[#9F1239]',
    badgeClass: 'bg-[#E11D48] text-white',
    icon: XCircle,
  },
  must_review: {
    label: '必须亲审',
    toneClass: 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]',
    badgeClass: 'bg-[#D97706] text-white',
    icon: AlertTriangle,
  },
};

function computeReviewContextKey(context: EmbedApprovalContext): string {
  return JSON.stringify([
    context.externalId,
    context.title,
    context.processId,
    context.processName,
    context.formId,
    context.amountWan,
    context.amountYuan,
    context.evidenceCount,
    context.evidenceStatus,
    context.evidenceItems,
    context.contactOwner,
    context.returnUrl,
    context.oaStatus,
    context.paymentReviewMode,
    context.content,
    context.priority,
    context.isOverdue,
    context.formFields,
    context.detailFields,
    context.nodeId,
    context.pageBaselineHash,
  ]);
}

export function EmbedApprovalCardView() {
  const initialQuery = useMemo(() => readContextFromSearch(), []);
  const isInIframe = useMemo(() => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  }, []);

  const [booting, setBooting] = useState(true);
  const [capabilities, setCapabilities] = useState<SystemCapabilitiesPayload | null>(null);
  const [userId, setUserId] = useState<string>('');
  const userIdRef = useRef<string>('');
  userIdRef.current = userId;
  const [userName, setUserName] = useState<string | null>(null);
  const [roleName, setRoleName] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);

  const [context, setContext] = useState<EmbedApprovalContext>(initialQuery.ctx);
  const contextRef = useRef<EmbedApprovalContext>(initialQuery.ctx);
  contextRef.current = context;
  const [showEditor, setShowEditor] = useState(!initialQuery.hasSeed);
  const [reviewing, setReviewing] = useState(false);
  const [reviewStatus, setReviewStatus] = useState<'idle' | 'reviewing' | 'ready' | 'failed'>('idle');
  const [aiBusy, setAiBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [result, setResult] = useState<EmbedPreReviewResponse | null>(null);
  const resultRef = useRef<EmbedPreReviewResponse | null>(null);
  resultRef.current = result;
  const [opinionDraft, setOpinionDraft] = useState('');
  const opinionDraftRef = useRef('');
  opinionDraftRef.current = opinionDraft;
  const [feedback, setFeedback] = useState<{ id: number; tone: 'success' | 'info' | 'warning'; text: string } | null>(null);
  const noticeIdRef = useRef(0);
  const noticeTimerRef = useRef<number | null>(null);
  const sessionEpochRef = useRef(0);
  const contextEpochRef = useRef(0);
  const reviewSeqRef = useRef(0);
  const reviewAbortRef = useRef<AbortController | null>(null);
  const fillOpSeqRef = useRef(0);
  const localDispatchSeqRef = useRef(0);
  const cancelFillRef = useRef<() => void>(() => {});
  const resetSessionFillRef = useRef<() => void>(() => {});
  const clearMatchingOverwritePromptRef = useRef<(opinion: string) => void>(() => {});
  const [trustedParentOrigin, setTrustedParentOrigin] = useState<string | null>(initialQuery.parentOrigin);
  const lastReviewedKeyRef = useRef<string>('');
  const inFlightReviewKeyRef = useRef<string>('');
  const currentLedgerIdRef = useRef<string>('');
  const [syncStoreTick, setSyncStoreTick] = useState<number>(ledgerSyncStore.version);
  const bumpSyncStore = useCallback(() => {
    setSyncStoreTick(ledgerSyncStore.version);
  }, []);
  const readyAnnouncedRef = useRef(false);
  const trustedOriginRef = useRef<string | null>(initialQuery.parentOrigin);
  trustedOriginRef.current = trustedParentOrigin;

  const sourceScope = trustedParentOrigin || initialQuery.parentOrigin || window.location.origin || 'standalone';
  const sourceScopeRef = useRef<string>(sourceScope);
  sourceScopeRef.current = sourceScope;

  const currentLedgerId = result?.ledgerId || '';
  const currentRecord = useMemo(
    () => getLedgerRecord(ledgerSyncStore, userId, sourceScope, context.externalId, currentLedgerId),
    [userId, sourceScope, context.externalId, currentLedgerId, syncStoreTick]
  );
  const activeRecordKey = currentRecord?.recordKey || (userId && currentLedgerId ? JSON.stringify([userId.trim(), sourceScope.trim(), context.externalId.trim(), currentLedgerId.trim()]) : '');
  const activeRecordKeyRef = useRef<string>(activeRecordKey);
  activeRecordKeyRef.current = activeRecordKey;

  const activePendingOp = getActivePendingOp(currentRecord);
  const historicalPendingOps = listHistoricalPendingOpsForBill(
    ledgerSyncStore,
    userId,
    sourceScope,
    context.externalId,
    currentLedgerId
  );
  const otherBillPending = listOtherBillPendingSummaries(ledgerSyncStore, userId, sourceScope, context.externalId);
  const currentHasBackfill = hasConfirmedOrPendingBackfill(currentRecord);
  const effectiveReportedAction: EmbedPreReviewFeedbackAction | null = activePendingOp
    ? null
    : currentRecord?.latestSyncedAction || (currentRecord?.ignoredCommitted ? 'ignored' : null);

  const clearNotice = useCallback(() => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    noticeIdRef.current += 1;
    setFeedback(null);
  }, []);

  const showNotice = useCallback((text: string, tone: 'success' | 'info' | 'warning' = 'success') => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    const id = (noticeIdRef.current += 1);
    setFeedback({ id, tone, text });
    noticeTimerRef.current = window.setTimeout(() => {
      setFeedback((prev) => (prev?.id === id ? null : prev));
      noticeTimerRef.current = null;
    }, 3600);
  }, []);

  const abortInFlightReview = useCallback(() => {
    reviewSeqRef.current += 1;
    if (reviewAbortRef.current) {
      reviewAbortRef.current.abort();
      reviewAbortRef.current = null;
    }
    inFlightReviewKeyRef.current = '';
    setReviewing(false);
    setAiBusy(false);
  }, []);

  const invalidateActiveDecision = useCallback(
    (nextStatus: 'idle' | 'reviewing' | 'failed', errorMsg?: string | null) => {
      cancelFillRef.current();
      resultRef.current = null;
      setResult(null);
      currentLedgerIdRef.current = '';
      setOpinionDraft('');
      setReviewStatus(nextStatus);
      setReviewError(errorMsg ?? null);
      if (nextStatus === 'failed' || nextStatus === 'idle') {
        setReviewing(false);
        setAiBusy(false);
      }
    },
    []
  );

  const applyAuthenticatedUser = useCallback(
    (nextUser: { id?: string; name: string }, nextRoleName: string, token: string) => {
      const nextUid = (nextUser.id || nextUser.name || '').trim();
      sessionEpochRef.current += 1;
      abortInFlightReview();
      resetSessionFillRef.current();
      clearNotice();
      if (userIdRef.current && userIdRef.current !== nextUid) {
        clearLedgerSyncForUser(ledgerSyncStore, userIdRef.current);
        bumpSyncStore();
      }
      setMemoryAuthToken(token);
      userIdRef.current = nextUid;
      setUserId(nextUid);
      setUserName(nextUser.name);
      setRoleName(nextRoleName);
    },
    [abortInFlightReview, bumpSyncStore, clearNotice]
  );

  const clearAuthenticatedSession = useCallback(
    (reason?: string) => {
      sessionEpochRef.current += 1;
      contextEpochRef.current += 1;
      abortInFlightReview();
      resetSessionFillRef.current();
      clearNotice();
      clearAllLedgerSync(ledgerSyncStore);
      bumpSyncStore();
      setMemoryAuthToken(null);
      userIdRef.current = '';
      setUserId('');
      setUserName(null);
      setRoleName(null);
      setResult(null);
      resultRef.current = null;
      setOpinionDraft('');
      setReviewStatus('idle');
      setReviewError(null);
      currentLedgerIdRef.current = '';
      lastReviewedKeyRef.current = '';
      if (reason) setAuthError(reason);
    },
    [abortInFlightReview, bumpSyncStore, clearNotice]
  );

  const approvalPackEnabled = capabilities ? isPackEnabled(capabilities.enabledPacks, 'pack-approval') : true;

  const isTrustedHostOrigin = useCallback(
    (origin: string): boolean => {
      const normalized = normalizeOrigin(origin);
      if (!normalized) return false;
      if (normalized === window.location.origin) return true;
      const allowed = capabilities?.embed?.allowedOrigins || [];
      if (allowed.length > 0) {
        return allowed.includes(normalized);
      }
      if (initialQuery.parentOrigin && normalized === initialQuery.parentOrigin) {
        return true;
      }
      return false;
    },
    [capabilities, initialQuery.parentOrigin]
  );

  const resolveReplyOrigin = useCallback((): string | null => {
    const candidate = trustedOriginRef.current || initialQuery.parentOrigin || window.location.origin;
    return isTrustedHostOrigin(candidate) ? candidate : null;
  }, [initialQuery.parentOrigin, isTrustedHostOrigin]);

  const submitLedgerOp = useCallback(
    async (
      rawOp: E9ConfirmedBackfillOp,
      opts?: { fromUserAction?: boolean }
    ): Promise<'saved' | 'stale' | 'failed' | 'skipped'> => {
      if (!rawOp.ledgerId) return 'saved';
      const opSnapshot = beginFeedbackRetry(ledgerSyncStore, rawOp.recordKey, rawOp.attemptId);
      if (!opSnapshot) {
        return 'skipped';
      }
      bumpSyncStore();

      const fromUserAction = Boolean(opts?.fromUserAction);
      const frozenAction = {
        sessionEpoch: sessionEpochRef.current,
        contextEpoch: contextEpochRef.current,
        reviewSeq: reviewSeqRef.current,
        userId: userIdRef.current,
        sourceScope: sourceScopeRef.current,
        requestId: opSnapshot.requestId,
        ledgerId: opSnapshot.ledgerId,
        recordKey: opSnapshot.recordKey,
      };
      const isSameSession = () =>
        sessionEpochRef.current === frozenAction.sessionEpoch &&
        userIdRef.current === frozenAction.userId &&
        sourceScopeRef.current === frozenAction.sourceScope;
      const isViewingOpRecord = () =>
        isSameSession() &&
        activeRecordKeyRef.current === frozenAction.recordKey &&
        contextRef.current.externalId.trim() === frozenAction.requestId;
      // P1-3: Historical retry notices stay bound to the same bill, contextEpoch AND reviewSeq
      // so a late failure from old record A never collides with a newer re-review/adoption B on the same bill.
      const isViewingSameBillForHistorical = () =>
        fromUserAction &&
        isSameSession() &&
        contextEpochRef.current === frozenAction.contextEpoch &&
        reviewSeqRef.current === frozenAction.reviewSeq &&
        contextRef.current.externalId.trim() === frozenAction.requestId;
      const shouldNotifyForOp = () => isViewingOpRecord() || isViewingSameBillForHistorical();

      try {
        const feedbackUrl = opSnapshot.ledgerId.startsWith('edl-')
          ? `/demo/e9-forms/ledger/${encodeURIComponent(opSnapshot.ledgerId)}/feedback`
          : `/approval-agent/embed-ledger/${encodeURIComponent(opSnapshot.ledgerId)}/feedback`;
        const resData = await apiRequest<{ entry?: unknown }>(feedbackUrl, {
          method: 'POST',
          skipCache: true,
          requireJsonBody: true,
          body: {
            action: opSnapshot.action,
            finalOpinion: opSnapshot.opinion,
            verifiedReadBack: true,
            attemptId: opSnapshot.attemptId,
            opinionHash: opSnapshot.opinionHash,
            requestId: opSnapshot.requestId || undefined,
            reviseAfterAdoption: opSnapshot.isRevision === true,
            revisionSeq: opSnapshot.revisionSeq,
          },
        });

        // If user logged out/switched session mid-flight, ignore stale callback completely.
        if (!isSameSession()) {
          return 'stale';
        }

        // P1-C & P2: Strictly validate authoritative server receipt against immutable op receipt (including op.action).
        // ZERO fallback to request payload, current draft, or defaults.
        const activeMatchesOp =
          resultRef.current?.ledgerId === opSnapshot.ledgerId &&
          contextRef.current.externalId.trim() === opSnapshot.requestId;
        const verified = verifyAdoptionFeedbackReceipt(
          opSnapshot,
          resData,
          activeMatchesOp ? { suggestedNote: resultRef.current?.item.suggestedNote || '' } : undefined
        );
        if (!verified.ok) {
          const unv = applyFeedbackUnverified(
            ledgerSyncStore,
            opSnapshot.recordKey,
            opSnapshot.attemptId,
            `${verified.message}（暂未标为已同步，请重试或核对台账，不会重复写入泛微 OA）`
          );
          bumpSyncStore();
          if (unv.shouldNotify && shouldNotifyForOp()) {
            showNotice(
              isViewingOpRecord()
                ? `服务端回执校验失败：${verified.message}（暂未标为已同步，不会重复写入泛微 OA）`
                : `历史预审记录（#${opSnapshot.requestId} / ${opSnapshot.ledgerId}）回执校验失败：${verified.message}`,
              'warning'
            );
          }
          return 'failed';
        }

        const outcome = applyFeedbackSuccess(ledgerSyncStore, opSnapshot.recordKey, opSnapshot.attemptId, verified.entry);
        bumpSyncStore();

        if (!outcome.isCurrentLatest) {
          // Late response from a superseded operation must never touch the active banner or toast.
          return 'stale';
        }
        if (isViewingOpRecord()) {
          clearMatchingOverwritePromptRef.current(opSnapshot.opinion);
          showNotice(
            opSnapshot.isRevision
              ? '修订后的意见草稿已回填并同步更新采纳台账（未自动提交）'
              : '意见草稿已通过 WfForm 回填并回读确认，请在泛微 OA 中人工核对并提交审批（未自动提交）',
            'success'
          );
        } else if (isViewingSameBillForHistorical()) {
          showNotice(`历史预审记录（#${opSnapshot.requestId} / ${opSnapshot.ledgerId}）已补录同步台账（未影响当前预审结果）`, 'success');
        }
        return 'saved';
      } catch (err) {
        // P1-1: Check session identity FIRST so a late 401 from an old session NEVER logs out the new session!
        if (!isSameSession()) {
          return 'stale';
        }
        if (err instanceof ApiRequestError && err.status === 401 && err.sessionInvalidated) {
          clearAuthenticatedSession('会话已失效，请重新登录');
          return 'failed';
        }
        const status = err instanceof ApiRequestError ? err.status : 0;
        const errCode = err instanceof ApiRequestError ? String(err.payload?.code || '') : '';
        const detail = err instanceof ApiRequestError ? err.message : '';

        if (status === 403 || status === 401) {
          const outcome = applyFeedbackConflict(
            ledgerSyncStore,
            opSnapshot.recordKey,
            opSnapshot.attemptId,
            status === 403 ? 'AUTH_FORBIDDEN' : 'AUTH_UNAUTHORIZED',
            detail || '无权同步该预审台账记录（泛微 E9 映射已停用或无权限）'
          );
          bumpSyncStore();
          if (outcome.shouldNotify && shouldNotifyForOp()) {
            showNotice(
              isViewingOpRecord()
                ? detail || '权限受阻：无法同步该预审台账记录，请核对当前登录账号及泛微 E9 身份映射'
                : `历史预审记录（#${opSnapshot.requestId} / ${opSnapshot.ledgerId}）权限受阻：${detail || '请核对泛微 E9 身份映射'}`,
              'warning'
            );
          }
          return 'failed';
        }

        if (errCode === 'STALE_REVISION' || errCode === 'ATTEMPT_CONFLICT' || errCode === 'SEQUENCE_CONFLICT') {
          const outcome = applyFeedbackConflict(
            ledgerSyncStore,
            opSnapshot.recordKey,
            opSnapshot.attemptId,
            errCode,
            detail || (errCode === 'STALE_REVISION' ? '该条旧版反馈到达较晚，已由服务端忽略' : '台账校验冲突，请人工核对'),
            err instanceof ApiRequestError
              ? {
                  currentAdoptedSeq: Number(err.payload?.currentAdoptedSeq || err.payload?.currentAdoptedRevision || 0),
                  currentAdoptedRevision: Number(err.payload?.currentAdoptedRevision || 0),
                  currentAttemptId: typeof err.payload?.currentAttemptId === 'string' ? err.payload.currentAttemptId : null,
                  currentOpinionHash: typeof err.payload?.currentOpinionHash === 'string' ? err.payload.currentOpinionHash : null,
                }
              : undefined
          );
          bumpSyncStore();
          if (outcome.shouldNotify && shouldNotifyForOp()) {
            if (errCode === 'STALE_REVISION') {
              showNotice('该条旧版反馈到达较晚，已由服务端忽略（台账保留更新的修订意见）', 'info');
            } else {
              showNotice(`台账同步冲突（${errCode}）：${detail || '请人工核对'}`, 'warning');
            }
          }
          return errCode === 'STALE_REVISION' ? 'stale' : 'failed';
        }

        const outcome = applyFeedbackFailure(
          ledgerSyncStore,
          opSnapshot.recordKey,
          opSnapshot.attemptId,
          detail || '网络或服务异常'
        );
        bumpSyncStore();
        if (outcome.shouldNotify && shouldNotifyForOp()) {
          showNotice(
            isViewingOpRecord()
              ? detail
                ? `草稿已写入并经 WfForm 回读确认，但采纳记录保存失败：${detail}（可点击「重试同步台账」，不会重复写入泛微 OA）`
                : '草稿已写入并经 WfForm 回读确认，但采纳记录保存失败（可点击「重试同步台账」，不会重复写入泛微 OA）'
              : `历史预审记录（#${opSnapshot.requestId} / ${opSnapshot.ledgerId}）补录失败：${detail || '网络或服务异常'}（不影响当前预审结果）`,
            'warning'
          );
        }
        return 'failed';
      }
    },
    [bumpSyncStore, clearAuthenticatedSession, showNotice]
  );

  const runPreReview = useCallback(
    async (ctx: EmbedApprovalContext, useAi = false) => {
      const cleanTitle = ctx.title.trim();
      if (!cleanTitle) {
        invalidateActiveDecision('failed', '请先填写审批单标题，或等待泛微 OA 推送当前流程单据。');
        return;
      }
      const reviewKey = computeReviewContextKey(ctx);
      if (!useAi && inFlightReviewKeyRef.current === reviewKey && reviewAbortRef.current) {
        return;
      }
      if (reviewAbortRef.current) {
        reviewAbortRef.current.abort();
      }
      // P0 & P1-2: Immediately invalidate any prior decision, draft, Ignore/Fill actions, and in-flight fill lock
      // as soon as a new pre-review starts so stale "建议通过" can NEVER be acted upon while reviewing or after failure.
      invalidateActiveDecision('reviewing');
      const ac = new AbortController();
      reviewAbortRef.current = ac;
      const reviewSeq = (reviewSeqRef.current += 1);
      const frozen = {
        sessionEpoch: sessionEpochRef.current,
        contextEpoch: contextEpochRef.current,
        reviewSeq,
        userId: userIdRef.current,
        sourceScope: sourceScopeRef.current,
        requestId: ctx.externalId.trim(),
        workflowId: ctx.processId.trim(),
        formId: (ctx.formId || '').trim(),
        nodeId: (ctx.nodeId || '').trim(),
        correlationId: v2CorrelationRef.current,
      };
      const isTokenCurrent = () =>
        sessionEpochRef.current === frozen.sessionEpoch &&
        contextEpochRef.current === frozen.contextEpoch &&
        reviewSeqRef.current === frozen.reviewSeq &&
        userIdRef.current === frozen.userId &&
        sourceScopeRef.current === frozen.sourceScope &&
        contextRef.current.externalId.trim() === frozen.requestId &&
        contextRef.current.processId.trim() === frozen.workflowId &&
        (contextRef.current.formId || '').trim() === frozen.formId &&
        (contextRef.current.nodeId || '').trim() === frozen.nodeId &&
        v2CorrelationRef.current === frozen.correlationId;

      if (!useAi) {
        inFlightReviewKeyRef.current = reviewKey;
      }
      if (useAi) setAiBusy(true);
      else setReviewing(true);
      setReviewError(null);

      try {
        const preReviewUrl =
          initialQuery.demoHost === 'e9-forms' && v2MetaRef.current.demoShowcase
            ? '/demo/e9-forms/pre-review'
            : '/approval-agent/embed-pre-review';
        const res = await apiRequest<EmbedPreReviewResponse>(preReviewUrl, {
          method: 'POST',
          skipCache: true,
          signal: ac.signal,
          body: {
            externalId: ctx.externalId.trim() || undefined,
            title: cleanTitle,
            detailText: ctx.content.trim(),
            sourceSystem: ctx.sourceSystem.trim() || '泛微OA',
            processId: ctx.processId.trim() || undefined,
            processName: ctx.processName.trim() || undefined,
            formId: ctx.formId?.trim() || undefined,
            formName: ctx.formName.trim() || undefined,
            applicant: ctx.applicant.trim() || undefined,
            amountWan: ctx.amountWan.trim() !== '' ? Number(ctx.amountWan) : null,
            amountYuan: ctx.amountYuan.trim() !== '' ? Number(ctx.amountYuan) : null,
            priority: ctx.priority || undefined,
            evidenceCount: ctx.evidenceCount,
            evidenceStatus: ctx.evidenceStatus,
            evidenceItems: ctx.evidenceItems,
            contactOwner: ctx.contactOwner.trim() || undefined,
            returnUrl: ctx.returnUrl.trim() || undefined,
            oaStatus: ctx.oaStatus.trim() || undefined,
            paymentReviewMode: ctx.paymentReviewMode,
            isOverdue: ctx.isOverdue,
            formFields: ctx.formFields,
            detailFields: ctx.detailFields,
            attachmentRefs: ctx.attachmentRefs,
            nodeId: ctx.nodeId,
            pageBaseline: ctx.pageBaseline,
            pageBaselineHash: ctx.pageBaselineHash,
            useAi,
          },
        });
        if (!isTokenCurrent()) return; // P0: Discard stale pre-review response strictly!
        const nextLedgerId = res.ledgerId || '';
        currentLedgerIdRef.current = nextLedgerId;
        resultRef.current = res;
        setResult(res);
        setReviewStatus('ready');
        setOpinionDraft(res.item.suggestedNote || '');
        if (useAi) {
          showNotice(res.aiMessage, res.aiStatus === 'completed' ? 'success' : 'warning');
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isTokenCurrent()) return;
        if (err instanceof ApiRequestError && err.status === 401 && err.sessionInvalidated) {
          clearAuthenticatedSession('会话已失效，请重新登录');
        } else {
          invalidateActiveDecision('failed', err instanceof Error ? err.message : '预审请求失败，请稍后重试');
        }
      } finally {
        if (reviewAbortRef.current === ac) {
          reviewAbortRef.current = null;
        }
        if (isTokenCurrent()) {
          if (!useAi && inFlightReviewKeyRef.current === reviewKey) {
            inFlightReviewKeyRef.current = '';
          }
          setReviewing(false);
          setAiBusy(false);
        }
      }
    },
    [clearAuthenticatedSession, initialQuery.demoHost, invalidateActiveDecision, showNotice]
  );

  const scheduleAutoReReview = useCallback(
    (freshCtx: EmbedApprovalContext) => {
      // Set lastReviewedKeyRef BEFORE setContext so the auto-review useEffect does not fire a duplicate request.
      lastReviewedKeyRef.current = computeReviewContextKey(freshCtx);
      contextRef.current = freshCtx;
      setContext(freshCtx);
      void runPreReview(freshCtx, false);
    },
    [runPreReview]
  );

  const exchangeEmbedTicket = useCallback(
    async (rawTicket: string, isMounted: () => boolean = () => true) => {
      const ticket = rawTicket.trim();
      if (ticket.length < 20) return false;
      try {
        const res = await apiRequest<{
          token: string;
          user: { id?: string; name: string };
          role: { name: string };
        }>('/auth/embed-exchange', {
          method: 'POST',
          skipCache: true,
          body: { ticket, purpose: 'embed_approval_card' },
        });
        if (!isMounted()) return false;
        applyAuthenticatedUser(res.user, res.role.name, res.token);
        setAuthError(null);
        showNotice('已通过一次性免登票据安全登录', 'success');
        return true;
      } catch (err) {
        if (!isMounted()) return false;
        setAuthError(err instanceof Error ? err.message : '免登票据无效或已过期，请使用账号密码登录');
        return false;
      }
    },
    [applyAuthenticatedUser, showNotice]
  );

  // Initial probe: capabilities + optional one-time URL ticket (stripped immediately) + existing HttpOnly cookie session
  useEffect(() => {
    let active = true;
    const isMounted = () => active;
    (async () => {
      try {
        if (initialQuery.ticket) {
          try {
            const cleanUrl = new URL(window.location.href);
            cleanUrl.searchParams.delete('ticket');
            window.history.replaceState(null, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
          } catch {
            // ignore history API failures in restricted iframes
          }
        }

        const capsRes = await apiRequest<SystemCapabilitiesPayload>('/system/capabilities').catch(() => null);
        if (!active) return;
        if (capsRes) setCapabilities(capsRes);

        if (initialQuery.ticket) {
          const exchanged = await exchangeEmbedTicket(initialQuery.ticket, isMounted);
          if (exchanged || !active) return;
        }

        const sessRes = await apiRequest<
          | { authenticated: false }
          | { authenticated: true; token: string; user: { id?: string; name: string }; role: { name: string } }
        >('/auth/session').catch(() => null);
        if (!active) return;
        if (sessRes && sessRes.authenticated && sessRes.token) {
          applyAuthenticatedUser(sessRes.user, sessRes.role.name, sessRes.token);
        }
      } finally {
        if (active) setBooting(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [applyAuthenticatedUser, exchangeEmbedTicket, initialQuery.ticket]);

  // v2 protocol session state (minimal locator -> locked manifest -> allowed fields)
  const v2CorrelationRef = useRef<string>('');
  const v2CapabilitiesRef = useRef<{
    loaderVersion: string;
    protocolRevision: string;
    capabilities: string[];
    hasFullBackfillCaps: boolean;
    protocolKind: 'unknown' | 'v1' | 'v2_legacy' | 'v2_capable';
  }>({
    loaderVersion: '',
    protocolRevision: '',
    capabilities: [],
    hasFullBackfillCaps: false,
    protocolKind: 'unknown',
  });
  const [hostUpgradeNotice, setHostUpgradeNotice] = useState<string | null>(null);
  const [backfillBusy, setBackfillBusy] = useState(false);
  type DispatchedFillAttempt = {
    attemptId: string;
    dispatchSeq: number;
    localDispatchSeq: number;
    correlationId: string;
    sessionEpoch: number;
    userId: string;
    sourceScope: string;
    ledgerId: string;
    requestId: string;
    workflowId: string;
    formId: string;
    nodeId: string;
    remarkFieldId: string;
    opinionHash: string;
    opinion: string;
    pageBaselineHash: string;
    action: EmbedPreReviewFeedbackAction;
    expiresAt: number;
    timerId: number | null;
    gcTimerId: number | null;
    consumed: boolean;
    detached: boolean;
  };
  const activeAttemptRef = useRef<DispatchedFillAttempt | null>(null);
  // Keep already-dispatched host fill attempts alive across same-session re-review / bill switch / field refresh
  // so valid late WfForm read-back receipts are still captured & recorded into the original ledger row.
  // Cleared strictly on logout, session change, user switch, receipt consumption, TTL expiry, or unmount.
  const dispatchedAttemptsRef = useRef<Map<string, DispatchedFillAttempt>>(new Map());
  const pendingRereadRef = useRef<{
    rereadId: string;
    correlationId: string;
    resolve: (data: Record<string, unknown> | null) => void;
    timerId: number;
  } | null>(null);
  const v2MetaRef = useRef<{
    active: boolean;
    demoShowcase: boolean;
    requestId: string;
    workflowId: string;
    formId: string;
    nodeId: string;
    userId: string;
    configVersion: string;
    remarkFieldId: string;
    commentWritable: boolean;
  }>({
    active: false,
    demoShowcase: false,
    requestId: '',
    workflowId: '',
    formId: '',
    nodeId: '',
    userId: '',
    configVersion: '',
    remarkFieldId: 'remark',
    commentWritable: false,
  });
  const v2AbortRef = useRef<AbortController | null>(null);
  const pendingV2LocateRef = useRef<{
    corrId: string;
    origin: string;
    workflowId: string;
    requestId: string;
    nodeId: string;
    formId: string;
    userId: string;
  } | null>(null);
  const [v2OverwritePrompt, setV2OverwritePrompt] = useState<{
    opinion: string;
    existingLength: number;
    overwriteChallengeId: string;
    overwriteBaselineHash: string;
  } | null>(null);
  const v2OverwritePromptRef = useRef(v2OverwritePrompt);
  v2OverwritePromptRef.current = v2OverwritePrompt;

  // Detach the foreground attempt from UI waiting while preserving any already-dispatched receipt binding
  // in dispatchedAttemptsRef until the host replies, TTL expires, or the session changes.
  const clearActiveAttempt = useCallback(() => {
    const cur = activeAttemptRef.current;
    if (cur) {
      if (cur.timerId) window.clearTimeout(cur.timerId);
      cur.timerId = null;
      cur.detached = true;
    }
    activeAttemptRef.current = null;
  }, []);

  const clearAllDispatchedAttempts = useCallback(() => {
    clearActiveAttempt();
    for (const att of dispatchedAttemptsRef.current.values()) {
      if (att.timerId) window.clearTimeout(att.timerId);
      if (att.gcTimerId) window.clearTimeout(att.gcTimerId);
      att.timerId = null;
      att.gcTimerId = null;
      att.consumed = true;
    }
    dispatchedAttemptsRef.current.clear();
  }, [clearActiveAttempt]);

  const clearPendingReread = useCallback(() => {
    const cur = pendingRereadRef.current;
    if (cur) {
      window.clearTimeout(cur.timerId);
      cur.resolve(null);
      pendingRereadRef.current = null;
    }
  }, []);

  const notifyHostOverwriteCancel = useCallback(
    (challengeId?: string) => {
      const origin = resolveReplyOrigin();
      if (!isInIframe || !origin || !v2CorrelationRef.current) return;
      try {
        window.parent.postMessage(
          {
            type: 'haflow:overwrite-cancel',
            protocolVersion: '2.0',
            correlationId: v2CorrelationRef.current,
            payload: challengeId ? { overwriteChallengeId: challengeId } : {},
          },
          origin
        );
      } catch {
        // ignore postMessage errors
      }
    },
    [isInIframe, resolveReplyOrigin]
  );

  clearMatchingOverwritePromptRef.current = (opinion: string) => {
    const promptSnap = v2OverwritePromptRef.current;
    if (promptSnap && normalizeOpinionText(promptSnap.opinion) === normalizeOpinionText(opinion)) {
      notifyHostOverwriteCancel(promptSnap.overwriteChallengeId);
      setV2OverwritePrompt(null);
    }
  };

  const cancelInFlightFill = useCallback(() => {
    fillOpSeqRef.current += 1;
    clearActiveAttempt();
    if (v2OverwritePromptRef.current) {
      notifyHostOverwriteCancel(v2OverwritePromptRef.current.overwriteChallengeId);
      setV2OverwritePrompt(null);
    }
    setBackfillBusy(false);
  }, [clearActiveAttempt, notifyHostOverwriteCancel]);
  cancelFillRef.current = cancelInFlightFill;

  const resetSessionFillState = useCallback(() => {
    fillOpSeqRef.current += 1;
    clearAllDispatchedAttempts();
    if (v2OverwritePromptRef.current) {
      notifyHostOverwriteCancel(v2OverwritePromptRef.current.overwriteChallengeId);
      setV2OverwritePrompt(null);
    }
    setBackfillBusy(false);
  }, [clearAllDispatchedAttempts, notifyHostOverwriteCancel]);
  resetSessionFillRef.current = resetSessionFillState;

  const buildV2ContextFromPayload = useCallback((p: Record<string, unknown>, prev?: EmbedApprovalContext): EmbedApprovalContext => {
    const loc = (p.locator || {}) as Record<string, unknown>;
    const ff = (p.formFields && typeof p.formFields === 'object' ? p.formFields : {}) as Record<string, unknown>;
    const reqId = String(loc.requestId ?? prev?.externalId ?? '').trim();
    const isDemo = v2MetaRef.current.demoShowcase;
    const rawEvidenceItems = Array.isArray(p.evidenceItems)
      ? (p.evidenceItems as PaymentEvidenceInputItem[])
      : Array.isArray(ff.evidenceItems)
        ? (ff.evidenceItems as PaymentEvidenceInputItem[])
        : undefined;
    const rawEvidenceStatus = isDemo ? parseEvidenceStatus(String(p.evidenceStatus ?? ff.evidenceStatus ?? '')) : undefined;
    return {
      externalId: reqId,
      title: String(ff.title ?? prev?.title ?? `泛微流程单 #${reqId}`).trim(),
      content: String(ff.content ?? '').trim(),
      sourceSystem: isDemo ? '泛微OA（本地演示）' : 'weaver_oa_e9',
      processId: String(loc.workflowId ?? prev?.processId ?? '').trim(),
      processName: String(ff.processName ?? '').trim(),
      formId: String(loc.formId ?? prev?.formId ?? '').trim(),
      formName: String(ff.formName ?? '').trim(),
      applicant: String(ff.applicant ?? '').trim(),
      amountWan: isDemo && ff.amount_wan !== undefined && ff.amount_wan !== null ? String(ff.amount_wan) : '',
      // Keep amountYuan empty for real v2 field-values so the server converts strictly via the locked mapping unit (yuan/wan/unknown).
      amountYuan: isDemo && ff.amount_yuan !== undefined && ff.amount_yuan !== null ? String(ff.amount_yuan) : '',
      priority: '',
      evidenceCount: isDemo
        ? Number(p.evidenceCount ?? ff.evidenceCount ?? (rawEvidenceItems ? rawEvidenceItems.length : 0)) || 0
        : Array.isArray(p.attachmentRefs)
          ? p.attachmentRefs.length
          : 0,
      evidenceStatus: rawEvidenceStatus,
      evidenceItems: isDemo ? rawEvidenceItems : undefined,
      contactOwner: isDemo ? String(ff.contactOwner ?? p.contactOwner ?? '').trim() : '',
      returnUrl: isDemo ? String(ff.returnUrl ?? p.returnUrl ?? '').trim() : '',
      oaStatus: isDemo ? String(ff.oaStatus ?? p.oaStatus ?? '').trim() : '',
      paymentReviewMode: isDemo ? Boolean(ff.paymentReviewMode ?? p.paymentReviewMode) : false,
      isOverdue: false,
      formFields: ff,
      detailFields:
        p.detailFields && typeof p.detailFields === 'object' && !Array.isArray(p.detailFields)
          ? (p.detailFields as Record<string, unknown>)
          : undefined,
      attachmentRefs: Array.isArray(p.attachmentRefs) ? p.attachmentRefs : undefined,
      nodeId: String(loc.nodeId ?? '').trim() || undefined,
      pageBaseline:
        p.pageBaseline && typeof p.pageBaseline === 'object' && !Array.isArray(p.pageBaseline)
          ? (p.pageBaseline as Record<string, unknown>)
          : undefined,
      pageBaselineHash: typeof p.pageBaselineHash === 'string' ? p.pageBaselineHash.trim() : undefined,
    };
  }, []);

  const resolveV2Locate = useCallback(
    async (loc: {
      corrId: string;
      origin: string;
      workflowId: string;
      requestId: string;
      nodeId: string;
      formId: string;
      userId: string;
    }) => {
      if (v2AbortRef.current) v2AbortRef.current.abort();
      const ac = new AbortController();
      v2AbortRef.current = ac;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const token = getMemoryAuthToken();
      if (!token) {
        pendingV2LocateRef.current = loc;
        return;
      }
      headers.Authorization = `Bearer ${token}`;

      const isDemoShowcase =
        initialQuery.demoHost === 'e9-forms' &&
        loc.origin === window.location.origin &&
        (loc.workflowId === 'wf_employee_expense_e9' || loc.workflowId === 'wf_expense_pay_e9');
      const manifestUrl = isDemoShowcase
        ? '/api/demo/e9-forms/resolve-manifest'
        : '/api/e9-workbench/runtime/resolve-manifest';

      try {
        const resp = await fetch(manifestUrl, {
          method: 'POST',
          headers,
          credentials: 'same-origin',
          signal: ac.signal,
          body: JSON.stringify({ workflowId: loc.workflowId, nodeId: loc.nodeId, formId: loc.formId }),
        });
        if (v2CorrelationRef.current !== loc.corrId) return; // stale response discarded
        if (resp.status === 401) {
          // Wait until user authenticates inside iframe, then auto-replay
          pendingV2LocateRef.current = loc;
          return;
        }
        pendingV2LocateRef.current = null;
        const manifest = (await resp.json()) as {
          allowed: boolean;
          demoShowcase?: boolean;
          reason?: string;
          configVersion?: string;
          remarkFieldId?: string;
          commentWritable?: boolean;
          allowedFieldReadPlan?: unknown[];
        };
        v2MetaRef.current = {
          active: true,
          demoShowcase: Boolean(isDemoShowcase && manifest.demoShowcase),
          requestId: loc.requestId,
          workflowId: loc.workflowId,
          formId: loc.formId,
          nodeId: loc.nodeId,
          userId: loc.userId,
          configVersion: String(manifest.configVersion || ''),
          remarkFieldId: String(manifest.remarkFieldId || 'remark'),
          commentWritable: Boolean(manifest.commentWritable),
        };
        window.parent.postMessage(
          {
            type: 'haflow:field-read-plan',
            protocolVersion: '2.0',
            correlationId: loc.corrId,
            payload: manifest,
          },
          loc.origin
        );
        if (!manifest.allowed && manifest.reason) {
          showNotice(manifest.reason, 'warning');
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        showNotice('无法拉取当前流程锁定配置（Fail-Closed）', 'warning');
      }
    },
    [initialQuery.demoHost, showNotice]
  );

  // Replay pending v2 locate-request automatically once iframe finishes login
  useEffect(() => {
    if (!booting && userName && pendingV2LocateRef.current) {
      void resolveV2Locate(pendingV2LocateRef.current);
    }
  }, [booting, userName, resolveV2Locate]);

  // Announce embed readiness to trusted host window & listen for Weaver E9 v1/v2 messages
  useEffect(() => {
    if (booting) return;

    const replyOrigin = resolveReplyOrigin();
    if (isInIframe && replyOrigin && !readyAnnouncedRef.current) {
      readyAnnouncedRef.current = true;
      window.parent.postMessage(
        {
          type: 'haflow:embed-ready',
          version: '1.0',
          protocolVersion: '2.0',
          packEnabled: approvalPackEnabled,
        },
        replyOrigin
      );
    }

    const onMessage = async (event: MessageEvent) => {
      if (!event.data || typeof event.data !== 'object') return;
      if (!isTrustedHostOrigin(event.origin)) return;

      const msg = event.data as {
        type?: string;
        protocolVersion?: string;
        correlationId?: string;
        payload?: Record<string, unknown>;
      };

      if (msg.type === 'haflow:auth-ticket' && msg.payload) {
        const ticket = String(msg.payload.ticket ?? '').trim();
        if (ticket) {
          setTrustedParentOrigin(event.origin);
          void exchangeEmbedTicket(ticket);
        }
        return;
      }

      // ---- postMessage v2: SPA switch reset & stale request cancellation ----
      if (msg.type === 'haflow:context-reset' && msg.protocolVersion === '2.0') {
        contextEpochRef.current += 1;
        if (v2AbortRef.current) {
          v2AbortRef.current.abort();
          v2AbortRef.current = null;
        }
        abortInFlightReview();
        cancelInFlightFill();
        clearPendingReread();
        clearNotice();
        v2CorrelationRef.current = '';
        v2MetaRef.current = {
          active: false,
          demoShowcase: false,
          requestId: '',
          workflowId: '',
          formId: '',
          nodeId: '',
          userId: '',
          configVersion: '',
          remarkFieldId: 'remark',
          commentWritable: false,
        };
        setV2OverwritePrompt(null);
        setResult(null);
        resultRef.current = null;
        setOpinionDraft('');
        setReviewStatus('idle');
        setReviewError(null);
        setBackfillBusy(false);
        lastReviewedKeyRef.current = '';
        currentLedgerIdRef.current = '';
        return;
      }

      // ---- postMessage v2: minimal locator -> server-resolved locked manifest -> field read plan ----
      if (msg.type === 'haflow:locate-request' && msg.protocolVersion === '2.0' && msg.correlationId && msg.payload) {
        const corrId = msg.correlationId;
        const p = msg.payload;
        const nextReqId = String(p.requestId ?? '').trim();
        const nextWfId = String(p.workflowId ?? '').trim();
        const nextFormId = String(p.formId ?? '').trim();
        const nextNodeId = String(p.nodeId ?? '').trim();
        const switchingBill =
          (v2MetaRef.current.requestId && v2MetaRef.current.requestId !== nextReqId) ||
          (v2CorrelationRef.current && v2CorrelationRef.current !== corrId);
        if (switchingBill) {
          contextEpochRef.current += 1;
          abortInFlightReview();
          cancelInFlightFill();
          clearNotice();
          setV2OverwritePrompt(null);
          setResult(null);
          resultRef.current = null;
          setOpinionDraft('');
          setReviewStatus('idle');
          setReviewError(null);
          setBackfillBusy(false);
          lastReviewedKeyRef.current = '';
          currentLedgerIdRef.current = '';
        }
        clearActiveAttempt();
        clearPendingReread();
        v2CorrelationRef.current = corrId;
        setTrustedParentOrigin(event.origin);
        const caps = Array.isArray(p.capabilities) ? p.capabilities.map((x) => String(x || '').trim()) : [];
        const hasFull = hasRequiredE9BackfillCapabilities(caps);
        v2CapabilitiesRef.current = {
          loaderVersion: String(p.loaderVersion || (msg as Record<string, unknown>).loaderVersion || '').trim(),
          protocolRevision: String(p.protocolRevision || (msg as Record<string, unknown>).protocolRevision || '').trim(),
          capabilities: caps,
          hasFullBackfillCaps: hasFull,
          protocolKind: hasFull ? 'v2_capable' : 'v2_legacy',
        };
        setHostUpgradeNotice(
          hasFull
            ? null
            : '检测到旧版泛微 E9 加载器（缺少写前重读、覆盖原文绑定或 WfForm 权威回读能力），已自动降级为只读建议 + 人工复制，请联系 IT 一次性升级全局 Ecode 加载器至 v2.1.0。'
        );
        const loc = {
          corrId,
          origin: event.origin,
          workflowId: nextWfId,
          requestId: nextReqId,
          nodeId: nextNodeId,
          formId: nextFormId,
          userId: String(p.userId ?? '').trim(),
        };
        await resolveV2Locate(loc);
        return;
      }

      // ---- postMessage v2: allowed field values returned by WfForm ----
      if (msg.type === 'haflow:field-values' && msg.protocolVersion === '2.0' && msg.correlationId && msg.payload) {
        if (msg.correlationId !== v2CorrelationRef.current) return; // discard stale correlationId
        const p = msg.payload;
        const loc = (p.locator || {}) as Record<string, unknown>;
        if (Array.isArray(loc.capabilities)) {
          const caps = loc.capabilities.map((x) => String(x || '').trim());
          const hasFull = hasRequiredE9BackfillCapabilities(caps);
          v2CapabilitiesRef.current = {
            loaderVersion: String(loc.loaderVersion || v2CapabilitiesRef.current.loaderVersion || '').trim(),
            protocolRevision: String(loc.protocolRevision || v2CapabilitiesRef.current.protocolRevision || '').trim(),
            capabilities: caps,
            hasFullBackfillCaps: hasFull,
            protocolKind: hasFull ? 'v2_capable' : 'v2_legacy',
          };
          setHostUpgradeNotice(
            hasFull
              ? null
              : '检测到旧版泛微 E9 加载器（缺少写前重读、覆盖原文绑定或 WfForm 权威回读能力），已自动降级为只读建议 + 人工复制，请联系 IT 一次性升级全局 Ecode 加载器至 v2.1.0。'
          );
        }
        const incoming = buildV2ContextFromPayload(p);
        contextEpochRef.current += 1;
        abortInFlightReview();
        cancelInFlightFill();
        clearPendingReread();
        clearNotice();
        setV2OverwritePrompt(null);
        setResult(null);
        resultRef.current = null;
        setOpinionDraft('');
        setReviewStatus('reviewing');
        setReviewError(null);
        setBackfillBusy(false);
        contextRef.current = incoming;
        setContext(incoming);
        setShowEditor(false);
        lastReviewedKeyRef.current = '';
        currentLedgerIdRef.current = '';
        showNotice('已按锁定配置读取授权字段并启动核验', 'info');
        return;
      }

      // ---- postMessage v2: pre-backfill live page reread result ----
      if (msg.type === 'haflow:reread-page-result' && msg.protocolVersion === '2.0' && msg.correlationId && msg.payload) {
        if (msg.correlationId !== v2CorrelationRef.current) return;
        const pending = pendingRereadRef.current;
        if (!pending || pending.correlationId !== msg.correlationId) return;
        const rid = String(msg.payload.rereadId || '');
        if (pending.rereadId && rid !== pending.rereadId) return;
        window.clearTimeout(pending.timerId);
        pendingRereadRef.current = null;
        pending.resolve(msg.payload);
        return;
      }

      // ---- postMessage v2: fill result (strict attemptId + identity + opinionHash + verifiedReadBack === true) ----
      if (msg.type === 'haflow:fill-opinion-result' && msg.protocolVersion === '2.0' && msg.payload) {
        const res = msg.payload;
        const incomingAttemptId = String(res.attemptId || '').trim();
        const attempt = incomingAttemptId ? dispatchedAttemptsRef.current.get(incomingAttemptId) ?? null : null;
        // Reject stale, duplicate, missing-attempt, cross-session, or cross-bill receipts strictly!
        if (!attempt || attempt.consumed || Date.now() > attempt.expiresAt) return;
        if (
          attempt.sessionEpoch !== sessionEpochRef.current ||
          attempt.userId !== userIdRef.current ||
          attempt.sourceScope !== sourceScopeRef.current
        ) {
          return;
        }
        if (!msg.correlationId || msg.correlationId !== attempt.correlationId) return;
        if (incomingAttemptId !== attempt.attemptId) return;
        if (attempt.ledgerId && String(res.ledgerId || '') !== attempt.ledgerId) return;
        if (attempt.requestId && String(res.requestId || '') !== attempt.requestId) return;
        if (attempt.workflowId && String(res.workflowId || '') !== attempt.workflowId) return;
        if (attempt.formId && res.formId && String(res.formId) !== attempt.formId) return;
        if (attempt.nodeId && String(res.nodeId || '') !== attempt.nodeId) return;
        if (attempt.remarkFieldId && String(res.remarkFieldId || '') !== attempt.remarkFieldId) return;
        if (String(res.opinionHash || '') !== attempt.opinionHash) return;

        // Consume this attempt atomically (idempotent against duplicate receipts).
        attempt.consumed = true;
        if (attempt.timerId) window.clearTimeout(attempt.timerId);
        if (attempt.gcTimerId) window.clearTimeout(attempt.gcTimerId);
        attempt.timerId = null;
        attempt.gcTimerId = null;
        dispatchedAttemptsRef.current.delete(attempt.attemptId);

        const isForeground = activeAttemptRef.current?.attemptId === attempt.attemptId && !attempt.detached;
        if (isForeground) {
          activeAttemptRef.current = null;
          setBackfillBusy(false);
        }

        if (res.ok === true && res.verifiedReadBack === true) {
          const promptSnap = v2OverwritePromptRef.current;
          const promptMatchesAttempt =
            Boolean(promptSnap) &&
            contextRef.current.externalId.trim() === attempt.requestId &&
            (resultRef.current?.ledgerId || '') === attempt.ledgerId &&
            normalizeOpinionText(promptSnap!.opinion) === attempt.opinion;
          if (isForeground) {
            if (promptSnap) notifyHostOverwriteCancel(promptSnap.overwriteChallengeId);
            setV2OverwritePrompt(null);
          } else if (promptMatchesAttempt && promptSnap) {
            notifyHostOverwriteCancel(promptSnap.overwriteChallengeId);
            setV2OverwritePrompt(null);
          }
          if (attempt.ledgerId) {
            const confirmedOp = registerConfirmedBackfill(ledgerSyncStore, {
              userId: attempt.userId,
              sourceScope: attempt.sourceScope,
              requestId: attempt.requestId,
              workflowId: attempt.workflowId,
              formId: attempt.formId,
              nodeId: attempt.nodeId,
              ledgerId: attempt.ledgerId,
              attemptId: attempt.attemptId,
              dispatchSeq: attempt.dispatchSeq > 0 ? attempt.dispatchSeq : undefined,
              action: attempt.action,
              opinion: attempt.opinion,
              opinionHash: attempt.opinionHash,
              pageBaselineHash: attempt.pageBaselineHash,
            });
            bumpSyncStore();
            if (confirmedOp.syncStatus !== 'superseded') {
              void submitLedgerOp(confirmedOp, { fromUserAction: false });
            }
          } else if (isForeground) {
            showNotice('意见草稿已通过 WfForm 回填并回读确认，请在泛微 OA 中人工核对并提交审批（未自动提交）', 'success');
          }
          return;
        }
        // Non-success receipts from a detached attempt (user already re-reviewed or switched bills)
        // must NEVER mutate the new screen, prompt overwrite, clear draft, or trigger auto-re-review.
        if (!isForeground) {
          if (res.code === 'OVERWRITE_CONFIRM_REQUIRED' && typeof res.overwriteChallengeId === 'string') {
            notifyHostOverwriteCancel(res.overwriteChallengeId);
          }
          return;
        }
        if (res.code === 'OVERWRITE_CONFIRM_REQUIRED' && typeof res.overwriteChallengeId === 'string' && typeof res.overwriteBaselineHash === 'string') {
          setV2OverwritePrompt({
            opinion: attempt.opinion,
            existingLength: Number(res.existingLength || 0),
            overwriteChallengeId: res.overwriteChallengeId,
            overwriteBaselineHash: res.overwriteBaselineHash,
          });
          showNotice('签批栏已有内容，请确认是否覆盖当前原文', 'warning');
          return;
        }
        if (res.shouldReReview === true) {
          setV2OverwritePrompt(null);
          setOpinionDraft('');
          const freshCtx = res.pageBaseline ? buildV2ContextFromPayload(res, contextRef.current) : contextRef.current;
          showNotice(String(res.reason || '页面状态或单据信息已变化，旧意见已作废，正在按最新值重新核验'), 'warning');
          scheduleAutoReReview(freshCtx);
          return;
        }
        setV2OverwritePrompt(null);
        showNotice(String(res.reason || '未完成 WfForm 权威回读确认，未计为采纳，请人工核对或复制草稿'), 'warning');
        return;
      }

      // ---- postMessage v1 compatibility (read-only downgrade — NEVER allows write bypass!) ----
      if (msg.type === 'haflow:approval-context' && msg.payload) {
        const p = msg.payload;
        v2CapabilitiesRef.current = {
          loaderVersion: '1.0',
          protocolRevision: 'legacy-v1',
          capabilities: [],
          hasFullBackfillCaps: false,
          protocolKind: 'v1',
        };
        setHostUpgradeNotice(
          '当前宿主页面使用旧版 v1 协议，不支持写前重读、覆盖原文校验与 WfForm 权威回读，已自动降级为只读建议 + 人工复制；请联系 IT 一次性升级全局 Ecode 加载器至 v2.1.0。'
        );
        const incoming: EmbedApprovalContext = {
          externalId: String(p.externalId ?? p.requestid ?? '').trim(),
          title: String(p.title ?? '').trim(),
          content: String(p.content ?? p.detailText ?? '').trim(),
          sourceSystem: String(p.sourceSystem ?? '泛微OA').trim() || '泛微OA',
          processId: String(p.processId ?? p.workflowid ?? '').trim(),
          processName: String(p.processName ?? '').trim(),
          formName: String(p.formName ?? '').trim(),
          applicant: String(p.applicant ?? p.ownerName ?? '').trim(),
          amountWan:
            p.amountWan !== undefined && p.amountWan !== null && p.amountWan !== ''
              ? String(p.amountWan)
              : '',
          amountYuan:
            p.amountYuan !== undefined && p.amountYuan !== null && p.amountYuan !== ''
              ? String(p.amountYuan)
              : '',
          priority:
            p.priority === 'P0' || p.priority === 'P1' || p.priority === 'P2' || p.priority === 'P3'
              ? p.priority
              : '',
          evidenceCount: Math.max(0, Number(p.evidenceCount) || 0),
          evidenceStatus: parseEvidenceStatus(p.evidenceStatus),
          evidenceItems: Array.isArray(p.evidenceItems) ? (p.evidenceItems as PaymentEvidenceInputItem[]) : undefined,
          contactOwner: String(p.contactOwner ?? '').trim(),
          returnUrl: String(p.returnUrl ?? '').trim(),
          oaStatus: String(p.oaStatus ?? '').trim(),
          paymentReviewMode: Boolean(p.paymentReviewMode),
          isOverdue: Boolean(p.isOverdue),
          formFields:
            p.formFields && typeof p.formFields === 'object'
              ? (p.formFields as Record<string, unknown>)
              : undefined,
        };
        setTrustedParentOrigin(event.origin);
        setContext(incoming);
        setShowEditor(false);
        lastReviewedKeyRef.current = '';
        if (incoming.title) {
          showNotice(`已接收来自 ${incoming.sourceSystem} 的审批单据（旧版宿主只读模式）`, 'info');
        }
      }
    };

    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      abortInFlightReview();
      clearPendingReread();
      clearNotice();
      if (v2AbortRef.current) v2AbortRef.current.abort();
    };
  }, [
    abortInFlightReview,
    booting,
    isInIframe,
    approvalPackEnabled,
    buildV2ContextFromPayload,
    bumpSyncStore,
    cancelInFlightFill,
    clearActiveAttempt,
    clearNotice,
    clearPendingReread,
    exchangeEmbedTicket,
    isTrustedHostOrigin,
    notifyHostOverwriteCancel,
    resolveReplyOrigin,
    resolveV2Locate,
    scheduleAutoReReview,
    showNotice,
    submitLedgerOp,
  ]);

  useEffect(() => {
    return () => {
      clearAllDispatchedAttempts();
    };
  }, [clearAllDispatchedAttempts]);

  // Automatically trigger deterministic pre-review once authenticated and context has a title
  useEffect(() => {
    if (booting || !userName || !approvalPackEnabled || !context.title.trim()) return;
    const key = computeReviewContextKey(context);
    if (lastReviewedKeyRef.current === key) return;
    lastReviewedKeyRef.current = key;
    void runPreReview(context, false);
  }, [booting, userName, approvalPackEnabled, context, runPreReview]);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setLoginBusy(true);
    setAuthError(null);
    try {
      const res = await apiRequest<{
        token: string;
        user: { id?: string; name: string };
        role: { name: string };
      }>('/auth/login', {
        method: 'POST',
        body: { identifier: identifier.trim(), password },
      });
      applyAuthenticatedUser(res.user, res.role.name, res.token);
      setPassword('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : '登录失败，请检查账号和密码');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    clearAuthenticatedSession();
  };

  const reportLedgerFeedback = useCallback(
    async (
      action: EmbedPreReviewFeedbackAction,
      finalOpinion?: string
    ): Promise<{ ok: boolean; suppressed?: boolean; message?: string }> => {
      const currentRes = resultRef.current;
      const ledgerId = currentRes?.ledgerId || '';
      const frozen = {
        sessionEpoch: sessionEpochRef.current,
        contextEpoch: contextEpochRef.current,
        userId: userIdRef.current,
        sourceScope: sourceScopeRef.current,
        requestId: contextRef.current.externalId.trim(),
        workflowId: contextRef.current.processId.trim(),
        formId: (contextRef.current.formId || '').trim(),
        nodeId: (contextRef.current.nodeId || '').trim(),
        ledgerId,
      };
      if (!ledgerId) return { ok: false, message: '当前暂无可操作的预审台账记录' };
      const scope = {
        userId: frozen.userId,
        sourceScope: frozen.sourceScope,
        requestId: frozen.requestId,
        workflowId: frozen.workflowId,
        ledgerId: frozen.ledgerId,
      };
      const isStillSameTarget = () =>
        sessionEpochRef.current === frozen.sessionEpoch &&
        contextEpochRef.current === frozen.contextEpoch &&
        userIdRef.current === frozen.userId &&
        sourceScopeRef.current === frozen.sourceScope &&
        contextRef.current.externalId.trim() === frozen.requestId &&
        contextRef.current.processId.trim() === frozen.workflowId &&
        resultRef.current?.ledgerId === frozen.ledgerId;

      const ignoreToken = action === 'ignored' ? beginIgnoreAction(ledgerSyncStore, scope) : null;
      if (action === 'ignored' && !ignoreToken) {
        return { ok: false, message: '当前预审记录已存在已确认或待同步回填，不能改为忽略；如需修订请修改意见后重新回填' };
      }
      // P2: Suppress late Ignore failure / malformed receipt / network error if an adoption or newer action superseded it.
      const isIgnoreActionStillCurrent = () => {
        if (!isStillSameTarget()) return false;
        if (action !== 'ignored' || !ignoreToken) return true;
        const curRec = getLedgerRecord(
          ledgerSyncStore,
          frozen.userId,
          frozen.sourceScope,
          frozen.requestId,
          frozen.ledgerId
        );
        if (!curRec) return false;
        if (hasConfirmedOrPendingBackfill(curRec)) return false;
        return curRec.latestActionSeq === ignoreToken.actionSeq;
      };

      try {
        const feedbackUrl = frozen.ledgerId.startsWith('edl-')
          ? `/demo/e9-forms/ledger/${encodeURIComponent(frozen.ledgerId)}/feedback`
          : `/approval-agent/embed-ledger/${encodeURIComponent(frozen.ledgerId)}/feedback`;
        const resData = await apiRequest<{ entry?: unknown }>(feedbackUrl, {
          method: 'POST',
          skipCache: true,
          requireJsonBody: true,
          body: {
            action,
            finalOpinion: finalOpinion !== undefined ? finalOpinion : null,
            requestId: frozen.requestId || undefined,
          },
        });
        if (action === 'ignored' && ignoreToken) {
          const verified = verifyIgnoredFeedbackReceipt(
            { ledgerId: frozen.ledgerId, requestId: frozen.requestId },
            resData
          );
          if (!verified.ok) {
            return { ok: false, suppressed: !isIgnoreActionStillCurrent(), message: `服务端忽略回执校验失败：${verified.message}` };
          }
          const applied = applyIgnoredSuccess(ledgerSyncStore, scope, ignoreToken.actionSeq);
          bumpSyncStore();
          if (!applied || !isStillSameTarget()) {
            return { ok: false, suppressed: true };
          }
        }
        return { ok: true, suppressed: !isStillSameTarget() };
      } catch (err) {
        // P1-1: Check session identity FIRST so a late 401 from an old session's Ignore request NEVER logs out the new session!
        if (
          sessionEpochRef.current !== frozen.sessionEpoch ||
          userIdRef.current !== frozen.userId ||
          sourceScopeRef.current !== frozen.sourceScope
        ) {
          return { ok: false, suppressed: true };
        }
        if (err instanceof ApiRequestError && err.status === 401 && err.sessionInvalidated) {
          clearAuthenticatedSession('会话已失效，请重新登录');
          return { ok: false, suppressed: true };
        }
        return {
          ok: false,
          suppressed: !isIgnoreActionStillCurrent(),
          message: err instanceof Error ? err.message : undefined,
        };
      }
    },
    [bumpSyncStore, clearAuthenticatedSession]
  );

  const classifyAdoptionAction = (finalText: string): EmbedPreReviewFeedbackAction => {
    const initialSuggested = normalizeOpinionText(result?.item.suggestedNote || '');
    return normalizeOpinionText(finalText) === initialSuggested ? 'adopted_direct' : 'adopted_edited';
  };

  const handleCopyOpinion = async () => {
    const text = normalizeOpinionText(opinionDraft);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      // Manual copy NEVER counts as verified OA backfill adoption.
      showNotice('已复制建议审批意见（人工复制不计为自动回填采纳）', 'success');
    } catch {
      showNotice('浏览器未授予剪贴板权限，请手动全选复制', 'warning');
    }
  };

  const requestHostPageReread = useCallback(
    (targetOrigin: string, corrId: string): Promise<Record<string, unknown> | null> => {
      clearPendingReread();
      const rereadId = `rr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      return new Promise((resolve) => {
        const timerId = window.setTimeout(() => {
          if (pendingRereadRef.current?.rereadId === rereadId) {
            pendingRereadRef.current = null;
            resolve(null);
          }
        }, 4000);
        pendingRereadRef.current = { rereadId, correlationId: corrId, resolve, timerId };
        window.parent.postMessage(
          {
            type: 'haflow:reread-page-request',
            protocolVersion: '2.0',
            correlationId: corrId,
            payload: { rereadId },
          },
          targetOrigin
        );
      });
    },
    [clearPendingReread]
  );

  // P0 & P1: Manual re-review / AI review MUST immediately invalidate the stale decision, unlock any pending fill check,
  // and re-read live page fields when inside a v2-capable host iframe.
  const handleManualReReview = useCallback(
    async (useAi = false) => {
      clearNotice();
      const targetOrigin = resolveReplyOrigin();
      const canReread =
        isInIframe &&
        Boolean(targetOrigin) &&
        v2MetaRef.current.active &&
        Boolean(v2CorrelationRef.current) &&
        v2CapabilitiesRef.current.hasFullBackfillCaps;

      if (!canReread || !targetOrigin) {
        void runPreReview(contextRef.current, useAi);
        return;
      }

      abortInFlightReview();
      invalidateActiveDecision('reviewing');
      const frozen = {
        sessionEpoch: sessionEpochRef.current,
        contextEpoch: contextEpochRef.current,
        reviewSeq: reviewSeqRef.current,
        correlationId: v2CorrelationRef.current,
        requestId: contextRef.current.externalId.trim(),
      };
      if (useAi) setAiBusy(true);
      else setReviewing(true);

      const reread = await requestHostPageReread(targetOrigin, frozen.correlationId);
      if (
        sessionEpochRef.current !== frozen.sessionEpoch ||
        contextEpochRef.current !== frozen.contextEpoch ||
        reviewSeqRef.current !== frozen.reviewSeq ||
        v2CorrelationRef.current !== frozen.correlationId ||
        contextRef.current.externalId.trim() !== frozen.requestId
      ) {
        return;
      }
      if (!reread || Number(reread.readErrorCount || 0) > 0) {
        invalidateActiveDecision(
          'failed',
          !reread
            ? '未能重新读取当前页面最新字段（超时），旧建议已失效，请重新预审'
            : '重新读取当前页面字段时出现读取错误，旧建议已失效，请刷新泛微页面后重试'
        );
        return;
      }

      const freshCtx = buildV2ContextFromPayload(reread, contextRef.current);
      if (!useAi) {
        setOpinionDraft('');
        scheduleAutoReReview(freshCtx);
      } else {
        lastReviewedKeyRef.current = computeReviewContextKey(freshCtx);
        contextRef.current = freshCtx;
        setContext(freshCtx);
        void runPreReview(freshCtx, true);
      }
    },
    [
      abortInFlightReview,
      buildV2ContextFromPayload,
      clearNotice,
      invalidateActiveDecision,
      isInIframe,
      requestHostPageReread,
      resolveReplyOrigin,
      runPreReview,
      scheduleAutoReReview,
    ]
  );

  const handleFillToHost = async (overwriteConfirmed = false) => {
    const text = normalizeOpinionText(opinionDraft);
    if (!text) {
      showNotice('请先生成或填写审批意见', 'warning');
      return;
    }
    if (text.length > E9_MAX_OPINION_LENGTH) {
      showNotice(`审批意见长度（${text.length} 字）超出单次上限 ${E9_MAX_OPINION_LENGTH} 字，请精简后再回填（未写入泛微 OA）`, 'warning');
      return;
    }
    const targetOrigin = resolveReplyOrigin();
    if (!isInIframe || !targetOrigin) {
      void handleCopyOpinion();
      return;
    }

    // P0-4: Mandatory capability negotiation — downgrade old loaders (v1 / 062e8ef4 / 3b539cc2) BEFORE sending any write command!
    if (!v2MetaRef.current.active || !v2CorrelationRef.current || !v2CapabilitiesRef.current.hasFullBackfillCaps) {
      setV2OverwritePrompt(null);
      showNotice(
        hostUpgradeNotice ||
          '当前泛微 E9 加载器缺少写前重读、覆盖原文绑定或 WfForm 权威回读能力，已禁止自动回填；请点击「复制」人工粘贴，并联系 IT 升级加载器至 v2.1.0。',
        'warning'
      );
      return;
    }

    if (backfillBusy) return;
    if (reviewStatus !== 'ready' || !resultRef.current) {
      showNotice('当前预审结果正在核验或已失效，请等待预审完成后再回填', 'warning');
      return;
    }
    const overwriteSnap = overwriteConfirmed ? v2OverwritePromptRef.current : null;
    if (overwriteConfirmed && (!overwriteSnap || !overwriteSnap.overwriteChallengeId || normalizeOpinionText(overwriteSnap.opinion) !== text)) {
      notifyHostOverwriteCancel(overwriteSnap?.overwriteChallengeId);
      setV2OverwritePrompt(null);
      showNotice('待覆盖的意见草稿已变化或覆盖确认已失效，请重新点击回填', 'warning');
      return;
    }

    const corrId = v2CorrelationRef.current;
    const meta = { ...v2MetaRef.current };
    const fillOpSeq = (fillOpSeqRef.current += 1);
    const frozenFill = {
      sessionEpoch: sessionEpochRef.current,
      contextEpoch: contextEpochRef.current,
      fillOpSeq,
      userId: userIdRef.current,
      sourceScope: sourceScopeRef.current,
      correlationId: corrId,
      ledgerId: resultRef.current?.ledgerId || '',
      requestId: contextRef.current.externalId.trim(),
    };
    if (meta.requestId && frozenFill.requestId && meta.requestId !== frozenFill.requestId) {
      showNotice('当前展示的单据与宿主定位不一致，已阻止回填', 'warning');
      return;
    }
    const isFillBindingCurrent = () =>
      fillOpSeqRef.current === frozenFill.fillOpSeq &&
      sessionEpochRef.current === frozenFill.sessionEpoch &&
      contextEpochRef.current === frozenFill.contextEpoch &&
      userIdRef.current === frozenFill.userId &&
      sourceScopeRef.current === frozenFill.sourceScope &&
      v2CorrelationRef.current === frozenFill.correlationId &&
      contextRef.current.externalId.trim() === frozenFill.requestId &&
      (resultRef.current?.ledgerId || '') === frozenFill.ledgerId;

    const expectedPageHash = String(result?.pageBaselineHash || context.pageBaselineHash || '').trim();
    setBackfillBusy(true);
    let dispatchedToHost = false;

    try {
      // P0-1: Re-read current page state BEFORE server check-backfill!
      const reread = await requestHostPageReread(targetOrigin, corrId);
      if (!isFillBindingCurrent()) return;
    if (!reread) {
      setBackfillBusy(false);
      notifyHostOverwriteCancel(overwriteSnap?.overwriteChallengeId);
      setV2OverwritePrompt(null);
      showNotice('未能重读当前页面授权字段（超时），已停止回填并禁止计为采纳', 'warning');
      return;
    }
    const reLoc = (reread.locator || {}) as Record<string, unknown>;
    const freshPageHash = typeof reread.pageBaselineHash === 'string' ? reread.pageBaselineHash.trim() : '';
    const readErrCount = Number(reread.readErrorCount || 0);
    const locatorMismatch =
      (meta.requestId && String(reLoc.requestId || '').trim() !== meta.requestId) ||
      (meta.workflowId && String(reLoc.workflowId || '').trim() !== meta.workflowId) ||
      (meta.formId && String(reLoc.formId || '').trim() !== meta.formId) ||
      (meta.nodeId && String(reLoc.nodeId || '').trim() !== meta.nodeId);

    if (readErrCount > 0 || locatorMismatch || (expectedPageHash && freshPageHash !== expectedPageHash)) {
      setBackfillBusy(false);
      notifyHostOverwriteCancel(overwriteSnap?.overwriteChallengeId);
      setV2OverwritePrompt(null);
      setOpinionDraft('');
      const freshCtx = buildV2ContextFromPayload(reread, context);
      showNotice(
        readErrCount > 0
          ? '重读当前页面字段出现读取错误，旧意见已作废，正在重新核验'
          : locatorMismatch
            ? '检测到单据/流程/节点已变更，旧意见已作废，正在重新核验'
            : '检测到页面授权字段值（含未保存修改）已变化，旧意见已作废，正在按最新值重新核验',
        'warning'
      );
      scheduleAutoReReview(freshCtx);
      return;
    }
    if (normalizeOpinionText(opinionDraftRef.current) !== text) {
      setBackfillBusy(false);
      notifyHostOverwriteCancel(overwriteSnap?.overwriteChallengeId);
      setV2OverwritePrompt(null);
      showNotice('校验期间审批意见已变更，已取消回填，请按最新意见重新确认', 'warning');
      return;
    }

    const currentOpinionHash = computeSha256Hex(text);
    const curLedgerId = frozenFill.ledgerId;

    // P0-1 & P0-2: Re-verify live server request/workflow/node/version/pageBaseline/attachment content & readability BEFORE posting backfill!
    const token = getMemoryAuthToken();
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const checkUrl = meta.demoShowcase
        ? '/api/demo/e9-forms/check-backfill'
        : '/api/e9-workbench/runtime/check-backfill';
      const resp = await fetch(checkUrl, {
        method: 'POST',
        headers,
        credentials: 'same-origin',
        body: JSON.stringify({
          requestId: meta.requestId,
          workflowId: meta.workflowId,
          formId: meta.formId || undefined,
          nodeId: meta.nodeId,
          configVersion: meta.configVersion,
          ledgerId: curLedgerId || undefined,
          snapshotHash: resultRef.current?.snapshotHash || undefined,
          pageBaselineHash: freshPageHash || expectedPageHash || undefined,
          pageBaseline: reread.pageBaseline || undefined,
          isOverwriteConfirm: overwriteConfirmed,
          overwriteBaselineHash: overwriteSnap?.overwriteBaselineHash || undefined,
        }),
      });
      if (!isFillBindingCurrent()) return;
      if (!resp.ok) {
        setBackfillBusy(false);
        notifyHostOverwriteCancel(overwriteSnap?.overwriteChallengeId);
        setV2OverwritePrompt(null);
        showNotice('无法实时校验当前单据、附件与节点写权限，已阻止意见回填', 'warning');
        return;
      }
      const check = (await resp.json()) as { allowed?: boolean; code?: string; reason?: string; shouldReReview?: boolean };
      if (!isFillBindingCurrent()) return;
      if (!check.allowed) {
        setBackfillBusy(false);
        notifyHostOverwriteCancel(overwriteSnap?.overwriteChallengeId);
        setV2OverwritePrompt(null);
        if (check.shouldReReview) {
          setOpinionDraft('');
          const freshCtx = buildV2ContextFromPayload(reread, context);
          showNotice(check.reason || '单据状态、关键数据或附件已变化，旧意见已作废，正在重新核验', 'warning');
          scheduleAutoReReview(freshCtx);
        } else {
          showNotice(check.reason || '当前单据或节点不允许回填意见', 'warning');
        }
        return;
      }
    } catch {
      if (!isFillBindingCurrent()) return;
      setBackfillBusy(false);
      notifyHostOverwriteCancel(overwriteSnap?.overwriteChallengeId);
      setV2OverwritePrompt(null);
      showNotice('实时校验当前单据、附件与节点写权限失败，已阻止意见回填', 'warning');
      return;
    }

    if (!isFillBindingCurrent()) return;
    if (normalizeOpinionText(opinionDraftRef.current) !== text) {
      setBackfillBusy(false);
      notifyHostOverwriteCancel(overwriteSnap?.overwriteChallengeId);
      setV2OverwritePrompt(null);
      showNotice('校验期间审批意见已变更，已取消回填，请按最新意见重新确认', 'warning');
      return;
    }

    // Round 10 P1-A: Duplicate backfill guard runs ONLY AFTER server check-backfill passes AND verifies live E9 commentState hash.
    const curRec = getLedgerRecord(ledgerSyncStore, userIdRef.current, sourceScopeRef.current, meta.requestId, curLedgerId);
    const prevConfirmed = getLatestConfirmedOp(curRec);
    const commentState = reread.commentState as { status?: string; hash?: string } | undefined;
    const liveCommentMatches = commentState?.status === 'ok' && commentState.hash === currentOpinionHash;
    if (
      !overwriteConfirmed &&
      liveCommentMatches &&
      prevConfirmed &&
      prevConfirmed.ledgerId === curLedgerId &&
      prevConfirmed.requestId === meta.requestId &&
      prevConfirmed.workflowId === meta.workflowId &&
      prevConfirmed.nodeId === meta.nodeId &&
      prevConfirmed.opinionHash === currentOpinionHash &&
      (!freshPageHash || prevConfirmed.pageBaselineHash === freshPageHash)
    ) {
      if (prevConfirmed.syncStatus === 'synced') {
        setBackfillBusy(false);
        showNotice('当前意见已按最新页面状态回填至泛微 OA，未重复写入，也未新增修订记录', 'info');
        return;
      }
      if (prevConfirmed.syncStatus === 'auth_blocked') {
        // Retry strictly on explicit user click so backend re-verifies mapping (no auto-retry).
        await submitLedgerOp(prevConfirmed, { fromUserAction: true });
        if (isFillBindingCurrent()) setBackfillBusy(false);
        return;
      }
      // WfForm already holds the exact opinion, only the ledger feedback POST failed/stalled -> retry ledger ONLY!
      await submitLedgerOp(prevConfirmed, { fromUserAction: true });
      if (isFillBindingCurrent()) setBackfillBusy(false);
      return;
    }

    // Round 15 P2 + Round 16 P1-A: Only re-attach an unconsumed, unexpired attempt when it IS
    // the latest dispatched operation for the exact same context/opinion/baseline.
    // Once any newer dispatch (e.g. A -> B -> A) has been sent or confirmed, returning to A MUST
    // allocate a fresh operation identity and dispatch a new WfForm write.
    const nowMs = Date.now();
    const expectedBaselineForMatch = freshPageHash || expectedPageHash || '';
    const reattachTarget = {
      sessionEpoch: frozenFill.sessionEpoch,
      userId: frozenFill.userId,
      sourceScope: frozenFill.sourceScope,
      correlationId: corrId,
      requestId: meta.requestId,
      workflowId: meta.workflowId,
      formId: meta.formId,
      nodeId: meta.nodeId,
      remarkFieldId: meta.remarkFieldId,
      ledgerId: curLedgerId,
      opinionHash: currentOpinionHash,
      pageBaselineHash: expectedBaselineForMatch,
    };
    let existingSameAttempt: DispatchedFillAttempt | null = null;
    for (const candidate of dispatchedAttemptsRef.current.values()) {
      if (
        canReattachDispatchedAttempt(candidate, reattachTarget, curRec, nowMs, {
          isLatestGlobalFallback: !curLedgerId && candidate.localDispatchSeq === localDispatchSeqRef.current,
        })
      ) {
        existingSameAttempt = candidate;
        break;
      }
    }
    if (existingSameAttempt) {
      clearActiveAttempt();
      if (existingSameAttempt.timerId) window.clearTimeout(existingSameAttempt.timerId);
      existingSameAttempt.detached = false;
      const waitMs = Math.min(5000, Math.max(0, existingSameAttempt.expiresAt - nowMs));
      existingSameAttempt.timerId = window.setTimeout(() => {
        const cur = activeAttemptRef.current;
        if (cur?.attemptId === existingSameAttempt.attemptId && !cur.consumed && !cur.detached) {
          cur.timerId = null;
          cur.detached = true;
          activeAttemptRef.current = null;
          setBackfillBusy(false);
          showNotice('未在限定时间内收到宿主 WfForm 权威回读回执，未计为采纳，请人工核对签批栏内容', 'warning');
        }
      }, waitMs);
      activeAttemptRef.current = existingSameAttempt;
      dispatchedToHost = true;
      const lingeringPrompt = v2OverwritePromptRef.current;
      if (overwriteSnap?.overwriteChallengeId) {
        notifyHostOverwriteCancel(overwriteSnap.overwriteChallengeId);
        setV2OverwritePrompt(null);
      } else if (lingeringPrompt && normalizeOpinionText(lingeringPrompt.opinion) === text) {
        notifyHostOverwriteCancel(lingeringPrompt.overwriteChallengeId);
        setV2OverwritePrompt(null);
      }
      showNotice('正在等待上一次相同意见的 WfForm 回读回执，请勿重复写入泛微 OA', 'info');
      return;
    }

    // Bind attempt strictly to unique attemptId + opinionHash + identity + session + TTL before sending to host.
    // revisionSeq is allocated ONLY after WfForm authoritative read-back confirms the write (registerConfirmedBackfill).
    // dispatchSeq is client-only ordering allocated at dispatch time so late receipts cannot overwrite newer opinions.
    // Detached attempts stay in dispatchedAttemptsRef for 30s so a re-review or bill switch cannot drop a valid late receipt.
    clearActiveAttempt();
    const attemptId = `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const opinionHash = currentOpinionHash;
    const ledgerId = curLedgerId;
    const localDispatchSeq = (localDispatchSeqRef.current += 1);
    const dispatchSeq = ledgerId
      ? allocateDispatchSeq(ledgerSyncStore, {
          userId: frozenFill.userId,
          sourceScope: frozenFill.sourceScope,
          requestId: meta.requestId,
          workflowId: meta.workflowId,
          ledgerId,
        })
      : 0;
    const action = classifyAdoptionAction(text);
    const timerId = window.setTimeout(() => {
      const cur = activeAttemptRef.current;
      if (cur?.attemptId === attemptId && !cur.consumed && !cur.detached) {
        cur.timerId = null;
        cur.detached = true;
        activeAttemptRef.current = null;
        setBackfillBusy(false);
        showNotice('未在限定时间内收到宿主 WfForm 权威回读回执，未计为采纳，请人工核对签批栏内容', 'warning');
      }
    }, 5000);
    const gcTimerId = window.setTimeout(() => {
      const entry = dispatchedAttemptsRef.current.get(attemptId);
      if (entry) {
        // Round 16 P2: If the user re-attached near the 30s TTL boundary, GC may fire before waitMs timer.
        // Unlock the foreground busy state cleanly instead of leaving the fill button permanently disabled.
        const wasForeground = activeAttemptRef.current?.attemptId === attemptId && !entry.detached;
        if (entry.timerId) window.clearTimeout(entry.timerId);
        entry.timerId = null;
        entry.gcTimerId = null;
        entry.consumed = true;
        dispatchedAttemptsRef.current.delete(attemptId);
        if (wasForeground) {
          activeAttemptRef.current = null;
          setBackfillBusy(false);
          showNotice('未在限定时间内收到宿主 WfForm 权威回读回执，未计为采纳，请人工核对签批栏内容', 'warning');
        }
      }
    }, 30_000);
    const attemptRecord: DispatchedFillAttempt = {
      attemptId,
      dispatchSeq,
      localDispatchSeq,
      correlationId: corrId,
      sessionEpoch: frozenFill.sessionEpoch,
      userId: frozenFill.userId,
      sourceScope: frozenFill.sourceScope,
      ledgerId,
      requestId: meta.requestId,
      workflowId: meta.workflowId,
      formId: meta.formId,
      nodeId: meta.nodeId,
      remarkFieldId: meta.remarkFieldId,
      opinionHash,
      opinion: text,
      pageBaselineHash: expectedBaselineForMatch,
      action,
      expiresAt: Date.now() + 30_000,
      timerId,
      gcTimerId,
      consumed: false,
      detached: false,
    };
    activeAttemptRef.current = attemptRecord;
    dispatchedAttemptsRef.current.set(attemptId, attemptRecord);

      if (overwriteConfirmed) {
        // Single-use overwrite challenge is consumed immediately upon host dispatch; never leave stale "确认覆盖" clickable.
        setV2OverwritePrompt(null);
      }
      dispatchedToHost = true;
      window.parent.postMessage(
        {
          type: 'haflow:fill-opinion-request',
          protocolVersion: '2.0',
          correlationId: corrId,
          payload: {
            attemptId,
            ledgerId: ledgerId || undefined,
            requestId: meta.requestId,
            workflowId: meta.workflowId,
            formId: meta.formId || undefined,
            nodeId: meta.nodeId,
            userId: meta.userId,
            configVersion: meta.configVersion,
            remarkFieldId: meta.remarkFieldId,
            opinion: text,
            opinionHash,
            expectedPageBaselineHash: freshPageHash || expectedPageHash || undefined,
            overwriteConfirmed,
            overwriteChallengeId: overwriteSnap?.overwriteChallengeId || undefined,
            overwriteBaselineHash: overwriteSnap?.overwriteBaselineHash || undefined,
          },
        },
        targetOrigin
      );
    } finally {
      if (fillOpSeqRef.current === frozenFill.fillOpSeq && !dispatchedToHost) {
        setBackfillBusy(false);
      }
    }
  };

  const handleIgnoreSuggestion = async () => {
    const activeRes = resultRef.current;
    if (reviewStatus !== 'ready' || !activeRes?.ledgerId) return;
    const activeReqId = contextRef.current.externalId.trim();
    const latestRec = getLedgerRecord(
      ledgerSyncStore,
      userIdRef.current,
      sourceScopeRef.current,
      activeReqId,
      activeRes.ledgerId
    );
    if (hasConfirmedOrPendingBackfill(latestRec)) {
      showNotice('当前预审记录已存在已确认或待同步回填，不能改为忽略；如需修订请修改意见后重新回填', 'warning');
      return;
    }
    const resp = await reportLedgerFeedback('ignored', opinionDraft.trim() || undefined);
    if (resp.suppressed) return;
    if (resp.ok) {
      showNotice('已记录为「忽略本次建议」，将用于评估规则命中率', 'info');
    } else {
      showNotice(resp.message || '记录忽略状态失败，请稍后重试', 'warning');
    }
  };

  const decisionMeta = result ? DECISION_META[result.item.decision] : null;
  const DecisionIcon = decisionMeta?.icon || ShieldCheck;

  return (
    <div className="min-h-dvh bg-[#F4F7FB] text-[#0F2544] p-3 flex flex-col">
      <div className="w-full max-w-lg mx-auto bg-white border border-[#DCE5F2] rounded-xl shadow-xs overflow-hidden flex flex-col flex-1">
        {/* Compact Embed Header */}
        <header className="px-3.5 py-2.5 bg-white border-b border-[#DCE5F2] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2.5 h-2.5 rounded-sm bg-gradient-to-br from-[#21569E] to-[#0D306F] shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h1 className="text-[13.5px] font-bold text-[#0D306F] truncate">HAFlow 审批副驾</h1>
                <span className="text-[10.5px] font-semibold px-1.5 py-0.5 rounded bg-[#EEF4FB] border border-[#C7D9F1] text-[#174A8D] shrink-0">
                  E9 Embed
                </span>
              </div>
              <div className="text-[11px] text-[#697D9B] truncate">
                {context.sourceSystem}
                {context.processName ? ` · ${context.processName}` : ''}
                {context.externalId ? ` · #${context.externalId}` : ''}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {userName && (
              <>
                {!result?.paymentPreReview && (
                  <button
                    type="button"
                    title="编辑/录入单据上下文"
                    onClick={() => setShowEditor((v) => !v)}
                    className="p-1.5 rounded-lg text-[#465B78] hover:bg-[#F4F7FB] hover:text-[#0D306F] cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  title="重新执行规则预审"
                  disabled={reviewing || !context.title.trim()}
                  onClick={() => void handleManualReReview(false)}
                  className="p-1.5 rounded-lg text-[#465B78] hover:bg-[#F4F7FB] hover:text-[#0D306F] disabled:opacity-40 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${reviewing ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  title={`退出登录（${userName}）`}
                  onClick={() => void handleLogout()}
                  className="p-1.5 rounded-lg text-[#697D9B] hover:bg-red-50 hover:text-red-700 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </>
            )}
          </div>
        </header>

        {/* Body */}
        <div className="p-3 space-y-2.5 flex-1 overflow-y-auto">
          {feedback && !result?.paymentPreReview && (
            <div
              role="status"
              className={`px-3 py-2 rounded-lg border text-[12px] font-medium ${
                feedback.tone === 'success'
                  ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]'
                  : feedback.tone === 'warning'
                    ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
                    : 'bg-[#EEF4FB] border-[#C7D9F1] text-[#174A8D]'
              }`}
            >
              {feedback.text}
            </div>
          )}

          {booting ? (
            <div className="py-10 text-center text-[12.5px] text-[#697D9B]">正在连接 HAFlow 审批引擎...</div>
          ) : !approvalPackEnabled ? (
            <div className="p-4 rounded-lg bg-[#FFF1F2] border border-[#FECDD3] text-[12.5px] text-[#9F1239] space-y-1">
              <div className="font-semibold flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>能力包未启用（pack-approval）</span>
              </div>
              <p>请在服务端设置 <code>HAFLOW_ENABLED_PACKS=e9-lite</code> 或 <code>approval-only</code> 后重启。</p>
            </div>
          ) : !userName ? (
            <form onSubmit={(e) => void handleLogin(e)} className="space-y-3 py-2">
              <div className="p-3 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] text-[12px] text-[#465B78] leading-relaxed">
                <div className="font-semibold text-[#0D306F] mb-0.5 flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-[#21569E]" />
                  <span>登录以加载您的个人审批规则</span>
                </div>
                审批意见仅做辅助预审与回填，最终签批提交始终在原泛微 OA 流程内完成。
              </div>
              {authError && (
                <div role="alert" className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-[12px] text-red-700">
                  {authError}
                </div>
              )}
              <div className="space-y-1">
                <label className="block text-[12px] font-medium text-[#465B78]" htmlFor="embed-id">
                  邮箱或账号
                </label>
                <input
                  id="embed-id"
                  type="text"
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="例如 shen.mz@xinghai.cn"
                  className={inputCls}
                />
              </div>
              <div className="space-y-1">
                <label className="block text-[12px] font-medium text-[#465B78]" htmlFor="embed-pwd">
                  密码
                </label>
                <input
                  id="embed-pwd"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="输入 HAFlow 登录密码"
                  className={inputCls}
                />
              </div>
              <button type="submit" disabled={loginBusy} className={`${btnPrimary} w-full justify-center`}>
                {loginBusy ? '登录中...' : '登录并开始预审'}
              </button>
            </form>
          ) : (
            <>
              {/* Context Summary Bar (hidden in payment readonly card to avoid duplicating facts or implying raw evidenceCount means missing) */}
              {context.title && !showEditor && !result?.paymentPreReview && (
                <div className="px-3 py-2 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] space-y-1">
                  <div className="text-[12.5px] font-semibold text-[#0F2544] leading-snug">{context.title}</div>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] text-[#697D9B]">
                    {context.applicant && <span>发起：{context.applicant}</span>}
                    {context.amountYuan ? (
                      <span>金额：{Number(context.amountYuan).toLocaleString('zh-CN')} 元</span>
                    ) : (
                      context.amountWan && <span>金额：{context.amountWan} 万元</span>
                    )}
                    <span>附件：{context.evidenceCount} 份</span>
                    {context.priority && <span>级别：{context.priority}</span>}
                  </div>
                </div>
              )}

              {/* Collapsible Manual Input / Override Form */}
              {showEditor && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    lastReviewedKeyRef.current = '';
                    void runPreReview(context, false);
                    setShowEditor(false);
                  }}
                  className="p-3 rounded-lg bg-[#F7FAFE] border border-[#C7D9F1] space-y-2.5 text-[12px]"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#0D306F]">当前审批单据上下文</span>
                    {!isInIframe && (
                      <button
                        type="button"
                        onClick={() =>
                          setContext({
                            ...EMPTY_CONTEXT,
                            externalId: 'E9-REQ-20261219-08',
                            title: '关于华东储能项目逆变器采购合同用印付款申请',
                            processName: '合同用印与大额付款审批',
                            processId: 'weaver_contract_pay',
                            formName: 'formtable_main_12',
                            sourceSystem: '泛微OA',
                            applicant: '张工（采购部）',
                            amountWan: '18.5',
                            priority: 'P1',
                            evidenceCount: 1,
                            isOverdue: false,
                            content: '拟采购组串式逆变器 12 台，合同总金额 18.5 万元，首付款 30%，请审批合同条款与付款条件。',
                          })
                        }
                        className="text-[11px] text-[#21569E] hover:underline cursor-pointer"
                      >
                        填入 E9 示例单据
                      </button>
                    )}
                  </div>
                  <input
                    required
                    value={context.title}
                    onChange={(e) => setContext({ ...context, title: e.target.value })}
                    placeholder="审批单标题（必填）"
                    className={inputCls}
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      value={context.processName}
                      onChange={(e) => setContext({ ...context, processName: e.target.value })}
                      placeholder="流程名称"
                      className={inputCls}
                    />
                    <input
                      value={context.applicant}
                      onChange={(e) => setContext({ ...context, applicant: e.target.value })}
                      placeholder="发起人"
                      className={inputCls}
                    />
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={context.amountWan}
                      onChange={(e) => setContext({ ...context, amountWan: e.target.value })}
                      placeholder="金额（万元）"
                      className={inputCls}
                    />
                    <input
                      type="number"
                      min="0"
                      value={context.evidenceCount}
                      onChange={(e) => setContext({ ...context, evidenceCount: Math.max(0, Number(e.target.value) || 0) })}
                      placeholder="附件数"
                      className={inputCls}
                    />
                  </div>
                  <textarea
                    rows={3}
                    value={context.content}
                    onChange={(e) => setContext({ ...context, content: e.target.value })}
                    placeholder="审批正文摘要 / 关键条款（可选）"
                    className={inputCls}
                  />
                  <div className="flex items-center justify-end gap-2">
                    {result && (
                      <button type="button" onClick={() => setShowEditor(false)} className={btnSecondary}>
                        收起
                      </button>
                    )}
                    <button type="submit" disabled={reviewing} className={btnPrimary}>
                      {reviewing ? '预审中...' : '立即预审'}
                    </button>
                  </div>
                </form>
              )}

              {reviewStatus === 'reviewing' && !result && (
                <div
                  data-testid="e9-reviewing-state"
                  role="status"
                  className="p-4 rounded-xl bg-[#F4F7FB] border border-[#C7D9F1] text-[12.5px] text-[#174A8D] flex items-center gap-2.5"
                >
                  <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
                  <span>正在按最新单据重新预审（旧建议已失效，请稍候）...</span>
                </div>
              )}

              {reviewStatus === 'failed' && !result && (
                <div
                  data-testid="e9-review-failed-state"
                  role="alert"
                  className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-[12px] text-red-800 space-y-2"
                >
                  <div className="font-semibold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>重新预审失败，旧审批建议已失效</span>
                  </div>
                  <p className="leading-relaxed">{reviewError || '无法获取最新预审结果，请勿依据历史意见审批。'}</p>
                  <button
                    type="button"
                    disabled={reviewing || !context.title.trim()}
                    onClick={() => void handleManualReReview(false)}
                    className={`${btnSecondary} text-red-800 border-red-300 hover:bg-red-100`}
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>重新预审</span>
                  </button>
                </div>
              )}

              {reviewError && reviewStatus !== 'failed' && (
                <div role="alert" className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-[12px] text-red-700">
                  {reviewError}
                </div>
              )}

              {/* Pre-Review Result */}
              {result?.paymentPreReview && !showEditor && (
                <div className="space-y-2.5">
                  <div className="px-3 py-2 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] text-[12px] font-semibold text-[#0F2544] leading-snug">
                    {context.title}
                  </div>
                  <ReadOnlyPaymentPreReviewCard data={result.paymentPreReview} externalId={context.externalId} />
                </div>
              )}

              {result && decisionMeta && !result.paymentPreReview && (
                <div className="space-y-3">
                  <div className={`p-3 rounded-xl border space-y-2 ${decisionMeta.toneClass}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11.5px] font-bold ${decisionMeta.badgeClass}`}>
                        <DecisionIcon className="w-3.5 h-3.5" />
                        <span>{decisionMeta.label}</span>
                      </span>
                      <span className="text-[11px] font-medium opacity-80">
                        {result.item.engineSource === 'llm_preference'
                          ? 'AI 深度预审'
                          : result.item.engineSource === 'rule'
                            ? '规则引擎命中'
                            : '保守兜底'}
                      </span>
                    </div>
                    <p className="text-[12.5px] leading-relaxed">{result.item.reason}</p>
                    {result.item.riskFlags.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {result.item.riskFlags.map((flag) => (
                          <span
                            key={flag}
                            className="px-1.5 py-0.5 rounded bg-white/80 border border-current/20 text-[11px] font-medium"
                          >
                            {flag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Knowledge Policy Citations (only when pack-knowledge returns matches) */}
                  {result.matchedKnowledgeRefs.length > 0 && (
                    <div className="p-3 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2] space-y-2">
                      <div className="text-[11.5px] font-semibold text-[#0D306F] flex items-center gap-1.5">
                        <BookOpen className="w-3.5 h-3.5 text-[#21569E]" />
                        <span>命中企业制度依据（{result.matchedKnowledgeRefs.length}）</span>
                      </div>
                      <ul className="space-y-1.5">
                        {result.matchedKnowledgeRefs.map((ref) => (
                          <li key={ref.id} className="text-[11.5px] text-[#465B78] border-l-2 border-[#21569E] pl-2">
                            <div className="font-semibold text-[#0F2544]">
                              {ref.title}
                              <span className="ml-1.5 text-[10.5px] font-normal text-[#697D9B]">[{ref.severity}]</span>
                            </div>
                            <div className="text-[11px] text-[#697D9B]">{ref.policyRef || ref.scenario}</div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {result.dataConflicts && result.dataConflicts.length > 0 && (
                    <div
                      data-testid="e9-data-conflict-alert"
                      className="p-3 rounded-lg bg-[#FFFBEB] border border-[#F59E0B] space-y-1.5 text-[11.5px] text-[#92400E]"
                    >
                      <div className="font-semibold flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        页面数据与服务端 REST 数据不一致（已禁止判定通过）
                      </div>
                      <ul className="space-y-0.5 pl-5 list-disc">
                        {result.dataConflicts.map((c) => (
                          <li key={c.field}>{c.reason}</li>
                        ))}
                      </ul>
                      <div className="text-[11px]">请刷新泛微流程页面或人工核对后再审批。</div>
                    </div>
                  )}

                  {/* Deterministic Weaver E9 Real Form Rules Checklist */}
                  {result.formValidationReport && result.formValidationReport.findings.length > 0 && (
                    <div
                      data-testid="e9-form-validation-card"
                      className="p-3 rounded-lg bg-white border border-[#DCE5F2] space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11.5px]">
                        <span className="font-semibold text-[#0D306F]">
                          {result.formValidationReport.formKind === 'employee_expense'
                            ? '报销表单自动核验'
                            : '付款/流程规则自动核验'}
                        </span>
                        <span className="text-[10.5px] text-[#697D9B]">
                          {result.activeProcessVersion ? `锁定版本 ${result.activeProcessVersion.startsWith('v') ? result.activeProcessVersion : `v${result.activeProcessVersion}`}` : ''}
                          {result.activeProcessVersion && result.appliedFieldMapping ? ' · ' : ''}
                          {result.autoEnrichedFromE9 ? '已自动读取泛微单据' : ''}
                          {result.autoEnrichedFromE9 && result.appliedFieldMapping ? ' · ' : ''}
                          {result.appliedFieldMapping ? `已套用映射 ${result.appliedFieldMapping.workflowId}` : ''}
                        </span>
                      </div>
                      <ul className="space-y-1.5 text-[11.5px]">
                        {result.formValidationReport.findings.map((f) => {
                          const badge =
                            f.status === 'pass'
                              ? 'bg-[#ECFDF5] text-[#065F46] border-[#A7F3D0]'
                              : f.status === 'missing'
                                ? 'bg-[#FFF1F2] text-[#9F1239] border-[#FECDD3]'
                                : f.status === 'warning'
                                  ? 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]'
                                  : 'bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]';
                          const text =
                            f.status === 'pass'
                              ? '通过'
                              : f.status === 'missing'
                                ? '待补项'
                                : f.status === 'warning'
                                  ? '需核对'
                                  : '未核验';
                          return (
                            <li key={f.code} className="rounded border border-[#E6EDF7] bg-[#F8FAFC] px-2.5 py-1.5 space-y-0.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-medium text-[#0F2544]">{f.label}</span>
                                <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${badge}`}>{text}</span>
                              </div>
                              <div className="text-[#465B78] leading-snug">{f.detail}</div>
                              {f.nextAction && <div className="text-[#92400E] text-[11px]">下一步：{f.nextAction}</div>}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  {/* Editable Opinion + Backfill Actions */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label htmlFor="embed-opinion" className="text-[12px] font-semibold text-[#0D306F]">
                        建议审批意见（可编辑）
                      </label>
                      <button
                        type="button"
                        disabled={aiBusy}
                        onClick={() => void handleManualReReview(true)}
                        className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#21569E] hover:text-[#174A8D] disabled:opacity-50 cursor-pointer"
                      >
                        <Sparkles className={`w-3.5 h-3.5 ${aiBusy ? 'animate-pulse' : ''}`} />
                        <span>{aiBusy ? 'AI 研判中...' : '深度 AI 研判'}</span>
                      </button>
                    </div>
                    <textarea
                      id="embed-opinion"
                      rows={3}
                      disabled={backfillBusy}
                      value={opinionDraft}
                      onChange={(e) => setOpinionDraft(e.target.value)}
                      placeholder="输入或由副驾生成可回填到泛微 OA 的审批意见..."
                      className={`${inputCls} disabled:opacity-65 disabled:cursor-not-allowed`}
                    />
                    {opinionDraft.length > E9_MAX_OPINION_LENGTH - 200 && (
                      <div
                        className={`text-[11px] text-right ${
                          opinionDraft.length > E9_MAX_OPINION_LENGTH ? 'text-[#9F1239] font-medium' : 'text-[#697D9B]'
                        }`}
                      >
                        {opinionDraft.length} / {E9_MAX_OPINION_LENGTH} 字
                      </div>
                    )}
                    {result.aiStatus === 'not_configured' && (
                      <div className="text-[11px] text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-md px-2.5 py-1.5">
                        {result.aiMessage}
                      </div>
                    )}
                    {hostUpgradeNotice && (
                      <div
                        data-testid="e9-loader-upgrade-notice"
                        className="text-[11px] text-[#92400E] bg-[#FFFBEB] border border-[#F59E0B] rounded-md px-2.5 py-1.5"
                      >
                        {hostUpgradeNotice}
                      </div>
                    )}
                    {activePendingOp && (
                      <div
                        data-testid="e9-pending-ledger-sync"
                        className="text-[11px] text-[#92400E] bg-[#FFFBEB] border border-[#F59E0B] rounded-md px-2.5 py-2 space-y-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="leading-snug min-w-0">
                            <div className="font-semibold text-[#92400E]">
                              {activePendingOp.syncStatus === 'in_flight'
                                ? '已回填至泛微 OA，台账同步中（未代表审批已提交）'
                                : activePendingOp.syncStatus === 'auth_blocked'
                                  ? '已回填至泛微 OA，台账同步受阻（权限校验失败）'
                                  : '已回填至泛微 OA，台账待同步（未代表审批已提交）'}
                            </div>
                            <div className="text-[10.5px] text-[#78350F] font-mono break-all mt-0.5">
                              单据 #{activePendingOp.requestId} · 台账 {activePendingOp.ledgerId} · seq={activePendingOp.revisionSeq} · {activePendingOp.attemptId}
                            </div>
                            {activePendingOp.errorMessage && (
                              <div className="text-[#92400E] mt-0.5">原因：{activePendingOp.errorMessage}（重试仅补录台账，不会重复写入泛微 OA）</div>
                            )}
                          </div>
                          <button
                            type="button"
                            disabled={activePendingOp.inFlightRetry}
                            onClick={() => void submitLedgerOp(activePendingOp, { fromUserAction: true })}
                            className="px-2 py-1 rounded bg-[#B45309] text-white font-medium hover:bg-[#92400E] disabled:opacity-50 shrink-0 cursor-pointer"
                          >
                            {activePendingOp.inFlightRetry ? '同步中...' : '重试同步台账'}
                          </button>
                        </div>
                      </div>
                    )}
                    {v2OverwritePrompt && (
                      <div className="text-[11px] text-[#92400E] bg-[#FFFBEB] border border-[#F59E0B] rounded-md px-2.5 py-2 flex items-center justify-between gap-2">
                        <span>泛微签批栏已有 {v2OverwritePrompt.existingLength} 字草稿，确认覆盖吗？</span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={backfillBusy}
                            onClick={() => void handleFillToHost(true)}
                            className="px-2 py-1 rounded bg-[#B45309] text-white font-medium hover:bg-[#92400E] disabled:opacity-50"
                          >
                            确认覆盖
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              notifyHostOverwriteCancel(v2OverwritePrompt.overwriteChallengeId);
                              setV2OverwritePrompt(null);
                            }}
                            className="px-2 py-1 rounded border border-[#CBD5E1] bg-white text-[#334155]"
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )}
                    <div className="flex items-center gap-2">
                      {isInIframe && hostUpgradeNotice ? (
                        <button type="button" onClick={() => void handleCopyOpinion()} className={`${btnPrimary} flex-1 justify-center`}>
                          <Copy className="w-3.5 h-3.5" />
                          <span>复制建议意见（只读降级）</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={backfillBusy}
                          onClick={() => void handleFillToHost(false)}
                          className={`${btnPrimary} flex-1 justify-center disabled:opacity-50`}
                        >
                          {isInIframe ? <Send className="w-3.5 h-3.5" /> : <ClipboardCheck className="w-3.5 h-3.5" />}
                          <span>{isInIframe ? (backfillBusy ? '校验并回填中...' : '一键回填到泛微 OA') : '复制建议意见'}</span>
                        </button>
                      )}
                      {isInIframe && !hostUpgradeNotice && (
                        <button type="button" onClick={() => void handleCopyOpinion()} className={btnSecondary} title="复制意见">
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {result.ledgerId && (
                        <button
                          type="button"
                          disabled={backfillBusy || currentHasBackfill}
                          onClick={() => void handleIgnoreSuggestion()}
                          className={`${btnSecondary} disabled:opacity-45 disabled:cursor-not-allowed`}
                          title={
                            currentHasBackfill
                              ? '当前预审记录已有已确认或待同步回填，不可改为忽略'
                              : '忽略本次建议并计入台账统计'
                          }
                        >
                          忽略
                        </button>
                      )}
                    </div>
                    {(activePendingOp || effectiveReportedAction) && (
                      <div className="text-[11px] text-[#465B78] flex items-center justify-between pt-0.5">
                        <span>
                          草稿状态：
                          <strong className="text-[#0D306F]">
                            {activePendingOp
                              ? activePendingOp.syncStatus === 'in_flight'
                                ? '已回填，台账同步中（待泛微人工提交）'
                                : activePendingOp.syncStatus === 'auth_blocked'
                                  ? '已回填，台账权限受阻（请核对 E9 映射）'
                                  : '已回填，台账待同步（待泛微人工提交）'
                              : effectiveReportedAction === 'adopted_direct'
                                ? '直接采纳草稿（已同步台账，待泛微人工提交）'
                                : effectiveReportedAction === 'adopted_edited'
                                  ? '改写后采纳草稿（已同步台账，待泛微人工提交）'
                                  : '已忽略'}
                          </strong>
                        </span>
                        {result.ledgerId && <span className="text-[#697D9B] font-mono text-[10.5px]">{result.ledgerId}</span>}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {historicalPendingOps.length > 0 && (
                <div
                  data-testid="e9-historical-pending-syncs"
                  className="text-[11px] text-[#7C2D12] bg-[#FFF7ED] border border-[#FDBA74] rounded-md px-2.5 py-2 space-y-1.5"
                >
                  <div className="font-semibold">当前单据历史预审待补录记录（{historicalPendingOps.length}，不影响当前预审结果）</div>
                  <ul className="space-y-1">
                    {historicalPendingOps.map((histOp) => (
                      <li
                        key={`${histOp.recordKey}:${histOp.attemptId}`}
                        className="flex items-center justify-between gap-2 bg-white/80 border border-[#FED7AA] rounded px-2 py-1"
                      >
                        <div className="min-w-0">
                          <div className="font-mono text-[10.5px] break-all">
                            台账 {histOp.ledgerId} · seq={histOp.revisionSeq} · {histOp.attemptId}
                          </div>
                          {histOp.errorMessage && (
                            <div className="text-[10.5px] text-[#9A3412] truncate">{histOp.errorMessage}</div>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={histOp.inFlightRetry}
                          onClick={() => void submitLedgerOp(histOp, { fromUserAction: true })}
                          className="px-2 py-0.5 rounded bg-[#C2410C] text-white font-medium hover:bg-[#9A3412] disabled:opacity-50 shrink-0 cursor-pointer"
                        >
                          {histOp.inFlightRetry ? '补录中...' : '补录此历史记录'}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {otherBillPending.length > 0 && (
                <div
                  data-testid="e9-other-bills-pending"
                  className="text-[10.5px] text-[#475569] bg-[#F8FAFC] border border-[#CBD5E1] rounded-md px-2.5 py-1.5"
                >
                  其他单据尚有待同步台账记录（切换回对应单据后可补录）：
                  {otherBillPending.map((item) => `#${item.requestId}（${item.pendingCount} 条）`).join('、')}
                </div>
              )}

              {!result && !showEditor && !reviewing && reviewStatus !== 'reviewing' && reviewStatus !== 'failed' && (
                <div className="py-6 text-center text-[12px] text-[#697D9B]">
                  等待泛微 OA 推送当前审批单据上下文…
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <footer className="px-3.5 py-2 bg-[#F4F7FB] border-t border-[#DCE5F2] flex items-center justify-between text-[11px] text-[#697D9B] shrink-0">
          <span className="truncate">
            {userName ? `${userName} · ${roleName || '审批人'}` : 'HAFlow · 零入侵旁挂副驾'}
          </span>
          <a
            href="/?module=approvalagent"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-0.5 text-[#21569E] hover:underline shrink-0"
          >
            <span>完整控制台</span>
            <ArrowUpRight className="w-3 h-3" />
          </a>
        </footer>
      </div>
    </div>
  );
}
