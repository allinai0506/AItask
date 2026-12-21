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

function buildAuth(appCtx: ReturnType<typeof createHAFlowApp>, userId: string): AuthContext {
  const user = appCtx.db.getUsers().find((u) => u.id === userId);
  assert.ok(user, `Expected seeded user ${userId}`);
  const session = appCtx.security.createSessionForUser(user, { authMethod: 'test_session' });
  assert.equal(session.ok, true, `Expected active session for ${userId}`);
  return {
    user: session.user,
    role: session.role,
    roles: session.roles,
    permissions: session.permissions,
    token: session.token,
  };
}

test('Phase 1: migration 034 schema, dynamic custom skill in DAG, and skill-to-MCP read binding', async () => {
  const dbPath = makeTempDbPath('haflow-p1-bus');
  const appCtx = createHAFlowApp({ dbPath });
  try {
    // 1. Verify migration 034 artifacts exist
    const tables = appCtx.db.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'custom_skill_mcp_bindings'")
      .all() as Array<{ name: string }>;
    assert.equal(tables.length, 1, 'custom_skill_mcp_bindings table must exist');

    const cols = appCtx.db.db
      .prepare('PRAGMA table_info(mcp_tools)')
      .all() as Array<{ name: string }>;
    assert.ok(cols.some((c) => c.name === 'action_template_id'), 'mcp_tools.action_template_id column must exist');

    const execUser = appCtx.db.getUsers().find((u) => u.id === 'usr-shen') || appCtx.db.getUsers()[0];
    const execAuth = buildAuth(appCtx, execUser.id);
    const workItem = appCtx.db.getWorkItems()[0];
    assert.ok(workItem, 'Expected seeded work item');

    // 2. Create a custom skill bound to BOTH a read-only MCP tool and a write MCP tool (write must be intercepted!)
    const createdSkill = appCtx.platformAdmin.createCustomSkill({
      slug: 'p1_mcp_bound_check',
      displayName: 'Phase1 MCP 联合核验',
      description: '验证自定义技能通过统一能力总线调用只读 MCP 工具并拦截写工具',
      executionMode: 'knowledge_evidence_check',
      boundMcpToolIds: ['mcp-haflow-workitems-summary', 'mcp-haflow-workitems-create-draft'],
      inputFields: [{ key: 'query', label: '检索关键词', required: false }],
      actorName: execAuth.user.name,
    });
    assert.deepEqual(
      [...(createdSkill.boundMcpToolIds || [])].sort(),
      ['mcp-haflow-workitems-create-draft', 'mcp-haflow-workitems-summary']
    );

    // 3. Dynamic custom skill must be visible in UnifiedCapabilityBus immediately
    const ctx = buildCapabilityContextFromAuth(execAuth, appCtx.security, { callerChannel: 'goal_agent' });
    const busCatalog = appCtx.capabilityBus.listCapabilities(ctx);
    assert.ok(busCatalog.some((c) => c.name === createdSkill.skillName), 'Dynamic custom skill must appear in UnifiedCapabilityBus');
    assert.ok(busCatalog.some((c) => c.name === 'haflow.workitems.summary'), 'MCP builtin tool must appear in UnifiedCapabilityBus');

    // 4. Invoke via UnifiedCapabilityBus — read MCP executes, write MCP is intercepted
    const busRes = await appCtx.capabilityBus.invoke(createdSkill.skillName, { query: '采购' }, ctx);
    assert.equal(busRes.status, 'succeeded');
    const mcpResults = (busRes.data.mcpToolResults || []) as Array<{
      toolName: string;
      executed: boolean;
      requiresHumanConfirmation?: boolean;
    }>;
    assert.equal(mcpResults.length, 2);
    const readRes = mcpResults.find((m) => m.toolName === 'haflow.workitems.summary');
    const writeRes = mcpResults.find((m) => m.toolName === 'haflow.workitems.create_draft');
    assert.equal(readRes?.executed, true, 'Bound read-only MCP tool must execute');
    assert.equal(writeRes?.executed, false, 'Bound write MCP tool must NEVER auto-execute');
    assert.equal(writeRes?.requiresHumanConfirmation, true);

    // 5. Execute the exact SAME newly-created dynamic custom skill inside DAG SandboxedToolExecutor (zero static registration!)
    const fakeExec = {
      id: 'EX-P1-TEST',
      workItemId: workItem.id,
      agentId: 'agt-master',
      status: '执行中' as const,
      planSummary: 'Phase 1 动态能力总线测试执行',
      proposedSubtasks: [],
      progressPercent: 0,
      startedAt: new Date().toISOString(),
      currentStepTitle: '动态技能测试',
      steps: [],
      retryCount: 0,
      humanInterventions: [],
      runtimeState: {},
      lastHeartbeatAt: new Date().toISOString(),
      recoveredCount: 0,
    };
    const fakeStep = {
      id: 'EX-P1-TEST-S1',
      executionId: fakeExec.id,
      stepOrder: 1,
      title: 'DAG 调用动态自定义技能',
      executionMode: 'serial' as const,
      status: '执行中' as const,
      timestamp: new Date().toISOString(),
      durationMs: 0,
      logDetail: '',
      isHighRisk: false,
      requiresApproval: false,
      toolName: createdSkill.skillName,
      toolInput: { query: '采购' },
      attemptCount: 0,
    };
    const dagDispatch = await appCtx.runtime.toolExecutor.executeStepTool({
      execution: fakeExec,
      workItem,
      step: fakeStep,
      actorId: execAuth.user.id,
      actorName: execAuth.user.name,
      actorAuth: execAuth,
    });
    assert.equal(dagDispatch.status, 'succeeded', `Expected DAG dynamic custom skill success, got: ${dagDispatch.summary}`);

    // 6. Execute an MCP read tool directly through DAG SandboxedToolExecutor
    const mcpStep = { ...fakeStep, id: 'EX-P1-TEST-S2', toolName: 'haflow.workitems.summary', toolInput: {} };
    const dagMcpDispatch = await appCtx.runtime.toolExecutor.executeStepTool({
      execution: fakeExec,
      workItem,
      step: mcpStep,
      actorId: execAuth.user.id,
      actorName: execAuth.user.name,
      actorAuth: execAuth,
    });
    assert.equal(dagMcpDispatch.status, 'succeeded', `Expected DAG MCP tool success, got: ${dagMcpDispatch.summary}`);

    // 7. MCP JSON-RPC exposes custom skill and calls it cleanly without infinite recursion
    const rpcList = await appCtx.mcpBridge.handleJsonRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, execAuth);
    const listedTools = ((rpcList.result as { tools: Array<{ name: string }> }).tools || []).map((t) => t.name);
    assert.ok(listedTools.includes(createdSkill.skillName), 'MCP tools/list must include custom skill via bus');

    const rpcCall = await appCtx.mcpBridge.handleJsonRpc(
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: createdSkill.skillName, arguments: { query: '合同' } } },
      execAuth
    );
    const structured = (rpcCall.result as { structuredContent: { executed: boolean } }).structuredContent;
    assert.equal(structured.executed, true, 'MCP tools/call must execute custom skill cleanly without recursion');
  } finally {
    appCtx.db.close();
  }
});

