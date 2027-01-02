import { confirmFixtureAmount } from '../helpers/e9ConfirmFixture.ts';
import { test, expect, type Page, type Frame } from '@playwright/test';
import { fetchExpectedConfigurations, fetchExpectedRevision } from '../helpers/e9RevisionHelper.ts';
import express from 'express';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';
import { generateThinE9LoaderScript } from '../../server/connectors/e9LoaderContract';

const TEST_PWD = 'E9-R16-Browser-2026!';
const BILL_X = '90701';
const OPINION_AGREE = '同意';
const OPINION_HOLD = '合同有变，暂缓付款';

interface MockBillState {
  requestId: string;
  title: string;
  pageAmount: string;
  restAmount: string;
  paymentType: string;
  nodeId: string;
  nodeType: string;
}

interface R16Harness {
  haflowOrigin: string;
  hostOrigin: string;
  loginEmbed: (frame: Frame) => Promise<void>;
  installNoticeObserver: (frame: Frame) => Promise<void>;
  readCapturedNotices: (frame: Frame) => Promise<Array<{ text: string; className: string }>>;
  getHostState: (page: Page) => Promise<{
    writeCalls: number;
    readCalls: number;
    modelRemarks: Record<string, string>;
  }>;
  setHoldReceipts: (frame: Frame, enabled: boolean) => Promise<void>;
  getHeldReceipts: (frame: Frame) => Promise<Array<Record<string, unknown>>>;
  releaseHeldReceiptByIndex: (frame: Frame, idx: number) => Promise<void>;
  setDelayedReadBackIdentityDrop: (page: Page, drop: { userId?: boolean; isBill?: boolean } | null) => Promise<void>;
  getLedgerRow: (ledgerId: string) => ReturnType<ReturnType<typeof createHAFlowApp>['db']['getEmbedPreReviewLedgerById']>;
  getLatestLedgerId: (requestId: string) => string;
  close: () => Promise<void>;
}

