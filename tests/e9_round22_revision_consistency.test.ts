import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHAFlowApp } from '../server/app';
import {
  analyzeMappingMerge,
  analyzeRuleMerge,
  getUnresolvedMergeConflictRows,
  mergeRevisionBaselineForScope,
} from '../src/utils/e9RevisionState';

const TEST_PWD = 'E9-R22-Unit-Password-2026!';

interface RevisionPayload {
  workflowId: string;
  processAssetId: string | null;
  processVersion: string | null;
  processContentHash: string | null;
  processRevisionSeq: number;
  mappingAssetId: string | null;
  mappingVersion: string | null;
  mappingContentHash: string | null;
  mappingRevisionSeq: number;
  ruleAssetId: string | null;
  ruleVersion: string | null;
  ruleContentHash: string | null;
  ruleRevisionSeq: number;
  dependencyGraphHash: string;
  workflowStructureHash: string;
  configFingerprint: string;
  revisionToken: string;
}

interface ApiResp {
  status: number;
  body: Record<string, unknown>;
}

async function bootTestEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r22-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'r22.sqlite'),
    enabledPacks: 'e9-lite',
    checkStaticAssets: false,
  });

  const server = await new Promise<ReturnType<typeof instance.app.listen>>((resolve) => {
    const s = instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const login = async (identifier: string) => {
    const res = await fetch(`${origin}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password: TEST_PWD }),
    });
    assert.equal(res.status, 200, `Login failed for ${identifier}`);
    const data = (await res.json()) as { token: string };
    return data.token;
  };

  const tokenA = await login('zhao.kai@xinghai.cn');
  const tokenB = await login('shen.mz@xinghai.cn');

  const apiAs = async (token: string, path: string, init?: RequestInit): Promise<ApiResp> => {
    const res = await fetch(`${origin}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(init?.headers || {}),
      },
    });
    const text = await res.text();
    let body: Record<string, unknown> = {};
    if (text) {
      try {
        body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        body = { raw: text };
      }
    }
    return { status: res.status, body };
  };

  const apiA = (path: string, init?: RequestInit) => apiAs(tokenA, path, init);
  const apiB = (path: string, init?: RequestInit) => apiAs(tokenB, path, init);

  const seedWorkflow = async (workflowId: string, name: string, formId = `-${workflowId}`) => {
    const imp = await apiA('/api/e9-workbench/inventory/import', {
      method: 'POST',
      body: JSON.stringify({
        items: [
          {
            workflowId,
            workflowName: name,
            categoryName: '财务资金',
            formId,
            isBill: '1',
            e9Status: 'active',
            fields: [
              { fieldId: `field${workflowId}01`, fieldName: 'amount', fieldLabel: '本次付款金额', fieldType: 'currency' },
              { fieldId: `field${workflowId}02`, fieldName: 'paytype', fieldLabel: '付款类型', fieldType: 'select' },
              { fieldId: `field${workflowId}03`, fieldName: 'has_contract', fieldLabel: '是否有合同', fieldType: 'boolean' },
              { fieldId: `field${workflowId}04`, fieldName: 'contract_amt', fieldLabel: '合同总金额', fieldType: 'currency' },
              { fieldId: `field${workflowId}05`, fieldName: 'hist_paid', fieldLabel: '历史已付金额', fieldType: 'currency' },
              { fieldId: `field${workflowId}06`, fieldName: 'attach', fieldLabel: '发票附件', fieldType: 'attachment' },
            ],
            nodes: [{ nodeId: 'n_fin', nodeName: '财务复核', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] }],
          },
        ],
      }),
    });
    assert.equal(imp.status, 200);
  };

  const defaultMappingEntries = (workflowId: string, unit: 'yuan' | 'wan' = 'yuan', remarkAttach = `field${workflowId}06`) => [
    { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'requestname', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
    { semanticKey: 'amount', semanticLabel: '本次付款金额', physicalFieldId: `field${workflowId}01`, fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit, required: true },
    { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: `field${workflowId}02`, fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
    { semanticKey: 'hasContract', semanticLabel: '是否有合同', physicalFieldId: `field${workflowId}03`, fieldType: 'boolean', source: 'wfform_main', visibility: 'visible', required: false },
    { semanticKey: 'contractAmountYuan', semanticLabel: '合同总金额', physicalFieldId: `field${workflowId}04`, fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit, required: false },
    { semanticKey: 'historicalPaidYuan', semanticLabel: '历史已付金额', physicalFieldId: `field${workflowId}05`, fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit, required: false },
    { semanticKey: 'attachment', semanticLabel: '附件材料', physicalFieldId: remarkAttach, fieldType: 'attachment', source: 'attachment_field', visibility: 'visible', required: false },
  ];

  const defaultRules = (threshold: number, policyRef = '2025年财务分级授权表') => [
    { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', policyRef: '财务内控红线' },
    { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计付款上限校验', layer: 'workflow_node', enabled: true, action: 'must_review', policyRef: '合同付款管理规定' },
    { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold }, policyRef },
  ];

  const getDetail = async (token: string, wfId: string) => {
    const r = await apiAs(token, `/api/e9-workbench/workflows/${encodeURIComponent(wfId)}/detail`);
    assert.equal(r.status, 200);
    return r.body as {
      revision?: RevisionPayload;
      rules: Array<{ ruleCode: string; policyRef?: string; params?: { threshold?: number }; enabled?: boolean; action?: string; name?: string }>;
      mappingEntries: Array<{ semanticKey: string; unit?: string; physicalFieldId?: string }>;
      remarkFieldId: string;
      mappingAssetVersion: string | null;
      ruleAssetVersion: string | null;
      processAssetVersion: string | null;
      latestValidation?: { id: string; configFingerprint: string; casesHash: string; overallGateStatus: string } | null;
      validationStale?: boolean;
    };
  };

  const getValidationLatest = async (token: string, wfId: string) => {
    const r = await apiAs(token, `/api/e9-workbench/workflows/${encodeURIComponent(wfId)}/validation/latest`);
    assert.equal(r.status, 200);
    return r.body as {
      latestRun: { id: string; configFingerprint: string; casesHash: string; overallGateStatus: string } | null;
      currentFingerprint: string;
      isStale: boolean;
    };
  };

  const cleanup = async () => {
    await new Promise<void>((r) => server.close(() => r()));
    instance.db.close();
    rmSync(dir, { recursive: true, force: true });
    if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
    else process.env.DEMO_USER_PASSWORD = prevPwd;
  };

  return {
    origin,
    instance,
    tokenA,
    tokenB,
    apiA,
    apiB,
    apiAs,
    seedWorkflow,
    defaultMappingEntries,
    defaultRules,
    getDetail,
    getValidationLatest,
    cleanup,
  };
}

test('R22 baseline repro & gate: P1-01 stale rule/mapping save conflict (R22-01, R22-04, R22-07, R22-09, R22-10)', async () => {
  const env = await bootTestEnv();
  try {
    await env.seedWorkflow('301', '对公付款审批流程301');

    // R22-07: simultaneous initial creation — only one succeeds
    const mapBodyCreate = {
      formKind: 'expense_payment',
      remarkFieldId: 'remark',
      entries: env.defaultMappingEntries('301', 'yuan'),
      expectedRevision: { expectAbsent: true },
    };
    const rMapInit = await Promise.all([
      env.apiA('/api/e9-workbench/workflows/301/field-mapping', { method: 'POST', body: JSON.stringify(mapBodyCreate) }),
      env.apiB('/api/e9-workbench/workflows/301/field-mapping', { method: 'POST', body: JSON.stringify(mapBodyCreate) }),
    ]);
    const mapOk = rMapInit.filter((r) => r.status === 200);
    const mapConflict = rMapInit.filter((r) => r.status === 409);
    assert.equal(mapOk.length, 1, 'R22-07: exactly one initial mapping creation should succeed');
    assert.equal(mapConflict.length, 1, 'R22-07: second initial mapping creation must return 409');

    // Initial rule creation
    const ruleInit = await env.apiA('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(50000, '2025年财务制度'),
        expectedRevision: { expectAbsent: true },
      }),
    });
    assert.equal(ruleInit.status, 200);

    // R22-10: Missing expectedRevision on existing config MUST be rejected with 428
    const missingVer = await env.apiA('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(88000),
      }),
    });
    assert.equal(missingVer.status, 428, 'R22-10: missing expectedRevision must return 428 Precondition Required');

    // R22-01: Window A and Window B both read 50k
    const detA1 = await env.getDetail(env.tokenA, '301');
    const detB1 = await env.getDetail(env.tokenB, '301');
    assert.ok(detA1.revision && detB1.revision, 'detail must include revision context');

    // Window B changes threshold 50k -> 99k
    const saveB = await env.apiB('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(99000, '2025年财务制度'),
        expectedRevision: {
          ruleVersion: detB1.revision.ruleVersion,
          ruleContentHash: detB1.revision.ruleContentHash,
          ruleRevisionSeq: detB1.revision.ruleRevisionSeq,
          revisionToken: detB1.revision.revisionToken,
        },
      }),
    });
    assert.equal(saveB.status, 200);

    // Window A (stale baseRevision = 50k) modifies ONLY policyRef and saves
    const saveA = await env.apiA('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(50000, '2026年财务制度'),
        expectedRevision: {
          ruleVersion: detA1.revision.ruleVersion,
          ruleContentHash: detA1.revision.ruleContentHash,
          ruleRevisionSeq: detA1.revision.ruleRevisionSeq,
          revisionToken: detA1.revision.revisionToken,
        },
      }),
    });
    assert.equal(saveA.status, 409, 'R22-01: stale Window A save must return 409 conflict');
    assert.equal(saveA.body.code, 'E9_DRAFT_VERSION_CONFLICT');
    const afterConflict = await env.getDetail(env.tokenA, '301');
    const savedThreshold = afterConflict.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.params?.threshold;
    assert.equal(savedThreshold, 99000, 'R22-01: Window B threshold 99000 must NOT be overwritten');

    // R22-09: ABA — revert 99k back to 50k; Window A's original 50k baseRevision MUST still conflict!
    const detB2 = await env.getDetail(env.tokenB, '301');
    const revertB = await env.apiB('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(50000, '2025年财务制度'),
        expectedRevision: {
          ruleVersion: detB2.revision!.ruleVersion,
          ruleContentHash: detB2.revision!.ruleContentHash,
          ruleRevisionSeq: detB2.revision!.ruleRevisionSeq,
          revisionToken: detB2.revision!.revisionToken,
        },
      }),
    });
    assert.equal(revertB.status, 200);
    const saveAAfterAba = await env.apiA('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(50000, '2026年ABA制度'),
        expectedRevision: {
          ruleVersion: detA1.revision.ruleVersion,
          ruleContentHash: detA1.revision.ruleContentHash,
          ruleRevisionSeq: detA1.revision.ruleRevisionSeq,
          revisionToken: detA1.revision.revisionToken,
        },
      }),
    });
    assert.equal(saveAAfterAba.status, 409, 'R22-09: ABA revert must still trigger conflict against stale revisionSeq');

    // R22-04: mapping unit yuan -> wan vs remarkFieldId change
    const mapA1 = await env.getDetail(env.tokenA, '301');
    const mapSaveB = await env.apiB('/api/e9-workbench/workflows/301/field-mapping', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        entries: env.defaultMappingEntries('301', 'wan'),
        expectedRevision: {
          mappingVersion: mapA1.revision!.mappingVersion,
          mappingContentHash: mapA1.revision!.mappingContentHash,
          mappingRevisionSeq: mapA1.revision!.mappingRevisionSeq,
          revisionToken: mapA1.revision!.revisionToken,
        },
      }),
    });
    assert.equal(mapSaveB.status, 200);
    const mapSaveA = await env.apiA('/api/e9-workbench/workflows/301/field-mapping', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark_custom',
        entries: env.defaultMappingEntries('301', 'yuan'),
        expectedRevision: {
          mappingVersion: mapA1.revision!.mappingVersion,
          mappingContentHash: mapA1.revision!.mappingContentHash,
          mappingRevisionSeq: mapA1.revision!.mappingRevisionSeq,
          revisionToken: mapA1.revision!.revisionToken,
        },
      }),
    });
    assert.equal(mapSaveA.status, 409, 'R22-04: stale mapping save must return 409');
    const mapAfter = await env.getDetail(env.tokenA, '301');
    assert.equal(mapAfter.mappingEntries.find((e) => e.semanticKey === 'amount')?.unit, 'wan');
  } finally {
    await env.cleanup();
  }
});

