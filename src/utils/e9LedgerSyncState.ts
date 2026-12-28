import type { EmbedPreReviewFeedbackAction } from '../types/domain';
import { normalizeOpinionText } from './e9Protocol';

export type E9SyncOpStatus =
  | 'in_flight'
  | 'synced'
  | 'pending_retry'
  | 'superseded'
  | 'stale_rejected'
  | 'auth_blocked';

export interface E9LedgerSyncScope {
  userId: string;
  sourceScope: string;
  requestId: string;
  workflowId: string;
  ledgerId: string;
}

export interface E9ConfirmedBackfillOp {
  recordKey: string;
  userId: string;
  sourceScope: string;
  requestId: string;
  workflowId: string;
  formId: string;
  nodeId: string;
  ledgerId: string;
  attemptId: string;
  dispatchSeq?: number;
  revisionSeq: number;
  isRevision: boolean;
  action: EmbedPreReviewFeedbackAction;
  opinion: string;
  opinionHash: string;
  pageBaselineHash: string;
  confirmedAt: number;
  syncStatus: E9SyncOpStatus;
  inFlightRetry: boolean;
  errorCode?: string;
  errorMessage?: string;
  serverAdoptedSeq?: number;
  serverAdoptedRevision?: number;
  serverAttemptId?: string | null;
  serverOpinionHash?: string | null;
  serverAction?: EmbedPreReviewFeedbackAction | null;
}

export interface E9LedgerRecordState {
  recordKey: string;
  userId: string;
  sourceScope: string;
  requestId: string;
  workflowId: string;
  ledgerId: string;
  nextDispatchSeq: number;
  latestConfirmedDispatchSeq: number;
  nextConfirmedSeq: number;
  latestConfirmedAttemptId: string | null;
  latestConfirmedSeq: number;
  latestSyncedSeq: number;
  latestSyncedRevision: number;
  latestSyncedAction: EmbedPreReviewFeedbackAction | null;
  latestSyncedAttemptId: string | null;
  latestSyncedOpinionHash: string | null;
  nextActionSeq: number;
  latestActionSeq: number;
  ignoredCommitted: boolean;
  opsByAttemptId: Record<string, E9ConfirmedBackfillOp>;
}

export interface E9LedgerSyncStore {
  version: number;
  records: Map<string, E9LedgerRecordState>;
}

export interface RegisterConfirmedBackfillInput {
  userId: string;
  sourceScope: string;
  requestId: string;
  workflowId: string;
  formId: string;
  nodeId: string;
  ledgerId: string;
  attemptId: string;
  dispatchSeq?: number;
  action: EmbedPreReviewFeedbackAction;
  opinion: string;
  opinionHash: string;
  pageBaselineHash: string;
  confirmedAt?: number;
}

export interface ServerLedgerEntrySnapshot {
  id?: string;
  externalId?: string;
  adoptedSeq?: number;
  adoptedRevision?: number;
  adoptedAttemptId?: string | null;
  adoptedOpinionHash?: string | null;
  feedbackAction?: EmbedPreReviewFeedbackAction | null;
  finalOpinion?: string | null;
}

export interface VerifiedAdoptionReceipt {
  id: string;
  externalId: string;
  adoptedAttemptId: string;
  adoptedSeq: number;
  adoptedRevision: number;
  adoptedOpinionHash: string;
  feedbackAction: 'adopted_direct' | 'adopted_edited';
  finalOpinion: string;
}

export interface VerifiedIgnoredReceipt {
  id: string;
  externalId: string;
  feedbackAction: 'ignored';
}

export type ReceiptVerifyResult<T> =
  | { ok: true; entry: T }
  | { ok: false; code: 'INVALID_RECEIPT'; message: string };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Strictly validates an adoption feedback response against the immutable backfill receipt.
 * ZERO fallback to request payload, current draft, or defaults.
 */
