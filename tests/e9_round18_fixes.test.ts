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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-e9-r18-'));
  const dbPath = path.join(tmpDir, 'haflow.sqlite');
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = 'GateTest-R18-Password-2026!';

  const instance = createHAFlowApp({
    dbPath,
    enabledPacks: 'e9-lite',
    checkStaticAssets: false,
  });
  const server = await new Promise<ReturnType<typeof instance.app.listen>>((r) => {
    const s = instance.app.listen(0, '127.0.0.1', () => r(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const loginAs = async (identifier: string) => {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password: process.env.DEMO_USER_PASSWORD }),
    });
    const body = (await res.json()) as { token?: string; user?: { roleCode?: string } };
    assert.equal(res.status, 200, `login failed for ${identifier}`);
    return body.token || '';
  };

  const makeApi = (token: string) => async <T = Record<string, unknown>>(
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

  const adminToken = await loginAs('shen.mz@xinghai.cn');
  const integrationToken = await loginAs('zhao.kai@xinghai.cn');
  const memberUser = instance.db.getUsers().find((u) => {
    const role = instance.db.getRoles().find((r) => r.id === u.roleId);
    return role?.code === 'MEMBER' && u.active;
  });
  const memberToken = memberUser ? await loginAs(memberUser.email) : '';

  const cleanup = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    instance.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
    else process.env.DEMO_USER_PASSWORD = prevPwd;
  };

  return {
    baseUrl,
    instance,
    api: makeApi(adminToken),
    integrationApi: makeApi(integrationToken),
    memberApi: memberToken ? makeApi(memberToken) : null,
    cleanup,
  };
}

