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
import { computeSha256Hex } from '../../server/connectors/e9LoaderContract';

const TEST_PWD = 'E9-Ledger-Rel-2026!';
const OPINION_A = '合同有变，暂缓付款';
const OPINION_B = '合同已核对，同意付款';
const OPINION_C = '需核对合同原件';
const BILL_X = '90301';
const BILL_Y = '90302';

interface MockBillState {
  requestId: string;
  title: string;
  amount: string;
  paymentType: string;
  nodeId: string;
  nodeType: string;
  attachments: Array<{ fileId: string; fileName: string; fileUrl: string }>;
}

interface CapturedFeedbackReq {
  url: string;
  ledgerId: string;
  body: Record<string, unknown>;
  route: Route;
  abortedBeforeServer: boolean;
  committedToServer: boolean;
  serverStatus?: number;
  serverBody?: Record<string, unknown>;
}

interface TestHarness {
  haflowOrigin: string;
  hostOrigin: string;
  instance: ReturnType<typeof createHAFlowApp>;
  adminUserId: string;
  otherUserId: string;
  bills: Record<string, MockBillState>;
  attachmentContent: Record<string, { status: number; body: string }>;
  close: () => Promise<void>;
  setBill: (page: Page, reqId: string) => Promise<void>;
  loginEmbed: (frame: Frame, email: string) => Promise<void>;
  getWfState: (page: Page) => Promise<{
    modelRemark: string;
    textareaValue: string;
    writeCalls: number;
    readCalls: number;
    requestId: string;
  }>;
  setWfModelAndTextarea: (page: Page, modelVal: string, textareaVal?: string) => Promise<void>;
  setWfRejectMode: (page: Page, mode: 'none' | 'reject' | 'truncate3') => Promise<void>;
  getLedgerRow: (ledgerId: string) => ReturnType<ReturnType<typeof createHAFlowApp>['db']['getEmbedPreReviewLedgerById']>;
  getLatestLedgerId: (requestId: string, userId?: string) => string;
  getLedgerRowsForBill: (requestId: string, userId?: string) => ReturnType<ReturnType<typeof createHAFlowApp>['db']['listEmbedPreReviewLedger']>;
  waitForFeedbackLedger: (frame: Frame) => Promise<string>;
}

