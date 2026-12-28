import { test, expect, type Page, type Frame, type Route } from '@playwright/test';
import express from 'express';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';
import { generateThinE9LoaderScript } from '../../server/connectors/e9LoaderContract';

const TEST_PWD = 'E9-R14-Browser-2026!';
const BILL_X = '90501';
const BILL_Y = '90502';
const OPINION_HOLD = '合同有变，暂缓付款';
const OPINION_OK = '已核对无误，同意继续流转';

interface MockBillState {
  requestId: string;
  title: string;
  pageAmount: string;
  restAmount: string;
  paymentType: string;
  nodeId: string;
  nodeType: string;
}

interface R14Harness {
  haflowOrigin: string;
  hostOrigin: string;
  instance: ReturnType<typeof createHAFlowApp>;
  ownerId: string;
  bills: Record<string, MockBillState>;
  switchBill: (page: Page, reqId: string) => Promise<void>;
  loginEmbed: (frame: Frame, email?: string) => Promise<void>;
  installNoticeObserver: (frame: Frame) => Promise<void>;
  readCapturedNotices: (frame: Frame) => Promise<Array<{ text: string; className: string }>>;
  clearCapturedNotices: (frame: Frame) => Promise<void>;
  getWfState: (page: Page) => Promise<{
    requestId: string;
    modelRemark: string;
    writeCalls: number;
    readCalls: number;
    overwriteCancels: number;
  }>;
  setDelayedReadback: (page: Page, enabled: boolean) => Promise<void>;
  waitForHeldReadback: (page: Page) => Promise<void>;
  releaseHeldReadback: (page: Page) => Promise<void>;
  getLedgerRow: (ledgerId: string) => ReturnType<ReturnType<typeof createHAFlowApp>['db']['getEmbedPreReviewLedgerById']>;
  getLedgerRowsForBill: (requestId: string) => ReturnType<ReturnType<typeof createHAFlowApp>['db']['listEmbedPreReviewLedger']>;
  getLatestLedgerId: (requestId: string) => string;
  close: () => Promise<void>;
}

