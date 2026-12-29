import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import { computeSha256Hex } from '../src/utils/e9Protocol';

const DEMO_PWD = 'E9-Demo-Ledger-Iso-2026!';

async function createTestServer(envOverrides: Record<string, string | undefined> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-demo-ledger-'));
  const saved: Record<string, string | undefined> = {
    DEMO_USER_PASSWORD: process.env.DEMO_USER_PASSWORD,
    NODE_ENV: process.env.NODE_ENV,
    APP_ENV: process.env.APP_ENV,
  };
  process.env.DEMO_USER_PASSWORD = DEMO_PWD;
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const instance = createHAFlowApp({
    dbPath: join(dir, 'test.sqlite'),
    enabledPacks: 'e9-lite',
    embedAllowedOrigins: '',
    checkStaticAssets: false,
  });
  const server = await new Promise<ReturnType<typeof instance.app.listen>>((resolve) => {
    const s = instance.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const login = async () => {
    const resp = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'shen.mz@xinghai.cn', password: DEMO_PWD }),
    });
    assert.equal(resp.status, 200);
    const body = (await resp.json()) as { token: string };
    return { 'Content-Type': 'application/json', Authorization: `Bearer ${body.token}` };
  };

  const cleanup = async () => {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    instance.db.close();
    rmSync(dir, { recursive: true, force: true });
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };

  return { instance, baseUrl, login, cleanup };
}

test('Isolated /e9-forms demo ledger follows exact v2 adoption, ignore, revision, ABA seq protection, and stats isolation', async () => {
  const { instance, baseUrl, login, cleanup } = await createTestServer({ NODE_ENV: 'test', APP_ENV: 'test' });
  try {
    const headers = await login();

    // 1. Demo pre-review writes ONLY to e9_demo_prereview_ledger (official table stays 0)
    const prResp = await fetch(`${baseUrl}/api/demo/e9-forms/pre-review`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        externalId: 'DEMO-EXP-001',
        title: '员工通用费用报销演示单',
        processId: 'wf_employee_expense_e9',
        processName: '员工通用费用报销',
        amountYuan: 1605,
        amountWan: 0.1605,
        pageBaselineHash: 'abc123baseline',
      }),
    });
    assert.equal(prResp.status, 200);
    const pr = (await prResp.json()) as { ledgerId: string; demoShowcase: boolean; snapshotVersion: string };
    assert.equal(pr.demoShowcase, true);
    assert.equal(pr.snapshotVersion, 'v2');
    assert.ok(pr.ledgerId.startsWith('edl-'));

    assert.equal(
      (instance.db.db.prepare('SELECT COUNT(*) AS c FROM embed_prereview_ledger').get() as { c: number }).c,
      0
    );
    assert.equal(
      (instance.db.db.prepare('SELECT COUNT(*) AS c FROM e9_demo_prereview_ledger').get() as { c: number }).c,
      1
    );

    // 2. First adoption succeeds (rev=1, seq=1)
    const op1 = '同意报销';
    const fb1 = await fetch(`${baseUrl}/api/demo/e9-forms/ledger/${pr.ledgerId}/feedback`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'adopted_edited',
        finalOpinion: op1,
        verifiedReadBack: true,
        attemptId: 'att-demo-1',
        opinionHash: computeSha256Hex(op1),
        requestId: 'DEMO-EXP-001',
        reviseAfterAdoption: false,
        revisionSeq: 1,
      }),
    });
    assert.equal(fb1.status, 200);
    const fb1Json = (await fb1.json()) as { entry: { adoptedRevision: number; adoptedSeq: number; feedbackAction: string } };
    assert.equal(fb1Json.entry.adoptedRevision, 1);
    assert.equal(fb1Json.entry.adoptedSeq, 1);

    // 3. Cannot downgrade adopted demo record to ignored (409 ALREADY_ADOPTED)
    const ignAfter = await fetch(`${baseUrl}/api/demo/e9-forms/ledger/${pr.ledgerId}/feedback`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'ignored', requestId: 'DEMO-EXP-001' }),
    });
    assert.equal(ignAfter.status, 409);
    assert.equal(((await ignAfter.json()) as { code: string }).code, 'ALREADY_ADOPTED');

    // 4. Revision 2 updates opinion (rev=2, seq=2)
    const op2 = '合同已核对，暂缓付款';
    const fb2 = await fetch(`${baseUrl}/api/demo/e9-forms/ledger/${pr.ledgerId}/feedback`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'adopted_edited',
        finalOpinion: op2,
        verifiedReadBack: true,
        attemptId: 'att-demo-2',
        opinionHash: computeSha256Hex(op2),
        requestId: 'DEMO-EXP-001',
        reviseAfterAdoption: true,
        revisionSeq: 2,
      }),
    });
    assert.equal(fb2.status, 200);
    const fb2Json = (await fb2.json()) as { entry: { adoptedRevision: number; adoptedSeq: number; finalOpinion: string } };
    assert.equal(fb2Json.entry.adoptedRevision, 2);
    assert.equal(fb2Json.entry.adoptedSeq, 2);
    assert.equal(fb2Json.entry.finalOpinion, op2);

    // 5. Reverting back to same text (seq=3) advances adoptedSeq without bumping adoptedRevision
    const fb3 = await fetch(`${baseUrl}/api/demo/e9-forms/ledger/${pr.ledgerId}/feedback`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'adopted_edited',
        finalOpinion: op2,
        verifiedReadBack: true,
        attemptId: 'att-demo-3',
        opinionHash: computeSha256Hex(op2),
        requestId: 'DEMO-EXP-001',
        reviseAfterAdoption: true,
        revisionSeq: 3,
      }),
    });
    assert.equal(fb3.status, 200);
    const fb3Json = (await fb3.json()) as { entry: { adoptedRevision: number; adoptedSeq: number } };
    assert.equal(fb3Json.entry.adoptedRevision, 2);
    assert.equal(fb3Json.entry.adoptedSeq, 3);

    // 6. Delayed stale feedback (seq=2) is rejected with 409 STALE_REVISION
    const staleResp = await fetch(`${baseUrl}/api/demo/e9-forms/ledger/${pr.ledgerId}/feedback`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'adopted_edited',
        finalOpinion: op1,
        verifiedReadBack: true,
        attemptId: 'att-demo-stale',
        opinionHash: computeSha256Hex(op1),
        requestId: 'DEMO-EXP-001',
        reviseAfterAdoption: true,
        revisionSeq: 2,
      }),
    });
    assert.equal(staleResp.status, 409);
    assert.equal(((await staleResp.json()) as { code: string }).code, 'STALE_REVISION');

    // 7. Cross-table isolation: official endpoint returns 404 for demo ID, official stats exclude demo rows
    const crossResp = await fetch(`${baseUrl}/api/approval-agent/embed-ledger/${pr.ledgerId}/feedback`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'ignored', requestId: 'DEMO-EXP-001' }),
    });
    assert.equal(crossResp.status, 404);

    const officialStats = (await (await fetch(`${baseUrl}/api/approval-agent/embed-ledger`, { headers })).json()) as {
      stats: { totalCount: number };
    };
    assert.equal(officialStats.stats.totalCount, 0);

    const demoStats = (await (await fetch(`${baseUrl}/api/demo/e9-forms/ledger`, { headers })).json()) as {
      stats: { totalCount: number; adoptedDirectCount: number; adoptedEditedCount: number; ignoredCount: number };
    };
    assert.equal(demoStats.stats.totalCount, 1);
    assert.equal(demoStats.stats.adoptedDirectCount + demoStats.stats.adoptedEditedCount, 1);
    assert.equal(demoStats.stats.ignoredCount, 0);

    // 8. Unadopted demo ledger can be ignored, then upgraded to adopted on first backfill
    const pr2 = (await (
      await fetch(`${baseUrl}/api/demo/e9-forms/pre-review`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          externalId: 'DEMO-EXP-002',
          title: '未采纳演示单',
          processId: 'wf_employee_expense_e9',
          processName: '员工通用费用报销',
          amountYuan: 200,
        }),
      })
    ).json()) as { ledgerId: string };
    const ignOk = await fetch(`${baseUrl}/api/demo/e9-forms/ledger/${pr2.ledgerId}/feedback`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'ignored', requestId: 'DEMO-EXP-002' }),
    });
    assert.equal(ignOk.status, 200);
    assert.equal(((await ignOk.json()) as { entry: { feedbackAction: string } }).entry.feedbackAction, 'ignored');

    const upgrade = await fetch(`${baseUrl}/api/demo/e9-forms/ledger/${pr2.ledgerId}/feedback`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'adopted_edited',
        finalOpinion: '补审同意报销',
        verifiedReadBack: true,
        attemptId: 'att-demo-up',
        opinionHash: computeSha256Hex('补审同意报销'),
        requestId: 'DEMO-EXP-002',
        revisionSeq: 1,
      }),
    });
    assert.equal(upgrade.status, 200);
    const upEntry = ((await upgrade.json()) as { entry: { feedbackAction: string; adoptedRevision: number; adoptedSeq: number } }).entry;
    assert.ok(upEntry.feedbackAction === 'adopted_direct' || upEntry.feedbackAction === 'adopted_edited');
    assert.equal(upEntry.adoptedRevision, 1);
    assert.equal(upEntry.adoptedSeq, 1);

    // 9. Demo endpoint enforces scope=self (blocks enterprise scope)
    const entResp = await fetch(`${baseUrl}/api/demo/e9-forms/ledger`, { headers });
    assert.equal(((await entResp.json()) as { canViewEnterprise: boolean }).canViewEnterprise, false);
  } finally {
    await cleanup();
  }
});

