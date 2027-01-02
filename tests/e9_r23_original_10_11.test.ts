/**
 * 原始 R23-10 / R23-11 业务场景逐项补齐的回归测试
 * （真实后端服务 + SQLite + 可控故障注入）。
 *
 * 场景定义来源：原始任务书《第一批：跨资产并发与组合保存回归测试（R23-01～12）》
 * 及《R23-01～12 原始业务场景定义》，本文件严格按原文场景与验收要求编写。
 * 统一初始条件：流程 301、审批阈值 50,000 元、付款金额/合同金额单位元；
 * 账号 zhao.kai@xinghai.cn（A）/ shen.mz@xinghai.cn（B）共享同一服务与同一 SQLite 库。
 *
 * R23-10：第一项数据库写入后第二项发生异常 → 整个事务回滚，版本和依赖不发生部分变化。
 * R23-11：组合保存成功但响应丢失，使用相同幂等键及内容重试 → 返回首次成功结果，
 *         不重复创建版本及成功审计（已知缺陷，保持红色，不修复业务代码）。
 *
 * 本文件为新增补齐测试；tests/e9_r23_atomic_10_11.test.ts 中的现有测试原样保留作为补充测试。
 *
 * 运行：npx tsx --test tests/e9_r23_original_10_11.test.ts
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHAFlowApp } from '../server/app';

const TEST_PWD = 'E9-R23-Original-Password-2026!';
const WF_ID = '301';

interface RevisionPayload {
  workflowId: string;
  processVersion: string | null;
  processRevisionSeq: number;
  mappingVersion: string | null;
  mappingContentHash: string | null;
  mappingRevisionSeq: number;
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
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r23-orig-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'r23-orig.sqlite'),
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
    return ((await res.json()) as { token: string }).token;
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

  const defaultEntries = (unit: 'yuan' | 'wan' = 'yuan') => [
    { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'requestname', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
    { semanticKey: 'amount', semanticLabel: '本次付款金额', physicalFieldId: 'field30101', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit, required: true },
    { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field30102', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
    { semanticKey: 'hasContract', semanticLabel: '是否有合同', physicalFieldId: 'field30103', fieldType: 'boolean', source: 'wfform_main', visibility: 'visible', required: false },
    { semanticKey: 'contractAmountYuan', semanticLabel: '合同总金额', physicalFieldId: 'field30104', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit, required: false },
    { semanticKey: 'historicalPaidYuan', semanticLabel: '历史已付金额', physicalFieldId: 'field30105', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit, required: false },
    { semanticKey: 'attachment', semanticLabel: '附件材料', physicalFieldId: 'field30106', fieldType: 'attachment', source: 'attachment_field', visibility: 'visible', required: false },
  ];

  const defaultRules = (threshold: number, policyRef = '2025年财务授权表') => [
    { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', policyRef: '财务内控红线' },
    { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: true, action: 'must_review', policyRef: '合同付款管理规定' },
    { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold }, policyRef },
  ];

  const seed = async () => {
    const imp = await apiA('/api/e9-workbench/inventory/import', {
      method: 'POST',
      body: JSON.stringify({
        items: [
          {
            workflowId: WF_ID,
            workflowName: `对公付款审批流程${WF_ID}`,
            categoryName: '财务资金',
            formId: `-${WF_ID}`,
            isBill: '1',
            e9Status: 'active',
            fields: [
              { fieldId: 'field30101', fieldName: 'amount', fieldLabel: '本次付款金额', fieldType: 'currency' },
              { fieldId: 'field30102', fieldName: 'paytype', fieldLabel: '付款类型', fieldType: 'select' },
              { fieldId: 'field30103', fieldName: 'has_contract', fieldLabel: '是否有合同', fieldType: 'boolean' },
              { fieldId: 'field30104', fieldName: 'contract_amt', fieldLabel: '合同总金额', fieldType: 'currency' },
              { fieldId: 'field30105', fieldName: 'hist_paid', fieldLabel: '历史已付金额', fieldType: 'currency' },
              { fieldId: 'field30106', fieldName: 'attach', fieldLabel: '发票附件', fieldType: 'attachment' },
            ],
            nodes: [{ nodeId: 'n_fin', nodeName: '财务复核', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] }],
          },
        ],
      }),
    });
    assert.equal(imp.status, 200);
    const mapInit = await apiA(`/api/e9-workbench/workflows/${WF_ID}/field-mapping`, {
      method: 'POST',
      body: JSON.stringify({ formKind: 'expense_payment', remarkFieldId: 'remark', entries: defaultEntries('yuan'), expectedRevision: { expectAbsent: true } }),
    });
    assert.equal(mapInit.status, 200);
    const rulesInit = await apiA(`/api/e9-workbench/workflows/${WF_ID}/rules`, {
      method: 'POST',
      body: JSON.stringify({ formKind: 'expense_payment', rules: defaultRules(50000), expectedRevision: { expectAbsent: true } }),
    });
    assert.equal(rulesInit.status, 200);
  };

  const getDetail = async (token: string) => {
    const r = await apiAs(token, `/api/e9-workbench/workflows/${WF_ID}/detail`);
    assert.equal(r.status, 200);
    return r.body as {
      revision: RevisionPayload;
      mappingEntries: Array<{ semanticKey: string; unit?: string }>;
      rules: Array<{ ruleCode: string; params?: { threshold?: number }; policyRef?: string }>;
      remarkFieldId: string;
    };
  };

  const countSuccessAudit = (action: string) =>
    (instance.db.db.prepare(`SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = ? AND result = '成功'`).get(action) as { cnt: number }).cnt;

  /** 版本与依赖表快照：校验事务回滚后不发生部分变化 */
  const versionAndDependencySnapshot = () => ({
    versions: instance.db.db.prepare(
      `SELECT version_id, asset_id, version, content_hash, status FROM config_asset_versions ORDER BY created_at, version_id`
    ).all() as unknown[],
    dependencies: instance.db.db.prepare(
      `SELECT from_asset_id, to_asset_id, dependency_kind, required, min_version FROM config_asset_dependencies ORDER BY from_asset_id, to_asset_id, dependency_kind`
    ).all() as unknown[],
  });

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
    defaultEntries,
    defaultRules,
    seed,
    getDetail,
    countSuccessAudit,
    versionAndDependencySnapshot,
    cleanup,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// R23-10：第一项数据库写入后，第二项发生异常
