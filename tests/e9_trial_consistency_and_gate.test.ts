import assert from 'node:assert/strict';
import { buildExpectedFreezeConfigFromDetail, buildExpectedRevisionFromDetail } from './helpers/e9RevisionHelper.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createHAFlowApp } from '../server/app.ts';

interface ApiResp<T = Record<string, unknown>> {
  status: number;
  body: T;
}

async function startTempServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-e9-p0-gate-'));
  const dbPath = path.join(tmpDir, 'haflow.sqlite');
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = 'GateTest-Password-2026!';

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
  const loginBody = (await loginRes.json()) as { token?: string; user?: { id: string; name: string } };
  assert.equal(loginRes.status, 200, 'admin login should succeed');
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

async function setupWorkflow301(
  api: <T = Record<string, unknown>>(method: string, urlPath: string, body?: unknown) => Promise<ApiResp<T>>,
  opts?: {
    amountUnit?: 'yuan' | 'wan' | 'unknown';
    mapContractFields?: boolean;
    mapHistoricalPaid?: boolean;
    threshold?: number;
    thresholdOp?: 'gt' | 'gte' | 'lt' | 'lte';
    enableInvoiceRule?: boolean;
    workflowId?: string;
  }
) {
  const wfId = opts?.workflowId || '301';
  const amtUnit = opts?.amountUnit || 'wan';
  const mapContract = opts?.mapContractFields ?? true;
  const mapHist = opts?.mapHistoricalPaid ?? mapContract;
  const threshold = opts?.threshold ?? 50000;

  const imp = await api('POST', '/api/e9-workbench/inventory/import', {
    manifestText: `${wfId},对公付款测试流程-${wfId},财务资金,-42,1,active`,
  });
  assert.equal(imp.status, 200);

  const entries: Array<Record<string, unknown>> = [
    {
      semanticKey: 'title',
      semanticLabel: '单据标题',
      physicalFieldId: 'requestname',
      fieldType: 'text',
      source: 'wfform_main',
      visibility: 'visible',
      required: true,
    },
    {
      semanticKey: 'amount',
      semanticLabel: '本次付款金额',
      physicalFieldId: 'field10004',
      fieldType: 'currency',
      source: 'wfform_main',
      visibility: 'visible',
      unit: amtUnit,
      required: true,
    },
    {
      semanticKey: 'paymentType',
      semanticLabel: '付款类型',
      physicalFieldId: 'field10005',
      fieldType: 'select',
      source: 'wfform_main',
      visibility: 'visible',
      required: true,
    },
  ];
  if (mapContract) {
    entries.push(
      {
        semanticKey: 'hasContract',
        semanticLabel: '是否有合同',
        physicalFieldId: 'field10010',
        fieldType: 'boolean',
        source: 'wfform_main',
        visibility: 'visible',
        required: false,
      },
      {
        semanticKey: 'contractAmountYuan',
        semanticLabel: '合同总金额',
        physicalFieldId: 'field10011',
        fieldType: 'currency',
        source: 'wfform_main',
        visibility: 'visible',
        unit: amtUnit,
        required: false,
      }
    );
  }
  if (mapHist) {
    entries.push({
      semanticKey: 'historicalPaidYuan',
      semanticLabel: '历史已付金额',
      physicalFieldId: 'field10012',
      fieldType: 'currency',
      source: 'wfform_main',
      visibility: 'visible',
      unit: amtUnit,
      required: false,
    });
  }

  const mapDetail = await api('GET', `/api/e9-workbench/workflows/${wfId}/detail`);
  const mapRes = await api('POST', `/api/e9-workbench/workflows/${wfId}/field-mapping`, {
    formKind: 'expense_payment',
    expectedRevision: buildExpectedRevisionFromDetail(mapDetail.body, 'mapping'),
    entries,
  });
  assert.equal(mapRes.status, 200);

  const rules: Array<Record<string, unknown>> = [
    {
      ruleCode: 'PAY_TYPE_INVOICE',
      name: '含票付款须具备已核验发票',
      layer: 'hard_guardrail',
      enabled: opts?.enableInvoiceRule ?? true,
      immutable: true,
      action: 'block',
      policyRef: '财务内控红线',
      sourceOrigin: 'builtin',
    },
    {
      ruleCode: 'PAY_CONTRACT_CAP',
      name: '合同累计付款上限校验',
      layer: 'workflow_node',
      enabled: true,
      action: 'must_review',
      policyRef: '合同付款管理规定',
      sourceOrigin: 'builtin',
    },
    {
      ruleCode: 'PARAM_APPROVAL_THRESHOLD',
      name: '大额付款升级复核阈值',
      layer: 'global_fallback',
      enabled: true,
      action: 'warn',
      policyRef: '分级授权审批表',
      operator: opts?.thresholdOp || 'gt',
      params: { threshold },
      sourceOrigin: 'consultant',
    },
  ];
  const ruleDetail = await api('GET', `/api/e9-workbench/workflows/${wfId}/detail`);
  const ruleRes = await api('POST', `/api/e9-workbench/workflows/${wfId}/rules`, {
    formKind: 'expense_payment',
    expectedRevision: buildExpectedRevisionFromDetail(ruleDetail.body, 'rules'),
    rules,
  });
  assert.equal(ruleRes.status, 200);
  return wfId;
}

interface DryRunResp {
  result: {
    overallStatus: 'pass' | 'needs_action' | 'unverified';
    normalizedFields: Record<string, unknown>;
    findings: Array<{ code: string; status: string; detail: string }>;
    amountReconciliation?: {
      amount?: {
        inputValue: unknown;
        inputUnitBasis: string;
        mappedUnit: string;
        conversionApplied: boolean;
        multiplier: number;
        normalizedYuan: number | null;
        normalizedFen: number | null;
      };
    };
    contractReconciliation?: {
      hasContract: boolean | 'unknown';
      status: string;
      contractAmountYuan: number | null;
      historicalPaidYuan: number | null;
      currentPaymentYuan: number | null;
      cumulativeYuan: number | null;
      remainingBeforeYuan: number | null;
      remainingAfterYuan: number | null;
      exceededYuan: number | null;
    };
    productionDataReadiness?: {
      ready: boolean;
      missingSources: Array<{ semanticKey: string; reason: string }>;
    };
  };
}

