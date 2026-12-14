import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import { EnterpriseLLMClient } from '../server/llm/llmClient';

async function startTestServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-m3-'));
  const dbPath = path.join(tmpDir, 'm3.sqlite');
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
  const memberUser = users.find((u) => u.roleId === 'role-member' && u.id !== execUser.id) || users[users.length - 1];

  async function loginAs(user: { email: string }): Promise<string> {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: user.email, password }),
    });
    assert.equal(res.status, 200, `login failed for ${user.email}`);
    const data = (await res.json()) as { token: string };
    return data.token;
  }

  return {
    baseUrl,
    db,
    execUser,
    memberUser,
    loginAs,
    cleanup: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('M3.1 Group Multi-Tenant OpenFGA ReBAC & HR Offboarding Real-Time Revocation Pipeline', async () => {
  const env = await startTestServer();
  try {
    const adminToken = await env.loginAs(env.execUser);
    const memberToken = await env.loginAs(env.memberUser);

    // 1. Default tenant isolation denies unauthorized subsidiary access
    const defaultDeny = await fetch(`${env.baseUrl}/api/ai-base/m3/multitenant/check`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: 'sub-south',
        subject: `user:${env.memberUser.id}`,
        relation: 'viewer',
        objectRef: 'subsidiary:sub-south',
      }),
    });
    assert.equal(defaultDeny.status, 200);
    const denyData = (await defaultDeny.json()) as { allowed: boolean; decision: string };
    assert.equal(denyData.allowed, false);
    assert.equal(denyData.decision, 'deny_default_tenant_isolation');

    // 2. Grant allow tuple -> check returns allowed=true; explicit deny overrides allow!
    const grantRes = await fetch(`${env.baseUrl}/api/ai-base/m3/multitenant/tuples`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: 'sub-east',
        subject: `user:${env.memberUser.id}`,
        relation: 'editor',
        objectRef: 'project:prj-east-1',
        effect: 'allow',
      }),
    });
    assert.equal(grantRes.status, 201);

    const allowCheck = await fetch(`${env.baseUrl}/api/ai-base/m3/multitenant/check`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: 'sub-east',
        subject: `user:${env.memberUser.id}`,
        relation: 'viewer', // editor implies viewer
        objectRef: 'project:prj-east-1',
      }),
    });
    const allowData = (await allowCheck.json()) as { allowed: boolean; decision: string };
    assert.equal(allowData.allowed, true);
    assert.equal(allowData.decision, 'allow');

    // Verify member token currently works before offboarding
    const beforeMe = await fetch(`${env.baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    assert.equal(beforeMe.status, 200);

    // 3. Trigger HR offboarding event -> IMMEDIATELY revokes active session & ReBAC tuples!
    const hrRes = await fetch(`${env.baseUrl}/api/ai-base/m3/multitenant/hr-lifecycle`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventType: 'offboard',
        userId: env.memberUser.id,
        reason: 'HR 离职事件测试',
      }),
    });
    assert.equal(hrRes.status, 200);
    const hrData = (await hrRes.json()) as { sessionsRevoked: number; tuplesRevoked: number };
    assert.ok(hrData.sessionsRevoked >= 1);
    assert.ok(hrData.tuplesRevoked >= 1);

    // Previously valid Bearer token MUST immediately return 401!
    const afterMe = await fetch(`${env.baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    assert.equal(afterMe.status, 401);

    // Previously granted ReBAC tuple MUST immediately evaluate to allowed=false!
    const afterCheck = await fetch(`${env.baseUrl}/api/ai-base/m3/multitenant/check`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: 'sub-east',
        subject: `user:${env.memberUser.id}`,
        relation: 'viewer',
        objectRef: 'project:prj-east-1',
      }),
    });
    const afterCheckData = (await afterCheck.json()) as { allowed: boolean };
    assert.equal(afterCheckData.allowed, false);
  } finally {
    await env.cleanup();
  }
});

