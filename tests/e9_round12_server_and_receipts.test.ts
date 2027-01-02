import { confirmFixtureAmount } from './helpers/e9ConfirmFixture.ts';
import assert from 'node:assert/strict';
import { fetchExpectedConfigurations, fetchExpectedRevision } from './helpers/e9RevisionHelper.ts';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import { computeSha256Hex } from '../server/connectors/e9LoaderContract';
import {
  applyFeedbackSuccess,
  applyFeedbackUnverified,
  applyIgnoredSuccess,
  beginIgnoreAction,
  createE9LedgerSyncStore,
  getActivePendingOp,
  getLedgerRecord,
  registerConfirmedBackfill,
  verifyAdoptionFeedbackReceipt,
  verifyIgnoredFeedbackReceipt,
} from '../src/utils/e9LedgerSyncState';

const TEST_PWD = 'E9-R12-Test-2026!';
const BILL_X = '90301';
const BILL_Y = '90302';
const OP_A = '合同有变，暂缓付款';
const OP_B = '合同已核对，同意付款';

async function setupR12Server() {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r12-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  const prevHosts = process.env.WEAVER_OA_ALLOWED_HOSTS;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;
  process.env.WEAVER_OA_ALLOWED_HOSTS = 'e9.mock.test';

  const { publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 1024,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  });
  const spkB64 = publicKey.toString('base64');

  const mockFetch: typeof fetch = async (input) => {
    const u = new URL(String(input));
    if (u.pathname === '/api/ec/dev/auth/regist') {
      return new Response(JSON.stringify({ code: 0, spk: spkB64, secrit: 'mock-secret' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u.pathname === '/api/ec/dev/auth/applytoken') {
      return new Response(JSON.stringify({ code: 0, token: 'mock-token' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u.pathname === '/api/workflow/paService/getWorkflowRequest') {
      const rid = u.searchParams.get('requestId') || BILL_X;
      return new Response(
        JSON.stringify({
          status: true,
          data: {
            requestId: rid,
            requestName: `预付款申请单 #${rid}`,
            currentNodeId: 'n_fin',
            currentnodeid: 'n_fin',
            workflowBaseInfo: { workflowId: '301', workflowName: '差旅对公付款流程301', formid: '-301', isbill: '1' },
            workflowMainTableInfo: {
              requestRecords: [
                {
                  workflowRequestTableFields: [
                    { fieldName: 'field30004', fieldShowName: '本次付款金额', fieldValue: '100' },
                    { fieldName: 'field30005', fieldShowName: '付款类型', fieldValue: '预付款' },
                  ],
                },
              ],
            },
            attachments: [],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ status: true, data: {} }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const instance = createHAFlowApp({
    dbPath: join(dir, 'r12.sqlite'),
    enabledPacks: 'e9-lite',
    checkStaticAssets: false,
    fetchImpl: mockFetch,
  });

  const users = instance.db.getUsers();
  const owner = users.find((u) => u.email === 'shen.mz@xinghai.cn')!;
  const other = users.find((u) => u.id !== owner.id)!;

  const setMapping = (userId: string, e9UserId: string, active: boolean, name = '映射用户') => {
    instance.db.upsertWeaverUserMapping(
      {
        haflowUserId: userId,
        e9UserId,
        e9Workcode: `W${e9UserId}`,
        e9LoginId: `login_${e9UserId}`,
        e9UserName: name,
        departmentName: '财务部',
        active,
      },
      'it-setup'
    );
  };

  setMapping(owner.id, '101', true, owner.name);
  setMapping(other.id, '102', true, other.name);

  instance.weaverOaService!.saveConfig(
    {
      enabled: true,
      apiBaseUrl: 'https://e9.mock.test',
      appId: 'mock-app-301',
      defaultUserId: '1',
      rsaEncoding: 'hex',
      tokenTtlSeconds: 1800,
      skipSession: true,
      sendSpkHeader: false,
      strictUserMapping: true,
    },
    owner.id,
    owner.name
  );

  const server = await new Promise<ReturnType<typeof instance.app.listen>>((ready) => {
    const s = instance.app.listen(0, '127.0.0.1', () => ready(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const login = async (email: string) => {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: email, password: TEST_PWD }),
    });
    const json = (await res.json()) as { token: string };
    return { 'content-type': 'application/json', Authorization: `Bearer ${json.token}` };
  };

  const ownerHeaders = await login(owner.email);
  const otherHeaders = await login(other.email);

  await fetch(`${baseUrl}/api/e9-workbench/inventory/import`, {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({
      sourceMode: 'manifest_import',
      items: [
        {
          workflowId: '301',
          workflowName: '差旅对公付款流程301',
          categoryName: '财务',
          formId: '-301',
          isBill: '1',
          e9Status: 'active',
          fields: [
            { fieldId: 'field30004', fieldName: 'field30004', fieldLabel: '本次付款金额', fieldType: 'currency' },
            { fieldId: 'field30005', fieldName: 'field30005', fieldLabel: '付款类型', fieldType: 'text' },
          ],
          nodes: [
            { nodeId: 'n_fin', nodeName: '财务审批', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] },
          ],
        },
      ],
    }),
  });
  await fetch(`${baseUrl}/api/e9-workbench/workflows/301/field-mapping`, {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({
      formKind: 'generic',
      remarkFieldId: 'remark',
      expectedRevision: await fetchExpectedRevision(baseUrl, '301', ownerHeaders, 'mapping'),
      entries: [
        { semanticKey: 'title', semanticLabel: '标题', physicalFieldId: 'requestname', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
        { semanticKey: 'amount', semanticLabel: '本次付款金额', physicalFieldId: 'field30004', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
        { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field30005', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
      ],
    }),
  });
  const ruleRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/301/rules`, {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({
      formKind: 'generic',
      expectedRevision: await fetchExpectedRevision(baseUrl, '301', ownerHeaders, 'rules'),
      rules: [
        { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额阈值', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 50000 } },
      ],
    }),
  });
  assert.equal(ruleRes.status, 200, await ruleRes.text());
  const genRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/301/acceptance-cases/generate`, {
    method: 'POST',
    headers: ownerHeaders,
  });
  assert.equal(genRes.status, 200, await genRes.text());
  await confirmFixtureAmount(baseUrl, ownerHeaders, BILL_X, '100');
  const valRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/301/validation/run`, {
    method: 'POST',
    headers: ownerHeaders,
  });
  assert.equal(valRes.status, 200, await valRes.text());
  const freezeRes = await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({
      batchName: 'R12 Batch',
      workflowIds: ['301'],
      expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['301'], ownerHeaders),
      grayScope: { workflowIds: ['301'], userIds: [owner.id, other.id] },
      confirmationNotes: 'r12',
    }),
  });
  const frozen = (await freezeRes.json()) as { batch: { id: string; concurrencyToken: string } };
  await fetch(`${baseUrl}/api/e9-workbench/batches/${frozen.batch.id}/publish`, {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({ expectedConcurrencyToken: frozen.batch.concurrencyToken }),
  });

  const createE9Ledger = async (requestId: string) => {
    const res = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        externalId: requestId,
        title: `预付款申请单 #${requestId}`,
        sourceSystem: 'weaver_oa_e9',
        processId: '301',
        formId: '-301',
        nodeId: 'n_fin',
        formFields: { title: `预付款申请单 #${requestId}`, amount: '100', paymentType: '预付款' },
        useAi: false,
      }),
    });
    assert.equal(res.status, 200);
    return (await res.json()) as { ledgerId: string; item: { suggestedNote: string } };
  };

  const getStats = async () => {
    const res = await fetch(`${baseUrl}/api/approval-agent/embed-ledger`, { headers: ownerHeaders });
    assert.equal(res.status, 200);
    return ((await res.json()) as { stats: Record<string, number> }).stats;
  };

  const postFeedback = async (ledgerId: string, body: Record<string, unknown>, headers = ownerHeaders) => {
    const res = await fetch(`${baseUrl}/api/approval-agent/embed-ledger/${ledgerId}/feedback`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  return {
    baseUrl,
    instance,
    owner,
    other,
    ownerHeaders,
    otherHeaders,
    setMapping,
    createE9Ledger,
    postFeedback,
    getStats,
    close: async () => {
      await new Promise<void>((r) => server.close(() => r()));
      instance.db.close();
      rmSync(dir, { recursive: true, force: true });
      if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
      else process.env.DEMO_USER_PASSWORD = prevPwd;
      if (prevHosts === undefined) delete process.env.WEAVER_OA_ALLOWED_HOSTS;
      else process.env.WEAVER_OA_ALLOWED_HOSTS = prevHosts;
    },
  };
}

test('Round 12 P0 (#4): E9 ignored and v2 adoption strictly require matching requestId & owner; non-E9 legacy preserved', async () => {
  const env = await setupR12Server();
  try {
    const lx = await env.createE9Ledger(BILL_X);
    const snap = JSON.parse(env.instance.db.getEmbedPreReviewLedgerById(lx.ledgerId)!.snapshotPayloadJson || '{}');
    assert.equal(snap.e9UserId, '101', 'v2 snapshot must bind resolved e9UserId');

    // Missing / blank / mismatched requestId on E9 ignored -> 400 with zero mutation
    for (const badReqId of [undefined, '', '   ', BILL_Y]) {
      const r = await env.postFeedback(lx.ledgerId, {
        action: 'ignored',
        ...(badReqId !== undefined ? { requestId: badReqId } : {}),
      });
      assert.equal(r.status, 400, `expected 400 for requestId=${JSON.stringify(badReqId)}`);
      assert.ok(r.body.code === 'REQUEST_ID_REQUIRED' || r.body.code === 'REQUEST_ID_MISMATCH');
      assert.equal(env.instance.db.getEmbedPreReviewLedgerById(lx.ledgerId)?.feedbackAction, null);
    }

    // Non-owner user attempting ignored with right requestId -> 403
    const cross = await env.postFeedback(lx.ledgerId, { action: 'ignored', requestId: BILL_X }, env.otherHeaders);
    assert.equal(cross.status, 403);
    assert.equal(env.instance.db.getEmbedPreReviewLedgerById(lx.ledgerId)?.feedbackAction, null);

    // Missing / mismatched requestId on E9 v2 adoption -> 400
    for (const badReqId of [undefined, '', BILL_Y]) {
      const r = await env.postFeedback(lx.ledgerId, {
        action: 'adopted_edited',
        finalOpinion: OP_A,
        verifiedReadBack: true,
        attemptId: 'att-r12-badreq',
        opinionHash: computeSha256Hex(OP_A),
        revisionSeq: 1,
        ...(badReqId !== undefined ? { requestId: badReqId } : {}),
      });
      assert.equal(r.status, 400);
      assert.equal(env.instance.db.getEmbedPreReviewLedgerById(lx.ledgerId)?.feedbackAction, null);
    }

    // Valid E9 ignored with matching requestId -> 200
    const okIgn = await env.postFeedback(lx.ledgerId, { action: 'ignored', requestId: BILL_X });
    assert.equal(okIgn.status, 200);
    assert.equal((okIgn.body.entry as Record<string, unknown>).feedbackAction, 'ignored');
    assert.equal((okIgn.body.entry as Record<string, unknown>).externalId, BILL_X);

    // Non-E9 legacy row compatibility preserved (no requestId, no E9 mapping required)
    const legacyId = 'epl-legacy-none9';
    env.instance.db.insertEmbedPreReviewLedger({
      id: legacyId,
      userId: env.owner.id,
      sourceSystem: 'external_crm',
      externalId: 'CRM-1',
      title: '外部单据',
      processType: '通用',
      amountWan: 1,
      decision: 'suggest_approve',
      confidence: 0.9,
      riskFlags: [],
      matchedRuleIds: [],
      knowledgeRefsCount: 0,
      suggestedNote: '同意',
      reason: 'ok',
      feedbackAction: null,
      finalOpinion: null,
      feedbackAt: null,
      distilledRuleId: null,
      snapshotHash: '',
      snapshotVersion: '',
      snapshotPayloadJson: '',
      adoptedAttemptId: null,
      adoptedOpinionHash: null,
      adoptedRevision: 0,
      adoptedSeq: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    env.setMapping(env.owner.id, '101', false, env.owner.name);
    const legacyRes = await env.postFeedback(legacyId, { action: 'ignored' });
    assert.equal(legacyRes.status, 200, 'non-E9 legacy row must stay compatible');
  } finally {
    await env.close();
  }
});

test('Round 12 P1-A: disabled, missing, shared, and mismatched E9 mapping return 403 + denial audit + zero mutation across all feedback modes', async () => {
  const env = await setupR12Server();
  try {
    const lFirst = await env.createE9Ledger(BILL_X);
    const lAdopted = await env.createE9Ledger(BILL_X);
    const lHist = await env.createE9Ledger(BILL_Y);
    const lIgn = await env.createE9Ledger(BILL_Y);

    // Seed lAdopted with an initial valid adoption (seq=1, rev=1, OP_A)
    const seed = await env.postFeedback(lAdopted.ledgerId, {
      action: 'adopted_edited',
      finalOpinion: OP_A,
      verifiedReadBack: true,
      attemptId: 'att-seed-1',
      opinionHash: computeSha256Hex(OP_A),
      requestId: BILL_X,
      revisionSeq: 1,
    });
    assert.equal(seed.status, 200);
    const statsBefore = await env.getStats();
    const rowAdoptedBefore = env.instance.db.getEmbedPreReviewLedgerById(lAdopted.ledgerId)!;

    // 1. Disable mapping -> ALL modes (first adoption, retry same attemptId, same-text re-click, historical backfill, ignored) MUST return 403
    env.setMapping(env.owner.id, '101', false, env.owner.name);

    const cases = [
      {
        name: 'first adoption',
        ledgerId: lFirst.ledgerId,
        body: { action: 'adopted_edited', finalOpinion: OP_A, verifiedReadBack: true, attemptId: 'att-f1', opinionHash: computeSha256Hex(OP_A), requestId: BILL_X, revisionSeq: 1 },
      },
      {
        name: 'retry same attemptId',
        ledgerId: lAdopted.ledgerId,
        body: { action: 'adopted_edited', finalOpinion: OP_A, verifiedReadBack: true, attemptId: 'att-seed-1', opinionHash: computeSha256Hex(OP_A), requestId: BILL_X, revisionSeq: 1 },
      },
      {
        name: 'same-text re-click',
        ledgerId: lAdopted.ledgerId,
        body: { action: 'adopted_edited', finalOpinion: OP_A, verifiedReadBack: true, attemptId: 'att-same-2', opinionHash: computeSha256Hex(OP_A), requestId: BILL_X, reviseAfterAdoption: true, revisionSeq: 2 },
      },
      {
        name: 'historical backfill',
        ledgerId: lHist.ledgerId,
        body: { action: 'adopted_edited', finalOpinion: OP_B, verifiedReadBack: true, attemptId: 'att-h1', opinionHash: computeSha256Hex(OP_B), requestId: BILL_Y, revisionSeq: 1 },
      },
      {
        name: 'ignored',
        ledgerId: lIgn.ledgerId,
        body: { action: 'ignored', requestId: BILL_Y },
      },
    ];

    for (const c of cases) {
      const r = await env.postFeedback(c.ledgerId, c.body);
      assert.equal(r.status, 403, `${c.name} must return 403 when mapping disabled`);
      assert.equal(r.body.code, 'E9_USER_MAPPING_INVALID', `${c.name} code`);
    }

    // Verify ZERO mutation on all rows & ROI stats
    assert.equal(env.instance.db.getEmbedPreReviewLedgerById(lFirst.ledgerId)?.feedbackAction, null);
    assert.equal(env.instance.db.getEmbedPreReviewLedgerById(lHist.ledgerId)?.feedbackAction, null);
    assert.equal(env.instance.db.getEmbedPreReviewLedgerById(lIgn.ledgerId)?.feedbackAction, null);
    const rowAdoptedAfter = env.instance.db.getEmbedPreReviewLedgerById(lAdopted.ledgerId)!;
    assert.equal(rowAdoptedAfter.adoptedSeq, rowAdoptedBefore.adoptedSeq);
    assert.equal(rowAdoptedAfter.adoptedRevision, rowAdoptedBefore.adoptedRevision);
    assert.equal(rowAdoptedAfter.adoptedAttemptId, rowAdoptedBefore.adoptedAttemptId);
    assert.equal(rowAdoptedAfter.finalOpinion, rowAdoptedBefore.finalOpinion);
    assert.deepEqual(await env.getStats(), statsBefore);

    // Denial audit logs written
    const audits = env.instance.db.getAuditLogs(50);
    assert.ok(audits.some((a) => a.result === '拒绝' && a.action.includes('映射失效阻断预审台账反馈')));

    // 2. Shared E9 userId across 2 active HAFlow accounts -> 403
    env.setMapping(env.owner.id, '101', true, env.owner.name);
    env.setMapping(env.other.id, '101', true, env.other.name);
    const sharedRes = await env.postFeedback(lFirst.ledgerId, {
      action: 'adopted_edited',
      finalOpinion: OP_A,
      verifiedReadBack: true,
      attemptId: 'att-shared',
      opinionHash: computeSha256Hex(OP_A),
      requestId: BILL_X,
      revisionSeq: 1,
    });
    assert.equal(sharedRes.status, 403);
    assert.equal(sharedRes.body.code, 'E9_USER_MAPPING_INVALID');

    // 3. Re-mapped to a DIFFERENT E9 userId -> 403 E9_USER_MAPPING_MISMATCH
    env.setMapping(env.other.id, '102', true, env.other.name);
    env.setMapping(env.owner.id, '999', true, env.owner.name);
    const mismatchRes = await env.postFeedback(lFirst.ledgerId, {
      action: 'adopted_edited',
      finalOpinion: OP_A,
      verifiedReadBack: true,
      attemptId: 'att-mismatch',
      opinionHash: computeSha256Hex(OP_A),
      requestId: BILL_X,
      revisionSeq: 1,
    });
    assert.equal(mismatchRes.status, 403);
    assert.equal(mismatchRes.body.code, 'E9_USER_MAPPING_MISMATCH');
    assert.equal(env.instance.db.getEmbedPreReviewLedgerById(lFirst.ledgerId)?.feedbackAction, null);

    // 4. Restored valid matching mapping -> 200 succeeds!
    env.setMapping(env.owner.id, '101', true, env.owner.name);
    const okRes = await env.postFeedback(lFirst.ledgerId, {
      action: 'adopted_edited',
      finalOpinion: OP_A,
      verifiedReadBack: true,
      attemptId: 'att-ok',
      opinionHash: computeSha256Hex(OP_A),
      requestId: BILL_X,
      revisionSeq: 1,
    });
    assert.equal(okRes.status, 200);
    assert.equal(env.instance.db.getEmbedPreReviewLedgerById(lFirst.ledgerId)?.feedbackAction, 'adopted_edited');
  } finally {
    await env.close();
  }
});

test('Round 12 P1-C: strict receipt verifier rejects empty, HTML-like, and every single-field mismatch without fallback', () => {
  const op = {
    ledgerId: 'epl-100',
    requestId: BILL_X,
    attemptId: 'att-100',
    revisionSeq: 3,
    opinionHash: computeSha256Hex(OP_A),
    opinion: OP_A,
  };
  const validEntry = {
    id: op.ledgerId,
    externalId: op.requestId,
    adoptedAttemptId: op.attemptId,
    adoptedSeq: 3,
    adoptedRevision: 1, // Distinct from adoptedSeq=3 (same-text re-click case)
    adoptedOpinionHash: op.opinionHash,
    feedbackAction: 'adopted_edited' as const,
    finalOpinion: OP_A,
  };

  // Real valid control
  const ok = verifyAdoptionFeedbackReceipt(op, { entry: validEntry }, { suggestedNote: '常规同意' });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.entry.adoptedSeq, 3);
    assert.equal(ok.entry.adoptedRevision, 1);
  }

  // adopted_direct classification control
  const directOk = verifyAdoptionFeedbackReceipt(op, { entry: { ...validEntry, feedbackAction: 'adopted_direct' } }, { suggestedNote: OP_A });
  assert.equal(directOk.ok, true);

  // Empty / non-object / missing entry
  for (const badPayload of [null, undefined, '', '<html>200</html>', [], {}, { entry: null }, { entry: [] }]) {
    assert.equal(verifyAdoptionFeedbackReceipt(op, badPayload).ok, false);
    assert.equal(verifyIgnoredFeedbackReceipt({ ledgerId: op.ledgerId, requestId: op.requestId }, badPayload).ok, false);
  }

  // Single-field mismatch matrix (every single required field!)
  const mutations: Array<{ field: string; patch: Record<string, unknown> }> = [
    { field: 'id missing', patch: { id: '' } },
    { field: 'id wrong', patch: { id: 'epl-other' } },
    { field: 'externalId missing', patch: { externalId: undefined } },
    { field: 'externalId wrong', patch: { externalId: BILL_Y } },
    { field: 'adoptedAttemptId missing', patch: { adoptedAttemptId: null } },
    { field: 'adoptedAttemptId wrong', patch: { adoptedAttemptId: 'att-other' } },
    { field: 'adoptedSeq missing', patch: { adoptedSeq: undefined } },
    { field: 'adoptedSeq wrong (rev instead of seq)', patch: { adoptedSeq: 1 } },
    { field: 'adoptedOpinionHash missing', patch: { adoptedOpinionHash: '' } },
    { field: 'adoptedOpinionHash wrong', patch: { adoptedOpinionHash: 'f'.repeat(64) } },
    { field: 'adoptedRevision missing', patch: { adoptedRevision: undefined } },
    { field: 'adoptedRevision zero', patch: { adoptedRevision: 0 } },
    { field: 'feedbackAction missing', patch: { feedbackAction: null } },
    { field: 'feedbackAction ignored', patch: { feedbackAction: 'ignored' } },
    { field: 'feedbackAction wrong class vs suggested', patch: { feedbackAction: 'adopted_direct' } },
    { field: 'finalOpinion missing', patch: { finalOpinion: null } },
    { field: 'finalOpinion wrong', patch: { finalOpinion: OP_B } },
  ];
  for (const m of mutations) {
    const res = verifyAdoptionFeedbackReceipt(op, { entry: { ...validEntry, ...m.patch } }, { suggestedNote: '常规同意' });
    assert.equal(res.ok, false, `expected reject for ${m.field}`);
  }

  // Ignored verifier single-field mismatch matrix
  assert.equal(
    verifyIgnoredFeedbackReceipt(
      { ledgerId: op.ledgerId, requestId: BILL_X },
      { entry: { id: op.ledgerId, externalId: BILL_X, feedbackAction: 'ignored' } }
    ).ok,
    true
  );
  assert.equal(
    verifyIgnoredFeedbackReceipt(
      { ledgerId: op.ledgerId, requestId: BILL_X },
      { entry: { id: 'epl-wrong', externalId: BILL_X, feedbackAction: 'ignored' } }
    ).ok,
    false
  );
  assert.equal(
    verifyIgnoredFeedbackReceipt(
      { ledgerId: op.ledgerId, requestId: BILL_X },
      { entry: { id: op.ledgerId, externalId: BILL_Y, feedbackAction: 'ignored' } }
    ).ok,
    false
  );
  assert.equal(
    verifyIgnoredFeedbackReceipt(
      { ledgerId: op.ledgerId, requestId: BILL_X },
      { entry: { id: op.ledgerId, externalId: BILL_X, feedbackAction: 'adopted_direct' } }
    ).ok,
    false
  );
});

test('Round 12 P1-B/C state machine: applyFeedbackUnverified keeps pending_retry and late Ignore after adoption is rejected by actionSeq', () => {
  const store = createE9LedgerSyncStore();
  const scope = {
    userId: 'u-1',
    sourceScope: 'http://e9.test',
    requestId: BILL_X,
    workflowId: '301',
    ledgerId: 'epl-r12',
  };

  // Start Ignore (actionSeq=1) without consuming revisionSeq
  const ignTok = beginIgnoreAction(store, scope)!;
  assert.equal(ignTok.actionSeq, 1);

  // Confirm backfill (revisionSeq=1, actionSeq=2) while Ignore is still in flight
  const op = registerConfirmedBackfill(store, {
    ...scope,
    formId: '-301',
    nodeId: 'n_fin',
    attemptId: 'att-1',
    action: 'adopted_edited',
    opinion: OP_A,
    opinionHash: computeSha256Hex(OP_A),
    pageBaselineHash: 'pb',
  });
  assert.equal(op.revisionSeq, 1);

  // Late Ignore response arrives -> MUST return false & never set ignoredCommitted
  assert.equal(applyIgnoredSuccess(store, scope, ignTok.actionSeq), false);
  const rec = getLedgerRecord(store, scope.userId, scope.sourceScope, scope.requestId, scope.ledgerId)!;
  assert.equal(rec.ignoredCommitted, false);

  // Unverified receipt keeps op pending_retry (never synced!)
  const unv = applyFeedbackUnverified(store, op.recordKey, op.attemptId, '回执缺少 entry');
  assert.equal(unv.shouldNotify, true);
  assert.equal(getActivePendingOp(rec)?.syncStatus, 'pending_retry');
  assert.equal(getActivePendingOp(rec)?.errorCode, 'UNVERIFIED_RECEIPT');

  // Valid verified receipt completes cleanly
  applyFeedbackSuccess(store, op.recordKey, op.attemptId, {
    id: scope.ledgerId,
    externalId: scope.requestId,
    adoptedAttemptId: op.attemptId,
    adoptedSeq: 1,
    adoptedRevision: 1,
    adoptedOpinionHash: op.opinionHash,
    feedbackAction: 'adopted_edited',
    finalOpinion: OP_A,
  });
  assert.equal(getActivePendingOp(rec), null);
  assert.equal(rec.latestSyncedSeq, 1);
});
