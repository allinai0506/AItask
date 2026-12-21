import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import { buildCapabilityContextFromAuth } from '../server/agents/capabilityContracts';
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

function futureIso(hours = 24): string {
  return new Date(Date.now() + hours * 3600 * 1000).toISOString();
}

test('Phase 2: migration 035 tables, append-only fence_decision_logs trigger, and CapabilityBus fence integration', async () => {
  const appCtx = createHAFlowApp({ dbPath: makeTempDbPath('haflow-p2-schema') });
  try {
    const tables = appCtx.db.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('approval_delegation_grants', 'fence_decision_logs', 'delegated_approval_executions')"
      )
      .all() as Array<{ name: string }>;
    assert.equal(tables.length, 3, 'All 3 migration 035 tables must exist');

    const execAuth = loginTestUser(appCtx, 'usr-shen');
    appCtx.platformAdmin.updateGovernancePolicy(
      { disabledSkillNames: ['knowledge.search_and_resolve'] },
      execAuth.user.name
    );

    // Invoking kill-switched skill via UnifiedCapabilityBus must go through UnifiedElectronicFence and log it
    const ctx = buildCapabilityContextFromAuth(execAuth, appCtx.security, { callerChannel: 'goal_agent' });
    const blocked = await appCtx.capabilityBus.invoke('knowledge.search_and_resolve', { query: '合同' }, ctx);
    assert.equal(blocked.status, 'blocked_policy');
    const fenceLogId = String(blocked.data.fenceLogId || '');
    assert.ok(fenceLogId.startsWith('FCL-'), 'Fence decision log id must be recorded and returned');

    const logs = appCtx.electronicFence.getRecentDecisionLogs(execAuth, { scope: 'enterprise' });
    const hit = logs.find((l) => l.id === fenceLogId);
    assert.ok(hit, 'Expected fence decision log entry');
    assert.equal(hit.outcome, 'deny');
    assert.equal(hit.channel, 'goal_agent');

    // Append-only triggers MUST forbid UPDATE and DELETE on fence_decision_logs
    assert.throws(
      () => appCtx.db.db.prepare('UPDATE fence_decision_logs SET outcome = ? WHERE id = ?').run('allow', fenceLogId),
      /append-only/i
    );
    assert.throws(
      () => appCtx.db.db.prepare('DELETE FROM fence_decision_logs WHERE id = ?').run(fenceLogId),
      /append-only/i
    );
  } finally {
    appCtx.db.close();
  }
});

