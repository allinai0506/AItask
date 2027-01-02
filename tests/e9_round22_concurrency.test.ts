import { fetchExpectedRevision } from './helpers/e9RevisionHelper.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createHAFlowApp } from '../server/app';
import type { E9FieldMappingEntry, E9StructuredRuleItem } from '../src/types/domain';

const TEST_PWD = 'E9-R22-Test-2026!';

function makeBaseMapping(): { entries: E9FieldMappingEntry[] } {
  return {
    entries: [
      {
        semanticKey: 'amount',
        semanticLabel: '本次付款金额',
        physicalFieldId: 'field30101',
        fieldType: 'currency',
        source: 'wfform_main',
        visibility: 'visible',
        unit: 'yuan',
        required: true,
      },
      {
        semanticKey: 'contractAmountYuan',
        semanticLabel: '合同总金额',
        physicalFieldId: 'field30104',
        fieldType: 'currency',
        source: 'wfform_main',
        visibility: 'visible',
        unit: 'yuan',
        required: false,
      },
    ],
  };
}

function makeBaseRules(): { rules: E9StructuredRuleItem[] } {
  return {
    rules: [
      {
        ruleCode: 'PARAM_APPROVAL_THRESHOLD',
        name: '大额付款升级复核阈值（元）',
        layer: 'global_fallback',
        enabled: true,
        action: 'warn',
        policyRef: '分级授权审批表',
        params: { threshold: 50000 },
        sourceOrigin: 'consultant',
      },
    ],
  };
}



