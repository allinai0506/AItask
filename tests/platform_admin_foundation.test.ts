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
    assert.equal(ov.runtimeHealth.latestMigration, '018_connector_action_templates.sql');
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
