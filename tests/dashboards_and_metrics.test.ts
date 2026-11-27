import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { HAFlowDatabase } from '../server/db/database';
import { shiftDate } from '../server/db/seedBootstrap';
import { getDepartmentStats, getUserWorkload } from '../src/utils/metrics';

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

async function apiReq(
  baseUrl: string,
  method: string,
  path: string,
  token?: string,
  body?: unknown
): Promise<{ status: number; data: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

async function login(baseUrl: string, email: string): Promise<string> {
  const res = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
    email,
    password: DEMO_PASSWORD,
  });
  assert.equal(res.status, 200, `登录 ${email} 应成功`);
  return String(res.data.token);
}

describe('Management Dashboards & Metrics - Real SQLite, Transparent Formulas, Strict RBAC & Anti-Demo-Masquerade', () => {
  let server: http.Server;
  let baseUrl: string;
  let appDb: HAFlowDatabase;

  before(async () => {
    const ctx = createHAFlowApp({ dbPath: ':memory:' });
    appDb = ctx.db;
    server = http.createServer(ctx.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    appDb.close();
  });

  it('1. Never disguises seeded demo data as real operating results by default across all 4 dashboards', async () => {
    const execToken = await login(baseUrl, 'shen.mz@xinghai.cn'); // EXECUTIVE

    // On a fresh seeded DB, there are 0 runtime_real work items and 14 seed_demo work items.
    // All 4 dashboards MUST default to includeDemo=false (0 fake operating metrics, honest provenance).
    const [personal, dept, strategic, diag] = await Promise.all([
      apiReq(baseUrl, 'GET', '/api/dashboards/personal', execToken),
      apiReq(baseUrl, 'GET', '/api/dashboards/department?departmentId=dept-prod', execToken),
      apiReq(baseUrl, 'GET', '/api/dashboards/strategic', execToken),
      apiReq(baseUrl, 'GET', '/api/dashboards/diagnostics', execToken),
    ]);

    assert.equal(personal.status, 200);
    assert.equal(dept.status, 200);
    assert.equal(strategic.status, 200);
    assert.equal(diag.status, 200);

    // Strategic dashboard default: MUST NOT report seeded demo tasks as real enterprise results
    const stratProv = strategic.data.dataProvenance as Record<string, unknown>;
    const stratKpis = strategic.data.kpis as Record<string, unknown>;
    assert.equal(stratProv.mode, 'empty');
    assert.equal(stratProv.containsDemoSeedData, false);
    assert.equal(stratProv.liveWorkItemCount, 0);
    assert.ok(Number(stratProv.seedDemoWorkItemCount) > 0);
    assert.equal(stratProv.excludedSeedDemoCount, stratProv.seedDemoWorkItemCount);
    assert.equal(stratKpis.totalValidItems, 0);
    assert.equal(stratKpis.completionRate, null, '样本为 0 时绝不伪造完成率');
    assert.equal(stratKpis.onTimeAcceptanceRate, null, '样本为 0 时绝不伪造 100% 按期率');

    // Department dashboard default: efficiencyIndex MUST be null (not fake 30!)
    const deptStats = dept.data.stats as Record<string, unknown>;
    assert.equal(deptStats.total, 0);
    assert.equal(deptStats.efficiencyIndex, null, '空部门绝不伪造 30 分虚假效能分');

    // Diagnostics dashboard default: agentSuccessRate MUST be null (not fake 100%!)
    const diagSummary = diag.data.summary as Record<string, unknown>;
    assert.equal(diagSummary.totalWorkItems, 0);
    assert.equal(diagSummary.agentSuccessRate, null, '无执行记录时绝不伪造 100% Agent 成功率');

    // Explicit non-production preview opt-in (?includeDemo=true) explicitly flags containsDemoSeedData=true
    const stratPreview = await apiReq(baseUrl, 'GET', '/api/dashboards/strategic?includeDemo=true', execToken);
    assert.equal(stratPreview.status, 200);
    const previewProv = stratPreview.data.dataProvenance as Record<string, unknown>;
    assert.equal(previewProv.mode, 'demo_seed_only');
    assert.equal(previewProv.containsDemoSeedData, true);
    assert.ok(String(previewProv.disclaimer).includes('不代表真实经营结果'));
    assert.ok(Number((stratPreview.data.kpis as Record<string, unknown>).totalValidItems) > 0);
  });

  it('2. Blocks demo preview opt-in in production mode (NODE_ENV=production)', async () => {
    const execToken = await login(baseUrl, 'shen.mz@xinghai.cn');
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const strat = await apiReq(baseUrl, 'GET', '/api/dashboards/strategic?includeDemo=true', execToken);
      assert.equal(strat.status, 200);
      const prov = strat.data.dataProvenance as Record<string, unknown>;
      assert.equal(prov.demoPreviewAllowed, false);
      assert.equal(prov.includeDemoData, false);
      assert.equal(prov.containsDemoSeedData, false);
      assert.equal((strat.data.kpis as Record<string, unknown>).totalValidItems, 0);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it('3. Enforces strict server-side RBAC & data scope across all 4 dashboards and bootstrap strategicGoals', async () => {
    const execToken = await login(baseUrl, 'shen.mz@xinghai.cn'); // EXECUTIVE
    const prodLeadToken = await login(baseUrl, 'lin.zy@xinghai.cn'); // DEPT_LEAD (dept-prod)
    const memberToken = await login(baseUrl, 'he.sm@xinghai.cn'); // MEMBER (dept-prod)
    const integrationToken = await login(baseUrl, 'zhao.kai@xinghai.cn'); // INTEGRATION_ADMIN (dept-rd)

    // MEMBER (usr-he):
    // - personal -> 200 (only self)
    // - department -> 403
    // - strategic -> 403
    // - diagnostics -> 200, strictly dataScope='self', personalRanking=[usr-he], departmentRanking=[], strategicGoals=[]
    assert.equal((await apiReq(baseUrl, 'GET', '/api/dashboards/personal', memberToken)).status, 200);
    assert.equal((await apiReq(baseUrl, 'GET', '/api/dashboards/department', memberToken)).status, 403);
    assert.equal((await apiReq(baseUrl, 'GET', '/api/dashboards/strategic', memberToken)).status, 403);
    const memberDiag = await apiReq(baseUrl, 'GET', '/api/dashboards/diagnostics?includeDemo=true', memberToken);
    assert.equal(memberDiag.status, 200);
    assert.equal(memberDiag.data.dataScope, 'self');
    assert.equal((memberDiag.data.personalRanking as Array<{ userId: string }>).length, 1);
    assert.equal((memberDiag.data.personalRanking as Array<{ userId: string }>)[0].userId, 'usr-he');
    assert.equal((memberDiag.data.departmentRanking as unknown[]).length, 0);
    assert.equal((memberDiag.data.strategicGoals as unknown[]).length, 0);

    // Bootstrap for MEMBER must not expose company-wide strategicGoals
    const memberBoot = await apiReq(baseUrl, 'GET', '/api/bootstrap', memberToken);
    assert.equal(memberBoot.status, 200);
    assert.deepEqual((memberBoot.data.organization as { strategicGoals: unknown[] }).strategicGoals, []);

    // INTEGRATION_ADMIN (usr-zhao): department -> 403, strategic -> 403
    assert.equal((await apiReq(baseUrl, 'GET', '/api/dashboards/department', integrationToken)).status, 403);
    assert.equal((await apiReq(baseUrl, 'GET', '/api/dashboards/strategic', integrationToken)).status, 403);

    // DEPT_LEAD (usr-lin, dept-prod):
    // - own department -> 200
    // - other department (dept-rd) -> 403 + audited!
    // - strategic -> 403!
    // - diagnostics -> 200, strictly dataScope='department', only dept-prod in departmentRanking & members
    const ownDeptRes = await apiReq(
      baseUrl,
      'GET',
      '/api/dashboards/department?departmentId=dept-prod&includeDemo=true',
      prodLeadToken
    );
    assert.equal(ownDeptRes.status, 200);
    assert.equal((ownDeptRes.data.department as { id: string }).id, 'dept-prod');
    assert.equal((ownDeptRes.data.availableDepartments as unknown[]).length, 1);

    const crossDeptRes = await apiReq(baseUrl, 'GET', '/api/dashboards/department?departmentId=dept-rd', prodLeadToken);
    assert.equal(crossDeptRes.status, 403);

    const leadStratRes = await apiReq(baseUrl, 'GET', '/api/dashboards/strategic', prodLeadToken);
    assert.equal(leadStratRes.status, 403);

    const leadDiag = await apiReq(baseUrl, 'GET', '/api/dashboards/diagnostics?includeDemo=true', prodLeadToken);
    assert.equal(leadDiag.status, 200);
    assert.equal(leadDiag.data.dataScope, 'department');
    const leadDeptRank = leadDiag.data.departmentRanking as Array<{ departmentId: string }>;
    assert.equal(leadDeptRank.length, 1);
    assert.equal(leadDeptRank[0].departmentId, 'dept-prod');
    const leadPersonalRank = leadDiag.data.personalRanking as Array<{ departmentId: string }>;
    assert.ok(leadPersonalRank.every((p) => p.departmentId === 'dept-prod'));

    // EXECUTIVE: all 4 dashboards -> 200 and can switch departments freely
    assert.equal((await apiReq(baseUrl, 'GET', '/api/dashboards/department?departmentId=dept-rd', execToken)).status, 200);
    assert.equal((await apiReq(baseUrl, 'GET', '/api/dashboards/strategic', execToken)).status, 200);
  });

  it('4. Computes exact, transparent formulas directly from live SQLite records without static fallbacks', async () => {
    const execToken = await login(baseUrl, 'shen.mz@xinghai.cn');
    const prodLeadToken = await login(baseUrl, 'lin.zy@xinghai.cn');

    // Create 1 real runtime project + 2 real runtime work items in dept-prod (1 completed on-time high complexity, 1 active overdue)
    const prjRes = await apiReq(baseUrl, 'POST', '/api/projects', prodLeadToken, {
      name: '真实业务指标验证专项',
      objective: '验证看板实时读取 SQLite 新增业务数据与公式一致性',
      ownerId: 'usr-lin',
      departmentId: 'dept-prod',
      memberIds: ['usr-lin', 'usr-he'],
      startDate: shiftDate(-5),
      endDate: shiftDate(10),
      priority: 'P1',
      strategicGoalId: 'SG-1',
    });
    assert.equal(prjRes.status, 201);
    const realProjectId = String(prjRes.data.id);

    const wi1Res = await apiReq(baseUrl, 'POST', '/api/workitems', prodLeadToken, {
      title: '真实已完成高复杂任务',
      description: '用于核验个人价值贡献公式',
      objective: '产出可核验的真实交付',
      ownerId: 'usr-lin',
      assigneeType: 'human',
      assigneeId: 'usr-lin',
      departmentId: 'dept-prod',
      startDate: shiftDate(-4),
      dueDate: shiftDate(2),
      priority: 'P1',
      acceptanceCriteria: '通过自动化公式回归校验',
      projectId: realProjectId,
      complexity: '高',
      effortPoints: 10,
      businessValueCategory: '研发效能',
    });
    assert.equal(wi1Res.status, 201);
    const wi1Id = String(wi1Res.data.id);

    // Mark wi1 as completed on time
    const wi1Saved = appDb.getWorkItems().find((w) => w.id === wi1Id)!;
    assert.equal(wi1Saved.dataOrigin, 'runtime_real');
    appDb.upsertWorkItem({
      ...wi1Saved,
      status: '已完成',
      completedAt: shiftDate(0),
      dataOrigin: 'runtime_real',
    });

    const wi2Res = await apiReq(baseUrl, 'POST', '/api/workitems', prodLeadToken, {
      title: '真实逾期阻塞任务',
      description: '用于核验延期率与战略偏离任务',
      objective: '核验实时延期统计',
      ownerId: 'usr-he',
      assigneeType: 'human',
      assigneeId: 'usr-he',
      departmentId: 'dept-prod',
      startDate: shiftDate(-6),
      dueDate: shiftDate(-1),
      priority: 'P0',
      acceptanceCriteria: '解除阻塞并完成回归验收',
      projectId: realProjectId,
      complexity: '中',
      effortPoints: 6,
      businessValueCategory: '客户留存',
    });
    assert.equal(wi2Res.status, 201);

    // Verify default real-only dashboards immediately reflect ONLY the 2 real SQLite records (NOT the 14 seed demo rows!)
    const deptLive = await apiReq(baseUrl, 'GET', '/api/dashboards/department?departmentId=dept-prod', prodLeadToken);
    assert.equal(deptLive.status, 200);
    const deptProv = deptLive.data.dataProvenance as Record<string, unknown>;
    assert.equal(deptProv.mode, 'live_business_only');
    assert.equal(deptProv.containsDemoSeedData, false);
    assert.equal(deptProv.liveWorkItemCount, 2);

    const deptStats = deptLive.data.stats as Record<string, unknown>;
    assert.equal(deptStats.total, 2);
    assert.equal(deptStats.completed, 1);
    assert.equal(deptStats.active, 1);
    assert.equal(deptStats.overdue, 1);
    assert.equal(deptStats.completionRate, 50); // 1 / 2 = 50%
    assert.equal(deptStats.overdueRate, 100); // 1 / 1 = 100%
    // Exact formula check: 50 * 0.55 + (100 - 100) * 0.30 + min(0 * 10, 15) = 27.5 -> 28
    assert.equal(deptStats.efficiencyIndex, Math.round(50 * 0.55 + (100 - 100) * 0.3 + 0));

    // Verify personal dashboard for usr-lin matches disclosed formula EXACTLY:
    // completedPoints=10, onTimeRate=100%, highComplexityCompleted=1 -> 10*1.4 + 100*0.3 + 1*10 = 14 + 30 + 10 = 54
    const personalLin = await apiReq(baseUrl, 'GET', '/api/dashboards/personal', prodLeadToken);
    assert.equal(personalLin.status, 200);
    const linKpis = personalLin.data.kpis as Record<string, unknown>;
    assert.equal(linKpis.completedCount, 1);
    assert.equal(linKpis.completedPoints, 10);
    assert.equal(linKpis.onTimeRate, 100);
    assert.equal(linKpis.valueContributionScore, 54);
    assert.ok(Array.isArray(personalLin.data.formulas) && (personalLin.data.formulas as unknown[]).length >= 3);

    // Verify usr-he (0 completed tasks) has onTimeRate=null and valueContributionScore=0 (NO historicalOnTimeRate fallback!)
    const memberWorkloads = deptLive.data.memberWorkloads as Array<{
      userId: string;
      onTimeRate: number | null;
      valueContributionScore: number;
    }>;
    const heRow = memberWorkloads.find((m) => m.userId === 'usr-he');
    assert.ok(heRow);
    assert.equal(heRow.onTimeRate, null);
    assert.equal(heRow.valueContributionScore, 0);

    // Verify Strategic Dashboard reflects ONLY the 2 live records (1 completed, 1 P0 overdue deviation task)
    const stratLive = await apiReq(baseUrl, 'GET', '/api/dashboards/strategic', execToken);
    assert.equal(stratLive.status, 200);
    const stratKpis = stratLive.data.kpis as Record<string, unknown>;
    assert.equal(stratKpis.totalValidItems, 2);
    assert.equal(stratKpis.completedCount, 1);
    assert.equal(stratKpis.completionRate, 50);
    assert.equal(stratKpis.strategicCoverageRate, 100);
    assert.equal(stratKpis.onTimeAcceptanceRate, 100);
    assert.equal(stratKpis.deviationTaskCount, 1);

    // Pure unit sanity on metrics helpers
    const usrHe = appDb.getUsers().find((u) => u.id === 'usr-he')!;
    const emptyWl = getUserWorkload(usrHe, []);
    assert.equal(emptyWl.onTimeRate, null);
    assert.equal(emptyWl.valueContributionScore, 0);
    const deptProd = appDb.getDepartments().find((d) => d.id === 'dept-prod')!;
    const emptyDept = getDepartmentStats(deptProd, [], [usrHe], []);
    assert.equal(emptyDept.efficiencyIndex, null);
  });
});