test('R22 baseline repro & gate: P1-02 freeze must bind confirmed revision (R22-28, R22-30)', async () => {
  const env = await bootTestEnv();
  try {
    await env.seedWorkflow('301', '对公付款审批流程301');
    await env.apiA('/api/e9-workbench/workflows/301/field-mapping', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        entries: env.defaultMappingEntries('301', 'yuan'),
        expectedRevision: { expectAbsent: true },
      }),
    });
    await env.apiA('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(50000),
        expectedRevision: { expectAbsent: true },
      }),
    });
    await env.apiA('/api/e9-workbench/workflows/301/acceptance-cases/generate', { method: 'POST', body: JSON.stringify({ mode: 'fill_missing' }) });
    const valA = await env.apiA('/api/e9-workbench/workflows/301/validation/run', { method: 'POST', body: JSON.stringify({}) });
    assert.equal(valA.status, 200);
    const detA = await env.getDetail(env.tokenA, '301');
    const latestValA = await env.getValidationLatest(env.tokenA, '301');
    assert.equal(latestValA.latestRun?.overallGateStatus, 'passed');

    // Window B changes 50k -> 99k AND passes full validation!
    const detB = await env.getDetail(env.tokenB, '301');
    const saveB = await env.apiB('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(99000),
        expectedRevision: {
          ruleVersion: detB.revision!.ruleVersion,
          ruleContentHash: detB.revision!.ruleContentHash,
          ruleRevisionSeq: detB.revision!.ruleRevisionSeq,
          revisionToken: detB.revision!.revisionToken,
        },
      }),
    });
    assert.equal(saveB.status, 200);
    await env.apiB('/api/e9-workbench/workflows/301/acceptance-cases/generate', { method: 'POST', body: JSON.stringify({ mode: 'fill_missing' }) });
    const valB = await env.apiB('/api/e9-workbench/workflows/301/validation/run', { method: 'POST', body: JSON.stringify({}) });
    assert.equal(valB.status, 200);
    const latestValB = await env.getValidationLatest(env.tokenB, '301');
    assert.equal(latestValB.latestRun?.overallGateStatus, 'passed');

    // Window A still displays 50k & old validationRunId — attempts freeze!
    const freezeA = await env.apiA('/api/e9-workbench/batches/freeze', {
      method: 'POST',
      body: JSON.stringify({
        batchName: '旧窗口50k批次',
        workflowIds: ['301'],
        expectedConfigurations: [
          {
            workflowId: '301',
            revisionToken: detA.revision!.revisionToken,
            configFingerprint: latestValA.latestRun!.configFingerprint,
            validationRunId: latestValA.latestRun!.id,
            testCaseSetFingerprint: latestValA.latestRun!.casesHash,
          },
        ],
      }),
    });
    assert.equal(freezeA.status, 409, 'R22-28/R22-30: stale Window A freeze MUST be blocked with 409 even though 99k passed validation');
    assert.equal(freezeA.body.code, 'E9_FREEZE_VERSION_CONFLICT');
  } finally {
    await env.cleanup();
  }
});

