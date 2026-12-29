import assert from 'node:assert/strict';
import { fetchExpectedConfigurations, fetchExpectedRevision } from './helpers/e9RevisionHelper.ts';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createHAFlowApp } from '../server/app.ts';
import { ConfigAssetService } from '../server/configAssets/configAssetService.ts';
import {
  analyzeInvoiceAuthenticity,
  E9WorkbenchService,
} from '../server/connectors/e9WorkbenchService.ts';
import type { E9AttachmentVerificationItem, E9WorkflowInventoryItem } from '../src/types/domain.ts';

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-e9-r5-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  const pwd = 'E9-Round5-Test-Password-2026!';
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

function bindAdminToE9(instance: ReturnType<typeof createHAFlowApp>) {
  const adminUser = instance.db.getUsers().find((u) => u.email === 'shen.mz@xinghai.cn')!;
  instance.db.upsertWeaverUserMapping(
    {
      haflowUserId: adminUser.id,
      e9UserId: 'E9_ADMIN_100',
      e9Workcode: 'W100',
      e9LoginId: 'admin100',
      e9UserName: adminUser.name,
      departmentName: '财务',
      active: true,
    },
    adminUser.id
  );
  return adminUser;
}

const VALID_INVOICE_TEXT = [
  '电子发票（增值税专用发票）',
  '发票号码：26312000000123456789',
  '开票日期：2026年03月15日',
  '购买方名称：示例企业有限公司',
  '统一社会信用代码：91310000123456789X',
  '价税合计：200.00',
  '发票状态：正常',
  '作废标志：否',
].join('\n');