async function setupPaymentWorkflow(
  api: <T = Record<string, unknown>>(method: string, urlPath: string, body?: unknown) => Promise<ApiResp<T>>,
  wfId: string,
  threshold = 50000,
  thresholdOp: 'gt' | 'gte' = 'gt'
) {
  const imp = await api('POST', '/api/e9-workbench/inventory/import', {
    manifestText: `${wfId},Round18验收流程-${wfId},财务资金,-${wfId},1,active`,
  });
  assert.equal(imp.status, 200);

  const mapDetail = await api('GET', `/api/e9-workbench/workflows/${wfId}/detail`);
  const mapRes = await api('POST', `/api/e9-workbench/workflows/${wfId}/field-mapping`, {
    formKind: 'expense_payment',
    remarkFieldId: 'remark',
    expectedRevision: buildExpectedRevisionFromDetail(mapDetail.body, 'mapping'),
    entries: [
      { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'requestname', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
      { semanticKey: 'amount', semanticLabel: '付款金额', physicalFieldId: 'field10004', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'wan', required: true },
      { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field10005', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
      { semanticKey: 'hasContract', semanticLabel: '是否有合同', physicalFieldId: 'field10010', fieldType: 'boolean', source: 'wfform_main', visibility: 'visible', required: false },
      { semanticKey: 'contractAmountYuan', semanticLabel: '合同总额', physicalFieldId: 'field10011', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false },
      { semanticKey: 'historicalPaidYuan', semanticLabel: '历史已付', physicalFieldId: 'field10012', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false },
    ],
  });
  assert.equal(mapRes.status, 200);

  const ruleDetail = await api('GET', `/api/e9-workbench/workflows/${wfId}/detail`);
  const ruleRes = await api('POST', `/api/e9-workbench/workflows/${wfId}/rules`, {
    formKind: 'expense_payment',
    expectedRevision: buildExpectedRevisionFromDetail(ruleDetail.body, 'rules'),
    rules: [
      { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block' },
      { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: true, action: 'must_review' },
      {
        ruleCode: 'PARAM_APPROVAL_THRESHOLD',
        name: '大额阈值',
        layer: 'global_fallback',
        enabled: true,
        action: 'warn',
        operator: thresholdOp,
        params: { threshold },
      },
    ],
  });
  assert.equal(ruleRes.status, 200);
}

test('R18 P0-02: unverified status must NEVER count as confirmed rule hit or confirmed non-hit', async () => {
  const { api, cleanup } = await startTempServer();
  try {
    const wfId = '601';
    await setupPaymentWorkflow(api, wfId);

    // Seed full baseline cases first so coverage is complete
    const genRes = await api<{ cases: Array<{ id: string }> }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/acceptance-cases/generate`,
      { mode: 'sync' }
    );
    assert.equal(genRes.status, 200);
    assert.equal(genRes.body.cases.length, 18);

    // Add counterexample A: blank historicalPaidYuan (unverified) asserting expectedHitRuleCodes=['PAY_CONTRACT_CAP']
    const badHit = await api<{ acceptanceCase: { id: string } }>('POST', `/api/e9-workbench/workflows/${wfId}/acceptance-cases`, {
      name: 'R18-反例A-未核验不得视为命中',
      sourceBasis: 'standard_yuan',
      inputFields: { amount: 30000, paymentType: '预付款', hasContract: true, contractAmountYuan: 100000 },
      expectedHitRuleCodes: ['PAY_CONTRACT_CAP'],
      required: true,
    });
    assert.equal(badHit.status, 200);

    // Add counterexample B: blank historicalPaidYuan (unverified) asserting expectedNotHitRuleCodes=['PAY_CONTRACT_CAP']
    const badNotHit = await api<{ acceptanceCase: { id: string } }>('POST', `/api/e9-workbench/workflows/${wfId}/acceptance-cases`, {
      name: 'R18-反例B-未核验不得视为未触发',
      sourceBasis: 'standard_yuan',
      inputFields: { amount: 30000, paymentType: '预付款', hasContract: true, contractAmountYuan: 100000 },
      expectedNotHitRuleCodes: ['PAY_CONTRACT_CAP'],
      required: true,
    });
    assert.equal(badNotHit.status, 200);

    // Add valid C: blank historicalPaidYuan asserting expectedRuleStatuses={ PAY_CONTRACT_CAP: 'unverified' }
    const goodUnverified = await api<{ acceptanceCase: { id: string } }>('POST', `/api/e9-workbench/workflows/${wfId}/acceptance-cases`, {
      name: 'R18-正例C-明确预期unverified',
      sourceBasis: 'standard_yuan',
      inputFields: { amount: 30000, paymentType: '预付款', hasContract: true, contractAmountYuan: 100000 },
      expectedRuleStatuses: { PAY_CONTRACT_CAP: 'unverified' },
      required: true,
    });
    assert.equal(goodUnverified.status, 200);

    // Add valid D: confirmed overrun asserting expectedHitRuleCodes=['PAY_CONTRACT_CAP']
    const goodHit = await api<{ acceptanceCase: { id: string } }>('POST', `/api/e9-workbench/workflows/${wfId}/acceptance-cases`, {
      name: 'R18-正例D-真实超付命中',
      sourceBasis: 'standard_yuan',
      inputFields: { amount: 30000, paymentType: '预付款', hasContract: true, contractAmountYuan: 100000, historicalPaidYuan: 90000 },
      expectedHitRuleCodes: ['PAY_CONTRACT_CAP'],
      required: true,
    });
    assert.equal(goodHit.status, 200);

    // Add valid E: confirmed within contract cap asserting expectedNotHitRuleCodes=['PAY_CONTRACT_CAP']
    const goodNotHit = await api<{ acceptanceCase: { id: string } }>('POST', `/api/e9-workbench/workflows/${wfId}/acceptance-cases`, {
      name: 'R18-正例E-真实未超付',
      sourceBasis: 'standard_yuan',
      inputFields: { amount: 30000, paymentType: '预付款', hasContract: true, contractAmountYuan: 100000, historicalPaidYuan: 20000 },
      expectedNotHitRuleCodes: ['PAY_CONTRACT_CAP'],
      required: true,
    });
    assert.equal(goodNotHit.status, 200);

    const runRes = await api<{
      run: {
        overallGateStatus: string;
        failedCases: number;
        results: Array<{
          caseId: string;
          passed: boolean;
          actualHitRuleCodes: string[];
          actualSummary: string;
          mismatches: string[];
        }>;
      };
    }>('POST', `/api/e9-workbench/workflows/${wfId}/validation/run`, {});
    assert.equal(runRes.status, 200);
    assert.equal(runRes.body.run.overallGateStatus, 'blocked');
    assert.equal(runRes.body.run.failedCases, 2);

    const byId = new Map(runRes.body.run.results.map((r) => [r.caseId, r]));
    const resA = byId.get(badHit.body.acceptanceCase.id)!;
    assert.equal(resA.passed, false);
    assert.equal(resA.actualHitRuleCodes.includes('PAY_CONTRACT_CAP'), false);
    assert.ok(resA.actualSummary.includes('无法核验 PAY_CONTRACT_CAP'));
    assert.ok(resA.mismatches.some((m) => m.includes('未核验不得视为命中')));

    const resB = byId.get(badNotHit.body.acceptanceCase.id)!;
    assert.equal(resB.passed, false);
    assert.ok(resB.mismatches.some((m) => m.includes('未核验不得视为未触发')));

    assert.equal(byId.get(goodUnverified.body.acceptanceCase.id)!.passed, true);
    assert.equal(byId.get(goodHit.body.acceptanceCase.id)!.passed, true);
    assert.equal(byId.get(goodNotHit.body.acceptanceCase.id)!.passed, true);

    // Confirm freeze is hard-blocked with 422
    const freezeDetail = await api('GET', `/api/e9-workbench/workflows/${wfId}/detail`);
    const freezeRes = await api<{ code?: string }>('POST', '/api/e9-workbench/batches/freeze', {
      batchName: 'R18-阻断测试批次',
      workflowIds: [wfId],
      expectedConfigurations: [buildExpectedFreezeConfigFromDetail(freezeDetail.body)],
    });
    assert.equal(freezeRes.status, 422);
    assert.equal(freezeRes.body.code, 'BATCH_FREEZE_BLOCKED');
  } finally {
    await cleanup();
  }
});

test('R18 P1-01: INTEGRATION_ADMIN (connector:manage) has full workbench access while MEMBER is denied', async () => {
  const { integrationApi, memberApi, cleanup } = await startTempServer();
  try {
    const ov = await integrationApi<{ canManageConfig: boolean }>('GET', '/api/e9-workbench/overview');
    assert.equal(ov.status, 200);
    assert.equal(ov.body.canManageConfig, true, 'INTEGRATION_ADMIN must get canManageConfig=true');

    const wfId = '602';
    await setupPaymentWorkflow(integrationApi, wfId);

    const gen = await integrationApi<{ cases: Array<unknown> }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/acceptance-cases/generate`,
      { mode: 'sync' }
    );
    assert.equal(gen.status, 200);
    assert.equal(gen.body.cases.length, 18);

    const val = await integrationApi<{ run: { overallGateStatus: string; passedCases: number; totalCases: number } }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/validation/run`,
      {}
    );
    assert.equal(val.status, 200);
    assert.equal(val.body.run.overallGateStatus, 'passed');
    assert.equal(val.body.run.passedCases, 18);

    const freezeDetail = await integrationApi('GET', `/api/e9-workbench/workflows/${wfId}/detail`);
    const freeze = await integrationApi<{ batch: { id: string } }>('POST', '/api/e9-workbench/batches/freeze', {
      batchName: '集成管理员冻结批次',
      workflowIds: [wfId],
      expectedConfigurations: [buildExpectedFreezeConfigFromDetail(freezeDetail.body)],
    });
    assert.equal(freeze.status, 200);

    if (memberApi) {
      const mOv = await memberApi<{ canManageConfig: boolean }>('GET', '/api/e9-workbench/overview');
      assert.equal(mOv.status, 200);
      assert.equal(mOv.body.canManageConfig, false);

      const mImp = await memberApi('POST', '/api/e9-workbench/inventory/import', {
        manifestText: '699,越权流程,财务,-699,1,active',
      });
      assert.equal(mImp.status, 403);
    }
  } finally {
    await cleanup();
  }
});

test('R18 P1-02: fill_missing refreshes stale auto_template rows after threshold/operator change while preserving consultant rows and current-hash rows', async () => {
  const { api, cleanup } = await startTempServer();
  try {
    const wfId = '603';
    await setupPaymentWorkflow(api, wfId, 50000, 'gt');

    const gen50 = await api<{ cases: Array<{ id: string; caseVersion: number; ruleBasisHash: string; inputFields: Record<string, unknown> }> }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/acceptance-cases/generate`,
      { mode: 'sync' }
    );
    assert.equal(gen50.status, 200);
    assert.equal(gen50.body.cases.length, 18);

    // Add a consultant-authored case that must NEVER be touched by fill_missing
    const consultantCase = await api<{ acceptanceCase: { id: string; name: string } }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/acceptance-cases`,
      {
        name: '顾问自定义保留用例',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 12000, paymentType: '预付款', hasContract: false },
        expectedAmountYuan: 12000,
        expectedStatus: 'pass',
        required: true,
      }
    );
    assert.equal(consultantCase.status, 200);

    // Delete 1 current-hash auto_template row and verify fill_missing preserves the other 17 IDs & versions
    const deletedOne = gen50.body.cases[0];
    const delRes = await api('DELETE', `/api/e9-workbench/workflows/${wfId}/acceptance-cases/${deletedOne.id}`);
    assert.equal(delRes.status, 200);

    const fillSame = await api<{ cases: Array<{ id: string; caseVersion: number; origin: string }> }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/acceptance-cases/generate`,
      { mode: 'fill_missing' }
    );
    assert.equal(fillSame.status, 200);
    assert.equal(fillSame.body.cases.length, 19);
    for (const prev of gen50.body.cases.slice(1)) {
      const kept = fillSame.body.cases.find((c) => c.id === prev.id);
      assert.ok(kept, `current-hash row ${prev.id} must be preserved`);
      assert.equal(kept!.caseVersion, prev.caseVersion, `current-hash row ${prev.id} version must not bump`);
    }

    // Now change threshold 50000 -> 80000 and operator gt -> gte
    const updDetail = await api('GET', `/api/e9-workbench/workflows/${wfId}/detail`);
    const updRules = await api('POST', `/api/e9-workbench/workflows/${wfId}/rules`, {
      formKind: 'expense_payment',
      expectedRevision: buildExpectedRevisionFromDetail(updDetail.body, 'rules'),
      rules: [
        { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block' },
        { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: true, action: 'must_review' },
        {
          ruleCode: 'PARAM_APPROVAL_THRESHOLD',
          name: '大额阈值',
          layer: 'global_fallback',
          enabled: true,
          action: 'warn',
          operator: 'gte',
          params: { threshold: 80000 },
        },
      ],
    });
    assert.equal(updRules.status, 200);

    // Click fill_missing: stale 50k auto_template rows must be refreshed to 80k gte, zero 50000.01 left, consultant preserved
    const fill80 = await api<{
      cases: Array<{
        id: string;
        name: string;
        origin: string;
        inputFields: Record<string, unknown>;
        expectedHitRuleCodes: string[];
      }>;
      ruleCoverage: { complete: boolean; missingScenarios: unknown[] };
    }>('POST', `/api/e9-workbench/workflows/${wfId}/acceptance-cases/generate`, { mode: 'fill_missing' });
    assert.equal(fill80.status, 200);
    assert.equal(fill80.body.cases.length, 19, '18 updated auto_template + 1 preserved consultant');
    assert.equal(fill80.body.ruleCoverage.complete, true);

    const stale50k = fill80.body.cases.filter(
      (c) => c.origin === 'auto_template' && Number(c.inputFields.amount) === 50000.01
    );
    assert.equal(stale50k.length, 0, 'no stale 50000.01 auto_template cases may remain');

    const eq80k = fill80.body.cases.find(
      (c) => c.origin === 'auto_template' && Number(c.inputFields.amount) === 80000
    );
    assert.ok(eq80k, 'expected 80000 exact boundary case');
    assert.deepEqual(eq80k!.expectedHitRuleCodes, ['PARAM_APPROVAL_THRESHOLD'], 'gte must hit at exact 80000 boundary');

    assert.ok(
      fill80.body.cases.some((c) => c.id === consultantCase.body.acceptanceCase.id && c.origin === 'consultant'),
      'consultant-authored case must remain untouched'
    );

    const val80 = await api<{
      run: { overallGateStatus: string; passedCases: number; totalCases: number; failedCases: number };
    }>('POST', `/api/e9-workbench/workflows/${wfId}/validation/run`, {});
    assert.equal(val80.status, 200);
    assert.equal(val80.body.run.overallGateStatus, 'passed');
    assert.equal(val80.body.run.passedCases, 19);
    assert.equal(val80.body.run.failedCases, 0);
  } finally {
    await cleanup();
  }
});