async function createHarness(): Promise<TestHarness> {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-rel-'));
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
      title: '预付款申请单 #90301',
      amount: '100',
      paymentType: '预付款',
      nodeId: 'n_fin',
      nodeType: '1',
      attachments: [],
    },
    [BILL_Y]: {
      requestId: BILL_Y,
      title: '预付款申请单 #90302',
      amount: '100',
      paymentType: '预付款',
      nodeId: 'n_fin',
      nodeType: '1',
      attachments: [],
    },
  };
  const attachmentContent: Record<string, { status: number; body: string }> = {};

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
                    { fieldName: 'field30004', fieldShowName: '本次付款金额', fieldValue: b.amount },
                    { fieldName: 'field30005', fieldShowName: '付款类型', fieldValue: b.paymentType },
                    { fieldName: 'field30006', fieldShowName: '相关附件', fieldValue: b.attachments.map((a) => a.fileId).join(',') },
                  ],
                },
              ],
            },
            attachments: b.attachments.map((a) => ({
              fileId: a.fileId,
              fileName: a.fileName,
              downloadUrl: a.fileUrl,
            })),
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (u.pathname.startsWith('/weaver/weaver.file.FileDownload')) {
      const fid = u.searchParams.get('fileid') || '';
      const entry = attachmentContent[fid];
      if (!entry) return new Response('Not Found', { status: 404 });
      return new Response(entry.body, {
        status: entry.status,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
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
    dbPath: join(dir, 'rel-e2e.sqlite'),
    enabledPacks: 'e9-lite',
    embedAllowedOrigins: hostOrigin,
    checkStaticAssets: false,
    fetchImpl: mockE9Fetch,
  });

  const users = instance.db.getUsers();
  const adminUser = users.find((u) => u.email === 'shen.mz@xinghai.cn')!;
  const otherUser = users.find((u) => u.id !== adminUser.id)!;

  instance.db.upsertWeaverUserMapping(
    {
      haflowUserId: adminUser.id,
      e9UserId: '101',
      e9Workcode: 'W101',
      e9LoginId: 'shen',
      e9UserName: adminUser.name,
      departmentName: '财务',
      active: true,
    },
    'it-setup'
  );
  instance.db.upsertWeaverUserMapping(
    {
      haflowUserId: otherUser.id,
      e9UserId: '102',
      e9Workcode: 'W102',
      e9LoginId: 'other',
      e9UserName: otherUser.name,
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
    adminUser.id,
    adminUser.name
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

  // Import workflow #301, configure yuan mapping + 50k threshold, freeze & publish via REAL HTTP APIs
  const loginRes = await fetch(`${haflowOrigin}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identifier: 'shen.mz@xinghai.cn', password: TEST_PWD }),
  });
  const loginJson = (await loginRes.json()) as { token: string };
  const authHeaders = { 'content-type': 'application/json', Authorization: `Bearer ${loginJson.token}` };

  const impRes = await fetch(`${haflowOrigin}/api/e9-workbench/inventory/import`, {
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
            { nodeId: 'n_arch', nodeName: '归档节点', nodeType: 'archive', canFillComment: false, hiddenFieldIds: [] },
          ],
        },
      ],
    }),
  });
  expect(impRes.status).toBe(200);

  const mapRes = await fetch(`${haflowOrigin}/api/e9-workbench/workflows/301/field-mapping`, {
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
  expect(mapRes.status).toBe(200);

  const ruleRes = await fetch(`${haflowOrigin}/api/e9-workbench/workflows/301/rules`, {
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
  expect(ruleRes.status).toBe(200);

  const genRes = await fetch(`${haflowOrigin}/api/e9-workbench/workflows/301/acceptance-cases/generate`, { method: 'POST', headers: authHeaders });
  expect(genRes.status).toBe(200);
  await confirmFixtureAmount(haflowOrigin, authHeaders, BILL_X, '100');
  const valRes = await fetch(`${haflowOrigin}/api/e9-workbench/workflows/301/validation/run`, { method: 'POST', headers: authHeaders });
  expect(valRes.status).toBe(200);
  const freezeRes = await fetch(`${haflowOrigin}/api/e9-workbench/batches/freeze`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      batchName: 'Rel E2E Batch',
      workflowIds: ['301'],
      expectedConfigurations: await fetchExpectedConfigurations(haflowOrigin, ['301'], authHeaders),
      grayScope: { workflowIds: ['301'], userIds: [adminUser.id, otherUser.id] },
      confirmationNotes: 'reliability-e2e',
    }),
  });
  expect(freezeRes.status).toBe(200);
  const frozen = (await freezeRes.json()) as { batch: { id: string; concurrencyToken: string } };

  const pubRes = await fetch(`${haflowOrigin}/api/e9-workbench/batches/${frozen.batch.id}/publish`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ expectedConcurrencyToken: frozen.batch.concurrencyToken }),
  });
  expect(pubRes.status).toBe(200);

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
  <textarea id="remark" name="remark" placeholder="DOM visible textarea (separated from WfForm model)"></textarea>
  <script>
    window.__BILLS__ = ${JSON.stringify(bills)};
    window.__ACTIVE_REQ_ID__ = '${BILL_X}';
    window.__MODEL_REMARKS__ = { '${BILL_X}': '', '${BILL_Y}': '' };
    window.__WRITE_CALLS__ = 0;
    window.__READ_CALLS__ = 0;
    window.__REJECT_MODE__ = 'none';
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
        if (fid === 'field30004') return b.amount;
        if (fid === 'field30005') return b.paymentType;
        if (fid === 'field30006') return (b.attachments || []).map(function(a) { return a.fileId; }).join(',');
        if (fid === 'remark') return window.__MODEL_REMARKS__[window.__ACTIVE_REQ_ID__] || '';
        return '';
      },
      changeFieldValue: function (fid, obj) {
        if (fid !== 'remark') return false;
        window.__WRITE_CALLS__ += 1;
        if (window.__REJECT_MODE__ === 'reject') return false;
        var v = String(obj && obj.value != null ? obj.value : '');
        if (window.__REJECT_MODE__ === 'truncate3') {
          window.__MODEL_REMARKS__[window.__ACTIVE_REQ_ID__] = v.slice(0, 3);
          return true;
        }
        // Intentionally separate WfForm internal model from visible textarea!
        window.__MODEL_REMARKS__[window.__ACTIVE_REQ_ID__] = v;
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

  const getLedgerRowsForBill = (requestId: string, userId?: string) =>
    instance.db
      .listEmbedPreReviewLedger({ userId: userId || adminUser.id, limit: 100 })
      .filter((r) => r.externalId === requestId);

  return {
    haflowOrigin,
    hostOrigin,
    instance,
    adminUserId: adminUser.id,
    otherUserId: otherUser.id,
    bills,
    attachmentContent,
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
    setBill: async (page, reqId) => {
      await page.evaluate((id) => {
        (window as unknown as { __SWITCH_BILL__: (id: string) => void }).__SWITCH_BILL__(id);
      }, reqId);
    },
    loginEmbed: async (frame, email) => {
      await frame.locator('#embed-id').fill(email);
      await frame.locator('#embed-pwd').fill(TEST_PWD);
      await frame.getByRole('button', { name: '登录并开始预审' }).click();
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
    setWfModelAndTextarea: async (page, modelVal, textareaVal) => {
      await page.evaluate(
        ({ m, t }) => {
          const w = window as unknown as { __ACTIVE_REQ_ID__: string; __MODEL_REMARKS__: Record<string, string> };
          w.__MODEL_REMARKS__[w.__ACTIVE_REQ_ID__] = m;
          (document.getElementById('remark') as HTMLTextAreaElement).value = t ?? m;
        },
        { m: modelVal, t: textareaVal }
      );
    },
    setWfRejectMode: async (page, mode) => {
      await page.evaluate((m) => {
        (window as unknown as { __REJECT_MODE__: string }).__REJECT_MODE__ = m;
      }, mode);
    },
    getLedgerRow: (ledgerId) => instance.db.getEmbedPreReviewLedgerById(ledgerId),
    getLatestLedgerId: (requestId, userId) => {
      const rows = getLedgerRowsForBill(requestId, userId);
      if (rows.length === 0) throw new Error(`No ledger row for ${requestId}`);
      return rows[0].id;
    },
    getLedgerRowsForBill,
    waitForFeedbackLedger: async (frame) => {
      await expect(frame.locator('#embed-opinion')).toBeVisible({ timeout: 15000 });
      await expect(frame.getByRole('button', { name: '一键回填到泛微 OA' })).toBeVisible({ timeout: 15000 });
      return '';
    },
  };
}

async function openCardAndLogin(page: Page, h: TestHarness, email = 'shen.mz@xinghai.cn'): Promise<Frame> {
  await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await page.route('https://fonts.gstatic.com/**', (r) => r.fulfill({ status: 200, contentType: 'font/woff2', body: '' }));
  await page.goto(`${h.hostOrigin}/workflow-page?requestid=${BILL_X}&workflowid=301`, { waitUntil: 'domcontentloaded' });
  const iframeEl = page.locator('#haflow-copilot-frame');
  await expect(iframeEl).toBeVisible({ timeout: 15000 });
  const handle = await iframeEl.elementHandle();
  const frame = (await handle?.contentFrame())!;
  expect(frame).toBeTruthy();
  await expect(frame.locator('#embed-id')).toBeVisible({ timeout: 15000 });
  await h.loginEmbed(frame, email);
  await expect(frame.locator('#embed-opinion')).toBeVisible({ timeout: 15000 });
  await expect(frame.getByText(`#${BILL_X}`).first()).toBeVisible({ timeout: 15000 });
  return frame;
}

async function fillOpinionAndConfirmIfNeeded(frame: Frame, opinion: string) {
  await frame.locator('#embed-opinion').fill(opinion);
  await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
  const overwriteBtn = frame.getByRole('button', { name: '确认覆盖' });
  try {
    await overwriteBtn.waitFor({ state: 'visible', timeout: 1500 });
    await overwriteBtn.click();
  } catch {
    // Empty comment box, no overwrite confirmation needed
  }
}

function attachFeedbackInterceptor(page: Page) {
  const captured: CapturedFeedbackReq[] = [];
  const waiters: Array<() => void> = [];
  type InterceptMode = 'passthrough' | 'hold_abort' | 'hold_commit_then_abort' | 'hold_commit_then_fulfill';
  let mode: InterceptMode = 'passthrough';
  let perLedgerMode: Record<string, InterceptMode> = {};

  const waitForCount = async (n: number, timeoutMs = 10000) => {
    const start = Date.now();
    while (captured.length < n) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`Timed out waiting for ${n} feedback requests (got ${captured.length})`);
      }
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 50);
        waiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  };

  const install = async () => {
    await page.route('**/api/approval-agent/embed-ledger/*/feedback', async (route) => {
      const req = route.request();
      const url = req.url();
      const m = /\/embed-ledger\/([^/]+)\/feedback/.exec(url);
      const ledgerId = m ? decodeURIComponent(m[1]) : '';
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(req.postData() || '{}') as Record<string, unknown>;
      } catch {
        // ignore
      }
      const effMode = perLedgerMode[ledgerId] || mode;
      const item: CapturedFeedbackReq = {
        url,
        ledgerId,
        body,
        route,
        abortedBeforeServer: false,
        committedToServer: false,
      };
      captured.push(item);
      for (const w of waiters.splice(0)) w();

      if (effMode === 'passthrough') {
        await route.continue();
        return;
      }
      if (effMode === 'hold_commit_then_abort' || effMode === 'hold_commit_then_fulfill') {
        const resp = await route.fetch();
        item.committedToServer = true;
        item.serverStatus = resp.status();
        try {
          item.serverBody = (await resp.json()) as Record<string, unknown>;
        } catch {
          item.serverBody = {};
        }
        // Wait for test to explicitly release this item!
        (item as unknown as { __respText: string; __headers: Record<string, string> }).__respText = JSON.stringify(item.serverBody);
        (item as unknown as { __headers: Record<string, string> }).__headers = { 'content-type': 'application/json' };
      }
    });
  };

  return {
    captured,
    install,
    setMode: (m: typeof mode) => {
      mode = m;
    },
    setLedgerMode: (lid: string, m: typeof mode | null) => {
      if (m === null) delete perLedgerMode[lid];
      else perLedgerMode[lid] = m;
    },
    waitForCount,
    abortItem: async (item: CapturedFeedbackReq) => {
      item.abortedBeforeServer = !item.committedToServer;
      await item.route.abort('failed');
    },
    fulfillItem: async (item: CapturedFeedbackReq) => {
      const ext = item as unknown as { __respText?: string; __headers?: Record<string, string> };
      await item.route.fulfill({
        status: item.serverStatus ?? 200,
        headers: ext.__headers ?? { 'content-type': 'application/json' },
        body: ext.__respText ?? '{}',
      });
    },
  };
}

