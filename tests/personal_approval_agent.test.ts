import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { extractAmountInWan } from '../server/agents/personalApprovalAgent';
import { WorkItem } from '../src/types/domain';
import {
  EnterpriseLLMClient,
  LLMCallOptions,
  LLMCallResult,
  LLMConfigurationError,
  LLMProviderStatus,
} from '../server/llm/llmClient';

function makeWorkItem(partial: Partial<WorkItem> & Pick<WorkItem, 'id' | 'title'>): WorkItem {
  return {
    description: partial.objective || partial.title,
    sourceSystem: '钉钉',
    sourceExternalId: partial.id,
    objective: partial.title,
    ownerId: 'usr-he',
    assigneeType: 'human',
    assigneeId: 'usr-he',
    departmentId: 'dept-ops',
    startDate: '2026-11-25',
    dueDate: '2026-12-10',
    priority: 'P2',
    acceptanceCriteria: '提交完整交付材料',
    projectId: null,
    status: '待验收',
    complexity: '中',
    effortPoints: 3,
    businessValueCategory: '研发效能',
    subtasks: [],
    comments: [],
    attachments: [],
    evidenceIds: [],
    lastUpdatedAt: '2026-12-02 09:00:00',
    ...partial,
  };
}

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

class UnconfiguredLLM extends EnterpriseLLMClient {
  public override getStatus(): LLMProviderStatus {
    return {
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      configured: false,
      privateMode: false,
      message: '测试环境未配置大模型密钥',
    };
  }
  public override async generateJson<T>(): Promise<never> {
    throw new LLMConfigurationError('测试环境未配置大模型密钥');
  }
}

class StubApprovalLLM extends EnterpriseLLMClient {
  public override getStatus(): LLMProviderStatus {
    return {
      provider: 'gemini',
      model: 'stub-approval-llm',
      configured: true,
      privateMode: false,
      message: '已连接测试桩模型',
    };
  }

  public override async generateJson<T>(options: LLMCallOptions): Promise<LLMCallResult<T>> {
    if (options.userPrompt.includes('编译为结构化审批规则草案')) {
      return {
        model: 'stub-approval-llm',
        provider: 'gemini',
        latencyMs: 5,
        data: {
          summary: '将日常周报验收归为建议通过，将涉及外包采购的事项归为必须亲审',
          rules: [
            {
              name: '周报与例行汇报验收建议通过',
              description: '符合日常汇报快速通过习惯',
              priority: 45,
              decision: 'suggest_approve',
              suggestedNote: '例行周报验收通过',
              approvalKinds: ['work_acceptance'],
              titleKeywords: ['周报', '例行'],
              requireEvidence: true,
            },
          ],
        } as unknown as T,
      };
    }

    const parsed = JSON.parse(options.userPrompt) as {
      pendingItems: Array<{ targetKey: string; title: string }>;
    };
    return {
      model: 'stub-approval-llm',
      provider: 'gemini',
      latencyMs: 6,
      data: {
        evaluations: parsed.pendingItems.map((it) => ({
          targetKey: it.targetKey,
          decision: it.title.includes('例行') ? 'suggest_approve' : 'must_review',
          reason: it.title.includes('例行')
            ? '符合领导大白话习惯中的例行汇报快速通过偏好'
            : '事项类型较特殊，建议由领导亲自核验',
          suggestedNote: it.title.includes('例行') ? '已按个人习惯复核通过' : '',
          confidence: 0.91,
        })),
      } as unknown as T,
    };
  }
}

async function loginAs(baseUrl: string, identifier: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password: DEMO_PASSWORD }),
  });
  assert.equal(res.status, 200);
  const json = (await res.json()) as { token: string };
  assert.ok(json.token);
  return json.token;
}

