import { confirmFixtureAmount } from '../helpers/e9ConfirmFixture.ts';
import { test, expect, type Page, type Frame } from '@playwright/test';
import { fetchExpectedConfigurations, fetchExpectedRevision } from '../helpers/e9RevisionHelper.ts';
import express from 'express';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';
import { generateThinE9LoaderScript } from '../../server/connectors/e9LoaderContract';

const TEST_PWD = 'E9-R15-Browser-2026!';
const BILL_X = '90601';
const BILL_Y = '90602';
const OPINION_AGREE = '同意';
const OPINION_HOLD = '合同有变，暂缓付款';
const OPINION_TWO = '已初步核对，待补附件';

interface MockBillState {
  requestId: string;
  title: string;
  pageAmount: string;
  restAmount: string;
  paymentType: string;
  nodeId: string;
  nodeType: string;
}

interface R15Harness {
  haflowOrigin: string;
  hostOrigin: string;
  instance: ReturnType<typeof createHAFlowApp>;
  ownerId: string;
  switchBill: (page: Page, reqId: string) => Promise<void>;
  loginEmbed: (frame: Frame) => Promise<void>;
  installNoticeObserver: (frame: Frame) => Promise<void>;
  readCapturedNotices: (frame: Frame) => Promise<Array<{ text: string; className: string }>>;
  getHostState: (page: Page) => Promise<{
    requestId: string;
    writeCalls: number;
    readCalls: number;
    overwriteCancels: number;
    heldReceiptCount: number;
    lastFillResults: Array<Record<string, unknown>>;
    modelRemarks: Record<string, string>;
  }>;
  setHoldReceipts: (frame: Frame, enabled: boolean) => Promise<void>;
  getHeldReceipts: (frame: Frame) => Promise<Array<Record<string, unknown>>>;
  releaseHeldReceiptByIndex: (frame: Frame, idx: number) => Promise<void>;
  setDelayedModelWrite: (page: Page, enabled: boolean) => Promise<void>;
  getLedgerRow: (ledgerId: string) => ReturnType<ReturnType<typeof createHAFlowApp>['db']['getEmbedPreReviewLedgerById']>;
  getLedgerRowsForBill: (requestId: string) => ReturnType<ReturnType<typeof createHAFlowApp>['db']['listEmbedPreReviewLedger']>;
  getLatestLedgerId: (requestId: string) => string;
  close: () => Promise<void>;
}

