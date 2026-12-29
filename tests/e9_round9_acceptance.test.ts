import assert from 'node:assert/strict';
import { fetchExpectedConfigurations, fetchExpectedRevision } from './helpers/e9RevisionHelper.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import { createHAFlowApp } from '../server/app';
import { computeE9PageBaselineHash, computeSha256Hex } from '../server/connectors/e9LoaderContract';

function makeTempDb(): { dbPath: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-e9-r9-'));
  return {
    dbPath: path.join(dir, 'haflow.sqlite'),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

async function setupRound9Server() {
  const { dbPath, cleanup } = makeTempDb();
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = 'Round9-Test-Password-2026!';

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
      e9UserId: 'e9_u_r9',
      e9Workcode: 'W_E9_R9',
      e9LoginId: 'e9_u_r9',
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
      requestId: '90901',
      workflowId: '901',
      formId: '-901',
      isBill: '1',
      workflowName: '预付款审批流',
      currentNodeId: 'node_finance',
      status: '待办',
      requestName: '预付款申请单 #90901',
      mainTableFields: [
        { fieldName: 'field9101', fieldLabel: '本次付款金额', fieldValue: '100' },
        { fieldName: 'field9102', fieldLabel: '标题', fieldValue: '预付款申请单 #90901' },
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
          workflowId: '901',
          workflowName: '预付款审批流',
          categoryName: '财务',
          formId: '-901',
          isBill: '1',
          e9Status: 'active',
          fields: [
            { fieldId: 'field9101', fieldName: 'field9101', fieldLabel: '本次付款金额', fieldType: 'currency' },
            { fieldId: 'field9102', fieldName: 'field9102', fieldLabel: '标题', fieldType: 'text' },
          ],
          nodes: [
            { nodeId: 'node_finance', nodeName: '财务审批', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] },
          ],
        },
      ],
    }),
  });
  await fetch(`${baseUrl}/api/e9-workbench/workflows/901/field-mapping`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      formKind: 'generic',
      remarkFieldId: 'remark',
      expectedRevision: await fetchExpectedRevision(baseUrl, '901', authHeaders, 'mapping'),
      entries: [
        { semanticKey: 'title', semanticLabel: '标题', physicalFieldId: 'field9102', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
        { semanticKey: 'amount', semanticLabel: '本次付款金额', physicalFieldId: 'field9101', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
      ],
    }),
  });
  await fetch(`${baseUrl}/api/e9-workbench/workflows/901/rules`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      formKind: 'generic',
      expectedRevision: await fetchExpectedRevision(baseUrl, '901', authHeaders, 'rules'),
      rules: [
        { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额阈值', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 50000 } },
      ],
    }),
  });
  const genRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/901/acceptance-cases/generate`, {
    method: 'POST',
    headers: authHeaders,
  });
  assert.equal(genRes.status, 200, await genRes.text());
  const valRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/901/validation/run`, {
    method: 'POST',
    headers: authHeaders,
  });
  assert.equal(valRes.status, 200, await valRes.text());
  const freezeRes = await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      batchName: 'R9 验收批次',
      workflowIds: ['901'],
      expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['901'], authHeaders),
      grayScope: { workflowIds: ['901'], userIds: [loginBody.user.id] },
      confirmationNotes: 'round9',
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
      { semanticKey: 'amount', physicalFieldId: 'field9101', unit: 'yuan' as const, status: 'value' as const, value: '100' },
      { semanticKey: 'title', physicalFieldId: 'field9102', status: 'value' as const, value: '预付款申请单 #90901' },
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
        externalId: '90901',
        title: '预付款申请单 #90901',
        sourceSystem: 'weaver_oa_e9',
        processId: '901',
        formId: '-901',
        nodeId: 'node_finance',
        formFields: { title: '预付款申请单 #90901', amount: '100' },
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
    userId: loginBody.user.id,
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