async function createR16Harness(initialRemarks: Record<string, string> = {}): Promise<R16Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r16-e2e-'));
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
      const b = bills[BILL_X];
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
    dbPath: join(dir, 'r16-e2e.sqlite'),
    enabledPacks: 'e9-lite',
    embedAllowedOrigins: hostOrigin,
    checkStaticAssets: false,
    fetchImpl: mockE9Fetch,
  });

  const users = instance.db.getUsers();
  const owner = users.find((u) => u.email === 'shen.mz@xinghai.cn')!;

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
      batchName: 'R16 E2E Batch',
      workflowIds: ['301'],
      expectedConfigurations: await fetchExpectedConfigurations(haflowOrigin, ['301'], authHeaders),
      grayScope: { workflowIds: ['301'], userIds: [owner.id] },
      confirmationNotes: 'r16-e2e',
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

  const remarkSeeds = { [BILL_X]: initialRemarks[BILL_X] ?? '' };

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
    window.__DROP_IDENTITY__ = null;
    window.__DROP_ARMED__ = false;
    window.__PENDING_REMARK_X__ = null;
    window.__READBACK_REMAINING__ = 0;

    window.WfForm = {
      getBaseInfo: function () {
        var b = window.__BILLS__[window.__ACTIVE_REQ_ID__];
        var drop = window.__DROP_ARMED__ ? window.__DROP_IDENTITY__ : null;
        return {
          requestid: b.requestId,
          workflowid: '301',
          nodeid: b.nodeId,
          formid: '-301',
          isbill: drop && drop.isBill ? '' : '1',
          currentuserid: drop && drop.userId ? '' : '101',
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
          if (window.__DROP_IDENTITY__ && window.__READBACK_REMAINING__ > 0) {
            window.__READBACK_REMAINING__ -= 1;
            if (window.__READBACK_REMAINING__ === 0) {
              window.__DROP_ARMED__ = true;
              if (window.__PENDING_REMARK_X__ !== null) {
                window.__MODEL_REMARKS__['${BILL_X}'] = window.__PENDING_REMARK_X__;
                window.__PENDING_REMARK_X__ = null;
              }
            }
            return '';
          }
          return window.__MODEL_REMARKS__[window.__ACTIVE_REQ_ID__] || '';
        }
        return '';
      },
      changeFieldValue: function (fid, obj) {
        if (fid !== 'remark') return false;
        window.__WRITE_CALLS__ += 1;
        var nextVal = String(obj && obj.value != null ? obj.value : '');
        if (window.__DROP_IDENTITY__) {
          window.__PENDING_REMARK_X__ = nextVal;
          window.__READBACK_REMAINING__ = 2;
        } else {
          window.__MODEL_REMARKS__[window.__ACTIVE_REQ_ID__] = nextVal;
        }
        return true;
      }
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
    loginEmbed: async (frame) => {
      await frame.locator('#embed-id').fill(owner.email);
      await frame.locator('#embed-pwd').fill(TEST_PWD);
      await frame.getByRole('button', { name: '登录并开始预审' }).click();
    },
    installNoticeObserver: async (frame) => {
      await frame.evaluate(() => {
        const w = window as unknown as {
          __R16_NOTICES__: Array<{ text: string; className: string }>;
          __R16_OBS__?: MutationObserver;
        };
        w.__R16_NOTICES__ = [];
        if (w.__R16_OBS__) w.__R16_OBS__.disconnect();
        const record = () => {
          document.querySelectorAll('[role="status"]').forEach((el) => {
            const text = (el.textContent || '').trim();
            const className = el.className || '';
            const last = w.__R16_NOTICES__[w.__R16_NOTICES__.length - 1];
            if (text && (!last || last.text !== text)) {
              w.__R16_NOTICES__.push({ text, className });
            }
          });
        };
        w.__R16_OBS__ = new MutationObserver(record);
        w.__R16_OBS__.observe(document.body, { childList: true, subtree: true, characterData: true });
        record();
      });
    },
    readCapturedNotices: async (frame) =>
      frame.evaluate(() => (window as unknown as { __R16_NOTICES__: Array<{ text: string; className: string }> }).__R16_NOTICES__ || []),
    getHostState: async (page) =>
      page.evaluate(() => {
        const w = window as unknown as {
          __WRITE_CALLS__: number;
          __READ_CALLS__: number;
          __MODEL_REMARKS__: Record<string, string>;
        };
        return {
          writeCalls: w.__WRITE_CALLS__,
          readCalls: w.__READ_CALLS__,
          modelRemarks: w.__MODEL_REMARKS__,
        };
      }),
    setHoldReceipts: async (frame, enabled) => {
      await frame.evaluate((flag) => {
        (window as unknown as { __R16_HOLD__: boolean }).__R16_HOLD__ = flag;
      }, enabled);
    },
    getHeldReceipts: async (frame) =>
      frame.evaluate(() => (window as unknown as { __R16_ALL_RESULTS__?: Array<Record<string, unknown>> }).__R16_ALL_RESULTS__ || []),
    releaseHeldReceiptByIndex: async (frame, idx) => {
      await frame.evaluate((i) => {
        (window as unknown as { __R16_RELEASE__?: (index: number) => void }).__R16_RELEASE__?.(i);
      }, idx);
    },
    setDelayedReadBackIdentityDrop: async (page, drop) => {
      await page.evaluate((cfg) => {
        const w = window as unknown as {
          __DROP_IDENTITY__: { userId?: boolean; isBill?: boolean } | null;
          __DROP_ARMED__: boolean;
        };
        w.__DROP_IDENTITY__ = cfg;
        w.__DROP_ARMED__ = false;
      }, drop);
    },
    getLedgerRow: (ledgerId) => instance.db.getEmbedPreReviewLedgerById(ledgerId),
    getLatestLedgerId: (requestId) => getLedgerRowsForBill(requestId)[0]?.id || '',
    close: async () => {
      (hostServer as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
      (haflowServer as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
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

async function openEmbedFrame(page: Page, env: R16Harness): Promise<Frame> {
  await page.addInitScript(() => {
    if (window.self === window.top) return;
    const w = window as unknown as {
      __R16_HOLD__: boolean;
      __R16_HELD__: Array<{ data: unknown; origin: string; source: MessageEventSource | null }>;
      __R16_ALL_RESULTS__: Array<Record<string, unknown>>;
      __R16_ALLOW_REPLAY__: boolean;
      __R16_RELEASE__: (idx: number) => void;
    };
    w.__R16_HOLD__ = false;
    w.__R16_HELD__ = [];
    w.__R16_ALL_RESULTS__ = [];
    w.__R16_ALLOW_REPLAY__ = false;
    w.__R16_RELEASE__ = (idx: number) => {
      const item = w.__R16_HELD__[idx];
      if (!item) return;
      w.__R16_HELD__[idx] = null as unknown as { data: unknown; origin: string; source: MessageEventSource | null };
      w.__R16_ALLOW_REPLAY__ = true;
      try {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: item.data,
            origin: item.origin,
            source: item.source,
          })
        );
      } finally {
        w.__R16_ALLOW_REPLAY__ = false;
      }
    };
    window.addEventListener(
      'message',
      (ev: MessageEvent) => {
        if (w.__R16_ALLOW_REPLAY__) return;
        const d = ev.data as { type?: string; payload?: Record<string, unknown> } | null;
        if (d && d.type === 'haflow:fill-opinion-result' && d.payload) {
          w.__R16_ALL_RESULTS__.push(d.payload);
          if (w.__R16_HOLD__) {
            w.__R16_HELD__.push({ data: d, origin: ev.origin, source: ev.source });
            ev.stopImmediatePropagation();
          }
        }
      },
      true
    );
  });
  await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await page.route('https://fonts.gstatic.com/**', (r) => r.fulfill({ status: 200, contentType: 'font/woff2', body: '' }));
  await page.goto(`${env.hostOrigin}/workflow-page?requestid=${BILL_X}&workflowid=301`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('iframe')).toBeVisible({ timeout: 15000 });
  const frameHandle = await page.locator('iframe').elementHandle();
  const frame = await frameHandle!.contentFrame();
  expect(frame).not.toBeNull();
  return frame!;
}

test('R16 P1-A: 同意 (delayed) -> 暂缓付款 (synced) -> 同意 dispatches fresh write and updates both E9 and ledger', async ({ page }) => {
  test.setTimeout(60_000);
  const env = await createR16Harness({ [BILL_X]: '' });
  try {
    let feedbackCalls = 0;
    await page.route('**/api/approval-agent/embed-ledger/*/feedback', async (route) => {
      feedbackCalls += 1;
      await route.continue();
    });

    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });
    await env.installNoticeObserver(frame);

    const ledgerId = env.getLatestLedgerId(BILL_X);
    expect(ledgerId).toBeTruthy();

    const draftInput = frame.locator('textarea').first();
    const fillBtn = frame.getByRole('button', { name: '一键回填到泛微 OA' });

    // v1: fill "同意" with receipt held inside iframe
    await env.setHoldReceipts(frame, true);
    await draftInput.fill(OPINION_AGREE);
    await fillBtn.click();
    await expect.poll(async () => (await env.getHeldReceipts(frame)).length, { timeout: 5000 }).toBe(1);
    const v1AttemptId = String((await env.getHeldReceipts(frame))[0].attemptId || '');
    expect(v1AttemptId).toBeTruthy();

    // Wait for 5s foreground timeout to unlock the button
    await expect(fillBtn).toBeEnabled({ timeout: 8000 });
    expect((await env.getHostState(page)).writeCalls).toBe(1);
    expect(env.getLedgerRow(ledgerId)?.feedbackAction).toBeNull();

    // v2: switch to "暂缓付款", allow receipts through, confirm overwrite, verify E9 + ledger
    await env.setHoldReceipts(frame, false);
    await draftInput.fill(OPINION_HOLD);
    await fillBtn.click();
    await expect(frame.getByRole('button', { name: '确认覆盖' })).toBeVisible({ timeout: 8000 });
    await frame.getByRole('button', { name: '确认覆盖' }).click();

    await expect.poll(async () => env.getLedgerRow(ledgerId)?.finalOpinion, { timeout: 8000 }).toBe(OPINION_HOLD);
    expect((await env.getHostState(page)).modelRemarks[BILL_X]).toBe(OPINION_HOLD);
    expect((await env.getHostState(page)).writeCalls).toBe(2);
    expect(feedbackCalls).toBe(1);

    // v3: switch BACK to "同意" while v1 receipt is STILL inside 30s TTL => MUST dispatch fresh write!
    await draftInput.fill(OPINION_AGREE);
    await fillBtn.click();
    await expect(frame.getByRole('button', { name: '确认覆盖' })).toBeVisible({ timeout: 8000 });
    await frame.getByRole('button', { name: '确认覆盖' }).click();

    await expect.poll(async () => env.getLedgerRow(ledgerId)?.finalOpinion, { timeout: 8000 }).toBe(OPINION_AGREE);
    expect((await env.getHostState(page)).modelRemarks[BILL_X]).toBe(OPINION_AGREE);
    expect((await env.getHostState(page)).writeCalls).toBe(3);
    expect(feedbackCalls).toBe(2);

    const allResults = await env.getHeldReceipts(frame);
    const v3AttemptId = String(allResults[allResults.length - 1]?.attemptId || '');
    expect(v3AttemptId).toBeTruthy();
    expect(v3AttemptId).not.toBe(v1AttemptId);

    // Now release the old late v1 receipt: must NOT regress ledger or emit extra feedback POST
    await env.releaseHeldReceiptByIndex(frame, 0);
    await page.waitForTimeout(800);
    expect(feedbackCalls).toBe(2);
    expect(env.getLedgerRow(ledgerId)?.finalOpinion).toBe(OPINION_AGREE);
    expect((await env.getHostState(page)).modelRemarks[BILL_X]).toBe(OPINION_AGREE);
  } finally {
    await env.close();
  }
});

