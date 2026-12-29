import assert from 'node:assert/strict';
import { fetchExpectedConfigurations, fetchExpectedRevision } from './helpers/e9RevisionHelper.ts';
import fs from 'node:fs';
import http from 'node:http';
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

function makeMockE9Server(handler: (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => void) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    handler(req, res, url);
  });
  return new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function makeTempApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-e9-4fix-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  const pwd = 'E9-FourFixes-Test-Password-2026!';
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

function setupLiveStubOnApp(
  instance: ReturnType<typeof createHAFlowApp>,
  mockE9Url: string
) {
  // Configure weaverOaService pointing directly at our real HTTP mock E9 server
  // (allow loopback in unit test by temporarily setting WEAVER_ALLOW_PRIVATE_URLS or replacing getWorkflowRequest via prototype)
  const svc = instance.weaverOaService;
  assert.ok(svc, 'weaverOaService must be initialized');
  const origPublic = svc.getPublicConfigResponse.bind(svc);
  void mockE9Url;
  return { svc, origPublic };
}

test('P0-1: Workbench dry-run without nodeId & formal embed-pre-review enforce server-side authoritative currentNodeId (fail-closed)', async () => {
  const env = makeTempApp();
  const server = await new Promise<ReturnType<typeof env.instance.app.listen>>((resolve) => {
    const s = env.instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const adminToken = await loginAs(baseUrl, 'shen.mz@xinghai.cn', env.pwd);
    const adminH = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
    const adminUser = env.instance.db.getUsers().find((u) => u.email === 'shen.mz@xinghai.cn')!;

    // Bind admin user -> unique E9 account
    env.instance.db.upsertWeaverUserMapping(
      {
        haflowUserId: adminUser.id,
        e9UserId: 'E9_U_100',
        e9Workcode: 'W100',
        e9LoginId: 'admin100',
        e9UserName: adminUser.name,
        departmentName: '财务',
        active: true,
      },
      adminUser.id
    );

    // Import workflow 901 with finance node hiding field002 (payment amount)
    const impRes = await fetch(`${baseUrl}/api/e9-workbench/inventory/import`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        sourceMode: 'manifest_import',
        items: [{
          workflowId: '901',
          workflowName: '付款审批901',
          categoryName: '财务',
          formId: '-901',
          isBill: '1',
          e9Status: 'active',
          fields: [
            { fieldId: 'field001', fieldName: 'field001', fieldLabel: '单据标题', fieldType: 'text' },
            { fieldId: 'field002', fieldName: 'field002', fieldLabel: '付款金额', fieldType: 'currency' },
            { fieldId: 'field003', fieldName: 'field003', fieldLabel: '付款类型', fieldType: 'select' },
          ],
          nodes: [
            { nodeId: 'n_finance', nodeName: '财务审批节点', nodeType: 'approve', canFillComment: true, hiddenFieldIds: ['field002'] },
            { nodeId: 'n_visible', nodeName: '发起人可见节点', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] },
          ],
        }],
      }),
    });
    assert.equal(impRes.status, 200);

    await fetch(`${baseUrl}/api/e9-workbench/workflows/901/field-mapping`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        expectedRevision: await fetchExpectedRevision(baseUrl, '901', adminH, 'mapping'),
        entries: [
          { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'field001', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
          { semanticKey: 'amount', semanticLabel: '付款金额', physicalFieldId: 'field002', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
          { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field003', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
        ],
      }),
    });
    await fetch(`${baseUrl}/api/e9-workbench/workflows/901/rules`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        formKind: 'expense_payment',
        expectedRevision: await fetchExpectedRevision(baseUrl, '901', adminH, 'rules'),
        rules: [
          { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额阈值', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 80000 } },
        ],
      }),
    });
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/901/acceptance-cases/generate`, { method: 'POST', headers: adminH })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/901/validation/run`, { method: 'POST', headers: adminH })).status, 200);
    const freezeRes = (await (await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ batchName: 'B901', workflowIds: ['901'], expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['901'], adminH) }),
    })).json()) as { batch: { id: string; concurrencyToken: string } };
    assert.equal(
      (await fetch(`${baseUrl}/api/e9-workbench/batches/${freezeRes.batch.id}/publish`, {
        method: 'POST',
        headers: adminH,
        body: JSON.stringify({ expectedConcurrencyToken: freezeRes.batch.concurrencyToken }),
      })).status,
      200
    );

    // Wire mock live E9 onto the app's weaverOaService (real HTTP route entry points!)
    let liveNodeId: string | undefined = 'n_finance';
    const { svc } = setupLiveStubOnApp(env.instance, '');
    (svc as unknown as Record<string, unknown>).getPublicConfigResponse = () => ({
      envStatus: { restApiReady: true },
    });
    (svc as unknown as Record<string, unknown>).getWorkflowRequest = async () => ({
      ok: true,
      workflow: {
        requestId: '10001',
        workflowId: '901',
        workflowName: '付款审批901',
        formId: '-901',
        isBill: '1',
        ...(liveNodeId !== undefined ? { currentNodeId: liveNodeId } : {}),
        mainTableFields: [
          { fieldName: 'field001', fieldLabel: '单据标题', fieldValue: '测试付款单' },
          { fieldName: 'field002', fieldLabel: '付款金额', fieldValue: '60000' },
          { fieldName: 'field003', fieldLabel: '付款类型', fieldValue: '无票付款' },
        ],
        attachments: [],
      },
    });
    (svc as unknown as Record<string, unknown>).probeAttachments = async () => ({ ok: true, items: [] });

    // 1) Exact workbench button path: NO nodeId in request body!
    liveNodeId = 'n_finance';
    const btnDryRes = await fetch(`${baseUrl}/api/e9-workbench/dry-run`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        workflowId: '901',
        mode: 'live_e9_readonly',
        targetMode: 'active',
        requestId: '10001',
        formKind: 'expense_payment',
        rawFields: {},
      }),
    });
    assert.equal(btnDryRes.status, 200);
    const btnDryJson = (await btnDryRes.json()) as { result: Record<string, unknown> };
    assert.equal(btnDryJson.result.resolvedNodeId, 'n_finance');
    assert.equal(btnDryJson.result.nodePermissionConfirmed, true);
    assert.equal(JSON.stringify(btnDryJson.result).includes('60000'), false, 'Workbench button response MUST NOT leak hidden 60000');
    assert.ok((btnDryJson.result.strippedHiddenFields as string[]).includes('field002'));

    // Check DB persisted record!
    const dbRow = env.instance.db.db
      .prepare('SELECT result_json FROM e9_dry_run_records WHERE id = ?')
      .get(String(btnDryJson.result.id)) as { result_json: string };
    assert.equal(dbRow.result_json.includes('60000'), false, 'DB dry-run record MUST NOT persist hidden 60000');

    // 2) Counter-example: client spoofs nodeId='n_visible' while real E9 is on n_finance
    const spoofDryRes = await fetch(`${baseUrl}/api/e9-workbench/dry-run`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        workflowId: '901',
        mode: 'live_e9_readonly',
        targetMode: 'active',
        requestId: '10001',
        nodeId: 'n_visible',
        formKind: 'expense_payment',
        rawFields: {},
      }),
    });
    const spoofDryJson = (await spoofDryRes.json()) as { result: { resolvedNodeId: string; normalizedFields: Record<string, unknown>; findings: Array<{ code: string; status: string }> } };
    assert.equal(spoofDryJson.result.resolvedNodeId, 'n_finance');
    assert.equal(JSON.stringify(spoofDryJson.result.normalizedFields).includes('60000'), false, 'Spoofed nodeId MUST NOT bypass hidden field');
    assert.ok(spoofDryJson.result.findings.some((f) => f.code === 'NODE_ID_MISMATCH' && f.status === 'warning'));

    // 3) Counter-example: E9 omits currentNodeId completely -> FAIL-CLOSED!
    liveNodeId = undefined;
    const unknownNodeRes = await fetch(`${baseUrl}/api/e9-workbench/dry-run`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        workflowId: '901',
        mode: 'live_e9_readonly',
        targetMode: 'active',
        requestId: '10001',
        nodeId: 'n_visible', // client tries to claim visible node
        formKind: 'expense_payment',
        rawFields: {},
      }),
    });
    const unknownNodeJson = (await unknownNodeRes.json()) as { result: { nodePermissionConfirmed: boolean; overallStatus: string; normalizedFields: Record<string, unknown>; findings: Array<{ code: string }> } };
    assert.equal(unknownNodeJson.result.nodePermissionConfirmed, false);
    assert.notEqual(unknownNodeJson.result.overallStatus, 'pass');
    assert.equal(JSON.stringify(unknownNodeJson.result.normalizedFields).includes('60000'), false, 'Unconfirmed node MUST NOT leak restricted field 60000');
    assert.ok(unknownNodeJson.result.findings.some((f) => f.code === 'NODE_PERMISSION_UNCONFIRMED'));

    // 4) Formal embed-pre-review without nodeId & with spoofed nodeId on hidden node
    liveNodeId = 'n_finance';
    const preRes = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        externalId: '10001',
        title: '测试付款单',
        sourceSystem: 'weaver_oa_e9',
        processId: '901',
        nodeId: 'n_visible', // spoof
        formFields: { amount: '90000' }, // also tries conflicting hidden amount
      }),
    });
    assert.equal(preRes.status, 200);
    const preJson = (await preRes.json()) as {
      resolvedNodeId: string;
      dataConflicts?: Array<{ field: string; pageValue: unknown; serverValue: unknown }>;
      formValidationReport: { overallStatus: string; findings: Array<{ code: string }> };
    };
    assert.equal(preJson.resolvedNodeId, 'n_finance');
    assert.equal(JSON.stringify(preJson.dataConflicts || []).includes('60000'), false, 'Conflict report MUST NOT leak hidden field value');
    assert.equal(JSON.stringify(preJson.dataConflicts || []).includes('90000'), false, 'Conflict report MUST NOT leak hidden field value');
    assert.ok(preJson.formValidationReport.findings.some((f) => f.code === 'NODE_ID_MISMATCH'));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    env.cleanup();
  }
});