test('M3.2 OpenTelemetry TraceContext, Prometheus Export & Automated CI Quality Gate (RAGAS/Canary/Obsolete/Metric Regression)', async () => {
  const env = await startTestServer();
  try {
    const adminToken = await env.loginAs(env.execUser);

    // 1. Run automated Quality Gate and verify all 4 redlines + P95 latency SLA pass!
    const gateRes = await fetch(`${env.baseUrl}/api/ai-base/m3/quality-gate/run`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ triggerSource: 'ci_pipeline' }),
    });
    assert.equal(gateRes.status, 200);
    assert.match(String(gateRes.headers.get('traceparent') || ''), /^00-[a-f0-9]{32}-[a-f0-9]{16}-01$/);

    const report = (await gateRes.json()) as {
      passed: boolean;
      ragas: { faithfulness: number; contextPrecision: number; answerRelevancy: number; passed: boolean };
      privilegeEscalationCanary: { leaks: number; passed: boolean };
      obsoleteDocumentGuard: { obsoleteRecalls: number; passed: boolean };
      metricFormulaRegression: { regressions: number; passed: boolean };
      latencySla: { retrievalP95Ms: number; firstResponseP95Ms: number; passed: boolean };
    };

    assert.equal(report.passed, true);
    assert.equal(report.ragas.passed, true);
    assert.ok(report.ragas.faithfulness >= 0.85);
    assert.equal(report.privilegeEscalationCanary.leaks, 0);
    assert.equal(report.obsoleteDocumentGuard.obsoleteRecalls, 0);
    assert.equal(report.metricFormulaRegression.regressions, 0);
    assert.ok(report.latencySla.retrievalP95Ms < 200);
    assert.ok(report.latencySla.firstResponseP95Ms <= 2000);

    // 2. Prometheus metrics export requires auth & returns valid gauges
    const unauthProm = await fetch(`${env.baseUrl}/api/ai-base/m3/observability/prometheus`);
    assert.equal(unauthProm.status, 401);

    const promRes = await fetch(`${env.baseUrl}/api/ai-base/m3/observability/prometheus`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(promRes.status, 200);
    const promText = await promRes.text();
    assert.match(promText, /haflow_aibase_stage_latency_p95_ms\{stage="retrieval"\}/);
    assert.match(promText, /haflow_quality_gate_passed 1/);
  } finally {
    await env.cleanup();
  }
});

test('M3.3 W3C WebMCP Native Discovery & Private Deployment One-Click Packages (5-Pack Compose + Helm Chart)', async () => {
  const env = await startTestServer();
  try {
    // 1. Public /.well-known/webmcp.json returns W3C WebMCP draft schema with HITL markers & zero secrets
    const wmRes = await fetch(`${env.baseUrl}/.well-known/webmcp.json`);
    assert.equal(wmRes.status, 200);
    const wmText = await wmRes.text();
    assert.ok(!wmText.includes('AIza'));
    assert.ok(!wmText.includes('sk-'));
    const wm = JSON.parse(wmText) as {
      schemaVersion: string;
      securityPolicy: { readAutoWriteHitl: boolean; passwordFieldsStrictlyMasked: boolean };
      tools: Array<{ name: string; accessMode: string; requiresHitlConfirmation: boolean }>;
    };
    assert.equal(wm.schemaVersion, 'w3c-webmcp-draft-0.1');
    assert.equal(wm.securityPolicy.readAutoWriteHitl, true);
    assert.equal(wm.securityPolicy.passwordFieldsStrictlyMasked, true);
    assert.ok(wm.tools.some((t) => t.name === 'haflow.semantic.query' && t.requiresHitlConfirmation === false));
    assert.ok(wm.tools.some((t) => t.accessMode === 'write' && t.requiresHitlConfirmation === true));

    // 2. Verify private deployment packages exist, enforce hardened no-net sandbox, and contain zero hardcoded secrets
    const composePath = path.resolve(process.cwd(), 'deploy/private-mvp-5pack/docker-compose.yml');
    const helmChartPath = path.resolve(process.cwd(), 'deploy/helm/haflow-ai-base/Chart.yaml');
    const helmValuesPath = path.resolve(process.cwd(), 'deploy/helm/haflow-ai-base/values.yaml');
    assert.equal(fs.existsSync(composePath), true);
    assert.equal(fs.existsSync(helmChartPath), true);
    assert.equal(fs.existsSync(helmValuesPath), true);

    const composeContent = fs.readFileSync(composePath, 'utf8');
    assert.match(composeContent, /network_mode:\s*"none"/);
    assert.match(composeContent, /read_only:\s*true/);
    assert.match(composeContent, /\$\{SESSION_SECRET:\?/);
    assert.ok(!composeContent.includes('Haflow@2026'));

    const extContent = fs.readFileSync(
      path.resolve(process.cwd(), 'extensions/haflow-bs-copilot/content/pageAgentDehydrator.js'),
      'utf8'
    );
    assert.match(extContent, /detectWebMcpCapabilities/);
    assert.match(extContent, /navigator\.modelContext/);
  } finally {
    await env.cleanup();
  }
});
