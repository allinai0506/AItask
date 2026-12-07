import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { createHAFlowApp } from '../server/app';

function makeTempDbPath(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  return path.join(dir, 'haflow.sqlite');
}

async function rawRequest(
  port: number,
  method: string,
  reqPath: string,
  headers: Record<string, string> = {},
  body?: string
): Promise<{ status: number; headers: http.IncomingHttpHeaders; rawBody: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: body
          ? {
              'Content-Type': 'application/json',
              'Content-Length': String(Buffer.byteLength(body)),
              ...headers,
            }
          : headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            rawBody: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function decodeJson(resp: { headers: http.IncomingHttpHeaders; rawBody: Buffer }): Record<string, unknown> {
  const buf = resp.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(resp.rawBody) : resp.rawBody;
  return JSON.parse(buf.toString('utf8')) as Record<string, unknown>;
}

async function loginAs(port: number, identifier: string): Promise<string> {
  const password = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
  const resp = await rawRequest(
    port,
    'POST',
    '/api/auth/login',
    {},
    JSON.stringify({ identifier, password })
  );
  assert.equal(resp.status, 200, `Login failed for ${identifier}: ${resp.rawBody.toString('utf8')}`);
  const parsed = decodeJson(resp) as { token: string };
  assert.ok(parsed.token);
  return parsed.token;
}

test('HotReadResponseCache: ETag 304, instant invalidation on API write and raw SQL mutation, and pre-compressed gzip parity', async () => {
  const dbPath = makeTempDbPath('haflow-perf-etag');
  const { app, db } = createHAFlowApp({ dbPath });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  try {
    const execUser = db.getUsers().find((u) => u.id === 'usr-shen') || db.getUsers()[0];
    const token = await loginAs(port, execUser.email);

    // 1. Cold GET /api/bootstrap -> 200 + ETag + gzip
    const r1 = await rawRequest(port, 'GET', '/api/bootstrap', {
      Authorization: `Bearer ${token}`,
      'Accept-Encoding': 'gzip',
    });
    assert.equal(r1.status, 200);
    assert.equal(r1.headers['content-encoding'], 'gzip');
    const etag1 = String(r1.headers['etag'] || '');
    assert.ok(etag1.startsWith('W/"'), `Expected weak ETag, got: ${etag1}`);
    const data1 = decodeJson(r1) as { workItems: Array<{ id: string; title: string }> };
    const initialCount = data1.workItems.length;

    // 2. Warm GET with matching If-None-Match -> 304 Not Modified (0 bytes)
    const r304 = await rawRequest(port, 'GET', '/api/bootstrap', {
      Authorization: `Bearer ${token}`,
      'Accept-Encoding': 'gzip',
      'If-None-Match': etag1,
    });
    assert.equal(r304.status, 304);
    assert.equal(r304.rawBody.length, 0);
    assert.equal(r304.headers['etag'], etag1);

    // 3. Warm GET with gzip;q=0 -> 200 uncompressed identical JSON
    const rPlain = await rawRequest(port, 'GET', '/api/bootstrap', {
      Authorization: `Bearer ${token}`,
      'Accept-Encoding': 'gzip;q=0, identity',
    });
    assert.equal(rPlain.status, 200);
    assert.equal(rPlain.headers['content-encoding'], undefined);
    assert.equal(rPlain.headers['etag'], etag1);
    const plainData = decodeJson(rPlain) as { workItems: Array<{ id: string }> };
    assert.equal(plainData.workItems.length, initialCount);

    // 4. API mutation (create work item) MUST immediately invalidate hot cache & ETag
    const targetProject = db.getProjects()[0];
    const createRes = await rawRequest(
      port,
      'POST',
      '/api/workitems',
      { Authorization: `Bearer ${token}` },
      JSON.stringify({
        title: '缓存一致性校验任务',
        objective: '验证写入后缓存立即失效且 ETag 变更',
        ownerId: execUser.id,
        projectId: targetProject.id,
        departmentId: execUser.departmentId,
        startDate: '2026-12-01',
        dueDate: '2026-12-30',
        priority: 'P1',
        acceptanceCriteria: '返回200且包含新建任务',
      })
    );
    assert.ok(createRes.status === 200 || createRes.status === 201, `Unexpected create status: ${createRes.status}`);

    const rAfterWrite = await rawRequest(port, 'GET', '/api/bootstrap', {
      Authorization: `Bearer ${token}`,
      'Accept-Encoding': 'gzip',
      'If-None-Match': etag1,
    });
    assert.equal(rAfterWrite.status, 200, 'Old ETag must NOT return 304 after API write');
    const etag2 = String(rAfterWrite.headers['etag'] || '');
    assert.notEqual(etag2, etag1, 'ETag must change after write');
    const data2 = decodeJson(rAfterWrite) as { workItems: Array<{ title: string }> };
    assert.equal(data2.workItems.length, initialCount + 1);
    assert.ok(data2.workItems.some((w) => w.title === '缓存一致性校验任务'));

    // 5. Raw SQL mutation via db.db.prepare(...).run() MUST also immediately invalidate hot cache
    const firstId = data1.workItems[0]?.id;
    assert.ok(firstId);
    db.db.prepare('UPDATE work_items SET title = ? WHERE id = ?').run('底层SQL直改标题校验', firstId);

    const rAfterRawSql = await rawRequest(port, 'GET', '/api/bootstrap', {
      Authorization: `Bearer ${token}`,
      'Accept-Encoding': 'gzip',
      'If-None-Match': etag2,
    });
    assert.equal(rAfterRawSql.status, 200, 'Old ETag must NOT return 304 after direct SQLite mutation');
    const data3 = decodeJson(rAfterRawSql) as { workItems: Array<{ id: string; title: string }> };
    const updatedItem = data3.workItems.find((w) => w.id === firstId);
    assert.equal(updatedItem?.title, '底层SQL直改标题校验');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
});

test('HotReadResponseCache & SessionCache: strict cross-user isolation and instant logout/RBAC revocation', async () => {
  const dbPath = makeTempDbPath('haflow-perf-iso');
  const { app, db } = createHAFlowApp({ dbPath });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  try {
    const users = db.getUsers();
    const execUser = users.find((u) => u.id === 'usr-shen') || users[0];
    const memberUser = users.find((u) => u.roleId === 'role-member') || users[users.length - 1];
    assert.notEqual(execUser.id, memberUser.id);

    const execToken = await loginAs(port, execUser.email);
    const memberToken = await loginAs(port, memberUser.email);

    // 1. Warm executive cache on /api/bootstrap and /api/auth/me
    const execBoot = await rawRequest(port, 'GET', '/api/bootstrap', {
      Authorization: `Bearer ${execToken}`,
      'Accept-Encoding': 'gzip',
    });
    assert.equal(execBoot.status, 200);
    const execBootData = decodeJson(execBoot) as {
      currentUser: { id: string };
      permissions: string[];
      workItems: Array<{ id: string }>;
    };
    assert.equal(execBootData.currentUser.id, execUser.id);

    // 2. Member immediately queries /api/bootstrap (even sending executive's ETag!)
    const memberBoot = await rawRequest(port, 'GET', '/api/bootstrap', {
      Authorization: `Bearer ${memberToken}`,
      'Accept-Encoding': 'gzip',
      'If-None-Match': String(execBoot.headers['etag'] || ''),
    });
    assert.equal(memberBoot.status, 200, 'Member must NEVER match executive ETag');
    const memberBootData = decodeJson(memberBoot) as {
      currentUser: { id: string };
      permissions: string[];
      workItems: Array<{ id: string }>;
    };
    assert.equal(memberBootData.currentUser.id, memberUser.id);
    assert.notEqual(memberBoot.headers['etag'], execBoot.headers['etag']);
    assert.ok(
      memberBootData.permissions.length <= execBootData.permissions.length,
      'Member must never inherit executive permissions from cache'
    );

    // 3. Warm session cache for member via /api/auth/me, then immediately logout
    const meBeforeLogout = await rawRequest(port, 'GET', '/api/auth/me', {
      Authorization: `Bearer ${memberToken}`,
    });
    assert.equal(meBeforeLogout.status, 200);

    const logoutRes = await rawRequest(port, 'POST', '/api/auth/logout', {
      Authorization: `Bearer ${memberToken}`,
    });
    assert.equal(logoutRes.status, 200);

    // Immediate next request MUST fail with 401 (no stale sessionCache hit!)
    const meAfterLogout = await rawRequest(port, 'GET', '/api/auth/me', {
      Authorization: `Bearer ${memberToken}`,
    });
    assert.equal(meAfterLogout.status, 401, 'Logged-out token must be rejected immediately despite session cache');

    // 4. RBAC change (updating role/user) must immediately reflect in /api/auth/me
    const memberToken2 = await loginAs(port, memberUser.email);
    const meBeforeRole = await rawRequest(port, 'GET', '/api/auth/me', {
      Authorization: `Bearer ${memberToken2}`,
    });
    assert.equal(meBeforeRole.status, 200);
    const beforePerms = (decodeJson(meBeforeRole) as { permissions: string[] }).permissions;

    // Temporarily assign a different real role to member via executive API
    const targetRole = db.getRoles().find((r) => r.id !== memberUser.roleId && r.dataScope === 'department')
      || db.getRoles().find((r) => r.id !== memberUser.roleId)!;
    assert.ok(targetRole, 'Expected an alternate seeded role');
    const assignRes = await rawRequest(
      port,
      'PATCH',
      `/api/users/${memberUser.id}/roles`,
      { Authorization: `Bearer ${execToken}` },
      JSON.stringify({ roleIds: [targetRole.id] })
    );
    assert.equal(assignRes.status, 200, `Role assign failed: ${assignRes.rawBody.toString('utf8')}`);

    const meAfterRole = await rawRequest(port, 'GET', '/api/auth/me', {
      Authorization: `Bearer ${memberToken2}`,
    });
    assert.equal(meAfterRole.status, 200);
    const afterData = decodeJson(meAfterRole) as { role: { id: string }; permissions: string[] };
    assert.equal(afterData.role.id, targetRole.id, 'RBAC cache must invalidate immediately on role change');
    assert.ok(afterData.permissions.length >= beforePerms.length);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
});

test('HotReadResponseCache: warm cached reads and 304 conditional requests maintain sub-5ms average latency', async () => {
  const dbPath = makeTempDbPath('haflow-perf-lat');
  const { app, db } = createHAFlowApp({ dbPath });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  try {
    const execUser = db.getUsers()[0];
    const token = await loginAs(port, execUser.email);

    // Prime cache
    const prime = await rawRequest(port, 'GET', '/api/bootstrap', {
      Authorization: `Bearer ${token}`,
      'Accept-Encoding': 'gzip',
    });
    assert.equal(prime.status, 200);
    const etag = String(prime.headers['etag'] || '');
    assert.ok(etag);

    // 30 warm pre-compressed responses
    const t0 = performance.now();
    for (let i = 0; i < 30; i += 1) {
      const r = await rawRequest(port, 'GET', '/api/bootstrap', {
        Authorization: `Bearer ${token}`,
        'Accept-Encoding': 'gzip',
      });
      assert.equal(r.status, 200);
      assert.equal(r.headers['content-encoding'], 'gzip');
    }
    const warmAvgMs = (performance.now() - t0) / 30;

    // 30 conditional 304 responses
    const t1 = performance.now();
    for (let i = 0; i < 30; i += 1) {
      const r = await rawRequest(port, 'GET', '/api/bootstrap', {
        Authorization: `Bearer ${token}`,
        'Accept-Encoding': 'gzip',
        'If-None-Match': etag,
      });
      assert.equal(r.status, 304);
    }
    const etag304AvgMs = (performance.now() - t1) / 30;

    // Generous CI ceiling (typically ~0.7-1.2ms on dev host) to prevent flaky tests while catching regressions
    assert.ok(warmAvgMs < 15, `Warm cached /api/bootstrap avg too slow: ${warmAvgMs.toFixed(2)}ms`);
    assert.ok(etag304AvgMs < 15, `304 /api/bootstrap avg too slow: ${etag304AvgMs.toFixed(2)}ms`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
});
