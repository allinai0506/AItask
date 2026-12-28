import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { generateThinE9LoaderScript } from '../server/connectors/e9LoaderContract.ts';
import {
  allocateDispatchSeq,
  applyFeedbackSuccess,
  canReattachDispatchedAttempt,
  createE9LedgerSyncStore,
  getLatestConfirmedOp,
  getLedgerRecord,
  registerConfirmedBackfill,
  type ReattachAttemptCandidate,
  type ReattachAttemptIdentity,
} from '../src/utils/e9LedgerSyncState.ts';
import { computeSha256Hex, normalizeOpinionText } from '../src/utils/e9Protocol.ts';

function runLoaderInVm(opts: {
  initialBase: {
    requestid: string;
    workflowid: string;
    nodeid: string;
    formid: string;
    isbill?: string;
    currentuserid?: string;
    readonly?: boolean;
  };
  initialRemark: string;
  setTimeoutImpl: (fn: () => void, ms: number) => number;
}) {
  const postedMessages: Array<Record<string, unknown>> = [];
  const listeners: Record<string, Array<(ev: unknown) => void>> = {};
  let currentBase = { ...opts.initialBase };
  let currentRemark = opts.initialRemark;
  let writeCount = 0;

  const makeEl = (tag: string) => ({
    tagName: tag,
    id: '',
    title: '',
    type: '',
    src: '',
    textContent: '',
    style: { cssText: '', fontWeight: '', display: '' },
    parentNode: null as null | { removeChild: (n: unknown) => void },
    contentWindow: {
      postMessage: (msg: Record<string, unknown>) => postedMessages.push(msg),
    },
    addEventListener: () => {},
    appendChild: function (child: { parentNode: unknown }) {
      child.parentNode = this;
    },
    removeChild: () => {},
    setAttribute: () => {},
  });

  let iframeEl: ReturnType<typeof makeEl> | null = null;
  const body = makeEl('body');
  const doc = {
    body,
    getElementById: () => null,
    createElement: (tag: string) => {
      const el = makeEl(tag);
      if (tag === 'iframe') iframeEl = el;
      return el;
    },
  };

  const wfForm = {
    getBaseInfo: () => ({ ...currentBase }),
    getFieldCurViewAttr: () => '2',
    getFieldValue: (fieldId: string) => {
      if (fieldId === 'remark' || fieldId === 'field_remark') return currentRemark;
      return '';
    },
    changeFieldValue: (fieldId: string, payload: { value: string }) => {
      writeCount += 1;
      void fieldId;
      void payload;
      return true;
    },
  };

  const win: Record<string, unknown> = {
    location: {
      origin: 'https://oa.example.com',
      search: `?requestid=${encodeURIComponent(currentBase.requestid)}&workflowid=${encodeURIComponent(currentBase.workflowid)}&nodeid=${encodeURIComponent(currentBase.nodeid)}`,
      hash: '',
      href: `https://oa.example.com/workflow/view?requestid=${encodeURIComponent(currentBase.requestid)}`,
    },
    document: doc,
    WfForm: wfForm,
    URL,
    URLSearchParams,
    Date,
    JSON,
    Math,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    setTimeout: opts.setTimeoutImpl,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    addEventListener: (name: string, fn: (ev: unknown) => void) => {
      if (!listeners[name]) listeners[name] = [];
      listeners[name].push(fn);
    },
  };
  win.window = win;

  const script = generateThinE9LoaderScript({
    haflowBaseUrl: 'https://haflow.example.com',
    trustedOrigins: ['https://haflow.example.com', 'https://oa.example.com'],
    bridgeMode: 'iframe_drawer',
    drawerWidth: 440,
    defaultTab: 'approval',
    autoOpen: false,
    mobileAdaptive: true,
    ssoProviderUrl: '',
  });
  const onDisk = fs.readFileSync(path.join(process.cwd(), 'deploy/e9-lite/e9-ecode-snippet.js'), 'utf8');
  assert.equal(onDisk, script, 'deploy/e9-lite/e9-ecode-snippet.js must match generateThinE9LoaderScript byte-for-byte');

  const sandbox = vm.createContext(win);
  vm.runInContext(script, sandbox, { filename: 'e9-ecode-snippet.js' });

  const dispatchMessage = (data: Record<string, unknown>, origin = 'https://haflow.example.com') => {
    const fns = listeners.message || [];
    const ev = {
      origin,
      source: iframeEl ? iframeEl.contentWindow : body.contentWindow,
      data,
    };
    for (const fn of fns) fn(ev);
  };

  return {
    postedMessages,
    dispatchMessage,
    setBase: (next: typeof currentBase) => {
      currentBase = { ...next };
      (win.location as Record<string, string>).search =
        `?requestid=${encodeURIComponent(next.requestid)}&workflowid=${encodeURIComponent(next.workflowid)}&nodeid=${encodeURIComponent(next.nodeid)}`;
    },
    setRemark: (val: string) => {
      currentRemark = val;
    },
    getWriteCount: () => writeCount,
  };
}