test('R16 P1-B: identity disappearing (userId/isBill -> empty) during delayed read-back rejects with READBACK_CONTEXT_CHANGED', async ({ page }) => {
  test.setTimeout(60_000);
  const env = await createR16Harness({ [BILL_X]: '' });
  try {
    let feedbackCalls = 0;
    await page.route('**/api/approval-agent/embed-ledger/*/feedback', async (route) => {
      feedbackCalls += 1;
      await route.continue();
    });

    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });
    const ledgerId = env.getLatestLedgerId(BILL_X);
    expect(ledgerId).toBeTruthy();

    await env.setDelayedReadBackIdentityDrop(page, { userId: true, isBill: true });
    await frame.locator('textarea').first().fill(OPINION_AGREE);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();

    await expect.poll(async () => (await env.getHeldReceipts(frame)).length, { timeout: 8000 }).toBe(1);
    const receipt = (await env.getHeldReceipts(frame))[0];
    expect(receipt.ok).toBe(false);
    expect(receipt.verifiedReadBack).toBe(false);
    expect(receipt.code).toBe('READBACK_CONTEXT_CHANGED');

    await page.waitForTimeout(600);
    expect(feedbackCalls).toBe(0);
    expect(env.getLedgerRow(ledgerId)?.feedbackAction).toBeNull();
  } finally {
    await env.close();
  }
});