test('Round 9 P0: out-of-order feedback requests (1 -> 3 -> 2 and 2 -> 1) NEVER overwrite newer ledger opinion', async () => {
  const env = await setupRound9Server();
  try {
    // Scenario A: normal #1, then #3 arrives BEFORE delayed #2
    const prA = await env.createLedger();
    const text1 = '同意继续流转';
    const text2 = '合同已核对，同意付款';
    const text3 = '合同有变，暂缓付款';

    const r1 = await env.postFeedback(prA.ledgerId, {
      action: 'adopted_direct',
      finalOpinion: text1,
      verifiedReadBack: true,
      attemptId: 'att-r9-a1',
      opinionHash: computeSha256Hex(text1),
      requestId: '90901',
      revisionSeq: 1,
    });
    assert.equal(r1.status, 200);
    assert.equal((r1.body.entry as Record<string, unknown>).adoptedRevision, 1);

    // #3 arrives FIRST (business revision 1 -> 2, operation seq 1 -> 3)
    const r3 = await env.postFeedback(prA.ledgerId, {
      action: 'adopted_edited',
      finalOpinion: text3,
      verifiedReadBack: true,
      attemptId: 'att-r9-a3',
      opinionHash: computeSha256Hex(text3),
      requestId: '90901',
      reviseAfterAdoption: true,
      revisionSeq: 3,
    });
    assert.equal(r3.status, 200);
    assert.equal((r3.body.entry as Record<string, unknown>).adoptedRevision, 2);
    assert.equal((r3.body.entry as Record<string, unknown>).adoptedSeq, 3);
    assert.equal((r3.body.entry as Record<string, unknown>).finalOpinion, text3);

    // Delayed #2 arrives AFTER #3 -> MUST return 409 STALE_REVISION and preserve #3!
    const r2 = await env.postFeedback(prA.ledgerId, {
      action: 'adopted_edited',
      finalOpinion: text2,
      verifiedReadBack: true,
      attemptId: 'att-r9-a2',
      opinionHash: computeSha256Hex(text2),
      requestId: '90901',
      reviseAfterAdoption: true,
      revisionSeq: 2,
    });
    assert.equal(r2.status, 409);
    assert.equal(r2.body.code, 'STALE_REVISION');
    assert.equal(r2.body.currentAdoptedRevision, 2);
    assert.equal(r2.body.currentAdoptedSeq, 3);

    const rowA = env.instance.db.getEmbedPreReviewLedgerById(prA.ledgerId);
    assert.equal(rowA?.finalOpinion, text3);
    assert.equal(rowA?.adoptedRevision, 2);
    assert.equal(rowA?.adoptedSeq, 3);
    assert.equal(rowA?.adoptedAttemptId, 'att-r9-a3');

    // Exact retry of #3 stays idempotent (HTTP 200)
    const r3Retry = await env.postFeedback(prA.ledgerId, {
      action: 'adopted_edited',
      finalOpinion: text3,
      verifiedReadBack: true,
      attemptId: 'att-r9-a3',
      opinionHash: computeSha256Hex(text3),
      requestId: '90901',
      reviseAfterAdoption: true,
      revisionSeq: 3,
    });
    assert.equal(r3Retry.status, 200);

    // Duplicate click with IDENTICAL opinion text & higher seq stays idempotent on adoptedRevision while advancing adoptedSeq
    const r3SameText = await env.postFeedback(prA.ledgerId, {
      action: 'adopted_edited',
      finalOpinion: text3,
      verifiedReadBack: true,
      attemptId: 'att-r9-a4-same',
      opinionHash: computeSha256Hex(text3),
      requestId: '90901',
      reviseAfterAdoption: true,
      revisionSeq: 4,
    });
    assert.equal(r3SameText.status, 200);
    assert.equal((r3SameText.body.entry as Record<string, unknown>).adoptedRevision, 2);
    assert.equal((r3SameText.body.entry as Record<string, unknown>).adoptedSeq, 4);

    // Scenario B: #2 arrives FIRST when ledger is still at rev 0 / seq 0, then delayed #1 arrives later
    const prB = await env.createLedger();
    const b2 = await env.postFeedback(prB.ledgerId, {
      action: 'adopted_edited',
      finalOpinion: text3,
      verifiedReadBack: true,
      attemptId: 'att-r9-b2',
      opinionHash: computeSha256Hex(text3),
      requestId: '90901',
      reviseAfterAdoption: true,
      revisionSeq: 2,
    });
    assert.equal(b2.status, 200);
    assert.equal((b2.body.entry as Record<string, unknown>).adoptedRevision, 1);
    assert.equal((b2.body.entry as Record<string, unknown>).adoptedSeq, 2);

    const b1Delayed = await env.postFeedback(prB.ledgerId, {
      action: 'adopted_direct',
      finalOpinion: text1,
      verifiedReadBack: true,
      attemptId: 'att-r9-b1',
      opinionHash: computeSha256Hex(text1),
      requestId: '90901',
      revisionSeq: 1,
    });
    assert.equal(b1Delayed.status, 409);
    assert.equal(b1Delayed.body.code, 'STALE_REVISION');
    const rowB = env.instance.db.getEmbedPreReviewLedgerById(prB.ledgerId);
    assert.equal(rowB?.finalOpinion, text3);
    assert.equal(rowB?.adoptedRevision, 1);
    assert.equal(rowB?.adoptedSeq, 2);

    // Invalid revisionSeq rejected with 400
    const badSeq = await env.postFeedback(prB.ledgerId, {
      action: 'adopted_edited',
      finalOpinion: text3,
      verifiedReadBack: true,
      attemptId: 'att-r9-bad',
      opinionHash: computeSha256Hex(text3),
      requestId: '90901',
      revisionSeq: 0,
    });
    assert.equal(badSeq.status, 400);
    assert.equal(badSeq.body.code, 'INVALID_REVISION_SEQ');

    // Audit trail explicitly records rev/seq progression
    const logs = env.instance.db.getAuditLogs(30);
    assert.ok(logs.some((l) => l.action.includes('修订外部预审采纳意见') && l.entityId === prA.ledgerId && l.detail.includes('rev=1 -> 2')));
  } finally {
    await env.close();
  }
});

