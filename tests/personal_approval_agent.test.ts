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
});