// ===========================================================================
// Group A: Amount & Unit Conversion (A01-A12)
// ===========================================================================

test('A01-A12: Amount unit conversion, exact fen precision, and invalid input handling', async () => {
  const { api, cleanup } = await startTempServer();
  try {
    // A01: mapping=wan, synthetic input 30000 yuan -> stays 30000, does NOT trigger 50000 threshold!
    await setupWorkflow301(api, { workflowId: '301', amountUnit: 'wan', threshold: 50000 });
    const a01 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '301',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: { amount: 30000, currentPaymentYuan: 30000, paymentType: '预付款', hasContract: false },
    });
    assert.equal(a01.status, 200);
    assert.equal(a01.body.result.normalizedFields.amount, 30000, 'A01: 30000 yuan must NOT be double-converted to 300000000');
    assert.equal(
      a01.body.result.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status,
      'pass',
      'A01: 30000 must pass 50000 threshold'
    );

    // A02: mapping=wan, synthetic input 60000 yuan -> stays 60000, triggers 50000 threshold
    const a02 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '301',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: { amount: 60000, paymentType: '预付款', hasContract: false },
    });
    assert.equal(a02.body.result.normalizedFields.amount, 60000);
    assert.equal(a02.body.result.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'warning');

    // A03: mapping=yuan, synthetic input 30000 -> 30000, no warning
    await setupWorkflow301(api, { workflowId: '302', amountUnit: 'yuan', threshold: 50000 });
    const a03 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '302',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: { amount: 30000, paymentType: '预付款', hasContract: false },
    });
    assert.equal(a03.body.result.normalizedFields.amount, 30000);
    assert.equal(a03.body.result.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'pass');

    // A04: mapping=yuan, synthetic input 60000 -> 60000, triggers warning
    const a04 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '302',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: { amount: 60000, paymentType: '预付款', hasContract: false },
    });
    assert.equal(a04.body.result.normalizedFields.amount, 60000);
    assert.equal(a04.body.result.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'warning');

    // A05: mapping=wan, physical raw E9 field field10004 = 3 -> converts ONCE to 30000 yuan!
    const a05 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '301',
      mode: 'masked_replay',
      formKind: 'expense_payment',
      rawFields: { field10004: 3, field10005: '预付款', field10010: false },
    });
    assert.equal(a05.body.result.normalizedFields.amount, 30000, 'A05: raw physical field 3 wan -> 30000 yuan');
    assert.equal(a05.body.result.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'pass');

    // A06: mapping=wan, physical raw E9 field field10004 = 6 -> converts ONCE to 60000 yuan!
    const a06 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '301',
      mode: 'masked_replay',
      formKind: 'expense_payment',
      rawFields: { field10004: 6, field10005: '预付款', field10010: false },
    });
    assert.equal(a06.body.result.normalizedFields.amount, 60000, 'A06: raw physical field 6 wan -> 60000 yuan');
    assert.equal(a06.body.result.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'warning');

    // A07: mapping=wan, exact boundary 50000.00 (5 wan) under gt -> NOT triggered
    const a07 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '301',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: { amount: 50000, paymentType: '预付款', hasContract: false },
    });
    assert.equal(a07.body.result.normalizedFields.amount, 50000);
    assert.equal(a07.body.result.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'pass');

    // A08: mapping=wan, exact boundary 50000.01 under gt -> TRIGGERED!
    const a08 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '301',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: { amount: 50000.01, paymentType: '预付款', hasContract: false },
    });
    assert.equal(a08.body.result.normalizedFields.amount, 50000.01);
    assert.equal(a08.body.result.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'warning');

    // A09: negative amount -100 -> rejected as unverified (not silently treated as pass!)
    const a09 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '301',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: { amount: -100, paymentType: '预付款', hasContract: false },
    });
    assert.equal(a09.body.result.overallStatus, 'unverified', 'A09: negative amount must fail-closed as unverified');

    // A10: empty amount '' -> unverified (never coerced to 0!)
    const a10 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '301',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: { amount: '', paymentType: '预付款', hasContract: false },
    });
    assert.equal(a10.body.result.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'unverified');
    assert.equal(a10.body.result.normalizedFields.amount, undefined);

    // A11: non-numeric amount 'abc' -> unverified
    const a11 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '301',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: { amount: 'abc', paymentType: '预付款', hasContract: false },
    });
    assert.equal(a11.body.result.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'unverified');
    assert.equal(a11.body.result.overallStatus, 'unverified');

    // A12: mapping=unknown unit on raw physical field -> unverified
    await setupWorkflow301(api, { workflowId: '303', amountUnit: 'unknown', threshold: 50000 });
    const a12 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '303',
      mode: 'masked_replay',
      formKind: 'expense_payment',
      rawFields: { field10004: 3, field10005: '预付款', field10010: false },
    });
    assert.equal(a12.body.result.overallStatus, 'unverified');
    assert.ok(a12.body.result.findings.some((f) => f.code.startsWith('UNIT_CHECK_') && f.status === 'unverified'));
  } finally {
    await cleanup();
  }
});

// ===========================================================================
// Group B: Contract Cumulative Payment (B01-B12)
// ===========================================================================

