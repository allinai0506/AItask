/**
 * 第二批修复回归：/drafts 联合保存幂等性（真实后端 + SQLite + 持久化重启）。
 *
 * 覆盖 7 项独立场景：
 *  1. 原始请求体完全相同重放，结果与首次成功一致
 *  2. 仅刷新 expectedRevision 后重试，不重复修订和审计
 *  3. 同键不同业务内容明确拒绝且零写入
 *  4. 两个相同请求并发提交，仅成功落库一次
 *  5. 首次事务失败后同键重试成功（无虚假成功记录）
 *  6. 服务重启后同键重放
 *  7. 不同用户或不同流程使用相同键互不干扰
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHAFlowApp } from '../server/app';

const TEST_PWD = 'E9-R23-Idempotency-2026!';

interface RevisionPayload {
  mappingVersion: string | null;
  mappingRevisionSeq: number;
  ruleVersion: string | null;
  ruleRevisionSeq: number;
  revisionToken: string;
}

interface ApiResp {
  status: number;
  body: Record<string, unknown>;
}

async function bootEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-idem-'));
  const dbPath = join(dir, 'idem.sqlite');
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;

  let instance = createHAFlowApp({ dbPath, enabledPacks: 'e9-lite', checkStaticAssets: false });
  let server = await new Promise<ReturnType<typeof instance.app.listen>>((resolve) => {
    const s = instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  let origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const restart = async () => {
    await new Promise<void>((r) => server.close(() => r()));
    instance.db.close();
    instance = createHAFlowApp({ dbPath, enabledPacks: 'e9-lite', checkStaticAssets: false });
    server = await new Promise<ReturnType<typeof instance.app.listen>>((resolve) => {
      const s = instance.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  const login = async (identifier: string) => {
    const res = await fetch(`${origin}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password: TEST_PWD }),
    });
    assert.equal(res.status, 200);
    return ((await res.json()) as { token: string }).token;
  };

  const api = async (token: string, path: string, body: unknown, key?: string): Promise<ApiResp> => {
    const res = await fetch(`${origin}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  };

  const defaultEntries = (unit: 'yuan' | 'wan') => [
    { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'requestname', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
    { semanticKey: 'amount', semanticLabel: '本次付款金额', physicalFieldId: 'field30101', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit, required: true },
    { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field30102', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
    { semanticKey: 'hasContract', semanticLabel: '是否有合同', physicalFieldId: 'field30103', fieldType: 'boolean', source: 'wfform_main', visibility: 'visible', required: false },
    { semanticKey: 'contractAmountYuan', semanticLabel: '合同总金额', physicalFieldId: 'field30104', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit, required: false },
    { semanticKey: 'historicalPaidYuan', semanticLabel: '历史已付金额', physicalFieldId: 'field30105', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit, required: false },
    { semanticKey: 'attachment', semanticLabel: '附件材料', physicalFieldId: 'field30106', fieldType: 'attachment', source: 'attachment_field', visibility: 'visible', required: false },
  ];
  const defaultRules = (threshold: number, policyRef: string) => [
    { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', policyRef: '财务内控红线' },
    { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: true, action: 'must_review', policyRef: '合同付款管理规定' },
    { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold }, policyRef },
  ];

  const seedWorkflow = async (token: string, wfId: string) => {
    const imp = await api(token, '/api/e9-workbench/inventory/import', {
      items: [{
        workflowId: wfId, workflowName: `对公付款审批流程${wfId}`, categoryName: '财务资金', formId: `-${wfId}`, isBill: '1', e9Status: 'active',
        fields: [
          { fieldId: `field${wfId}01`, fieldName: 'amount', fieldLabel: '本次付款金额', fieldType: 'currency' },
          { fieldId: `field${wfId}02`, fieldName: 'paytype', fieldLabel: '付款类型', fieldType: 'select' },
          { fieldId: `field${wfId}03`, fieldName: 'has_contract', fieldLabel: '是否有合同', fieldType: 'boolean' },
          { fieldId: `field${wfId}04`, fieldName: 'contract_amt', fieldLabel: '合同总金额', fieldType: 'currency' },
          { fieldId: `field${wfId}05`, fieldName: 'hist_paid', fieldLabel: '历史已付金额', fieldType: 'currency' },
          { fieldId: `field${wfId}06`, fieldName: 'attach', fieldLabel: '发票附件', fieldType: 'attachment' },
        ],
        nodes: [{ nodeId: 'n_fin', nodeName: '财务复核', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] }],
      }],
    });
    assert.equal(imp.status, 200);
    assert.equal((await api(token, `/api/e9-workbench/workflows/${wfId}/field-mapping`, {
      formKind: 'expense_payment', remarkFieldId: 'remark', entries: defaultEntries('yuan'), expectedRevision: { expectAbsent: true },
    })).status, 200);
    assert.equal((await api(token, `/api/e9-workbench/workflows/${wfId}/rules`, {
      formKind: 'expense_payment', rules: defaultRules(50000, '2025年财务授权表'), expectedRevision: { expectAbsent: true },
    })).status, 200);
  };

  const getDetail = async (token: string, wfId = '301') => {
    const res = await fetch(`${origin}/api/e9-workbench/workflows/${wfId}/detail`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 200);
    return (await res.json()) as {
      revision: RevisionPayload;
      mappingEntries: Array<{ semanticKey: string; unit?: string }>;
      rules: Array<{ ruleCode: string; params?: { threshold?: number }; policyRef?: string }>;
    };
  };

  const draftsBody = (rev: RevisionPayload, threshold = 99000, remarkFieldId = 'remark_idem') => ({
    mapping: {
      formKind: 'expense_payment',
      remarkFieldId,
      entries: defaultEntries('wan'),
      expectedRevision: {
        mappingVersion: rev.mappingVersion,
        mappingContentHash: null,
        mappingRevisionSeq: rev.mappingRevisionSeq,
        revisionToken: rev.revisionToken,
      },
      baseEntries: defaultEntries('yuan'),
      baseRemarkFieldId: 'remark',
      baseFormKind: 'expense_payment',
    },
    rules: {
      formKind: 'expense_payment',
      rules: defaultRules(threshold, '2026幂等制度'),
      expectedRevision: {
        ruleVersion: rev.ruleVersion,
        ruleContentHash: null,
        ruleRevisionSeq: rev.ruleRevisionSeq,
        revisionToken: rev.revisionToken,
      },
      baseRules: defaultRules(50000, '2025年财务授权表'),
      baseFormKind: 'expense_payment',
    },
  });

  const countAudit = (action: string) =>
    (instance.db.db.prepare(`SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = ? AND result = '成功'`).get(action) as { cnt: number }).cnt;
  const countIdem = () =>
    (instance.db.db.prepare(`SELECT COUNT(*) AS cnt FROM e9_drafts_idempotency`).get() as { cnt: number }).cnt;

  const cleanup = async () => {
    await new Promise<void>((r) => server.close(() => r()));
    instance.db.close();
    rmSync(dir, { recursive: true, force: true });
    if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
    else process.env.DEMO_USER_PASSWORD = prevPwd;
  };

  return { instance, login, api, seedWorkflow, getDetail, draftsBody, countAudit, countIdem, restart, cleanup };
}

test('幂等-1: 原始请求体完全相同重放，结果与首次成功一致', async () => {
  const env = await bootEnv();
  try {
    const tokenA = await env.login('zhao.kai@xinghai.cn');
    await env.seedWorkflow(tokenA, '301');
    const base = await env.getDetail(tokenA);
    const body = env.draftsBody(base.revision);
    const beforeMapAudits = env.countAudit('保存泛微 E9 字段映射草稿');
    const beforeRuleAudits = env.countAudit('保存泛微 E9 业务规则草稿');

    const first = await env.api(tokenA, '/api/e9-workbench/workflows/301/drafts', body, 'idem-exact-body');
    assert.equal(first.status, 200);
    const replay = await env.api(tokenA, '/api/e9-workbench/workflows/301/drafts', body, 'idem-exact-body');
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.body, first.body, '重放必须返回与首次成功完全一致的结果');
    assert.equal(env.countIdem(), 1);
    assert.equal(env.countAudit('保存泛微 E9 字段映射草稿'), beforeMapAudits + 1);
    assert.equal(env.countAudit('保存泛微 E9 业务规则草稿'), beforeRuleAudits + 1);
    const after = await env.getDetail(tokenA);
    assert.equal(after.revision.mappingRevisionSeq, base.revision.mappingRevisionSeq + 1);
    assert.equal(after.revision.ruleRevisionSeq, base.revision.ruleRevisionSeq + 1);
  } finally {
    await env.cleanup();
  }
});

test('幂等-2: 仅刷新 expectedRevision 基线后重试，不重复修订和审计', async () => {
  const env = await bootEnv();
  try {
    const tokenA = await env.login('zhao.kai@xinghai.cn');
    await env.seedWorkflow(tokenA, '301');
    const base = await env.getDetail(tokenA);
    const key = 'idem-refreshed-baseline';
    const first = await env.api(tokenA, '/api/e9-workbench/workflows/301/drafts', env.draftsBody(base.revision), key);
    assert.equal(first.status, 200);
    const afterFirst = await env.getDetail(tokenA);
    const mapAudits = env.countAudit('保存泛微 E9 字段映射草稿');
    const ruleAudits = env.countAudit('保存泛微 E9 业务规则草稿');

    const retry = await env.api(tokenA, '/api/e9-workbench/workflows/301/drafts', env.draftsBody(afterFirst.revision), key);
    assert.equal(retry.status, 200, '仅刷新版本基线不得返回 409');
    assert.deepEqual(retry.body, first.body);
    const afterRetry = await env.getDetail(tokenA);
    assert.equal(afterRetry.revision.mappingRevisionSeq, afterFirst.revision.mappingRevisionSeq);
    assert.equal(afterRetry.revision.ruleRevisionSeq, afterFirst.revision.ruleRevisionSeq);
    assert.equal(env.countAudit('保存泛微 E9 字段映射草稿'), mapAudits);
    assert.equal(env.countAudit('保存泛微 E9 业务规则草稿'), ruleAudits);
    assert.equal(env.countIdem(), 1);
  } finally {
    await env.cleanup();
  }
});

test('幂等-3: 相同键不同业务内容明确拒绝且零写入', async () => {
  const env = await bootEnv();
  try {
    const tokenA = await env.login('zhao.kai@xinghai.cn');
    await env.seedWorkflow(tokenA, '301');
    const base = await env.getDetail(tokenA);
    const key = 'idem-conflicting-content';
    const first = await env.api(tokenA, '/api/e9-workbench/workflows/301/drafts', env.draftsBody(base.revision), key);
    assert.equal(first.status, 200);
    const afterFirst = await env.getDetail(tokenA);
    const mapAudits = env.countAudit('保存泛微 E9 字段映射草稿');
    const ruleAudits = env.countAudit('保存泛微 E9 业务规则草稿');

    const different = env.draftsBody(afterFirst.revision, 88000);
    const mismatch = await env.api(tokenA, '/api/e9-workbench/workflows/301/drafts', different, key);
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.body.code, 'E9_IDEMPOTENCY_CONFLICT');
    assert.deepEqual(await env.getDetail(tokenA), afterFirst, '拒绝时不得有任何写入');
    assert.equal(env.countAudit('保存泛微 E9 字段映射草稿'), mapAudits);
    assert.equal(env.countAudit('保存泛微 E9 业务规则草稿'), ruleAudits);
    assert.equal(env.countIdem(), 1);
  } finally {
    await env.cleanup();
  }
});

test('幂等-4: 两个相同请求并发提交，仅成功落库一次', async () => {
  const env = await bootEnv();
  try {
    const tokenA = await env.login('zhao.kai@xinghai.cn');
    await env.seedWorkflow(tokenA, '301');
    const base = await env.getDetail(tokenA);
    const body = env.draftsBody(base.revision);
    const mapAudits = env.countAudit('保存泛微 E9 字段映射草稿');
    const ruleAudits = env.countAudit('保存泛微 E9 业务规则草稿');

    const [r1, r2] = await Promise.all([
      env.api(tokenA, '/api/e9-workbench/workflows/301/drafts', body, 'idem-concurrent'),
      env.api(tokenA, '/api/e9-workbench/workflows/301/drafts', body, 'idem-concurrent'),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.deepEqual(r2.body, r1.body);
    const after = await env.getDetail(tokenA);
    assert.equal(after.revision.mappingRevisionSeq, base.revision.mappingRevisionSeq + 1);
    assert.equal(after.revision.ruleRevisionSeq, base.revision.ruleRevisionSeq + 1);
    assert.equal(env.countAudit('保存泛微 E9 字段映射草稿'), mapAudits + 1);
    assert.equal(env.countAudit('保存泛微 E9 业务规则草稿'), ruleAudits + 1);
    assert.equal(env.countIdem(), 1);
  } finally {
    await env.cleanup();
  }
});

test('幂等-5: 首次事务失败后同键重试成功，无虚假成功记录', async () => {
  const env = await bootEnv();
  const triggerName = 'r23_idem_inject_rules_failure';
  try {
    const tokenA = await env.login('zhao.kai@xinghai.cn');
    await env.seedWorkflow(tokenA, '301');
    const base = await env.getDetail(tokenA);
    const body = env.draftsBody(base.revision);
    const mapAudits = env.countAudit('保存泛微 E9 字段映射草稿');
    const ruleAudits = env.countAudit('保存泛微 E9 业务规则草稿');

    env.instance.db.db.exec(`
      CREATE TRIGGER ${triggerName}
      BEFORE UPDATE ON config_assets
      WHEN NEW.asset_key = 'e9.rules.301'
      BEGIN
        SELECT RAISE(ABORT, 'R23-11 injected first transaction failure');
      END;
    `);
    const failed = await env.api(tokenA, '/api/e9-workbench/workflows/301/drafts', body, 'idem-after-tx-failure');
    assert.equal(failed.status, 500);
    assert.equal(env.countIdem(), 0, '失败事务不得留下幂等成功记录');
    assert.equal(env.countAudit('保存泛微 E9 字段映射草稿'), mapAudits);
    assert.equal(env.countAudit('保存泛微 E9 业务规则草稿'), ruleAudits);
    assert.deepEqual((await env.getDetail(tokenA)).revision, base.revision);

    env.instance.db.db.exec(`DROP TRIGGER ${triggerName}`);
    const retry = await env.api(tokenA, '/api/e9-workbench/workflows/301/drafts', body, 'idem-after-tx-failure');
    assert.equal(retry.status, 200, '失败后同键安全重试应成功');
    assert.equal(env.countIdem(), 1);
    assert.equal(env.countAudit('保存泛微 E9 字段映射草稿'), mapAudits + 1);
    assert.equal(env.countAudit('保存泛微 E9 业务规则草稿'), ruleAudits + 1);
    const after = await env.getDetail(tokenA);
    assert.equal(after.mappingEntries.find((e) => e.semanticKey === 'amount')?.unit, 'wan');
    assert.equal(after.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.params?.threshold, 99000);
  } finally {
    try {
      env.instance.db.db.exec(`DROP TRIGGER IF EXISTS ${triggerName}`);
    } catch {
      // 触发器可能已清除
    }
    await env.cleanup();
  }
});

test('幂等-6: 服务重启后同键重放返回首次成功结果', async () => {
  const env = await bootEnv();
  try {
    const tokenA = await env.login('zhao.kai@xinghai.cn');
    await env.seedWorkflow(tokenA, '301');
    const base = await env.getDetail(tokenA);
    const body = env.draftsBody(base.revision);
    const key = 'idem-after-restart';
    const first = await env.api(tokenA, '/api/e9-workbench/workflows/301/drafts', body, key);
    assert.equal(first.status, 200);
    const mapAudits = env.countAudit('保存泛微 E9 字段映射草稿');
    const ruleAudits = env.countAudit('保存泛微 E9 业务规则草稿');

    await env.restart();
    const afterRestart = await env.getDetail(tokenA);
    const replay = await env.api(tokenA, '/api/e9-workbench/workflows/301/drafts', body, key);
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.body, first.body);
    assert.equal(env.countIdem(), 1);
    assert.equal(env.countAudit('保存泛微 E9 字段映射草稿'), mapAudits);
    assert.equal(env.countAudit('保存泛微 E9 业务规则草稿'), ruleAudits);
    assert.deepEqual((await env.getDetail(tokenA)).revision, afterRestart.revision);
  } finally {
    await env.cleanup();
  }
});

test('幂等-7: 不同用户或不同流程使用相同键互不干扰', async () => {
  const env = await bootEnv();
  try {
    const tokenA = await env.login('zhao.kai@xinghai.cn');
    const tokenB = await env.login('shen.mz@xinghai.cn');
    await env.seedWorkflow(tokenA, '301');
    await env.seedWorkflow(tokenA, '302');
    const key = 'idem-shared-key-across-scopes';
    const base301A = await env.getDetail(tokenA, '301');

    const firstA = await env.api(tokenA, '/api/e9-workbench/workflows/301/drafts', env.draftsBody(base301A.revision), key);
    assert.equal(firstA.status, 200);
    const afterA = await env.getDetail(tokenA, '301');

    // 不同用户同键：应作为独立新操作提交，而非重放 A 的结果
    const firstB = await env.api(tokenB, '/api/e9-workbench/workflows/301/drafts', env.draftsBody(afterA.revision), key);
    assert.equal(firstB.status, 200);
    assert.equal((firstB.body.revision as RevisionPayload).mappingRevisionSeq, afterA.revision.mappingRevisionSeq + 1);

    // 不同流程同键：同样独立提交
    const base302 = await env.getDetail(tokenA, '302');
    const firstWf302 = await env.api(tokenA, '/api/e9-workbench/workflows/302/drafts', env.draftsBody(base302.revision), key);
    assert.equal(firstWf302.status, 200);
    assert.equal((firstWf302.body.revision as RevisionPayload).mappingRevisionSeq, base302.revision.mappingRevisionSeq + 1);
    assert.equal(env.countIdem(), 3);
  } finally {
    await env.cleanup();
  }
});
