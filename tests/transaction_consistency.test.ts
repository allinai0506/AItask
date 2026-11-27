import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { ConnectorManager } from '../server/connectors/connectorAndWorkflowEngine';
import {
  MAX_ALLOWED_RETRIES,
  TransactionCompensationError,
  TransactionConcurrencyError,
  TransactionManager,
} from '../server/connectors/mappingAndTransaction';
import { HAFlowDatabase } from '../server/db/database';
import { EnterpriseLLMClient } from '../server/llm/llmClient';
import { SecurityService } from '../server/security/auditAndRbac';
import { FieldCollectionSkill } from '../server/skills/fieldCollectionSkill';

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

async function jsonReq(
  baseUrl: string,
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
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
  const res = await jsonReq(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { email, password: DEMO_PASSWORD },
  });
  assert.equal(res.status, 200, `登录 ${email} 应返回 200，实际为 ${res.status}`);
  return String(res.data.token);
}

describe('Cross-System Transaction Consistency - Atomic Idempotency, Backoff, Compensation & Inspection', () => {
  it('atomically reserves idempotencyKey before execution and prevents duplicate execution under Promise.all concurrency', async () => {
    const db = new HAFlowDatabase(':memory:');
    const security = new SecurityService(db);
    const txManager = new TransactionManager(db, security);

    let execCount = 0;
    let observedInFlightStatus: string | undefined;
    let observedIdemStatus: string | undefined;
    const key = 'tx-concurrent-atomic-001';

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        txManager.executeIdempotent({
          idempotencyKey: key,
          operation: 'SYNC_ERP_ORDER',
          sourceSystem: 'HAFlow',
          targetSystem: 'SAP ERP',
          entityType: 'WorkItem',
          entityId: 'WI-1001',
          action: async () => {
            execCount += 1;
            // Verify pre-execution persisted state directly in SQLite while action is running
            observedInFlightStatus = db.getTransactionByIdempotencyKey(key)?.status;
            observedIdemStatus = db.getIdempotencyKeyEntry(key)?.status;
            await new Promise((r) => setTimeout(r, 45));
            return { ok: true, seq: execCount };
          },
          actorId: 'usr-zhao',
          actorName: '赵凯',
        })
      )
    );

    assert.equal(execCount, 1, '5 路并发相同幂等键必须仅执行 1 次真实动作');
    assert.equal(observedInFlightStatus, '执行中', '执行动作前必须先将事务持久化为「执行中」');
    assert.equal(observedIdemStatus, 'IN_PROGRESS', '执行动作前必须在 idempotency_keys 原子占位为 IN_PROGRESS');

    const freshRuns = results.filter((r) => !r.deduplicated);
    const dedupRuns = results.filter((r) => r.deduplicated);
    assert.equal(freshRuns.length, 1);
    assert.equal(dedupRuns.length, 4);
    for (const r of results) {
      assert.deepEqual(r.result, { ok: true, seq: 1 });
      assert.equal(r.transaction.status, '已完成');
    }

    const finalIdem = db.getIdempotencyKeyEntry(key);
    assert.equal(finalIdem?.status, 'COMPLETED');
    db.close();
  });

  it('rejects concurrent duplicate when onConcurrent=reject and enforces cross-instance active SQLite lease + expired lease takeover', async () => {
    const db = new HAFlowDatabase(':memory:');
    const security = new SecurityService(db);
    const txManagerA = new TransactionManager(db, security);
    const txManagerB = new TransactionManager(db, security);

    const key = 'tx-lease-lock-002';
    let releaseAction!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseAction = resolve;
    });

    const p1 = txManagerA.executeIdempotent({
      idempotencyKey: key,
      operation: 'DISPATCH_SAP',
      sourceSystem: 'HAFlow',
      targetSystem: 'SAP ERP',
      entityType: 'WorkItem',
      entityId: 'WI-1001',
      action: async () => {
        await gate;
        return { done: true };
      },
      actorId: 'usr-zhao',
      actorName: '赵凯',
    });

    // Same-instance reject mode -> TransactionConcurrencyError
    await assert.rejects(
      () =>
        txManagerA.executeIdempotent({
          idempotencyKey: key,
          operation: 'DISPATCH_SAP',
          sourceSystem: 'HAFlow',
          targetSystem: 'SAP ERP',
          entityType: 'WorkItem',
          entityId: 'WI-1001',
          onConcurrent: 'reject',
          action: async () => ({ done: false }),
          actorId: 'usr-zhao',
          actorName: '赵凯',
        }),
      (err: unknown) => err instanceof TransactionConcurrencyError && err.code === 'IDEMPOTENCY_IN_PROGRESS'
    );

    // Separate TransactionManager instance (simulating another worker process) -> blocked by active SQLite lease!
    await assert.rejects(
      () =>
        txManagerB.executeIdempotent({
          idempotencyKey: key,
          operation: 'DISPATCH_SAP',
          sourceSystem: 'HAFlow',
          targetSystem: 'SAP ERP',
          entityType: 'WorkItem',
          entityId: 'WI-1001',
          action: async () => ({ done: false }),
          actorId: 'usr-zhao',
          actorName: '赵凯',
        }),
      (err: unknown) => err instanceof TransactionConcurrencyError && err.code === 'IDEMPOTENCY_IN_PROGRESS'
    );

    releaseAction();
    await p1;

    // Simulate crashed worker leaving an EXPIRED IN_PROGRESS SQLite lease -> atomic takeover succeeds
    const staleKey = 'tx-stale-takeover-003';
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    db.tryClaimIdempotencyKey({
      key: staleKey,
      operation: 'STALE_OP',
      txId: 'TX-CRASHED-001',
      nowIso: pastIso,
      leaseExpiresAt: pastIso,
    });

    let executedAfterTakeover = false;
    const recovered = await txManagerB.executeIdempotent({
      idempotencyKey: staleKey,
      operation: 'STALE_OP',
      sourceSystem: 'HAFlow',
      targetSystem: 'SAP ERP',
      entityType: 'WorkItem',
      entityId: 'WI-1001',
      action: async () => {
        executedAfterTakeover = true;
        return { takenOver: true };
      },
      actorId: 'usr-zhao',
      actorName: '赵凯',
    });

    assert.equal(executedAfterTakeover, true);
    assert.equal(recovered.deduplicated, false);
    assert.equal(recovered.transaction.status, '已完成');
    db.close();
  });

  it('enforces exponential backoff, persists intermediate retrying state, and clamps excessive maxRetries to MAX_ALLOWED_RETRIES', async () => {
    const db = new HAFlowDatabase(':memory:');
    const security = new SecurityService(db);
    const txManager = new TransactionManager(db, security);

    // 1. Exponential formula check
    assert.equal(txManager.computeBackoffDelayMs(1, 20, 100), 20);
    assert.equal(txManager.computeBackoffDelayMs(2, 20, 100), 40);
    assert.equal(txManager.computeBackoffDelayMs(3, 20, 100), 80);
    assert.equal(txManager.computeBackoffDelayMs(4, 20, 100), 100); // capped at maxBackoffMs

    // 2. Real exponential backoff timing & persisted '重试中' state
    const timestamps: number[] = [];
    const observedStatuses: string[] = [];
    const backoffKey = 'tx-exp-backoff-004';

    const res = await txManager.executeIdempotent({
      idempotencyKey: backoffKey,
      operation: 'RETRY_EXPONENTIAL',
      sourceSystem: 'HAFlow',
      targetSystem: '用友ERP',
      entityType: 'WorkItem',
      entityId: 'WI-1001',
      maxRetries: 3,
      baseBackoffMs: 25,
      maxBackoffMs: 500,
      action: async () => {
        timestamps.push(Date.now());
        const currentTx = db.getTransactionByIdempotencyKey(backoffKey);
        if (currentTx) observedStatuses.push(currentTx.status);
        if (timestamps.length < 4) {
          throw new Error(`transient error #${timestamps.length}`);
        }
        return { ok: true };
      },
      actorId: 'usr-zhao',
      actorName: '赵凯',
    });

    assert.equal(timestamps.length, 4);
    assert.deepEqual(observedStatuses, ['执行中', '重试中', '重试中', '重试中']);
    const gap1 = timestamps[1] - timestamps[0];
    const gap2 = timestamps[2] - timestamps[1];
    const gap3 = timestamps[3] - timestamps[2];
    assert.ok(gap2 > gap1, `第二次退避(${gap2}ms) 应大于第一次退避(${gap1}ms)`);
    assert.ok(gap3 > gap2, `第三次退避(${gap3}ms) 应大于第二次退避(${gap2}ms)`);
    assert.equal(res.transaction.backoffMsTotal, 25 + 50 + 100);
    assert.equal(res.transaction.retryCount, 3);
    assert.equal(res.transaction.status, '已完成');

    // 3. Retry cap clamp: requesting maxRetries=99 must be clamped to MAX_ALLOWED_RETRIES (5)
    let capAttempts = 0;
    const capKey = 'tx-retry-cap-005';
    await assert.rejects(
      () =>
        txManager.executeIdempotent({
          idempotencyKey: capKey,
          operation: 'RETRY_CAP_TEST',
          sourceSystem: 'HAFlow',
          targetSystem: 'SAP ERP',
          entityType: 'WorkItem',
          entityId: 'WI-1001',
          maxRetries: 99,
          baseBackoffMs: 10,
          maxBackoffMs: 10,
          action: async () => {
            capAttempts += 1;
            throw new Error('permanent failure');
          },
          actorId: 'usr-zhao',
          actorName: '赵凯',
        }),
      /permanent failure/
    );

    assert.equal(capAttempts, MAX_ALLOWED_RETRIES + 1);
    const capTx = db.getTransactionByIdempotencyKey(capKey);
    assert.equal(capTx?.maxRetries, MAX_ALLOWED_RETRIES);
    assert.equal(capTx?.retryCount, MAX_ALLOWED_RETRIES);
    assert.equal(capTx?.status, '失败');
    db.close();
  });

  it('refuses text-only or unverified compensation claims and handles compensation exceptions with escalation + reconciliation', async () => {
    const db = new HAFlowDatabase(':memory:');
    const security = new SecurityService(db);
    const txManager = new TransactionManager(db, security);

    // 1. Refuse text-only string compensation (MUST NOT mark '已补偿回滚')
    const textOnlyKey = 'tx-fake-text-comp-006';
    await assert.rejects(
      () =>
        txManager.executeIdempotent({
          idempotencyKey: textOnlyKey,
          operation: 'FAKE_COMP_OP',
          sourceSystem: 'HAFlow',
          targetSystem: 'SAP ERP',
          entityType: 'WorkItem',
          entityId: 'WI-1001',
          maxRetries: 0,
          action: async () => {
            throw new Error('SAP 写入异常');
          },
          // Simulate legacy caller attempting to claim rollback with plain text only
          compensate: (async () => '已口头记录回滚完成') as unknown as NonNullable<
            Parameters<TransactionManager['executeIdempotent']>[0]['compensate']
          >,
          actorId: 'usr-zhao',
          actorName: '赵凯',
        }),
      (err: unknown) =>
        err instanceof TransactionCompensationError &&
        err.code === 'COMPENSATION_FAILED' &&
        err.transaction.status === '补偿失败'
    );

    const textOnlyTx = db.getTransactionByIdempotencyKey(textOnlyKey);
    assert.equal(textOnlyTx?.status, '补偿失败', '仅凭一段文字绝不能标记为「已补偿回滚」');
    assert.equal(textOnlyTx?.compensationVerified, false);
    assert.ok(textOnlyTx?.compensationError?.includes('拒绝仅凭文字说明'));

    // 2. Compensation throws exception -> persists '补偿失败', creates high-severity RiskAlert & AuditEvent
    const compThrowKey = 'tx-comp-throw-007';
    await assert.rejects(
      () =>
        txManager.executeIdempotent({
          idempotencyKey: compThrowKey,
          operation: 'THROW_COMP_OP',
          sourceSystem: 'HAFlow',
          targetSystem: '金蝶云星空',
          entityType: 'WorkItem',
          entityId: 'WI-1001',
          maxRetries: 0,
          action: async () => {
            throw new Error('ERP 凭证过账失败');
          },
          compensate: async () => {
            throw new Error('红字冲销接口连接超时');
          },
          actorId: 'usr-zhao',
          actorName: '赵凯',
        }),
      (err: unknown) =>
        err instanceof TransactionCompensationError &&
        err.originalError.message.includes('ERP 凭证过账失败') &&
        err.compensationError.message.includes('红字冲销接口连接超时')
    );

    const failedCompTx = db.getTransactionByIdempotencyKey(compThrowKey);
    assert.ok(failedCompTx);
    assert.equal(failedCompTx.status, '补偿失败');
    assert.equal(failedCompTx.compensationStatus, '补偿失败');
    assert.equal(failedCompTx.compensationVerified, false);
    assert.equal(db.getIdempotencyKeyEntry(compThrowKey)?.status, 'COMPENSATION_FAILED');

    const compRisk = db.getRiskAlerts().find((r) => r.id === `risk-txcomp-${failedCompTx.id}`);
    assert.ok(compRisk, '补偿失败必须自动生成高危风险告警');
    assert.equal(compRisk.severity, '高');
    assert.equal(compRisk.status, '待处理');

    // 3. Reconcile failed compensation with real verified SQLite rollback -> transitions to '已补偿回滚'
    const reconciled = await txManager.reconcileCompensation({
      txId: failedCompTx.id,
      actorId: 'usr-zhao',
      actorName: '赵凯',
      compensate: async (tx) => {
        const evId = `ev-rec-${tx.id}`;
        db.upsertEvidence({
          id: evId,
          type: '验收记录',
          title: '红字冲销人工补录凭证',
          summary: '已核对金蝶云星空凭证状态并完成冲销',
          sourceSystem: '金蝶',
          sourceExternalId: tx.id,
          createdAt: '2026-11-27 10:30:00',
          createdBy: '赵凯',
          relatedWorkItemId: tx.entityId,
        });
        const verified = db.getEvidence().some((e) => e.id === evId);
        return {
          executed: true,
          verified,
          summary: `已完成红字冲销并落盘凭证 ${evId}`,
          actionsTaken: [`写入冲销凭证 ${evId}`],
          affectedEntityIds: [tx.entityId],
          evidenceId: evId,
        };
      },
    });

    assert.equal(reconciled.status, '已补偿回滚');
    assert.equal(reconciled.compensationVerified, true);
    assert.equal(db.getIdempotencyKeyEntry(compThrowKey)?.status, 'COMPENSATED');
    const mitigatedRisk = db.getRiskAlerts().find((r) => r.id === `risk-txcomp-${failedCompTx.id}`);
    assert.equal(mitigatedRisk?.status, '已缓解');
    db.close();
  });

  it('keeps transaction status strictly consistent with actual external system outcome (pending config vs blocked vs live HTTP + real rollback)', async () => {
    const db = new HAFlowDatabase(':memory:');
    const security = new SecurityService(db);
    const llm = new EnterpriseLLMClient();
    const txManager = new TransactionManager(db, security);
    const fieldCollection = new FieldCollectionSkill(db, llm, security);

    // Clear dingtalk env to test missing credentials honestly
    const prevWebhook = process.env.DINGTALK_WEBHOOK_URL;
    const prevAppKey = process.env.DINGTALK_APP_KEY;
    const prevAppSecret = process.env.DINGTALK_APP_SECRET;
    delete process.env.DINGTALK_WEBHOOK_URL;
    delete process.env.DINGTALK_APP_KEY;
    delete process.env.DINGTALK_APP_SECRET;

    try {
      let fetchCalls = 0;
      const mockFetch: typeof fetch = (async () => {
        fetchCalls += 1;
        return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok', messageId: 'DT-MSG-9988' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      const connectorManager = new ConnectorManager(db, fieldCollection, txManager, security, {
        fetchImpl: mockFetch,
      });
      const key = 'tx-ext-honest-008';

      // 1. Missing credentials -> MUST be '待外部配置' (NEVER '已完成') and idempotency key NOT locked as COMPLETED
      const resPending = await connectorManager.writebackStatus({
        connectorId: 'src-dingtalk',
        entityId: 'WI-1001',
        status: '已完成',
        summary: '验证凭据缺失时的真实事务状态',
        idempotencyKey: key,
        actorId: 'usr-zhao',
        actorName: '赵凯',
      });
      assert.equal(resPending.delivered, false);
      assert.equal(resPending.mode, 'external_env_required');
      assert.equal(fetchCalls, 0);

      const pendingTx = db.getTransactionByIdempotencyKey(key);
      assert.equal(pendingTx?.status, '待外部配置', '外部未实际送达时，事务状态绝不能标记为「已完成」');
      assert.equal(pendingTx?.externalDelivered, false);
      assert.equal(db.getIdempotencyKeyEntry(key)?.status, 'PENDING_CONFIG');

      // 2. Configure live credentials & re-run SAME idempotencyKey -> takes over PENDING_CONFIG and actually delivers!
      process.env.DINGTALK_APP_KEY = 'dt-test-key';
      process.env.DINGTALK_APP_SECRET = 'SEC-test-secret';
      process.env.DINGTALK_WEBHOOK_URL = 'https://oapi.dingtalk.com/robot/send?access_token=test-token';

      const resLive = await connectorManager.writebackStatus({
        connectorId: 'src-dingtalk',
        entityId: 'WI-1001',
        status: '已完成',
        summary: '凭据就绪后复用同一幂等键补推',
        idempotencyKey: key,
        actorId: 'usr-zhao',
        actorName: '赵凯',
      });
      assert.equal(resLive.delivered, true);
      assert.equal(fetchCalls, 1);

      const completedTx = db.getTransactionByIdempotencyKey(key);
      assert.equal(completedTx?.status, '已完成');
      assert.equal(completedTx?.externalDelivered, true);
      assert.equal(db.getIdempotencyKeyEntry(key)?.status, 'COMPLETED');

      // 3. Re-calling same key now deduplicates without sending another HTTP call
      await connectorManager.writebackStatus({
        connectorId: 'src-dingtalk',
        entityId: 'WI-1001',
        status: '已完成',
        summary: '重复调用应幂等命中缓存',
        idempotencyKey: key,
        actorId: 'usr-zhao',
        actorName: '赵凯',
      });
      assert.equal(fetchCalls, 1);

      // 4. URL blocked by SSRF/allowlist policy -> MUST be '失败', externalDelivered=false
      process.env.DINGTALK_WEBHOOK_URL = 'http://169.254.169.254/latest/meta-data/';
      const blockedKey = 'tx-ext-blocked-009';
      const resBlocked = await connectorManager.writebackStatus({
        connectorId: 'src-dingtalk',
        entityId: 'WI-1001',
        status: '进行中',
        summary: '触发内网元数据地址拦截',
        idempotencyKey: blockedKey,
        actorId: 'usr-zhao',
        actorName: '赵凯',
      });
      assert.equal(resBlocked.delivered, false);
      assert.equal(resBlocked.mode, 'url_blocked');
      const blockedTx = db.getTransactionByIdempotencyKey(blockedKey);
      assert.equal(blockedTx?.status, '失败');
      assert.equal(blockedTx?.externalDelivered, false);

      // 5. Real outbound failure -> ConnectorManager runs REAL verifiable SQLite compensation
      const failKey = 'tx-ext-real-comp-010';
      await assert.rejects(
        () =>
          connectorManager.writebackStatus({
            connectorId: 'src-dingtalk',
            entityId: 'WI-1001',
            status: '进行中',
            summary: '模拟外部 503 触发真实补偿',
            idempotencyKey: failKey,
            simulateFailure: true,
            actorId: 'usr-zhao',
            actorName: '赵凯',
          }),
        /503 Service Unavailable/
      );

      const compTx = db.getTransactionByIdempotencyKey(failKey);
      assert.equal(compTx?.status, '已补偿回滚');
      assert.equal(compTx?.compensationVerified, true);
      const dingtalkSource = db.getSources().find((s) => s.id === 'src-dingtalk');
      assert.equal(dingtalkSource?.connectionStatus, '同步异常');
      assert.ok(db.getEvidence().some((e) => e.id === `ev-comp-${compTx?.id}`));
      assert.ok(db.getRiskAlerts().some((r) => r.id === `risk-sync-${compTx?.id}`));
    } finally {
      if (prevWebhook === undefined) delete process.env.DINGTALK_WEBHOOK_URL;
      else process.env.DINGTALK_WEBHOOK_URL = prevWebhook;
      if (prevAppKey === undefined) delete process.env.DINGTALK_APP_KEY;
      else process.env.DINGTALK_APP_KEY = prevAppKey;
      if (prevAppSecret === undefined) delete process.env.DINGTALK_APP_SECRET;
      else process.env.DINGTALK_APP_SECRET = prevAppSecret;
      db.close();
    }
  });
});

