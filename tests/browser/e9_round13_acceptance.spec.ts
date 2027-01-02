import { confirmFixtureAmount } from '../helpers/e9ConfirmFixture.ts';
import { test, expect, type Page, type Frame, type Route } from '@playwright/test';
import { fetchExpectedConfigurations, fetchExpectedRevision } from '../helpers/e9RevisionHelper.ts';
import express from 'express';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';
import { generateThinE9LoaderScript } from '../../server/connectors/e9LoaderContract';

const TEST_PWD = 'E9-R13-Browser-2026!';
const BILL_X = '90401';
const BILL_Y = '90402';
const EDITED_OPINION_A = '已核对历史附件，同意按合同暂缓付款';
const EDITED_OPINION_B = '已核对最新单据，同意继续流转';

interface MockBillState {
  requestId: string;
  title: string;
  pageAmount: string;
  restAmount: string;
  paymentType: string;
  nodeId: string;
  nodeType: string;
}

interface R13Harness {
  haflowOrigin: string;
  hostOrigin: string;
  instance: ReturnType<typeof createHAFlowApp>;
  ownerId: string;
  ownerEmail: string;
  bills: Record<string, MockBillState>;
  switchBill: (page: Page, reqId: string) => Promise<void>;
  setBillPageAmount: (page: Page, reqId: string, amount: string) => Promise<void>;
  loginEmbed: (frame: Frame, email?: string) => Promise<void>;
  installNoticeObserver: (frame: Frame) => Promise<void>;
  readCapturedNotices: (frame: Frame) => Promise<string[]>;
  clearCapturedNotices: (frame: Frame) => Promise<void>;
  getWfState: (page: Page) => Promise<{
    requestId: string;
    modelRemark: string;
    textareaValue: string;
    writeCalls: number;
    readCalls: number;
  }>;
  getLedgerRow: (ledgerId: string) => ReturnType<ReturnType<typeof createHAFlowApp>['db']['getEmbedPreReviewLedgerById']>;
  getLedgerRowsForBill: (requestId: string) => ReturnType<ReturnType<typeof createHAFlowApp>['db']['listEmbedPreReviewLedger']>;
  getLatestLedgerId: (requestId: string) => string;
  close: () => Promise<void>;
}

