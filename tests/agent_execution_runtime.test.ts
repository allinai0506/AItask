import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { shiftDate, todayIso } from '../server/db/seedBootstrap';
import { EnterpriseLLMClient, LLMCallOptions, LLMCallResult } from '../server/llm/llmClient';
import { Execution, ExecutionStepInvocation, ToolAdapterSummary } from '../src/types/domain';

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

class RuntimeTestLLMClient extends EnterpriseLLMClient {
  public replanCalls = 0;
  public lastReplanPrompt = '';

  public getStatus() {
    return {
      provider: 'gemini' as const,
      model: 'gemini-4-hydrogen (runtime-test-harness)',
      configured: true,
      privateMode: false,
      message: 'Agent Execution Runtime 自动化测试模型已就绪',
    };
  }

  public async generateJson<T>(options: LLMCallOptions): Promise<LLMCallResult<T>> {
    const sys = options.systemInstruction;
    const today = todayIso();

    if (sys.includes('智能重规划')) {
      this.replanCalls += 1;
      this.lastReplanPrompt = options.userPrompt;
      return {
        model: 'gemini-4-hydrogen-replan',
        provider: 'gemini',
        latencyMs: 9,
        data: {
          planSummary: '基于真实失败错误码动态重规划：改用受控内部依赖审计与交付物核验工具完成恢复',
          nodes: [
            {
              id: 'REPLAN-1',
              title: '受控依赖链路重新核验',
              objective: '重新检查任务依赖与阻塞项状态',
              inputs: 'WorkItem 实时上下文',
              expectedOutputs: '结构化依赖核验结果',
              acceptanceCriteria: '无阻塞异常并产出证据',
              executionMode: 'serial',
              prerequisites: [],
              startDate: today,
              dueDate: shiftDate(2),
              isHighRisk: false,
              toolName: 'db.dependency.audit',
              toolInput: { checkMode: 'post_failure_recovery' },
            },
            {
              id: 'REPLAN-2',
              title: '生成恢复态验收交付物',
              objective: '汇总真实执行证据并归档交付物',
              inputs: 'REPLAN-1 输出结果',
              expectedOutputs: '结构化交付产物 Evidence',
              acceptanceCriteria: '证据写入 SQLite 可追溯',
              executionMode: 'serial',
              prerequisites: ['REPLAN-1'],
              startDate: today,
              dueDate: shiftDate(2),
              isHighRisk: false,
              toolName: 'db.deliverable.generate',
              toolInput: { template: 'recovery_summary' },
            },
          ],
        } as unknown as T,
      };
    }

    if (sys.includes('执行摘要生成器')) {
      return {
        model: 'gemini-4-hydrogen-summary',
        provider: 'gemini',
        latencyMs: 7,
        data: {
          resultSummary: '全部授权白名单工具步骤已真实执行并写入结构化证据，待人类终审验收。',
          deliverableArtifacts: [
            {
              id: 'art-runtime-1',
              title: '结构化工具执行与证据链汇总报告',
              format: 'JSON / Evidence',
              summary: '基于真实 SQLite 工具调用记录与证据 ID 汇总生成。',
            },
          ],
        } as unknown as T,
      };
    }

    return {
      model: 'gemini-4-hydrogen-plan',
      provider: 'gemini',
      latencyMs: 10,
      data: {
        planSummary: '真实白名单工具驱动的串行+并行+条件分支 DAG 计划',
        nodes: [
          {
            id: 'N1',
            title: '采集任务上下文快照',
            objective: '从数据库读取任务与项目实时数据',
            inputs: 'WorkItem ID',
            expectedOutputs: '结构化任务快照',
            acceptanceCriteria: '包含真实项目与责任人字段',
            executionMode: 'serial',
            prerequisites: [],
            startDate: today,
            dueDate: shiftDate(1),
            isHighRisk: false,
            toolName: 'db.workitem.inspect',
            toolInput: { includeSignals: true },
          },
          {
            id: 'N2A',
            title: '并行：依赖链路审计',
            objective: '核验前置阻塞依赖',
            inputs: 'N1 快照',
            expectedOutputs: '阻塞统计结果',
            acceptanceCriteria: '准确输出前置依赖数量',
            executionMode: 'parallel',
            prerequisites: ['N1'],
            startDate: today,
            dueDate: shiftDate(1),
            isHighRisk: false,
            toolName: 'db.dependency.audit',
          },
          {
            id: 'N2B',
            title: '并行：关联信号聚合',
            objective: '聚合任务相关现场信号',
            inputs: 'N1 快照',
            expectedOutputs: '关联信号清单',
            acceptanceCriteria: '输出真实信号条数',
            executionMode: 'parallel',
            prerequisites: ['N1'],
            startDate: today,
            dueDate: shiftDate(1),
            isHighRisk: false,
            toolName: 'db.signal.correlate',
          },
          {
            id: 'N3-SKIP',
            title: '条件分支（假）：仅当不存在的优先级 P9 时触发',
            objective: '验证条件不满足时真实跳过',
            inputs: 'WorkItem 优先级',
            expectedOutputs: '跳过记录',
            acceptanceCriteria: '状态置为已跳过',
            executionMode: 'conditional',
            conditionExpr: 'workItem.priority == P9',
            prerequisites: ['N2A', 'N2B'],
            startDate: today,
            dueDate: shiftDate(2),
            isHighRisk: false,
            toolName: 'db.workitem.inspect',
          },
          {
            id: 'N4-RUN',
            title: '条件分支（真）：生成结构化验收交付物',
            objective: '在 N2A/N2B 均成功时写入交付产物',
            inputs: 'N2A + N2B 真实输出',
            expectedOutputs: '结构化 Evidence',
            acceptanceCriteria: '生成真实 Evidence 记录',
            executionMode: 'conditional',
            conditionExpr: 'steps.N2A.ok == true && steps.N2B.ok == true',
            prerequisites: ['N2A', 'N2B'],
            startDate: today,
            dueDate: shiftDate(2),
            isHighRisk: false,
            toolName: 'db.deliverable.generate',
          },
        ],
        proposedSubtasks: ['采集任务上下文快照', '依赖链路审计', '关联信号聚合', '生成结构化验收交付物'],
      } as unknown as T,
    };
  }
}