test('Round 9 P0/P1/Minor UI & E2E contracts: revisionSeq, live manual re-review, duplicate backfill guard, and legacy browser spec', () => {
  const cardSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/embed/EmbedApprovalCardView.tsx'), 'utf8');
  const stateSrc = fs.readFileSync(path.join(process.cwd(), 'src/utils/e9LedgerSyncState.ts'), 'utf8');

  // P0: sends monotonic revisionSeq (allocated strictly after WfForm read-back confirmation) and ignores STALE_REVISION without regressing UI state
  assert.match(stateSrc, /const revisionSeq = \(rec\.nextConfirmedSeq \+= 1\);/);
  assert.match(cardSrc, /revisionSeq:\s*opSnapshot\.revisionSeq/);
  assert.match(cardSrc, /errCode === 'STALE_REVISION'/);
  assert.match(stateSrc, /if \(serverSeq >= rec\.latestSyncedSeq\)/);
  assert.match(stateSrc, /const isCurrentLatest = op\.revisionSeq === rec\.latestConfirmedSeq && rec\.latestConfirmedAttemptId === op\.attemptId;/);

  // P1: manual re-review and AI review re-read live host page state before running pre-review
  assert.match(cardSrc, /onClick=\{\(\) => void handleManualReReview\(false\)\}/);
  assert.match(cardSrc, /onClick=\{\(\) => void handleManualReReview\(true\)\}/);
  assert.match(cardSrc, /const reread = await requestHostPageReread\(targetOrigin, (?:v2CorrelationRef\.current|frozen\.correlationId)\);/);
  assert.match(cardSrc, /const freshCtx = buildV2ContextFromPayload\(reread, contextRef\.current\);/);

  // Minor-1: duplicate identical backfill short-circuits AFTER reread & BEFORE WfForm write
  assert.match(cardSrc, /prevConfirmed\.opinionHash === currentOpinionHash/);
  assert.match(cardSrc, /未重复写入，也未新增修订记录/);

  // Minor-2: legacy v1 browser E2E test no longer times out waiting for removed v1 backfill button
  const e2eSrc = fs.readFileSync(path.join(process.cwd(), 'tests/browser/e9_embed_e2e.spec.ts'), 'utf8');
  assert.match(e2eSrc, /getByTestId\('e9-loader-upgrade-notice'\)/);
  assert.match(e2eSrc, /复制建议意见（只读降级）/);
  assert.match(e2eSrc, /toHaveCount\(0\)/);
});