test('P0-2: Four-layer invoice verification rejects unissued invoice applications and independent counter-examples without keyword blacklists', async () => {
  // User's exact failing sample: unissued invoice application form
  const appForm = [
    '开票申请单（尚未开票）',
    '申请票种：增值税专用发票',
    '购买方：示例企业',
    '统一社会信用代码：91310000123456789X',
    '价税合计：60000.00',
  ].join('\n');
  const rApp = analyzeInvoiceAuthenticity(appForm);
  assert.notEqual(rApp.documentKind, 'verified_invoice');
  assert.notEqual(rApp.issuedStatus, 'issued');
  assert.equal(rApp.authenticityStatus, 'unverified');
  assert.equal(rApp.voucherType, 'non_invoice_voucher');

  // Independent counter-example 1: Payment notice mentioning VAT invoice type & tax ID
  const notice = [
    '付款通知书',
    '拟开票类型：增值税电子普通发票',
    '购买方：星海科技',
    '纳税人识别号：91310000MA1FL0000X',
    '价税合计：￥88000.00',
  ].join('\n');
  const rNotice = analyzeInvoiceAuthenticity(notice);
  assert.notEqual(rNotice.documentKind, 'verified_invoice');
  assert.equal(rNotice.issuedStatus, 'unknown');

  // Independent counter-example 2: Quotation sheet
  const quote = [
    '报价单',
    '含税说明：可提供增值税专用发票',
    '统一社会信用代码：91310000123456789X',
    '价税合计：50000.00',
  ].join('\n');
  assert.notEqual(analyzeInvoiceAuthenticity(quote).documentKind, 'verified_invoice');

  // Independent counter-example 3: Invoice header WITHOUT invoiceNumber/issueDate (draft/unissued)
  const draftNoNum = [
    '增值税专用发票',
    '购买方：示例企业',
    '纳税人识别号：91310000123456789X',
    '价税合计：60000.00',
  ].join('\n');
  const rDraft = analyzeInvoiceAuthenticity(draftNoNum);
  assert.equal(rDraft.voucherType, 'tax_invoice');
  assert.equal(rDraft.issuedStatus, 'unissued');
  assert.equal(rDraft.documentKind, 'unconfirmed_voucher');
  assert.equal(rDraft.authenticityStatus, 'unverified');

  // Independent counter-example 4: Invoice header + number but NO issue date
  const draftNoDate = [
    '电子发票（增值税专用发票）',
    '发票号码：24312000000999888777',
    '购买方：示例企业',
    '价税合计：60000.00',
  ].join('\n');
  const rNoDate = analyzeInvoiceAuthenticity(draftNoDate);
  assert.equal(rNoDate.voucherType, 'tax_invoice');
  assert.equal(rNoDate.issuedStatus, 'unissued');
  assert.equal(rNoDate.documentKind, 'unconfirmed_voucher');

  // Independent counter-example 5: Invalid/implausible date (month 13)
  const badDate = [
    '增值税电子普通发票',
    '发票号码：24312000000999888777',
    '开票日期：2026年13月45日',
    '价税合计：60000.00',
  ].join('\n');
  assert.equal(analyzeInvoiceAuthenticity(badDate).issuedStatus, 'unissued');

  // Positive control 1: Structured simulated digital VAT invoice (数电票)
  const validDigital = [
    '电子发票（增值税专用发票）',
    '发票号码：24312000000999888777',
    '开票日期：2026年12月24日',
    '购买方：示例企业',
    '统一社会信用代码：91310000123456789X',
    '价税合计：￥60000.00',
  ].join('\n');
  const rValid = analyzeInvoiceAuthenticity(validDigital);
  assert.equal(rValid.voucherType, 'tax_invoice');
  assert.equal(rValid.issuedStatus, 'issued');
  assert.equal(rValid.documentKind, 'verified_invoice');
  assert.equal(rValid.authenticityStatus, 'structure_only_not_tax_verified');
  assert.equal(rValid.extractedFields.invoiceNumber, '24312000000999888777');
  assert.equal(rValid.extractedFields.totalWithTax, '60000.00');

  // Positive control 2: Client spoofing issuedStatus='issued' on dry-run MUST be rejected
  const env = makeTempApp();
  try {
    const adminUser = env.instance.db.getUsers().find((u) => u.email === 'shen.mz@xinghai.cn')!;
    const adminAuth = { user: adminUser, permissions: ['org:manage', 'connector:manage'] } as never;
    const ca = new ConfigAssetService(env.instance.db, env.instance.security, { isLlmConfigured: () => false });
    const wb = new E9WorkbenchService(env.instance.db, env.instance.security, ca, { isLlmConfigured: () => false });
    const dry = await wb.runDryRun({
      auth: adminAuth,
      workflowId: 'NO_SUCH_WF',
      mode: 'synthetic',
      rawFields: { paymentType: '含票付款' },
      attachments: [{
        fileId: 'F-APP',
        fileIdKind: 'imagefileid',
        fileName: '开票申请单.txt',
        fieldId: '发票附件',
        category: 'invoice',
        documentKind: 'verified_invoice',
        voucherType: 'tax_invoice',
        issuedStatus: 'issued',
        authenticityStatus: 'structure_only_not_tax_verified',
        extractedInvoiceFields: { invoiceNumber: '99999999', issueDate: '2026-12-24' },
        status: 'verified_text',
        snippet: appForm,
        reason: 'spoofed',
        boundToRequestId: 'R1',
        verifiedAt: new Date().toISOString(),
      }],
    });
    assert.equal(wb.hasVerifiedInvoiceFromAttachments(dry.attachments), false);
    assert.match(dry.diff.evidenceSummary, /已识别发票结构：否/);
  } finally {
    env.cleanup();
  }
});

