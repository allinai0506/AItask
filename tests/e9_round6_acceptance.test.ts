import assert from 'node:assert/strict';
import { fetchExpectedConfigurations, fetchExpectedRevision } from './helpers/e9RevisionHelper.ts';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import { createHAFlowApp } from '../server/app.ts';
import { analyzeInvoiceAuthenticity } from '../server/connectors/e9WorkbenchService.ts';

async function loginAs(baseUrl: string, email: string, password: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: email, password }),
  });
  assert.equal(res.status, 200, `login failed for ${email}: ${res.status}`);
  const data = (await res.json()) as { token?: string };
  assert.ok(data.token);
  return data.token;
}

function makeTempApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-e9-r6-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  const pwd = 'E9-Round6-Test-Password-2026!';
  process.env.DEMO_USER_PASSWORD = pwd;
  const instance = createHAFlowApp({
    dbPath: path.join(dir, 'wb.sqlite'),
    enabledPacks: 'e9-lite',
    embedAllowedOrigins: 'http://127.0.0.1:41001',
    checkStaticAssets: false,
  });
  return {
    dir,
    pwd,
    instance,
    cleanup: () => {
      instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
      if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
      else process.env.DEMO_USER_PASSWORD = prevPwd;
    },
  };
}

function stubRestReady(instance: ReturnType<typeof createHAFlowApp>) {
  const svc = instance.weaverOaService;
  assert.ok(svc, 'weaverOaService must be initialized');
  (svc as unknown as Record<string, unknown>).getPublicConfigResponse = () => ({
    envStatus: { restApiReady: true },
  });
  return svc;
}

function bindUserToE9(instance: ReturnType<typeof createHAFlowApp>, email: string, e9UserId: string) {
  const user = instance.db.getUsers().find((u) => u.email === email)!;
  assert.ok(user, `user not found: ${email}`);
  instance.db.upsertWeaverUserMapping(
    {
      haflowUserId: user.id,
      e9UserId,
      e9Workcode: `W_${e9UserId}`,
      e9LoginId: e9UserId.toLowerCase(),
      e9UserName: user.name,
      departmentName: '财务',
      active: true,
    },
    user.id
  );
  return user;
}

async function seedAndPublishWorkflow301(baseUrl: string, headers: Record<string, string>, threshold = 50000) {
  await fetch(`${baseUrl}/api/e9-workbench/inventory/import`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      sourceMode: 'manifest_import',
      items: [{
        workflowId: '301',
        workflowName: '日常付款审批',
        categoryName: '财务',
        formId: '-301',
        isBill: '1',
        e9Status: 'active',
        fields: [
          { fieldId: 'field001', fieldName: 'field001', fieldLabel: '标题', fieldType: 'text' },
          { fieldId: 'field002', fieldName: 'field002', fieldLabel: '本次金额', fieldType: 'currency' },
          { fieldId: 'field003', fieldName: 'field003', fieldLabel: '收款方', fieldType: 'text' },
          { fieldId: 'field004', fieldName: 'field004', fieldLabel: '银行账号', fieldType: 'text' },
          { fieldId: 'field005', fieldName: 'field005', fieldLabel: '合同金额', fieldType: 'currency' },
          { fieldId: 'field006', fieldName: 'field006', fieldLabel: '公开附件', fieldType: 'attachment' },
          { fieldId: 'field007', fieldName: 'field007', fieldLabel: '保密附件', fieldType: 'attachment' },
        ],
        nodes: [
          { nodeId: 'n_fin', nodeName: '财务审批', nodeType: 'approve', canFillComment: true, hiddenFieldIds: ['field007'] },
          { nodeId: 'n_arch', nodeName: '归档节点', nodeType: 'archive', canFillComment: false, hiddenFieldIds: ['field007'] },
        ],
      }],
    }),
  });
  await fetch(`${baseUrl}/api/e9-workbench/workflows/301/field-mapping`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      formKind: 'generic',
      remarkFieldId: 'remark',
      expectedRevision: await fetchExpectedRevision(baseUrl, '301', headers, 'mapping'),
      entries: [
        { semanticKey: 'title', semanticLabel: '标题', physicalFieldId: 'field001', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
        { semanticKey: 'amount', semanticLabel: '本次金额', physicalFieldId: 'field002', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
        { semanticKey: 'payeeName', semanticLabel: '收款方', physicalFieldId: 'field003', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: false },
        { semanticKey: 'bankAccount', semanticLabel: '银行账号', physicalFieldId: 'field004', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: false },
        { semanticKey: 'contractAmountYuan', semanticLabel: '合同金额', physicalFieldId: 'field005', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false },
      ],
    }),
  });
  await fetch(`${baseUrl}/api/e9-workbench/workflows/301/rules`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      formKind: 'generic',
      expectedRevision: await fetchExpectedRevision(baseUrl, '301', headers, 'rules'),
      rules: [
        { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额阈值', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold } },
      ],
    }),
  });
  assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/301/acceptance-cases/generate`, { method: 'POST', headers })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/301/validation/run`, { method: 'POST', headers })).status, 200);
  const freeze = (await (await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ batchName: `B301-${threshold}`, workflowIds: ['301'], expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['301'], headers) }),
  })).json()) as { batch: { id: string; concurrencyToken: string } };
  const pubRes = await fetch(`${baseUrl}/api/e9-workbench/batches/${freeze.batch.id}/publish`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ expectedConcurrencyToken: freeze.batch.concurrencyToken }),
  });
  assert.equal(pubRes.status, 200);
}

