import crypto from 'crypto';
import {
  CompensationResult,
  ConsistencyCheckReport,
  ConsistencyIssue,
  FieldMapping,
  RiskAlert,
  TransactionRecord,
} from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { SecurityService } from '../security/auditAndRbac';

export interface MappingExecutionResult {
  success: boolean;
  mapped: Record<string, unknown>;
  errors: string[];
  warnings: string[];
  appliedRuleCount: number;
}

function getByPath(obj: Record<string, unknown>, pathExpr: string): unknown {
  const parts = pathExpr.replace(/\[\]/g, '').split('.');
  let current: unknown = obj;
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function castValue(
  raw: unknown,
  targetType: FieldMapping['targetType'] = 'string'
): { ok: boolean; value: unknown; error?: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: raw };
  }
  switch (targetType) {
    case 'number': {
      const n = Number(raw);
      if (Number.isNaN(n)) return { ok: false, value: null, error: `无法转换为 number: ${String(raw)}` };
      return { ok: true, value: n };
    }
    case 'boolean': {
      if (typeof raw === 'boolean') return { ok: true, value: raw };
      const s = String(raw).toLowerCase();
      if (['true', '1', 'yes', '是'].includes(s)) return { ok: true, value: true };
      if (['false', '0', 'no', '否'].includes(s)) return { ok: true, value: false };
      return { ok: false, value: null, error: `无法转换为 boolean: ${String(raw)}` };
    }
    case 'date': {
      if (typeof raw === 'number') {
        const d = new Date(raw);
        if (Number.isNaN(d.getTime())) return { ok: false, value: null, error: `无效时间戳: ${raw}` };
        return { ok: true, value: d.toISOString().slice(0, 10) };
      }
      const str = String(raw).trim();
      const parsed = Date.parse(str);
      if (Number.isNaN(parsed)) return { ok: false, value: null, error: `无效日期格式: ${str}` };
      return { ok: true, value: new Date(parsed).toISOString().slice(0, 10) };
    }
    case 'array': {
      if (Array.isArray(raw)) return { ok: true, value: raw };
      return {
        ok: true,
        value: String(raw)
          .split(/[,，;；]/)
          .map((s) => s.trim())
          .filter(Boolean),
      };
    }
    case 'string':
    default:
      return { ok: true, value: typeof raw === 'string' ? raw : JSON.stringify(raw) };
  }
}

export function executeFieldMapping(
  payload: Record<string, unknown>,
  rules: FieldMapping[]
): MappingExecutionResult {
  const mapped: Record<string, unknown> = {};
  const errors: string[] = [];
  const warnings: string[] = [];
  let appliedRuleCount = 0;

  for (const rule of rules) {
    let val = getByPath(payload, rule.externalField);
    const isEmpty = val === undefined || val === null || val === '';

    if (isEmpty) {
      if (rule.defaultValue !== undefined && rule.defaultValue !== '') {
        val = rule.defaultValue;
        warnings.push(`字段 ${rule.externalField} 为空，已应用默认值 "${rule.defaultValue}"`);
      } else if (rule.required) {
        if (rule.onError === 'skip') {
          warnings.push(`必填字段 ${rule.externalField} 缺失，已按策略跳过`);
          continue;
        }
        errors.push(`必填字段缺失: ${rule.externalField} -> ${rule.internalField}`);
        continue;
      } else {
        continue;
      }
    }

    // Apply enum map if configured
    if (rule.enumMap && Object.keys(rule.enumMap).length > 0) {
      const key = String(val);
      if (key in rule.enumMap) {
        val = rule.enumMap[key];
      } else if (rule.defaultValue !== undefined && rule.defaultValue !== '') {
        warnings.push(`字段 ${rule.externalField} 值 "${key}" 未命中枚举表，已回退默认值 "${rule.defaultValue}"`);
        val = rule.defaultValue;
      } else if (rule.onError === 'fail') {
        errors.push(`枚举值非法: ${rule.externalField}="${key}"`);
        continue;
      }
    }

    // Type casting
    const cast = castValue(val, rule.targetType || 'string');
    if (!cast.ok) {
      if (rule.onError === 'default' && rule.defaultValue !== undefined) {
        mapped[rule.internalField] = rule.defaultValue;
        warnings.push(`${cast.error}，已降级使用默认值`);
        appliedRuleCount++;
      } else if (rule.onError === 'skip') {
        warnings.push(`${cast.error}，已跳过该字段`);
      } else {
        errors.push(`${rule.externalField} -> ${rule.internalField}: ${cast.error}`);
      }
      continue;
    }

    mapped[rule.internalField] = cast.value;
    appliedRuleCount++;
  }

  return {
    success: errors.length === 0,
    mapped,
    errors,
    warnings,
    appliedRuleCount,
  };
}

export const MAX_ALLOWED_RETRIES = 5;
export const DEFAULT_MAX_RETRIES = 2;
export const DEFAULT_BASE_BACKOFF_MS = 100;
export const DEFAULT_MAX_BACKOFF_MS = 5000;
export const DEFAULT_LEASE_TTL_MS = 30_000;