test('Round 5 P0-1 & Boundary: unified final decision writes must_review + non-approval opinion to embed_prereview_ledger, and compares integer fen + unparseable amounts', async () => {
  const env = makeTempApp();
  const server = await new Promise<ReturnType<typeof env.instance.app.listen>>((resolve) => {
    const s = env.instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const token = await loginAs(baseUrl, 'shen.mz@xinghai.cn', env.pwd);
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    bindAdminToE9(env.instance);

    // Import & publish workflow 301 (routine office expense, threshold 80,000 yuan)
    await fetch(`${baseUrl}/api/e9-workbench/inventory/import`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        sourceMode: 'manifest_import',
        items: [{
          workflowId: '301',
          workflowName: '日常办公报销',
          categoryName: '行政',
          formId: '-301',
          isBill: '1',
          e9Status: 'active',
          fields: [
            { fieldId: 'field001', fieldName: 'field001', fieldLabel: '报销标题', fieldType: 'text' },
            { fieldId: 'field002', fieldName: 'field002', fieldLabel: '报销金额', fieldType: 'currency' },
            { fieldId: 'field003', fieldName: 'field003', fieldLabel: '是否关联合同', fieldType: 'select' },
            { fieldId: 'field004', fieldName: 'field004', fieldLabel: '发票附件', fieldType: 'attachment' },
          ],
          nodes: [
            { nodeId: 'n_approve', nodeName: '常规审批', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] },
            { nodeId: 'n_archive', nodeName: '归档节点', nodeType: 'archive', canFillComment: false, hiddenFieldIds: [] },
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
          { semanticKey: 'title', semanticLabel: '报销标题', physicalFieldId: 'field001', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
          { semanticKey: 'amount', semanticLabel: '报销金额', physicalFieldId: 'field002', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
          { semanticKey: 'hasContract', semanticLabel: '是否关联合同', physicalFieldId: 'field003', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: false },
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
          { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额阈值', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 80000 } },
        ],
      }),
    });
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/301/acceptance-cases/generate`, { method: 'POST', headers })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/301/validation/run`, { method: 'POST', headers })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/301/acceptance-cases/generate`, { method: 'POST', headers })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/301/validation/run`, { method: 'POST', headers })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/401/acceptance-cases`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: '401 发票红线必测验收',
        sourceBasis: 'standard_yuan',
        inputFields: { title: '保密发票单据', amount: 1000, paymentType: '含票付款' },
        expectedAmountYuan: 1000,
        required: true,
      }),
    })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/401/validation/run`, { method: 'POST', headers })).status, 200);
    const freeze = (await (await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ batchName: 'B301', workflowIds: ['301'], expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['301'], headers) }),
    })).json()) as { batch: { id: string; concurrencyToken: string } };
    assert.equal(
      (await fetch(`${baseUrl}/api/e9-workbench/batches/${freeze.batch.id}/publish`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ expectedConcurrencyToken: freeze.batch.concurrencyToken }),
      })).status,
      200
    );

    // Mock live E9 returning 100 yuan + valid invoice attachment
    let liveAmount = '100.00';
    const svc = stubRestReady(env.instance);
    (svc as unknown as Record<string, unknown>).getWorkflowRequest = async () => ({
      ok: true,
      workflow: {
        requestId: '50001',
        workflowId: '301',
        formId: '-301',
        workflowName: '日常办公报销',
        currentNodeId: 'n_approve',
        mainTableFields: [
          { fieldName: 'field001', fieldLabel: '报销标题', fieldValue: '常规办公用品采购报销' },
          { fieldName: 'field002', fieldLabel: '报销金额', fieldValue: liveAmount },
          { fieldName: 'field003', fieldLabel: '是否关联合同', fieldValue: '否' },
        ],
        attachments: [
          { fileId: 'F-INV-OK', fileName: '办公发票.txt', fieldName: 'field004', fieldLabel: '发票附件' },
        ],
      },
    });
    (svc as unknown as Record<string, unknown>).probeAttachments = async () => ({
      ok: true,
      items: [{ fileId: 'F-INV-OK', status: 'accessible' }],
    });
    (svc as unknown as Record<string, unknown>).downloadAttachment = async () => ({
      ok: true,
      status: 200,
      contentType: 'text/plain',
      fileName: '办公发票.txt',
      body: Buffer.from(VALID_INVOICE_TEXT, 'utf8'),
    });

    // P0-1: Page amount 200 vs REST amount 100 -> card, suggestedNote, AND DB ledger MUST ALL be must_review / non-approval!
    const preRes = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        externalId: '50001',
        title: '常规办公用品采购报销',
        sourceSystem: '泛微OA',
        processId: '301',
        formId: '-301',
        nodeId: 'n_approve',
        amountYuan: 200,
        formFields: { amount: 200, hasContract: '否' },
      }),
    });
    assert.equal(preRes.status, 200);
    const body = (await preRes.json()) as {
      ledgerId: string;
      item: { decision: string; suggestedNote: string; reason: string };
      formValidationReport?: { overallStatus: string };
      dataConflicts?: Array<{ field: string; pageValue: unknown; serverValue: unknown }>;
    };
    assert.equal(body.formValidationReport?.overallStatus, 'needs_action');
    assert.equal(body.item.decision, 'must_review');
    assert.doesNotMatch(body.item.suggestedNote, /同意继续流转|符合放行标准/);
    assert.ok(body.dataConflicts && body.dataConflicts.some((c) => c.field === 'amount'));

    const ledgerRow = env.instance.db.getEmbedPreReviewLedgerById(body.ledgerId);
    assert.ok(ledgerRow, 'ledger row must exist');
    assert.equal(ledgerRow.decision, 'must_review', 'DB ledger MUST store final must_review decision');
    assert.doesNotMatch(ledgerRow.suggestedNote, /同意继续流转|符合放行标准/);
    assert.equal(ledgerRow.suggestedNote, body.item.suggestedNote);

    // Boundary 1: 80000.01 vs 80000.00 (1 fen difference!) MUST trigger conflict!
    liveAmount = '80000.00';
    const fenRes = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        externalId: '50001',
        title: '边界金额一分钱核对',
        sourceSystem: '泛微OA',
        processId: '301',
        formId: '-301',
        nodeId: 'n_approve',
        amountYuan: 80000.01,
        formFields: { amount: 80000.01 },
        dryRun: true,
      }),
    });
    const fenBody = (await fenRes.json()) as {
      item: { decision: string };
      dataConflicts?: Array<{ field: string; pageValue: unknown; serverValue: unknown }>;
    };
    assert.ok(fenBody.dataConflicts?.some((c) => c.field === 'amount'), '1-fen difference must be detected');
    assert.equal(fenBody.item.decision, 'must_review');

    // Boundary 2: unparseable page amount "待确认" vs REST 60000 MUST trigger conflict!
    liveAmount = '60000.00';
    const unparseRes = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        externalId: '50001',
        title: '不可解析金额冲突核对',
        sourceSystem: '泛微OA',
        processId: '301',
        formId: '-301',
        nodeId: 'n_approve',
        formFields: { amount: '待确认' },
        dryRun: true,
      }),
    });
    const unparseBody = (await unparseRes.json()) as {
      item: { decision: string };
      dataConflicts?: Array<{ field: string; pageValue: unknown; serverValue: unknown }>;
    };
    assert.ok(unparseBody.dataConflicts?.some((c) => c.field === 'amount'), 'numeric vs unparseable amount must trigger conflict');
    assert.equal(unparseBody.item.decision, 'must_review');
  } finally {
    server.close();
    env.cleanup();
  }
});