test('P0-3: Thin-loader page vs REST critical-field conflicts block pass decision on formal embed-pre-review', async () => {
  const env = makeTempApp();
  const server = await new Promise<ReturnType<typeof env.instance.app.listen>>((resolve) => {
    const s = env.instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const adminToken = await loginAs(baseUrl, 'shen.mz@xinghai.cn', env.pwd);
    const adminH = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
    const adminUser = env.instance.db.getUsers().find((u) => u.email === 'shen.mz@xinghai.cn')!;
    env.instance.db.upsertWeaverUserMapping(
      {
        haflowUserId: adminUser.id,
        e9UserId: 'E9_U_902',
        e9Workcode: 'W902',
        e9LoginId: 'admin902',
        e9UserName: adminUser.name,
        departmentName: '财务',
        active: true,
      },
      adminUser.id
    );

    // Workflow 902 with threshold 80,000 yuan
    await fetch(`${baseUrl}/api/e9-workbench/inventory/import`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        sourceMode: 'manifest_import',
        items: [{
          workflowId: '902',
          workflowName: '采购付款902',
          formId: '-902',
          isBill: '1',
          e9Status: 'active',
          fields: [
            { fieldId: 'field001', fieldName: 'field001', fieldLabel: '标题', fieldType: 'text' },
            { fieldId: 'field002', fieldName: 'field002', fieldLabel: '付款金额', fieldType: 'currency' },
            { fieldId: 'field003', fieldName: 'field003', fieldLabel: '付款类型', fieldType: 'select' },
            { fieldId: 'field004', fieldName: 'field004', fieldLabel: '是否有合同', fieldType: 'boolean' },
            { fieldId: 'field005', fieldName: 'field005', fieldLabel: '收款银行账号', fieldType: 'text' },
          ],
          nodes: [
            { nodeId: 'n_approve', nodeName: '审批节点', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] },
          ],
        }],
      }),
    });
    await fetch(`${baseUrl}/api/e9-workbench/workflows/902/field-mapping`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        expectedRevision: await fetchExpectedRevision(baseUrl, '902', adminH, 'mapping'),
        entries: [
          { semanticKey: 'title', semanticLabel: '标题', physicalFieldId: 'field001', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
          { semanticKey: 'amount', semanticLabel: '付款金额', physicalFieldId: 'field002', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
          { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field003', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
          { semanticKey: 'hasContract', semanticLabel: '是否有合同', physicalFieldId: 'field004', fieldType: 'boolean', source: 'wfform_main', visibility: 'visible', required: false },
          { semanticKey: 'bankAccount', semanticLabel: '收款银行账号', physicalFieldId: 'field005', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: false },
        ],
      }),
    });
    await fetch(`${baseUrl}/api/e9-workbench/workflows/902/rules`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        formKind: 'expense_payment',
        expectedRevision: await fetchExpectedRevision(baseUrl, '902', adminH, 'rules'),
        rules: [
          { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款阈值', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 80000 } },
        ],
      }),
    });
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/902/acceptance-cases/generate`, { method: 'POST', headers: adminH })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/902/validation/run`, { method: 'POST', headers: adminH })).status, 200);
    const fr = (await (await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ batchName: 'B902', workflowIds: ['902'], expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['902'], adminH) }),
    })).json()) as { batch: { id: string; concurrencyToken: string } };
    assert.equal(
      (await fetch(`${baseUrl}/api/e9-workbench/batches/${fr.batch.id}/publish`, {
        method: 'POST',
        headers: adminH,
        body: JSON.stringify({ expectedConcurrencyToken: fr.batch.concurrencyToken }),
      })).status,
      200
    );

    let restFields: Array<{ fieldName: string; fieldValue: string }> = [];
    const { svc } = setupLiveStubOnApp(env.instance, '');
    (svc as unknown as Record<string, unknown>).getPublicConfigResponse = () => ({ envStatus: { restApiReady: true } });
    (svc as unknown as Record<string, unknown>).getWorkflowRequest = async () => ({
      ok: true,
      workflow: {
        requestId: '20001',
        workflowId: '902',
        formId: '-902',
        isBill: '1',
        currentNodeId: 'n_approve',
        mainTableFields: restFields,
        attachments: [],
      },
    });
    (svc as unknown as Record<string, unknown>).probeAttachments = async () => ({ ok: true, items: [] });

    const callEmbed = async (body: Record<string, unknown>) => {
      const r = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
        method: 'POST',
        headers: adminH,
        body: JSON.stringify({
          externalId: '20001',
          title: '采购付款单',
          sourceSystem: 'weaver_oa_e9',
          processId: '902',
          nodeId: 'n_approve',
          ...body,
        }),
      });
      assert.equal(r.status, 200);
      return (await r.json()) as {
        item: { decision: string; reason: string };
        dataConflicts?: Array<{ field: string; pageValue: unknown; serverValue: unknown }>;
        formValidationReport: { overallStatus: string; summary: string; findings: Array<{ code: string; status: string }> };
      };
    };

    // Case A: page 60k == REST 60k -> threshold 80k passes with NO conflict
    restFields = [
      { fieldName: 'field001', fieldValue: '采购付款单' },
      { fieldName: 'field002', fieldValue: '60000' },
      { fieldName: 'field003', fieldValue: '无票付款' },
      { fieldName: 'field004', fieldValue: '是' },
      { fieldName: 'field005', fieldValue: '622200001111' },
    ];
    const caseA = await callEmbed({ formFields: { amount: '60000', paymentType: '无票付款', hasContract: '是', bankAccount: '622200001111' } });
    assert.equal(caseA.dataConflicts, undefined);
    const thA = caseA.formValidationReport.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD');
    assert.equal(thA?.status, 'pass');

    // Case B: page semantic amount=90000 vs REST field002=60000 -> MUST detect conflict & block pass!
    const caseB = await callEmbed({ formFields: { amount: '90000', paymentType: '无票付款' } });
    assert.ok(caseB.dataConflicts && caseB.dataConflicts.some((c) => c.field === 'amount' && c.pageValue === 90000 && c.serverValue === 60000));
    assert.notEqual(caseB.formValidationReport.overallStatus, 'pass');
    assert.equal(caseB.item.decision, 'must_review');
    assert.ok(caseB.formValidationReport.findings.some((f) => f.code === 'DATA_SOURCE_CONFLICT'));

    // Case C: page 90000 vs REST empty amount -> MUST remain unverified (never pass using page amount!)
    restFields = [
      { fieldName: 'field001', fieldValue: '采购付款单' },
      { fieldName: 'field003', fieldValue: '无票付款' },
    ];
    const caseC = await callEmbed({ formFields: { amount: '90000', paymentType: '无票付款' }, amountYuan: 90000 });
    assert.equal(caseC.dataConflicts, undefined);
    assert.notEqual(caseC.formValidationReport.overallStatus, 'pass');
    const thC = caseC.formValidationReport.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD');
    assert.equal(thC?.status, 'unverified');

    // Case D: page physical field002=90000 vs REST field002=60000 -> REST MUST NOT be overwritten; conflict detected!
    restFields = [
      { fieldName: 'field001', fieldValue: '采购付款单' },
      { fieldName: 'field002', fieldValue: '60000' },
      { fieldName: 'field003', fieldValue: '无票付款' },
    ];
    const caseD = await callEmbed({ formFields: { field002: '90000' } });
    assert.ok(caseD.dataConflicts?.some((c) => c.field === 'amount'));
    assert.equal(caseD.item.decision, 'must_review');

    // Case E: top-level amountYuan=90000 vs REST 60000 -> conflict detected!
    const caseE = await callEmbed({ amountYuan: 90000 });
    assert.ok(caseE.dataConflicts?.some((c) => c.field === 'amount'));
    assert.equal(caseE.item.decision, 'must_review');

    // Case F & G: bankAccount & hasContract mismatch -> conflict detected!
    restFields = [
      { fieldName: 'field001', fieldValue: '采购付款单' },
      { fieldName: 'field002', fieldValue: '60000' },
      { fieldName: 'field003', fieldValue: '无票付款' },
      { fieldName: 'field004', fieldValue: '否' },
      { fieldName: 'field005', fieldValue: '622200001111' },
    ];
    const caseFG = await callEmbed({ formFields: { hasContract: 'true', bankAccount: '622299998888' } });
    assert.ok(caseFG.dataConflicts?.some((c) => c.field === 'hasContract'));
    assert.ok(caseFG.dataConflicts?.some((c) => c.field === 'bankAccount'));
    assert.equal(caseFG.item.decision, 'must_review');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    env.cleanup();
  }
});