export function verifyAdoptionFeedbackReceipt(
  op: Pick<E9ConfirmedBackfillOp, 'ledgerId' | 'requestId' | 'attemptId' | 'revisionSeq' | 'opinionHash' | 'opinion'> & {
    action?: EmbedPreReviewFeedbackAction;
  },
  responseData: unknown,
  opts?: { suggestedNote?: string }
): ReceiptVerifyResult<VerifiedAdoptionReceipt> {
  if (!isPlainObject(responseData)) {
    return { ok: false, code: 'INVALID_RECEIPT', message: '服务端未返回有效的 JSON 回执对象' };
  }
  const entry = responseData.entry;
  if (!isPlainObject(entry)) {
    return { ok: false, code: 'INVALID_RECEIPT', message: '服务端回执缺少台账记录（entry）' };
  }

  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  if (!id || id !== op.ledgerId) {
    return { ok: false, code: 'INVALID_RECEIPT', message: `服务端回执台账 ID 不匹配（期望 ${op.ledgerId}，实际 ${id || '缺失'}）` };
  }

  const externalId = typeof entry.externalId === 'string' ? entry.externalId.trim() : '';
  if (!externalId || externalId !== op.requestId) {
    return { ok: false, code: 'INVALID_RECEIPT', message: `服务端回执单据 ID 不匹配（期望 #${op.requestId}，实际 ${externalId || '缺失'}）` };
  }

  const adoptedAttemptId = typeof entry.adoptedAttemptId === 'string' ? entry.adoptedAttemptId.trim() : '';
  if (!adoptedAttemptId || adoptedAttemptId !== op.attemptId) {
    return { ok: false, code: 'INVALID_RECEIPT', message: '服务端回执尝试编号（adoptedAttemptId）缺失或不匹配' };
  }

  if (typeof entry.adoptedSeq !== 'number' || !Number.isInteger(entry.adoptedSeq) || entry.adoptedSeq < 1) {
    return { ok: false, code: 'INVALID_RECEIPT', message: '服务端回执操作序号（adoptedSeq）缺失或无效' };
  }
  if (entry.adoptedSeq !== op.revisionSeq) {
    return {
      ok: false,
      code: 'INVALID_RECEIPT',
      message: `服务端回执操作序号不匹配（期望 seq=${op.revisionSeq}，实际 seq=${entry.adoptedSeq}）`,
    };
  }

  const adoptedOpinionHash = typeof entry.adoptedOpinionHash === 'string' ? entry.adoptedOpinionHash.trim() : '';
  if (!adoptedOpinionHash || adoptedOpinionHash !== op.opinionHash) {
    return { ok: false, code: 'INVALID_RECEIPT', message: '服务端回执意见指纹（adoptedOpinionHash）缺失或不匹配' };
  }

  if (typeof entry.adoptedRevision !== 'number' || !Number.isInteger(entry.adoptedRevision) || entry.adoptedRevision < 1) {
    return { ok: false, code: 'INVALID_RECEIPT', message: '服务端回执业务修订版本（adoptedRevision）缺失或无效' };
  }

  const feedbackAction = entry.feedbackAction;
  if (feedbackAction !== 'adopted_direct' && feedbackAction !== 'adopted_edited') {
    return { ok: false, code: 'INVALID_RECEIPT', message: `服务端回执反馈类型无效（${String(feedbackAction ?? '缺失')}）` };
  }
  // P2: Always verify adoption classification against immutable op.action (covers historical backfills too).
  if (op.action === 'adopted_direct' || op.action === 'adopted_edited') {
    if (feedbackAction !== op.action) {
      return {
        ok: false,
        code: 'INVALID_RECEIPT',
        message: `服务端回执反馈类型与本次确认分类不匹配（期望 ${op.action}，实际 ${feedbackAction}）`,
      };
    }
  }
  if (opts?.suggestedNote !== undefined) {
    const normSuggested = normalizeOpinionText(opts.suggestedNote);
    const expectedAction = normSuggested && op.opinion === normSuggested ? 'adopted_direct' : 'adopted_edited';
    if (feedbackAction !== expectedAction) {
      return {
        ok: false,
        code: 'INVALID_RECEIPT',
        message: `服务端回执反馈类型与原建议分类不匹配（期望 ${expectedAction}，实际 ${feedbackAction}）`,
      };
    }
  }

  if (typeof entry.finalOpinion !== 'string') {
    return { ok: false, code: 'INVALID_RECEIPT', message: '服务端回执缺少实际保存的意见全文（finalOpinion）' };
  }
  const normalizedServerOpinion = normalizeOpinionText(entry.finalOpinion);
  if (!normalizedServerOpinion || normalizedServerOpinion !== op.opinion) {
    return { ok: false, code: 'INVALID_RECEIPT', message: '服务端回执意见全文与本次确认回填内容不一致' };
  }

  return {
    ok: true,
    entry: {
      id,
      externalId,
      adoptedAttemptId,
      adoptedSeq: entry.adoptedSeq,
      adoptedRevision: entry.adoptedRevision,
      adoptedOpinionHash,
      feedbackAction,
      finalOpinion: normalizedServerOpinion,
    },
  };
}

