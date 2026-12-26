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
import { btnPrimary, btnSecondary, inputCls } from '../shared/ui';
import { ReadOnlyPaymentPreReviewCard } from './ReadOnlyPaymentPreReviewCard';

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
  const [userName, setUserName] = useState<string | null>(null);
  const [roleName, setRoleName] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);

  const [context, setContext] = useState<EmbedApprovalContext>(initialQuery.ctx);
  const [showEditor, setShowEditor] = useState(!initialQuery.hasSeed);
  const [reviewing, setReviewing] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [result, setResult] = useState<EmbedPreReviewResponse | null>(null);
  const [opinionDraft, setOpinionDraft] = useState('');
  const opinionDraftRef = useRef('');
  opinionDraftRef.current = opinionDraft;
  const [reportedAction, setReportedAction] = useState<EmbedPreReviewFeedbackAction | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'info' | 'warning'; text: string } | null>(null);
  const [trustedParentOrigin, setTrustedParentOrigin] = useState<string | null>(initialQuery.parentOrigin);
  const lastReviewedKeyRef = useRef<string>('');
  const readyAnnouncedRef = useRef(false);
  const trustedOriginRef = useRef<string | null>(initialQuery.parentOrigin);
  trustedOriginRef.current = trustedParentOrigin;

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

  const showNotice = useCallback((text: string, tone: 'success' | 'info' | 'warning' = 'success') => {
    setFeedback({ tone, text });
    window.setTimeout(() => {
      setFeedback((prev) => (prev?.text === text ? null : prev));
    }, 3600);
  }, []);

  const runPreReview = useCallback(
    async (ctx: EmbedApprovalContext, useAi = false) => {
      const cleanTitle = ctx.title.trim();
      if (!cleanTitle) {
        setReviewError('请先填写审批单标题，或等待泛微 OA 推送当前流程单据。');
        return;
      }
      if (useAi) setAiBusy(true);
      else setReviewing(true);
      setReviewError(null);

      try {
        const res = await apiRequest<EmbedPreReviewResponse>('/approval-agent/embed-pre-review', {
          method: 'POST',
          skipCache: true,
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
            useAi,
          },
        });
        setResult(res);
        setOpinionDraft(res.item.suggestedNote || '');
        setReportedAction(null);
        if (useAi) {
          showNotice(res.aiMessage, res.aiStatus === 'completed' ? 'success' : 'warning');
        }
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 401 && err.sessionInvalidated) {
          setMemoryAuthToken(null);
          setUserName(null);
          setRoleName(null);
          setAuthError('会话已失效，请重新登录');
        } else {
          setReviewError(err instanceof Error ? err.message : '预审请求失败，请稍后重试');
        }
      } finally {
        setReviewing(false);
        setAiBusy(false);
      }
    },
    [showNotice]
  );

  const exchangeEmbedTicket = useCallback(
    async (rawTicket: string, isMounted: () => boolean = () => true) => {
      const ticket = rawTicket.trim();
      if (ticket.length < 20) return false;
      try {
        const res = await apiRequest<{
          token: string;
          user: { name: string };
          role: { name: string };
        }>('/auth/embed-exchange', {
          method: 'POST',
          skipCache: true,
          body: { ticket, purpose: 'embed_approval_card' },
        });
        if (!isMounted()) return false;
        setMemoryAuthToken(res.token);
        setUserName(res.user.name);
        setRoleName(res.role.name);
        setAuthError(null);
        showNotice('已通过一次性免登票据安全登录', 'success');
        return true;
      } catch (err) {
        if (!isMounted()) return false;
        setAuthError(err instanceof Error ? err.message : '免登票据无效或已过期，请使用账号密码登录');
        return false;
      }
    },
    [showNotice]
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
          | { authenticated: true; token: string; user: { name: string }; role: { name: string } }
        >('/auth/session').catch(() => null);
        if (!active) return;
        if (sessRes && sessRes.authenticated && sessRes.token) {
          setMemoryAuthToken(sessRes.token);
          setUserName(sessRes.user.name);
          setRoleName(sessRes.role.name);
        }
      } finally {
        if (active) setBooting(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [exchangeEmbedTicket, initialQuery.ticket]);

  // v2 protocol session state (minimal locator -> locked manifest -> allowed fields)
  const v2CorrelationRef = useRef<string>('');
  const pendingBackfillFeedbackRef = useRef<{
    ledgerId: string;
    action: EmbedPreReviewFeedbackAction;
    opinion: string;
  } | null>(null);
  const v2MetaRef = useRef<{
    active: boolean;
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
  const [v2OverwritePrompt, setV2OverwritePrompt] = useState<{ opinion: string; existingLength: number } | null>(null);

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

      try {
        const resp = await fetch('/api/e9-workbench/runtime/resolve-manifest', {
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
          reason?: string;
          configVersion?: string;
          remarkFieldId?: string;
          commentWritable?: boolean;
          allowedFieldReadPlan?: unknown[];
        };
        v2MetaRef.current = {
          active: true,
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
    [showNotice]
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
        if (v2AbortRef.current) {
          v2AbortRef.current.abort();
          v2AbortRef.current = null;
        }
        v2CorrelationRef.current = '';
        v2MetaRef.current = { ...v2MetaRef.current, active: false, configVersion: '', commentWritable: false };
        setV2OverwritePrompt(null);
        setResult(null);
        lastReviewedKeyRef.current = '';
        return;
      }

      // ---- postMessage v2: minimal locator -> server-resolved locked manifest -> field read plan ----
      if (msg.type === 'haflow:locate-request' && msg.protocolVersion === '2.0' && msg.correlationId && msg.payload) {
        const corrId = msg.correlationId;
        v2CorrelationRef.current = corrId;
        setTrustedParentOrigin(event.origin);
        const p = msg.payload;
        const loc = {
          corrId,
          origin: event.origin,
          workflowId: String(p.workflowId ?? '').trim(),
          requestId: String(p.requestId ?? '').trim(),
          nodeId: String(p.nodeId ?? '').trim(),
          formId: String(p.formId ?? '').trim(),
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
        const ff = (p.formFields && typeof p.formFields === 'object' ? p.formFields : {}) as Record<string, unknown>;
        const incoming: EmbedApprovalContext = {
          externalId: String(loc.requestId ?? '').trim(),
          title: String(ff.title ?? `泛微流程单 #${String(loc.requestId ?? '')}`).trim(),
          content: String(ff.content ?? '').trim(),
          sourceSystem: 'weaver_oa_e9',
          processId: String(loc.workflowId ?? '').trim(),
          processName: String(ff.processName ?? '').trim(),
          formId: String(loc.formId ?? '').trim(),
          formName: String(ff.formName ?? '').trim(),
          applicant: String(ff.applicant ?? '').trim(),
          amountWan: '',
          // Keep amountYuan empty for v2 field-values so the server converts strictly via the locked mapping unit (yuan/wan/unknown).
          amountYuan: '',
          priority: '',
          evidenceCount: Array.isArray(p.attachmentRefs) ? p.attachmentRefs.length : 0,
          contactOwner: '',
          returnUrl: '',
          oaStatus: '',
          paymentReviewMode: false,
          isOverdue: false,
          formFields: ff,
          detailFields:
            p.detailFields && typeof p.detailFields === 'object' && !Array.isArray(p.detailFields)
              ? (p.detailFields as Record<string, unknown>)
              : undefined,
          attachmentRefs: Array.isArray(p.attachmentRefs) ? p.attachmentRefs : undefined,
          nodeId: String(loc.nodeId ?? '').trim() || undefined,
        };
        setContext(incoming);
        setShowEditor(false);
        lastReviewedKeyRef.current = '';
        showNotice('已按锁定配置读取授权字段并启动核验', 'info');
        return;
      }

      // ---- postMessage v2: fill result (incl. overwrite confirm & readonly block) ----
      if (msg.type === 'haflow:fill-opinion-result' && msg.protocolVersion === '2.0' && msg.payload) {
        const res = msg.payload;
        if (res.ok) {
          setV2OverwritePrompt(null);
          const pending = pendingBackfillFeedbackRef.current;
          pendingBackfillFeedbackRef.current = null;
          if (res.verifiedReadBack !== false) {
            if (pending && pending.ledgerId) {
              void apiRequest(`/approval-agent/embed-ledger/${encodeURIComponent(pending.ledgerId)}/feedback`, {
                method: 'POST',
                body: { action: pending.action, finalOpinion: pending.opinion },
              }).then(() => {
                setReportedAction(pending.action);
              }).catch(() => {});
            }
            showNotice('意见草稿已回填并回读确认，请在泛微 OA 中人工核对并提交审批（未自动提交）', 'success');
          } else {
            showNotice('未完成签批栏回读确认，暂未记录为已采纳，请人工核对意见内容', 'warning');
          }
        } else if (res.code === 'OVERWRITE_CONFIRM_REQUIRED') {
          pendingBackfillFeedbackRef.current = null;
          setV2OverwritePrompt({
            opinion: opinionDraftRef.current.trim(),
            existingLength: Number(res.existingLength || 0),
          });
          showNotice('签批栏已有内容，请确认是否覆盖', 'warning');
        } else {
          pendingBackfillFeedbackRef.current = null;
          showNotice(String(res.reason || '未执行意见草稿回填'), 'warning');
        }
        return;
      }

      // ---- postMessage v1 compatibility ----
      if (msg.type === 'haflow:approval-context' && msg.payload) {
        const p = msg.payload;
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
          showNotice(`已接收来自 ${incoming.sourceSystem} 的审批单据`, 'info');
        }
      }
    };

    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      if (v2AbortRef.current) v2AbortRef.current.abort();
    };
  }, [booting, isInIframe, approvalPackEnabled, exchangeEmbedTicket, isTrustedHostOrigin, resolveReplyOrigin, resolveV2Locate, showNotice]);

  // Automatically trigger deterministic pre-review once authenticated and context has a title
  useEffect(() => {
    if (booting || !userName || !approvalPackEnabled || !context.title.trim()) return;
    const key = JSON.stringify([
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
    ]);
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
        user: { name: string };
        role: { name: string };
      }>('/auth/login', {
        method: 'POST',
        body: { identifier: identifier.trim(), password },
      });
      setMemoryAuthToken(res.token);
      setUserName(res.user.name);
      setRoleName(res.role.name);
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
    setMemoryAuthToken(null);
    setUserName(null);
    setRoleName(null);
    setResult(null);
    lastReviewedKeyRef.current = '';
  };

  const reportLedgerFeedback = useCallback(
    async (action: EmbedPreReviewFeedbackAction, finalOpinion?: string) => {
      const ledgerId = result?.ledgerId;
      if (!ledgerId) return;
      try {
        await apiRequest(`/approval-agent/embed-ledger/${encodeURIComponent(ledgerId)}/feedback`, {
          method: 'POST',
          skipCache: true,
          body: {
            action,
            finalOpinion: finalOpinion !== undefined ? finalOpinion : null,
          },
        });
        setReportedAction(action);
      } catch {
        // Best-effort telemetry: never block the approver's OA backfill flow
      }
    },
    [result?.ledgerId]
  );

  const classifyAdoptionAction = (finalText: string): EmbedPreReviewFeedbackAction => {
    const initialSuggested = (result?.item.suggestedNote || '').trim();
    return finalText.trim() === initialSuggested ? 'adopted_direct' : 'adopted_edited';
  };

  const handleCopyOpinion = async () => {
    const text = opinionDraft.trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showNotice('已复制建议审批意见', 'success');
      void reportLedgerFeedback(classifyAdoptionAction(text), text);
    } catch {
      showNotice('浏览器未授予剪贴板权限，请手动全选复制', 'warning');
    }
  };

  const handleFillToHost = async (overwriteConfirmed = false) => {
    const text = opinionDraft.trim();
    if (!text) {
      showNotice('请先生成或填写审批意见', 'warning');
      return;
    }
    const targetOrigin = resolveReplyOrigin();
    if (isInIframe && targetOrigin) {
      if (v2MetaRef.current.active && v2CorrelationRef.current) {
        // P0-3 Scenario B: Re-verify live server request/workflow/node/version write permission BEFORE posting backfill!
        const token = getMemoryAuthToken();
        try {
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (token) headers.Authorization = `Bearer ${token}`;
          const resp = await fetch('/api/e9-workbench/runtime/check-backfill', {
            method: 'POST',
            headers,
            credentials: 'same-origin',
            body: JSON.stringify({
              requestId: v2MetaRef.current.requestId,
              workflowId: v2MetaRef.current.workflowId,
              formId: v2MetaRef.current.formId || undefined,
              nodeId: v2MetaRef.current.nodeId,
              configVersion: v2MetaRef.current.configVersion,
              ledgerId: result?.ledgerId || undefined,
              snapshotHash: result?.snapshotHash || undefined,
            }),
          });
          if (!resp.ok) {
            pendingBackfillFeedbackRef.current = null;
            setV2OverwritePrompt(null);
            showNotice('无法实时校验当前节点写权限，已阻止意见回填', 'warning');
            return;
          }
          const check = (await resp.json()) as { allowed?: boolean; code?: string; reason?: string; shouldReReview?: boolean };
          if (!check.allowed) {
            pendingBackfillFeedbackRef.current = null;
            setV2OverwritePrompt(null);
            if (check.shouldReReview) {
              setOpinionDraft('');
              lastReviewedKeyRef.current = '';
              showNotice(check.reason || '单据状态或关键数据已变化，旧意见已作废，正在重新核验', 'warning');
              void runPreReview(context, false);
            } else {
              showNotice(check.reason || '当前单据或节点不允许回填意见', 'warning');
            }
            return;
          }
        } catch {
          pendingBackfillFeedbackRef.current = null;
          setV2OverwritePrompt(null);
          showNotice('实时校验当前节点写权限失败，已阻止意见回填', 'warning');
          return;
        }
        // P1-2: Defer adoption feedback strictly until host returns haflow:fill-opinion-result { ok: true, verifiedReadBack: true }!
        pendingBackfillFeedbackRef.current = result?.ledgerId
          ? { ledgerId: result.ledgerId, action: classifyAdoptionAction(text), opinion: text }
          : null;
        window.parent.postMessage(
          {
            type: 'haflow:fill-opinion-request',
            protocolVersion: '2.0',
            correlationId: v2CorrelationRef.current,
            payload: {
              ledgerId: result?.ledgerId || undefined,
              requestId: v2MetaRef.current.requestId,
              workflowId: v2MetaRef.current.workflowId,
              formId: v2MetaRef.current.formId || undefined,
              nodeId: v2MetaRef.current.nodeId,
              userId: v2MetaRef.current.userId,
              configVersion: v2MetaRef.current.configVersion,
              remarkFieldId: v2MetaRef.current.remarkFieldId,
              opinion: text,
              overwriteConfirmed,
            },
          },
          targetOrigin
        );
        return;
      }
      window.parent.postMessage(
        {
          type: 'haflow:fill-opinion',
          version: '1.0',
          payload: {
            ledgerId: result?.ledgerId || undefined,
            externalId: context.externalId || result?.item.targetId || '',
            decision: result?.item.decision || 'must_review',
            opinion: text,
            riskFlags: result?.item.riskFlags || [],
            matchedRuleName: result?.item.matchedRuleName || null,
          },
        },
        targetOrigin
      );
      showNotice('已发送回填指令至宿主 OA 页面，请核对后点击提交', 'success');
      void reportLedgerFeedback(classifyAdoptionAction(text), text);
    } else {
      void handleCopyOpinion();
    }
  };

  const handleIgnoreSuggestion = async () => {
    if (!result?.ledgerId) return;
    await reportLedgerFeedback('ignored', opinionDraft.trim() || undefined);
    showNotice('已记录为「忽略本次建议」，将用于评估规则命中率', 'info');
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
                  onClick={() => void runPreReview(context, false)}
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

              {reviewError && (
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
                        onClick={() => void runPreReview(context, true)}
                        className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#21569E] hover:text-[#174A8D] disabled:opacity-50 cursor-pointer"
                      >
                        <Sparkles className={`w-3.5 h-3.5 ${aiBusy ? 'animate-pulse' : ''}`} />
                        <span>{aiBusy ? 'AI 研判中...' : '深度 AI 研判'}</span>
                      </button>
                    </div>
                    <textarea
                      id="embed-opinion"
                      rows={3}
                      value={opinionDraft}
                      onChange={(e) => setOpinionDraft(e.target.value)}
                      placeholder="输入或由副驾生成可回填到泛微 OA 的审批意见..."
                      className={inputCls}
                    />
                    {result.aiStatus === 'not_configured' && (
                      <div className="text-[11px] text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-md px-2.5 py-1.5">
                        {result.aiMessage}
                      </div>
                    )}
                    {v2OverwritePrompt && (
                      <div className="text-[11px] text-[#92400E] bg-[#FFFBEB] border border-[#F59E0B] rounded-md px-2.5 py-2 flex items-center justify-between gap-2">
                        <span>泛微签批栏已有 {v2OverwritePrompt.existingLength} 字草稿，确认覆盖吗？</span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleFillToHost(true)}
                            className="px-2 py-1 rounded bg-[#B45309] text-white font-medium hover:bg-[#92400E]"
                          >
                            确认覆盖
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              pendingBackfillFeedbackRef.current = null;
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
                      <button type="button" onClick={() => void handleFillToHost(false)} className={`${btnPrimary} flex-1 justify-center`}>
                        {isInIframe ? <Send className="w-3.5 h-3.5" /> : <ClipboardCheck className="w-3.5 h-3.5" />}
                        <span>{isInIframe ? '一键回填到泛微 OA' : '复制建议意见'}</span>
                      </button>
                      {isInIframe && (
                        <button type="button" onClick={() => void handleCopyOpinion()} className={btnSecondary} title="复制意见">
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {result.ledgerId && (
                        <button
                          type="button"
                          onClick={() => void handleIgnoreSuggestion()}
                          className={btnSecondary}
                          title="忽略本次建议并计入台账统计"
                        >
                          忽略
                        </button>
                      )}
                    </div>
                    {reportedAction && (
                      <div className="text-[11px] text-[#465B78] flex items-center justify-between pt-0.5">
                        <span>
                          草稿动作已记录：
                          <strong className="text-[#0D306F]">
                            {reportedAction === 'adopted_direct'
                              ? '直接采纳草稿（待泛微人工提交）'
                              : reportedAction === 'adopted_edited'
                                ? '改写后采纳草稿（待泛微人工提交）'
                                : '已忽略'}
                          </strong>
                        </span>
                        {result.ledgerId && <span className="text-[#697D9B] font-mono text-[10.5px]">{result.ledgerId}</span>}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {!result && !showEditor && !reviewing && (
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