export class TransactionConcurrencyError extends Error {
  public readonly code = 'IDEMPOTENCY_IN_PROGRESS' as const;
  constructor(
    public readonly idempotencyKey: string,
    public readonly activeTxId?: string,
    message?: string
  ) {
    super(
      message ||
        `幂等键 ${idempotencyKey} 正在执行中${activeTxId ? `（事务 ${activeTxId}）` : ''}，已阻止并发重复执行`
    );
    this.name = 'TransactionConcurrencyError';
  }
}

export class TransactionCompensationError extends Error {
  public readonly code = 'COMPENSATION_FAILED' as const;
  constructor(
    public readonly originalError: Error,
    public readonly compensationError: Error,
    public readonly transaction: TransactionRecord
  ) {
    super(
      `跨系统事务 ${transaction.id} 执行失败（${originalError.message}）且补偿回滚失败（${compensationError.message}），已升级高危告警等待人工介入`
    );
    this.name = 'TransactionCompensationError';
  }
}

export interface ExternalOutcomeAssessment {
  externalDelivered: boolean | null;
  externalMode?: string;
  externalReceiptId?: string;
  status: '已完成' | '待外部配置' | '失败';
  reason?: string;
}

export interface CompensationContext {
  txId: string;
  idempotencyKey: string;
  operation: string;
  entityType: string;
  entityId: string;
  attempts: number;
}

interface InFlightExecution {
  txId: string;
  promise: Promise<{ result: unknown; transaction: TransactionRecord }>;
}

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, Math.floor(val)));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultAssessOutcome(result: unknown): ExternalOutcomeAssessment {
  if (result && typeof result === 'object' && 'delivered' in (result as Record<string, unknown>)) {
    const rec = result as Record<string, unknown>;
    const delivered = Boolean(rec.delivered);
    const mode = typeof rec.mode === 'string' ? rec.mode : undefined;
    const receiptId = typeof rec.externalReceiptId === 'string' ? rec.externalReceiptId : undefined;
    const msg = typeof rec.message === 'string' ? rec.message : undefined;
    if (delivered) {
      return {
        externalDelivered: true,
        externalMode: mode || 'live_http',
        externalReceiptId: receiptId,
        status: '已完成',
      };
    }
    if (mode === 'external_env_required') {
      return {
        externalDelivered: false,
        externalMode: mode,
        status: '待外部配置',
        reason: msg || '外部连接器凭据未配置，尚未向外部系统实际送达',
      };
    }
    return {
      externalDelivered: false,
      externalMode: mode || 'delivery_failed',
      status: '失败',
      reason: msg || '外部系统未确认送达，事务不能标记为已完成',
    };
  }
  return {
    externalDelivered: null,
    externalMode: 'internal',
    status: '已完成',
  };
}

function validateCompensationResult(raw: unknown): {
  valid: boolean;
  result?: CompensationResult;
  reason?: string;
} {
  if (typeof raw === 'string') {
    return {
      valid: false,
      reason: '拒绝仅凭文字说明宣称回滚完成：补偿函数必须执行真实回滚动作并返回经验证的 CompensationResult',
    };
  }
  if (!raw || typeof raw !== 'object') {
    return {
      valid: false,
      reason: '补偿函数未返回有效的 CompensationResult 对象',
    };
  }
  const obj = raw as Partial<CompensationResult>;
  if (obj.executed !== true) {
    return {
      valid: false,
      reason: obj.error || '补偿函数报告 executed=false，实际回滚未执行',
    };
  }
  if (obj.verified !== true) {
    return {
      valid: false,
      reason: obj.error || '补偿函数报告 verified=false，未完成回滚结果校验，禁止宣称已回滚',
    };
  }
  const actions = Array.isArray(obj.actionsTaken)
    ? obj.actionsTaken.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
    : [];
  if (actions.length === 0) {
    return {
      valid: false,
      reason: '补偿结果缺少具体已执行的真实回滚动作列表 (actionsTaken)',
    };
  }
  const summary = typeof obj.summary === 'string' ? obj.summary.trim() : '';
  if (!summary) {
    return {
      valid: false,
      reason: '补偿结果缺少摘要说明 (summary)',
    };
  }
  return {
    valid: true,
    result: {
      executed: true,
      verified: true,
      summary,
      actionsTaken: actions,
      affectedEntityIds: Array.isArray(obj.affectedEntityIds)
        ? obj.affectedEntityIds.map((id) => String(id))
        : [],
      evidenceId: obj.evidenceId ? String(obj.evidenceId) : undefined,
    },
  };
}