/**
 * Strictly validates an ignored feedback response against the frozen target bill & ledger.
 */
export function verifyIgnoredFeedbackReceipt(
  expected: { ledgerId: string; requestId: string },
  responseData: unknown
): ReceiptVerifyResult<VerifiedIgnoredReceipt> {
  if (!isPlainObject(responseData)) {
    return { ok: false, code: 'INVALID_RECEIPT', message: '服务端未返回有效的 JSON 忽略回执' };
  }
  const entry = responseData.entry;
  if (!isPlainObject(entry)) {
    return { ok: false, code: 'INVALID_RECEIPT', message: '服务端忽略回执缺少台账记录（entry）' };
  }
  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  if (!id || id !== expected.ledgerId) {
    return { ok: false, code: 'INVALID_RECEIPT', message: `服务端忽略回执台账 ID 不匹配（期望 ${expected.ledgerId}）` };
  }
  const externalId = typeof entry.externalId === 'string' ? entry.externalId.trim() : '';
  if (expected.requestId && (!externalId || externalId !== expected.requestId)) {
    return { ok: false, code: 'INVALID_RECEIPT', message: `服务端忽略回执单据 ID 不匹配（期望 #${expected.requestId}）` };
  }
  if (entry.feedbackAction !== 'ignored') {
    return { ok: false, code: 'INVALID_RECEIPT', message: `服务端忽略回执状态异常（实际 ${String(entry.feedbackAction ?? '缺失')}）` };
  }
  return { ok: true, entry: { id, externalId, feedbackAction: 'ignored' } };
}

export function createE9LedgerSyncStore(): E9LedgerSyncStore {
  return { version: 0, records: new Map() };
}

export function buildLedgerRecordKey(
  userId: string,
  sourceScope: string,
  requestId: string,
  ledgerId: string
): string {
  return JSON.stringify([userId.trim(), sourceScope.trim(), requestId.trim(), ledgerId.trim()]);
}

export function getOrCreateLedgerRecord(
  store: E9LedgerSyncStore,
  scope: E9LedgerSyncScope
): E9LedgerRecordState {
  const key = buildLedgerRecordKey(scope.userId, scope.sourceScope, scope.requestId, scope.ledgerId);
  const existing = store.records.get(key);
  if (existing) return existing;
  const fresh: E9LedgerRecordState = {
    recordKey: key,
    userId: scope.userId.trim(),
    sourceScope: scope.sourceScope.trim(),
    requestId: scope.requestId.trim(),
    workflowId: scope.workflowId.trim(),
    ledgerId: scope.ledgerId.trim(),
    nextDispatchSeq: 0,
    latestConfirmedDispatchSeq: 0,
    nextConfirmedSeq: 0,
    latestConfirmedAttemptId: null,
    latestConfirmedSeq: 0,
    latestSyncedSeq: 0,
    latestSyncedRevision: 0,
    latestSyncedAction: null,
    latestSyncedAttemptId: null,
    latestSyncedOpinionHash: null,
    nextActionSeq: 0,
    latestActionSeq: 0,
    ignoredCommitted: false,
    opsByAttemptId: {},
  };
  store.records.set(key, fresh);
  return fresh;
}