test('Phase 2: delegated_auto enforces formal grant, owner match, 3-way ceiling, quotas, evidence, confidence, and risk flags', async () => {
  const appCtx = createHAFlowApp({ dbPath: makeTempDbPath('haflow-p2-delegated') });
  try {
    const execAuth = loginTestUser(appCtx, 'usr-shen');
    const otherAuth = loginTestUser(
      appCtx,
      (appCtx.db.getUsers().find((u) => u.id !== 'usr-shen' && u.active) || appCtx.db.getUsers()[1]).id
    );

    // 1. Forbidden: issuing grant for high-risk agent_step must be rejected
    assert.throws(
      () =>
        appCtx.electronicFence.createGrant(execAuth, {
          grantName: '非法高风险步骤自动放行',
          allowedTargetKinds: ['agent_step'],
          maxAmountWan: 1,
          validUntil: futureIso(24),
        }),
      /高风险 Agent 执行步骤/
    );

    // 2. Governance red line = 10万, Profile cap = 8万, Grant cap = 5万 => effective ceiling MUST be 5万
    appCtx.platformAdmin.updateGovernancePolicy({ approvalAmountThresholdWan: 10 }, execAuth.user.name);
    appCtx.approvalAgent.updateProfile(execAuth, {
      enabled: true,
      autonomyMode: 'batch_confirm',
      autoApproveMaxAmountWan: 8,
    });

    const grant = appCtx.electronicFence.createGrant(execAuth, {
      grantName: '日常小额验收授权书',
      allowedTargetKinds: ['work_acceptance', 'weaver_e9_workflow'],
      allowedDecisions: ['approve'],
      maxAmountWan: 5,
      maxDailyActions: 2,
      maxDailyAmountWan: 6,
      requireEvidenceCount: 1,
      minConfidence: 0.85,
      requireZeroRiskFlags: true,
      validUntil: futureIso(48),
    });
    assert.equal(grant.status, 'active');

    // Prepare 3 clean 待验收 WorkItems with complete seven elements and attached evidence
    const baseWi = appCtx.db.getWorkItems()[0];
    const makeReadyWorkItem = (id: string, title: string, evidenceIds: string[]) => {
      const wi = {
        ...baseWi,
        id,
        title,
        objective: title,
        status: '待验收' as const,
        ownerId: baseWi.ownerId,
        startDate: '2026-12-01',
        dueDate: '2026-12-30',
        priority: 'P2' as const,
        acceptanceCriteria: '交付物齐全且核验无误',
        projectId: baseWi.projectId,
        evidenceIds,
        lastUpdatedAt: new Date().toISOString(),
      };
      appCtx.db.upsertWorkItem(wi);
      return wi;
    };
    const ev1 = {
      id: 'EV-P2-1',
      type: '验收记录' as const,
      title: '交付验收佐证 1',
      summary: '已完成交付',
      sourceSystem: '人工提交' as const,
      sourceExternalId: 'P2-1',
      createdAt: new Date().toISOString(),
      createdBy: execAuth.user.name,
    };
    appCtx.db.upsertEvidence(ev1);
    makeReadyWorkItem('WI-P2-OK1', '常规运维巡检验收 2万元', ['EV-P2-1']);
    makeReadyWorkItem('WI-P2-OK2', '办公用品采购验收 3万元', ['EV-P2-1']);
    makeReadyWorkItem('WI-P2-OK3', '例行保洁服务验收 0.5万元', ['EV-P2-1']);
    makeReadyWorkItem('WI-P2-NOEV', '无佐证材料验收 1万元', []);
    makeReadyWorkItem('WI-P2-BIG', '年度服务器采购合同 6万元', ['EV-P2-1']);
    makeReadyWorkItem('WI-P2-NOAMT', '供应商付款合同验收', ['EV-P2-1']);

    // 3. While still in batch_confirm mode, delegated execution MUST fail closed
    await assert.rejects(
      () =>
        appCtx.approvalAgent.executeDelegatedApprovals(execAuth, {
          grantId: grant.id,
          items: [{ targetKind: 'work_acceptance', targetId: 'WI-P2-OK1', decision: 'approve', confidence: 0.95 }],
        }),
      /delegated_auto/
    );

    // Switch to delegated_auto mode
    appCtx.approvalAgent.updateProfile(execAuth, { autonomyMode: 'delegated_auto' });

    // 4. Cross-user impersonation using someone else's grant MUST be blocked by fence
    appCtx.approvalAgent.updateProfile(otherAuth, { enabled: true, autonomyMode: 'delegated_auto' });
    const hijackRes = await appCtx.approvalAgent.executeDelegatedApprovals(otherAuth, {
      grantId: grant.id,
      items: [{ targetKind: 'work_acceptance', targetId: 'WI-P2-OK1', decision: 'approve', confidence: 0.99 }],
    });
    assert.equal(hijackRes.executedCount, 0);
    assert.equal(hijackRes.blockedFenceCount, 1);
    assert.equal(hijackRes.results[0].fenceOutcome, 'deny');

    // 5. Run batch through fence: OK1 passes (2万), NOEV blocked (no evidence), BIG blocked (>5万),
    //    NOAMT blocked (financial title missing amount), LOW_CONF blocked, RISK_FLAG blocked
    const batch1 = await appCtx.approvalAgent.executeDelegatedApprovals(execAuth, {
      grantId: grant.id,
      items: [
        { targetKind: 'work_acceptance', targetId: 'WI-P2-OK1', decision: 'approve', amountWan: 2, confidence: 0.94 },
        { targetKind: 'work_acceptance', targetId: 'WI-P2-NOEV', decision: 'approve', amountWan: 1, confidence: 0.94 },
        { targetKind: 'work_acceptance', targetId: 'WI-P2-BIG', decision: 'approve', amountWan: 6, confidence: 0.96 },
        { targetKind: 'work_acceptance', targetId: 'WI-P2-NOAMT', decision: 'approve', confidence: 0.96 },
        { targetKind: 'work_acceptance', targetId: 'WI-P2-OK2', decision: 'approve', amountWan: 3, confidence: 0.6 },
        { targetKind: 'work_acceptance', targetId: 'WI-P2-OK2', decision: 'approve', amountWan: 3, confidence: 0.95, riskFlags: ['异常加急'] },
        { targetKind: 'work_acceptance', targetId: 'WI-P2-OK2', decision: 'reject', amountWan: 3, confidence: 0.95 },
      ],
    });
    assert.equal(batch1.executedCount, 1, 'Only WI-P2-OK1 should execute');
    assert.equal(batch1.blockedFenceCount, 6, 'All 6 out-of-fence items must escalate/block');

    const ok1After = appCtx.db.getWorkItems().find((w) => w.id === 'WI-P2-OK1');
    assert.equal(ok1After?.status, '已完成');
    assert.ok(ok1After?.acceptedBy?.includes('代 '), 'acceptedBy must transparently record delegation');

    // Audit log must show actorType='agent' with grantId and fenceLogId
    const auditHit = appCtx.db.getAuditLogs().find((a) => a.entityId === 'WI-P2-OK1' && a.action === '授权代理自动验收通过');
    assert.ok(auditHit, 'Expected delegated audit entry');
    assert.equal(auditHit.actorType, 'agent');
    assert.ok(auditHit.detail.includes(`grantId=${grant.id}`));

    // 6. Daily quota enforcement: OK2 (3万) executes (total 2/2, 5万/6万); OK3 hits daily action quota
    const batch2 = await appCtx.approvalAgent.executeDelegatedApprovals(execAuth, {
      grantId: grant.id,
      items: [
        { targetKind: 'work_acceptance', targetId: 'WI-P2-OK2', decision: 'approve', amountWan: 3, confidence: 0.95 },
        { targetKind: 'work_acceptance', targetId: 'WI-P2-OK3', decision: 'approve', amountWan: 0.5, confidence: 0.95 },
      ],
    });
    assert.equal(batch2.executedCount, 1);
    assert.equal(batch2.blockedFenceCount, 1);
    assert.ok(batch2.results[1].triggeredRules?.some((r) => r.ruleCode === 'DAILY_ACTION_QUOTA_EXCEEDED'));

    // 7. Revoking grant acts as instant kill-switch
    const revoked = appCtx.electronicFence.revokeGrant(execAuth, grant.id, '业务调整收回授权');
    assert.equal(revoked.status, 'revoked');
    const afterRevoke = await appCtx.approvalAgent.executeDelegatedApprovals(execAuth, {
      grantId: grant.id,
      items: [{ targetKind: 'work_acceptance', targetId: 'WI-P2-OK3', decision: 'approve', amountWan: 0.5, confidence: 0.99 }],
    });
    assert.equal(afterRevoke.executedCount, 0);
    assert.equal(afterRevoke.results[0].fenceOutcome, 'deny');
  } finally {
    appCtx.db.close();
  }
});

