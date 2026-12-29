import assert from 'node:assert/strict';
import { fetchExpectedConfigurations, fetchExpectedRevision } from './helpers/e9RevisionHelper.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import type { AddressInfo } from 'node:net';
import { createHAFlowApp } from '../server/app';
import { scanConfigSecurityIssues } from '../server/configAssets/canonicalJson';
import {
  computeE9PageBaselineHash,
  computeSha256Hex,
  generateThinE9LoaderScript,
} from '../server/connectors/e9LoaderContract';

function makeTempDb(): { dbPath: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-e9-r10-'));
  return {
    dbPath: path.join(dir, 'haflow.sqlite'),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

async function setupRound10Server() {
  const { dbPath, cleanup } = makeTempDb();
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = 'Round10-Test-Password-2026!';

  const instance = createHAFlowApp({
    dbPath,
    enabledPacks: 'e9-lite',
    checkStaticAssets: false,
  });
  const server = await new Promise<ReturnType<typeof instance.app.listen>>((r) => {
    const s = instance.app.listen(0, '127.0.0.1', () => r(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identifier: 'shen.mz@xinghai.cn', password: process.env.DEMO_USER_PASSWORD }),
  });
  const loginBody = (await loginRes.json()) as { token: string; user: { id: string; name: string } };
  const authHeaders = { 'content-type': 'application/json', Authorization: `Bearer ${loginBody.token}` };

  instance.db.upsertWeaverUserMapping(
    {
      haflowUserId: loginBody.user.id,
      e9UserId: 'e9_u_r10',
      e9Workcode: 'W_E9_R10',
      e9LoginId: 'e9_u_r10',
      e9UserName: loginBody.user.name,
      departmentName: '财务',
      active: true,
    },
    loginBody.user.id
  );

  const svc = instance.weaverOaService!;
  (svc as unknown as Record<string, unknown>).getPublicConfigResponse = () => ({ envStatus: { restApiReady: true } });
  (svc as unknown as Record<string, unknown>).getWorkflowRequest = async () => ({
    ok: true,
    workflow: {
      requestId: '91001',
      workflowId: '910',
      formId: '-910',
      isBill: '1',
      workflowName: '预付款审批流',
      currentNodeId: 'node_finance',
      status: '待办',
      requestName: '预付款申请单 #91001',
      mainTableFields: [
        { fieldName: 'field9201', fieldLabel: '本次付款金额', fieldValue: '100' },
        { fieldName: 'field9202', fieldLabel: '标题', fieldValue: '预付款申请单 #91001' },
      ],
      attachments: [],
    },
  });

  await fetch(`${baseUrl}/api/e9-workbench/inventory/import`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      sourceMode: 'manifest_import',
      items: [
        {
          workflowId: '910',
          workflowName: '预付款审批流',
          categoryName: '财务',
          formId: '-910',
          isBill: '1',
          e9Status: 'active',
          fields: [
            { fieldId: 'field9201', fieldName: 'field9201', fieldLabel: '本次付款金额', fieldType: 'currency' },
            { fieldId: 'field9202', fieldName: 'field9202', fieldLabel: '标题', fieldType: 'text' },
          ],
          nodes: [
            { nodeId: 'node_finance', nodeName: '财务审批', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] },
          ],
        },
      ],
    }),
  });
  await fetch(`${baseUrl}/api/e9-workbench/workflows/910/field-mapping`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      formKind: 'generic',
      remarkFieldId: 'remark',
      expectedRevision: await fetchExpectedRevision(baseUrl, '910', authHeaders, 'mapping'),
      entries: [
        { semanticKey: 'title', semanticLabel: '标题', physicalFieldId: 'field9202', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
        { semanticKey: 'amount', semanticLabel: '本次付款金额', physicalFieldId: 'field9201', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
      ],
    }),
  });
  await fetch(`${baseUrl}/api/e9-workbench/workflows/910/rules`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      formKind: 'generic',
      expectedRevision: await fetchExpectedRevision(baseUrl, '910', authHeaders, 'rules'),
      rules: [
        { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额阈值', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 50000 } },
      ],
    }),
  });
  const genRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/910/acceptance-cases/generate`, {
    method: 'POST',
    headers: authHeaders,
  });
  assert.equal(genRes.status, 200, await genRes.text());
  const valRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/910/validation/run`, {
    method: 'POST',
    headers: authHeaders,
  });
  assert.equal(valRes.status, 200, await valRes.text());
  const freezeRes = await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      batchName: 'R10 验收批次',
      workflowIds: ['910'],
      expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['910'], authHeaders),
      grayScope: { workflowIds: ['910'], userIds: [loginBody.user.id] },
      confirmationNotes: 'round10',
    }),
  });
  const freezeBody = (await freezeRes.json()) as { batch: { id: string; concurrencyToken: string } };
  await fetch(`${baseUrl}/api/e9-workbench/batches/${freezeBody.batch.id}/publish`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ expectedConcurrencyToken: freezeBody.batch.concurrencyToken }),
  });

  const pageBaseline = {
    main: [
      { semanticKey: 'amount', physicalFieldId: 'field9201', unit: 'yuan' as const, status: 'value' as const, value: '100' },
      { semanticKey: 'title', physicalFieldId: 'field9202', status: 'value' as const, value: '预付款申请单 #91001' },
    ],
    details: [],
    attachments: [],
  };
  const pageBaselineHash = computeE9PageBaselineHash(pageBaseline);

  const createLedger = async () => {
    const resp = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        externalId: '91001',
        title: '预付款申请单 #91001',
        sourceSystem: 'weaver_oa_e9',
        processId: '910',
        formId: '-910',
        nodeId: 'node_finance',
        formFields: { title: '预付款申请单 #91001', amount: '100' },
        pageBaseline,
        pageBaselineHash,
        useAi: false,
      }),
    });
    assert.equal(resp.status, 200, await resp.clone().text());
    return (await resp.json()) as { ledgerId: string };
  };

  const postFeedback = async (ledgerId: string, body: Record<string, unknown>) => {
    const resp = await fetch(`${baseUrl}/api/approval-agent/embed-ledger/${ledgerId}/feedback`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify(body),
    });
    return { status: resp.status, body: (await resp.json()) as Record<string, unknown> };
  };

  return {
    instance,
    createLedger,
    postFeedback,
    close: async () => {
      await new Promise<void>((r) => server.close(() => r()));
      instance.db.close();
      cleanup();
      if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
      else process.env.DEMO_USER_PASSWORD = prevPwd;
    },
  };
}

