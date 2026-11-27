import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { HAFlowDatabase } from '../server/db/database';
import { shiftDate } from '../server/db/seedBootstrap';
import { Execution, RiskAlert, RiskNotificationRecord, WorkItem } from '../src/types/domain';

async function apiReq(
  baseUrl: string,
  method: string,
  path: string,
  token?: string,
  body?: unknown
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const resp = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: resp.status, data };
}

function makeWorkItem(overrides: Partial<WorkItem> & { id: string; title: string }): WorkItem {
  return {
    description: overrides.title,
    sourceSystem: '人工提交',
    sourceExternalId: `TEST-${overrides.id}`,
    objective: '完成自动化风险闭环测试验证',
    ownerId: 'usr-zhao',
    assigneeType: 'human',
    assigneeId: 'usr-zhao',
    departmentId: 'dept-rd',
    startDate: shiftDate(-10),
    dueDate: shiftDate(5),
    priority: 'P1',
    acceptanceCriteria: '通过完整自动化测试并归档验收记录',
    projectId: 'PRJ-101',
    status: '进行中',
    complexity: '中',
    effortPoints: 5,
    businessValueCategory: '研发效能',
    requiredSkills: ['后端开发'],
    subtasks: [],
    comments: [],
    attachments: [],
    evidenceIds: [],
    lastUpdatedAt: `${shiftDate(0)} 10:00`,
    ...overrides,
  };
}

