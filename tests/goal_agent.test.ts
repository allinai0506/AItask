import assert from 'node:assert/strict';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import {
  EnterpriseLLMClient,
  LLMCallOptions,
  LLMCallResult,
  LLMConfigurationError,
} from '../server/llm/llmClient';

class UnconfiguredGoalAgentLLM extends EnterpriseLLMClient {
  public override async generateJson<T>(): Promise<never> {
    throw new LLMConfigurationError('测试环境未配置真实大模型密钥，按 Fail-Closed 策略返回 503');
  }
}

class MultiRoundStubGoalAgentLLM extends EnterpriseLLMClient {
  private callIndex = 0;

  public override async generateJson<T>(options: LLMCallOptions): Promise<LLMCallResult<T>> {
    this.callIndex++;
    // Round 1: call cross-system reconcile
    if (this.callIndex === 1) {
      return {
        model: 'stub-goal-agent-model',
        provider: 'gemini',
        latencyMs: 10,
        data: {
          decision: 'call_skill',
          planSummary: '先跨系统核对采购项目与合同风险，再根据新发现动态追加供应商档案与红线制度核验。',
          thought: '先调用跨系统对账技能，全面扫描在执行采购项目、延期任务和高风险合规审查报告。',
          skillName: 'enterprise.cross_system_reconcile',
          skillInput: { keyword: '采购', includeOverdue: true, includeReviews: true },
        } as unknown as T,
      };
    }
    // Round 2: dynamic replan after observing high-risk contract!
    if (this.callIndex === 2) {
      assert.ok(
        options.userPrompt.includes('第 1 轮观察'),
        'Round 2 prompt must feed real observation from Round 1'
      );
      return {
        model: 'stub-goal-agent-model',
        provider: 'gemini',
        latencyMs: 10,
        data: {
          decision: 'call_skill',
          thought: '第 1 轮发现高风险采购合同，动态追加查询知识库核实供应商别名档案与现行红线制度。',
          replanReason: '第 1 轮对账发现高风险预付款合同，自主追加现行红线制度与供应商踩坑档案核验',
          skillName: 'knowledge.search_and_resolve',
          skillInput: { query: '隆基乐叶 预付款 质保金' },
        } as unknown as T,
      };
    }
    // Round 3: finalize decision
    if (this.callIndex === 3) {
      return {
        model: 'stub-goal-agent-model',
        provider: 'gemini',
        latencyMs: 8,
        data: {
          decision: 'finalize',
          thought: '跨系统对账与现行制度证据已充分，进入综合研判与行动提案阶段。',
        } as unknown as T,
      };
    }
    // Final synthesis
    return {
      model: 'stub-goal-agent-model',
      provider: 'gemini',
      latencyMs: 12,
      data: {
        planSummary: '已完成跨系统对账与动态追加知识库核验，输出证据链报告与 2 项待批动作。',
        executiveReport:
          '# 本月采购项目综合体检报告\n\n已跨系统核实高风险采购合同与供应商历史踩坑档案，建议立即批准下发整改待办并暂停用印。',
        findings: [
          {
            category: '合同红线风险',
            severity: '高',
            title: '组件采购合同预付款比例超红线且无质保金',
            evidenceSummary: '合规审查台账与现行付款制度核验一致确认存在高风险条款。',
            recommendation: '退回供应商按标准条款修订后重走法务审批。',
            sources: ['跨系统对账', '企业现行制度库'],
          },
        ],
        proposedActions: [
          {
            actionType: 'create_workitem_todo',
            title: '下发采购合同红线条款整改待办',
            detail: '将预付款比例压降至 20% 并补齐 5% 质保金条款。',
            payload: {
              title: '合规整改：采购合同红线条款修订',
              objective: '完成付款比例与违约责任修订并通过法务复核',
              priority: 'P0',
              acceptanceCriteria: '符合现行采购付款红线并获法务书面确认',
            },
          },
          {
            actionType: 'send_external_reminder',
            title: '发送高风险合同暂停用印预警',
            detail: '通知采购与法务负责人暂缓合同用印。',
            payload: {
              title: '高风险采购合同暂停用印提醒',
              summary: '检出 45% 预付款红线风险，请暂缓审批。',
            },
          },
        ],
      } as unknown as T,
    };
  }
}

