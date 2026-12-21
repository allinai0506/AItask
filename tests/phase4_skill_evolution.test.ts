import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import type { AuthContext } from '../server/security/auditAndRbac';

function makeTempDbPath(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  return path.join(dir, 'haflow.sqlite');
}

function loginTestUser(appCtx: ReturnType<typeof createHAFlowApp>, userId: string): AuthContext {
  const user = appCtx.db.getUsers().find((u) => u.id === userId);
  assert.ok(user, `Expected seeded user ${userId}`);
  const s = appCtx.security.createSessionForUser(user, { authMethod: 'test_session' });
  assert.equal(s.ok, true, `Expected active session for ${userId}`);
  return { user: s.user, role: s.role, roles: s.roles, permissions: s.permissions, token: s.token };
}

function findMemberUserId(appCtx: ReturnType<typeof createHAFlowApp>): string {
  const member = appCtx.db.getUsers().find((u) => {
    const r = appCtx.db.getRoles().find((role) => role.id === u.roleId);
    return r?.code === 'MEMBER' && u.active;
  });
  assert.ok(member, 'Expected seeded MEMBER user');
  return member.id;
}

async function apiJson(
  serverUrl: string,
  token: string,
  method: string,
  route: string,
  body?: unknown
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${serverUrl}${route}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json()) as Record<string, unknown>;
  return { status: res.status, data };
}

test('Phase 4: migration 037 creates all 4 evolution tables and supports version snapshots & rollback', () => {
  const appCtx = createHAFlowApp({ dbPath: makeTempDbPath('haflow-p4-versions') });
  try {
    const tables = (
      appCtx.db.db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('custom_skill_versions','skill_eval_cases','skill_eval_runs','skill_execution_traces')")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    assert.deepEqual(
      tables.sort(),
      ['custom_skill_versions', 'skill_eval_cases', 'skill_eval_runs', 'skill_execution_traces']
    );

    const execAuth = loginTestUser(appCtx, 'usr-shen');
    const created = appCtx.platformAdmin.createCustomSkill({
      slug: 'contract_check_evo',
      displayName: '合同条款核验技能',
      description: '用于验证版本快照与回滚的自定义业务技能',
      executionMode: 'knowledge_evidence_check',
      boundBuckets: ['制度与红线'],
      boundMcpToolIds: ['haflow.ontology.inspect'],
      instructions: '第一版核验指令',
      version: 'v1.0',
      actorName: execAuth.user.name,
    });

    const v1 = appCtx.skillEvolution.snapshotCustomSkill(created.id, {
      changeSummary: '初始稳定版本 v1.0',
      actorName: execAuth.user.name,
    });
    assert.equal(v1.version, 'v1.0');
    assert.equal(v1.status, 'active');
    assert.deepEqual(v1.snapshot.boundMcpToolIds, ['haflow.ontology.inspect']);

    appCtx.platformAdmin.updateCustomSkill(created.id, {
      displayName: '合同条款核验技能（实验版）',
      instructions: '第二版实验指令',
      boundMcpToolIds: [],
      version: 'v1.1',
      actorName: execAuth.user.name,
    });
    const v2 = appCtx.skillEvolution.snapshotCustomSkill(created.id, {
      changeSummary: '实验改版 v1.1',
      actorName: execAuth.user.name,
    });
    assert.equal(v2.version, 'v1.1');

    const history = appCtx.skillEvolution.listSkillVersions(created.id);
    assert.equal(history.length, 2);
    assert.equal(history[0].id, v2.id);
    assert.equal(history[0].status, 'active');
    assert.equal(history[1].status, 'archived');

    const rollbackRes = appCtx.skillEvolution.rollbackSkillToVersion(execAuth, created.id, v1.id);
    assert.equal(rollbackRes.skill.version, 'v1.0');
    assert.equal(rollbackRes.skill.displayName, '合同条款核验技能');
    assert.equal(rollbackRes.skill.instructions, '第一版核验指令');
    assert.deepEqual(rollbackRes.skill.boundMcpToolIds, ['haflow.ontology.inspect']);
    assert.equal(rollbackRes.activeSnapshot.status, 'active');
    assert.ok(rollbackRes.activeSnapshot.changeSummary.includes('回滚恢复'));

    const audit = appCtx.db.getAuditLogs().find((l) => l.action === '回滚自定义企业技能版本' && l.entityId === created.id);
    assert.ok(audit, 'Expected rollback audit log');
  } finally {
    appCtx.db.close();
  }
});

