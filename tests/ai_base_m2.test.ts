import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import { EnterpriseLLMClient } from '../server/llm/llmClient';

async function startTestServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-m2-'));
  const dbPath = path.join(tmpDir, 'm2.sqlite');
  const stubLlm = new EnterpriseLLMClient();
  const { app, db } = createHAFlowApp({ dbPath, llmClient: stubLlm });
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as import('node:net').AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const password = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
  const users = db.getUsers();
  const execUser = users.find((u) => u.id === 'usr-shen') || users[0];
  const memberUser = users.find((u) => u.roleId === 'role-member') || users[users.length - 1];

  async function loginAs(kind: 'u-exec' | 'u-eng-1'): Promise<string> {
    const target = kind === 'u-exec' ? execUser : memberUser;
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: target.email, password }),
    });
    assert.equal(res.status, 200, `login failed for ${target.email}`);
    const data = (await res.json()) as { token: string };
    return data.token;
  }

  return {
    baseUrl,
    db,
    loginAs,
    cleanup: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('M2.1 Isolated Python Sandbox: reproducible attribution/anomaly/forecast, AST security block, and Fail-Closed E2B driver', async () => {
  const env = await startTestServer();
  try {
    const adminToken = await env.loginAs('u-exec');

    // 1. Reproducible attribution run (run twice -> identical hashes & output!)
    const attrPayload = {
      title: '交付延期归因',
      items: [
        { name: '供应链备件延期', baseline: 100, current: 180 },
        { name: '跨部门审批等待', baseline: 50, current: 70 },
      ],
    };
    const r1 = await fetch(`${env.baseUrl}/api/ai-base/m2/sandbox/run`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskType: 'attribution', payload: attrPayload }),
    });
    assert.equal(r1.status, 200);
    const d1 = (await r1.json()) as {
      reproducible: boolean;
      run: { status: string; inputHash: string; codeHash: string; result: { totalDelta: number; topDriver: { name: string; contributionPct: number } } };
    };
    assert.equal(d1.reproducible, true);
    assert.equal(d1.run.status, 'succeeded');
    assert.equal(d1.run.result.totalDelta, 100);
    assert.equal(d1.run.result.topDriver.name, '供应链备件延期');
    assert.equal(d1.run.result.topDriver.contributionPct, 80);

    const r2 = await fetch(`${env.baseUrl}/api/ai-base/m2/sandbox/run`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskType: 'attribution', payload: attrPayload }),
    });
    const d2 = (await r2.json()) as typeof d1;
    assert.equal(d2.run.inputHash, d1.run.inputHash);
    assert.equal(d2.run.codeHash, d1.run.codeHash);
    assert.deepEqual(d2.run.result, d1.run.result);

    // 2. Anomaly detection + Trend forecast
    const anomRes = await fetch(`${env.baseUrl}/api/ai-base/m2/sandbox/run`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskType: 'anomaly_detection',
        payload: {
          zThreshold: 2.0,
          series: [
            { label: 'W1', value: 10 },
            { label: 'W2', value: 11 },
            { label: 'W3', value: 10 },
            { label: 'W4', value: 12 },
            { label: 'W5', value: 95 },
            { label: 'W6', value: 11 },
          ],
        },
      }),
    });
    assert.equal(anomRes.status, 200);
    const anomData = (await anomRes.json()) as { run: { result: { anomalyCount: number; anomalies: Array<{ label: string }> } } };
    assert.equal(anomData.run.result.anomalyCount, 1);
    assert.equal(anomData.run.result.anomalies[0].label, 'W5');

    const fcRes = await fetch(`${env.baseUrl}/api/ai-base/m2/sandbox/run`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskType: 'trend_forecast',
        payload: {
          horizon: 2,
          series: [
            { label: 'M1', value: 10 },
            { label: 'M2', value: 20 },
            { label: 'M3', value: 30 },
          ],
        },
      }),
    });
    assert.equal(fcRes.status, 200);
    const fcData = (await fcRes.json()) as { run: { result: { forecasts: Array<{ predicted: number }> } } };
    assert.equal(fcData.run.result.forecasts[0].predicted, 40);
    assert.equal(fcData.run.result.forecasts[1].predicted, 50);

    // 3. AST security hard-block against os/subprocess/open injection -> 403 blocked
    const evilRes = await fetch(`${env.baseUrl}/api/ai-base/m2/sandbox/run`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskType: 'custom_safe_python',
        payload: { code: 'import os\nresult = os.listdir("/")' },
      }),
    });
    assert.equal(evilRes.status, 403);
    const evilData = (await evilRes.json()) as { run: { status: string; errorMessage: string } };
    assert.equal(evilData.run.status, 'blocked');
    assert.match(evilData.run.errorMessage, /安全拦截/);

    // 4. Unconfigured E2B Firecracker driver returns honest Fail-Closed (external_env_required)
    const e2bRes = await fetch(`${env.baseUrl}/api/ai-base/m2/sandbox/run`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ driver: 'e2b_firecracker', taskType: 'attribution', payload: attrPayload }),
    });
    assert.equal(e2bRes.status, 200);
    const e2bData = (await e2bRes.json()) as { externalEnvRequired: boolean; run: { status: string } };
    assert.equal(e2bData.externalEnvRequired, true);
    assert.equal(e2bData.run.status, 'external_env_required');
  } finally {
    await env.cleanup();
  }
});

