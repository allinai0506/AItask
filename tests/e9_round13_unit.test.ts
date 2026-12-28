import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ApiRequestError,
  apiRequest,
  getMemoryAuthToken,
  setMemoryAuthToken,
  setOnUnauthorizedHandler,
} from '../src/services/apiClient';
import { computeSha256Hex } from '../src/utils/e9Protocol';
import { verifyAdoptionFeedbackReceipt } from '../src/utils/e9LedgerSyncState';

test('Round 13 P1-1: stale 401 from an old session does NOT clear a new login session or fire onUnauthorized', async () => {
  const prevFetch = globalThis.fetch;
  let unauthorizedCalls = 0;
  let releaseOld401!: () => void;
  const old401Ready = new Promise<void>((resolve) => {
    releaseOld401 = resolve;
  });

  setOnUnauthorizedHandler(() => {
    unauthorizedCalls += 1;
  });

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const headers = (init?.headers || {}) as Record<string, string>;
    if (headers.Authorization === 'Bearer old-session-token') {
      await old401Ready;
      return new Response(JSON.stringify({ error: '旧会话已过期', code: 'UNAUTHORIZED' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    // Session 1 starts an in-flight request
    setMemoryAuthToken('old-session-token');
    const oldReq = apiRequest('/approval-agent/embed-ledger/epl-1/feedback', {
      method: 'POST',
      body: { action: 'ignored' },
    });

    // User logs out and logs in as Session 2 before Session 1's 401 arrives
    setMemoryAuthToken(null);
    setMemoryAuthToken('new-session-token');
    const newRes = await apiRequest<{ ok: boolean }>('/approval-agent/profile', { method: 'GET', skipCache: true });
    assert.equal(newRes.ok, true);

    // Release Session 1's delayed 401
    releaseOld401();
    await assert.rejects(oldReq, (err: unknown) => {
      assert.ok(err instanceof ApiRequestError);
      assert.equal(err.status, 401);
      assert.equal(err.sessionInvalidated, false, 'stale 401 MUST NOT mark new session invalidated');
      return true;
    });

    // New session token and handler remain completely untouched!
    assert.equal(getMemoryAuthToken(), 'new-session-token');
    assert.equal(unauthorizedCalls, 0);

    // Verify a REAL 401 from the CURRENT session DOES still invalidate properly
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: '当前会话过期', code: 'UNAUTHORIZED' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    await assert.rejects(
      apiRequest('/approval-agent/profile', { method: 'GET', skipCache: true }),
      (err: unknown) => {
        assert.ok(err instanceof ApiRequestError);
        assert.equal(err.status, 401);
        assert.equal(err.sessionInvalidated, true);
        return true;
      }
    );
    assert.equal(getMemoryAuthToken(), null);
    assert.equal(unauthorizedCalls, 1);
  } finally {
    globalThis.fetch = prevFetch;
    setOnUnauthorizedHandler(null);
    setMemoryAuthToken(null);
  }
});

test('Round 13 P2: historical backfill receipt verification strictly rejects swapped feedbackAction even without suggestedNote', () => {
  const opinion = '合同已核对，同意付款';
  const opEdited = {
    ledgerId: 'epl-r13-hist',
    requestId: '90301',
    attemptId: 'att-r13-1',
    revisionSeq: 1,
    opinionHash: computeSha256Hex(opinion),
    opinion,
    action: 'adopted_edited' as const,
  };
  const baseEntry = {
    id: opEdited.ledgerId,
    externalId: opEdited.requestId,
    adoptedAttemptId: opEdited.attemptId,
    adoptedSeq: opEdited.revisionSeq,
    adoptedRevision: 1,
    adoptedOpinionHash: opEdited.opinionHash,
    finalOpinion: opinion,
  };

  // Matching action passes even when opts.suggestedNote is omitted (historical backfill path)
  assert.equal(
    verifyAdoptionFeedbackReceipt(opEdited, { entry: { ...baseEntry, feedbackAction: 'adopted_edited' } }).ok,
    true
  );

  // Swapped adopted_edited -> adopted_direct MUST be rejected even without opts.suggestedNote!
  const swappedToDirect = verifyAdoptionFeedbackReceipt(opEdited, {
    entry: { ...baseEntry, feedbackAction: 'adopted_direct' },
  });
  assert.equal(swappedToDirect.ok, false);

  // Reverse direction: adopted_direct -> adopted_edited MUST also be rejected!
  const opDirect = { ...opEdited, action: 'adopted_direct' as const };
  const swappedToEdited = verifyAdoptionFeedbackReceipt(opDirect, {
    entry: { ...baseEntry, feedbackAction: 'adopted_edited' },
  });
  assert.equal(swappedToEdited.ok, false);
});
