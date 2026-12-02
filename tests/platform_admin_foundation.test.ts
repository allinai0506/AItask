import assert from 'node:assert/strict';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import {
  EnterpriseLLMClient,
  LLMCallOptions,
  LLMCallResult,
  LLMConfigurationError,
} from '../server/llm/llmClient';

class UnconfiguredLLM extends EnterpriseLLMClient {
  public override async generateJson<T>(): Promise<never> {
    throw new LLMConfigurationError('测试环境未配置真实大模型密钥，按 Fail-Closed 返回 503');
  }
}

class CustomSkillGoalAgentLLM extends EnterpriseLLMClient {
  private callCount = 0;

  public override async generateJson<T>(options: LLMCallOptions): Promise<LLMCallResult<T>> {
    this.callCount++;
    if (this.callCount === 1) {
      assert.ok(
        options.userPrompt.includes('custom.bid_verify_demo'),
        'GoalAgent prompt must dynamically expose newly created custom enterprise skill'
      );
      assert.ok(
        options.systemInstruction.includes('30 万元'),
        'GoalAgent system instruction must reflect updated governance approval threshold (30 万元)'
      );
      return {
        model: 'stub-platform-admin-model',
        provider: 'gemini',
        latencyMs: 8,
        data: {
          decision: 'call_skill',
          planSummary: '调用企业自建的招标资质原件核验技能，并遵循单轮自主治理策略直接汇总。',
          thought: '发现企业自建技能 custom.bid_verify_demo，直接调用它核验资质与红线规则。',
          skillName: 'custom.bid_verify_demo',
          skillInput: { bidRequirement: '光伏 EPC 资质与预付款红线' },
        } as unknown as T,
      };
    }

    // Because maxAutonomousRounds=1, callCount=2 must be the final synthesis round!
    return {
      model: 'stub-platform-admin-model',
      provider: 'gemini',
      latencyMs: 8,
      data: {
        planSummary: '已按治理策略（上限 1 轮）完成企业自建技能核验并输出研判结论。',
        executiveReport: '# 企业自建技能核验报告\n\n已调用 `custom.bid_verify_demo` 完成真实知识与规则核验。',
        findings: [
          {
            category: '资质与红线核验',
            severity: '中',
            title: '已对照现行制度与档案完成招标前复核',
            evidenceSummary: '通过企业自定义技能命中现行制度与家底档案。',
            recommendation: '涉及超 30 万元事项按治理红线提交人工审批。',
            sources: ['企业自建技能：招标评分与资质核验'],
          },
        ],
        proposedActions: [],
      } as unknown as T,
    };
  }
}

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

async function loginAs(
  baseUrl: string,
  identifier: string
): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password: DEMO_PASSWORD }),
  });
  assert.equal(res.status, 200, `Login for ${identifier} should succeed`);
  const body = (await res.json()) as { token: string };
  assert.ok(body.token);
  return body.token;
}