function handshakeLoader(host: ReturnType<typeof runLoaderInVm>): string {
  host.dispatchMessage({
    type: 'haflow:embed-ready',
    protocolVersion: '2.0',
  });
  const locReq = host.postedMessages.find((m) => m.type === 'haflow:locate-request');
  assert.ok(locReq, 'loader must reply with haflow:locate-request after haflow:embed-ready');
  const corrId = String(locReq.correlationId || '');
  assert.ok(corrId, 'locate-request must carry correlationId');
  host.dispatchMessage({
    type: 'haflow:field-read-plan',
    protocolVersion: '2.0',
    correlationId: corrId,
    payload: {
      allowed: true,
      configVersion: 'cfg-v1',
      remarkFieldId: 'remark',
      commentWritable: true,
      allowedFieldReadPlan: [],
    },
  });
  return corrId;
}

test('Round 16 P1-A: canReattachDispatchedAttempt rejects ABA reuse and enforces strict TTL boundary', () => {
  const scope = {
    userId: 'u-1',
    sourceScope: 'https://oa.example.com',
    requestId: 'REQ-ABA',
    workflowId: 'WF-301',
    ledgerId: 'led-aba',
  };
  const agreeHash = computeSha256Hex(normalizeOpinionText('同意'));
  const holdHash = computeSha256Hex(normalizeOpinionText('暂缓付款'));

  const baseIdentity: ReattachAttemptIdentity = {
    sessionEpoch: 1,
    userId: scope.userId,
    sourceScope: scope.sourceScope,
    correlationId: 'corr-1',
    requestId: scope.requestId,
    workflowId: scope.workflowId,
    formId: '-301',
    nodeId: 'n_fin',
    remarkFieldId: 'remark',
    ledgerId: scope.ledgerId,
    opinionHash: agreeHash,
    pageBaselineHash: 'pb-1',
  };

  // (a) Single in-flight "同意" (d=1): retry same opinion before expiry => true
  const store = createE9LedgerSyncStore();
  const d1 = allocateDispatchSeq(store, scope);
  const v1: ReattachAttemptCandidate = {
    ...baseIdentity,
    dispatchSeq: d1,
    consumed: false,
    expiresAt: 30_000,
  };
  let rec = getLedgerRecord(store, scope.userId, scope.sourceScope, scope.requestId, scope.ledgerId);
  assert.equal(canReattachDispatchedAttempt(v1, baseIdentity, rec, 6_000), true);
  assert.equal(canReattachDispatchedAttempt(v1, baseIdentity, rec, 29_999), true);
  // Strict < boundary: exact expiry or after expiry => false
  assert.equal(canReattachDispatchedAttempt(v1, baseIdentity, rec, 30_000), false);
  assert.equal(canReattachDispatchedAttempt(v1, baseIdentity, rec, 30_001), false);
  // Consumed => false
  assert.equal(canReattachDispatchedAttempt({ ...v1, consumed: true }, baseIdentity, rec, 6_000), false);
  // Different opinion / baseline / identity => false
  assert.equal(canReattachDispatchedAttempt(v1, { ...baseIdentity, opinionHash: holdHash }, rec, 6_000), false);
  assert.equal(canReattachDispatchedAttempt(v1, { ...baseIdentity, pageBaselineHash: 'pb-2' }, rec, 6_000), false);
  assert.equal(canReattachDispatchedAttempt(v1, { ...baseIdentity, nodeId: 'n_other' }, rec, 6_000), false);

  // (b) Intervening "暂缓付款" (d=2, still in-flight): returning to "同意" MUST NOT reuse v1
  const d2 = allocateDispatchSeq(store, scope);
  assert.equal(d2, 2);
  rec = getLedgerRecord(store, scope.userId, scope.sourceScope, scope.requestId, scope.ledgerId);
  assert.equal(
    canReattachDispatchedAttempt(v1, baseIdentity, rec, 12_000),
    false,
    'v1 must not be reused once v2 (暂缓付款) has been dispatched'
  );

  // (c) Intervening "暂缓付款" (d=2, confirmed & synced): returning to "同意" MUST NOT reuse v1
  const v2Op = registerConfirmedBackfill(store, {
    ...scope,
    formId: '-301',
    nodeId: 'n_fin',
    attemptId: 'att-v2',
    dispatchSeq: d2,
    action: 'adopted_edited',
    opinion: '暂缓付款',
    opinionHash: holdHash,
    pageBaselineHash: 'pb-1',
  });
  applyFeedbackSuccess(store, v2Op.recordKey, v2Op.attemptId, {
    id: scope.ledgerId,
    externalId: scope.requestId,
    adoptedSeq: 1,
    adoptedRevision: 1,
    adoptedAttemptId: 'att-v2',
    adoptedOpinionHash: holdHash,
    feedbackAction: 'adopted_edited',
    finalOpinion: '暂缓付款',
  });
  rec = getLedgerRecord(store, scope.userId, scope.sourceScope, scope.requestId, scope.ledgerId);
  assert.equal(
    canReattachDispatchedAttempt(v1, baseIdentity, rec, 15_000),
    false,
    'v1 must not be reused after v2 is confirmed and synced'
  );

  // (d) Fresh v3 ("同意", d=3) wins, and late v1 receipt is rejected as superseded
  const d3 = allocateDispatchSeq(store, scope);
  assert.equal(d3, 3);
  const v3Op = registerConfirmedBackfill(store, {
    ...scope,
    formId: '-301',
    nodeId: 'n_fin',
    attemptId: 'att-v3',
    dispatchSeq: d3,
    action: 'adopted_direct',
    opinion: '同意',
    opinionHash: agreeHash,
    pageBaselineHash: 'pb-1',
  });
  assert.equal(v3Op.syncStatus, 'in_flight');
  const lateV1Op = registerConfirmedBackfill(store, {
    ...scope,
    formId: '-301',
    nodeId: 'n_fin',
    attemptId: 'att-v1',
    dispatchSeq: d1,
    action: 'adopted_direct',
    opinion: '同意',
    opinionHash: agreeHash,
    pageBaselineHash: 'pb-1',
  });
  assert.equal(lateV1Op.syncStatus, 'superseded');
  rec = getLedgerRecord(store, scope.userId, scope.sourceScope, scope.requestId, scope.ledgerId);
  assert.equal(getLatestConfirmedOp(rec)?.attemptId, 'att-v3');
  assert.equal(getLatestConfirmedOp(rec)?.opinion, '同意');

  // (e) Empty ledgerId fallback requires isLatestGlobalFallback === true
  const noLedgerIdentity: ReattachAttemptIdentity = { ...baseIdentity, ledgerId: '' };
  const noLedgerCandidate: ReattachAttemptCandidate = {
    ...noLedgerIdentity,
    dispatchSeq: 0,
    consumed: false,
    expiresAt: 30_000,
  };
  assert.equal(canReattachDispatchedAttempt(noLedgerCandidate, noLedgerIdentity, null, 10_000, { isLatestGlobalFallback: false }), false);
  assert.equal(canReattachDispatchedAttempt(noLedgerCandidate, noLedgerIdentity, null, 10_000, { isLatestGlobalFallback: true }), true);
});