async function createR14Harness(initialRemarks: Record<string, string> = {}): Promise<R14Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r14-e2e-'));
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
    dbPath: join(dir, 'r14-e2e.sqlite'),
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
      rules: [
        { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额阈值', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 50000 } },
      ],
    }),
  });
  const freezeRes = await fetch(`${haflowOrigin}/api/e9-workbench/batches/freeze`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      batchName: 'R14 E2E Batch',
      workflowIds: ['301'],
      grayScope: { workflowIds: ['301'], userIds: [owner.id, other.id] },
      confirmationNotes: 'r14-e2e',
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

  const remarkSeeds = {
    [BILL_X]: initialRemarks[BILL_X] ?? '',
    [BILL_Y]: initialRemarks[BILL_Y] ?? '',
  };

  hostApp.get('/e9-loader.js', (_req, res) => {
    res.type('application/javascript').send(thinLoader);
  });
  hostApp.get('/workflow-page', (_req, res) => {
    res.type('html').send(`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Mock E9 Host #301</title></head>
<body>
  <h2 id="bill-heading">Bill ${BILL_X}</h2>
  <textarea id="remark" name="remark"></textarea>
  <script>
    window.__BILLS__ = ${JSON.stringify(bills)};
    window.__ACTIVE_REQ_ID__ = '${BILL_X}';
    window.__MODEL_REMARKS__ = ${JSON.stringify(remarkSeeds)};
    window.__WRITE_CALLS__ = 0;
    window.__READ_CALLS__ = 0;
    window.__OVERWRITE_CANCELS__ = 0;
    window.__DELAY_READBACK__ = false;
    window.__READBACK_HELD__ = false;
    window.__HELD_RECEIPTS__ = [];
    // Track overwrite-cancel messages from iframe
    window.addEventListener('message', function (ev) {
      if (ev.data && ev.data.type === 'haflow:overwrite-cancel') {
        window.__OVERWRITE_CANCELS__ += 1;
      }
    });
    // Patch iframe postMessage interception via MessageEvent proxy on window.frames[0]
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
        if (fid === 'remark') {
          var v = window.__MODEL_REMARKS__[window.__ACTIVE_REQ_ID__] || '';
          // Simulate delayed WfForm model propagation on read-back after a write:
          // returns '' on first 3 reads after write, so loader sends receipt only after setTimeout(450ms) OR test releases gate!
          if (window.__DELAY_READBACK__ && window.__READBACK_REMAINING__ > 0) {
            window.__READBACK_REMAINING__ -= 1;
            window.__READBACK_HELD__ = true;
            return '';
          }
          return v;
        }
        return '';
      },
      changeFieldValue: function (fid, obj) {
        if (fid !== 'remark') return false;
        window.__WRITE_CALLS__ += 1;
        window.__MODEL_REMARKS__[window.__ACTIVE_REQ_ID__] = String(obj && obj.value != null ? obj.value : '');
        if (window.__DELAY_READBACK__) {
          window.__READBACK_REMAINING__ = 3; // hold on [0, 100, 250]ms reads, succeed on 450ms read!
          window.__READBACK_HELD__ = true;
        }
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
    window.__SET_DELAY_READBACK__ = function (flag) {
      window.__DELAY_READBACK__ = Boolean(flag);
      window.__READBACK_HELD__ = false;
      window.__READBACK_REMAINING__ = 0;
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
    bills,
    switchBill: async (page, reqId) => {
      await page.evaluate((id) => {
        (window as unknown as { __SWITCH_BILL__: (id: string) => void }).__SWITCH_BILL__(id);
      }, reqId);
    },
    loginEmbed: async (frame, email = owner.email) => {
      await frame.locator('#embed-id').fill(email);
      await frame.locator('#embed-pwd').fill(TEST_PWD);
      await frame.getByRole('button', { name: '登录并开始预审' }).click();
    },
    installNoticeObserver: async (frame) => {
      await frame.evaluate(() => {
        const w = window as unknown as {
          __R14_NOTICES__: Array<{ text: string; className: string }>;
          __R14_OBS__?: MutationObserver;
        };
        w.__R14_NOTICES__ = [];
        if (w.__R14_OBS__) w.__R14_OBS__.disconnect();
        const record = () => {
          document.querySelectorAll('[role="status"]').forEach((el) => {
            const text = (el.textContent || '').trim();
            const className = el.className || '';
            const last = w.__R14_NOTICES__[w.__R14_NOTICES__.length - 1];
            if (text && (!last || last.text !== text)) {
              w.__R14_NOTICES__.push({ text, className });
            }
          });
        };
        w.__R14_OBS__ = new MutationObserver(record);
        w.__R14_OBS__.observe(document.body, { childList: true, subtree: true, characterData: true });
        record();
      });
    },
    readCapturedNotices: async (frame) =>
      frame.evaluate(() => [...((window as unknown as { __R14_NOTICES__?: Array<{ text: string; className: string }> }).__R14_NOTICES__ || [])]),
    clearCapturedNotices: async (frame) => {
      await frame.evaluate(() => {
        (window as unknown as { __R14_NOTICES__: Array<{ text: string; className: string }> }).__R14_NOTICES__ = [];
      });
    },
    getWfState: async (page) =>
      page.evaluate(() => {
        const w = window as unknown as {
          __ACTIVE_REQ_ID__: string;
          __MODEL_REMARKS__: Record<string, string>;
          __WRITE_CALLS__: number;
          __READ_CALLS__: number;
          __OVERWRITE_CANCELS__: number;
        };
        return {
          requestId: w.__ACTIVE_REQ_ID__,
          modelRemark: w.__MODEL_REMARKS__[w.__ACTIVE_REQ_ID__] || '',
          writeCalls: w.__WRITE_CALLS__,
          readCalls: w.__READ_CALLS__,
          overwriteCancels: w.__OVERWRITE_CANCELS__,
        };
      }),
    setDelayedReadback: async (page, enabled) => {
      await page.evaluate((f) => {
        (window as unknown as { __SET_DELAY_READBACK__: (flag: boolean) => void }).__SET_DELAY_READBACK__(f);
      }, enabled);
    },
    waitForHeldReadback: async (page) => {
      await page.waitForFunction(() => Boolean((window as unknown as { __READBACK_HELD__?: boolean }).__READBACK_HELD__));
    },
    releaseHeldReadback: async (page) => {
      await page.evaluate(() => {
        (window as unknown as { __READBACK_REMAINING__: number }).__READBACK_REMAINING__ = 0;
      });
    },
    getLedgerRow: (ledgerId) => instance.db.getEmbedPreReviewLedgerById(ledgerId),
    getLedgerRowsForBill,
    getLatestLedgerId: (requestId) => getLedgerRowsForBill(requestId)[0]?.id || '',
    close: async () => {
      await new Promise<void>((r) => hostServer.close(() => r()));
      await new Promise<void>((r) => haflowServer.close(() => r()));
      instance.db.close();
      rmSync(dir, { recursive: true, force: true });
      if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
      else process.env.DEMO_USER_PASSWORD = prevPwd;
      if (prevHosts === undefined) delete process.env.WEAVER_OA_ALLOWED_HOSTS;
      else process.env.WEAVER_OA_ALLOWED_HOSTS = prevHosts;
    },
  };
}

async function openEmbedFrame(page: Page, env: R14Harness): Promise<Frame> {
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

test('R14 P1-A: overwrite fill with delayed WfForm read-back followed by immediate re-review MUST still record original ledger A without disturbing B', async ({ page }) => {
  test.setTimeout(60_000);
  const env = await createR14Harness({ [BILL_X]: '旧意见草稿' });
  try {
    let feedbackCallsForA = 0;
    let ledgerAId = '';

    await page.route('**/api/approval-agent/embed-ledger/*/feedback', async (route) => {
      if (ledgerAId && route.request().url().includes(encodeURIComponent(ledgerAId))) {
        feedbackCallsForA += 1;
      }
      await route.continue();
    });

    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });
    ledgerAId = env.getLatestLedgerId(BILL_X);
    expect(ledgerAId).not.toBe('');

    // Enable delayed WfForm read-back (first 3 retries return '', 450ms retry succeeds!)
    await env.setDelayedReadback(page, true);

    // Edit opinion to exact user-reported scenario and confirm overwrite
    await frame.locator('#embed-opinion').fill(OPINION_HOLD);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(frame.getByRole('button', { name: '确认覆盖' })).toBeVisible({ timeout: 10000 });
    await frame.getByRole('button', { name: '确认覆盖' }).click();

    // As soon as WfForm.changeFieldValue wrote & read-back is delayed, trigger re-review immediately!
    await env.waitForHeldReadback(page);
    await frame.locator('button[title="重新执行规则预审"]').click();

    // New review B loads cleanly on screen
    await expect.poll(() => env.getLatestLedgerId(BILL_X), { timeout: 15000 }).not.toBe(ledgerAId);
    const ledgerBId = env.getLatestLedgerId(BILL_X);
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });

    // Wait for delayed valid receipt from loader (450ms retry) -> feedback POST MUST fire & persist into ledger A!
    await expect.poll(() => env.getLedgerRow(ledgerAId)?.feedbackAction, { timeout: 10000 }).toBe('adopted_edited');
    expect(feedbackCallsForA).toBe(1);
    const rowA = env.getLedgerRow(ledgerAId);
    expect(rowA?.finalOpinion).toBe(OPINION_HOLD);
    expect(rowA?.adoptedAttemptId).toBeTruthy();

    // Record B stays completely clean & WfForm holds exact opinion A
    expect(env.getLedgerRow(ledgerBId)?.feedbackAction ?? null).toBeNull();
    expect((await env.getWfState(page)).modelRemark).toBe(OPINION_HOLD);
    expect((await env.getWfState(page)).writeCalls).toBe(1);
  } finally {
    await env.close();
  }
});

test('R14 P1-B: delayed WfForm read-back after re-review when feedback POST fails 503 MUST expose historical backfill entry and recover cleanly', async ({ page }) => {
  test.setTimeout(60_000);
  const env = await createR14Harness({ [BILL_X]: '初始签批' });
  try {
    let failFirstAFeedback = true;
    let ledgerAId = '';

    await page.route('**/api/approval-agent/embed-ledger/*/feedback', async (route) => {
      if (failFirstAFeedback && ledgerAId && route.request().url().includes(encodeURIComponent(ledgerAId))) {
        failFirstAFeedback = false;
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'simulated outage after late receipt' }),
        });
        return;
      }
      await route.continue();
    });

    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });
    ledgerAId = env.getLatestLedgerId(BILL_X);

    await env.setDelayedReadback(page, true);
    await frame.locator('#embed-opinion').fill(OPINION_HOLD);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(frame.getByRole('button', { name: '确认覆盖' })).toBeVisible({ timeout: 10000 });
    await frame.getByRole('button', { name: '确认覆盖' }).click();

    await env.waitForHeldReadback(page);
    await frame.locator('button[title="重新执行规则预审"]').click();

    // Even after re-review loads B, delayed receipt for A registers and shows retryable historical backfill!
    await expect.poll(() => env.getLatestLedgerId(BILL_X), { timeout: 15000 }).not.toBe(ledgerAId);
    const ledgerBId = env.getLatestLedgerId(BILL_X);
    await expect(frame.locator('[data-testid="e9-historical-pending-syncs"]')).toContainText(ledgerAId, { timeout: 10000 });

    // Recover A via historical backfill button (no duplicate WfForm write!)
    await frame.getByRole('button', { name: '补录此历史记录' }).click();
    await expect(frame.locator('[data-testid="e9-historical-pending-syncs"]')).toHaveCount(0, { timeout: 10000 });
    expect(env.getLedgerRow(ledgerAId)?.feedbackAction).toBe('adopted_edited');
    expect(env.getLedgerRow(ledgerAId)?.finalOpinion).toBe(OPINION_HOLD);
    expect(env.getLedgerRow(ledgerBId)?.feedbackAction ?? null).toBeNull();
    expect((await env.getWfState(page)).writeCalls).toBe(1);
  } finally {
    await env.close();
  }
});

test('R14 P1-C: valid WfForm receipt arriving AFTER bill switch records X cleanly, while receipt arriving AFTER logout is strictly discarded', async ({ page }) => {
  test.setTimeout(60_000);
  const env = await createR14Harness();
  try {
    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });
    const ledgerXId = env.getLatestLedgerId(BILL_X);

    // Intercept the host-side postMessage listener to capture exact dispatched attempt payloads
    await page.evaluate(() => {
      const w = window as unknown as {
        __HOLD_RECEIPT_POST__: boolean;
        __CAPTURED_FILL_REQS__: Array<{ correlationId: string; payload: Record<string, unknown> }>;
      };
      w.__HOLD_RECEIPT_POST__ = false;
      w.__CAPTURED_FILL_REQS__ = [];
      window.addEventListener('message', (ev) => {
        if (ev.data && ev.data.type === 'haflow:fill-opinion-request' && ev.data.protocolVersion === '2.0') {
          w.__CAPTURED_FILL_REQS__.push({
            correlationId: String(ev.data.correlationId || ''),
            payload: ev.data.payload || {},
          });
        }
      });
    });

    // 1. Dispatch fill on X while WfForm read-back is delayed, switch immediately to Y, then deliver X's verified receipt
    await env.setDelayedReadback(page, true);
    await frame.locator('#embed-opinion').fill(OPINION_HOLD);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await env.waitForHeldReadback(page);
    const reqX = await page.evaluate(() => {
      const arr = (window as unknown as { __CAPTURED_FILL_REQS__: Array<{ correlationId: string; payload: Record<string, unknown> }> }).__CAPTURED_FILL_REQS__;
      return arr[arr.length - 1];
    });
    expect(reqX?.payload?.attemptId).toBeTruthy();

    await env.switchBill(page, BILL_Y);
    await expect(frame.getByText(`#${BILL_Y}`).first()).toBeVisible({ timeout: 15000 });
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });

    // Deliver X's valid verified receipt after iframe has switched to Y (simulating in-flight message race)
    await page.evaluate(
      ([req, targetOrigin]) => {
        const iframe = document.querySelector('iframe')!;
        iframe.contentWindow!.postMessage(
          {
            type: 'haflow:fill-opinion-result',
            protocolVersion: '2.0',
            correlationId: req.correlationId,
            payload: {
              ok: true,
              verifiedReadBack: true,
              method: 'WfForm.changeFieldValue',
              attemptId: req.payload.attemptId,
              ledgerId: req.payload.ledgerId,
              requestId: req.payload.requestId,
              workflowId: req.payload.workflowId,
              formId: req.payload.formId,
              nodeId: req.payload.nodeId,
              remarkFieldId: req.payload.remarkFieldId,
              opinionHash: req.payload.opinionHash,
            },
          },
          targetOrigin
        );
      },
      [reqX, env.haflowOrigin] as const
    );

    await expect.poll(() => env.getLedgerRow(ledgerXId)?.feedbackAction, { timeout: 10000 }).toBe('adopted_edited');
    expect(env.getLedgerRow(ledgerXId)?.finalOpinion).toBe(OPINION_HOLD);
    const ledgerYId = env.getLatestLedgerId(BILL_Y);
    expect(env.getLedgerRow(ledgerYId)?.feedbackAction ?? null).toBeNull();

    // 2. Dispatch fill on Y with delayed read-back -> LOGOUT + re-login -> deliver Y's old valid receipt -> MUST be discarded!
    await env.setDelayedReadback(page, true);
    await frame.locator('#embed-opinion').fill(OPINION_OK);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await env.waitForHeldReadback(page);
    const reqY = await page.evaluate(() => {
      const arr = (window as unknown as { __CAPTURED_FILL_REQS__: Array<{ correlationId: string; payload: Record<string, unknown> }> }).__CAPTURED_FILL_REQS__;
      return arr[arr.length - 1];
    });
    expect(reqY?.payload?.attemptId).toBeTruthy();

    await frame.locator(`button[title^="退出登录"]`).click();
    await expect(frame.locator('#embed-id')).toBeVisible({ timeout: 10000 });
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });

    // Deliver old session's valid verified receipt after re-login -> MUST be rejected!
    await page.evaluate(
      ([req, targetOrigin]) => {
        const iframe = document.querySelector('iframe')!;
        iframe.contentWindow!.postMessage(
          {
            type: 'haflow:fill-opinion-result',
            protocolVersion: '2.0',
            correlationId: req.correlationId,
            payload: {
              ok: true,
              verifiedReadBack: true,
              method: 'WfForm.changeFieldValue',
              attemptId: req.payload.attemptId,
              ledgerId: req.payload.ledgerId,
              requestId: req.payload.requestId,
              workflowId: req.payload.workflowId,
              formId: req.payload.formId,
              nodeId: req.payload.nodeId,
              remarkFieldId: req.payload.remarkFieldId,
              opinionHash: req.payload.opinionHash,
            },
          },
          targetOrigin
        );
      },
      [reqY, env.haflowOrigin] as const
    );
    await frame.evaluate(() => new Promise((r) => setTimeout(r, 600)));
    expect(env.getLedgerRow(ledgerYId)?.feedbackAction ?? null).toBeNull();
  } finally {
    await env.close();
  }
});