test('P0-1: Same bill two failed feedbacks arriving out-of-order MUST retry only the latest confirmed opinion (4 combos)', async ({ browser }) => {
  test.setTimeout(120000);
  const combos: Array<{ first: string; second: string; reverseFailureOrder: boolean; label: string }> = [
    { first: OPINION_B, second: OPINION_A, reverseFailureOrder: true, label: 'B->A reversed fail' },
    { first: OPINION_B, second: OPINION_A, reverseFailureOrder: false, label: 'B->A normal fail' },
    { first: OPINION_A, second: OPINION_B, reverseFailureOrder: true, label: 'A->B reversed fail' },
    { first: OPINION_A, second: OPINION_B, reverseFailureOrder: false, label: 'A->B normal fail' },
  ];

  for (const combo of combos) {
    const h = await createHarness();
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    const net = attachFeedbackInterceptor(page);
    await net.install();

    try {
      const frame = await openCardAndLogin(page, h);
      const ledgerX = h.getLatestLedgerId(BILL_X);
      net.setMode('hold_abort');

      // 1. Write first opinion -> WfForm confirmed -> POST held before server
      await fillOpinionAndConfirmIfNeeded(frame, combo.first);
      await net.waitForCount(1);
      await expect.poll(async () => (await h.getWfState(page)).modelRemark).toBe(combo.first);

      // 2. Write second opinion -> WfForm confirmed -> POST held before server
      await fillOpinionAndConfirmIfNeeded(frame, combo.second);
      await net.waitForCount(2);
      await expect.poll(async () => (await h.getWfState(page)).modelRemark).toBe(combo.second);

      const req1 = net.captured[0];
      const req2 = net.captured[1];
      expect(req1.body.finalOpinion).toBe(combo.first);
      expect(req2.body.finalOpinion).toBe(combo.second);
      expect(Number(req2.body.revisionSeq)).toBeGreaterThan(Number(req1.body.revisionSeq));

      // 3. Deliver failure notifications in the specified order
      if (combo.reverseFailureOrder) {
        await net.abortItem(req2);
        await expect(frame.getByTestId('e9-pending-ledger-sync')).toBeVisible({ timeout: 5000 });
        await net.abortItem(req1);
        // Let microtasks settle
        await page.waitForTimeout(150);
      } else {
        await net.abortItem(req1);
        await net.abortItem(req2);
        await expect(frame.getByTestId('e9-pending-ledger-sync')).toBeVisible({ timeout: 5000 });
      }

      // 4. Switch to passthrough & click「重试同步台账」ONCE
      net.setMode('passthrough');
      await frame.getByRole('button', { name: '重试同步台账' }).click();
      await net.waitForCount(3);
      const retryReq = net.captured[2];

      expect(retryReq.ledgerId, `${combo.label}: ledgerId`).toBe(ledgerX);
      expect(retryReq.body.requestId, `${combo.label}: requestId`).toBe(BILL_X);
      expect(retryReq.body.attemptId, `${combo.label}: attemptId`).toBe(req2.body.attemptId);
      expect(retryReq.body.revisionSeq, `${combo.label}: revisionSeq`).toBe(req2.body.revisionSeq);
      expect(retryReq.body.opinionHash, `${combo.label}: opinionHash`).toBe(computeSha256Hex(combo.second));
      expect(retryReq.body.finalOpinion, `${combo.label}: finalOpinion`).toBe(combo.second);

      await expect(frame.getByTestId('e9-pending-ledger-sync')).toHaveCount(0, { timeout: 5000 });
      const row = h.getLedgerRow(ledgerX)!;
      expect(row.finalOpinion, `${combo.label}: SQLite finalOpinion`).toBe(combo.second);
      expect(row.adoptedAttemptId, `${combo.label}: SQLite attemptId`).toBe(req2.body.attemptId);
      expect((await h.getWfState(page)).writeCalls, `${combo.label}: WfForm writeCalls`).toBe(2);
    } finally {
      await ctx.close();
      await h.close();
    }
  }
});