test('B01-B12: Contract reconciliation with unmapped synthetic fields, exact fen math, and tri-state semantics', async () => {
  const { api, cleanup } = await startTempServer();
  try {
    // Setup 310 with NO contract field mappings (reproduces P0-02!)
    await setupWorkflow301(api, {
      workflowId: '310',
      amountUnit: 'wan',
      mapContractFields: false,
      mapHistoricalPaid: false,
      threshold: 50000,
    });

    // B01: contract=100000, hist=90000, curr=30000 -> warning, cumulative=120000, exceeded=20000 (even unmapped in synthetic!)
    const b01 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '310',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: {
        hasContract: true,
        contractAmountYuan: 100000,
        historicalPaidYuan: 90000,
        amount: 30000,
        paymentType: '预付款',
      },
    });
    const b01Cap = b01.body.result.findings.find((f) => f.code === 'PAY_CONTRACT_CAP');
    assert.equal(b01Cap?.status, 'warning', `B01 failed: ${b01Cap?.detail}`);
    assert.equal(b01.body.result.contractReconciliation?.cumulativeYuan, 120000);
    assert.equal(b01.body.result.contractReconciliation?.exceededYuan, 20000);

    // B02: contract=100000, hist=70000, curr=30000 -> pass, remaining=0
    const b02 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '310',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: {
        hasContract: true,
        contractAmountYuan: 100000,
        historicalPaidYuan: 70000,
        amount: 30000,
        paymentType: '预付款',
      },
    });
    assert.equal(b02.body.result.findings.find((f) => f.code === 'PAY_CONTRACT_CAP')?.status, 'pass');
    assert.equal(b02.body.result.contractReconciliation?.remainingAfterYuan, 0);

    // B03: contract=100000, hist=60000, curr=30000 -> pass, remaining=10000
    const b03 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '310',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: {
        hasContract: true,
        contractAmountYuan: 100000,
        historicalPaidYuan: 60000,
        amount: 30000,
        paymentType: '预付款',
      },
    });
    assert.equal(b03.body.result.findings.find((f) => f.code === 'PAY_CONTRACT_CAP')?.status, 'pass');
    assert.equal(b03.body.result.contractReconciliation?.remainingAfterYuan, 10000);

    // B04: contract=100000, hist=70000, curr=30000.01 -> OVERRUN by 0.01元! (fixes old +0.01 epsilon bug!)
    const b04 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '310',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: {
        hasContract: true,
        contractAmountYuan: 100000,
        historicalPaidYuan: 70000,
        amount: 30000.01,
        paymentType: '预付款',
      },
    });
    const b04Cap = b04.body.result.findings.find((f) => f.code === 'PAY_CONTRACT_CAP');
    assert.equal(b04Cap?.status, 'warning', `B04 0.01 overrun must trigger warning! got ${b04Cap?.status}: ${b04Cap?.detail}`);
    assert.equal(b04.body.result.contractReconciliation?.exceededYuan, 0.01);

    // B05: hist=0 (explicit zero!) -> NOT missing, computed as 0 + 30000 = 30000 <= 100000 -> pass
    const b05 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '310',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: {
        hasContract: true,
        contractAmountYuan: 100000,
        historicalPaidYuan: 0,
        amount: 30000,
        paymentType: '预付款',
      },
    });
    assert.equal(b05.body.result.findings.find((f) => f.code === 'PAY_CONTRACT_CAP')?.status, 'pass');
    assert.equal(b05.body.result.contractReconciliation?.historicalPaidYuan, 0);

    // B06: hist missing (omitted) -> unverified!
    const b06 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '310',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: {
        hasContract: true,
        contractAmountYuan: 100000,
        amount: 30000,
        paymentType: '预付款',
      },
    });
    assert.equal(b06.body.result.findings.find((f) => f.code === 'PAY_CONTRACT_CAP')?.status, 'unverified');

    // B07: hist negative -1 -> unverified!
    const b07 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '310',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: {
        hasContract: true,
        contractAmountYuan: 100000,
        historicalPaidYuan: -1,
        amount: 30000,
        paymentType: '预付款',
      },
    });
    assert.equal(b07.body.result.findings.find((f) => f.code === 'PAY_CONTRACT_CAP')?.status, 'unverified');

    // B08: hist non-numeric 'abc' -> unverified!
    const b08 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '310',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: {
        hasContract: true,
        contractAmountYuan: 100000,
        historicalPaidYuan: 'abc',
        amount: 30000,
        paymentType: '预付款',
      },
    });
    assert.equal(b08.body.result.findings.find((f) => f.code === 'PAY_CONTRACT_CAP')?.status, 'unverified');

    // B09: contractAmount=0 -> unverified!
    const b09 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '310',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: {
        hasContract: true,
        contractAmountYuan: 0,
        historicalPaidYuan: 0,
        amount: 30000,
        paymentType: '预付款',
      },
    });
    assert.equal(b09.body.result.findings.find((f) => f.code === 'PAY_CONTRACT_CAP')?.status, 'unverified');

    // B10: hasContract=false -> pass (skips cumulative overrun)
    const b10 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '310',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: {
        hasContract: false,
        amount: 30000,
        paymentType: '预付款',
      },
    });
    assert.equal(b10.body.result.findings.find((f) => f.code === 'PAY_CONTRACT_CAP')?.status, 'pass');

    // B11: hasContract missing/unknown -> unverified!
    const b11 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '310',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: {
        hasContract: 'unknown',
        amount: 30000,
        paymentType: '预付款',
      },
    });
    assert.equal(b11.body.result.findings.find((f) => f.code === 'PAY_CONTRACT_CAP')?.status, 'unverified');

    // B12: contractAmountYuan=100000 with mapping=wan in synthetic -> NOT double-converted to 10亿!
    await setupWorkflow301(api, { workflowId: '311', amountUnit: 'wan', mapContractFields: true });
    const b12 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '311',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: {
        hasContract: true,
        contractAmountYuan: 100000,
        historicalPaidYuan: 90000,
        amount: 30000,
        paymentType: '预付款',
      },
    });
    assert.equal(b12.body.result.contractReconciliation?.contractAmountYuan, 100000);
    assert.equal(b12.body.result.contractReconciliation?.historicalPaidYuan, 90000);
    assert.equal(b12.body.result.contractReconciliation?.exceededYuan, 20000);
    assert.equal(b12.body.result.findings.find((f) => f.code === 'PAY_CONTRACT_CAP')?.status, 'warning');
  } finally {
    await cleanup();
  }
});