test('R14 P2: late Ignore failure (HTTP 409 / HTTP 200 {} / network abort) after adoption success MUST NOT overwrite adoption success toast', async ({ page }) => {
  test.setTimeout(90_000);
  const env = await createR14Harness();
  try {
    for (const mode of ['http_409', 'empty_json_200', 'network_abort'] as const) {
      let holdNextIgnore = false;
      let heldIgnoreRoute: Route | null = null;
      const heldIgnoreReady = makeGate();

      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await page.route('**/api/approval-agent/embed-ledger/*/feedback', async (route) => {
        const body = JSON.parse(route.request().postData() || '{}') as { action?: string };
        if (holdNextIgnore && body.action === 'ignored') {
          holdNextIgnore = false;
          heldIgnoreRoute = route;
          heldIgnoreReady.resolve();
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
      const ledgerId = env.getLatestLedgerId(BILL_X);
      await env.installNoticeObserver(frame);

      // Clear remark before loop run
      await page.evaluate((rid) => {
        (window as unknown as { __MODEL_REMARKS__: Record<string, string> }).__MODEL_REMARKS__[rid] = '';
      }, BILL_X);

      // 1. Click Ignore and hold the network request
      holdNextIgnore = true;
      await frame.getByRole('button', { name: '忽略', exact: true }).click();
      await heldIgnoreReady.promise;

      // 2. Complete adoption & ledger sync cleanly
      await frame.locator('#embed-opinion').fill(OPINION_OK);
      await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
      await expect(frame.getByText(/已同步台账/)).toBeVisible({ timeout: 15000 });
      expect(env.getLedgerRow(ledgerId)?.feedbackAction).toBe('adopted_edited');

      // 3. Clear captured notices, then release delayed Ignore failure!
      await env.clearCapturedNotices(frame);
      if (mode === 'http_409') {
        await heldIgnoreRoute!.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({ code: 'ALREADY_ADOPTED', error: '该预审记录已采纳，无法改为忽略' }),
        });
      } else if (mode === 'empty_json_200') {
        await heldIgnoreRoute!.fulfill({
          status: 200,
          contentType: 'application/json',
          body: '{}',
        });
      } else {
        await heldIgnoreRoute!.abort('failed');
      }

      // Let the rejected/malformed fetch settle on the page by verifying DB stayed intact after microtask flush
      await frame.evaluate(() => new Promise((r) => setTimeout(r, 400)));

      const noticesAfter = await env.readCapturedNotices(frame);
      const polluted = noticesAfter.some(
        (n) =>
          n.text.includes('忽略') ||
          n.text.includes('回执校验失败') ||
          n.text.includes('Failed to fetch') ||
          n.text.includes('无法') ||
          n.className.includes('FFFBEB')
      );
      expect(polluted, `mode=${mode} unexpected notices: ${JSON.stringify(noticesAfter)}`).toBe(false);
      await expect(frame.getByText(/已同步台账/)).toBeVisible();
      expect(env.getLedgerRow(ledgerId)?.feedbackAction).toBe('adopted_edited');

      // Clean logout before next iteration
      await frame.locator(`button[title^="退出登录"]`).click();
      await expect(frame.locator('#embed-id')).toBeVisible({ timeout: 10000 });
    }
  } finally {
    await env.close();
  }
});
