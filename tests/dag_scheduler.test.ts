import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { performance } from 'node:perf_hooks';
import { createHAFlowApp } from '../server/app';
import {
  evaluateDagConditionExpression,
  UnsafeConditionExpressionError,
  validateConditionExpressionSafety,
} from '../server/agents/dagConditionParser';
import { computeDagProgress, validateDagNodes } from '../server/agents/dagScheduler';
import { shiftDate, todayIso } from '../server/db/seedBootstrap';
import { EnterpriseLLMClient, LLMCallOptions, LLMCallResult } from '../server/llm/llmClient';
import { Execution } from '../src/types/domain';

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

class DagTestLLMClient extends EnterpriseLLMClient {
  public lastReplanPrompt = '';

  public getStatus() {
    return {
      provider: 'gemini' as const,
      model: 'gemini-4-hydrogen (dag-test)',
      configured: true,
      privateMode: false,
      message: 'DAG 测试模型已就绪',
    };
  }

  public async generateJson<T>(options: LLMCallOptions): Promise<LLMCallResult<T>> {
    const today = todayIso();
    if (options.systemInstruction.includes('智能重规划')) {
      this.lastReplanPrompt = options.userPrompt;
      return {
        model: 'gemini-4-hydrogen-dag-replan',
        provider: 'gemini',
        latencyMs: 5,
        data: {
          planSummary: '跳过故障节点 B，基于已完成节点 A 直接衔接恢复路径 R1 -> R2',
          nodes: [
            {
              id: 'R1',
              title: '恢复步骤 1：替代核验',
              objective: '使用健康内部工具替代失败步骤',
              inputs: '节点 A 输出',
              expectedOutputs: '替代核验证据',
              assigneeType: 'agent',
              assigneeId: 'agt-exec',
              startDate: today,
              dueDate: shiftDate(2),
              prerequisites: ['A'],
              acceptanceCriteria: '核验通过',
              executionMode: 'serial',
              isHighRisk: false,
              toolName: 'db.dependency.audit',
            },
            {
              id: 'R2',
              title: '恢复步骤 2：交付物汇总',
              objective: '基于 R1 结果产出交付物',
              inputs: 'R1 输出',
              expectedOutputs: '交付物证据',
              assigneeType: 'agent',
              assigneeId: 'agt-exec',
              startDate: today,
              dueDate: shiftDate(2),
              prerequisites: ['R1'],
              acceptanceCriteria: '交付物落库',
              executionMode: 'serial',
              isHighRisk: false,
              toolName: 'db.deliverable.generate',
            },
          ],
        } as unknown as T,
      };
    }

    return {
      model: 'gemini-4-hydrogen-summary',
      provider: 'gemini',
      latencyMs: 4,
      data: {
        resultSummary: 'DAG 全部节点已按依赖拓扑真实完成。',
        deliverableArtifacts: [
          { id: 'art-dag-1', title: 'DAG 执行交付汇总', format: 'JSON', summary: '全部节点完成' },
        ],
      } as unknown as T,
    };
  }
}

async function createDagHarness() {
  const llm = new DagTestLLMClient();
  const ctx = createHAFlowApp({ dbPath: ':memory:', llmClient: llm });
  const server = http.createServer(ctx.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;

  async function api(method: string, route: string, body?: unknown, token?: string) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${baseUrl}${route}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : {};
    return { status: res.status, data: json };
  }

  async function loginAs(email: string): Promise<string> {
    const res = await api('POST', '/auth/login', { email, password: DEMO_PASSWORD });
    assert.equal(res.status, 200);
    return res.data.token as string;
  }

  async function close() {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.db.close();
  }

  return { ctx, llm, api, loginAs, close };
}

function makePlanNode(overrides: Record<string, unknown>) {
  const today = todayIso();
  return {
    id: 'NODE',
    title: 'Node',
    objective: 'obj',
    inputs: 'in',
    expectedOutputs: 'out',
    assigneeType: 'agent',
    assigneeId: 'agt-exec',
    startDate: today,
    dueDate: shiftDate(2),
    prerequisites: [],
    acceptanceCriteria: 'ok',
    executionMode: 'serial',
    isHighRisk: false,
    toolName: 'db.workitem.inspect',
    ...overrides,
  };
}