describe('Cross-System Consistency Inspection & Reconciliation HTTP API + RBAC', () => {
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

  it('detects stale locks, external mismatches, unverified rollbacks, and compensation failures, and enforces RBAC on consistency/reconcile APIs', async () => {
    const adminToken = await login(baseUrl, 'zhao.kai@xinghai.cn'); // INTEGRATION_ADMIN
    const memberToken = await login(baseUrl, 'he.sm@xinghai.cn'); // MEMBER

    const pastIso = new Date(Date.now() - 120_000).toISOString();

    // Inject 4 cross-system anomalies directly in SQLite
    appDb.tryClaimIdempotencyKey({
      key: 'idem-stale-api-01',
      operation: 'SYNC_SAP',
      txId: 'TX-STALE-API-01',
      nowIso: pastIso,
      leaseExpiresAt: pastIso,
    });
    appDb.upsertTransaction({
      id: 'TX-STALE-API-01',
      idempotencyKey: 'idem-stale-api-01',
      operation: 'SYNC_SAP',
      sourceSystem: 'HAFlow',
      targetSystem: 'SAP ERP',
      entityType: 'WorkItem',
      entityId: 'WI-1001',
      status: '执行中',
      retryCount: 0,
      maxRetries: 2,
      leaseExpiresAt: pastIso,
      createdAt: '2026-11-27 09:00:00',
      updatedAt: '2026-11-27 09:00:00',
    });

    appDb.upsertTransaction({
      id: 'TX-MISMATCH-API-02',
      idempotencyKey: 'idem-mismatch-api-02',
      operation: 'DISPATCH_FEISHU',
      sourceSystem: 'HAFlow',
      targetSystem: '飞书',
      entityType: 'WorkItem',
      entityId: 'WI-1001',
      status: '已完成',
      retryCount: 0,
      maxRetries: 2,
      externalDelivered: false,
      externalMode: 'external_env_required',
      createdAt: '2026-11-27 09:01:00',
      updatedAt: '2026-11-27 09:01:00',
    });

    appDb.upsertTransaction({
      id: 'TX-UNVERIFIED-API-03',
      idempotencyKey: 'idem-unverified-api-03',
      operation: 'WRITEBACK_YONYOU',
      sourceSystem: 'HAFlow',
      targetSystem: '用友ERP',
      entityType: 'WorkItem',
      entityId: 'WI-1001',
      status: '已补偿回滚',
      retryCount: 2,
      maxRetries: 2,
      compensationStatus: '已补偿',
      compensationVerified: false,
      compensationAction: '口头宣称已回滚',
      createdAt: '2026-11-27 09:02:00',
      updatedAt: '2026-11-27 09:02:00',
    });

    appDb.upsertTransaction({
      id: 'TX-COMPFAIL-API-04',
      idempotencyKey: 'idem-compfail-api-04',
      operation: 'WRITEBACK_KINGDEE',
      sourceSystem: 'HAFlow',
      targetSystem: '金蝶云星空',
      entityType: 'WorkItem',
      entityId: 'WI-1001',
      status: '补偿失败',
      retryCount: 2,
      maxRetries: 2,
      compensationStatus: '补偿失败',
      compensationVerified: false,
      compensationError: '补偿接口 500',
      errorDetail: '主写入 504',
      createdAt: '2026-11-27 09:03:00',
      updatedAt: '2026-11-27 09:03:00',
    });

    // RBAC check: ordinary MEMBER cannot trigger consistency check or reconcile compensation
    const memberCheck = await jsonReq(baseUrl, '/api/transactions/consistency-check', {
      method: 'POST',
      token: memberToken,
      body: { autoRecoverStaleLocks: true },
    });
    assert.equal(memberCheck.status, 403);

    const memberReconcile = await jsonReq(baseUrl, '/api/transactions/TX-COMPFAIL-API-04/reconcile-compensation', {
      method: 'POST',
      token: memberToken,
      body: { note: '越权对账' },
    });
    assert.equal(memberReconcile.status, 403);

    // 1. Inspection without recovery flags all anomalies
    const inspectRes = await jsonReq(baseUrl, '/api/transactions/consistency-check', {
      method: 'POST',
      token: adminToken,
      body: { autoRecoverStaleLocks: false },
    });
    assert.equal(inspectRes.status, 200);
    const report1 = inspectRes.data.consistency as Record<string, unknown>;
    assert.equal(report1.healthy, false);
    assert.equal(report1.staleInFlightCount, 1);
    assert.equal(report1.externalMismatchCount, 1);
    assert.equal(report1.unverifiedCompensationCount, 1);
    assert.equal(report1.compensationFailedCount, 1);

    // 2. Inspection WITH autoRecoverStaleLocks=true recovers expired stale lock
    const recoverRes = await jsonReq(baseUrl, '/api/transactions/consistency-check', {
      method: 'POST',
      token: adminToken,
      body: { autoRecoverStaleLocks: true },
    });
    assert.equal(recoverRes.status, 200);
    const report2 = recoverRes.data.consistency as Record<string, unknown>;
    assert.equal(report2.recoveredStaleLocks, 1);
    assert.equal(appDb.getTransactionById('TX-STALE-API-01')?.status, '失败');
    assert.equal(appDb.getIdempotencyKeyEntry('idem-stale-api-01')?.status, 'FAILED');

    // 3. Reconcile failed compensation via API -> verified rollback persisted in SQLite
    const reconcileRes = await jsonReq(baseUrl, '/api/transactions/TX-COMPFAIL-API-04/reconcile-compensation', {
      method: 'POST',
      token: adminToken,
      body: { note: '已核对金蝶凭证并完成对账' },
    });
    assert.equal(reconcileRes.status, 200);
    const reconciledTx = reconcileRes.data.transaction as Record<string, unknown>;
    assert.equal(reconciledTx.status, '已补偿回滚');
    assert.equal(reconciledTx.compensationVerified, true);
    assert.equal(appDb.getTransactionById('TX-COMPFAIL-API-04')?.compensationVerified, true);
  });
});