test('M2.2 Read-Only Analytical Mirror & Light Semantic Layer: OLTP decoupling, RBAC scoping, and MCP JSON-RPC exposure', async () => {
  const env = await startTestServer();
  try {
    const adminToken = await env.loginAs('u-exec');
    const empToken = await env.loginAs('u-eng-1');

    // 1. Trigger read-only snapshot sync
    const syncRes = await fetch(`${env.baseUrl}/api/ai-base/m2/semantic/sync`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(syncRes.status, 200);
    const syncData = (await syncRes.json()) as { rowCount: number; engine: string };
    assert.equal(syncData.engine, 'sqlite_ro_mirror');
    assert.ok(syncData.rowCount > 0);

    // 2. Enterprise admin vs single-department employee RBAC scope enforcement
    const adminQ = await fetch(`${env.baseUrl}/api/ai-base/m2/semantic/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ metricKey: 'total_workitem_count', groupBy: 'department_name' }),
    });
    assert.equal(adminQ.status, 200);
    const adminData = (await adminQ.json()) as {
      totalSampleRows: number;
      dataSource: { table: string; decoupledFromOltp: boolean };
      rbacContext: { scope: string };
    };
    assert.equal(adminData.dataSource.table, 'analytics_ro_workitems_snapshot');
    assert.equal(adminData.dataSource.decoupledFromOltp, true);
    assert.equal(adminData.rbacContext.scope, 'enterprise');

    const empQ = await fetch(`${env.baseUrl}/api/ai-base/m2/semantic/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${empToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ metricKey: 'total_workitem_count', groupBy: 'department_name' }),
    });
    assert.equal(empQ.status, 200);
    const empData = (await empQ.json()) as { totalSampleRows: number; rbacContext: { scope: string } };
    assert.notEqual(empData.rbacContext.scope, 'enterprise');
    assert.ok(empData.totalSampleRows <= adminData.totalSampleRows);

    // 3. Reject non-whitelisted SQL injection dimension
    const badDimRes = await fetch(`${env.baseUrl}/api/ai-base/m2/semantic/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ metricKey: 'total_workitem_count', groupBy: 'department_name; DROP TABLE work_items;--' }),
    });
    assert.equal(badDimRes.status, 400);

    // 4. Standard MCP JSON-RPC 2.0 invocation of haflow.semantic.query
    const mcpRes = await fetch(`${env.baseUrl}/api/ai-base/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'm2-sem-1',
        method: 'tools/call',
        params: {
          name: 'haflow.semantic.query',
          arguments: { metricKey: 'workitem_completion_rate', groupBy: 'priority' },
        },
      }),
    });
    assert.equal(mcpRes.status, 200);
    const mcpJson = (await mcpRes.json()) as { result: { structuredContent: { executed: boolean; data: { metric: { metricKey: string } } } } };
    assert.equal(mcpJson.result.structuredContent.executed, true);
    assert.equal(mcpJson.result.structuredContent.data.metric.metricKey, 'workitem_completion_rate');
  } finally {
    await env.cleanup();
  }
});