export class TransactionManager {
  private readonly inFlight = new Map<string, InFlightExecution>();

  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService
  ) {}

  public computeBackoffDelayMs(
    retryAttempt: number,
    baseBackoffMs = DEFAULT_BASE_BACKOFF_MS,
    maxBackoffMs = DEFAULT_MAX_BACKOFF_MS
  ): number {
    const safeBase = clamp(baseBackoffMs, 10, 5_000);
    const safeMax = clamp(maxBackoffMs, safeBase, 30_000);
    const exp = Math.max(0, retryAttempt - 1);
    return Math.min(safeMax, safeBase * Math.pow(2, exp));
  }

  public executeIdempotent<T>(params: {
    idempotencyKey: string;
    operation: string;
    sourceSystem: string;
    targetSystem: string;
    entityType: string;
    entityId: string;
    maxRetries?: number;
    baseBackoffMs?: number;
    maxBackoffMs?: number;
    leaseTtlMs?: number;
    onConcurrent?: 'wait' | 'reject';
    verifyOutcome?: (result: T) => ExternalOutcomeAssessment;
    action: () => Promise<T>;
    compensate?: (error: Error, context: CompensationContext) => Promise<CompensationResult>;
    actorId: string;
    actorName: string;
  }): Promise<{ result: T; deduplicated: boolean; transaction: TransactionRecord }> {
    const key = String(params.idempotencyKey || '').trim();
    if (!key) {
      return Promise.reject(new Error('idempotencyKey 不能为空'));
    }

    const onConcurrent = params.onConcurrent ?? 'wait';

    // 1. Synchronous in-process concurrency guard (runs before any await)
    const activeInFlight = this.inFlight.get(key);
    if (activeInFlight) {
      if (onConcurrent === 'reject') {
        return Promise.reject(new TransactionConcurrencyError(key, activeInFlight.txId));
      }
      return activeInFlight.promise.then((res) => ({
        result: res.result as T,
        deduplicated: true,
        transaction: res.transaction,
      }));
    }

    // 2. Atomic SQLite pre-execution reservation (INSERT OR IGNORE / conditional takeover)
    const maxRetries = clamp(params.maxRetries ?? DEFAULT_MAX_RETRIES, 0, MAX_ALLOWED_RETRIES);
    const baseBackoffMs = clamp(params.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS, 10, 5_000);
    const maxBackoffMs = clamp(params.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS, baseBackoffMs, 30_000);
    const leaseTtlMs = clamp(params.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS, 1_000, 300_000);

    const txId = `TX-${Date.now().toString().slice(-6)}-${crypto.randomBytes(3).toString('hex')}`;
    const nowIso = new Date().toISOString();
    const createdAt = nowTimestamp();
    const leaseExpiresAt = new Date(Date.now() + leaseTtlMs).toISOString();

    const claim = this.db.tryClaimIdempotencyKey({
      key,
      operation: params.operation,
      txId,
      nowIso,
      leaseExpiresAt,
    });

    if (!claim.claimed) {
      const existing = claim.existing;
      if (existing && existing.status === 'COMPLETED') {
        const existingTx = this.db.getTransactionByIdempotencyKey(key) || {
          id: existing.txId || `TX-DUP-${Date.now()}`,
          idempotencyKey: key,
          operation: params.operation,
          sourceSystem: params.sourceSystem,
          targetSystem: params.targetSystem,
          entityType: params.entityType,
          entityId: params.entityId,
          status: '已完成' as const,
          retryCount: 0,
          maxRetries,
          compensationStatus: '无需补偿' as const,
          compensationVerified: false,
          backoffMsTotal: 0,
          createdAt,
          updatedAt: createdAt,
        };
        let parsedResult: T;
        try {
          parsedResult = JSON.parse(existing.responseJson) as T;
        } catch {
          parsedResult = {} as T;
        }
        return Promise.resolve({
          result: parsedResult,
          deduplicated: true,
          transaction: existingTx,
        });
      }

      // Active external lease not yet expired -> reject concurrent duplicate immediately
      if (existing && existing.status === 'IN_PROGRESS' && existing.leaseExpiresAt && existing.leaseExpiresAt > nowIso) {
        return Promise.reject(new TransactionConcurrencyError(key, existing.txId));
      }

      // Expired lease or retryable prior terminal state (FAILED / COMPENSATED / COMPENSATION_FAILED / PENDING_CONFIG)
      const takenOver = this.db.tryTakeoverIdempotencyKey({
        key,
        operation: params.operation,
        txId,
        nowIso,
        leaseExpiresAt,
      });
      if (!takenOver) {
        const latest = this.db.getIdempotencyKeyEntry(key);
        if (latest && latest.status === 'COMPLETED') {
          const existingTx = this.db.getTransactionByIdempotencyKey(key)!;
          return Promise.resolve({
            result: JSON.parse(latest.responseJson) as T,
            deduplicated: true,
            transaction: existingTx,
          });
        }
        return Promise.reject(new TransactionConcurrencyError(key, latest?.txId));
      }
    }

    // 3. Persist initial '执行中' transaction state BEFORE invoking action()
    const initialTx: TransactionRecord = {
      id: txId,
      idempotencyKey: key,
      operation: params.operation,
      sourceSystem: params.sourceSystem,
      targetSystem: params.targetSystem,
      entityType: params.entityType,
      entityId: params.entityId,
      status: '执行中',
      retryCount: 0,
      maxRetries,
      externalDelivered: null,
      compensationStatus: '未触发',
      compensationVerified: false,
      backoffMsTotal: 0,
      leaseExpiresAt,
      createdAt,
      updatedAt: createdAt,
    };
    this.db.upsertTransaction(initialTx);

    // 4. Register in-flight promise synchronously so concurrent calls coalesce/reject before any await
    const executionPromise = this.runReservedTransaction<T>({
      txId,
      key,
      createdAt,
      maxRetries,
      baseBackoffMs,
      maxBackoffMs,
      leaseTtlMs,
      params,
    });

    this.inFlight.set(key, {
      txId,
      promise: executionPromise as Promise<{ result: unknown; transaction: TransactionRecord }>,
    });

    return executionPromise
      .then((res) => ({
        result: res.result,
        deduplicated: false,
        transaction: res.transaction,
      }))
      .finally(() => {
        const current = this.inFlight.get(key);
        if (current && current.txId === txId) {
          this.inFlight.delete(key);
        }
      });
  }

  private async runReservedTransaction<T>(ctx: {
    txId: string;
    key: string;
    createdAt: string;
    maxRetries: number;
    baseBackoffMs: number;
    maxBackoffMs: number;
    leaseTtlMs: number;
    params: {
      operation: string;
      sourceSystem: string;
      targetSystem: string;
      entityType: string;
      entityId: string;
      verifyOutcome?: (result: T) => ExternalOutcomeAssessment;
      action: () => Promise<T>;
      compensate?: (error: Error, context: CompensationContext) => Promise<CompensationResult>;
      actorId: string;
      actorName: string;
    };
  }): Promise<{ result: T; transaction: TransactionRecord }> {
    const { txId, key, createdAt, maxRetries, baseBackoffMs, maxBackoffMs, leaseTtlMs, params } = ctx;
    let attempt = 0;
    let backoffMsTotal = 0;
    let lastErr: Error | null = null;

    while (attempt <= maxRetries) {
      try {
        const res = await params.action();
        const outcome = params.verifyOutcome ? params.verifyOutcome(res) : defaultAssessOutcome(res);
        const finishedIso = new Date().toISOString();

        const finalTx: TransactionRecord = {
          id: txId,
          idempotencyKey: key,
          operation: params.operation,
          sourceSystem: params.sourceSystem,
          targetSystem: params.targetSystem,
          entityType: params.entityType,
          entityId: params.entityId,
          status: outcome.status,
          retryCount: attempt,
          maxRetries,
          externalDelivered: outcome.externalDelivered,
          externalMode: outcome.externalMode,
          externalReceiptId: outcome.externalReceiptId,
          compensationStatus: '无需补偿',
          compensationVerified: false,
          backoffMsTotal,
          leaseExpiresAt: undefined,
          errorDetail: outcome.reason,
          createdAt,
          updatedAt: nowTimestamp(),
        };
        this.db.upsertTransaction(finalTx);

        if (outcome.status === '已完成') {
          this.db.finalizeIdempotencyKey({
            key,
            txId,
            status: 'COMPLETED',
            response: res,
            nowIso: finishedIso,
          });
        } else if (outcome.status === '待外部配置') {
          this.db.finalizeIdempotencyKey({
            key,
            txId,
            status: 'PENDING_CONFIG',
            response: res,
            nowIso: finishedIso,
          });
          this.security.recordAudit({
            actorType: 'system',
            actorId: params.actorId,
            actorName: params.actorName,
            category: '系统集成',
            entityType: 'Transaction',
            entityId: txId,
            action: '跨系统事务待外部配置（未送达）',
            result: '失败',
            detail: `操作 ${params.operation} (${params.sourceSystem} -> ${params.targetSystem}) 未完成外部送达，事务状态保持「待外部配置」且未锁定为已完成：${outcome.reason || ''}`,
          });
        } else {
          this.db.finalizeIdempotencyKey({
            key,
            txId,
            status: 'FAILED',
            response: res,
            nowIso: finishedIso,
          });
          this.security.recordAudit({
            actorType: 'system',
            actorId: params.actorId,
            actorName: params.actorName,
            category: '异常告警',
            entityType: 'Transaction',
            entityId: txId,
            action: '跨系统事务外部执行未送达',
            result: '失败',
            detail: `操作 ${params.operation} (${params.sourceSystem} -> ${params.targetSystem}) 外部系统未送达（模式：${outcome.externalMode || 'unknown'}），事务标记为「失败」：${outcome.reason || ''}`,
          });
        }

        return { result: res, transaction: finalTx };
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
        attempt += 1;
        if (attempt <= maxRetries) {
          const delayMs = this.computeBackoffDelayMs(attempt, baseBackoffMs, maxBackoffMs);
          backoffMsTotal += delayMs;
          const retryNowIso = new Date().toISOString();
          const extendedLease = new Date(Date.now() + leaseTtlMs + delayMs).toISOString();
          this.db.extendIdempotencyLease({
            key,
            txId,
            nowIso: retryNowIso,
            leaseExpiresAt: extendedLease,
          });
          this.db.upsertTransaction({
            id: txId,
            idempotencyKey: key,
            operation: params.operation,
            sourceSystem: params.sourceSystem,
            targetSystem: params.targetSystem,
            entityType: params.entityType,
            entityId: params.entityId,
            status: '重试中',
            retryCount: attempt,
            maxRetries,
            externalDelivered: false,
            compensationStatus: '未触发',
            compensationVerified: false,
            backoffMsTotal,
            leaseExpiresAt: extendedLease,
            errorDetail: lastErr.message,
            createdAt,
            updatedAt: nowTimestamp(),
          });
          await sleep(delayMs);
        }
      }
    }

    const terminalErr = lastErr || new Error('跨系统事务执行失败');
    const finishedIso = new Date().toISOString();

    // Retries exhausted -> execute and verify real compensation if provided
    if (params.compensate) {
      let compFailureErr: Error | null = null;
      let verifiedComp: CompensationResult | null = null;

      try {
        const rawComp = await params.compensate(terminalErr, {
          txId,
          idempotencyKey: key,
          operation: params.operation,
          entityType: params.entityType,
          entityId: params.entityId,
          attempts: attempt,
        });
        const check = validateCompensationResult(rawComp);
        if (check.valid && check.result) {
          verifiedComp = check.result;
        } else {
          compFailureErr = new Error(check.reason || '补偿结果校验未通过');
        }
      } catch (compThrown) {
        compFailureErr = compThrown instanceof Error ? compThrown : new Error(String(compThrown));
      }

      if (verifiedComp) {
        const evidenceJson = JSON.stringify({
          actionsTaken: verifiedComp.actionsTaken,
          affectedEntityIds: verifiedComp.affectedEntityIds || [],
          evidenceId: verifiedComp.evidenceId || null,
        });
        const compensatedTx: TransactionRecord = {
          id: txId,
          idempotencyKey: key,
          operation: params.operation,
          sourceSystem: params.sourceSystem,
          targetSystem: params.targetSystem,
          entityType: params.entityType,
          entityId: params.entityId,
          status: '已补偿回滚',
          retryCount: maxRetries,
          maxRetries,
          externalDelivered: false,
          compensationStatus: '已补偿',
          compensationVerified: true,
          compensationAction: verifiedComp.summary,
          compensationEvidence: evidenceJson,
          backoffMsTotal,
          leaseExpiresAt: undefined,
          errorDetail: terminalErr.message,
          createdAt,
          updatedAt: nowTimestamp(),
        };
        this.db.upsertTransaction(compensatedTx);
        this.db.finalizeIdempotencyKey({
          key,
          txId,
          status: 'COMPENSATED',
          response: { compensated: true, summary: verifiedComp.summary, actionsTaken: verifiedComp.actionsTaken },
          nowIso: finishedIso,
        });
        this.security.recordAudit({
          actorType: 'system',
          actorId: params.actorId,
          actorName: params.actorName,
          category: '异常告警',
          entityType: 'Transaction',
          entityId: txId,
          action: '跨系统事务失败并完成已验证补偿回滚',
          result: '失败',
          detail: `操作 ${params.operation} (${params.sourceSystem} -> ${params.targetSystem}) 经 ${maxRetries} 次指数退避重试（总退避 ${backoffMsTotal}ms）仍失败：${terminalErr.message}。已验证真实补偿动作（${verifiedComp.actionsTaken.length}项）：${verifiedComp.summary}`,
        });
        throw terminalErr;
      }

      // Compensation failed or unverified -> persist '补偿失败', create high-severity RiskAlert, audit, throw TransactionCompensationError
      const compErrObj = compFailureErr || new Error('补偿执行失败');
      const compFailedTx: TransactionRecord = {
        id: txId,
        idempotencyKey: key,
        operation: params.operation,
        sourceSystem: params.sourceSystem,
        targetSystem: params.targetSystem,
        entityType: params.entityType,
        entityId: params.entityId,
        status: '补偿失败',
        retryCount: maxRetries,
        maxRetries,
        externalDelivered: false,
        compensationStatus: '补偿失败',
        compensationVerified: false,
        compensationError: compErrObj.message,
        backoffMsTotal,
        leaseExpiresAt: undefined,
        errorDetail: terminalErr.message,
        createdAt,
        updatedAt: nowTimestamp(),
      };
      this.db.upsertTransaction(compFailedTx);
      this.db.finalizeIdempotencyKey({
        key,
        txId,
        status: 'COMPENSATION_FAILED',
        response: { error: terminalErr.message, compensationError: compErrObj.message },
        nowIso: finishedIso,
      });

      this.escalateCompensationFailure(compFailedTx, terminalErr, compErrObj, params.actorId, params.actorName);
      throw new TransactionCompensationError(terminalErr, compErrObj, compFailedTx);
    }

    // No compensation callback provided -> persist '失败'
    const failedTx: TransactionRecord = {
      id: txId,
      idempotencyKey: key,
      operation: params.operation,
      sourceSystem: params.sourceSystem,
      targetSystem: params.targetSystem,
      entityType: params.entityType,
      entityId: params.entityId,
      status: '失败',
      retryCount: maxRetries,
      maxRetries,
      externalDelivered: false,
      compensationStatus: '未触发',
      compensationVerified: false,
      backoffMsTotal,
      leaseExpiresAt: undefined,
      errorDetail: terminalErr.message,
      createdAt,
      updatedAt: nowTimestamp(),
    };
    this.db.upsertTransaction(failedTx);
    this.db.finalizeIdempotencyKey({
      key,
      txId,
      status: 'FAILED',
      response: { error: terminalErr.message },
      nowIso: finishedIso,
    });

    this.security.recordAudit({
      actorType: 'system',
      actorId: params.actorId,
      actorName: params.actorName,
      category: '异常告警',
      entityType: 'Transaction',
      entityId: txId,
      action: '跨系统事务失败',
      result: '失败',
      detail: `操作 ${params.operation} (${params.sourceSystem} -> ${params.targetSystem}) 经 ${maxRetries} 次指数退避重试（总退避 ${backoffMsTotal}ms）仍失败：${terminalErr.message}`,
    });

    throw terminalErr;
  }

  private escalateCompensationFailure(
    tx: TransactionRecord,
    originalErr: Error,
    compErr: Error,
    actorId: string,
    actorName: string
  ) {
    const riskId = `risk-txcomp-${tx.id}`;
    const ts = nowTimestamp();
    const alert: RiskAlert = {
      id: riskId,
      workItemId: tx.entityId,
      riskType: '执行失败',
      severity: '高',
      title: `跨系统事务补偿失败：${tx.operation} (${tx.id})`,
      reason: `原事务失败（${originalErr.message}），自动补偿回滚亦失败（${compErr.message}），跨系统状态可能不一致。`,
      aiSuggestion: `请核对目标系统「${tx.targetSystem}」对应实体 ${tx.entityId} 的真实状态，并在「系统集成 -> 事务一致性与补偿」中执行人工对账与重新补偿。`,
      detectedAt: ts,
      status: '待处理',
      actionsTaken: [],
    };
    this.db.upsertRiskAlert(alert);

    this.security.recordAudit({
      actorType: 'system',
      actorId,
      actorName,
      category: '异常告警',
      entityType: 'Transaction',
      entityId: tx.id,
      action: '跨系统事务补偿失败，已生成高危告警等待人工介入',
      result: '失败',
      detail: `事务 ${tx.id}（${tx.operation}）原错误：${originalErr.message}；补偿失败原因：${compErr.message}；已创建告警 ${riskId}。`,
    });
  }

  public async reconcileCompensation(params: {
    txId: string;
    compensate: (tx: TransactionRecord) => Promise<CompensationResult>;
    actorId: string;
    actorName: string;
  }): Promise<TransactionRecord> {
    const tx = this.db.getTransactionById(params.txId);
    if (!tx) {
      throw new Error(`未找到事务记录 ${params.txId}`);
    }
    if (tx.status !== '补偿失败' && tx.status !== '失败') {
      throw new Error(`事务 ${tx.id} 当前状态为「${tx.status}」，仅「补偿失败」或「失败」状态的事务支持重新补偿对账`);
    }

    let rawComp: unknown;
    let thrownErr: Error | null = null;
    try {
      rawComp = await params.compensate(tx);
    } catch (err) {
      thrownErr = err instanceof Error ? err : new Error(String(err));
    }

    const validation = thrownErr ? { valid: false, reason: thrownErr.message } : validateCompensationResult(rawComp);
    const nowIso = new Date().toISOString();

    if (validation.valid && validation.result) {
      const updated: TransactionRecord = {
        ...tx,
        status: '已补偿回滚',
        compensationStatus: '已补偿',
        compensationVerified: true,
        compensationAction: validation.result.summary,
        compensationError: undefined,
        compensationEvidence: JSON.stringify({
          actionsTaken: validation.result.actionsTaken,
          affectedEntityIds: validation.result.affectedEntityIds || [],
          evidenceId: validation.result.evidenceId || null,
        }),
        updatedAt: nowTimestamp(),
      };
      this.db.upsertTransaction(updated);
      this.db.finalizeIdempotencyKey({
        key: tx.idempotencyKey,
        txId: tx.id,
        status: 'COMPENSATED',
        response: { reconciled: true, summary: validation.result.summary, actionsTaken: validation.result.actionsTaken },
        nowIso,
      });

      // Mitigate associated compensation failure risk alert if present
      const relatedRisk = this.db.getRiskAlerts().find((r) => r.id === `risk-txcomp-${tx.id}`);
      if (relatedRisk && relatedRisk.status !== '已缓解') {
        this.db.upsertRiskAlert({
          ...relatedRisk,
          status: '已缓解',
          actionsTaken: [
            ...relatedRisk.actionsTaken,
            {
              id: `act-reconcile-${Date.now()}`,
              timestamp: nowTimestamp(),
              actorName: params.actorName,
              actionType: '人工接管',
              note: `跨系统重新补偿对账完成：${validation.result.summary}`,
            },
          ],
        });
      }

      this.security.recordAudit({
        actorType: 'human',
        actorId: params.actorId,
        actorName: params.actorName,
        category: '系统集成',
        entityType: 'Transaction',
        entityId: tx.id,
        action: '跨系统事务重新补偿对账成功',
        result: '成功',
        detail: `已对事务 ${tx.id} 执行真实补偿动作（${validation.result.actionsTaken.join('；')}）并通过结果校验。`,
      });
      return updated;
    }

    const compErr = new Error(validation.reason || '重新补偿对账失败');
    const stillFailed: TransactionRecord = {
      ...tx,
      status: '补偿失败',
      compensationStatus: '补偿失败',
      compensationVerified: false,
      compensationError: compErr.message,
      updatedAt: nowTimestamp(),
    };
    this.db.upsertTransaction(stillFailed);
    this.db.finalizeIdempotencyKey({
      key: tx.idempotencyKey,
      txId: tx.id,
      status: 'COMPENSATION_FAILED',
      response: { error: tx.errorDetail, compensationError: compErr.message },
      nowIso,
    });
    this.security.recordAudit({
      actorType: 'human',
      actorId: params.actorId,
      actorName: params.actorName,
      category: '异常告警',
      entityType: 'Transaction',
      entityId: tx.id,
      action: '跨系统事务重新补偿对账失败',
      result: '失败',
      detail: `事务 ${tx.id} 重新补偿失败：${compErr.message}`,
    });
    throw new TransactionCompensationError(new Error(tx.errorDetail || '原事务失败'), compErr, stillFailed);
  }

  public checkConsistency(options?: {
    autoRecoverStaleLocks?: boolean;
    actorId?: string;
    actorName?: string;
  }): ConsistencyCheckReport {
    const nowIso = new Date().toISOString();
    const txs = this.db.getTransactions(300);
    const txById = new Map(txs.map((t) => [t.id, t]));
    const txByKey = new Map<string, TransactionRecord>();
    for (const t of txs) {
      if (!txByKey.has(t.idempotencyKey)) {
        txByKey.set(t.idempotencyKey, t);
      }
    }

    const idemEntries = this.db.getAllIdempotencyKeys(300);
    const signals = this.db.getSignals();
    const workItems = this.db.getWorkItems();
    const wiIds = new Set(workItems.map((w) => w.id));

    const issues: ConsistencyIssue[] = [];
    let staleInFlightCount = 0;
    let externalMismatchCount = 0;
    let unverifiedCompensationCount = 0;
    let idempotencyDriftCount = 0;
    let recoveredStaleLocks = 0;

    // 1. Inspect transactions for consistency invariants
    for (const tx of txs) {
      // 1a. Stale / stuck in-flight transaction (lease expired or missing)
      if (tx.status === '执行中' || tx.status === '重试中') {
        const isExpired = !tx.leaseExpiresAt || tx.leaseExpiresAt <= nowIso;
        if (isExpired) {
          staleInFlightCount += 1;
          if (options?.autoRecoverStaleLocks) {
            const recoveredTx: TransactionRecord = {
              ...tx,
              status: '失败',
              leaseExpiresAt: undefined,
              errorDetail: tx.errorDetail
                ? `${tx.errorDetail}；执行租约已过期，一致性巡检自动释放锁`
                : '执行租约已过期，一致性巡检自动释放锁',
              updatedAt: nowTimestamp(),
            };
            this.db.upsertTransaction(recoveredTx);
            this.db.releaseStaleIdempotencyKey(tx.idempotencyKey, nowIso);
            recoveredStaleLocks += 1;
            this.security.recordAudit({
              actorType: options.actorId ? 'human' : 'system',
              actorId: options.actorId || 'system-consistency',
              actorName: options.actorName || '跨系统一致性巡检',
              category: '系统集成',
              entityType: 'Transaction',
              entityId: tx.id,
              action: '巡检自动回收超时事务租约',
              result: '成功',
              detail: `事务 ${tx.id}（幂等键 ${tx.idempotencyKey}）租约已于 ${tx.leaseExpiresAt || '未知时间'} 过期，已回收锁并标记为失败以便安全重试。`,
            });
          } else {
            issues.push({
              id: `issue-stale-${tx.id}`,
              severity: '高',
              category: 'stale_in_flight',
              entityType: 'Transaction',
              entityId: tx.id,
              summary: `事务 ${tx.id}（${tx.operation}）长期停留在「${tx.status}」且租约已过期`,
              suggestedAction: '执行带自动回收参数的一致性巡检以释放超时租约，随后核对外部系统状态并决定重试',
            });
          }
        }
      }

      // 1b. Unresolved compensation failure
      if (tx.status === '补偿失败') {
        issues.push({
          id: `issue-compfail-${tx.id}`,
          severity: '高',
          category: 'compensation_failed',
          entityType: 'Transaction',
          entityId: tx.id,
          summary: `事务 ${tx.id}（${tx.operation}）补偿回滚失败：${tx.compensationError || '未知补偿异常'}`,
          suggestedAction: '人工核对目标系统实际数据并在事务日志中触发重新补偿对账',
        });
      }

      // 1c. Unverified rollback claim (refuse text-only rollbacks)
      if (tx.status === '已补偿回滚' && (!tx.compensationVerified || !tx.compensationEvidence)) {
        unverifiedCompensationCount += 1;
        issues.push({
          id: `issue-unverified-comp-${tx.id}`,
          severity: '高',
          category: 'unverified_compensation',
          entityType: 'Transaction',
          entityId: tx.id,
          summary: `事务 ${tx.id} 标记为「已补偿回滚」，但缺少已验证的真实补偿动作证据`,
          suggestedAction: '立即复核外部系统与本地数据一致性，补录真实补偿操作',
        });
      }

      // 1d. External delivery mismatch: marked '已完成' while externalDelivered === false
      if (tx.status === '已完成' && tx.externalDelivered === false) {
        externalMismatchCount += 1;
        issues.push({
          id: `issue-ext-mismatch-${tx.id}`,
          severity: '高',
          category: 'external_status_mismatch',
          entityType: 'Transaction',
          entityId: tx.id,
          summary: `事务 ${tx.id}（${tx.targetSystem}）状态为「已完成」，但外部系统未实际送达 (externalDelivered=false)`,
          suggestedAction: '修正事务状态为「待外部配置」或「失败」，并重新执行外发',
        });
      }

      // 1e. Pending external configuration (low severity warning)
      if (tx.status === '待外部配置') {
        issues.push({
          id: `issue-pending-cfg-${tx.id}`,
          severity: '低',
          category: 'pending_external_config',
          entityType: 'Transaction',
          entityId: tx.id,
          summary: `事务 ${tx.id}（${tx.targetSystem}）因外部凭据未配置尚未送达`,
          suggestedAction: '配置目标连接器生产凭据后使用相同幂等键重试外发',
        });
      }
    }

    // 2. Inspect idempotency_keys vs transaction_journal drift
    for (const idem of idemEntries) {
      const linkedTx = (idem.txId ? txById.get(idem.txId) : undefined) || txByKey.get(idem.key);
      if (idem.status === 'COMPLETED' && linkedTx && linkedTx.status !== '已完成') {
        idempotencyDriftCount += 1;
        issues.push({
          id: `issue-idem-drift-${idem.key}`,
          severity: '高',
          category: 'idempotency_drift',
          entityType: 'IdempotencyKey',
          entityId: idem.key,
          summary: `幂等键 ${idem.key} 已锁定为 COMPLETED，但对应事务 ${linkedTx.id} 实际状态为「${linkedTx.status}」`,
          suggestedAction: '核对外部系统送达结果并清理不一致的幂等缓存键',
        });
      } else if (
        idem.status === 'IN_PROGRESS' &&
        (!idem.leaseExpiresAt || idem.leaseExpiresAt <= nowIso) &&
        !linkedTx
      ) {
        idempotencyDriftCount += 1;
        if (options?.autoRecoverStaleLocks) {
          if (this.db.releaseStaleIdempotencyKey(idem.key, nowIso)) {
            recoveredStaleLocks += 1;
          }
        } else {
          issues.push({
            id: `issue-idem-orphan-lock-${idem.key}`,
            severity: '中',
            category: 'idempotency_drift',
            entityType: 'IdempotencyKey',
            entityId: idem.key,
            summary: `幂等键 ${idem.key} 存在无对应事务流水的过期占位锁`,
            suggestedAction: '执行自动回收超时租约以释放孤立占位锁',
          });
        }
      }
    }

    // 3. Inspect cross-entity domain integrity (orphan signals & invalid dates)
    const orphanSignalList = signals.filter(
      (s) => s.status === '已转化为任务' && (!s.convertedWorkItemId || !wiIds.has(s.convertedWorkItemId))
    );
    for (const s of orphanSignalList) {
      issues.push({
        id: `issue-orphan-sig-${s.id}`,
        severity: '中',
        category: 'orphan_signal',
        entityType: 'Signal',
        entityId: s.id,
        summary: `信号 ${s.id} 标记为已转化为任务，但关联任务 ${s.convertedWorkItemId || '空'} 不存在`,
        suggestedAction: '修复信号与任务的关联关系或重置信号状态',
      });
    }

    const inconsistentWorkItems = workItems
      .filter((w) => w.startDate && w.dueDate && w.startDate > w.dueDate)
      .map((w) => w.id);
    for (const wiId of inconsistentWorkItems) {
      issues.push({
        id: `issue-wi-date-${wiId}`,
        severity: '中',
        category: 'inconsistent_work_item',
        entityType: 'WorkItem',
        entityId: wiId,
        summary: `任务 ${wiId} 开始日期晚于截止日期`,
        suggestedAction: '修正任务排期起止时间',
      });
    }

    // Re-read transactions if stale locks were auto-recovered so counts reflect post-recovery truth
    const latestTxs = recoveredStaleLocks > 0 ? this.db.getTransactions(300) : txs;
    const blockingIssues = issues.filter((i) => i.severity === '高' || i.severity === '中');

    return {
      checkedAt: nowTimestamp(),
      healthy: blockingIssues.length === 0,
      totalTransactions: latestTxs.length,
      inProgressCount: latestTxs.filter((t) => t.status === '执行中' || t.status === '重试中').length,
      completedCount: latestTxs.filter((t) => t.status === '已完成').length,
      pendingConfigCount: latestTxs.filter((t) => t.status === '待外部配置').length,
      compensatedCount: latestTxs.filter((t) => t.status === '已补偿回滚').length,
      compensationFailedCount: latestTxs.filter((t) => t.status === '补偿失败').length,
      failedCount: latestTxs.filter((t) => t.status === '失败').length,
      staleInFlightCount,
      externalMismatchCount,
      unverifiedCompensationCount,
      idempotencyDriftCount,
      recoveredStaleLocks,
      orphanSignals: orphanSignalList.length,
      inconsistentWorkItems,
      issues,
    };
  }
}