async function createR13Harness(): Promise<R13Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r13-e2e-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  const prevHosts = process.env.WEAVER_OA_ALLOWED_HOSTS;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;
  process.env.WEAVER_OA_ALLOWED_HOSTS = 'e9.mock.test';

  const { publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 1024,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  });
  const spkB64 = publicKey.toString('base64');

  const bills: Record<string, MockBillState> = {
    [BILL_X]: {
      requestId: BILL_X,
      title: `预付款申请单 #${BILL_X}`,
      pageAmount: '100',
      restAmount: '100',
      paymentType: '预付款',
      nodeId: 'n_fin',
      nodeType: '1',
    },
    [BILL_Y]: {
      requestId: BILL_Y,
      title: `预付款申请单 #${BILL_Y}`,
      pageAmount: '100',
      restAmount: '100',
      paymentType: '预付款',
      nodeId: 'n_fin',
      nodeType: '1',
    },
  };

  const mockE9Fetch: typeof fetch = async (input) => {
    const u = new URL(String(input));
    if (u.pathname === '/api/ec/dev/auth/regist') {
      return new Response(JSON.stringify({ code: 0, spk: spkB64, secrit: 'mock-e9-secret' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u.pathname === '/api/ec/dev/auth/applytoken') {
      return new Response(JSON.stringify({ code: 0, token: 'mock-e9-token' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u.pathname === '/api/workflow/paService/getWorkflowRequest') {
      const rid = u.searchParams.get('requestId') || BILL_X;
      const b = bills[rid] || bills[BILL_X];
      return new Response(
        JSON.stringify({
          status: true,
          data: {
            requestId: b.requestId,
            requestName: b.title,
            currentNodeId: b.nodeId,
            currentnodeid: b.nodeId,
            workflowBaseInfo: { workflowId: '301', workflowName: '差旅对公付款流程301', formid: '-301', isbill: '1' },
            workflowMainTableInfo: {
              requestRecords: [
                {
                  workflowRequestTableFields: [
                    { fieldName: 'field30004', fieldShowName: '本次付款金额', fieldValue: b.restAmount },
                    { fieldName: 'field30005', fieldShowName: '付款类型', fieldValue: b.paymentType },
                    { fieldName: 'field30006', fieldShowName: '相关附件', fieldValue: '' },
                  ],
                },
              ],
            },
            attachments: [],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ status: true, data: { totalSize: 0, list: [] } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const hostApp = express();
  const hostServer = await new Promise<ReturnType<typeof hostApp.listen>>((ready) => {
    const s = hostApp.listen(0, '127.0.0.1', () => ready(s));
  });
  const hostOrigin = `http://127.0.0.1:${(hostServer.address() as AddressInfo).port}`;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'r13-e2e.sqlite'),
    enabledPacks: 'e9-lite',
    embedAllowedOrigins: hostOrigin,
    checkStaticAssets: false,
    fetchImpl: mockE9Fetch,
  });

  const users = instance.db.getUsers();
  const owner = users.find((u) => u.email === 'shen.mz@xinghai.cn')!;
  const other = users.find((u) => u.id !== owner.id)!;

  instance.db.upsertWeaverUserMapping(
    {
      haflowUserId: owner.id,
      e9UserId: '101',
      e9Workcode: 'W101',
      e9LoginId: 'shen',
      e9UserName: owner.name,
      departmentName: '财务',
      active: true,
    },
    'it-setup'
  );
  instance.db.upsertWeaverUserMapping(
    {
      haflowUserId: other.id,
      e9UserId: '102',
      e9Workcode: 'W102',
      e9LoginId: 'other',
      e9UserName: other.name,
      departmentName: '财务',
      active: true,
    },
    'it-setup'
  );

  instance.weaverOaService!.saveConfig(
    {
      enabled: true,
      apiBaseUrl: 'https://e9.mock.test',
      appId: 'mock-app-301',
      defaultUserId: '1',
      rsaEncoding: 'hex',
      tokenTtlSeconds: 1800,
      skipSession: true,
      sendSpkHeader: false,
      strictUserMapping: true,
    },
    owner.id,
    owner.name
  );

  const distIndex = resolve('dist/index.html');
  instance.app.use(express.static(resolve('dist')));
  instance.app.get('/embed/approval-card', (_req, res) => res.sendFile(distIndex));
  instance.app.get('/embed/docstudio', (_req, res) => res.sendFile(distIndex));
  instance.app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(distIndex);
  });

  const haflowServer = await new Promise<ReturnType<typeof instance.app.listen>>((ready) => {
    const s = instance.app.listen(0, '127.0.0.1', () => ready(s));
  });
  const haflowOrigin = `http://127.0.0.1:${(haflowServer.address() as AddressInfo).port}`;

  const loginRes = await fetch(`${haflowOrigin}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identifier: owner.email, password: TEST_PWD }),
  });
  const { token } = (await loginRes.json()) as { token: string };
  const authHeaders = { 'content-type': 'application/json', Authorization: `Bearer ${token}` };

  // Seed starter rules first, then disable them so starter keyword rules (e.g. 付款) are not re-seeded.
  await fetch(`${haflowOrigin}/api/approval-agent/profile`, { headers: authHeaders });
  for (const r of instance.db.getPersonalApprovalRules(owner.id)) {
    instance.db.upsertPersonalApprovalRule({ ...r, enabled: false });
  }
  instance.db.upsertPersonalApprovalProfile({
    userId: owner.id,
    enabled: true,
    agentName: '测试副驾',
    autonomyMode: 'batch_confirm',
    plainLanguagePreferences: '小额预付款正常流转',
    fallbackDecision: 'suggest_approve',
    autoApproveMaxAmountWan: 5,
    requireEvidenceForAcceptance: false,
    defaultApproveNote: '常规跨系统协同节点符合放行标准，同意继续流转',
    defaultRejectNote: '暂缓付款，请补充核验材料',
    updatedAt: new Date().toISOString(),
  });

  await fetch(`${haflowOrigin}/api/e9-workbench/inventory/import`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      sourceMode: 'manifest_import',
      items: [
        {
          workflowId: '301',
          workflowName: '差旅对公付款流程301',
          categoryName: '财务',
          formId: '-301',
          isBill: '1',
          e9Status: 'active',
          fields: [
            { fieldId: 'field30004', fieldName: 'field30004', fieldLabel: '本次付款金额', fieldType: 'currency' },
            { fieldId: 'field30005', fieldName: 'field30005', fieldLabel: '付款类型', fieldType: 'text' },
            { fieldId: 'field30006', fieldName: 'field30006', fieldLabel: '相关附件', fieldType: 'attachment' },
          ],
          nodes: [
            { nodeId: 'n_fin', nodeName: '财务审批', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] },
          ],
        },
      ],
    }),
  });
  await fetch(`${haflowOrigin}/api/e9-workbench/workflows/301/field-mapping`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      formKind: 'generic',
      remarkFieldId: 'remark',
      expectedRevision: await fetchExpectedRevision(haflowOrigin, '301', authHeaders, 'mapping'),
      entries: [
        { semanticKey: 'title', semanticLabel: '标题', physicalFieldId: 'requestname', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
        { semanticKey: 'amount', semanticLabel: '本次付款金额', physicalFieldId: 'field30004', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
        { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field30005', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
        { semanticKey: 'attachment', semanticLabel: '相关附件', physicalFieldId: 'field30006', fieldType: 'attachment', source: 'wfform_main', visibility: 'visible', required: false },
      ],
    }),
  });
  await fetch(`${haflowOrigin}/api/e9-workbench/workflows/301/rules`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      formKind: 'generic',
      expectedRevision: await fetchExpectedRevision(haflowOrigin, '301', authHeaders, 'rules'),
      rules: [
        { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额阈值', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 50000 } },
      ],
    }),
  });
  const genRes = await fetch(`${haflowOrigin}/api/e9-workbench/workflows/301/acceptance-cases/generate`, { method: 'POST', headers: authHeaders });
  expect(genRes.status).toBe(200);
  await confirmFixtureAmount(haflowOrigin, authHeaders, BILL_X, '100');
  const valRes = await fetch(`${haflowOrigin}/api/e9-workbench/workflows/301/validation/run`, { method: 'POST', headers: authHeaders });
  expect(valRes.status).toBe(200);
  const freezeRes = await fetch(`${haflowOrigin}/api/e9-workbench/batches/freeze`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      batchName: 'R13 E2E Batch',
      workflowIds: ['301'],
      expectedConfigurations: await fetchExpectedConfigurations(haflowOrigin, ['301'], authHeaders),
      grayScope: { workflowIds: ['301'], userIds: [owner.id, other.id] },
      confirmationNotes: 'r13-e2e',
    }),
  });
  const frozen = (await freezeRes.json()) as { batch: { id: string; concurrencyToken: string } };
  await fetch(`${haflowOrigin}/api/e9-workbench/batches/${frozen.batch.id}/publish`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ expectedConcurrencyToken: frozen.batch.concurrencyToken }),
  });

  const thinLoader = generateThinE9LoaderScript({
    haflowBaseUrl: haflowOrigin,
    trustedOrigins: [haflowOrigin, hostOrigin],
    autoOpen: true,
  });

  hostApp.get('/e9-loader.js', (_req, res) => {
    res.type('application/javascript').send(thinLoader);
  });
  hostApp.get('/workflow-page', (_req, res) => {
    res.type('html').send(`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Mock E9 Host #301</title></head>
<body>
  <h2 id="bill-heading">Bill ${BILL_X}</h2>
  <textarea id="remark" name="remark" placeholder="DOM textarea separated from WfForm model"></textarea>
  <script>
    window.__BILLS__ = ${JSON.stringify(bills)};
    window.__ACTIVE_REQ_ID__ = '${BILL_X}';
    window.__MODEL_REMARKS__ = { '${BILL_X}': '', '${BILL_Y}': '' };
    window.__WRITE_CALLS__ = 0;
    window.__READ_CALLS__ = 0;
    window.WfForm = {
      getBaseInfo: function () {
        var b = window.__BILLS__[window.__ACTIVE_REQ_ID__];
        return {
          requestid: b.requestId,
          workflowid: '301',
          nodeid: b.nodeId,
          formid: '-301',
          isbill: '1',
          currentuserid: '101',
          nodetype: b.nodeType
        };
      },
      getFieldValue: function (fid) {
        window.__READ_CALLS__ += 1;
        var b = window.__BILLS__[window.__ACTIVE_REQ_ID__];
        if (fid === 'requestname') return b.title;
        if (fid === 'field30004') return b.pageAmount;
        if (fid === 'field30005') return b.paymentType;
        if (fid === 'field30006') return '';
        if (fid === 'remark') return window.__MODEL_REMARKS__[window.__ACTIVE_REQ_ID__] || '';
        return '';
      },
      changeFieldValue: function (fid, obj) {
        if (fid !== 'remark') return false;
        window.__WRITE_CALLS__ += 1;
        window.__MODEL_REMARKS__[window.__ACTIVE_REQ_ID__] = String(obj && obj.value != null ? obj.value : '');
        return true;
      }
    };
    window.__SWITCH_BILL__ = function (reqId) {
      window.__ACTIVE_REQ_ID__ = reqId;
      document.getElementById('bill-heading').textContent = 'Bill ' + reqId;
      document.getElementById('remark').value = window.__MODEL_REMARKS__[reqId] || '';
      window.history.pushState({}, '', '/workflow-page?requestid=' + reqId + '&workflowid=301');
      window.dispatchEvent(new PopStateEvent('popstate'));
    };
    window.__SET_PAGE_AMOUNT__ = function (reqId, amt) {
      window.__BILLS__[reqId].pageAmount = amt;
    };
  </script>
  <script src="/e9-loader.js"></script>
</body>
</html>`);
  });

  const getLedgerRowsForBill = (requestId: string) =>
    instance.db
      .listEmbedPreReviewLedger({ userId: owner.id, limit: 200 })
      .filter((r) => r.externalId === requestId);

  return {
    haflowOrigin,
    hostOrigin,
    instance,
    ownerId: owner.id,
    ownerEmail: owner.email,
    bills,
    switchBill: async (page, reqId) => {
      await page.evaluate((id) => {
        (window as unknown as { __SWITCH_BILL__: (id: string) => void }).__SWITCH_BILL__(id);
      }, reqId);
    },
    setBillPageAmount: async (page, reqId, amount) => {
      await page.evaluate(
        ([id, a]) => {
          (window as unknown as { __SET_PAGE_AMOUNT__: (id: string, a: string) => void }).__SET_PAGE_AMOUNT__(id, a);
        },
        [reqId, amount]
      );
    },
    loginEmbed: async (frame, email = owner.email) => {
      await frame.locator('#embed-id').fill(email);
      await frame.locator('#embed-pwd').fill(TEST_PWD);
      await frame.getByRole('button', { name: '登录并开始预审' }).click();
    },
    installNoticeObserver: async (frame) => {
      await frame.evaluate(() => {
        const w = window as unknown as { __R13_NOTICES__: string[]; __R13_OBS__?: MutationObserver };
        w.__R13_NOTICES__ = [];
        if (w.__R13_OBS__) w.__R13_OBS__.disconnect();
        const record = () => {
          document.querySelectorAll('[role="status"]').forEach((el) => {
            const txt = (el.textContent || '').trim();
            if (txt && w.__R13_NOTICES__[w.__R13_NOTICES__.length - 1] !== txt) {
              w.__R13_NOTICES__.push(txt);
            }
          });
        };
        w.__R13_OBS__ = new MutationObserver(record);
        w.__R13_OBS__.observe(document.body, { childList: true, subtree: true, characterData: true });
        record();
      });
    },
    readCapturedNotices: async (frame) =>
      frame.evaluate(() => [...((window as unknown as { __R13_NOTICES__?: string[] }).__R13_NOTICES__ || [])]),
    clearCapturedNotices: async (frame) => {
      await frame.evaluate(() => {
        (window as unknown as { __R13_NOTICES__: string[] }).__R13_NOTICES__ = [];
      });
    },
    getWfState: async (page) =>
      page.evaluate(() => {
        const w = window as unknown as {
          __ACTIVE_REQ_ID__: string;
          __MODEL_REMARKS__: Record<string, string>;
          __WRITE_CALLS__: number;
          __READ_CALLS__: number;
        };
        return {
          requestId: w.__ACTIVE_REQ_ID__,
          modelRemark: w.__MODEL_REMARKS__[w.__ACTIVE_REQ_ID__] || '',
          textareaValue: (document.getElementById('remark') as HTMLTextAreaElement).value,
          writeCalls: w.__WRITE_CALLS__,
          readCalls: w.__READ_CALLS__,
        };
      }),
    getLedgerRow: (ledgerId) => instance.db.getEmbedPreReviewLedgerById(ledgerId),
    getLedgerRowsForBill,
    getLatestLedgerId: (requestId) => getLedgerRowsForBill(requestId)[0]?.id || '',
    close: async () => {
      // Playwright owns the page until after this finally block. Release open
      // browser sockets after stopping accepts so teardown cannot hang on them.
      await Promise.all([hostServer, haflowServer].map(server => new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      })));
      instance.db.close();
      rmSync(dir, { recursive: true, force: true });
      if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
      else process.env.DEMO_USER_PASSWORD = prevPwd;
      if (prevHosts === undefined) delete process.env.WEAVER_OA_ALLOWED_HOSTS;
      else process.env.WEAVER_OA_ALLOWED_HOSTS = prevHosts;
    },
  };
}

async function openEmbedFrame(page: Page, env: R13Harness): Promise<Frame> {
  await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await page.route('https://fonts.gstatic.com/**', (r) => r.fulfill({ status: 200, contentType: 'font/woff2', body: '' }));
  await page.goto(`${env.hostOrigin}/workflow-page?requestid=${BILL_X}&workflowid=301`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('iframe')).toBeVisible({ timeout: 15000 });
  const frameHandle = await page.locator('iframe').elementHandle();
  const frame = await frameHandle!.contentFrame();
  expect(frame).not.toBeNull();
  return frame!;
}

function makeGate<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

test('R13 P0: amount changes (100->90000) and re-review in-flight/fails MUST invalidate stale 建议通过, hide Ignore/Fill, keep confirmed historical pending sync retryable', async ({ page }) => {
  test.setTimeout(90_000);
  const env = await createR13Harness();
  try {
    let failFirstFeedback = true;
    let reviewMode: 'normal' | 'hold_then_abort' = 'normal';
    let heldReviewRoute: Route | null = null;
    const heldReviewReady = makeGate();

    await page.route('**/api/approval-agent/embed-ledger/*/feedback', async (route) => {
      if (failFirstFeedback) {
        failFirstFeedback = false;
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'simulated ledger outage' }),
        });
        return;
      }
      await route.continue();
    });

    await page.route('**/api/approval-agent/embed-pre-review', async (route) => {
      if (reviewMode === 'hold_then_abort') {
        reviewMode = 'normal';
        heldReviewRoute = route;
        heldReviewReady.resolve();
        return;
      }
      await route.continue();
    });

    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);

    // 1. Initial 100-yuan prepayment -> 建议通过
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });
    const firstLedgerId = env.getLatestLedgerId(BILL_X);
    expect(firstLedgerId).not.toBe('');

    // 2. Confirm a backfill on firstLedgerId whose ledger feedback fails -> pending backfill must survive reviewing/failed!
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(frame.locator('[data-testid="e9-pending-ledger-sync"]')).toBeVisible({ timeout: 15000 });
    const wfAfterFill = await env.getWfState(page);
    expect(wfAfterFill.writeCalls).toBe(1);

    // 3. Change page amount from 100 -> 90,000 (unsaved on page) and trigger re-review while holding response
    await env.setBillPageAmount(page, BILL_X, '90000');
    reviewMode = 'hold_then_abort';
    await frame.locator('button[title="重新执行规则预审"]').click();

    await heldReviewReady.promise;
    // During in-flight re-review: explicit reviewing state, NO stale 建议通过, NO Ignore/Fill, historical pending STILL visible & retryable
    await expect(frame.locator('[data-testid="e9-reviewing-state"]')).toBeVisible({ timeout: 10000 });
    await expect(frame.getByText('建议通过', { exact: true })).toHaveCount(0);
    await expect(frame.getByRole('button', { name: '忽略', exact: true })).toHaveCount(0);
    await expect(frame.getByRole('button', { name: '一键回填到泛微 OA' })).toHaveCount(0);
    await expect(frame.locator('[data-testid="e9-historical-pending-syncs"]')).toBeVisible();
    await expect(frame.getByRole('button', { name: '补录此历史记录' })).toBeEnabled();

    // 4. Abort re-review (Failed to fetch) -> must show failed state, NOT restore stale 建议通过 / Ignore / Fill
    await heldReviewRoute!.abort('failed');
    await expect(frame.locator('[data-testid="e9-review-failed-state"]')).toBeVisible({ timeout: 10000 });
    await expect(frame.getByText('建议通过', { exact: true })).toHaveCount(0);
    await expect(frame.getByText('0.01 万元')).toHaveCount(0);
    await expect(frame.getByRole('button', { name: '忽略', exact: true })).toHaveCount(0);
    await expect(frame.getByRole('button', { name: '一键回填到泛微 OA' })).toHaveCount(0);
    // Confirmed pending backfill remains visible & retryable during failed state
    await expect(frame.locator('[data-testid="e9-historical-pending-syncs"]')).toBeVisible();
    await frame.getByRole('button', { name: '补录此历史记录' }).click();
    await expect(frame.locator('[data-testid="e9-historical-pending-syncs"]')).toHaveCount(0, { timeout: 10000 });
    const firstRow = env.getLedgerRow(firstLedgerId);
    expect(firstRow?.feedbackAction).toBe('adopted_direct');

    // 5. Retry re-review after network recovers -> returns 必须亲审 (90,000 page vs 100 REST conflict)
    await frame.locator('[data-testid="e9-review-failed-state"]').getByRole('button', { name: '重新预审' }).click();
    await expect(frame.getByText('必须亲审', { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(frame.locator('[data-testid="e9-data-conflict-alert"]')).toBeVisible();
    // Stale ledger MUST NOT have been changed to ignored
    expect(env.getLedgerRow(firstLedgerId)?.feedbackAction).toBe('adopted_direct');
  } finally {
    await env.close();
  }
});

test('R13 P1-1: delayed 401 from OLD session (both adoption and ignore paths) MUST NOT log out NEW session or wipe pending backfill', async ({ page }) => {
  test.setTimeout(60_000);
  const env = await createR13Harness();
  try {
    for (const pathKind of ['adoption', 'ignore'] as const) {
      let holdOldFeedback = false;
      let heldOldRoute: Route | null = null;
      const heldOldReady = makeGate();
      let failNextSession2Feedback = false;

      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await page.route('**/api/approval-agent/embed-ledger/*/feedback', async (route) => {
        if (holdOldFeedback) {
          holdOldFeedback = false;
          heldOldRoute = route;
          heldOldReady.resolve();
          return;
        }
        if (failNextSession2Feedback) {
          failNextSession2Feedback = false;
          await route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'session2 transient ledger failure' }),
          });
          return;
        }
        await route.continue();
      });

      const frame = await openEmbedFrame(page, env);
      await Promise.race([
        frame.locator('#embed-id').waitFor({ state: 'visible', timeout: 10000 }).catch(() => {}),
        frame.getByText('建议通过', { exact: true }).waitFor({ state: 'visible', timeout: 10000 }).catch(() => {}),
      ]);
      if (await frame.locator('#embed-id').isVisible()) {
        await env.loginEmbed(frame);
      }
      await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });

      // Start an in-flight feedback request in Session 1
      holdOldFeedback = true;
      if (pathKind === 'adoption') {
        await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
      } else {
        await frame.getByRole('button', { name: '忽略', exact: true }).click();
      }
      await heldOldReady.promise;

      // Logout Session 1 -> Login Session 2
      await frame.locator(`button[title^="退出登录"]`).click();
      await expect(frame.locator('#embed-id')).toBeVisible({ timeout: 10000 });
      await env.loginEmbed(frame);
      await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });

      // Clear previous remark so Session 2 fill does not trigger overwrite confirm
      if (pathKind === 'adoption') {
        await page.evaluate((rid) => {
          (window as unknown as { __MODEL_REMARKS__: Record<string, string> }).__MODEL_REMARKS__[rid] = '';
        }, BILL_X);
      }

      // Create a pending confirmed backfill in Session 2
      failNextSession2Feedback = true;
      await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
      await expect(frame.locator('[data-testid="e9-pending-ledger-sync"]')).toBeVisible({ timeout: 15000 });
      const s2LedgerId = env.getLatestLedgerId(BILL_X);

      // Now release Session 1's delayed HTTP 401
      await heldOldRoute!.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'old session expired' }),
      });

      // Verify Session 2 stays authenticated and its pending op stays intact & retryable
      await expect(frame.locator('#embed-id')).toHaveCount(0);
      await expect(frame.locator('[data-testid="e9-pending-ledger-sync"]')).toBeVisible();
      await expect(frame.getByText(`#${BILL_X}`).first()).toBeVisible();

      // Retry Session 2 pending backfill -> MUST succeed with Session 2's live token!
      await frame.getByRole('button', { name: '重试同步台账' }).click();
      await expect(frame.locator('[data-testid="e9-pending-ledger-sync"]')).toHaveCount(0, { timeout: 10000 });
      expect(env.getLedgerRow(s2LedgerId)?.feedbackAction).toBe('adopted_direct');
      await expect(frame.locator('#embed-id')).toHaveCount(0);

      // Clean logout & remark before next loop iteration
      await frame.locator(`button[title^="退出登录"]`).click();
      await expect(frame.locator('#embed-id')).toBeVisible({ timeout: 10000 });
      await page.evaluate((rid) => {
        (window as unknown as { __MODEL_REMARKS__: Record<string, string> }).__MODEL_REMARKS__[rid] = '';
      }, BILL_X);
    }
  } finally {
    await env.close();
  }
});

test('R13 P1-2: clicking re-review while check-backfill is delayed MUST NOT leave backfill button stuck at 校验并回填中...', async ({ page }) => {
  test.setTimeout(90_000);
  const env = await createR13Harness();
  try {
    let holdCheckBackfill = false;
    let heldCheckRoute: { route: Route; status: number; body: string } | null = null;
    const heldCheckReady = makeGate();

    await page.route('**/api/e9-workbench/runtime/check-backfill', async (route) => {
      if (holdCheckBackfill) {
        holdCheckBackfill = false;
        const resp = await route.fetch();
        const body = await resp.text();
        heldCheckRoute = { route, status: resp.status(), body };
        heldCheckReady.resolve();
        return;
      }
      await route.continue();
    });

    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });

    // Start fill -> hold check-backfill
    holdCheckBackfill = true;
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await heldCheckReady.promise;
    await expect(frame.getByRole('button', { name: '校验并回填中...' })).toBeVisible();

    // Trigger re-review while check-backfill is still in-flight
    await frame.locator('button[title="重新执行规则预审"]').click();
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });

    // Release delayed OLD check-backfill response ({ allowed: true })
    await heldCheckRoute!.route.fulfill({
      status: heldCheckRoute!.status,
      contentType: 'application/json',
      body: heldCheckRoute!.body,
    });

    // Old check-backfill MUST NOT write to WfForm or freeze the fill button
    const fillBtn = frame.getByRole('button', { name: '一键回填到泛微 OA' });
    await expect(fillBtn).toBeVisible({ timeout: 10000 });
    await expect(fillBtn).toBeEnabled();
    await expect(frame.getByRole('button', { name: '校验并回填中...' })).toHaveCount(0);
    expect((await env.getWfState(page)).writeCalls).toBe(0);

    // Second re-review + fill still works cleanly
    await frame.locator('button[title="重新执行规则预审"]').click();
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(frame.getByText(/已同步台账/)).toBeVisible({ timeout: 15000 });
    expect((await env.getWfState(page)).writeCalls).toBe(1);
  } finally {
    await env.close();
  }
});