export function getLedgerRecord(
  store: E9LedgerSyncStore,
  userId: string,
  sourceScope: string,
  requestId: string,
  ledgerId: string
): E9LedgerRecordState | null {
  if (!userId || !ledgerId) return null;
  const key = buildLedgerRecordKey(userId, sourceScope, requestId, ledgerId);
  return store.records.get(key) ?? null;
}

function touch(store: E9LedgerSyncStore) {
  store.version += 1;
}

/**
 * Allocates a client-only dispatch ordering sequence when sending a fill request to the host.
 * Does NOT allocate revisionSeq, touch opsByAttemptId, or flip hasConfirmedOrPendingBackfill.
 */
export function allocateDispatchSeq(store: E9LedgerSyncStore, scope: E9LedgerSyncScope): number {
  const rec = getOrCreateLedgerRecord(store, scope);
  const seq = (rec.nextDispatchSeq += 1);
  return seq;
}

export interface ReattachAttemptIdentity {
  sessionEpoch: number;
  userId: string;
  sourceScope: string;
  correlationId: string;
  requestId: string;
  workflowId: string;
  formId: string;
  nodeId: string;
  remarkFieldId: string;
  ledgerId: string;
  opinionHash: string;
  pageBaselineHash: string;
}

export interface ReattachAttemptCandidate extends ReattachAttemptIdentity {
  dispatchSeq: number;
  consumed: boolean;
  expiresAt: number;
}

/**
 * Only re-attach an unconsumed in-flight attempt when the user is truly retrying
 * the LATEST dispatched operation with identical context/opinion/baseline.
 * Once any newer dispatch (e.g. A -> B -> A) has been sent or confirmed, the old
 * attempt MUST NOT be reused — returning to A must allocate a fresh operation identity.
 */
export function canReattachDispatchedAttempt(
  candidate: ReattachAttemptCandidate,
  target: ReattachAttemptIdentity,
  record: Pick<E9LedgerRecordState, 'nextDispatchSeq' | 'latestConfirmedDispatchSeq'> | null,
  nowMs: number,
  opts?: { isLatestGlobalFallback?: boolean }
): boolean {
  if (candidate.consumed || nowMs >= candidate.expiresAt) return false;
  if (
    candidate.sessionEpoch !== target.sessionEpoch ||
    candidate.userId !== target.userId ||
    candidate.sourceScope !== target.sourceScope ||
    candidate.correlationId !== target.correlationId ||
    candidate.requestId !== target.requestId ||
    candidate.workflowId !== target.workflowId ||
    candidate.formId !== target.formId ||
    candidate.nodeId !== target.nodeId ||
    candidate.remarkFieldId !== target.remarkFieldId ||
    candidate.ledgerId !== target.ledgerId ||
    candidate.opinionHash !== target.opinionHash ||
    candidate.pageBaselineHash !== target.pageBaselineHash
  ) {
    return false;
  }
  if (target.ledgerId) {
    if (!record || candidate.dispatchSeq <= 0) return false;
    if (candidate.dispatchSeq !== record.nextDispatchSeq) return false;
    if (candidate.dispatchSeq < record.latestConfirmedDispatchSeq) return false;
    return true;
  }
  return Boolean(opts?.isLatestGlobalFallback);
}

/**
 * Registers a WfForm-authoritatively-verified backfill write as an immutable operation receipt.
 * Only call this AFTER WfForm.getFieldValue has confirmed the exact full opinion text.
 * Cancelled overwrites, rejected writes, or truncated read-backs MUST NEVER call this function.
 */
