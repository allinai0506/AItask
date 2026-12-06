import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import { EnterpriseLLMClient } from '../server/llm/llmClient';
import { buildExportWatermarkPreamble, buildSafeCsv } from '../src/utils/exportData';

async function startTempServer() {
  const { app, db } = createHAFlowApp({ dbPath: ':memory:', llmClient: new EnterpriseLLMClient() });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    db,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}

async function login(baseUrl: string, identifier: string, password: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password }),
  });
  const text = await res.text();
  assert.equal(res.status, 200, `Login failed for ${identifier}: ${text}`);
  return (JSON.parse(text) as { token: string }).token;
}

test('Enterprise RBAC Phase 3 P2: AI Agent OBO Confidentiality Cap, Knowledge RAG OBO/External Isolation, Business JIT Elevation & Watermark Export', async () => {
  const testPwd = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
  const { baseUrl, db, close } = await startTempServer();

  const authHeaders = (token: string) => ({
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  });

  try {
    const execToken = await login(baseUrl, 'usr-shen', testPwd);

    // Find an active MEMBER user
    const memberUser = db.getUsers().find((u) => u.active && u.roleId === 'role-ic');
    assert.ok(memberUser, 'Expected an active MEMBER user');
    const memberToken = await login(baseUrl, memberUser.id, testPwd);

    // -------------------------------------------------------------------------
    // 1. AI AGENT OBO PERMISSION INHERITANCE & CONFIDENTIALITY CAP
    // -------------------------------------------------------------------------
    const agents = db.getAgents();
    assert.ok(agents.length > 0, 'Expected seeded agents');
    const targetAgent = agents[0];
    // Default cap from migration 026 is 'confidential' and enforceCallerObo = true
    assert.equal(targetAgent.maxConfidentialityLevel, 'confidential');
    assert.equal(targetAgent.enforceCallerObo, true);

    // Check OBO boundary endpoint for EXECUTIVE vs MEMBER
    const execOboRes = await fetch(`${baseUrl}/api/agents/${targetAgent.id}/obo-boundary`, {
      headers: { Authorization: `Bearer ${execToken}` },
    });
    assert.equal(execOboRes.status, 200);
    const execObo = (await execOboRes.json()) as {
      boundary: { callerClearance: string; agentMaxConfidentiality: string; effectiveMaxConfidentiality: string };
    };
    assert.equal(execObo.boundary.callerClearance, 'top_secret');
    assert.equal(execObo.boundary.agentMaxConfidentiality, 'confidential');
    assert.equal(execObo.boundary.effectiveMaxConfidentiality, 'confidential');

    const memberOboRes = await fetch(`${baseUrl}/api/agents/${targetAgent.id}/obo-boundary`, {
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    assert.equal(memberOboRes.status, 200);
    const memberObo = (await memberOboRes.json()) as {
      boundary: { callerClearance: string; agentMaxConfidentiality: string; effectiveMaxConfidentiality: string };
    };
    assert.equal(memberObo.boundary.callerClearance, 'public');
    assert.equal(memberObo.boundary.effectiveMaxConfidentiality, 'public');

    // Create a top_secret work item as EXECUTIVE
    const sampleProject = db.getProjects()[0];
    assert.ok(sampleProject);
    const createTopSecretWiRes = await fetch(`${baseUrl}/api/workitems`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        title: '绝密并购尽调核心任务',
        objective: '完成标的估值核心财务底稿核验',
        ownerId: 'usr-shen',
        departmentId: sampleProject.departmentId,
        projectId: sampleProject.id,
        priority: 'P0',
        startDate: '2026-12-01',
        dueDate: '2026-12-30',
        acceptanceCriteria: '提交签署版估值报告并通过复核',
        confidentialityLevel: 'top_secret',
      }),
    });
    assert.equal(createTopSecretWiRes.status, 201);
    const topSecretWi = (await createTopSecretWiRes.json()) as { id: string };

    const samplePlan = {
      planSummary: '绝密并购尽调 OBO 校验计划',
      planNodes: [
        {
          id: 'step-1',
          title: '拉取台账证据',
          description: '检索并核对财务底稿',
          prerequisites: [],
          riskLevel: 'low',
          requiresApproval: false,
          toolName: 'internal.collect_evidence',
        },
      ],
      proposedSubtasks: ['拉取台账证据'],
    };

    // EXECUTIVE tries to start execution on top_secret workItem with confidential-capped agent -> 403 FORBIDDEN (OBO cap)!
    const blockedExecRes = await fetch(`${baseUrl}/api/executions/start`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        workItemId: topSecretWi.id,
        agentId: targetAgent.id,
        plan: samplePlan,
      }),
    });
    assert.equal(blockedExecRes.status, 403);
    const blockedBody = (await blockedExecRes.json()) as { code?: string; error?: string };
    assert.equal(blockedBody.code, 'FORBIDDEN');
    assert.match(blockedBody.error || '', /OBO|密级/);

    // Raise agent cap to top_secret via PATCH /api/agents/:id/security-policy
    const patchPolicyRes = await fetch(`${baseUrl}/api/agents/${targetAgent.id}/security-policy`, {
      method: 'PATCH',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        maxConfidentialityLevel: 'top_secret',
        enforceCallerObo: true,
      }),
    });
    assert.equal(patchPolicyRes.status, 200);

    // Now EXECUTIVE can start execution (201)
    const allowedExecRes = await fetch(`${baseUrl}/api/executions/start`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        workItemId: topSecretWi.id,
        agentId: targetAgent.id,
        plan: samplePlan,
      }),
    });
    assert.equal(allowedExecRes.status, 201);

    // MEMBER still cannot invoke top_secret agent on top_secret workItem (403)
    const memberBlockedRes = await fetch(`${baseUrl}/api/executions/start`, {
      method: 'POST',
      headers: authHeaders(memberToken),
      body: JSON.stringify({
        workItemId: topSecretWi.id,
        agentId: targetAgent.id,
        plan: samplePlan,
      }),
    });
    assert.equal(memberBlockedRes.status, 403);

    // Lower agent back to confidential for RAG search test
    await fetch(`${baseUrl}/api/agents/${targetAgent.id}/security-policy`, {
      method: 'PATCH',
      headers: authHeaders(execToken),
      body: JSON.stringify({ maxConfidentialityLevel: 'confidential', enforceCallerObo: true }),
    });

    // -------------------------------------------------------------------------
    // 2. KNOWLEDGE HUB CONFIDENTIALITY + OBO RAG CAP + EXTERNAL CONTRACTOR ISOLATION
    // -------------------------------------------------------------------------
    const secretDocRes = await fetch(`${baseUrl}/api/knowledge/documents`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        title: '绝密股权激励方案2026',
        bucket: '制度与红线',
        rawContent: '本文件包含绝密核心高管期权激励条款：ZETA_SECRET_TOKEN_9981。',
        confidentialityLevel: 'top_secret',
        departmentId: null,
      }),
    });
    assert.equal(secretDocRes.status, 201);

    const globalPublicDocRes = await fetch(`${baseUrl}/api/knowledge/documents`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        title: '全员内部考勤与差旅规范',
        bucket: '制度与红线',
        rawContent: '本规范适用于全体内部正式员工：INTERNAL_GLOBAL_POLICY_7741。',
        confidentialityLevel: 'public',
        departmentId: null,
      }),
    });
    assert.equal(globalPublicDocRes.status, 201);

    // Direct search by EXECUTIVE finds top_secret doc
    const execDirectSearch = await fetch(
      `${baseUrl}/api/knowledge/search?q=${encodeURIComponent('ZETA_SECRET_TOKEN_9981')}`,
      { headers: { Authorization: `Bearer ${execToken}` } }
    );
    assert.equal(execDirectSearch.status, 200);
    const directHits = ((await execDirectSearch.json()) as { hits: unknown[] }).hits;
    assert.ok(directHits.length >= 1, 'EXECUTIVE direct search should see top_secret doc');

    // Search via confidential-capped agent OBO hides top_secret doc even for EXECUTIVE!
    const oboSearch = await fetch(
      `${baseUrl}/api/knowledge/search?q=${encodeURIComponent('ZETA_SECRET_TOKEN_9981')}&agentId=${encodeURIComponent(targetAgent.id)}`,
      { headers: { Authorization: `Bearer ${execToken}` } }
    );
    assert.equal(oboSearch.status, 200);
    const oboHits = (await oboSearch.json()) as {
      hits: unknown[];
      effectiveMaxConfidentiality?: string;
      oboAgentId?: string | null;
    };
    assert.equal(oboHits.hits.length, 0, 'Confidential-capped agent OBO search must filter out top_secret doc');
    assert.equal(oboHits.effectiveMaxConfidentiality, 'confidential');
    assert.equal(oboHits.oboAgentId, targetAgent.id);

    // External contractor cannot see global (departmentId: null) internal knowledge docs
    const depts = db.getDepartments();
    const extRes = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        name: '外包知识隔离验证员',
        initialPassword: 'ExtKnowledge123!',
        email: 'ext.kb@partner.cn',
        title: '外部顾问',
        departmentId: depts[0].id,
        employmentType: 'external',
        roleId: 'role-ic',
      }),
    });
    assert.equal(extRes.status, 201);
    const extToken = await login(baseUrl, 'ext.kb@partner.cn', 'ExtKnowledge123!');

    const extSearchRes = await fetch(
      `${baseUrl}/api/knowledge/search?q=${encodeURIComponent('INTERNAL_GLOBAL_POLICY_7741')}`,
      { headers: { Authorization: `Bearer ${extToken}` } }
    );
    assert.equal(extSearchRes.status, 200);
    const extHits = ((await extSearchRes.json()) as { hits: unknown[] }).hits;
    assert.equal(extHits.length, 0, 'External contractor must not access global internal knowledge documents');

    // -------------------------------------------------------------------------
    // 3. BUSINESS-SIDE JIT SELF-SERVICE ELEVATION + FOUR-EYES APPROVAL
    // -------------------------------------------------------------------------
    // Create a cross-dept confidential work item that MEMBER cannot read
    const otherDept = depts.find((d) => d.id !== memberUser.departmentId) || depts[0];
    const restrictedWiRes = await fetch(`${baseUrl}/api/workitems`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        title: '华东大客户机密复盘任务',
        objective: '整理大客户合同续约底价',
        ownerId: 'usr-shen',
        departmentId: otherDept.id,
        projectId: sampleProject.id,
        priority: 'P1',
        startDate: '2026-12-01',
        dueDate: '2026-12-28',
        acceptanceCriteria: '提交续约测算表并归档',
        confidentialityLevel: 'confidential',
      }),
    });
    assert.equal(restrictedWiRes.status, 201);
    const restrictedWi = (await restrictedWiRes.json()) as { id: string };

    // Verify MEMBER is initially denied access to restrictedWi
    const simBeforeRes = await fetch(`${baseUrl}/api/rbac/simulate-access`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        userId: memberUser.id,
        targetType: 'workitem',
        mode: 'read',
        workItemId: restrictedWi.id,
      }),
    });
    assert.equal(simBeforeRes.status, 200);
    assert.equal(((await simBeforeRes.json()) as { result: { allowed: boolean } }).result.allowed, false);

    // MEMBER tries JIT role elevation to EXECUTIVE -> 403 blocked!
    const badJitRoleRes = await fetch(`${baseUrl}/api/rbac/jit-requests`, {
      method: 'POST',
      headers: authHeaders(memberToken),
      body: JSON.stringify({
        mode: 'role',
        roleId: 'role-exec',
        durationHours: 24,
        reason: '尝试越权申请企业高管',
      }),
    });
    assert.equal(badJitRoleRes.status, 403);

    // MEMBER submits legitimate 24h JIT resource read request
    const jitSubmitRes = await fetch(`${baseUrl}/api/rbac/jit-requests`, {
      method: 'POST',
      headers: authHeaders(memberToken),
      body: JSON.stringify({
        mode: 'resource',
        resourceType: 'workitem',
        resourceId: restrictedWi.id,
        accessLevel: 'read',
        durationHours: 24,
        reason: '协助华东大客户季度复盘数据核对，需临时只读 24 小时',
      }),
    });
    assert.equal(jitSubmitRes.status, 201);
    const jitData = (await jitSubmitRes.json()) as {
      request: { id: string; status: string };
      expiresAt: string;
    };
    assert.equal(jitData.request.status, 'pending');
    assert.ok(jitData.expiresAt);

    // MEMBER sees their own request in GET /api/rbac/change-requests, but cannot self-approve
    const myReqsRes = await fetch(`${baseUrl}/api/rbac/change-requests`, {
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    assert.equal(myReqsRes.status, 200);
    const myReqs = ((await myReqsRes.json()) as { requests: Array<{ id: string }> }).requests;
    assert.ok(myReqs.some((r) => r.id === jitData.request.id));

    const selfApproveRes = await fetch(`${baseUrl}/api/rbac/change-requests/${jitData.request.id}/review`, {
      method: 'POST',
      headers: authHeaders(memberToken),
      body: JSON.stringify({ decision: 'approved', comment: '自己批自己' }),
    });
    assert.equal(selfApproveRes.status, 403);

    // EXECUTIVE approves the JIT request -> auto-grants expiring allowlist ACL
    const execApproveRes = await fetch(`${baseUrl}/api/rbac/change-requests/${jitData.request.id}/review`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({ decision: 'approved', comment: '同意临时查阅 24 小时' }),
    });
    assert.equal(execApproveRes.status, 200);

    // Verify MEMBER now has effective read access to restrictedWi
    const simAfterRes = await fetch(`${baseUrl}/api/rbac/simulate-access`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        userId: memberUser.id,
        targetType: 'workitem',
        mode: 'read',
        workItemId: restrictedWi.id,
      }),
    });
    assert.equal(simAfterRes.status, 200);
    assert.equal(((await simAfterRes.json()) as { result: { allowed: boolean } }).result.allowed, true);

    // -------------------------------------------------------------------------
    // 4. ANTI-LEAK EXPORT WATERMARK UTILITY
    // -------------------------------------------------------------------------
    const preamble = buildExportWatermarkPreamble({
      actorName: '沈知远',
      actorEmail: 'shen@haflow.cn',
      classification: '审计机密',
      scopeLabel: '共 12 条',
    });
    const csv = buildSafeCsv(['标题', '公式'], [['测试', '=SUM(A1:A2)']], preamble);
    assert.ok(csv.includes('防泄密追踪水印'));
    assert.ok(csv.includes('沈知远'));
    assert.ok(csv.includes("'=SUM(A1:A2)"), 'Formula injection neutralization must remain intact');
  } finally {
    await close();
  }
});