test('E9 workbench API concurrency: force forbidden, isolated baselines, exact P1-01 & P1-02 409 guards', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r22-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'r22.sqlite'),
    enabledPacks: 'e9-lite',
    checkStaticAssets: false,
  });
  const server = await new Promise<ReturnType<typeof instance.app.listen>>((ready) => {
    const s = instance.app.listen(0, '127.0.0.1', () => ready(s));
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const login = async (identifier: string) => {
      const r = await fetch(`${origin}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier, password: TEST_PWD }),
      });
      assert.equal(r.status, 200);
      const data = (await r.json()) as { token: string };
      return data.token;
    };

    const tokenA = await login('zhao.kai@xinghai.cn');
    const tokenB = await login('shen.mz@xinghai.cn');
    const hdrA = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` };
    const hdrB = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` };

    // Import workflow 301
    const imp = await fetch(`${origin}/api/e9-workbench/inventory/import`, {
      method: 'POST',
      headers: hdrA,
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
              { fieldId: 'field30104', fieldName: 'contract_amt', fieldLabel: '合同总金额', fieldType: 'currency' },
            ],
            nodes: [{ nodeId: 'n_fin', nodeName: '财务复核', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] }],
          },
        ],
      }),
    });
    assert.equal(imp.status, 200);

    const baseEntries: E9FieldMappingEntry[] = makeBaseMapping().entries;
    const baseRules: E9StructuredRuleItem[] = makeBaseRules().rules;

    // Seed initial baseline for both scopes
    const m0Resp = await fetch(`${origin}/api/e9-workbench/workflows/301/field-mapping`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({
        formKind: 'expense_payment',
        entries: baseEntries,
        remarkFieldId: 'remark',
        expectedRevision: { expectAbsent: true },
      }),
    });
    assert.equal(m0Resp.status, 200);
    const m0 = await fetchExpectedRevision(origin, '301', hdrA, 'mapping');

    const r0Resp = await fetch(`${origin}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: baseRules,
        expectedRevision: { expectAbsent: true },
      }),
    });
    assert.equal(r0Resp.status, 200);
    const r0 = await fetchExpectedRevision(origin, '301', hdrA, 'rules');

    // force:true MUST be rejected with 428 when revision preconditions are missing on both endpoints
    const fMap = await fetch(`${origin}/api/e9-workbench/workflows/301/field-mapping`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({ formKind: 'expense_payment', entries: baseEntries, force: true }),
    });
    assert.equal(fMap.status, 428);
    assert.equal(((await fMap.json()) as { code?: string }).code, 'E9_REVISION_PRECONDITION_REQUIRED');

    const fRule = await fetch(`${origin}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({ formKind: 'expense_payment', rules: baseRules, force: true }),
    });
    assert.equal(fRule.status, 428);
    assert.equal(((await fRule.json()) as { code?: string }).code, 'E9_REVISION_PRECONDITION_REQUIRED');

    // === Exact P1-01 scenario ===
    // B saves rules threshold=99000 using r0
    const bRulesResp = await fetch(`${origin}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers: hdrB,
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: [{ ...baseRules[0], params: { threshold: 99000 } }],
        expectedRevision: r0,
      }),
    });
    assert.equal(bRulesResp.status, 200);
    const bRules = await fetchExpectedRevision(origin, '301', hdrA, 'rules');

    // A saves mapping (amount.unit='wan') using m0 -> MUST succeed (200) because mapping baseline didn't change
    const aMapResp = await fetch(`${origin}/api/e9-workbench/workflows/301/field-mapping`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({
        formKind: 'expense_payment',
        entries: [{ ...baseEntries[0], unit: 'wan' }, baseEntries[1]],
        remarkFieldId: 'remark',
        expectedRevision: m0,
      }),
    });
    assert.equal(aMapResp.status, 200);
    const aMap = await fetchExpectedRevision(origin, '301', hdrA, 'mapping');

    // A tries to save rules (policyRef='新制度') with STALE r0 -> MUST return 409 E9_DRAFT_VERSION_CONFLICT
    const aRulesConflictRespForced = await fetch(`${origin}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: [{ ...baseRules[0], policyRef: '新制度' }],
        force: true,
        expectedRevision: r0,
      }),
    });
    assert.equal(aRulesConflictRespForced.status, 409, 'force must not bypass a stale revision');
    assert.equal((await aRulesConflictRespForced.json()).code, 'E9_DRAFT_VERSION_CONFLICT');
    const aRulesConflictResp = await fetch(`${origin}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: [{ ...baseRules[0], policyRef: '新制度' }],
        expectedRevision: r0,
      }),
    });
    assert.equal(aRulesConflictResp.status, 409);
    const conflictPayload = (await aRulesConflictResp.json()) as {
      code: string;
      conflictScope: string;
      currentRules: E9StructuredRuleItem[];
    };
    assert.equal(conflictPayload.code, 'E9_DRAFT_VERSION_CONFLICT');
    assert.equal(conflictPayload.conflictScope, 'rules');
    assert.equal((conflictPayload.currentRules[0].params as { threshold: number }).threshold, 99000);

    // Server DB MUST still hold B's 99000
    const detailAfterP101 = (await (await fetch(`${origin}/api/e9-workbench/workflows/301/detail`, { headers: hdrA })).json()) as {
      rules: E9StructuredRuleItem[];
      mappingEntries: E9FieldMappingEntry[];
    };
    assert.equal((detailAfterP101.rules[0].params as { threshold: number }).threshold, 99000);
    assert.equal(detailAfterP101.mappingEntries.find((e) => e.semanticKey === 'amount')?.unit, 'wan');

    // === Exact P1-02 reverse scenario ===
    // B saves mapping amount.unit='wan' -> contractAmountYuan='yuan', and changes remarkFieldId='remark_b'
    const bMapResp = await fetch(`${origin}/api/e9-workbench/workflows/301/field-mapping`, {
      method: 'POST',
      headers: hdrB,
      body: JSON.stringify({
        formKind: 'expense_payment',
        entries: [{ ...baseEntries[0], unit: 'wan' }, baseEntries[1]],
        remarkFieldId: 'remark_b',
        expectedRevision: aMap,
      }),
    });
    assert.equal(bMapResp.status, 200);

    // A saves rules using current bRules -> MUST succeed (200)
    const aRulesOk = await fetch(`${origin}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: [{ ...baseRules[0], policyRef: '新制度', params: { threshold: 99000 } }],
        expectedRevision: bRules,
      }),
    });
    assert.equal(aRulesOk.status, 200);

    // A attempts to save mapping with STALE aMap (amount.unit='yuan' would be a 10,000x regression!) -> MUST return 409
    const aMapConflictRespForced = await fetch(`${origin}/api/e9-workbench/workflows/301/field-mapping`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({
        formKind: 'expense_payment',
        entries: [{ ...baseEntries[0], unit: 'yuan' }, { ...baseEntries[1], unit: 'wan' }],
        remarkFieldId: 'remark',
        force: true,
        expectedRevision: aMap,
      }),
    });
    assert.equal(aMapConflictRespForced.status, 409, 'force must not bypass a stale revision');
    assert.equal((await aMapConflictRespForced.json()).code, 'E9_DRAFT_VERSION_CONFLICT');
    const aMapConflictResp = await fetch(`${origin}/api/e9-workbench/workflows/301/field-mapping`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({
        formKind: 'expense_payment',
        entries: [{ ...baseEntries[0], unit: 'yuan' }, { ...baseEntries[1], unit: 'wan' }],
        remarkFieldId: 'remark',
        expectedRevision: aMap,
      }),
    });
    assert.equal(aMapConflictResp.status, 409);
    const mapConflictPayload = (await aMapConflictResp.json()) as {
      code: string;
      conflictScope: string;
      currentMapping: E9FieldMappingEntry[];
    };
    assert.equal(mapConflictPayload.code, 'E9_DRAFT_VERSION_CONFLICT');
    assert.equal(mapConflictPayload.conflictScope, 'mapping');
    assert.equal(mapConflictPayload.currentMapping.find((e) => e.semanticKey === 'amount')?.unit, 'wan');
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    instance.db.close();
    rmSync(dir, { recursive: true, force: true });
    if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
    else process.env.DEMO_USER_PASSWORD = prevPwd;
  }
});

import { analyzeMappingMerge, getUnresolvedMergeConflictRows } from '../src/utils/e9RevisionState';

for (const deletedSide of ['local', 'remote'] as const) {
  for (const mode of ['missing', 'cleared'] as const) {
    test(`R22 mapping: ${deletedSide} deletion (${mode}) vs edit requires an explicit whole-row choice`, () => {
      const [amount, contract] = makeBaseMapping().entries;
      const edited = { ...contract, physicalFieldId: 'field99999', unit: 'wan' as const };
      const deleted = mode === 'missing' ? [] : [{ ...contract, physicalFieldId: '' }];
      const local = deletedSide === 'local' ? deleted : [edited];
      const remote = deletedSide === 'remote' ? deleted : [edited];
      const plan = analyzeMappingMerge([amount, contract], 'remark', [amount, ...local], 'remark', [amount, ...remote], 'remark');
      assert.ok(plan.hasStructuralConflict);
      const pending = getUnresolvedMergeConflictRows(plan.rows, {});
      assert.equal(pending.length, 1);
      assert.equal(pending[0].defaultChoice, null);
      assert.throws(() => plan.buildMergedMapping({}), /未明确选择/);
      for (const side of ['local', 'remote'] as const) {
        assert.deepEqual(plan.buildMergedMapping({ [pending[0].id]: side }).entries, [amount, ...(side === deletedSide ? deleted : [edited])]);
      }
    });
  }
}

test('R22 mapping: unopposed and matching deletions stay deleted, new bindings survive', () => {
  const base = makeBaseMapping().entries;
  const one = base.slice(0, 1);
  for (const [local, remote] of [[one, base], [base, one], [one, one]]) {
    const plan = analyzeMappingMerge(base, '', local, '', remote, '');
    assert.deepEqual(plan.buildMergedMapping({}).entries, one);
  }
  assert.deepEqual(analyzeMappingMerge(one, '', one, '', base, '').buildMergedMapping({}).entries, base);
});