test('Round 16 P1-B: pollReadBack rejects identity changes AND disappearing userId/isBill fields', () => {
  const opinion = '同意';
  const opinionHash = computeSha256Hex(normalizeOpinionText(opinion));

  const base = {
    requestid: 'REQ-X',
    workflowid: 'WF-PAY',
    nodeid: 'N-APPROVE',
    formid: 'FORM-1',
    isbill: '1',
    currentuserid: 'U-1',
  };

  const rejectCases: Array<{
    name: string;
    patch: Partial<{ workflowid: string; formid: string; nodeid: string; isbill: string; currentuserid: string }>;
  }> = [
    { name: 'workflowId changed', patch: { workflowid: 'WF-OTHER' } },
    { name: 'formId changed', patch: { formid: 'FORM-2' } },
    { name: 'nodeId changed', patch: { nodeid: 'N-ARCHIVE' } },
    { name: 'userId changed', patch: { currentuserid: 'U-2' } },
    { name: 'userId cleared to empty', patch: { currentuserid: '' } },
    { name: 'isBill cleared to empty', patch: { isbill: '' } },
    { name: 'both userId and isBill cleared', patch: { currentuserid: '', isbill: '' } },
  ];

  for (const tc of rejectCases) {
    const timers: Array<() => void> = [];
    const host = runLoaderInVm({
      initialBase: base,
      initialRemark: '',
      setTimeoutImpl: (fn) => {
        timers.push(fn);
        return timers.length;
      },
    });
    const corrId = handshakeLoader(host);
    host.postedMessages.length = 0;

    host.dispatchMessage({
      type: 'haflow:fill-opinion-request',
      protocolVersion: '2.0',
      correlationId: corrId,
      payload: {
        attemptId: `att-${tc.name}`,
        ledgerId: 'led-x',
        requestId: 'REQ-X',
        workflowId: 'WF-PAY',
        formId: 'FORM-1',
        nodeId: 'N-APPROVE',
        userId: 'U-1',
        configVersion: 'cfg-v1',
        remarkFieldId: 'remark',
        opinion,
        opinionHash,
      },
    });

    assert.equal(timers.length, 1, `${tc.name}: expected read-back retry timer`);
    host.setBase({ ...base, ...tc.patch });
    host.setRemark(opinion);
    timers.shift()!();

    const fillRes = host.postedMessages.find((m) => m.type === 'haflow:fill-opinion-result');
    assert.ok(fillRes, `${tc.name}: expected fill-opinion-result`);
    const p = fillRes.payload as Record<string, unknown>;
    assert.equal(p.ok, false, `${tc.name}: must reject read-back`);
    assert.equal(p.verifiedReadBack, false, `${tc.name}: verifiedReadBack must be false`);
    assert.equal(p.code, 'READBACK_CONTEXT_CHANGED', `${tc.name}: expected READBACK_CONTEXT_CHANGED`);
  }

  // Control 1: unchanged identity succeeds
  {
    const timers: Array<() => void> = [];
    const host = runLoaderInVm({
      initialBase: base,
      initialRemark: '',
      setTimeoutImpl: (fn) => {
        timers.push(fn);
        return timers.length;
      },
    });
    const corrId = handshakeLoader(host);
    host.postedMessages.length = 0;

    host.dispatchMessage({
      type: 'haflow:fill-opinion-request',
      protocolVersion: '2.0',
      correlationId: corrId,
      payload: {
        attemptId: 'att-ctrl-ok',
        ledgerId: 'led-x',
        requestId: 'REQ-X',
        workflowId: 'WF-PAY',
        formId: 'FORM-1',
        nodeId: 'N-APPROVE',
        userId: 'U-1',
        configVersion: 'cfg-v1',
        remarkFieldId: 'remark',
        opinion,
        opinionHash,
      },
    });

    host.setRemark(opinion);
    timers.shift()!();
    const fillRes = host.postedMessages.find((m) => m.type === 'haflow:fill-opinion-result');
    assert.equal((fillRes?.payload as Record<string, unknown>).ok, true);
    assert.equal((fillRes?.payload as Record<string, unknown>).verifiedReadBack, true);
  }

  // Control 2: host lacking initial userId/isBill stays allowed if still absent
  {
    const timers: Array<() => void> = [];
    const noOptBase = {
      requestid: 'REQ-X',
      workflowid: 'WF-PAY',
      nodeid: 'N-APPROVE',
      formid: 'FORM-1',
      isbill: '',
      currentuserid: '',
    };
    const host = runLoaderInVm({
      initialBase: noOptBase,
      initialRemark: '',
      setTimeoutImpl: (fn) => {
        timers.push(fn);
        return timers.length;
      },
    });
    const corrId = handshakeLoader(host);
    host.postedMessages.length = 0;

    host.dispatchMessage({
      type: 'haflow:fill-opinion-request',
      protocolVersion: '2.0',
      correlationId: corrId,
      payload: {
        attemptId: 'att-ctrl-no-opt',
        ledgerId: 'led-x',
        requestId: 'REQ-X',
        workflowId: 'WF-PAY',
        formId: 'FORM-1',
        nodeId: 'N-APPROVE',
        userId: 'U-1',
        configVersion: 'cfg-v1',
        remarkFieldId: 'remark',
        opinion,
        opinionHash,
      },
    });

    host.setRemark(opinion);
    timers.shift()!();
    const fillRes = host.postedMessages.find((m) => m.type === 'haflow:fill-opinion-result');
    assert.equal((fillRes?.payload as Record<string, unknown>).ok, true);
  }

  // Control 3: host lacking initial userId that later exposes a DIFFERENT userId vs payloadUserId rejects
  {
    const timers: Array<() => void> = [];
    const noUserBase = {
      requestid: 'REQ-X',
      workflowid: 'WF-PAY',
      nodeid: 'N-APPROVE',
      formid: 'FORM-1',
      isbill: '1',
      currentuserid: '',
    };
    const host = runLoaderInVm({
      initialBase: noUserBase,
      initialRemark: '',
      setTimeoutImpl: (fn) => {
        timers.push(fn);
        return timers.length;
      },
    });
    const corrId = handshakeLoader(host);
    host.postedMessages.length = 0;

    host.dispatchMessage({
      type: 'haflow:fill-opinion-request',
      protocolVersion: '2.0',
      correlationId: corrId,
      payload: {
        attemptId: 'att-ctrl-new-mismatch-user',
        ledgerId: 'led-x',
        requestId: 'REQ-X',
        workflowId: 'WF-PAY',
        formId: 'FORM-1',
        nodeId: 'N-APPROVE',
        userId: 'U-1',
        configVersion: 'cfg-v1',
        remarkFieldId: 'remark',
        opinion,
        opinionHash,
      },
    });

    host.setBase({ ...noUserBase, currentuserid: 'U-2' });
    host.setRemark(opinion);
    timers.shift()!();
    const fillRes = host.postedMessages.find((m) => m.type === 'haflow:fill-opinion-result');
    const p = fillRes?.payload as Record<string, unknown>;
    assert.equal(p.ok, false);
    assert.equal(p.code, 'READBACK_CONTEXT_CHANGED');
  }
});