export function registerConfirmedBackfill(
  store: E9LedgerSyncStore,
  input: RegisterConfirmedBackfillInput
): E9ConfirmedBackfillOp {
  const rec = getOrCreateLedgerRecord(store, input);
  const existing = rec.opsByAttemptId[input.attemptId];
  if (existing) return existing;

  const hasDispatchSeq = typeof input.dispatchSeq === 'number' && Number.isFinite(input.dispatchSeq) && input.dispatchSeq > 0;
  // Out-of-order late receipt: a newer dispatched write has already been confirmed for this ledger record.
  // Record it strictly as superseded without consuming revisionSeq or disturbing the newer op / retry entry.
  if (hasDispatchSeq && input.dispatchSeq! < rec.latestConfirmedDispatchSeq) {
    const staleOp: E9ConfirmedBackfillOp = {
      recordKey: rec.recordKey,
      userId: rec.userId,
      sourceScope: rec.sourceScope,
      requestId: rec.requestId,
      workflowId: input.workflowId.trim(),
      formId: input.formId.trim(),
      nodeId: input.nodeId.trim(),
      ledgerId: rec.ledgerId,
      attemptId: input.attemptId,
      dispatchSeq: input.dispatchSeq,
      revisionSeq: 0,
      isRevision: false,
      action: input.action,
      opinion: input.opinion,
      opinionHash: input.opinionHash,
      pageBaselineHash: input.pageBaselineHash,
      confirmedAt: input.confirmedAt ?? Date.now(),
      syncStatus: 'superseded',
      inFlightRetry: false,
    };
    rec.opsByAttemptId[staleOp.attemptId] = staleOp;
    touch(store);
    return staleOp;
  }

  const revisionSeq = (rec.nextConfirmedSeq += 1);
  const hadPriorAdoption =
    rec.latestSyncedSeq > 0 ||
    rec.latestSyncedRevision > 0 ||
    rec.latestConfirmedSeq > 0;

  // Mark older un-synced ops strictly as superseded so their late callbacks cannot hijack retry or UI.
  for (const prev of Object.values(rec.opsByAttemptId)) {
    if (prev.syncStatus === 'pending_retry' || prev.syncStatus === 'in_flight' || prev.syncStatus === 'auth_blocked') {
      const prevIsOlder =
        hasDispatchSeq && typeof prev.dispatchSeq === 'number'
          ? prev.dispatchSeq < input.dispatchSeq!
          : prev.revisionSeq < revisionSeq;
      if (prevIsOlder) {
        prev.syncStatus = 'superseded';
        prev.inFlightRetry = false;
      }
    }
  }

  const op: E9ConfirmedBackfillOp = {
    recordKey: rec.recordKey,
    userId: rec.userId,
    sourceScope: rec.sourceScope,
    requestId: rec.requestId,
    workflowId: input.workflowId.trim(),
    formId: input.formId.trim(),
    nodeId: input.nodeId.trim(),
    ledgerId: rec.ledgerId,
    attemptId: input.attemptId,
    ...(hasDispatchSeq ? { dispatchSeq: input.dispatchSeq } : {}),
    revisionSeq,
    isRevision: hadPriorAdoption,
    action: input.action,
    opinion: input.opinion,
    opinionHash: input.opinionHash,
    pageBaselineHash: input.pageBaselineHash,
    confirmedAt: input.confirmedAt ?? Date.now(),
    syncStatus: 'in_flight',
    inFlightRetry: false,
  };

  rec.opsByAttemptId[op.attemptId] = op;
  rec.latestConfirmedAttemptId = op.attemptId;
  rec.latestConfirmedSeq = op.revisionSeq;
  if (hasDispatchSeq) {
    rec.latestConfirmedDispatchSeq = Math.max(rec.latestConfirmedDispatchSeq, input.dispatchSeq!);
  }
  rec.latestActionSeq = (rec.nextActionSeq += 1);
  rec.ignoredCommitted = false;
  touch(store);
  return op;
}

/**
 * Single-flight guard per (recordKey, attemptId) so rapid double-clicks send only one HTTP request
 * without blocking unrelated operations or letting an old `finally` unlock a newer attempt.
 */
export function beginFeedbackRetry(
  store: E9LedgerSyncStore,
  recordKey: string,
  attemptId: string
): E9ConfirmedBackfillOp | null {
  const rec = store.records.get(recordKey);
  if (!rec) return null;
  const op = rec.opsByAttemptId[attemptId];
  if (!op) return null;
  if (op.inFlightRetry) return null;
  if (op.syncStatus === 'synced' || op.syncStatus === 'stale_rejected' || op.syncStatus === 'superseded') {
    return null;
  }
  op.inFlightRetry = true;
  op.syncStatus = 'in_flight';
  op.errorCode = undefined;
  op.errorMessage = undefined;
  touch(store);
  return { ...op };
}