describe('Automated Risk Monitor (7-Type Detection, Real Connector Dispatch, Honest Status, Dedup, Escalation, Interventions)', () => {
  let server: http.Server;
  let db: HAFlowDatabase;
  let baseUrl = '';
  let execToken = '';
  let memberToken = '';

  let fetchMode: 'ok' | 'vendor_error' = 'ok';
  let fetchCalls: Array<{ url: string; body: string }> = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const body = typeof init?.body === 'string' ? init.body : '';
    fetchCalls.push({ url, body });

    if (fetchMode === 'vendor_error') {
      return new Response(JSON.stringify({ errcode: 310000, errmsg: 'keywords not in content' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({ errcode: 0, errmsg: 'ok', request_id: `DT-RCPT-${fetchCalls.length}` }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  };

  before(async () => {
    const haflow = createHAFlowApp({ dbPath: ':memory:', fetchImpl: mockFetch });
    db = haflow.db;
    server = http.createServer(haflow.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind risk test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const testPwd = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
    const execLogin = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, { userId: 'usr-shen', password: testPwd });
    assert.equal(execLogin.status, 200);
    execToken = String(execLogin.data.token);

    const memberLogin = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, { userId: 'usr-he', password: testPwd });
    assert.equal(memberLogin.status, 200);
    memberToken = String(memberLogin.data.token);
  });

  after(async () => {
    delete process.env.DINGTALK_APP_KEY;
    delete process.env.DINGTALK_APP_SECRET;
    delete process.env.DINGTALK_WEBHOOK_URL;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1. Auto-detects all 7 required risk categories (延期, 阻塞, 前置依赖, 执行失败, 交付物缺失, 验收退回, 成员过载)', async () => {
    // Seed dedicated test work items for all 7 risk classes
    db.upsertWorkItem(
      makeWorkItem({
        id: 'WI-R-OVERDUE',
        title: '延期任务样例',
        dueDate: shiftDate(-3),
        priority: 'P0',
        status: '进行中',
      })
    );
    db.upsertWorkItem(
      makeWorkItem({
        id: 'WI-R-BLOCKED',
        title: '阻塞任务样例',
        status: '阻塞',
      })
    );
    db.upsertWorkItem(
      makeWorkItem({
        id: 'WI-R-PREREQ-SRC',
        title: '未完成前置任务',
        status: '进行中',
      })
    );
    db.upsertWorkItem(
      makeWorkItem({
        id: 'WI-R-PREREQ-DST',
        title: '等待前置依赖任务',
        status: '待开始',
      })
    );
    db.upsertDependency({
      id: 'dep-r-prereq',
      fromWorkItemId: 'WI-R-PREREQ-SRC',
      toWorkItemId: 'WI-R-PREREQ-DST',
      type: 'blocks',
      note: '前置未完成阻塞',
    });

    db.upsertWorkItem(
      makeWorkItem({
        id: 'WI-R-EXECFAIL',
        title: 'Agent 执行失败任务',
        assigneeType: 'agent',
        assigneeId: 'agt-exec',
        status: '阻塞',
      })
    );
    const failedExec: Execution = {
      id: 'EX-R-FAIL-1',
      workItemId: 'WI-R-EXECFAIL',
      agentId: 'agt-exec',
      status: '失败',
      planSummary: '执行测试计划',
      proposedSubtasks: ['调用外部接口'],
      startedAt: `${shiftDate(0)} 09:00`,
      progressPercent: 40,
      currentStepTitle: '调用外部接口',
      steps: [
        {
          id: 'st-fail-1',
          executionId: 'EX-R-FAIL-1',
          stepOrder: 1,
          title: '调用外部接口',
          status: '失败',
          timestamp: `${shiftDate(0)} 09:05`,
          durationMs: 1200,
          logDetail: 'HTTP 504 Gateway Timeout',
        },
      ],
      retryCount: 0,
      failureReason: 'HTTP 504 Gateway Timeout',
      humanInterventions: [],
    };
    db.upsertExecution(failedExec);

    db.upsertWorkItem(
      makeWorkItem({
        id: 'WI-R-NODELIV',
        title: '待验收但无交付证据任务',
        status: '待验收',
        evidenceIds: [],
        attachments: [],
      })
    );

    db.upsertWorkItem(
      makeWorkItem({
        id: 'WI-R-REJECTED',
        title: '验收被退回任务',
        status: '待验收',
        evidenceIds: ['EV-DUMMY'],
      })
    );
    // Reject via real acceptance endpoint (generates rejected acceptance evidence)
    const rejRes = await apiReq(baseUrl, 'POST', '/api/workitems/WI-R-REJECTED/accept', execToken, {
      approved: false,
      note: '压测数据缺失，退回整改',
    });
    assert.equal(rejRes.status, 200);

    // Overload user usr-sun (weeklyCapacityPoints = 20 -> add 25pt work item)
    db.upsertWorkItem(
      makeWorkItem({
        id: 'WI-R-OVERLOAD',
        title: '高负荷压测专项',
        ownerId: 'usr-sun',
        assigneeId: 'usr-sun',
        departmentId: 'dept-rd',
        effortPoints: 26,
        status: '进行中',
      })
    );

    const scanRes = await apiReq(baseUrl, 'POST', '/api/risks/scan', execToken, { autoRemind: false });
    assert.equal(scanRes.status, 200);

    const allRisks = db.getRiskAlerts();
    const has = (wiId: string, type: string) =>
      allRisks.some((r) => r.workItemId === wiId && r.riskType === type);

    assert.ok(has('WI-R-OVERDUE', '已经延期'), 'Must detect 已经延期');
    assert.ok(has('WI-R-BLOCKED', '依赖任务阻塞'), 'Must detect 阻塞');
    assert.ok(has('WI-R-PREREQ-DST', '前置条件未满足'), 'Must detect 前置依赖');
    assert.ok(has('WI-R-EXECFAIL', '执行失败'), 'Must detect 执行失败');
    assert.ok(has('WI-R-NODELIV', '交付物缺失'), 'Must detect 交付物缺失');
    assert.ok(has('WI-R-REJECTED', '验收被退回'), 'Must detect 验收退回');
    assert.ok(
      allRisks.some((r) => r.riskType === '成员负载异常' && r.title.includes('孙')),
      'Must detect 成员过载'
    );
  });

  it('2. Marks unconfigured notification connector as 待配置连接器 (NEVER 发送成功) and logs recipient/time/reason', async () => {
    delete process.env.DINGTALK_APP_KEY;
    delete process.env.DINGTALK_APP_SECRET;
    delete process.env.DINGTALK_WEBHOOK_URL;
    delete process.env.FEISHU_WEBHOOK_URL;
    delete process.env.WECOM_WEBHOOK_URL;
    fetchCalls = [];

    const overdueRisk = db
      .getRiskAlerts()
      .find((r) => r.workItemId === 'WI-R-OVERDUE' && r.riskType === '已经延期');
    assert.ok(overdueRisk);

    const res = await apiReq(baseUrl, 'POST', `/api/risks/${overdueRisk.id}/action`, execToken, {
      actionType: '催办',
      connectorId: 'src-dingtalk',
      note: '请立即处理延期任务',
    });
    assert.equal(res.status, 200);
    const updated = res.data as unknown as RiskAlert;
    const lastAction = updated.actionsTaken[updated.actionsTaken.length - 1];
    assert.equal(lastAction.deliveryStatus, '待配置连接器');
    assert.notEqual(lastAction.deliveryStatus, '发送成功');
    assert.ok(lastAction.recipientName);
    assert.ok(lastAction.sentAt);
    assert.match(String(lastAction.failureReason), /生产凭据未配置|未伪造/);
    assert.equal(fetchCalls.length, 0, 'Must not fabricate external HTTP call when unconfigured');

    // Verify persisted in /api/risks/notifications
    const notifRes = await apiReq(
      baseUrl,
      'GET',
      `/api/risks/notifications?riskId=${overdueRisk.id}`,
      execToken
    );
    assert.equal(notifRes.status, 200);
    const list = notifRes.data.notifications as RiskNotificationRecord[];
    assert.ok(list.length >= 1);
    assert.equal(list[0].deliveryStatus, '待配置连接器');
    assert.equal(list[0].recipientId, 'usr-zhao');
  });

  it('3. Real connector dispatch: vendor error -> 发送失败; confirmed receipt -> 发送成功; duplicate call -> skipped (防重)', async () => {
    process.env.DINGTALK_APP_KEY = 'dt-test-app-key';
    process.env.DINGTALK_APP_SECRET = 'dt-test-app-secret';
    process.env.DINGTALK_WEBHOOK_URL = 'https://oapi.dingtalk.com/robot/send?access_token=test-risk-token';

    try {
      const blockedRisk = db
        .getRiskAlerts()
        .find((r) => r.workItemId === 'WI-R-BLOCKED' && r.riskType === '依赖任务阻塞');
      assert.ok(blockedRisk);

      // A. External system returns business error -> MUST be '发送失败', NEVER '发送成功'
      fetchMode = 'vendor_error';
      fetchCalls = [];
      const failRes = await apiReq(baseUrl, 'POST', `/api/risks/${blockedRisk.id}/action`, execToken, {
        actionType: '催办',
        connectorId: 'src-dingtalk',
        note: '外部系统故障测试',
      });
      assert.equal(failRes.status, 200);
      const failAction = (failRes.data as unknown as RiskAlert).actionsTaken.at(-1)!;
      assert.equal(failAction.deliveryStatus, '发送失败');
      assert.ok(failAction.failureReason && failAction.failureReason.includes('310000'));
      assert.ok(fetchCalls.length >= 1, 'Connector must actually perform outbound HTTP call');

      // B. External system confirms receipt (errcode === 0) -> '发送成功' + receipt recorded
      fetchMode = 'ok';
      fetchCalls = [];
      const okRes = await apiReq(baseUrl, 'POST', `/api/risks/${blockedRisk.id}/action`, execToken, {
        actionType: '催办',
        connectorId: 'src-dingtalk',
        note: '请立即解除阻塞',
      });
      assert.equal(okRes.status, 200);
      const okAlert = okRes.data as unknown as RiskAlert;
      const okAction = okAlert.actionsTaken.at(-1)!;
      assert.equal(okAction.deliveryStatus, '发送成功');
      assert.equal(okAction.recipientId, 'usr-zhao');
      assert.ok(okAction.externalReceiptId);
      assert.equal(fetchCalls.length, 1, 'Exactly one confirmed outbound call');

      // C. Immediate duplicate reminder within cooldown -> MUST be skipped without second HTTP call
      const dupRes = await apiReq(baseUrl, 'POST', `/api/risks/${blockedRisk.id}/action`, execToken, {
        actionType: '催办',
        connectorId: 'src-dingtalk',
        note: '重复点击催办测试',
      });
      assert.equal(dupRes.status, 200);
      const dupAction = (dupRes.data as unknown as RiskAlert).actionsTaken.at(-1)!;
      assert.equal(dupAction.deliveryStatus, '已跳过(防重)');
      assert.equal(fetchCalls.length, 1, 'Duplicate reminder MUST NOT invoke external connector again');

      // D. Automated scan with autoRemind=true: auto-escalates high-severity risks to dept manager & skips already-reminded owner
      const scan1 = await apiReq(baseUrl, 'POST', '/api/risks/scan', execToken, {
        autoRemind: true,
        connectorId: 'src-dingtalk',
      });
      assert.equal(scan1.status, 200);
      const dispatched1 = scan1.data.notificationsDispatched as RiskNotificationRecord[];
      assert.ok(
        dispatched1.some(
          (n) =>
            n.riskId === blockedRisk.id &&
            n.actionType === '升级通知' &&
            n.recipientId === 'usr-chen' &&
            n.deliveryStatus === '发送成功'
        ),
        'High-severity risk must auto-escalate to department manager (usr-chen) with real delivery'
      );
      assert.ok(Number(scan1.data.skippedDuplicateCount) >= 1, 'Already-reminded owner must be skipped');

      // Running scan again immediately should skip ALL duplicates (zero new outbound calls)
      const callsBeforeSecondScan = fetchCalls.length;
      const scan2 = await apiReq(baseUrl, 'POST', '/api/risks/scan', execToken, {
        autoRemind: true,
        connectorId: 'src-dingtalk',
      });
      assert.equal(scan2.status, 200);
      assert.equal(
        (scan2.data.notificationsDispatched as RiskNotificationRecord[]).length,
        0,
        'Second immediate scan must dispatch 0 duplicate notifications'
      );
      assert.equal(fetchCalls.length, callsBeforeSecondScan);
    } finally {
      delete process.env.DINGTALK_APP_KEY;
      delete process.env.DINGTALK_APP_SECRET;
      delete process.env.DINGTALK_WEBHOOK_URL;
    }
  });

  it('4. Supports reassignment, Agent retry, human takeover, and enforces server-side RBAC (403 for unauthorized MEMBER)', async () => {
    const overloadRisk = db
      .getRiskAlerts()
      .find((r) => r.riskType === '成员负载异常' && r.title.includes('孙'));
    assert.ok(overloadRisk);

    // Unauthorized MEMBER from another dept (usr-he is in dept-prod, task is in dept-rd) -> 403
    const denied = await apiReq(baseUrl, 'POST', `/api/risks/${overloadRisk.id}/action`, memberToken, {
      actionType: '重新分配',
      note: '尝试越权重派',
    });
    assert.equal(denied.status, 403);

    // Algorithmic reassignment relieves overloaded usr-sun -> assigns to a DIFFERENT user & marks 已缓解
    const reassignRes = await apiReq(baseUrl, 'POST', `/api/risks/${overloadRisk.id}/action`, execToken, {
      actionType: '重新分配',
      note: '负载均衡分流',
    });
    assert.equal(reassignRes.status, 200);
    assert.equal(reassignRes.data.status, '已缓解');
    const updatedOverloadWi = db.getWorkItems().find((w) => w.id === overloadRisk.workItemId);
    assert.ok(updatedOverloadWi);
    assert.notEqual(updatedOverloadWi.assigneeId, 'usr-sun', 'Must reassign away from overloaded user');

    // Agent Retry on failed execution risk
    const execFailRisk = db
      .getRiskAlerts()
      .find((r) => r.workItemId === 'WI-R-EXECFAIL' && r.riskType === '执行失败');
    assert.ok(execFailRisk);

    const retryRes = await apiReq(baseUrl, 'POST', `/api/risks/${execFailRisk.id}/action`, execToken, {
      actionType: 'Agent重试',
      note: '上游恢复后触发重试',
    });
    assert.equal(retryRes.status, 200);
    assert.equal(retryRes.data.status, '处理中');
    const retriedExec = db.getExecutions().find((e) => e.id === 'EX-R-FAIL-1');
    assert.equal(retriedExec?.status, '执行中');
    assert.equal(retriedExec?.retryCount, 1);

    // Human Takeover on execution risk
    const takeoverRes = await apiReq(baseUrl, 'POST', `/api/risks/${execFailRisk.id}/action`, execToken, {
      actionType: '人工接管',
      newAssigneeId: 'usr-zhao',
      note: '由后端负责人接管收尾',
    });
    assert.equal(takeoverRes.status, 200);
    assert.equal(takeoverRes.data.status, '已缓解');
    const takenExec = db.getExecutions().find((e) => e.id === 'EX-R-FAIL-1');
    assert.equal(takenExec?.status, '已人工接管');
    const takenWi = db.getWorkItems().find((w) => w.id === 'WI-R-EXECFAIL');
    assert.equal(takenWi?.assigneeType, 'human');
    assert.equal(takenWi?.assigneeId, 'usr-zhao');
    assert.equal(takenWi?.status, '进行中');
  });
});
