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
      connectors: { actionTemplateTotalCount: number };
      governance: { enforceSevenElementsGate: boolean; maxAutonomousRounds: number };
      runtimeHealth: { dbOk: boolean; latestMigration: string };
      onboardingChecklist: Array<{ id: string; status: string }>;
    };
    assert.equal(ov.skills.builtinCount, 5);
    assert.equal(ov.skills.customTotalCount, 0);
    assert.equal(ov.connectors.actionTemplateTotalCount, 0);
    assert.equal(ov.governance.enforceSevenElementsGate, true);
    assert.equal(ov.runtimeHealth.dbOk, true);
    const latestAppliedMigration = db.getAppliedMigrations().at(-1);
    assert.ok(latestAppliedMigration, 'The test database must have applied migrations');
    assert.equal(ov.runtimeHealth.latestMigration, latestAppliedMigration);
    assert.equal(ov.onboardingChecklist.length, 5);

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

test('Phase 2 Connector Action Templates: Env-Var-Only Secrets, SSRF Block, Fail-Closed, Write Guard & Zero-Code Skill Binding', async () => {
  const fetchCalls: Array<{ url: string; method: string; authHeader: string | null }> = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const headers = (init?.headers || {}) as Record<string, string>;
    fetchCalls.push({
      url,
      method: String(init?.method || 'GET'),
      authHeader: headers.Authorization || headers.authorization || null,
    });
    return new Response(
      JSON.stringify({
        ok: true,
        data: {
          supplier: '华东智造组件',
          payableBalance: 428000,
          overdueDays: 12,
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  class ConnectorSkillGoalAgentLLM extends EnterpriseLLMClient {
    private step = 0;
    public override async generateJson<T>(options: LLMCallOptions): Promise<LLMCallResult<T>> {
      this.step++;
      if (this.step === 1) {
        assert.ok(
          options.userPrompt.includes('custom.erp_payable_lookup'),
          'GoalAgent must see the custom connector_action_query skill'
        );
        return {
          model: 'stub-phase2-model',
          provider: 'gemini',
          latencyMs: 5,
          data: {
            decision: 'call_skill',
            planSummary: '调用企业配置的 ERP 实时应付余额查询技能取数。',
            thought: '直接调度 custom.erp_payable_lookup 读取外部连接器实时数据。',
            skillName: 'custom.erp_payable_lookup',
            skillInput: { supplier: 'huadong' },
          } as unknown as T,
        };
      }
      assert.ok(
        options.userPrompt.includes('428000'),
        'GoalAgent synthesis prompt must receive the live extracted ERP balance (428000)'
      );
      return {
        model: 'stub-phase2-model',
        provider: 'gemini',
        latencyMs: 5,
        data: {
          planSummary: '已完成 ERP 实时取数核验。',
          executiveReport: '# ERP 应付余额实时核验\n\n已查询到华东智造组件应付余额 428,000 元，逾期 12 天。',
          findings: [
            {
              category: '跨系统实时对账',
              severity: '中',
              title: '供应商存在 12 天逾期应付余额',
              evidenceSummary: '外部查询模板实时返回 payableBalance=428000, overdueDays=12。',
              recommendation: '核对对账单并按审批流排款。',
              sources: ['外部查询模板：金蝶应付余额查询'],
            },
          ],
          proposedActions: [],
        } as unknown as T,
      };
    }
  }

  const { app, db } = createHAFlowApp({
    dbPath: ':memory:',
    llmClient: new ConnectorSkillGoalAgentLLM(),
    fetchImpl: mockFetch,
  });
  const server = app.listen(0);
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const prevToken = process.env.TEST_PHASE2_ERP_TOKEN;
  delete process.env.TEST_PHASE2_ERP_TOKEN;

  try {
    const execToken = await loginAs(baseUrl, 'usr-shen');
    const memberToken = await loginAs(baseUrl, 'usr-he');
    const sources = db.getSources();
    assert.ok(sources.length > 0);
    const firstConnectorId = sources[0].id;

    // 1. Non-admin RBAC 403
    const deniedCreate = await fetch(`${baseUrl}/api/admin/platform/action-templates`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${memberToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        connectorId: firstConnectorId,
        displayName: '越权模板',
        description: '普通成员不允许新建连接器查询模板',
        pathTemplate: 'https://erp.example.com/api/ap',
      }),
    });
    assert.equal(deniedCreate.status, 403);

    // 2. Reject plaintext secret / invalid env var name
    const badEnv = await fetch(`${baseUrl}/api/admin/platform/action-templates`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        connectorId: firstConnectorId,
        displayName: '错误密钥格式测试',
        description: '验证禁止直接填入明文令牌',
        actionKind: 'read_query',
        httpMethod: 'GET',
        pathTemplate: 'https://erp.example.com/api/ap',
        authMode: 'bearer_env',
        authEnvVar: 'sk-live-secret-token-123',
      }),
    });
    assert.equal(badEnv.status, 400);

    // 3. SSRF Block on cloud metadata address (zero fetch calls)
    const ssrfCreate = await fetch(`${baseUrl}/api/admin/platform/action-templates`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        connectorId: firstConnectorId,
        slug: 'ssrf_probe_guard',
        displayName: 'SSRF 拦截验证模板',
        description: '测试指向云元数据地址必须被 URL 策略拦截',
        actionKind: 'read_query',
        httpMethod: 'GET',
        pathTemplate: 'http://169.254.169.254/latest/meta-data/',
        authMode: 'none',
      }),
    });
    assert.equal(ssrfCreate.status, 201);
    const ssrfTpl = (await ssrfCreate.json()) as { id: string };

    const ssrfTest = await fetch(`${baseUrl}/api/admin/platform/action-templates/${ssrfTpl.id}/test`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ params: {} }),
    });
    assert.equal(ssrfTest.status, 200);
    const ssrfRes = (await ssrfTest.json()) as { delivered: boolean; mode: string };
    assert.equal(ssrfRes.delivered, false);
    assert.equal(ssrfRes.mode, 'url_blocked');
    assert.equal(fetchCalls.length, 0, 'SSRF blocked request must never invoke outbound fetch');

    // 4. Write action permanently forces requiresHumanApproval & blocks without confirmWriteExecution
    const writeCreate = await fetch(`${baseUrl}/api/admin/platform/action-templates`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        connectorId: firstConnectorId,
        slug: 'erp_freeze_payment_test',
        displayName: 'ERP 冻结付款写入动作',
        description: '受控写入动作测试',
        actionKind: 'write_action',
        httpMethod: 'POST',
        pathTemplate: 'https://erp.example.com/api/freeze',
        authMode: 'none',
        bodyTemplate: '{"paymentNo": "{{paymentNo}}"}',
        requiresHumanApproval: false, // must be forced true server-side!
      }),
    });
    assert.equal(writeCreate.status, 201);
    const writeTpl = (await writeCreate.json()) as { id: string; requiresHumanApproval: boolean };
    assert.equal(writeTpl.requiresHumanApproval, true);

    const writeBlocked = await fetch(`${baseUrl}/api/admin/platform/action-templates/${writeTpl.id}/test`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ params: { paymentNo: 'PAY-001' } }),
    });
    assert.equal(writeBlocked.status, 200);
    const writeBlockedRes = (await writeBlocked.json()) as { delivered: boolean; mode: string };
    assert.equal(writeBlockedRes.delivered, false);
    assert.equal(writeBlockedRes.mode, 'approval_required');
    assert.equal(fetchCalls.length, 0);

    // 5. Read query Fail-Closed when env var is missing, then Live HTTP when env var is set
    const readCreate = await fetch(`${baseUrl}/api/admin/platform/action-templates`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        connectorId: firstConnectorId,
        slug: 'kingdee_ap_read_test',
        displayName: '金蝶应付余额查询',
        description: '按供应商查询 ERP 应付余额与逾期天数',
        actionKind: 'read_query',
        httpMethod: 'GET',
        pathTemplate: 'https://erp.example.com/api/ap?supplier={{supplier}}',
        authMode: 'bearer_env',
        authEnvVar: 'TEST_PHASE2_ERP_TOKEN',
        queryParams: [{ key: 'supplier', label: '供应商', required: true }],
        responseExtractPaths: ['data.payableBalance', 'data.overdueDays'],
      }),
    });
    assert.equal(readCreate.status, 201);
    const readTpl = (await readCreate.json()) as { id: string; envVarConfigured: boolean };
    assert.equal(readTpl.envVarConfigured, false);

    // Without env var -> Fail-Closed external_env_required
    const failClosedTest = await fetch(`${baseUrl}/api/admin/platform/action-templates/${readTpl.id}/test`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ params: { supplier: 'huadong' } }),
    });
    assert.equal(failClosedTest.status, 200);
    const fcRes = (await failClosedTest.json()) as { delivered: boolean; mode: string };
    assert.equal(fcRes.delivered, false);
    assert.equal(fcRes.mode, 'external_env_required');
    assert.equal(fetchCalls.length, 0);

    // Now set real env var and verify live HTTP execution + dot-path extraction
    process.env.TEST_PHASE2_ERP_TOKEN = 'real-test-erp-bearer-2026';
    const liveTest = await fetch(`${baseUrl}/api/admin/platform/action-templates/${readTpl.id}/test`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ params: { supplier: 'huadong' } }),
    });
    assert.equal(liveTest.status, 200);
    const liveRes = (await liveTest.json()) as {
      delivered: boolean;
      mode: string;
      httpStatus: number;
      extractedFields: Record<string, unknown>;
    };
    assert.equal(liveRes.delivered, true);
    assert.equal(liveRes.mode, 'live_http');
    assert.equal(liveRes.httpStatus, 200);
    assert.equal(liveRes.extractedFields['data.payableBalance'], 428000);
    assert.equal(liveRes.extractedFields['data.overdueDays'], 12);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].authHeader, 'Bearer real-test-erp-bearer-2026');

    // 6. Bind the action template to a zero-code custom skill (connector_action_query) & run inside GoalAgent
    const skillCreate = await fetch(`${baseUrl}/api/admin/platform/skills`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        slug: 'erp_payable_lookup',
        displayName: '供应商 ERP 应付余额实时核验',
        category: '跨系统核对',
        description: '调用金蝶应付余额只读模板核查供应商应付余额与超期天数',
        executionMode: 'connector_action_query',
        boundActionTemplateIds: [readTpl.id],
        inputFields: [{ key: 'supplier', label: '供应商', required: true }],
      }),
    });
    assert.equal(skillCreate.status, 201);
    const createdSkill = (await skillCreate.json()) as { boundActionTemplateIds: string[] };
    assert.deepEqual(createdSkill.boundActionTemplateIds, [readTpl.id]);

    // Dry-run custom skill directly
    const skillRun = await fetch(`${baseUrl}/api/admin/platform/skills/test`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        skillName: 'custom.erp_payable_lookup',
        input: { supplier: 'huadong' },
      }),
    });
    assert.equal(skillRun.status, 200);
    const skillRunBody = (await skillRun.json()) as {
      status: string;
      data: { deliveredCount: number; externalActionResults: Array<{ extractedFields: Record<string, unknown> }> };
    };
    assert.equal(skillRunBody.status, 'succeeded');
    assert.equal(skillRunBody.data.deliveredCount, 1);
    assert.equal(skillRunBody.data.externalActionResults[0].extractedFields['data.payableBalance'], 428000);

    // Run GoalAgent mission using this connector-bound custom skill
    const missionRes = await fetch(`${baseUrl}/api/goal-agent/missions/run`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        goalText: '实时查询华东智造组件在 ERP 中的应付余额与逾期天数',
        focusArea: '财务付款复核',
      }),
    });
    assert.equal(missionRes.status, 201);
    const mission = (await missionRes.json()) as {
      steps: Array<{ skillName: string; status: string }>;
      findings: Array<{ title: string }>;
    };
    assert.equal(mission.steps[0].skillName, 'custom.erp_payable_lookup');
    assert.equal(mission.steps[0].status, 'succeeded');
    assert.equal(mission.findings.length, 1);
  } finally {
    if (prevToken === undefined) {
      delete process.env.TEST_PHASE2_ERP_TOKEN;
    } else {
      process.env.TEST_PHASE2_ERP_TOKEN = prevToken;
    }
    server.close();
    db.close();
  }
});