test('Phase 4: RBAC 403 blocks MEMBER from mutating evals, running suites, replaying traces, or rolling back', async () => {
  const appCtx = createHAFlowApp({ dbPath: makeTempDbPath('haflow-p4-rbac') });
  try {
    const execAuth = loginTestUser(appCtx, 'usr-shen');
    const memberAuth = loginTestUser(appCtx, findMemberUserId(appCtx));

    const skill = appCtx.platformAdmin.createCustomSkill({
      slug: 'rbac_guard_skill',
      displayName: '权限隔离测试技能',
      description: '验证普通成员无法越权修改评估与版本',
      executionMode: 'proposed_action_guard',
      version: 'v1.0',
      actorName: execAuth.user.name,
    });
    const snap = appCtx.skillEvolution.snapshotCustomSkill(skill.id, { actorName: execAuth.user.name });

    assert.throws(
      () => appCtx.skillEvolution.rollbackSkillToVersion(memberAuth, skill.id, snap.id),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 403
    );
    assert.throws(
      () => appCtx.skillEvolution.createEvalCase(memberAuth, { skillName: skill.skillName, title: '越权创建用例' }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 403
    );
    await assert.rejects(
      () => appCtx.skillEvolution.runEvalSuite(memberAuth, { skillName: skill.skillName }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 403
    );
    await assert.rejects(
      () => appCtx.skillEvolution.replayHistoricalTraces(memberAuth, { skillName: skill.skillName }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 403
    );
  } finally {
    appCtx.db.close();
  }
});

test('Phase 4: real eval suite detects regressions, feedback promotes traces, and historical replay diffs cleanly', async () => {
  const appCtx = createHAFlowApp({ dbPath: makeTempDbPath('haflow-p4-eval') });
  try {
    const execAuth = loginTestUser(appCtx, 'usr-shen');
    const skill = appCtx.platformAdmin.createCustomSkill({
      slug: 'proposal_gate_skill',
      displayName: '审批提案守门技能',
      description: '用于验证真实评估套件运行、回归检测与历史回放',
      executionMode: 'proposed_action_guard',
      instructions: '核查合同付款并生成待人工确认提案',
      version: 'v1.0',
      actorName: execAuth.user.name,
    });
    appCtx.skillEvolution.snapshotCustomSkill(skill.id, { actorName: execAuth.user.name });

    // Create 2 golden eval cases
    const case1 = appCtx.skillEvolution.createEvalCase(execAuth, {
      skillName: skill.skillName,
      title: '付款审批提案必须包含人工审批提示',
      input: { title: '星云维保付款提案', detail: '季度付款 12 万' },
      expectedStatus: 'succeeded',
      expectedKeywords: ['待人工审批', '星云维保付款提案'],
      forbiddenKeywords: ['已自动打款'],
      minEvidenceCount: 1,
    });
    const case2 = appCtx.skillEvolution.createEvalCase(execAuth, {
      skillName: skill.skillName,
      title: '禁用关键词触发拦截测试',
      input: { title: '供应商对账提案', detail: '核对发票差异' },
      expectedStatus: 'succeeded',
      expectedKeywords: ['供应商对账提案'],
      minEvidenceCount: 1,
    });
    assert.equal(appCtx.skillEvolution.listEvalCases(skill.skillName).length, 2);

    // Baseline run (should pass 100%, gate passed)
    const baseline = await appCtx.skillEvolution.runEvalSuite(execAuth, {
      skillName: skill.skillName,
      minPassRate: 1,
    });
    assert.equal(baseline.totalCases, 2);
    assert.equal(baseline.passedCases, 2);
    assert.equal(baseline.passRate, 1);
    assert.equal(baseline.passedGate, true);
    assert.equal(baseline.regressionCount, 0);

    // Execute real invocation (should auto-record trace via traceHook)
    await appCtx.enterpriseSkills.executeSkill(
      skill.skillName,
      { title: '真实调用付款核查', detail: '来自合同台账' },
      {
        isEnterpriseScope: true,
        userDepartmentId: execAuth.user.departmentId,
        actorId: execAuth.user.id,
        actorName: execAuth.user.name,
        roleCode: execAuth.role.code,
        maxConfidentialityLevel: appCtx.security.resolveEffectiveDataAccess(execAuth).maxConfidentialityLevel,
        isExternalContractor: false,
        authContext: execAuth,
      },
      { channel: 'goal_agent' }
    );
    const traces = appCtx.skillEvolution.listTraces(execAuth, { skillName: skill.skillName });
    assert.equal(traces.length, 1, 'Expected auto-recorded execution trace (eval suite must skipTrace)');
    assert.equal(traces[0].channel, 'goal_agent');

    // Submit negative/corrected feedback and promote trace into eval case
    const updatedTrace = appCtx.skillEvolution.recordTraceFeedback(execAuth, traces[0].id, {
      label: 'corrected',
      note: '需要确保输出保留“待人工审批”字段',
    });
    assert.equal(updatedTrace.feedbackLabel, 'corrected');

    const overviewBeforePromote = appCtx.skillEvolution.getEvolutionOverview(execAuth, skill.skillName);
    assert.equal(overviewBeforePromote.pendingPromotionTraceCount, 1);
    assert.ok(overviewBeforePromote.recommendations.some((r) => r.code === 'unhelpful_feedback'));

    const promoted = appCtx.skillEvolution.promoteTraceToEvalCase(execAuth, traces[0].id, {
      expectedKeywords: ['待人工审批'],
    });
    assert.equal(promoted.sourceOrigin, 'feedback');
    assert.equal(promoted.sourceTraceId, traces[0].id);

    // Introduce a breaking change: switch to template_drafting without boundTemplateId (assuming we delete or pass impossible state? Actually test with expected failure via empty knowledge hub template OR update case check)
    // Better: remove all templates isn't ideal; instead change executionMode to knowledge_evidence_check (which omits '待人工审批' from summary!)
    appCtx.platformAdmin.updateCustomSkill(skill.id, {
      executionMode: 'knowledge_evidence_check',
      boundBuckets: ['制度与红线'],
      version: 'v1.1',
      actorName: execAuth.user.name,
    });

    const candidateRun = await appCtx.skillEvolution.runEvalSuite(execAuth, {
      skillName: skill.skillName,
      baselineRunId: baseline.id,
      minPassRate: 1,
    });
    assert.equal(candidateRun.runMode, 'candidate_compare');
    assert.equal(candidateRun.baselineRunId, baseline.id);
    assert.equal(candidateRun.passedGate, false);
    assert.ok(candidateRun.regressionCount >= 1, 'Switching mode without approval guard output should trigger regression');
    assert.ok(candidateRun.summary.regressionCaseIds.includes(case1.id) || candidateRun.summary.regressionCaseIds.includes(case2.id));

    // Historical replay should detect evidence/status diff vs recorded trace
    const replayRun = await appCtx.skillEvolution.replayHistoricalTraces(execAuth, {
      skillName: skill.skillName,
    });
    assert.equal(replayRun.runMode, 'historical_replay');
    assert.equal(replayRun.totalCases, 1);
    assert.equal(replayRun.caseResults[0].caseId, traces[0].id);

    const overviewAfter = appCtx.skillEvolution.getEvolutionOverview(execAuth, skill.skillName);
    assert.equal(overviewAfter.evalCaseCount, 3);
    assert.equal(overviewAfter.pendingPromotionTraceCount, 0);
    assert.equal(overviewAfter.feedbackCounts.corrected, 1);
    assert.ok(overviewAfter.recommendations.some((r) => r.code === 'gate_failed'));
  } finally {
    appCtx.db.close();
  }
});

test('Phase 4: REST API endpoints handle auto-snapshot, eval run, replay, feedback, and rollback', async () => {
  const appCtx = createHAFlowApp({ dbPath: makeTempDbPath('haflow-p4-http') });
  const server = http.createServer(appCtx.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const execAuth = loginTestUser(appCtx, 'usr-shen');
    const memberAuth = loginTestUser(appCtx, findMemberUserId(appCtx));

    // 1. Create custom skill -> auto-snapshots v1.0
    const created = await apiJson(baseUrl, execAuth.token, 'POST', '/api/admin/platform/skills', {
      slug: 'http_evo_skill',
      displayName: 'HTTP闭环技能',
      description: '验证阶段四 HTTP API 全链路闭环能力',
      executionMode: 'proposed_action_guard',
      version: 'v1.0',
      changeSummary: '首次发布',
    });
    assert.equal(created.status, 201);
    const skillId = String(created.data.id);
    const skillName = String(created.data.skillName);

    // 2. Patch skill -> auto-snapshots v1.1
    const patched = await apiJson(baseUrl, execAuth.token, 'PATCH', `/api/admin/platform/skills/${skillId}`, {
      displayName: 'HTTP闭环技能v1.1',
      version: 'v1.1',
      changeSummary: '修改标题',
    });
    assert.equal(patched.status, 200);

    const versionsRes = await apiJson(baseUrl, execAuth.token, 'GET', `/api/admin/platform/skills/${skillId}/versions`);
    assert.equal(versionsRes.status, 200);
    const versions = versionsRes.data.items as Array<{ id: string; version: string }>;
    assert.equal(versions.length, 2);
    const v1 = versions.find((v) => v.version === 'v1.0');
    assert.ok(v1);

    // 3. MEMBER cannot create eval case via HTTP (403)
    const denied = await apiJson(baseUrl, memberAuth.token, 'POST', '/api/admin/platform/skill-evals/cases', {
      skillName,
      title: '越权测试',
    });
    assert.equal(denied.status, 403);

    // 4. Sandbox test records trace -> feedback -> promote -> eval run -> replay
    const testRun = await apiJson(baseUrl, execAuth.token, 'POST', '/api/admin/platform/skills/test', {
      skillName,
      input: { title: '合同付款审批测试' },
    });
    assert.equal(testRun.status, 200);

    const tracesRes = await apiJson(baseUrl, execAuth.token, 'GET', `/api/admin/platform/skill-traces?skillName=${encodeURIComponent(skillName)}`);
    assert.equal(tracesRes.status, 200);
    const traces = tracesRes.data.items as Array<{ id: string; channel: string }>;
    assert.equal(traces.length, 1);
    assert.equal(traces[0].channel, 'skill_factory_test');

    const fbRes = await apiJson(baseUrl, execAuth.token, 'POST', `/api/admin/platform/skill-traces/${traces[0].id}/feedback`, {
      label: 'unhelpful',
      note: '补充关键字检查',
    });
    assert.equal(fbRes.status, 200);

    const promoteRes = await apiJson(baseUrl, execAuth.token, 'POST', `/api/admin/platform/skill-traces/${traces[0].id}/promote-eval`, {
      expectedKeywords: ['合同付款审批测试'],
    });
    assert.equal(promoteRes.status, 201);

    const evalRunRes = await apiJson(baseUrl, execAuth.token, 'POST', '/api/admin/platform/skill-evals/run', {
      skillName,
      minPassRate: 1,
    });
    assert.equal(evalRunRes.status, 200);
    assert.equal(evalRunRes.data.passedGate, true);

    const replayRes = await apiJson(baseUrl, execAuth.token, 'POST', '/api/admin/platform/skill-evals/replay', {
      skillName,
    });
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.data.runMode, 'historical_replay');

    const rollbackRes = await apiJson(baseUrl, execAuth.token, 'POST', `/api/admin/platform/skills/${skillId}/versions/${v1.id}/rollback`);
    assert.equal(rollbackRes.status, 200);
    assert.equal((rollbackRes.data.skill as { version: string; displayName: string }).version, 'v1.0');
    assert.equal((rollbackRes.data.skill as { version: string; displayName: string }).displayName, 'HTTP闭环技能');

    const overviewRes = await apiJson(baseUrl, execAuth.token, 'GET', `/api/admin/platform/skill-evals/overview?skillName=${encodeURIComponent(skillName)}`);
    assert.equal(overviewRes.status, 200);
    assert.equal(overviewRes.data.evalCaseCount, 1);
    assert.equal(overviewRes.data.evalRunCount, 2);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    appCtx.db.close();
  }
});