test('P0-2: Cross-bill switch X -> Y isolates delayed success/failure and keeps X recoverable', async ({ browser }) => {
  test.setTimeout(90000);
  const h = await createHarness();
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  const net = attachFeedbackInterceptor(page);
  await net.install();

  try {
    const frame = await openCardAndLogin(page, h);
    const ledgerX = h.getLatestLedgerId(BILL_X);

    // Hold X's feedback before server
    net.setLedgerMode(ledgerX, 'hold_abort');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_A);
    await net.waitForCount(1);
    const reqX = net.captured[0];
    expect(reqX.ledgerId).toBe(ledgerX);

    // Switch to Y inside SAME iframe & login session
    await h.setBill(page, BILL_Y);
    await expect(frame.getByText(`#${BILL_Y}`).first()).toBeVisible({ timeout: 15000 });
    await expect.poll(() => h.getLedgerRowsForBill(BILL_Y).length).toBeGreaterThan(0);
    const ledgerY = h.getLatestLedgerId(BILL_Y);
    expect(ledgerY).not.toBe(ledgerX);

    // Hold Y's feedback before server
    net.setLedgerMode(ledgerY, 'hold_abort');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_B);
    await net.waitForCount(2);
    const reqY = net.captured[1];
    expect(reqY.ledgerId).toBe(ledgerY);

    // Y fails first, THEN X fails!
    await net.abortItem(reqY);
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toBeVisible({ timeout: 5000 });
    await net.abortItem(reqX);
    await page.waitForTimeout(150);

    // Retrying on Y MUST send ONLY Y's original receipt!
    net.setLedgerMode(ledgerY, 'passthrough');
    await frame.getByRole('button', { name: '重试同步台账' }).click();
    await net.waitForCount(3);
    const retryY = net.captured[2];
    expect(retryY.ledgerId).toBe(ledgerY);
    expect(retryY.body.requestId).toBe(BILL_Y);
    expect(retryY.body.attemptId).toBe(reqY.body.attemptId);
    expect(retryY.body.finalOpinion).toBe(OPINION_B);
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toHaveCount(0, { timeout: 5000 });
    expect(h.getLedgerRow(ledgerY)!.finalOpinion).toBe(OPINION_B);

    // Switch back to X: X's original pending retry MUST still be recoverable!
    await h.setBill(page, BILL_X);
    await expect(frame.getByText(`#${BILL_X}`).first()).toBeVisible({ timeout: 15000 });
    await expect(frame.getByText(ledgerX)).toBeVisible({ timeout: 5000 });
    net.setLedgerMode(ledgerX, 'passthrough');
    await frame.getByRole('button', { name: /重试同步台账|补录此历史记录/ }).first().click();
    await net.waitForCount(4);
    const retryX = net.captured[3];
    expect(retryX.ledgerId).toBe(ledgerX);
    expect(retryX.body.requestId).toBe(BILL_X);
    expect(retryX.body.attemptId).toBe(reqX.body.attemptId);
    expect(retryX.body.finalOpinion).toBe(OPINION_A);
    await expect.poll(() => h.getLedgerRow(ledgerX)?.finalOpinion).toBe(OPINION_A);
  } finally {
    await ctx.close();
    await h.close();
  }
});