test('Round 10 P0: reverting opinion to original text (#1 -> #3 same text -> delayed #2) advances adoptedSeq and blocks delayed #2 symmetrically', async () => {
  const env = await setupRound10Server();
  try {
    const cases: Array<{ name: string; op1: string; op2: string }> = [
      { name: '暂缓 -> 同意 -> 暂缓', op1: '合同有变，暂缓付款', op2: '合同已核对，同意付款' },
      { name: '同意 -> 暂缓 -> 同意', op1: '合同已核对，同意付款', op2: '合同有变，暂缓付款' },
    ];

    for (const c of cases) {
      const pr = await env.createLedger();

      // #1 arrives
      const r1 = await env.postFeedback(pr.ledgerId, {
        action: 'adopted_edited',
        finalOpinion: c.op1,
        verifiedReadBack: true,
        attemptId: `att-r10-${c.name}-1`,
        opinionHash: computeSha256Hex(c.op1),
        requestId: '91001',
        revisionSeq: 1,
      });
      assert.equal(r1.status, 200);
      assert.equal((r1.body.entry as Record<string, unknown>).adoptedRevision, 1);
      assert.equal((r1.body.entry as Record<string, unknown>).adoptedSeq, 1);

      // #3 (identical text to #1!) arrives BEFORE delayed #2
      const r3 = await env.postFeedback(pr.ledgerId, {
        action: 'adopted_edited',
        finalOpinion: c.op1,
        verifiedReadBack: true,
        attemptId: `att-r10-${c.name}-3`,
        opinionHash: computeSha256Hex(c.op1),
        requestId: '91001',
        reviseAfterAdoption: true,
        revisionSeq: 3,
      });
      assert.equal(r3.status, 200);
      assert.equal((r3.body.entry as Record<string, unknown>).adoptedRevision, 1, `${c.name}: same text should not bump business revision count`);
      assert.equal((r3.body.entry as Record<string, unknown>).adoptedSeq, 3, `${c.name}: adoptedSeq MUST advance to 3`);
      assert.equal((r3.body.entry as Record<string, unknown>).finalOpinion, c.op1);

      // Delayed #2 arrives AFTER #3 -> MUST return 409 STALE_REVISION with currentAdoptedSeq: 3
      const r2 = await env.postFeedback(pr.ledgerId, {
        action: 'adopted_edited',
        finalOpinion: c.op2,
        verifiedReadBack: true,
        attemptId: `att-r10-${c.name}-2`,
        opinionHash: computeSha256Hex(c.op2),
        requestId: '91001',
        reviseAfterAdoption: true,
        revisionSeq: 2,
      });
      assert.equal(r2.status, 409, `${c.name}: delayed #2 must be rejected`);
      assert.equal(r2.body.code, 'STALE_REVISION');
      assert.equal(r2.body.currentAdoptedSeq, 3);
      assert.equal(r2.body.currentAdoptedRevision, 1);

      const finalRow = env.instance.db.getEmbedPreReviewLedgerById(pr.ledgerId);
      assert.equal(finalRow?.finalOpinion, c.op1, `${c.name}: ledger must preserve #1/#3 opinion`);
      assert.equal(finalRow?.adoptedRevision, 1);
      assert.equal(finalRow?.adoptedSeq, 3);

      const logs = env.instance.db.getAuditLogs(40);
      assert.ok(
        logs.some((l) => l.action.includes('确认外部预审操作序号') && l.entityId === pr.ledgerId && l.detail.includes('seq=1 -> 3')),
        `${c.name}: audit log must record sequence advance`
      );
    }

    // Normal order control: #1 -> #2 -> #3 advances both adoptedSeq and adoptedRevision
    const normalPr = await env.createLedger();
    const seqTexts = ['同意继续流转', '合同已核对，同意付款', '合同有变，暂缓付款'];
    for (let i = 0; i < seqTexts.length; i += 1) {
      const res = await env.postFeedback(normalPr.ledgerId, {
        action: i === 0 ? 'adopted_direct' : 'adopted_edited',
        finalOpinion: seqTexts[i],
        verifiedReadBack: true,
        attemptId: `att-r10-normal-${i + 1}`,
        opinionHash: computeSha256Hex(seqTexts[i]),
        requestId: '91001',
        reviseAfterAdoption: i > 0,
        revisionSeq: i + 1,
      });
      assert.equal(res.status, 200);
      assert.equal((res.body.entry as Record<string, unknown>).adoptedSeq, i + 1);
      assert.equal((res.body.entry as Record<string, unknown>).adoptedRevision, i + 1);
    }
    const normalRow = env.instance.db.getEmbedPreReviewLedgerById(normalPr.ledgerId);
    assert.equal(normalRow?.adoptedSeq, 3);
    assert.equal(normalRow?.adoptedRevision, 3);
    assert.equal(normalRow?.finalOpinion, seqTexts[2]);
  } finally {
    await env.close();
  }
});