test('Platform Admin Foundation: RBAC, Declarative Custom Skill CRUD, Sandbox Dry-Run, Fail-Closed LLM, and Live Governance Enforcement', async () => {
  const { app, db } = createHAFlowApp({
    dbPath: ':memory:',
    llmClient: new UnconfiguredLLM(),
  });
  const server = app.listen(0);
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const execToken = await loginAs(baseUrl, 'usr-shen');
    const memberToken = await loginAs(baseUrl, 'usr-he');

    // 1. Overview endpoint works with real SQLite metrics
    const ovRes = await fetch(`${baseUrl}/api/admin/platform/overview`, {
      headers: { Authorization: `Bearer ${execToken}` },
    });
    assert.equal(ovRes.status, 200);
    const ov = (await ovRes.json()) as {
      skills: { builtinCount: number; customTotalCount: number };
      governance: { enforceSevenElementsGate: boolean; maxAutonomousRounds: number };
      runtimeHealth: { dbOk: boolean; latestMigration: string };
    };
    assert.equal(ov.skills.builtinCount, 5);
    assert.equal(ov.skills.customTotalCount, 0);
    assert.equal(ov.governance.enforceSevenElementsGate, true);
    assert.equal(ov.runtimeHealth.dbOk, true);
    assert.equal(ov.runtimeHealth.latestMigration, '017_platform_admin_foundation.sql');

    // 2. Non-admin member cannot create custom skills or modify governance policy (strict 403 RBAC)
    const deniedSkill = await fetch(`${baseUrl}/api/admin/platform/skills`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${memberToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        slug: 'unauthorized_skill',
        displayName: '越权测试技能',
        description: '普通成员不允许创建企业级技能',
        executionMode: 'knowledge_evidence_check',
      }),
    });
    assert.equal(deniedSkill.status, 403);

    const deniedPolicy = await fetch(`${baseUrl}/api/admin/platform/governance`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${memberToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ maxAutonomousRounds: 5 }),
    });
    assert.equal(deniedPolicy.status, 403);

    // 3. Admin creates a declarative custom skill (knowledge_evidence_check)
    const createRes = await fetch(`${baseUrl}/api/admin/platform/skills`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        slug: 'bid_verify_demo',
        displayName: '招标评分与资质核验',
        category: '合规与文书',
        description: '对照公司家底业绩与现行红线制度核验招标资格与废标风险。',
        executionMode: 'knowledge_evidence_check',
        riskLevel: 'standard',
        inputFields: [{ key: 'bidRequirement', label: '招标要求', required: true }],
        boundBuckets: ['制度与红线', '公司家底与业绩'],
        boundRuleScenarios: ['采购合同', '招标文件核查'],
        boundProfileKinds: ['公司家底', '供应商'],
        includeLedgerContext: true,
        instructions: '核验现行制度与家底档案，屏蔽废止版本。',
      }),
    });
    assert.equal(createRes.status, 201);
    const createdSkill = (await createRes.json()) as { id: string; skillName: string; runCount: number };
    assert.equal(createdSkill.skillName, 'custom.bid_verify_demo');
    assert.equal(createdSkill.runCount, 0);

    // 4. Newly created custom skill is immediately visible in Goal Agent's live skill pool
    const poolRes = await fetch(`${baseUrl}/api/goal-agent/skills`, {
      headers: { Authorization: `Bearer ${execToken}` },
    });
    assert.equal(poolRes.status, 200);
    const pool = (await poolRes.json()) as { skills: Array<{ name: string; source?: string }> };
    assert.ok(
      pool.skills.some((s) => s.name === 'custom.bid_verify_demo' && s.source === 'custom'),
      'Custom enterprise skill must appear in Goal Agent skill catalog immediately'
    );

    // 5. Sandbox dry-run executes against real SQLite Knowledge Hub & increments runCount
    const testRes = await fetch(`${baseUrl}/api/admin/platform/skills/test`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        skillName: 'custom.bid_verify_demo',
        input: { bidRequirement: '预付款 质保金' },
      }),
    });
    assert.equal(testRes.status, 200);
    const testBody = (await testRes.json()) as { status: string; summary: string; evidenceCount: number };
    assert.equal(testBody.status, 'succeeded');
    assert.ok(testBody.summary.includes('招标评分与资质核验'));

    // 6. Strict Fail-Closed 503 when testing llm_grounded_analysis custom skill without LLM key
    const llmSkillRes = await fetch(`${baseUrl}/api/admin/platform/skills`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        slug: 'llm_risk_judge',
        displayName: '大模型专项风控研判',
        description: '需要调用大模型结合知识库输出专项风控结论',
        executionMode: 'llm_grounded_analysis',
        instructions: '严格按挂载证据研判',
      }),
    });
    assert.equal(llmSkillRes.status, 201);

    const llmDryRun = await fetch(`${baseUrl}/api/admin/platform/skills/test`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        skillName: 'custom.llm_risk_judge',
        input: { query: '合同风险' },
      }),
    });
    assert.equal(llmDryRun.status, 503);
    const llmErr = (await llmDryRun.json()) as { code?: string };
    assert.equal(llmErr.code, 'LLM_NOT_CONFIGURED');

    // 7. Governance Policy update: enforceSevenElementsGate stays locked true, disabled skills hidden
    const patchGov = await fetch(`${baseUrl}/api/admin/platform/governance`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        maxAutonomousRounds: 2,
        maxSkillsPerMission: 4,
        approvalAmountThresholdWan: 30,
        enforceSevenElementsGate: false, // must be ignored & locked true server-side
        disabledSkillNames: ['doc.zero_hallucination_draft'],
      }),
    });
    assert.equal(patchGov.status, 200);
    const updatedGov = (await patchGov.json()) as {
      maxAutonomousRounds: number;
      approvalAmountThresholdWan: number;
      enforceSevenElementsGate: boolean;
      disabledSkillNames: string[];
    };
    assert.equal(updatedGov.maxAutonomousRounds, 2);
    assert.equal(updatedGov.approvalAmountThresholdWan, 30);
    assert.equal(updatedGov.enforceSevenElementsGate, true);
    assert.deepEqual(updatedGov.disabledSkillNames, ['doc.zero_hallucination_draft']);

    // Verify disabled built-in skill is removed from Goal Agent skill pool
    const poolAfterDisable = await fetch(`${baseUrl}/api/goal-agent/skills`, {
      headers: { Authorization: `Bearer ${execToken}` },
    });
    const poolAfterBody = (await poolAfterDisable.json()) as { skills: Array<{ name: string }> };
    assert.ok(
      !poolAfterBody.skills.some((s) => s.name === 'doc.zero_hallucination_draft'),
      'Disabled skill must not appear in Goal Agent catalog'
    );
  } finally {
    server.close();
    db.close();
  }
});