test('Phase 2: Weaver E9 delegated approval enforces fail-closed without creds and rejects unconfirmed direct calls', async () => {
  const appCtx = createHAFlowApp({ dbPath: makeTempDbPath('haflow-p2-e9') });
  try {
    const execAuth = loginTestUser(appCtx, 'usr-shen');

    // Direct call without humanConfirmed and without delegation proof MUST fail closed
    const directBlocked = await appCtx.weaverOaService.executeControlledWorkflowAction({
      action: 'submit',
      requestId: '123456',
      remark: '尝试绕过门禁',
      humanConfirmed: false,
      actorId: execAuth.user.id,
      actorName: execAuth.user.name,
    });
    assert.equal(directBlocked.ok, false);
    assert.match(directBlocked.errorMessage || '', /安全门禁拦截/);

    // With valid delegation grant but NO live E9 credentials -> honest external_env_required (NEVER fake success!)
    appCtx.approvalAgent.updateProfile(execAuth, {
      enabled: true,
      autonomyMode: 'delegated_auto',
      autoApproveMaxAmountWan: 5,
    });
    const grant = appCtx.electronicFence.createGrant(execAuth, {
      grantName: '泛微 E9 小额审批代理授权',
      allowedTargetKinds: ['weaver_e9_workflow'],
      allowedSystemKeys: ['weaver_e9'],
      allowedProcessCodes: ['wf_expense_pay_e9'],
      allowedDecisions: ['approve'],
      maxAmountWan: 3,
      validUntil: futureIso(24),
    });

    const e9Run = await appCtx.approvalAgent.executeDelegatedApprovals(execAuth, {
      grantId: grant.id,
      items: [
        {
          targetKind: 'weaver_e9_workflow',
          targetId: '987654',
          systemKey: 'weaver_e9',
          processCode: 'wf_expense_pay_e9',
          decision: 'approve',
          amountWan: 1.8,
          confidence: 0.96,
          evidenceCount: 2,
          evidenceRefs: ['发票-001', '验收单-002'],
        },
        {
          targetKind: 'weaver_e9_workflow',
          targetId: '987655',
          systemKey: 'weaver_e9',
          processCode: 'wf_other_process',
          decision: 'approve',
          amountWan: 1.0,
          confidence: 0.96,
          evidenceCount: 2,
        },
      ],
    });
    assert.equal(e9Run.executedCount, 0, 'Unconfigured E9 MUST NOT fake success');
    assert.equal(e9Run.externalEnvRequiredCount, 1, 'In-fence E9 item must return external_env_required');
    assert.equal(e9Run.blockedFenceCount, 1, 'Out-of-process E9 item must be blocked by fence');
    assert.equal(e9Run.results[0].executionStatus, 'external_env_required');
    assert.equal(e9Run.results[1].executionStatus, 'blocked_fence');
  } finally {
    appCtx.db.close();
  }
});

