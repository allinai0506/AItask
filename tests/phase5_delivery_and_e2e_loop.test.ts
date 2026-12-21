import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import { buildCapabilityContextFromAuth } from '../server/agents/capabilityContracts';
import type { AuthContext } from '../server/security/auditAndRbac';
import { resolveEnabledCapabilityPacks } from '../src/utils/capabilities';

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

test('Phase 5: e9-lite is explicitly positioned as scenario_copilot while ai-hub delivers complete AI Hub', async () => {
  const e9Lite = resolveEnabledCapabilityPacks('e9-lite');
  assert.equal(e9Lite.profileId, 'e9-lite');
  assert.equal(e9Lite.isLite, true);
  assert.deepEqual(e9Lite.enabledPacks, ['core', 'pack-approval', 'pack-knowledge']);
  assert.equal(e9Lite.delivery?.tier, 'scenario_copilot');
  assert.equal(e9Lite.delivery?.aiHubComplete, false);
  assert.equal(e9Lite.delivery?.upgradeTargetProfile, 'ai-hub');

  const aiHub = resolveEnabledCapabilityPacks('ai-hub');
  assert.equal(aiHub.profileId, 'ai-hub');
  assert.equal(aiHub.isLite, true);
  assert.deepEqual(aiHub.enabledPacks, ['core', 'pack-approval', 'pack-knowledge', 'pack-agents', 'pack-aibase']);
  assert.deepEqual(aiHub.disabledPacks, ['pack-tasks']);
  assert.equal(aiHub.delivery?.tier, 'ai_hub');
  assert.equal(aiHub.delivery?.aiHubComplete, true);
  assert.equal(aiHub.delivery?.upgradeTargetProfile, 'full');

  assert.equal(resolveEnabledCapabilityPacks('e9-ai-hub').profileId, 'ai-hub');
  assert.equal(resolveEnabledCapabilityPacks('standard-hub').profileId, 'ai-hub');
  assert.equal(resolveEnabledCapabilityPacks('core,pack-approval,pack-knowledge,pack-agents,pack-aibase').profileId, 'ai-hub');

  const full = resolveEnabledCapabilityPacks('full');
  assert.equal(full.delivery?.tier, 'full_suite');
  assert.equal(full.delivery?.aiHubComplete, true);
  assert.equal(full.delivery?.upgradeTargetProfile, null);

  // Verify runtime HTTP gating in ai-hub vs e9-lite
  const appLite = createHAFlowApp({ dbPath: makeTempDbPath('haflow-p5-lite'), enabledPacks: 'e9-lite' });
  try {
    const liteReadiness = appLite.deliveryAcceptance.evaluateReadiness();
    assert.equal(liteReadiness.aiHubComplete, false);
    assert.ok(liteReadiness.positioningGapWarning && liteReadiness.positioningGapWarning.includes('ai-hub'));
    const busProbe = liteReadiness.probes.find((p) => p.key === 'capability_bus_mcp_unified');
    assert.equal(busProbe?.status, 'not_applicable');
  } finally {
    appLite.db.close();
  }

  const appHub = createHAFlowApp({ dbPath: makeTempDbPath('haflow-p5-hub'), enabledPacks: 'ai-hub' });
  const server = http.createServer(appHub.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const execAuth = loginTestUser(appHub, 'usr-shen');
    const capsRes = await fetch(`${baseUrl}/api/system/capabilities`);
    assert.equal(capsRes.status, 200);
    const caps = (await capsRes.json()) as {
      profileId: string;
      delivery: { tier: string; aiHubComplete: boolean };
    };
    assert.equal(caps.profileId, 'ai-hub');
    assert.equal(caps.delivery.tier, 'ai_hub');
    assert.equal(caps.delivery.aiHubComplete, true);

    // pack-tasks is disabled in ai-hub
    const tasksRes = await apiJson(baseUrl, execAuth.token, 'GET', '/api/workitems');
    assert.equal(tasksRes.status, 404);
    assert.equal(tasksRes.data.code, 'CAPABILITY_PACK_DISABLED');

    // pack-aibase (ontology) & pack-agents (skills) are enabled in ai-hub
    const ontoRes = await apiJson(baseUrl, execAuth.token, 'GET', '/api/ai-base/m2/ontology/graph');
    assert.equal(ontoRes.status, 200);
    const skillsRes = await apiJson(baseUrl, execAuth.token, 'GET', '/api/admin/platform/skills');
    assert.equal(skillsRes.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    appHub.db.close();
  }
});

test('Phase 5: delivery acceptance checklist enforces honesty, RBAC 403, audit log, and exports report', async () => {
  const appCtx = createHAFlowApp({
    dbPath: makeTempDbPath('haflow-p5-checklist'),
    enabledPacks: 'ai-hub',
    embedAllowedOrigins: 'https://oa.xinghai.internal',
  });
  const server = http.createServer(appCtx.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const execAuth = loginTestUser(appCtx, 'usr-shen');
    const memberAuth = loginTestUser(appCtx, findMemberUserId(appCtx));

    // Migration 038 exists
    const tableRow = appCtx.db.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='delivery_acceptance_checks'")
      .get() as { name?: string } | undefined;
    assert.equal(tableRow?.name, 'delivery_acceptance_checks');

    // Catalog API
    const catRes = await apiJson(baseUrl, execAuth.token, 'GET', '/api/admin/platform/delivery/catalog');
    assert.equal(catRes.status, 200);
    const profiles = catRes.data.profiles as Array<{ profileId: string; active: boolean }>;
    assert.equal(profiles.length, 5);
    assert.equal(profiles.find((p) => p.active)?.profileId, 'ai-hub');

    // Readiness honestly marks missing external LLM & Weaver creds as external_env_required
    const readyRes = await apiJson(baseUrl, execAuth.token, 'GET', '/api/admin/platform/delivery/readiness');
    assert.equal(readyRes.status, 200);
    assert.equal(readyRes.data.positioningGapWarning, null);
    assert.equal(readyRes.data.readyForProduction, false);
    const probes = readyRes.data.probes as Array<{ key: string; status: string }>;
    assert.equal(probes.find((p) => p.key === 'embed_csp_allowlist')?.status, 'passed');
    assert.equal(probes.find((p) => p.key === 'weaver_e9_rsa_live')?.status, 'external_env_required');

    // MEMBER gets 403 on checklist sign-off
    const denied = await apiJson(
      baseUrl,
      memberAuth.token,
      'PATCH',
      '/api/admin/platform/delivery/checklist/delegated_auto_production_signoff',
      { status: 'passed', evidenceSummary: '越权签收' }
    );
    assert.equal(denied.status, 403);

    // External check requires evidence note when marking passed
    const missingEvidence = await apiJson(
      baseUrl,
      execAuth.token,
      'PATCH',
      '/api/admin/platform/delivery/checklist/weaver_e9_rsa_live',
      { status: 'passed' }
    );
    assert.equal(missingEvidence.status, 400);

    // Manual sign-off succeeds & writes audit log
    const signed = await apiJson(
      baseUrl,
      execAuth.token,
      'PATCH',
      '/api/admin/platform/delivery/checklist/delegated_auto_production_signoff',
      {
        status: 'passed',
        ownerName: '沈明哲',
        evidenceSummary: '已确认单笔 <= 5 万且必须具备 1 条以上证据',
        note: '业务负责人现场签字通过',
      }
    );
    assert.equal(signed.status, 200);
    assert.equal(signed.data.status, 'passed');
    assert.ok(signed.data.signedAt);

    const audit = appCtx.db.getAuditLogs().find((l) => l.entityId === 'delegated_auto_production_signoff');
    assert.ok(audit, 'Expected sign-off audit log');

    // Export report includes markdown summary & honest boundaries
    const reportRes = await apiJson(baseUrl, execAuth.token, 'GET', '/api/admin/platform/delivery/report');
    assert.equal(reportRes.status, 200);
    assert.ok(String(reportRes.data.markdownSummary || '').includes('HAFlow 标准化客户交付验收报告'));
    assert.ok(Array.isArray(reportRes.data.honestBoundaries) && (reportRes.data.honestBoundaries as string[]).length >= 3);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    appCtx.db.close();
  }
});

test('Phase 5 Golden E2E Loop: Custom Skill -> MCP Ontology -> Fence -> Eval -> Delegated E9 Guard -> Feedback -> Replay -> Readiness', async () => {
  const appCtx = createHAFlowApp({
    dbPath: makeTempDbPath('haflow-p5-golden-loop'),
    enabledPacks: 'ai-hub',
    embedAllowedOrigins: 'https://oa.xinghai.internal',
  });
  try {
    const execAuth = loginTestUser(appCtx, 'usr-shen');

    // Step 1: Manager creates custom skill bound to read-only ontology MCP tool + v1.0 snapshot
    const createdSkill = appCtx.platformAdmin.createCustomSkill({
      slug: 'e9_contract_payment_guard',
      displayName: 'E9 合同付款业务核验',
      description: '通过企业本体 MCP 工具核查合同-发票-付款关系并辅助审批',
      executionMode: 'knowledge_evidence_check',
      boundBuckets: ['制度与红线'],
      boundMcpToolIds: ['haflow.ontology.inspect'],
      instructions: '核查合同关联发票与付款证据并提示风险',
      version: 'v1.0',
      actorName: execAuth.user.name,
    });
    const v1 = appCtx.skillEvolution.snapshotCustomSkill(createdSkill.id, {
      changeSummary: 'Golden E2E 初始版本',
      actorName: execAuth.user.name,
    });
    assert.equal(v1.version, 'v1.0');

    // Step 2: Golden eval case & baseline eval run
    const evalCase = appCtx.skillEvolution.createEvalCase(execAuth, {
      skillName: createdSkill.skillName,
      title: '合同付款本体核验基线',
      input: { query: 'contract', objectKey: 'contract', maxDepth: 2 },
      expectedStatus: 'succeeded',
      expectedKeywords: ['contract'],
      minEvidenceCount: 1,
    });
    const baselineEval = await appCtx.skillEvolution.runEvalSuite(execAuth, {
      skillName: createdSkill.skillName,
      minPassRate: 1,
    });
    assert.equal(baselineEval.passedGate, true, `Expected baseline eval pass, got reasons: ${JSON.stringify(baselineEval.caseResults[0]?.reasons)}`);

    // Step 3: Execute through UnifiedCapabilityBus (Skill -> MCP ontology -> ElectronicFence)
    const capCtx = buildCapabilityContextFromAuth(execAuth, appCtx.security, { callerChannel: 'goal_agent' });
    const busOut = await appCtx.capabilityBus.invoke(
      createdSkill.skillName,
      { query: 'contract', objectKey: 'contract', maxDepth: 2 },
      capCtx
    );
    assert.equal(busOut.status, 'succeeded', `Expected capabilityBus succeeded, got ${busOut.status}: ${busOut.errorMessage || busOut.summary}`);

    const fenceLogs = appCtx.electronicFence.getRecentDecisionLogs(execAuth, { limit: 10 });
    assert.ok(fenceLogs.length >= 1, 'Expected append-only fence decision log');

    // Step 4: Formal delegated approval grant -> Weaver E9 target stays honestly external_env_required without creds
    appCtx.approvalAgent.updateProfile(execAuth, {
      autonomyMode: 'delegated_auto',
      autoApproveMaxAmountWan: 10,
    });
    const validFrom = new Date(Date.now() - 60_000).toISOString();
    const validUntil = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const grant = appCtx.electronicFence.createGrant(execAuth, {
      agentId: 'approval-agent-e9',
      grantName: '小额合同付款授权试点',
      allowedTargetKinds: ['weaver_e9_workflow'],
      allowedSystemKeys: ['weaver_e9'],
      allowedProcessCodes: ['wf_contract_pay'],
      allowedDecisions: ['approve'],
      maxAmountWan: 5,
      maxDailyActions: 10,
      maxDailyAmountWan: 20,
      requireEvidenceCount: 1,
      minConfidence: 0.8,
      requireZeroRiskFlags: true,
      validFrom,
      validUntil,
    });
    const delegatedRun = await appCtx.approvalAgent.executeDelegatedApprovals(execAuth, {
      grantId: grant.id,
      items: [
        {
          targetKind: 'weaver_e9_workflow',
          targetId: 'REQ-E9-2026-001',
          decision: 'approve',
          systemKey: 'weaver_e9',
          processCode: 'wf_contract_pay',
          amountWan: 2.5,
          confidence: 0.92,
          evidenceCount: 2,
          evidenceRefs: ['contract:HT-2026-01', 'invoice:FP-2026-09'],
          riskFlags: [],
          note: '符合合同付款节点且无风险标记',
        },
      ],
    });
    assert.equal(delegatedRun.totalRequested, 1);
    assert.equal(delegatedRun.externalEnvRequiredCount, 1, 'Without real Weaver E9 creds, delegated approval must fail-closed as external_env_required');

    // Step 5: Human feedback on trace -> promote to eval case -> historical replay
    const traces = appCtx.skillEvolution.listTraces(execAuth, { skillName: createdSkill.skillName });
    assert.ok(traces.length >= 1, 'Expected auto-recorded execution trace from CapabilityBus invocation');
    appCtx.skillEvolution.recordTraceFeedback(execAuth, traces[0].id, {
      label: 'corrected',
      note: '确保返回本体关联对象信息',
    });
    const promoted = appCtx.skillEvolution.promoteTraceToEvalCase(execAuth, traces[0].id, {
      expectedKeywords: ['contract'],
    });
    assert.equal(promoted.sourceOrigin, 'feedback');
    assert.ok(promoted.id !== evalCase.id);

    const replay = await appCtx.skillEvolution.replayHistoricalTraces(execAuth, {
      skillName: createdSkill.skillName,
    });
    assert.equal(replay.runMode, 'historical_replay');
    assert.equal(replay.regressionCount, 0);

    // Step 6: Delivery readiness recognizes the full E2E fusion loop proof
    const readiness = appCtx.deliveryAcceptance.evaluateReadiness();
    assert.equal(readiness.aiHubComplete, true);
    assert.equal(readiness.readyForPilot, true);
    assert.equal(readiness.probes.find((p) => p.key === 'e2e_custom_skill_mcp_fence_verified')?.status, 'passed');
    assert.equal(readiness.probes.find((p) => p.key === 'capability_bus_mcp_unified')?.status, 'passed');
    assert.equal(readiness.probes.find((p) => p.key === 'electronic_fence_append_only')?.status, 'passed');
    assert.equal(readiness.probes.find((p) => p.key === 'enterprise_ontology_core')?.status, 'passed');
    assert.equal(readiness.probes.find((p) => p.key === 'skill_evolution_closed_loop')?.status, 'passed');
    assert.ok(readiness.metrics.customSkillCount >= 1);
    assert.ok(readiness.metrics.skillVersionCount >= 1);
    assert.ok(readiness.metrics.skillEvalRunCount >= 2);
    assert.ok(readiness.metrics.fenceLogCount >= 2);
  } finally {
    appCtx.db.close();
  }
});