test('P0-2b: Delayed X success MUST NOT clear Y failure banner, retry button, or flash X toast on Y', async ({ browser }) => {
  test.setTimeout(90000);
  const h = await createHarness();
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  const net = attachFeedbackInterceptor(page);
  await net.install();

  try {
    const frame = await openCardAndLogin(page, h);
    const ledgerX = h.getLatestLedgerId(BILL_X);

    // X commits to server, response HELD!
    net.setLedgerMode(ledgerX, 'hold_commit_then_fulfill');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_A);
    await net.waitForCount(1);
    const reqX = net.captured[0];
    await expect.poll(() => reqX.committedToServer).toBe(true);

    // Switch to Y
    await h.setBill(page, BILL_Y);
    await expect(frame.getByText(`#${BILL_Y}`).first()).toBeVisible({ timeout: 15000 });
    await expect.poll(() => h.getLedgerRowsForBill(BILL_Y).length).toBeGreaterThan(0);
    const ledgerY = h.getLatestLedgerId(BILL_Y);

    // Y fails before server
    net.setLedgerMode(ledgerY, 'hold_abort');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_B);
    await net.waitForCount(2);
    const reqY = net.captured[1];
    await net.abortItem(reqY);
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toBeVisible({ timeout: 5000 });

    // Now release X's delayed HTTP 200 success!
    await net.fulfillItem(reqX);
    await page.waitForTimeout(200);

    // Y's failure banner & retry button MUST stay visible, NO success toast from X!
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toBeVisible();
    await expect(frame.getByRole('button', { name: '重试同步台账' })).toBeVisible();
    await expect(frame.getByText(/已通过 WfForm 回填并回读确认/)).toHaveCount(0);
    expect(h.getLedgerRow(ledgerX)!.finalOpinion).toBe(OPINION_A);
    expect(h.getLedgerRow(ledgerY)!.finalOpinion).toBeNull();
  } finally {
    await ctx.close();
    await h.close();
  }
});

test('P1-1: Unsynced write freezes Ignore button and survives manual re-review x2 bound to original ledgerId', async ({ browser }) => {
  test.setTimeout(90000);
  const h = await createHarness();
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  const net = attachFeedbackInterceptor(page);
  await net.install();

  try {
    const frame = await openCardAndLogin(page, h);
    const ledger1 = h.getLatestLedgerId(BILL_X);
    net.setMode('hold_abort');

    await fillOpinionAndConfirmIfNeeded(frame, OPINION_A);
    await net.waitForCount(1);
    const req1 = net.captured[0];
    await net.abortItem(req1);
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toBeVisible({ timeout: 5000 });

    // Ignore button MUST be disabled!
    await expect(frame.getByRole('button', { name: '忽略' })).toBeDisabled();
    expect(net.captured.length).toBe(1);

    // Manual re-review TWICE (creating ledger2, ledger3)
    await frame.locator('button[title="重新执行规则预审"]').click();
    await expect.poll(() => h.getLedgerRowsForBill(BILL_X).length).toBeGreaterThanOrEqual(2);
    await frame.locator('button[title="重新执行规则预审"]').click();
    await expect.poll(() => h.getLedgerRowsForBill(BILL_X).length).toBeGreaterThanOrEqual(3);

    // Original pending ledger1 MUST still be listed & bound strictly to ledger1!
    await expect(frame.getByTestId('e9-historical-pending-syncs')).toBeVisible({ timeout: 5000 });
    await expect(frame.getByTestId('e9-historical-pending-syncs')).toContainText(ledger1);

    net.setMode('passthrough');
    await frame.getByTestId('e9-historical-pending-syncs').getByRole('button', { name: /补录此历史记录|重试/ }).first().click();
    await net.waitForCount(2);
    const retry1 = net.captured[1];
    expect(retry1.ledgerId).toBe(ledger1);
    expect(retry1.body.attemptId).toBe(req1.body.attemptId);
    expect(retry1.body.finalOpinion).toBe(OPINION_A);
    await expect.poll(() => h.getLedgerRow(ledger1)?.finalOpinion).toBe(OPINION_A);

    // Newer ledger3 MUST NOT have received ledger1's opinion!
    const ledger3 = h.getLatestLedgerId(BILL_X);
    expect(ledger3).not.toBe(ledger1);
    expect(h.getLedgerRow(ledger3)?.finalOpinion).toBeNull();
  } finally {
    await ctx.close();
    await h.close();
  }
});