async function createR15Harness(initialRemarks: Record<string, string> = {}): Promise<R15Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r15-e2e-'));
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
    dbPath: join(dir, 'r15-e2e.sqlite'),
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
      batchName: 'R15 E2E Batch',
      workflowIds: ['301'],
      expectedConfigurations: await fetchExpectedConfigurations(haflowOrigin, ['301'], authHeaders),
      grayScope: { workflowIds: ['301'], userIds: [owner.id, other.id] },
      confirmationNotes: 'r15-e2e',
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
    window.__DELAY_MODEL_WRITE__ = false;

    window.addEventListener('message', function (ev) {
      if (ev.data && ev.data.type === 'haflow:overwrite-cancel') {
        window.__OVERWRITE_CANCELS__ += 1;
      }
    });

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
          if (window.__DELAY_MODEL_WRITE__ && window.__ACTIVE_REQ_ID__ === '${BILL_X}' && window.__READBACK_REMAINING__ > 0) {
            window.__READBACK_REMAINING__ -= 1;
            if (window.__READBACK_REMAINING__ === 0 && window.__PENDING_REMARK_X__ !== null) {
              window.__MODEL_REMARKS__['${BILL_X}'] = window.__PENDING_REMARK_X__;
              window.__PENDING_REMARK_X__ = null;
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
        if (window.__DELAY_MODEL_WRITE__ && window.__ACTIVE_REQ_ID__ === '${BILL_X}') {
          // Simulate propagation lag: Bill X model remark stays empty on first read-back polls, then propagates
          window.__PENDING_REMARK_X__ = nextVal;
          window.__READBACK_REMAINING__ = 2;
        } else {
          window.__MODEL_REMARKS__[window.__ACTIVE_REQ_ID__] = nextVal;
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
    switchBill: async (page, reqId) => {
      await page.evaluate((id) => {
        (window as unknown as { __SWITCH_BILL__: (id: string) => void }).__SWITCH_BILL__(id);
      }, reqId);
    },
    loginEmbed: async (frame) => {
      await frame.locator('#embed-id').fill(owner.email);
      await frame.locator('#embed-pwd').fill(TEST_PWD);
      await frame.getByRole('button', { name: '登录并开始预审' }).click();
    },
    installNoticeObserver: async (frame) => {
      await frame.evaluate(() => {
        const w = window as unknown as {
          __R15_NOTICES__: Array<{ text: string; className: string }>;
          __R15_OBS__?: MutationObserver;
        };
        w.__R15_NOTICES__ = [];
        if (w.__R15_OBS__) w.__R15_OBS__.disconnect();
        const record = () => {
          document.querySelectorAll('[role="status"]').forEach((el) => {
            const text = (el.textContent || '').trim();
            const className = el.className || '';
            const last = w.__R15_NOTICES__[w.__R15_NOTICES__.length - 1];
            if (text && (!last || last.text !== text)) {
              w.__R15_NOTICES__.push({ text, className });
            }
          });
        };
        w.__R15_OBS__ = new MutationObserver(record);
        w.__R15_OBS__.observe(document.body, { childList: true, subtree: true, characterData: true });
        record();
      });
    },
    readCapturedNotices: async (frame) =>
      frame.evaluate(() => (window as unknown as { __R15_NOTICES__: Array<{ text: string; className: string }> }).__R15_NOTICES__ || []),
    getHostState: async (page) =>
      page.evaluate(() => {
        const w = window as unknown as {
          __ACTIVE_REQ_ID__: string;
          __WRITE_CALLS__: number;
          __READ_CALLS__: number;
          __OVERWRITE_CANCELS__: number;
          __HELD_RECEIPTS__: unknown[];
          __LAST_FILL_RESULTS__: Array<Record<string, unknown>>;
          __MODEL_REMARKS__: Record<string, string>;
        };
        return {
          requestId: w.__ACTIVE_REQ_ID__,
          writeCalls: w.__WRITE_CALLS__,
          readCalls: w.__READ_CALLS__,
          overwriteCancels: w.__OVERWRITE_CANCELS__,
          heldReceiptCount: 0,
          lastFillResults: [],
          modelRemarks: w.__MODEL_REMARKS__,
        };
      }),
    setHoldReceipts: async (frame, enabled) => {
      await frame.evaluate((flag) => {
        (window as unknown as { __R15_HOLD__: boolean }).__R15_HOLD__ = flag;
      }, enabled);
    },
    getHeldReceipts: async (frame) =>
      frame.evaluate(() => {
        const w = window as unknown as { __R15_ALL_RESULTS__?: Array<Record<string, unknown>> };
        return w.__R15_ALL_RESULTS__ || [];
      }),
    releaseHeldReceiptByIndex: async (frame, idx) => {
      await frame.evaluate((i) => {
        const w = window as unknown as { __R15_RELEASE__?: (index: number) => void };
        w.__R15_RELEASE__?.(i);
      }, idx);
    },
    setDelayedModelWrite: async (page, enabled) => {
      await page.evaluate((flag) => {
        (window as unknown as { __DELAY_MODEL_WRITE__: boolean }).__DELAY_MODEL_WRITE__ = flag;
      }, enabled);
    },
    getLedgerRow: (ledgerId) => instance.db.getEmbedPreReviewLedgerById(ledgerId),
    getLedgerRowsForBill,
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

async function openEmbedFrame(page: Page, env: R15Harness): Promise<Frame> {
  await page.addInitScript(() => {
    if (window.self === window.top) return;
    const w = window as unknown as {
      __R15_HOLD__: boolean;
      __R15_HELD__: Array<{ data: unknown; origin: string; source: MessageEventSource | null }>;
      __R15_ALL_RESULTS__: Array<Record<string, unknown>>;
      __R15_ALLOW_REPLAY__: boolean;
      __R15_RELEASE__: (idx: number) => void;
    };
    w.__R15_HOLD__ = false;
    w.__R15_HELD__ = [];
    w.__R15_ALL_RESULTS__ = [];
    w.__R15_ALLOW_REPLAY__ = false;
    w.__R15_RELEASE__ = (idx: number) => {
      const item = w.__R15_HELD__[idx];
      if (!item) return;
      w.__R15_HELD__[idx] = null as unknown as { data: unknown; origin: string; source: MessageEventSource | null };
      w.__R15_ALLOW_REPLAY__ = true;
      try {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: item.data,
            origin: item.origin,
            source: item.source,
          })
        );
      } finally {
        w.__R15_ALLOW_REPLAY__ = false;
      }
    };
    window.addEventListener(
      'message',
      (ev: MessageEvent) => {
        if (w.__R15_ALLOW_REPLAY__) return;
        const d = ev.data as { type?: string; payload?: Record<string, unknown> } | null;
        if (d && d.type === 'haflow:fill-opinion-result' && d.payload) {
          w.__R15_ALL_RESULTS__.push(d.payload);
          if (w.__R15_HOLD__) {
            w.__R15_HELD__.push({ data: d, origin: ev.origin, source: ev.source });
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

test('R15 P1-1: switching to Bill Y (already holding same text "同意") during Bill X read-back MUST reject with READBACK_CONTEXT_CHANGED', async ({ page }) => {
  test.setTimeout(60_000);
  const env = await createR15Harness({ [BILL_X]: '', [BILL_Y]: OPINION_AGREE });
  try {
    let feedbackCallsX = 0;
    let ledgerXId = '';

    await page.route('**/api/approval-agent/embed-ledger/*/feedback', async (route) => {
      if (ledgerXId && route.request().url().includes(encodeURIComponent(ledgerXId))) {
        feedbackCallsX += 1;
      }
      await route.continue();
    });

    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });
    ledgerXId = env.getLatestLedgerId(BILL_X);
    expect(ledgerXId).not.toBe('');

    await env.setDelayedModelWrite(page, true);
    await frame.locator('#embed-opinion').fill(OPINION_AGREE);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();

    // Immediately switch host page to Bill Y whose remark is ALREADY "同意"
    await expect.poll(() => env.getHostState(page).then((s) => s.writeCalls), { timeout: 5000 }).toBe(1);
    await env.switchBill(page, BILL_Y);

    // Wait for loader pollReadBack to run and emit receipt
    await expect.poll(() => env.getHeldReceipts(frame).then((r) => r.length), { timeout: 10000 }).toBe(1);
    const results = await env.getHeldReceipts(frame);
    expect(results[0].ok).toBe(false);
    expect(results[0].verifiedReadBack).toBe(false);
    expect(results[0].code).toBe('READBACK_CONTEXT_CHANGED');
    expect(results[0].requestId).toBe(BILL_X);

    // Give browser time to process message & confirm zero feedback POST for Bill X
    await page.waitForTimeout(400);
    expect(feedbackCallsX).toBe(0);
    const rowX = env.getLedgerRow(ledgerXId);
    expect(rowX?.feedbackAction ?? null).toBeNull();
    expect(rowX?.finalOpinion ?? null).toBeNull();
  } finally {
    await env.close();
  }
});

test('R15 P1-2 (A): delayed v1 receipt ("同意") arriving after 5s timeout and v2 ("暂缓付款") synced MUST NOT overwrite ledger', async ({ page }) => {
  test.setTimeout(60_000);
  const env = await createR15Harness({ [BILL_X]: '' });
  try {
    let feedbackPosts = 0;
    let ledgerId = '';
    await page.route('**/api/approval-agent/embed-ledger/*/feedback', async (route) => {
      if (ledgerId && route.request().url().includes(encodeURIComponent(ledgerId))) {
        feedbackPosts += 1;
      }
      await route.continue();
    });

    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });
    ledgerId = env.getLatestLedgerId(BILL_X);

    // Hold v1 receipt in transit
    await env.setHoldReceipts(frame, true);
    await frame.locator('#embed-opinion').fill(OPINION_AGREE);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect.poll(() => env.getHeldReceipts(frame).then((r) => r.length), { timeout: 5000 }).toBe(1);

    // Wait for 5s foreground timeout to unlock button
    await expect(frame.getByRole('button', { name: '一键回填到泛微 OA' })).toBeEnabled({ timeout: 8000 });

    // Edit opinion to v2 and confirm overwrite (since host remark already holds "同意")
    await env.setHoldReceipts(frame, false);
    await frame.locator('#embed-opinion').fill(OPINION_HOLD);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(frame.getByRole('button', { name: '确认覆盖' })).toBeVisible({ timeout: 5000 });
    await frame.getByRole('button', { name: '确认覆盖' }).click();

    await expect.poll(() => env.getLedgerRow(ledgerId)?.finalOpinion, { timeout: 10000 }).toBe(OPINION_HOLD);
    expect(feedbackPosts).toBe(1);

    // Now release delayed v1 ("同意") receipt!
    await env.releaseHeldReceiptByIndex(frame, 0);
    await page.waitForTimeout(500);

    expect(feedbackPosts).toBe(1);
    const row = env.getLedgerRow(ledgerId);
    expect(row?.finalOpinion).toBe(OPINION_HOLD);
    expect(row?.feedbackAction).toBe('adopted_edited');
  } finally {
    await env.close();
  }
});

test('R15 P1-2 (B): delayed v1 receipt arriving after v2 failed save (pending_retry) MUST preserve v2 retry button', async ({ page }) => {
  test.setTimeout(60_000);
  const env = await createR15Harness({ [BILL_X]: '' });
  try {
    let failNextFeedback = false;
    await page.route('**/api/approval-agent/embed-ledger/*/feedback', async (route) => {
      if (failNextFeedback) {
        failNextFeedback = false;
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'TEMP_UNAVAILABLE', message: '模拟临时故障' }),
        });
        return;
      }
      await route.continue();
    });

    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });
    const ledgerId = env.getLatestLedgerId(BILL_X);

    // Hold v1 receipt
    await env.setHoldReceipts(frame, true);
    await frame.locator('#embed-opinion').fill(OPINION_AGREE);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect.poll(() => env.getHeldReceipts(frame).then((r) => r.length), { timeout: 5000 }).toBe(1);

    // Wait for 5s foreground timeout
    await expect(frame.getByRole('button', { name: '一键回填到泛微 OA' })).toBeEnabled({ timeout: 8000 });

    // v2 ("暂缓付款") succeeds WfForm write, fails feedback POST 503 -> pending_retry
    await env.setHoldReceipts(frame, false);
    failNextFeedback = true;
    await frame.locator('#embed-opinion').fill(OPINION_HOLD);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(frame.getByRole('button', { name: '确认覆盖' })).toBeVisible({ timeout: 5000 });
    await frame.getByRole('button', { name: '确认覆盖' }).click();

    await expect(frame.getByRole('button', { name: '重试同步台账' })).toBeVisible({ timeout: 10000 });

    // Release delayed v1 ("同意") receipt -> MUST NOT wipe v2 retry button!
    await env.releaseHeldReceiptByIndex(frame, 0);
    await page.waitForTimeout(500);
    await expect(frame.getByRole('button', { name: '重试同步台账' })).toBeVisible();
    expect(env.getLedgerRow(ledgerId)?.finalOpinion ?? null).toBeNull();

    // Retry v2 -> recovers "暂缓付款"
    await frame.getByRole('button', { name: '重试同步台账' }).click();
    await expect.poll(() => env.getLedgerRow(ledgerId)?.finalOpinion, { timeout: 10000 }).toBe(OPINION_HOLD);
  } finally {
    await env.close();
  }
});

