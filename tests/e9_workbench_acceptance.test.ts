import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createHAFlowApp } from '../server/app.ts';
import { evaluateConfiguredRuleBundle, evaluateExpensePaymentRules } from '../server/agents/weaverE9FormRules.ts';
import { E9_LOADER_VERSION, E9_PROTOCOL_VERSION, generateThinE9LoaderScript } from '../server/connectors/e9LoaderContract.ts';
import { E9WorkbenchService } from '../server/connectors/e9WorkbenchService.ts';
import { ConfigAssetService } from '../server/configAssets/configAssetService.ts';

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-e9-wb-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  const pwd = 'E9-Workbench-Test-Password-2026!';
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

test('Acceptance 01–08: 300-workflow inventory, drift stop, RBAC/identity isolation, attachment matrix, dry-run isolation, batch freeze/publish/conflict/rollback, kill-switch & legacy migration', async () => {
  const env = makeTempApp();
  const server = await new Promise<ReturnType<typeof env.instance.app.listen>>((resolve) => {
    const s = env.instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const adminToken = await loginAs(baseUrl, 'shen.mz@xinghai.cn', env.pwd);
    const memberToken = await loginAs(baseUrl, 'he.sm@xinghai.cn', env.pwd);
    const adminH = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
    const memberH = { Authorization: `Bearer ${memberToken}`, 'Content-Type': 'application/json' };

    // === 01. Thin single-version loader & capability diagnostics ===
    const loaderRes = await fetch(`${baseUrl}/api/e9-workbench/loader?haflowBaseUrl=${encodeURIComponent(baseUrl)}`, { headers: adminH });
    assert.equal(loaderRes.status, 200);
    const loaderData = (await loaderRes.json()) as { loaderVersion: string; protocolVersion: string; script: string; guide: { patchHonestyNote: string } };
    assert.equal(loaderData.loaderVersion, E9_LOADER_VERSION);
    assert.equal(loaderData.protocolVersion, E9_PROTOCOL_VERSION);
    assert.equal(loaderData.script.includes('WORKFLOW_FIELD_MAPS'), false);
    assert.equal(loaderData.script.includes('GRAY_RELEASE'), false);
    assert.equal(loaderData.script.includes('scanWholeFormFields'), false);
    assert.match(loaderData.guide.patchHonestyNote, /外部环境待验证/);

    const diagRes = await fetch(`${baseUrl}/api/e9-workbench/diagnostics/run`, { method: 'POST', headers: adminH, body: '{}' });
    assert.equal(diagRes.status, 200);
    const diagData = (await diagRes.json()) as { report: { checks: Array<{ id: string; status: string }> } };
    assert.ok(diagData.report.checks.length >= 6);

    // === 02. 300-workflow manifest import scale + duplicate dedup + empty/disabled preservation ===
    const batch300 = Array.from({ length: 300 }, (_, i) => ({
      workflowId: String(1000 + i),
      workflowName: i === 0 ? '对公含票付款申请' : i === 1 ? '采购预付款流程' : i === 299 ? '已停用历史归档流程' : `业务审批流程-${i}`,
      categoryName: i < 2 ? '财务资金' : '综合办公',
      formId: i < 2 ? '-42' : `-${100 + i}`,
      isBill: '1',
      e9Status: i === 299 ? 'disabled' : 'active',
      instanceCount: i === 10 ? 0 : null,
      fields: i < 2
        ? [
            { fieldId: 'field10001', fieldName: 'title', fieldLabel: '单据标题', fieldType: 'text', required: true },
            { fieldId: 'field10004', fieldName: 'amount', fieldLabel: '付款金额', fieldType: 'currency', unitHint: 'yuan', required: true },
            { fieldId: 'field10005', fieldName: 'paymentType', fieldLabel: '付款类型', fieldType: 'select', required: true },
          ]
        : [{ fieldId: `f_${i}_1`, fieldName: 'title', fieldLabel: '单据标题', fieldType: 'text', required: true }],
      nodes: [
        { nodeId: 'n1', nodeName: '拟稿', nodeType: 'create', canFillComment: true },
        { nodeId: 'n2', nodeName: '财务审核', nodeType: 'approve', canFillComment: true },
        { nodeId: 'n3', nodeName: '归档', nodeType: 'archive', canFillComment: false },
      ],
    }));
    // Add a duplicate ID inside the same batch to verify dedup
    batch300.push({ ...batch300[0] });

    const impRes = await fetch(`${baseUrl}/api/e9-workbench/inventory/import`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ items: batch300, reportedTotal: 300, hasAuthoritativeBaseline: true }),
    });
    assert.equal(impRes.status, 200);
    const impData = (await impRes.json()) as { importedCount: number; duplicateInBatchCount: number };
    assert.equal(impData.importedCount, 300);
    assert.equal(impData.duplicateInBatchCount, 1);

    const invRes = await fetch(`${baseUrl}/api/e9-workbench/inventory`, { headers: adminH });
    const invData = (await invRes.json()) as { items: Array<{ workflowId: string; e9Status: string; instanceCount: number | null; publishStatus: string }> };
    assert.equal(invData.items.length, 300);
    assert.equal(invData.items.find((x) => x.workflowId === '1299')?.publishStatus, 'disabled');
    assert.equal(invData.items.find((x) => x.workflowId === '1010')?.instanceCount, 0);

    // === 03. Config-admin vs business-access separation ===
    const memberKill = await fetch(`${baseUrl}/api/e9-workbench/kill-switch`, {
      method: 'POST',
      headers: memberH,
      body: JSON.stringify({ enabled: true, reason: 'unauthorized attempt' }),
    });
    assert.equal(memberKill.status, 403, 'non-admin member must NOT toggle kill-switch');

    const memberFreeze = await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
      method: 'POST',
      headers: memberH,
      body: JSON.stringify({ batchName: 'illegal', workflowIds: ['1000'] }),
    });
    assert.equal(memberFreeze.status, 403, 'non-admin member must NOT freeze batches');

    // === 04. Grouping, Field Mapping, 3-Layer Rules & Zero-Side-Effect Dry-Run ===
    for (const wfId of ['1000', '1001']) {
      const mapRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/${wfId}/field-mapping`, {
        method: 'POST',
        headers: adminH,
        body: JSON.stringify({
          formKind: 'expense_payment',
          remarkFieldId: 'remark',
          entries: [
            { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'field10001', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
            { semanticKey: 'amount', semanticLabel: '本次金额', physicalFieldId: 'field10004', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
            { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field10005', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
          ],
        }),
      });
      assert.equal(mapRes.status, 200);

      const ruleRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/${wfId}/rules`, {
        method: 'POST',
        headers: adminH,
        body: JSON.stringify({
          formKind: 'expense_payment',
          rules: [
            { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: false, action: 'block' },
            { ruleCode: 'PAY_CONTRACT_CAP', name: '合同上限', layer: 'workflow_node', enabled: true, action: 'must_review' },
            { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额阈值', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 50000 } },
            { ruleCode: 'UNKNOWN_CUSTOM_RULE_99', name: '未知规则', layer: 'workflow_node', enabled: true, action: 'warn' },
          ],
        }),
      });
      assert.equal(ruleRes.status, 200);
      const rData = (await ruleRes.json()) as { rules: Array<{ ruleCode: string; enabled: boolean; immutable?: boolean }> };
      const guard = rData.rules.find((r) => r.ruleCode === 'PAY_TYPE_INVOICE');
      assert.equal(guard?.enabled, true, 'hard_guardrail cannot be disabled');
      assert.equal(guard?.immutable, true);
    }

    // Dry-run writes ZERO rows to official embed_prereview_ledger
    const ledgerBefore = env.instance.db.db.prepare('SELECT COUNT(*) AS c FROM embed_prereview_ledger').get() as { c: number };
    const dryRes = await fetch(`${baseUrl}/api/e9-workbench/dry-run`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        workflowId: '1000',
        mode: 'synthetic',
        rawFields: { amount: 65000, paymentType: '含票付款', hasContract: true, contractAmountYuan: 100000 },
      }),
    });
    assert.equal(dryRes.status, 200);
    const dryData = (await dryRes.json()) as { result: { ledgerWritten: boolean; overallStatus: string; findings: Array<{ code: string; status: string }> } };
    assert.equal(dryData.result.ledgerWritten, false);
    assert.equal(dryData.result.overallStatus, 'needs_action');
    assert.equal(dryData.result.findings.find((f) => f.code === 'PAY_CONTRACT_CAP')?.status, 'unverified', 'missing historicalPaidYuan must stay unverified');
    assert.equal(dryData.result.findings.find((f) => f.code === 'UNKNOWN_CUSTOM_RULE_99')?.status, 'unverified', 'unknown rule must fail-closed');
    const ledgerAfter = env.instance.db.db.prepare('SELECT COUNT(*) AS c FROM embed_prereview_ledger').get() as { c: number };
    assert.equal(ledgerAfter.c, ledgerBefore.c, 'dry-run must NOT write official ledger rows');

    // === 05. Batch freeze -> idempotent publish -> concurrency conflict -> runtime manifest locking -> gray exclusion -> kill-switch -> drift stop -> rollback ===
    const freezeRes = await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        batchName: '试点批次-1',
        workflowIds: ['1000', '1001'],
        idempotencyKey: 'idem-wb-batch-001',
        grayScope: { userIds: [env.instance.db.getUsers().find((u) => u.email === 'shen.mz@xinghai.cn')!.id] },
      }),
    });
    assert.equal(freezeRes.status, 200);
    const frozen = (await freezeRes.json()) as { batch: { id: string; concurrencyToken: string; validationSummary: { blocked: number } } };
    assert.equal(frozen.batch.validationSummary.blocked, 0);

    // Idempotent freeze retry returns same batch ID
    const freezeRetry = await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ batchName: 'dup', workflowIds: ['1000'], idempotencyKey: 'idem-wb-batch-001' }),
    });
    assert.equal(((await freezeRetry.json()) as { batch: { id: string } }).batch.id, frozen.batch.id);

    // Wrong concurrencyToken returns 409
    const badPub = await fetch(`${baseUrl}/api/e9-workbench/batches/${frozen.batch.id}/publish`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ expectedConcurrencyToken: 'stale-token' }),
    });
    assert.equal(badPub.status, 409);

    // Real atomic publish
    const pubRes = await fetch(`${baseUrl}/api/e9-workbench/batches/${frozen.batch.id}/publish`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ expectedConcurrencyToken: frozen.batch.concurrencyToken }),
    });
    assert.equal(pubRes.status, 200);

    // Admin IS in graylist -> allowed with locked manifest
    const manAdmin = await fetch(`${baseUrl}/api/e9-workbench/runtime/resolve-manifest`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ workflowId: '1000', nodeId: 'n2' }),
    });
    const manAdminData = (await manAdmin.json()) as { allowed: boolean; bindingMode: string; commentWritable: boolean; allowedFieldReadPlan: Array<{ physicalFieldId: string }> };
    assert.equal(manAdminData.allowed, true);
    assert.equal(manAdminData.bindingMode, 'locked_published');
    assert.equal(manAdminData.commentWritable, true);
    assert.ok(manAdminData.allowedFieldReadPlan.some((f) => f.physicalFieldId === 'field10004'));

    // Readonly node n3 -> commentWritable === false
    const manReadonly = await fetch(`${baseUrl}/api/e9-workbench/runtime/resolve-manifest`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ workflowId: '1000', nodeId: 'n3' }),
    });
    assert.equal(((await manReadonly.json()) as { commentWritable: boolean }).commentWritable, false);

    // Member is NOT in graylist -> gray_excluded
    const manMember = await fetch(`${baseUrl}/api/e9-workbench/runtime/resolve-manifest`, {
      method: 'POST',
      headers: memberH,
      body: JSON.stringify({ workflowId: '1000', nodeId: 'n2' }),
    });
    assert.equal(((await manMember.json()) as { bindingMode: string }).bindingMode, 'gray_excluded');

    // Global kill-switch stops runtime manifest immediately
    await fetch(`${baseUrl}/api/e9-workbench/kill-switch`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ enabled: true, reason: 'emergency test' }),
    });
    const manKilled = await fetch(`${baseUrl}/api/e9-workbench/runtime/resolve-manifest`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ workflowId: '1000', nodeId: 'n2' }),
    });
    assert.equal(((await manKilled.json()) as { bindingMode: string }).bindingMode, 'kill_switch');

    await fetch(`${baseUrl}/api/e9-workbench/kill-switch`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ enabled: false, reason: 'restore' }),
    });

    // Drift detection automatically stops affected published workflow
    const driftRes = await fetch(`${baseUrl}/api/e9-workbench/inventory/import`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        items: [
          {
            workflowId: '1000',
            workflowName: '对公含票付款申请',
            formId: '-42',
            isBill: '1',
            fields: [
              { fieldId: 'field10001', fieldName: 'title', fieldLabel: '单据标题', fieldType: 'text', required: true },
              // field10004 REMOVED -> blocking drift!
              { fieldId: 'field10005', fieldName: 'paymentType', fieldLabel: '付款类型', fieldType: 'select', required: true },
            ],
          },
        ],
      }),
    });
    const driftData = (await driftRes.json()) as { driftDetectedCount: number };
    assert.equal(driftData.driftDetectedCount, 1);
    const manDrifted = await fetch(`${baseUrl}/api/e9-workbench/runtime/resolve-manifest`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ workflowId: '1000', nodeId: 'n2' }),
    });
    assert.equal(((await manDrifted.json()) as { bindingMode: string }).bindingMode, 'blocked');

    // First-release rollback moves workflow 1001 to disabled (never fakes a prior version)
    const rbRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/1001/rollback`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ expectedBatchId: frozen.batch.id }),
    });
    assert.equal(rbRes.status, 200);
    assert.equal(((await rbRes.json()) as { status: string }).status, 'disabled');

    // === 06. Legacy mapping idempotent migration & rollback ===
    env.instance.db.upsertWeaverFieldMapping({
      workflowId: 'legacy-777',
      workflowName: '旧版历史付款流程',
      processCode: 'leg_777',
      formKind: 'expense_payment',
      fieldMap: { amount: 'field90001', paymentType: 'field90002' },
      detailTables: {},
      attachmentFieldIds: [],
      remarkFieldId: 'remark',
      formId: '-77',
      isBill: '1',
      clonedFromWorkflowId: '',
    }, 'admin');

    const mig1 = await fetch(`${baseUrl}/api/e9-workbench/legacy-migrations/run`, { method: 'POST', headers: adminH, body: '{}' });
    const mig1Data = (await mig1.json()) as { migration: { id: string; migratedItems: Array<{ workflowId: string }> } };
    assert.equal(mig1Data.migration.migratedItems.some((x) => x.workflowId === 'legacy-777'), true);

    const mig2 = await fetch(`${baseUrl}/api/e9-workbench/legacy-migrations/run`, { method: 'POST', headers: adminH, body: '{}' });
    const mig2Data = (await mig2.json()) as { migration: { migratedItems: unknown[]; skippedItems: Array<{ workflowId: string }> } };
    assert.equal(mig2Data.migration.skippedItems.some((x) => x.workflowId === 'legacy-777'), true);

    const rbMig = await fetch(`${baseUrl}/api/e9-workbench/legacy-migrations/${mig1Data.migration.id}/rollback`, { method: 'POST', headers: adminH, body: '{}' });
    assert.equal(rbMig.status, 200);
    assert.ok(env.instance.db.getWeaverFieldMapping('legacy-777'), 'rollback must preserve legacy table intact');

    // === 07. Attachment verification matrix & contract PDF must NEVER pass invoice rule ===
    const cfgSvc = new ConfigAssetService(env.instance.db, env.instance.security, { isLlmConfigured: () => false });
    const wbSvc = new E9WorkbenchService(env.instance.db, env.instance.security, cfgSvc, { isLlmConfigured: () => false });
    const adminUser = env.instance.db.getUsers().find((u) => u.email === 'shen.mz@xinghai.cn')!;
    const authCtx = {
      user: adminUser,
      role: env.instance.db.getRoles()[0],
      permissions: ['org:manage'] as const,
      sessionId: 's-test',
    };
    // Contract TXT is readable text, but category='contract' MUST NOT satisfy invoice verification
    const contractAtt = await wbSvc.verifyAttachmentBufferOrLive({
      auth: authCtx as never,
      requestId: 'R-99',
      fileId: 'F-CON-1',
      fileIdKind: 'imagefileid',
      fileName: 'purchase_contract.txt',
      fieldId: 'field10020',
      category: 'contract',
      boundFileIdsForRequest: ['F-CON-1'],
      simulatedPayload: { contentType: 'text/plain', buffer: Buffer.from('采购合同正文 金额100000元') },
    });
    assert.equal(contractAtt.status, 'verified_text');
    assert.equal(wbSvc.hasVerifiedInvoiceFromAttachments([contractAtt]), false, 'readable contract MUST NOT pass invoice rule');

    const wrongBind = await wbSvc.verifyAttachmentBufferOrLive({
      auth: authCtx as never,
      requestId: 'R-99',
      fileId: 'F-OTHER',
      fieldId: 'field10020',
      boundFileIdsForRequest: ['F-CON-1'],
      simulatedPayload: { contentType: 'text/plain', buffer: Buffer.from('x') },
    });
    assert.equal(wrongBind.status, 'wrong_binding');

    const loginPage = await wbSvc.verifyAttachmentBufferOrLive({
      auth: authCtx as never,
      requestId: 'R-99',
      fileId: 'F-LOGIN',
      fieldId: 'field10020',
      boundFileIdsForRequest: ['F-LOGIN'],
      simulatedPayload: { contentType: 'text/html', isLoginPage: true },
    });
    assert.equal(loginPage.status, 'login_page');

    const overflow = await wbSvc.verifyAttachmentBufferOrLive({
      auth: authCtx as never,
      requestId: 'R-99',
      fileId: 'F-BIG',
      fileName: 'big.txt',
      fieldId: 'field10020',
      boundFileIdsForRequest: ['F-BIG'],
      simulatedPayload: { contentType: 'text/plain', buffer: Buffer.alloc(9 * 1024 * 1024, 65) },
    });
    assert.equal(overflow.status, 'overflow');

    const invoiceAtt = await wbSvc.verifyAttachmentBufferOrLive({
      auth: authCtx as never,
      requestId: 'R-99',
      fileId: 'F-INV-1',
      fileIdKind: 'imagefileid',
      fileName: 'vat_invoice.txt',
      fieldId: 'field10021',
      category: 'invoice',
      boundFileIdsForRequest: ['F-INV-1'],
      simulatedPayload: { contentType: 'text/plain', buffer: Buffer.from('增值税电子普通发票 价税合计 50000.00') },
    });
    assert.equal(invoiceAtt.status, 'verified_text');
    assert.equal(wbSvc.hasVerifiedInvoiceFromAttachments([invoiceAtt]), true);

    // === 08. Strict identity uniqueness check blocks duplicate E9 mapping ===
    env.instance.db.upsertWeaverUserMapping({ haflowUserId: adminUser.id, e9UserId: '888', e9Workcode: 'W888', e9LoginId: 'a', e9UserName: 'A', departmentName: '', active: true }, 't');
    const otherUser = env.instance.db.getUsers().find((u) => u.email === 'he.sm@xinghai.cn')!;
    env.instance.db.upsertWeaverUserMapping({ haflowUserId: otherUser.id, e9UserId: '888', e9Workcode: 'W888B', e9LoginId: 'b', e9UserName: 'B', departmentName: '', active: true }, 't');
    const dupCheck = wbSvc.resolveVerifiedSelfWeaverUserId(authCtx as never);
    assert.equal(dupCheck.ok, false, 'shared e9UserId across two HAFlow accounts must be blocked');

    // Sanity check helper export
    const report = evaluateConfiguredRuleBundle({
      formKind: 'expense_payment',
      baseReport: evaluateExpensePaymentRules({ paymentType: '预付款', hasContract: false }),
      rules: [{ ruleCode: 'CUSTOM_UNKNOWN', enabled: true }],
      fields: {},
    });
    assert.equal(report.findings.find((f) => f.code === 'CUSTOM_UNKNOWN')?.status, 'unverified');
    assert.match(generateThinE9LoaderScript({ haflowBaseUrl: 'https://haflow.example.com' }), /2\.0\.0/);
  } finally {
    await new Promise<void>((done, reject) => server.close((err) => (err ? reject(err) : done())));
    env.cleanup();
  }
});