test('R13 P1-3: same-bill re-review: delayed failure from record A retry MUST NOT pop failure toast over record B 已同步台账', async ({ page }) => {
  test.setTimeout(90_000);
  const env = await createR13Harness();
  try {
    let feedbackMode: 'fail_once' | 'hold_and_fail' | 'normal' = 'fail_once';
    let heldRetryRoute: Route | null = null;
    let ledgerBId = '';
    let retryId = '';
    let ledgerAId = '';

    await page.route('**/api/approval-agent/embed-ledger/*/feedback', async (route) => {
      // Bind each feedback to its actual ledger, even when two reviews share a timestamp.
      const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-2)!);
      if (feedbackMode === 'fail_once') {
        ledgerAId = id;
        feedbackMode = 'normal';
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'record A initial outage' }),
        });
        return;
      }
      if (feedbackMode === 'hold_and_fail') {
        feedbackMode = 'normal';
        heldRetryRoute = route;
        retryId = id;
        return;
      }
      ledgerBId = id;
      await route.continue();
    });

    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });
    await env.installNoticeObserver(frame);

    // Record A backfill succeeds on WfForm, ledger sync fails -> pending
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(frame.locator('[data-testid="e9-pending-ledger-sync"]')).toBeVisible({ timeout: 15000 });

    const pending = frame.getByTestId('e9-pending-ledger-sync');
    await expect(pending).toContainText('record A initial outage', { timeout: 15000 });
    expect(ledgerAId).toBeTruthy();
    expect(env.getLedgerRow(ledgerAId)?.externalId).toBe(BILL_X);
    await expect(pending).toContainText(ledgerAId);

    // Start retry on record A and hold its failure response
    feedbackMode = 'hold_and_fail';
    await frame.getByRole('button', { name: '重试同步台账' }).click();
    await expect.poll(() => retryId, {
      message: 'Retry must send feedback for ledger A before re-review',
      timeout: 15000,
    }).toBe(ledgerAId);

    // Re-review SAME bill X -> new record B
    await frame.locator('button[title="重新执行规则预审"]').click();
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });

    // Record A now shows inside historical pending list
    await expect(frame.locator('[data-testid="e9-historical-pending-syncs"]')).toBeVisible();

    // Adopt record B (overwrite existing remark from A)
    await frame.locator('#embed-opinion').fill(EDITED_OPINION_B);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(frame.getByRole('button', { name: '确认覆盖' })).toBeVisible({ timeout: 10000 });
    await env.clearCapturedNotices(frame);
    await frame.getByRole('button', { name: '确认覆盖' }).click();
    await expect(frame.getByText(/已同步台账/)).toBeVisible({ timeout: 15000 });

    expect(ledgerBId).toBeTruthy();
    expect(ledgerBId).not.toBe(ledgerAId);
    expect(env.getLedgerRow(ledgerBId)?.externalId).toBe(BILL_X);
    await expect(frame.getByRole('button', { name: '补录中...' })).toBeDisabled();

    // Now release record A's delayed retry failure!
    await env.clearCapturedNotices(frame);
    await heldRetryRoute!.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'record A delayed failure' }),
    });

    // Wait until record A's button is re-enabled from the failed retry
    await expect(frame.getByRole('button', { name: '补录此历史记录' })).toBeEnabled({ timeout: 10000 });

    // Assert NO failure toast popped over record B's synced banner!
    const lateNotices = await env.readCapturedNotices(frame);
    const hasFailureToast = lateNotices.some((n) => n.includes('record A delayed failure') || n.includes('暂未同步') || n.includes('失败'));
    expect(hasFailureToast).toBe(false);
    await expect(frame.getByText(/已同步台账/)).toBeVisible();
    expect(env.getLedgerRow(ledgerBId)?.feedbackAction).toBe('adopted_edited');
    // Record A stays visible & retryable inside historical list
    await expect(frame.locator('[data-testid="e9-historical-pending-syncs"]')).toContainText(ledgerAId);
  } finally {
    await env.close();
  }
});