test('R15 P1-2 (C): v1 -> v2 -> v3 receipts released in order v2 -> v3 -> v1 MUST retain v3', async ({ page }) => {
  test.setTimeout(90_000);
  const env = await createR15Harness({ [BILL_X]: '' });
  try {
    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });
    const ledgerId = env.getLatestLedgerId(BILL_X);

    await env.setHoldReceipts(frame, true);

    // v1 ("同意") -> index 0
    await frame.locator('#embed-opinion').fill(OPINION_AGREE);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect.poll(() => env.getHeldReceipts(frame).then((r) => r.length), { timeout: 5000 }).toBe(1);
    await expect(frame.getByRole('button', { name: '一键回填到泛微 OA' })).toBeEnabled({ timeout: 8000 });

    // v2 ("已初步核对，待补附件") -> index 1 = OVERWRITE_CONFIRM_REQUIRED, index 2 = ok
    await frame.locator('#embed-opinion').fill(OPINION_TWO);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect.poll(() => env.getHeldReceipts(frame).then((r) => r.length), { timeout: 5000 }).toBe(2);
    await env.releaseHeldReceiptByIndex(frame, 1); // show overwrite prompt
    await expect(frame.getByRole('button', { name: '确认覆盖' })).toBeVisible({ timeout: 5000 });
    await frame.getByRole('button', { name: '确认覆盖' }).click();
    await expect.poll(() => env.getHeldReceipts(frame).then((r) => r.length), { timeout: 5000 }).toBe(3);
    await expect(frame.getByRole('button', { name: '一键回填到泛微 OA' })).toBeEnabled({ timeout: 8000 });

    // v3 ("合同有变，暂缓付款") -> index 3 = OVERWRITE_CONFIRM_REQUIRED, index 4 = ok
    await frame.locator('#embed-opinion').fill(OPINION_HOLD);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect.poll(() => env.getHeldReceipts(frame).then((r) => r.length), { timeout: 5000 }).toBe(4);
    await env.releaseHeldReceiptByIndex(frame, 3); // show overwrite prompt
    await expect(frame.getByRole('button', { name: '确认覆盖' })).toBeVisible({ timeout: 5000 });
    await frame.getByRole('button', { name: '确认覆盖' }).click();
    await expect.poll(() => env.getHeldReceipts(frame).then((r) => r.length), { timeout: 5000 }).toBe(5);

    // Release ok receipts out of order: v2 (2) -> v3 (4) -> v1 (0)
    await env.releaseHeldReceiptByIndex(frame, 2);
    await expect.poll(() => env.getLedgerRow(ledgerId)?.finalOpinion, { timeout: 10000 }).toBe(OPINION_TWO);

    await env.releaseHeldReceiptByIndex(frame, 4);
    await expect.poll(() => env.getLedgerRow(ledgerId)?.finalOpinion, { timeout: 10000 }).toBe(OPINION_HOLD);

    await env.releaseHeldReceiptByIndex(frame, 0);
    await page.waitForTimeout(500);
    expect(env.getLedgerRow(ledgerId)?.finalOpinion).toBe(OPINION_HOLD);
  } finally {
    await env.close();
  }
});