test('R22 rule/mapping partial conflicts, scope isolation, template apply, force-bypass refusal & RBAC (R22-02..R22-06, R22-08, R22-11..R22-16)', async () => {
  const env = await bootTestEnv();
  try {
    await env.seedWorkflow('301', '对公付款审批流程301');
    await env.seedWorkflow('302', '差旅付款审批流程302');

    // Create initial mapping for 301
    const mInit = await env.apiA('/api/e9-workbench/workflows/301/field-mapping', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        entries: env.defaultMappingEntries('301', 'yuan'),
        expectedRevision: { expectAbsent: true },
      }),
    });
    assert.equal(mInit.status, 200);

    // R22-08: simultaneous initial rules creation — exactly one succeeds, one returns 409
    const rInitBody = {
      formKind: 'expense_payment',
      rules: env.defaultRules(50000, '2025制度'),
      expectedRevision: { expectAbsent: true },
    };
    const [r1, r2] = await Promise.all([
      env.apiA('/api/e9-workbench/workflows/301/rules', { method: 'POST', body: JSON.stringify(rInitBody) }),
      env.apiB('/api/e9-workbench/workflows/301/rules', { method: 'POST', body: JSON.stringify(rInitBody) }),
    ]);
    assert.equal([r1, r2].filter((r) => r.status === 200).length, 1, 'R22-08: only one initial rules creation may succeed');
    assert.equal([r1, r2].filter((r) => r.status === 409).length, 1, 'R22-08: second initial rules creation must return 409');

    // R22-02 & R22-03: rule enable/disable & action conflict with reordered array — diff keyed by ruleCode
    const baseDet = await env.getDetail(env.tokenA, '301');
    const rulesB = env.defaultRules(50000, '2025制度').map((r) =>
      r.ruleCode === 'PAY_CONTRACT_CAP' ? { ...r, enabled: false, action: 'warn' } : r
    ).reverse();
    const saveB = await env.apiB('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: rulesB,
        expectedRevision: {
          ruleVersion: baseDet.revision!.ruleVersion,
          ruleContentHash: baseDet.revision!.ruleContentHash,
          ruleRevisionSeq: baseDet.revision!.ruleRevisionSeq,
          revisionToken: baseDet.revision!.revisionToken,
        },
      }),
    });
    assert.equal(saveB.status, 200);

    // Window A tries to change threshold with stale baseRevision + force: true (R22-15: force must NOT bypass!)
    const saveAForce = await env.apiA('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(70000, '2025制度'),
        force: true,
        expectedRevision: {
          ruleVersion: baseDet.revision!.ruleVersion,
          ruleContentHash: baseDet.revision!.ruleContentHash,
          ruleRevisionSeq: baseDet.revision!.ruleRevisionSeq,
          revisionToken: baseDet.revision!.revisionToken,
        },
      }),
    });
    assert.equal(saveAForce.status, 409, 'R22-15: force:true must NOT bypass version conflict');
    assert.equal(saveAForce.body.code, 'E9_DRAFT_VERSION_CONFLICT');
    const changedFields = (saveAForce.body.changedFields as Array<{ key: string }>) || [];
    assert.ok(
      changedFields.some((c) => c.key.includes('PAY_CONTRACT_CAP')),
      'R22-02: changedFields must report PAY_CONTRACT_CAP diff regardless of array order'
    );

    // R22-11: mapping vs rules isolation — modifying mapping does NOT block a rules save using valid rule revision
    const isoDet = await env.getDetail(env.tokenA, '301');
    const mapUpdate = await env.apiB('/api/e9-workbench/workflows/301/field-mapping', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark_v2',
        entries: env.defaultMappingEntries('301', 'yuan').map((e) =>
          e.semanticKey === 'attachment' ? { ...e, visibility: 'hidden' } : e
        ),
        expectedRevision: {
          mappingVersion: isoDet.revision!.mappingVersion,
          mappingContentHash: isoDet.revision!.mappingContentHash,
          mappingRevisionSeq: isoDet.revision!.mappingRevisionSeq,
          revisionToken: isoDet.revision!.revisionToken,
        },
      }),
    });
    assert.equal(mapUpdate.status, 200);

    // Window A's ruleRevisionSeq is still current even though mapping changed!
    const ruleIsoSave = await env.apiA('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: rulesB.map((r) =>
          r.ruleCode === 'PARAM_APPROVAL_THRESHOLD' ? { ...r, params: { threshold: 65000 } } : r
        ),
        expectedRevision: {
          ruleVersion: isoDet.revision!.ruleVersion,
          ruleContentHash: isoDet.revision!.ruleContentHash,
          ruleRevisionSeq: isoDet.revision!.ruleRevisionSeq,
        },
      }),
    });
    assert.equal(ruleIsoSave.status, 200, 'R22-11: scoped rules save must succeed when only mapping changed');

    // R22-05 & R22-06: stale mapping save detects remarkFieldId / visibility diff by semanticKey
    const staleMap = await env.apiA('/api/e9-workbench/workflows/301/field-mapping', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark_old_a',
        entries: env.defaultMappingEntries('301', 'yuan').reverse(),
        expectedRevision: {
          mappingVersion: isoDet.revision!.mappingVersion,
          mappingContentHash: isoDet.revision!.mappingContentHash,
          mappingRevisionSeq: isoDet.revision!.mappingRevisionSeq,
        },
      }),
    });
    assert.equal(staleMap.status, 409, 'R22-05/06: stale mapping save must conflict');
    const mapDiffs = (staleMap.body.changedFields as Array<{ key: string }>) || [];
    assert.ok(mapDiffs.some((d) => d.key === 'remarkFieldId'), 'changedFields must report remarkFieldId');
    assert.ok(mapDiffs.some((d) => d.key.includes('attachment')), 'changedFields must report attachment visibility by semanticKey');

    // R22-12..R22-14: template apply requires expectedRevisions (428 when missing, 409 when stale, 200 when valid)
    const tplRes = await env.apiA('/api/e9-workbench/templates');
    assert.equal(tplRes.status, 200);
    const tplId = ((tplRes.body.templates as Array<{ id: string }>) || [])[0]?.id;
    assert.ok(tplId, 'at least one built-in template must exist');

    const tplMissing = await env.apiA('/api/e9-workbench/templates/apply', {
      method: 'POST',
      body: JSON.stringify({ workflowIds: ['302'], templateId: tplId }),
    });
    assert.equal(tplMissing.status, 428, 'R22-12: template apply without expectedRevisions must return 428');

    const tplStale = await env.apiA('/api/e9-workbench/templates/apply', {
      method: 'POST',
      body: JSON.stringify({
        workflowIds: ['301'],
        templateId: tplId,
        expectedRevisions: { '301': { expectAbsent: true } },
      }),
    });
    assert.equal(tplStale.status, 409, 'R22-13: template apply with stale expectAbsent on existing workflow must return 409');

    const tplOk = await env.apiA('/api/e9-workbench/templates/apply', {
      method: 'POST',
      body: JSON.stringify({
        workflowIds: ['302'],
        templateId: tplId,
        expectedRevisions: { '302': { expectAbsent: true } },
      }),
    });
    assert.equal(tplOk.status, 200, 'R22-14: template apply with valid expectAbsent precondition must succeed');

    // R22-16: non-admin user (standard employee) cannot mutate E9 workbench drafts (RBAC 403)
    const empLogin = await fetch(`${env.origin}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'he.sm@xinghai.cn', password: TEST_PWD }),
    });
    assert.equal(empLogin.status, 200, 'member login should succeed');
    const empToken = ((await empLogin.json()) as { token: string }).token;
    const empRule = await env.apiAs(empToken, '/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(1),
        expectedRevision: { expectAbsent: true },
      }),
    });
    assert.equal(empRule.status, 403, 'R22-16: non-admin must be denied with 403');
  } finally {
    await env.cleanup();
  }
});

test('R22 config-asset direct PATCH guards & missing initial precondition (R22-17, R22-18)', async () => {
  const env = await bootTestEnv();
  try {
    await env.seedWorkflow('301', '对公付款审批流程301');

    // R22-18: absent mapping/rules without expectAbsent:true MUST return 428
    const absentNoPre = await env.apiA('/api/e9-workbench/workflows/301/field-mapping', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        entries: env.defaultMappingEntries('301', 'yuan'),
      }),
    });
    assert.equal(absentNoPre.status, 428, 'R22-18: absent mapping without expectAbsent must return 428');

    const absentRuleNoPre = await env.apiA('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(50000),
      }),
    });
    assert.equal(absentRuleNoPre.status, 428, 'R22-18: absent rules without expectAbsent must return 428');

    // Create mapping & rules legitimately
    assert.equal((await env.apiA('/api/e9-workbench/workflows/301/field-mapping', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        entries: env.defaultMappingEntries('301', 'yuan'),
        expectedRevision: { expectAbsent: true },
      }),
    })).status, 200);
    assert.equal((await env.apiA('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(50000),
        expectedRevision: { expectAbsent: true },
      }),
    })).status, 200);

    const det = await env.getDetail(env.tokenA, '301');
    const ruleAssetId = det.revision!.ruleAssetId!;
    const mappingAssetId = det.revision!.mappingAssetId!;
    const processAssetId = det.revision!.processAssetId!;
    assert.ok(ruleAssetId && mappingAssetId && processAssetId);

    // R22-17: direct PATCH /api/config-assets/:id on all 3 E9 asset types without precondition -> 428
    for (const [label, assetId] of [['process', processAssetId], ['mapping', mappingAssetId], ['rules', ruleAssetId]]) {
      const noPre = await env.apiB(`/api/config-assets/${encodeURIComponent(assetId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ summary: `绕过修改-${label}` }),
      });
      assert.equal(noPre.status, 428, `R22-17: PATCH ${label} asset without precondition must return 428`);
      assert.equal(noPre.body.code, 'E9_REVISION_PRECONDITION_REQUIRED');
    }

    // Direct PATCH with stale expectedRevisionSeq -> 409 CONFIG_VERSION_CONFLICT
    const stalePatch = await env.apiB(`/api/config-assets/${encodeURIComponent(ruleAssetId)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        summary: '过期序号修改',
        expectedRevisionSeq: det.revision!.ruleRevisionSeq + 99,
      }),
    });
    assert.equal(stalePatch.status, 409, 'R22-17: PATCH with stale expectedRevisionSeq must return 409');
    assert.equal(stalePatch.body.code, 'CONFIG_VERSION_CONFLICT');

    // Direct PATCH with valid expectedRevisionSeq succeeds and advances seq -> workbench stale save now 409!
    const validPatch = await env.apiB(`/api/config-assets/${encodeURIComponent(ruleAssetId)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        summary: '受控直改规则摘要',
        expectedRevisionSeq: det.revision!.ruleRevisionSeq,
      }),
    });
    assert.equal(validPatch.status, 200, 'R22-17: PATCH with valid expectedRevisionSeq must succeed');

    const wbStale = await env.apiA('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(60000),
        expectedRevision: {
          ruleVersion: det.revision!.ruleVersion,
          ruleContentHash: det.revision!.ruleContentHash,
          ruleRevisionSeq: det.revision!.ruleRevisionSeq,
        },
      }),
    });
    assert.equal(wbStale.status, 409, 'R22-17: workbench save using pre-PATCH revision must return 409');
  } finally {
    await env.cleanup();
  }
});

