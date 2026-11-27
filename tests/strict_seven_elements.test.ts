import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { shiftDate, todayIso } from '../server/db/seedBootstrap';
import { WorkItem } from '../src/types/domain';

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
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

const testPwd = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

async function login(baseUrl: string, userId: string): Promise<string> {
  const res = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
    userId,
    password: testPwd,
  });
  assert.equal(res.status, 200, `Login failed for ${userId}: ${JSON.stringify(res.data)}`);
  return String(res.data.token);
}

describe('Strict Seven Elements Enforcement Across All Entrypoints (No Fabrication, 待确认 Staging, Status-Transition Gate)', () => {
  const instance = createHAFlowApp({ dbPath: ':memory:' });
  const { app, db } = instance;
  let server: http.Server;
  let baseUrl = '';
  let execToken = '';
  let leadToken = '';

  before(async () => {
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    execToken = await login(baseUrl, 'usr-shen');
    leadToken = await login(baseUrl, 'usr-lin');
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });

  it('1. POST /api/workitems: blocks formal creation when ANY of the 7 elements is missing/uncertain/invalid (zero silent priority/owner/date/project fabrication)', async () => {
    // Missing all 7 elements (including priority!) -> must fail with 400 and report all 7 missing fields
    const emptyFormal = await apiReq(baseUrl, 'POST', '/api/workitems', execToken, {
      title: '空七要素尝试建正式任务',
      status: '待开始',
    });
    assert.equal(emptyFormal.status, 400);
    const missing = emptyFormal.data.missingFields as string[];
    assert.ok(missing.includes('目标'));
    assert.ok(missing.includes('责任人'));
    assert.ok(missing.includes('开始时间'));
    assert.ok(missing.includes('截止时间'));
    assert.ok(missing.includes('优先级'), 'Must NOT silently fill priority as P1/P2');
    assert.ok(missing.includes('交付标准'));
    assert.ok(missing.includes('关联项目'), 'Must NOT silently assign default project PRJ-101');

    // Uncertain placeholders (待定 / TBD) -> blocked with 400
    const uncertainFormal = await apiReq(baseUrl, 'POST', '/api/workitems', execToken, {
      title: '含占位符任务',
      objective: '待定：后续确认目标',
      ownerId: 'usr-lin',
      startDate: todayIso(),
      dueDate: shiftDate(5),
      priority: 'P1',
      acceptanceCriteria: 'TBD 验收标准',
      projectId: 'PRJ-101',
    });
    assert.equal(uncertainFormal.status, 400);
    const uncertain = uncertainFormal.data.uncertainFields as string[];
    assert.ok(uncertain.includes('目标'));
    assert.ok(uncertain.includes('交付标准'));

    // Invalid calendar date (2026-02-30) -> blocked with 400
    const badCalDate = await apiReq(baseUrl, 'POST', '/api/workitems', execToken, {
      title: '无效日历日期任务',
      objective: '验证 2 月 30 日拦截',
      ownerId: 'usr-lin',
      startDate: '2026-02-28',
      dueDate: '2026-02-30',
      priority: 'P1',
      acceptanceCriteria: '日期格式合法且日历有效',
      projectId: 'PRJ-101',
    });
    assert.equal(badCalDate.status, 400);

    // Explicit formal status with allowPendingConfirmation=true MUST still be rejected (cannot sneak into formal status)
    const sneakyFormal = await apiReq(baseUrl, 'POST', '/api/workitems', execToken, {
      title: '尝试绕过待确认直入进行中',
      objective: '缺少负责人和交付标准',
      status: '进行中',
      allowPendingConfirmation: true,
    });
    assert.equal(sneakyFormal.status, 400);

    // Incomplete task staged explicitly as 待确认 -> succeeds (201) with ZERO fabricated fields!
    const staged = await apiReq(baseUrl, 'POST', '/api/workitems', execToken, {
      title: '暂存待确认任务',
      objective: '调研华南区大客户定制报表需求',
      status: '待确认',
    });
    assert.equal(staged.status, 201);
    const wi = staged.data as unknown as WorkItem;
    assert.equal(wi.status, '待确认');
    assert.equal(wi.ownerId, '', 'Must NOT fabricate ownerId on 待确认 task');
    assert.equal(wi.startDate, '', 'Must NOT fabricate startDate on 待确认 task');
    assert.equal(wi.dueDate, '', 'Must NOT fabricate dueDate on 待确认 task');
    assert.equal(wi.priority, '', 'Must NOT fabricate priority on 待确认 task');
    assert.equal(wi.acceptanceCriteria, '', 'Must NOT fabricate acceptanceCriteria on 待确认 task');
    assert.equal(wi.projectId, null, 'Must NOT fabricate default projectId on 待确认 task');
  });

  it('2. PATCH /api/workitems/:id & POST /api/workitems/:id/accept: blocks incomplete transitions into ANY formal status and blocks wiping 7 elements on formal tasks', async () => {
    // Create an incomplete 待确认 task first
    const stagedRes = await apiReq(baseUrl, 'POST', '/api/workitems', execToken, {
      title: '待补齐七要素的状态流转验证任务',
      objective: '验证状态机对七要素的严格门禁',
      status: '待确认',
    });
    assert.equal(stagedRes.status, 201);
    const wiId = String(stagedRes.data.id);

    // Attempt to jump from 待确认 -> 待开始 WITHOUT completing 7 elements MUST fail (fixes assertStatusTransition no-op bug!)
    const badStart = await apiReq(baseUrl, 'PATCH', `/api/workitems/${wiId}`, execToken, {
      patch: { status: '待开始' },
    });
    assert.equal(badStart.status, 400, 'Must block 待确认 -> 待开始 when 7 elements are incomplete');

    // Attempt to jump directly from 待确认 -> 进行中 MUST fail
    const badInProgress = await apiReq(baseUrl, 'PATCH', `/api/workitems/${wiId}`, execToken, {
      patch: { status: '进行中' },
    });
    assert.equal(badInProgress.status, 400);

    // Attempt to jump directly to 已完成 via /accept MUST fail
    const badAccept = await apiReq(baseUrl, 'POST', `/api/workitems/${wiId}/accept`, execToken, {
      approved: true,
      note: '尝试绕过校验直接验收完成',
    });
    assert.equal(badAccept.status, 400);

    // Complete all 7 elements AND transition to 待开始 in one PATCH -> succeeds (200)
    const completePatch = await apiReq(baseUrl, 'PATCH', `/api/workitems/${wiId}`, execToken, {
      patch: {
        ownerId: 'usr-lin',
        assigneeId: 'usr-lin',
        startDate: todayIso(),
        dueDate: shiftDate(5),
        priority: 'P1',
        acceptanceCriteria: '通过自动化单测与接口核验并归档报告',
        projectId: 'PRJ-101',
        status: '待开始',
      },
    });
    assert.equal(completePatch.status, 200);
    assert.equal(completePatch.data.status, '待开始');

    // Now try to wipe acceptanceCriteria or projectId or ownerId on the ALREADY-FORMAL task -> MUST fail with 400
    const wipeCriteria = await apiReq(baseUrl, 'PATCH', `/api/workitems/${wiId}`, execToken, {
      patch: { acceptanceCriteria: '' },
    });
    assert.equal(wipeCriteria.status, 400, 'Must NOT allow wiping acceptanceCriteria on a formal task');

    const wipeProject = await apiReq(baseUrl, 'PATCH', `/api/workitems/${wiId}`, execToken, {
      patch: { projectId: null },
    });
    assert.equal(wipeProject.status, 400, 'Must NOT allow clearing projectId on a formal task');

    const writeUncertainOwner = await apiReq(baseUrl, 'PATCH', `/api/workitems/${wiId}`, execToken, {
      patch: { objective: 'TBD 临时改一下' },
    });
    assert.equal(writeUncertainOwner.status, 400, 'Must NOT allow writing TBD into a formal task');

    // Validate invalid subtask dates/uncertain title on PATCH subtasks -> 400
    const badSubtask = await apiReq(baseUrl, 'PATCH', `/api/workitems/${wiId}`, execToken, {
      patch: {
        subtasks: [
          {
            id: 'st-bad',
            title: '待定子项',
            done: false,
            assigneeType: 'human',
            assigneeId: 'usr-lin',
          },
        ],
      },
    });
    assert.equal(badSubtask.status, 400);
  });

  it('3. POST /api/signals/:id/convert: rejects incomplete formal conversion (400), stages incomplete signal as 待确认 without fabrication, and never fabricates priority/owner/dates/project', async () => {
    const ingestRes = await apiReq(baseUrl, 'POST', '/api/signals/ingest', execToken, {
      sourceSystem: '钉钉',
      title: '华东客户反馈导出偶尔超时',
      rawContent: '客户提到月底导出有点慢，具体负责人和交付时间尚未确认。',
    });
    assert.equal(ingestRes.status, 201);
    const sigId = String(ingestRes.data.id);

    // Converting without all 7 elements (formal) -> 400
    const blocked = await apiReq(baseUrl, 'POST', `/api/signals/${sigId}/convert`, execToken, {
      draft: {
        title: '华东客户导出超时排查',
        objective: '定位华东客户导出超时原因',
      },
    });
    assert.equal(blocked.status, 400);
    const miss = blocked.data.missingFields as string[];
    assert.ok(miss.includes('责任人'));
    assert.ok(miss.includes('开始时间'));
    assert.ok(miss.includes('截止时间'));
    assert.ok(miss.includes('优先级'));
    assert.ok(miss.includes('交付标准'));
    assert.ok(miss.includes('关联项目'));

    // Staging incomplete signal via allowPendingConfirmation: true -> 201 in 待确认 with zero fabrication
    const staged = await apiReq(baseUrl, 'POST', `/api/signals/${sigId}/convert`, execToken, {
      draft: {
        title: '华东客户导出超时排查（待确认）',
        objective: '定位华东客户导出超时原因',
      },
      allowPendingConfirmation: true,
    });
    assert.equal(staged.status, 201);
    assert.equal(staged.data.pendingConfirmation, true);
    const stagedWi = staged.data.workItem as WorkItem;
    assert.equal(stagedWi.status, '待确认');
    assert.equal(stagedWi.ownerId, '');
    assert.equal(stagedWi.startDate, '');
    assert.equal(stagedWi.dueDate, '');
    assert.equal(stagedWi.priority, '');
    assert.equal(stagedWi.acceptanceCriteria, '');
    assert.equal(stagedWi.projectId, null);

    // Signal remains 待人工确认 (not masquerading as 已转化为任务)
    const sigAfter = db.getSignals().find((s) => s.id === sigId);
    assert.equal(sigAfter?.status, '待人工确认');
  });

  it('4. POST /api/projects & POST /api/projects/:id/workitems: blocks silent project defaults and enforces unified 7-element validation on project subtasks', async () => {
    // Creating project without ownerId/startDate/endDate/priority -> 400 (no silent todayIso() or req.auth.user.id!)
    const badPrj = await apiReq(baseUrl, 'POST', '/api/projects', leadToken, {
      name: '缺少日期和负责人的项目',
      objective: '验证禁止静默填充',
      departmentId: 'dept-prod',
    });
    assert.equal(badPrj.status, 400);
    const errs = badPrj.data.validationErrors as string[];
    assert.ok(errs.some((e) => e.includes('负责人')));
    assert.ok(errs.some((e) => e.includes('开始日期')));
    assert.ok(errs.some((e) => e.includes('结束日期')));

    // Creating valid project with explicit fields -> 201
    const okPrj = await apiReq(baseUrl, 'POST', '/api/projects', leadToken, {
      name: '严格七要素验收专项',
      objective: '确保全部项目子任务经过严格七要素核验',
      ownerId: 'usr-lin',
      departmentId: 'dept-prod',
      startDate: todayIso(),
      endDate: shiftDate(14),
      priority: 'P1',
      strategicGoalId: 'sg-1',
    });
    assert.equal(okPrj.status, 201);
    const prjId = String(okPrj.data.id);

    // Creating incomplete formal project subtask -> 400
    const badSub = await apiReq(baseUrl, 'POST', `/api/projects/${prjId}/workitems`, leadToken, {
      title: '缺少交付标准与日期的项目子任务',
      objective: '验证项目子任务七要素拦截',
      ownerId: 'usr-lin',
    });
    assert.equal(badSub.status, 400);
    const subMiss = badSub.data.missingFields as string[];
    assert.ok(subMiss.includes('开始时间'));
    assert.ok(subMiss.includes('截止时间'));
    assert.ok(subMiss.includes('优先级'));
    assert.ok(subMiss.includes('交付标准'));

    // Staging incomplete project subtask as 待确认 -> 201 with zero fabricated fields
    const pendingSub = await apiReq(baseUrl, 'POST', `/api/projects/${prjId}/workitems`, leadToken, {
      title: '暂存待确认的项目子任务',
      objective: '待确认交付标准与排期',
      allowPendingConfirmation: true,
    });
    assert.equal(pendingSub.status, 201);
    const pendingWi = pendingSub.data as unknown as WorkItem;
    assert.equal(pendingWi.status, '待确认');
    assert.equal(pendingWi.projectId, prjId);
    assert.equal(pendingWi.ownerId, '');
    assert.equal(pendingWi.startDate, '');
    assert.equal(pendingWi.dueDate, '');
    assert.equal(pendingWi.acceptanceCriteria, '');

    // Creating complete project subtask -> 201 in 待开始
    const okSub = await apiReq(baseUrl, 'POST', `/api/projects/${prjId}/workitems`, leadToken, {
      title: '要素齐全的正式项目子任务',
      objective: '完成需求核对与架构评审文档',
      ownerId: 'usr-lin',
      startDate: todayIso(),
      dueDate: shiftDate(5),
      priority: 'P1',
      acceptanceCriteria: '评审纪要经产品与研发双签确认并归档',
    });
    assert.equal(okSub.status, 201);
    assert.equal(okSub.data.status, '待开始');
    assert.equal(okSub.data.projectId, prjId);
  });

  it('5. POST /api/discoveries/:id/approve-project & approve-task: blocks silent project/subtask date & owner fabrication, supports 待确认 staging', async () => {
    // approve-project WITHOUT project startDate/endDate or subtask startDate -> 400 (no silent todayIso / projectStartDate fill!)
    const noDatesProj = await apiReq(baseUrl, 'POST', '/api/discoveries/DISC-301/approve-project', execToken, {
      customProject: {
        name: '缺日期立项测试',
        objective: '验证立项不静默填日期',
        ownerId: 'usr-lin',
        departmentId: 'dept-prod',
        priority: 'P0',
        subtasks: [
          {
            title: '子任务未填开始时间与负责人',
            objective: '验证不从项目静默继承负责人或开始日期',
            departmentId: 'dept-prod',
            ownerId: '',
            startDate: '',
            dueDate: shiftDate(5),
            acceptanceCriteria: '完整输出校验报告',
          },
        ],
      },
    });
    assert.equal(noDatesProj.status, 400);
    const pErrs = noDatesProj.data.validationErrors as string[];
    assert.ok(pErrs.some((e) => e.includes('开始日期')));
    assert.ok(pErrs.some((e) => e.includes('结束日期')));
    const sErrs = noDatesProj.data.subtaskErrors as Array<{ missingFields: string[] }>;
    assert.ok(sErrs[0].missingFields.includes('责任人'), 'Subtask must NOT silently inherit project ownerId');
    assert.ok(sErrs[0].missingFields.includes('开始时间'), 'Subtask must NOT silently inherit project startDate');

    // approve-project with complete project dates + allowPendingConfirmation=true -> project created, incomplete subtask enters 待确认 without fabrication
    const stagedProj = await apiReq(baseUrl, 'POST', '/api/discoveries/DISC-301/approve-project', execToken, {
      customProject: {
        name: '华东大客户对账稳定性根治专项',
        objective: '验证允许不完整子任务进入暂存状态且零编造',
        ownerId: 'usr-lin',
        departmentId: 'dept-prod',
        priority: 'P0',
        startDate: todayIso(),
        endDate: shiftDate(10),
        subtasks: [
          {
            title: '补充华东区业务验收指标与排期',
            objective: '需要业务方补充验收指标',
            departmentId: 'dept-prod',
            ownerId: '',
            startDate: '',
            dueDate: '',
            acceptanceCriteria: '',
          },
        ],
      },
      allowPendingConfirmation: true,
    });
    assert.equal(stagedProj.status, 201);
    const createdSubs = stagedProj.data.workItems as WorkItem[];
    assert.equal(createdSubs.length, 1);
    assert.equal(createdSubs[0].status, '待确认');
    assert.equal(createdSubs[0].ownerId, '');
    assert.equal(createdSubs[0].startDate, '');
    assert.equal(createdSubs[0].dueDate, '');
    assert.equal(createdSubs[0].acceptanceCriteria, '');

    // approve-task on DISC-303 with allowPendingConfirmation=true and incomplete fields -> 201 in 待确认, zero fabrication
    const stagedTask = await apiReq(baseUrl, 'POST', '/api/discoveries/DISC-303/approve-task', execToken, {
      draft: {
        title: '租户级审计日志冷备策略预研',
        objective: '梳理冷备存储成本与归属项目',
        ownerId: '',
        startDate: '',
        dueDate: '',
        priority: '',
        acceptanceCriteria: '',
        projectId: null,
      },
      allowPendingConfirmation: true,
    });
    assert.equal(stagedTask.status, 201);
    const discWi = stagedTask.data as unknown as WorkItem;
    assert.equal(discWi.status, '待确认');
    assert.equal(discWi.ownerId, '');
    assert.equal(discWi.startDate, '');
    assert.equal(discWi.dueDate, '');
    assert.equal(discWi.priority, '');
    assert.equal(discWi.acceptanceCriteria, '');
    assert.equal(discWi.projectId, null);
  });
});