test('All /api/demo/e9-forms/* endpoints are strictly disabled in production (403 DEMO_DISABLED_IN_PRODUCTION)', async () => {
  const { baseUrl, instance, cleanup } = await createTestServer({ NODE_ENV: 'production', APP_ENV: 'production' });
  try {
    // Seed a session directly because demo login accounts are disabled in production
    const user = instance.db.getUsers().find((u) => u.active);
    assert.ok(user);
    const created = instance.security.createSessionForUser(user);
    if (!created.ok) assert.fail(created.error);
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${created.token}` };

    for (const [method, path, body] of [
      ['POST', '/api/demo/e9-forms/resolve-manifest', { workflowId: 'wf_employee_expense_e9' }],
      ['POST', '/api/demo/e9-forms/check-backfill', { workflowId: 'wf_employee_expense_e9' }],
      ['POST', '/api/demo/e9-forms/pre-review', { title: 't', processId: 'wf_employee_expense_e9' }],
      ['POST', '/api/demo/e9-forms/ledger/edl-fake/feedback', { action: 'ignored' }],
      ['GET', '/api/demo/e9-forms/ledger', undefined],
    ] as const) {
      const resp = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });
      assert.equal(resp.status, 403, `${method} ${path} must return 403 in production`);
      assert.equal(((await resp.json()) as { code?: string }).code, 'DEMO_DISABLED_IN_PRODUCTION');
    }
  } finally {
    await cleanup();
  }
});