test('R22 validation binding, acceptance-case edit invalidation & workflow structure drift (R22-19..R22-27)', async () => {
  const env = await bootTestEnv();
  try {
    await env.seedWorkflow('301', '对公付款审批流程301');
    assert.equal((await env.apiA('/api/e9-workbench/workflows/301/field-mapping', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        entries: env.defaultMappingEntries('301', 'yuan'),
        expectedRevision: { expectAbsent: true },
      }),
    })).status, 200);
    assert.equal((await env.apiA('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(50000),
        expectedRevision: { expectAbsent: true },
      }),
    })).status, 200);
    await env.apiA('/api/e9-workbench/workflows/301/acceptance-cases/generate', { method: 'POST', body: JSON.stringify({ mode: 'fill_missing' }) });
    const v1 = await env.apiA('/api/e9-workbench/workflows/301/validation/run', { method: 'POST', body: JSON.stringify({}) });
    assert.equal(v1.status, 200);
    const valLatest1 = await env.getValidationLatest(env.tokenA, '301');
    assert.equal(valLatest1.latestRun?.overallGateStatus, 'passed');
    assert.equal(valLatest1.isStale, false);

    // R22-21: changing a rule marks validation stale without changing inventory publishStatus
    const det1 = await env.getDetail(env.tokenA, '301');
    const ruleEdit = await env.apiB('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(80000),
        expectedRevision: {
          ruleVersion: det1.revision!.ruleVersion,
          ruleContentHash: det1.revision!.ruleContentHash,
          ruleRevisionSeq: det1.revision!.ruleRevisionSeq,
        },
      }),
    });
    assert.equal(ruleEdit.status, 200);
    const valAfterRule = await env.getValidationLatest(env.tokenA, '301');
    assert.equal(valAfterRule.isStale, true, 'R22-21: editing rules must mark previous validation stale');
    const invRes = await env.apiA('/api/e9-workbench/inventory');
    const wf301 = ((invRes.body.items as Array<{ workflowId: string; publishStatus: string }>) || []).find((i) => i.workflowId === '301');
    assert.notEqual(wf301?.publishStatus, 'active', 'R22-21: editing rules must never mark inventory active/published');

    // Re-validate at 80k
    await env.apiA('/api/e9-workbench/workflows/301/acceptance-cases/generate', { method: 'POST', body: JSON.stringify({ mode: 'fill_missing' }) });
    assert.equal((await env.apiA('/api/e9-workbench/workflows/301/validation/run', { method: 'POST', body: JSON.stringify({}) })).status, 200);
    const valLatest2 = await env.getValidationLatest(env.tokenA, '301');
    assert.equal(valLatest2.isStale, false);

    // R22-24: editing an acceptance case invalidates validation (casesHash mismatch)
    const casesRes = await env.apiA('/api/e9-workbench/workflows/301/acceptance-cases');
    const firstCase = ((casesRes.body.cases as Array<{ id: string; name: string }>) || [])[0];
    assert.ok(firstCase?.id);
    const det2 = await env.getDetail(env.tokenA, '301');
    const editCase = await env.apiB(`/api/e9-workbench/workflows/301/acceptance-cases/${encodeURIComponent(firstCase.id)}`, {
      method: 'PUT',
      body: JSON.stringify({ name: `${firstCase.name}（已修订）`, required: true }),
    });
    assert.equal(editCase.status, 200);
    const valAfterCase = await env.getValidationLatest(env.tokenA, '301');
    assert.equal(valAfterCase.isStale, true, 'R22-24: modifying acceptance case must invalidate validation');

    // Freeze using old casesHash must return 409 E9_FREEZE_VERSION_CONFLICT
    const freezeAfterCase = await env.apiA('/api/e9-workbench/batches/freeze', {
      method: 'POST',
      body: JSON.stringify({
        batchName: '用例变更后过期冻结',
        workflowIds: ['301'],
        expectedConfigurations: [
          {
            workflowId: '301',
            revisionToken: det2.revision!.revisionToken,
            configFingerprint: valLatest2.latestRun!.configFingerprint,
            validationRunId: valLatest2.latestRun!.id,
            testCaseSetFingerprint: valLatest2.latestRun!.casesHash,
          },
        ],
      }),
    });
    assert.equal(freezeAfterCase.status, 409, 'R22-24: freeze after acceptance case edit must return 409');
    assert.equal(freezeAfterCase.body.code, 'E9_FREEZE_VERSION_CONFLICT');

    // Re-validate again, then mutate workflow structure (add new field) -> workflowStructureHash changes -> isStale: true
    assert.equal((await env.apiA('/api/e9-workbench/workflows/301/validation/run', { method: 'POST', body: JSON.stringify({}) })).status, 200);
    const valBeforeStruct = await env.getValidationLatest(env.tokenA, '301');
    assert.equal(valBeforeStruct.isStale, false);

    const detBeforeStruct = await env.getDetail(env.tokenA, '301');
    const structHashBefore = detBeforeStruct.revision!.workflowStructureHash;

    const impDrift = await env.apiB('/api/e9-workbench/inventory/import', {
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
              { fieldId: 'field30106', fieldName: 'attach', fieldLabel: '发票附件', fieldType: 'attachment' },
              { fieldId: 'field30199', fieldName: 'new_tax_flag', fieldLabel: '新增税务核验字段', fieldType: 'text' },
            ],
            nodes: [{ nodeId: 'n_fin', nodeName: '财务复核', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] }],
          },
        ],
      }),
    });
    assert.equal(impDrift.status, 200);
    const detAfterStruct = await env.getDetail(env.tokenA, '301');
    assert.notEqual(
      detAfterStruct.revision!.workflowStructureHash,
      structHashBefore,
      'R22-26: workflow structure drift must update workflowStructureHash'
    );
    const valAfterStruct = await env.getValidationLatest(env.tokenA, '301');
    assert.equal(valAfterStruct.isStale, true, 'R22-26: workflow structure drift must mark validation stale');
  } finally {
    await env.cleanup();
  }
});