async function bootApp(llmClient: EnterpriseLLMClient) {
  const instance = createHAFlowApp({ dbPath: ':memory:', llmClient });
  const server = instance.app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  const demoPassword = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

  const login = async (identifier: string) => {
    const resp = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password: demoPassword }),
    });
    assert.equal(resp.status, 200);
    return (await resp.json()) as { token: string; user: { id: string; departmentId: string } };
  };

  const api = async (method: string, path: string, token?: string, body?: unknown) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const resp = await fetch(`${baseUrl}/api${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await resp.text();
    let data: Record<string, unknown> = {};
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      data = { raw: text };
    }
    return { status: resp.status, data };
  };

  return {
    instance,
    login,
    api,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      instance.db.close();
    },
  };
}

test('Goal-Driven Agent: registers 5 Enterprise Skills onto SandboxedToolExecutor, enforces auth & Fail-Closed 503', async () => {
  const ctx = await bootApp(new UnconfiguredGoalAgentLLM());
  try {
    // 1. Auth required
    assert.equal((await ctx.api('GET', '/goal-agent/skills')).status, 401);

    // 2. Verify all 5 new Enterprise Skills are registered inside SandboxedToolExecutor whitelist
    const whitelist = ctx.instance.runtime.toolExecutor.getWhitelistNames();
    assert.ok(whitelist.includes('enterprise.cross_system_reconcile'));
    assert.ok(whitelist.includes('knowledge.search_and_resolve'));
    assert.ok(whitelist.includes('doc.compliance_review'));
    assert.ok(whitelist.includes('doc.zero_hallucination_draft'));
    assert.ok(whitelist.includes('action.propose_rectification'));
    assert.ok(whitelist.length >= 12, `Expected >=12 whitelisted tools, got ${whitelist.length}`);

    const exec = await ctx.login('usr-shen');
    const eng = await ctx.login('usr-he');

    // 3. Skills catalog + seeded procurement audit mission load cleanly
    const skillsRes = await ctx.api('GET', '/goal-agent/skills', exec.token);
    assert.equal(skillsRes.status, 200);
    assert.equal((skillsRes.data.skills as unknown[]).length, 5);

    const missionsRes = await ctx.api('GET', '/goal-agent/missions', exec.token);
    assert.equal(missionsRes.status, 200);
    assert.ok((missionsRes.data.missions as unknown[]).length >= 1);

    // 4. Fail-Closed 503 when running a new Goal Mission without LLM key
    const runFail = await ctx.api('POST', '/goal-agent/missions/run', exec.token, {
      goalText: '帮我检查本月所有采购项目的合同风险与延期情况',
      focusArea: '采购与合同体检',
    });
    assert.equal(runFail.status, 503);
    assert.equal(runFail.data.code, 'LLM_NOT_CONFIGURED');

    // 5. Cross-department launch blocked with 403
    const crossDept = await ctx.api('POST', '/goal-agent/missions/run', eng.token, {
      goalText: '跨部门排查测试目标文本',
      departmentId: 'DEPT-FOREIGN-888',
    });
    assert.equal(crossDept.status, 403);
  } finally {
    await ctx.close();
  }
});

test('Goal-Driven Agent: multi-round Plan->Skill->Observe->Dynamic Replan loop, seven-elements human approval, honest unconfigured connector status, and hash-chained audit logs', async () => {
  const ctx = await bootApp(new MultiRoundStubGoalAgentLLM());
  try {
    const exec = await ctx.login('usr-shen');

    // 1. Run multi-round autonomous mission
    const runRes = await ctx.api('POST', '/goal-agent/missions/run', exec.token, {
      goalText: '帮我检查一下本月所有正在执行的采购项目，找出合同风险、付款异常和进度延期，并给处理建议',
      focusArea: '采购与合同体检',
    });
    assert.equal(runRes.status, 201);
    assert.equal(runRes.data.status, '待人工批准动作');
    const steps = runRes.data.steps as Array<{ skillName: string; replanReason?: string; status: string }>;
    assert.equal(steps.length, 2);
    assert.equal(steps[0].skillName, 'enterprise.cross_system_reconcile');
    assert.equal(steps[1].skillName, 'knowledge.search_and_resolve');
    assert.ok(steps[1].replanReason && steps[1].replanReason.includes('动态') || steps[1].replanReason!.includes('追加'));

    const missionId = String(runRes.data.id);
    const actions = runRes.data.proposedActions as Array<{ id: string; actionType: string }>;
    assert.equal(actions.length, 2);

    // 2. Approve Action 1 (create_workitem_todo) WITHOUT owner/dates -> Seven Elements Gate stores as 待确认
    const todoAction = actions.find((a) => a.actionType === 'create_workitem_todo')!;
    const approveTodo = await ctx.api(
      'POST',
      `/goal-agent/missions/${missionId}/actions/${todoAction.id}/decide`,
      exec.token,
      { decision: 'approve' }
    );
    assert.equal(approveTodo.status, 200);
    assert.equal(approveTodo.data.sevenElementsComplete, false);
    const createdWi = approveTodo.data.createdWorkItem as { status: string; ownerId: string; dueDate: string };
    assert.equal(createdWi.status, '待确认');
    assert.equal(createdWi.ownerId, '');
    assert.equal(createdWi.dueDate, '');

    // 3. Approve Action 2 (send_external_reminder) -> Honest 待配置外部连接器 (never fakes delivered!)
    const notifyAction = actions.find((a) => a.actionType === 'send_external_reminder')!;
    const approveNotify = await ctx.api(
      'POST',
      `/goal-agent/missions/${missionId}/actions/${notifyAction.id}/decide`,
      exec.token,
      { decision: 'approve' }
    );
    assert.equal(approveNotify.status, 200);
    const decidedAction = approveNotify.data.action as { status: string };
    assert.equal(decidedAction.status, '待配置外部连接器');
    // All actions decided -> mission transitions to 已完成
    assert.equal((approveNotify.data.mission as { status: string }).status, '已完成');

    // 4. Verify hash-chained append-only audit log integrity
    const integrity = ctx.instance.db.verifyAuditLogIntegrity();
    assert.equal(integrity.chainValid, true);
  } finally {
    await ctx.close();
  }
});