export function applyFeedbackSuccess(
  store: E9LedgerSyncStore,
  recordKey: string,
  attemptId: string,
  serverEntry?: ServerLedgerEntrySnapshot
): { isCurrentLatest: boolean; updatedOp: E9ConfirmedBackfillOp | null; record: E9LedgerRecordState | null } {
  const rec = store.records.get(recordKey);
  if (!rec) return { isCurrentLatest: false, updatedOp: null, record: null };
  const op = rec.opsByAttemptId[attemptId];
  if (!op) return { isCurrentLatest: false, updatedOp: null, record: rec };

  op.inFlightRetry = false;
  const serverSeq = Number(serverEntry?.adoptedSeq ?? serverEntry?.adoptedRevision ?? op.revisionSeq);
  const serverRev = Number(serverEntry?.adoptedRevision ?? rec.latestSyncedRevision);
  const serverAction = serverEntry?.feedbackAction ?? op.action;
  op.serverAdoptedSeq = serverSeq;
  op.serverAdoptedRevision = serverRev;
  op.serverAttemptId = serverEntry?.adoptedAttemptId ?? op.attemptId;
  op.serverOpinionHash = serverEntry?.adoptedOpinionHash ?? op.opinionHash;
  op.serverAction = serverAction;

  const isCurrentLatest = op.revisionSeq === rec.latestConfirmedSeq && rec.latestConfirmedAttemptId === op.attemptId;
  if (isCurrentLatest) {
    op.syncStatus = 'synced';
    op.errorCode = undefined;
    op.errorMessage = undefined;
  } else {
    op.syncStatus = 'superseded';
  }

  // Record highest confirmed server fact without letting an older success clear a newer pending failure!
  if (serverSeq >= rec.latestSyncedSeq) {
    rec.latestSyncedSeq = Math.max(rec.latestSyncedSeq, serverSeq);
    rec.latestSyncedRevision = Math.max(rec.latestSyncedRevision, serverRev);
    rec.latestSyncedAction = serverAction;
    rec.latestSyncedAttemptId = op.serverAttemptId ?? null;
    rec.latestSyncedOpinionHash = op.serverOpinionHash ?? null;
  }
  rec.ignoredCommitted = false;

  touch(store);
  return { isCurrentLatest, updatedOp: { ...op }, record: rec };
}

export function applyFeedbackConflict(
  store: E9LedgerSyncStore,
  recordKey: string,
  attemptId: string,
  code: string,
  message: string,
  serverState?: {
    currentAdoptedSeq?: number;
    currentAdoptedRevision?: number;
    currentAttemptId?: string | null;
    currentOpinionHash?: string | null;
  }
): { shouldNotify: boolean; isCurrentLatest: boolean; updatedOp: E9ConfirmedBackfillOp | null } {
  const rec = store.records.get(recordKey);
  if (!rec) return { shouldNotify: false, isCurrentLatest: false, updatedOp: null };
  const op = rec.opsByAttemptId[attemptId];
  if (!op) return { shouldNotify: false, isCurrentLatest: false, updatedOp: null };

  op.inFlightRetry = false;
  op.errorCode = code;
  op.errorMessage = message;

  const isCurrentLatest = op.revisionSeq === rec.latestConfirmedSeq && rec.latestConfirmedAttemptId === op.attemptId;
  const serverSeq = Number(serverState?.currentAdoptedSeq ?? 0);
  const serverRev = Number(serverState?.currentAdoptedRevision ?? 0);
  if (serverSeq > rec.latestSyncedSeq) {
    rec.latestSyncedSeq = serverSeq;
    rec.latestSyncedRevision = Math.max(rec.latestSyncedRevision, serverRev);
    if (serverState?.currentAttemptId !== undefined) rec.latestSyncedAttemptId = serverState.currentAttemptId;
    if (serverState?.currentOpinionHash !== undefined) rec.latestSyncedOpinionHash = serverState.currentOpinionHash;
  }

  if (code === 'STALE_REVISION') {
    op.syncStatus = 'stale_rejected';
  } else if (code === 'AUTH_FORBIDDEN' || code === 'AUTH_UNAUTHORIZED') {
    op.syncStatus = isCurrentLatest ? 'auth_blocked' : 'superseded';
  } else if (isCurrentLatest) {
    op.syncStatus = 'pending_retry';
  } else {
    op.syncStatus = 'superseded';
  }

  touch(store);
  return { shouldNotify: isCurrentLatest, isCurrentLatest, updatedOp: { ...op } };
}