describe('Leader Personal Approval Agent (Rules, Plain-Language Preferences, Hybrid Pre-Review, Batch Decide & Distillation)', () => {
  it('1. Extracts amounts accurately and enforces auth (401), cross-user ownership (403), Fail-Closed LLM (503), triage, batch sign-off & rule distillation', async () => {
    assert.equal(extractAmountInWan('采购设备总价 12.5 万元整'), 12.5);
    assert.equal(extractAmountInWan('本次报销 ¥85,000 用于展会搭建'), 8.5);
    assert.equal(extractAmountInWan('常规文档整理无资金往来'), null);

    const haflow = createHAFlowApp({
      dbPath: ':memory:',
      llmClient: new UnconfiguredLLM(),
    });
    const server = http.createServer(haflow.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('bind failed');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // Unauthenticated request -> 401
      const unauth = await fetch(`${baseUrl}/api/approval-agent/profile`);
      assert.equal(unauth.status, 401);

      const execToken = await loginAs(baseUrl, 'usr-shen');
      const memberToken = await loginAs(baseUrl, 'usr-he');

      // Seed 3 distinct pending work_acceptance items to verify all 3 triage buckets deterministically
      const existingProjects = haflow.db.getProjects();
      const projId = existingProjects[0]?.id || null;
      const today = '2026-12-02';

      // Item A: P2 routine acceptance WITH evidence -> suggest_approve
      haflow.db.upsertWorkItem(
        makeWorkItem({
          id: 'WI-PA-APPROVE',
          title: '运维巡检月度总结交付验收',
          objective: '完成 11 月例行巡检汇总与复盘报告',
          acceptanceCriteria: '提交巡检总结报告并附数据清单',
          projectId: projId,
          sourceSystem: '钉钉',
          evidenceIds: ['EV-PA-1'],
        })
      );
      haflow.db.upsertEvidence({
        id: 'EV-PA-1',
        type: '交付物附件',
        title: '11月巡检总结报告.pdf',
        summary: '已完成全部 12 项巡检指标核验',
        sourceSystem: '人工提交',
        sourceExternalId: 'EV-PA-1',
        createdAt: `${today} 09:00:00`,
        createdBy: '何宇',
        relatedWorkItemId: 'WI-PA-APPROVE',
      });

      // Item B: P2 acceptance WITHOUT any evidence -> suggest_reject
      haflow.db.upsertWorkItem(
        makeWorkItem({
          id: 'WI-PA-REJECT',
          title: '客服知识库问答补充验收',
          objective: '整理高频问题清单',
          acceptanceCriteria: '上传新版 FAQ 文档',
          projectId: projId,
          sourceSystem: '企微',
          evidenceIds: [],
        })
      );

      // Item C: P2 acceptance WITH evidence BUT amount 18万元 (> 5万 limit) -> must_review guardrail
      haflow.db.upsertWorkItem(
        makeWorkItem({
          id: 'WI-PA-MONEY',
          title: '逆变器备件采购结算单（总价 18 万元）',
          objective: '完成备件采购验收与 18 万元货款结算',
          acceptanceCriteria: '附入库单与对账单',
          projectId: projId,
          sourceSystem: '金蝶',
          evidenceIds: ['EV-PA-2'],
        })
      );
      haflow.db.upsertEvidence({
        id: 'EV-PA-2',
        type: '交付物附件',
        title: '备件入库验收单.pdf',
        summary: '已验收入库',
        sourceSystem: '人工提交',
        sourceExternalId: 'EV-PA-2',
        createdAt: `${today} 09:10:00`,
        createdBy: '何宇',
        relatedWorkItemId: 'WI-PA-MONEY',
      });

      // 1a. GET profile auto-initializes profile & starter rules
      const profRes = await fetch(`${baseUrl}/api/approval-agent/profile`, {
        headers: { Authorization: `Bearer ${execToken}` },
      });
      assert.equal(profRes.status, 200);
      const profJson = (await profRes.json()) as {
        profile: { userId: string; autoApproveMaxAmountWan: number };
        rules: Array<{ id: string; userId: string; name: string }>;
      };
      assert.equal(profJson.profile.userId, 'usr-shen');
      assert.ok(profJson.rules.length >= 4);

      // 1b. Cross-user rule edit/delete strictly blocked with 403 + audit log
      const execRuleId = profJson.rules[0].id;
      const crossEdit = await fetch(`${baseUrl}/api/approval-agent/rules/${execRuleId}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${memberToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '非法篡改他人规则' }),
      });
      assert.equal(crossEdit.status, 403);
      const crossDelete = await fetch(`${baseUrl}/api/approval-agent/rules/${execRuleId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${memberToken}` },
      });
      assert.equal(crossDelete.status, 403);

      // 1c. Fail-Closed compile-preference when LLM is not configured -> 503
      const compileRes = await fetch(`${baseUrl}/api/approval-agent/compile-preference`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ plainLanguagePreferences: '凡是超过5万的采购都留给我亲审' }),
      });
      assert.equal(compileRes.status, 503);

      // 1d. Pre-review with useAi=true under unconfigured LLM -> deterministic rules still work, aiStatus='not_configured'
      const preRes = await fetch(`${baseUrl}/api/approval-agent/pre-review`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ useAi: true }),
      });
      assert.equal(preRes.status, 200);
      const preJson = (await preRes.json()) as {
        summary: { aiStatus: string; suggestApproveCount: number; suggestRejectCount: number; mustReviewCount: number };
        items: Array<{ targetId: string; decision: string; extractedAmountWan: number | null }>;
      };
      assert.equal(preJson.summary.aiStatus, 'not_configured');

      const itemA = preJson.items.find((i) => i.targetId === 'WI-PA-APPROVE');
      const itemB = preJson.items.find((i) => i.targetId === 'WI-PA-REJECT');
      const itemC = preJson.items.find((i) => i.targetId === 'WI-PA-MONEY');
      assert.equal(itemA?.decision, 'suggest_approve');
      assert.equal(itemB?.decision, 'suggest_reject');
      assert.equal(itemC?.decision, 'must_review');
      assert.equal(itemC?.extractedAmountWan, 18);

      // 1e. Distill a new high-priority rule to override WI-PA-APPROVE into must_review, verify immediate effect
      const distillRes = await fetch(`${baseUrl}/api/approval-agent/distill-rule`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: '运维巡检类验收我也要亲自抽检',
          priority: 5,
          decision: 'must_review',
          conditions: { approvalKinds: ['work_acceptance'], titleKeywords: ['运维巡检'] },
          suggestedNote: '',
        }),
      });
      assert.equal(distillRes.status, 201);
      const distilled = (await distillRes.json()) as { rule: { id: string; sourceOrigin: string } };
      assert.equal(distilled.rule.sourceOrigin, 'distilled');

      const preAfterDistill = await fetch(`${baseUrl}/api/approval-agent/pre-review`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ useAi: false }),
      });
      const preAfterDistillJson = (await preAfterDistill.json()) as {
        items: Array<{ targetId: string; decision: string; matchedRuleId: string | null }>;
      };
      const itemAAfter = preAfterDistillJson.items.find((i) => i.targetId === 'WI-PA-APPROVE');
      assert.equal(itemAAfter?.decision, 'must_review');
      assert.equal(itemAAfter?.matchedRuleId, distilled.rule.id);

      // Remove the distilled rule so WI-PA-APPROVE goes back to suggest_approve
      const delRes = await fetch(`${baseUrl}/api/approval-agent/rules/${distilled.rule.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${execToken}` },
      });
      assert.equal(delRes.status, 200);

      // 1f. Non-privileged member cannot batch-approve work items (RBAC enforced per item)
      const memberBatch = await fetch(`${baseUrl}/api/approval-agent/batch-decide`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${memberToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'approve',
          items: [{ targetKind: 'work_acceptance', targetId: 'WI-PA-APPROVE' }],
        }),
      });
      assert.equal(memberBatch.status, 200);
      const memberBatchJson = (await memberBatch.json()) as { succeededCount: number; failedCount: number };
      assert.equal(memberBatchJson.succeededCount, 0);
      assert.equal(memberBatchJson.failedCount, 1);

      // 1g. Executive one-click batch approve WI-PA-APPROVE and batch reject WI-PA-REJECT
      const batchApprove = await fetch(`${baseUrl}/api/approval-agent/batch-decide`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'approve',
          noteOverride: '经审批代理一键批量验收通过',
          items: [{ targetKind: 'work_acceptance', targetId: 'WI-PA-APPROVE' }],
        }),
      });
      assert.equal(batchApprove.status, 200);
      const batchApproveJson = (await batchApprove.json()) as { succeededCount: number; failedCount: number };
      assert.equal(batchApproveJson.succeededCount, 1);
      assert.equal(batchApproveJson.failedCount, 0);

      const batchReject = await fetch(`${baseUrl}/api/approval-agent/batch-decide`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'reject',
          noteOverride: '请补充 FAQ 交付佐证后重新提交',
          items: [{ targetKind: 'work_acceptance', targetId: 'WI-PA-REJECT' }],
        }),
      });
      assert.equal(batchReject.status, 200);
      const batchRejectJson = (await batchReject.json()) as { succeededCount: number; failedCount: number };
      assert.equal(batchRejectJson.succeededCount, 1);

      // Verify real DB status transitions & audit log persistence
      const wiApproved = haflow.db.getWorkItems().find((w) => w.id === 'WI-PA-APPROVE');
      const wiRejected = haflow.db.getWorkItems().find((w) => w.id === 'WI-PA-REJECT');
      assert.equal(wiApproved?.status, '已完成');
      assert.equal(wiRejected?.status, '进行中');

      const audits = haflow.db.getAuditLogs();
      assert.ok(audits.some((a) => a.entityId === 'WI-PA-APPROVE' && a.action.includes('批量验收通过')));
      assert.ok(audits.some((a) => a.action.includes('越权修改他人个人审批规则被拦截')));
    } finally {
      server.close();
      haflow.db.close();
    }
  });

  it('2. Executes real LLM preference compilation and hybrid AI semantic pre-review on unmatched items', async () => {
    const haflow = createHAFlowApp({
      dbPath: ':memory:',
      llmClient: new StubApprovalLLM(),
    });
    const server = http.createServer(haflow.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('bind failed');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const execToken = await loginAs(baseUrl, 'usr-shen');

      // 2a. Compile plain-language preference into structured rule drafts via LLM
      const compileRes = await fetch(`${baseUrl}/api/approval-agent/compile-preference`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ plainLanguagePreferences: '日常周报只要附了附件就直接建议通过' }),
      });
      assert.equal(compileRes.status, 200);
      const compileJson = (await compileRes.json()) as {
        modelUsed: string;
        drafts: Array<{ name: string; decision: string }>;
      };
      assert.equal(compileJson.modelUsed, 'stub-approval-llm');
      assert.equal(compileJson.drafts.length, 1);
      assert.equal(compileJson.drafts[0].decision, 'suggest_approve');

      // 2b. Disable all starter rules so an unmatched item falls through to real AI semantic pre-review
      const profRes = await fetch(`${baseUrl}/api/approval-agent/profile`, {
        headers: { Authorization: `Bearer ${execToken}` },
      });
      const profJson = (await profRes.json()) as { rules: Array<{ id: string }> };
      for (const r of profJson.rules) {
        await fetch(`${baseUrl}/api/approval-agent/rules/${r.id}`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: false }),
        });
      }

      haflow.db.upsertWorkItem(
        makeWorkItem({
          id: 'WI-PA-AI-ONLY',
          title: '每周例行经营例会纪要归档验收',
          objective: '例行周报归档确认',
          acceptanceCriteria: '已上传周报归档链接',
          projectId: haflow.db.getProjects()[0]?.id || null,
          sourceSystem: '腾讯会议',
          evidenceIds: ['EV-AI-1'],
        })
      );

      const aiPreRes = await fetch(`${baseUrl}/api/approval-agent/pre-review`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ useAi: true }),
      });
      assert.equal(aiPreRes.status, 200);
      const aiPreJson = (await aiPreRes.json()) as {
        summary: { aiStatus: string; aiEvaluatedCount: number };
        items: Array<{ targetId: string; decision: string; engineSource: string }>;
      };
      assert.equal(aiPreJson.summary.aiStatus, 'completed');
      assert.ok(aiPreJson.summary.aiEvaluatedCount >= 1);
      const evaluated = aiPreJson.items.find((i) => i.targetId === 'WI-PA-AI-ONLY');
      assert.equal(evaluated?.engineSource, 'llm_preference');
      assert.equal(evaluated?.decision, 'suggest_approve');
    } finally {
      server.close();
      haflow.db.close();
    }
  });

  it('3. Supports 3-tier System -> Process -> Form Field rules, Fail-Closed missing fields, L0>L1>L2 precedence & read-only Dry-Run', async () => {
    const haflow = createHAFlowApp({
      dbPath: ':memory:',
      llmClient: new UnconfiguredLLM(),
    });
    const server = http.createServer(haflow.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('bind failed');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const execToken = await loginAs(baseUrl, 'usr-shen');
      const projId = haflow.db.getProjects()[0]?.id || null;

      // 3a. Catalog endpoint returns connected systems -> processes -> auto-bound form & typed fields
      const catRes = await fetch(`${baseUrl}/api/approval-agent/catalog`, {
        headers: { Authorization: `Bearer ${execToken}` },
      });
      assert.equal(catRes.status, 200);
      const catJson = (await catRes.json()) as {
        systems: Array<{
          systemKey: string;
          processes: Array<{ id: string; processName: string; formName: string; fields: Array<{ key: string }> }>;
        }>;
      };
      const weaver = catJson.systems.find((s) => s.systemKey === '泛微OA');
      assert.ok(weaver, 'catalog should include 泛微OA');
      const contractProc = weaver.processes.find((p) => p.id === 'weaver:contract_new');
      const expenseProc = weaver.processes.find((p) => p.id === 'weaver:expense_reimburse');
      assert.ok(contractProc && contractProc.formName === '合同审批主表');
      assert.ok(contractProc.fields.some((f) => f.key === 'is_standard_template'));
      assert.ok(expenseProc && expenseProc.formName === '费用报销单');
      assert.ok(expenseProc.fields.some((f) => f.key === 'is_over_budget'));

      // Disable default starter rules so we test 3-tier precedence & field predicates cleanly
      const initProf = await fetch(`${baseUrl}/api/approval-agent/profile`, {
        headers: { Authorization: `Bearer ${execToken}` },
      });
      const initProfJson = (await initProf.json()) as { rules: Array<{ id: string }> };
      for (const r of initProfJson.rules) {
        await fetch(`${baseUrl}/api/approval-agent/rules/${r.id}`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: false }),
        });
      }

      // Seed 3 pending Weaver OA items that ALL contain the word "合同" in their title/description
      // Item 1: Expense reimbursement mentioning contract attachment (within budget, 0.8万)
      haflow.db.upsertWorkItem(
        makeWorkItem({
          id: 'WI-3T-EXPENSE-OK',
          title: '差旅费用报销单（附合同扫描件，0.8万元）',
          objective: '流程类型：费用报销审批\n费用类别：差旅费\n是否超预算：否\n发票/佐证齐备：是',
          sourceSystem: '泛微OA',
          projectId: projId,
          evidenceIds: ['EV-3T-1'],
        })
      );

      // Item 2: New contract approval using non-standard template (3.5万)
      haflow.db.upsertWorkItem(
        makeWorkItem({
          id: 'WI-3T-CONTRACT-NONSTD',
          title: '新建采购合同审批单（总价 3.5 万元）',
          objective: '流程类型：新建合同审批\n合同类型：采购合同\n是否使用标准模板：否\n付款方式：预付款',
          sourceSystem: '泛微OA',
          projectId: projId,
          evidenceIds: ['EV-3T-2'],
        })
      );

      // Item 3: Expense reimbursement MISSING the "是否超预算" field (must Fail-Closed on is_over_budget=false)
      haflow.db.upsertWorkItem(
        makeWorkItem({
          id: 'WI-3T-EXPENSE-MISSING',
          title: '业务招待费用报销单（附合同影印件，0.6万元）',
          objective: '流程类型：费用报销审批\n费用类别：业务招待费',
          sourceSystem: '泛微OA',
          projectId: projId,
          evidenceIds: ['EV-3T-3'],
        })
      );

      // Create L1 rule for 泛微OA -> 费用报销审批: is_over_budget=false AND amount_wan<=2 -> suggest_approve
      const r1Res = await fetch(`${baseUrl}/api/approval-agent/rules`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: '泛微OA·费用报销（预算内≤2万）建议通过',
          priority: 1,
          decision: 'suggest_approve',
          suggestedNote: '预算内小额报销通过',
          conditions: {
            ruleTier: 'process_scoped',
            sourceSystems: ['泛微OA'],
            processIds: ['weaver:expense_reimburse'],
            processNames: ['费用报销审批'],
            formName: '费用报销单',
            fieldLogic: 'all',
            fieldPredicates: [
              { fieldKey: 'is_over_budget', fieldLabel: '是否超预算', fieldType: 'boolean', operator: 'is_false' },
              { fieldKey: 'amount_wan', fieldLabel: '报销金额', fieldType: 'number', operator: 'lte', value: 2 },
            ],
          },
        }),
      });
      assert.equal(r1Res.status, 201);
      const r1 = ((await r1Res.json()) as { rule: { id: string } }).rule;

      // Create L1 rule for 泛微OA -> 新建合同审批: is_standard_template=false -> must_review
      const r2Res = await fetch(`${baseUrl}/api/approval-agent/rules`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: '泛微OA·新建合同（非标准模板）必须亲审',
          priority: 5,
          decision: 'must_review',
          conditions: {
            ruleTier: 'process_scoped',
            sourceSystems: ['泛微OA'],
            processIds: ['weaver:contract_new'],
            processNames: ['新建合同审批'],
            formName: '合同审批主表',
            fieldLogic: 'all',
            fieldPredicates: [
              { fieldKey: 'is_standard_template', fieldLabel: '是否使用标准模板', fieldType: 'boolean', operator: 'is_false' },
            ],
          },
        }),
      });
      assert.equal(r2Res.status, 201);
      const r2 = ((await r2Res.json()) as { rule: { id: string } }).rule;

      // 3b. Run pre-review: verify zero keyword collision + Fail-Closed missing field
      const preRes = await fetch(`${baseUrl}/api/approval-agent/pre-review`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ useAi: false }),
      });
      assert.equal(preRes.status, 200);
      const preJson = (await preRes.json()) as {
        items: Array<{ targetId: string; processId?: string; processName?: string; decision: string; matchedRuleId: string | null }>;
      };
      const expenseOk = preJson.items.find((i) => i.targetId === 'WI-3T-EXPENSE-OK');
      const contractNonStd = preJson.items.find((i) => i.targetId === 'WI-3T-CONTRACT-NONSTD');
      const expenseMissing = preJson.items.find((i) => i.targetId === 'WI-3T-EXPENSE-MISSING');

      assert.equal(expenseOk?.processId, 'weaver:expense_reimburse');
      assert.equal(expenseOk?.decision, 'suggest_approve');
      assert.equal(expenseOk?.matchedRuleId, r1.id);

      assert.equal(contractNonStd?.processId, 'weaver:contract_new');
      assert.equal(contractNonStd?.decision, 'must_review');
      assert.equal(contractNonStd?.matchedRuleId, r2.id);

      // Fail-Closed: missing is_over_budget field MUST NOT satisfy is_false predicate
      assert.notEqual(expenseMissing?.matchedRuleId, r1.id);
      assert.equal(expenseMissing?.decision, 'must_review');

      // 3c. Dry-Run preview is pure read-only and detects shadowing & conflicts accurately
      const versionBeforeDryRun = haflow.db.mutationVersion;
      const dryRes = await fetch(`${baseUrl}/api/approval-agent/rules/dry-run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: '试跑：泛微OA费用报销建议退回',
          priority: 20,
          decision: 'suggest_reject',
          conditions: {
            ruleTier: 'process_scoped',
            sourceSystems: ['泛微OA'],
            processIds: ['weaver:expense_reimburse'],
            processNames: ['费用报销审批'],
          },
        }),
      });
      assert.equal(dryRes.status, 200);
      assert.equal(haflow.db.mutationVersion, versionBeforeDryRun, 'dry-run must not mutate DB');
      const dryJson = (await dryRes.json()) as {
        matchedCount: number;
        matchedItems: Array<{ targetKey: string; overriddenByExistingHigherRule?: string | null }>;
        conflicts: Array<{ severity: string; existingRuleId: string }>;
      };
      assert.ok(dryJson.matchedCount >= 2);
      const dryExpenseOk = dryJson.matchedItems.find((m) => m.targetKey.includes('WI-3T-EXPENSE-OK'));
      assert.ok(dryExpenseOk?.overriddenByExistingHigherRule?.includes('费用报销'));
      assert.ok(dryJson.conflicts.some((c) => c.existingRuleId === r1.id));

      // 3d. L0 hard_guardrail overrides L1 process_scoped even with a larger priority number (50 vs 1)
      const guardrailRes = await fetch(`${baseUrl}/api/approval-agent/rules`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'L0硬红线：凡涉及合同扫描件均需亲审',
          priority: 50,
          decision: 'must_review',
          conditions: {
            ruleTier: 'hard_guardrail',
            titleKeywords: ['合同扫描件'],
          },
        }),
      });
      assert.equal(guardrailRes.status, 201);
      const guardrail = ((await guardrailRes.json()) as { rule: { id: string } }).rule;

      const preAfterGuardrail = await fetch(`${baseUrl}/api/approval-agent/pre-review`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ useAi: false }),
      });
      const preAfterGuardrailJson = (await preAfterGuardrail.json()) as {
        items: Array<{ targetId: string; decision: string; matchedRuleId: string | null }>;
      };
      const expenseNowBlocked = preAfterGuardrailJson.items.find((i) => i.targetId === 'WI-3T-EXPENSE-OK');
      assert.equal(expenseNowBlocked?.decision, 'must_review');
      assert.equal(expenseNowBlocked?.matchedRuleId, guardrail.id);
    } finally {
      server.close();
      haflow.db.close();
    }
  });
});

