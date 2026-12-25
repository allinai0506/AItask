import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import type { ConfigAsset, ConfigPackageBundle, ConfigValidationRun } from '../src/types/domain';

/**
 * Simulated Weaver E9 end-to-end acceptance suite (NOT a live E9 tenant):
 * Customer A -> abstract/sanitize/export package -> import to Customer B
 * -> rebind E9 physical fields & thresholds -> 5-layer validate -> compare verdicts
 * -> E9 schema drift detection & Fail-Closed rule blocking -> 3-way template upgrade
 * -> conflict resolution -> non-destructive rollback.
 */
const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

async function withServer(fn: (baseUrl: string) => Promise<void>): Promise<void> {
  const ctx = createHAFlowApp({ dbPath: ':memory:' });
  const server = http.createServer(ctx.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.db.close();
  }
}

async function loginAdmin(baseUrl: string): Promise<string> {
  const resp = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: 'shen.mz@xinghai.cn', password: DEMO_PASSWORD }),
  });
  assert.equal(resp.status, 200);
  const data = (await resp.json()) as { token: string };
  return data.token;
}

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  path: string,
  opts: { method?: string; token: string; body?: unknown }
): Promise<{ status: number; data: T }> {
  const resp = await fetch(`${baseUrl}${path}`, {
    method: opts.method || 'GET',
    headers: {
      Authorization: `Bearer ${opts.token}`,
      ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  return { status: resp.status, data: (await resp.json()) as T };
}

test('Weaver E9 Cross-Customer Acceptance (Simulated E9 Contract): Customer A -> Package -> Customer B -> Drift -> Upgrade -> Rollback', async () => {
  await withServer(async (baseUrl) => {
    const token = await loginAdmin(baseUrl);

    // ---- Step 1: Build Customer A assets (apply_amount, threshold 5000, policy A) ----
    const custASchema = {
      system: 'weaver_oa_e9',
      formId: '-101',
      fields: [
        { fieldName: 'requestname', type: 'string', required: true, permission: 'edit' },
        { fieldName: 'apply_amount', type: 'number', required: true, permission: 'view' },
        { fieldName: 'contract_total_a', type: 'number', required: true, permission: 'view' },
        { fieldName: 'has_contract_a', type: 'boolean', required: true, permission: 'view' },
      ],
    };

    const custAFm = (await apiJson<ConfigAsset>(baseUrl, '/api/config-assets', {
      method: 'POST',
      token,
      body: {
        assetType: 'field_mapping',
        assetKey: 'e9-pay-fm-a',
        name: '客户 A 费用付款字段映射',
        tenantKey: 'customer-a',
        scopeTier: 'customer_specific',
        compatibility: { system: 'weaver_oa_e9', minSystemVersion: 'E9-1906' },
        content: {
          schemaVersion: '1.0',
          system: 'weaver_oa_e9',
          formId: '-101',
          formKind: 'expense_payment',
          fieldMap: {
            title: 'requestname',
            amount: 'apply_amount',
            contractAmountYuan: 'contract_total_a',
            hasContract: 'has_contract_a',
          },
          fieldSpecs: {
            amount: { type: 'number', required: true, permission: 'view' },
            contractAmountYuan: { type: 'number', required: true, permission: 'view' },
            hasContract: { type: 'boolean', required: true, permission: 'view' },
          },
          metadata: { appSecret: 'customer-a-secret-should-strip' }, // simulates customer secret
        },
      },
    })).data;

    const custARule = (await apiJson<ConfigAsset>(baseUrl, '/api/config-assets', {
      method: 'POST',
      token,
      body: {
        assetType: 'rule_bundle',
        assetKey: 'e9-pay-rules-a',
        name: '客户 A 费用付款规则包',
        tenantKey: 'customer-a',
        scopeTier: 'customer_specific',
        content: {
          schemaVersion: '1.0',
          formKind: 'expense_payment',
          conflictPolicy: 'fail_closed',
          rules: [
            { ruleCode: 'PAY_CONTRACT_CAP', requiredFields: ['hasContract', 'contractAmountYuan', 'amount'] },
            { ruleCode: 'PARAM_APPROVAL_THRESHOLD', requiredFields: ['amount'], params: { threshold: 5000 } },
          ],
        },
      },
    })).data;

    const custAProc = (await apiJson<ConfigAsset>(baseUrl, '/api/config-assets', {
      method: 'POST',
      token,
      body: {
        assetType: 'process_config',
        assetKey: 'e9-pay-proc-a',
        name: '客户 A 费用付款流程配置',
        tenantKey: 'customer-a',
        scopeTier: 'customer_specific',
        content: {
          schemaVersion: '1.0',
          system: 'weaver_oa_e9',
          formId: '-101',
          formKind: 'expense_payment',
          thresholds: { approvalThresholdYuan: 5000 },
          policyRef: '客户A费用报销制度 V2026',
          enabledRules: ['PAY_CONTRACT_CAP', 'PARAM_APPROVAL_THRESHOLD'],
        },
      },
    })).data;

    await apiJson(baseUrl, `/api/config-assets/${custARule.assetId}/dependencies`, {
      method: 'POST',
      token,
      body: { toAssetId: custAFm.assetId, dependencyKind: 'field_mapping', required: true },
    });
    await apiJson(baseUrl, `/api/config-assets/${custAProc.assetId}/dependencies`, {
      method: 'POST',
      token,
      body: { toAssetId: custAFm.assetId, dependencyKind: 'field_mapping', required: true },
    });
    await apiJson(baseUrl, `/api/config-assets/${custAProc.assetId}/dependencies`, {
      method: 'POST',
      token,
      body: { toAssetId: custARule.assetId, dependencyKind: 'rule_source', required: true },
    });

    // ---- Step 2: Secret-bearing Customer A mapping cannot be exported raw ----
    const blockedExport = await apiJson<{ code?: string }>(baseUrl, '/api/config-assets/packages/export', {
      method: 'POST',
      token,
      body: { packageKey: 'raw-a', name: '客户A未脱敏包', rootAssetIds: [custAProc.assetId] },
    });
    assert.equal(blockedExport.status, 422);
    assert.equal(blockedExport.data.code, 'SECRET_IN_EXPORT');

    // ---- Step 3: Abstract Customer A assets into sanitized parameterized templates ----
    const fmTplRes = await apiJson<{ template: ConfigAsset; removedSecretPaths: string[] }>(
      baseUrl,
      `/api/config-assets/${custAFm.assetId}/as-template`,
      {
        method: 'POST',
        token,
        body: {
          templateKey: 'e9-pay-fm-reusable',
          templateName: '泛微 E9 付款字段映射复用模板',
          parameterizePaths: [
            { contentPath: 'formId', paramKey: 'e9_form_id', label: 'E9 表单ID', type: 'string' },
            { contentPath: 'fieldMap.amount', paramKey: 'amount_field', label: '付款金额字段', type: 'field' },
            { contentPath: 'fieldMap.contractAmountYuan', paramKey: 'contract_amount_field', label: '合同总额字段', type: 'field' },
            { contentPath: 'fieldMap.hasContract', paramKey: 'has_contract_field', label: '是否有合同字段', type: 'field' },
          ],
        },
      }
    );
    assert.equal(fmTplRes.status, 201);
    assert.ok(fmTplRes.data.removedSecretPaths.some((p) => p.includes('appSecret')));
    const fmTpl = fmTplRes.data.template;

    const ruleTpl = (await apiJson<{ template: ConfigAsset }>(
      baseUrl,
      `/api/config-assets/${custARule.assetId}/as-template`,
      {
        method: 'POST',
        token,
        body: {
          templateKey: 'e9-pay-rules-reusable',
          templateName: '泛微 E9 付款规则包复用模板',
        },
      }
    )).data.template;

    const procTpl = (await apiJson<{ template: ConfigAsset }>(
      baseUrl,
      `/api/config-assets/${custAProc.assetId}/as-template`,
      {
        method: 'POST',
        token,
        body: {
          templateKey: 'e9-pay-proc-reusable',
          templateName: '泛微 E9 付款流程复用模板',
          parameterizePaths: [
            { contentPath: 'formId', paramKey: 'e9_form_id', label: 'E9 表单ID', type: 'string' },
            { contentPath: 'thresholds.approvalThresholdYuan', paramKey: 'approval_threshold_yuan', label: '审批阈值（元）', type: 'number' },
            { contentPath: 'policyRef', paramKey: 'policy_ref', label: '客户制度名称', type: 'policy_ref' },
          ],
        },
      }
    )).data.template;

    await apiJson(baseUrl, `/api/config-assets/${ruleTpl.assetId}/dependencies`, {
      method: 'POST',
      token,
      body: { toAssetId: fmTpl.assetId, dependencyKind: 'field_mapping', required: true },
    });
    await apiJson(baseUrl, `/api/config-assets/${procTpl.assetId}/dependencies`, {
      method: 'POST',
      token,
      body: { toAssetId: fmTpl.assetId, dependencyKind: 'field_mapping', required: true },
    });
    await apiJson(baseUrl, `/api/config-assets/${procTpl.assetId}/dependencies`, {
      method: 'POST',
      token,
      body: { toAssetId: ruleTpl.assetId, dependencyKind: 'rule_source', required: true },
    });

    // ---- Step 4: Export sanitized reusable package ----
    const exportRes = await apiJson<ConfigPackageBundle>(baseUrl, '/api/config-assets/packages/export', {
      method: 'POST',
      token,
      body: {
        packageKey: 'e9-pay-reusable-kit',
        name: '泛微 E9 费用付款复用包（脱敏）',
        version: 'v1.0.0',
        rootAssetIds: [procTpl.assetId],
        mode: 'with_dependencies',
      },
    });
    assert.equal(exportRes.status, 201);
    const bundle = exportRes.data;
    assert.equal(bundle.assets.length, 3);
    assert.equal(JSON.stringify(bundle).includes('customer-a-secret-should-strip'), false);

    // ---- Step 5: Import preview into Customer B (total_amount, threshold 10000, policy B) ----
    const custBBindings = {
      e9_form_id: '-202',
      amount_field: 'total_amount',
      contract_amount_field: 'contract_amount',
      has_contract_field: 'contract_flag',
      approval_threshold_yuan: 10000,
      policy_ref: '客户B采购与付款内控规范 V3',
    };
    const previewRes = await apiJson<{ valid: boolean; integrityOk: boolean; unboundParameters: string[]; assetsToCreate: number }>(
      baseUrl,
      '/api/config-assets/packages/import-preview',
      { method: 'POST', token, body: { bundle, tenantKey: 'customer-b', parameterBindings: custBBindings } }
    );
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.data.valid, true);
    assert.equal(previewRes.data.integrityOk, true);
    assert.equal(previewRes.data.unboundParameters.length, 0);
    assert.equal(previewRes.data.assetsToCreate, 3);

    const importRes = await apiJson<{ importedAssets: ConfigAsset[] }>(
      baseUrl,
      '/api/config-assets/packages/import',
      { method: 'POST', token, body: { bundle, tenantKey: 'customer-b', parameterBindings: custBBindings } }
    );
    assert.equal(importRes.status, 201);
    assert.equal(importRes.data.importedAssets.length, 3);

    const custBProc = importRes.data.importedAssets.find((a) => a.assetType === 'process_config')!;
    const custBFm = importRes.data.importedAssets.find((a) => a.assetType === 'field_mapping')!;
    assert.equal(custBProc.tenantKey, 'customer-b');
    assert.equal(custBFm.tenantKey, 'customer-b');

    // Tenant isolation check: Customer A query never leaks Customer B assets
    const listA = await apiJson<{ items: ConfigAsset[] }>(baseUrl, '/api/config-assets?tenantKey=customer-a', { token });
    assert.equal(listA.data.items.some((a) => a.tenantKey === 'customer-b'), false);

    // ---- Step 6: Validate & compare identical test case (amount 8000) across Customer A (threshold 5000) vs Customer B (threshold 10000) ----
    const testCase8000 = {
      id: 'TC-8000',
      name: '合同内 8000 元付款差异验证',
      input: {
        hasContract: true,
        contractAmountYuan: 50000,
        historicalPaidYuan: 0,
        currentPaymentYuan: 8000,
        paymentType: '预付款',
      },
    };

    const custBSchema = {
      system: 'weaver_oa_e9',
      formId: '-202',
      fields: [
        { fieldName: 'requestname', type: 'string', required: true, permission: 'edit' },
        { fieldName: 'total_amount', type: 'number', required: true, permission: 'view' },
        { fieldName: 'contract_amount', type: 'number', required: true, permission: 'view' },
        { fieldName: 'contract_flag', type: 'boolean', required: true, permission: 'view' },
      ],
    };

    // Strip secret from Customer A fm draft for validation cleanliness
    await apiJson(baseUrl, `/api/config-assets/${custAFm.assetId}`, {
      method: 'PATCH',
      token,
      body: { content: { ...custAFm.content, metadata: {} } },
    });

    const valA = await apiJson<ConfigValidationRun>(baseUrl, `/api/config-assets/${custAProc.assetId}/validate`, {
      method: 'POST',
      token,
      body: {
        targetSystemSchema: custASchema,
        targetSystemVersion: 'E9-2023',
        customTestCases: [{ ...testCase8000, expectedStatus: 'needs_action', expectedCodes: ['PARAM_APPROVAL_THRESHOLD'] }],
      },
    });
    assert.equal(valA.status, 200);
    assert.equal(valA.data.passed, true, `Customer A validation failed: ${JSON.stringify(valA.data.errors)}`);
    assert.equal(valA.data.testCaseResults[0].actualStatus, 'needs_action');

    const valB = await apiJson<ConfigValidationRun>(baseUrl, `/api/config-assets/${custBProc.assetId}/validate`, {
      method: 'POST',
      token,
      body: {
        targetSystemSchema: custBSchema,
        targetSystemVersion: 'E9-2023',
        customTestCases: [{ ...testCase8000, expectedStatus: 'pass', forbiddenCodes: ['PARAM_APPROVAL_THRESHOLD'] }],
      },
    });
    assert.equal(valB.status, 200);
    assert.equal(valB.data.passed, true, `Customer B validation failed: ${JSON.stringify(valB.data.errors)}`);
    assert.equal(valB.data.testCaseResults[0].actualStatus, 'pass');

    // Publish Customer B v1.0.0
    const pubB = await apiJson<{ asset: ConfigAsset }>(baseUrl, `/api/config-assets/${custBProc.assetId}/publish`, {
      method: 'POST',
      token,
      body: { validationRunId: valB.data.runId },
    });
    assert.equal(pubB.status, 200);
    assert.equal(pubB.data.asset.publishedVersion, 'v1.0.0');

    // ---- Step 7: Simulate E9 field drift on Customer B (remove contract_amount + downgrade total_amount to optional) ----
    const driftedBSchema = {
      system: 'weaver_oa_e9',
      formId: '-202',
      fields: [
        { fieldName: 'requestname', type: 'string', required: true, permission: 'edit' },
        { fieldName: 'total_amount', type: 'number', required: false, permission: 'hidden' },
        // contract_amount removed!
        { fieldName: 'contract_flag', type: 'boolean', required: true, permission: 'view' },
      ],
    };

    const driftRun = await apiJson<ConfigValidationRun & { fieldDriftFindings: Array<{ kind: string; mappedField: string }> }>(
      baseUrl,
      `/api/config-assets/${custBProc.assetId}/validate`,
      { method: 'POST', token, body: { targetSystemSchema: driftedBSchema } }
    );
    assert.equal(driftRun.status, 200);
    assert.equal(driftRun.data.passed, false);
    const driftCodes = new Set(driftRun.data.errors.map((e) => e.code));
    assert.ok(driftCodes.has('DEP_FIELD_DRIFT_FIELD_MISSING'), `missing drift error: ${[...driftCodes]}`);
    assert.ok(driftCodes.has('DEP_FIELD_DRIFT_REQUIRED_DOWNGRADED'), `missing required_downgraded: ${[...driftCodes]}`);
    assert.ok(driftCodes.has('DEP_FIELD_DRIFT_PERMISSION_CHANGED'), `missing hidden permission_changed: ${[...driftCodes]}`);

    // Re-publish under drifted validation run MUST be blocked (Fail-Closed)
    const blockedPub = await apiJson(baseUrl, `/api/config-assets/${custBProc.assetId}/publish`, {
      method: 'POST',
      token,
      body: { validationRunId: driftRun.data.runId },
    });
    assert.equal(blockedPub.status, 422);

    // ---- Step 8: Template V2 upgrade + preserve Customer B custom note + conflict resolution ----
    // Customer B adds a custom metadata note & adjusts enabledRules
    await apiJson(baseUrl, `/api/config-assets/${custBProc.assetId}/versions`, {
      method: 'POST',
      token,
      body: {
        content: {
          ...custBProc.content,
          enabledRules: ['PAY_CONTRACT_CAP', 'PARAM_APPROVAL_THRESHOLD', 'PAY_BANK_ACCOUNT'],
          metadata: { customerCustomRule: 'B客户保留银行账号核验' },
        },
        changeReason: '客户B专属扩展：保留银行账号核验',
      },
    });

    // Upstream template upgrades to v1.0.1
    await apiJson(baseUrl, `/api/config-assets/${procTpl.assetId}/versions`, {
      method: 'POST',
      token,
      body: {
        content: {
          ...procTpl.content,
          enabledRules: ['PAY_CONTRACT_CAP', 'PAY_REMARK_LEN'],
          remarkFieldId: 'remark_v2',
        },
        changeReason: '平台模板 V2 增加备注字段映射并调整默认规则',
      },
    });

    // Upgrade without resolution -> 409 conflict on enabledRules
    const upgradeBlocked = await apiJson<{ code?: string }>(
      baseUrl,
      `/api/config-assets/${custBProc.assetId}/upgrade-apply`,
      { method: 'POST', token, body: { templateAssetId: procTpl.assetId } }
    );
    assert.equal(upgradeBlocked.status, 409);
    assert.equal(upgradeBlocked.data.code, 'UPGRADE_CONFLICTS_UNRESOLVED');

    // Resolve conflict keeping Customer B's enabledRules while pulling remarkFieldId: 'remark_v2' & preserving custom note
    const upgradeOk = await apiJson<{ asset: ConfigAsset; newVersion: { version: string } }>(
      baseUrl,
      `/api/config-assets/${custBProc.assetId}/upgrade-apply`,
      {
        method: 'POST',
        token,
        body: {
          templateAssetId: procTpl.assetId,
          resolutions: { enabledRules: 'keep_customer' },
        },
      }
    );
    assert.equal(upgradeOk.status, 200);
    assert.equal(upgradeOk.data.newVersion.version, 'v1.0.2');
    assert.equal(upgradeOk.data.asset.content.remarkFieldId, 'remark_v2');
    assert.deepEqual(upgradeOk.data.asset.content.enabledRules, [
      'PAY_CONTRACT_CAP',
      'PARAM_APPROVAL_THRESHOLD',
      'PAY_BANK_ACCOUNT',
    ]);
    assert.equal(
      (upgradeOk.data.asset.content.metadata as Record<string, string>)?.customerCustomRule,
      'B客户保留银行账号核验'
    );

    // ---- Step 9: Non-destructive rollback restores Customer B v1.0.0 ----
    const rollbackRes = await apiJson<{ asset: ConfigAsset; restoredVersion: { version: string } }>(
      baseUrl,
      `/api/config-assets/${custBProc.assetId}/rollback`,
      { method: 'POST', token, body: { targetVersion: 'v1.0.0', reason: '验收回滚至初始发布版本' } }
    );
    assert.equal(rollbackRes.status, 200);
    assert.equal(rollbackRes.data.restoredVersion.version, 'v1.0.3');
    assert.deepEqual(rollbackRes.data.asset.content.enabledRules, ['PAY_CONTRACT_CAP', 'PARAM_APPROVAL_THRESHOLD']);
    assert.equal(rollbackRes.data.asset.content.remarkFieldId, undefined);
  });
});