test('GoalAgentEngine dynamically discovers & executes Enterprise Custom Skills under live Governance Policy', async () => {
  const { app, db } = createHAFlowApp({
    dbPath: ':memory:',
    llmClient: new CustomSkillGoalAgentLLM(),
  });
  const server = app.listen(0);
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const execToken = await loginAs(baseUrl, 'usr-shen');

    // Create custom enterprise skill
    const createRes = await fetch(`${baseUrl}/api/admin/platform/skills`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        slug: 'bid_verify_demo',
        displayName: '招标评分与资质核验',
        category: '合规与文书',
        description: '核验招标资格与现行制度红线',
        executionMode: 'knowledge_evidence_check',
        boundBuckets: ['制度与红线', '公司家底与业绩'],
      }),
    });
    assert.equal(createRes.status, 201);

    // Update governance policy: maxAutonomousRounds = 1, approval threshold = 30 万元
    const govRes = await fetch(`${baseUrl}/api/admin/platform/governance`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        maxAutonomousRounds: 1,
        approvalAmountThresholdWan: 30,
      }),
    });
    assert.equal(govRes.status, 200);

    // Run Goal Agent mission — must dynamically invoke custom.bid_verify_demo and cap at 1 round
    const runRes = await fetch(`${baseUrl}/api/goal-agent/missions/run`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        goalText: '帮我核验拟投标项目的资质要求与企业现行红线制度',
        focusArea: '招投标合规筹备',
      }),
    });
    assert.equal(runRes.status, 201);
    const mission = (await runRes.json()) as {
      steps: Array<{ skillName: string; status: string }>;
      findings: Array<{ title: string }>;
    };
    assert.equal(mission.steps.length, 1);
    assert.equal(mission.steps[0].skillName, 'custom.bid_verify_demo');
    assert.equal(mission.steps[0].status, 'succeeded');
    assert.equal(mission.findings.length, 1);
  } finally {
    server.close();
    db.close();
  }
});