test('R16 P2: retrying same opinion near 30s TTL unlocks the fill button when GC expires', async ({ page }) => {
  test.setTimeout(60_000);
  const env = await createR16Harness({ [BILL_X]: '' });
  try {
    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });
    await env.installNoticeObserver(frame);

    const draftInput = frame.locator('textarea').first();
    const fillBtn = frame.getByRole('button', { name: '一键回填到泛微 OA' });

    await env.setHoldReceipts(frame, true);
    await draftInput.fill(OPINION_AGREE);
    await fillBtn.click();
    await expect.poll(async () => (await env.getHeldReceipts(frame)).length, { timeout: 5000 }).toBe(1);

    // Wait for initial 5s timeout to unlock
    await expect(fillBtn).toBeEnabled({ timeout: 8000 });
    // Advance close to the 30s GC boundary (total ~26s since initial dispatch)
    await page.waitForTimeout(21_000);

    // Retry the exact same opinion near 26s -> re-attaches existing attempt until 30s GC fires
    await fillBtn.click();
    await expect.poll(async () => (await env.getHostState(page)).writeCalls, { timeout: 1000 }).toBe(1);

    // Button MUST unlock cleanly when the 30s GC timer expires (~4s later), never stay stuck disabled
    await expect(fillBtn).toBeEnabled({ timeout: 7_000 });
    const notices = await env.readCapturedNotices(frame);
    expect(notices.some((n) => n.text.includes('未在限定时间内收到宿主 WfForm 权威回读回执'))).toBe(true);
  } finally {
    await env.close();
  }
});