// 验收：整个事务回滚，版本和依赖不发生部分变化
// ═══════════════════════════════════════════════════════════════════════════
test('R23-10 [原始场景]: 第一项数据库写入后第二项异常 → 整事务回滚，版本与依赖零部分变化', async () => {
  const env = await bootTestEnv();
  try {
    await env.seed();
    const base = await env.getDetail(env.tokenA);
    const baseRev = base.revision;

    // B 推进 rules 基线（不动 mapping）
    const bSave = await env.apiB(`/api/e9-workbench/workflows/${WF_ID}/rules`, {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(88000, '2025制度修订'),
        expectedRevision: {
          ruleVersion: baseRev.ruleVersion,
          ruleContentHash: baseRev.ruleContentHash,
          ruleRevisionSeq: baseRev.ruleRevisionSeq,
          revisionToken: baseRev.revisionToken,
        },
      }),
    });
    assert.equal(bSave.status, 200);
    const afterB = await env.getDetail(env.tokenA);
    const afterBRev = afterB.revision;
    const snapshotBeforeFault = env.versionAndDependencySnapshot();
    const mapAuditsBefore = env.countSuccessAudit('保存泛微 E9 字段映射草稿');
    const ruleAuditsBefore = env.countSuccessAudit('保存泛微 E9 业务规则草稿');

    // 可控故障注入：/drafts 事务内先写入合法 mapping，再因过期 rules 基线抛 409
    const conflict = await env.apiA(`/api/e9-workbench/workflows/${WF_ID}/drafts`, {
      method: 'POST',
      body: JSON.stringify({
        mapping: {
          formKind: 'expense_payment',
          remarkFieldId: 'remark_atomic_r23_10',
          entries: env.defaultEntries('wan'),
          expectedRevision: {
            mappingVersion: afterBRev.mappingVersion,
            mappingContentHash: afterBRev.mappingContentHash,
            mappingRevisionSeq: afterBRev.mappingRevisionSeq,
            revisionToken: afterBRev.revisionToken,
          },
        },
        rules: {
          formKind: 'expense_payment',
          rules: env.defaultRules(99000, '2026A制度'),
          expectedRevision: {
            ruleVersion: baseRev.ruleVersion,
            ruleContentHash: baseRev.ruleContentHash,
            ruleRevisionSeq: baseRev.ruleRevisionSeq,
            revisionToken: baseRev.revisionToken,
          },
        },
      }),
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, 'E9_DRAFT_VERSION_CONFLICT');
    assert.equal(conflict.body.conflictScope, 'rules');

    const afterFault = await env.getDetail(env.tokenA);
    assert.equal(afterFault.mappingEntries.find((e) => e.semanticKey === 'amount')?.unit, 'yuan');
    assert.equal(afterFault.remarkFieldId, 'remark');
    assert.equal(afterFault.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.params?.threshold, 88000);
    assert.deepEqual(
      {
        mappingVersion: afterFault.revision.mappingVersion,
        mappingRevisionSeq: afterFault.revision.mappingRevisionSeq,
        ruleVersion: afterFault.revision.ruleVersion,
        ruleRevisionSeq: afterFault.revision.ruleRevisionSeq,
        processVersion: afterFault.revision.processVersion,
        dependencyGraphHash: afterFault.revision.dependencyGraphHash,
        workflowStructureHash: afterFault.revision.workflowStructureHash,
        configFingerprint: afterFault.revision.configFingerprint,
        revisionToken: afterFault.revision.revisionToken,
      },
      {
        mappingVersion: afterBRev.mappingVersion,
        mappingRevisionSeq: afterBRev.mappingRevisionSeq,
        ruleVersion: afterBRev.ruleVersion,
        ruleRevisionSeq: afterBRev.ruleRevisionSeq,
        processVersion: afterBRev.processVersion,
        dependencyGraphHash: afterBRev.dependencyGraphHash,
        workflowStructureHash: afterBRev.workflowStructureHash,
        configFingerprint: afterBRev.configFingerprint,
        revisionToken: afterBRev.revisionToken,
      },
      'R23-10: 版本与依赖哈希不得发生部分变化'
    );
    assert.deepEqual(env.versionAndDependencySnapshot(), snapshotBeforeFault, 'R23-10: 配置资产版本表与依赖表不得发生部分变化');
    assert.equal(env.countSuccessAudit('保存泛微 E9 字段映射草稿'), mapAuditsBefore, 'R23-10: 回滚不得残留映射成功审计');
    assert.equal(env.countSuccessAudit('保存泛微 E9 业务规则草稿'), ruleAuditsBefore, 'R23-10: 回滚不得残留规则成功审计');
    const conflictAudit = env.instance.db.db.prepare(
      `SELECT COUNT(*) AS cnt FROM audit_logs WHERE action LIKE '%联合保存草稿冲突%' AND result = '失败'`
    ).get() as { cnt: number };
    assert.equal(conflictAudit.cnt, 1, 'R23-10: 事务外冲突审计必须持久化');

    // 恢复验证：持最新基线重试原子保存应整体成功
    const retry = await env.apiA(`/api/e9-workbench/workflows/${WF_ID}/drafts`, {
      method: 'POST',
      body: JSON.stringify({
        mapping: {
          formKind: 'expense_payment',
          remarkFieldId: 'remark_atomic_r23_10',
          entries: env.defaultEntries('wan'),
          expectedRevision: {
            mappingVersion: afterFault.revision.mappingVersion,
            mappingContentHash: afterFault.revision.mappingContentHash,
            mappingRevisionSeq: afterFault.revision.mappingRevisionSeq,
            revisionToken: afterFault.revision.revisionToken,
          },
        },
        rules: {
          formKind: 'expense_payment',
          rules: env.defaultRules(99000, '2026A制度'),
          expectedRevision: {
            ruleVersion: afterFault.revision.ruleVersion,
            ruleContentHash: afterFault.revision.ruleContentHash,
            ruleRevisionSeq: afterFault.revision.ruleRevisionSeq,
            revisionToken: afterFault.revision.revisionToken,
          },
        },
      }),
    });
    assert.equal(retry.status, 200);
    const recovered = await env.getDetail(env.tokenA);
    assert.equal(recovered.mappingEntries.find((e) => e.semanticKey === 'amount')?.unit, 'wan');
    assert.equal(recovered.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.params?.threshold, 99000);
  } finally {
    await env.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-11：组合保存成功但响应丢失，使用相同幂等键及内容重试
// 验收：返回首次成功结果，不重复创建版本及成功审计（已知缺陷，保持红）
// ═══════════════════════════════════════════════════════════════════════════
test('R23-11 [原始场景]: 组合保存成功但响应丢失，同幂等键及内容重试应返回首次成功结果', async () => {
  const env = await bootTestEnv();
  try {
    await env.seed();
    const before = await env.getDetail(env.tokenA);
    const idempotencyKey = 'r23-original-11-atomic-drafts-key';
    const payloadContent = {
      mapping: { formKind: 'expense_payment', remarkFieldId: 'remark_idem_r23_11', entries: env.defaultEntries('wan') },
      rules: { formKind: 'expense_payment', rules: env.defaultRules(99000, '2026幂等制度') },
    };
    const firstBody = {
      ...payloadContent,
      mapping: {
        ...payloadContent.mapping,
        expectedRevision: {
          mappingVersion: before.revision.mappingVersion,
          mappingContentHash: before.revision.mappingContentHash,
          mappingRevisionSeq: before.revision.mappingRevisionSeq,
          revisionToken: before.revision.revisionToken,
        },
      },
      rules: {
        ...payloadContent.rules,
        expectedRevision: {
          ruleVersion: before.revision.ruleVersion,
          ruleContentHash: before.revision.ruleContentHash,
          ruleRevisionSeq: before.revision.ruleRevisionSeq,
          revisionToken: before.revision.revisionToken,
        },
      },
    };

    // 可控响应丢失：请求确实到达服务端并已提交，但客户端丢弃响应（无随机延时）
    await env.apiA(`/api/e9-workbench/workflows/${WF_ID}/drafts`, {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(firstBody),
    });
    const afterFirst = await env.getDetail(env.tokenA);
    const versionRowsAfterFirst = env.versionAndDependencySnapshot().versions.length;
    const mapAuditsAfterFirst = env.countSuccessAudit('保存泛微 E9 字段映射草稿');
    const ruleAuditsAfterFirst = env.countSuccessAudit('保存泛微 E9 业务规则草稿');

    // 相同幂等键 + 相同内容重试（用当前已知基线避免因版本推进产生误判冲突）
    const retryBody = {
      ...payloadContent,
      mapping: {
        ...payloadContent.mapping,
        expectedRevision: {
          mappingVersion: afterFirst.revision.mappingVersion,
          mappingContentHash: afterFirst.revision.mappingContentHash,
          mappingRevisionSeq: afterFirst.revision.mappingRevisionSeq,
          revisionToken: afterFirst.revision.revisionToken,
        },
      },
      rules: {
        ...payloadContent.rules,
        expectedRevision: {
          ruleVersion: afterFirst.revision.ruleVersion,
          ruleContentHash: afterFirst.revision.ruleContentHash,
          ruleRevisionSeq: afterFirst.revision.ruleRevisionSeq,
          revisionToken: afterFirst.revision.revisionToken,
        },
      },
    };
    const retry = await env.apiA(`/api/e9-workbench/workflows/${WF_ID}/drafts`, {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(retryBody),
    });
    assert.equal(retry.status, 200, 'R23-11: 同幂等键重试必须返回首次成功结果');

    const afterRetry = await env.getDetail(env.tokenA);
    assert.equal(afterRetry.revision.mappingRevisionSeq, afterFirst.revision.mappingRevisionSeq, 'R23-11: 不得重复推进映射修订');
    assert.equal(afterRetry.revision.ruleRevisionSeq, afterFirst.revision.ruleRevisionSeq, 'R23-11: 不得重复推进规则修订');
    assert.equal(env.versionAndDependencySnapshot().versions.length, versionRowsAfterFirst, 'R23-11: 不得重复创建配置资产版本');
    assert.equal(env.countSuccessAudit('保存泛微 E9 字段映射草稿'), mapAuditsAfterFirst, 'R23-11: 不得重复写映射成功审计');
    assert.equal(env.countSuccessAudit('保存泛微 E9 业务规则草稿'), ruleAuditsAfterFirst, 'R23-11: 不得重复写规则成功审计');
  } finally {
    await env.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-10 补充：真实数据库写入异常注入
// 通过 SQLite 触发器在 /drafts 事务内第二项（规则资产）写入时抛出真实 RAISE(ABORT)，
// 验证第一项（映射）已完成的数据库写入被整体回滚，版本与依赖零部分变化。
// ═══════════════════════════════════════════════════════════════════════════
test('R23-10 补充: 真实 SQLite 写入异常注入验证事务整体回滚', async () => {
  const env = await bootTestEnv();
  const triggerName = 'r23_10_inject_rules_write_failure';
  try {
    await env.seed();
    const before = await env.getDetail(env.tokenA);
    const rev = before.revision;
    const snapshotBefore = env.versionAndDependencySnapshot();
    const mapAuditsBefore = env.countSuccessAudit('保存泛微 E9 字段映射草稿');
    const ruleAuditsBefore = env.countSuccessAudit('保存泛微 E9 业务规则草稿');

    // 可控故障注入：仅拦截第二项（规则包资产 config_assets 更新），模拟真实数据库写入异常
    env.instance.db.db.exec(`
      CREATE TRIGGER ${triggerName}
      BEFORE UPDATE ON config_assets
      WHEN NEW.asset_key = 'e9.rules.${WF_ID}'
      BEGIN
        SELECT RAISE(ABORT, 'R23-10 injected real SQLite write failure on second draft item');
      END;
    `);

    const body = JSON.stringify({
      mapping: {
        formKind: 'expense_payment',
        remarkFieldId: 'remark_db_fault_r23_10',
        entries: env.defaultEntries('wan'),
        expectedRevision: {
          mappingVersion: rev.mappingVersion,
          mappingContentHash: rev.mappingContentHash,
          mappingRevisionSeq: rev.mappingRevisionSeq,
          revisionToken: rev.revisionToken,
        },
      },
      rules: {
        formKind: 'expense_payment',
        rules: env.defaultRules(99000, '2026故障注入制度'),
        expectedRevision: {
          ruleVersion: rev.ruleVersion,
          ruleContentHash: rev.ruleContentHash,
          ruleRevisionSeq: rev.ruleRevisionSeq,
          revisionToken: rev.revisionToken,
        },
      },
    });

    const faultResp = await env.apiA(`/api/e9-workbench/workflows/${WF_ID}/drafts`, {
      method: 'POST',
      body,
    });
    assert.equal(faultResp.status, 500, 'R23-10 补充: 真实数据库写入异常应导致请求失败');
    assert.match(String(faultResp.body.error || ''), /R23-10 injected real SQLite write failure/);

    const afterFault = await env.getDetail(env.tokenA);
    assert.equal(afterFault.mappingEntries.find((e) => e.semanticKey === 'amount')?.unit, 'yuan', '第一项映射写入必须整体回滚');
    assert.equal(afterFault.remarkFieldId, 'remark', '第一项 remarkFieldId 写入必须整体回滚');
    assert.equal(afterFault.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.params?.threshold, 50000);
    assert.equal(afterFault.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.policyRef, '2025年财务授权表');
    assert.deepEqual(
      {
        mappingVersion: afterFault.revision.mappingVersion,
        mappingRevisionSeq: afterFault.revision.mappingRevisionSeq,
        ruleVersion: afterFault.revision.ruleVersion,
        ruleRevisionSeq: afterFault.revision.ruleRevisionSeq,
        processVersion: afterFault.revision.processVersion,
        dependencyGraphHash: afterFault.revision.dependencyGraphHash,
        workflowStructureHash: afterFault.revision.workflowStructureHash,
        configFingerprint: afterFault.revision.configFingerprint,
        revisionToken: afterFault.revision.revisionToken,
      },
      {
        mappingVersion: rev.mappingVersion,
        mappingRevisionSeq: rev.mappingRevisionSeq,
        ruleVersion: rev.ruleVersion,
        ruleRevisionSeq: rev.ruleRevisionSeq,
        processVersion: rev.processVersion,
        dependencyGraphHash: rev.dependencyGraphHash,
        workflowStructureHash: rev.workflowStructureHash,
        configFingerprint: rev.configFingerprint,
        revisionToken: rev.revisionToken,
      }
    );
    assert.deepEqual(env.versionAndDependencySnapshot(), snapshotBefore, '版本表与依赖表不得发生部分变化');
    assert.equal(env.countSuccessAudit('保存泛微 E9 字段映射草稿'), mapAuditsBefore, '回滚不得残留第一项成功审计');
    assert.equal(env.countSuccessAudit('保存泛微 E9 业务规则草稿'), ruleAuditsBefore);

    // 清除故障注入后，用同一请求体重试应完整成功
    env.instance.db.db.exec(`DROP TRIGGER ${triggerName}`);
    const recovered = await env.apiA(`/api/e9-workbench/workflows/${WF_ID}/drafts`, { method: 'POST', body });
    assert.equal(recovered.status, 200);
    const afterRecover = await env.getDetail(env.tokenA);
    assert.equal(afterRecover.mappingEntries.find((e) => e.semanticKey === 'amount')?.unit, 'wan');
    assert.equal(afterRecover.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.params?.threshold, 99000);
  } finally {
    try {
      env.instance.db.db.exec(`DROP TRIGGER IF EXISTS ${triggerName}`);
    } catch {
      // 触发器可能已在用例内删除
    }
    await env.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-11 补充：直接复用首次请求的完整请求体，禁止刷新版本号
// ═══════════════════════════════════════════════════════════════════════════
test('R23-11 补充: 直接复用首次请求完整请求体（不刷新版本号）的幂等重试', async () => {
  const env = await bootTestEnv();
  try {
    await env.seed();
    const before = await env.getDetail(env.tokenA);
    const idempotencyKey = 'r23-11-reuse-exact-first-body';
    const firstBody = JSON.stringify({
      mapping: {
        formKind: 'expense_payment',
        remarkFieldId: 'remark_exact_body_r23_11',
        entries: env.defaultEntries('wan'),
        expectedRevision: {
          mappingVersion: before.revision.mappingVersion,
          mappingContentHash: before.revision.mappingContentHash,
          mappingRevisionSeq: before.revision.mappingRevisionSeq,
          revisionToken: before.revision.revisionToken,
        },
      },
      rules: {
        formKind: 'expense_payment',
        rules: env.defaultRules(99000, '2026原样重试制度'),
        expectedRevision: {
          ruleVersion: before.revision.ruleVersion,
          ruleContentHash: before.revision.ruleContentHash,
          ruleRevisionSeq: before.revision.ruleRevisionSeq,
          revisionToken: before.revision.revisionToken,
        },
      },
    });

    // 首次请求到达服务端并已提交，客户端丢弃响应（模拟响应丢失，无随机延时）
    await env.apiA(`/api/e9-workbench/workflows/${WF_ID}/drafts`, {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: firstBody,
    });
    const afterFirst = await env.getDetail(env.tokenA);
    const versionRowsAfterFirst = env.versionAndDependencySnapshot().versions.length;
    const mapAuditsAfterFirst = env.countSuccessAudit('保存泛微 E9 字段映射草稿');
    const ruleAuditsAfterFirst = env.countSuccessAudit('保存泛微 E9 业务规则草稿');

    // 严格复用首次请求完整请求体（含原 expectedRevision，禁止刷新版本号）
    const retry = await env.apiA(`/api/e9-workbench/workflows/${WF_ID}/drafts`, {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: firstBody,
    });
    assert.equal(retry.status, 200, 'R23-11 补充: 同幂等键 + 完全相同请求体重试必须返回首次成功结果');

    const afterRetry = await env.getDetail(env.tokenA);
    assert.equal(afterRetry.revision.mappingRevisionSeq, afterFirst.revision.mappingRevisionSeq);
    assert.equal(afterRetry.revision.ruleRevisionSeq, afterFirst.revision.ruleRevisionSeq);
    assert.equal(env.versionAndDependencySnapshot().versions.length, versionRowsAfterFirst);
    assert.equal(env.countSuccessAudit('保存泛微 E9 字段映射草稿'), mapAuditsAfterFirst);
    assert.equal(env.countSuccessAudit('保存泛微 E9 业务规则草稿'), ruleAuditsAfterFirst);
  } finally {
    await env.cleanup();
  }
});
