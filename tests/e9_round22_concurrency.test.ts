import { fetchExpectedRevision } from './helpers/e9RevisionHelper.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createHAFlowApp } from '../server/app';
import {
  allConflictsResolved,
  applyMappingMergePlan,
  applyRulesMergePlan,
  computeMappingMergePlan,
  computeRulesMergePlan,
  type MappingSnapshot,
  type RulesSnapshot,
} from '../src/utils/e9ConflictMerge';
import type { E9FieldMappingEntry, E9StructuredRuleItem } from '../src/types/domain';

const TEST_PWD = 'E9-R22-Test-2026!';

function makeBaseMapping(): MappingSnapshot {
  return {
    version: '1.0.0',
    contentHash: 'hash-map-v1',
    formKind: 'expense_payment',
    remarkFieldId: 'remark',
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

function makeBaseRules(): RulesSnapshot {
  return {
    version: '1.0.0',
    contentHash: 'hash-rule-v1',
    formKind: 'expense_payment',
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

test('e9ConflictMerge unit: non-overlapping rules & mapping auto-merge without losing either side', () => {
  // Rules: A changes policyRef, B changes threshold
  const baseR = makeBaseRules();
  const mineR: RulesSnapshot = {
    ...baseR,
    rules: [{ ...baseR.rules[0], policyRef: '新制度' }],
  };
  const latestR: RulesSnapshot = {
    ...baseR,
    version: '1.1.0',
    contentHash: 'hash-rule-v2',
    rules: [{ ...baseR.rules[0], params: { threshold: 99000 } }],
  };
  const rPlan = computeRulesMergePlan(baseR, mineR, latestR);
  assert.equal(rPlan.conflicts.length, 0);
  assert.equal(allConflictsResolved(rPlan.conflicts), true);
  assert.ok(rPlan.autoMergedMine.some((s) => s.includes('新制度')));
  assert.ok(rPlan.autoMergedLatest.some((s) => s.includes('99,000')));
  const mergedR = applyRulesMergePlan(rPlan);
  assert.equal(mergedR.rules[0].policyRef, '新制度');
  assert.equal((mergedR.rules[0].params as { threshold: number }).threshold, 99000);

  // Mapping: A changes contractAmountYuan.unit, B changes amount.unit
  const baseM = makeBaseMapping();
  const mineM: MappingSnapshot = {
    ...baseM,
    entries: [
      baseM.entries[0],
      { ...baseM.entries[1], unit: 'wan' },
    ],
  };
  const latestM: MappingSnapshot = {
    ...baseM,
    version: '1.1.0',
    contentHash: 'hash-map-v2',
    entries: [
      { ...baseM.entries[0], unit: 'wan' },
      baseM.entries[1],
    ],
  };
  const mPlan = computeMappingMergePlan(baseM, mineM, latestM);
  assert.equal(mPlan.conflicts.length, 0);
  const mergedM = applyMappingMergePlan(mPlan);
  assert.equal(mergedM.entries.find((e) => e.semanticKey === 'amount')?.unit, 'wan');
  assert.equal(mergedM.entries.find((e) => e.semanticKey === 'contractAmountYuan')?.unit, 'wan');
});

test('e9ConflictMerge unit: same-field and structural conflicts start with choice=null and block apply until resolved (P2-01)', () => {
  const baseR = makeBaseRules();
  const mineR: RulesSnapshot = {
    ...baseR,
    rules: [{ ...baseR.rules[0], params: { threshold: 80000 } }],
  };
  const latestR: RulesSnapshot = {
    ...baseR,
    version: '1.1.0',
    contentHash: 'hash-rule-v2',
    rules: [{ ...baseR.rules[0], params: { threshold: 99000 } }],
  };
  const plan = computeRulesMergePlan(baseR, mineR, latestR);
  assert.equal(plan.conflicts.length, 1);
  assert.equal(plan.conflicts[0].id, 'rule:PARAM_APPROVAL_THRESHOLD:threshold');
  assert.equal(plan.conflicts[0].choice, null);
  assert.equal(allConflictsResolved(plan.conflicts), false);
  assert.throws(() => applyRulesMergePlan(plan), /未明确选择/);

  // Resolve explicitly to 'mine'
  plan.conflicts[0].choice = 'mine';
  assert.equal(allConflictsResolved(plan.conflicts), true);
  assert.equal((applyRulesMergePlan(plan).rules[0].params as { threshold: number }).threshold, 80000);

  // Structural delete-vs-edit conflict on mapping
  const baseM = makeBaseMapping();
  const mineM: MappingSnapshot = {
    ...baseM,
    entries: [{ ...baseM.entries[0], unit: 'wan' }], // removed contractAmountYuan and edited amount
  };
  const latestM: MappingSnapshot = {
    ...baseM,
    version: '1.1.0',
    contentHash: 'hash-map-v2',
    entries: [
      baseM.entries[0],
      { ...baseM.entries[1], physicalFieldId: 'field99999' }, // edited contractAmountYuan
    ],
  };
  const mPlan = computeMappingMergePlan(baseM, mineM, latestM);
  const structConflict = mPlan.conflicts.find((c) => c.kind === 'structural');
  assert.ok(structConflict);
  assert.equal(structConflict.choice, null);
  assert.equal(allConflictsResolved(mPlan.conflicts), false);
  assert.throws(() => applyMappingMergePlan(mPlan), /未明确选择/);
});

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
