/**
 * 第一批修复新增回归：/drafts 双范围冲突审计一致性。
 *
 * 验证：字段映射与业务规则同时存在版本冲突时，HTTP 响应一次返回两个范围的全部冲突明细，
 * conflictScope=both；审计记录准确反映 both，且与 HTTP 响应一致；
 * 冲突审计在事务回滚后持久化，无虚假成功审计，无任何部分写入。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHAFlowApp } from '../server/app';

const TEST_PWD = 'E9-R23-DualScope-Audit-2026!';
const WF_ID = '301';

test('双范围冲突审计: /drafts 同时冲突返回 conflictScope=both 且审计一致、零部分写入', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-dual-audit-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;
  const instance = createHAFlowApp({ dbPath: join(dir, 'r23-audit.sqlite'), enabledPacks: 'e9-lite', checkStaticAssets: false });
  const server = await new Promise<ReturnType<typeof instance.app.listen>>((resolve) => {
    const s = instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const login = async (identifier: string) => {
      const res = await fetch(`${origin}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier, password: TEST_PWD }),
      });
      assert.equal(res.status, 200);
      return ((await res.json()) as { token: string }).token;
    };
    const tokenA = await login('zhao.kai@xinghai.cn');
    const tokenB = await login('shen.mz@xinghai.cn');
    const api = async (token: string, path: string, body: unknown) => {
      const res = await fetch(`${origin}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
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

    const imp = await api(tokenA, '/api/e9-workbench/inventory/import', {
      items: [{
        workflowId: WF_ID, workflowName: `对公付款审批流程${WF_ID}`, categoryName: '财务资金', formId: `-${WF_ID}`, isBill: '1', e9Status: 'active',
        fields: [
          { fieldId: 'field30101', fieldName: 'amount', fieldLabel: '本次付款金额', fieldType: 'currency' },
          { fieldId: 'field30102', fieldName: 'paytype', fieldLabel: '付款类型', fieldType: 'select' },
          { fieldId: 'field30103', fieldName: 'has_contract', fieldLabel: '是否有合同', fieldType: 'boolean' },
          { fieldId: 'field30104', fieldName: 'contract_amt', fieldLabel: '合同总金额', fieldType: 'currency' },
          { fieldId: 'field30105', fieldName: 'hist_paid', fieldLabel: '历史已付金额', fieldType: 'currency' },
          { fieldId: 'field30106', fieldName: 'attach', fieldLabel: '发票附件', fieldType: 'attachment' },
        ],
        nodes: [{ nodeId: 'n_fin', nodeName: '财务复核', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] }],
      }],
    });
    assert.equal(imp.status, 200);
    assert.equal((await api(tokenA, `/api/e9-workbench/workflows/${WF_ID}/field-mapping`, {
      formKind: 'expense_payment', remarkFieldId: 'remark', entries: defaultEntries('yuan'), expectedRevision: { expectAbsent: true },
    })).status, 200);
    assert.equal((await api(tokenA, `/api/e9-workbench/workflows/${WF_ID}/rules`, {
      formKind: 'expense_payment', rules: defaultRules(50000, '2025年财务授权表'), expectedRevision: { expectAbsent: true },
    })).status, 200);

    const getDetail = async () => {
      const res = await fetch(`${origin}/api/e9-workbench/workflows/${WF_ID}/detail`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      assert.equal(res.status, 200);
      return (await res.json()) as {
        revision: Record<string, unknown>;
        mappingEntries: Array<{ semanticKey: string; unit?: string }>;
        rules: Array<{ ruleCode: string; params?: { threshold?: number }; policyRef?: string }>;
        remarkFieldId: string;
      };
    };
    const countSuccessAudit = (action: string) =>
      (instance.db.db.prepare(`SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = ? AND result = '成功'`).get(action) as { cnt: number }).cnt;

    const base = await getDetail();
    const baseRev = base.revision;
    const mapAuditsBefore = countSuccessAudit('保存泛微 E9 字段映射草稿');
    const ruleAuditsBefore = countSuccessAudit('保存泛微 E9 业务规则草稿');
    const conflictAuditsBefore = (instance.db.db.prepare(`SELECT COUNT(*) AS cnt FROM audit_logs WHERE action LIKE '%联合保存草稿冲突%'`).get() as { cnt: number }).cnt;

    // B 同时推进两个资产的基线
    const bMap = await api(tokenB, `/api/e9-workbench/workflows/${WF_ID}/field-mapping`, {
      formKind: 'expense_payment', remarkFieldId: 'remark_b', entries: defaultEntries('wan'),
      expectedRevision: {
        mappingVersion: baseRev.mappingVersion, mappingContentHash: baseRev.mappingContentHash,
        mappingRevisionSeq: baseRev.mappingRevisionSeq, revisionToken: baseRev.revisionToken,
      },
    });
    assert.equal(bMap.status, 200);
    const afterBMap = await getDetail();
    const bRules = await api(tokenB, `/api/e9-workbench/workflows/${WF_ID}/rules`, {
      formKind: 'expense_payment', rules: defaultRules(88000, 'B窗口制度'),
      expectedRevision: {
        ruleVersion: afterBMap.revision.ruleVersion, ruleContentHash: afterBMap.revision.ruleContentHash,
        ruleRevisionSeq: afterBMap.revision.ruleRevisionSeq, revisionToken: afterBMap.revision.revisionToken,
      },
    });
    assert.equal(bRules.status, 200);
    const afterB = await getDetail();
    const mapAuditsAfterB = countSuccessAudit('保存泛微 E9 字段映射草稿');
    const ruleAuditsAfterB = countSuccessAudit('保存泛微 E9 业务规则草稿');

    // A 持旧基线联合保存 → 双范围冲突，一次返回全部明细
    const conflict = await api(tokenA, `/api/e9-workbench/workflows/${WF_ID}/drafts`, {
      mapping: {
        formKind: 'expense_payment', remarkFieldId: 'remark_a', entries: defaultEntries('yuan'),
        expectedRevision: {
          mappingVersion: baseRev.mappingVersion, mappingContentHash: baseRev.mappingContentHash,
          mappingRevisionSeq: baseRev.mappingRevisionSeq, revisionToken: baseRev.revisionToken,
        },
        baseEntries: defaultEntries('yuan'), baseRemarkFieldId: 'remark', baseFormKind: 'expense_payment',
      },
      rules: {
        formKind: 'expense_payment', rules: defaultRules(99000, 'A窗口制度'),
        expectedRevision: {
          ruleVersion: baseRev.ruleVersion, ruleContentHash: baseRev.ruleContentHash,
          ruleRevisionSeq: baseRev.ruleRevisionSeq, revisionToken: baseRev.revisionToken,
        },
        baseRules: defaultRules(50000, '2025年财务授权表'), baseFormKind: 'expense_payment',
      },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, 'E9_DRAFT_VERSION_CONFLICT');
    assert.equal(conflict.body.conflictScope, 'both', 'HTTP 响应必须准确标识双范围冲突');
    assert.ok(Array.isArray(conflict.body.changedFields) && conflict.body.changedFields.length >= 2, '必须一次返回两个范围的全部冲突明细');
    assert.ok(Array.isArray(conflict.body.currentMapping) && conflict.body.currentMapping.length > 0);
    assert.ok(Array.isArray(conflict.body.currentRules) && conflict.body.currentRules.length > 0);
    const changedText = JSON.stringify(conflict.body.changedFields);
    assert.match(changedText, /本次付款金额|remarkFieldId/);
    assert.match(changedText, /审批阈值|PARAM_APPROVAL_THRESHOLD|99,000|88,000/);

    // 审计记录与 HTTP 响应一致，且在事务回滚后持久化
    const auditRows = instance.db.db.prepare(
      `SELECT action, result, detail FROM audit_logs WHERE action LIKE '%联合保存草稿冲突%' ORDER BY rowid DESC`
    ).all() as Array<{ action: string; result: string; detail: string }>;
    assert.equal(auditRows.length, conflictAuditsBefore + 1, '恰好新增一条冲突失败审计');
    assert.equal(auditRows[0].result, '失败');
    assert.match(auditRows[0].detail, /conflictScope=both/, '审计 detail 不得再出现 conflictScope=unknown');
    assert.match(auditRows[0].detail, /code=E9_DRAFT_VERSION_CONFLICT/);
    assert.equal(auditRows[0].detail.includes('conflictScope=both'), conflict.body.conflictScope === 'both');

    // 零部分写入、无虚假成功审计
    const afterConflict = await getDetail();
    assert.equal(afterConflict.mappingEntries.find((e) => e.semanticKey === 'amount')?.unit, 'wan');
    assert.equal(afterConflict.remarkFieldId, 'remark_b');
    assert.equal(afterConflict.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.params?.threshold, 88000);
    assert.equal(afterConflict.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.policyRef, 'B窗口制度');
    assert.deepEqual(afterConflict.revision, afterB.revision);
    assert.equal(countSuccessAudit('保存泛微 E9 字段映射草稿'), mapAuditsAfterB, 'A 的失败联合保存不得残留映射成功审计');
    assert.equal(countSuccessAudit('保存泛微 E9 业务规则草稿'), ruleAuditsAfterB, 'A 的失败联合保存不得残留规则成功审计');
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    instance.db.close();
    rmSync(dir, { recursive: true, force: true });
    if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
    else process.env.DEMO_USER_PASSWORD = prevPwd;
  }
});
