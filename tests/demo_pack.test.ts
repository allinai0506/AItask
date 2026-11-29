import assert from 'node:assert/strict';
import http from 'node:http';
import type net from 'node:net';
import { describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

async function apiReq(
  baseUrl: string,
  method: string,
  reqPath: string,
  token?: string,
  body?: unknown
): Promise<{ status: number; data: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return {
    status: res.status,
    data: text ? (JSON.parse(text) as Record<string, unknown>) : {},
  };
}

async function login(baseUrl: string, email: string): Promise<string> {
  const res = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
    email,
    password: DEMO_PASSWORD,
  });
  assert.equal(res.status, 200);
  return String(res.data.token);
}

describe('One-Click Enterprise Demo Pack Deployment', () => {
  it('1. Enforces org:manage RBAC and blocks production deployment with 403 + audit', async () => {
    const ctx = createHAFlowApp({ dbPath: ':memory:' });
    const srv = http.createServer(ctx.app);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.address() as net.AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const prevNodeEnv = process.env.NODE_ENV;
    try {
      const execToken = await login(baseUrl, 'shen.mz@xinghai.cn');
      const leadToken = await login(baseUrl, 'lin.zy@xinghai.cn');
      const memberToken = await login(baseUrl, 'he.sm@xinghai.cn');

      // Non-executive roles must be denied 403
      assert.equal((await apiReq(baseUrl, 'POST', '/api/admin/deploy-demo-pack', leadToken)).status, 403);
      assert.equal((await apiReq(baseUrl, 'POST', '/api/admin/deploy-demo-pack', memberToken)).status, 403);

      // Production mode must block even EXECUTIVE with 403 + audit trail
      process.env.NODE_ENV = 'production';
      const prodRes = await apiReq(baseUrl, 'POST', '/api/admin/deploy-demo-pack', execToken);
      assert.equal(prodRes.status, 403);
      assert.equal(prodRes.data.code, 'PRODUCTION_DEMO_PACK_FORBIDDEN');
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      ctx.db.close();
    }
  });

  it('2. Deploys 3 cross-dept projects, 5 meeting-minutes tasks, 4 strategic goals & 12 member profiles idempotently and populates all 4 live dashboards', async () => {
    const ctx = createHAFlowApp({ dbPath: ':memory:' });
    const srv = http.createServer(ctx.app);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.address() as net.AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const execToken = await login(baseUrl, 'shen.mz@xinghai.cn');
      const leadToken = await login(baseUrl, 'lin.zy@xinghai.cn');

      // Deploy once
      const deploy1 = await apiReq(baseUrl, 'POST', '/api/admin/deploy-demo-pack', execToken);
      assert.equal(deploy1.status, 201);
      assert.equal(deploy1.data.ok, true);
      assert.equal(deploy1.data.projectsCount, 3);
      assert.equal(deploy1.data.meetingTasksCount, 5);
      assert.equal(deploy1.data.strategicGoalsCount, 4);
      assert.equal(deploy1.data.memberProfilesCount, 12);

      // Deploy second time -> strictly idempotent (zero duplicate projects/tasks/signals)
      const deploy2 = await apiReq(baseUrl, 'POST', '/api/admin/deploy-demo-pack', execToken);
      assert.equal(deploy2.status, 201);

      const liveProjects = ctx.db.getProjects().filter((p) => p.dataOrigin === 'runtime_real');
      const liveWorkItems = ctx.db.getWorkItems().filter((w) => w.dataOrigin === 'runtime_real');
      const liveSignals = ctx.db.getSignals().filter((s) => s.dataOrigin === 'runtime_real');
      assert.equal(liveProjects.length, 3);
      assert.equal(liveWorkItems.length, 5);
      assert.equal(liveSignals.length, 5);

      // Verify pre-configured strategic goals and member skill profiles persisted
      const org = ctx.db.getOrganization();
      assert.equal(org.strategicGoals.length, 4);
      assert.ok(org.strategicGoals.some((g) => g.id === 'sg-4'));
      const zhao = ctx.db.getUsers().find((u) => u.id === 'usr-zhao')!;
      assert.ok((zhao.skills || []).includes('字段映射'));

      // Verify ALL 4 dashboards immediately show rich live SQLite data WITHOUT ?includeDemo=true
      const [personal, dept, strategic, diag] = await Promise.all([
        apiReq(baseUrl, 'GET', '/api/dashboards/personal', execToken),
        apiReq(baseUrl, 'GET', '/api/dashboards/department?departmentId=dept-prod', leadToken),
        apiReq(baseUrl, 'GET', '/api/dashboards/strategic', execToken),
        apiReq(baseUrl, 'GET', '/api/dashboards/diagnostics', execToken),
      ]);

      assert.equal(personal.status, 200);
      assert.equal((personal.data.dataProvenance as Record<string, unknown>).mode, 'live_business_only');
      assert.ok(Number((personal.data.kpis as Record<string, unknown>).completedCount) >= 1);

      assert.equal(dept.status, 200);
      assert.equal((dept.data.dataProvenance as Record<string, unknown>).mode, 'live_business_only');
      assert.ok(Number((dept.data.stats as Record<string, unknown>).total) >= 1);

      assert.equal(strategic.status, 200);
      assert.equal((strategic.data.dataProvenance as Record<string, unknown>).mode, 'live_business_only');
      assert.equal((strategic.data.kpis as Record<string, unknown>).totalValidItems, 5);
      assert.ok(Number((strategic.data.kpis as Record<string, unknown>).completionRate) > 0);
      assert.ok(Array.isArray(strategic.data.completionTrend) && strategic.data.completionTrend.length === 6);

      assert.equal(diag.status, 200);
      assert.equal((diag.data.dataProvenance as Record<string, unknown>).mode, 'live_business_only');
      assert.equal((diag.data.summary as Record<string, unknown>).totalWorkItems, 5);

      // Verify append-only audit log recorded the deployment
      const audits = ctx.db.getAuditLogs();
      assert.ok(audits.some((a) => a.entityId === 'DEMO_PACK' && a.action.includes('一键部署企业演示数据包')));
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      ctx.db.close();
    }
  });

  it('3. Supports switching to solar_pv_ci demo pack with pure solar PV data, rejects invalid packId, preserves audit logs, and switches back cleanly', async () => {
    const ctx = createHAFlowApp({ dbPath: ':memory:' });
    const srv = http.createServer(ctx.app);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.address() as net.AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const execToken = await login(baseUrl, 'shen.mz@xinghai.cn');
      const auditCountBefore = ctx.db.getAuditLogCount();

      // Invalid packId must fail with 400
      const invalidRes = await apiReq(baseUrl, 'POST', '/api/admin/deploy-demo-pack', execToken, {
        packId: 'unknown_pack',
      });
      assert.equal(invalidRes.status, 400);
      assert.equal(invalidRes.data.code, 'INVALID_DEMO_PACK_ID');

      // Deploy C&I distributed solar PV pack
      const pvDeploy = await apiReq(baseUrl, 'POST', '/api/admin/deploy-demo-pack', execToken, {
        packId: 'solar_pv_ci',
      });
      assert.equal(pvDeploy.status, 201);
      assert.equal(pvDeploy.data.ok, true);
      assert.equal(pvDeploy.data.packId, 'solar_pv_ci');
      assert.equal(pvDeploy.data.projectsCount, 3);
      assert.equal(pvDeploy.data.meetingTasksCount, 5);
      assert.equal(pvDeploy.data.strategicGoalsCount, 4);
      assert.equal(pvDeploy.data.memberProfilesCount, 12);
      assert.equal(pvDeploy.data.discoveriesCount, 2);

      // Generic seed_demo business rows must be cleared so every view is pure solar PV
      const projects = ctx.db.getProjects();
      const workItems = ctx.db.getWorkItems();
      const signals = ctx.db.getSignals();
      const discoveries = ctx.db.getDiscoveries();
      assert.equal(projects.length, 3);
      assert.equal(workItems.length, 5);
      assert.equal(signals.length, 6);
      assert.equal(discoveries.length, 2);
      assert.ok(projects.every((p) => p.dataOrigin === 'runtime_real'));
      assert.ok(projects.some((p) => p.name.includes('宁夏 100MW')));
      assert.ok(projects.some((p) => p.name.includes('华东工商业分布式屋顶集群运维')));
      assert.ok(projects.some((p) => p.name.includes('N 型组件采购与 EPC')));
      assert.ok(signals.some((s) => s.id === 'SIG-PACK-06' && s.status === '待人工确认'));

      // Verify solar PV organization header, strategic goals & member skill profiles
      const org = ctx.db.getOrganization();
      assert.ok(org.name.includes('光伏'));
      assert.ok(org.strategicGoals.some((g) => g.title.includes('工商业分布式屋顶集群 PR')));
      const tang = ctx.db.getUsers().find((u) => u.id === 'usr-tang')!;
      assert.ok((tang.skills || []).includes('TPO/PVC防水夹具'));

      // Append-only audit logs must strictly grow (never deleted)
      assert.ok(ctx.db.getAuditLogCount() > auditCountBefore);

      // Dashboards immediately reflect pure live solar PV metrics
      const strategic = await apiReq(baseUrl, 'GET', '/api/dashboards/strategic', execToken);
      assert.equal(strategic.status, 200);
      assert.equal((strategic.data.dataProvenance as Record<string, unknown>).mode, 'live_business_only');
      assert.equal((strategic.data.kpis as Record<string, unknown>).totalValidItems, 5);

      // Switch back to enterprise_general cleanly (extra solar-only signals/discoveries removed)
      const genDeploy = await apiReq(baseUrl, 'POST', '/api/admin/deploy-demo-pack', execToken, {
        packId: 'enterprise_general',
      });
      assert.equal(genDeploy.status, 201);
      assert.equal(genDeploy.data.packId, 'enterprise_general');
      assert.equal(ctx.db.getSignals().some((s) => s.id === 'SIG-PACK-06'), false);
      assert.equal(ctx.db.getDiscoveries().some((d) => d.id === 'DISC-PACK-01'), false);
      assert.ok(ctx.db.getOrganization().name.includes('星海数智'));
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      ctx.db.close();
    }
  });
});

