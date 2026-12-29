import assert from 'node:assert/strict';
import { buildExpectedFreezeConfigFromDetail, buildExpectedRevisionFromDetail } from './helpers/e9RevisionHelper.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createHAFlowApp } from '../server/app.ts';
import {
  buildRuleScenarioSpecs,
  evaluateRuleCoverage,
  SYNTHETIC_CONTRACT_ONLY_ATTACHMENT,
  SYNTHETIC_VERIFIED_INVOICE_ATTACHMENT,
  SYNTHETIC_VOID_INVOICE_ATTACHMENT,
  validateAcceptanceCaseExpectation,
} from '../server/connectors/e9AcceptanceGate.ts';
import { analyzeInvoiceAuthenticity } from '../server/connectors/e9WorkbenchService.ts';
import type { E9AcceptanceCase } from '../src/types/domain.ts';

interface ApiResp<T = Record<string, unknown>> {
  status: number;
  body: T;
}

async function startTempServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-e9-r17-'));
  const dbPath = path.join(tmpDir, 'haflow.sqlite');
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = 'GateTest-R17-Password-2026!';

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
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: 'shen.mz@xinghai.cn', password: process.env.DEMO_USER_PASSWORD }),
  });
  const loginBody = (await loginRes.json()) as { token?: string };
  assert.equal(loginRes.status, 200);
  const token = loginBody.token || '';

  const api = async <T = Record<string, unknown>>(
    method: string,
    urlPath: string,
    body?: unknown
  ): Promise<ApiResp<T>> => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const parsed = (await res.json().catch(() => ({}))) as T;
    return { status: res.status, body: parsed };
  };

  const cleanup = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    instance.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
    else process.env.DEMO_USER_PASSWORD = prevPwd;
  };

  return { baseUrl, token, instance, api, cleanup };
}

