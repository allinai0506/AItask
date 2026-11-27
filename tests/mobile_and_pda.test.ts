import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { shiftDate } from '../server/db/seedBootstrap';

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

describe('Mobile & Industrial PDA Key Field Operations E2E', () => {
  let tmpDir: string;
  let dbPath: string;
  let server: http.Server;
  let baseUrl: string;
  let haflow: ReturnType<typeof createHAFlowApp>;
  let memberToken: string; // usr-he (dept-prod MEMBER)
  let prodLeadToken: string; // usr-lin (dept-prod DEPT_LEAD)
  let execToken: string; // usr-shen (EXECUTIVE)

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-mobile-pda-'));
    dbPath = path.join(tmpDir, 'mobile-pda.sqlite');
    haflow = createHAFlowApp({ dbPath });
    server = http.createServer(haflow.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as net.AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    memberToken = await login(baseUrl, 'he.sm@xinghai.cn');
    prodLeadToken = await login(baseUrl, 'lin.zy@xinghai.cn');
    execToken = await login(baseUrl, 'shen.mz@xinghai.cn');
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    haflow.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. Industrial PDA quick field anomaly report persists to inbox SQLite with traceability and audit trail', async () => {
    const pdaPayload = {
      title: 'PDA现场上报：华东仓 3 号线扫码枪批量超时',
      rawContent: '扫码单号 WH-2026-88412，3 号产线出库扫描接口连续 5 次超时，现场已暂挂 2 托货物等待排查。',
      sourceSystem: '人工提交',
    };
    const reportRes = await apiReq(baseUrl, 'POST', '/api/signals/ingest', memberToken, pdaPayload);
    assert.equal(reportRes.status, 201);
    const sig = reportRes.data as {
      id: string;
      title: string;
      sourceSystem: string;
      sourceExternalId: string;
      status: string;
    };
    assert.ok(sig.id);
    assert.equal(sig.title, pdaPayload.title);
    assert.equal(sig.sourceSystem, '人工提交');
    assert.ok(sig.sourceExternalId, 'PDA 现场上报必须具备外部业务追踪标识');
    assert.equal(sig.status, '待 AI 处理');

    // Verify persisted in SQLite and visible in mobile/PDA operator bootstrap
    const bootRes = await apiReq(baseUrl, 'GET', '/api/bootstrap', memberToken);
    assert.equal(bootRes.status, 200);
    const signals = bootRes.data.signals as Array<{ id: string; title: string }>;
    assert.ok(signals.some((s) => s.id === sig.id && s.title === pdaPayload.title));

    // Verify audit log recorded operator usr-he (not spoofed)
    const auditLogs = haflow.db.getAuditLogs(30);
    assert.ok(
      auditLogs.some((ev) => ev.entityType === 'Signal' && ev.entityId === sig.id && ev.actorId === 'usr-he'),
      'PDA 现场上报必须记录真实操作员审计日志'
    );
  });

  it('2. Industrial PDA field task lifecycle: start (开工执行) -> report blocker (上报阻塞 + risk detection) -> submit for acceptance (完工提验) -> manager approval', async () => {
    // Prepare a dedicated field project & task assigned to usr-he (MEMBER, dept-prod)
    const prjRes = await apiReq(baseUrl, 'POST', '/api/projects', prodLeadToken, {
      name: 'PDA 现场扫码与仓储联调专项',
      objective: '保障工业 PDA 现场作业全流程数据实时回传',
      ownerId: 'usr-lin',
      departmentId: 'dept-prod',
      memberIds: ['usr-lin', 'usr-he'],
      startDate: shiftDate(-2),
      endDate: shiftDate(8),
      priority: 'P1',
    });
    assert.equal(prjRes.status, 201);
    const prjId = String(prjRes.data.id);

    const taskRes = await apiReq(baseUrl, 'POST', '/api/workitems', prodLeadToken, {
      title: '华东仓 3 号线 PDA 固件升级与条码校准',
      description: '现场逐台校准手持终端扫码延迟并上传验证记录',
      objective: '恢复 3 号线 PDA 正常出库扫描作业',
      ownerId: 'usr-lin',
      assigneeType: 'human',
      assigneeId: 'usr-he',
      departmentId: 'dept-prod',
      startDate: shiftDate(-1),
      dueDate: shiftDate(4),
      priority: 'P1',
      acceptanceCriteria: '3 号线 10 台 PDA 连续扫码 200 次零超时',
      projectId: prjId,
    });
    assert.equal(taskRes.status, 201);
    const taskId = String(taskRes.data.id);
    assert.equal(taskRes.data.status, '待开始');

    // Step A: PDA operator clicks 「开工执行」
    const startRes = await apiReq(baseUrl, 'PATCH', `/api/workitems/${taskId}`, memberToken, {
      patch: { status: '进行中' },
      actionNote: 'PDA 现场扫码开工',
    });
    assert.equal(startRes.status, 200);
    assert.equal(startRes.data.status, '进行中');

    // Step B: PDA operator encounters field blocker and clicks 「上报阻塞」
    const blockRes = await apiReq(baseUrl, 'PATCH', `/api/workitems/${taskId}`, memberToken, {
      patch: { status: '阻塞' },
      actionNote: 'PDA 现场上报阻塞',
    });
    assert.equal(blockRes.status, 200);
    assert.equal(blockRes.data.status, '阻塞');

    // Automated risk monitor must detect the PDA-reported blocker in dept-prod
    const scanRes = await apiReq(baseUrl, 'POST', '/api/risks/scan', prodLeadToken, { autoRemind: false });
    assert.equal(scanRes.status, 200);
    const activeRisks = haflow.db
      .getRiskAlerts()
      .filter((r) => r.workItemId === taskId && r.riskType === '依赖任务阻塞');
    assert.ok(activeRisks.length >= 1, 'PDA 上报阻塞后风险巡检必须识别该阻塞任务');

    // Step C: Blocker cleared -> resume 进行中 -> click 「完工提验」
    const resumeRes = await apiReq(baseUrl, 'PATCH', `/api/workitems/${taskId}`, memberToken, {
      patch: { status: '进行中' },
      actionNote: 'PDA 现场解除阻塞继续作业',
    });
    assert.equal(resumeRes.status, 200);

    const submitRes = await apiReq(baseUrl, 'PATCH', `/api/workitems/${taskId}`, memberToken, {
      patch: { status: '待验收' },
      actionNote: 'PDA 现场完工提交验收',
    });
    assert.equal(submitRes.status, 200);
    assert.equal(submitRes.data.status, '待验收');

    // Step D: MEMBER cannot self-accept; DEPT_LEAD accepts -> 已完成
    const selfAcceptDenied = await apiReq(baseUrl, 'POST', `/api/workitems/${taskId}/accept`, memberToken, {
      approved: true,
      note: '尝试越权自审',
    });
    assert.equal(selfAcceptDenied.status, 403);

    const leadAccept = await apiReq(baseUrl, 'POST', `/api/workitems/${taskId}/accept`, prodLeadToken, {
      approved: true,
      note: '已核查 PDA 扫码压测记录，准予验收通过',
    });
    assert.equal(leadAccept.status, 200);
    assert.equal(leadAccept.data.status, '已完成');
  });

  it('3. Enforces RBAC cross-department isolation & strict 7-element rules on Mobile/PDA operations', async () => {
    // Create a task in another department (dept-sales, PRJ-102) as EXECUTIVE
    const otherDeptTask = await apiReq(baseUrl, 'POST', '/api/workitems', execToken, {
      title: '销售部大客户合同条款核对',
      description: '仅销售部可见',
      objective: '完成华南区合同条款评审',
      ownerId: 'usr-zhou',
      assigneeType: 'human',
      assigneeId: 'usr-zhou',
      departmentId: 'dept-sales',
      startDate: shiftDate(-1),
      dueDate: shiftDate(5),
      priority: 'P1',
      acceptanceCriteria: '法务与销售负责人双签确认',
      projectId: 'PRJ-102',
    });
    assert.equal(otherDeptTask.status, 201);
    const salesTaskId = String(otherDeptTask.data.id);

    // PDA/Mobile operator in dept-prod (usr-he) MUST NOT read or mutate dept-sales task
    const crossRead = await apiReq(baseUrl, 'GET', `/api/workitems/${salesTaskId}`, memberToken);
    assert.equal(crossRead.status, 403);

    const crossMutate = await apiReq(baseUrl, 'PATCH', `/api/workitems/${salesTaskId}`, memberToken, {
      patch: { status: '阻塞' },
      actionNote: '越权 PDA 阻塞其他部门任务',
    });
    assert.equal(crossMutate.status, 403);

    // Mobile quick-create task missing acceptanceCriteria MUST be rejected by strict 7-element gate
    const incompleteMobileCreate = await apiReq(baseUrl, 'POST', '/api/workitems', memberToken, {
      title: '移动端不完整快建任务',
      objective: '仅填写标题和目标',
      ownerId: 'usr-he',
      departmentId: 'dept-prod',
      startDate: shiftDate(0),
      dueDate: shiftDate(3),
      priority: 'P2',
      acceptanceCriteria: '',
      projectId: 'PRJ-101',
    });
    assert.equal(incompleteMobileCreate.status, 400);
    assert.ok((incompleteMobileCreate.data.missingFields as string[]).includes('交付标准'));
  });

  it('4. Mobile workbench reads personal dashboard, adds field comments, triages signals, and cleanly revokes session on logout', async () => {
    // 1. Mobile personal workbench dashboard works for MEMBER (while department/strategic remain 403)
    const personalDash = await apiReq(baseUrl, 'GET', '/api/dashboards/personal', memberToken);
    assert.equal(personalDash.status, 200);
    assert.ok(personalDash.data.kpis);
    assert.ok(Array.isArray(personalDash.data.formulas));
    assert.equal((await apiReq(baseUrl, 'GET', '/api/dashboards/department', memberToken)).status, 403);
    assert.equal((await apiReq(baseUrl, 'GET', '/api/dashboards/strategic', memberToken)).status, 403);

    // 2. Mobile comment on own accessible task (matches useAppStore.addWorkItemComment -> PATCH /api/workitems/:id)
    const ownItems = (await apiReq(baseUrl, 'GET', '/api/bootstrap', memberToken)).data.workItems as Array<{
      id: string;
      ownerId: string;
      assigneeId: string;
      comments?: unknown[];
    }>;
    const targetWi = ownItems.find((w) => w.ownerId === 'usr-he' || w.assigneeId === 'usr-he');
    assert.ok(targetWi, '操作员应至少拥有 1 条本人负责或指派给本人的移动任务');
    const nextComments = [
      ...(targetWi.comments || []),
      {
        id: `cm-mobile-${Date.now()}`,
        authorType: 'human',
        authorId: 'usr-he',
        content: '移动端现场拍照复核完成，等待主管终审。',
        createdAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
      },
    ];
    const commentRes = await apiReq(baseUrl, 'PATCH', `/api/workitems/${targetWi.id}`, memberToken, {
      patch: { comments: nextComments },
      actionNote: '移动端发表评论',
    });
    assert.equal(commentRes.status, 200);
    assert.ok(
      ((commentRes.data.comments as Array<{ content: string }>) || []).some((c) =>
        c.content.includes('移动端现场拍照复核完成')
      )
    );

    // 3. Mobile/PDA logout button revokes Bearer session immediately
    const tempMobileToken = await login(baseUrl, 'he.sm@xinghai.cn');
    assert.equal((await apiReq(baseUrl, 'GET', '/api/auth/me', tempMobileToken)).status, 200);
    const logoutRes = await apiReq(baseUrl, 'POST', '/api/auth/logout', tempMobileToken);
    assert.equal(logoutRes.status, 200);
    assert.equal((await apiReq(baseUrl, 'GET', '/api/auth/me', tempMobileToken)).status, 401);
  });
});