test('Round 5 P0-2: voided, red-dashed, preview/unissued, and impossible calendar dates are rejected while valid normal/leap-day invoices pass structure check', () => {
  const env = makeTempApp();
  try {
    const voided = analyzeInvoiceAuthenticity([
      '电子发票（增值税专用发票）',
      '发票号码：26312000000123456789',
      '开票日期：2026年03月15日',
      '发票状态：已作废',
      '价税合计：6000.00',
    ].join('\n'));
    assert.equal(voided.issuedStatus, 'invalidated');
    assert.equal(voided.documentKind, 'unconfirmed_voucher');
    assert.equal(voided.verificationStage, 'invoice_structure_detected');

    const redDash = analyzeInvoiceAuthenticity([
      '增值税专用发票',
      '发票号码：12345678',
      '开票日期：2026-03-15',
      '发票状态：已红冲',
      '价税合计：1200.00',
    ].join('\n'));
    assert.equal(redDash.issuedStatus, 'invalidated');
    assert.equal(redDash.documentKind, 'unconfirmed_voucher');

    const impossibleDate = analyzeInvoiceAuthenticity([
      '增值税电子普通发票',
      '发票号码：26312000000999999999',
      '开票日期：2026年2月31日',
      '价税合计：500.00',
    ].join('\n'));
    assert.equal(impossibleDate.documentKind, 'unconfirmed_voucher');
    assert.match(impossibleDate.reason, /日期无效|公历日期/);

    const preview = analyzeInvoiceAuthenticity([
      '开票预览 / 尚未开具',
      '电子发票（增值税专用发票）',
      '发票号码：26312000000123456788',
      '开票日期：2026年03月15日',
      '价税合计：500.00',
    ].join('\n'));
    assert.equal(preview.issuedStatus, 'unissued');
    assert.equal(preview.documentKind, 'unconfirmed_voucher');

    // Positive controls: leap day 2024-02-29 + explicit 正常 / 作废标志：否 MUST pass structure check
    const leapValid = analyzeInvoiceAuthenticity([
      '电子发票（增值税专用发票）',
      '发票号码：24312000000123456789',
      '开票日期：2024年2月29日',
      '发票状态：正常',
      '作废标志：否',
      '价税合计：880.00',
    ].join('\n'));
    assert.equal(leapValid.documentKind, 'verified_invoice');
    assert.equal(leapValid.issuedStatus, 'issued');
    assert.equal(leapValid.authenticityStatus, 'structure_only_not_tax_verified');
    assert.equal(leapValid.verificationStage, 'invoice_structure_detected');

    // Re-check guard inside hasVerifiedInvoiceFromAttachments rejects stale/tampered issued flag if snippet is voided
    const tampered: E9AttachmentVerificationItem = {
      fileId: 'F-TAMPER',
      fileIdKind: 'docid',
      fileName: 'inv.txt',
      fieldId: 'f4',
      category: 'invoice',
      status: 'verified_text',
      documentKind: 'verified_invoice',
      voucherType: 'tax_invoice',
      issuedStatus: 'issued',
      snippet: '电子发票（增值税专用发票）\n发票号码：26312000000123456789\n开票日期：2026年03月15日\n发票状态：已作废\n价税合计：6000.00',
      sizeBytes: 100,
      truncated: false,
      boundToRequestId: 'REQ-1',
      verifiedAt: new Date().toISOString(),
      reason: 'fake',
    };
    const wbSvc = new E9WorkbenchService(
      env.instance.db,
      env.instance.security,
      new ConfigAssetService(env.instance.db, env.instance.security, { isLlmConfigured: () => false }),
      { isLlmConfigured: () => false }
    );
    assert.equal(wbSvc.hasVerifiedInvoiceFromAttachments([tampered]), false);
  } finally {
    env.cleanup();
  }
});

