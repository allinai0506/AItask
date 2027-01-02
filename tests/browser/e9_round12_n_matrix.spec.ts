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

const TEST_PWD = 'E9-R12-Browser-2026!';
const BILL_X = '90301';
const BILL_Y = '90302';
const OPINION_A = '合同有变，暂缓付款';
const OPINION_B = '合同已核对，同意付款';
const OPINION_C = '需核对合同原件';

interface MockBillState {
  requestId: string;
  title: string;
  pageAmount: string;
  restAmount: string;
  paymentType: string;
  nodeId: string;
  nodeType: string;
}

interface R12Harness {
  haflowOrigin: string;
  hostOrigin: string;
  instance: ReturnType<typeof createHAFlowApp>;
  ownerId: string;
  otherId: string;
  bills: Record<string, MockBillState>;
  setMappingActive: (active: boolean, e9UserId?: string) => void;
  setSharedMapping: (shared: boolean) => void;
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

async function createR12Harness(): Promise<R12Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r12-e2e-'));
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
    dbPath: join(dir, 'r12-e2e.sqlite'),
    enabledPacks: 'e9-lite',
    embedAllowedOrigins: hostOrigin,
    checkStaticAssets: false,
    fetchImpl: mockE9Fetch,
  });

  const users = instance.db.getUsers();
  const owner = users.find((u) => u.email === 'shen.mz@xinghai.cn')!;
  const other = users.find((u) => u.id !== owner.id)!;

  const setMappingActive = (active: boolean, e9UserId = '101') => {
    instance.db.upsertWeaverUserMapping(
      {
        haflowUserId: owner.id,
        e9UserId,
        e9Workcode: `W${e9UserId}`,
        e9LoginId: 'shen',
        e9UserName: owner.name,
        departmentName: '财务',
        active,
      },
      'it-setup'
    );
  };
  const setSharedMapping = (shared: boolean) => {
    instance.db.upsertWeaverUserMapping(
      {
        haflowUserId: other.id,
        e9UserId: shared ? '101' : '102',
        e9Workcode: shared ? 'W101' : 'W102',
        e9LoginId: 'other',
        e9UserName: other.name,
        departmentName: '财务',
        active: true,
      },
      'it-setup'
    );
  };
  setMappingActive(true, '101');
  setSharedMapping(false);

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

  // Configure ordinary prepayment fixture cleanly in temp DB:
  // 100 yuan (page === REST) -> suggest_approve; 90,000 page vs 100 REST -> data conflict must_review.
  // NOTE: seed via GET profile then keep rules.length > 0 with enabled: false so starter rules are not re-seeded.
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
      batchName: 'R12 E2E Batch',
      workflowIds: ['301'],
      expectedConfigurations: await fetchExpectedConfigurations(haflowOrigin, ['301'], authHeaders),
      grayScope: { workflowIds: ['301'], userIds: [owner.id, other.id] },
      confirmationNotes: 'r12-e2e',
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
    otherId: other.id,
    bills,
    setMappingActive,
    setSharedMapping,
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
        const w = window as unknown as { __R12_NOTICES__: string[]; __R12_OBS__?: MutationObserver };
        w.__R12_NOTICES__ = [];
        if (w.__R12_OBS__) w.__R12_OBS__.disconnect();
        const record = () => {
          document.querySelectorAll('[role="status"]').forEach((el) => {
            const txt = (el.textContent || '').trim();
            if (txt && w.__R12_NOTICES__[w.__R12_NOTICES__.length - 1] !== txt) {
              w.__R12_NOTICES__.push(txt);
            }
          });
        };
        w.__R12_OBS__ = new MutationObserver(record);
        w.__R12_OBS__.observe(document.body, { childList: true, subtree: true, characterData: true });
        record();
      });
    },
    readCapturedNotices: async (frame) =>
      frame.evaluate(() => [...((window as unknown as { __R12_NOTICES__?: string[] }).__R12_NOTICES__ || [])]),
    clearCapturedNotices: async (frame) => {
      await frame.evaluate(() => {
        (window as unknown as { __R12_NOTICES__: string[] }).__R12_NOTICES__ = [];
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
      // Chromium can keep speculative sockets open until page teardown, which follows this finally.
      await Promise.all([hostServer, haflowServer].map(server => new Promise<void>((resolve) => {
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

async function openEmbedFrame(page: Page, env: R12Harness): Promise<Frame> {
  await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await page.route('https://fonts.gstatic.com/**', (r) => r.fulfill({ status: 200, contentType: 'font/woff2', body: '' }));
  await page.goto(`${env.hostOrigin}/workflow-page?requestid=${BILL_X}&workflowid=301`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('iframe')).toBeVisible({ timeout: 15000 });
  const frameHandle = await page.locator('iframe').elementHandle();
  const frame = await frameHandle!.contentFrame();
  expect(frame).not.toBeNull();
  return frame!;
}

test('N17-N24 & P0: held X re-review (both risk directions) released after Y loads MUST NOT overwrite Y or target X on Ignore', async ({ page }) => {
  test.setTimeout(90_000);
  const env = await createR12Harness();
  try {
    // Direction 1: X is must_review (page 90000 vs REST 100), Y is suggest_approve (100 vs 100)
    // Direction 2: X is suggest_approve (100 vs 100), Y is must_review (page 90000 vs REST 100)
    for (const direction of [
      { name: 'must_review->suggest_approve', xAmt: '90000', yAmt: '100', xBadge: '必须亲审', yBadge: '建议通过' },
      { name: 'suggest_approve->must_review', xAmt: '100', yAmt: '90000', xBadge: '建议通过', yBadge: '必须亲审' },
    ]) {
      env.bills[BILL_X].pageAmount = direction.xAmt;
      env.bills[BILL_Y].pageAmount = direction.yAmt;

      let holdNextXReview = false;
      let heldXRoute: { route: Route; body: string; status: number } | null = null;
      let heldXTriggered!: () => void;
      const heldXReady = new Promise<void>((r) => { heldXTriggered = r; });

      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await page.route('**/api/approval-agent/embed-pre-review', async (route) => {
        const reqBody = JSON.parse(route.request().postData() || '{}') as { externalId?: string };
        if (holdNextXReview && reqBody.externalId === BILL_X) {
          holdNextXReview = false;
          const resp = await route.fetch();
          const txt = await resp.text();
          heldXRoute = { route, body: txt, status: resp.status() };
          heldXTriggered();
          return; // Hold response intentionally!
        }
        await route.continue();
      });

      const frame = await openEmbedFrame(page, env);
      await env.setBillPageAmount(page, BILL_X, direction.xAmt);
      await env.setBillPageAmount(page, BILL_Y, direction.yAmt);

      await Promise.race([
        frame.locator('#embed-id').waitFor({ state: 'visible', timeout: 15000 }).catch(() => {}),
        frame.getByText(`#${BILL_X}`).first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {}),
      ]);
      if (await frame.locator('#embed-id').isVisible()) {
        await env.loginEmbed(frame);
      }
      await expect(frame.getByText(`#${BILL_X}`).first()).toBeVisible({ timeout: 15000 });
      await expect(frame.getByText(direction.xBadge, { exact: true })).toBeVisible({ timeout: 15000 });
      await env.installNoticeObserver(frame);

      // Trigger manual re-review on X and HOLD its HTTP response after server persists it
      holdNextXReview = true;
      await frame.getByTitle('重新执行规则预审').click();
      await heldXReady;
      expect(heldXRoute).not.toBeNull();
      const heldXLedgerId = (JSON.parse(heldXRoute!.body) as { ledgerId: string }).ledgerId;
      expect(heldXLedgerId).toBeTruthy();

      // Switch to Y and wait for Y to finish loading completely
      await env.switchBill(page, BILL_Y);
      await expect(frame.getByText(`#${BILL_Y}`).first()).toBeVisible({ timeout: 15000 });
      await expect(frame.getByText(direction.yBadge, { exact: true })).toBeVisible({ timeout: 15000 });

      const yDraftBefore = await frame.locator('#embed-opinion').inputValue();
      const yLedgerId = env.getLatestLedgerId(BILL_Y);
      expect(yLedgerId).toBeTruthy();
      expect(yLedgerId).not.toBe(heldXLedgerId);
      await env.clearCapturedNotices(frame);

      // Release held X response (may already be aborted by AbortController — ignoreErrors cleanly!)
      try {
        await heldXRoute!.route.fulfill({
          status: heldXRoute!.status,
          contentType: 'application/json',
          body: heldXRoute!.body,
        });
      } catch {
        // Expected if browser already aborted stale X fetch on context switch
      }
      await page.waitForTimeout(300);

      // Immediately assert Y's header, decision badge, opinion draft, and Ignore button belong strictly to Y!
      await expect(frame.getByText(`#${BILL_Y}`).first()).toBeVisible();
      await expect(frame.getByText(direction.yBadge, { exact: true })).toBeVisible();
      expect(await frame.locator('#embed-opinion').inputValue()).toBe(yDraftBefore);
      await expect(frame.getByRole('button', { name: '忽略' })).toBeEnabled();
      expect(await env.readCapturedNotices(frame)).toEqual([]);

      // Now click Ignore on Y -> MUST update ONLY Y's ledger, leaving held X untouched!
      const [ignResp] = await Promise.all([
        page.waitForResponse((r) => r.url().includes('/feedback') && r.request().method() === 'POST'),
        frame.getByRole('button', { name: '忽略' }).click(),
      ]);
      expect(ignResp.url()).toContain(`/embed-ledger/${yLedgerId}/feedback`);
      expect((JSON.parse(ignResp.request().postData() || '{}') as { requestId?: string }).requestId).toBe(BILL_Y);
      expect(ignResp.status()).toBe(200);
      await expect(frame.getByText('已忽略')).toBeVisible({ timeout: 10000 });

      expect(env.getLedgerRow(yLedgerId)?.feedbackAction).toBe('ignored');
      expect(env.getLedgerRow(heldXLedgerId)?.feedbackAction).toBeNull();
    }
  } finally {
    await env.close();
  }
});

test('N01-N03 & P1-B: manual retry & historical backfill toast MUST NOT leak after switching bills; other bill shows count-only summary', async ({ page }) => {
  test.setTimeout(90_000);
  const env = await createR12Harness();
  try {
    let failFirst = true;
    let holdRetry = false;
    let heldRetry: Route | null = null;
    let retryHeld!: () => void;
    const retryReady = new Promise<void>((r) => { retryHeld = r; });

    await page.route('**/api/approval-agent/embed-ledger/*/feedback', async (route) => {
      if (failFirst) {
        failFirst = false;
        await route.abort('failed');
        return;
      }
      if (holdRetry) {
        holdRetry = false;
        heldRetry = route;
        retryHeld();
        return;
      }
      await route.continue();
    });

    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过')).toBeVisible({ timeout: 15000 });
    await frame.locator('#embed-opinion').fill(OPINION_A);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toBeVisible({ timeout: 10000 });

    const wfBefore = await env.getWfState(page);
    expect(wfBefore.modelRemark).toBe(OPINION_A);

    // Click manual retry, HOLD response, then switch to Y BEFORE response returns!
    holdRetry = true;
    await frame.getByRole('button', { name: '重试同步台账' }).click();
    await retryReady;

    await env.switchBill(page, BILL_Y);
    await expect(frame.getByText(`#${BILL_Y}`).first()).toBeVisible({ timeout: 15000 });
    await expect(frame.getByText('建议通过')).toBeVisible({ timeout: 15000 });
    // Other bill summary contains ONLY bill ID and count — NEVER OPINION_A text!
    const otherSummary = await frame.getByTestId('e9-other-bills-pending').textContent();
    expect(otherSummary).toContain(`#${BILL_X}`);
    expect(otherSummary).not.toContain(OPINION_A);
    await env.clearCapturedNotices(frame);

    // Release delayed retry for X while viewing Y -> MUST NOT flash toast on Y!
    await heldRetry!.continue();
    await page.waitForTimeout(350);
    const noticesOnY = await env.readCapturedNotices(frame);
    expect(noticesOnY.some((n) => n.includes('已回填') || n.includes('补录') || n.includes('同步'))).toBe(false);

    // Verify server ledger X DID commit and WfForm write count stayed 1 (no rewrite!)
    const lx = env.getLatestLedgerId(BILL_X);
    expect(env.getLedgerRow(lx)?.finalOpinion).toBe(OPINION_A);
    expect((await env.getWfState(page)).writeCalls).toBe(1);
    await expect(frame.getByTestId('e9-other-bills-pending')).toHaveCount(0);
  } finally {
    await env.close();
  }
});

test('N09-N12 & P1-A: disabled E9 mapping blocks retry/backfill with 403 auth_blocked UI, zero auto-retry, and clears on logout', async ({ page }) => {
  test.setTimeout(90_000);
  const env = await createR12Harness();
  try {
    let failFirst = true;
    let feedbackPostCount = 0;
    await page.route('**/api/approval-agent/embed-ledger/*/feedback', async (route) => {
      feedbackPostCount += 1;
      if (failFirst) {
        failFirst = false;
        await route.abort('failed');
        return;
      }
      await route.continue();
    });

    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过')).toBeVisible({ timeout: 15000 });
    await frame.locator('#embed-opinion').fill(OPINION_B);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toBeVisible({ timeout: 10000 });

    const lx = env.getLatestLedgerId(BILL_X);
    expect(env.getLedgerRow(lx)?.feedbackAction).toBeNull();

    // Disable user's E9 mapping while HAFlow login remains valid!
    env.setMappingActive(false);

    const [retryResp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/feedback') && r.request().method() === 'POST'),
      frame.getByRole('button', { name: '重试同步台账' }).click(),
    ]);
    const origStatus = retryResp.headers()['x-haflow-original-status'];
    expect(retryResp.status() === 403 || (retryResp.status() === 422 && origStatus === '403')).toBe(true);
    const retryBody = (await retryResp.json()) as { code?: string };
    expect(retryBody.code).toBe('E9_USER_MAPPING_INVALID');
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toContainText('权限校验失败');
    expect(env.getLedgerRow(lx)?.feedbackAction).toBeNull();
    expect(env.getLedgerRow(lx)?.adoptedSeq).toBe(0);

    // Confirm NO auto-retry fires after auth_blocked
    const countAfter403 = feedbackPostCount;
    await page.waitForTimeout(800);
    expect(feedbackPostCount).toBe(countAfter403);

    // Logout clears auth_blocked state cleanly
    await frame.getByTitle(/退出登录/).click();
    await expect(frame.locator('#embed-id')).toBeVisible({ timeout: 10000 });
    env.setMappingActive(true);
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过')).toBeVisible({ timeout: 15000 });
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toHaveCount(0);
  } finally {
    await env.close();
  }
});

test('N13-N16 & P1-C: 204, 200 {}, 200 HTML, and mismatched receipt NEVER mark synced or rewrite WfForm; N16 reload memory boundary verified', async ({ page }) => {
  test.setTimeout(90_000);
  const env = await createR12Harness();
  try {
    const modeQueue: Array<'204' | 'empty_obj' | 'html' | 'bad_seq' | 'real'> = ['204', 'empty_obj', 'html', 'bad_seq', 'real'];
    await page.route('**/api/approval-agent/embed-ledger/*/feedback', async (route) => {
      const mode = modeQueue.shift() || 'real';
      if (mode === '204') {
        await route.fulfill({ status: 204, body: '' });
        return;
      }
      if (mode === 'empty_obj') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
        return;
      }
      if (mode === 'html') {
        await route.fulfill({ status: 200, contentType: 'text/html', body: '<html>login</html>' });
        return;
      }
      if (mode === 'bad_seq') {
        const resp = await route.fetch();
        const json = (await resp.json()) as { entry: Record<string, unknown> };
        json.entry.adoptedSeq = 999; // tampered mismatch
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(json) });
        return;
      }
      await route.continue();
    });

    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await expect(frame.getByText('建议通过')).toBeVisible({ timeout: 15000 });
    await frame.locator('#embed-opinion').fill(OPINION_C);
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();

    // After 204 -> MUST remain pending_retry (NOT synced!)
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toBeVisible({ timeout: 10000 });
    expect((await env.getWfState(page)).writeCalls).toBe(1);

    // Retry -> 200 {} -> MUST remain pending_retry!
    await frame.getByRole('button', { name: '重试同步台账' }).click();
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toContainText('entry');
    expect((await env.getWfState(page)).writeCalls).toBe(1);

    // Retry -> 200 HTML -> MUST remain pending_retry!
    await frame.getByRole('button', { name: '重试同步台账' }).click();
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toContainText('非 JSON');
    expect((await env.getWfState(page)).writeCalls).toBe(1);

    // Retry -> mismatched adoptedSeq (999) -> MUST remain pending_retry!
    await frame.getByRole('button', { name: '重试同步台账' }).click();
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toContainText('999');
    expect((await env.getWfState(page)).writeCalls).toBe(1);

    // Final retry -> real matching receipt -> syncs cleanly without rewriting WfForm!
    await frame.getByRole('button', { name: '重试同步台账' }).click();
    await expect(frame.getByTestId('e9-pending-ledger-sync')).toHaveCount(0, { timeout: 10000 });
    await expect(frame.getByText('改写后采纳草稿（已同步台账，待泛微人工提交）')).toBeVisible();
    expect((await env.getWfState(page)).writeCalls).toBe(1);

    // N16 boundary: page reload wipes in-memory pending store (expected documented boundary) while server DB preserves synced truth
    await page.reload();
    await expect(page.locator('iframe')).toBeVisible({ timeout: 15000 });
    const row = env.getLedgerRow(env.getLatestLedgerId(BILL_X));
    expect(row?.finalOpinion).toBe(OPINION_C);
  } finally {
    await env.close();
  }
});

test('Variants: X->Y->X stale isolation, old fail/finally while Y loads, and logout+re-login same user invalidates old callbacks', async ({ page }) => {
  test.setTimeout(90_000);
  const env = await createR12Harness();
  try {
    let holdOldX = false;
    let oldXRoute: Route | null = null;
    let oldXHeld!: () => void;
    const oldXReady = new Promise<void>((r) => { oldXHeld = r; });

    await page.route('**/api/approval-agent/embed-pre-review', async (route) => {
      const b = JSON.parse(route.request().postData() || '{}') as { externalId?: string };
      if (holdOldX && b.externalId === BILL_X) {
        holdOldX = false;
        oldXRoute = route;
        oldXHeld();
        return;
      }
      await route.continue();
    });

    const frame = await openEmbedFrame(page, env);
    await env.loginEmbed(frame);
    await expect(frame.getByText(`#${BILL_X}`).first()).toBeVisible({ timeout: 15000 });
    await expect(frame.getByText('建议通过')).toBeVisible({ timeout: 15000 });

    // Trigger held re-review on X, switch X -> Y -> X (where new X is must_review!)
    holdOldX = true;
    await frame.getByTitle('重新执行规则预审').click();
    await oldXReady;

    await env.switchBill(page, BILL_Y);
    await expect(frame.getByText(`#${BILL_Y}`).first()).toBeVisible({ timeout: 15000 });

    await env.setBillPageAmount(page, BILL_X, '90000');
    await env.switchBill(page, BILL_X);
    await expect(frame.getByText(`#${BILL_X}`).first()).toBeVisible({ timeout: 15000 });
    await expect(frame.getByText('必须亲审', { exact: true })).toBeVisible({ timeout: 15000 });

    // Release old X 500 error (old fail/finally) -> MUST NOT clear new X's must_review or show error alert!
    try {
      await oldXRoute!.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'STALE_BOOM' }) });
    } catch {
      // Expected if aborted
    }
    await page.waitForTimeout(300);
    await expect(frame.getByText('必须亲审', { exact: true })).toBeVisible();
    await expect(frame.getByText('STALE_BOOM')).toHaveCount(0);

    // Logout & re-login SAME user invalidates old callbacks cleanly
    await frame.getByTitle(/退出登录/).click();
    await expect(frame.locator('#embed-id')).toBeVisible({ timeout: 10000 });
    await env.loginEmbed(frame);
    await expect(frame.getByText(`#${BILL_X}`).first()).toBeVisible({ timeout: 15000 });
    await expect(frame.getByText('必须亲审', { exact: true })).toBeVisible({ timeout: 15000 });
  } finally {
    await env.close();
  }
});