test('Round 10 P1-A: loader snippet is byte-synced and haflow:reread-page-result returns commentState hash without raw opinion text', () => {
  const generated = generateThinE9LoaderScript({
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
  assert.equal(onDisk, generated, 'deploy/e9-lite/e9-ecode-snippet.js must match generateThinE9LoaderScript byte-for-byte');

  // Execute the actual loader script inside a lightweight VM host with mocked WfForm
  const postedMessages: Array<Record<string, unknown>> = [];
  const listeners: Record<string, Array<(ev: unknown) => void>> = {};
  let currentComment: string | undefined = '秘密审批原文_绝不上报';
  const makeEl = (tag: string) => ({
    tagName: tag,
    id: '',
    title: '',
    src: '',
    textContent: '',
    style: { cssText: '', display: '', width: '' },
    children: [] as unknown[],
    appendChild(c: unknown) {
      this.children.push(c);
      return c;
    },
    addEventListener() {},
    setAttribute() {},
    remove() {},
  });
  const iframeWin = {
    postMessage(msg: Record<string, unknown>) {
      postedMessages.push(msg);
    },
  };
  const fakeIframe = Object.assign(makeEl('iframe'), { contentWindow: iframeWin });
  const fakeDoc = {
    readyState: 'complete',
    body: makeEl('body'),
    getElementById: () => null,
    createElement: (tag: string) => (tag === 'iframe' ? fakeIframe : makeEl(tag)),
    addEventListener: () => {},
  };
  const fakeWindow = {
    __HAFLOW_E9_LOADER_V2_MOUNTED__: false,
    location: {
      origin: 'https://oa.example.com',
      href: 'https://oa.example.com/spa/workflow/static4form/index.html#/main/workflow/req?requestid=91001&workflowid=910',
      search: '?requestid=91001&workflowid=910',
      hash: '#/main/workflow/req?requestid=91001&workflowid=910',
    },
    innerWidth: 1440,
    document: fakeDoc,
    URL,
    WfForm: {
      getGlobalStore: () => ({ commonParam: { requestid: '91001', workflowid: '910', nodeid: 'node_finance', formid: '-910', isviewonly: false } }),
      getFieldValue: (fid: string) => (fid === 'remark' ? currentComment : ''),
      changeFieldValue: () => true,
      getDetailAllRowIndexStr: () => '',
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      (listeners[type] ||= []).push(fn);
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
  };
  vm.runInNewContext(onDisk, {
    window: fakeWindow,
    document: fakeDoc,
    URL,
    setTimeout,
    clearTimeout,
    Math,
    Date,
    JSON,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    encodeURIComponent,
  });

  const emitMsg = (data: Record<string, unknown>) => {
    for (const fn of listeners.message || []) {
      fn({ origin: 'https://haflow.example.com', source: iframeWin, data });
    }
  };
  emitMsg({ type: 'haflow:embed-ready' });
  const locate = postedMessages.find((m) => m.type === 'haflow:locate-request')!;
  const corrId = String(locate.correlationId);
  emitMsg({
    type: 'haflow:field-read-plan',
    protocolVersion: '2.0',
    correlationId: corrId,
    payload: { allowed: true, configVersion: 'v1', remarkFieldId: 'remark', commentWritable: true, allowedFieldReadPlan: [] },
  });

  // 1. Readable non-empty comment -> status: 'ok', exact sha256Hex, length, NO raw text leaked
  emitMsg({ type: 'haflow:reread-page-request', protocolVersion: '2.0', correlationId: corrId, payload: { rereadId: 'rr-1' } });
  const res1 = postedMessages.filter((m) => m.type === 'haflow:reread-page-result').at(-1)!;
  const cs1 = (res1.payload as Record<string, unknown>).commentState as { status: string; hash: string; length: number };
  assert.equal(cs1.status, 'ok');
  assert.equal(cs1.hash, computeSha256Hex(currentComment));
  assert.equal(cs1.length, currentComment.length);
  assert.ok(!JSON.stringify(res1).includes(currentComment), 'reread-page-result must NEVER leak raw opinion text');

  // 2. Empty comment -> status: 'ok', hash of ''
  currentComment = '';
  emitMsg({ type: 'haflow:reread-page-request', protocolVersion: '2.0', correlationId: corrId, payload: { rereadId: 'rr-2' } });
  const res2 = postedMessages.filter((m) => m.type === 'haflow:reread-page-result').at(-1)!;
  const cs2 = (res2.payload as Record<string, unknown>).commentState as { status: string; hash: string; length: number };
  assert.equal(cs2.status, 'ok');
  assert.equal(cs2.hash, computeSha256Hex(''));
  assert.equal(cs2.length, 0);

  // 3. Unreadable comment (undefined) -> status: 'unreadable'
  currentComment = undefined;
  emitMsg({ type: 'haflow:reread-page-request', protocolVersion: '2.0', correlationId: corrId, payload: { rereadId: 'rr-3' } });
  const res3 = postedMessages.filter((m) => m.type === 'haflow:reread-page-result').at(-1)!;
  const cs3 = (res3.payload as Record<string, unknown>).commentState as { status: string; hash: string; length: number };
  assert.equal(cs3.status, 'unreadable');
  assert.equal(cs3.hash, '');
});

test('Round 10 P1-A/P1-B UI contract: duplicate guard runs after check-backfill, verifies commentState hash, and exposes 重试同步台账 without WfForm rewrite', () => {
  const cardSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/embed/EmbedApprovalCardView.tsx'), 'utf8');

  const directCheckIdx = cardSrc.indexOf("fetch('/api/e9-workbench/runtime/check-backfill'");
  const dynamicCheckDefIdx = cardSrc.indexOf("'/api/e9-workbench/runtime/check-backfill'");
  const dynamicCheckCallIdx = dynamicCheckDefIdx > 0 ? cardSrc.indexOf('fetch(checkUrl', dynamicCheckDefIdx) : -1;
  const checkIdx = directCheckIdx > 0 ? directCheckIdx : dynamicCheckCallIdx;
  const dupGuardIdx = cardSrc.indexOf('const liveCommentMatches = commentState?.status === \'ok\' && commentState.hash === currentOpinionHash;');
  assert.ok(checkIdx > 0 && dupGuardIdx > checkIdx, 'Duplicate backfill guard MUST run AFTER /api/e9-workbench/runtime/check-backfill');

  // Must route confirmed backfills through immutable scoped store & retry via submitLedgerOp without emitting fill-opinion-request
  assert.match(cardSrc, /registerConfirmedBackfill\(ledgerSyncStore,/);
  assert.match(cardSrc, /if \(prevConfirmed\.syncStatus === 'synced'\)/);
  assert.match(cardSrc, /await submitLedgerOp\(prevConfirmed, \{ fromUserAction: true \}\);/);

  // Standalone retry button, historical bill syncs, other-bill summary, and banners
  assert.match(cardSrc, /data-testid="e9-pending-ledger-sync"/);
  assert.match(cardSrc, /data-testid="e9-historical-pending-syncs"/);
  assert.match(cardSrc, /data-testid="e9-other-bills-pending"/);
  assert.match(cardSrc, /onClick=\{\(\) => void submitLedgerOp\(activePendingOp, \{ fromUserAction: true \}\)\}/);
  assert.match(cardSrc, /重试同步台账/);
  assert.match(cardSrc, /补录此历史记录/);

  // submitLedgerOp itself must NOT emit postMessage / haflow:fill-opinion-request
  const fnStart = cardSrc.indexOf('const submitLedgerOp = useCallback(');
  const fnEnd = cardSrc.indexOf('const runPreReview = useCallback(');
  const fnBody = cardSrc.slice(fnStart, fnEnd);
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  assert.ok(!fnBody.includes('haflow:fill-opinion-request'), 'submitLedgerOp must NEVER rewrite E9 OA');
  assert.ok(!fnBody.includes('postMessage'), 'submitLedgerOp must NEVER send postMessage to host');
});

test('Round 10 P2: config scanner ignores canonical SHA-256 hex digests containing decimal runs while still blocking real PII', () => {
  // Construct real 64-char SHA-256-format hex digests that intentionally embed phone, ID card, and bank card digit sequences flanked by hex letters [a-f]
  const hexWithPhone = 'abcdef13800138000abcdef1234567890abcdef1234567890abcdef123456789';
  const hexWithIdCard = 'abcde110101199001011234abcdef1234567890abcdef1234567890abcdef123';
  const hexWithBank = 'abcd6222021234567890123abcdef1234567890abcdef1234567890abcdef123';
  assert.equal(hexWithPhone.length, 64);
  assert.equal(hexWithIdCard.length, 64);
  assert.equal(hexWithBank.length, 64);

  const cleanBundle = {
    manifestHash: hexWithPhone,
    assets: [
      { key: 'a', contentHash: hexWithIdCard, snapshotHash: hexWithBank },
      { key: 'b', description: `校验和 ${hexWithPhone}`, checksum: hexWithBank },
    ],
  };
  const cleanFindings = scanConfigSecurityIssues(cleanBundle, { includeCustomerData: true });
  assert.deepEqual(cleanFindings, [], `Expected no false positives on SHA-256 hex digests, got: ${JSON.stringify(cleanFindings)}`);

  // Real un-hashed PII MUST still be flagged (even adjacent to Chinese characters!)
  const dirtyBundle = {
    note1: '联系电话13800138000请查收',
    note2: '经办人证件110101199001011234已归档',
    note3: '收款账号6222021234567890123',
    note4: '信用代码91310115MA1K3X1Y2W',
    contentHash: '13800138000', // NOT a 64-char SHA-256 hex digest -> must still be blocked!
  };
  const dirtyFindings = scanConfigSecurityIssues(dirtyBundle, { includeCustomerData: true });
  assert.ok(dirtyFindings.some((f) => f.path === '$.note1' && f.kind === 'pii_value'));
  assert.ok(dirtyFindings.some((f) => f.path === '$.note2' && f.kind === 'pii_value'));
  assert.ok(dirtyFindings.some((f) => f.path === '$.note3' && f.kind === 'pii_value'));
  assert.ok(dirtyFindings.some((f) => f.path === '$.note4' && f.kind === 'pii_value'));
  assert.ok(dirtyFindings.some((f) => f.path === '$.contentHash' && f.kind === 'pii_value'));
});

test('P1-2 server ledger guard: monotonic_seq_only persists adopted_attempt_id for idempotent retry and enforces ATTEMPT_CONFLICT / SEQUENCE_CONFLICT', async () => {
  const env = await setupRound10Server();
  try {
    const { ledgerId } = await env.createLedger();
    assert.ok(ledgerId);

    const opinionA = '合同已核对，同意付款';
    const opinionB = '合同有变，暂缓付款';
    const hashA = computeSha256Hex(opinionA);
    const hashB = computeSha256Hex(opinionB);

    const postFeedback = (body: Record<string, unknown>) =>
      env.postFeedback(ledgerId, { verifiedReadBack: true, requestId: '91001', ...body });

    // 1. A1 commits (rev=1, seq=1)
    const r1 = await postFeedback({ action: 'adopted_edited', finalOpinion: opinionA, attemptId: 'att-1', opinionHash: hashA, revisionSeq: 1 });
    assert.equal(r1.status, 200);

    // 2. Same-text A3 commits out-of-order after lost B2 (rev stays 1, seq=3, adopted_attempt_id MUST become att-3)
    const r3 = await postFeedback({
      action: 'adopted_edited',
      finalOpinion: opinionA,
      attemptId: 'att-3',
      opinionHash: hashA,
      revisionSeq: 3,
      reviseAfterAdoption: true,
    });
    assert.equal(r3.status, 200);
    const row3 = env.instance.db.getEmbedPreReviewLedgerById(ledgerId)!;
    assert.equal(row3.adoptedRevision, 1);
    assert.equal(row3.adoptedSeq, 3);
    assert.equal(row3.adoptedAttemptId, 'att-3');

    // 3. Retry A3 after dropped browser response -> MUST return 200 idempotent!
    const r3Retry = await postFeedback({
      action: 'adopted_edited',
      finalOpinion: opinionA,
      attemptId: 'att-3',
      opinionHash: hashA,
      revisionSeq: 3,
      reviseAfterAdoption: true,
    });
    assert.equal(r3Retry.status, 200);
    const retryBody = r3Retry.body as {
      entry: { adoptedRevision: number; adoptedSeq: number; adoptedAttemptId: string; adoptedOpinionHash: string; finalOpinion: string };
    };
    assert.equal(retryBody.entry.adoptedRevision, 1);
    assert.equal(retryBody.entry.adoptedSeq, 3);
    assert.equal(retryBody.entry.adoptedAttemptId, 'att-3');
    assert.equal(retryBody.entry.adoptedOpinionHash, hashA);
    assert.equal(retryBody.entry.finalOpinion, opinionA);

    // 4. Delayed B2 (seq=2 < 3) -> 409 STALE_REVISION
    const rB2 = await postFeedback({
      action: 'adopted_edited',
      finalOpinion: opinionB,
      attemptId: 'att-2',
      opinionHash: hashB,
      revisionSeq: 2,
      reviseAfterAdoption: true,
    });
    assert.equal(rB2.status, 409);
    assert.equal((rB2.body as { code: string }).code, 'STALE_REVISION');

    // 5. Same attemptId (att-3) with conflicting opinion -> 409 ATTEMPT_CONFLICT
    const rConflictText = await postFeedback({
      action: 'adopted_edited',
      finalOpinion: opinionB,
      attemptId: 'att-3',
      opinionHash: hashB,
      revisionSeq: 3,
      reviseAfterAdoption: true,
    });
    assert.equal(rConflictText.status, 409);
    assert.equal((rConflictText.body as { code: string }).code, 'ATTEMPT_CONFLICT');

    // 6. Same attemptId (att-3) with conflicting revisionSeq -> 409 ATTEMPT_CONFLICT
    const rConflictSeq = await postFeedback({
      action: 'adopted_edited',
      finalOpinion: opinionA,
      attemptId: 'att-3',
      opinionHash: hashA,
      revisionSeq: 4,
      reviseAfterAdoption: true,
    });
    assert.equal(rConflictSeq.status, 409);
    assert.equal((rConflictSeq.body as { code: string }).code, 'ATTEMPT_CONFLICT');

    // 7. Different attemptId (att-4) reusing current revisionSeq=3 -> 409 SEQUENCE_CONFLICT
    const rSeqConflict = await postFeedback({
      action: 'adopted_edited',
      finalOpinion: opinionB,
      attemptId: 'att-4',
      opinionHash: hashB,
      revisionSeq: 3,
      reviseAfterAdoption: true,
    });
    assert.equal(rSeqConflict.status, 409);
    assert.equal((rSeqConflict.body as { code: string }).code, 'SEQUENCE_CONFLICT');
  } finally {
    await env.close();
  }
});