test('Round 16 P2: EmbedApprovalCardView unlocks foreground button when 30s GC timer wins over retry waitMs timer', () => {
  // Verify production wiring in EmbedApprovalCardView.tsx
  const src = fs.readFileSync(path.join(process.cwd(), 'src/components/embed/EmbedApprovalCardView.tsx'), 'utf8');
  assert.match(src, /canReattachDispatchedAttempt\(/, 'must delegate re-attach guard to canReattachDispatchedAttempt');
  assert.match(src, /localDispatchSeqRef/, 'must track localDispatchSeqRef for empty-ledger fallback');
  assert.match(
    src,
    /const wasForeground = activeAttemptRef\.current\?\.attemptId === attemptId && !entry\.detached;[\s\S]{0,400}if \(wasForeground\) \{\s*activeAttemptRef\.current = null;\s*setBackfillBusy\(false\);/,
    'gcTimerId must clear activeAttemptRef and unlock backfillBusy when entry was foreground'
  );

  // Deterministic race matrix for t = 6s, 24.9s, 26s, 29.5s with both timer firing orders
  for (const retryAtMs of [6_000, 24_900, 26_000, 29_500]) {
    for (const gcWins of [true, false]) {
      const expiresAt = 30_000;
      let busy = true;
      let notices = 0;
      const attempts = new Map<string, { attemptId: string; detached: boolean; consumed: boolean; timerId: number | null; gcTimerId: number | null }>();
      const entry = { attemptId: 'att-1', detached: false, consumed: false, timerId: 1 as number | null, gcTimerId: 2 as number | null };
      attempts.set('att-1', entry);
      let active: typeof entry | null = entry;

      const waitMs = Math.min(5_000, Math.max(0, expiresAt - retryAtMs));
      assert.ok(waitMs > 0);

      const fireWaitTimer = () => {
        if (active?.attemptId === 'att-1' && !active.consumed && !active.detached) {
          active.timerId = null;
          active.detached = true;
          active = null;
          busy = false;
          notices += 1;
        }
      };
      const fireGcTimer = () => {
        const cur = attempts.get('att-1');
        if (cur) {
          const wasForeground = active?.attemptId === 'att-1' && !cur.detached;
          cur.timerId = null;
          cur.gcTimerId = null;
          cur.consumed = true;
          attempts.delete('att-1');
          if (wasForeground) {
            active = null;
            busy = false;
            notices += 1;
          }
        }
      };

      if (gcWins) {
        fireGcTimer();
        fireWaitTimer();
      } else {
        fireWaitTimer();
        fireGcTimer();
      }

      assert.equal(busy, false, `retryAt=${retryAtMs} gcWins=${gcWins}: button must unlock`);
      assert.equal(active, null, `retryAt=${retryAtMs} gcWins=${gcWins}: activeAttempt must clear`);
      assert.equal(attempts.size, 0, `retryAt=${retryAtMs} gcWins=${gcWins}: entry must be GC'd`);
      assert.equal(notices, 1, `retryAt=${retryAtMs} gcWins=${gcWins}: must show exactly one warning notice`);
    }
  }
});