test('M2.3 Hybrid Document Retrieval: SHA-256 dedup, 0 superseded recall, BBox traceability, clearance gate, and wide-table SQL sum', async () => {
  const env = await startTestServer();
  try {
    const adminToken = await env.loginAs('u-exec');
    const empToken = await env.loginAs('u-eng-1');

    // 1. Ingest v1 then v2 of same docKey -> v1 chunks must become superseded (0% recall!)
    const v1Res = await fetch(`${env.baseUrl}/api/ai-base/m2/hybrid-rag/ingest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        docKey: 'policy-m2-canary',
        title: '专项招标管理办法',
        version: 'v1.0',
        blocks: [{ pageNum: 1, bbox: [50, 100, 900, 260], text: '旧规则口令 OLD_OBSOLETE_RULE_991：合同金额：100 万元。' }],
      }),
    });
    assert.equal(v1Res.status, 201);

    // Re-ingest exact same content -> SHA-256 deduplicated!
    const dupRes = await fetch(`${env.baseUrl}/api/ai-base/m2/hybrid-rag/ingest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        docKey: 'policy-m2-canary',
        title: '专项招标管理办法',
        version: 'v1.0',
        blocks: [{ pageNum: 1, bbox: [50, 100, 900, 260], text: '旧规则口令 OLD_OBSOLETE_RULE_991：合同金额：100 万元。' }],
      }),
    });
    const dupData = (await dupRes.json()) as { deduplicated: boolean };
    assert.equal(dupData.deduplicated, true);

    // Ingest v2 -> supersedes v1
    const v2Res = await fetch(`${env.baseUrl}/api/ai-base/m2/hybrid-rag/ingest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        docKey: 'policy-m2-canary',
        title: '专项招标管理办法',
        version: 'v2.0',
        blocks: [{ pageNum: 2, bbox: [70, 140, 920, 310], text: '现行新规 NEW_ACTIVE_RULE_2026：合同金额：250 万元，响应时效：3 小时。' }],
      }),
    });
    const v2Data = (await v2Res.json()) as { supersededCount: number; extractedWideRows: number };
    assert.equal(v2Data.supersededCount, 1);
    assert.ok(v2Data.extractedWideRows >= 2);

    // Search for old superseded keyword -> 0 hits!
    const oldSearch = await fetch(`${env.baseUrl}/api/ai-base/m2/hybrid-rag/search`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'OLD_OBSOLETE_RULE_991' }),
    });
    const oldSearchData = (await oldSearch.json()) as { supersededExcluded: boolean; hits: Array<{ snippet: string }> };
    assert.equal(oldSearchData.supersededExcluded, true);
    assert.equal(oldSearchData.hits.some((h) => h.snippet.includes('OLD_OBSOLETE_RULE_991')), false);

    // Search for new rule -> returns exact pageNum=2 & bbox=[70,140,920,310]
    const newSearch = await fetch(`${env.baseUrl}/api/ai-base/m2/hybrid-rag/search`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'NEW_ACTIVE_RULE_2026 合同金额' }),
    });
    const newSearchData = (await newSearch.json()) as { hits: Array<{ docKey: string; pageNum: number; bbox: number[]; version: string }> };
    const matched = newSearchData.hits.find((h) => h.docKey === 'policy-m2-canary');
    assert.ok(matched);
    assert.equal(matched.version, 'v2.0');
    assert.equal(matched.pageNum, 2);
    assert.deepEqual(matched.bbox, [70, 140, 920, 310]);

    // Top-secret document must NOT be leaked to regular employee
    await fetch(`${env.baseUrl}/api/ai-base/m2/hybrid-rag/ingest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        docKey: 'secret-board-plan',
        title: '绝密并购预案',
        version: 'v1.0',
        confidentialityLevel: 'top_secret',
        blocks: [{ pageNum: 1, bbox: [10, 10, 500, 100], text: 'TOP_SECRET_ALPHA_999 合同金额：999 万元' }],
      }),
    });
    const empSearch = await fetch(`${env.baseUrl}/api/ai-base/m2/hybrid-rag/search`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${empToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'TOP_SECRET_ALPHA_999' }),
    });
    const empSearchData = (await empSearch.json()) as { hits: Array<{ docKey: string }> };
    assert.equal(empSearchData.hits.some((h) => h.docKey === 'secret-board-plan'), false);

    // Wide-table SQL aggregation returns exact sum across active docs (v1's 100万 replaced by v2's 250万!)
    const wideRes = await fetch(`${env.baseUrl}/api/ai-base/m2/hybrid-rag/wide-query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ metricKey: 'contract_amount_wan' }),
    });
    assert.equal(wideRes.status, 200);
    const wideData = (await wideRes.json()) as { rowCount: number; summary: { sum: number }; rows: Array<{ docKey: string; metricValue: number }> };
    assert.ok(wideData.rowCount >= 4);
    assert.equal(wideData.rows.some((r) => r.docKey === 'policy-m2-canary' && r.metricValue === 250), true);
    assert.equal(wideData.rows.some((r) => r.docKey === 'policy-m2-canary' && r.metricValue === 100), false);
    assert.ok(wideData.summary.sum >= 500);
  } finally {
    await env.cleanup();
  }
});

test('M2.4 C/S Desktop Pilot (UFO²): >=96% compiled script accuracy with visual self-heal, password/UKey hard block, and 100% HITL write interception', async () => {
  const env = await startTestServer();
  try {
    const adminToken = await env.loginAs('u-exec');

    // 1. Run seeded SAP ME51N script with simulated UIA drift -> visual self-heal recovers, write step 100% intercepted by HITL!
    const runRes = await fetch(`${env.baseUrl}/api/ai-base/m2/cs-agent/scripts/cs-sap-me51n-pr/simulate-run`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fieldValues: { materialCode: 'MAT-PV-550W', quantity: 300 },
        simulateDriftedAutomationIds: ['wnd[0]/usr/subSUB0/tblSAPLMEGUITC_1211/ctxtMEPO1211-EMATN[4,0]'],
      }),
    });
    assert.equal(runRes.status, 200);
    const runData = (await runRes.json()) as {
      stepAccuracyPct: number;
      hitlInterceptedCount: number;
      windowsHostExecutionStatus: string;
      proposals: Array<{ id: string; channel: string; status: string }>;
      traces: Array<{ resolutionMode: string }>;
      recompiledScriptStats: { accuracyRate: number };
    };
    assert.equal(runData.windowsHostExecutionStatus, 'external_env_required');
    assert.equal(runData.stepAccuracyPct, 100);
    assert.ok(runData.recompiledScriptStats.accuracyRate >= 96);
    assert.equal(runData.traces.some((t) => t.resolutionMode === 'visual_self_heal'), true);
    assert.equal(runData.hitlInterceptedCount, 1);
    assert.equal(runData.proposals[0].channel, 'cs_desktop_agent');
    assert.equal(runData.proposals[0].status, 'pending_confirmation');

    // 2. Custom script targeting UKey PIN / PasswordBox MUST be hard-blocked with 403!
    const createRes = await fetch(`${env.baseUrl}/api/ai-base/m2/cs-agent/scripts`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appName: '税务UKey开票系统',
        appKind: 'tax_ukey_client',
        deliveryTier: 'pip_background', // Must be auto-downgraded to foreground_draft_assist!
        name: '非法UKey密码尝试脚本',
        uiaSteps: [
          {
            stepNo: 1,
            label: '填入UKey证书口令',
            controlAutomationId: 'txtUKeyPinPassword',
            controlType: 'UKeyPin',
            action: 'fill_draft',
            isWriteAction: false,
          },
        ],
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { script: { id: string; deliveryTier: string } };
    assert.equal(created.script.deliveryTier, 'foreground_draft_assist');

    const blockRes = await fetch(`${env.baseUrl}/api/ai-base/m2/cs-agent/scripts/${created.script.id}/simulate-run`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(blockRes.status, 403);
    const blockData = (await blockRes.json()) as { blockedByPasswordGuard: boolean; proposals: Array<{ status: string }> };
    assert.equal(blockData.blockedByPasswordGuard, true);
    assert.equal(blockData.proposals[0].status, 'blocked');
  } finally {
    await env.cleanup();
  }
});
