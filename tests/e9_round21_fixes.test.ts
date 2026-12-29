import assert from 'node:assert/strict';
import { buildExpectedFreezeConfigFromDetail, buildExpectedRevisionFromDetail } from './helpers/e9RevisionHelper.ts';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHAFlowApp } from '../server/app';

test('R21 P2-01: listBatches/getBatchById flag stale frozen batches immediately after rule changes while publishBatch still returns 409', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r21-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  const pwd = 'E9-R21-Unit-Password-2026!';
  process.env.DEMO_USER_PASSWORD = pwd;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'r21.sqlite'),
    enabledPacks: 'e9-lite',
    checkStaticAssets: false,
  });

  const server = await new Promise<ReturnType<typeof instance.app.listen>>((resolve) => {
    const s = instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const loginRes = await fetch(`${origin}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'zhao.kai@xinghai.cn', password: pwd }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = (await loginRes.json()) as { token: string };
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    const api = async (path: string, init?: RequestInit) => {
      const r = await fetch(`${origin}${path}`, { ...init, headers: { ...headers, ...(init?.headers || {}) } });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    };

    // Import workflow #301
    const imp = await api('/api/e9-workbench/inventory/import', {
      method: 'POST',
      body: JSON.stringify({
        items: [
          {
            workflowId: '301',
            workflowName: '对公付款审批流程301',
            categoryName: '财务资金',
            formId: '-301',
            isBill: '1',
            e9Status: 'active',
            fields: [
              { fieldId: 'field30101', fieldName: 'amount', fieldLabel: '本次付款金额', fieldType: 'currency' },
              { fieldId: 'field30102', fieldName: 'paytype', fieldLabel: '付款类型', fieldType: 'select' },
              { fieldId: 'field30103', fieldName: 'has_contract', fieldLabel: '是否有合同', fieldType: 'boolean' },
              { fieldId: 'field30104', fieldName: 'contract_amt', fieldLabel: '合同总金额', fieldType: 'currency' },
              { fieldId: 'field30105', fieldName: 'hist_paid', fieldLabel: '历史已付金额', fieldType: 'currency' },
            ],
            nodes: [{ nodeId: 'n_fin', nodeName: '财务复核', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] }],
          },
        ],
      }),
    });
    assert.equal(imp.status, 200);

    // Save mapping & 50k rules
    const mapDetail = await api('/api/e9-workbench/workflows/301/detail');
    await api('/api/e9-workbench/workflows/301/field-mapping', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        expectedRevision: buildExpectedRevisionFromDetail(mapDetail.body, 'mapping'),
        entries: [
          { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'requestname', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
          { semanticKey: 'amount', semanticLabel: '付款金额', physicalFieldId: 'field30101', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
          { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field30102', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
          { semanticKey: 'hasContract', semanticLabel: '是否有合同', physicalFieldId: 'field30103', fieldType: 'boolean', source: 'wfform_main', visibility: 'visible', required: false },
          { semanticKey: 'contractAmountYuan', semanticLabel: '合同总额', physicalFieldId: 'field30104', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false },
          { semanticKey: 'historicalPaidYuan', semanticLabel: '历史已付', physicalFieldId: 'field30105', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false },
        ],
      }),
    });

    const saveRules = async (threshold: number) => {
      const ruleDetail = await api('/api/e9-workbench/workflows/301/detail');
      return api('/api/e9-workbench/workflows/301/rules', {
        method: 'POST',
        body: JSON.stringify({
          formKind: 'expense_payment',
          expectedRevision: buildExpectedRevisionFromDetail(ruleDetail.body, 'rules'),
          rules: [
            { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block' },
            { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: true, action: 'must_review' },
            { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额阈值', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold } },
          ],
        }),
      });
    };

    await saveRules(50000);
    await api('/api/e9-workbench/workflows/301/acceptance-cases/generate', { method: 'POST', body: JSON.stringify({ mode: 'fill_missing' }) });
    const val1 = await api('/api/e9-workbench/workflows/301/validation/run', { method: 'POST', body: JSON.stringify({}) });
    assert.equal(val1.status, 200);

    // Freeze batch on 50k
    const fr1Detail = await api('/api/e9-workbench/workflows/301/detail');
    const freeze1 = await api('/api/e9-workbench/batches/freeze', {
      method: 'POST',
      body: JSON.stringify({ batchName: 'R21-50k批次', workflowIds: ['301'], expectedConfigurations: [buildExpectedFreezeConfigFromDetail(fr1Detail.body)] }),
    });
    assert.equal(freeze1.status, 200);
    const batch1 = freeze1.body.batch as { id: string; concurrencyToken: string };

    // Fresh frozen batch must report isStale: false
    const listBefore = await api('/api/e9-workbench/batches');
    assert.equal(listBefore.status, 200);
    const itemsBefore = listBefore.body.items as Array<{ id: string; isStale?: boolean; staleReason?: string | null }>;
    const b1Before = itemsBefore.find((b) => b.id === batch1.id);
    assert.equal(b1Before?.isStale, false);
    assert.equal(b1Before?.staleReason, null);

    // Save 99k rules -> old frozen batch MUST immediately be flagged stale!
    await saveRules(99000);
    const listAfter = await api('/api/e9-workbench/batches');
    const itemsAfter = listAfter.body.items as Array<{
      id: string;
      isStale?: boolean;
      staleReason?: string | null;
      staleWorkflowIds?: string[];
    }>;
    const b1After = itemsAfter.find((b) => b.id === batch1.id);
    assert.equal(b1After?.isStale, true);
    assert.match(b1After?.staleReason || '', /过期批次冲突/);
    assert.deepEqual(b1After?.staleWorkflowIds, ['301']);

    // Server publishBatch MUST still return 409 BATCH_STALE_CONFLICT
    const pubOld = await api(`/api/e9-workbench/batches/${encodeURIComponent(batch1.id)}/publish`, {
      method: 'POST',
      body: JSON.stringify({ expectedConcurrencyToken: batch1.concurrencyToken }),
    });
    assert.equal(pubOld.status, 409);
    assert.equal(pubOld.body.code, 'BATCH_STALE_CONFLICT');

    // Re-validate and freeze new batch -> new batch isStale: false while old stays isStale: true
    await api('/api/e9-workbench/workflows/301/acceptance-cases/generate', { method: 'POST', body: JSON.stringify({ mode: 'fill_missing' }) });
    await api('/api/e9-workbench/workflows/301/validation/run', { method: 'POST', body: JSON.stringify({}) });
    const fr2Detail = await api('/api/e9-workbench/workflows/301/detail');
    const freeze2 = await api('/api/e9-workbench/batches/freeze', {
      method: 'POST',
      body: JSON.stringify({ batchName: 'R21-99k新批次', workflowIds: ['301'], expectedConfigurations: [buildExpectedFreezeConfigFromDetail(fr2Detail.body)] }),
    });
    assert.equal(freeze2.status, 200);
    const batch2 = freeze2.body.batch as { id: string };

    const listFinal = await api('/api/e9-workbench/batches');
    const itemsFinal = listFinal.body.items as Array<{ id: string; isStale?: boolean }>;
    assert.equal(itemsFinal.find((b) => b.id === batch1.id)?.isStale, true);
    assert.equal(itemsFinal.find((b) => b.id === batch2.id)?.isStale, false);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    instance.db.close();
    rmSync(dir, { recursive: true, force: true });
    if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
    else process.env.DEMO_USER_PASSWORD = prevPwd;
  }
});
