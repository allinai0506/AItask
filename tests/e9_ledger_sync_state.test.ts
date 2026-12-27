import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyFeedbackConflict,
  applyFeedbackFailure,
  applyFeedbackSuccess,
  beginFeedbackRetry,
  clearAllLedgerSync,
  clearLedgerSyncForUser,
  createE9LedgerSyncStore,
  getActivePendingOp,
  getLatestConfirmedOp,
  getLedgerRecord,
  hasConfirmedOrPendingBackfill,
  listHistoricalPendingOpsForBill,
  listOtherBillPendingSummaries,
  markLedgerIgnored,
  registerConfirmedBackfill,
} from '../src/utils/e9LedgerSyncState';

const BASE = {
  userId: 'u-1',
  sourceScope: 'https://oa.example.com',
  requestId: '90301',
  workflowId: '301',
  formId: '-301',
  nodeId: 'node_finance',
  ledgerId: 'epl-1',
  pageBaselineHash: 'pb-1',
};

test('P0-1 state machine: dual failure (normal and reversed) keeps ONLY latest confirmed op active for retry', () => {
  for (const reverseOrder of [false, true]) {
    const store = createE9LedgerSyncStore();
    const op1 = registerConfirmedBackfill(store, {
      ...BASE,
      attemptId: 'att-1',
      action: 'adopted_edited',
      opinion: '意见B',
      opinionHash: 'h-b',
      confirmedAt: 1000,
    });
    const op2 = registerConfirmedBackfill(store, {
      ...BASE,
      attemptId: 'att-2',
      action: 'adopted_edited',
      opinion: '意见A',
      opinionHash: 'h-a',
      confirmedAt: 2000,
    });
    assert.equal(op1.revisionSeq, 1);
    assert.equal(op2.revisionSeq, 2);
    assert.equal(op1.isRevision, false);
    assert.equal(op2.isRevision, true);

    if (reverseOrder) {
      const f2 = applyFeedbackFailure(store, op2.recordKey, op2.attemptId, 'net err 2');
      assert.equal(f2.shouldNotify, true);
      const f1 = applyFeedbackFailure(store, op1.recordKey, op1.attemptId, 'net err 1');
      assert.equal(f1.shouldNotify, false);
    } else {
      const f1 = applyFeedbackFailure(store, op1.recordKey, op1.attemptId, 'net err 1');
      assert.equal(f1.shouldNotify, false);
      const f2 = applyFeedbackFailure(store, op2.recordKey, op2.attemptId, 'net err 2');
      assert.equal(f2.shouldNotify, true);
    }

    const rec = getLedgerRecord(store, BASE.userId, BASE.sourceScope, BASE.requestId, BASE.ledgerId)!;
    const active = getActivePendingOp(rec)!;
    assert.equal(active.attemptId, 'att-2');
    assert.equal(active.opinion, '意见A');
    assert.equal(active.revisionSeq, 2);
    assert.equal(rec.opsByAttemptId['att-1'].syncStatus, 'superseded');

    // Retry succeeds -> late failure from att-1 must NOT resurrect banner
    const started = beginFeedbackRetry(store, active.recordKey, active.attemptId)!;
    assert.equal(started.attemptId, 'att-2');
    const ok = applyFeedbackSuccess(store, active.recordKey, active.attemptId, {
      adoptedSeq: 2,
      adoptedRevision: 2,
      adoptedAttemptId: 'att-2',
      adoptedOpinionHash: 'h-a',
      feedbackAction: 'adopted_edited',
    });
    assert.equal(ok.isCurrentLatest, true);
    assert.equal(getActivePendingOp(rec), null);

    const lateFail = applyFeedbackFailure(store, op1.recordKey, op1.attemptId, 'late fail');
    assert.equal(lateFail.shouldNotify, false);
    assert.equal(getActivePendingOp(rec), null);
    assert.equal(rec.latestSyncedAttemptId, 'att-2');
  }
});

