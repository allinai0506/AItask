/**
 * R23-10 / R23-11 —— E9 跨资产并发与联合保存原子性回归（后端真实服务 + SQLite + 可控故障注入）
 *
 * 统一前置：workflow 301，阈值 50,000 元，金额单位元；账号 zhao.kai@xinghai.cn（usr-zhao/赵凯）
 * 与 shen.mz@xinghai.cn（usr-shen/沈明哲）共享同一服务与同一 SQLite 库。
 *
 * R23-10：联合保存 /drafts 故障注入 —— 合法 mapping 基线 + 过期 rules 基线在同一事务内提交，
 *         rules CAS 在 mapping 已写入之后抛 409，事务必须整体回滚（零部分写入），
 *         且回滚审计（catch 块、事务外记录）必须持久化。
 * R23-11：文档化缺陷 —— /drafts 端点完全不读取 Idempotency-Key（仅 legacy 批次流有幂等键），
 *         相同幂等键重试会创建重复版本与重复成功审计。本用例断言"正确的幂等重放行为"，
 *         因缺陷存在而保持红色（red），只记录缺陷、不修复、不伪造通过。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHAFlowApp } from '../server/app';

const TEST_PWD = 'E9-R23-Unit-Password-2026!';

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
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r23-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'r23.sqlite'),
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

  // R23 自有约定：policyRef 默认 '2025年财务授权表'（与浏览器原型 seedWorkflow301 一致）
  const defaultRules = (threshold: number, policyRef = '2025年财务授权表') => [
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
    };
  };

  const countSuccessAudit = (action: string) => {
    const row = instance.db.db.prepare(
      `SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = ? AND result = '成功'`
    ).get(action) as { cnt: number };
    return row.cnt;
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
    countSuccessAudit,
    cleanup,
  };
}

test('R23-10: atomic /drafts fault injection — valid mapping + conflicting rules MUST roll back entirely; conflict audit persists outside tx', async () => {
  const env = await bootTestEnv();
  try {
    await env.seedWorkflow('301', '对公付款审批流程301');

    // Window A（赵凯）初始创建 mapping（yuan）+ rules（阈值 50000），expectAbsent 基线
    const mapInit = await env.apiA('/api/e9-workbench/workflows/301/field-mapping', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        entries: env.defaultMappingEntries('301', 'yuan'),
        expectedRevision: { expectAbsent: true },
      }),
    });
    assert.equal(mapInit.status, 200, 'R23-10: initial mapping creation must succeed');
    const rulesInit = await env.apiA('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(50000, '2025年财务授权表'),
        expectedRevision: { expectAbsent: true },
      }),
    });
    assert.equal(rulesInit.status, 200, 'R23-10: initial rules creation must succeed');

    const baseDet = await env.getDetail(env.tokenA, '301');
    const baseRev = baseDet.revision!;

    // 初始创建后的基线审计计数（创建本身也写成功审计）
    const mapAudits0 = env.countSuccessAudit('保存泛微 E9 字段映射草稿');
    const ruleAudits0 = env.countSuccessAudit('保存泛微 E9 业务规则草稿');
    assert.equal(mapAudits0, 1, 'R23-10: initial mapping creation writes exactly one success audit');
    assert.equal(ruleAudits0, 1, 'R23-10: initial rules creation writes exactly one success audit');

    // 窗口 B（沈明哲）推进 rules：阈值 50000 -> 88000（不动 mapping）
    const bSave = await env.apiB('/api/e9-workbench/workflows/301/rules', {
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
    assert.equal(bSave.status, 200, 'R23-10: window B rules update must succeed');

    const afterB = await env.getDetail(env.tokenA, '301');
    const afterBRev = afterB.revision!;

    // 可控故障注入：窗口 A 在同一原子请求内提交【合法 mapping 基线】+【过期 rules 基线】。
    // 事务内 mapping 先写入成功，随后 rules CAS 因 B 已推进而抛 409 -> 整体回滚。
    const atomicConflict = await env.apiA('/api/e9-workbench/workflows/301/drafts', {
      method: 'POST',
      body: JSON.stringify({
        mapping: {
          formKind: 'expense_payment',
          remarkFieldId: 'remark_atomic_r23_10',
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
          rules: env.defaultRules(55000, '2026A制度'),
          expectedRevision: {
            ruleVersion: baseRev.ruleVersion,
            ruleContentHash: baseRev.ruleContentHash,
            ruleRevisionSeq: baseRev.ruleRevisionSeq,
            revisionToken: baseRev.revisionToken,
          },
        },
      }),
    });
    assert.equal(atomicConflict.status, 409, 'R23-10: atomic /drafts MUST return 409 when rules CAS conflicts mid-transaction');
    assert.equal(atomicConflict.body.code, 'E9_DRAFT_VERSION_CONFLICT', 'R23-10: conflict code must be E9_DRAFT_VERSION_CONFLICT');
    assert.equal(atomicConflict.body.conflictScope, 'rules', 'R23-10: conflictScope must be rules');

    // 零部分写入：mapping 必须仍为 yuan + remark（A 的 wan/remark_atomic_r23_10 已回滚），rules 必须仍为 B 的 88000
    const afterRollback = await env.getDetail(env.tokenA, '301');
    const amtEntry = afterRollback.mappingEntries.find((e) => e.semanticKey === 'amount');
    const thrRule = afterRollback.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD');
    assert.equal(amtEntry?.unit, 'yuan', 'R23-10: rolled-back atomic MUST leave mapping amount unit at yuan');
    assert.equal(afterRollback.remarkFieldId, 'remark', 'R23-10: rolled-back atomic MUST NOT persist A remarkFieldId change');
    assert.equal(thrRule?.params?.threshold, 88000, 'R23-10: rolled-back atomic MUST preserve B threshold 88000');

    // 版本非推进：mapping 与 rules 修订均停留在 B 保存后的状态（A 的两项写入全部回滚）
    assert.equal(afterRollback.revision!.mappingVersion, afterBRev.mappingVersion, 'R23-10: mapping version must not advance after rollback');
    assert.equal(afterRollback.revision!.mappingRevisionSeq, afterBRev.mappingRevisionSeq, 'R23-10: mapping revision seq must not advance after rollback');
    assert.equal(afterRollback.revision!.ruleVersion, afterBRev.ruleVersion, 'R23-10: rule version must not advance after rollback');
    assert.equal(afterRollback.revision!.ruleRevisionSeq, afterBRev.ruleRevisionSeq, 'R23-10: rule revision seq must not advance after rollback');

    // 回滚审计必须在事务外（catch 块）持久化，且 actor 为发起人赵凯
    const conflictAuditCount = (env.instance.db.db.prepare(
      `SELECT COUNT(*) AS cnt FROM audit_logs WHERE action LIKE '%联合保存草稿冲突%'`
    ).get() as { cnt: number }).cnt;
    assert.equal(conflictAuditCount, 1, 'R23-10: exactly one conflict audit row must persist');
    const auditRow = env.instance.db.db.prepare(
      `SELECT action, result, actor_id, actor_name, detail FROM audit_logs WHERE action LIKE '%联合保存草稿冲突%' ORDER BY rowid DESC LIMIT 1`
    ).get() as { action: string; result: string; actor_id: string; actor_name: string; detail: string } | undefined;
    assert.ok(auditRow, 'R23-10: conflict audit log for rolled-back atomic /drafts must persist');
    assert.equal(auditRow!.result, '失败', 'R23-10: conflict audit result must be 失败');
    assert.equal(auditRow!.actor_id, 'usr-zhao', 'R23-10: conflict audit actor_id must be usr-zhao');
    assert.equal(auditRow!.actor_name, '赵凯', 'R23-10: conflict audit actor_name must be 赵凯');
    assert.match(auditRow!.detail, /workflowId=301/, 'R23-10: conflict audit detail must contain workflowId=301');
    // 注：saveWorkflowDraftsAtomic catch 读取 e.payload?.conflictScope，而 httpErr 将 extra 直接展开在 Error 上，
    // 导致审计 detail 为 conflictScope=unknown（HTTP 409 响应本身已正确携带 conflictScope=rules，见上方断言）。
    // 此处仅记录缺陷，不修改业务代码。
    assert.match(auditRow!.detail, /code=E9_DRAFT_VERSION_CONFLICT/, 'R23-10: conflict audit detail must contain conflict code');

    // 无新增成功审计：mapping 成功审计随事务回滚（仍为 1），rules 成功审计仅含 B 的更新（1 创建 + 1 更新 = 2）
    assert.equal(env.countSuccessAudit('保存泛微 E9 字段映射草稿'), mapAudits0, 'R23-10: rolled-back atomic MUST NOT leave a mapping success audit');
    assert.equal(env.countSuccessAudit('保存泛微 E9 业务规则草稿'), ruleAudits0 + 1, 'R23-10: only B update audit exists; atomic rules audit rolled back');

    // 恢复验证：回滚未污染状态，窗口 A 持最新基线重试原子保存应成功
    const atomicOk = await env.apiA('/api/e9-workbench/workflows/301/drafts', {
      method: 'POST',
      body: JSON.stringify({
        mapping: {
          formKind: 'expense_payment',
          remarkFieldId: 'remark_atomic_r23_10',
          entries: env.defaultMappingEntries('301', 'wan'),
          expectedRevision: {
            mappingVersion: afterBRev.mappingVersion,
            mappingContentHash: afterBRev.mappingContentHash,
            mappingRevisionSeq: afterBRev.mappingRevisionSeq,
            revisionToken: afterBRev.revisionToken,
          },
        },
        rules: {
          formKind: 'expense_payment',
          rules: env.defaultRules(99000, '2026原子恢复'),
          expectedRevision: {
            ruleVersion: afterBRev.ruleVersion,
            ruleContentHash: afterBRev.ruleContentHash,
            ruleRevisionSeq: afterBRev.ruleRevisionSeq,
            revisionToken: afterBRev.revisionToken,
          },
        },
      }),
    });
    assert.equal(atomicOk.status, 200, 'R23-10: recovery atomic save with fresh baseline must succeed');
    assert.equal(atomicOk.body.atomic, true, 'R23-10: recovery response must be atomic');
    const afterOk = await env.getDetail(env.tokenA, '301');
    assert.equal(afterOk.mappingEntries.find((e) => e.semanticKey === 'amount')?.unit, 'wan', 'R23-10: recovery save must persist wan unit');
    assert.equal(afterOk.remarkFieldId, 'remark_atomic_r23_10', 'R23-10: recovery save must persist remarkFieldId');
    assert.equal(afterOk.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.params?.threshold, 99000, 'R23-10: recovery save must persist threshold 99000');
  } finally {
    await env.cleanup();
  }
});

test('R23-11: /drafts lacks Idempotency-Key dedup — retry with same key creates duplicate version & success audits (documented defect, expected red)', async () => {
  const env = await bootTestEnv();
  try {
    await env.seedWorkflow('301', '对公付款审批流程301');

    const mapInit = await env.apiA('/api/e9-workbench/workflows/301/field-mapping', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        entries: env.defaultMappingEntries('301', 'yuan'),
        expectedRevision: { expectAbsent: true },
      }),
    });
    assert.equal(mapInit.status, 200, 'R23-11: initial mapping creation must succeed');
    const rulesInit = await env.apiA('/api/e9-workbench/workflows/301/rules', {
      method: 'POST',
      body: JSON.stringify({
        formKind: 'expense_payment',
        rules: env.defaultRules(50000, '2025年财务授权表'),
        expectedRevision: { expectAbsent: true },
      }),
    });
    assert.equal(rulesInit.status, 200, 'R23-11: initial rules creation must succeed');

    const baseRev = (await env.getDetail(env.tokenA, '301')).revision!;
    const IDEM_KEY = 'e9-r23-11-dup-retry-key-001';

    const atomicPayload = (rev: RevisionPayload) => JSON.stringify({
      mapping: {
        formKind: 'expense_payment',
        remarkFieldId: 'remark_r23_11',
        entries: env.defaultMappingEntries('301', 'wan'),
        expectedRevision: {
          mappingVersion: rev.mappingVersion,
          mappingContentHash: rev.mappingContentHash,
          mappingRevisionSeq: rev.mappingRevisionSeq,
          revisionToken: rev.revisionToken,
        },
      },
      rules: {
        formKind: 'expense_payment',
        rules: env.defaultRules(66000, '2026幂等'),
        expectedRevision: {
          ruleVersion: rev.ruleVersion,
          ruleContentHash: rev.ruleContentHash,
          ruleRevisionSeq: rev.ruleRevisionSeq,
          revisionToken: rev.revisionToken,
        },
      },
    });

    // 第一次原子保存（携带 Idempotency-Key）
    const first = await env.apiA('/api/e9-workbench/workflows/301/drafts', {
      method: 'POST',
      headers: { 'Idempotency-Key': IDEM_KEY },
      body: atomicPayload(baseRev),
    });
    assert.equal(first.status, 200, 'R23-11: first atomic save must succeed');
    const firstRev = (await env.getDetail(env.tokenA, '301')).revision!;
    const mapAudits1 = env.countSuccessAudit('保存泛微 E9 字段映射草稿');
    const ruleAudits1 = env.countSuccessAudit('保存泛微 E9 业务规则草稿');

    // 重试：相同 Idempotency-Key + 相同业务载荷，基线刷新为首次保存后的修订
    //（模拟客户端在响应丢失后刷新基线重发的真实重试路径；CAS 会通过，端点无幂等去重）
    const retry = await env.apiA('/api/e9-workbench/workflows/301/drafts', {
      method: 'POST',
      headers: { 'Idempotency-Key': IDEM_KEY },
      body: atomicPayload(firstRev),
    });
    const retryRev = (await env.getDetail(env.tokenA, '301')).revision!;
    const mapAudits2 = env.countSuccessAudit('保存泛微 E9 字段映射草稿');
    const ruleAudits2 = env.countSuccessAudit('保存泛微 E9 业务规则草稿');

    console.log(
      `[R23-11 evidence] retryStatus=${retry.status} | ` +
      `mappingVersion ${firstRev.mappingVersion} -> ${retryRev.mappingVersion} | ` +
      `mappingRevisionSeq ${firstRev.mappingRevisionSeq} -> ${retryRev.mappingRevisionSeq} | ` +
      `ruleRevisionSeq ${firstRev.ruleRevisionSeq} -> ${retryRev.ruleRevisionSeq} | ` +
      `mapping success audits ${mapAudits1} -> ${mapAudits2} | rule success audits ${ruleAudits1} -> ${ruleAudits2}`
    );

    // 正确的幂等重放行为：相同 Idempotency-Key 的同一逻辑操作 MUST NOT 产生重复版本或重复成功审计。
    // 当前 /drafts 端点完全不读取 Idempotency-Key（幂等键仅存在于 legacy 批次流），
    // 因此以下断言将失败 —— 用例保持红色以文档化缺陷；只记录、不修复、不伪造通过。
    assert.equal(retry.status, 200, 'R23-11: retry request itself must be processed');
    assert.equal(
      retryRev.mappingRevisionSeq,
      firstRev.mappingRevisionSeq,
      'R23-11 defect: /drafts ignores Idempotency-Key — retry with same key created a duplicate mapping version'
    );
    assert.equal(
      retryRev.ruleRevisionSeq,
      firstRev.ruleRevisionSeq,
      'R23-11 defect: retry with same Idempotency-Key created a duplicate rule version'
    );
    assert.equal(mapAudits2, mapAudits1, 'R23-11 defect: retry duplicated the mapping success audit');
    assert.equal(ruleAudits2, ruleAudits1, 'R23-11 defect: retry duplicated the rule success audit');
  } finally {
    await env.cleanup();
  }
});