export function applyFeedbackFailure(
  store: E9LedgerSyncStore,
  recordKey: string,
  attemptId: string,
  message: string
): { shouldNotify: boolean; isCurrentLatest: boolean; updatedOp: E9ConfirmedBackfillOp | null } {
  const rec = store.records.get(recordKey);
  if (!rec) return { shouldNotify: false, isCurrentLatest: false, updatedOp: null };
  const op = rec.opsByAttemptId[attemptId];
  if (!op) return { shouldNotify: false, isCurrentLatest: false, updatedOp: null };

  op.inFlightRetry = false;
  const isCurrentLatest = op.revisionSeq === rec.latestConfirmedSeq && rec.latestConfirmedAttemptId === op.attemptId;

  // Never downgrade a synced/stale/superseded op or resurrect an old failure after a newer op was confirmed.
  if (!isCurrentLatest || op.syncStatus === 'synced' || op.syncStatus === 'stale_rejected' || op.syncStatus === 'superseded') {
    if (!isCurrentLatest && op.syncStatus === 'in_flight') {
      op.syncStatus = 'superseded';
    }
    touch(store);
    return { shouldNotify: false, isCurrentLatest: false, updatedOp: { ...op } };
  }

  op.syncStatus = 'pending_retry';
  op.errorMessage = message;
  touch(store);
  return { shouldNotify: true, isCurrentLatest: true, updatedOp: { ...op } };
}

/**
 * Marks an op as awaiting retry after receiving an empty, malformed, or mismatched server receipt.
 * Never marks synced, never clears pending op, and never triggers WfForm re-write.
 */
export function applyFeedbackUnverified(
  store: E9LedgerSyncStore,
  recordKey: string,
  attemptId: string,
  message: string
): { shouldNotify: boolean; isCurrentLatest: boolean; updatedOp: E9ConfirmedBackfillOp | null } {
  const rec = store.records.get(recordKey);
  if (!rec) return { shouldNotify: false, isCurrentLatest: false, updatedOp: null };
  const op = rec.opsByAttemptId[attemptId];
  if (!op) return { shouldNotify: false, isCurrentLatest: false, updatedOp: null };

  op.inFlightRetry = false;
  const isCurrentLatest = op.revisionSeq === rec.latestConfirmedSeq && rec.latestConfirmedAttemptId === op.attemptId;
  if (!isCurrentLatest || op.syncStatus === 'synced' || op.syncStatus === 'stale_rejected' || op.syncStatus === 'superseded') {
    if (!isCurrentLatest && op.syncStatus === 'in_flight') {
      op.syncStatus = 'superseded';
    }
    touch(store);
    return { shouldNotify: false, isCurrentLatest: false, updatedOp: { ...op } };
  }

  op.syncStatus = 'pending_retry';
  op.errorCode = 'UNVERIFIED_RECEIPT';
  op.errorMessage = message;
  touch(store);
  return { shouldNotify: true, isCurrentLatest: true, updatedOp: { ...op } };
}

export function hasConfirmedOrPendingBackfill(rec: E9LedgerRecordState | null): boolean {
  if (!rec) return false;
  return (
    rec.latestConfirmedSeq > 0 ||
    rec.latestSyncedSeq > 0 ||
    rec.latestSyncedRevision > 0 ||
    rec.latestSyncedAction === 'adopted_direct' ||
    rec.latestSyncedAction === 'adopted_edited'
  );
}

