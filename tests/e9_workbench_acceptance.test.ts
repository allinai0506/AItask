import assert from 'node:assert/strict';
import { fetchExpectedConfigurations, fetchExpectedRevision } from './helpers/e9RevisionHelper.ts';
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
            { fieldId: 'field10007', fieldName: 'contractAmountYuan', fieldLabel: '合同总金额', fieldType: 'currency', unitHint: 'yuan', required: false },
            { fieldId: 'field10008', fieldName: 'historicalPaidYuan', fieldLabel: '历史已付金额', fieldType: 'currency', unitHint: 'yuan', required: false },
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

    // Manual manifest import MUST NEVER claim hasAuthoritativeBaseline: true
    const impRes = await fetch(`${baseUrl}/api/e9-workbench/inventory/import`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ items: batch300, sourceMode: 'manifest_import', reportedTotal: 300, hasAuthoritativeBaseline: true }),
    });
    assert.equal(impRes.status, 200);
    const impData = (await impRes.json()) as {
      importedCount: number;
      duplicateInBatchCount: number;
      checkpoint: { hasAuthoritativeBaseline: boolean };
    };
    assert.equal(impData.importedCount, 300);
    assert.equal(impData.duplicateInBatchCount, 1);
    assert.equal(impData.checkpoint.hasAuthoritativeBaseline, false, 'manual import must NOT set authoritative baseline');

    // Auto discovery without E9 credentials must honestly return external_env_required
    const discRes = await fetch(`${baseUrl}/api/e9-workbench/inventory/discover`, {
      method: 'POST',
      headers: adminH,
      body: '{}',
    });
    assert.equal(discRes.status, 200);
    const discData = (await discRes.json()) as { discovered: boolean; mode: string; items: unknown[] };
    assert.equal(discData.discovered, false);
    assert.equal(discData.mode, 'external_env_required');
    assert.equal(discData.items.length, 0);

    // Org directory & 7-category templates available
    const orgRes = await fetch(`${baseUrl}/api/e9-workbench/org-directory`, { headers: adminH });
    assert.equal(orgRes.status, 200);
    const orgData = (await orgRes.json()) as { users: unknown[]; departments: unknown[] };
    assert.ok(orgData.users.length > 0 && orgData.departments.length > 0);
    const tplRes = await fetch(`${baseUrl}/api/e9-workbench/templates`, { headers: adminH });
    assert.equal(tplRes.status, 200);
    const tplData = (await tplRes.json()) as { templates: Array<{ id: string }> };
    assert.equal(tplData.templates.length, 7);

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
          expectedRevision: await fetchExpectedRevision(baseUrl, wfId, adminH, 'mapping'),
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
          expectedRevision: await fetchExpectedRevision(baseUrl, wfId, adminH, 'rules'),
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

    // live_e9_readonly dry-run MUST fail-closed with 503 when E9 credentials are unconfigured
    const liveDryRes = await fetch(`${baseUrl}/api/e9-workbench/dry-run`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        workflowId: '1000',
        mode: 'live_e9_readonly',
        requestId: '99999',
        rawFields: { amount: 65000 },
      }),
    });
    assert.equal(liveDryRes.status, 503, 'live_e9_readonly must fail-closed with 503 when unconfigured');
    const liveDryErr = (await liveDryRes.json()) as { code?: string };
    assert.equal(liveDryErr.code, 'EXTERNAL_ENV_REQUIRED');

    // Map contract source fields so PAY_CONTRACT_CAP has real production sources before publishing
    for (const wfId of ['1000', '1001']) {
      const mRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/${wfId}/field-mapping`, {
        method: 'POST',
        headers: adminH,
        body: JSON.stringify({
          formKind: 'expense_payment',
          remarkFieldId: 'remark',
          expectedRevision: await fetchExpectedRevision(baseUrl, wfId, adminH, 'mapping'),
          entries: [
            { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'field10001', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
            { semanticKey: 'amount', semanticLabel: '本次金额', physicalFieldId: 'field10004', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
            { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field10005', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
            { semanticKey: 'hasContract', semanticLabel: '是否有合同', physicalFieldId: 'field10006', fieldType: 'boolean', source: 'wfform_main', visibility: 'visible', required: false },
            { semanticKey: 'contractAmountYuan', semanticLabel: '合同总金额', physicalFieldId: 'field10007', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false },
            { semanticKey: 'historicalPaidYuan', semanticLabel: '历史已付金额', physicalFieldId: 'field10008', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false },
          ],
        }),
      });
      assert.equal(mRes.status, 200);
      assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/${wfId}/acceptance-cases/generate`, { method: 'POST', headers: adminH })).status, 200);
      // UNKNOWN_CUSTOM_RULE_99 must honestly report not_derivable and block validation/freeze
      const blockedRun = (await (await fetch(`${baseUrl}/api/e9-workbench/workflows/${wfId}/validation/run`, { method: 'POST', headers: adminH })).json()) as {
        run: { overallGateStatus: string; ruleCoverage?: { complete: boolean; rules: Array<{ ruleCode: string; status: string }> } };
      };
      assert.equal(blockedRun.run.overallGateStatus, 'blocked', 'unknown rule must honestly block release gate');
      assert.equal(blockedRun.run.ruleCoverage?.rules.find((r) => r.ruleCode === 'UNKNOWN_CUSTOM_RULE_99')?.status, 'not_derivable');

      // Remove unconfigurable unknown rule before publishing the healthy pilot batch
      const cleanRuleRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/${wfId}/rules`, {
        method: 'POST',
        headers: adminH,
        body: JSON.stringify({
          formKind: 'expense_payment',
          expectedRevision: await fetchExpectedRevision(baseUrl, wfId, adminH, 'rules'),
          rules: [
            { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, action: 'block' },
            { ruleCode: 'PAY_CONTRACT_CAP', name: '合同上限', layer: 'workflow_node', enabled: true, action: 'must_review' },
            { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额阈值', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 50000 } },
          ],
        }),
      });
      assert.equal(cleanRuleRes.status, 200);
      assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/${wfId}/acceptance-cases/generate`, { method: 'POST', headers: adminH })).status, 200);
      const okRun = (await (await fetch(`${baseUrl}/api/e9-workbench/workflows/${wfId}/validation/run`, { method: 'POST', headers: adminH })).json()) as {
        run: { overallGateStatus: string };
      };
      assert.equal(okRun.run.overallGateStatus, 'passed');
    }

    // === 05. Batch freeze -> idempotent publish -> concurrency conflict -> runtime manifest locking -> gray exclusion -> kill-switch -> drift stop -> rollback ===
    const freezeExpCfg = await fetchExpectedConfigurations(baseUrl, ['1000', '1001'], adminH);
    const freezeRes = await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        batchName: '试点批次-1',
        workflowIds: ['1000', '1001'],
        expectedConfigurations: freezeExpCfg,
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
      body: JSON.stringify({ batchName: 'dup', workflowIds: ['1000'], idempotencyKey: 'idem-wb-batch-001', expectedConfigurations: [freezeExpCfg[0]] }),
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

    // Before binding 1:1 E9 user mapping, resolve-manifest MUST block (permission inheritance!)
    const manUnmapped = await fetch(`${baseUrl}/api/e9-workbench/runtime/resolve-manifest`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ workflowId: '1000', nodeId: 'n2' }),
    });
    const manUnmappedData = (await manUnmapped.json()) as { allowed: boolean; bindingMode: string; commentWritable: boolean };
    assert.equal(manUnmappedData.allowed, false);
    assert.equal(manUnmappedData.bindingMode, 'blocked');
    assert.equal(manUnmappedData.commentWritable, false);

    // Bind 1:1 E9 mapping for adminUser -> now locked manifest succeeds
    const adminUserForMap = env.instance.db.getUsers().find((u) => u.email === 'shen.mz@xinghai.cn')!;
    env.instance.db.upsertWeaverUserMapping(
      { haflowUserId: adminUserForMap.id, e9UserId: '101', e9Workcode: 'W101', e9LoginId: 'shen', e9UserName: '沈明哲', departmentName: '高管', active: true },
      'test'
    );

    // Admin IS in graylist + mapped 1:1 -> allowed with locked manifest
    const manAdmin = await fetch(`${baseUrl}/api/e9-workbench/runtime/resolve-manifest`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ workflowId: '1000', nodeId: 'n2' }),
    });
    const manAdminData = (await manAdmin.json()) as { allowed: boolean; bindingMode: string; commentWritable: boolean; nodePermissionStatus?: string; allowedFieldReadPlan: Array<{ physicalFieldId: string }> };
    assert.equal(manAdminData.allowed, true);
    assert.equal(manAdminData.bindingMode, 'locked_published');
    assert.equal(manAdminData.commentWritable, true);
    assert.equal(manAdminData.nodePermissionStatus, 'writable');
    assert.ok(manAdminData.allowedFieldReadPlan.some((f) => f.physicalFieldId === 'field10004'));

    // Unregistered node -> commentWritable === false, nodePermissionStatus === 'unregistered_readonly'
    const manUnknownNode = await fetch(`${baseUrl}/api/e9-workbench/runtime/resolve-manifest`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ workflowId: '1000', nodeId: 'n_unknown_999' }),
    });
    const manUnknownNodeData = (await manUnknownNode.json()) as { commentWritable: boolean; nodePermissionStatus?: string };
    assert.equal(manUnknownNodeData.commentWritable, false);
    assert.equal(manUnknownNodeData.nodePermissionStatus, 'unregistered_readonly');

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
      simulatedPayload: {
        contentType: 'text/plain',
        buffer: Buffer.from('增值税电子普通发票\n发票号码：24312000000123456789\n开票日期：2026年12月20日\n购买方：星海科技\n价税合计：￥50000.00'),
      },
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
    assert.match(generateThinE9LoaderScript({ haflowBaseUrl: 'https://haflow.example.com' }), /2\.1\.0/);
  } finally {
    await new Promise<void>((done, reject) => server.close((err) => (err ? reject(err) : done())));
    env.cleanup();
  }
});

