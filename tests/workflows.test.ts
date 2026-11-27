import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { HAFlowDatabase } from '../server/db/database';

async function apiReq(
  baseUrl: string,
  method: string,
  path: string,
  token?: string,
  body?: unknown,
  extraHeaders?: Record<string, string>
) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(extraHeaders || {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const resp = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: resp.status, data };
}

describe('Low-Code Workflow Engine (Edges, Validation, Branching, Human Approval, Compensation, Lifecycle)', () => {
  let server: http.Server;
  let db: HAFlowDatabase;
  let baseUrl = '';
  let execToken = '';
  let leadToken = '';
  let memberToken = '';

  before(async () => {
    const haflow = createHAFlowApp({ dbPath: ':memory:' });
    db = haflow.db;
    server = http.createServer(haflow.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind workflow test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const testPwd = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
    const execLogin = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, { userId: 'usr-shen', password: testPwd });
    assert.equal(execLogin.status, 200);
    execToken = String(execLogin.data.token);

    const leadLogin = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, { userId: 'usr-zhou', password: testPwd });
    assert.equal(leadLogin.status, 200);
    leadToken = String(leadLogin.data.token);

    const memberLogin = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, { userId: 'usr-he', password: testPwd });
    assert.equal(memberLogin.status, 200);
    memberToken = String(memberLogin.data.token);
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1. Rejects invalid node types, missing condition config, nonexistent edge targets, and cyclic graphs', async () => {
    // Invalid node type
    const badType = await apiReq(baseUrl, 'POST', '/api/workflows', execToken, {
      name: '非法节点类型测试',
      description: 'test',
      status: '草稿',
      triggerType: 'webhook',
      sourceConnectorId: 'src-yonyou',
      targetConnectorId: 'src-dingtalk',
      nodes: [
        { id: 't1', type: 'trigger', label: '触发器', config: {} },
        { id: 'x1', type: 'unknown_magic_node', label: '非法节点', config: {} },
      ],
      edges: [{ id: 'e1', source: 't1', target: 'x1', branch: 'default' }],
    });
    assert.equal(badType.status, 400);
    assert.match(String(badType.data.error), /非法类型/);

    // Missing condition field/value
    const badCondition = await apiReq(baseUrl, 'POST', '/api/workflows', execToken, {
      name: '条件参数缺失测试',
      description: 'test',
      status: '草稿',
      triggerType: 'webhook',
      sourceConnectorId: 'src-yonyou',
      targetConnectorId: 'src-dingtalk',
      nodes: [
        { id: 't1', type: 'trigger', label: '触发器', config: {} },
        { id: 'c1', type: 'condition', label: '空条件', config: { operator: 'eq' } },
      ],
      edges: [{ id: 'e1', source: 't1', target: 'c1', branch: 'default' }],
    });
    assert.equal(badCondition.status, 400);
    assert.match(String(badCondition.data.error), /config\.field/);

    // Cyclic graph
    const cyclic = await apiReq(baseUrl, 'POST', '/api/workflows', execToken, {
      name: '环路检测测试',
      description: 'test',
      status: '草稿',
      triggerType: 'webhook',
      sourceConnectorId: 'src-yonyou',
      targetConnectorId: 'src-dingtalk',
      nodes: [
        { id: 't1', type: 'trigger', label: '触发器', config: {} },
        { id: 'a1', type: 'action', label: '动作1', config: { actionType: 'tag_context', tags: { a: 1 } } },
        { id: 'a2', type: 'action', label: '动作2', config: { actionType: 'tag_context', tags: { b: 2 } } },
      ],
      edges: [
        { id: 'e1', source: 't1', target: 'a1', branch: 'default' },
        { id: 'e2', source: 'a1', target: 'a2', branch: 'default' },
        { id: 'e3', source: 'a2', target: 'a1', branch: 'default' },
      ],
    });
    assert.equal(cyclic.status, 400);
    assert.match(String(cyclic.data.error), /循环依赖|环路/);

    // Broken edge endpoint
    const brokenEdge = await apiReq(baseUrl, 'POST', '/api/workflows', execToken, {
      name: '悬空连线测试',
      description: 'test',
      status: '草稿',
      triggerType: 'webhook',
      sourceConnectorId: 'src-yonyou',
      targetConnectorId: 'src-dingtalk',
      nodes: [{ id: 't1', type: 'trigger', label: '触发器', config: {} }],
      edges: [{ id: 'e1', source: 't1', target: 'missing-node', branch: 'default' }],
    });
    assert.equal(brokenEdge.status, 400);
    assert.match(String(brokenEdge.data.error), /不存在/);
  });

  it('2. Executes real conditional branching (true branch runs & false branch skipped, and vice versa)', async () => {
    const saveRes = await apiReq(baseUrl, 'POST', '/api/workflows', execToken, {
      name: '条件分支真实路由测试流',
      description: '按金额阈值走不同分支',
      status: '草稿',
      triggerType: 'webhook',
      sourceConnectorId: 'src-yonyou',
      targetConnectorId: 'src-dingtalk',
      nodes: [
        { id: 'n-t', type: 'trigger', label: '入站触发', config: {} },
        { id: 'n-m', type: 'mapping', label: '用友字段映射', config: { useConnectorMapping: true } },
        {
          id: 'n-c',
          type: 'condition',
          label: '优先级是否高优',
          config: { field: 'priority', operator: 'in', value: ['P0', 'P1'] },
        },
        {
          id: 'n-true',
          type: 'action',
          label: '高优加急分支',
          config: { actionType: 'tag_context', tags: { selectedRoute: 'urgent_lane' } },
        },
        {
          id: 'n-false',
          type: 'action',
          label: '常规归档分支',
          config: { actionType: 'tag_context', tags: { selectedRoute: 'normal_lane' } },
        },
      ],
      edges: [
        { id: 'e1', source: 'n-t', target: 'n-m', branch: 'default' },
        { id: 'e2', source: 'n-m', target: 'n-c', branch: 'default' },
        { id: 'e3', source: 'n-c', target: 'n-true', branch: 'true', label: '高优' },
        { id: 'e4', source: 'n-c', target: 'n-false', branch: 'false', label: '常规' },
      ],
    });
    assert.equal(saveRes.status, 201);
    const wfId = String(saveRes.data.id);

    await apiReq(baseUrl, 'POST', `/api/workflows/${wfId}/publish`, execToken);

    // Run 1: severityLevel '1' -> priority 'P0' -> TRUE branch
    const runTrue = await apiReq(baseUrl, 'POST', `/api/workflows/${wfId}/run`, execToken, {
      inputPayload: { billNo: 'B-1', billTitle: '紧急单', exceptionDesc: '大额差异', severityLevel: '1' },
    });
    assert.equal(runTrue.status, 200);
    assert.equal(runTrue.data.status, '成功');
    const outTrue = runTrue.data.outputPayload as Record<string, unknown>;
    assert.equal(outTrue.selectedRoute, 'urgent_lane');
    const logsTrue = runTrue.data.nodeLogs as Array<{ nodeId: string; status: string }>;
    assert.equal(logsTrue.find((l) => l.nodeId === 'n-true')?.status, '成功');
    assert.equal(logsTrue.find((l) => l.nodeId === 'n-false')?.status, '跳过');

    // Run 2: severityLevel '4' -> priority 'P3' -> FALSE branch
    const runFalse = await apiReq(baseUrl, 'POST', `/api/workflows/${wfId}/run`, execToken, {
      inputPayload: { billNo: 'B-2', billTitle: '常规单', exceptionDesc: '尾差', severityLevel: '4' },
    });
    assert.equal(runFalse.status, 200);
    assert.equal(runFalse.data.status, '成功');
    const outFalse = runFalse.data.outputPayload as Record<string, unknown>;
    assert.equal(outFalse.selectedRoute, 'normal_lane');
    const logsFalse = runFalse.data.nodeLogs as Array<{ nodeId: string; status: string }>;
    assert.equal(logsFalse.find((l) => l.nodeId === 'n-false')?.status, '成功');
    assert.equal(logsFalse.find((l) => l.nodeId === 'n-true')?.status, '跳过');
  });

  it('3. Suspends on approval node for real human decision, enforces approver RBAC, and resumes/rejects correctly', async () => {
    const saveRes = await apiReq(baseUrl, 'POST', '/api/workflows', execToken, {
      name: '人工审批挂起与恢复测试流',
      description: '验证审批挂起、权限校验、批准恢复与驳回分支',
      status: '草稿',
      triggerType: 'manual',
      sourceConnectorId: 'src-yonyou',
      targetConnectorId: 'src-dingtalk',
      nodes: [
        { id: 't1', type: 'trigger', label: '触发', config: {} },
        { id: 'ap1', type: 'approval', label: '部门负责人审批', config: { approverRole: 'DEPT_LEAD' } },
        {
          id: 'act-ok',
          type: 'action',
          label: '审批通过后标记',
          config: { actionType: 'tag_context', tags: { postApproval: 'executed_after_approve' } },
        },
        {
          id: 'act-no',
          type: 'action',
          label: '驳回后标记',
          config: { actionType: 'tag_context', tags: { postApproval: 'executed_after_reject' } },
        },
      ],
      edges: [
        { id: 'e1', source: 't1', target: 'ap1', branch: 'default' },
        { id: 'e2', source: 'ap1', target: 'act-ok', branch: 'approved' },
        { id: 'e3', source: 'ap1', target: 'act-no', branch: 'rejected' },
      ],
    });
    assert.equal(saveRes.status, 201);
    const wfId = String(saveRes.data.id);
    await apiReq(baseUrl, 'POST', `/api/workflows/${wfId}/publish`, execToken);

    // Run 1 -> suspends at approval node
    const run1 = await apiReq(baseUrl, 'POST', `/api/workflows/${wfId}/run`, execToken, {
      inputPayload: { requestNo: 'REQ-AP-01' },
    });
    assert.equal(run1.status, 200);
    assert.equal(run1.data.status, '等待审批');
    assert.equal(run1.data.pendingNodeId, 'ap1');
    const approvalId = String(run1.data.pendingApprovalId || '');
    assert.ok(approvalId.startsWith('AP-WF-'));
    // Downstream must NOT have executed yet
    assert.equal((run1.data.outputPayload as Record<string, unknown>).postApproval, undefined);

    // Persisted Approval row exists in SQLite
    const persistedAp = db.getApprovals().find((a) => a.id === approvalId);
    assert.ok(persistedAp);
    assert.equal(persistedAp.targetType, 'workflow_approval');
    assert.equal(persistedAp.status, '待审批');

    // Unauthorized MEMBER cannot approve -> 403
    const denied = await apiReq(baseUrl, 'POST', `/api/workflow-runs/${run1.data.id}/approve`, memberToken, {
      approved: true,
      comment: '尝试越权审批',
    });
    assert.equal(denied.status, 403);

    // Authorized DEPT_LEAD approves -> resumes and executes act-ok
    const approvedRes = await apiReq(baseUrl, 'POST', `/api/workflow-runs/${run1.data.id}/approve`, leadToken, {
      approved: true,
      comment: '业务核验通过，同意放行',
    });
    assert.equal(approvedRes.status, 200);
    assert.equal(approvedRes.data.status, '成功');
    assert.equal((approvedRes.data.outputPayload as Record<string, unknown>).postApproval, 'executed_after_approve');
    assert.equal(db.getApprovals().find((a) => a.id === approvalId)?.status, '已批准');

    // Run 2 -> rejected by EXECUTIVE -> runs rejected branch and ends in 已驳回
    const run2 = await apiReq(baseUrl, 'POST', `/api/workflows/${wfId}/run`, execToken, {
      inputPayload: { requestNo: 'REQ-AP-02' },
    });
    assert.equal(run2.data.status, '等待审批');
    const rejectedRes = await apiReq(baseUrl, 'POST', `/api/workflow-runs/${run2.data.id}/approve`, execToken, {
      approved: false,
      comment: '预算不符，驳回',
    });
    assert.equal(rejectedRes.status, 200);
    assert.equal(rejectedRes.data.status, '已驳回');
    assert.equal((rejectedRes.data.outputPayload as Record<string, unknown>).postApproval, 'executed_after_reject');
  });

  it('4. NEVER marks workflow as 成功 when external connector returns delivered=false', async () => {
    // Workflow WITHOUT exception node -> must end in 失败 when DingTalk credentials are missing (delivered=false)
    const saveRes = await apiReq(baseUrl, 'POST', '/api/workflows', execToken, {
      name: '无补偿外发失败如实落盘流',
      description: '外部连接器返回 delivered=false 时不得标记为成功',
      status: '草稿',
      triggerType: 'webhook',
      sourceConnectorId: 'src-yonyou',
      targetConnectorId: 'src-dingtalk',
      nodes: [
        { id: 't1', type: 'trigger', label: '触发', config: {} },
        {
          id: 'tgt1',
          type: 'target',
          label: '钉钉外发回写',
          config: { connectorId: 'src-dingtalk', writebackStatus: '已同步' },
        },
      ],
      edges: [{ id: 'e1', source: 't1', target: 'tgt1', branch: 'default' }],
    });
    assert.equal(saveRes.status, 201);
    const wfId = String(saveRes.data.id);

    const runRes = await apiReq(baseUrl, 'POST', `/api/workflows/${wfId}/run`, execToken, {
      inputPayload: { sourceExternalId: 'EXT-UNCONFIGURED-1', title: '测试外发未配置凭据' },
      simulateTargetFailure: false,
    });
    assert.equal(runRes.status, 200);
    assert.equal(runRes.data.status, '失败');
    assert.notEqual(runRes.data.status, '成功');
    assert.match(String(runRes.data.errorMessage), /生产凭据未配置|未伪造/);
  });

  it('5. Executes REAL business compensation rollback (reverts created Signal in SQLite + writes transaction journal)', async () => {
    const saveRes = await apiReq(baseUrl, 'POST', '/api/workflows', execToken, {
      name: '真实业务补偿回滚验证流',
      description: '创建 Signal 后目标回写失败，自动将新建 Signal 回滚为已忽略并记补偿事务',
      status: '草稿',
      triggerType: 'webhook',
      sourceConnectorId: 'src-yonyou',
      targetConnectorId: 'src-sap',
      nodes: [
        { id: 't1', type: 'trigger', label: '用友单据触发', config: {} },
        { id: 'm1', type: 'mapping', label: '用友字段映射', config: { useConnectorMapping: true } },
        { id: 'a1', type: 'action', label: '写入收件箱生成信号', config: { actionType: 'create_signal' } },
        { id: 'tgt1', type: 'target', label: '回写 SAP 状态', config: { connectorId: 'src-sap', writebackStatus: '已同步' } },
        {
          id: 'ex1',
          type: 'exception',
          label: '回滚新建信号并记录补偿事务',
          config: { maxRetries: 2, compensationAction: 'rollback_all' },
        },
      ],
      edges: [
        { id: 'e1', source: 't1', target: 'm1', branch: 'default' },
        { id: 'e2', source: 'm1', target: 'a1', branch: 'default' },
        { id: 'e3', source: 'a1', target: 'tgt1', branch: 'default' },
        { id: 'e4', source: 'tgt1', target: 'ex1', branch: 'on_error', label: 'SAP 失败回滚' },
      ],
    });
    assert.equal(saveRes.status, 201);
    const wfId = String(saveRes.data.id);

    const runRes = await apiReq(baseUrl, 'POST', `/api/workflows/${wfId}/run`, execToken, {
      inputPayload: {
        billNo: 'YON-COMP-2026-88',
        billTitle: '待回滚的对账异常单',
        exceptionDesc: '验证目标系统失败后自动撤销该收件箱信号',
        severityLevel: '1',
      },
      simulateTargetFailure: true,
    });
    assert.equal(runRes.status, 200);
    assert.equal(runRes.data.status, '已补偿');
    assert.ok(String(runRes.data.compensationSummary || '').includes('已回滚并作废本流程新建信号'));

    const createdSignalId = String((runRes.data.outputPayload as Record<string, unknown>).createdSignalId || '');
    assert.ok(createdSignalId, 'Action node should have created a real Signal before target failed');

    // Verify REAL SQLite mutation: Signal status rolled back to '已忽略' with rollback history entry
    const rolledBackSig = db.getSignals().find((s) => s.id === createdSignalId);
    assert.ok(rolledBackSig);
    assert.equal(rolledBackSig.status, '已忽略');
    assert.ok(
      rolledBackSig.processingHistory.some((h) => h.action === '异常补偿回滚'),
      'Signal processingHistory must record the compensation rollback'
    );

    // Verify REAL transaction_journal entry with status '已补偿回滚'
    const compTx = db
      .getTransactions(50)
      .find((tx) => tx.status === '已补偿回滚' && tx.entityId === createdSignalId);
    assert.ok(compTx, 'transaction_journal must record the rollback compensation transaction');

    // Also verify compensation failure itself is honestly reported as 失败
    const compFailWf = await apiReq(baseUrl, 'POST', '/api/workflows', execToken, {
      name: '补偿本身失败测试流',
      description: '补偿动作失败时不得伪报已补偿',
      status: '草稿',
      triggerType: 'manual',
      sourceConnectorId: 'src-yonyou',
      targetConnectorId: 'src-sap',
      nodes: [
        { id: 't1', type: 'trigger', label: '触发', config: {} },
        { id: 'tgt1', type: 'target', label: '回写 SAP', config: { connectorId: 'src-sap' } },
        {
          id: 'ex1',
          type: 'exception',
          label: '补偿失败模拟',
          config: { maxRetries: 1, compensationAction: 'rollback_all', simulateCompensationFailure: true },
        },
      ],
      edges: [
        { id: 'e1', source: 't1', target: 'tgt1', branch: 'default' },
        { id: 'e2', source: 'tgt1', target: 'ex1', branch: 'on_error' },
      ],
    });
    const compFailRun = await apiReq(baseUrl, 'POST', `/api/workflows/${compFailWf.data.id}/run`, execToken, {
      inputPayload: { sourceExternalId: 'CF-1', title: '补偿失败测试' },
      simulateTargetFailure: true,
    });
    assert.equal(compFailRun.status, 200);
    assert.equal(compFailRun.data.status, '失败');
  });

  it('6. Supports publish, pause (blocks execution with 400), and resume lifecycle', async () => {
    const saveRes = await apiReq(baseUrl, 'POST', '/api/workflows', execToken, {
      name: '生命周期暂停恢复测试流',
      description: '验证发布、暂停阻断与恢复执行',
      status: '草稿',
      triggerType: 'manual',
      sourceConnectorId: 'src-yonyou',
      targetConnectorId: 'src-dingtalk',
      nodes: [
        { id: 't1', type: 'trigger', label: '触发', config: {} },
        { id: 'a1', type: 'action', label: '标记完成', config: { actionType: 'tag_context', tags: { ok: true } } },
      ],
      edges: [{ id: 'e1', source: 't1', target: 'a1', branch: 'default' }],
    });
    assert.equal(saveRes.status, 201);
    const wfId = String(saveRes.data.id);

    const pub = await apiReq(baseUrl, 'POST', `/api/workflows/${wfId}/publish`, execToken);
    assert.equal(pub.status, 200);
    assert.equal(pub.data.status, '已发布');

    const paused = await apiReq(baseUrl, 'POST', `/api/workflows/${wfId}/pause`, execToken);
    assert.equal(paused.status, 200);
    assert.equal(paused.data.status, '已暂停');

    // Executing while paused MUST be blocked with 400
    const blockedRun = await apiReq(baseUrl, 'POST', `/api/workflows/${wfId}/run`, execToken, {
      inputPayload: { ping: 1 },
    });
    assert.equal(blockedRun.status, 400);
    assert.match(String(blockedRun.data.error), /已暂停/);

    const resumed = await apiReq(baseUrl, 'POST', `/api/workflows/${wfId}/resume`, execToken);
    assert.equal(resumed.status, 200);
    assert.equal(resumed.data.status, '已发布');

    const okRun = await apiReq(baseUrl, 'POST', `/api/workflows/${wfId}/run`, execToken, {
      inputPayload: { ping: 2 },
    });
    assert.equal(okRun.status, 200);
    assert.equal(okRun.data.status, '成功');
  });
});