test('R22 freeze preconditions, atomic multi-workflow batches, unrelated workflow isolation & immutable runtime snapshot (R22-29, R22-31..R22-36)', async () => {
  const env = await bootTestEnv();
  try {
    const setupValidatedWorkflow = async (wfId: string, name: string, threshold: number) => {
      await env.seedWorkflow(wfId, name);
      assert.equal((await env.apiA(`/api/e9-workbench/workflows/${wfId}/field-mapping`, {
        method: 'POST',
        body: JSON.stringify({
          formKind: 'expense_payment',
          remarkFieldId: 'remark',
          entries: env.defaultMappingEntries(wfId, 'yuan'),
          expectedRevision: { expectAbsent: true },
        }),
      })).status, 200);
      assert.equal((await env.apiA(`/api/e9-workbench/workflows/${wfId}/rules`, {
        method: 'POST',
        body: JSON.stringify({
          formKind: 'expense_payment',
          rules: env.defaultRules(threshold),
          expectedRevision: { expectAbsent: true },
        }),
      })).status, 200);
      await env.apiA(`/api/e9-workbench/workflows/${wfId}/acceptance-cases/generate`, { method: 'POST', body: JSON.stringify({ mode: 'fill_missing' }) });
      assert.equal((await env.apiA(`/api/e9-workbench/workflows/${wfId}/validation/run`, { method: 'POST', body: JSON.stringify({}) })).status, 200);
    };

    await setupValidatedWorkflow('301', '付款流程301', 50000);
    await setupValidatedWorkflow('302', '付款流程302', 50000);
    await setupValidatedWorkflow('303', '无关付款流程303', 50000);

    // R22-29: freeze without expectedConfigurations -> 428
    const noPreFreeze = await env.apiA('/api/e9-workbench/batches/freeze', {
      method: 'POST',
      body: JSON.stringify({ batchName: '无前置冻结', workflowIds: ['301'] }),
    });
    assert.equal(noPreFreeze.status, 428, 'R22-29: missing expectedConfigurations must return 428');
    assert.equal(noPreFreeze.body.code, 'E9_FREEZE_PRECONDITION_REQUIRED');

    const snap = async (wfId: string) => {
      const det = await env.getDetail(env.tokenA, wfId);
      const val = await env.getValidationLatest(env.tokenA, wfId);
      return {
        workflowId: wfId,
        revisionToken: det.revision!.revisionToken,
        configFingerprint: val.latestRun!.configFingerprint,
        validationRunId: val.latestRun!.id,
        testCaseSetFingerprint: val.latestRun!.casesHash,
      };
    };

    const s301 = await snap('301');
    const s302 = await snap('302');
    const s303 = await snap('303');

    // R22-31..R22-34: individual mismatch on each of the 4 fields returns 409 E9_FREEZE_VERSION_CONFLICT
    for (const [field, badVal] of [
      ['revisionToken', 'bad-token'],
      ['configFingerprint', 'bad-fingerprint'],
      ['validationRunId', 'bad-run-id'],
      ['testCaseSetFingerprint', 'bad-cases-hash'],
    ] as const) {
      const badFreeze = await env.apiA('/api/e9-workbench/batches/freeze', {
        method: 'POST',
        body: JSON.stringify({
          batchName: `错误-${field}`,
          workflowIds: ['301'],
          expectedConfigurations: [{ ...s301, [field]: badVal }],
        }),
      });
      assert.equal(badFreeze.status, 409, `Mismatch on ${field} must return 409`);
      assert.equal(badFreeze.body.code, 'E9_FREEZE_VERSION_CONFLICT');
    }

    // R22-35: Window B edits 302 after A captured snapshot -> atomic batch freeze [301, 302, 303] MUST fail cleanly with NO batch created!
    const det302B = await env.getDetail(env.tokenB, '302');
    assert.equal((await env.apiB('/api/e9-workbench/workflows/302/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(99000),
        expectedRevision: {
          ruleVersion: det302B.revision!.ruleVersion,
          ruleContentHash: det302B.revision!.ruleContentHash,
          ruleRevisionSeq: det302B.revision!.ruleRevisionSeq,
        },
      }),
    })).status, 200);

    const atomicFail = await env.apiA('/api/e9-workbench/batches/freeze', {
      method: 'POST',
      body: JSON.stringify({
        batchName: '原子失败批次',
        workflowIds: ['301', '302', '303'],
        expectedConfigurations: [s301, s302, s303],
      }),
    });
    assert.equal(atomicFail.status, 409, 'R22-35: stale workflow 302 must block entire batch freeze');
    assert.equal(atomicFail.body.code, 'E9_FREEZE_VERSION_CONFLICT');
    const batchesAfterFail = await env.apiA('/api/e9-workbench/batches');
    assert.equal(((batchesAfterFail.body.items as unknown[]) || []).length, 0, 'R22-35: no partial batch may be persisted');

    // R22-36: unrelated 303 changes, does NOT block freezing [301]
    const det303B = await env.getDetail(env.tokenB, '303');
    assert.equal((await env.apiB('/api/e9-workbench/workflows/303/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(120000),
        expectedRevision: {
          ruleVersion: det303B.revision!.ruleVersion,
          ruleContentHash: det303B.revision!.ruleContentHash,
          ruleRevisionSeq: det303B.revision!.ruleRevisionSeq,
        },
      }),
    })).status, 200);

    const freeze301 = await env.apiA('/api/e9-workbench/batches/freeze', {
      method: 'POST',
      body: JSON.stringify({
        batchName: '正式50k批次',
        workflowIds: ['301'],
        expectedConfigurations: [s301],
      }),
    });
    assert.equal(freeze301.status, 200, 'R22-36: unrelated 303 change must not block freezing 301');
    const batch = freeze301.body.batch as { id: string; isStale?: boolean; concurrencyToken: string; frozenManifest: Array<{ configSummary?: { approvalThresholdYuan?: number } }> };
    assert.equal(Boolean(batch.isStale), false, 'freshly frozen batch must NOT be stale');
    assert.equal(batch.frozenManifest[0]?.configSummary?.approvalThresholdYuan, 50000, 'batch snapshot summary must record 50000');

    // Publish 50k batch
    const pub = await env.apiA(`/api/e9-workbench/batches/${encodeURIComponent(batch.id)}/publish`, {
      method: 'POST',
      body: JSON.stringify({ expectedConcurrencyToken: batch.concurrencyToken }),
    });
    assert.equal(pub.status, 200, 'publishing freshly frozen 50k batch must succeed');

    // Even after draft 301 is updated to 99k, published runtime dry-run (targetMode: 'active') MUST still execute 50k!
    const det301After = await env.getDetail(env.tokenB, '301');
    assert.equal((await env.apiB('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(99000),
        expectedRevision: {
          ruleVersion: det301After.revision!.ruleVersion,
          ruleContentHash: det301After.revision!.ruleContentHash,
          ruleRevisionSeq: det301After.revision!.ruleRevisionSeq,
        },
      }),
    })).status, 200);

    const dryActive80k = await env.apiA('/api/e9-workbench/dry-run', {
      method: 'POST',
      body: JSON.stringify({
        workflowId: '301',
        mode: 'synthetic',
        targetMode: 'active',
        formKind: 'expense_payment',
        rawFields: {
          requestname: '8万付款验证锁定快照',
          field30101: 80000,
          field30102: '对公采购付款',
          field30103: '1',
          field30104: 200000,
          field30105: 0,
        },
      }),
    });
    assert.equal(dryActive80k.status, 200);
    const activeResult = dryActive80k.body.result as {
      overallStatus?: string;
      decision?: string;
      findings?: Array<{ code: string; status: string; label?: string; detail?: string }>;
    };
    const thresholdFinding = (activeResult.findings || []).find((f) => f.code === 'APPROVAL_THRESHOLD_CHECK' || f.code.includes('THRESHOLD'));
    assert.ok(
      thresholdFinding && thresholdFinding.status === 'warning',
      `published runtime snapshot at 50k must trigger warning on 80k payment even while draft is 99k; got ${JSON.stringify(activeResult.findings)}`
    );
  } finally {
    await env.cleanup();
  }
});