test('P0-2 state machine: cross-bill and same-bill multi-ledger isolation', () => {
  const store = createE9LedgerSyncStore();
  const opX = registerConfirmedBackfill(store, {
    ...BASE,
    requestId: '90301',
    ledgerId: 'epl-x1',
    attemptId: 'att-x1',
    action: 'adopted_edited',
    opinion: 'X意见',
    opinionHash: 'h-x',
    confirmedAt: 1000,
  });
  const opY = registerConfirmedBackfill(store, {
    ...BASE,
    requestId: '90302',
    ledgerId: 'epl-y1',
    attemptId: 'att-y1',
    action: 'adopted_edited',
    opinion: 'Y意见',
    opinionHash: 'h-y',
    confirmedAt: 2000,
  });

  // Y fails first, then X fails
  assert.equal(applyFeedbackFailure(store, opY.recordKey, opY.attemptId, 'Y fail').shouldNotify, true);
  assert.equal(applyFeedbackFailure(store, opX.recordKey, opX.attemptId, 'X fail').shouldNotify, true);

  // Other bill summary contains ONLY bill ID and count (no opinion text!)
  const otherFromY = listOtherBillPendingSummaries(store, BASE.userId, BASE.sourceScope, '90302');
  assert.deepEqual(otherFromY, [{ requestId: '90301', pendingCount: 1 }]);
  assert.ok(!JSON.stringify(otherFromY).includes('X意见'));

  // Delayed X success does NOT affect Y's pending state
  applyFeedbackSuccess(store, opX.recordKey, opX.attemptId, {
    adoptedSeq: 1,
    adoptedRevision: 1,
    adoptedAttemptId: 'att-x1',
    adoptedOpinionHash: 'h-x',
    feedbackAction: 'adopted_edited',
  });
  const recY = getLedgerRecord(store, BASE.userId, BASE.sourceScope, '90302', 'epl-y1')!;
  assert.equal(getActivePendingOp(recY)?.attemptId, 'att-y1');
  assert.deepEqual(listOtherBillPendingSummaries(store, BASE.userId, BASE.sourceScope, '90302'), []);

  // Same-bill re-review creates new ledgerId epl-y2 -> epl-y1 shows up strictly as historical pending
  const hist = listHistoricalPendingOpsForBill(store, BASE.userId, BASE.sourceScope, '90302', 'epl-y2');
  assert.equal(hist.length, 1);
  assert.equal(hist[0].ledgerId, 'epl-y1');
  assert.equal(getLedgerRecord(store, BASE.userId, BASE.sourceScope, '90302', 'epl-y2'), null);
});

test('Single-flight retry prevents duplicate concurrent sends without blocking separate attempts', () => {
  const store = createE9LedgerSyncStore();
  const op = registerConfirmedBackfill(store, {
    ...BASE,
    attemptId: 'att-sf',
    action: 'adopted_direct',
    opinion: '同意',
    opinionHash: 'h-ok',
  });
  applyFeedbackFailure(store, op.recordKey, op.attemptId, 'timeout');

  const first = beginFeedbackRetry(store, op.recordKey, op.attemptId);
  const second = beginFeedbackRetry(store, op.recordKey, op.attemptId);
  assert.ok(first);
  assert.equal(second, null);

  // Separate ledger op can still retry concurrently
  const opOther = registerConfirmedBackfill(store, {
    ...BASE,
    ledgerId: 'epl-other',
    attemptId: 'att-other',
    action: 'adopted_direct',
    opinion: '同意2',
    opinionHash: 'h-ok2',
  });
  applyFeedbackFailure(store, opOther.recordKey, opOther.attemptId, 'timeout');
  assert.ok(beginFeedbackRetry(store, opOther.recordKey, opOther.attemptId));
});