test('R15 P2: retrying same opinion after 5s timeout re-attaches unconsumed attempt (1 write, 1 feedback POST)', async ({ page }) => {
  test.setTimeout(60_000);
  const env = await createR15Harness({ [BILL_X]: '' });
  try {
    let feedbackPosts = 0;
    let ledgerId = '';
    await page.route('**/api/approval-agent/embed-ledger/*/feedback', async (route) => {
      if (ledgerId && route.request().url().includes(encodeURIComponent(ledgerId))) {
        feedbackPosts += 1;
      }
      await route.continue();
    });

    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await env.installNoticeObserver(frame);
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });
    ledgerId = env.getLatestLedgerId(BILL_X);

    await env.setHoldReceipts(frame, true);
    await frame.locator('#embed-opinion').fill(OPINION_AGREE);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect.poll(() => env.getHostState(page).then((s) => s.writeCalls), { timeout: 5000 }).toBe(1);
    await expect.poll(() => env.getHeldReceipts(frame).then((r) => r.length), { timeout: 5000 }).toBe(1);

    // Wait for 5s foreground timeout so button becomes clickable again
    await expect(frame.getByRole('button', { name: '一键回填到泛微 OA' })).toBeEnabled({ timeout: 8000 });

    // Click fill AGAIN with the EXACT same opinion while attempt 1 is still unconsumed
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect
      .poll(async () => (await env.readCapturedNotices(frame)).some((n) => n.text.includes('正在等待上一次相同意见')), {
        timeout: 5000,
      })
      .toBe(true);

    // Verify NO duplicate WfForm write was sent!
    const midState = await env.getHostState(page);
    expect(midState.writeCalls).toBe(1);
    expect((await env.getHeldReceipts(frame)).length).toBe(1);

    // Now release attempt 1's receipt -> saves ONCE
    await env.releaseHeldReceiptByIndex(frame, 0);
    await expect.poll(() => env.getLedgerRow(ledgerId)?.finalOpinion, { timeout: 10000 }).toBe(OPINION_AGREE);
    expect(feedbackPosts).toBe(1);
    expect((await env.getHostState(page)).writeCalls).toBe(1);
  } finally {
    await env.close();
  }
});