test('AI Governance Center: Dashboard Telemetry, Skill Kill-Switch, Role Allowlist, Policy Simulator & Enterprise Amount Ceiling on Approval Agent', async () => {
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

    // 1. Governance dashboard returns real SQLite telemetry, 6 guardrails, roles & skills
    const dashRes = await fetch(`${baseUrl}/api/admin/platform/governance/dashboard`, {
      headers: { Authorization: `Bearer ${execToken}` },
    });
    assert.equal(dashRes.status, 200);
    const dash = (await dashRes.json()) as {
      stats: { totalSkills: number; activeSkills: number; globallyDisabledSkills: number; restrictedRolesCount: number };
      guardrails: Array<{ id: string; active: boolean }>;
      skills: Array<{ name: string }>;
      roles: Array<{ code: string }>;
    };
    assert.equal(dash.stats.totalSkills, 5);
    assert.equal(dash.stats.globallyDisabledSkills, 0);
    assert.equal(dash.guardrails.length, 6);
    assert.ok(dash.roles.some((r) => r.code === 'MEMBER'));

    // 2. Apply Kill-Switch on doc.zero_hallucination_draft + restrict MEMBER allowlist + set enterprise amount ceiling to 20 万元
    const patchRes = await fetch(`${baseUrl}/api/admin/platform/governance`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${execToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        approvalAmountThresholdWan: 20,
        disabledSkillNames: ['doc.zero_hallucination_draft'],
        roleSkillAllowlist: {
          MEMBER: ['knowledge.search_and_resolve'],
        },
      }),
    });
    assert.equal(patchRes.status, 200);

    // 3. Verify Policy Simulator catches Kill-Switch, Role Allowlist, Amount Ceiling, and Allowed Pass deterministically
    const simKilled = await fetch(`${baseUrl}/api/admin/platform/governance/simulate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ roleCode: 'EXECUTIVE', skillName: 'doc.zero_hallucination_draft', actionType: 'read_only' }),
    });
    assert.equal(simKilled.status, 200);
    const killedBody = (await simKilled.json()) as { verdict: string; triggeredRules: Array<{ ruleId: string }> };
    assert.equal(killedBody.verdict, 'blocked');
    assert.ok(killedBody.triggeredRules.some((r) => r.ruleId === 'global_kill_switch'));

    const simRoleDenied = await fetch(`${baseUrl}/api/admin/platform/governance/simulate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ roleCode: 'MEMBER', skillName: 'enterprise.cross_system_reconcile', actionType: 'read_only' }),
    });
    const roleDeniedBody = (await simRoleDenied.json()) as { verdict: string; triggeredRules: Array<{ ruleId: string }> };
    assert.equal(roleDeniedBody.verdict, 'blocked');
    assert.ok(roleDeniedBody.triggeredRules.some((r) => r.ruleId === 'governance_role_allowlist'));

    const simAmountEscalate = await fetch(`${baseUrl}/api/admin/platform/governance/simulate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ roleCode: 'MEMBER', skillName: 'knowledge.search_and_resolve', amountWan: 35, actionType: 'read_only' }),
    });
    const amountBody = (await simAmountEscalate.json()) as { verdict: string; triggeredRules: Array<{ ruleId: string }> };
    assert.equal(amountBody.verdict, 'escalated_to_human');
    assert.ok(amountBody.triggeredRules.some((r) => r.ruleId === 'amount_threshold'));

    const simAllowed = await fetch(`${baseUrl}/api/admin/platform/governance/simulate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ roleCode: 'MEMBER', skillName: 'knowledge.search_and_resolve', amountWan: 10, actionType: 'read_only' }),
    });
    const allowedBody = (await simAllowed.json()) as { verdict: string };
    assert.equal(allowedBody.verdict, 'allowed');

    // 4. Verify MEMBER live Goal Agent skill catalog only exposes allowed skill (knowledge.search_and_resolve)
    const memberSkillsRes = await fetch(`${baseUrl}/api/goal-agent/skills`, {
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    assert.equal(memberSkillsRes.status, 200);
    const memberSkills = (await memberSkillsRes.json()) as { skills: Array<{ name: string }> };
    assert.deepEqual(memberSkills.skills.map((s) => s.name), ['knowledge.search_and_resolve']);

    // 5. Verify Enterprise AI Governance amount ceiling (20 万元) CANNOT be bypassed by Personal Approval Agent profile (100 万元)
    const profRes = await fetch(`${baseUrl}/api/approval-agent/profile`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoApproveMaxAmountWan: 100 }),
    });
    assert.equal(profRes.status, 200);

    const projId = db.getProjects()[0]?.id || null;
    db.upsertWorkItem({
      id: 'WI-GOV-CAP-TEST',
      title: '光伏电站支架巡检验收（涉及金额 35 万元）',
      description: '例行巡检验收并附完整佐证材料，金额 35 万元',
      sourceSystem: '钉钉',
      sourceExternalId: 'WI-GOV-CAP-TEST',
      objective: '完成例行巡检验收（35 万元）',
      ownerId: 'usr-he',
      assigneeType: 'human',
      assigneeId: 'usr-he',
      departmentId: 'dept-ops',
      startDate: '2026-11-25',
      dueDate: '2026-12-10',
      priority: 'P2',
      acceptanceCriteria: '提交巡检报告',
      projectId: projId,
      status: '待验收',
      complexity: '中',
      effortPoints: 3,
      businessValueCategory: '合规风控',
      subtasks: [],
      comments: [],
      attachments: [],
      evidenceIds: ['EV-GOV-CAP-1'],
      lastUpdatedAt: '2026-12-03 10:00:00',
    });
    db.upsertEvidence({
      id: 'EV-GOV-CAP-1',
      type: '交付物附件',
      title: '支架巡检报告.pdf',
      summary: '已完成全部巡检指标核验',
      sourceSystem: '人工提交',
      sourceExternalId: 'EV-GOV-CAP-1',
      createdAt: '2026-12-03 10:00:00',
      createdBy: '何宇',
      relatedWorkItemId: 'WI-GOV-CAP-TEST',
    });

    const preReviewRes = await fetch(`${baseUrl}/api/approval-agent/pre-review`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ useAi: false }),
    });
    assert.equal(preReviewRes.status, 200);
    const preReview = (await preReviewRes.json()) as {
      items: Array<{ targetId: string; decision: string; riskFlags: string[]; reason: string }>;
    };
    const capItem = preReview.items.find((i) => i.targetId === 'WI-GOV-CAP-TEST');
    assert.ok(capItem, 'Seeded work item must appear in pre-review items');
    assert.equal(capItem.decision, 'must_review', 'Enterprise governance ceiling (20 万元) must override personal cap (100 万元)');
    assert.ok(capItem.riskFlags.includes('超企业治理金额红线'), 'Risk flags must explicitly record enterprise governance amount escalation');

    // 6. Verify dashboard reflects updated stats and policy change audit trail
    const dashAfterRes = await fetch(`${baseUrl}/api/admin/platform/governance/dashboard`, {
      headers: { Authorization: `Bearer ${execToken}` },
    });
    const dashAfter = (await dashAfterRes.json()) as {
      stats: { globallyDisabledSkills: number; restrictedRolesCount: number; policyUpdateCount: number };
      recentAudits: Array<{ action: string; detail: string }>;
    };
    assert.equal(dashAfter.stats.globallyDisabledSkills, 1);
    assert.equal(dashAfter.stats.restrictedRolesCount, 1);
    assert.ok(dashAfter.stats.policyUpdateCount >= 1);
    assert.ok(dashAfter.recentAudits.some((a) => a.detail.includes('doc.zero_hallucination_draft')));
  } finally {
    server.close();
    db.close();
  }
});

