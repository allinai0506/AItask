import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import { EnterpriseLLMClient } from '../server/llm/llmClient';
import { parseUploadedDocument } from '../server/skills/documentParser';
import { WorkItem } from '../src/types/domain';

function makeTempDbPath(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  return path.join(dir, 'haflow.sqlite');
}

async function apiJson(
  baseUrl: string,
  method: string,
  reqPath: string,
  token?: string,
  body?: unknown
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

async function loginAs(baseUrl: string, email: string): Promise<string> {
  const password = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
  const res = await apiJson(baseUrl, 'POST', '/api/auth/login', undefined, { identifier: email, password });
  assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.data)}`);
  return String(res.data.token);
}

async function createPendingAcceptanceTask(baseUrl: string, token: string, ownerId: string, projectId: string, departmentId: string): Promise<WorkItem> {
  const created = await apiJson(baseUrl, 'POST', '/api/workitems', token, {
    title: '交付物并发验收回归任务',
    objective: '验证交付物异步解析与人工验收并发时不丢失验收结果',
    ownerId,
    projectId,
    departmentId,
    startDate: '2026-12-01',
    dueDate: '2026-12-30',
    priority: 'P1',
    acceptanceCriteria: '交付物附件齐全且经负责人终审通过',
  });
  assert.ok(created.status === 200 || created.status === 201, `Create task failed: ${JSON.stringify(created.data)}`);
  const wi = (created.data.workItem || created.data) as WorkItem;
  const toInProgress = await apiJson(baseUrl, 'PATCH', `/api/workitems/${wi.id}`, token, { status: '进行中' });
  assert.equal(toInProgress.status, 200, `Move to 进行中 failed: ${JSON.stringify(toInProgress.data)}`);
  const toPending = await apiJson(baseUrl, 'PATCH', `/api/workitems/${wi.id}`, token, { status: '待验收' });
  assert.equal(toPending.status, 200, `Move to 待验收 failed: ${JSON.stringify(toPending.data)}`);
  return toPending.data as unknown as WorkItem;
}

test('Concurrent deliverable upload never overwrites acceptance approval or rejection (preserves status, acceptance metadata, and both evidence IDs)', async () => {
  const dbPath = makeTempDbPath('haflow-deliv-race');

  let parseStarted!: () => void;
  let releaseParse!: () => void;
  let parseStartedPromise = new Promise<void>((r) => { parseStarted = r; });
  let releaseParsePromise = new Promise<void>((r) => { releaseParse = r; });
  const resetGate = () => {
    parseStartedPromise = new Promise<void>((r) => { parseStarted = r; });
    releaseParsePromise = new Promise<void>((r) => { releaseParse = r; });
  };

  const controlledParser: typeof parseUploadedDocument = async (params) => {
    parseStarted();
    await releaseParsePromise;
    return parseUploadedDocument(params);
  };

  const { app, db } = createHAFlowApp({ dbPath, documentParser: controlledParser });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const execUser = db.getUsers().find((u) => u.id === 'usr-shen') || db.getUsers()[0];
    const token = await loginAs(baseUrl, execUser.email);
    const project = db.getProjects()[0];

    // --- Scenario 1: Upload starts -> Manager APPROVES -> Upload finishes ---
    const wi1 = await createPendingAcceptanceTask(baseUrl, token, execUser.id, project.id, execUser.departmentId);
    db.upsertApproval({
      id: `APR-RACE-1-${Date.now()}`,
      targetType: 'work_acceptance',
      targetId: wi1.id,
      title: `验收审批：${wi1.title}`,
      requesterType: 'human',
      requesterId: execUser.id,
      approverId: execUser.id,
      status: '待审批',
      createdAt: '2026-12-06 10:00:00',
    });

    const upload1Promise = apiJson(baseUrl, 'POST', `/api/workitems/${wi1.id}/deliverables`, token, {
      title: '最终交付报告',
      fileName: 'final-report.txt',
      fileBase64: Buffer.from('交付物正文内容：全部条款已完成验证。', 'utf8').toString('base64'),
    });

    // Wait until document parsing is actively in progress
    await parseStartedPromise;

    // Concurrent manager acceptance approval completes while document is still parsing
    const approveRes = await apiJson(baseUrl, 'POST', `/api/workitems/${wi1.id}/accept`, token, {
      approved: true,
      note: '指标全部达标，准予验收通过',
    });
    assert.equal(approveRes.status, 200);
    const approvedWi = approveRes.data as unknown as WorkItem;
    assert.equal(approvedWi.status, '已完成');
    const acceptEvId1 = approvedWi.evidenceIds[approvedWi.evidenceIds.length - 1];
    assert.ok(acceptEvId1);

    // Let document parsing finish
    releaseParse();
    const upload1Res = await upload1Promise;
    assert.equal(upload1Res.status, 201);
    const uploadedEvId1 = (upload1Res.data.evidence as { id: string }).id;

    // Verify DB state & response: status MUST remain 已完成, acceptance metadata preserved, attachment & both evidence IDs present
    const persisted1 = db.getWorkItemById(wi1.id)!;
    assert.equal(persisted1.status, '已完成', 'Deliverable upload must NOT revert approved task back to 待验收');
    assert.equal(persisted1.acceptedBy, execUser.name);
    assert.ok(persisted1.acceptedAt);
    assert.ok(persisted1.completedAt);
    assert.equal(persisted1.acceptanceNote, '指标全部达标，准予验收通过');
    assert.ok(persisted1.attachments.some((a) => a.name === 'final-report.txt'));
    assert.ok(persisted1.evidenceIds.includes(acceptEvId1), 'Acceptance evidence ID must not be lost');
    assert.ok(persisted1.evidenceIds.includes(uploadedEvId1), 'Deliverable evidence ID must be appended');
    assert.equal((upload1Res.data.workItem as WorkItem).status, '已完成');
    const approval1 = db.getApprovals().find((a) => a.targetType === 'work_acceptance' && a.targetId === wi1.id);
    assert.equal(approval1?.status, '已批准');

    // --- Scenario 2: Upload starts -> Manager REJECTS -> Upload finishes ---
    resetGate();
    const wi2 = await createPendingAcceptanceTask(baseUrl, token, execUser.id, project.id, execUser.departmentId);
    db.upsertApproval({
      id: `APR-RACE-2-${Date.now()}`,
      targetType: 'work_acceptance',
      targetId: wi2.id,
      title: `验收审批：${wi2.title}`,
      requesterType: 'human',
      requesterId: execUser.id,
      approverId: execUser.id,
      status: '待审批',
      createdAt: '2026-12-06 10:05:00',
    });

    const upload2Promise = apiJson(baseUrl, 'POST', `/api/workitems/${wi2.id}/deliverables`, token, {
      title: '初版交付报告',
      fileName: 'draft-report.txt',
      fileBase64: Buffer.from('初版正文内容', 'utf8').toString('base64'),
    });
    await parseStartedPromise;

    const rejectRes = await apiJson(baseUrl, 'POST', `/api/workitems/${wi2.id}/accept`, token, {
      approved: false,
      note: '缺少压测数据，退回修改',
    });
    assert.equal(rejectRes.status, 200);
    const rejectedWi = rejectRes.data as unknown as WorkItem;
    assert.equal(rejectedWi.status, '进行中');
    const rejectEvId2 = rejectedWi.evidenceIds[rejectedWi.evidenceIds.length - 1];

    releaseParse();
    const upload2Res = await upload2Promise;
    assert.equal(upload2Res.status, 201);
    const uploadedEvId2 = (upload2Res.data.evidence as { id: string }).id;

    const persisted2 = db.getWorkItemById(wi2.id)!;
    assert.equal(persisted2.status, '进行中', 'Deliverable upload must NOT revert rejected task back to 待验收');
    assert.equal(persisted2.acceptanceNote, '缺少压测数据，退回修改');
    assert.ok(persisted2.attachments.some((a) => a.name === 'draft-report.txt'));
    assert.ok(persisted2.evidenceIds.includes(rejectEvId2), 'Rejection evidence ID must not be lost');
    assert.ok(persisted2.evidenceIds.includes(uploadedEvId2), 'Deliverable evidence ID must be appended');
    const approval2 = db.getApprovals().find((a) => a.targetType === 'work_acceptance' && a.targetId === wi2.id);
    assert.equal(approval2?.status, '已驳回');

    // --- Scenario 3: Upload starts -> Task is DELETED -> Upload finishes ---
    resetGate();
    const wi3 = await createPendingAcceptanceTask(baseUrl, token, execUser.id, project.id, execUser.departmentId);
    const evidenceCountBeforeDelete = db.getEvidence().length;

    const upload3Promise = apiJson(baseUrl, 'POST', `/api/workitems/${wi3.id}/deliverables`, token, {
      title: '待删任务附件',
      fileName: 'orphan-check.txt',
      fileBase64: Buffer.from('不应复活已删除任务', 'utf8').toString('base64'),
    });
    await parseStartedPromise;

    const delRes = await apiJson(baseUrl, 'DELETE', `/api/workitems/${wi3.id}`, token);
    assert.equal(delRes.status, 200);

    releaseParse();
    const upload3Res = await upload3Promise;
    assert.equal(upload3Res.status, 404, 'Upload finishing after task deletion must return 404');
    assert.equal(db.getWorkItemById(wi3.id), null, 'Deleted work item must NOT be resurrected');
    assert.equal(db.getEvidence().length, evidenceCountBeforeDelete, 'No orphan evidence should be inserted for deleted task');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
});

test('Concurrent AI acceptance review never overwrites human acceptance decision completed during LLM call', async () => {
  const dbPath = makeTempDbPath('haflow-airev-race');
  let llmStarted!: () => void;
  let releaseLlm!: () => void;
  const llmStartedPromise = new Promise<void>((r) => { llmStarted = r; });
  const releaseLlmPromise = new Promise<void>((r) => { releaseLlm = r; });

  const stubLlm = {
    getStatus: () => ({ provider: 'gemini', model: 'stub', configured: true, privateMode: false, message: 'ok' }),
    generateJson: async () => {
      llmStarted();
      await releaseLlmPromise;
      return {
        provider: 'gemini',
        model: 'stub',
        data: {
          verdict: '建议通过',
          complianceScore: 96,
          summary: '所有交付条款均已满足',
          criteriaChecklist: [{ criterion: '交付物齐全', status: '已满足', evidence: '正文已核验' }],
          missingItems: [],
          riskNotes: [],
        },
      };
    },
  } as unknown as EnterpriseLLMClient;

  const { app, db } = createHAFlowApp({ dbPath, llmClient: stubLlm });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const execUser = db.getUsers().find((u) => u.id === 'usr-shen') || db.getUsers()[0];
    const token = await loginAs(baseUrl, execUser.email);
    const project = db.getProjects()[0];
    const wi = await createPendingAcceptanceTask(baseUrl, token, execUser.id, project.id, execUser.departmentId);

    const reviewPromise = apiJson(baseUrl, 'POST', `/api/workitems/${wi.id}/ai-acceptance-review`, token, {
      deliverableTitle: '交付说明',
      deliverableContent: '全部验收标准已逐项核对完成',
    });

    await llmStartedPromise;

    const approveRes = await apiJson(baseUrl, 'POST', `/api/workitems/${wi.id}/accept`, token, {
      approved: true,
      note: '人工已终审通过',
    });
    assert.equal(approveRes.status, 200);
    const acceptEvId = (approveRes.data as unknown as WorkItem).evidenceIds.slice(-1)[0];

    releaseLlm();
    const reviewRes = await reviewPromise;
    assert.equal(reviewRes.status, 201);
    const reviewEvId = (reviewRes.data.evidence as { id: string }).id;

    const persisted = db.getWorkItemById(wi.id)!;
    assert.equal(persisted.status, '已完成', 'AI review completion must NOT revert approved task back to 待验收');
    assert.equal(persisted.acceptanceNote, '人工已终审通过');
    assert.ok(persisted.evidenceIds.includes(acceptEvId), 'Acceptance evidence ID must be preserved');
    assert.ok(persisted.evidenceIds.includes(reviewEvId), 'AI review evidence ID must be appended');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
});