const VALID_INVOICE_FACE = [
  '电子发票（增值税专用发票）',
  '发票号码：26312000000123456789',
  '开票日期：2026年03月15日',
  '购买方名称：示例企业有限公司',
  '统一社会信用代码：91310000123456789X',
  '价税合计：100.00',
].join('\n');

test('Round 6 P0-1: decision snapshot binding blocks stale backfill across amount, payee, bankAccount, contractAmount, attachments, configVersion, and wrong owner', async () => {
  const env = makeTempApp();
  const server = await new Promise<ReturnType<typeof env.instance.app.listen>>((resolve) => {
    const s = env.instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const adminToken = await loginAs(baseUrl, 'shen.mz@xinghai.cn', env.pwd);
    const adminHeaders = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
    bindUserToE9(env.instance, 'shen.mz@xinghai.cn', 'E9_ADMIN_1');
    const secondUser = env.instance.db.getUsers().find((u) => u.email !== 'shen.mz@xinghai.cn')!;
    const secondToken = await loginAs(baseUrl, secondUser.email, env.pwd);
    const secondHeaders = { Authorization: `Bearer ${secondToken}`, 'Content-Type': 'application/json' };
    bindUserToE9(env.instance, secondUser.email, 'E9_USER_2');

    await seedAndPublishWorkflow301(baseUrl, adminHeaders, 50000);

    const liveState = {
      requestId: '90301',
      workflowId: '301',
      formId: '-301',
      nodeId: 'n_fin',
      status: '审批中',
      amount: '100.00',
      payeeName: '星海供应商A',
      bankAccount: '62220001',
      contractAmount: '100.00',
      attachments: [] as Array<{ fileId: string; fileName: string; fieldName: string; fieldLabel: string }>,
    };

    const svc = stubRestReady(env.instance);
    (svc as unknown as Record<string, unknown>).getWorkflowRequest = async () => ({
      ok: true,
      workflow: {
        requestId: liveState.requestId,
        workflowId: liveState.workflowId,
        formId: liveState.formId,
        workflowName: '日常付款审批',
        currentNodeId: liveState.nodeId,
        status: liveState.status,
        mainTableFields: [
          { fieldName: 'field001', fieldLabel: '标题', fieldValue: '常规低额付款单' },
          { fieldName: 'field002', fieldLabel: '本次金额', fieldValue: liveState.amount },
          { fieldName: 'field003', fieldLabel: '收款方', fieldValue: liveState.payeeName },
          { fieldName: 'field004', fieldLabel: '银行账号', fieldValue: liveState.bankAccount },
          { fieldName: 'field005', fieldLabel: '合同金额', fieldValue: liveState.contractAmount },
        ],
        attachments: liveState.attachments,
      },
    });

    // Resolve runtime manifest to get exact active configVersion
    const manifest = (await (await fetch(`${baseUrl}/api/e9-workbench/runtime/resolve-manifest`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ workflowId: '301', nodeId: 'n_fin', formId: '-301' }),
    })).json()) as { allowed: boolean; configVersion: string };
    assert.equal(manifest.allowed, true);

    // Formal pre-review at 100 yuan (clean bill, no abnormal/unverified invoice)
    const preRes = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        externalId: '90301',
        title: '常规低额付款单',
        sourceSystem: 'weaver_oa_e9',
        processId: '301',
        formId: '-301',
        nodeId: 'n_fin',
        formFields: { amount: '100.00', payeeName: '星海供应商A', bankAccount: '62220001', contractAmountYuan: '100.00' },
      }),
    });
    assert.equal(preRes.status, 200);
    const preBody = (await preRes.json()) as { ledgerId: string; snapshotHash?: string; item: { decision: string } };
    assert.ok(preBody.ledgerId, 'ledgerId must be saved');
    assert.ok(preBody.snapshotHash && preBody.snapshotHash.length === 32, 'snapshotHash must be returned');
    const savedLedger = env.instance.db.getEmbedPreReviewLedgerById(preBody.ledgerId);
    assert.equal(savedLedger?.snapshotHash, preBody.snapshotHash, 'snapshotHash must persist in SQLite ledger');

    const checkBackfill = async (hdrs: Record<string, string>, extra: Record<string, unknown> = {}) =>
      (await (await fetch(`${baseUrl}/api/e9-workbench/runtime/check-backfill`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({
          requestId: '90301',
          workflowId: '301',
          formId: '-301',
          nodeId: 'n_fin',
          configVersion: manifest.configVersion,
          ledgerId: preBody.ledgerId,
          snapshotHash: preBody.snapshotHash,
          ...extra,
        }),
      })).json()) as { allowed: boolean; code?: string; shouldReReview?: boolean };

    // 1. Unchanged data -> allowed!
    assert.equal((await checkBackfill(adminHeaders)).allowed, true);

    // 2. Wrong ledger owner -> denied!
    const wrongOwner = await checkBackfill(secondHeaders);
    assert.equal(wrongOwner.allowed, false);
    assert.equal(wrongOwner.code, 'LEDGER_OWNER_MISMATCH');

    // 3. Amount changed 100 -> 90000 -> SNAPSHOT_STALE + shouldReReview
    liveState.amount = '90000.00';
    const amtStale = await checkBackfill(adminHeaders);
    assert.equal(amtStale.allowed, false);
    assert.equal(amtStale.code, 'SNAPSHOT_STALE');
    assert.equal(amtStale.shouldReReview, true);
    liveState.amount = '100.00';
    assert.equal((await checkBackfill(adminHeaders)).allowed, true);

    // 4. Payee changed -> SNAPSHOT_STALE
    liveState.payeeName = '陌生收款方B';
    assert.equal((await checkBackfill(adminHeaders)).code, 'SNAPSHOT_STALE');
    liveState.payeeName = '星海供应商A';

    // 5. Bank account changed -> SNAPSHOT_STALE
    liveState.bankAccount = '62229999';
    assert.equal((await checkBackfill(adminHeaders)).code, 'SNAPSHOT_STALE');
    liveState.bankAccount = '62220001';

    // 6. Contract amount changed -> SNAPSHOT_STALE
    liveState.contractAmount = '99999.00';
    assert.equal((await checkBackfill(adminHeaders)).code, 'SNAPSHOT_STALE');
    liveState.contractAmount = '100.00';

    // 7. Visible attachment added -> ATTACHMENT_EVIDENCE_CHANGED
    liveState.attachments = [{ fileId: 'F-NEW-1', fileName: '补充说明.pdf', fieldName: 'field006', fieldLabel: '公开附件' }];
    assert.equal((await checkBackfill(adminHeaders)).code, 'ATTACHMENT_EVIDENCE_CHANGED');
    liveState.attachments = [];

    // 8. Missing snapshotHash when ledgerId provided -> SNAPSHOT_STALE
    const missingHash = await checkBackfill(adminHeaders, { snapshotHash: '' });
    assert.equal(missingHash.allowed, false);
    assert.equal(missingHash.code, 'SNAPSHOT_STALE');

    // 9. Config version bumped -> CONFIG_VERSION_CHANGED
    await fetch(`${baseUrl}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        formKind: 'generic',
        expectedRevision: await fetchExpectedRevision(baseUrl, '301', adminHeaders, 'rules'),
        rules: [
          { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额阈值', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 80000 } },
        ],
      }),
    });
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/301/acceptance-cases/generate`, { method: 'POST', headers: adminHeaders })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/301/validation/run`, { method: 'POST', headers: adminHeaders })).status, 200);
    const freeze2 = (await (await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ batchName: 'B301-80k', workflowIds: ['301'], expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['301'], adminHeaders) }),
    })).json()) as { batch: { id: string; concurrencyToken: string } };
    assert.equal(
      (await fetch(`${baseUrl}/api/e9-workbench/batches/${freeze2.batch.id}/publish`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ expectedConcurrencyToken: freeze2.batch.concurrencyToken }),
      })).status,
      200
    );
    const bumped = await checkBackfill(adminHeaders);
    assert.equal(bumped.allowed, false);
    assert.equal(bumped.code, 'CONFIG_VERSION_CHANGED');
    assert.equal(bumped.shouldReReview, true);
  } finally {
    server.close();
    env.cleanup();
  }
});

test('Round 6 P0-2: requestId and formId mismatches are blocked across dry-run, formal pre-review, and check-backfill, and EmbedApprovalCardView sends dedicated formId', async () => {
  const env = makeTempApp();
  const server = await new Promise<ReturnType<typeof env.instance.app.listen>>((resolve) => {
    const s = env.instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const token = await loginAs(baseUrl, 'shen.mz@xinghai.cn', env.pwd);
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    bindUserToE9(env.instance, 'shen.mz@xinghai.cn', 'E9_ADMIN_2');
    await seedAndPublishWorkflow301(baseUrl, headers, 50000);

    const liveDoc = { requestId: '90399', workflowId: '301', formId: '-301' };
    const svc = stubRestReady(env.instance);
    (svc as unknown as Record<string, unknown>).getWorkflowRequest = async () => ({
      ok: true,
      workflow: {
        requestId: liveDoc.requestId,
        workflowId: liveDoc.workflowId,
        formId: liveDoc.formId,
        workflowName: '日常付款审批',
        currentNodeId: 'n_fin',
        status: '审批中',
        mainTableFields: [
          { fieldName: 'field001', fieldLabel: '标题', fieldValue: '串单测试' },
          { fieldName: 'field002', fieldLabel: '本次金额', fieldValue: '100.00' },
        ],
      },
    });

    // (a) requestId mismatch: asked 90301, server returned 90399
    const dryReq = await fetch(`${baseUrl}/api/e9-workbench/dry-run`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ workflowId: '301', mode: 'live_e9_readonly', requestId: '90301' }),
    });
    assert.equal(dryReq.status, 409);
    assert.equal(((await dryReq.json()) as { code?: string }).code, 'REQUEST_ID_MISMATCH');

    const preReq = (await (await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        externalId: '90301',
        title: '串单测试',
        sourceSystem: 'weaver_oa_e9',
        processId: '301',
        formId: '-301',
        nodeId: 'n_fin',
        dryRun: true,
      }),
    })).json()) as { item: { decision: string }; formValidationReport?: { findings: Array<{ code: string }> } };
    assert.equal(preReq.item.decision, 'must_review');
    assert.ok(preReq.formValidationReport?.findings.some((f) => f.code === 'REQUEST_ID_MISMATCH'));

    const bfReq = (await (await fetch(`${baseUrl}/api/e9-workbench/runtime/check-backfill`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ requestId: '90301', workflowId: '301', formId: '-301', nodeId: 'n_fin' }),
    })).json()) as { allowed: boolean; code?: string };
    assert.equal(bfReq.allowed, false);
    assert.equal(bfReq.code, 'REQUEST_ID_MISMATCH');

    // (b) formId mismatch: same requestId 90301 & workflowId 301, server formId is -302
    liveDoc.requestId = '90301';
    liveDoc.formId = '-302';

    const dryForm = await fetch(`${baseUrl}/api/e9-workbench/dry-run`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ workflowId: '301', mode: 'live_e9_readonly', requestId: '90301' }),
    });
    assert.equal(dryForm.status, 409);
    assert.equal(((await dryForm.json()) as { code?: string }).code, 'FORM_REQUEST_MISMATCH');

    const preForm = (await (await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        externalId: '90301',
        title: '串表测试',
        sourceSystem: 'weaver_oa_e9',
        processId: '301',
        formId: '-301',
        nodeId: 'n_fin',
        dryRun: true,
      }),
    })).json()) as { item: { decision: string }; formValidationReport?: { findings: Array<{ code: string }> } };
    assert.equal(preForm.item.decision, 'must_review');
    assert.ok(preForm.formValidationReport?.findings.some((f) => f.code === 'FORM_REQUEST_MISMATCH'));

    const bfForm = (await (await fetch(`${baseUrl}/api/e9-workbench/runtime/check-backfill`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ requestId: '90301', workflowId: '301', formId: '-301', nodeId: 'n_fin' }),
    })).json()) as { allowed: boolean; code?: string };
    assert.equal(bfForm.allowed, false);
    assert.equal(bfForm.code, 'FORM_REQUEST_MISMATCH');

    // (c) Static contract check on EmbedApprovalCardView.tsx
    const cardSrc = fs.readFileSync(path.resolve('src/components/embed/EmbedApprovalCardView.tsx'), 'utf8');
    assert.ok(cardSrc.includes("formId: String(loc.formId ?? prev?.formId ?? '').trim()"), 'v2 context must set dedicated formId');
    assert.ok(cardSrc.includes('formId: ctx.formId?.trim() || undefined'), 'runPreReview must send formId');
    assert.ok(
      cardSrc.includes('ledgerId: result?.ledgerId || undefined') ||
        cardSrc.includes('ledgerId: curLedgerId || undefined'),
      'check-backfill must send ledgerId'
    );
    assert.ok(
      cardSrc.includes('snapshotHash: result?.snapshotHash || undefined') ||
        cardSrc.includes('snapshotHash: resultRef.current?.snapshotHash || undefined'),
      'check-backfill must send snapshotHash'
    );
    assert.ok(cardSrc.includes('check.shouldReReview'), 'stale snapshot must trigger automatic re-review');
  } finally {
    server.close();
    env.cleanup();
  }
});

test('Round 6 P0-3: positive-allowlist invoice verification rejects abnormal/future-dated invoices and emits blocking findings even on low-amount generic forms', async () => {
  const cases: Array<{ label: string; extra: string; expectedIssued: 'invalidated' | 'unissued' }> = [
    { label: 'trailing bare 作废', extra: '作废', expectedIssued: 'invalidated' },
    { label: '发票状态：无效', extra: '发票状态：无效', expectedIssued: 'invalidated' },
    { label: '开具状态：未开具', extra: '开具状态：未开具', expectedIssued: 'unissued' },
    { label: '是否有效：否', extra: '是否有效：否', expectedIssued: 'invalidated' },
    { label: '作废标志：Y', extra: '作废标志：Y', expectedIssued: 'invalidated' },
    { label: 'future issue date 2099', extra: '', expectedIssued: 'unissued' },
  ];

  for (const c of cases) {
    const text = c.label.includes('2099')
      ? VALID_INVOICE_FACE.replace('2026年03月15日', '2099年01月01日')
      : `${VALID_INVOICE_FACE}\n${c.extra}`;
    const res = analyzeInvoiceAuthenticity(text);
    assert.equal(res.documentKind, 'unconfirmed_voucher', `${c.label} must NOT pass`);
    assert.equal(res.issuedStatus, c.expectedIssued, `${c.label} issuedStatus mismatch`);
  }

  // Normal simulated invoice remains structure_only_not_tax_verified (never claims tax authority verification)
  const normal = analyzeInvoiceAuthenticity(VALID_INVOICE_FACE);
  assert.equal(normal.documentKind, 'verified_invoice');
  assert.equal(normal.authenticityStatus, 'structure_only_not_tax_verified');

  // End-to-end check on low-amount 100 yuan generic workflow (NO PAY_INVOICE_REQUIRED!)
  const env = makeTempApp();
  const server = await new Promise<ReturnType<typeof env.instance.app.listen>>((resolve) => {
    const s = env.instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const token = await loginAs(baseUrl, 'shen.mz@xinghai.cn', env.pwd);
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    bindUserToE9(env.instance, 'shen.mz@xinghai.cn', 'E9_ADMIN_3');
    await seedAndPublishWorkflow301(baseUrl, headers, 50000);

    let invContent = `${VALID_INVOICE_FACE}\n作废`;
    const svc = stubRestReady(env.instance);
    (svc as unknown as Record<string, unknown>).getWorkflowRequest = async () => ({
      ok: true,
      workflow: {
        requestId: '90401',
        workflowId: '301',
        formId: '-301',
        workflowName: '日常付款审批',
        currentNodeId: 'n_fin',
        status: '审批中',
        mainTableFields: [
          { fieldName: 'field001', fieldLabel: '标题', fieldValue: '低额带异常发票' },
          { fieldName: 'field002', fieldLabel: '本次金额', fieldValue: '100.00' },
        ],
        attachments: [{ fileId: 'F-INV-1', fileName: '增值税发票.txt', fieldName: 'field006', fieldLabel: '公开附件' }],
      },
    });
    (svc as unknown as Record<string, unknown>).probeAttachments = async () => ({
      ok: true,
      items: [{ fileId: 'F-INV-1', status: 'accessible' }],
    });
    (svc as unknown as Record<string, unknown>).downloadAttachment = async () => ({
      ok: true,
      status: 200,
      contentType: 'text/plain',
      fileName: '增值税发票.txt',
      body: Buffer.from(invContent, 'utf8'),
    });

    // Abnormal invoice on generic low-amount workflow -> INVOICE_ABNORMAL_OR_UNVERIFIED + must_review
    const badRes = (await (await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        externalId: '90401',
        title: '低额带异常发票',
        sourceSystem: 'weaver_oa_e9',
        processId: '301',
        formId: '-301',
        nodeId: 'n_fin',
        dryRun: true,
      }),
    })).json()) as { item: { decision: string }; formValidationReport?: { findings: Array<{ code: string; status: string }> } };
    assert.equal(badRes.item.decision, 'must_review');
    assert.ok(badRes.formValidationReport?.findings.some((f) => f.code === 'INVOICE_ABNORMAL_OR_UNVERIFIED' && f.status === 'warning'));

    // Structurally valid local-text-only invoice -> honest INVOICE_STATUS_UNCONFIRMED (unverified) + must_review
    invContent = VALID_INVOICE_FACE;
    const localOnlyRes = (await (await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        externalId: '90401',
        title: '低额带本地文本发票',
        sourceSystem: 'weaver_oa_e9',
        processId: '301',
        formId: '-301',
        nodeId: 'n_fin',
        dryRun: true,
      }),
    })).json()) as { item: { decision: string }; formValidationReport?: { findings: Array<{ code: string; status: string }> } };
    assert.equal(localOnlyRes.item.decision, 'must_review');
    assert.ok(localOnlyRes.formValidationReport?.findings.some((f) => f.code === 'INVOICE_STATUS_UNCONFIRMED' && f.status === 'unverified'));
  } finally {
    server.close();
    env.cleanup();
  }
});

test('Round 6 P0-4: terminal/archived document statuses are blocked even when nodeId stays on writable n_fin', async () => {
  const env = makeTempApp();
  const server = await new Promise<ReturnType<typeof env.instance.app.listen>>((resolve) => {
    const s = env.instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const token = await loginAs(baseUrl, 'shen.mz@xinghai.cn', env.pwd);
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    bindUserToE9(env.instance, 'shen.mz@xinghai.cn', 'E9_ADMIN_4');
    await seedAndPublishWorkflow301(baseUrl, headers, 50000);

    let liveStatus = '已归档';
    const svc = stubRestReady(env.instance);
    (svc as unknown as Record<string, unknown>).getWorkflowRequest = async () => ({
      ok: true,
      workflow: {
        requestId: '90501',
        workflowId: '301',
        formId: '-301',
        workflowName: '日常付款审批',
        currentNodeId: 'n_fin',
        status: liveStatus,
        mainTableFields: [
          { fieldName: 'field001', fieldLabel: '标题', fieldValue: '已归档单据' },
          { fieldName: 'field002', fieldLabel: '本次金额', fieldValue: '100.00' },
        ],
      },
    });

    for (const status of ['已归档', '已办结', '已撤销', 'archived']) {
      liveStatus = status;
      const preRes = (await (await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          externalId: '90501',
          title: '已归档单据',
          sourceSystem: 'weaver_oa_e9',
          processId: '301',
          formId: '-301',
          nodeId: 'n_fin',
          dryRun: true,
        }),
      })).json()) as { item: { decision: string; suggestedNote: string }; formValidationReport?: { findings: Array<{ code: string }> } };
      assert.equal(preRes.item.decision, 'must_review', `status ${status} must force must_review`);
      assert.ok(preRes.formValidationReport?.findings.some((f) => f.code === 'DOCUMENT_TERMINAL_STATE'), `status ${status} must emit DOCUMENT_TERMINAL_STATE`);
      assert.doesNotMatch(preRes.item.suggestedNote, /同意继续流转/);

      const bfRes = (await (await fetch(`${baseUrl}/api/e9-workbench/runtime/check-backfill`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ requestId: '90501', workflowId: '301', formId: '-301', nodeId: 'n_fin' }),
      })).json()) as { allowed: boolean; code?: string };
      assert.equal(bfRes.allowed, false, `status ${status} must deny backfill`);
      assert.equal(bfRes.code, 'DOCUMENT_TERMINAL_STATE', `status ${status} code mismatch`);
    }
  } finally {
    server.close();
    env.cleanup();
  }
});

test('Round 6 P1-1: dry-run(live_e9_readonly) and formal embed-pre-review share identical attachment filtering, probe/download calls, and invoice findings', async () => {
  const env = makeTempApp();
  const server = await new Promise<ReturnType<typeof env.instance.app.listen>>((resolve) => {
    const s = env.instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const token = await loginAs(baseUrl, 'shen.mz@xinghai.cn', env.pwd);
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    bindUserToE9(env.instance, 'shen.mz@xinghai.cn', 'E9_ADMIN_5');
    await seedAndPublishWorkflow301(baseUrl, headers, 50000);

    const probedIds: string[] = [];
    const downloadedIds: string[] = [];
    const svc = stubRestReady(env.instance);
    (svc as unknown as Record<string, unknown>).getWorkflowRequest = async () => ({
      ok: true,
      workflow: {
        requestId: '90601',
        workflowId: '301',
        formId: '-301',
        workflowName: '日常付款审批',
        currentNodeId: 'n_fin',
        status: '审批中',
        mainTableFields: [
          { fieldName: 'field001', fieldLabel: '标题', fieldValue: '双通道证据一致单据' },
          { fieldName: 'field002', fieldLabel: '本次金额', fieldValue: '100.00' },
        ],
        attachments: [
          { fileId: 'F-PUB-INV', fileName: '公开增值税发票.txt', fieldName: 'field006', fieldLabel: '公开附件' },
          { fileId: 'F-HID-DOC', fileName: '保密附件.txt', fieldName: 'field007', fieldLabel: '保密附件' },
        ],
      },
    });
    (svc as unknown as Record<string, unknown>).probeAttachments = async (args: { fileIds: string[] }) => {
      probedIds.push(...args.fileIds);
      return { ok: true, items: args.fileIds.map((fileId) => ({ fileId, status: 'accessible' })) };
    };
    (svc as unknown as Record<string, unknown>).downloadAttachment = async (args: { fileId: string }) => {
      downloadedIds.push(args.fileId);
      return {
        ok: true,
        status: 200,
        contentType: 'text/plain',
        fileName: '公开增值税发票.txt',
        body: Buffer.from(VALID_INVOICE_FACE, 'utf8'),
      };
    };

    // 1. Workbench live_e9_readonly dry-run
    const dryRes = await fetch(`${baseUrl}/api/e9-workbench/dry-run`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ workflowId: '301', mode: 'live_e9_readonly', targetMode: 'active', requestId: '90601' }),
    });
    assert.equal(dryRes.status, 200);
    const dryBody = (await dryRes.json()) as { result: { findings: Array<{ code: string }> } };
    const dryProbed = [...probedIds];
    const dryDownloaded = [...downloadedIds];
    probedIds.length = 0;
    downloadedIds.length = 0;

    // 2. Formal embed-pre-review
    const preRes = (await (await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        externalId: '90601',
        title: '双通道证据一致单据',
        sourceSystem: 'weaver_oa_e9',
        processId: '301',
        formId: '-301',
        nodeId: 'n_fin',
        dryRun: true,
      }),
    })).json()) as { formValidationReport?: { findings: Array<{ code: string }> } };

    assert.deepEqual(dryProbed, ['F-PUB-INV'], 'dry-run must probe only visible attachment');
    assert.deepEqual(dryDownloaded, ['F-PUB-INV'], 'dry-run must download only visible attachment');
    assert.deepEqual(probedIds, dryProbed, 'formal pre-review must probe identical attachments');
    assert.deepEqual(downloadedIds, dryDownloaded, 'formal pre-review must download identical attachments');
    assert.ok(dryBody.result.findings.some((f) => f.code === 'INVOICE_STATUS_UNCONFIRMED'));
    assert.ok(preRes.formValidationReport?.findings.some((f) => f.code === 'INVOICE_STATUS_UNCONFIRMED'));
  } finally {
    server.close();
    env.cleanup();
  }
});

test('Round 6 P1-2: both e9LoaderContract.ts and e9-ecode-snippet.js execute fillCommentDraftSafely with formId guard and read-back verification', () => {
  const extractFillFn = (sourceText: string): string => {
    const start = sourceText.indexOf('function fillCommentDraftSafely(payload, done)');
    assert.ok(start >= 0, 'fillCommentDraftSafely must exist');
    const end = sourceText.indexOf('function showToast(', start);
    assert.ok(end > start, 'end boundary must exist');
    return sourceText.slice(start, end);
  };

  const sources = [
    { name: 'e9LoaderContract.ts', text: fs.readFileSync(path.resolve('server/connectors/e9LoaderContract.ts'), 'utf8') },
    { name: 'e9-ecode-snippet.js', text: fs.readFileSync(path.resolve('deploy/e9-lite/e9-ecode-snippet.js'), 'utf8') },
  ];

  // Exact parity assertion
  assert.equal(extractFillFn(sources[0].text), extractFillFn(sources[1].text), 'loader and snippet fillCommentDraftSafely must stay identical');

  for (const s of sources) {
    const fnCode = extractFillFn(s.text);
    const runScenario = (opts: {
      locatorFormId?: string;
      changeReturn?: unknown;
      updatesValue?: boolean;
      payloadFormId?: string;
    }) => {
      let currentVal = '';
      let capturedResult: { ok: boolean; code?: string; verifiedReadBack?: boolean; method?: string } | null = null;
      const sandbox = {
        activeConfigVersion: 'v1',
        activeRemarkFieldId: 'remark',
        activeReadPlan: [],
        pendingOverwrites: {},
        OVERWRITE_CHALLENGE_TTL_MS: 5 * 60 * 1000,
        READBACK_RETRY_DELAYS_MS: [0],
        makeId: (p: string) => `${p}-1`,
        normalizeOpinionText: (t: unknown) => String(t ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim(),
        sha256Hex: (t: string) => `h:${t}`,
        verifyReceiptBase: (p: { attemptId?: string; opinionHash?: string; requestId?: string; workflowId?: string; formId?: string; nodeId?: string; remarkFieldId?: string }, loc?: { requestId?: string; workflowId?: string; formId?: string; nodeId?: string }) => ({
          attemptId: p?.attemptId || 't1',
          requestId: loc?.requestId || p?.requestId || '',
          workflowId: loc?.workflowId || p?.workflowId || '',
          formId: loc?.formId || p?.formId || '',
          nodeId: loc?.nodeId || p?.nodeId || '',
          remarkFieldId: p?.remarkFieldId || 'remark',
          opinionHash: p?.opinionHash || '',
        }),
        clearPendingOverwrites: () => {},
        readAuthoritativeWfComment: () => ({ ok: true, value: currentVal }),
        readAllowedFieldsWithState: () => ({ readErrorCount: 0, pageBaselineHash: '', formFields: {}, detailFields: {}, attachmentRefs: [], pageBaseline: {} }),
        setTimeout: (fn: () => void) => { fn(); return 0; },
        readMinimalLocator: () => ({
          requestId: '90301',
          workflowId: '301',
          formId: opts.locatorFormId ?? '-301',
          nodeId: 'n_fin',
          userId: 'u1',
          commentWritableHint: true,
        }),
        isNodeReadOnly: () => false,
        locateCommentInput: () => null,
        getWf: () => ({
          getFieldValue: () => currentVal,
          changeFieldValue: (_id: string, data: { value: string }) => {
            if (opts.updatesValue) currentVal = data.value;
            return opts.changeReturn;
          },
        }),
        __capture: (res: { ok: boolean; code?: string; verifiedReadBack?: boolean; method?: string }) => {
          capturedResult = res;
        },
        Event: class Event { constructor(public type: string) {} },
      };
      vm.createContext(sandbox);
      vm.runInContext(
        `${fnCode}\nfillCommentDraftSafely(${JSON.stringify({
          requestId: '90301',
          workflowId: '301',
          formId: opts.payloadFormId ?? '-301',
          nodeId: 'n_fin',
          userId: 'u1',
          configVersion: 'v1',
          opinion: '同意流转',
        })}, __capture);`,
        sandbox
      );
      assert.ok(capturedResult, `${s.name}: fillCommentDraftSafely must invoke done callback`);
      return capturedResult as { ok: boolean; code?: string; verifiedReadBack?: boolean; method?: string };
    };

    // (a) explicit false return without update
    const rFalse = runScenario({ changeReturn: false, updatesValue: false });
    assert.equal(rFalse.ok, false, `${s.name}: changeFieldValue returning false must fail`);
    assert.equal(rFalse.code, 'WFFORM_WRITE_REJECTED');

    // (b) undefined return that silently leaves field unchanged
    const rSilent = runScenario({ changeReturn: undefined, updatesValue: false });
    assert.equal(rSilent.ok, false, `${s.name}: silent no-op write must fail`);
    assert.equal(rSilent.code, 'WRITE_NOT_VERIFIED');

    // (c) actual write verified by read-back
    const rOk = runScenario({ changeReturn: true, updatesValue: true });
    assert.equal(rOk.ok, true, `${s.name}: verified write must succeed`);
    assert.equal(rOk.verifiedReadBack, true);

    // (d) formId mismatch rejected
    const rForm = runScenario({ payloadFormId: '-301', locatorFormId: '-302', changeReturn: true, updatesValue: true });
    assert.equal(rForm.ok, false, `${s.name}: formId mismatch must be rejected`);
  }
});
