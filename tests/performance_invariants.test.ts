import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import zlib from 'node:zlib';
import { acceptsGzipEncoding, createHAFlowApp } from '../server/app';
import { HAFlowDatabase } from '../server/db/database';
import {
  apiRequest,
  getApiCacheGeneration,
  invalidateApiCache,
  setMemoryAuthToken,
} from '../src/services/apiClient';
import { useAppStore } from '../src/store/useAppStore';
import { resolveAllowedPrefetchPaths } from '../src/utils/modulePreload';
import { shouldRefreshOnReactivation } from '../src/utils/moduleVisibility';

function makeTempDbPath(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  return path.join(dir, 'haflow.sqlite');
}

async function rawHttpRequest(
  port: number,
  method: string,
  reqPath: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; rawBody: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers,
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
    req.end();
  });
}

test('I2a & I2b: apiClient prevents Read-Write-Read stale cache poisoning and isolates cached object mutations', async () => {
  const originalFetch = globalThis.fetch;
  try {
    setMemoryAuthToken('token-i2-test');
    invalidateApiCache();

    // Deferred promise to simulate slow GET R1 returning AFTER POST W1 commits
    let resolveSlowGet!: (resp: Response) => void;
    let getCallCount = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();

      if (url === '/api/knowledge/rules' && method === 'GET') {
        getCallCount += 1;
        if (getCallCount === 1) {
          // Slow GET R1 started BEFORE mutation W1
          return new Promise<Response>((resolve) => {
            resolveSlowGet = resolve;
          });
        }
        // Subsequent GET R2 MUST see post-mutation state S1
        return new Response(JSON.stringify({ rules: [{ id: 'R1' }, { id: 'R2' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url === '/api/knowledge/rules' && method === 'POST') {
        return new Response(JSON.stringify({ rule: { id: 'R2' } }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const genBefore = getApiCacheGeneration();

    // t0: Start slow GET R1
    const slowReadPromise = apiRequest<{ rules: Array<{ id: string }> }>('/knowledge/rules');

    // t1: Mutation W1 commits while R1 is still in flight
    await apiRequest('/knowledge/rules', { method: 'POST', body: { title: 'new rule' } });
    assert.ok(getApiCacheGeneration() > genBefore, 'Mutation must advance cacheGeneration');

    // t2: Slow GET R1 finally settles with old snapshot S0
    resolveSlowGet(
      new Response(JSON.stringify({ rules: [{ id: 'R1' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const r1 = await slowReadPromise;
    assert.equal(r1.rules.length, 1);

    // t3: Next GET R2 MUST NOT receive stale S0 from cache; it must fetch fresh S1
    const r2 = await apiRequest<{ rules: Array<{ id: string }> }>('/knowledge/rules');
    assert.equal(getCallCount, 2, 'Stale R1 must not poison cache for R2');
    assert.equal(r2.rules.length, 2, 'R2 must observe post-mutation state S1');

    // I2b: Mutating returned object from cache MUST NOT corrupt future cached reads
    r2.rules.push({ id: 'MUTATED-IN-PLACE' });
    const r3 = await apiRequest<{ rules: Array<{ id: string }> }>('/knowledge/rules');
    assert.equal(getCallCount, 2, 'R3 should hit cache without extra network call');
    assert.equal(r3.rules.length, 2, 'Cached payload must be isolated via structuredClone');
    assert.deepEqual(
      r3.rules.map((x) => x.id),
      ['R1', 'R2']
    );
  } finally {
    globalThis.fetch = originalFetch;
    setMemoryAuthToken(null);
    invalidateApiCache();
  }
});

test('I3: refreshBootstrap preserves Happens-Before by scheduling a trailing fetch for callers arriving mid-flight', async () => {
  const originalFetch = globalThis.fetch;
  try {
    setMemoryAuthToken('token-i3-test');
    invalidateApiCache();

    let bootstrapCalls = 0;
    let releaseFirstBootstrap!: () => void;

    const makeBootstrapBody = (orgName: string) => ({
      organization: { id: 'org-1', name: orgName, code: 'ORG', industry: 'Tech', strategicGoals: [] },
      departments: [],
      roles: [],
      users: [{ id: 'u1', name: 'Tester', email: 't@example.com', title: 'CEO', departmentId: 'd1', roleId: 'r1' }],
      agents: [],
      sources: [],
      signals: [],
      workItems: [],
      projects: [],
      projectMembers: [],
      dependencies: [],
      executions: [],
      evidence: [],
      approvals: [],
      events: [],
      metricDefinitions: [],
      discoveries: [],
      riskAlerts: [],
      workflows: [],
      workflowRuns: [],
      transactions: [],
      llmStatus: { provider: 'gemini', model: 'm', configured: false, privateMode: false, message: 'unset' },
      currentUser: { id: 'u1', name: 'Tester', email: 't@example.com', title: 'CEO', departmentId: 'd1', roleId: 'r1' },
      currentRole: { id: 'r1', code: 'EXECUTIVE', name: 'Exec', dataScope: 'enterprise', permissions: [] },
      permissions: [],
    });

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      assert.equal(String(input), '/api/bootstrap');
      bootstrapCalls += 1;
      const callNum = bootstrapCalls;
      if (callNum === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstBootstrap = resolve;
        });
        return new Response(JSON.stringify(makeBootstrapBody('SNAPSHOT_S1_BEFORE_M2')), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(makeBootstrapBody('SNAPSHOT_S2_AFTER_M2')), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    // t0: Start B1
    const p1 = useAppStore.getState().refreshBootstrap();
    // Wait one microtask so B1 is in-flight
    await Promise.resolve();
    assert.equal(bootstrapCalls, 1);

    // t1: While B1 is in-flight, M2 commits and two callers invoke refreshBootstrap()
    const p2 = useAppStore.getState().refreshBootstrap();
    const p3 = useAppStore.getState().refreshBootstrap();

    // Release B1 (returns stale S1)
    releaseFirstBootstrap();
    await p1;

    // p2 and p3 MUST wait for ONE coalesced trailing fetch B2 that observes S2
    await Promise.all([p2, p3]);
    assert.equal(bootstrapCalls, 2, 'Two trailing callers must coalesce into exactly one trailing fetch B2');
    assert.equal(
      useAppStore.getState().organization.name,
      'SNAPSHOT_S2_AFTER_M2',
      'Store must end on post-M2 snapshot S2, not stale S1'
    );
  } finally {
    globalThis.fetch = originalFetch;
    setMemoryAuthToken(null);
    invalidateApiCache();
  }
});

test('I5: verifyAuditLogIntegrity cache detects external non-tail tampering and trigger drops immediately', () => {
  const dbPath = makeTempDbPath('haflow-i5');
  const db = new HAFlowDatabase(dbPath);
  try {
    // Seed at least two chained audit rows so rowid=1 is strictly non-tail
    db.insertAuditLog({
      id: 'AUD-I5-1',
      timestamp: '2026-12-03 10:00:00',
      actorType: 'human',
      actorId: 'u-exec',
      actorName: 'Exec',
      category: '权限变更',
      entityType: 'System',
      entityId: 'SYS-1',
      action: 'TEST_A',
      result: '成功',
      detail: 'original-row-1',
    });
    db.insertAuditLog({
      id: 'AUD-I5-2',
      timestamp: '2026-12-03 10:01:00',
      actorType: 'human',
      actorId: 'u-exec',
      actorName: 'Exec',
      category: '权限变更',
      entityType: 'System',
      entityId: 'SYS-2',
      action: 'TEST_B',
      result: '成功',
      detail: 'original-row-2',
    });

    // Warm the integrity cache
    const initial = db.verifyAuditLogIntegrity();
    assert.equal(initial.chainValid, true);
    assert.equal(initial.appendOnlyProtected, true);

    // Simulate an EXTERNAL connection dropping triggers, tampering non-tail row AUD-I5-1
    // (preserving totalCount, MAX(rowid), tail id, and tail entry_hash!), and even recreating the trigger
    const ext = new DatabaseSync(dbPath);
    try {
      const trigRow = ext
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_audit_logs_prevent_update'")
        .get() as { sql: string };
      ext.exec('DROP TRIGGER trg_audit_logs_prevent_update;');
      ext.prepare("UPDATE audit_logs SET detail = 'TAMPERED_OFFLINE' WHERE id = 'AUD-I5-1'").run();
      ext.exec(trigRow.sql);
    } finally {
      ext.close();
    }

    // Without passing forceRecompute, cache MUST invalidate via PRAGMA data_version and detect AUD-I5-1 tampering!
    const afterExternalTamper = db.verifyAuditLogIntegrity();
    assert.equal(afterExternalTamper.chainValid, false, 'External non-tail tamper must invalidate cache');
    assert.ok(
      afterExternalTamper.brokenIds.includes('AUD-I5-1'),
      'Tampered non-tail row AUD-I5-1 must be reported in brokenIds'
    );

    // Dropping a trigger on the same connection must also invalidate via PRAGMA schema_version + triggerSig
    db.db.exec('DROP TRIGGER trg_audit_logs_prevent_delete;');
    const afterTriggerDrop = db.verifyAuditLogIntegrity();
    assert.equal(
      afterTriggerDrop.appendOnlyProtected,
      false,
      'Trigger drop must immediately invalidate integrity cache'
    );
  } finally {
    db.close();
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
});

test('I6a & I6b: Gzip middleware respects RFC 9110 q=0, keeps HEAD responses bodyless, sets Vary, and preserves proxy-safe headers', async () => {
  // Unit checks for RFC 9110 Accept-Encoding parsing
  assert.equal(acceptsGzipEncoding(undefined), false);
  assert.equal(acceptsGzipEncoding('gzip, deflate, br'), true);
  assert.equal(acceptsGzipEncoding('gzip;q=0'), false);
  assert.equal(acceptsGzipEncoding('deflate, gzip; q=0.000, *'), false);
  assert.equal(acceptsGzipEncoding('br, *;q=0.5'), true);
  assert.equal(acceptsGzipEncoding('*;q=0'), false);

  const dbPath = makeTempDbPath('haflow-i6');
  const { app, db } = createHAFlowApp({ dbPath });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  try {
    // Log in as seeded demo executive to access /api/bootstrap (>1KB payload)
    const demoPassword = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
    const execUser = db.getUsers()[0];
    const loginRes = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: execUser.email, password: demoPassword }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = (await loginRes.json()) as { token: string };

    // 1. Standard gzip request -> compressed + Vary: Accept-Encoding + valid JSON
    const gzipResp = await rawHttpRequest(port, 'GET', '/api/bootstrap', {
      Authorization: `Bearer ${token}`,
      'Accept-Encoding': 'gzip, deflate',
    });
    assert.equal(gzipResp.status, 200);
    assert.equal(gzipResp.headers['content-encoding'], 'gzip');
    assert.match(String(gzipResp.headers['vary'] || ''), /Accept-Encoding/i);
    const unzipped = JSON.parse(zlib.gunzipSync(gzipResp.rawBody).toString('utf8')) as {
      organization: { name: string };
    };
    assert.ok(unzipped.organization?.name);

    // 2. Explicit refusal gzip;q=0 -> MUST NOT compress, MUST still emit Vary: Accept-Encoding
    const refusedResp = await rawHttpRequest(port, 'GET', '/api/bootstrap', {
      Authorization: `Bearer ${token}`,
      'Accept-Encoding': 'gzip;q=0, identity',
    });
    assert.equal(refusedResp.status, 200);
    assert.equal(refusedResp.headers['content-encoding'], undefined, 'gzip;q=0 must never return gzip');
    assert.match(String(refusedResp.headers['vary'] || ''), /Accept-Encoding/i);
    const plainJson = JSON.parse(refusedResp.rawBody.toString('utf8')) as {
      organization: { name: string };
    };
    assert.equal(plainJson.organization.name, unzipped.organization.name);

    // 3. HEAD request -> MUST return 0 body bytes (RFC 9110 §9.3.2)
    const headResp = await rawHttpRequest(port, 'HEAD', '/api/bootstrap', {
      Authorization: `Bearer ${token}`,
      'Accept-Encoding': 'gzip',
    });
    assert.equal(headResp.status, 200);
    assert.equal(headResp.rawBody.length, 0, 'HEAD response must never include compressed body bytes');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
});

test('I8: Hover/idle module prefetching gates RBAC endpoints by user permissions and never triggers 403 audit logs', () => {
  // Low-privilege member without org:manage or connector:read
  assert.deepEqual(resolveAllowedPrefetchPaths('admincenter', []), []);
  assert.deepEqual(resolveAllowedPrefetchPaths('integrations', []), []);
  assert.deepEqual(resolveAllowedPrefetchPaths('admincenter', ['workitem:read']), []);

  // Authorized admin with org:manage gets admincenter prefetch paths
  const adminPaths = resolveAllowedPrefetchPaths('admincenter', ['org:manage']);
  assert.ok(adminPaths.includes('/admin/platform/overview'));
  assert.ok(adminPaths.includes('/admin/platform/skills'));
  assert.ok(adminPaths.includes('/admin/platform/governance'));

  // Authorized user with connector:read gets integrations prefetch paths
  const connPaths = resolveAllowedPrefetchPaths('integrations', ['connector:read']);
  assert.ok(connPaths.includes('/connectors/catalog'));
  assert.ok(connPaths.includes('/connectors/diagnostics'));
});

test('I4a: Keep-Alive reactivation triggers silent refresh iff mutations or domain changes occurred while hidden', () => {
  // No mutation while hidden -> instant 0-request reactivation
  assert.equal(
    shouldRefreshOnReactivation({
      wasActive: false,
      isActive: true,
      lastSeenGen: 3,
      currentGen: 3,
      lastSeenExtra: '2:1:0',
      currentExtra: '2:1:0',
    }),
    false
  );

  // Cross-tab API mutation occurred while hidden -> must silently refresh on reactivation
  assert.equal(
    shouldRefreshOnReactivation({
      wasActive: false,
      isActive: true,
      lastSeenGen: 3,
      currentGen: 5,
      lastSeenExtra: '2:1:0',
      currentExtra: '2:1:0',
    }),
    true
  );

  // Domain pending signature changed (e.g., approval decided in ExecutiveWorkspaceView) -> must silently refresh
  assert.equal(
    shouldRefreshOnReactivation({
      wasActive: false,
      isActive: true,
      lastSeenGen: 3,
      currentGen: 3,
      lastSeenExtra: '5:1:0',
      currentExtra: '3:1:0',
    }),
    true
  );

  // Still hidden or staying active -> never double-fires reactivation callback
  assert.equal(
    shouldRefreshOnReactivation({
      wasActive: false,
      isActive: false,
      lastSeenGen: 3,
      currentGen: 9,
    }),
    false
  );
  assert.equal(
    shouldRefreshOnReactivation({
      wasActive: true,
      isActive: true,
      lastSeenGen: 3,
      currentGen: 9,
    }),
    false
  );
});

