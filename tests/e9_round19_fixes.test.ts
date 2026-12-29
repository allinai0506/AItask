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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-e9-r19-'));
  const dbPath = path.join(tmpDir, 'haflow.sqlite');
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = 'GateTest-R19-Password-2026!';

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
    body: JSON.stringify({ identifier: 'zhao.kai@xinghai.cn', password: process.env.DEMO_USER_PASSWORD }),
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

  return { api, cleanup };
}

async function setupPaymentWorkflow(
  api: <T = Record<string, unknown>>(method: string, urlPath: string, body?: unknown) => Promise<ApiResp<T>>,
  wfId: string,
  enableContract = true
) {
  const imp = await api('POST', '/api/e9-workbench/inventory/import', {
    manifestText: `${wfId},Round19验收流程-${wfId},财务资金,-${wfId},1,active`,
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
      { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: enableContract, action: 'must_review' },
      { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额阈值', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold: 50000 } },
    ],
  });
  assert.equal(ruleRes.status, 200);
}

test('R19 P1-02: expectedNotHitRuleCodes must FAIL for unconfigured, disabled, or unexecuted rules and PASS only on explicit pass', async () => {
  const { api, cleanup } = await startTempServer();
  try {
    const wfId = '701';
    await setupPaymentWorkflow(api, wfId, true);

    const genRes = await api<{ cases: Array<unknown> }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/acceptance-cases/generate`,
      { mode: 'sync' }
    );
    assert.equal(genRes.status, 200);
    assert.equal(genRes.body.cases.length, 18);

    // Three unconfigured rules on expense_payment with only 3 rules enabled
    const unconfiguredCases: Array<{ name: string; rule: string }> = [
      { name: 'R19-不触发备用金规则(未配置)', rule: 'EXP_PETTY_CASH' },
      { name: 'R19-不触发银行账号规则(未配置)', rule: 'PAY_BANK_ACCOUNT' },
      { name: 'R19-不触发报销发票规则(未配置)', rule: 'EXP_INVOICE_CHECK' },
    ];
    const addedIds: string[] = [];
    for (const item of unconfiguredCases) {
      const r = await api<{ acceptanceCase: { id: string } }>(
        'POST',
        `/api/e9-workbench/workflows/${wfId}/acceptance-cases`,
        {
          name: item.name,
          sourceBasis: 'standard_yuan',
          inputFields: { amount: 20000, paymentType: '预付款', hasContract: false },
          expectedNotHitRuleCodes: [item.rule],
          required: true,
        }
      );
      assert.equal(r.status, 200);
      addedIds.push(r.body.acceptanceCase.id);
    }

    // Valid control: enabled PAY_CONTRACT_CAP executed and returned 'pass'
    const validPass = await api<{ acceptanceCase: { id: string } }>(
      'POST',
      `/api/e9-workbench/workflows/${wfId}/acceptance-cases`,
      {
        name: 'R19-正例-合同未超付明确pass',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 20000, paymentType: '预付款', hasContract: true, contractAmountYuan: 100000, historicalPaidYuan: 10000 },
        expectedNotHitRuleCodes: ['PAY_CONTRACT_CAP'],
        required: true,
      }
    );
    assert.equal(validPass.status, 200);

    const runRes = await api<{
      run: {
        overallGateStatus: string;
        failedCases: number;
        results: Array<{ caseId: string; passed: boolean; mismatches: string[] }>;
      };
    }>('POST', `/api/e9-workbench/workflows/${wfId}/validation/run`, {});
    assert.equal(runRes.status, 200);
    assert.equal(runRes.body.run.overallGateStatus, 'blocked');
    assert.equal(runRes.body.run.failedCases, 3);

    const byId = new Map(runRes.body.run.results.map((r) => [r.caseId, r]));
    for (const id of addedIds) {
      const rec = byId.get(id)!;
      assert.equal(rec.passed, false);
      assert.ok(rec.mismatches.some((m) => m.includes('未执行不得视为验收通过')));
    }
    assert.equal(byId.get(validPass.body.acceptanceCase.id)!.passed, true);

    // Freeze MUST be blocked with 422
    const freezeDetail = await api('GET', `/api/e9-workbench/workflows/${wfId}/detail`);
    const freezeRes = await api<{ code?: string }>('POST', '/api/e9-workbench/batches/freeze', {
      batchName: 'R19-未配置规则阻断批次',
      workflowIds: [wfId],
      expectedConfigurations: [buildExpectedFreezeConfigFromDetail(freezeDetail.body)],
    });
    assert.equal(freezeRes.status, 422);
    assert.equal(freezeRes.body.code, 'BATCH_FREEZE_BLOCKED');

    // Now disable PAY_CONTRACT_CAP and remove the 3 unconfigured cases; the remaining PAY_CONTRACT_CAP not-hit case MUST fail!
    for (const id of addedIds) {
      await api('DELETE', `/api/e9-workbench/workflows/${wfId}/acceptance-cases/${id}`);
    }
    const updDetail = await api('GET', `/api/e9-workbench/workflows/${wfId}/detail`);
    await api('POST', `/api/e9-workbench/workflows/${wfId}/rules`, {
      formKind: 'expense_payment',
      expectedRevision: buildExpectedRevisionFromDetail(updDetail.body, 'rules'),
      rules: [
        { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block' },
        { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: false, action: 'must_review' },
        { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额阈值', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold: 50000 } },
      ],
    });
    const runDisabled = await api<{
      run: {
        overallGateStatus: string;
        results: Array<{ caseId: string; passed: boolean; mismatches: string[] }>;
      };
    }>('POST', `/api/e9-workbench/workflows/${wfId}/validation/run`, {});
    assert.equal(runDisabled.status, 200);
    assert.equal(runDisabled.body.run.overallGateStatus, 'blocked');
    const disabledRec = runDisabled.body.run.results.find((r) => r.caseId === validPass.body.acceptanceCase.id)!;
    assert.equal(disabledRec.passed, false);
    assert.ok(disabledRec.mismatches.some((m) => m.includes('未配置或未启用')));
  } finally {
    await cleanup();
  }
});
