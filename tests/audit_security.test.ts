import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { ProductionResetForbiddenError } from '../server/db/database';
import { shiftDate, todayIso } from '../server/db/seedBootstrap';
import { EnterpriseLLMClient, LLMCallOptions, LLMCallResult } from '../server/llm/llmClient';
import { AuditEvent, AuditIntegrityStatus } from '../src/types/domain';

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

class StubAuditLLMClient extends EnterpriseLLMClient {
  public getStatus() {
    return {
      provider: 'gemini' as const,
      model: 'stub-audit-model',
      configured: true,
      privateMode: true,
      message: 'Audit test stub',
    };
  }
  public async generateJson<T>(_options: LLMCallOptions): Promise<LLMCallResult<T>> {
    return { data: {} as T, provider: 'gemini', model: 'stub-audit-model', latencyMs: 1 };
  }
}

describe('Audit Security: Append-Only Protection, Reset Safety & Key-Operation Coverage', () => {
  const demoPassword = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
  let server: http.Server;
  let baseUrl = '';
  let ctx: ReturnType<typeof createHAFlowApp>;
  let execToken = '';
  let memberToken = '';

  before(async () => {
    ctx = createHAFlowApp({ dbPath: ':memory:', llmClient: new StubAuditLLMClient() });
    await new Promise<void>((resolve) => {
      server = ctx.app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}/api`;
        }
        resolve();
      });
    });

    const execLogin = await apiReq(baseUrl, 'POST', '/auth/login', undefined, {
      identifier: 'usr-shen',
      password: demoPassword,
    });
    assert.equal(execLogin.status, 200);
    execToken = String(execLogin.data.token);

    const memberLogin = await apiReq(baseUrl, 'POST', '/auth/login', undefined, {
      identifier: 'usr-he',
      password: demoPassword,
    });
    assert.equal(memberLogin.status, 200);
    memberToken = String(memberLogin.data.token);
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.db.close();
  });

  it('enforces database-level append-only triggers blocking UPDATE and DELETE on audit_logs', async () => {
    const initialLogs = ctx.db.getAuditLogs(500);
    assert.ok(initialLogs.length > 0, 'Expected baseline audit logs');
    const targetLog = initialLogs[0];
    const beforeCount = ctx.db.getAuditLogCount();

    // Direct SQL UPDATE must abort with AUDIT_APPEND_ONLY
    assert.throws(
      () => {
        ctx.db.db
          .prepare('UPDATE audit_logs SET detail = ? WHERE id = ?')
          .run('tampered-detail', targetLog.id);
      },
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        return msg.includes('AUDIT_APPEND_ONLY');
      },
      'SQLite BEFORE UPDATE trigger must block modifying audit_logs'
    );

    // Direct SQL DELETE must abort with AUDIT_APPEND_ONLY
    assert.throws(
      () => {
        ctx.db.db.prepare('DELETE FROM audit_logs WHERE id = ?').run(targetLog.id);
      },
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        return msg.includes('AUDIT_APPEND_ONLY');
      },
      'SQLite BEFORE DELETE trigger must block deleting single audit_logs row'
    );

    assert.throws(
      () => {
        ctx.db.db.exec('DELETE FROM audit_logs');
      },
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        return msg.includes('AUDIT_APPEND_ONLY');
      },
      'SQLite BEFORE DELETE trigger must block clearing audit_logs table'
    );

    // Verify content and row count are completely untouched
    assert.equal(ctx.db.getAuditLogCount(), beforeCount);
    const reloaded = ctx.db.getAuditLogs(500).find((e) => e.id === targetLog.id);
    assert.equal(reloaded?.detail, targetLog.detail);

    // Verify HTTP mutation attempts (PUT/PATCH/DELETE) are blocked with 405 and audited
    const delRes = await apiReq(baseUrl, 'DELETE', `/audit-logs/${targetLog.id}`, execToken);
    assert.equal(delRes.status, 405);
    assert.equal(delRes.data.code, 'AUDIT_APPEND_ONLY');

    const patchRes = await apiReq(baseUrl, 'PATCH', `/audit-logs/${targetLog.id}`, execToken, {
      detail: 'forged',
    });
    assert.equal(patchRes.status, 405);
    assert.equal(patchRes.data.code, 'AUDIT_APPEND_ONLY');

    const putAllRes = await apiReq(baseUrl, 'PUT', '/audit-logs', execToken, {});
    assert.equal(putAllRes.status, 405);
    assert.equal(putAllRes.data.code, 'AUDIT_APPEND_ONLY');

    const afterTamperLogs = ctx.db.getAuditLogs(20);
    const blockedTamperEv = afterTamperLogs.find(
      (e) => e.entityId === `AUDIT:${targetLog.id}` && e.result === '拒绝'
    );
    assert.ok(blockedTamperEv, 'Blocked HTTP audit mutation attempt must be recorded in audit_logs');

    // Integrity API reports active triggers and valid SHA-256 chain
    const integrityRes = await apiReq(baseUrl, 'GET', '/audit-logs/integrity', execToken);
    assert.equal(integrityRes.status, 200);
    const integrity = integrityRes.data as unknown as AuditIntegrityStatus;
    assert.equal(integrity.appendOnlyProtected, true);
    assert.ok(integrity.triggers.includes('trg_audit_logs_prevent_update'));
    assert.ok(integrity.triggers.includes('trg_audit_logs_prevent_delete'));
    assert.equal(integrity.chainValid, true);
    assert.equal(integrity.brokenIds.length, 0);
    assert.equal(integrity.chainedCount, integrity.totalCount);
  });

  it('preserves 100% of audit history during normal demo database reset and appends a reset audit record', async () => {
    // 1. Perform custom audited actions before reset
    const validProjectId = ctx.db.getProjects()[0].id;
    const createRes = await apiReq(baseUrl, 'POST', '/workitems', execToken, {
      title: '审计保留验证专用任务',
      objective: '验证普通重置清除业务表但不删除任何审计历史',
      ownerId: 'usr-lin',
      startDate: todayIso(),
      dueDate: shiftDate(5),
      priority: 'P1',
      acceptanceCriteria: '重置后业务任务消失但本条创建审计日志必须完整留存',
      projectId: validProjectId,
      status: '待开始',
    });
    assert.equal(createRes.status, 201);
    const createdWiId = String(createRes.data.id);

    // Trigger an RBAC denial audit event as member
    const forbiddenRes = await apiReq(baseUrl, 'GET', '/audit-logs', memberToken);
    assert.equal(forbiddenRes.status, 403);

    const beforeResetLogs = ctx.db.getAuditLogs(1000);
    const beforeResetIds = new Set(beforeResetLogs.map((e) => e.id));
    const createAuditEvent = beforeResetLogs.find(
      (e) => e.entityType === 'WorkItem' && e.entityId === createdWiId && e.result === '成功'
    );
    const rbacDenyAuditEvent = beforeResetLogs.find(
      (e) => e.actorId === 'usr-he' && e.result === '拒绝' && e.action.includes('audit:read')
    );
    assert.ok(createAuditEvent, 'Expected workitem creation audit event before reset');
    assert.ok(rbacDenyAuditEvent, 'Expected RBAC denial audit event before reset');

    // 2. Execute normal demo reset in non-production mode
    const resetRes = await apiReq(baseUrl, 'POST', '/admin/reset', execToken);
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.data.ok, true);
    assert.equal(resetRes.data.preservedAuditCount, beforeResetLogs.length);
    assert.ok(typeof resetRes.data.auditEventId === 'string' && resetRes.data.auditEventId.startsWith('AUD-'));

    // 3. Business data was reset (custom workitem removed)
    const afterWorkItems = ctx.db.getWorkItems();
    assert.equal(
      afterWorkItems.some((w) => w.id === createdWiId),
      false,
      'Custom business workitem should be cleared on demo reset'
    );

    // 4. ALL prior audit logs are strictly preserved + 1 new reset audit log appended
    const afterResetLogs = ctx.db.getAuditLogs(1000);
    assert.equal(afterResetLogs.length, beforeResetLogs.length + 1);
    const afterResetIds = new Set(afterResetLogs.map((e) => e.id));
    for (const oldId of beforeResetIds) {
      assert.ok(afterResetIds.has(oldId), `Audit record ${oldId} must survive normal database reset`);
    }

    const resetAuditEv = afterResetLogs.find((e) => e.id === resetRes.data.auditEventId);
    assert.ok(resetAuditEv, 'Expected new reset audit record to be appended');
    assert.equal(resetAuditEv?.actorId, 'usr-shen');
    assert.equal(resetAuditEv?.result, '成功');
    assert.ok(resetAuditEv?.action.includes('重置'));

    // 5. Hash chain remains unbroken across the reset
    const integrity = ctx.db.verifyAuditLogIntegrity();
    assert.equal(integrity.appendOnlyProtected, true);
    assert.equal(integrity.chainValid, true);
    assert.equal(integrity.brokenIds.length, 0);
  });

  it('forbids demo database reset in production (both HTTP API and direct DB method) and audits blocked attempt', async () => {
    // Create a custom business item so we can prove production reset does NOT wipe business data
    const validProjectId = ctx.db.getProjects()[0].id;
    const createRes = await apiReq(baseUrl, 'POST', '/workitems', execToken, {
      title: '生产环境防重置保护验证任务',
      objective: '验证生产环境下演示库重置被彻底拦截，业务数据完好无损',
      ownerId: 'usr-lin',
      startDate: todayIso(),
      dueDate: shiftDate(7),
      priority: 'P0',
      acceptanceCriteria: '触发重置返回 403 且本条业务任务依然存在',
      projectId: validProjectId,
      status: '待开始',
    });
    assert.equal(createRes.status, 201);
    const sentinelWiId = String(createRes.data.id);

    const prevNodeEnv = process.env.NODE_ENV;
    const prevAppEnv = process.env.APP_ENV;
    try {
      // Case A: NODE_ENV=production
      process.env.NODE_ENV = 'production';
      delete process.env.APP_ENV;

      const statusRes = await apiReq(baseUrl, 'GET', '/auth/status');
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.data.mode, 'production');
      assert.equal(statusRes.data.demoResetAllowed, false);

      const resetRes = await apiReq(baseUrl, 'POST', '/admin/reset', execToken);
      assert.equal(resetRes.status, 403);
      assert.equal(resetRes.data.code, 'PRODUCTION_RESET_FORBIDDEN');

      // Direct DB method must also throw ProductionResetForbiddenError
      assert.throws(
        () => ctx.db.resetToSeedData(),
        (err: unknown) => err instanceof ProductionResetForbiddenError,
        'HAFlowDatabase.resetToSeedData() must refuse execution in production'
      );

      // Sentinel business item must still exist untouched
      assert.equal(
        ctx.db.getWorkItems().some((w) => w.id === sentinelWiId),
        true,
        'Production reset block must not modify business data'
      );

      // Blocked attempt must be audited with result = 拒绝
      const logs = ctx.db.getAuditLogs(20);
      const blockedEv = logs.find(
        (e) => e.actorId === 'usr-shen' && e.action.includes('生产环境拦截数据库重置') && e.result === '拒绝'
      );
      assert.ok(blockedEv, 'Blocked production reset attempt must be recorded in audit_logs');
      assert.ok(blockedEv?.timestamp);
      assert.equal(blockedEv?.entityType, 'Auth');
      assert.equal(blockedEv?.entityId, 'SYSTEM');

      // Case B: APP_ENV=production (even when NODE_ENV is not production)
      process.env.NODE_ENV = 'development';
      process.env.APP_ENV = 'production';
      const resetAppEnvRes = await apiReq(baseUrl, 'POST', '/admin/reset', execToken);
      assert.equal(resetAppEnvRes.status, 403);
      assert.equal(resetAppEnvRes.data.code, 'PRODUCTION_RESET_FORBIDDEN');
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevAppEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = prevAppEnv;
    }
  });

  it('records actor, timestamp, entity, action, and result across all key mutating operations', async () => {
    // 1. Passwordless login rejection -> result: 拒绝
    const noPassRes = await apiReq(baseUrl, 'POST', '/auth/login', undefined, {
      identifier: 'usr-lin',
    });
    assert.equal(noPassRes.status, 400);

    // 2. Incomplete formal workitem rejected by strict 7-elements -> result: 拒绝
    const badWiRes = await apiReq(baseUrl, 'POST', '/workitems', execToken, {
      title: '缺少要素的正式任务',
      status: '待开始',
    });
    assert.equal(badWiRes.status, 400);

    // 3. Signal operations: ingest, link-workitem, link-project, merge, ignore, transfer
    const sigIngest1 = await apiReq(baseUrl, 'POST', '/signals/ingest', execToken, {
      sourceSystem: '人工提交',
      title: '审计验证信号A',
      rawContent: '客户反馈网关偶发超时，需要关联跟进。',
    });
    assert.equal(sigIngest1.status, 201);
    const sig1Id = String(sigIngest1.data.id);

    const sigIngest2 = await apiReq(baseUrl, 'POST', '/signals/ingest', execToken, {
      sourceSystem: '人工提交',
      title: '审计验证信号B',
      rawContent: '重复反馈网关超时问题，待合并。',
    });
    assert.equal(sigIngest2.status, 201);
    const sig2Id = String(sigIngest2.data.id);

    const sigIngest3 = await apiReq(baseUrl, 'POST', '/signals/ingest', execToken, {
      sourceSystem: '人工提交',
      title: '审计验证信号C',
      rawContent: '咨询类通知，经确认无需转任务。',
    });
    assert.equal(sigIngest3.status, 201);
    const sig3Id = String(sigIngest3.data.id);

    const firstWi = ctx.db.getWorkItems()[0];
    const firstPrj = ctx.db.getProjects()[0];

    const linkWiRes = await apiReq(baseUrl, 'POST', `/signals/${sig1Id}/link-workitem`, execToken, {
      workItemId: firstWi.id,
    });
    assert.equal(linkWiRes.status, 200);

    const linkPrjRes = await apiReq(baseUrl, 'POST', `/signals/${sig1Id}/link-project`, execToken, {
      projectId: firstPrj.id,
    });
    assert.equal(linkPrjRes.status, 200);

    const mergeRes = await apiReq(baseUrl, 'POST', `/signals/${sig2Id}/merge`, execToken, {
      targetSignalId: sig1Id,
    });
    assert.equal(mergeRes.status, 200);

    const ignoreRes = await apiReq(baseUrl, 'POST', `/signals/${sig3Id}/ignore`, execToken, {
      reason: '纯公告信息无需立项',
    });
    assert.equal(ignoreRes.status, 200);

    const transferRes = await apiReq(baseUrl, 'POST', `/signals/${sig1Id}/transfer`, execToken, {
      reviewerId: 'usr-lin',
      note: '请确认技术归属',
    });
    assert.equal(transferRes.status, 200);

    // 4. Dependency create & delete
    const wis = ctx.db.getWorkItems();
    const depCreateRes = await apiReq(baseUrl, 'POST', '/dependencies', execToken, {
      fromWorkItemId: wis[0].id,
      toWorkItemId: wis[1].id,
      type: 'blocks',
      note: '审计测试依赖',
    });
    assert.equal(depCreateRes.status, 201);
    const depId = String(depCreateRes.data.id);

    const depDelRes = await apiReq(baseUrl, 'DELETE', `/dependencies/${depId}`, execToken);
    assert.equal(depDelRes.status, 200);

    // 5. Query audit logs API and verify every expected operation is present & well-formed
    const auditRes = await apiReq(baseUrl, 'GET', '/audit-logs?limit=200', execToken);
    assert.equal(auditRes.status, 200);
    const events = auditRes.data.events as AuditEvent[];
    assert.ok(Array.isArray(events) && events.length >= 10);

    const requiredChecks: Array<{ label: string; match: (e: AuditEvent) => boolean }> = [
      { label: 'passwordless login rejection', match: (e) => e.entityType === 'Auth' && e.action.includes('缺少密码') && e.result === '拒绝' },
      { label: '7-elements formal create rejection', match: (e) => e.entityType === 'WorkItem' && e.action.includes('七要素') && e.result === '拒绝' },
      { label: 'signal link-workitem', match: (e) => e.entityType === 'Signal' && e.entityId === sig1Id && e.action === '信号关联已有任务' && e.result === '成功' },
      { label: 'signal link-project', match: (e) => e.entityType === 'Signal' && e.entityId === sig1Id && e.action === '信号关联已有项目' && e.result === '成功' },
      { label: 'signal merge', match: (e) => e.entityType === 'Signal' && e.entityId === sig2Id && e.action === '合并重复信号' && e.result === '成功' },
      { label: 'signal ignore', match: (e) => e.entityType === 'Signal' && e.entityId === sig3Id && e.action === '忽略信号' && e.result === '成功' },
      { label: 'signal transfer', match: (e) => e.entityType === 'Signal' && e.entityId === sig1Id && e.action === '转交信号复核' && e.result === '成功' },
      { label: 'dependency create', match: (e) => e.entityType === 'WorkItem' && e.action === '创建任务依赖关系' && e.result === '成功' },
      { label: 'dependency delete', match: (e) => e.entityType === 'WorkItem' && e.action === '删除任务依赖关系' && e.result === '成功' },
    ];

    for (const check of requiredChecks) {
      const found = events.find(check.match);
      assert.ok(found, `Missing audit event for: ${check.label}`);
    }

    // 6. Validate mandatory 5-tuple fields (actor, timestamp, entity, action, result) on EVERY audit record
    const allLogs = ctx.db.getAuditLogs(1000);
    for (const ev of allLogs) {
      assert.ok(ev.id && ev.id.trim().length > 0, 'Audit id must be non-empty');
      assert.ok(ev.actorId && ev.actorId.trim().length > 0, `Audit ${ev.id} missing actorId`);
      assert.ok(ev.actorName && ev.actorName.trim().length > 0, `Audit ${ev.id} missing actorName`);
      assert.ok(ev.timestamp && ev.timestamp.trim().length >= 16, `Audit ${ev.id} missing timestamp`);
      assert.ok(ev.entityType && ev.entityType.trim().length > 0, `Audit ${ev.id} missing entityType`);
      assert.ok(ev.entityId && ev.entityId.trim().length > 0, `Audit ${ev.id} missing entityId`);
      assert.ok(ev.action && ev.action.trim().length > 0, `Audit ${ev.id} missing action`);
      assert.ok(
        ev.result === '成功' || ev.result === '拒绝' || ev.result === '失败',
        `Audit ${ev.id} has invalid result: ${String(ev.result)}`
      );
      assert.ok(ev.detail && ev.detail.trim().length > 0, `Audit ${ev.id} missing detail`);
      assert.ok(ev.prevHash && ev.entryHash, `Audit ${ev.id} missing SHA-256 tamper-evident hash chain`);
    }

    // 7. Final integrity verification passes
    const finalIntegrity = ctx.db.verifyAuditLogIntegrity();
    assert.equal(finalIntegrity.appendOnlyProtected, true);
    assert.equal(finalIntegrity.chainValid, true);
    assert.equal(finalIntegrity.brokenIds.length, 0);
  });
});