test('R15 P1-1 (control): staying on Bill X with delayed WfForm propagation succeeds and records Bill X ledger', async ({ page }) => {
  test.setTimeout(60_000);
  const env = await createR15Harness({ [BILL_X]: '', [BILL_Y]: OPINION_AGREE });
  try {
    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });
    const ledgerXId = env.getLatestLedgerId(BILL_X);

    await env.setDelayedModelWrite(page, true);
    await frame.locator('#embed-opinion').fill(OPINION_AGREE);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();

    await expect.poll(() => env.getLedgerRow(ledgerXId)?.finalOpinion, { timeout: 10000 }).toBe(OPINION_AGREE);
    const results = await env.getHeldReceipts(frame);
    expect(results.length).toBe(1);
    expect(results[0].ok).toBe(true);
    expect(results[0].verifiedReadBack).toBe(true);
    expect(results[0].requestId).toBe(BILL_X);
  } finally {
    await env.close();
  }
});

test('R15 P2 (B): stale overwrite prompt for same opinion is auto-canceled when existing remark matches synced state', async ({ page }) => {
  test.setTimeout(60_000);
  const env = await createR15Harness({ [BILL_X]: '旧意见草稿' });
  try {
    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await env.installNoticeObserver(frame);
    await expect(frame.getByText('建议通过', { exact: true })).toBeVisible({ timeout: 15000 });
    const ledgerId = env.getLatestLedgerId(BILL_X);

    // Step 1: get overwrite prompt for "同意", click "确认覆盖", hold receipt in transit
    await frame.locator('#embed-opinion').fill(OPINION_AGREE);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(frame.getByRole('button', { name: '确认覆盖' })).toBeVisible({ timeout: 5000 });

    await env.setHoldReceipts(frame, true);
    await frame.getByRole('button', { name: '确认覆盖' }).click();
    await expect.poll(() => env.getHostState(page).then((s) => s.writeCalls), { timeout: 5000 }).toBe(1);
    await expect.poll(() => env.getHeldReceipts(frame).then((r) => r.length), { timeout: 5000 }).toBe(2);

    // Step 2: after 5s timeout, retry same opinion -> re-attaches without sending 2nd write or showing stale overwrite prompt
    await expect(frame.getByRole('button', { name: '一键回填到泛微 OA' })).toBeEnabled({ timeout: 8000 });
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect
      .poll(async () => (await env.readCapturedNotices(frame)).some((n) => n.text.includes('正在等待上一次相同意见')), {
        timeout: 5000,
      })
      .toBe(true);
    await expect(frame.getByRole('button', { name: '确认覆盖' })).toHaveCount(0);
    expect((await env.getHostState(page)).writeCalls).toBe(1);

    // Step 3: release held receipt (only the confirmed write was pushed into __R15_HELD__ at index 0)
    await env.releaseHeldReceiptByIndex(frame, 0);
    await expect.poll(() => env.getLedgerRow(ledgerId)?.finalOpinion, { timeout: 10000 }).toBe(OPINION_AGREE);
    await expect(frame.getByRole('button', { name: '确认覆盖' })).toHaveCount(0);
  } finally {
    await env.close();
  }
});