test('Phase 1: unified kill-switch and roleCode context propagation block across DAG, Bus, and MCP RPC', async () => {
  const dbPath = makeTempDbPath('haflow-p1-policy');
  const appCtx = createHAFlowApp({ dbPath });
  try {
    const execUser = appCtx.db.getUsers().find((u) => u.id === 'usr-shen') || appCtx.db.getUsers()[0];
    const memberUser = appCtx.db.getUsers().find((u) => u.roleId === 'role-member') || appCtx.db.getUsers()[appCtx.db.getUsers().length - 1];
    const execAuth = buildAuth(appCtx, execUser.id);
    const memberAuth = buildAuth(appCtx, memberUser.id);
    const workItem = appCtx.db.getWorkItems()[0];

    // 1. Create a role-restricted custom skill (EXECUTIVE only)
    const restricted = appCtx.platformAdmin.createCustomSkill({
      slug: 'ceo_only_audit',
      displayName: '高管专属审查技能',
      description: '仅限高管角色调用',
      executionMode: 'knowledge_evidence_check',
      allowedRoleCodes: ['EXECUTIVE'],
      actorName: execAuth.user.name,
    });

    // MEMBER attempting to invoke via DAG MUST be blocked (no silent roleCode drop!)
    const fakeExec = {
      id: 'EX-P1-POL',
      workItemId: workItem.id,
      agentId: 'agt-master',
      status: '执行中' as const,
      planSummary: 'Phase 1 权限透传与治理拦截测试',
      proposedSubtasks: [],
      progressPercent: 0,
      startedAt: new Date().toISOString(),
      currentStepTitle: '权限透传测试',
      steps: [],
      retryCount: 0,
      humanInterventions: [],
      runtimeState: {},
      lastHeartbeatAt: new Date().toISOString(),
      recoveredCount: 0,
    };
    const restrictedStep = {
      id: 'EX-P1-POL-S1',
      executionId: fakeExec.id,
      stepOrder: 1,
      title: '越权调用测试',
      executionMode: 'serial' as const,
      status: '执行中' as const,
      timestamp: new Date().toISOString(),
      durationMs: 0,
      logDetail: '',
      isHighRisk: false,
      requiresApproval: false,
      toolName: restricted.skillName,
      toolInput: {},
      attemptCount: 0,
    };
    const memberDagRes = await appCtx.runtime.toolExecutor.executeStepTool({
      execution: fakeExec,
      workItem,
      step: restrictedStep,
      actorId: memberAuth.user.id,
      actorName: memberAuth.user.name,
      actorAuth: memberAuth,
    });
    assert.equal(memberDagRes.status, 'failed');
    assert.equal(memberDagRes.executorStatus, 'blocked_policy');

    // 2. Global kill-switch must block builtin skill / MCP tool across ALL 3 paths simultaneously
    appCtx.platformAdmin.updateGovernancePolicy(
      { disabledSkillNames: ['knowledge.search_and_resolve', 'haflow.workitems.summary'] },
      execAuth.user.name
    );

    // Path A: UnifiedCapabilityBus
    const execCtx = buildCapabilityContextFromAuth(execAuth, appCtx.security, { callerChannel: 'goal_agent' });
    const busBlocked = await appCtx.capabilityBus.invoke('knowledge.search_and_resolve', { query: '采购' }, execCtx);
    assert.equal(busBlocked.status, 'blocked_policy');

    // Path B: DAG SandboxedToolExecutor
    const dagBlocked = await appCtx.runtime.toolExecutor.executeStepTool({
      execution: fakeExec,
      workItem,
      step: { ...restrictedStep, id: 'EX-P1-POL-S2', toolName: 'knowledge.search_and_resolve', toolInput: { query: '采购' } },
      actorId: execAuth.user.id,
      actorName: execAuth.user.name,
      actorAuth: execAuth,
    });
    assert.equal(dagBlocked.status, 'failed');
    assert.equal(dagBlocked.executorStatus, 'blocked_policy');

    // Path C: McpBridgeService direct invoke
    await assert.rejects(
      () => appCtx.mcpBridge.invokeTool('haflow.workitems.summary', {}, execAuth),
      /治理策略拦截/
    );

    // 3. Background/no-auth DAG execution must fail closed for MCP tools
    const noAuthMcp = await appCtx.runtime.toolExecutor.executeStepTool({
      execution: fakeExec,
      workItem,
      step: { ...restrictedStep, id: 'EX-P1-POL-S3', toolName: 'haflow.risks.active', toolInput: {} },
      actorId: 'system',
      actorName: '后台任务',
    });
    assert.equal(noAuthMcp.status, 'failed');
    assert.equal(noAuthMcp.executorStatus, 'blocked_policy');
  } finally {
    appCtx.db.close();
  }
});