async function createHttpHarness(options?: { dbPath?: string; llmClient?: EnterpriseLLMClient }) {
  const ctx = createHAFlowApp({
    dbPath: options?.dbPath || ':memory:',
    llmClient: options?.llmClient || new RuntimeTestLLMClient(),
  });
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
    assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.data)}`);
    assert.ok(res.data.token);
    return res.data.token as string;
  }

  async function close() {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.db.close();
  }

  return { ctx, api, loginAs, close };
}

describe('Genuine Autonomous Agent Execution Runtime', () => {
  let harness: Awaited<ReturnType<typeof createHttpHarness>>;
  let llm: RuntimeTestLLMClient;
  let execToken: string;
  let leadToken: string;
  let memberToken: string;

  before(async () => {
    llm = new RuntimeTestLLMClient();
    harness = await createHttpHarness({ llmClient: llm });
    execToken = await harness.loginAs('shen.mz@xinghai.cn'); // EXECUTIVE
    leadToken = await harness.loginAs('lin.zy@xinghai.cn'); // DEPT_LEAD (dept-prod)
    memberToken = await harness.loginAs('he.sm@xinghai.cn'); // MEMBER (dept-prod)
  });

  after(async () => {
    await harness.close();
  });

  it('1. executes whitelisted tools in serial/parallel/conditional DAG with real outputs, invocations, and SQLite evidence', async () => {
    const toolsRes = await harness.api('GET', '/executions/tools', undefined, leadToken);
    assert.equal(toolsRes.status, 200);
    const tools = toolsRes.data.tools as ToolAdapterSummary[];
    assert.ok(tools.length >= 7);
    assert.ok(tools.some((t) => t.name === 'db.workitem.inspect'));
    assert.ok(tools.some((t) => t.name === 'connector.writeback' && t.riskLevel === 'high'));

    const planRes = await harness.api('POST', '/workitems/WI-1001/plan', {}, leadToken);
    assert.equal(planRes.status, 200);
    assert.equal(planRes.data.planNodes.length, 5);

    const startRes = await harness.api(
      'POST',
      '/executions/start',
      { workItemId: 'WI-1001', agentId: 'agt-exec', plan: planRes.data },
      leadToken
    );
    assert.equal(startRes.status, 201);
    let exec = startRes.data as Execution;
    assert.equal(exec.status, '执行中');

    // Step 1: N1 (serial)
    const adv1 = await harness.api('POST', `/executions/${exec.id}/advance`, {}, leadToken);
    assert.equal(adv1.status, 200);
    exec = adv1.data as Execution;
    const n1 = exec.steps.find((s) => s.planNodeId === 'N1')!;
    assert.equal(n1.status, '已完成');
    assert.equal(n1.toolName, 'db.workitem.inspect');
    assert.ok(n1.evidenceId, 'Completed step must produce a real SQLite Evidence ID');
    assert.equal((n1.toolOutput as Record<string, unknown>)?.workItemId, 'WI-1001');
    assert.ok(n1.durationMs >= 0 && n1.durationMs !== 850, 'Duration must be real measured timing, not hardcoded 850ms');

    // Step 2: N2A + N2B (parallel batch in a single advance)
    const adv2 = await harness.api('POST', `/executions/${exec.id}/advance`, {}, leadToken);
    assert.equal(adv2.status, 200);
    exec = adv2.data as Execution;
    const n2a = exec.steps.find((s) => s.planNodeId === 'N2A')!;
    const n2b = exec.steps.find((s) => s.planNodeId === 'N2B')!;
    assert.equal(n2a.status, '已完成');
    assert.equal(n2b.status, '已完成');
    assert.ok(n2a.evidenceId && n2b.evidenceId);

    // Step 3: N3-SKIP (false condition -> skipped)
    const adv3 = await harness.api('POST', `/executions/${exec.id}/advance`, {}, leadToken);
    assert.equal(adv3.status, 200);
    exec = adv3.data as Execution;
    const n3 = exec.steps.find((s) => s.planNodeId === 'N3-SKIP')!;
    assert.equal(n3.status, '已跳过');

    // Step 4: N4-RUN (true condition -> executes real deliverable tool -> execution enters 待验收)
    const adv4 = await harness.api('POST', `/executions/${exec.id}/advance`, {}, leadToken);
    assert.equal(adv4.status, 200);
    exec = adv4.data as Execution;
    const n4 = exec.steps.find((s) => s.planNodeId === 'N4-RUN')!;
    assert.equal(n4.status, '已完成');
    assert.ok(n4.evidenceId);
    assert.equal(exec.status, '待验收');
    assert.equal(exec.progressPercent, 100);

    // Verify persisted step invocation audit trail & real SQLite evidence records
    const invRes = await harness.api('GET', `/executions/${exec.id}/invocations`, undefined, leadToken);
    assert.equal(invRes.status, 200);
    const invocations = invRes.data.invocations as ExecutionStepInvocation[];
    assert.equal(invocations.length, 4, 'Exactly 4 real tool invocations (1 skipped step did not invoke a tool)');
    for (const inv of invocations) {
      assert.equal(inv.status, 'succeeded');
      assert.ok(inv.evidenceId);
      const ev = harness.ctx.db.getEvidence().find((e) => e.id === inv.evidenceId);
      assert.ok(ev, `Evidence ${inv.evidenceId} must exist in SQLite`);
    }
  });

  it('2. marks execution as 等待执行器 when tool adapter or external connector is unconfigured (never fakes success)', async () => {
    const today = todayIso();
    // 2a. Unregistered custom tool adapter -> must enter 等待执行器, then succeed once real adapter is registered
    const startRes = await harness.api(
      'POST',
      '/executions/start',
      {
        workItemId: 'WI-1005',
        agentId: 'agt-exec',
        plan: {
          planSummary: '测试未注册执行器如实挂起并在注册后真实执行',
          planNodes: [
            {
              id: 'EXT-1',
              title: '调用尚未配置的 SAP 凭证过账执行器',
              objective: '向外部 SAP 执行器发送凭证过账请求',
              inputs: '结算单编号',
              expectedOutputs: '外部凭证回执',
              acceptanceCriteria: '返回真实回执号',
              executionMode: 'serial',
              prerequisites: [],
              startDate: today,
              dueDate: shiftDate(2),
              isHighRisk: false,
              toolName: 'erp.sap.post_journal',
              toolInput: { voucherNo: 'JV-2026-0091' },
            },
          ],
          proposedSubtasks: ['调用尚未配置的 SAP 凭证过账执行器'],
        },
      },
      leadToken
    );
    assert.equal(startRes.status, 201);
    const execId = startRes.data.id as string;

    const advWait = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(advWait.status, 200);
    assert.equal(advWait.data.status, '等待执行器');
    assert.equal(advWait.data.steps[0].status, '等待执行器');
    assert.equal(advWait.data.steps[0].errorCode, 'EXECUTOR_NOT_CONFIGURED');

    // Advancing while in 等待执行器 must be rejected
    const advBlocked = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(advBlocked.status, 400);

    // Register a real authorized adapter, resume, and advance -> succeeds honestly with real output & evidence
    harness.ctx.runtime.registerToolAdapter({
      name: 'erp.sap.post_journal',
      displayName: 'SAP 凭证过账',
      description: 'SAP 财务凭证过账受控适配器（测试注册）',
      riskLevel: 'standard',
      requiredPermissions: ['agent:execute_standard'],
      requiresExternalConnector: false,
      defaultTimeoutMs: 5000,
      execute: async (ctx) => ({
        status: 'succeeded',
        summary: `SAP 凭证 ${String(ctx.input.voucherNo)} 已真实过账`,
        output: { posted: true, sapDocNo: 'SAP-DOC-88421', voucherNo: ctx.input.voucherNo },
      }),
    });

    const resumeRes = await harness.api('POST', `/executions/${execId}/resume`, { note: '已注册 SAP 执行器' }, leadToken);
    assert.equal(resumeRes.status, 200);
    assert.equal(resumeRes.data.status, '执行中');

    const advDone = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(advDone.status, 200);
    assert.equal(advDone.data.status, '待验收');
    assert.equal(advDone.data.steps[0].status, '已完成');
    assert.equal(advDone.data.steps[0].toolOutput.sapDocNo, 'SAP-DOC-88421');
    assert.ok(advDone.data.steps[0].evidenceId);

    harness.ctx.runtime.unregisterToolAdapter('erp.sap.post_journal');

    // 2b. Built-in high-risk connector.writeback without configured real endpoint -> after approval, must enter 等待执行器
    const wbStart = await harness.api(
      'POST',
      '/executions/start',
      {
        workItemId: 'WI-1005',
        agentId: 'agt-exec',
        plan: {
          planSummary: '测试未配置外部连接器时 connector.writeback 不得伪造成功',
          planNodes: [
            {
              id: 'WB-1',
              title: '回写未配置外部连接器的飞书任务状态',
              objective: '回写外部系统状态',
              inputs: 'connectorId=src-feishu',
              expectedOutputs: '外部回执',
              acceptanceCriteria: '外部确认 delivered=true',
              executionMode: 'serial',
              prerequisites: [],
              startDate: today,
              dueDate: shiftDate(2),
              isHighRisk: true,
              requiresApproval: true,
              toolName: 'connector.writeback',
              toolInput: { connectorId: 'src-feishu', payload: { status: 'in_progress' } },
            },
          ],
          proposedSubtasks: ['回写未配置外部连接器的飞书任务状态'],
        },
      },
      execToken
    );
    assert.equal(wbStart.status, 201);
    const wbExecId = wbStart.data.id as string;

    // First advance pauses at high-risk approval gate
    const wbGate = await harness.api('POST', `/executions/${wbExecId}/advance`, {}, execToken);
    assert.equal(wbGate.status, 200);
    assert.equal(wbGate.data.status, '待审批');
    const wbStepId = wbGate.data.steps[0].id as string;

    // Approve high-risk step as EXECUTIVE
    const wbApprove = await harness.api(
      'POST',
      `/executions/${wbExecId}/steps/${wbStepId}/approve`,
      { approved: true, comment: '允许测试外部连接器状态' },
      execToken
    );
    assert.equal(wbApprove.status, 200);
    assert.equal(wbApprove.data.status, '执行中');

    // Advance runs connector.writeback -> external env/endpoint not configured -> 等待执行器 (NEVER 已完成!)
    const wbAdv = await harness.api('POST', `/executions/${wbExecId}/advance`, {}, execToken);
    assert.equal(wbAdv.status, 200);
    assert.equal(wbAdv.data.status, '等待执行器');
    assert.equal(wbAdv.data.steps[0].status, '等待执行器');
    assert.notEqual(wbAdv.data.steps[0].status, '已完成');
  });

  it('3. blocks arbitrary shell/command tools and enforces RBAC tool permission checks', async () => {
    const today = todayIso();
    // 3a. Forbidden arbitrary command tool (`shell.exec`) must be blocked and audited
    const shellStart = await harness.api(
      'POST',
      '/executions/start',
      {
        workItemId: 'WI-1005',
        agentId: 'agt-exec',
        plan: {
          planSummary: '测试拦截任意命令执行工具',
          planNodes: [
            {
              id: 'BAD-1',
              title: '尝试执行任意 Shell 命令',
              objective: '非法命令测试',
              inputs: 'rm -rf /tmp/x',
              expectedOutputs: '应被强拦截',
              acceptanceCriteria: '返回 FORBIDDEN_ARBITRARY_COMMAND',
              executionMode: 'serial',
              prerequisites: [],
              startDate: today,
              dueDate: shiftDate(1),
              isHighRisk: false,
              toolName: 'shell.exec',
              toolInput: { cmd: 'whoami' },
            },
          ],
          proposedSubtasks: ['尝试执行任意 Shell 命令'],
        },
      },
      leadToken
    );
    assert.equal(shellStart.status, 201);
    const shellAdv = await harness.api('POST', `/executions/${shellStart.data.id}/advance`, {}, leadToken);
    assert.equal(shellAdv.status, 200);
    assert.equal(shellAdv.data.status, '失败');
    assert.equal(shellAdv.data.steps[0].status, '失败');
    assert.equal(shellAdv.data.steps[0].errorCode, 'FORBIDDEN_ARBITRARY_COMMAND');

    // 3b. Tool requiring `connector:manage` executed by DEPT_LEAD (who lacks `connector:manage`) -> TOOL_PERMISSION_DENIED
    harness.ctx.runtime.registerToolAdapter({
      name: 'admin.connector.rotate_secret',
      displayName: '连接器密钥轮换',
      description: '仅限连接器管理员调用的密钥轮换工具',
      riskLevel: 'standard',
      requiredPermissions: ['connector:manage'],
      requiresExternalConnector: false,
      defaultTimeoutMs: 3000,
      execute: async () => ({ status: 'succeeded', summary: 'rotated', output: { ok: true } }),
    });

    const permStart = await harness.api(
      'POST',
      '/executions/start',
      {
        workItemId: 'WI-1005',
        agentId: 'agt-exec',
        plan: {
          planSummary: '测试工具级 RBAC 权限校验',
          planNodes: [
            {
              id: 'PERM-1',
              title: '调用需要 connector:manage 权限的工具',
              objective: '权限校验测试',
              inputs: '{}',
              expectedOutputs: '越权拦截',
              acceptanceCriteria: '返回 TOOL_PERMISSION_DENIED',
              executionMode: 'serial',
              prerequisites: [],
              startDate: today,
              dueDate: shiftDate(1),
              isHighRisk: false,
              toolName: 'admin.connector.rotate_secret',
            },
          ],
          proposedSubtasks: ['调用需要 connector:manage 权限的工具'],
        },
      },
      leadToken
    );
    assert.equal(permStart.status, 201);
    const permAdv = await harness.api('POST', `/executions/${permStart.data.id}/advance`, {}, leadToken);
    assert.equal(permAdv.status, 200);
    assert.equal(permAdv.data.status, '失败');
    assert.equal(permAdv.data.steps[0].errorCode, 'TOOL_PERMISSION_DENIED');

    harness.ctx.runtime.unregisterToolAdapter('admin.connector.rotate_secret');
  });

  it('4. enforces high-risk step approval gate (403 for MEMBER, approve unblocks, reject fails & blocks)', async () => {
    const today = todayIso();
    // Register a safe high-risk adapter so we can verify real execution after approval
    harness.ctx.runtime.registerToolAdapter({
      name: 'db.high_risk.audit_commit',
      displayName: '高风险归档提交',
      description: '高风险数据归档提交适配器',
      riskLevel: 'high',
      requiredPermissions: ['agent:execute_high_risk'],
      requiresExternalConnector: false,
      defaultTimeoutMs: 5000,
      execute: async (ctx) => ({
        status: 'succeeded',
        summary: `高风险归档已真实提交（任务 ${ctx.workItem.id}）`,
        output: { committed: true, workItemId: ctx.workItem.id },
      }),
    });

    const startRes = await harness.api(
      'POST',
      '/executions/start',
      {
        workItemId: 'WI-1005',
        agentId: 'agt-exec',
        plan: {
          planSummary: '验证高风险步骤强制审批门禁',
          planNodes: [
            {
              id: 'HR-1',
              title: '高风险数据归档提交',
              objective: '执行需要人工审批的高风险归档',
              inputs: 'WI-1005',
              expectedOutputs: '归档回执',
              acceptanceCriteria: '先审批后执行',
              executionMode: 'serial',
              prerequisites: [],
              startDate: today,
              dueDate: shiftDate(2),
              isHighRisk: true,
              requiresApproval: true,
              toolName: 'db.high_risk.audit_commit',
            },
          ],
          proposedSubtasks: ['高风险数据归档提交'],
        },
      },
      leadToken
    );
    assert.equal(startRes.status, 201);
    const execId = startRes.data.id as string;

    // Advance triggers high-risk approval suspension
    const gateRes = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(gateRes.status, 200);
    assert.equal(gateRes.data.status, '待审批');
    const step = gateRes.data.steps[0];
    assert.equal(step.status, '待审批');
    assert.ok(step.approvalId);

    // Advancing while awaiting approval must fail (400)
    const blockedAdv = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(blockedAdv.status, 400);

    // MEMBER attempting to approve high-risk step must receive 403
    const memberApprove = await harness.api(
      'POST',
      `/executions/${execId}/steps/${step.id}/approve`,
      { approved: true },
      memberToken
    );
    assert.equal(memberApprove.status, 403);

    // DEPT_LEAD approves high-risk step -> transitions back to 执行中
    const leadApprove = await harness.api(
      'POST',
      `/executions/${execId}/steps/${step.id}/approve`,
      { approved: true, comment: '负责人复核影响范围可控，批准执行' },
      leadToken
    );
    assert.equal(leadApprove.status, 200);
    assert.equal(leadApprove.data.status, '执行中');
    assert.equal(leadApprove.data.steps[0].approvalStatus, 'approved');

    // Now advance executes the real adapter and succeeds!
    const runRes = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(runRes.status, 200);
    assert.equal(runRes.data.status, '待验收');
    assert.equal(runRes.data.steps[0].status, '已完成');
    assert.equal(runRes.data.steps[0].toolOutput.committed, true);

    // Also test rejection path -> step fails with HIGH_RISK_APPROVAL_REJECTED
    const rejStart = await harness.api(
      'POST',
      '/executions/start',
      {
        workItemId: 'WI-1005',
        agentId: 'agt-exec',
        plan: {
          planSummary: '验证高风险审批驳回路径',
          planNodes: [
            {
              id: 'HR-REJ',
              title: '待驳回高风险操作',
              objective: '验证审批驳回',
              inputs: 'WI-1005',
              expectedOutputs: '驳回记录',
              acceptanceCriteria: '被驳回后不执行工具',
              executionMode: 'serial',
              prerequisites: [],
              startDate: today,
              dueDate: shiftDate(2),
              isHighRisk: true,
              requiresApproval: true,
              toolName: 'db.high_risk.audit_commit',
            },
          ],
          proposedSubtasks: ['待驳回高风险操作'],
        },
      },
      leadToken
    );
    const rejGate = await harness.api('POST', `/executions/${rejStart.data.id}/advance`, {}, leadToken);
    assert.equal(rejGate.data.status, '待审批');
    const rejResp = await harness.api(
      'POST',
      `/executions/${rejStart.data.id}/steps/${rejGate.data.steps[0].id}/approve`,
      { approved: false, comment: '风险未消除，驳回执行' },
      leadToken
    );
    assert.equal(rejResp.status, 200);
    assert.equal(rejResp.data.status, '失败');
    assert.equal(rejResp.data.steps[0].errorCode, 'HIGH_RISK_APPROVAL_REJECTED');

    harness.ctx.runtime.unregisterToolAdapter('db.high_risk.audit_commit');
  });

  it('5. handles real timeout, error preservation, pause/resume, retry, LLM dynamic replanning, and human takeover', async () => {
    const today = todayIso();
    let slowAttempts = 0;
    harness.ctx.runtime.registerToolAdapter({
      name: 'test.slow_adapter',
      displayName: '超时测试适配器',
      description: '用于验证真实超时中断与重试的适配器',
      riskLevel: 'standard',
      requiredPermissions: ['agent:execute_standard'],
      requiresExternalConnector: false,
      defaultTimeoutMs: 80,
      execute: async (ctx) => {
        slowAttempts += 1;
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, 300);
          ctx.signal.addEventListener('abort', () => {
            clearTimeout(t);
            reject(new Error('aborted by timeout signal'));
          });
        });
        return { status: 'succeeded', summary: 'should not finish before timeout', output: { ok: true } };
      },
    });

    const startRes = await harness.api(
      'POST',
      '/executions/start',
      {
        workItemId: 'WI-1005',
        agentId: 'agt-exec',
        plan: {
          planSummary: '测试超时中断、暂停恢复、重试、动态重规划与人工接管',
          planNodes: [
            {
              id: 'T1',
              title: '触发真实超时的慢查询步骤',
              objective: '验证 AbortController 超时保护',
              inputs: 'timeoutMs=80',
              expectedOutputs: '超时错误码',
              acceptanceCriteria: '超时必须中断并保留错误信息',
              executionMode: 'serial',
              prerequisites: [],
              startDate: today,
              dueDate: shiftDate(2),
              isHighRisk: false,
              toolName: 'test.slow_adapter',
              timeoutMs: 80,
            },
          ],
          proposedSubtasks: ['触发真实超时的慢查询步骤'],
        },
      },
      leadToken
    );
    assert.equal(startRes.status, 201);
    const execId = startRes.data.id as string;

    // Pause -> advance rejected -> resume
    const pauseRes = await harness.api('POST', `/executions/${execId}/pause`, { note: '先暂停检查参数' }, leadToken);
    assert.equal(pauseRes.status, 200);
    assert.equal(pauseRes.data.status, '已暂停');
    const pausedAdv = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(pausedAdv.status, 400);
    const resumeRes = await harness.api('POST', `/executions/${execId}/resume`, { note: '检查完成继续执行' }, leadToken);
    assert.equal(resumeRes.status, 200);
    assert.equal(resumeRes.data.status, '执行中');

    // Advance triggers real timeout (~80ms)
    const timeoutAdv = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(timeoutAdv.status, 200);
    assert.equal(timeoutAdv.data.status, '失败');
    assert.equal(timeoutAdv.data.steps[0].status, '失败');
    assert.equal(timeoutAdv.data.steps[0].errorCode, 'EXECUTION_TIMEOUT');
    assert.ok(timeoutAdv.data.failureReason.includes('EXECUTION_TIMEOUT'));
    assert.ok(slowAttempts >= 1);

    // Retry puts failed step back to 待执行
    const retryRes = await harness.api('POST', `/executions/${execId}/retry`, {}, leadToken);
    assert.equal(retryRes.status, 200);
    assert.equal(retryRes.data.status, '执行中');
    assert.equal(retryRes.data.retryCount, 1);
    assert.equal(retryRes.data.steps[0].status, '待执行');

    // Trigger timeout again, then invoke LLM dynamic replanning -> replaces failing path with safe whitelisted tools
    await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    const replanRes = await harness.api('POST', `/executions/${execId}/replan`, {}, leadToken);
    assert.equal(replanRes.status, 200);
    assert.equal(replanRes.data.status, '执行中');
    assert.equal(replanRes.data.replanCount, 1);
    assert.ok(llm.replanCalls >= 1);
    assert.ok(llm.lastReplanPrompt.includes('EXECUTION_TIMEOUT'), 'Replan prompt must pass real error code to LLM');

    // Advance step 1 of replanned DAG -> succeeds!
    const repAdv1 = await harness.api('POST', `/executions/${execId}/advance`, {}, leadToken);
    assert.equal(repAdv1.status, 200);
    assert.equal(repAdv1.data.steps[0].status, '已完成');

    // Test human takeover on remaining steps
    const takeoverRes = await harness.api(
      'POST',
      `/executions/${execId}/takeover`,
      { newHumanUserId: 'usr-lin', note: '剩余验收工作由负责人人工接管' },
      leadToken
    );
    assert.equal(takeoverRes.status, 200);
    assert.equal(takeoverRes.data.status, '已人工接管');

    harness.ctx.runtime.unregisterToolAdapter('test.slow_adapter');
  });

  it('6. persists execution state to SQLite and recovers in-flight executions cleanly after service restart', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-runtime-restart-'));
    const dbFile = path.join(tmpDir, 'runtime_persist.sqlite');
    const today = todayIso();

    let persistedExecId = '';
    let step1EvidenceId = '';

    // Boot #1: start execution, complete step 1, then simulate mid-flight process crash during step 2
    const boot1 = await createHttpHarness({ dbPath: dbFile, llmClient: new RuntimeTestLLMClient() });
    try {
      const token1 = await boot1.loginAs('lin.zy@xinghai.cn');
      const startRes = await boot1.api(
        'POST',
        '/executions/start',
        {
          workItemId: 'WI-1005',
          agentId: 'agt-exec',
          plan: {
            planSummary: '验证 SQLite 持久化与服务重启自动恢复',
            planNodes: [
              {
                id: 'P1',
                title: '持久化步骤 1：任务快照检查',
                objective: '检查任务状态',
                inputs: 'WI-1005',
                expectedOutputs: '快照证据',
                acceptanceCriteria: '生成证据',
                executionMode: 'serial',
                prerequisites: [],
                startDate: today,
                dueDate: shiftDate(2),
                isHighRisk: false,
                toolName: 'db.workitem.inspect',
              },
              {
                id: 'P2',
                title: '持久化步骤 2：生成最终交付物',
                objective: '生成验收交付物',
                inputs: 'P1 快照',
                expectedOutputs: '交付产物证据',
                acceptanceCriteria: '重启后可恢复并完成',
                executionMode: 'serial',
                prerequisites: ['P1'],
                startDate: today,
                dueDate: shiftDate(2),
                isHighRisk: false,
                toolName: 'db.deliverable.generate',
              },
            ],
            proposedSubtasks: ['任务快照检查', '生成最终交付物'],
          },
        },
        token1
      );
      assert.equal(startRes.status, 201);
      persistedExecId = startRes.data.id as string;

      // Complete P1
      const adv1 = await boot1.api('POST', `/executions/${persistedExecId}/advance`, {}, token1);
      assert.equal(adv1.status, 200);
      assert.equal(adv1.data.steps[0].status, '已完成');
      step1EvidenceId = adv1.data.steps[0].evidenceId as string;
      assert.ok(step1EvidenceId);

      // Simulate unexpected process crash right after P2 was marked in-flight
      const rawExec = boot1.ctx.db.getExecutions().find((e) => e.id === persistedExecId)!;
      const crashedExec: Execution = {
        ...rawExec,
        steps: rawExec.steps.map((s, idx) => (idx === 1 ? { ...s, status: '执行中' } : s)),
        runtimeState: {
          ...(rawExec.runtimeState || {}),
          inFlightStepIds: [rawExec.steps[1].id],
        },
      };
      boot1.ctx.db.upsertExecution(crashedExec);
    } finally {
      await boot1.close();
    }

    // Boot #2: fresh server instance opening the SAME SQLite database file (simulates full service restart)
    const boot2 = await createHttpHarness({ dbPath: dbFile, llmClient: new RuntimeTestLLMClient() });
    try {
      const token2 = await boot2.loginAs('lin.zy@xinghai.cn');
      const recRes = await boot2.api('GET', `/executions/${persistedExecId}`, undefined, token2);
      assert.equal(recRes.status, 200);
      const recovered = recRes.data as Execution;

      assert.equal(recovered.status, '执行中');
      assert.equal(recovered.recoveredCount, 1, 'Startup recovery must increment recoveredCount');
      assert.equal(recovered.steps[0].status, '已完成', 'Step 1 completed state must survive restart');
      assert.equal(recovered.steps[0].evidenceId, step1EvidenceId, 'Step 1 evidenceId must survive restart');
      assert.equal(recovered.steps[1].status, '待执行', 'Interrupted in-flight step 2 must reset to 待执行');

      // Continue advancing step 2 on the restarted service -> completes cleanly!
      const adv2 = await boot2.api('POST', `/executions/${persistedExecId}/advance`, {}, token2);
      assert.equal(adv2.status, 200);
      assert.equal(adv2.data.status, '待验收');
      assert.equal(adv2.data.steps[1].status, '已完成');
      assert.ok(adv2.data.steps[1].evidenceId);

      // Both tool invocations are persisted across restart
      const invRes = await boot2.api('GET', `/executions/${persistedExecId}/invocations`, undefined, token2);
      assert.equal(invRes.status, 200);
      assert.equal(invRes.data.invocations.length, 2);
    } finally {
      await boot2.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