test('P1-2: Same-text operation committed with lost response retries idempotently and rejects delayed B (ABA)', async ({ browser }) => {
  test.setTimeout(90000);
  const h = await createHarness();
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  const net = attachFeedbackInterceptor(page);
  await net.install();

  try {
    const frame = await openCardAndLogin(page, h);
    const ledgerX = h.getLatestLedgerId(BILL_X);

    // 1. Write A1 -> succeeds normally (rev=1, seq=1)
    net.setMode('passthrough');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_A);
    await net.waitForCount(1);
    await expect.poll(() => h.getLedgerRow(ledgerX)?.adoptedRevision).toBe(1);
    const seq1 = h.getLedgerRow(ledgerX)!.adoptedSeq!;

    // 2. Write B2 -> HELD before server (not yet delivered!)
    net.setMode('hold_abort');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_B);
    await net.waitForCount(2);
    const reqB2 = net.captured[1];

    // 3. Write A3 -> REAL server commit, then DROP response!
    net.setMode('hold_commit_then_abort');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_A);
    await net.waitForCount(3);
    const reqA3 = net.captured[2];
    await expect.poll(() => reqA3.committedToServer).toBe(true);
    expect(reqA3.serverStatus).toBe(200);
    const rowAfterA3 = h.getLedgerRow(ledgerX)!;
    expect(rowAfterA3.adoptedRevision).toBe(1); // same text did not bump business rev!
    expect(rowAfterA3.adoptedSeq).toBe(Number(reqA3.body.revisionSeq));
    expect(rowAfterA3.adoptedSeq!).toBeGreaterThan(seq1);

    // Now drop A3's response to browser!
    await net.abortItem(reqA3);
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toBeVisible({ timeout: 5000 });

    // 4. Retry A3 -> MUST return HTTP 200 idempotent with SAME adoptedRevision=1, SAME adoptedSeq, and SAME adoptedAttemptId!
    expect(rowAfterA3.adoptedAttemptId).toBe(reqA3.body.attemptId);
    net.setMode('passthrough');
    const retryRespPromise = page.waitForResponse(
      (resp) => resp.url().includes(`/embed-ledger/${ledgerX}/feedback`) && resp.request().method() === 'POST'
    );
    await frame.getByRole('button', { name: '重试同步台账' }).click();
    const retryResp = await retryRespPromise;
    expect(retryResp.status()).toBe(200);
    const retryJson = (await retryResp.json()) as {
      entry?: { adoptedRevision?: number; adoptedSeq?: number; adoptedAttemptId?: string; finalOpinion?: string };
    };
    expect(retryJson.entry?.adoptedRevision).toBe(1);
    expect(retryJson.entry?.adoptedSeq).toBe(rowAfterA3.adoptedSeq);
    expect(retryJson.entry?.adoptedAttemptId).toBe(reqA3.body.attemptId);
    expect(retryJson.entry?.finalOpinion).toBe(OPINION_A);

    await net.waitForCount(4);
    const retryA3 = net.captured[3];
    expect(retryA3.body.attemptId).toBe(reqA3.body.attemptId);
    expect(retryA3.body.revisionSeq).toBe(reqA3.body.revisionSeq);
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toHaveCount(0, { timeout: 5000 });

    const rowAfterRetry = h.getLedgerRow(ledgerX)!;
    expect(rowAfterRetry.adoptedRevision).toBe(1);
    expect(rowAfterRetry.adoptedSeq).toBe(rowAfterA3.adoptedSeq);
    expect(rowAfterRetry.adoptedAttemptId).toBe(reqA3.body.attemptId);
    expect(rowAfterRetry.finalOpinion).toBe(OPINION_A);

    // 5. Now let delayed B2 actually reach server -> MUST be rejected with 409 STALE_REVISION!
    const b2Resp = await reqB2.route.fetch();
    expect(b2Resp.status()).toBe(409);
    const b2Json = (await b2Resp.json()) as Record<string, unknown>;
    expect(b2Json.code).toBe('STALE_REVISION');
    await reqB2.route.fulfill({ response: b2Resp });
    await page.waitForTimeout(150);

    const finalRow = h.getLedgerRow(ledgerX)!;
    expect(finalRow.finalOpinion).toBe(OPINION_A);
    expect(finalRow.adoptedRevision).toBe(1);
    expect(finalRow.adoptedSeq).toBe(rowAfterA3.adoptedSeq);
    expect(finalRow.adoptedAttemptId).toBe(reqA3.body.attemptId);
    expect((await h.getWfState(page)).writeCalls).toBe(3);
  } finally {
    await ctx.close();
    await h.close();
  }
});

test('P0-2c: Swapped cross-bill (X=B, Y=A) and same-bill re-review different ledgerId stay strictly isolated', async ({ browser }) => {
  test.setTimeout(90000);
  const h = await createHarness();
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  const net = attachFeedbackInterceptor(page);
  await net.install();

  try {
    const frame = await openCardAndLogin(page, h);
    const ledgerX1 = h.getLatestLedgerId(BILL_X);

    // X gets B, delayed commit
    net.setLedgerMode(ledgerX1, 'hold_commit_then_fulfill');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_B);
    await net.waitForCount(1);
    const reqX1 = net.captured[0];
    await expect.poll(() => reqX1.committedToServer).toBe(true);

    // Switch to Y, Y gets A, fails
    await h.setBill(page, BILL_Y);
    await expect(frame.getByText(`#${BILL_Y}`).first()).toBeVisible({ timeout: 15000 });
    await expect.poll(() => h.getLedgerRowsForBill(BILL_Y).length).toBeGreaterThan(0);
    const ledgerY1 = h.getLatestLedgerId(BILL_Y);
    net.setLedgerMode(ledgerY1, 'hold_abort');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_A);
    await net.waitForCount(2);
    const reqY1 = net.captured[1];
    await net.abortItem(reqY1);
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toBeVisible({ timeout: 5000 });
    await expect(frame.getByTestId('e9-other-bills-pending')).toContainText(`#${BILL_X}`);
    await expect(frame.getByTestId('e9-other-bills-pending')).not.toContainText(OPINION_B);

    // Same-bill re-review creates ledgerY2; ledgerY1 remains historical & isolated
    await frame.locator('button[title="重新执行规则预审"]').click();
    await expect.poll(() => h.getLedgerRowsForBill(BILL_Y).length).toBeGreaterThanOrEqual(2);
    const ledgerY2 = h.getLatestLedgerId(BILL_Y);
    expect(ledgerY2).not.toBe(ledgerY1);
    await expect(frame.getByTestId('e9-historical-pending-syncs')).toContainText(ledgerY1);
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toHaveCount(0);

    // Write on ledgerY2 and fail it; releasing X1's delayed HTTP 200 MUST NOT clear Y2's banner!
    net.setLedgerMode(ledgerY2, 'hold_abort');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_B);
    await net.waitForCount(3);
    await net.abortItem(net.captured[2]);
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toContainText(ledgerY2);

    await net.fulfillItem(reqX1);
    await page.waitForTimeout(200);
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toContainText(ledgerY2);
    await expect(frame.getByTestId('e9-historical-pending-syncs')).toContainText(ledgerY1);

    // Retry Y2 only sends Y2; Y1 stays untouched
    net.setLedgerMode(ledgerY2, 'passthrough');
    await frame.getByTestId('e9-pending-ledger-sync').getByRole('button', { name: '重试同步台账' }).click();
    await net.waitForCount(4);
    expect(net.captured[3].ledgerId).toBe(ledgerY2);
    expect(net.captured[3].body.finalOpinion).toBe(OPINION_B);
    await expect.poll(() => h.getLedgerRow(ledgerY2)?.finalOpinion).toBe(OPINION_B);
    expect(h.getLedgerRow(ledgerY1)?.finalOpinion).toBeNull();
  } finally {
    await ctx.close();
    await h.close();
  }
});