test('Preset Connector Action Templates: Catalog Listing, Official Vendor Specs, RBAC 403, Idempotent Bulk Install & Query Param Secret Redaction', async () => {
  const outboundCalls: Array<{ url: string; method: string; body: string | null }> = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    outboundCalls.push({
      url,
      method: String(init?.method || 'GET'),
      body: typeof init?.body === 'string' ? init.body : null,
    });
    return new Response(
      JSON.stringify({ errcode: 0, errmsg: 'ok' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const { app, db } = createHAFlowApp({
    dbPath: ':memory:',
    llmClient: new UnconfiguredLLM(),
    fetchImpl: mockFetch,
  });
  const server = app.listen(0);
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const prevWecomKey = process.env.WECOM_BOT_KEY;
  delete process.env.WECOM_BOT_KEY;

  try {
    const execToken = await loginAs(baseUrl, 'usr-shen');
    const memberToken = await loginAs(baseUrl, 'usr-he');

    // 1. Preset catalog exposes 6 built-in enterprise templates (all uninstalled initially) with calibrated official specs
    const listRes = await fetch(`${baseUrl}/api/admin/platform/action-templates/presets`, {
      headers: { Authorization: `Bearer ${execToken}` },
    });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as {
      presets: Array<{
        slug: string;
        installed: boolean;
        actionKind: string;
        httpMethod: string;
        pathTemplate: string;
        authMode: string;
        authEnvVar: string;
        authHeaderName: string;
        responseExtractPaths: string[];
      }>;
    };
    assert.equal(listBody.presets.length, 6);
    assert.ok(listBody.presets.every((p) => p.installed === false));

    const wecomSpec = listBody.presets.find((p) => p.slug === 'wecom_risk_alert_push_write');
    assert.ok(wecomSpec);
    assert.equal(wecomSpec.pathTemplate, 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send');
    assert.equal(wecomSpec.authMode, 'query_param_env');
    assert.equal(wecomSpec.authEnvVar, 'WECOM_BOT_KEY');
    assert.equal(wecomSpec.authHeaderName, 'key');

    const sapSpec = listBody.presets.find((p) => p.slug === 'sap_po_delivery_status_query');
    assert.ok(sapSpec);
    assert.ok(sapSpec.pathTemplate.includes('?$format=json'));
    assert.ok(sapSpec.responseExtractPaths.includes('d.PurchaseOrder'));

    const kingdeeSpec = listBody.presets.find((p) => p.slug === 'kingdee_ap_balance_query');
    assert.ok(kingdeeSpec);
    assert.equal(kingdeeSpec.httpMethod, 'POST');
    assert.ok(kingdeeSpec.pathTemplate.includes('ExecuteBillQuery.common.kdsvc'));
    assert.equal(kingdeeSpec.authMode, 'api_key_header_env');
    assert.equal(kingdeeSpec.authHeaderName, 'kdservice-sessionid');
    assert.equal(kingdeeSpec.authEnvVar, 'KINGDEE_SESSION_ID');

    const weaverSpec = listBody.presets.find((p) => p.slug === 'weaver_oa_contract_approval_query');
    assert.ok(weaverSpec);
    assert.ok(weaverSpec.pathTemplate.includes('/api/workflow/paService/getWorkflowRequest'));
    assert.equal(weaverSpec.authMode, 'weaver_e9_rsa_env');
    assert.equal(weaverSpec.authEnvVar, 'WEAVER_APP_ID');
    assert.ok(weaverSpec.responseExtractPaths.includes('data.requestName'));

    // 2. Non-admin member cannot install presets (403)
    const denied = await fetch(`${baseUrl}/api/admin/platform/action-templates/presets`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${memberToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(denied.status, 403);

    // 3. Admin bulk-installs all 6 presets
    const installRes = await fetch(`${baseUrl}/api/admin/platform/action-templates/presets`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(installRes.status, 201);
    const installed = (await installRes.json()) as {
      created: Array<{ id: string; slug: string; actionKind: string; requiresHumanApproval: boolean }>;
      skippedSlugs: string[];
    };
    assert.equal(installed.created.length, 6);
    assert.equal(installed.skippedSlugs.length, 0);
    for (const item of installed.created) {
      if (item.actionKind === 'write_action') {
        assert.equal(item.requiresHumanApproval, true);
      }
    }

    // 4. Re-running bulk install is strictly idempotent (0 created, 6 skipped)
    const secondInstall = await fetch(`${baseUrl}/api/admin/platform/action-templates/presets`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(secondInstall.status, 201);
    const secondBody = (await secondInstall.json()) as { created: unknown[]; skippedSlugs: string[] };
    assert.equal(secondBody.created.length, 0);
    assert.equal(secondBody.skippedSlugs.length, 6);

    // 5. Testing a write_action preset without confirmWriteExecution is blocked with approval_required
    const writePreset = installed.created.find((c) => c.slug === 'kingdee_freeze_payment_write');
    assert.ok(writePreset);
    const probeWrite = await fetch(`${baseUrl}/api/admin/platform/action-templates/${writePreset.id}/test`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ params: { paymentNo: 'PAY-01', reason: '合同违约' } }),
    });
    assert.equal(probeWrite.status, 200);
    const probeBody = (await probeWrite.json()) as { delivered: boolean; mode: string };
    assert.equal(probeBody.delivered, false);
    assert.equal(probeBody.mode, 'approval_required');

    // 6. WeCom Webhook official query_param_env injects ?key=<secret> outbound while redacting resolvedUrl in API response
    const wecomPreset = installed.created.find((c) => c.slug === 'wecom_risk_alert_push_write');
    assert.ok(wecomPreset);
    const secretVal = 'wecom-secret-key-998877';
    process.env.WECOM_BOT_KEY = secretVal;
    const wecomProbe = await fetch(`${baseUrl}/api/admin/platform/action-templates/${wecomPreset.id}/test`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        params: { title: '并网前风控告警', summary: '质保条款超限' },
        confirmWriteExecution: true,
      }),
    });
    assert.equal(wecomProbe.status, 200);
    const wecomRes = (await wecomProbe.json()) as {
      delivered: boolean;
      mode: string;
      resolvedUrl: string;
      extractedFields: Record<string, unknown>;
    };
    assert.equal(wecomRes.delivered, true);
    assert.equal(wecomRes.mode, 'live_http');
    assert.equal(wecomRes.extractedFields.errcode, 0);
    assert.equal(wecomRes.extractedFields.errmsg, 'ok');
    assert.ok(wecomRes.resolvedUrl.includes('key=***'), 'API resolvedUrl must redact query secret');
    assert.ok(!wecomRes.resolvedUrl.includes(secretVal), 'API resolvedUrl must never leak raw secret');
    assert.equal(outboundCalls.length, 1);
    assert.equal(
      outboundCalls[0].url,
      `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${secretVal}`
    );
    assert.ok(outboundCalls[0].body?.includes('"msgtype": "markdown"'));
  } finally {
    if (prevWecomKey === undefined) {
      delete process.env.WECOM_BOT_KEY;
    } else {
      process.env.WECOM_BOT_KEY = prevWecomKey;
    }
    server.close();
    db.close();
  }
});