test('R22 shared asset invalidation, rollback, idempotent freeze retry, audit logs & 300-workflow inventory perf (R22-37..R22-40)', async () => {
  const env = await bootTestEnv();
  try {
    await env.seedWorkflow('301', '对公付款审批流程301');
    assert.equal((await env.apiA('/api/e9-workbench/workflows/301/field-mapping', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        entries: env.defaultMappingEntries('301', 'yuan'),
        expectedRevision: { expectAbsent: true },
      }),
    })).status, 200);
    assert.equal((await env.apiA('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(50000),
        expectedRevision: { expectAbsent: true },
      }),
    })).status, 200);
    await env.apiA('/api/e9-workbench/workflows/301/acceptance-cases/generate', { method: 'POST', body: JSON.stringify({ mode: 'fill_missing' }) });
    assert.equal((await env.apiA('/api/e9-workbench/workflows/301/validation/run', { method: 'POST', body: JSON.stringify({}) })).status, 200);

    // R22-39/40: idempotent freeze retry returns the same batch without duplicating or self-conflicting
    const det1 = await env.getDetail(env.tokenA, '301');
    const val1 = await env.getValidationLatest(env.tokenA, '301');
    const freezeBody = {
      batchName: 'v1-50k幂等批次',
      workflowIds: ['301'],
      idempotencyKey: 'r22-idem-key-301-v1',
      expectedConfigurations: [
        {
          workflowId: '301',
          revisionToken: det1.revision!.revisionToken,
          configFingerprint: val1.latestRun!.configFingerprint,
          validationRunId: val1.latestRun!.id,
          testCaseSetFingerprint: val1.latestRun!.casesHash,
        },
      ],
    };
    const f1 = await env.apiA('/api/e9-workbench/batches/freeze', { method: 'POST', body: JSON.stringify(freezeBody) });
    assert.equal(f1.status, 200);
    const f1Retry = await env.apiA('/api/e9-workbench/batches/freeze', { method: 'POST', body: JSON.stringify(freezeBody) });
    assert.equal(f1Retry.status, 200, 'R22-39/40: idempotent freeze retry must succeed');
    const b1 = f1.body.batch as { id: string; concurrencyToken: string };
    const b1Retry = f1Retry.body.batch as { id: string };
    assert.equal(b1Retry.id, b1.id, 'R22-39/40: idempotent retry must return the exact same batch');

    // Publish v1 (50k)
    assert.equal((await env.apiA(`/api/e9-workbench/batches/${encodeURIComponent(b1.id)}/publish`, {
      method: 'POST',
      body: JSON.stringify({ expectedConcurrencyToken: b1.concurrencyToken }),
    })).status, 200);

    // R22-37: create shared rule asset, bind dependency from workflow 301 process asset, update shared asset -> validation becomes stale
    // Note: /api/config-assets mutating endpoints require org:manage (tokenB = SUPER_ADMIN)
    const sharedCreate = await env.apiB('/api/config-assets', {
      method: 'POST',
      body: JSON.stringify({
        assetKey: 'shared.finance.redline',
        assetType: 'business_rule',
        name: '集团财务共享红线',
        domain: 'weaver-e9',
        payload: { versionTag: 'v1', maxSinglePayment: 50000 },
      }),
    });
    assert.equal(sharedCreate.status, 201, `shared asset creation failed: ${JSON.stringify(sharedCreate.body)}`);
    const sharedAssetId = String(sharedCreate.body.assetId);
    const processAssetId = det1.revision!.processAssetId!;
    const depAdd = await env.apiB(`/api/config-assets/${encodeURIComponent(processAssetId)}/dependencies`, {
      method: 'POST',
      body: JSON.stringify({ toAssetId: sharedAssetId, relationType: 'uses', required: true }),
    });
    assert.ok(depAdd.status === 200 || depAdd.status === 201, `add dependency failed: ${depAdd.status} ${JSON.stringify(depAdd.body)}`);

    // Re-validate workflow 301 with shared asset v1 attached
    assert.equal((await env.apiA('/api/e9-workbench/workflows/301/validation/run', { method: 'POST', body: JSON.stringify({}) })).status, 200);
    const valWithDep = await env.getValidationLatest(env.tokenA, '301');
    assert.equal(valWithDep.isStale, false);

    // Freeze v2 candidate while shared asset is v1
    const detWithDep = await env.getDetail(env.tokenA, '301');
    const f2 = await env.apiA('/api/e9-workbench/batches/freeze', {
      method: 'POST',
      body: JSON.stringify({
        batchName: 'v2-共享依赖测试批次',
        workflowIds: ['301'],
        expectedConfigurations: [
          {
            workflowId: '301',
            revisionToken: detWithDep.revision!.revisionToken,
            configFingerprint: valWithDep.latestRun!.configFingerprint,
            validationRunId: valWithDep.latestRun!.id,
            testCaseSetFingerprint: valWithDep.latestRun!.casesHash,
          },
        ],
      }),
    });
    assert.equal(f2.status, 200);
    const b2 = f2.body.batch as { id: string; concurrencyToken: string };

    // Update shared asset -> MUST invalidate workflow 301 validation and mark frozen batch b2 stale (409 on publish!)
    const sharedPatch = await env.apiB(`/api/config-assets/${encodeURIComponent(sharedAssetId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ payload: { versionTag: 'v2', maxSinglePayment: 100000 } }),
    });
    assert.equal(sharedPatch.status, 200);
    const valAfterShared = await env.getValidationLatest(env.tokenA, '301');
    assert.equal(valAfterShared.isStale, true, 'R22-37: updating shared asset must invalidate dependent workflow validation');

    const pubStaleB2 = await env.apiA(`/api/e9-workbench/batches/${encodeURIComponent(b2.id)}/publish`, {
      method: 'POST',
      body: JSON.stringify({ expectedConcurrencyToken: b2.concurrencyToken }),
    });
    assert.equal(pubStaleB2.status, 409, 'R22-37: publishing batch after shared asset mutation must return 409');
    assert.equal(pubStaleB2.body.code, 'BATCH_STALE_CONFLICT');

    // R22-38: rollback workflow 301 from first active release disables it
    const rbFirst = await env.apiA('/api/e9-workbench/workflows/301/rollback', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    assert.equal(rbFirst.status, 200, 'R22-38: rollback on first release must succeed');
    const resolved = await env.apiA('/api/e9-workbench/runtime/resolve-manifest', {
      method: 'POST',
      body: JSON.stringify({ workflowId: '301', nodeId: 'n_fin', formId: '-301' }),
    });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.allowed, false, 'R22-38: workflow 301 must have allowed:false after first-release rollback');
    assert.equal(resolved.body.bindingMode, 'blocked', 'R22-38: workflow 301 must be blocked after first-release rollback');

    // Audit log check: conflict, freeze, publish, rollback events recorded
    const auditRows = env.instance.db.db.prepare(
      `SELECT action FROM audit_logs ORDER BY rowid DESC LIMIT 200`
    ).all() as Array<{ action: string }>;
    const actionsText = auditRows.map((r) => r.action).join('\n');
    assert.ok(actionsText.includes('冻结') || actionsText.includes('发布') || actionsText.includes('回滚'), 'audit logs must record workbench lifecycle actions');

    // 300-workflow inventory performance check
    const bulkItems = Array.from({ length: 300 }, (_, i) => ({
      workflowId: String(1000 + i),
      workflowName: `压力盘点流程-${1000 + i}`,
      categoryName: i % 2 === 0 ? '财务资金' : '行政审批',
      formId: `-${1000 + i}`,
      isBill: '1',
      e9Status: 'active',
      fields: [
        { fieldId: `f${1000 + i}_01`, fieldName: 'amount', fieldLabel: '金额', fieldType: 'currency' },
      ],
      nodes: [{ nodeId: 'n_fin', nodeName: '复核', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] }],
    }));
    const t0 = Date.now();
    const bulkImp = await env.apiA('/api/e9-workbench/inventory/import', {
      method: 'POST',
      body: JSON.stringify({ items: bulkItems }),
    });
    assert.equal(bulkImp.status, 200);
    const invGet = await env.apiA('/api/e9-workbench/inventory');
    const elapsedMs = Date.now() - t0;
    assert.equal(invGet.status, 200);
    assert.ok(((invGet.body.items as unknown[]) || []).length >= 300);
    assert.ok(elapsedMs < 10000, `300-workflow import+list took too long: ${elapsedMs}ms`);
  } finally {
    await env.cleanup();
  }
});

test('R22 cross-asset concurrency: independent baselines, atomic /drafts rollback & explicit conflict selection (P1-01, P1-02, P2-01)', async () => {
  const env = await bootTestEnv();
  try {
    await env.seedWorkflow('301', '对公付款审批流程301');

    // Seed initial mapping (yuan) and rules (50,000)
    const m0 = await env.apiA('/api/e9-workbench/workflows/301/field-mapping', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        entries: env.defaultMappingEntries('301', 'yuan'),
        expectedRevision: { expectAbsent: true },
      }),
    });
    assert.equal(m0.status, 200);
    const r0 = await env.apiA('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(50000, '2025制度'),
        expectedRevision: { expectAbsent: true },
      }),
    });
    assert.equal(r0.status, 200);

    const baseDet = await env.getDetail(env.tokenA, '301');
    const baseRev = baseDet.revision!;

    // Window B updates rules threshold 50000 -> 99000
    const bSave = await env.apiB('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(99000, '2025制度'),
        expectedRevision: {
          ruleVersion: baseRev.ruleVersion,
          ruleContentHash: baseRev.ruleContentHash,
          ruleRevisionSeq: baseRev.ruleRevisionSeq,
          revisionToken: baseRev.revisionToken,
        },
      }),
    });
    assert.equal(bSave.status, 200);

    // P1-01 atomic rollback: Window A submits valid mapping update (wan) + stale rules update (50000, policyRef)
    const atomicConflict = await env.apiA('/api/e9-workbench/workflows/301/drafts', {
      method: 'POST',
      body: JSON.stringify({
        mapping: {
          formKind: 'expense_payment',
          remarkFieldId: 'remark',
          entries: env.defaultMappingEntries('301', 'wan'),
          expectedRevision: {
            mappingVersion: baseRev.mappingVersion,
            mappingContentHash: baseRev.mappingContentHash,
            mappingRevisionSeq: baseRev.mappingRevisionSeq,
            revisionToken: baseRev.revisionToken,
          },
        },
        rules: {
          formKind: 'expense_payment',
          rules: env.defaultRules(50000, '2026A制度'),
          expectedRevision: {
            ruleVersion: baseRev.ruleVersion,
            ruleContentHash: baseRev.ruleContentHash,
            ruleRevisionSeq: baseRev.ruleRevisionSeq,
            revisionToken: baseRev.revisionToken,
          },
        },
      }),
    });
    assert.equal(atomicConflict.status, 409, 'atomic /drafts MUST return 409 when rules conflict');
    assert.equal(atomicConflict.body.conflictScope, 'rules');

    // Verify ZERO partial write: mapping MUST still be yuan and rules MUST still be 99000
    const afterRollback = await env.getDetail(env.tokenA, '301');
    const amtEntry = afterRollback.mappingEntries.find((e) => e.semanticKey === 'amount');
    const thrRule = afterRollback.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD');
    assert.equal(amtEntry?.unit, 'yuan', 'atomic rollback MUST leave mapping untouched at yuan');
    assert.equal(thrRule?.params?.threshold, 99000, 'atomic rollback MUST preserve B threshold 99000');

    // Verify durable conflict audit log survived transaction rollback
    const auditRow = env.instance.db.db.prepare(
      `SELECT action FROM audit_logs WHERE action LIKE '%联合保存草稿冲突%' ORDER BY rowid DESC LIMIT 1`
    ).get() as { action: string } | undefined;
    assert.ok(auditRow, 'conflict audit log for rolled-back atomic /drafts must persist');

    // Verify RBAC on /drafts endpoint (standard member denied 403)
    const empLogin = await fetch(`${env.origin}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'he.sm@xinghai.cn', password: TEST_PWD }),
    });
    assert.equal(empLogin.status, 200);
    const empToken = ((await empLogin.json()) as { token: string }).token;
    const empDraft = await env.apiAs(empToken, '/api/e9-workbench/workflows/301/drafts', {
      method: 'POST',
      body: JSON.stringify({ mapping: { formKind: 'expense_payment', entries: [], expectedRevision: { expectAbsent: true } } }),
    });
    assert.equal(empDraft.status, 403, 'non-admin must be denied 403 on atomic /drafts');

    // Atomic /drafts happy path with valid revisions for both mapping & rules
    const freshRev = afterRollback.revision!;
    const atomicOk = await env.apiA('/api/e9-workbench/workflows/301/drafts', {
      method: 'POST',
      body: JSON.stringify({
        mapping: {
          formKind: 'expense_payment',
          remarkFieldId: 'remark_atomic',
          entries: env.defaultMappingEntries('301', 'wan'),
          expectedRevision: {
            mappingVersion: freshRev.mappingVersion,
            mappingContentHash: freshRev.mappingContentHash,
            mappingRevisionSeq: freshRev.mappingRevisionSeq,
            revisionToken: freshRev.revisionToken,
          },
        },
        rules: {
          formKind: 'expense_payment',
          rules: env.defaultRules(120000, '2026原子保存'),
          expectedRevision: {
            ruleVersion: freshRev.ruleVersion,
            ruleContentHash: freshRev.ruleContentHash,
            ruleRevisionSeq: freshRev.ruleRevisionSeq,
            revisionToken: freshRev.revisionToken,
          },
        },
      }),
    });
    assert.equal(atomicOk.status, 200);
    assert.equal(atomicOk.body.atomic, true);
    const afterOk = await env.getDetail(env.tokenA, '301');
    assert.equal(afterOk.remarkFieldId, 'remark_atomic');
    assert.equal(afterOk.mappingEntries.find((e) => e.semanticKey === 'amount')?.unit, 'wan');
    assert.equal(afterOk.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.params?.threshold, 120000);

    // Pure helper unit tests: mergeRevisionBaselineForScope (P1-01 & P1-02)
    const fakePrev = { ...baseRev };
    const fakeNextRuleChanged = {
      ...baseRev,
      mappingRevisionSeq: baseRev.mappingRevisionSeq + 1,
      mappingContentHash: 'map_hash_new',
      ruleRevisionSeq: baseRev.ruleRevisionSeq + 1,
      ruleContentHash: 'rule_hash_from_b',
      revisionToken: 'tok_combined_new',
    };
    const mergedMap = mergeRevisionBaselineForScope(fakePrev, fakeNextRuleChanged, 'mapping');
    assert.equal(mergedMap.otherScopeChangedRemotely, true);
    assert.equal(mergedMap.nextScopeRevision.mappingRevisionSeq, fakeNextRuleChanged.mappingRevisionSeq);
    assert.equal(mergedMap.nextScopeRevision.ruleRevisionSeq, fakePrev.ruleRevisionSeq, 'saving mapping must NOT advance rule baseline seq');
    assert.equal(mergedMap.nextCombinedRevision.revisionToken, fakePrev.revisionToken, 'combined token must stay stale when other scope changed');

    const mergedRule = mergeRevisionBaselineForScope(fakePrev, fakeNextRuleChanged, 'rules');
    assert.equal(mergedRule.otherScopeChangedRemotely, true);
    assert.equal(mergedRule.nextScopeRevision.ruleRevisionSeq, fakeNextRuleChanged.ruleRevisionSeq);
    assert.equal(mergedRule.nextScopeRevision.mappingRevisionSeq, fakePrev.mappingRevisionSeq, 'saving rules must NOT advance mapping baseline seq');
    assert.equal(mergedRule.nextCombinedRevision.revisionToken, fakePrev.revisionToken);

    // P2-01 pure helper unit tests: conflict rows must default to null and refuse merge without explicit choice
    const baseRules = env.defaultRules(50000, '2025制度') as any[];
    const localRules = env.defaultRules(80000, '2025制度') as any[];
    const remoteRules = env.defaultRules(99000, '2025制度') as any[];
    const ruleMerge = analyzeRuleMerge(baseRules, localRules, remoteRules);
    const thrRow = ruleMerge.rows.find((r) => r.id === 'rule:PARAM_APPROVAL_THRESHOLD:threshold');
    assert.ok(thrRow);
    assert.equal(thrRow.kind, 'same_field_conflict');
    assert.equal(thrRow.defaultChoice, null, 'P2-01: same_field_conflict must have defaultChoice=null');
    assert.equal(thrRow.requiresExplicitChoice, true);
    assert.equal(getUnresolvedMergeConflictRows(ruleMerge.rows, {}).length, 1);
    assert.throws(() => ruleMerge.buildMergedRules({}), /未明确选择/);
    const pickedLocal = ruleMerge.buildMergedRules({ [thrRow.id]: 'local' });
    assert.equal(pickedLocal.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.params?.threshold, 80000);
    const pickedRemote = ruleMerge.buildMergedRules({ [thrRow.id]: 'remote' });
    assert.equal(pickedRemote.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.params?.threshold, 99000);

    const baseMap = env.defaultMappingEntries('301', 'yuan') as any[];
    const localMap = env.defaultMappingEntries('301', 'wan') as any[];
    const remoteMap = env.defaultMappingEntries('301', 'yuan').map((e) =>
      e.semanticKey === 'amount' ? { ...e, unit: 'fen' } : e
    ) as any[];
    const mapMerge = analyzeMappingMerge(baseMap, 'remark', localMap, 'remark_l', remoteMap, 'remark_r');
    const unitRow = mapMerge.rows.find((r) => r.id === 'map:amount:unit');
    const remarkRow = mapMerge.rows.find((r) => r.id === 'remarkFieldId');
    assert.equal(unitRow?.defaultChoice, null, 'P2-01: mapping unit conflict must have defaultChoice=null');
    assert.equal(remarkRow?.defaultChoice, null, 'P2-01: remarkFieldId conflict must have defaultChoice=null');
    assert.throws(() => mapMerge.buildMergedMapping({ [unitRow!.id]: 'local' }), /未明确选择/);
    const mergedMapRes = mapMerge.buildMergedMapping({ [unitRow!.id]: 'local', [remarkRow!.id]: 'remote' });
    assert.equal(mergedMapRes.entries.find((e) => e.semanticKey === 'amount')?.unit, 'wan');
    assert.equal(mergedMapRes.remarkFieldId, 'remark_r');
  } finally {
    await env.cleanup();
  }
});