test('P1-1b: X -> Y -> X recovery and old waiting feedback vs new opinion success/failure', async ({ browser }) => {
  test.setTimeout(90000);
  const h = await createHarness();
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  const net = attachFeedbackInterceptor(page);
  await net.install();

  try {
    const frame = await openCardAndLogin(page, h);
    const ledgerX = h.getLatestLedgerId(BILL_X);

    // 1. Old opinion A waiting (held), new opinion B succeeds -> late A fail must NOT reactivate retry!
    net.setMode('hold_abort');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_A);
    await net.waitForCount(1);
    const reqOldA = net.captured[0];

    net.setMode('passthrough');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_B);
    await net.waitForCount(2);
    await expect.poll(() => h.getLedgerRow(ledgerX)?.finalOpinion).toBe(OPINION_B);
    await net.abortItem(reqOldA);
    await page.waitForTimeout(150);
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toHaveCount(0);

    // 2. Old opinion A waiting (held commit), new opinion B fails -> releasing old A 200 MUST NOT clear B's retry banner!
    net.setMode('hold_commit_then_fulfill');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_A);
    await net.waitForCount(3);
    const reqWaitA = net.captured[2];
    await expect.poll(() => reqWaitA.committedToServer).toBe(true);

    net.setMode('hold_abort');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_B);
    await net.waitForCount(4);
    const reqNewB = net.captured[3];
    await net.abortItem(reqNewB);
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toContainText(String(reqNewB.body.attemptId));

    await net.fulfillItem(reqWaitA);
    await page.waitForTimeout(150);
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toContainText(String(reqNewB.body.attemptId));

    // 3. Switch X -> Y -> X: pending retry on X stays recoverable strictly on original ledgerX!
    await h.setBill(page, BILL_Y);
    await expect(frame.getByText(`#${BILL_Y}`).first()).toBeVisible({ timeout: 15000 });
    await expect.poll(() => h.getLedgerRowsForBill(BILL_Y).length).toBeGreaterThan(0);
    await expect(frame.getByTestId('e9-other-bills-pending')).toContainText(`#${BILL_X}`);

    await h.setBill(page, BILL_X);
    await expect(frame.getByText(`#${BILL_X}`).first()).toBeVisible({ timeout: 15000 });
    await expect(frame.getByText(ledgerX).first()).toBeVisible({ timeout: 5000 });
    net.setMode('passthrough');
    await frame.getByRole('button', { name: /重试同步台账|补录此历史记录/ }).first().click();
    await net.waitForCount(5);
    expect(net.captured[4].ledgerId).toBe(ledgerX);
    expect(net.captured[4].body.attemptId).toBe(reqNewB.body.attemptId);
    await expect.poll(() => h.getLedgerRow(ledgerX)?.finalOpinion).toBe(OPINION_B);
  } finally {
    await ctx.close();
    await h.close();
  }
});

test('P1-2b: Clear and refill same opinion A committed with dropped response retries HTTP 200 idempotent', async ({ browser }) => {
  test.setTimeout(90000);
  const h = await createHarness();
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  const net = attachFeedbackInterceptor(page);
  await net.install();

  try {
    const frame = await openCardAndLogin(page, h);
    const ledgerX = h.getLatestLedgerId(BILL_X);

    // 1. Write A1 normally (rev=1, seq=1)
    net.setMode('passthrough');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_A);
    await net.waitForCount(1);
    await expect.poll(() => h.getLedgerRow(ledgerX)?.adoptedRevision).toBe(1);

    // 2. Externally clear WfForm comment, refill same A2 -> real server commit, DROP response!
    await h.setWfModelAndTextarea(page, '', '');
    net.setMode('hold_commit_then_abort');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_A);
    await net.waitForCount(2);
    const reqA2 = net.captured[1];
    await expect.poll(() => reqA2.committedToServer).toBe(true);
    const rowAfterA2 = h.getLedgerRow(ledgerX)!;
    expect(rowAfterA2.adoptedRevision).toBe(1);
    expect(rowAfterA2.adoptedSeq).toBe(Number(reqA2.body.revisionSeq));
    expect(rowAfterA2.adoptedAttemptId).toBe(reqA2.body.attemptId);

    await net.abortItem(reqA2);
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toBeVisible({ timeout: 5000 });

    // 3. Retry A2 -> HTTP 200 idempotent, ZERO WfForm rewrite!
    net.setMode('passthrough');
    const retryRespPromise = page.waitForResponse(
      (r) => r.url().includes(`/embed-ledger/${ledgerX}/feedback`) && r.request().method() === 'POST'
    );
    await frame.getByRole('button', { name: '重试同步台账' }).click();
    const retryResp = await retryRespPromise;
    expect(retryResp.status()).toBe(200);
    const retryJson = (await retryResp.json()) as {
      entry?: { adoptedRevision?: number; adoptedSeq?: number; adoptedAttemptId?: string; finalOpinion?: string };
    };
    expect(retryJson.entry?.adoptedRevision).toBe(1);
    expect(retryJson.entry?.adoptedSeq).toBe(rowAfterA2.adoptedSeq);
    expect(retryJson.entry?.adoptedAttemptId).toBe(reqA2.body.attemptId);
    expect(retryJson.entry?.finalOpinion).toBe(OPINION_A);
    expect((await h.getWfState(page)).writeCalls).toBe(2);
  } finally {
    await ctx.close();
    await h.close();
  }
});

