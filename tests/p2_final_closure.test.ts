import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

// Minimal valid 1x1 transparent PNG
const VALID_1X1_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function apiReq(
  baseUrl: string,
  method: string,
  reqPath: string,
  token?: string,
  body?: unknown
): Promise<{ status: number; data: Record<string, unknown>; text: string }> {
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
  return { status: res.status, data, text };
}

async function login(baseUrl: string, userId: string, password = DEMO_PASSWORD): Promise<string> {
  const res = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
    userId,
    password,
  });
  assert.equal(res.status, 200, `Login failed for ${userId}: ${res.text}`);
  return String(res.data.token);
}

async function startTempApp(dbFile: string) {
  const ctx = createHAFlowApp({ dbPath: dbFile });
  const srv = http.createServer(ctx.app);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const addr = srv.address() as net.AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    srv.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    ctx.db.close();
  };
  return { ctx, baseUrl, close };
}

describe('P2 Final Closure: Dashboard Period Filtering & Charts Trend, Scope AI Report RBAC/Fail-Closed, and PDA Photo Evidence & Acceptance Loop', () => {
  it('1. Supports period filtering (all/week/month/quarter/custom) and 6-bucket completionTrend across all 4 dashboards, rejecting invalid custom ranges with 400', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-p2-period-'));
    const dbFile = path.join(tmpDir, 'p2-period.sqlite');
    let boot: Awaited<ReturnType<typeof startTempApp>> | undefined;

    try {
      boot = await startTempApp(dbFile);
      const execToken = await login(boot.baseUrl, 'usr-shen');

      for (const endpoint of [
        '/api/dashboards/personal',
        '/api/dashboards/department',
        '/api/dashboards/strategic',
        '/api/dashboards/diagnostics',
      ]) {
        for (const period of ['all', 'week', 'month', 'quarter'] as const) {
          const res = await apiReq(
            boot.baseUrl,
            'GET',
            `${endpoint}?includeDemo=true&period=${period}`,
            execToken
          );
          assert.equal(res.status, 200, `${endpoint} period=${period} failed: ${res.text}`);
          const pf = res.data.periodFilter as Record<string, unknown>;
          assert.ok(pf, `${endpoint} should include periodFilter`);
          assert.equal(pf.period, period);
          assert.equal(typeof pf.label, 'string');
          const trend = res.data.completionTrend as Array<Record<string, unknown>>;
          assert.ok(Array.isArray(trend) && trend.length === 6, `${endpoint} should return 6 completionTrend buckets`);
          for (const pt of trend) {
            assert.equal(typeof pt.label, 'string');
            assert.equal(typeof pt.completed, 'number');
            assert.equal(typeof pt.active, 'number');
            assert.equal(typeof pt.overdue, 'number');
          }
        }
      }

      // Valid custom range
      const customOk = await apiReq(
        boot.baseUrl,
        'GET',
        '/api/dashboards/strategic?includeDemo=true&period=custom&startDate=2026-01-01&endDate=2026-12-31',
        execToken
      );
      assert.equal(customOk.status, 200, `Custom period failed: ${customOk.text}`);
      const customPf = customOk.data.periodFilter as Record<string, unknown>;
      assert.equal(customPf.period, 'custom');
      assert.equal(customPf.startDate, '2026-01-01');
      assert.equal(customPf.endDate, '2026-12-31');

      // Invalid custom range (startDate > endDate) -> 400
      const customBadOrder = await apiReq(
        boot.baseUrl,
        'GET',
        '/api/dashboards/personal?period=custom&startDate=2026-12-31&endDate=2026-01-01',
        execToken
      );
      assert.equal(customBadOrder.status, 400);

      // Missing custom dates -> 400
      const customMissing = await apiReq(
        boot.baseUrl,
        'GET',
        '/api/dashboards/department?period=custom',
        execToken
      );
      assert.equal(customMissing.status, 400);
    } finally {
      await boot?.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('2. Enforces RBAC and strict Fail-Closed (503 LLM_NOT_CONFIGURED) on POST /api/analytics/scope-report', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-p2-scope-'));
    const dbFile = path.join(tmpDir, 'p2-scope.sqlite');
    let boot: Awaited<ReturnType<typeof startTempApp>> | undefined;

    const prevKey = process.env.LLM_API_KEY;
    const prevGeminiKey = process.env.GEMINI_API_KEY;
    delete process.env.LLM_API_KEY;
    delete process.env.GEMINI_API_KEY;

    try {
      boot = await startTempApp(dbFile);
      const execToken = await login(boot.baseUrl, 'usr-shen');
      const leadToken = await login(boot.baseUrl, 'usr-lin'); // dept-prod
      const memberToken = await login(boot.baseUrl, 'usr-he'); // MEMBER

      // MEMBER forbidden from both department and enterprise reports
      assert.equal(
        (await apiReq(boot.baseUrl, 'POST', '/api/analytics/scope-report', memberToken, { scope: 'department' }))
          .status,
        403
      );
      assert.equal(
        (await apiReq(boot.baseUrl, 'POST', '/api/analytics/scope-report', memberToken, { scope: 'enterprise' }))
          .status,
        403
      );

      // DEPT_LEAD forbidden from enterprise report and cross-department report
      assert.equal(
        (await apiReq(boot.baseUrl, 'POST', '/api/analytics/scope-report', leadToken, { scope: 'enterprise' })).status,
        403
      );
      assert.equal(
        (
          await apiReq(boot.baseUrl, 'POST', '/api/analytics/scope-report', leadToken, {
            scope: 'department',
            departmentId: 'dept-sales',
          })
        ).status,
        403
      );

      // DEPT_LEAD on own department without LLM key -> strict Fail-Closed 503
      const leadOwnRes = await apiReq(boot.baseUrl, 'POST', '/api/analytics/scope-report', leadToken, {
        scope: 'department',
        departmentId: 'dept-prod',
        includeDemo: true,
        period: 'month',
      });
      assert.equal(leadOwnRes.status, 503, `Expected 503 LLM_NOT_CONFIGURED, got ${leadOwnRes.status}: ${leadOwnRes.text}`);

      // EXECUTIVE on enterprise report without LLM key -> strict Fail-Closed 503
      const execEntRes = await apiReq(boot.baseUrl, 'POST', '/api/analytics/scope-report', execToken, {
        scope: 'enterprise',
        includeDemo: true,
        period: 'quarter',
      });
      assert.equal(execEntRes.status, 503, `Expected 503 LLM_NOT_CONFIGURED, got ${execEntRes.status}: ${execEntRes.text}`);
    } finally {
      if (prevKey !== undefined) process.env.LLM_API_KEY = prevKey;
      if (prevGeminiKey !== undefined) process.env.GEMINI_API_KEY = prevGeminiKey;
      await boot?.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('3. Completes PDA/Mobile field photo evidence upload (with magic-byte check), field comment, and acceptance approval loop', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-p2-pda-'));
    const dbFile = path.join(tmpDir, 'p2-pda.sqlite');
    let boot: Awaited<ReturnType<typeof startTempApp>> | undefined;

    try {
      boot = await startTempApp(dbFile);
      const execToken = await login(boot.baseUrl, 'usr-shen');

      // Find an existing project to satisfy strict 7-element creation
      const bootRes = await apiReq(boot.baseUrl, 'GET', '/api/bootstrap', execToken);
      assert.equal(bootRes.status, 200);
      const projects = bootRes.data.projects as Array<{ id: string }>;
      assert.ok(projects.length > 0);
      const projectId = projects[0].id;

      // Create work item
      const createRes = await apiReq(boot.baseUrl, 'POST', '/api/workitems', execToken, {
        title: 'PDA 产线网关巡检与现场拍照验收工单',
        objective: '完成 3 号产线网关接线复核并回传现场拍照证据',
        ownerId: 'usr-shen',
        assigneeType: 'human',
        assigneeId: 'usr-shen',
        startDate: '2026-11-20',
        dueDate: '2026-12-10',
        priority: 'P1',
        acceptanceCriteria: '上传现场清晰照片并经巡检负责人确认无报警',
        projectId,
      });
      assert.equal(createRes.status, 201, `Work item create failed: ${createRes.text}`);
      const wiId = String(createRes.data.id);

      // Reject spoofed PNG (invalid magic bytes)
      const badPhoto = await apiReq(boot.baseUrl, 'POST', `/api/workitems/${wiId}/deliverables`, execToken, {
        title: '伪造图片证据',
        fileName: 'spoof.png',
        fileBase64: Buffer.from('not-a-real-png-header').toString('base64'),
      });
      assert.equal(badPhoto.status, 400, `Expected 400 for spoofed PNG, got ${badPhoto.status}`);

      // Upload valid PNG photo evidence
      const goodPhoto = await apiReq(boot.baseUrl, 'POST', `/api/workitems/${wiId}/deliverables`, execToken, {
        title: 'PDA 现场拍照证据：plc-check.png',
        summary: '产线 PLC 指示灯绿灯正常',
        fileName: 'plc-check.png',
        fileBase64: `data:image/png;base64,${VALID_1X1_PNG_BASE64}`,
      });
      assert.equal(goodPhoto.status, 201, `Valid photo upload failed: ${goodPhoto.text}`);
      const ev = goodPhoto.data.evidence as Record<string, unknown>;
      assert.equal(ev.fileName, 'plc-check.png');
      assert.ok(Number(ev.fileSize) > 0);

      // Post PDA field comment (persisted via PATCH /api/workitems/:id)
      const commentRes = await apiReq(boot.baseUrl, 'PATCH', `/api/workitems/${wiId}`, execToken, {
        comments: [
          {
            id: `cm-pda-${Date.now()}`,
            authorType: 'human',
            authorId: 'usr-shen',
            content: '[PDA现场] 已复核接线并上传现场照片，申请提验',
            createdAt: '2026-11-28 19:20',
          },
        ],
      });
      assert.equal(commentRes.status, 200, `Comment update failed: ${commentRes.text}`);

      // Move to 进行中 -> 待验收 -> Approve acceptance
      assert.equal(
        (await apiReq(boot.baseUrl, 'PATCH', `/api/workitems/${wiId}`, execToken, { status: '进行中' })).status,
        200
      );
      assert.equal(
        (await apiReq(boot.baseUrl, 'PATCH', `/api/workitems/${wiId}`, execToken, { status: '待验收' })).status,
        200
      );
      const acceptRes = await apiReq(boot.baseUrl, 'POST', `/api/workitems/${wiId}/accept`, execToken, {
        approved: true,
        note: 'PDA 现场核验照片证据通过',
      });
      assert.equal(acceptRes.status, 200, `Accept failed: ${acceptRes.text}`);
      const updatedWi = (acceptRes.data.workItem || acceptRes.data) as Record<string, unknown>;
      assert.equal(updatedWi.status, '已完成');
    } finally {
      await boot?.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