test('R13 P2: historical backfill receipt verification MUST reject swapped adopted_direct vs adopted_edited classification', async ({ page }) => {
  test.setTimeout(90_000);
  const env = await createR13Harness();
  try {
    let feedbackMode: 'fail_once' | 'swap_action' | 'normal' = 'fail_once';
    let ledgerAId = '';
    let originalAction: unknown;

    await page.route('**/api/approval-agent/embed-ledger/*/feedback', async (route) => {
      const url = route.request().url();
      if (feedbackMode === 'fail_once') {
        ledgerAId = decodeURIComponent(new URL(url).pathname.split('/').at(-2)!);
        feedbackMode = 'normal';
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'initial failure for A' }),
        });
        return;
      }
      if (feedbackMode === 'swap_action' && ledgerAId && url.includes(encodeURIComponent(ledgerAId))) {
        const resp = await route.fetch();
        const json = (await resp.json()) as { entry?: Record<string, unknown> };
        if (json.entry) {
          // Deliberately swap classification from adopted_edited -> adopted_direct!
          originalAction = json.entry.feedbackAction;
          json.entry.feedbackAction = 'adopted_direct';
        }
        await route.fulfill({
          status: resp.status(),
          contentType: 'application/json',
          body: JSON.stringify(json),
        });
        return;
      }
      await route.continue();
    });

    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });

    // Edit opinion on record A so action MUST be adopted_edited
    const beforeReview = new Set(env.getLedgerRowsForBill(BILL_X).map(row => row.id));
    await frame.locator('#embed-opinion').fill(EDITED_OPINION_A);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(frame.locator('[data-testid="e9-pending-ledger-sync"]')).toBeVisible({ timeout: 15000 });
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toContainText('initial failure for A');
    expect(beforeReview.has(ledgerAId)).toBe(true);
    await expect(frame.getByRole('button', { name: '重试同步台账' })).toBeEnabled();
    const writesAfterA = (await env.getWfState(page)).writeCalls;
    expect(writesAfterA).toBe(1);

    // Re-review SAME bill X -> now viewing record B, record A is historical
    await frame.locator('button[title="重新执行规则预审"]').click();
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });
    const newReview = () => env.getLedgerRowsForBill(BILL_X).find(row => !beforeReview.has(row.id));
    await expect.poll(() => newReview()?.id, { timeout: 15000 }).toBeTruthy();
    const ledgerBId = newReview()!.id;
    expect(ledgerBId).not.toBe(ledgerAId);
    await expect(frame.locator('[data-testid="e9-historical-pending-syncs"]')).toContainText(ledgerAId);

    // Click historical backfill while proxy swaps feedbackAction to adopted_direct
    feedbackMode = 'swap_action';
    const retry = frame.getByRole('button', { name: '补录此历史记录' });
    await retry.click({ timeout: 15000 });
    await expect(retry).toBeEnabled({ timeout: 15000 });
    await expect.poll(() => originalAction).toBe('adopted_edited');

    // Receipt check MUST reject the swapped classification and keep A in historical pending list!
    await expect(frame.locator('[data-testid="e9-historical-pending-syncs"]')).toContainText(ledgerAId, { timeout: 10000 });
    await expect(frame.locator('[data-testid="e9-historical-pending-syncs"]')).toContainText(/采纳分类|回执/);
    // WfForm MUST NOT be rewritten during historical backfill retry
    expect((await env.getWfState(page)).writeCalls).toBe(writesAfterA);
  } finally {
    await env.close();
  }
});