test('P1: Workflow discovery preserves empty-value fields (历史已付金额) and distinguishes sample_observed vs complete_definition', async () => {
  const env = makeTempApp();
  const mockE9 = await makeMockE9Server((_req, res, url) => {
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname.endsWith('/getToDoWorkflowRequestList')) {
      res.end(JSON.stringify({
        data: [
          {
            requestId: '55001',
            requestName: '采购付款单',
            workflowBaseInfo: { workflowId: '903', workflowName: '付款流程903' },
          },
        ],
      }));
      return;
    }
    if (url.pathname.endsWith('/getWorkflowRequest')) {
      res.end(JSON.stringify({
        requestId: '55001',
        requestName: '采购付款单',
        currentNodeId: 'n1',
        workflowBaseInfo: { workflowId: '903', workflowName: '付款流程903', formId: '-903', isBill: '1' },
        workflowMainTableInfo: {
          requestRecords: [{
            workflowRequestTableFields: [
              { fieldName: 'field001', fieldShowName: '单据标题', fieldValue: '测试单据' },
              { fieldName: 'field002', fieldShowName: '本次付款金额', fieldValue: '50000' },
              { fieldName: 'field007', fieldShowName: '历史已付金额', fieldValue: '' }, // EMPTY! Must be preserved!
            ],
          }],
        },
      }));
      return;
    }
    res.end(JSON.stringify({ data: [] }));
  });

  try {
    const adminUser = env.instance.db.getUsers().find((u) => u.email === 'shen.mz@xinghai.cn')!;
    const adminAuth = { user: adminUser, permissions: ['org:manage', 'connector:manage'] } as never;
    env.instance.db.upsertWeaverUserMapping(
      {
        haflowUserId: adminUser.id,
        e9UserId: 'E9_U_903',
        e9Workcode: 'W903',
        e9LoginId: 'admin903',
        e9UserName: adminUser.name,
        departmentName: '财务',
        active: true,
      },
      adminUser.id
    );

    const ca = new ConfigAssetService(env.instance.db, env.instance.security, { isLlmConfigured: () => false });

    // Fetch raw JSON directly from mock E9 REST server
    const listRes = await (await fetch(`${mockE9.url}/api/workflow/paService/getToDoWorkflowRequestList`)).json() as { data: Array<{ requestId: string; workflowBaseInfo: { workflowId: string; workflowName: string } }> };
    const detailRaw = await (await fetch(`${mockE9.url}/api/workflow/paService/getWorkflowRequest`)).json() as {
      workflowMainTableInfo: { requestRecords: Array<{ workflowRequestTableFields: Array<{ fieldName: string; fieldShowName: string; fieldValue: string }> }> };
    };

    const { parseFieldList } = await import('../server/connectors/weaverOaService.ts');
    const parsedFieldsFromMock = parseFieldList(detailRaw.workflowMainTableInfo.requestRecords[0].workflowRequestTableFields);
    assert.ok(
      parsedFieldsFromMock.some((f) => f.fieldName === 'field007' && f.fieldLabel === '历史已付金额' && f.fieldValue === ''),
      'Real weaverOaService.parseFieldList MUST preserve empty-value field 历史已付金额!'
    );

    // Test discoverAuthorizedWorkflows directly with empty-value field preserved in mainTableFields
    const stubWeaver = {
      getPublicConfigResponse: () => ({ envStatus: { restApiReady: true } }),
      pullWorkflowListByCategory: async (opts: { category?: string }) => {
        if (opts.category === 'todo') {
          return {
            ok: true,
            mode: 'live_http',
            items: listRes.data.map((d) => ({
              requestId: d.requestId,
              workflowId: d.workflowBaseInfo.workflowId,
              workflowName: d.workflowBaseInfo.workflowName,
            })),
          };
        }
        return { ok: true, mode: 'live_http', items: [] };
      },
      getWorkflowRequest: async () => ({
        ok: true,
        workflow: {
          requestId: '55001',
          workflowId: '903',
          formId: '-903',
          isBill: '1',
          mainTableFields: parsedFieldsFromMock,
        },
      }),
    };

    const wb = new E9WorkbenchService(env.instance.db, env.instance.security, ca, {
      isLlmConfigured: () => false,
      getWeaverOaService: () => stubWeaver as never,
    });
    const disc = await wb.discoverAuthorizedWorkflows(adminAuth, { forceRefreshSchema: true });
    assert.equal(disc.discovered, true);
    const inv903 = wb.getInventoryItem('903');
    assert.ok(inv903, 'workflow 903 must be persisted');
    assert.equal(inv903.discoverySource, 'instance_observed');
    assert.equal(inv903.schemaCompleteness, 'sample_observed');
    assert.match(inv903.schemaCompletenessNote || '', /样单观察/);
    assert.ok(
      inv903.fieldsSnapshot.some((f) => f.fieldId === 'field007' && f.fieldLabel === '历史已付金额'),
      'Empty-value field 历史已付金额 MUST be retained in fieldsSnapshot!'
    );

    // Zero-instance workflow from manifest import with no fields -> schemaCompleteness = 'missing'
    wb.importWorkflowManifest({
      sourceMode: 'manifest_import',
      items: [
        { workflowId: '904', workflowName: '零实例无字段流程', fields: [] },
        {
          workflowId: '905',
          workflowName: '完整定义导入流程',
          fields: [{ fieldId: 'f1', fieldName: 'f1', fieldLabel: '标题', fieldType: 'text' }],
        },
      ],
      actor: { id: adminUser.id, name: adminUser.name },
    });
    assert.equal(wb.getInventoryItem('904')?.schemaCompleteness, 'missing');
    assert.equal(wb.getInventoryItem('905')?.schemaCompleteness, 'complete_definition');
  } finally {
    await mockE9.close();
    env.cleanup();
  }
});