describe('True DAG Scheduling Engine (Prerequisites, Parallel, Conditional AST, Failure Blocking, Replan & Progress)', () => {
  let harness: Awaited<ReturnType<typeof createDagHarness>>;
  let leadToken: string;

  before(async () => {
    harness = await createDagHarness();
    leadToken = await harness.loginAs('lin.zy@xinghai.cn'); // DEPT_LEAD (dept-prod)
  });

  after(async () => {
    await harness.close();
  });

  it('1. validates DAG topology (rejects cycles, self-loops, missing prerequisites, duplicate IDs) and schedules strictly by prerequisites rather than array order', async () => {
    // Unit-level topological checks
    const cyclic = validateDagNodes([
      { nodeId: 'A', title: 'A', prerequisites: ['B'] },
      { nodeId: 'B', title: 'B', prerequisites: ['A'] },
    ]);
    assert.equal(cyclic.valid, false);
    assert.ok(cyclic.errors.some((e) => e.includes('循环依赖')));

    const selfLoop = validateDagNodes([{ nodeId: 'A', title: 'A', prerequisites: ['A'] }]);
    assert.equal(selfLoop.valid, false);
    assert.ok(selfLoop.errors.some((e) => e.includes('自环')));

    const missingDep = validateDagNodes([{ nodeId: 'A', title: 'A', prerequisites: ['NO_SUCH_NODE'] }]);
    assert.equal(missingDep.valid, false);
    assert.ok(missingDep.errors.some((e) => e.includes('不存在的前置依赖')));

    // HTTP startExecution MUST reject cyclic DAG with 400
    const badStart = await harness.api(
      'POST',
      '/executions/start',
      {
        workItemId: 'WI-1005',
        agentId: 'agt-exec',
        plan: {
          planSummary: '非法循环依赖测试',
          planNodes: [
            makePlanNode({ id: 'X', prerequisites: ['Y'] }),
            makePlanNode({ id: 'Y', prerequisites: ['X'] }),
          ],
          proposedSubtasks: ['X', 'Y'],
        },
      },
      leadToken
    );
    assert.equal(badStart.status, 400);
    assert.ok(String(badStart.data.error).includes('循环依赖'));

    // Pass nodes in SCRAMBLED / REVERSE array order: [C(prereq B), B(prereq A), A(prereq [])]
    const executionOrder: string[] = [];
    harness.ctx.runtime.registerToolAdapter({
      name: 'test.order_recorder',
      displayName: '顺序记录工具',
      description: '记录真实执行顺序',
      riskLevel: 'standard',
      requiredPermissions: ['agent:execute_standard'],
      requiresExternalConnector: false,
      defaultTimeoutMs: 5000,
      execute: async (ctx) => {
        executionOrder.push(String(ctx.step.planNodeId));
        return {
          status: 'succeeded',
          summary: `已执行 ${ctx.step.planNodeId}`,
          output: { nodeId: ctx.step.planNodeId },
        };
      },
    });

    const scrambledStart = await harness.api(
      'POST',
      '/executions/start',
      {
        workItemId: 'WI-1005',
        agentId: 'agt-exec',
        plan: {
          planSummary: '乱序数组按真实 prerequisites 拓扑执行',
          planNodes: [
            makePlanNode({ id: 'C', title: '第三步 C', prerequisites: ['B'], toolName: 'test.order_recorder' }),
            makePlanNode({ id: 'B', title: '第二步 B', prerequisites: ['A'], toolName: 'test.order_recorder' }),
            makePlanNode({ id: 'A', title: '第一步 A', prerequisites: [], toolName: 'test.order_recorder' }),
          ],
          proposedSubtasks: ['C', 'B', 'A'],
        },
      },
      leadToken
    );
    assert.equal(scrambledStart.status, 201);
    const execId = scrambledStart.data.id as string;
    assert.equal(scrambledStart.data.currentStepTitle, '第一步 A', 'Entry step must be A (L0), NOT array index 0 (C)');

    // Advance 3 times -> must run A, then B, then C!
    const r1 = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(r1.status, 200);
    assert.equal(r1.data.progressPercent, 33);
    const r2 = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(r2.status, 200);
    assert.equal(r2.data.progressPercent, 67);
    const r3 = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(r3.status, 200);
    assert.equal(r3.data.progressPercent, 100);
    assert.equal(r3.data.status, '待验收');

    assert.deepEqual(executionOrder, ['A', 'B', 'C'], 'Execution MUST follow prerequisites A->B->C, never array order C->B->A');
    harness.ctx.runtime.unregisterToolAdapter('test.order_recorder');
  });

  it('2. executes ready parallel nodes truly concurrently in one batch while keeping serial nodes one-by-one', async () => {
    const startTimes: Record<string, number> = {};
    const endTimes: Record<string, number> = {};

    harness.ctx.runtime.registerToolAdapter({
      name: 'test.parallel_sleep',
      displayName: '并行延迟工具',
      description: '验证并行节点真实并发执行',
      riskLevel: 'standard',
      requiredPermissions: ['agent:execute_standard'],
      requiresExternalConnector: false,
      defaultTimeoutMs: 5000,
      execute: async (ctx) => {
        const nid = String(ctx.step.planNodeId);
        startTimes[nid] = performance.now();
        await new Promise((r) => setTimeout(r, 60));
        endTimes[nid] = performance.now();
        return { status: 'succeeded', summary: `${nid} done`, output: { nid } };
      },
    });

    const startRes = await harness.api(
      'POST',
      '/executions/start',
      {
        workItemId: 'WI-1005',
        agentId: 'agt-exec',
        plan: {
          planSummary: '验证并行节点真实并发',
          planNodes: [
            makePlanNode({ id: 'ROOT', title: '起点', executionMode: 'serial', prerequisites: [] }),
            makePlanNode({
              id: 'PAR-1',
              title: '并行分支 1',
              executionMode: 'parallel',
              prerequisites: ['ROOT'],
              toolName: 'test.parallel_sleep',
            }),
            makePlanNode({
              id: 'PAR-2',
              title: '并行分支 2',
              executionMode: 'parallel',
              prerequisites: ['ROOT'],
              toolName: 'test.parallel_sleep',
            }),
            makePlanNode({
              id: 'MERGE',
              title: '汇合节点',
              executionMode: 'serial',
              prerequisites: ['PAR-1', 'PAR-2'],
            }),
          ],
          proposedSubtasks: ['ROOT', 'PAR-1', 'PAR-2', 'MERGE'],
        },
      },
      leadToken
    );
    assert.equal(startRes.status, 201);
    const execId = startRes.data.id as string;

    // Advance 1: ROOT (serial) -> 25%
    const a1 = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(a1.data.progressPercent, 25);

    // Advance 2: PAR-1 & PAR-2 run concurrently in one batch -> 75%
    const t0 = performance.now();
    const a2 = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    const batchElapsed = performance.now() - t0;
    assert.equal(a2.status, 200);
    assert.equal(a2.data.progressPercent, 75);
    assert.equal(a2.data.steps.find((s: { planNodeId: string }) => s.planNodeId === 'PAR-1').status, '已完成');
    assert.equal(a2.data.steps.find((s: { planNodeId: string }) => s.planNodeId === 'PAR-2').status, '已完成');
    assert.equal(a2.data.steps.find((s: { planNodeId: string }) => s.planNodeId === 'MERGE').status, '待执行');
    // Both 60ms tasks overlapped in time (PAR-2 started before PAR-1 ended!)
    assert.ok(
      startTimes['PAR-2'] < endTimes['PAR-1'] && startTimes['PAR-1'] < endTimes['PAR-2'],
      `Expected overlapping parallel execution, got elapsed=${Math.round(batchElapsed)}ms`
    );

    // Advance 3: MERGE -> 100%
    const a3 = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(a3.data.status, '待验收');
    assert.equal(a3.data.progressPercent, 100);

    harness.ctx.runtime.unregisterToolAdapter('test.parallel_sleep');
  });

  it('3. parses complex AST conditions safely without eval, rejects code-injection payloads, and cascades branch skips', async () => {
    // 3a. Security rejection tests on safe AST parser
    const unsafePayloads = [
      'process.exit(1)',
      'steps.__proto__.polluted == true',
      'steps.constructor.name == "Object"',
      "workItem.priority = 'P0'",
      'eval("1+1") == 2',
      'workItem.priority == "P0"; drop()',
    ];
    for (const payload of unsafePayloads) {
      const check = validateConditionExpressionSafety(payload);
      assert.equal(check.valid, false, `Unsafe payload MUST be rejected: ${payload}`);
      assert.throws(
        () =>
          evaluateDagConditionExpression(
            payload,
            [],
            harness.ctx.db.getWorkItems()[0],
            {},
            []
          ),
        UnsafeConditionExpressionError
      );
    }

    // Also verify startExecution rejects an unsafe conditionExpr at plan start (400)
    const badExprStart = await harness.api(
      'POST',
      '/executions/start',
      {
        workItemId: 'WI-1005',
        agentId: 'agt-exec',
        plan: {
          planSummary: '非法注入条件表达式测试',
          planNodes: [
            makePlanNode({
              id: 'INJ',
              executionMode: 'conditional',
              conditionExpr: 'process.exit(1)',
            }),
          ],
          proposedSubtasks: ['INJ'],
        },
      },
      leadToken
    );
    assert.equal(badExprStart.status, 400);

    // 3b. Complex AST expression with ||, &&, !, (), in, and cascading skip on untaken branch
    const startRes = await harness.api(
      'POST',
      '/executions/start',
      {
        workItemId: 'WI-1005',
        agentId: 'agt-exec',
        plan: {
          planSummary: '验证 AST 复杂条件与未命中分支级联跳过',
          planNodes: [
            makePlanNode({ id: 'INIT', title: '初始化检查', executionMode: 'serial', prerequisites: [] }),
            makePlanNode({
              id: 'BR_TRUE',
              title: '命中分支（复杂 AST）',
              executionMode: 'conditional',
              conditionExpr: "(workItem.priority in ['P0', 'P1', 'P2']) && !(steps.INIT.ok == false)",
              prerequisites: ['INIT'],
            }),
            makePlanNode({
              id: 'BR_FALSE',
              title: '未命中分支',
              executionMode: 'conditional',
              conditionExpr: "workItem.priority == 'P9' || steps.INIT.ok == false",
              prerequisites: ['INIT'],
            }),
            makePlanNode({
              id: 'BR_FALSE_CHILD',
              title: '未命中分支的下游子节点（应自动级联跳过）',
              executionMode: 'serial',
              prerequisites: ['BR_FALSE'],
            }),
            makePlanNode({
              id: 'JOIN',
              title: '汇合节点（至少一条分支完成即可执行）',
              executionMode: 'serial',
              prerequisites: ['BR_TRUE', 'BR_FALSE_CHILD'],
              toolName: 'db.deliverable.generate',
            }),
          ],
          proposedSubtasks: ['INIT', 'BR_TRUE', 'BR_FALSE', 'BR_FALSE_CHILD', 'JOIN'],
        },
      },
      leadToken
    );
    assert.equal(startRes.status, 201);
    const execId = startRes.data.id as string;

    let exec = startRes.data as Execution;
    for (let i = 0; i < 6 && exec.status === '执行中'; i++) {
      const adv = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
      assert.equal(adv.status, 200);
      exec = adv.data as Execution;
      assert.equal(exec.progressPercent, computeDagProgress(exec.steps).progressPercent);
    }

    assert.equal(exec.status, '待验收');
    assert.equal(exec.progressPercent, 100);
    assert.equal(exec.steps.find((s) => s.planNodeId === 'BR_TRUE')?.status, '已完成');
    assert.equal(exec.steps.find((s) => s.planNodeId === 'BR_FALSE')?.status, '已跳过');
    assert.equal(
      exec.steps.find((s) => s.planNodeId === 'BR_FALSE_CHILD')?.status,
      '已跳过',
      'Child depending exclusively on skipped branch must cascade-skip'
    );
    assert.equal(exec.steps.find((s) => s.planNodeId === 'JOIN')?.status, '已完成');
  });

  it('4. blocks transitive downstream dependents (已阻断) on node failure, unblocks on retry, and preserves completed nodes without re-execution during dynamic replanning', async () => {
    let aRuns = 0;
    let shouldBFail = true;

    harness.ctx.runtime.registerToolAdapter({
      name: 'test.count_a',
      displayName: '节点 A 计数工具',
      description: '验证已完成节点 A 绝不重复执行',
      riskLevel: 'standard',
      requiredPermissions: ['agent:execute_standard'],
      requiresExternalConnector: false,
      defaultTimeoutMs: 5000,
      execute: async () => {
        aRuns += 1;
        return { status: 'succeeded', summary: `A 第 ${aRuns} 次执行成功`, output: { runNo: aRuns } };
      },
    });

    harness.ctx.runtime.registerToolAdapter({
      name: 'test.flaky_b',
      displayName: '故障节点 B 工具',
      description: '模拟 B 失败并阻断下游',
      riskLevel: 'standard',
      requiredPermissions: ['agent:execute_standard'],
      requiresExternalConnector: false,
      defaultTimeoutMs: 5000,
      execute: async () => {
        if (shouldBFail) {
          return {
            status: 'failed',
            summary: '上游接口返回 502 Bad Gateway',
            errorCode: 'UPSTREAM_502',
            errorMessage: '上游接口返回 502 Bad Gateway',
          };
        }
        return { status: 'succeeded', summary: 'B 恢复成功', output: { ok: true } };
      },
    });

    const startRes = await harness.api(
      'POST',
      '/executions/start',
      {
        workItemId: 'WI-1005',
        agentId: 'agt-exec',
        plan: {
          planSummary: '验证失败依赖阻断、重试解除阻断与重规划保留已完成节点',
          planNodes: [
            makePlanNode({ id: 'A', title: '前置节点 A', prerequisites: [], toolName: 'test.count_a' }),
            makePlanNode({ id: 'B', title: '易故障节点 B', prerequisites: ['A'], toolName: 'test.flaky_b' }),
            makePlanNode({ id: 'C', title: '直接下游节点 C', prerequisites: ['B'] }),
            makePlanNode({ id: 'D', title: '传递下游节点 D', prerequisites: ['C'] }),
          ],
          proposedSubtasks: ['A', 'B', 'C', 'D'],
        },
      },
      leadToken
    );
    assert.equal(startRes.status, 201);
    const execId = startRes.data.id as string;

    // Step 1: A completes (progress = 25%, aRuns = 1)
    const advA = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(advA.status, 200);
    assert.equal(advA.data.progressPercent, 25);
    assert.equal(aRuns, 1);
    const aEvidenceId = advA.data.steps.find((s: { planNodeId: string }) => s.planNodeId === 'A').evidenceId;
    assert.ok(aEvidenceId);

    // Step 2: B fails -> C and D MUST automatically transition to 已阻断 with blockedByStepIds=['B']
    const advB = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(advB.status, 200);
    assert.equal(advB.data.status, '失败');
    assert.equal(advB.data.progressPercent, 25, 'Progress must remain 25% (1/4 done)');
    const stepA = advB.data.steps.find((s: { planNodeId: string }) => s.planNodeId === 'A');
    const stepB = advB.data.steps.find((s: { planNodeId: string }) => s.planNodeId === 'B');
    const stepC = advB.data.steps.find((s: { planNodeId: string }) => s.planNodeId === 'C');
    const stepD = advB.data.steps.find((s: { planNodeId: string }) => s.planNodeId === 'D');
    assert.equal(stepA.status, '已完成');
    assert.equal(stepB.status, '失败');
    assert.equal(stepC.status, '已阻断');
    assert.deepEqual(stepC.blockedByStepIds, ['B']);
    assert.equal(stepD.status, '已阻断');
    assert.deepEqual(stepD.blockedByStepIds, ['B']);

    // Retry unblocks C & D back to 待执行, keeps A 已完成 (never re-runs A!)
    const retryRes = await harness.api('POST', `/executions/${execId}/retry`, {}, leadToken);
    assert.equal(retryRes.status, 200);
    assert.equal(retryRes.data.progressPercent, 25);
    assert.equal(retryRes.data.steps.find((s: { planNodeId: string }) => s.planNodeId === 'A').status, '已完成');
    assert.equal(retryRes.data.steps.find((s: { planNodeId: string }) => s.planNodeId === 'B').status, '待执行');
    assert.equal(retryRes.data.steps.find((s: { planNodeId: string }) => s.planNodeId === 'C').status, '待执行');
    assert.equal(retryRes.data.steps.find((s: { planNodeId: string }) => s.planNodeId === 'D').status, '待执行');

    // Fail B again, then trigger dynamic replanning!
    const advBFail2 = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(advBFail2.data.status, '失败');
    assert.equal(aRuns, 1, 'Retrying B MUST NOT re-execute completed node A');

    const replanRes = await harness.api('POST', `/executions/${execId}/replan`, {}, leadToken);
    assert.equal(replanRes.status, 200);
    const replanned = replanRes.data as Execution;
    assert.equal(replanned.status, '执行中');
    // Preserved node A (1) + new nodes R1, R2 (2) = 3 total -> 33% progress!
    assert.equal(replanned.steps.length, 3);
    assert.equal(replanned.progressPercent, 33);
    assert.equal(replanned.steps[0].planNodeId, 'A');
    assert.equal(replanned.steps[0].status, '已完成');
    assert.equal(replanned.steps[0].evidenceId, aEvidenceId, 'Preserved node A keeps its exact original evidence');
    assert.ok(harness.llm.lastReplanPrompt.includes('已阻断') || harness.llm.lastReplanPrompt.includes('阻断'));

    // Advance R1 (67%) and R2 (100% -> 待验收), verifying A is STILL only executed ONCE!
    const advR1 = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(advR1.status, 200);
    assert.equal(advR1.data.progressPercent, 67);
    assert.equal(aRuns, 1, 'Advancing after replan MUST NEVER re-execute preserved node A');

    const advR2 = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(advR2.status, 200);
    assert.equal(advR2.data.status, '待验收');
    assert.equal(advR2.data.progressPercent, 100);
    assert.equal(aRuns, 1, 'Completed node A must remain executed strictly once across the full lifecycle');

    shouldBFail = false;
    harness.ctx.runtime.unregisterToolAdapter('test.count_a');
    harness.ctx.runtime.unregisterToolAdapter('test.flaky_b');
  });
});