test('Ignore freeze, conflicts, user-switch clearing, and old delayed success with newer failure', () => {
  const store = createE9LedgerSyncStore();
  // Clean ledger can be ignored
  assert.equal(
    markLedgerIgnored(store, {
      userId: 'u-1',
      sourceScope: BASE.sourceScope,
      requestId: '90301',
      workflowId: '301',
      ledgerId: 'epl-clean',
    }),
    true
  );

  // Ledger with in-flight or pending backfill CANNOT be ignored
  const op1 = registerConfirmedBackfill(store, {
    ...BASE,
    attemptId: 'att-1',
    action: 'adopted_edited',
    opinion: 'op1',
    opinionHash: 'h1',
  });
  const rec = getLedgerRecord(store, BASE.userId, BASE.sourceScope, BASE.requestId, BASE.ledgerId)!;
  assert.equal(hasConfirmedOrPendingBackfill(rec), true);
  assert.equal(
    markLedgerIgnored(store, {
      userId: BASE.userId,
      sourceScope: BASE.sourceScope,
      requestId: BASE.requestId,
      workflowId: BASE.workflowId,
      ledgerId: BASE.ledgerId,
    }),
    false
  );

  // Op2 confirmed while op1 is still in flight; op2 fails, then op1 returns delayed success
  const op2 = registerConfirmedBackfill(store, {
    ...BASE,
    attemptId: 'att-2',
    action: 'adopted_edited',
    opinion: 'op2',
    opinionHash: 'h2',
  });
  assert.equal(applyFeedbackFailure(store, op2.recordKey, op2.attemptId, 'fail2').shouldNotify, true);
  const lateOk = applyFeedbackSuccess(store, op1.recordKey, op1.attemptId, {
    adoptedSeq: 1,
    adoptedRevision: 1,
    adoptedAttemptId: 'att-1',
    adoptedOpinionHash: 'h1',
    feedbackAction: 'adopted_edited',
  });
  assert.equal(lateOk.isCurrentLatest, false);
  // op2 failure MUST remain active!
  assert.equal(getActivePendingOp(rec)?.attemptId, 'att-2');
  assert.equal(getLatestConfirmedOp(rec)?.attemptId, 'att-2');

  // ATTEMPT_CONFLICT keeps pending banner visible (does NOT fake success or clear)
  const conflict = applyFeedbackConflict(store, op2.recordKey, op2.attemptId, 'ATTEMPT_CONFLICT', 'conflict!');
  assert.equal(conflict.shouldNotify, true);
  assert.equal(getActivePendingOp(rec)?.syncStatus, 'pending_retry');

  // AUTH_FORBIDDEN sets auth_blocked and stays visible
  applyFeedbackConflict(store, op2.recordKey, op2.attemptId, 'AUTH_FORBIDDEN', '403');
  assert.equal(getActivePendingOp(rec)?.syncStatus, 'auth_blocked');

  // STALE_REVISION closes op cleanly as stale_rejected
  applyFeedbackConflict(store, op2.recordKey, op2.attemptId, 'STALE_REVISION', 'stale', { currentAdoptedSeq: 5 });
  assert.equal(getActivePendingOp(rec), null);
  assert.equal(rec.latestSyncedSeq, 5);

  // User switch clears ONLY previous user; clearAll wipes everything
  registerConfirmedBackfill(store, {
    ...BASE,
    userId: 'u-2',
    ledgerId: 'epl-u2',
    attemptId: 'att-u2',
    action: 'adopted_direct',
    opinion: 'u2',
    opinionHash: 'h-u2',
  });
  clearLedgerSyncForUser(store, 'u-1');
  assert.equal(getLedgerRecord(store, 'u-1', BASE.sourceScope, BASE.requestId, BASE.ledgerId), null);
  assert.ok(getLedgerRecord(store, 'u-2', BASE.sourceScope, BASE.requestId, 'epl-u2'));
  clearAllLedgerSync(store);
  assert.equal(store.records.size, 0);
});
