import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { generateThinE9LoaderScript } from '../server/connectors/e9LoaderContract.ts';
import {
  allocateDispatchSeq,
  applyFeedbackFailure,
  applyFeedbackSuccess,
  beginIgnoreAction,
  createE9LedgerSyncStore,
  getActivePendingOp,
  getLatestConfirmedOp,
  getLedgerRecord,
  hasConfirmedOrPendingBackfill,
  registerConfirmedBackfill,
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
  onWrite?: (fieldId: string, val: string) => void;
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
      if (opts.onWrite) opts.onWrite(fieldId, payload.value);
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
      (win.location as Record<string, string>).search = `?requestid=${encodeURIComponent(next.requestid)}&workflowid=${encodeURIComponent(next.workflowid)}&nodeid=${encodeURIComponent(next.nodeid)}`;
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

test('Round 15 P1-1: pollReadBack rejects same-text remark from Bill Y and any workflow/node/form/user/isBill switch', () => {
  const opinion = '同意';
  const opinionHash = computeSha256Hex(normalizeOpinionText(opinion));

  // Case 1: Bill X ("") -> delayed write -> switch to Bill Y (already "同意") => READBACK_CONTEXT_CHANGED
  {
    const timers: Array<() => void> = [];
    const host = runLoaderInVm({
      initialBase: {
        requestid: 'REQ-X',
        workflowid: 'WF-PAY',
        nodeid: 'N-APPROVE',
        formid: 'FORM-1',
        isbill: '1',
        currentuserid: 'U-1',
      },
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
        attemptId: 'att-x-1',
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

    assert.equal(host.getWriteCount(), 1, 'should attempt exactly one WfForm write');
    assert.equal(timers.length, 1, 'should schedule delayed read-back retry');

    // User switches to Bill Y whose remark ALREADY equals "同意"
    host.setBase({
      requestid: 'REQ-Y',
      workflowid: 'WF-PAY',
      nodeid: 'N-APPROVE',
      formid: 'FORM-1',
      isbill: '1',
      currentuserid: 'U-1',
    });
    host.setRemark('同意');
    timers.shift()!();

    const fillRes = host.postedMessages.find((m) => m.type === 'haflow:fill-opinion-result');
    assert.ok(fillRes, 'loader must emit fill-opinion-result');
    const p = fillRes.payload as Record<string, unknown>;
    assert.equal(p.ok, false);
    assert.equal(p.verifiedReadBack, false);
    assert.equal(p.code, 'READBACK_CONTEXT_CHANGED');
    assert.equal(p.requestId, 'REQ-X', 'receipt must preserve original attempt requestId');
    assert.equal(p.attemptId, 'att-x-1');
  }

  // Case 2: Workflow / Form / Node / isBill / User mutations with same-text remark => READBACK_CONTEXT_CHANGED
  const mutations: Array<{ name: string; patch: Partial<{ workflowid: string; formid: string; nodeid: string; isbill: string; currentuserid: string }> }> = [
    { name: 'workflowId changed', patch: { workflowid: 'WF-OTHER' } },
    { name: 'formId changed', patch: { formid: 'FORM-2' } },
    { name: 'nodeId changed', patch: { nodeid: 'N-ARCHIVE' } },
    { name: 'isBill changed', patch: { isbill: '0' } },
    { name: 'userId changed', patch: { currentuserid: 'U-2' } },
  ];
  for (const m of mutations) {
    const timers: Array<() => void> = [];
    const base = {
      requestid: 'REQ-X',
      workflowid: 'WF-PAY',
      nodeid: 'N-APPROVE',
      formid: 'FORM-1',
      isbill: '1',
      currentuserid: 'U-1',
    };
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
        attemptId: `att-${m.name}`,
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

    host.setBase({ ...base, ...m.patch });
    host.setRemark('同意');
    timers.shift()!();

    const fillRes = host.postedMessages.find((msg) => msg.type === 'haflow:fill-opinion-result');
    assert.ok(fillRes, `${m.name}: must emit fill-opinion-result`);
    const p = fillRes.payload as Record<string, unknown>;
    assert.equal(p.ok, false, `${m.name}: must reject read-back`);
    assert.equal(p.verifiedReadBack, false, `${m.name}: verifiedReadBack must be false`);
    assert.equal(p.code, 'READBACK_CONTEXT_CHANGED', `${m.name}: expected READBACK_CONTEXT_CHANGED`);
  }

  // Case 3: Positive control — stays on Bill X and remark updates on retry poll => ok: true
  {
    const timers: Array<() => void> = [];
    const host = runLoaderInVm({
      initialBase: {
        requestid: 'REQ-X',
        workflowid: 'WF-PAY',
        nodeid: 'N-APPROVE',
        formid: 'FORM-1',
        isbill: '1',
        currentuserid: 'U-1',
      },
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
        attemptId: 'att-ok',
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

    host.setRemark('同意');
    timers.shift()!();

    const fillRes = host.postedMessages.find((msg) => msg.type === 'haflow:fill-opinion-result');
    assert.ok(fillRes);
    const p = fillRes.payload as Record<string, unknown>;
    assert.equal(p.ok, true);
    assert.equal(p.verifiedReadBack, true);
    assert.equal(p.method, 'WfForm.changeFieldValue');
    assert.equal(p.requestId, 'REQ-X');
  }
});

test('Round 15 P1-2: dispatchSeq prevents delayed late receipts from overwriting newer opinions or clearing pending_retry', () => {
  const scope = {
    userId: 'u-1',
    sourceScope: 'https://oa.example.com',
    requestId: 'REQ-100',
    workflowId: 'WF-PAY',
    ledgerId: 'led-100',
  };

  // (a) Unconfirmed dispatchSeq never consumes revisionSeq or flips hasConfirmedOrPendingBackfill / Ignore
  {
    const store = createE9LedgerSyncStore();
    const d1 = allocateDispatchSeq(store, scope);
    assert.equal(d1, 1);
    const rec = getLedgerRecord(store, scope.userId, scope.sourceScope, scope.requestId, scope.ledgerId);
    assert.ok(rec);
    assert.equal(rec.nextConfirmedSeq, 0);
    assert.equal(rec.latestConfirmedSeq, 0);
    assert.equal(rec.latestConfirmedDispatchSeq, 0);
    assert.equal(hasConfirmedOrPendingBackfill(rec), false);
    const ignoreTok = beginIgnoreAction(store, scope);
    assert.ok(ignoreTok, 'unconfirmed dispatchSeq must not block Ignore');
  }

  // (b) v1 (d=1, "同意") delayed -> v2 (d=2, "暂缓付款") synced -> v1 arrives late => v1 superseded, v2 kept
  {
    const store = createE9LedgerSyncStore();
    const d1 = allocateDispatchSeq(store, scope);
    const d2 = allocateDispatchSeq(store, scope);
    const v2Op = registerConfirmedBackfill(store, {
      ...scope,
      formId: 'F1',
      nodeId: 'N1',
      attemptId: 'att-v2',
      dispatchSeq: d2,
      action: 'adopted_edited',
      opinion: '暂缓付款',
      opinionHash: computeSha256Hex('暂缓付款'),
      pageBaselineHash: 'pb1',
    });
    assert.equal(v2Op.revisionSeq, 1);
    applyFeedbackSuccess(store, v2Op.recordKey, v2Op.attemptId, {
      id: scope.ledgerId,
      externalId: scope.requestId,
      adoptedSeq: 1,
      adoptedRevision: 1,
      adoptedAttemptId: 'att-v2',
      adoptedOpinionHash: v2Op.opinionHash,
      feedbackAction: 'adopted_edited',
      finalOpinion: '暂缓付款',
    });

    const v1Op = registerConfirmedBackfill(store, {
      ...scope,
      formId: 'F1',
      nodeId: 'N1',
      attemptId: 'att-v1',
      dispatchSeq: d1,
      action: 'adopted_direct',
      opinion: '同意',
      opinionHash: computeSha256Hex('同意'),
      pageBaselineHash: 'pb1',
    });
    assert.equal(v1Op.syncStatus, 'superseded');
    assert.equal(v1Op.revisionSeq, 0);

    const rec = getLedgerRecord(store, scope.userId, scope.sourceScope, scope.requestId, scope.ledgerId);
    assert.equal(rec?.latestConfirmedAttemptId, 'att-v2');
    assert.equal(rec?.latestConfirmedSeq, 1);
    assert.equal(rec?.nextConfirmedSeq, 1);
    assert.equal(rec?.latestSyncedOpinionHash, v2Op.opinionHash);
    assert.equal(getLatestConfirmedOp(rec)?.opinion, '暂缓付款');
  }

  // (c) v1 (d=1) delayed -> v2 (d=2) fails 503 (pending_retry) -> v1 arrives late => v2 retry entry intact!
  {
    const store = createE9LedgerSyncStore();
    const d1 = allocateDispatchSeq(store, scope);
    const d2 = allocateDispatchSeq(store, scope);
    const v2Op = registerConfirmedBackfill(store, {
      ...scope,
      formId: 'F1',
      nodeId: 'N1',
      attemptId: 'att-v2',
      dispatchSeq: d2,
      action: 'adopted_edited',
      opinion: '暂缓付款',
      opinionHash: computeSha256Hex('暂缓付款'),
      pageBaselineHash: 'pb1',
    });
    applyFeedbackFailure(store, v2Op.recordKey, v2Op.attemptId, 'HTTP 503');

    const v1Op = registerConfirmedBackfill(store, {
      ...scope,
      formId: 'F1',
      nodeId: 'N1',
      attemptId: 'att-v1',
      dispatchSeq: d1,
      action: 'adopted_direct',
      opinion: '同意',
      opinionHash: computeSha256Hex('同意'),
      pageBaselineHash: 'pb1',
    });
    assert.equal(v1Op.syncStatus, 'superseded');

    const rec = getLedgerRecord(store, scope.userId, scope.sourceScope, scope.requestId, scope.ledgerId);
    const pending = getActivePendingOp(rec);
    assert.ok(pending, 'v2 pending_retry entry must NOT be cleared by late v1');
    assert.equal(pending.attemptId, 'att-v2');
    assert.equal(pending.opinion, '暂缓付款');
    assert.equal(pending.syncStatus, 'pending_retry');
  }

  // (d) v1 -> v2 -> v3 arriving as v2 -> v3 -> v1 keeps v3
  {
    const store = createE9LedgerSyncStore();
    const d1 = allocateDispatchSeq(store, scope);
    const d2 = allocateDispatchSeq(store, scope);
    const d3 = allocateDispatchSeq(store, scope);

    const v2 = registerConfirmedBackfill(store, {
      ...scope,
      formId: 'F1',
      nodeId: 'N1',
      attemptId: 'att-v2',
      dispatchSeq: d2,
      action: 'adopted_edited',
      opinion: '意见二',
      opinionHash: computeSha256Hex('意见二'),
      pageBaselineHash: 'pb1',
    });
    assert.equal(v2.revisionSeq, 1);

    const v3 = registerConfirmedBackfill(store, {
      ...scope,
      formId: 'F1',
      nodeId: 'N1',
      attemptId: 'att-v3',
      dispatchSeq: d3,
      action: 'adopted_edited',
      opinion: '意见三',
      opinionHash: computeSha256Hex('意见三'),
      pageBaselineHash: 'pb1',
    });
    assert.equal(v3.revisionSeq, 2);
    applyFeedbackSuccess(store, v3.recordKey, v3.attemptId, {
      id: scope.ledgerId,
      externalId: scope.requestId,
      adoptedSeq: 2,
      adoptedRevision: 2,
      adoptedAttemptId: 'att-v3',
      adoptedOpinionHash: v3.opinionHash,
      feedbackAction: 'adopted_edited',
      finalOpinion: '意见三',
    });

    const v1 = registerConfirmedBackfill(store, {
      ...scope,
      formId: 'F1',
      nodeId: 'N1',
      attemptId: 'att-v1',
      dispatchSeq: d1,
      action: 'adopted_direct',
      opinion: '意见一',
      opinionHash: computeSha256Hex('意见一'),
      pageBaselineHash: 'pb1',
    });
    assert.equal(v1.syncStatus, 'superseded');
    assert.equal(v1.revisionSeq, 0);

    const rec = getLedgerRecord(store, scope.userId, scope.sourceScope, scope.requestId, scope.ledgerId);
    assert.equal(getLatestConfirmedOp(rec)?.attemptId, 'att-v3');
    assert.equal(rec?.opsByAttemptId['att-v2'].syncStatus, 'superseded');
    assert.equal(rec?.opsByAttemptId['att-v3'].syncStatus, 'synced');
    assert.equal(rec?.opsByAttemptId['att-v1'].syncStatus, 'superseded');
  }

  // (e) Legacy calls without dispatchSeq remain backward compatible
  {
    const store = createE9LedgerSyncStore();
    const a = registerConfirmedBackfill(store, {
      ...scope,
      formId: 'F1',
      nodeId: 'N1',
      attemptId: 'legacy-1',
      action: 'adopted_direct',
      opinion: '同意',
      opinionHash: computeSha256Hex('同意'),
      pageBaselineHash: 'pb1',
    });
    const b = registerConfirmedBackfill(store, {
      ...scope,
      formId: 'F1',
      nodeId: 'N1',
      attemptId: 'legacy-2',
      action: 'adopted_edited',
      opinion: '暂缓',
      opinionHash: computeSha256Hex('暂缓'),
      pageBaselineHash: 'pb1',
    });
    assert.equal(a.revisionSeq, 1);
    assert.equal(b.revisionSeq, 2);
    assert.equal(b.syncStatus, 'in_flight');
    assert.equal(a.syncStatus, 'superseded');
  }
});