test('Phase 2: Weaver E9 delegated_auto executes real mock submitRequest and audits as agent with grantId & fenceLogId', async () => {
  const prevAllowlist = process.env.CONNECTOR_INTRANET_ALLOWLIST;
  process.env.CONNECTOR_INTRANET_ALLOWLIST = 'mock-e9.local';
  const calls: Array<{ url: string; body: string }> = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? init.body : '';
    calls.push({ url, body });
    if (url.includes('/api/ec/dev/auth/regist')) {
      return new Response(
        JSON.stringify({ code: '0', status: true, spk: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA', secrit: 'mock-secret' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/ec/dev/auth/applytoken')) {
      return new Response(
        JSON.stringify({ code: '0', status: true, token: 'mock-e9-token', remain: 1800 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/workflow/paService/submitRequest')) {
      return new Response(
        JSON.stringify({ code: 'SUCCESS', status: true, msg: 'ok' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ error: 'unexpected url' }), { status: 404 });
  };

  const cryptoMod = await import('node:crypto');
  const { publicKey } = cryptoMod.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rawSpk = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

  const fetchWithValidKey: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/api/ec/dev/auth/regist')) {
      const body = typeof init?.body === 'string' ? init.body : '';
      calls.push({ url, body });
      return new Response(
        JSON.stringify({ code: '0', status: true, spk: rawSpk, secrit: 'mock-secret' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return mockFetch(input, init);
  };

  const appCtx = createHAFlowApp({
    dbPath: makeTempDbPath('haflow-p2-e9-live'),
    fetchImpl: fetchWithValidKey,
  });
  try {
    const execAuth = loginTestUser(appCtx, 'usr-shen');
    appCtx.weaverOaService.saveConfig(
      {
        enabled: true,
        apiBaseUrl: 'https://mock-e9.local',
        appId: 'HAFlow-E9-TEST',
        defaultUserId: '10086',
        strictUserMapping: false,
      },
      execAuth.user.id,
      execAuth.user.name
    );

    appCtx.approvalAgent.updateProfile(execAuth, {
      enabled: true,
      autonomyMode: 'delegated_auto',
      autoApproveMaxAmountWan: 5,
    });
    const grant = appCtx.electronicFence.createGrant(execAuth, {
      grantName: '泛微 E9 实盘回写代理授权',
      allowedTargetKinds: ['weaver_e9_workflow'],
      allowedSystemKeys: ['weaver_e9'],
      allowedProcessCodes: ['wf_expense_pay_e9'],
      allowedDecisions: ['approve'],
      maxAmountWan: 3,
      validUntil: futureIso(24),
    });

    const res = await appCtx.approvalAgent.executeDelegatedApprovals(execAuth, {
      grantId: grant.id,
      items: [
        {
          targetKind: 'weaver_e9_workflow',
          targetId: '20260807',
          systemKey: 'weaver_e9',
          processCode: 'wf_expense_pay_e9',
          decision: 'approve',
          amountWan: 1.5,
          confidence: 0.96,
          evidenceCount: 2,
          evidenceRefs: ['HT-2026-01', 'FP-2026-09'],
          note: '证据齐全，授权代理自动通过',
        },
      ],
    });
    assert.equal(res.executedCount, 1);
    assert.equal(res.results[0].executionStatus, 'executed');
    assert.equal(res.results[0].ok, true);

    const submitCall = calls.find((c) => c.url.includes('/api/workflow/paService/submitRequest'));
    assert.ok(submitCall, 'Expected submitRequest HTTP call to mock E9');
    assert.ok(submitCall.body.includes('requestId=20260807'));

    const audit = appCtx.db.getAuditLogs().find((l) => l.action === '授权代理提交泛微 E9 流程');
    assert.ok(audit, 'Expected agent audit entry for Weaver E9 submitRequest');
    assert.equal(audit.actorType, 'agent');
    assert.equal(audit.result, '成功');
    assert.ok(audit.detail.includes(`grantId=${grant.id}`));
    assert.ok(audit.detail.includes(`fenceLogId=${res.results[0].fenceLogId}`));
  } finally {
    if (prevAllowlist === undefined) delete process.env.CONNECTOR_INTRANET_ALLOWLIST;
    else process.env.CONNECTOR_INTRANET_ALLOWLIST = prevAllowlist;
    appCtx.db.close();
  }
});
