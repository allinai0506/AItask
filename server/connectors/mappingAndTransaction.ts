import { FieldMapping, TransactionRecord } from '../../src/types/domain';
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

export class TransactionManager {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService
  ) {}

  public async executeIdempotent<T>(params: {
    idempotencyKey: string;
    operation: string;
    sourceSystem: string;
    targetSystem: string;
    entityType: string;
    entityId: string;
    maxRetries?: number;
    action: () => Promise<T>;
    compensate?: (error: Error) => Promise<string>;
    actorId: string;
    actorName: string;
  }): Promise<{ result: T; deduplicated: boolean; transaction: TransactionRecord }> {
    const existing = this.db.getIdempotencyRecord(params.idempotencyKey);
    if (existing) {
      const existingTx =
        this.db.getTransactions(200).find((t) => t.idempotencyKey === params.idempotencyKey) || {
          id: `TX-DUP-${Date.now()}`,
          idempotencyKey: params.idempotencyKey,
          operation: params.operation,
          sourceSystem: params.sourceSystem,
          targetSystem: params.targetSystem,
          entityType: params.entityType,
          entityId: params.entityId,
          status: '已完成' as const,
          retryCount: 0,
          maxRetries: params.maxRetries ?? 3,
          createdAt: nowTimestamp(),
          updatedAt: nowTimestamp(),
        };
      return {
        result: JSON.parse(existing.responseJson) as T,
        deduplicated: true,
        transaction: existingTx,
      };
    }

    const txId = `TX-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 100)}`;
    const maxRetries = params.maxRetries ?? 2;
    const createdAt = nowTimestamp();
    let attempt = 0;
    let lastErr: Error | null = null;

    while (attempt <= maxRetries) {
      try {
        const res = await params.action();
        const tx: TransactionRecord = {
          id: txId,
          idempotencyKey: params.idempotencyKey,
          operation: params.operation,
          sourceSystem: params.sourceSystem,
          targetSystem: params.targetSystem,
          entityType: params.entityType,
          entityId: params.entityId,
          status: '已完成',
          retryCount: attempt,
          maxRetries,
          createdAt,
          updatedAt: nowTimestamp(),
        };
        this.db.upsertTransaction(tx);
        this.db.saveIdempotencyRecord(params.idempotencyKey, params.operation, res);
        return { result: res, deduplicated: false, transaction: tx };
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
        attempt += 1;
        if (attempt <= maxRetries) {
          this.db.upsertTransaction({
            id: txId,
            idempotencyKey: params.idempotencyKey,
            operation: params.operation,
            sourceSystem: params.sourceSystem,
            targetSystem: params.targetSystem,
            entityType: params.entityType,
            entityId: params.entityId,
            status: '重试中',
            retryCount: attempt,
            maxRetries,
            errorDetail: lastErr.message,
            createdAt,
            updatedAt: nowTimestamp(),
          });
          await new Promise((r) => setTimeout(r, 80 * attempt));
        }
      }
    }

    // Retries exhausted -> run compensation if provided
    let compensationNote: string | undefined;
    let finalStatus: TransactionRecord['status'] = '失败';
    if (params.compensate && lastErr) {
      compensationNote = await params.compensate(lastErr);
      finalStatus = '已补偿回滚';
    }

    const failedTx: TransactionRecord = {
      id: txId,
      idempotencyKey: params.idempotencyKey,
      operation: params.operation,
      sourceSystem: params.sourceSystem,
      targetSystem: params.targetSystem,
      entityType: params.entityType,
      entityId: params.entityId,
      status: finalStatus,
      retryCount: maxRetries,
      maxRetries,
      compensationAction: compensationNote,
      errorDetail: lastErr?.message,
      createdAt,
      updatedAt: nowTimestamp(),
    };
    this.db.upsertTransaction(failedTx);

    this.security.recordAudit({
      actorType: 'system',
      actorId: params.actorId,
      actorName: params.actorName,
      category: '异常告警',
      entityType: 'Transaction',
      entityId: txId,
      action: finalStatus === '已补偿回滚' ? '跨系统事务失败并完成补偿回滚' : '跨系统事务失败',
      result: '失败',
      detail: `操作 ${params.operation} (${params.sourceSystem} -> ${params.targetSystem}) 经 ${maxRetries} 次重试仍失败：${lastErr?.message}。${
        compensationNote ? `补偿动作：${compensationNote}` : ''
      }`,
    });

    throw lastErr || new Error('跨系统事务执行失败');
  }

  public checkConsistency(): {
    checkedAt: string;
    totalTransactions: number;
    completedCount: number;
    compensatedCount: number;
    failedCount: number;
    orphanSignals: number;
    inconsistentWorkItems: string[];
  } {
    const txs = this.db.getTransactions(200);
    const signals = this.db.getSignals();
    const workItems = this.db.getWorkItems();
    const wiIds = new Set(workItems.map((w) => w.id));

    const orphanSignals = signals.filter(
      (s) => s.status === '已转化为任务' && (!s.convertedWorkItemId || !wiIds.has(s.convertedWorkItemId))
    ).length;

    const inconsistentWorkItems = workItems
      .filter((w) => w.startDate && w.dueDate && w.startDate > w.dueDate)
      .map((w) => w.id);

    return {
      checkedAt: nowTimestamp(),
      totalTransactions: txs.length,
      completedCount: txs.filter((t) => t.status === '已完成').length,
      compensatedCount: txs.filter((t) => t.status === '已补偿回滚').length,
      failedCount: txs.filter((t) => t.status === '失败').length,
      orphanSignals,
      inconsistentWorkItems,
    };
  }
}