test('Boundaries: cancel/reject/truncate3 preserve pending op; single-flight retry; in-flight retry vs new write; logout isolation; 1004/4000/4001 lengths', async ({ browser }) => {
  test.setTimeout(120000);
  const h = await createHarness();
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  const net = attachFeedbackInterceptor(page);
  await net.install();

  try {
    const frame = await openCardAndLogin(page, h);
    const retry = frame.getByRole('button', { name: '重试同步台账' });

    // 1. First write fails -> pending op seq=1
    net.setMode('hold_abort');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_A);
    await net.waitForCount(1);
    const req1 = net.captured[0];
    const ledgerX = req1.ledgerId;
    expect(h.getLedgerRow(ledgerX)?.externalId).toBe(BILL_X);
    await net.abortItem(req1);
    await expect(retry).toBeEnabled();
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toContainText('seq=1');

    // 2a. Cancel overwrite keeps seq=1 intact
    await frame.locator('#embed-opinion').fill(OPINION_B);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(frame.getByRole('button', { name: '取消' })).toBeVisible({ timeout: 3000 });
    await frame.getByRole('button', { name: '取消' }).click();
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toContainText('seq=1');
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toContainText(String(req1.body.attemptId));

    // 2b. WfForm reject keeps seq=1 intact
    await h.setWfRejectMode(page, 'reject');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_B);
    await expect(frame.getByText(/拒绝写入/).first()).toBeVisible({ timeout: 10000 });
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toContainText(String(req1.body.attemptId));

    // 2c. Read-back truncation (3 chars) keeps seq=1 intact
    await h.setWfRejectMode(page, 'truncate3');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_B);
    await expect(frame.getByText(/模型回读全文与目标意见不一致/).first()).toBeVisible({ timeout: 10000 });
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toContainText(String(req1.body.attemptId));
    await h.setWfRejectMode(page, 'none');

    // 3. Rapid double-click on 重试同步台账 sends ONLY 1 request (single-flight)
    net.setMode('hold_commit_then_fulfill');
    await retry.dblclick();
    await net.waitForCount(2);
    await expect.poll(() => net.captured[1].serverStatus).toBe(200);
    await expect(frame.getByTestId('e9-pending-ledger-sync').getByRole('button')).toBeDisabled();
    expect(net.captured.length).toBe(2);
    const reqRetry1 = net.captured[1];
    expect(reqRetry1.body.attemptId).toBe(req1.body.attemptId);

    // 4. While retry1 is in-flight, write new opinion B (fails) -> releasing retry1 200 MUST NOT clear B's banner!
    net.setMode('hold_abort');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_B);
    await net.waitForCount(3);
    const reqB = net.captured[2];
    expect(reqB.body.revisionSeq).toBe(2); // did NOT burn sequences on cancel/reject/truncate3!
    await net.abortItem(reqB);
    await expect(retry).toBeEnabled();
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toContainText(String(reqB.body.attemptId));

    const received = page.waitForResponse(r => r.request() === reqRetry1.route.request());
    await net.fulfillItem(reqRetry1);
    await (await received).finished();
    await page.waitForTimeout(150);
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toContainText(String(reqB.body.attemptId));

    // Complete B cleanly
    net.setMode('passthrough');
    await retry.click();
    await net.waitForCount(4);
    await expect.poll(() => h.getLedgerRow(ledgerX)?.finalOpinion).toBe(OPINION_B);

    // 5. Length checks: 4001 rejected before write; 1004 and 4000 saved verbatim
    const writesBefore4001 = (await h.getWfState(page)).writeCalls;
    await frame.locator('#embed-opinion').fill('长'.repeat(4001));
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(frame.getByText(/超出单次上限 4000 字/)).toBeVisible({ timeout: 3000 });
    expect((await h.getWfState(page)).writeCalls).toBe(writesBefore4001);

    const text1004 = '测'.repeat(1004);
    await fillOpinionAndConfirmIfNeeded(frame, text1004);
    await expect.poll(() => h.getLedgerRow(ledgerX)?.finalOpinion).toBe(text1004);

    const text4000 = '审'.repeat(4000);
    await fillOpinionAndConfirmIfNeeded(frame, text4000);
    await expect.poll(() => h.getLedgerRow(ledgerX)?.finalOpinion).toBe(text4000);

    // 6. Zero plaintext opinion/token/receipt leakage in localStorage/sessionStorage
    const storageDump = await frame.evaluate(() => ({
      ls: JSON.stringify(localStorage),
      ss: JSON.stringify(sessionStorage),
      href: window.location.href,
    }));
    expect(storageDump.ls).not.toContain(OPINION_A);
    expect(storageDump.ls).not.toContain(OPINION_B);
    expect(storageDump.ss).not.toContain(OPINION_A);
    expect(storageDump.ss).not.toContain(OPINION_B);
    expect(storageDump.href).not.toContain(OPINION_A);

    // 7. Create a pending op then logout -> cleared cleanly on login screen & no ghost banner
    net.setMode('hold_abort');
    await fillOpinionAndConfirmIfNeeded(frame, OPINION_A);
    await net.waitForCount(7);
    await net.abortItem(net.captured[6]);
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toBeVisible({ timeout: 5000 });

    await frame.locator('button[title^="退出登录"]').click();
    await expect(frame.locator('#embed-id')).toBeVisible({ timeout: 5000 });
    await h.loginEmbed(frame, 'shen.mz@xinghai.cn');
    await expect(frame.locator('#embed-opinion')).toBeVisible({ timeout: 15000 });
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toHaveCount(0);
    await expect(frame.getByTestId('e9-historical-pending-syncs')).toHaveCount(0);
    await expect(frame.getByTestId('e9-other-bills-pending')).toHaveCount(0);
  } finally {
    await ctx.close();
    await h.close();
  }
});
