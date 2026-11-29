import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { EnterpriseLLMClient, LLMCallOptions, LLMCallResult } from '../server/llm/llmClient';
import { shiftDate, todayIso } from '../server/db/seedBootstrap';

async function apiReq(
  baseUrl: string,
  method: string,
  path: string,
  token?: string,
  body?: unknown,
  extraHeaders?: Record<string, string>
): Promise<{ status: number; data: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(extraHeaders || {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

class StubRbacLLMClient extends EnterpriseLLMClient {
  public getStatus() {
    return {
      provider: 'gemini' as const,
      model: 'stub-rbac-model',
      configured: true,
      privateMode: true,
      message: 'Test LLM stub',
    };
  }

  public async generateJson<T>(options: LLMCallOptions): Promise<LLMCallResult<T>> {
    const today = todayIso();
    if (options.systemInstruction.includes('个人工作总结')) {
      return {
        model: 'stub-rbac-model',
        provider: 'gemini',
        latencyMs: 5,
        data: {
          summaryText: '阶段性工作复盘与价值摘要（由测试 LLM 生成，基于授权数据）。',
          valueLedger: [
            {
              category: '核心交付',
              description: '完成授权范围内的阶段性任务推进',
              impact: '按期保障业务闭环',
            },
          ],
          highlights: ['按期交付核心工作项'],
          bottlenecks: ['暂无阻塞'],
          nextFocus: ['推进下一阶段验收'],
        } as unknown as T,
      };
    }

    return {
      model: 'stub-rbac-model',
      provider: 'gemini',
      latencyMs: 5,
      data: {
        planSummary: '测试执行计划',
        nodes: [
          {
            id: 'N-1',
            title: '节点 1：核验输入与前置条件',
            objective: '核验任务输入与依赖数据',
            inputs: '任务工单与依赖快照',
            expectedOutputs: '校验报告',
            assigneeType: 'agent',
            assigneeId: 'agt-exec',
            startDate: today,
            dueDate: shiftDate(2),
            prerequisites: [],
            acceptanceCriteria: '核验项 100% 通过',
            executionMode: 'serial',
            isHighRisk: false,
          },
          {
            id: 'N-2',
            title: '节点 2：生成汇总交付物',
            objective: '汇总节点 1 结果并形成验收件',
            inputs: '校验报告',
            expectedOutputs: '交付摘要',
            assigneeType: 'agent',
            assigneeId: 'agt-exec',
            startDate: today,
            dueDate: shiftDate(3),
            prerequisites: ['N-1'],
            acceptanceCriteria: '交付物完整可验收',
            executionMode: 'serial',
            isHighRisk: false,
          },
        ],
        proposedSubtasks: ['子任务 A'],
      } as unknown as T,
    };
  }
}

describe('RBAC & Data-Permission Isolation (All 4 Roles × 12 Resources × Object-Level Checks)', () => {
  let server: http.Server;
  let baseUrl = '';
  let execToken = ''; // usr-shen (EXECUTIVE, dept-exec)
  let salesLeadToken = ''; // usr-zhou (DEPT_LEAD, dept-sales)
  let prodLeadToken = ''; // usr-lin (DEPT_LEAD, dept-prod)
  let integrationToken = ''; // usr-zhao (INTEGRATION_ADMIN, dept-rd)
  let prodMemberToken = ''; // usr-he (MEMBER, dept-prod)

  let salesExecId = '';
  let prodExecId = '';
  let salesRiskId = '';
  let prodRiskId = '';

  const testPwd = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

  before(async () => {
    const haflow = createHAFlowApp({
      dbPath: ':memory:',
      llmClient: new StubRbacLLMClient(),
    });
    server = http.createServer(haflow.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind RBAC test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const loginAs = async (userId: string) => {
      const res = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, { userId, password: testPwd });
      assert.equal(res.status, 200, `Login failed for ${userId}`);
      return String(res.data.token);
    };

    execToken = await loginAs('usr-shen');
    salesLeadToken = await loginAs('usr-zhou');
    prodLeadToken = await loginAs('usr-lin');
    integrationToken = await loginAs('usr-zhao');
    prodMemberToken = await loginAs('usr-he');

    // Prepare 1 active execution in dept-sales (WI-1009) and 1 in dept-prod (WI-1001) for control tests
    const salesPlan = await apiReq(baseUrl, 'POST', '/api/workitems/WI-1009/plan', salesLeadToken);
    assert.equal(salesPlan.status, 200);
    const salesExec = await apiReq(baseUrl, 'POST', '/api/executions/start', salesLeadToken, {
      workItemId: 'WI-1009',
      agentId: 'agt-exec',
      plan: salesPlan.data,
    });
    assert.equal(salesExec.status, 201);
    salesExecId = String(salesExec.data.id);

    const prodPlan = await apiReq(baseUrl, 'POST', '/api/workitems/WI-1001/plan', prodLeadToken);
    assert.equal(prodPlan.status, 200);
    const prodExec = await apiReq(baseUrl, 'POST', '/api/executions/start', prodLeadToken, {
      workItemId: 'WI-1001',
      agentId: 'agt-exec',
      plan: prodPlan.data,
    });
    assert.equal(prodExec.status, 201);
    prodExecId = String(prodExec.data.id);

    // Trigger risk scan as EXECUTIVE to ensure risks exist across departments
    await apiReq(baseUrl, 'POST', '/api/risks/scan', execToken, { autoRemind: false });
    const execBoot = await apiReq(baseUrl, 'GET', '/api/bootstrap', execToken);
    const allWorkItems = execBoot.data.workItems as Array<{ id: string; departmentId: string }>;
    const allRisks = execBoot.data.riskAlerts as Array<{ id: string; workItemId: string }>;
    const wiDept = new Map(allWorkItems.map((w) => [w.id, w.departmentId]));

    // Ensure a sales risk exists by failing salesExec briefly or picking existing risk
    const existingSalesRisk = allRisks.find((r) => wiDept.get(r.workItemId) === 'dept-sales');
    if (existingSalesRisk) {
      salesRiskId = existingSalesRisk.id;
    } else {
      await apiReq(baseUrl, 'POST', `/api/executions/${salesExecId}/fail`, salesLeadToken, {
        reason: '测试注入失败以生成销售部风险',
      });
      const boot2 = await apiReq(baseUrl, 'GET', '/api/bootstrap', execToken);
      const risks2 = boot2.data.riskAlerts as Array<{ id: string; workItemId: string }>;
      salesRiskId = risks2.find((r) => wiDept.get(r.workItemId) === 'dept-sales')?.id || '';
      await apiReq(baseUrl, 'POST', `/api/executions/${salesExecId}/retry`, salesLeadToken);
    }

    const existingProdRisk = allRisks.find((r) => wiDept.get(r.workItemId) === 'dept-prod');
    if (existingProdRisk) {
      prodRiskId = existingProdRisk.id;
    } else {
      await apiReq(baseUrl, 'POST', `/api/executions/${prodExecId}/fail`, prodLeadToken, {
        reason: '测试注入失败以生成产品部风险',
      });
      const boot3 = await apiReq(baseUrl, 'GET', '/api/bootstrap', execToken);
      const risks3 = boot3.data.riskAlerts as Array<{ id: string; workItemId: string }>;
      prodRiskId = risks3.find((r) => wiDept.get(r.workItemId) === 'dept-prod')?.id || '';
      await apiReq(baseUrl, 'POST', `/api/executions/${prodExecId}/retry`, prodLeadToken);
    }
    assert.ok(salesRiskId, 'Expected a dept-sales risk alert');
    assert.ok(prodRiskId, 'Expected a dept-prod risk alert');
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1. Exposes complete Role × Resource × Action × DataScope policy matrix via /api/auth/rbac-matrix', async () => {
    const res = await apiReq(baseUrl, 'GET', '/api/auth/rbac-matrix', prodMemberToken);
    assert.equal(res.status, 200);
    const matrix = res.data.matrix as Array<{
      roleCode: string;
      dataScope: string;
      resources: Record<string, { actions: string[]; scopeRule: string }>;
    }>;
    assert.equal(matrix.length, 4);
    const roleCodes = matrix.map((m) => m.roleCode).sort();
    assert.deepEqual(roleCodes, ['DEPT_LEAD', 'EXECUTIVE', 'INTEGRATION_ADMIN', 'MEMBER']);

    const expectedResources = [
      'analytics',
      'audit',
      'connector',
      'discovery',
      'execution',
      'organization',
      'project',
      'risk',
      'signal',
      'transaction',
      'workflow',
      'workitem',
    ];
    for (const entry of matrix) {
      assert.deepEqual(Object.keys(entry.resources).sort(), expectedResources);
    }
  });

  it('2. Filters /api/bootstrap strictly by role and department data scope for all 4 roles', async () => {
    // A. MEMBER (usr-he, dept-prod)
    const memberBoot = await apiReq(baseUrl, 'GET', '/api/bootstrap', prodMemberToken);
    assert.equal(memberBoot.status, 200);
    const mWorkItems = memberBoot.data.workItems as Array<{ id: string; departmentId: string }>;
    const mProjects = memberBoot.data.projects as Array<{ id: string; departmentId: string }>;
    const mUsers = memberBoot.data.users as Array<{
      id: string;
      departmentId: string;
      weeklyCapacityPoints: number;
      availableHoursPerWeek?: number;
      historicalOnTimeRate?: number;
      historicalCompletedCount?: number;
    }>;
    const mExecs = memberBoot.data.executions as Array<{ id: string; workItemId: string }>;
    assert.ok(mWorkItems.length > 0);
    assert.ok(
      mWorkItems.every((w) => w.departmentId === 'dept-prod'),
      'MEMBER must only receive own-department workItems in bootstrap'
    );
    assert.ok(
      mProjects.every((p) => p.departmentId === 'dept-prod'),
      'MEMBER must only receive own-department projects in bootstrap'
    );
    assert.ok(
      mUsers.every((u) => u.departmentId === 'dept-prod'),
      'MEMBER must not receive other departments users in bootstrap'
    );
    // Peer performance metrics must be redacted for MEMBER
    const peerLin = mUsers.find((u) => u.id === 'usr-lin');
    assert.ok(peerLin, 'Same-dept colleague should exist for display name');
    assert.equal(peerLin.weeklyCapacityPoints, 0, 'Peer weeklyCapacityPoints must be redacted for MEMBER');
    assert.equal(peerLin.historicalOnTimeRate, undefined, 'Peer historicalOnTimeRate must be redacted for MEMBER');
    assert.equal(peerLin.historicalCompletedCount, undefined, 'Peer historicalCompletedCount must be redacted for MEMBER');
    assert.equal(peerLin.availableHoursPerWeek, undefined, 'Peer availableHoursPerWeek must be redacted for MEMBER');
    assert.ok(!mExecs.some((e) => e.id === salesExecId), 'MEMBER must not see cross-dept executions');
    assert.equal((memberBoot.data.sources as unknown[]).length, 0);
    assert.equal((memberBoot.data.workflows as unknown[]).length, 0);
    assert.equal((memberBoot.data.transactions as unknown[]).length, 0);
    assert.equal((memberBoot.data.events as unknown[]).length, 0);

    // B. DEPT_LEAD (usr-zhou, dept-sales)
    const leadBoot = await apiReq(baseUrl, 'GET', '/api/bootstrap', salesLeadToken);
    assert.equal(leadBoot.status, 200);
    const lWorkItems = leadBoot.data.workItems as Array<{ departmentId: string }>;
    const lProjects = leadBoot.data.projects as Array<{ departmentId: string }>;
    const lUsers = leadBoot.data.users as Array<{ departmentId: string }>;
    const lExecs = leadBoot.data.executions as Array<{ id: string }>;
    assert.ok(lWorkItems.every((w) => w.departmentId === 'dept-sales'));
    assert.ok(lProjects.every((p) => p.departmentId === 'dept-sales'));
    assert.ok(lUsers.every((u) => u.departmentId === 'dept-sales'));
    assert.ok(lExecs.some((e) => e.id === salesExecId));
    assert.ok(!lExecs.some((e) => e.id === prodExecId));
    assert.equal((leadBoot.data.sources as unknown[]).length, 0);
    assert.equal((leadBoot.data.workflows as unknown[]).length, 0);
    assert.equal((leadBoot.data.transactions as unknown[]).length, 0);

    // C. INTEGRATION_ADMIN (usr-zhao, dept-rd)
    const intBoot = await apiReq(baseUrl, 'GET', '/api/bootstrap', integrationToken);
    assert.equal(intBoot.status, 200);
    const iWorkItems = intBoot.data.workItems as Array<{ departmentId: string; ownerId: string }>;
    const iProjects = intBoot.data.projects as Array<{ departmentId: string }>;
    assert.ok(iWorkItems.every((w) => w.departmentId === 'dept-rd' || w.ownerId === 'usr-zhao'));
    assert.ok(iProjects.every((p) => p.departmentId === 'dept-rd'));
    assert.ok((intBoot.data.sources as unknown[]).length > 0, 'INTEGRATION_ADMIN must see connectors');
    assert.ok((intBoot.data.workflows as unknown[]).length > 0, 'INTEGRATION_ADMIN must see workflows');
    assert.equal((intBoot.data.discoveries as unknown[]).length, 0, 'INTEGRATION_ADMIN must not see AI discoveries');

    // D. EXECUTIVE (usr-shen)
    const execBoot = await apiReq(baseUrl, 'GET', '/api/bootstrap', execToken);
    assert.equal(execBoot.status, 200);
    const eDepts = execBoot.data.departments as Array<{ id: string }>;
    const eExecs = execBoot.data.executions as Array<{ id: string }>;
    assert.ok(eDepts.length >= 6, 'EXECUTIVE must see all enterprise departments');
    assert.ok(eExecs.some((e) => e.id === salesExecId));
    assert.ok(eExecs.some((e) => e.id === prodExecId));
    assert.ok((execBoot.data.events as unknown[]).length > 0);
  });

  it('3. Blocks MEMBER from reading cross-department tasks, projects, executions, personal data, and integration/audit routes', async () => {
    // Cross-department WorkItem (WI-1009 is dept-sales) -> 403
    assert.equal((await apiReq(baseUrl, 'GET', '/api/workitems/WI-1009', prodMemberToken)).status, 403);
    // Own-department WorkItem (WI-1001 is dept-prod) -> 200
    assert.equal((await apiReq(baseUrl, 'GET', '/api/workitems/WI-1001', prodMemberToken)).status, 200);

    // Cross-department Project (PRJ-102 is dept-sales) -> 403
    assert.equal((await apiReq(baseUrl, 'GET', '/api/projects/PRJ-102', prodMemberToken)).status, 403);
    // Own-department Project (PRJ-101 is dept-prod) -> 200
    assert.equal((await apiReq(baseUrl, 'GET', '/api/projects/PRJ-101', prodMemberToken)).status, 200);

    // Cross-department Execution -> 403; own-department Execution -> 200
    assert.equal((await apiReq(baseUrl, 'GET', `/api/executions/${salesExecId}`, prodMemberToken)).status, 403);
    assert.equal((await apiReq(baseUrl, 'GET', `/api/executions/${prodExecId}`, prodMemberToken)).status, 200);

    // Other users' personal summary (cross-dept AND same-dept colleague) -> 403; self -> 200
    assert.equal(
      (await apiReq(baseUrl, 'POST', '/api/analytics/personal-summary', prodMemberToken, { userId: 'usr-zhou' })).status,
      403
    );
    assert.equal(
      (await apiReq(baseUrl, 'POST', '/api/analytics/personal-summary', prodMemberToken, { userId: 'usr-lin' })).status,
      403
    );
    assert.equal(
      (await apiReq(baseUrl, 'POST', '/api/analytics/personal-summary', prodMemberToken, { userId: 'usr-he' })).status,
      200
    );

    // Diagnostics analytics for MEMBER must only include self in personalRanking
    const diag = await apiReq(baseUrl, 'GET', '/api/analytics/diagnostics', prodMemberToken);
    assert.equal(diag.status, 200);
    const ranking = diag.data.personalRanking as Array<{ userId: string }>;
    assert.equal(ranking.length, 1);
    assert.equal(ranking[0].userId, 'usr-he');

    // Audit, Connectors, Workflows, Transactions, Risks notifications -> 403
    assert.equal((await apiReq(baseUrl, 'GET', '/api/audit-logs', prodMemberToken)).status, 403);
    assert.equal((await apiReq(baseUrl, 'GET', '/api/connectors/diagnostics', prodMemberToken)).status, 403);
    assert.equal((await apiReq(baseUrl, 'GET', '/api/workflows', prodMemberToken)).status, 403);
    assert.equal((await apiReq(baseUrl, 'GET', '/api/transactions', prodMemberToken)).status, 403);

    // Authenticated MEMBER must NOT bypass webhook signature verification -> 403
    const whBypass = await apiReq(baseUrl, 'POST', '/api/webhooks/dingtalk', prodMemberToken, {
      msg: { conversationId: 'DD-FAKE-1', title: '越权伪造消息', text: { content: '测试绕过签名' } },
    });
    assert.equal(whBypass.status, 403);
  });

  it('4. Restricts DEPT_LEAD to authorized department only and blocks cross-dept mutations and system integration', async () => {
    // Cross-department read/write/delete/accept (WI-1004 is dept-rd, WI-1001 is dept-prod) -> 403
    assert.equal((await apiReq(baseUrl, 'GET', '/api/workitems/WI-1004', salesLeadToken)).status, 403);
    assert.equal(
      (await apiReq(baseUrl, 'PATCH', '/api/workitems/WI-1004', salesLeadToken, { patch: { priority: 'P0' } })).status,
      403
    );
    assert.equal((await apiReq(baseUrl, 'DELETE', '/api/workitems/WI-1004', salesLeadToken)).status, 403);
    assert.equal(
      (await apiReq(baseUrl, 'POST', '/api/workitems/WI-1001/accept', salesLeadToken, { approved: true, note: '越权验收' })).status,
      403
    );

    // Prevent department/project hijacking on own-dept WorkItem PATCH -> 403
    assert.equal(
      (
        await apiReq(baseUrl, 'PATCH', '/api/workitems/WI-1009', salesLeadToken, {
          patch: { departmentId: 'dept-prod' },
        })
      ).status,
      403
    );
    assert.equal(
      (
        await apiReq(baseUrl, 'PATCH', '/api/workitems/WI-1009', salesLeadToken, {
          patch: { projectId: 'PRJ-101' },
        })
      ).status,
      403
    );

    // Cross-department project create / status update -> 403
    assert.equal(
      (
        await apiReq(baseUrl, 'POST', '/api/projects', salesLeadToken, {
          name: '越权研发项目',
          objective: '不应允许销售负责人跨部门建项',
          ownerId: 'usr-chen',
          departmentId: 'dept-rd',
          startDate: '2026-05-01',
          endDate: '2026-06-01',
          priority: 'P1',
          strategicGoalId: 'SG-01',
        })
      ).status,
      403
    );
    assert.equal(
      (await apiReq(baseUrl, 'PATCH', '/api/projects/PRJ-101/status', salesLeadToken, { status: '延期风险' })).status,
      403
    );

    // Own-department project status update -> 200
    assert.equal(
      (await apiReq(baseUrl, 'PATCH', '/api/projects/PRJ-102/status', salesLeadToken, { status: '进行中' })).status,
      200
    );

    // Personal summary: own-dept subordinate (usr-tang) -> 200; cross-dept (usr-he) -> 403
    assert.equal(
      (await apiReq(baseUrl, 'POST', '/api/analytics/personal-summary', salesLeadToken, { userId: 'usr-tang' })).status,
      200
    );
    assert.equal(
      (await apiReq(baseUrl, 'POST', '/api/analytics/personal-summary', salesLeadToken, { userId: 'usr-he' })).status,
      403
    );

    // Integration endpoints forbidden for DEPT_LEAD -> 403
    assert.equal(
      (await apiReq(baseUrl, 'PATCH', '/api/connectors/src-dingtalk', salesLeadToken, { syncIntervalMinutes: 15 })).status,
      403
    );
    assert.equal(
      (await apiReq(baseUrl, 'POST', '/api/workflows', salesLeadToken, { name: '非法流程', nodes: [], edges: [] })).status,
      403
    );
    assert.equal((await apiReq(baseUrl, 'GET', '/api/transactions', salesLeadToken)).status, 403);
  });

  it('5. Restricts INTEGRATION_ADMIN strictly to authorized system integration operations (blocks business management)', async () => {
    // Authorized integration operations -> 200/201
    assert.equal((await apiReq(baseUrl, 'GET', '/api/connectors/diagnostics', integrationToken)).status, 200);
    assert.equal(
      (
        await apiReq(baseUrl, 'POST', '/api/connectors/src-dingtalk/test-mapping', integrationToken, {
          payload: { msg: { conversationId: 'DD-TEST', title: '测试标题', text: { content: '测试正文' } } },
        })
      ).status,
      200
    );
    assert.equal(
      (await apiReq(baseUrl, 'PATCH', '/api/connectors/src-dingtalk', integrationToken, { syncIntervalMinutes: 20 })).status,
      200
    );
    assert.equal((await apiReq(baseUrl, 'GET', '/api/workflows', integrationToken)).status, 200);
    assert.equal((await apiReq(baseUrl, 'GET', '/api/transactions', integrationToken)).status, 200);
    assert.equal(
      (
        await apiReq(baseUrl, 'POST', '/api/webhooks/dingtalk', integrationToken, {
          msg: { conversationId: 'DD-INT-OK', title: '集成管理员调试入站', text: { content: '集成联调消息' } },
        })
      ).status,
      201
    );

    // Forbidden business/management operations for INTEGRATION_ADMIN -> 403
    assert.equal(
      (
        await apiReq(baseUrl, 'POST', '/api/projects', integrationToken, {
          name: '集成管理员越权建项',
          objective: '禁止非项目管理员建项',
          ownerId: 'usr-zhao',
          departmentId: 'dept-rd',
          startDate: '2026-05-01',
          endDate: '2026-06-01',
          priority: 'P2',
          strategicGoalId: 'SG-01',
        })
      ).status,
      403
    );
    assert.equal(
      (await apiReq(baseUrl, 'PATCH', '/api/projects/PRJ-103/status', integrationToken, { status: '进行中' })).status,
      403
    );
    assert.equal(
      (await apiReq(baseUrl, 'POST', '/api/workitems/WI-1004/accept', integrationToken, { approved: true, note: '越权' })).status,
      403
    );
    assert.equal((await apiReq(baseUrl, 'DELETE', '/api/workitems/WI-1004', integrationToken)).status, 403);
    assert.equal((await apiReq(baseUrl, 'POST', '/api/discoveries/synthesize', integrationToken)).status, 403);
    assert.equal(
      (await apiReq(baseUrl, 'POST', '/api/discoveries/DISC-301/approve-task', integrationToken, {})).status,
      403
    );
    assert.equal((await apiReq(baseUrl, 'POST', '/api/risks/scan', integrationToken, { autoRemind: false })).status, 403);
    assert.equal(
      (await apiReq(baseUrl, 'POST', `/api/risks/${prodRiskId}/action`, integrationToken, { actionType: '催办', note: '越权' }))
        .status,
      403
    );
    assert.equal((await apiReq(baseUrl, 'POST', `/api/executions/${prodExecId}/pause`, integrationToken)).status, 403);
    // Cannot read peer personal data or cross-dept tasks
    assert.equal(
      (await apiReq(baseUrl, 'POST', '/api/analytics/personal-summary', integrationToken, { userId: 'usr-chen' })).status,
      403
    );
    assert.equal((await apiReq(baseUrl, 'GET', '/api/workitems/WI-1009', integrationToken)).status, 403);
  });

  it('6. Enforces server-side authorization on execution pause/resume/retry/replan/takeover, approvals, and risk disposal + records audit denials', async () => {
    // MEMBER cannot pause/resume/retry/replan/fail/takeover even on own-department execution -> 403
    assert.equal((await apiReq(baseUrl, 'POST', `/api/executions/${prodExecId}/pause`, prodMemberToken)).status, 403);
    assert.equal((await apiReq(baseUrl, 'POST', `/api/executions/${prodExecId}/resume`, prodMemberToken)).status, 403);
    assert.equal((await apiReq(baseUrl, 'POST', `/api/executions/${prodExecId}/retry`, prodMemberToken)).status, 403);
    assert.equal((await apiReq(baseUrl, 'POST', `/api/executions/${prodExecId}/replan`, prodMemberToken)).status, 403);
    assert.equal(
      (await apiReq(baseUrl, 'POST', `/api/executions/${prodExecId}/fail`, prodMemberToken, { reason: '越权注入' })).status,
      403
    );
    assert.equal(
      (
        await apiReq(baseUrl, 'POST', `/api/executions/${prodExecId}/takeover`, prodMemberToken, {
          newHumanUserId: 'usr-he',
          note: '越权接管',
        })
      ).status,
      403
    );

    // MEMBER cannot accept workitem, approve discovery, scan risks, or dispose risk (even 催办/升级通知!) -> 403
    assert.equal(
      (await apiReq(baseUrl, 'POST', '/api/workitems/WI-1001/accept', prodMemberToken, { approved: true, note: '越权验收' })).status,
      403
    );
    assert.equal(
      (await apiReq(baseUrl, 'POST', '/api/discoveries/DISC-301/approve-task', prodMemberToken, {})).status,
      403
    );
    assert.equal((await apiReq(baseUrl, 'POST', '/api/risks/scan', prodMemberToken, { autoRemind: false })).status, 403);
    assert.equal(
      (await apiReq(baseUrl, 'POST', `/api/risks/${prodRiskId}/action`, prodMemberToken, { actionType: '催办', note: '越权催办' }))
        .status,
      403
    );
    assert.equal(
      (
        await apiReq(baseUrl, 'POST', `/api/risks/${prodRiskId}/action`, prodMemberToken, {
          actionType: '升级通知',
          note: '越权升级',
        })
      ).status,
      403
    );

    // Cross-department DEPT_LEAD (usr-zhou, dept-sales) cannot control dept-prod execution or dispose dept-prod risk -> 403
    assert.equal((await apiReq(baseUrl, 'POST', `/api/executions/${prodExecId}/pause`, salesLeadToken)).status, 403);
    assert.equal(
      (
        await apiReq(baseUrl, 'POST', `/api/executions/${prodExecId}/takeover`, salesLeadToken, {
          newHumanUserId: 'usr-zhou',
          note: '跨部门接管',
        })
      ).status,
      403
    );
    assert.equal(
      (await apiReq(baseUrl, 'POST', `/api/risks/${prodRiskId}/action`, salesLeadToken, { actionType: '催办', note: '跨部门催办' }))
        .status,
      403
    );

    // Authorized DEPT_LEAD (usr-zhou, dept-sales) CAN pause -> resume -> takeover own-department execution & dispose own-dept risk
    assert.equal((await apiReq(baseUrl, 'POST', `/api/executions/${salesExecId}/pause`, salesLeadToken)).status, 200);
    assert.equal((await apiReq(baseUrl, 'POST', `/api/executions/${salesExecId}/resume`, salesLeadToken)).status, 200);
    assert.equal(
      (
        await apiReq(baseUrl, 'POST', `/api/risks/${salesRiskId}/action`, salesLeadToken, {
          actionType: '催办',
          note: '销售部负责人合规催办',
        })
      ).status,
      200
    );
    assert.equal(
      (
        await apiReq(baseUrl, 'POST', `/api/executions/${salesExecId}/takeover`, salesLeadToken, {
          newHumanUserId: 'usr-tang',
          note: '销售部负责人合规移交本部门成员',
        })
      ).status,
      200
    );

    // Verify audit log captured 403 denials and DEPT_LEAD only sees dept-scoped audit logs
    const execAudit = await apiReq(baseUrl, 'GET', '/api/audit-logs?limit=200', execToken);
    assert.equal(execAudit.status, 200);
    const execLogs = execAudit.data.logs as Array<{ result: string; actorId: string }>;
    const denials = execLogs.filter((l) => l.result === '拒绝');
    assert.ok(denials.length >= 10, `Expected >= 10 RBAC denial audit records, got ${denials.length}`);
    assert.ok(denials.some((d) => d.actorId === 'usr-he'), 'Audit must record MEMBER denials');
    assert.ok(denials.some((d) => d.actorId === 'usr-zhou'), 'Audit must record cross-dept DEPT_LEAD denials');
    assert.ok(denials.some((d) => d.actorId === 'usr-zhao'), 'Audit must record INTEGRATION_ADMIN denials');
  });

  it('7. Enforces RBAC, referential integrity, and persistence for Strategic Goals and User Profile maintenance', async () => {
    const bootRes = await apiReq(baseUrl, 'GET', '/api/bootstrap', execToken);
    assert.equal(bootRes.status, 200);
    const org = bootRes.data.organization as {
      strategicGoals: Array<{ id: string; title: string; targetMetric: string; ownerDeptId: string }>;
    };
    assert.ok(org.strategicGoals.length > 0);

    // A. Strategic Goals: non-admin (MEMBER / DEPT_LEAD) -> 403
    assert.equal(
      (
        await apiReq(baseUrl, 'PATCH', '/api/organization/strategic-goals', prodMemberToken, {
          strategicGoals: org.strategicGoals,
        })
      ).status,
      403
    );
    assert.equal(
      (
        await apiReq(baseUrl, 'PATCH', '/api/organization/strategic-goals', salesLeadToken, {
          strategicGoals: org.strategicGoals,
        })
      ).status,
      403
    );

    // Deleting a goal referenced by existing projects must be blocked with 409
    const removeAllRes = await apiReq(baseUrl, 'PATCH', '/api/organization/strategic-goals', execToken, {
      strategicGoals: [
        { id: 'sg-new-only', title: '仅新增目标', quarter: '2026 Q4', targetMetric: '效率 +15%', ownerDeptId: 'dept-prod' },
      ],
    });
    assert.equal(removeAllRes.status, 409, 'Deleting project-referenced strategic goals must return 409');

    // EXECUTIVE adding a new goal alongside existing goals -> 200 and persists
    const appendedGoals = [
      ...org.strategicGoals,
      { id: 'sg-p1-added', title: 'AI 交付闭环提效专项', quarter: '2026 Q4', targetMetric: '按期率 >= 95%', ownerDeptId: 'dept-prod' },
    ];
    const saveGoalsRes = await apiReq(baseUrl, 'PATCH', '/api/organization/strategic-goals', execToken, {
      strategicGoals: appendedGoals,
    });
    assert.equal(saveGoalsRes.status, 200);
    const reloadedBoot = await apiReq(baseUrl, 'GET', '/api/bootstrap', execToken);
    const reloadedOrg = reloadedBoot.data.organization as {
      strategicGoals: Array<{ id: string; title: string }>;
    };
    assert.ok(
      reloadedOrg.strategicGoals.some((g) => g.id === 'sg-p1-added' && g.title === 'AI 交付闭环提效专项'),
      'Updated strategic goals must persist in SQLite'
    );

    // B. User Skills & Capacity Profile: MEMBER -> 403, cross-dept DEPT_LEAD -> 403
    assert.equal(
      (
        await apiReq(baseUrl, 'PATCH', '/api/users/usr-he/profile', prodMemberToken, {
          skills: ['越权自改'],
          availableHoursPerWeek: 40,
        })
      ).status,
      403
    );
    assert.equal(
      (
        await apiReq(baseUrl, 'PATCH', '/api/users/usr-he/profile', salesLeadToken, {
          skills: ['跨部门越权修改'],
          availableHoursPerWeek: 32,
        })
      ).status,
      403
    );

    // Invalid capacity range -> 400
    assert.equal(
      (
        await apiReq(baseUrl, 'PATCH', '/api/users/usr-tang/profile', salesLeadToken, {
          weeklyCapacityPoints: 999,
        })
      ).status,
      400
    );

    // Own-dept DEPT_LEAD (usr-zhou, dept-sales) updating subordinate usr-tang -> 200 & persisted
    const updateProfileRes = await apiReq(baseUrl, 'PATCH', '/api/users/usr-tang/profile', salesLeadToken, {
      title: '高级大客户交付经理',
      skills: ['大客户方案', '招投标', '合同评审'],
      responsibilities: ['华东区重点商机推进', '客户验收签收'],
      weeklyCapacityPoints: 14,
      availableHoursPerWeek: 40,
    });
    assert.equal(updateProfileRes.status, 200);
    const updatedUser = updateProfileRes.data.user as {
      id: string;
      title: string;
      skills: string[];
      weeklyCapacityPoints: number;
      availableHoursPerWeek: number;
    };
    assert.equal(updatedUser.title, '高级大客户交付经理');
    assert.deepEqual(updatedUser.skills, ['大客户方案', '招投标', '合同评审']);
    assert.equal(updatedUser.weeklyCapacityPoints, 14);
    assert.equal(updatedUser.availableHoursPerWeek, 40);
  });
});