// ===========================================================================
// Group C: Dry-Run & Release Quality Gate (C01-C10)
// ===========================================================================

test('C01-C10: Acceptance cases, release gate blocking, hash invalidation, bypass prevention, and rollback safety', async () => {
  const { api, instance, cleanup } = await startTempServer();
  try {
    const wfId = await setupWorkflow301(api, { workflowId: '320', amountUnit: 'wan', threshold: 50000 });
    const countFrozen = () =>
      (instance.db.db.prepare("SELECT COUNT(*) AS c FROM e9_workflow_batches WHERE status = 'frozen'").get() as { c: number }).c;

    const expCfg = async (id: string) => [buildExpectedFreezeConfigFromDetail((await api('GET', `/api/e9-workbench/workflows/${id}/detail`)).body)];

    // C01: No acceptance cases / no validation run -> freeze MUST fail with 422 and create 0 frozen batches!
    const c01 = await api<{ code?: string; blockingReport?: { blocked: number } }>(
      'POST',
      '/api/e9-workbench/batches/freeze',
      { batchName: 'C01-未验证批次', workflowIds: [wfId], expectedConfigurations: await expCfg(wfId) }
    );
    assert.equal(c01.status, 422);
    assert.equal(c01.body.code, 'BATCH_FREEZE_BLOCKED');
    assert.equal(c01.body.blockingReport?.blocked, 1, 'C01: unvalidated workflow must be blocked at freeze');
    assert.equal(countFrozen(), 0, 'C01: failed freeze must NOT create a frozen batch');

    // C02: Auto-generate required template cases & save a failing required case -> validation & freeze blocked!
    const gen = await api<{ cases: Array<{ id: string }> }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/acceptance-cases/generate`,
      {}
    );
    assert.equal(gen.status, 200);
    assert.ok(gen.body.cases.length >= 4, 'should auto-generate rule boundary cases');

    const badCase = await api<{ acceptanceCase: { id: string } }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/acceptance-cases`,
      {
        name: '故意填错预期的阻断用例',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 30000, paymentType: '预付款', hasContract: false },
        expectedAmountYuan: 99999, // WRONG on purpose!
        expectedStatus: 'pass',
        required: true,
      }
    );
    assert.equal(badCase.status, 200);

    const runBad = await api<{ run: { overallGateStatus: string; failedCases: number } }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/validation/run`,
      {}
    );
    assert.equal(runBad.status, 200);
    assert.equal(runBad.body.run.overallGateStatus, 'blocked', 'C02: wrong expected amount must block gate');
    assert.ok(runBad.body.run.failedCases >= 1);

    const c02Freeze = await api<{ code?: string; blockingReport?: { blocked: number } }>(
      'POST',
      '/api/e9-workbench/batches/freeze',
      { batchName: 'C02-失败用例批次', workflowIds: [wfId], expectedConfigurations: await expCfg(wfId) }
    );
    assert.equal(c02Freeze.status, 422);
    assert.equal(c02Freeze.body.code, 'BATCH_FREEZE_BLOCKED');
    assert.equal(c02Freeze.body.blockingReport?.blocked, 1, 'C02: failed required case must block freeze');
    assert.equal(countFrozen(), 0, 'C02: failed freeze must NOT create a frozen batch');

    // C03: Fix the case -> validation passes -> freeze & publish succeed!
    const fixCase = await api(
      'PUT',
      `/api/e9-workbench/workflows/${wfId}/acceptance-cases/${badCase.body.acceptanceCase.id}`,
      { expectedAmountYuan: 30000 }
    );
    assert.equal(fixCase.status, 200);

    // C04: Before re-running validation, old run is stale -> freeze MUST block with 422!
    const c04Freeze = await api<{ code?: string; blockingReport?: { blocked: number } }>(
      'POST',
      '/api/e9-workbench/batches/freeze',
      { batchName: 'C04-改用例未重跑', workflowIds: [wfId], expectedConfigurations: await expCfg(wfId) }
    );
    assert.equal(c04Freeze.status, 422);
    assert.equal(c04Freeze.body.code, 'BATCH_FREEZE_BLOCKED');
    assert.equal(c04Freeze.body.blockingReport?.blocked, 1, 'C04: editing acceptance case must invalidate previous validation');
    assert.equal(countFrozen(), 0, 'C04: stale validation must NOT create a frozen batch');

    // Now re-run validation -> passes!
    const runOk = await api<{ run: { overallGateStatus: string; failedCases: number } }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/validation/run`,
      {}
    );
    assert.equal(runOk.body.run.overallGateStatus, 'passed');
    assert.equal(runOk.body.run.failedCases, 0);

    // Freeze & publish OK!
    const okFreeze = await api<{ batch: { id: string; concurrencyToken: string; validationSummary: { blocked: number } } }>(
      'POST',
      '/api/e9-workbench/batches/freeze',
      { batchName: 'C03-通过批次', workflowIds: [wfId], expectedConfigurations: await expCfg(wfId) }
    );
    assert.equal(okFreeze.status, 200);
    assert.equal(okFreeze.body.batch.validationSummary.blocked, 0);

    // C09: Legacy anomalous frozen batch (status='frozen', blocked=1) + bypass flags MUST fail publish with 422!
    const legacyBatchId = 'E9BAT-LEGACY-BLOCKED-C09';
    const ts = new Date().toISOString();
    instance.db.db.prepare(`
      INSERT INTO e9_workflow_batches (
        id, batch_name, description, status, idempotency_key,
        target_workflow_ids_json, frozen_manifest_json, gray_scope_json,
        prior_bindings_snapshot_json, confirmation_notes, validation_summary_json,
        config_epoch_at_freeze, concurrency_token, failure_reason,
        created_by, created_at, frozen_at, updated_at
      ) VALUES (?, ?, '', 'frozen', NULL, ?, ?, '{}', '{}', '', ?, 1, 'legacy-tok', '', 'test', ?, ?, ?)
    `).run(
      legacyBatchId,
      'C09-历史异常冻结批次',
      JSON.stringify([wfId]),
      JSON.stringify([{ workflowId: wfId, workflowName: 'legacy', compatibilityCheck: 'blocked' }]),
      JSON.stringify({ total: 1, passed: 0, blocked: 1, warnings: 0 }),
      ts,
      ts,
      ts
    );
    const bypassAttempt = await api<{ code?: string }>(
      'POST',
      `/api/e9-workbench/batches/${legacyBatchId}/publish`,
      { passed: true, validationStatus: 'passed', forcePublish: true }
    );
    assert.equal(bypassAttempt.status, 422, 'C09: client forcePublish/passed must NOT bypass gate');
    assert.equal(bypassAttempt.body.code, 'BATCH_HAS_BLOCKERS');

    // Publish valid batch
    const okPub = await api<{ batch: { id: string; status: string } }>(
      'POST',
      `/api/e9-workbench/batches/${okFreeze.body.batch.id}/publish`,
      { expectedConcurrencyToken: okFreeze.body.batch.concurrencyToken }
    );
    assert.equal(okPub.status, 200);
    assert.equal(okPub.body.batch.status, 'published');

    // C09b: Direct config-assets publish on e9.process.* must be blocked!
    const procAssets = await api<{ items: Array<{ assetId: string; assetKey: string }> }>(
      'GET',
      '/api/config-assets?assetType=process_config'
    );
    const e9Proc = (procAssets.body.items || []).find((a) => a.assetKey === `e9.process.${wfId}`);
    assert.ok(e9Proc, 'process_config asset should exist');
    const directPub = await api('POST', `/api/config-assets/${e9Proc!.assetId}/publish`, {});
    assert.equal(directPub.status, 422, 'C09b: direct config-assets publish must NOT bypass E9 release gate');

    // C05: Modify threshold rule -> previous validation invalidated -> freeze blocked with 422!
    await setupWorkflow301(api, { workflowId: wfId, amountUnit: 'wan', threshold: 20000 });
    const c05Freeze = await api<{ code?: string; blockingReport?: { blocked: number } }>(
      'POST',
      '/api/e9-workbench/batches/freeze',
      { batchName: 'C05-改阈值未重跑', workflowIds: [wfId], expectedConfigurations: await expCfg(wfId) }
    );
    assert.equal(c05Freeze.status, 422);
    assert.equal(c05Freeze.body.code, 'BATCH_FREEZE_BLOCKED');
    assert.equal(c05Freeze.body.blockingReport?.blocked, 1, 'C05: changing threshold must invalidate previous validation');

    // C06: Modify mapping unit -> previous validation invalidated -> freeze blocked!
    const runAfterTh = await api<{ run: { overallGateStatus: string } }>('POST', `/api/e9-workbench/workflows/${wfId}/validation/run`, {});
    assert.equal(runAfterTh.body.run.overallGateStatus, 'blocked', 'existing 30000 case expecting pass/no-hit should fail under new 20000 threshold');

    // C07: Modify rule operator from gt -> gte -> hash changes & invalidates!
    await setupWorkflow301(api, { workflowId: wfId, amountUnit: 'yuan', threshold: 50000, thresholdOp: 'gte' });
    const c07Freeze = await api<{ code?: string; blockingReport?: { blocked: number } }>(
      'POST',
      '/api/e9-workbench/batches/freeze',
      { batchName: 'C07-改运算符未重跑', workflowIds: [wfId], expectedConfigurations: await expCfg(wfId) }
    );
    assert.equal(c07Freeze.status, 422);
    assert.equal(c07Freeze.body.code, 'BATCH_FREEZE_BLOCKED');
    assert.equal(c07Freeze.body.blockingReport?.blocked, 1, 'C07: changing unit/operator must invalidate previous validation');

    // C08: Required case expecting warning/hit when rule actually passes -> fails!
    const c08Case = await api<{ acceptanceCase: { id: string } }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/acceptance-cases`,
      {
        name: 'C08-误判风险用例',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 1000, paymentType: '预付款', hasContract: false },
        expectedHitRuleCodes: ['PARAM_APPROVAL_THRESHOLD'],
        required: true,
      }
    );
    const c08Run = await api<{ run: { overallGateStatus: string } }>('POST', `/api/e9-workbench/workflows/${wfId}/validation/run`, {});
    assert.equal(c08Run.body.run.overallGateStatus, 'blocked', 'C08: expected risk hit not occurring must block');
    await api('DELETE', `/api/e9-workbench/workflows/${wfId}/acceptance-cases/${c08Case.body.acceptanceCase.id}`);

    // C10: Rollback batch & kill-switch MUST work even when draft validation is blocked!
    const rbRes = await api<{ batch: { status: string } }>(
      'POST',
      `/api/e9-workbench/batches/${okFreeze.body.batch.id}/rollback`,
      {}
    );
    assert.equal(rbRes.status, 200, 'C10: rollback must never be blocked by draft validation failure');
    assert.equal(rbRes.body.batch.status, 'rolled_back');

    const ksOn = await api('POST', '/api/e9-workbench/kill-switch', { enabled: true, reason: 'emergency test' });
    assert.equal(ksOn.status, 200);
    await api('POST', '/api/e9-workbench/kill-switch', { enabled: false, reason: 'resume' });
  } finally {
    await cleanup();
  }
});

// ===========================================================================
// Group D: Composite Scenarios (D01-D06)
// ===========================================================================

test('D01-D06: Cross-check unit + contract + invoice + production data readiness + multi-round dry-run isolation', async () => {
  const { api, instance, cleanup } = await startTempServer();
  try {
    // D01: mapping=wan, synthetic 30000 + contract overrun (100000, 90000, 30000)
    await setupWorkflow301(api, { workflowId: '330', amountUnit: 'wan', threshold: 50000 });
    const d01 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '330',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: {
        amount: 30000,
        paymentType: '含票付款',
        hasContract: true,
        contractAmountYuan: 100000,
        historicalPaidYuan: 90000,
      },
    });
    assert.equal(d01.body.result.normalizedFields.amount, 30000);
    assert.equal(d01.body.result.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'pass');
    assert.equal(d01.body.result.findings.find((f) => f.code === 'PAY_CONTRACT_CAP')?.status, 'warning');
    assert.equal(d01.body.result.findings.find((f) => f.code === 'PAY_TYPE_INVOICE')?.status, 'unverified');

    // D02: mapping=wan, synthetic 60000 + contract pass (100000, 10000, 60000)
    const d02 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '330',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: {
        amount: 60000,
        paymentType: '预付款',
        hasContract: true,
        contractAmountYuan: 100000,
        historicalPaidYuan: 10000,
      },
    });
    assert.equal(d02.body.result.normalizedFields.amount, 60000);
    assert.equal(d02.body.result.findings.find((f) => f.code === 'PARAM_APPROVAL_THRESHOLD')?.status, 'warning');
    assert.equal(d02.body.result.findings.find((f) => f.code === 'PAY_CONTRACT_CAP')?.status, 'pass');

    // D03: masked_replay raw E9 (wan): field10004=3, field10011=10, field10012=9 -> 30000, 100000, 90000 -> overrun 20000!
    const d03 = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '330',
      mode: 'masked_replay',
      formKind: 'expense_payment',
      rawFields: {
        field10004: 3,
        field10005: '预付款',
        field10010: true,
        field10011: 10,
        field10012: 9,
      },
    });
    assert.equal(d03.body.result.normalizedFields.amount, 30000);
    assert.equal(d03.body.result.contractReconciliation?.exceededYuan, 20000);
    assert.equal(d03.body.result.findings.find((f) => f.code === 'PAY_CONTRACT_CAP')?.status, 'warning');

    // D04: Synthetic passes logic with historicalPaidYuan, but formal mapping lacks historicalPaidYuan -> production readiness blocks!
    await setupWorkflow301(api, {
      workflowId: '331',
      amountUnit: 'wan',
      mapContractFields: true,
      mapHistoricalPaid: false,
      threshold: 50000,
    });
    const d04Dry = await api<DryRunResp>('POST', '/api/e9-workbench/dry-run', {
      workflowId: '331',
      mode: 'synthetic',
      formKind: 'expense_payment',
      rawFields: {
        amount: 30000,
        paymentType: '预付款',
        hasContract: true,
        contractAmountYuan: 100000,
        historicalPaidYuan: 10000,
      },
    });
    assert.equal(d04Dry.body.result.findings.find((f) => f.code === 'PAY_CONTRACT_CAP')?.status, 'pass');
    assert.equal(d04Dry.body.result.productionDataReadiness?.ready, false, 'D04: missing historicalPaidYuan mapping must flag not ready');
    assert.ok(
      d04Dry.body.result.productionDataReadiness?.missingSources.some((m) => m.semanticKey === 'historicalPaidYuan')
    );

    await api('POST', '/api/e9-workbench/workflows/331/acceptance-cases/generate', {});
    const d04Run = await api<{ run: { overallGateStatus: string; missingProdSources: Array<{ semanticKey: string }> } }>(
      'POST',
      '/api/e9-workbench/workflows/331/validation/run',
      {}
    );
    assert.equal(d04Run.body.run.overallGateStatus, 'blocked', 'D04: missing required production source must block publish');

    // D05: Zero ledger writes after all dry-runs!
    const officialLedgerCount = (
      instance.db.db.prepare('SELECT COUNT(*) as c FROM embed_prereview_ledger').get() as { c: number }
    ).c;
    assert.equal(officialLedgerCount, 0, 'D05: dry-runs and validation runs must NEVER write official ledger');

    // D06: Re-save valid draft -> generate -> run -> freeze -> publish produces exact runtime parity with dry-run!
    await api('POST', '/api/e9-workbench/workflows/330/acceptance-cases/generate', {});
    const d06Val = await api<{ run: { overallGateStatus: string } }>('POST', '/api/e9-workbench/workflows/330/validation/run', {});
    assert.equal(d06Val.body.run.overallGateStatus, 'passed');
    const d06Detail = await api('GET', '/api/e9-workbench/workflows/330/detail');
    const d06Fr = await api<{ batch: { id: string; concurrencyToken: string; validationSummary: { blocked: number } } }>(
      'POST',
      '/api/e9-workbench/batches/freeze',
      { batchName: 'D06-一致性批次', workflowIds: ['330'], expectedConfigurations: [buildExpectedFreezeConfigFromDetail(d06Detail.body)] }
    );
    assert.equal(d06Fr.body.batch.validationSummary.blocked, 0);
    const d06Pub = await api<{ batch: { status: string } }>(
      'POST',
      `/api/e9-workbench/batches/${d06Fr.body.batch.id}/publish`,
      { expectedConcurrencyToken: d06Fr.body.batch.concurrencyToken }
    );
    assert.equal(d06Pub.body.batch.status, 'published');
  } finally {
    await cleanup();
  }
});

// Simulate metadata becoming available after an older draft was accepted.
for (const stage of ['field-mapping', 'drafts', 'validation', 'freeze', 'publish']) {
  test(`301 financial mapping integrity: ${stage} checks physical sources independently`, async () => {
    const { api, instance, cleanup } = await startTempServer();
    try {
      await setupWorkflow301(api);
      const inventory = await api('POST', '/api/e9-workbench/inventory/import', {
        items: [{ workflowId: '301', workflowName: '付款流程', formId: '-42', isBill: '1', e9Status: 'active',
          fields: [
            { fieldId: 'field10004', fieldLabel: '本次付款金额', fieldName: 'amount', fieldType: 'currency' },
            { fieldId: 'field10011', fieldLabel: '合同总金额', fieldName: 'contract_amt', fieldType: 'currency' },
            { fieldId: 'field10012', fieldLabel: '历史已付金额', fieldName: 'hist_paid', fieldType: 'currency' },
          ] }],
      });
      assert.equal(inventory.status, 200);
      const root = '/api/e9-workbench/workflows/301';
      const freeze = async () => {
        const detail = await api('GET', root + '/detail');
        return api<{ batch: { id: string; concurrencyToken: string } }>('POST', '/api/e9-workbench/batches/freeze', {
          batchName: '301 来源复核', workflowIds: ['301'],
          expectedConfigurations: [buildExpectedFreezeConfigFromDetail(detail.body)],
        });
      };
      const validate = () => api<{run: {overallGateStatus: string; missingProdSources: {reason: string}[]}}>('POST', root + '/validation/run', {});
      await api('POST', root + '/acceptance-cases/generate', {});
      assert.equal((await validate()).body.run.overallGateStatus, 'passed');
      const batch = stage === 'publish' ? (await freeze()).body.batch : null;
      const swapped = stage === 'validation' || stage === 'freeze' || stage === 'publish';
      const updated = instance.db.db.prepare('UPDATE e9_workflow_inventory SET fields_snapshot_json = ? WHERE workflow_id = ?').run(JSON.stringify([
        { fieldId: 'field10004', fieldLabel: '本次付款金额' },
        { fieldId: 'field10011', fieldLabel: swapped ? '历史已付金额' : '合同总金额' },
        { fieldId: 'field10012', fieldLabel: swapped ? '合同总金额' : '历史已付金额' },
      ]), '301');
      assert.equal(updated.changes, 1);
      if (stage === 'validation') {
        const run = (await validate()).body.run;
        assert.equal(run.overallGateStatus, 'blocked');
        assert.match(JSON.stringify(run.missingProdSources), /合同总金额/);
      } else if (stage === 'freeze') {
        assert.equal((await freeze()).status, 422);
      } else if (stage === 'publish') {
        assert.ok(batch);
        const result = await api('POST', '/api/e9-workbench/batches/' + batch.id + '/publish', {expectedConcurrencyToken: batch.concurrencyToken});
        assert.equal(result.status, 422);
        assert.match(String(result.body.error), /合同总金额/);
      } else {
        const before = (await api('GET', root + '/detail')).body;
        for (const duplicate of [true, false]) {
          const entries = (before.mappingEntries as Record<string, unknown>[]).map(entry => ({
            ...entry,
            physicalFieldId: entry.semanticKey === 'historicalPaidYuan' ? 'field10011'
              : !duplicate && entry.semanticKey === 'contractAmountYuan' ? 'field10012' : entry.physicalFieldId,
          }));
          const mapping = { formKind: 'expense_payment', expectedRevision: buildExpectedRevisionFromDetail(before, 'mapping'), entries };
          const res = await api('POST', root + '/' + stage, stage === 'drafts' ? { mapping } : mapping);
          assert.equal(res.status, 422);
          assert.equal(res.body.code, 'E9_FINANCIAL_MAPPING_CONFLICT');
          assert.match(String(res.body.error), /历史已付金额/);
          const after = (await api('GET', root + '/detail')).body;
          assert.deepEqual(after.mappingEntries, before.mappingEntries);
          assert.deepEqual(buildExpectedRevisionFromDetail(after, 'mapping'), mapping.expectedRevision);
        }
      }
    } finally { await cleanup(); }
  });
}

test('301 custom labels: swapped bindings, independent live amounts, confirmation, stale versions and publication', async () => {
  const { api, instance, cleanup } = await startTempServer();
  try {
    const root = '/api/e9-workbench/workflows/301';
    const detail = async () => (await api('GET', root + '/detail')).body;
    const validate = async () => (await api<{ run: { overallGateStatus: string } }>('POST', root + '/validation/run', {})).body.run.overallGateStatus;
    const freeze = async () => api<{batch:{id:string;concurrencyToken:string}}>('POST', '/api/e9-workbench/batches/freeze', {
      workflowIds:['301'], batchName:'原单核对', expectedConfigurations:[buildExpectedFreezeConfigFromDetail(await detail())],
    });
    await setupWorkflow301(api, { amountUnit: 'yuan' });
    const fields = [
      { fieldId:'field10004', fieldLabel:'申请支付数', fieldName:'sqje', fieldType:'currency' },
      { fieldId:'field10011', fieldLabel:'截至上期已付款', fieldName:'ljfk', fieldType:'currency' },
      { fieldId:'field10012', fieldLabel:'合同含税总额', fieldName:'hthsze', fieldType:'currency' },
    ];
    const imp = await api('POST','/api/e9-workbench/inventory/import',{ items:[{
      workflowId:'301', workflowName:'自定义付款', formId:'-42', isBill:'1', e9Status:'active', fields,
      nodes:[{nodeId:'finance',nodeType:'approve',nodeName:'财务',canFillComment:true,hiddenFieldIds:[]},
        {nodeId:'hidden',nodeName:'受限',nodeType:'approve',hiddenFieldIds:['field10011']}],
    }] });
    assert.equal(imp.status,200);
    await api('POST',root+'/acceptance-cases/generate',{});
    assert.equal(await validate(),'blocked');
    assert.equal((await freeze()).status,422);
    const login = await api<{user:{id:string;name:string}}>('POST','/api/auth/login',{identifier:'shen.mz@xinghai.cn',password:process.env.DEMO_USER_PASSWORD});
    const user = login.body.user;
    instance.db.upsertWeaverUserMapping({haflowUserId:user.id,e9UserId:'901',e9Workcode:'901',e9LoginId:'901',e9UserName:user.name,departmentName:'财务',active:true},user.id);
    const service = instance.weaverOaService as unknown as Record<string, unknown>;
    const doc = {requestId:'90301',workflowId:'301',formId:'-42',currentNodeId:'finance',
      mainTableFields:fields.map((f,i)=>({fieldName:f.fieldId,fieldLabel:f.fieldLabel,fieldValue:['60000','90000','100000'][i]}))};
    const expected = {amount:'60000',contractAmountYuan:'100000',historicalPaidYuan:'90000'};
    const check = async (ticket?:string, revisionToken?:string) => {
      const rev = (await detail()).revision as {revisionToken:string};
      return api<{ticket:string;code:string;confirmed:boolean}>('POST',root+'/mapping-proof',{
        revisionToken:revisionToken || rev.revisionToken,requestId:'90301',expected,ticket,
        userId:'other',rawFields:expected,confirmed:true,
      });
    };
    assert.equal((await check()).status,503);
    service.getPublicConfigResponse = () => ({envStatus:{restApiReady:true},effective:{apiBaseUrl:'https://e9.test',appId:'test'}});
    service.getWorkflowRequest = async ({userId}:{userId:string}) => {
      assert.equal(userId,'901');
      return {ok:true,mode:'live_http',workflow:doc};
    };
    assert.equal((await check()).body.code,'E9_PROOF_MISMATCH');
    const correct = async () => {
      const current = await detail();
      const entries = (current.mappingEntries as Record<string,unknown>[]).map(e=>({...e,physicalFieldId:
        e.semanticKey==='contractAmountYuan'?'field10012':e.semanticKey==='historicalPaidYuan'?'field10011':e.physicalFieldId}));
      assert.equal((await api('POST',root+'/field-mapping',{entries,formKind:'expense_payment',expectedRevision:buildExpectedRevisionFromDetail(current,'mapping')})).status,200);
    };
    await correct();
    doc.requestId='another';
    assert.equal((await check()).status,409);
    doc.requestId='90301';
    doc.currentNodeId='hidden';
    assert.equal((await check()).status,403);
    doc.currentNodeId='finance';
    doc.mainTableFields[1].fieldValue = '100000';
    expected.historicalPaidYuan = '100000';
    assert.equal((await check()).status, 422, 'equal amounts cannot distinguish a swap');
    doc.mainTableFields[1].fieldValue = '90000';
    expected.historicalPaidYuan = '90000';
    const expired = await check();
    assert.ok(expired.body.ticket);
    instance.db.db.prepare('UPDATE e9_mapping_proofs SET created_ms=0 WHERE ticket=?').run(expired.body.ticket);
    assert.equal((await check(expired.body.ticket)).status, 409);
    const first=await check();
    assert.equal(first.status,200);
    assert.ok(first.body.ticket);
    assert.equal(await validate(),'blocked');
    doc.mainTableFields[1].fieldValue='89000';
    assert.notEqual((await check(first.body.ticket)).status,200);
    doc.mainTableFields[1].fieldValue='90000';
    const oldRev=((await detail()).revision as {revisionToken:string}).revisionToken;
    await correct();
    assert.equal((await check(first.body.ticket,oldRev)).status,409);
    const fresh=await check();
    assert.ok(fresh.body.ticket);
    assert.equal((await check(fresh.body.ticket)).body.confirmed,true);
    assert.equal((await check(fresh.body.ticket)).status,409);
    assert.equal((await freeze()).status,422, 'confirmation does not replace a new validation run');
    assert.equal(await validate(),'passed');
    const frozen=await freeze();
    assert.equal(frozen.status,200);
    const batch=frozen.body.batch;
    const publish=()=>api('POST','/api/e9-workbench/batches/'+batch.id+'/publish',{expectedConcurrencyToken:batch.concurrencyToken});
    service.getPublicConfigResponse = () => ({envStatus:{restApiReady:true},effective:{apiBaseUrl:'https://other.test',appId:'other'}});
    assert.notEqual((await publish()).status,200);
    assert.equal(await validate(),'blocked');
  } finally { await cleanup(); }
});

test('301: offline rehearsal approval cannot authorize a production freeze without live evidence', async () => {
  const { api, cleanup } = await startTempServer();
  const previous = process.env.APP_ENV;
  try {
    await setupWorkflow301(api);
    const root = '/api/e9-workbench/workflows/301';
    await api('POST', root + '/acceptance-cases/generate', {});
    const rehearsal = await api<{run:{overallGateStatus:string}}>('POST', root + '/validation/run', {});
    assert.equal(rehearsal.body.run.overallGateStatus, 'passed');
    const detail = (await api('GET', root + '/detail')).body;
    process.env.APP_ENV = 'production';
    const freeze = await api('POST', '/api/e9-workbench/batches/freeze', {
      workflowIds: ['301'], batchName: '禁止沿用演练验收', expectedConfigurations: [buildExpectedFreezeConfigFromDetail(detail)],
    });
    assert.equal(freeze.status, 422);
    assert.match(JSON.stringify(freeze.body), /原单金额核对/);
  } finally {
    if (previous === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = previous;
    await cleanup();
  }
});