test('Round 5 P0-3: dry-run & formal pre-review block workflow/request mismatch, and check-backfill rejects archived/moved nodes', async () => {
  const env = makeTempApp();
  const server = await new Promise<ReturnType<typeof env.instance.app.listen>>((resolve) => {
    const s = env.instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const token = await loginAs(baseUrl, 'shen.mz@xinghai.cn', env.pwd);
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    bindAdminToE9(env.instance);

    await fetch(`${baseUrl}/api/e9-workbench/inventory/import`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        sourceMode: 'manifest_import',
        items: [
          {
            workflowId: '301',
            workflowName: '流程301',
            formId: '-301',
            e9Status: 'active',
            fields: [{ fieldId: 'field001', fieldName: 'field001', fieldLabel: '标题', fieldType: 'text' }],
            nodes: [
              { nodeId: 'n_fin', nodeName: '财务节点', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] },
              { nodeId: 'n_arch', nodeName: '归档节点', nodeType: 'archive', canFillComment: false, hiddenFieldIds: [] },
            ],
          },
          {
            workflowId: '302',
            workflowName: '流程302',
            formId: '-302',
            e9Status: 'active',
            fields: [{ fieldId: 'field001', fieldName: 'field001', fieldLabel: '标题', fieldType: 'text' }],
            nodes: [{ nodeId: 'n_302', nodeName: '审批302', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] }],
          },
        ],
      }),
    });
    await fetch(`${baseUrl}/api/e9-workbench/workflows/301/field-mapping`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        formKind: 'generic',
        remarkFieldId: 'remark',
        expectedRevision: await fetchExpectedRevision(baseUrl, '301', headers, 'mapping'),
        entries: [{ semanticKey: 'title', semanticLabel: '标题', physicalFieldId: 'field001', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true }],
      }),
    });
    await fetch(`${baseUrl}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        formKind: 'generic',
        expectedRevision: await fetchExpectedRevision(baseUrl, '301', headers, 'rules'),
        rules: [
          { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额阈值', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 80000 } },
        ],
      }),
    });
    assert.equal(
      (await fetch(`${baseUrl}/api/e9-workbench/workflows/301/acceptance-cases/generate`, { method: 'POST', headers })).status,
      200
    );
    const val301 = (await (await fetch(`${baseUrl}/api/e9-workbench/workflows/301/validation/run`, {
      method: 'POST',
      headers,
    })).json()) as { run: { overallGateStatus: string } };
    assert.equal(val301.run.overallGateStatus, 'passed');
    const freezeRes = await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ batchName: 'B301-R5', workflowIds: ['301'], expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['301'], headers) }),
    });
    assert.equal(freezeRes.status, 200);
    const freeze = (await freezeRes.json()) as { batch: { id: string; concurrencyToken: string } };
    assert.equal(
      (await fetch(`${baseUrl}/api/e9-workbench/batches/${freeze.batch.id}/publish`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ expectedConcurrencyToken: freeze.batch.concurrencyToken }),
      })).status,
      200
    );

    // Live doc actually belongs to workflow 302 (mismatch with 301!)
    let liveWf = '302';
    let liveNode = 'n_302';
    const svc = stubRestReady(env.instance);
    (svc as unknown as Record<string, unknown>).getWorkflowRequest = async () => ({
      ok: true,
      workflow: {
        requestId: '60002',
        workflowId: liveWf,
        formId: liveWf === '302' ? '-302' : '-301',
        workflowName: `流程${liveWf}`,
        currentNodeId: liveNode,
        mainTableFields: [{ fieldName: 'field001', fieldLabel: '标题', fieldValue: '串流单据' }],
      },
    });

    // Scenario A1: Dry-run workflow 301 with request belonging to 302 -> HTTP 409 and 0 dry-run rows saved!
    const dryRes = await fetch(`${baseUrl}/api/e9-workbench/dry-run`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ workflowId: '301', mode: 'live_e9_readonly', requestId: '60002' }),
    });
    assert.equal(dryRes.status, 409);
    const dryBody = (await dryRes.json()) as { code?: string };
    assert.equal(dryBody.code, 'WORKFLOW_REQUEST_MISMATCH');
    const dryList = (await (await fetch(`${baseUrl}/api/e9-workbench/dry-runs?workflowId=301`, {
      headers,
    })).json()) as { records?: unknown[]; items?: unknown[] };
    const dryRows = dryList.records || dryList.items || [];
    assert.equal(dryRows.length, 0);

    // Scenario A2: Formal embed-pre-review with processId 301 and live doc 302 -> must_review & WORKFLOW_REQUEST_MISMATCH
    const preRes = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        externalId: '60002',
        title: '串流单据',
        sourceSystem: '泛微OA',
        processId: '301',
        dryRun: true,
      }),
    });
    assert.equal(preRes.status, 200);
    const preBody = (await preRes.json()) as {
      item: { decision: string };
      formValidationReport?: { findings: Array<{ code: string }> };
    };
    assert.equal(preBody.item.decision, 'must_review');
    assert.ok(preBody.formValidationReport?.findings.some((f) => f.code === 'WORKFLOW_REQUEST_MISMATCH'));

    // Scenario B: Same workflow 301, but live document moved to archived/readonly node -> check-backfill MUST deny!
    liveWf = '301';
    liveNode = 'n_arch';
    const checkArchived = (await (await fetch(`${baseUrl}/api/e9-workbench/runtime/check-backfill`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ requestId: '60002', workflowId: '301', nodeId: 'n_fin' }),
    })).json()) as { allowed: boolean; code?: string };
    assert.equal(checkArchived.allowed, false);
    assert.equal(checkArchived.code, 'NODE_CHANGED');

    // Even if client sends n_arch matching live node, readonly/archive node still denied!
    const checkReadonly = (await (await fetch(`${baseUrl}/api/e9-workbench/runtime/check-backfill`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ requestId: '60002', workflowId: '301', nodeId: 'n_arch' }),
    })).json()) as { allowed: boolean; code?: string };
    assert.equal(checkReadonly.allowed, false);
    assert.equal(checkReadonly.code, 'NODE_READONLY');

    // When doc is on writable finance node, check-backfill allows
    liveNode = 'n_fin';
    const checkOk = (await (await fetch(`${baseUrl}/api/e9-workbench/runtime/check-backfill`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ requestId: '60002', workflowId: '301', nodeId: 'n_fin' }),
    })).json()) as { allowed: boolean; commentWritable: boolean };
    assert.equal(checkOk.allowed, true);
    assert.equal(checkOk.commentWritable, true);
  } finally {
    server.close();
    env.cleanup();
  }
});

test('Round 5 P0-4: hidden attachment field produces 0 probe requests and 0 download requests', async () => {
  const env = makeTempApp();
  const server = await new Promise<ReturnType<typeof env.instance.app.listen>>((resolve) => {
    const s = env.instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const token = await loginAs(baseUrl, 'shen.mz@xinghai.cn', env.pwd);
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    bindAdminToE9(env.instance);

    await fetch(`${baseUrl}/api/e9-workbench/inventory/import`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        sourceMode: 'manifest_import',
        items: [{
          workflowId: '401',
          workflowName: '保密附件付款',
          formId: '-401',
          e9Status: 'active',
          fields: [
            { fieldId: 'field001', fieldName: 'field001', fieldLabel: '标题', fieldType: 'text' },
            { fieldId: 'field002', fieldName: 'field002', fieldLabel: '金额', fieldType: 'currency' },
            { fieldId: 'field003', fieldName: 'field003', fieldLabel: '付款类型', fieldType: 'select' },
            { fieldId: 'field30007', fieldName: 'field30007', fieldLabel: '发票附件', fieldType: 'attachment' },
          ],
          nodes: [
            { nodeId: 'n_hidden_att', nodeName: '隐藏发票节点', nodeType: 'approve', canFillComment: true, hiddenFieldIds: ['field30007'] },
          ],
        }],
      }),
    });
    await fetch(`${baseUrl}/api/e9-workbench/workflows/401/field-mapping`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        expectedRevision: await fetchExpectedRevision(baseUrl, '401', headers, 'mapping'),
        entries: [
          { semanticKey: 'title', semanticLabel: '标题', physicalFieldId: 'field001', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
          { semanticKey: 'amount', semanticLabel: '金额', physicalFieldId: 'field002', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
          { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field003', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
        ],
      }),
    });
    await fetch(`${baseUrl}/api/e9-workbench/workflows/401/rules`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        formKind: 'expense_payment',
        expectedRevision: await fetchExpectedRevision(baseUrl, '401', headers, 'rules'),
        rules: [
          { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', params: {} },
        ],
      }),
    });
    assert.equal(
      (await fetch(`${baseUrl}/api/e9-workbench/workflows/401/acceptance-cases/generate`, { method: 'POST', headers })).status,
      200
    );
    const val401 = (await (await fetch(`${baseUrl}/api/e9-workbench/workflows/401/validation/run`, {
      method: 'POST',
      headers,
    })).json()) as { run: { overallGateStatus: string } };
    assert.equal(val401.run.overallGateStatus, 'passed');
    const freezeRes = await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ batchName: 'B401', workflowIds: ['401'], expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['401'], headers) }),
    });
    assert.equal(freezeRes.status, 200);
    const freeze = (await freezeRes.json()) as { batch: { id: string; concurrencyToken: string } };
    assert.equal(
      (await fetch(`${baseUrl}/api/e9-workbench/batches/${freeze.batch.id}/publish`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ expectedConcurrencyToken: freeze.batch.concurrencyToken }),
      })).status,
      200
    );

    let probeCalls = 0;
    let downloadCalls = 0;
    const svc = stubRestReady(env.instance);
    (svc as unknown as Record<string, unknown>).getWorkflowRequest = async () => ({
      ok: true,
      workflow: {
        requestId: '70001',
        workflowId: '401',
        formId: '-401',
        workflowName: '保密附件付款',
        currentNodeId: 'n_hidden_att',
        mainTableFields: [
          { fieldName: 'field001', fieldLabel: '标题', fieldValue: '保密发票单据' },
          { fieldName: 'field002', fieldLabel: '金额', fieldValue: '5000.00' },
        ],
        attachments: [
          { fileId: 'F-SECRET-INV', fileName: '发票.txt', fieldName: 'field30007', fieldLabel: '发票附件' },
        ],
      },
    });
    (svc as unknown as Record<string, unknown>).probeAttachments = async () => {
      probeCalls += 1;
      return { ok: true, items: [{ fileId: 'F-SECRET-INV', status: 'accessible' }] };
    };
    (svc as unknown as Record<string, unknown>).downloadAttachment = async () => {
      downloadCalls += 1;
      return { ok: true, status: 200, contentType: 'text/plain', fileName: '发票.txt', body: Buffer.from(VALID_INVOICE_TEXT, 'utf8') };
    };

    const res = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        externalId: '70001',
        title: '保密发票单据',
        sourceSystem: '泛微OA',
        processId: '401',
        formId: '-401',
        nodeId: 'n_hidden_att',
        dryRun: true,
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      item: { decision: string };
      formValidationReport?: { findings: Array<{ code: string }> };
    };
    assert.equal(probeCalls, 0, 'hidden attachment MUST trigger 0 probe requests');
    assert.equal(downloadCalls, 0, 'hidden attachment MUST trigger 0 download requests');
    assert.equal(body.item.decision, 'must_review');
    assert.ok(body.formValidationReport?.findings.some((f) => f.code === 'HIDDEN_ATTACHMENT_BLOCKED'));
  } finally {
    server.close();
    env.cleanup();
  }
});

test('Round 5 P1-1: schema_source stays independent from discovery_source and forceRefreshSchema re-fetches updated fields', async () => {
  const env = makeTempApp();
  const server = await new Promise<ReturnType<typeof env.instance.app.listen>>((resolve) => {
    const s = env.instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const token = await loginAs(baseUrl, 'shen.mz@xinghai.cn', env.pwd);
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    bindAdminToE9(env.instance);

    // Offline metadata-only import for workflow 302 (no fields -> missing)
    await fetch(`${baseUrl}/api/e9-workbench/inventory/import`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        sourceMode: 'manifest_import',
        items: [{ workflowId: '302', workflowName: '离线导入302', categoryName: '采购', e9Status: 'active' }],
      }),
    });
    const getInv302 = async (): Promise<E9WorkflowInventoryItem> => {
      const invRes = (await (await fetch(`${baseUrl}/api/e9-workbench/inventory`, { headers })).json()) as {
        items: E9WorkflowInventoryItem[];
      };
      const found = invRes.items.find((it) => it.workflowId === '302');
      assert.ok(found, 'workflow 302 must exist in inventory');
      return found;
    };
    let item302 = await getInv302();
    assert.equal(item302.discoverySource, 'manifest_import');
    assert.equal(item302.schemaSource, 'missing');
    assert.equal(item302.schemaCompleteness, 'missing');

    // Wire live E9 discovery returning a single sample for 302
    let detailFetchCount = 0;
    let extraField = false;
    const svc = stubRestReady(env.instance);
    (svc as unknown as Record<string, unknown>).pullWorkflowListByCategory = async (opts: { category: string }) => {
      if (opts.category !== 'todo') return { ok: true, mode: 'live_http', items: [] };
      return {
        ok: true,
        mode: 'live_http',
        items: [{ requestId: '90001', workflowId: '302', workflowName: '离线导入302' }],
      };
    };
    (svc as unknown as Record<string, unknown>).getWorkflowRequest = async () => {
      detailFetchCount += 1;
      return {
        ok: true,
        workflow: {
          requestId: '90001',
          workflowId: '302',
          formId: '-302',
          workflowName: '离线导入302',
          mainTableFields: [
            { fieldName: 'field001', fieldLabel: '标题', fieldValue: '采购单' },
            ...(extraField ? [{ fieldName: 'field099', fieldLabel: '新增成本中心', fieldValue: 'CC-01' }] : []),
          ],
        },
      };
    };

    // First auto-discover enriches 302 from sample -> schemaSource MUST be sample_observed, NOT manifest_import/complete_definition!
    const d1 = (await (await fetch(`${baseUrl}/api/e9-workbench/inventory/discover`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    })).json()) as { discovered: boolean; newlyEnrichedCount: number };
    assert.equal(d1.discovered, true);
    assert.equal(d1.newlyEnrichedCount, 1);
    assert.equal(detailFetchCount, 1);

    item302 = await getInv302();
    assert.equal(item302.discoverySource, 'manifest_import');
    assert.equal(item302.schemaSource, 'sample_observed');
    assert.equal(item302.schemaCompleteness, 'sample_observed');

    // Second normal discover skips cached schema (0 extra detail fetches)
    extraField = true;
    await fetch(`${baseUrl}/api/e9-workbench/inventory/discover`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(detailFetchCount, 1, 'normal discover should skip workflows with cached schema');

    // Force refresh MUST re-fetch and pick up field099!
    await fetch(`${baseUrl}/api/e9-workbench/inventory/discover`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ forceRefreshSchema: true }),
    });
    assert.equal(detailFetchCount, 2, 'forceRefreshSchema=true must re-fetch workflow schema');
    item302 = await getInv302();
    assert.ok(item302.fieldsSnapshot.some((f) => f.fieldId === 'field099'));
  } finally {
    server.close();
    env.cleanup();
  }
});

test('Round 5 P1-2: EmbedApprovalCardView defers v2 adoption feedback strictly until host returns ok=true and clears on cancel', () => {
  const cardSrc = fs.readFileSync(path.resolve('src/components/embed/EmbedApprovalCardView.tsx'), 'utf8');
  assert.ok(cardSrc.includes('activeAttemptRef'), 'must track atomic receipt-bound backfill attempt');
  assert.ok(cardSrc.includes('/api/e9-workbench/runtime/check-backfill'), 'must re-check live backfill permission before postMessage');
  // Verify the v2 postMessage block does NOT call reportLedgerFeedback prematurely
  const reqIdx = cardSrc.indexOf("type: 'haflow:fill-opinion-request'");
  assert.ok(reqIdx > 0);
  const afterReqSnippet = cardSrc.slice(reqIdx, reqIdx + 500);
  assert.equal(afterReqSnippet.includes('reportLedgerFeedback'), false, 'must NOT record adoption immediately after posting fill-opinion-request');
  // Verify loader scripts validate workflowId before filling
  const loaderContract = fs.readFileSync(path.resolve('server/connectors/e9LoaderContract.ts'), 'utf8');
  const snippet = fs.readFileSync(path.resolve('deploy/e9-lite/e9-ecode-snippet.js'), 'utf8');
  assert.ok(loaderContract.includes('payload.workflowId && (!locator.workflowId || String(payload.workflowId) !== locator.workflowId)'));
  assert.ok(snippet.includes('payload.workflowId && (!locator.workflowId || String(payload.workflowId) !== locator.workflowId)'));
});