async function setupPaymentWorkflow(
  api: <T = Record<string, unknown>>(method: string, urlPath: string, body?: unknown) => Promise<ApiResp<T>>,
  opts: {
    workflowId: string;
    formKind?: 'expense_payment' | 'employee_expense' | 'generic';
    amountUnit?: 'yuan' | 'wan';
    threshold?: number;
    thresholdOp?: 'gt' | 'gte' | 'lt' | 'lte';
    includeContract?: boolean;
    includeInvoice?: boolean;
    extraRules?: Array<Record<string, unknown>>;
  }
) {
  const wfId = opts.workflowId;
  const formKind = opts.formKind || 'expense_payment';
  const includeContract = opts.includeContract ?? (formKind === 'expense_payment');
  const includeInvoice = opts.includeInvoice ?? (formKind === 'expense_payment');

  const imp = await api('POST', '/api/e9-workbench/inventory/import', {
    manifestText: `${wfId},Round17验收流程-${wfId},财务资金,-${wfId},1,active`,
  });
  assert.equal(imp.status, 200);

  const entries: Array<Record<string, unknown>> = [
    { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'requestname', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
    { semanticKey: 'amount', semanticLabel: '付款金额', physicalFieldId: 'field10004', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: opts.amountUnit || 'wan', required: true },
  ];
  if (formKind === 'expense_payment') {
    entries.push({ semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field10005', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true });
    if (includeContract) {
      entries.push(
        { semanticKey: 'hasContract', semanticLabel: '是否有合同', physicalFieldId: 'field10010', fieldType: 'boolean', source: 'wfform_main', visibility: 'visible', required: false },
        { semanticKey: 'contractAmountYuan', semanticLabel: '合同总额', physicalFieldId: 'field10011', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false },
        { semanticKey: 'historicalPaidYuan', semanticLabel: '历史已付', physicalFieldId: 'field10012', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false }
      );
    }
  }
  const mapDetail = await api('GET', `/api/e9-workbench/workflows/${wfId}/detail`);
  const mapRes = await api('POST', `/api/e9-workbench/workflows/${wfId}/field-mapping`, {
    formKind,
    remarkFieldId: 'remark',
    expectedRevision: buildExpectedRevisionFromDetail(mapDetail.body, 'mapping'),
    entries,
  });
  assert.equal(mapRes.status, 200);

  const rules: Array<Record<string, unknown>> = [];
  if (includeInvoice && formKind === 'expense_payment') {
    rules.push({ ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block' });
  }
  if (includeContract && formKind === 'expense_payment') {
    rules.push({ ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: true, action: 'must_review' });
  }
  if (opts.threshold !== 0) {
    rules.push({
      ruleCode: 'PARAM_APPROVAL_THRESHOLD',
      name: '大额阈值',
      layer: 'global_fallback',
      enabled: true,
      action: 'warn',
      operator: opts.thresholdOp || 'gt',
      params: { threshold: opts.threshold ?? 50000 },
    });
  }
  if (opts.extraRules) rules.push(...opts.extraRules);

  const ruleDetail = await api('GET', `/api/e9-workbench/workflows/${wfId}/detail`);
  const ruleRes = await api('POST', `/api/e9-workbench/workflows/${wfId}/rules`, {
    formKind,
    expectedRevision: buildExpectedRevisionFromDetail(ruleDetail.body, 'rules'),
    rules,
  });
  assert.equal(ruleRes.status, 200);
  return wfId;
}

// ===========================================================================
// Pure unit tests for e9AcceptanceGate.ts
// ===========================================================================

test('Pure unit: validateAcceptanceCaseExpectation and evaluateRuleCoverage', () => {
  const empty = validateAcceptanceCaseExpectation({});
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'NO_EFFECTIVE_EXPECTATION');

  const zeroAmt = validateAcceptanceCaseExpectation({ expectedAmountYuan: 0 });
  assert.equal(zeroAmt.ok, true);
  assert.equal(zeroAmt.normalized?.expectedAmountYuan, 0);

  const zeroOverrun = validateAcceptanceCaseExpectation({ expectedContractExceededYuan: 0 });
  assert.equal(zeroOverrun.ok, true);
  assert.equal(zeroOverrun.normalized?.expectedContractExceededYuan, 0);

  const neg = validateAcceptanceCaseExpectation({ expectedAmountYuan: -1 });
  assert.equal(neg.ok, false);
  assert.equal(neg.code, 'INVALID_EXPECTATION');

  const nan = validateAcceptanceCaseExpectation({ expectedAmountYuan: Number.NaN });
  assert.equal(nan.ok, false);
  assert.equal(nan.code, 'INVALID_EXPECTATION');

  const unknown = validateAcceptanceCaseExpectation({ expectedHitRuleCodes: ['NOT_A_REAL_RULE'] });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, 'UNKNOWN_EXPECTED_RULE');

  const conflict = validateAcceptanceCaseExpectation({
    expectedHitRuleCodes: ['PARAM_APPROVAL_THRESHOLD'],
    expectedNotHitRuleCodes: ['PARAM_APPROVAL_THRESHOLD'],
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, 'CONFLICTING_EXPECTATIONS');

  const specs = buildRuleScenarioSpecs('expense_payment', [
    { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '阈值', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gte', params: { threshold: 50000 } },
    { ruleCode: 'PAY_CONTRACT_CAP', name: '合同', layer: 'workflow_node', enabled: true, action: 'must_review' },
    { ruleCode: 'PAY_TYPE_INVOICE', name: '发票', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block' },
  ]);
  const eqSpec = specs.find((s) => s.scenarioKey === 'threshold_equal');
  assert.ok(eqSpec);
  assert.deepEqual(eqSpec!.expectedHitRuleCodes, ['PARAM_APPROVAL_THRESHOLD'], 'gte must hit on exact boundary');
  assert.equal(specs.length, 4 + 9 + 5, 'should generate 4 threshold + 9 contract + 5 invoice scenarios');

  const fullCases: E9AcceptanceCase[] = specs.map((s, i) => ({
    id: `c-${i}`,
    workflowId: '999',
    name: s.name,
    description: s.description,
    sourceBasis: s.sourceBasis,
    inputFields: s.inputFields,
    attachments: s.attachments,
    expectedStatus: s.expectedStatus,
    expectedAmountYuan: s.expectedAmountYuan,
    expectedHitRuleCodes: s.expectedHitRuleCodes,
    expectedNotHitRuleCodes: s.expectedNotHitRuleCodes,
    expectedRuleStatuses: s.expectedRuleStatuses,
    expectedContractStatus: s.expectedContractStatus,
    expectedContractExceededYuan: s.expectedContractExceededYuan,
    required: true,
    enabled: true,
    origin: 'auto_template',
    ruleBasisHash: '',
    caseVersion: 1,
    createdBy: 'test',
    createdAt: '',
    updatedAt: '',
  }));

  const fullCov = evaluateRuleCoverage({
    formKind: 'expense_payment',
    rules: [
      { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '阈值', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gte', params: { threshold: 50000 } },
      { ruleCode: 'PAY_CONTRACT_CAP', name: '合同', layer: 'workflow_node', enabled: true, action: 'must_review' },
      { ruleCode: 'PAY_TYPE_INVOICE', name: '发票', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block' },
    ],
    enabledRequiredCases: fullCases,
    inspectInvoice: analyzeInvoiceAuthenticity,
  });
  assert.equal(fullCov.complete, true);
  assert.equal(fullCov.missingScenarios.length, 0);
});

// ===========================================================================
// Group E: Effective Expectations & Invalid Assertions (E01-E08)
// ===========================================================================

test('E01-E08: Effective expectation validation, zero preservation, update guards, and DB-seeded legacy empty rows', async () => {
  const { api, instance, cleanup } = await startTempServer();
  try {
    const wfId = await setupPaymentWorkflow(api, { workflowId: '501' });

    // E01: all-blank / null / empty-array / empty-object expectation rejected
    for (const payload of [
      {},
      { expectedStatus: '', expectedAmountYuan: null, expectedHitRuleCodes: [], expectedNotHitRuleCodes: [], expectedRuleStatuses: {} },
      { expectedStatus: '   ', expectedContractStatus: '' },
    ]) {
      const res = await api<{ code?: string }>('POST', `/api/e9-workbench/workflows/${wfId}/acceptance-cases`, {
        name: 'E01-空预期用例',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 1000, paymentType: '预付款', hasContract: false },
        required: true,
        ...payload,
      });
      assert.equal(res.status, 400, 'E01: empty expectation must be rejected');
      assert.equal(res.body.code, 'NO_EFFECTIVE_EXPECTATION');
    }

    // E02: NaN / 'abc' / negative amount rejected
    for (const badVal of ['abc', -1, -0.01, 'Infinity', { x: 1 }]) {
      const res = await api<{ code?: string }>('POST', `/api/e9-workbench/workflows/${wfId}/acceptance-cases`, {
        name: 'E02-非法金额',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 1000, paymentType: '预付款', hasContract: false },
        expectedAmountYuan: badVal,
        required: true,
      });
      assert.equal(res.status, 400, `E02: invalid amount ${JSON.stringify(badVal)} must be rejected`);
      assert.equal(res.body.code, 'INVALID_EXPECTATION');
    }

    // E03: unknown rule code rejected
    const e03 = await api<{ code?: string }>('POST', `/api/e9-workbench/workflows/${wfId}/acceptance-cases`, {
      name: 'E03-未知规则编码',
      sourceBasis: 'standard_yuan',
      inputFields: { amount: 1000, paymentType: '预付款', hasContract: false },
      expectedHitRuleCodes: ['FAKE_RULE_XYZ'],
      required: true,
    });
    assert.equal(e03.status, 400);
    assert.equal(e03.body.code, 'UNKNOWN_EXPECTED_RULE');

    // E04: conflicting hit+notHit and hit+pass / notHit+warning rejected
    for (const conflict of [
      { expectedHitRuleCodes: ['PARAM_APPROVAL_THRESHOLD'], expectedNotHitRuleCodes: ['PARAM_APPROVAL_THRESHOLD'] },
      { expectedHitRuleCodes: ['PARAM_APPROVAL_THRESHOLD'], expectedRuleStatuses: { PARAM_APPROVAL_THRESHOLD: 'pass' } },
      { expectedNotHitRuleCodes: ['PARAM_APPROVAL_THRESHOLD'], expectedRuleStatuses: { PARAM_APPROVAL_THRESHOLD: 'warning' } },
    ]) {
      const res = await api<{ code?: string }>('POST', `/api/e9-workbench/workflows/${wfId}/acceptance-cases`, {
        name: 'E04-冲突预期',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 1000, paymentType: '预付款', hasContract: false },
        ...conflict,
        required: true,
      });
      assert.equal(res.status, 400);
      assert.equal(res.body.code, 'CONFLICTING_EXPECTATIONS');
    }

    // E05: valid zero expectations (0 yuan, 0 overrun) accepted and evaluated accurately
    const e05Zero = await api<{ acceptanceCase: { id: string; expectedAmountYuan: number; expectedContractExceededYuan: number } }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/acceptance-cases`,
      {
        name: 'E05-合法零值预期',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 0, paymentType: '预付款', hasContract: true, contractAmountYuan: 10000, historicalPaidYuan: 10000 },
        expectedAmountYuan: 0,
        expectedContractExceededYuan: 0,
        expectedContractStatus: 'pass',
        required: false,
      }
    );
    assert.equal(e05Zero.status, 200);
    assert.equal(e05Zero.body.acceptanceCase.expectedAmountYuan, 0);
    assert.equal(e05Zero.body.acceptanceCase.expectedContractExceededYuan, 0);

    // E06: updating a valid case to empty expectation rejected; disabling invalid legacy row allowed; re-enabling rejected
    const e06BadUpdate = await api<{ code?: string }>(
      'PUT',
      `/api/e9-workbench/workflows/${wfId}/acceptance-cases/${e05Zero.body.acceptanceCase.id}`,
      {
        expectedStatus: null,
        expectedAmountYuan: null,
        expectedContractStatus: null,
        expectedContractExceededYuan: null,
        expectedHitRuleCodes: [],
        expectedNotHitRuleCodes: [],
        expectedRuleStatuses: {},
      }
    );
    assert.equal(e06BadUpdate.status, 400);
    assert.equal(e06BadUpdate.body.code, 'NO_EFFECTIVE_EXPECTATION');

    // E07: DB-seeded legacy empty-expectation row MUST fail validation (never "无显式预期 -> passed") and block freeze
    const legacyId = 'E9CASE-LEGACY-EMPTY-E07';
    const ts = new Date().toISOString();
    instance.db.db.prepare(`
      INSERT INTO e9_acceptance_cases (
        id, workflow_id, name, description, source_basis,
        input_fields_json, attachments_json,
        expected_status, expected_amount_yuan,
        expected_hit_rule_codes_json, expected_not_hit_rule_codes_json,
        expected_rule_statuses_json, expected_contract_status, expected_contract_exceeded_yuan,
        required, enabled, origin, rule_basis_hash, case_version,
        created_by, created_at, updated_at
      ) VALUES (?, ?, 'E07-历史空预期脏数据', '', 'standard_yuan', ?, '[]', NULL, NULL, '[]', '[]', '{}', NULL, NULL, 1, 1, 'consultant', '', 1, 'legacy', ?, ?)
    `).run(legacyId, wfId, JSON.stringify({ amount: 1000, paymentType: '预付款', hasContract: false }), ts, ts);

    await api('POST', `/api/e9-workbench/workflows/${wfId}/acceptance-cases/generate`, {});
    const e07Run = await api<{
      run: {
        overallGateStatus: string;
        failedCases: number;
        results: Array<{ caseId: string; passed: boolean; expectedSummary: string; mismatches: string[] }>;
      };
    }>('POST', `/api/e9-workbench/workflows/${wfId}/validation/run`, {});
    assert.equal(e07Run.status, 200);
    assert.equal(e07Run.body.run.overallGateStatus, 'blocked');
    const legacyResult = e07Run.body.run.results.find((r) => r.caseId === legacyId);
    assert.ok(legacyResult);
    assert.equal(legacyResult!.passed, false, 'E07: legacy empty case must NEVER pass');
    assert.ok(!legacyResult!.expectedSummary.includes('无显式预期'));
    assert.ok(legacyResult!.mismatches.length >= 1);

    // E06b: re-enabling invalid row is blocked, disabling it is allowed
    const disableRes = await api('PUT', `/api/e9-workbench/workflows/${wfId}/acceptance-cases/${legacyId}`, { enabled: false });
    assert.equal(disableRes.status, 200);
    const reEnableRes = await api<{ code?: string }>('PUT', `/api/e9-workbench/workflows/${wfId}/acceptance-cases/${legacyId}`, { enabled: true });
    assert.equal(reEnableRes.status, 400);
    assert.equal(reEnableRes.body.code, 'NO_EFFECTIVE_EXPECTATION');

    // E08: client cannot bypass expectation checks via extra flags or string coercion
    const e08 = await api<{ code?: string }>('POST', `/api/e9-workbench/workflows/${wfId}/acceptance-cases`, {
      name: 'E08-伪造跳过校验',
      sourceBasis: 'standard_yuan',
      inputFields: { amount: 1000, paymentType: '预付款', hasContract: false },
      expectedAmountYuan: 'NaN',
      skipValidation: true,
      forceValid: true,
      passed: true,
      required: true,
    });
    assert.equal(e08.status, 400);
    assert.equal(e08.body.code, 'INVALID_EXPECTATION');
  } finally {
    await cleanup();
  }
});

// ===========================================================================
// Group F: Semantic Rule Coverage & Idempotent Generation (F01-F08)
// ===========================================================================

test('F01-F08: Semantic rule coverage completeness, gap detection, idempotency, fill_missing, and non-derivable rules', async () => {
  const { api, cleanup } = await startTempServer();
  try {
    const wfId = await setupPaymentWorkflow(api, { workflowId: '502', threshold: 50000, thresholdOp: 'gt' });

    // F01: amount-only expectations do NOT cover threshold, contract, or invoice rules
    await api('POST', `/api/e9-workbench/workflows/${wfId}/acceptance-cases`, {
      name: 'F01-仅断言金额',
      sourceBasis: 'standard_yuan',
      inputFields: { amount: 49999.99, paymentType: '含票付款', hasContract: true, contractAmountYuan: 100000, historicalPaidYuan: 50000 },
      expectedAmountYuan: 49999.99,
      required: true,
    });
    const f01Run = await api<{ run: { overallGateStatus: string; ruleCoverage?: { complete: boolean; missingScenarios: Array<{ scenarioKey: string }> } } }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/validation/run`,
      {}
    );
    assert.equal(f01Run.body.run.overallGateStatus, 'blocked');
    assert.equal(f01Run.body.run.ruleCoverage?.complete, false);
    assert.equal(f01Run.body.run.ruleCoverage?.missingScenarios.length, 18, 'F01: amount-only case covers 0 of 18 semantic rule scenarios');

    // F07a: generate is idempotent & preserves consultant case; fill_missing fills only missing slots
    const gen1 = await api<{ cases: E9AcceptanceCase[]; ruleCoverage?: { complete: boolean } }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/acceptance-cases/generate`,
      { mode: 'sync' }
    );
    assert.equal(gen1.status, 200);
    assert.equal(gen1.body.ruleCoverage?.complete, true);
    const ids1 = gen1.body.cases.map((c) => c.id).sort();

    const gen2 = await api<{ cases: E9AcceptanceCase[]; ruleCoverage?: { complete: boolean } }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/acceptance-cases/generate`,
      { mode: 'sync' }
    );
    assert.deepEqual(gen2.body.cases.map((c) => c.id).sort(), ids1, 'F07a: double generate must be strictly idempotent');
    assert.ok(gen2.body.cases.some((c) => c.name === 'F01-仅断言金额' && c.origin === 'consultant'), 'F07a: must preserve consultant case');

    // F02: deleting a single required scenario immediately opens a gap & blocks validation
    const eqCase = gen2.body.cases.find((c) => c.name.includes('阈值边界'));
    assert.ok(eqCase);
    await api('DELETE', `/api/e9-workbench/workflows/${wfId}/acceptance-cases/${eqCase!.id}`);
    const f02Run = await api<{ run: { overallGateStatus: string; ruleCoverage?: { complete: boolean; missingScenarios: Array<{ scenarioKey: string }> } } }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/validation/run`,
      {}
    );
    assert.equal(f02Run.body.run.overallGateStatus, 'blocked');
    assert.ok(f02Run.body.run.ruleCoverage?.missingScenarios.some((m) => m.scenarioKey === 'threshold_equal'));

    // F07b: fill_missing restores ONLY the deleted missing scenario without duplicating others
    const fillRes = await api<{ cases: E9AcceptanceCase[]; ruleCoverage?: { complete: boolean } }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/acceptance-cases/generate`,
      { mode: 'fill_missing' }
    );
    assert.equal(fillRes.body.ruleCoverage?.complete, true);
    assert.equal(fillRes.body.cases.length, gen2.body.cases.length, 'F07b: fill_missing restores exactly the 1 missing case');

    // F03: PARAM_APPROVAL_THRESHOLD respects gt vs gte at exact boundary
    const thSpecsGt = buildRuleScenarioSpecs('generic', [
      { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: 'T', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold: 50000 } },
    ]);
    const thSpecsGte = buildRuleScenarioSpecs('generic', [
      { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: 'T', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gte', params: { threshold: 50000 } },
    ]);
    assert.deepEqual(thSpecsGt.find((s) => s.scenarioKey === 'threshold_equal')?.expectedNotHitRuleCodes, ['PARAM_APPROVAL_THRESHOLD']);
    assert.deepEqual(thSpecsGte.find((s) => s.scenarioKey === 'threshold_equal')?.expectedHitRuleCodes, ['PARAM_APPROVAL_THRESHOLD']);

    // F04: PAY_CONTRACT_CAP has all 9 required slots
    const conSpecs = buildRuleScenarioSpecs('expense_payment', [
      { ruleCode: 'PAY_CONTRACT_CAP', name: 'C', layer: 'workflow_node', enabled: true, action: 'must_review' },
    ]);
    assert.equal(conSpecs.length, 9);
    assert.deepEqual(
      conSpecs.map((s) => s.scenarioKey).sort(),
      [
        'contract_above',
        'contract_amount_missing',
        'contract_below',
        'contract_equal',
        'contract_explicit_false',
        'contract_flag_unknown',
        'contract_hist_missing',
        'contract_hist_zero',
        'contract_overpay_one_cent',
      ]
    );

    // F05: PAY_TYPE_INVOICE has all 5 required slots and verifies synthetic attachments
    const invSpecs = buildRuleScenarioSpecs('expense_payment', [
      { ruleCode: 'PAY_TYPE_INVOICE', name: 'I', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block' },
    ]);
    assert.equal(invSpecs.length, 5);
    assert.equal(analyzeInvoiceAuthenticity(SYNTHETIC_VERIFIED_INVOICE_ATTACHMENT.snippet || '').documentKind, 'verified_invoice');
    assert.equal(analyzeInvoiceAuthenticity(SYNTHETIC_CONTRACT_ONLY_ATTACHMENT.snippet || '').documentKind, 'contract_like');
    assert.equal(analyzeInvoiceAuthenticity(SYNTHETIC_VOID_INVOICE_ATTACHMENT.snippet || '').issuedStatus, 'invalidated');

    // F06: duplicate equivalent cases do NOT cover missing slots; combined case CAN cover multiple slots
    const dupCov = evaluateRuleCoverage({
      formKind: 'generic',
      rules: [{ ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: 'T', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold: 50000 } }],
      enabledRequiredCases: Array.from({ length: 4 }, (_, i) => ({
        id: `dup-${i}`,
        workflowId: 'x',
        name: `dup-${i}`,
        description: '',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 1000 },
        attachments: [],
        expectedStatus: null,
        expectedAmountYuan: 1000,
        expectedHitRuleCodes: [],
        expectedNotHitRuleCodes: ['PARAM_APPROVAL_THRESHOLD'],
        expectedRuleStatuses: {},
        expectedContractStatus: null,
        expectedContractExceededYuan: null,
        required: true,
        enabled: true,
        origin: 'consultant',
        ruleBasisHash: '',
        caseVersion: 1,
        createdBy: 't',
        createdAt: '',
        updatedAt: '',
      })),
      inspectInvoice: analyzeInvoiceAuthenticity,
    });
    assert.equal(dupCov.complete, false);
    assert.equal(dupCov.missingScenarios.length, 3, 'F06: 4 duplicate below-threshold cases only cover 1 slot');

    // Combined case covering both threshold_below and contract_below
    const comboCov = evaluateRuleCoverage({
      formKind: 'expense_payment',
      rules: [
        { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: 'T', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold: 50000 } },
        { ruleCode: 'PAY_CONTRACT_CAP', name: 'C', layer: 'workflow_node', enabled: true, action: 'must_review' },
      ],
      enabledRequiredCases: [
        {
          id: 'combo-1',
          workflowId: 'x',
          name: 'combo',
          description: '',
          sourceBasis: 'standard_yuan',
          inputFields: { amount: 30000, paymentType: '预付款', hasContract: true, contractAmountYuan: 100000, historicalPaidYuan: 20000 },
          attachments: [],
          expectedStatus: null,
          expectedAmountYuan: 30000,
          expectedHitRuleCodes: [],
          expectedNotHitRuleCodes: ['PARAM_APPROVAL_THRESHOLD', 'PAY_CONTRACT_CAP'],
          expectedRuleStatuses: {},
          expectedContractStatus: 'pass',
          expectedContractExceededYuan: 0,
          required: true,
          enabled: true,
          origin: 'consultant',
          ruleBasisHash: '',
          caseVersion: 1,
          createdBy: 't',
          createdAt: '',
          updatedAt: '',
        },
      ],
      inspectInvoice: analyzeInvoiceAuthenticity,
    });
    const thCov = comboCov.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD');
    const cCov = comboCov.rules.find((r) => r.ruleCode === 'PAY_CONTRACT_CAP');
    assert.ok(thCov?.coveredScenarios.includes('threshold_below'));
    assert.ok(cCov?.coveredScenarios.includes('contract_below'));

    // F08: unknown/non-derivable rule honestly marked not_derivable & blocks gate
    const wfUnknown = await setupPaymentWorkflow(api, {
      workflowId: '503',
      formKind: 'generic',
      extraRules: [{ ruleCode: 'CUSTOM_OPAQUE_99', name: '自定义不可推导规则', layer: 'workflow_node', enabled: true, action: 'warn' }],
    });
    await api('POST', `/api/e9-workbench/workflows/${wfUnknown}/acceptance-cases/generate`, {});
    const f08Run = await api<{
      run: { overallGateStatus: string; ruleCoverage?: { complete: boolean; rules: Array<{ ruleCode: string; status: string }> } };
    }>('POST', `/api/e9-workbench/workflows/${wfUnknown}/validation/run`, {});
    assert.equal(f08Run.body.run.overallGateStatus, 'blocked');
    assert.equal(f08Run.body.run.ruleCoverage?.complete, false);
    assert.equal(f08Run.body.run.ruleCoverage?.rules.find((r) => r.ruleCode === 'CUSTOM_OPAQUE_99')?.status, 'not_derivable');
  } finally {
    await cleanup();
  }
});

