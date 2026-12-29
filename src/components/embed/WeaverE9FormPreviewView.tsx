import { ArrowLeft, Link2, PanelRightClose, PanelRightOpen, PenLine } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  E9_REQUIRED_BACKFILL_CAPABILITIES,
  computeSha256Hex,
  normalizeOpinionText,
} from '../../utils/e9Protocol';
import { WeaverE9ExpenseForm } from './WeaverE9ExpenseForm';
import { WeaverE9PaymentForm } from './WeaverE9PaymentForm';
import {
  INITIAL_EXPENSE_FORM,
  INITIAL_PAYMENT_FORM,
  type E9ExpenseFormState,
  type E9FormKind,
  type E9PaymentFormState,
} from './weaverE9FormTypes';

const DEMO_LOADER_VERSION = '2.1.0';
const DEMO_PROTOCOL_REVISION = '2026-12-e9-r7';
const DEMO_NODE_ID = 'n_demo_approve';
const DEMO_USER_ID = 'demo-approver';

function readInitialFormKind(): E9FormKind {
  if (typeof window === 'undefined') return 'payment';
  const f = new URLSearchParams(window.location.search).get('form');
  return f === 'expense' ? 'expense' : 'payment';
}

export function WeaverE9FormPreviewView() {
  const [formKind, setFormKind] = useState<E9FormKind>(() => readInitialFormKind());
  const [expenseForm, setExpenseForm] = useState<E9ExpenseFormState>(INITIAL_EXPENSE_FORM);
  const [paymentForm, setPaymentForm] = useState<E9PaymentFormState>(INITIAL_PAYMENT_FORM);
  const [activeSubTab, setActiveSubTab] = useState<'form' | 'flow' | 'status' | 'res'>('form');
  const [footerTab, setFooterTab] = useState<'log' | 'related'>('log');
  const [signOpinion, setSignOpinion] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [frameReady, setFrameReady] = useState(false);
  const [planReady, setPlanReady] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const corrIdRef = useRef<string>('');
  const signOpinionRef = useRef<string>('');
  signOpinionRef.current = signOpinion;
  const overwriteChallengesRef = useRef<Map<string, { baselineHash: string; requestId: string; workflowId: string }>>(
    new Map()
  );
  const planReadyRef = useRef(false);
  planReadyRef.current = planReady;
  const lastPushedPayloadKeyRef = useRef('');

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((prev) => (prev === msg ? null : prev));
    }, 3600);
  }, []);

  const currentPayload = useMemo(() => {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    if (formKind === 'expense') {
      const totalYuan = Number(
        expenseForm.rows.reduce((s, r) => s + (Number(r.taxIncludedYuan) || 0), 0).toFixed(2)
      );
      const totalWan = Number((totalYuan / 10000).toFixed(4));
      return {
        sourceSystem: '泛微OA（本地演示）',
        externalId: expenseForm.requestId,
        processId: 'wf_employee_expense_e9',
        formId: '-9001',
        processName: '员工通用费用报销',
        formName: '员工通用费用报销',
        title: `${expenseForm.reason || '员工通用费用报销'}（${totalYuan.toLocaleString('zh-CN')} 元）`,
        applicant: `${expenseForm.reimburseUser}（${expenseForm.reimburseDept}）`,
        amountYuan: totalYuan,
        amountWan: totalWan,
        evidenceCount: expenseForm.invoices.length,
        evidenceStatus: 'available' as const,
        evidenceItems: [] as Array<Record<string, unknown>>,
        contactOwner: '',
        returnUrl: `${origin}/e9-forms?form=expense`,
        oaStatus: '待审批（本地演示未提交）',
        paymentReviewMode: false,
        content: [
          `流程类型：员工通用费用报销`,
          `报销人：${expenseForm.reimburseUser}`,
          `费用归属：${expenseForm.expenseOwner}`,
          `费用性质：${expenseForm.expenseNature}`,
          `币种：${expenseForm.currency}`,
          `是否银企直联：${expenseForm.isBankDirect}`,
          `是否向公司支取备用金：${expenseForm.hasPettyCash}`,
          `报销金额是否在申请标准内：${expenseForm.withinStandard}`,
          expenseForm.overStandardReason ? `超标原因：${expenseForm.overStandardReason}` : '',
          `价税合计：${totalYuan} 元`,
        ]
          .filter(Boolean)
          .join('\n'),
        formFields: {
          amount_yuan: totalYuan,
          amount_wan: totalWan,
          expense_owner: expenseForm.expenseOwner,
          expense_nature: expenseForm.expenseNature,
          is_bank_direct: expenseForm.isBankDirect === '是',
          has_petty_cash: expenseForm.hasPettyCash === '是',
          within_standard: expenseForm.withinStandard === '是',
          over_standard_reason: expenseForm.overStandardReason,
          currency: expenseForm.currency,
          reimburse_user: expenseForm.reimburseUser,
        },
      };
    }

    const totalYuan = Number(
      paymentForm.rows.reduce((s, r) => s + (Number(r.taxIncludedYuan) || 0), 0).toFixed(2)
    );
    const totalWan = Number((totalYuan / 10000).toFixed(4));
    const ratioPct =
      paymentForm.contractAmountYuan > 0
        ? Number(((totalYuan / paymentForm.contractAmountYuan) * 100).toFixed(2))
        : 0;

    const evidenceItems =
      paymentForm.evidenceMode === 'available'
        ? [
            {
              id: 'ev-accept-e9',
              name: '项目服务验收证明_Q2.txt',
              category: '验收证明',
              readStatus: 'ok' as const,
              authorized: true,
              url: `${origin}/demo/e9-attachments/accept-proof-e9-pay`,
            },
            {
              id: 'ev-contract-e9',
              name: '年度维保框架合同_HT-2026-YW-018.txt',
              category: '合同',
              readStatus: 'ok' as const,
              authorized: true,
              url: `${origin}/demo/e9-attachments/contract-e9-pay`,
            },
          ]
        : paymentForm.evidenceMode === 'unauthorized'
          ? [
              {
                id: 'ev-unauth-e9',
                name: '项目服务验收证明_Q2.pdf',
                category: '验收证明',
                readStatus: 'unauthorized' as const,
                authorized: false,
                url: `${origin}/demo/e9-attachments/forbidden-not-allowed`,
              },
            ]
          : paymentForm.evidenceMode === 'unreadable'
            ? [
                {
                  id: 'ev-fail-e9',
                  name: '项目服务验收证明_Q2.pdf',
                  category: '验收证明',
                  readStatus: 'failed' as const,
                  url: `${origin}/demo/e9-attachments/timeout`,
                },
              ]
            : [];

    return {
      sourceSystem: '泛微OA（本地演示）',
      externalId: paymentForm.requestId,
      processId: paymentForm.processIdEnabled ? 'wf_expense_pay_e9' : '',
      formId: '-9002',
      processName: '费用款项支付',
      formName: '费用款项支付',
      title: `${paymentForm.reason || '费用款项支付'}（${totalYuan.toLocaleString('zh-CN')} 元）`,
      applicant: `${paymentForm.reimburseUser}（${paymentForm.reimburseDept}）`,
      amountYuan: totalYuan,
      amountWan: totalWan,
      evidenceCount: evidenceItems.length,
      evidenceStatus: paymentForm.evidenceMode,
      evidenceItems,
      contactOwner: paymentForm.contactOwner,
      returnUrl: `${origin}/e9-forms?form=payment`,
      oaStatus: '待审批（预审未改动状态）',
      paymentReviewMode: true,
      content: [
        `流程类型：费用款项支付`,
        `付款类型：${paymentForm.paymentType}`,
        `费用性质：${paymentForm.expenseNature}`,
        `是否有合同：${paymentForm.hasContract}`,
        `合同编号：${paymentForm.contractNo}`,
        `合同金额（含税）：${paymentForm.contractAmountYuan} 元`,
        `本次付款比例：${ratioPct}%`,
        `供应商：${paymentForm.supplierName}`,
        `付款金额（原币）：${totalYuan} 元`,
      ].join('\n'),
      formFields: {
        amount_yuan: totalYuan,
        amount_wan: totalWan,
        payment_type: paymentForm.paymentType,
        expense_nature: paymentForm.expenseNature,
        has_contract: paymentForm.hasContract === '是',
        contract_amount_yuan: paymentForm.contractAmountYuan,
        payment_ratio: ratioPct,
        is_bank_direct: paymentForm.isBankDirect === '是',
        is_outsourcing: paymentForm.isOutsourcing === '是',
        supplier_name: paymentForm.supplierName,
        currency: paymentForm.currency,
      },
    };
  }, [expenseForm, formKind, paymentForm]);

  const currentPayloadRef = useRef(currentPayload);
  currentPayloadRef.current = currentPayload;

  const buildV2Locator = useCallback(() => {
    const p = currentPayloadRef.current;
    return {
      requestId: p.externalId,
      workflowId: p.processId || 'wf_expense_pay_e9',
      formId: p.formId,
      nodeId: DEMO_NODE_ID,
      userId: DEMO_USER_ID,
      loaderVersion: DEMO_LOADER_VERSION,
      protocolRevision: DEMO_PROTOCOL_REVISION,
      capabilities: Array.from(E9_REQUIRED_BACKFILL_CAPABILITIES),
    };
  }, []);

  const buildV2FieldSnapshot = useCallback(() => {
    const p = currentPayloadRef.current;
    const locator = buildV2Locator();
    const commentNormalized = normalizeOpinionText(signOpinionRef.current);
    const amountRaw = String(p.amountYuan ?? '').trim();
    const mainEntries = [
      {
        semanticKey: 'amount',
        physicalFieldId: 'amount_yuan',
        status: amountRaw ? 'value' : 'empty',
        value: amountRaw,
        unit: 'yuan',
      },
      {
        semanticKey: 'title',
        physicalFieldId: 'requestname',
        status: p.title ? 'value' : 'empty',
        value: String(p.title || ''),
      },
    ];
    const normalizeVal = (raw: string, unit?: string): string => {
      const s = String(raw || '').replace(/\r\n?/g, '\n').trim();
      if (!s) return '';
      if (unit === 'yuan' || unit === 'wan') {
        const cleaned = s.replace(/[,\s￥¥]/g, '');
        if (/^[+-]?\d+(?:\.\d+)?$/.test(cleaned)) {
          const sign = cleaned.startsWith('-') ? '-' : '';
          const unsigned = cleaned.replace(/^[+-]/, '');
          const parts = unsigned.split('.');
          const intPart = parts[0] || '0';
          const fracPart = parts[1] || '';
          const shift = unit === 'wan' ? 6 : 2;
          const paddedFrac = (fracPart + '0000000').slice(0, shift);
          const extraFrac = fracPart.slice(shift);
          if (/^0*$/.test(extraFrac)) {
            const combined = (intPart + paddedFrac).replace(/^0+(?=\d)/, '') || '0';
            return `fen:${sign && combined !== '0' ? sign : ''}${combined}`;
          }
          return `dec:${sign}${intPart}.${fracPart.replace(/0+$/, '') || '0'}`;
        }
      }
      return `str:${s}`;
    };
    const canonicalMain = mainEntries
      .map((m) => ({
        s: m.semanticKey,
        p: m.physicalFieldId,
        st: m.status,
        v: m.status === 'value' ? normalizeVal(m.value, m.unit) : '',
      }))
      .sort((a, b) => `${a.s}:${a.p}`.localeCompare(`${b.s}:${b.p}`));
    const pageBaseline = {
      main: mainEntries,
      details: [] as Array<Record<string, unknown>>,
      attachments: [] as Array<Record<string, unknown>>,
      truncated: false,
      readErrorCount: 0,
    };
    const pageBaselineHash = computeSha256Hex(
      JSON.stringify({
        main: canonicalMain,
        details: [],
        attachments: [],
        truncated: false,
        readErrorCount: 0,
      })
    ).slice(0, 32);
    return {
      locator,
      formFields: {
        ...p.formFields,
        title: p.title,
        content: p.content,
        processName: p.processName,
        formName: p.formName,
        applicant: p.applicant,
        paymentReviewMode: p.paymentReviewMode,
        evidenceItems: p.evidenceItems,
        evidenceStatus: p.evidenceStatus,
        evidenceCount: p.evidenceCount,
        contactOwner: p.contactOwner,
        returnUrl: p.returnUrl,
        oaStatus: p.oaStatus,
      },
      evidenceItems: p.evidenceItems,
      evidenceStatus: p.evidenceStatus,
      evidenceCount: p.evidenceCount,
      contactOwner: p.contactOwner,
      returnUrl: p.returnUrl,
      oaStatus: p.oaStatus,
      paymentReviewMode: p.paymentReviewMode,
      pageBaseline,
      pageBaselineHash,
      readErrorCount: 0,
      commentState: {
        status: 'ok' as const,
        hash: computeSha256Hex(commentNormalized),
        length: commentNormalized.length,
      },
    };
  }, [buildV2Locator]);

  // Expose a local WfForm shim backed by live React refs so the demo page speaks the real v2.1.0 contract
  useEffect(() => {
    const w = window as unknown as {
      WfForm?: {
        getBaseInfo: () => Record<string, string>;
        getFieldCurViewAttr: (fieldId: string) => string;
        getFieldValue: (fieldId: string) => string;
        changeFieldValue: (fieldId: string, payload: { value?: string }) => boolean;
      };
    };
    w.WfForm = {
      getBaseInfo: () => {
        const loc = buildV2Locator();
        return {
          requestid: loc.requestId,
          workflowid: loc.workflowId,
          formid: loc.formId,
          nodeid: loc.nodeId,
          isbill: '1',
          currentuserid: loc.userId,
          nodetype: '1',
        };
      },
      getFieldCurViewAttr: (fieldId: string) => (fieldId === 'remark' ? '2' : '1'),
      getFieldValue: (fieldId: string) => {
        const p = currentPayloadRef.current;
        if (fieldId === 'remark') return signOpinionRef.current;
        if (fieldId === 'requestname') return p.title;
        if (fieldId === 'amount_yuan') return String(p.amountYuan);
        return '';
      },
      changeFieldValue: (fieldId: string, payload: { value?: string }) => {
        if (fieldId !== 'remark') return false;
        const nextVal = String(payload?.value ?? '');
        signOpinionRef.current = nextVal;
        setSignOpinion(nextVal);
        return true;
      },
    };
  }, [buildV2Locator]);

  const sendLocateRequest = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    const corrId = `e9-demo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    corrIdRef.current = corrId;
    setPlanReady(false);
    planReadyRef.current = false;
    lastPushedPayloadKeyRef.current = '';
    win.postMessage(
      {
        type: 'haflow:locate-request',
        protocolVersion: '2.0',
        correlationId: corrId,
        payload: buildV2Locator(),
      },
      window.location.origin
    );
  }, [buildV2Locator]);

  const pushFieldValuesToFrame = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win || !frameReady || !planReadyRef.current || !corrIdRef.current) return;
    const snap = buildV2FieldSnapshot();
    const key = `${corrIdRef.current}|${snap.pageBaselineHash}|${snap.evidenceStatus}|${snap.evidenceCount}|${snap.paymentReviewMode}|${snap.formFields.content}`;
    if (lastPushedPayloadKeyRef.current === key) return;
    lastPushedPayloadKeyRef.current = key;
    win.postMessage(
      {
        type: 'haflow:field-values',
        protocolVersion: '2.0',
        correlationId: corrIdRef.current,
        payload: snap,
      },
      window.location.origin
    );
  }, [buildV2FieldSnapshot, frameReady]);

  // Listen for iframe readiness & v2.1.0 thin-loader protocol messages (strict same-origin + source checks)
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (iframeRef.current?.contentWindow && event.source !== iframeRef.current.contentWindow) return;
      const data = event.data as {
        type?: string;
        protocolVersion?: string;
        correlationId?: string;
        payload?: Record<string, unknown>;
      } | null;
      if (!data || typeof data !== 'object') return;
      const win = iframeRef.current?.contentWindow;
      if (!win) return;

      if (data.type === 'haflow:embed-ready') {
        setFrameReady(true);
        sendLocateRequest();
        return;
      }

      if (data.type === 'haflow:field-read-plan' && data.protocolVersion === '2.0') {
        if (data.correlationId !== corrIdRef.current) return;
        const allowed = Boolean(data.payload?.allowed);
        if (!allowed) return;
        setPlanReady(true);
        planReadyRef.current = true;
        const snap = buildV2FieldSnapshot();
        lastPushedPayloadKeyRef.current = `${corrIdRef.current}|${snap.pageBaselineHash}|${snap.evidenceStatus}|${snap.evidenceCount}|${snap.paymentReviewMode}|${snap.formFields.content}`;
        win.postMessage(
          {
            type: 'haflow:field-values',
            protocolVersion: '2.0',
            correlationId: corrIdRef.current,
            payload: snap,
          },
          window.location.origin
        );
        return;
      }

      if (data.type === 'haflow:reread-page-request' && data.protocolVersion === '2.0') {
        if (data.correlationId !== corrIdRef.current) return;
        const rereadId = String(data.payload?.rereadId || '');
        win.postMessage(
          {
            type: 'haflow:reread-page-result',
            protocolVersion: '2.0',
            correlationId: corrIdRef.current,
            payload: {
              rereadId,
              ...buildV2FieldSnapshot(),
            },
          },
          window.location.origin
        );
        return;
      }

      if (data.type === 'haflow:overwrite-cancel' && data.protocolVersion === '2.0') {
        const challengeId = String(data.payload?.overwriteChallengeId || '');
        if (challengeId) overwriteChallengesRef.current.delete(challengeId);
        return;
      }

      if (data.type === 'haflow:fill-opinion-request' && data.protocolVersion === '2.0' && data.payload) {
        if (data.correlationId !== corrIdRef.current) return;
        const p = data.payload;
        const attemptId = String(p.attemptId || '');
        const ledgerId = typeof p.ledgerId === 'string' ? p.ledgerId : '';
        const requestId = String(p.requestId || '');
        const workflowId = String(p.workflowId || '');
        const formId = String(p.formId || '');
        const nodeId = String(p.nodeId || '');
        const remarkFieldId = String(p.remarkFieldId || 'remark');
        const opinion = String(p.opinion ?? '');
        const normalizedTarget = normalizeOpinionText(opinion);
        const opinionHash = String(p.opinionHash || computeSha256Hex(normalizedTarget));
        const overwriteConfirmed = Boolean(p.overwriteConfirmed);
        const overwriteChallengeId = String(p.overwriteChallengeId || '');
        const overwriteBaselineHash = String(p.overwriteBaselineHash || '');

        const replyResult = (payload: Record<string, unknown>) => {
          win.postMessage(
            {
              type: 'haflow:fill-opinion-result',
              protocolVersion: '2.0',
              correlationId: corrIdRef.current,
              payload: {
                attemptId,
                ...(ledgerId ? { ledgerId } : {}),
                requestId,
                workflowId,
                formId,
                nodeId,
                remarkFieldId,
                opinionHash,
                ...payload,
              },
            },
            window.location.origin
          );
        };

        const wf = (window as unknown as {
          WfForm?: {
            getBaseInfo: () => Record<string, string>;
            getFieldValue: (fid: string) => string;
            changeFieldValue: (fid: string, obj: { value?: string }) => boolean;
          };
        }).WfForm;
        if (!wf) {
          replyResult({ ok: false, verifiedReadBack: false, reason: '未检测到宿主 WfForm 对象' });
          return;
        }
        const base = wf.getBaseInfo();
        if (
          base.requestid !== requestId ||
          base.workflowid !== workflowId ||
          base.formid !== formId ||
          base.nodeid !== nodeId
        ) {
          replyResult({
            ok: false,
            verifiedReadBack: false,
            code: 'READBACK_CONTEXT_CHANGED',
            reason: '单据身份已变化，已阻止写入',
          });
          return;
        }

        const existingNorm = normalizeOpinionText(wf.getFieldValue(remarkFieldId));
        const existingHash = computeSha256Hex(existingNorm);
        if (existingNorm && existingNorm !== normalizedTarget) {
          if (!overwriteConfirmed) {
            const challengeId = `ow-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
            overwriteChallengesRef.current.set(challengeId, {
              baselineHash: existingHash,
              requestId,
              workflowId,
            });
            replyResult({
              ok: false,
              verifiedReadBack: false,
              code: 'OVERWRITE_CONFIRM_REQUIRED',
              overwriteChallengeId: challengeId,
              overwriteBaselineHash: existingHash,
              existingLength: existingNorm.length,
            });
            return;
          }
          const challenge = overwriteChallengesRef.current.get(overwriteChallengeId);
          overwriteChallengesRef.current.delete(overwriteChallengeId);
          if (
            !challenge ||
            challenge.requestId !== requestId ||
            challenge.workflowId !== workflowId ||
            challenge.baselineHash !== overwriteBaselineHash ||
            challenge.baselineHash !== existingHash
          ) {
            replyResult({
              ok: false,
              verifiedReadBack: false,
              reason: '签批栏原文已变化或覆盖确认已失效，请重新确认',
            });
            return;
          }
        }

        const wrote = wf.changeFieldValue(remarkFieldId, { value: opinion });
        const readBackNorm = normalizeOpinionText(wf.getFieldValue(remarkFieldId));
        if (!wrote || readBackNorm !== normalizedTarget) {
          replyResult({
            ok: false,
            verifiedReadBack: false,
            reason: 'WfForm 回读内容与待写入意见不一致，未计为成功',
          });
          return;
        }

        replyResult({
          ok: true,
          verifiedReadBack: true,
          method: 'WfForm.changeFieldValue',
        });
        showNotice('已通过 v2.1.0 协议与 WfForm 回读校验将意见回填至「签字意见」（本地演示，未自动提交）');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [buildV2FieldSnapshot, sendLocateRequest, showNotice]);

  // Push live form edits to HAFlow card via v2 field-values (light debounce so typing feels responsive)
  useEffect(() => {
    if (!frameReady || !planReady || !drawerOpen) return;
    const timer = window.setTimeout(() => {
      pushFieldValuesToFrame();
    }, 220);
    return () => window.clearTimeout(timer);
  }, [currentPayload, drawerOpen, frameReady, planReady, pushFieldValuesToFrame]);

  const switchForm = (next: E9FormKind) => {
    setFormKind(next);
    setActiveSubTab('form');
    overwriteChallengesRef.current.clear();
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('form', next);
      window.history.replaceState(null, '', url.pathname + url.search);
    } catch {
      // ignore restricted history environments
    }
    window.setTimeout(() => {
      if (frameReady) sendLocateRequest();
    }, 0);
  };

  const titleName = formKind === 'expense' ? '员工通用费用报销' : '费用款项支付';
  const embedSrc = `/embed/approval-card?parentOrigin=${encodeURIComponent(window.location.origin)}&demoHost=e9-forms`;

  return (
    <div className="min-h-dvh bg-[#e9edf2] flex flex-col">
      {/* Discreet Form Switcher & Honest Scope Strip */}
      <div className="bg-[#0D306F] text-white px-4 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[12px] shrink-0">
        <div className="flex items-center gap-3 flex-wrap">
          <a href="/?module=approvalagent" className="inline-flex items-center gap-1 text-[#cfe0ff] hover:text-white">
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>返回 HAFlow</span>
          </a>
          <div className="inline-flex rounded bg-[#174A8D] p-0.5 gap-0.5">
            <button
              type="button"
              data-testid="switch-e9-expense"
              onClick={() => switchForm('expense')}
              className={`px-2.5 py-0.5 rounded text-[12px] cursor-pointer transition-colors ${
                formKind === 'expense' ? 'bg-white text-[#0D306F] font-semibold' : 'text-[#dce8fb] hover:text-white'
              }`}
            >
              员工通用费用报销
            </button>
            <button
              type="button"
              data-testid="switch-e9-payment"
              onClick={() => switchForm('payment')}
              className={`px-2.5 py-0.5 rounded text-[12px] cursor-pointer transition-colors ${
                formKind === 'payment' ? 'bg-white text-[#0D306F] font-semibold' : 'text-[#dce8fb] hover:text-white'
              }`}
            >
              费用款项支付
            </button>
          </div>
          <span className="text-[11px] text-[#cfe0ff]">
            真实泛微 E9 表单结构还原 · v2.1.0 薄加载器演示协议（未连接客户真实租户 / ERP）
          </span>
        </div>

        <button
          type="button"
          onClick={() => setDrawerOpen((v) => !v)}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#174A8D] hover:bg-[#21569E] text-[11.5px] cursor-pointer"
        >
          {drawerOpen ? <PanelRightClose className="w-3.5 h-3.5" /> : <PanelRightOpen className="w-3.5 h-3.5" />}
          <span>{drawerOpen ? '收起预审卡' : '打开预审卡'}</span>
        </button>
      </div>

      {/* Main Split: Authentic Weaver E9 Host + Real Embedded HAFlow Card */}
      <div className={`flex-1 grid min-h-0 ${drawerOpen ? 'grid-cols-1 xl:grid-cols-[1fr_430px]' : 'grid-cols-1'}`}>
        {/* Left: Authentic Weaver E9 Workflow Page */}
        <div className="flex flex-col min-w-0 bg-[#f4f5f7]">
          {/* E9 Top Bar */}
          <header className="bg-white border-b border-[#e5e5e5] px-4 pt-2 flex flex-col gap-1 shrink-0">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className="w-8 h-8 rounded-full bg-[#2b7cd3] text-white flex items-center justify-center text-[13px] font-bold shrink-0"
                  aria-hidden="true"
                >
                  流
                </div>
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[14px] text-[#333333] font-medium truncate">
                    流程:处理 - {titleName} -
                  </span>
                  <Link2 className="w-3.5 h-3.5 text-[#999999] shrink-0" />
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {(['提交', '沟通', '保存', '删除'] as const).map((label) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => showNotice(`「${label}」为泛微原单按钮（本地演示未连接真实流程引擎，未执行写操作）`)}
                    className="px-3.5 py-1 rounded-[2px] bg-[#2896e6] hover:bg-[#1f84ce] text-white text-[12px] cursor-pointer"
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* E9 Workflow Sub-Tabs */}
            <nav className="flex items-center gap-6 text-[12.5px] pl-10">
              {(
                [
                  ['form', '流程表单'],
                  ['flow', '流程图'],
                  ['status', '流程状态'],
                  ['res', '相关资源'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveSubTab(id)}
                  className={`pb-2 border-b-2 cursor-pointer transition-colors ${
                    activeSubTab === id
                      ? 'border-[#2896e6] text-[#2896e6] font-medium'
                      : 'border-transparent text-[#555555] hover:text-[#2896e6]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </nav>
          </header>

          {notice && (
            <div role="status" className="mx-4 mt-2.5 px-3 py-1.5 rounded-[2px] bg-[#e6f4ff] border border-[#91caff] text-[#0958d9] text-[12px]">
              {notice}
            </div>
          )}

          {/* Form Body */}
          <main className="flex-1 overflow-y-auto p-3.5 space-y-3">
            {activeSubTab === 'form' ? (
              <>
                {formKind === 'expense' ? (
                  <WeaverE9ExpenseForm form={expenseForm} onChange={setExpenseForm} onNotice={showNotice} />
                ) : (
                  <WeaverE9PaymentForm form={paymentForm} onChange={setPaymentForm} onNotice={showNotice} />
                )}

                {/* Authentic Weaver E9 Sign-Off Opinion Box (real target for HAFlow backfill in expense mode) */}
                <div className="bg-white border border-[#d8d8d8] p-2.5">
                  <div className="flex items-center gap-1.5 text-[12px] text-[#888888] mb-1">
                    <PenLine className="w-3.5 h-3.5" />
                    <span>签字意见</span>
                  </div>
                  <textarea
                    id="e9-sign-opinion"
                    rows={2}
                    value={signOpinion}
                    onChange={(e) => {
                      signOpinionRef.current = e.target.value;
                      setSignOpinion(e.target.value);
                    }}
                    placeholder="签字意见（在「员工通用费用报销」模式下，HAFlow 审批副驾可通过 v2.1.0 协议一键回填并回读校验至此框，不自动提交）"
                    className="w-full px-2 py-1.5 text-[12.5px] text-[#222222] border border-[#e5e5e5] rounded-[2px] focus:outline-none focus:border-[#2896e6]"
                  />
                </div>

                {/* Authentic Weaver E9 Log Tabs */}
                <div className="bg-white border border-[#d8d8d8]">
                  <div className="flex items-center gap-6 px-4 border-b border-[#e5e5e5] text-[12.5px]">
                    <button
                      type="button"
                      onClick={() => setFooterTab('log')}
                      className={`py-2 border-b-2 cursor-pointer ${
                        footerTab === 'log' ? 'border-[#2896e6] text-[#2896e6] font-medium' : 'border-transparent text-[#555555]'
                      }`}
                    >
                      流转意见
                    </button>
                    <button
                      type="button"
                      onClick={() => setFooterTab('related')}
                      className={`py-2 border-b-2 cursor-pointer ${
                        footerTab === 'related' ? 'border-[#2896e6] text-[#2896e6] font-medium' : 'border-transparent text-[#555555]'
                      }`}
                    >
                      与我相关
                    </button>
                  </div>
                  <div className="py-6 text-center text-[12px] text-[#999999]">暂时没有数据</div>
                </div>
              </>
            ) : (
              <div className="bg-white border border-[#d8d8d8] p-10 text-center text-[13px] text-[#777777]">
                「{activeSubTab === 'flow' ? '流程图' : activeSubTab === 'status' ? '流程状态' : '相关资源'}」需接入真实泛微 E9 流程引擎查看（本演示页仅还原真实「流程表单」结构）。
              </div>
            )}
          </main>
        </div>

        {/* Right: Docked Real HAFlow /embed/approval-card Iframe */}
        {drawerOpen && (
          <aside className="border-t xl:border-t-0 xl:border-l border-[#d8d8d8] bg-[#F4F7FB] flex flex-col h-[760px] xl:h-auto xl:sticky xl:top-0">
            <iframe
              ref={iframeRef}
              id="haflow-e9-real-frame"
              title="HAFlow 原位审批预审卡"
              src={embedSrc}
              className="w-full h-full border-0 flex-1 min-h-[700px]"
            />
          </aside>
        )}
      </div>
    </div>
  );
}