/**
 * Allocates a comparable action ordering token for an Ignore request WITHOUT consuming revisionSeq.
 */
export function beginIgnoreAction(store: E9LedgerSyncStore, scope: E9LedgerSyncScope): { actionSeq: number } | null {
  const rec = getOrCreateLedgerRecord(store, scope);
  if (hasConfirmedOrPendingBackfill(rec)) {
    return null;
  }
  const actionSeq = (rec.nextActionSeq += 1);
  rec.latestActionSeq = actionSeq;
  touch(store);
  return { actionSeq };
}

/**
 * Commits an Ignore response only if no adoption exists and no newer action superseded this actionSeq.
 */
export function applyIgnoredSuccess(
  store: E9LedgerSyncStore,
  scope: E9LedgerSyncScope,
  actionSeq: number
): boolean {
  const rec = getOrCreateLedgerRecord(store, scope);
  if (hasConfirmedOrPendingBackfill(rec)) {
    return false;
  }
  if (actionSeq < rec.latestActionSeq) {
    return false;
  }
  rec.ignoredCommitted = true;
  touch(store);
  return true;
}

export function markLedgerIgnored(store: E9LedgerSyncStore, scope: E9LedgerSyncScope): boolean {
  const rec = getOrCreateLedgerRecord(store, scope);
  if (hasConfirmedOrPendingBackfill(rec)) {
    return false;
  }
  rec.latestActionSeq = (rec.nextActionSeq += 1);
  rec.ignoredCommitted = true;
  touch(store);
  return true;
}

export function getLatestConfirmedOp(rec: E9LedgerRecordState | null): E9ConfirmedBackfillOp | null {
  if (!rec || !rec.latestConfirmedAttemptId) return null;
  return rec.opsByAttemptId[rec.latestConfirmedAttemptId] ?? null;
}

export function getActivePendingOp(rec: E9LedgerRecordState | null): E9ConfirmedBackfillOp | null {
  const op = getLatestConfirmedOp(rec);
  if (!op) return null;
  if (op.syncStatus === 'pending_retry' || op.syncStatus === 'in_flight' || op.syncStatus === 'auth_blocked') {
    return op;
  }
  return null;
}

export function listHistoricalPendingOpsForBill(
  store: E9LedgerSyncStore,
  userId: string,
  sourceScope: string,
  requestId: string,
  currentLedgerId: string
): E9ConfirmedBackfillOp[] {
  if (!userId || !requestId) return [];
  const out: E9ConfirmedBackfillOp[] = [];
  for (const rec of store.records.values()) {
    if (rec.userId !== userId.trim()) continue;
    if (rec.sourceScope !== sourceScope.trim()) continue;
    if (rec.requestId !== requestId.trim()) continue;
    if (rec.ledgerId === currentLedgerId.trim()) continue;
    const op = getActivePendingOp(rec);
    if (op) out.push(op);
  }
  out.sort((a, b) => b.confirmedAt - a.confirmedAt);
  return out;
}

export function listOtherBillPendingSummaries(
  store: E9LedgerSyncStore,
  userId: string,
  sourceScope: string,
  currentRequestId: string
): Array<{ requestId: string; pendingCount: number }> {
  if (!userId) return [];
  const counts = new Map<string, number>();
  for (const rec of store.records.values()) {
    if (rec.userId !== userId.trim()) continue;
    if (rec.sourceScope !== sourceScope.trim()) continue;
    if (rec.requestId === currentRequestId.trim()) continue;
    if (getActivePendingOp(rec)) {
      counts.set(rec.requestId, (counts.get(rec.requestId) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries()).map(([requestId, pendingCount]) => ({ requestId, pendingCount }));
}

export function clearLedgerSyncForUser(store: E9LedgerSyncStore, userId: string): void {
  const uid = userId.trim();
  for (const [key, rec] of store.records.entries()) {
    if (rec.userId === uid) {
      store.records.delete(key);
    }
  }
  touch(store);
}

export function clearAllLedgerSync(store: E9LedgerSyncStore): void {
  store.records.clear();
  touch(store);
}