// ===========================================================================
// Group G: Freeze Blocking, Multi-Workflow Atomicity, Legacy Batches & Rollback (G01-G08)
// ===========================================================================

test('G01-G08: Atomic freeze blocking, multi-workflow dependency safety, legacy anomalous batch rejection, and unblocked rollback', async () => {
  const { api, instance, cleanup } = await startTempServer();
  try {
    const healthyWf = await setupPaymentWorkflow(api, { workflowId: '601', formKind: 'generic', amountUnit: 'wan', threshold: 50000 });
    const blockedWf = await setupPaymentWorkflow(api, { workflowId: '602', formKind: 'generic', amountUnit: 'wan', threshold: 50000 });
    const emptyCaseWf = await setupPaymentWorkflow(api, { workflowId: '603', formKind: 'generic', amountUnit: 'wan', threshold: 50000 });

    const countFrozen = () =>
      (instance.db.db.prepare("SELECT COUNT(*) AS c FROM e9_workflow_batches WHERE status = 'frozen'").get() as { c: number }).c;
    const getAssetPublishedVer = (assetKey: string) => {
      const row = instance.db.db.prepare('SELECT published_version FROM config_assets WHERE asset_key = ?').get(assetKey) as
        | { published_version?: string | null }
        | undefined;
      return row?.published_version || null;
    };

    // Prepare healthyWf with full passing validation
    await api('POST', `/api/e9-workbench/workflows/${healthyWf}/acceptance-cases/generate`, {});
    const val601 = await api<{ run: { overallGateStatus: string } }>('POST', `/api/e9-workbench/workflows/${healthyWf}/validation/run`, {});
    assert.equal(val601.body.run.overallGateStatus, 'passed');

    // G01: failed acceptance blocks freeze with 422 and creates 0 frozen rows
    await api('POST', `/api/e9-workbench/workflows/${blockedWf}/acceptance-cases/generate`, {});
    await api('POST', `/api/e9-workbench/workflows/${blockedWf}/acceptance-cases`, {
      name: 'G01-故意失败用例',
      sourceBasis: 'standard_yuan',
      inputFields: { amount: 1000 },
      expectedAmountYuan: 88888,
      required: true,
    });
    const val602 = await api<{ run: { overallGateStatus: string } }>('POST', `/api/e9-workbench/workflows/${blockedWf}/validation/run`, {});
    assert.equal(val602.body.run.overallGateStatus, 'blocked');

    const expCfgs = async (wfIds: string[]) => Promise.all(
      wfIds.map(async (id) => buildExpectedFreezeConfigFromDetail((await api('GET', `/api/e9-workbench/workflows/${id}/detail`)).body))
    );

    const g01 = await api<{ code?: string; batch?: unknown; blockingReport?: { blocked: number } }>(
      'POST',
      '/api/e9-workbench/batches/freeze',
      { batchName: 'G01-阻断', workflowIds: [blockedWf], expectedConfigurations: await expCfgs([blockedWf]) }
    );
    assert.equal(g01.status, 422);
    assert.equal(g01.body.code, 'BATCH_FREEZE_BLOCKED');
    assert.equal(g01.body.batch, undefined);
    assert.equal(countFrozen(), 0);

    // G02: multi-workflow batch [healthyWf, blockedWf] fails atomically & publishes ZERO dependency assets for either!
    const g02 = await api<{ code?: string; blockingReport?: { total: number; passed: number; blocked: number } }>(
      'POST',
      '/api/e9-workbench/batches/freeze',
      { batchName: 'G02-混批原子阻断', workflowIds: [healthyWf, blockedWf], expectedConfigurations: await expCfgs([healthyWf, blockedWf]) }
    );
    assert.equal(g02.status, 422);
    assert.equal(g02.body.code, 'BATCH_FREEZE_BLOCKED');
    assert.equal(g02.body.blockingReport?.total, 2);
    assert.equal(g02.body.blockingReport?.passed, 1);
    assert.equal(g02.body.blockingReport?.blocked, 1);
    assert.equal(countFrozen(), 0);
    assert.equal(getAssetPublishedVer(`e9.mapping.${healthyWf}`), null, 'G02: healthy workflow mapping asset must NOT be prematurely published');
    assert.equal(getAssetPublishedVer(`e9.rules.${healthyWf}`), null, 'G02: healthy workflow rule asset must NOT be prematurely published');
    assert.equal(getAssetPublishedVer(`e9.mapping.${blockedWf}`), null, 'G02: blocked workflow mapping asset must NOT be published');

    // G03: DB-seeded empty-expectation required case blocks freeze with 422
    await api('POST', `/api/e9-workbench/workflows/${emptyCaseWf}/acceptance-cases/generate`, {});
    const ts = new Date().toISOString();
    instance.db.db.prepare(`
      INSERT INTO e9_acceptance_cases (
        id, workflow_id, name, description, source_basis,
        input_fields_json, attachments_json,
        expected_status, expected_amount_yuan,
        expected_hit_rule_codes_json, expected_not_hit_rule_codes_json,
        expected_rule_statuses_json, expected_contract_status, expected_contract_exceeded_yuan,
        required, enabled, origin, rule_basis_hash, case_version,
        created_by, created_at, updated_at
      ) VALUES ('E9CASE-G03-EMPTY', ?, 'G03-空预期', '', 'standard_yuan', '{"amount":1000}', '[]', NULL, NULL, '[]', '[]', '{}', NULL, NULL, 1, 1, 'consultant', '', 1, 'legacy', ?, ?)
    `).run(emptyCaseWf, ts, ts);
    await api('POST', `/api/e9-workbench/workflows/${emptyCaseWf}/validation/run`, {});
    const g03 = await api<{ code?: string }>('POST', '/api/e9-workbench/batches/freeze', {
      batchName: 'G03-空预期批次',
      workflowIds: [emptyCaseWf],
      expectedConfigurations: await expCfgs([emptyCaseWf]),
    });
    assert.equal(g03.status, 422);
    assert.equal(g03.body.code, 'BATCH_FREEZE_BLOCKED');

    // G04: incomplete rule coverage blocks freeze with 422
    const cases601 = await api<{ cases: E9AcceptanceCase[] }>('GET', `/api/e9-workbench/workflows/${healthyWf}/acceptance-cases`);
    const victim = cases601.body.cases[0];
    await api('PUT', `/api/e9-workbench/workflows/${healthyWf}/acceptance-cases/${victim.id}`, { enabled: false });
    await api('POST', `/api/e9-workbench/workflows/${healthyWf}/validation/run`, {});
    const g04 = await api<{ code?: string }>('POST', '/api/e9-workbench/batches/freeze', {
      batchName: 'G04-覆盖率不足',
      workflowIds: [healthyWf],
      expectedConfigurations: await expCfgs([healthyWf]),
    });
    assert.equal(g04.status, 422);
    assert.equal(g04.body.code, 'BATCH_FREEZE_BLOCKED');

    // Restore healthyWf for G05/G07
    await api('PUT', `/api/e9-workbench/workflows/${healthyWf}/acceptance-cases/${victim.id}`, { enabled: true });
    await api('POST', `/api/e9-workbench/workflows/${healthyWf}/validation/run`, {});

    // G05: stale validation (threshold changed without re-validation) blocks freeze with 422
    await setupPaymentWorkflow(api, { workflowId: healthyWf, formKind: 'generic', amountUnit: 'wan', threshold: 60000 });
    const g05 = await api<{ code?: string }>('POST', '/api/e9-workbench/batches/freeze', {
      batchName: 'G05-过期验收',
      workflowIds: [healthyWf],
      expectedConfigurations: await expCfgs([healthyWf]),
    });
    assert.equal(g05.status, 422);
    assert.equal(g05.body.code, 'BATCH_FREEZE_BLOCKED');

    // G06: legacy anomalous frozen batch (status='frozen', blocked=1) rejected on publish even with bypass payload
    const legacyId = 'E9BAT-G06-ANOMALOUS';
    instance.db.db.prepare(`
      INSERT INTO e9_workflow_batches (
        id, batch_name, description, status, idempotency_key,
        target_workflow_ids_json, frozen_manifest_json, gray_scope_json,
        prior_bindings_snapshot_json, confirmation_notes, validation_summary_json,
        config_epoch_at_freeze, concurrency_token, failure_reason,
        created_by, created_at, frozen_at, updated_at
      ) VALUES (?, 'G06-历史异常冻结', '', 'frozen', NULL, ?, ?, '{}', '{}', '', ?, 1, 'tok-g06', '', 'test', ?, ?, ?)
    `).run(
      legacyId,
      JSON.stringify([healthyWf]),
      JSON.stringify([{ workflowId: healthyWf, workflowName: 'G06', compatibilityCheck: 'blocked' }]),
      JSON.stringify({ total: 1, passed: 0, blocked: 1, warnings: 0 }),
      ts,
      ts,
      ts
    );
    const g06 = await api<{ code?: string }>('POST', `/api/e9-workbench/batches/${legacyId}/publish`, {
      passed: true,
      forcePublish: true,
      expectedConcurrencyToken: 'tok-g06',
    });
    assert.equal(g06.status, 422);
    assert.equal(g06.body.code, 'BATCH_HAS_BLOCKERS');

    // G07: healthy batch freezes (200, blocked=0) and publishes (200, status='published')
    await api('POST', `/api/e9-workbench/workflows/${healthyWf}/acceptance-cases/generate`, { mode: 'sync' });
    const valOk = await api<{ run: { overallGateStatus: string } }>('POST', `/api/e9-workbench/workflows/${healthyWf}/validation/run`, {});
    assert.equal(valOk.body.run.overallGateStatus, 'passed');

    const g07Freeze = await api<{ batch: { id: string; status: string; concurrencyToken: string; validationSummary: { blocked: number } } }>(
      'POST',
      '/api/e9-workbench/batches/freeze',
      { batchName: 'G07-正常批次', workflowIds: [healthyWf], expectedConfigurations: await expCfgs([healthyWf]) }
    );
    assert.equal(g07Freeze.status, 200);
    assert.equal(g07Freeze.body.batch.status, 'frozen');
    assert.equal(g07Freeze.body.batch.validationSummary.blocked, 0);

    const g07Pub = await api<{ batch: { id: string; status: string } }>(
      'POST',
      `/api/e9-workbench/batches/${g07Freeze.body.batch.id}/publish`,
      { expectedConcurrencyToken: g07Freeze.body.batch.concurrencyToken }
    );
    assert.equal(g07Pub.status, 200);
    assert.equal(g07Pub.body.batch.status, 'published');

    // G08: rollbackBatch, stopWorkflow, and kill-switch remain unblocked even while draft is broken!
    await setupPaymentWorkflow(api, { workflowId: healthyWf, formKind: 'generic', amountUnit: 'wan', threshold: 99999 });
    const stopRes = await api('POST', `/api/e9-workbench/workflows/${healthyWf}/stop`, { reason: 'G08 emergency stop' });
    assert.equal(stopRes.status, 200);
    const rbRes = await api<{ batch: { status: string } }>('POST', `/api/e9-workbench/batches/${g07Freeze.body.batch.id}/rollback`, {
      reason: 'G08 emergency rollback',
    });
    assert.equal(rbRes.status, 200);
    assert.equal(rbRes.body.batch.status, 'rolled_back');
    const ksOn = await api('POST', '/api/e9-workbench/kill-switch', { enabled: true, reason: 'G08 emergency' });
    assert.equal(ksOn.status, 200);
    const ksOff = await api('POST', '/api/e9-workbench/kill-switch', { enabled: false, reason: 'G08 resume' });
    assert.equal(ksOff.status, 200);
  } finally {
    await cleanup();
  }
});