test('Phase 1: OpenAPI read MCP tool delegates to ConnectorActionService (live mock HTTP + fail-closed)', async () => {
  const dbPath = makeTempDbPath('haflow-p1-mcp-fwd');
  const prevSecret = process.env.TEST_ERP_MCP_TOKEN;
  const mockFetch: typeof fetch = async (input) => {
    assert.ok(String(input).includes('https://erp.vendor-demo.example.com/api/contracts/C-001'));
    return new Response(JSON.stringify({ data: { contractId: 'C-001', amountWan: 12.5, status: '生效中' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  const appCtx = createHAFlowApp({ dbPath, fetchImpl: mockFetch });
  try {
    const execUser = appCtx.db.getUsers().find((u) => u.id === 'usr-shen') || appCtx.db.getUsers()[0];
    const execAuth = buildAuth(appCtx, execUser.id);
    const source = appCtx.db.getSources()[0];
    appCtx.db.upsertSource({ ...source, endpoint: 'https://erp.vendor-demo.example.com' });

    const tpl = appCtx.connectorActions.createActionTemplate({
      connectorId: source.id,
      slug: 'erp_get_contract_p1',
      displayName: 'ERP 合同查询',
      description: '查询合同状态与金额',
      actionKind: 'read_query',
      httpMethod: 'GET',
      pathTemplate: '/api/contracts/{{contractId}}',
      authMode: 'bearer_env',
      authEnvVar: 'TEST_ERP_MCP_TOKEN',
      responseExtractPaths: ['data.contractId', 'data.amountWan', 'data.status'],
      actorName: execAuth.user.name,
    });

    const imported = appCtx.mcpBridge.importOpenApiSpec(
      {
        systemPrefix: 'erp_demo',
        connectorId: source.id,
        spec: {
          openapi: '3.0.0',
          info: { title: 'ERP Demo' },
          servers: [{ url: 'https://erp.vendor-demo.example.com' }],
          paths: {
            '/api/contracts/{contractId}': {
              get: {
                operationId: 'getContract',
                summary: '查询合同',
                parameters: [{ name: 'contractId', in: 'path', schema: { type: 'string' } }],
              },
            },
          },
        },
      },
      { id: execAuth.user.id, name: execAuth.user.name }
    );
    assert.equal(imported.imported.length, 1);
    const mcpTool = imported.imported[0];
    appCtx.mcpBridge.linkToolToActionTemplate(mcpTool.id, tpl.id);

    // 1. Without env var -> strict Fail-Closed (external_env_required)
    delete process.env.TEST_ERP_MCP_TOKEN;
    const pendingRes = await appCtx.mcpBridge.invokeTool(mcpTool.name, { contractId: 'C-001' }, execAuth);
    assert.equal(pendingRes.executed, false);
    assert.equal(pendingRes.externalEnvRequired, true);

    // 2. With env var -> real forwarding through ConnectorActionService
    process.env.TEST_ERP_MCP_TOKEN = 'secret-demo-token-12345';
    const liveRes = await appCtx.mcpBridge.invokeTool(mcpTool.name, { contractId: 'C-001' }, execAuth);
    assert.equal(liveRes.executed, true);
    assert.equal(liveRes.externalEnvRequired, false);
    const extracted = (liveRes.data as { extractedFields: Record<string, unknown> }).extractedFields;
    assert.equal(extracted['data.contractId'], 'C-001');
    assert.equal(extracted['data.amountWan'], 12.5);
  } finally {
    if (prevSecret === undefined) delete process.env.TEST_ERP_MCP_TOKEN;
    else process.env.TEST_ERP_MCP_TOKEN = prevSecret;
    appCtx.db.close();
  }
});