test('Acceptance 10: Formal embed-pre-review executes exact immutable locked rules across v1.0.0 (50k) -> auto-branch 1.0.1 (80k) -> rollback to v1.0.0 and ignores client hasVerifiedInvoice=true', async () => {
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
      { haflowUserId: adminUser.id, e9UserId: '301', e9Workcode: 'W301', e9LoginId: 'shen301', e9UserName: '沈明哲', departmentName: '财务', active: true },
      'test'
    );

    // 1. Import workflow 301
    await fetch(`${baseUrl}/api/e9-workbench/inventory/import`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        sourceMode: 'manifest_import',
        items: [{
          workflowId: '301',
          workflowName: '差旅对公付款申请 #301',
          categoryName: '财务资金',
          formId: '-301',
          isBill: '1',
          fields: [
            { fieldId: 'requestname', fieldName: 'title', fieldLabel: '单据标题', fieldType: 'text', required: true },
            { fieldId: 'field30004', fieldName: 'amount', fieldLabel: '付款金额', fieldType: 'currency', unitHint: 'yuan', required: true },
            { fieldId: 'field30005', fieldName: 'paymentType', fieldLabel: '付款类型', fieldType: 'select', required: true },
          ],
          nodes: [
            { nodeId: 'n_fin', nodeName: '财务审核', nodeType: 'approve', canFillComment: true },
            { nodeId: 'n_arch', nodeName: '归档', nodeType: 'archive', canFillComment: false },
          ],
        }],
      }),
    });

    // 2. Save field mapping & rule threshold = 50,000
    await fetch(`${baseUrl}/api/e9-workbench/workflows/301/field-mapping`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        expectedRevision: await fetchExpectedRevision(baseUrl, '301', adminH, 'mapping'),
        entries: [
          { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'requestname', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
          { semanticKey: 'amount', semanticLabel: '付款金额', physicalFieldId: 'field30004', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
          { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field30005', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
        ],
      }),
    });
    await fetch(`${baseUrl}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        formKind: 'expense_payment',
        expectedRevision: await fetchExpectedRevision(baseUrl, '301', adminH, 'rules'),
        rules: [
          { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', policyRef: '财务内控红线' },
          { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', policyRef: '分级授权表V1', params: { threshold: 50000 } },
        ],
      }),
    });

    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/301/acceptance-cases/generate`, { method: 'POST', headers: adminH })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/301/validation/run`, { method: 'POST', headers: adminH })).status, 200);

    // 3. Freeze & publish v1.0.0
    const fr1 = (await (await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ batchName: 'WF301-v1', workflowIds: ['301'], expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['301'], adminH) }),
    })).json()) as { batch: { id: string; concurrencyToken: string } };
    const pub1 = await fetch(`${baseUrl}/api/e9-workbench/batches/${fr1.batch.id}/publish`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ expectedConcurrencyToken: fr1.batch.concurrencyToken }),
    });
    assert.equal(pub1.status, 200);

    // 4. Formal pre-review on 60,000 yuan payment WITH spoofed hasVerifiedInvoice: true
    const pre1 = (await (await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        title: '对公付款测试单 #301-A',
        sourceSystem: 'weaver_oa_e9',
        processId: '301',
        nodeId: 'n_fin',
        hasVerifiedInvoice: true, // client spoof MUST be ignored!
        formFields: { requestname: '对公付款测试单 #301-A', field30004: 60000, field30005: '含票付款' },
      }),
    })).json()) as {
      bindingMode: string;
      activeProcessVersion: string;
      formValidationReport: { findings: Array<{ code: string; status: string; detail: string }> };
    };
    assert.equal(pre1.bindingMode, 'locked_published');
    assert.equal(pre1.activeProcessVersion, 'v1.0.0');
    const th1 = pre1.formValidationReport.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD');
    assert.equal(th1?.status, 'warning', '60k must trigger 50k threshold warning on v1.0.0');
    assert.match(th1?.detail || '', /分级授权表V1/);
    const inv1 = pre1.formValidationReport.findings.find((f) => f.code === 'PAY_TYPE_INVOICE');
    assert.equal(inv1?.status, 'unverified', 'client hasVerifiedInvoice=true MUST be ignored!');

    // Verify dry-run targetMode='active' matches formal pre-review identically
    const dryActive = (await (await fetch(`${baseUrl}/api/e9-workbench/dry-run`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        workflowId: '301',
        mode: 'synthetic',
        targetMode: 'active',
        rawFields: { amount: 60000, paymentType: '含票付款' },
      }),
    })).json()) as { result: { findings: Array<{ code: string; status: string }> } };
    assert.equal(dryActive.result.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'warning');

    // 5. Edit rule threshold to 80,000 -> auto-branches patch draft 1.0.1 (NO HTTP 409!)
    const editRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        formKind: 'expense_payment',
        expectedRevision: await fetchExpectedRevision(baseUrl, '301', adminH, 'rules'),
        rules: [
          { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', policyRef: '财务内控红线' },
          { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', policyRef: '分级授权表V2', params: { threshold: 80000 } },
        ],
      }),
    });
    assert.equal(editRes.status, 200);
    const editData = (await editRes.json()) as { createdNewVersion: boolean; version: string };
    assert.equal(editData.createdNewVersion, true);
    assert.equal(editData.version, 'v1.0.1');

    // BEFORE publishing 1.0.1, formal pre-review MUST STILL run 1.0.0 (50k -> warning!)
    const preStillV1 = (await (await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        title: '对公付款测试单 #301-DRAFT-CHECK',
        sourceSystem: 'weaver_oa_e9',
        processId: '301',
        nodeId: 'n_fin',
        formFields: { requestname: '对公付款测试单', field30004: 60000, field30005: '含票付款' },
      }),
    })).json()) as { activeProcessVersion: string; formValidationReport: { findings: Array<{ code: string; status: string }> } };
    assert.equal(preStillV1.activeProcessVersion, 'v1.0.0');
    assert.equal(preStillV1.formValidationReport.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'warning');

    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/301/acceptance-cases/generate`, { method: 'POST', headers: adminH })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/301/validation/run`, { method: 'POST', headers: adminH })).status, 200);

    // 6. Freeze & publish 1.0.1 -> 60k now passes threshold!
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/301/acceptance-cases/generate`, { method: 'POST', headers: adminH })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/301/validation/run`, { method: 'POST', headers: adminH })).status, 200);
    const fr2 = (await (await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ batchName: 'WF301-v1.0.1', workflowIds: ['301'], expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['301'], adminH) }),
    })).json()) as { batch: { id: string; concurrencyToken: string } };
    const pub2 = await fetch(`${baseUrl}/api/e9-workbench/batches/${fr2.batch.id}/publish`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ expectedConcurrencyToken: fr2.batch.concurrencyToken }),
    });
    assert.equal(pub2.status, 200);

    const pre2 = (await (await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        title: '对公付款测试单 #301-V2',
        sourceSystem: 'weaver_oa_e9',
        processId: '301',
        nodeId: 'n_fin',
        formFields: { requestname: '对公付款测试单', field30004: 60000, field30005: '含票付款' },
      }),
    })).json()) as { activeProcessVersion: string; formValidationReport: { findings: Array<{ code: string; status: string }> } };
    assert.equal(pre2.activeProcessVersion, 'v1.0.1');
    assert.equal(pre2.formValidationReport.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'pass');

    // 7. Rollback workflow 301 -> restores 1.0.0 -> 60k triggers warning AGAIN!
    const rb = (await (await fetch(`${baseUrl}/api/e9-workbench/workflows/301/rollback`, {
      method: 'POST',
      headers: adminH,
      body: '{}',
    })).json()) as { status: string; binding: { processVersion: string } };
    assert.equal(rb.status, 'restored');
    assert.equal(rb.binding.processVersion, 'v1.0.0');

    const pre3 = (await (await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        title: '对公付款测试单 #301-ROLLBACK',
        sourceSystem: 'weaver_oa_e9',
        processId: '301',
        nodeId: 'n_fin',
        formFields: { requestname: '对公付款测试单', field30004: 60000, field30005: '含票付款' },
      }),
    })).json()) as { activeProcessVersion: string; formValidationReport: { findings: Array<{ code: string; status: string }> } };
    assert.equal(pre3.activeProcessVersion, 'v1.0.0');
    assert.equal(pre3.formValidationReport.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'warning');
  } finally {
    await new Promise<void>((done, reject) => server.close((err) => (err ? reject(err) : done())));
    env.cleanup();
  }
});

test('Acceptance 11 (Round 2 Audit Fixes): wan unit conversion (6 wan -> 60000 yuan), inactive user mapping block, node hiddenFieldIds, canary prior-version retention, publish blockers, live dry-run isolation, paginated discovery & distinct 7 templates', async () => {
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
    const adminUser = env.instance.db.getUsers().find((u) => u.email === 'shen.mz@xinghai.cn')!;
    const memberUser = env.instance.db.getUsers().find((u) => u.email === 'he.sm@xinghai.cn')!;

    env.instance.db.upsertWeaverUserMapping(
      { haflowUserId: adminUser.id, e9UserId: '501', e9Workcode: 'W501', e9LoginId: 'shen501', e9UserName: '沈明哲', departmentName: '高管', active: true },
      'test'
    );
    env.instance.db.upsertWeaverUserMapping(
      { haflowUserId: memberUser.id, e9UserId: '502', e9Workcode: 'W502', e9LoginId: 'he502', e9UserName: '何思敏', departmentName: '产品', active: true },
      'test'
    );

    // 1. Import #301 (active, with node-level hiddenFieldIds), #302 (missing required amount), #303 (disabled in E9)
    await fetch(`${baseUrl}/api/e9-workbench/inventory/import`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        sourceMode: 'manifest_import',
        items: [
          {
            workflowId: '301',
            workflowName: '万元付款流程 #301',
            categoryName: '财务资金',
            formId: '-301',
            isBill: '1',
            e9Status: 'active',
            fields: [
              { fieldId: 'requestname', fieldName: 'title', fieldLabel: '单据标题', fieldType: 'text', required: true },
              { fieldId: 'field30004', fieldName: 'amount', fieldLabel: '付款金额(万元)', fieldType: 'currency', unitHint: 'wan', required: true },
              { fieldId: 'field30005', fieldName: 'paymentType', fieldLabel: '付款类型', fieldType: 'select', required: true },
            ],
            nodes: [
              { nodeId: 'n_cfo', nodeName: '财务总监审批', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] },
              { nodeId: 'n_fin', nodeName: '财务审核', nodeType: 'approve', canFillComment: true, hiddenFieldIds: ['field30005'] },
            ],
          },
          {
            workflowId: '302',
            workflowName: '缺必填字段流程 #302',
            categoryName: '财务资金',
            formId: '-302',
            isBill: '1',
            e9Status: 'active',
          },
          {
            workflowId: '303',
            workflowName: '已停用流程 #303',
            categoryName: '财务资金',
            formId: '-303',
            isBill: '1',
            e9Status: 'disabled',
          },
        ],
      }),
    });

    // Save #301 mapping with unit: 'wan' and 50,000 yuan threshold
    await fetch(`${baseUrl}/api/e9-workbench/workflows/301/field-mapping`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        expectedRevision: await fetchExpectedRevision(baseUrl, '301', adminH, 'mapping'),
        entries: [
          { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'requestname', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
          { semanticKey: 'amount', semanticLabel: '付款金额', physicalFieldId: 'field30004', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'wan', required: true },
          { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field30005', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
        ],
      }),
    });
    await fetch(`${baseUrl}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        formKind: 'expense_payment',
        expectedRevision: await fetchExpectedRevision(baseUrl, '301', adminH, 'rules'),
        rules: [
          { ruleCode: 'PAY_TYPE_INVOICE', name: '发票红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block' },
          { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 50000 } },
        ],
      }),
    });

    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/301/acceptance-cases/generate`, { method: 'POST', headers: adminH })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/301/validation/run`, { method: 'POST', headers: adminH })).status, 200);

    // Publish #301 v1.0.0 globally (no gray scope)
    const fr1 = (await (await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ batchName: 'R2-v1', workflowIds: ['301'], expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['301'], adminH) }),
    })).json()) as { batch: { id: string; concurrencyToken: string; validationSummary: { total: number; passed: number; blocked: number } } };
    assert.equal(fr1.batch.validationSummary.passed, 1);
    assert.equal(fr1.batch.validationSummary.blocked, 0);
    const pub1 = await fetch(`${baseUrl}/api/e9-workbench/batches/${fr1.batch.id}/publish`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ expectedConcurrencyToken: fr1.batch.concurrencyToken }),
    });
    assert.equal(pub1.status, 200);

    // P0-1: Even if caller passes raw amountYuan: 6 alongside formFields.field30004: 6 (unit: 'wan'), server MUST convert to 60,000 yuan!
    const preWan = (await (await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        title: '万元测试单 #301',
        sourceSystem: 'weaver_oa_e9',
        processId: '301',
        nodeId: 'n_fin',
        amountYuan: 6,
        formFields: { requestname: '万元测试单 #301', field30004: 6, field30005: '含票付款' },
      }),
    })).json()) as {
      item: { extractedAmountWan?: number | null };
      formValidationReport: { findings: Array<{ code: string; status: string; detail: string }> };
    };
    const thWan = preWan.formValidationReport.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD');
    assert.equal(thWan?.status, 'warning', '6 wan MUST be converted to 60,000 yuan and exceed 50,000 threshold');
    assert.match(thWan?.detail || '', /60000(?:\.00)? 元/);
    assert.equal(preWan.item.extractedAmountWan, 6);

    // P0-2a: Node-level hiddenFieldIds ['field30005'] MUST be stripped from allowedFieldReadPlan
    const manNode = (await (await fetch(`${baseUrl}/api/e9-workbench/runtime/resolve-manifest`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ workflowId: '301', nodeId: 'n_fin' }),
    })).json()) as { allowed: boolean; allowedFieldReadPlan: Array<{ physicalFieldId: string }> };
    assert.equal(manNode.allowed, true);
    assert.ok(manNode.allowedFieldReadPlan.some((f) => f.physicalFieldId === 'field30004'));
    assert.equal(manNode.allowedFieldReadPlan.some((f) => f.physicalFieldId === 'field30005'), false, 'node-hidden field30005 must NOT be disclosed');

    // P0-2b: Canary upgrade v1.0.1 (80k) restricted to adminUser -> memberUser MUST retain v1.0.0 (50k warning)!
    await fetch(`${baseUrl}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        formKind: 'expense_payment',
        expectedRevision: await fetchExpectedRevision(baseUrl, '301', adminH, 'rules'),
        rules: [
          { ruleCode: 'PAY_TYPE_INVOICE', name: '发票红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block' },
          { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 80000 } },
        ],
      }),
    });
    // Changing threshold to 80000 invalidates previous validation -> stale freeze blocked (422)
    const staleFr2 = await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ batchName: 'R2-v1.0.1-stale', workflowIds: ['301'], expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['301'], adminH), grayScope: { userIds: [adminUser.id] } }),
    });
    assert.equal(staleFr2.status, 422);
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/301/acceptance-cases/generate`, { method: 'POST', headers: adminH })).status, 200);
    const valFr2 = (await (await fetch(`${baseUrl}/api/e9-workbench/workflows/301/validation/run`, { method: 'POST', headers: adminH })).json()) as {
      run: { overallGateStatus: string };
    };
    assert.equal(valFr2.run.overallGateStatus, 'passed');

    const fr2Res = await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ batchName: 'R2-v1.0.1-canary', workflowIds: ['301'], expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['301'], adminH), grayScope: { userIds: [adminUser.id] } }),
    });
    assert.equal(fr2Res.status, 200);
    const fr2 = (await fr2Res.json()) as { batch: { id: string; concurrencyToken: string } };
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/batches/${fr2.batch.id}/publish`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ expectedConcurrencyToken: fr2.batch.concurrencyToken }),
    })).status, 200);

    const adminV2 = (await (await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        title: '灰度用户单据',
        sourceSystem: 'weaver_oa_e9',
        processId: '301',
        nodeId: 'n_fin',
        formFields: { requestname: '灰度用户单据', field30004: 6 },
      }),
    })).json()) as { activeProcessVersion: string; formValidationReport: { findings: Array<{ code: string; status: string }> } };
    assert.equal(adminV2.activeProcessVersion, 'v1.0.1');
    assert.equal(adminV2.formValidationReport.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'pass');

    const memberV1 = (await (await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: memberH,
      body: JSON.stringify({
        title: '非灰度用户单据',
        sourceSystem: 'weaver_oa_e9',
        processId: '301',
        nodeId: 'n_fin',
        formFields: { requestname: '非灰度用户单据', field30004: 6 },
      }),
    })).json()) as { bindingMode: string; activeProcessVersion: string; formValidationReport: { findings: Array<{ code: string; status: string }> } };
    assert.equal(memberV1.bindingMode, 'locked_published', 'non-gray user must retain prior stable version instead of gray_excluded');
    assert.equal(memberV1.activeProcessVersion, 'v1.0.0');
    assert.equal(memberV1.formValidationReport.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'warning');

    // P0-2c: Deactivating member's E9 mapping (active: false) MUST immediately block field-read plan & comment fill-back!
    env.instance.db.upsertWeaverUserMapping(
      { haflowUserId: memberUser.id, e9UserId: '502', e9Workcode: 'W502', e9LoginId: 'he502', e9UserName: '何思敏', departmentName: '产品', active: false },
      'test'
    );
    const manDeact = (await (await fetch(`${baseUrl}/api/e9-workbench/runtime/resolve-manifest`, {
      method: 'POST',
      headers: memberH,
      body: JSON.stringify({ workflowId: '301', nodeId: 'n_fin' }),
    })).json()) as { allowed: boolean; bindingMode: string; commentWritable: boolean; allowedFieldReadPlan: unknown[] };
    assert.equal(manDeact.allowed, false, 'deactivated mapping MUST be blocked');
    assert.equal(manDeact.bindingMode, 'blocked');
    assert.equal(manDeact.commentWritable, false);
    assert.equal(manDeact.allowedFieldReadPlan.length, 0);

    // P0-3a: Missing required field (#302) MUST block freeze (total=1, passed=0, blocked=1) AND reject publish with 422!
    await fetch(`${baseUrl}/api/e9-workbench/workflows/302/field-mapping`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        expectedRevision: await fetchExpectedRevision(baseUrl, '302', adminH, 'mapping'),
        entries: [
          { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'requestname', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
          { semanticKey: 'amount', semanticLabel: '付款金额', physicalFieldId: '', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
        ],
      }),
    });
    const fr302Res = await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ batchName: 'Blocked-302', workflowIds: ['302'], expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['302'], adminH) }),
    });
    assert.equal(fr302Res.status, 422);
    const fr302 = (await fr302Res.json()) as { code?: string; blockingReport?: { total: number; passed: number; blocked: number } };
    assert.equal(fr302.code, 'BATCH_FREEZE_BLOCKED');
    assert.equal(fr302.blockingReport?.total, 1);
    assert.equal(fr302.blockingReport?.passed, 0, 'missing required amount must NOT count as passed');
    assert.equal(fr302.blockingReport?.blocked, 1);
    assert.equal(
      (env.instance.db.db.prepare("SELECT COUNT(*) AS c FROM e9_workflow_batches WHERE batch_name = 'Blocked-302'").get() as { c: number }).c,
      0,
      'blocked freeze must NOT persist a frozen batch'
    );

    // P0-3b: Disabled E9 workflow (#303) MUST block freeze with 422 and create 0 frozen batches!
    await fetch(`${baseUrl}/api/e9-workbench/workflows/303/field-mapping`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        expectedRevision: await fetchExpectedRevision(baseUrl, '303', adminH, 'mapping'),
        entries: [
          { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'requestname', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
          { semanticKey: 'amount', semanticLabel: '付款金额', physicalFieldId: 'field303', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
        ],
      }),
    });
    const fr303Res = await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ batchName: 'Blocked-303', workflowIds: ['303'], expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['303'], adminH) }),
    });
    assert.equal(fr303Res.status, 422);
    const fr303 = (await fr303Res.json()) as { code?: string; blockingReport?: { total: number; passed: number; blocked: number } };
    assert.equal(fr303.code, 'BATCH_FREEZE_BLOCKED');
    assert.equal(fr303.blockingReport?.passed, 0, 'disabled workflow must NOT count as passed');
    assert.equal(fr303.blockingReport?.blocked, 1);
    assert.equal(
      (env.instance.db.db.prepare("SELECT COUNT(*) AS c FROM e9_workflow_batches WHERE batch_name = 'Blocked-303'").get() as { c: number }).c,
      0,
      'disabled workflow freeze must NOT persist a frozen batch'
    );

    // P0-4 & Discovery Pagination: Direct E9WorkbenchService check with stubbed WeaverOaService
    const ca = new ConfigAssetService(env.instance.db, env.instance.security, { isLlmConfigured: () => false });
    const stubPages: Record<number, Array<{ workflowId: string; workflowName: string; requestId: string }>> = {
      1: Array.from({ length: 50 }, (_, i) => ({ workflowId: `D_${i + 1}`, workflowName: `分页流程-${i + 1}`, requestId: `R_${i + 1}` })),
      2: Array.from({ length: 10 }, (_, i) => ({ workflowId: `D_${51 + i}`, workflowName: `分页流程-${51 + i}`, requestId: `R_${51 + i}` })),
    };
    const stubWeaver = {
      getPublicConfigResponse: () => ({ envStatus: { restApiReady: true } }),
      pullWorkflowListByCategory: async (args: { category: string; pageNo: number }) => ({
        mode: 'live_http' as const,
        items: args.category === 'todo' ? (stubPages[args.pageNo] || []) : [],
      }),
      getWorkflowRequest: async () => ({
        ok: true,
        workflow: {
          workflowId: '301',
          formId: '-301',
          isBill: '1',
          mainTableFields: [{ fieldName: 'field30004', fieldLabel: '本次付款金额', fieldValue: '6' }],
        },
      }),
    };
    const wbDirect = new E9WorkbenchService(env.instance.db, env.instance.security, ca, {
      isLlmConfigured: () => false,
      getWeaverOaService: () => stubWeaver as never,
    });
    const adminAuth = { user: adminUser, permissions: ['org:manage', 'connector:manage'] } as never;

    // Paginated discovery finds 60 distinct workflows across 2 pages!
    const disc = await wbDirect.discoverAuthorizedWorkflows(adminAuth);
    assert.equal(disc.discovered, true);
    assert.match(disc.message, /2 页/);
    assert.ok(disc.importedCount >= 60);

    // Live dry-run strictly uses live E9 amount (6 wan = 60,000 yuan) and ignores manual rawFields (10,000)!
    const liveRes = await wbDirect.runDryRun({
      auth: adminAuth,
      workflowId: '301',
      mode: 'live_e9_readonly',
      targetMode: 'active',
      requestId: '90001',
      rawFields: { amount: 1, currentPaymentYuan: 10000 },
    });
    const liveTh = liveRes.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD');
    assert.equal(liveTh?.status, 'pass', 'live E9 6 wan (60,000) vs active v1.0.1 (80,000) passes cleanly with live value');
    assert.match(liveTh?.detail || '', /60000(?:\.00)? 元/, 'must use live E9 value (60000), NEVER manual override (10000)!');

    // Verify all 7 templates have distinct ruleCode sets!
    const allTpls = wbDirect.getWorkflowTemplateLibrary();
    assert.equal(allTpls.length, 7);
    const sigs = new Set<string>();
    for (const tpl of allTpls) {
      const targetWf = `TPL_${tpl.id}`;
      wbDirect.importWorkflowManifest({
        sourceMode: 'manifest_import',
        items: [{ workflowId: targetWf, workflowName: tpl.name, categoryName: tpl.category, e9Status: 'active' }],
        actor: { id: adminUser.id, name: adminUser.name },
      });
      wbDirect.applyTemplateToWorkflows({
        workflowIds: [targetWf],
        templateId: tpl.id,
        expectedRevisions: { [targetWf]: { expectAbsent: true } },
        actor: { id: adminUser.id, name: adminUser.name },
      });
      const ruleAsset = ca.getAssetByKey('default', 'rule_bundle', `e9.rules.${targetWf}`);
      const codes = (((ruleAsset?.content || {}) as { rules?: Array<{ ruleCode: string }> }).rules || []).map((r) => r.ruleCode).sort().join(',');
      sigs.add(codes);
    }
    assert.equal(sigs.size, 7, 'all 7 templates must produce distinct, domain-authentic rule sets');
  } finally {
    await new Promise<void>((done, reject) => server.close((err) => (err ? reject(err) : done())));
    env.cleanup();
  }
});

test('Acceptance 12 (Round 3 Audit Regression): P0-1 contract-vs-invoice, P0-2 hidden/unmapped dry-run isolation, P0-3 stale batch 409, P1-1 300-workflow incremental discovery, P1-2 dry-run/pre-review parity', async () => {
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
      { haflowUserId: adminUser.id, e9UserId: '501', e9Workcode: 'W501', e9LoginId: 'shen501', e9UserName: '沈明哲', departmentName: '财务', active: true },
      'test'
    );
    const ca = new ConfigAssetService(env.instance.db, env.instance.security, { isLlmConfigured: () => false });
    const adminAuth = { user: adminUser, permissions: ['org:manage', 'connector:manage'] } as never;

    // === P0-1: Purchase contract MUST NOT pass invoice verification regardless of field label or filename ===
    const contractText = '采购合同。乙方须在付款前出具增值税发票。';
    const wbBasic = new E9WorkbenchService(env.instance.db, env.instance.security, ca, { isLlmConfigured: () => false });
    for (const [label, cat] of [
      ['合同附件', 'contract'],
      ['合同及发票', 'invoice'],
      ['发票附件', 'invoice'],
    ] as const) {
      const att = await wbBasic.verifyAttachmentBufferOrLive({
        auth: adminAuth,
        requestId: 'R-CONTRACT',
        fileId: `F-${cat}-${label}`,
        fileIdKind: 'imagefileid',
        fileName: '采购合同.txt',
        fieldId: label,
        category: cat,
        boundFileIdsForRequest: [`F-${cat}-${label}`],
        simulatedPayload: { contentType: 'text/plain', buffer: Buffer.from(contractText) },
      });
      assert.equal(att.status, 'verified_text');
      assert.equal(att.documentKind, 'contract_like', `field=${label} must detect contract_like`);
      assert.equal(wbBasic.hasVerifiedInvoiceFromAttachments([att]), false, `field=${label} MUST NOT pass invoice check`);
      assert.equal(wbBasic.resolveVerifiedInvoiceStatus([att]), undefined, `field=${label} MUST stay unverified`);
    }

    // Authentic structured VAT invoice DOES pass
    const realInv = await wbBasic.verifyAttachmentBufferOrLive({
      auth: adminAuth,
      requestId: 'R-INV-OK',
      fileId: 'F-REAL-INV',
      fileIdKind: 'imagefileid',
      fileName: '电子发票.txt',
      fieldId: '发票附件',
      category: 'invoice',
      boundFileIdsForRequest: ['F-REAL-INV'],
      simulatedPayload: {
        contentType: 'text/plain',
        buffer: Buffer.from('增值税电子普通发票\n发票号码：24312000000999888777\n开票日期：2026年12月24日\n购买方：星海科技\n价税合计：￥60000.00\n纳税人识别号：91310000MA1FL0000X'),
      },
    });
    assert.equal(realInv.documentKind, 'verified_invoice');
    assert.equal(wbBasic.hasVerifiedInvoiceFromAttachments([realInv]), true);
    assert.equal(wbBasic.resolveVerifiedInvoiceStatus([realInv]), true);

    // Client-supplied spoofed documentKind='verified_invoice' in dry-run MUST be rejected
    const spoofedDry = await wbBasic.runDryRun({
      auth: adminAuth,
      workflowId: '404_NO_SUCH',
      mode: 'synthetic',
      rawFields: { paymentType: '含票付款' },
      attachments: [{
        fileId: 'F-SPOOF',
        fileIdKind: 'imagefileid',
        fileName: '采购合同.txt',
        fieldId: '发票附件',
        category: 'invoice',
        documentKind: 'verified_invoice',
        invoiceEvidenceFields: ['invoiceNumber', 'issueDate'],
        status: 'verified_text',
        snippet: contractText,
        reason: 'spoofed',
        boundToRequestId: 'R-1',
        verifiedAt: new Date().toISOString(),
      }],
    });
    assert.equal(wbBasic.hasVerifiedInvoiceFromAttachments(spoofedDry.attachments), false);
    assert.match(spoofedDry.diff.evidenceSummary, /已识别发票结构：否/);

    // === P0-2 & P1-2: Unified field auth + mapping across formal pre-review & live dry-run ===
    wbBasic.importWorkflowManifest({
      sourceMode: 'authorized_api',
      items: [{
        workflowId: '502',
        workflowName: '付款流程502',
        categoryName: '财务资金',
        formId: '-502',
        isBill: '1',
        e9Status: 'active',
        fields: [
          { fieldId: 'field001', fieldName: 'field001', fieldLabel: '单据标题', fieldType: 'text' },
          { fieldId: 'field002', fieldName: 'field002', fieldLabel: '本次付款金额', fieldType: 'currency' },
          { fieldId: 'field003', fieldName: 'field003', fieldLabel: '付款类型', fieldType: 'select' },
          { fieldId: 'field009', fieldName: 'field009', fieldLabel: '内部敏感备注', fieldType: 'text' },
        ],
        nodes: [
          { nodeId: 'n_fin', nodeName: '财务审核', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] },
          { nodeId: 'n_secret', nodeName: '隐藏金额节点', nodeType: 'approve', canFillComment: false, hiddenFieldIds: ['field002'] },
        ],
      }],
      actor: { id: adminUser.id, name: adminUser.name },
    });

    await fetch(`${baseUrl}/api/e9-workbench/workflows/502/field-mapping`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        expectedRevision: await fetchExpectedRevision(baseUrl, '502', adminH, 'mapping'),
        entries: [
          { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'field001', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
          { semanticKey: 'amount', semanticLabel: '本次付款金额', physicalFieldId: 'field002', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
          { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field003', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
        ],
      }),
    });
    const saveRules = async (threshold: number) => {
      await fetch(`${baseUrl}/api/e9-workbench/workflows/502/rules`, {
        method: 'POST',
        headers: adminH,
        body: JSON.stringify({
          formKind: 'expense_payment',
          expectedRevision: await fetchExpectedRevision(baseUrl, '502', adminH, 'rules'),
          rules: [
            { ruleCode: 'PAY_TYPE_INVOICE', name: '发票红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block' },
            { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold } },
          ],
        }),
      });
    };
    const freeze = async (name: string) => {
      assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/502/acceptance-cases/generate`, { method: 'POST', headers: adminH })).status, 200);
      assert.equal((await fetch(`${baseUrl}/api/e9-workbench/workflows/502/validation/run`, { method: 'POST', headers: adminH })).status, 200);
      return (await (await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
        method: 'POST',
        headers: adminH,
        body: JSON.stringify({ batchName: name, workflowIds: ['502'], expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['502'], adminH) }),
      })).json()) as { batch: { id: string; concurrencyToken: string } };
    };

    // Publish V1 (50k)
    await saveRules(50000);
    const b1 = await freeze('Batch-V1-50k');
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/batches/${b1.batch.id}/publish`, {
      method: 'POST', headers: adminH, body: JSON.stringify({ expectedConcurrencyToken: b1.batch.concurrencyToken }),
    })).status, 200);

    // P0-2: Live dry-run on n_secret MUST strip hidden field002 AND unmapped field009 everywhere (output + DB!)
    let stubNodeId = 'n_secret';
    const stubLive502 = {
      getPublicConfigResponse: () => ({ envStatus: { restApiReady: true } }),
      getWorkflowRequest: async () => ({
        ok: true,
        workflow: {
          workflowId: '502',
          formId: '-502',
          isBill: '1',
          currentNodeId: stubNodeId,
          mainTableFields: [
            { fieldName: 'field001', fieldLabel: '单据标题', fieldValue: '模拟付款单' },
            { fieldName: 'field002', fieldLabel: '本次付款金额', fieldValue: '60000' },
            { fieldName: 'field003', fieldLabel: '付款类型', fieldValue: '含票付款' },
            { fieldName: 'field009', fieldLabel: '内部敏感备注', fieldValue: 'unmapped-test' },
          ],
        },
      }),
    };
    const wbLive = new E9WorkbenchService(env.instance.db, env.instance.security, ca, {
      isLlmConfigured: () => false,
      getWeaverOaService: () => stubLive502 as never,
    });

    stubNodeId = 'n_secret';
    const hiddenDry = await wbLive.runDryRun({
      auth: adminAuth,
      workflowId: '502',
      mode: 'live_e9_readonly',
      targetMode: 'active',
      nodeId: 'n_secret',
      requestId: 'REQ-502',
      rawFields: {},
    });
    assert.equal('field002' in hiddenDry.normalizedFields, false, 'hidden field002 must not appear in normalizedFields');
    assert.equal('amount' in hiddenDry.normalizedFields, false, 'semantic amount mapped to hidden field002 must not leak');
    assert.equal('field009' in hiddenDry.normalizedFields, false, 'unmapped field009 must not appear in normalizedFields');
    assert.ok(hiddenDry.strippedHiddenFields?.includes('field002'));
    assert.ok(hiddenDry.strippedUnauthorizedFields?.includes('field009'));
    const persistedJson = JSON.stringify(wbLive.listDryRuns('502').find((r) => r.id === hiddenDry.id));
    assert.equal(persistedJson.includes('60000'), false, 'hidden value 60000 must not be persisted in dry-run record');
    assert.equal(persistedJson.includes('unmapped-test'), false, 'unauthorized value must not be persisted in dry-run record');

    // P1-2: Same request/identity/node(n_fin)/active version -> IDENTICAL result in dry-run & formal pre-review!
    stubNodeId = 'n_fin';
    const visibleDry = await wbLive.runDryRun({
      auth: adminAuth,
      workflowId: '502',
      mode: 'live_e9_readonly',
      targetMode: 'active',
      nodeId: 'n_fin',
      requestId: 'REQ-502',
      rawFields: {},
    });
    const formalPre = (await (await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        title: '模拟付款单',
        sourceSystem: 'weaver_oa_e9',
        processId: '502',
        nodeId: 'n_fin',
        formFields: { field001: '模拟付款单', field002: '60000', field003: '含票付款', field009: 'unmapped-test' },
      }),
    })).json()) as { formValidationReport: { overallStatus: string; findings: Array<{ code: string; status: string; detail: string }> } };
    const dryTh = visibleDry.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD');
    const preTh = formalPre.formValidationReport.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD');
    assert.equal(dryTh?.status, 'warning', 'live dry-run must map field002 -> amount=60000 and trigger 50k warning');
    assert.equal(preTh?.status, 'warning');
    assert.equal(visibleDry.overallStatus, formalPre.formValidationReport.overallStatus);
    assert.match(dryTh?.detail || '', /60000(?:\.00)? 元/);
    assert.match(preTh?.detail || '', /60000(?:\.00)? 元/);
    assert.equal('field009' in visibleDry.normalizedFields, false);

    // === P0-3: Stale frozen batch V2 MUST NOT overwrite newer published V3 (HTTP 409) ===
    await saveRules(80000);
    const b2 = await freeze('Batch-V2-80k-STALE'); // frozen against V1, NOT published yet!
    await saveRules(40000);
    const b3 = await freeze('Batch-V3-40k-NEW');
    assert.equal((await fetch(`${baseUrl}/api/e9-workbench/batches/${b3.batch.id}/publish`, {
      method: 'POST', headers: adminH, body: JSON.stringify({ expectedConcurrencyToken: b3.batch.concurrencyToken }),
    })).status, 200);

    // Verify V3 (40k) is live
    const preV3 = (await (await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        title: 'V3校验单', sourceSystem: 'weaver_oa_e9', processId: '502', nodeId: 'n_fin',
        formFields: { field001: 'V3校验单', field002: '60000', field003: '含票付款' },
      }),
    })).json()) as { formValidationReport: { findings: Array<{ code: string; status: string; detail: string }> } };
    assert.equal(preV3.formValidationReport.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'warning');
    assert.match(preV3.formValidationReport.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.detail || '', /40000(?:\.00)? 元/);

    // Attempt to publish stale V2 -> MUST return 409 BATCH_STALE_CONFLICT!
    const stalePubRes = await fetch(`${baseUrl}/api/e9-workbench/batches/${b2.batch.id}/publish`, {
      method: 'POST', headers: adminH, body: JSON.stringify({ expectedConcurrencyToken: b2.batch.concurrencyToken }),
    });
    assert.equal(stalePubRes.status, 409, 'stale frozen batch V2 MUST NOT overwrite newer published V3');
    const staleBody = (await stalePubRes.json()) as { code?: string };
    assert.equal(staleBody.code, 'BATCH_STALE_CONFLICT');

    // Verify V3 (40k) remained active untouched!
    const preStillV3 = (await (await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({
        title: 'V3保持单', sourceSystem: 'weaver_oa_e9', processId: '502', nodeId: 'n_fin',
        formFields: { field001: 'V3保持单', field002: '60000', field003: '含票付款' },
      }),
    })).json()) as { formValidationReport: { findings: Array<{ code: string; status: string; detail: string }> } };
    assert.equal(preStillV3.formValidationReport.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'warning');
    assert.match(preStillV3.formValidationReport.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.detail || '', /40000(?:\.00)? 元/);

    // === P1-1: 300 workflows discovered & incrementally enriched across pages (NO 10-item cap!) ===
    const all300 = Array.from({ length: 300 }, (_, i) => ({
      workflowId: `WF300_${String(i + 1).padStart(3, '0')}`,
      workflowName: `企业测试流程-${i + 1}`,
      requestId: `REQ300_${String(i + 1).padStart(3, '0')}`,
    }));
    const fetchedReqIds = new Set<string>();
    const stub300 = {
      getPublicConfigResponse: () => ({ envStatus: { restApiReady: true } }),
      pullWorkflowListByCategory: async (args: { category: string; pageNo: number; pageSize: number }) => {
        if (args.category !== 'todo') return { mode: 'live_http' as const, items: [] };
        const start = (args.pageNo - 1) * args.pageSize;
        return { mode: 'live_http' as const, items: all300.slice(start, start + args.pageSize) };
      },
      getWorkflowRequest: async (args: { requestId: string }) => {
        fetchedReqIds.add(args.requestId);
        return {
          ok: true,
          workflow: {
            workflowId: args.requestId.replace('REQ300_', 'WF300_'),
            formId: '-900',
            isBill: '1',
            mainTableFields: [
              { fieldName: 'field9001', fieldLabel: '本次付款金额', fieldValue: '100' },
              { fieldName: 'field9002', fieldLabel: '付款类型', fieldValue: '含票付款' },
            ],
          },
        };
      },
    };
    const wb300 = new E9WorkbenchService(env.instance.db, env.instance.security, ca, {
      isLlmConfigured: () => false,
      getWeaverOaService: () => stub300 as never,
    });

    // Incremental forward progress when capped (10 -> 20)
    const scanStep1 = await wb300.discoverAuthorizedWorkflows(adminAuth, { maxEnrichPerScan: 10 });
    assert.equal(scanStep1.totalDiscovered, 300);
    assert.equal(scanStep1.enrichedCount, 10);
    assert.equal(scanStep1.newlyEnrichedCount, 10);
    assert.equal(scanStep1.missingSchemaCount, 290);

    const scanStep2 = await wb300.discoverAuthorizedWorkflows(adminAuth, { maxEnrichPerScan: 10 });
    assert.equal(scanStep2.enrichedCount, 20, 'second scan must advance to next 10 un-enriched workflows');
    assert.equal(scanStep2.newlyEnrichedCount, 10);
    assert.equal(scanStep2.missingSchemaCount, 280);

    // Full default scan finishes all remaining 280 -> 300/300 enriched!
    const scanFull = await wb300.discoverAuthorizedWorkflows(adminAuth);
    assert.equal(scanFull.enrichedCount, 300);
    assert.equal(scanFull.newlyEnrichedCount, 280);
    assert.equal(scanFull.missingSchemaCount, 0);
    assert.equal(fetchedReqIds.size, 300);

    // Re-running after 300/300 makes zero redundant getWorkflowRequest calls
    fetchedReqIds.clear();
    const scanRepeat = await wb300.discoverAuthorizedWorkflows(adminAuth);
    assert.equal(scanRepeat.enrichedCount, 300);
    assert.equal(scanRepeat.newlyEnrichedCount, 0);
    assert.equal(fetchedReqIds.size, 0);
  } finally {
    await new Promise<void>((done, reject) => server.close((err) => (err ? reject(err) : done())));
    env.cleanup();
  }
});
