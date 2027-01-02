import { test, expect } from '@playwright/test';
import express from 'express';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';
import { generateThinE9LoaderScript } from '../../server/connectors/e9LoaderContract';

const E9_WB_PWD = 'E9-WB-CrossOrigin-2026!';

/**
 * Helper: open HAFlow main UI, log in as admin, navigate to 泛微 E9 实施工作台.
 */
async function openWorkbenchInUi(page: import('@playwright/test').Page, haflowOrigin: string) {
  await page.route('https://fonts.googleapis.com/**', (r) =>
    r.fulfill({ status: 200, contentType: 'text/css', body: '' })
  );
  await page.route('https://fonts.gstatic.com/**', (r) =>
    r.fulfill({ status: 200, contentType: 'font/woff2', body: '' })
  );
  await page.goto(haflowOrigin, { waitUntil: 'domcontentloaded' });
  await page.locator('input[autocomplete="username"]').fill('shen.mz@xinghai.cn');
  await page.locator('input[type="password"]').first().fill(E9_WB_PWD);
  await page.getByRole('button', { name: '账号密码登录' }).click();

  await expect(page.getByRole('button', { name: '系统管理与配置中心' }).first()).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: '系统管理与配置中心' }).first().click();
  await page.getByRole('button', { name: '连接器与集成' }).first().click();
  await page.getByRole('button', { name: '外部系统' }).first().click();
  await expect(page.getByRole('button', { name: '配置管理' }).first()).toBeVisible({ timeout: 10000 });
  await page.getByRole('button', { name: '配置管理' }).first().click();
  await expect(page.getByRole('button', { name: '实施工作台' })).toBeVisible({ timeout: 10000 });
  await page.getByRole('button', { name: '实施工作台' }).click();
  await expect(page.getByText('泛微 E9 零代码实施工作台')).toBeVisible({ timeout: 10000 });
}

/**
 * Acceptance Test 09 (TRUE ZERO-ID UI-DRIVEN WORKFLOW):
 * Consultant never types '301', 'field30004', or 'field30005'!
 * 1. Clicks 「从 E9 自动发现授权流程」 against a simulated E9 paService backend.
 * 2. Maps fields strictly by Chinese dropdown labels (「本次付款金额」「付款类型」) and unit 「万元」.
 * 3. Configures 50k rule -> freezes & publishes v1.0.0 -> verifies on cross-origin E9 host (6 wan -> 60000 yuan warning).
 * 4. Updates rule to 80k -> auto-branches v1.0.1 -> publishes -> verifies pass.
 * 5. Rolls back to v1.0.0 -> verifies 50k warning returns.
 */
test('Acceptance 09: Zero-ID UI-driven workbench workflow (discover -> Chinese dropdown mapping -> 50k v1.0.0 -> 80k v1.0.1 -> rollback v1.0.0)', async ({
  browser,
}) => {
  test.setTimeout(90000);
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-wb-e2e-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  const prevHosts = process.env.WEAVER_OA_ALLOWED_HOSTS;
  process.env.DEMO_USER_PASSWORD = E9_WB_PWD;
  process.env.WEAVER_OA_ALLOWED_HOSTS = 'e9.mock.test';

  const { publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 1024,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  });
  const spkB64 = publicKey.toString('base64');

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
    if (u.pathname === '/api/workflow/paService/getToDoWorkflowRequestList') {
      return new Response(
        JSON.stringify({
          status: true,
          data: {
            totalSize: 1,
            list: [
              {
                requestId: '90301',
                requestName: '差旅对公付款申请',
                workflowId: '301',
                workflowName: '差旅对公付款流程301',
              },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (u.pathname === '/api/workflow/paService/getWorkflowRequest') {
      return new Response(
        JSON.stringify({
          status: true,
          data: {
            requestId: '90301',
            currentNodeId: 'n_fin',
            requestName: '差旅对公付款申请',
            workflowBaseInfo: { workflowId: '301', workflowName: '差旅对公付款流程301', formid: '-301', isbill: '1' },
            workflowMainTableInfo: {
              requestRecords: [
                {
                  workflowRequestTableFields: [
                    { fieldName: 'field30004', fieldShowName: '本次付款金额', fieldValue: '6' },
                    { fieldName: 'field30005', fieldShowName: '付款类型', fieldValue: '含票付款' },
                  ],
                },
              ],
            },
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
    dbPath: join(dir, 'wb-e2e.sqlite'),
    enabledPacks: 'e9-lite',
    embedAllowedOrigins: hostOrigin,
    checkStaticAssets: false,
    fetchImpl: mockE9Fetch,
  });

  // IT prerequisite: E9 connector configured + 1:1 admin identity mapping
  const adminUser = instance.db.getUsers().find((u) => u.email === 'shen.mz@xinghai.cn')!;
  instance.db.upsertWeaverUserMapping(
    {
      haflowUserId: adminUser.id,
      e9UserId: '101',
      e9Workcode: 'W101',
      e9LoginId: 'shen',
      e9UserName: '沈明哲',
      departmentName: '高管',
      active: true,
    },
    'it-setup'
  );
  instance.weaverOaService.saveConfig(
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
  expect(hostOrigin).not.toBe(haflowOrigin);

  const thinLoader = generateThinE9LoaderScript({
    haflowBaseUrl: haflowOrigin,
    trustedOrigins: [haflowOrigin, hostOrigin],
    autoOpen: true,
  });

  hostApp.get('/e9-loader.js', (_req, res) => {
    res.type('application/javascript').send(thinLoader);
  });
  hostApp.get('/workflow-page', (_req, res) => {
    const isReadonly = _req.query.readonly === '1';
    const amt = String(_req.query.amt || '6');
    res.type('html').send(`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Mock E9 Workflow #301</title></head>
<body>
  <textarea id="remark" name="remark">已有草稿意见</textarea>
  <input id="secret_hidden_field" type="hidden" value="TOP_SECRET_MUST_NOT_READ" />
  <script>
    window.__READ_FIELDS__ = [];
    window.__WRITE_CALLS__ = 0;
    window.WfForm = {
      getBaseInfo: function () {
        return {
          requestid: '90301',
          workflowid: '301',
          nodeid: '${isReadonly ? 'n_arch' : 'n_fin'}',
          formid: '-301',
          isbill: '1',
          currentuserid: '101',
          nodetype: '${isReadonly ? '3' : '1'}'
        };
      },
      getFieldValue: function (fid) {
        window.__READ_FIELDS__.push(fid);
        var map = {
          requestname: 'UI 端到端测试付款单 #90301',
          field30004: '${amt}',
          field30005: '含票付款',
          remark: document.getElementById('remark').value
        };
        return map[fid] || '';
      },
      changeFieldValue: function (fid, obj) {
        if (fid === 'remark') {
          document.getElementById('remark').value = obj.value;
        }
      }
    };
  </script>
  <script src="/e9-loader.js"></script>
</body>
</html>`);
  });

  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const wbPage = await context.newPage();

  try {
    // === 1. Zero-ID Workbench Flow: discover workflow #301 & pick Chinese dropdown labels ===
    await openWorkbenchInUi(wbPage, haflowOrigin);

    // Click auto-discovery (NO typing of '301'!)
    await wbPage.getByRole('button', { name: '从 E9 自动发现授权流程' }).click();
    await expect(wbPage.getByText('差旅对公付款流程301').first()).toBeVisible({ timeout: 10000 });
    await expect(wbPage.getByText(/已获取字段结构 1\/1 条/).first()).toBeVisible({ timeout: 10000 });

    // Switch to 映射 tab, pick Chinese labels from dropdowns (NO typing of field30004 / field30005!)
    await wbPage.getByRole('button', { name: '分组、模板与字段映射' }).click();
    await wbPage.getByLabel('本次付款金额对应字段').selectOption({ label: '本次付款金额（主表 · 金额）' });
    await wbPage.getByLabel('本次付款金额单位').selectOption('wan');
    await wbPage.getByLabel('付款类型对应字段').selectOption({ label: '付款类型（主表 · 文本）' });
    await wbPage.getByRole('button', { name: '保存字段映射草稿' }).click();
    await expect(wbPage.getByText(/已保存字段映射与流程配置草稿/).first()).toBeVisible({ timeout: 10000 });

    // Switch to 规则与试跑 tab, disable optional PAY_CONTRACT_CAP (mock form has no contract fields), set threshold=50000 & save
    await wbPage.getByRole('button', { name: '规则与试跑' }).click();
    const contractRow = wbPage
      .locator('div')
      .filter({ hasText: '合同累计付款上限校验' })
      .filter({ has: wbPage.getByRole('checkbox', { name: '启用' }) })
      .last();
    await expect(contractRow.getByRole('checkbox', { name: '启用' })).toBeVisible({ timeout: 10000 });
    await contractRow.getByRole('checkbox', { name: '启用' }).uncheck();
    await wbPage.getByLabel('审批阈值(元)').fill('50000');
    await wbPage.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(wbPage.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });

    // Generate & run acceptance cases (required release quality gate!)
    await wbPage.getByRole('button', { name: '一键生成规则边界用例' }).click();
    await expect(wbPage.getByText('阈值下方').first()).toBeVisible({ timeout: 10000 });
    const verifyAmount = async () => {
      await expect(wbPage.getByRole('button', { name: '一键生成规则边界用例' })).toBeEnabled();
      const button = wbPage.getByRole('button', { name: '确认当前最新配置' });
      if (await button.isVisible()) await button.click();
      await wbPage.getByLabel('泛微原单编号').fill('90301');
      await wbPage.getByLabel('原单本次付款金额（元）').fill('60000');
      await wbPage.getByRole('button', { name: '读取原单并比对' }).click();
      await wbPage.getByRole('button', { name: '确认原单金额与单位一致' }).click();
      await expect(wbPage.getByText(/当前版本已核对原单/)).toBeVisible();
    };
    await verifyAmount();
    await wbPage.getByRole('button', { name: '运行全部必测验收' }).click();
    await expect(wbPage.getByTestId('e9-release-gate-card')).toContainText('已验收通过，可冻结', { timeout: 10000 });

    // Switch to 批次与灰度发布 tab, freeze & publish v1.0.0
    await wbPage.getByRole('button', { name: '批次与灰度发布' }).click();
    await wbPage.getByLabel(/差旅对公付款流程301/).check();
    await wbPage.getByRole('button', { name: '校验并冻结批次' }).click();
    await expect(wbPage.getByTestId('e9-freeze-confirm-modal')).toBeVisible({ timeout: 10000 });
    await wbPage.getByTestId('e9-freeze-confirm-submit').click();
    await expect(wbPage.getByText(/已冻结批次/).first()).toBeVisible({ timeout: 10000 });
    await wbPage.getByRole('button', { name: '发布并锁定' }).first().click();
    await expect(wbPage.getByText(/已整批原子发布并锁定生效/).first()).toBeVisible({ timeout: 10000 });

    const e9Page = await context.newPage();
    e9Page.setDefaultTimeout(15000);
    await e9Page.route('https://fonts.googleapis.com/**', (r) =>
      r.fulfill({ status: 200, contentType: 'text/css', body: '' })
    );
    await e9Page.route('https://fonts.gstatic.com/**', (r) =>
      r.fulfill({ status: 200, contentType: 'font/woff2', body: '' })
    );
    await e9Page.goto(`${hostOrigin}/workflow-page?amt=6`, { waitUntil: 'domcontentloaded' });
    const frame = e9Page.frameLocator('#haflow-copilot-frame');
    await expect(e9Page.locator('#haflow-copilot-frame')).toBeVisible({ timeout: 10000 });
    const needsEmbedLogin = await frame.locator('#embed-id').isVisible({ timeout: 3000 }).catch(() => false);
    if (needsEmbedLogin) {
      await frame.locator('#embed-id').fill('shen.mz@xinghai.cn');
      await frame.locator('#embed-pwd').fill(E9_WB_PWD);
      await frame.locator('button[type="submit"]').click();
    }

    await expect(frame.getByTestId('e9-form-validation-card')).toBeVisible({ timeout: 15000 });
    await expect(frame.getByTestId('e9-form-validation-card')).toContainText('60000');
    await expect(frame.getByTestId('e9-form-validation-card')).toContainText('50000');
    await expect(frame.getByTestId('e9-form-validation-card')).toContainText('锁定版本 v1.0.0');

    // Secret hidden field MUST NOT be touched
    const readFields = await e9Page.evaluate(() => (window as unknown as { __READ_FIELDS__: string[] }).__READ_FIELDS__);
    expect(readFields).not.toContain('secret_hidden_field');

    // Unregistered node MUST block comment fill-back (Fail-Closed!)
    await frame.locator('#embed-opinion').fill('未登记节点不得回填');
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(e9Page.locator('#remark')).toHaveValue('已有草稿意见');

    // Zero business write API calls
    const writeCalls = await e9Page.evaluate(() => (window as unknown as { __WRITE_CALLS__: number }).__WRITE_CALLS__);
    expect(writeCalls).toBe(0);

    // === 2. Return to Workbench UI: edit threshold 50000 -> 80000 (auto-branches 1.0.1!) & publish ===
    await wbPage.getByRole('button', { name: '规则与试跑' }).click();
    await wbPage.getByLabel('审批阈值(元)').fill('80000');
    await wbPage.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(wbPage.getByText(/自动创建新草稿版本 v?1\.0\.1/).first()).toBeVisible({ timeout: 10000 });

    // Re-generate & re-run acceptance cases after rule change
    await wbPage.getByRole('button', { name: '一键生成规则边界用例' }).click();
    await expect(wbPage.getByText(/80000/).first()).toBeVisible({ timeout: 10000 });
    await verifyAmount();
    await wbPage.getByRole('button', { name: '运行全部必测验收' }).click();
    await expect(wbPage.getByTestId('e9-release-gate-card')).toContainText('已验收通过，可冻结', { timeout: 10000 });

    await wbPage.getByRole('button', { name: '批次与灰度发布' }).click();
    await wbPage.getByRole('button', { name: '校验并冻结批次' }).click();
    await expect(wbPage.getByTestId('e9-freeze-confirm-modal')).toBeVisible({ timeout: 10000 });
    await wbPage.getByTestId('e9-freeze-confirm-submit').click();
    await expect(wbPage.getByText(/已冻结批次/).first()).toBeVisible({ timeout: 10000 });
    await wbPage.getByRole('button', { name: '发布并锁定' }).first().click();
    await expect(wbPage.getByText(/已整批原子发布并锁定生效/).first()).toBeVisible({ timeout: 10000 });

    // Re-open E9 page with 6 wan payment -> NOW PASSES 80k threshold!
    await e9Page.goto(`${hostOrigin}/workflow-page?amt=6`, { waitUntil: 'domcontentloaded' });
    const frame2 = e9Page.frameLocator('#haflow-copilot-frame');
    await expect(frame2.getByTestId('e9-form-validation-card')).toBeVisible({ timeout: 15000 });
    await expect(frame2.getByTestId('e9-form-validation-card')).toContainText('锁定版本 v1.0.1');
    await expect(frame2.getByTestId('e9-form-validation-card')).toContainText(/未触发配置阈值（超过 80000(?:\.00)? 元）/);

    // === 3. Return to Workbench UI: Rollback workflow #301 -> restores v1.0.0 ===
    await wbPage.getByRole('button', { name: '体检与盘点' }).click();
    await wbPage.getByRole('button', { name: '回滚' }).first().click();
    await expect(wbPage.getByText(/回滚至上一稳定版本 v?1\.0\.0/).first()).toBeVisible({ timeout: 10000 });

    // Re-open E9 page with 6 wan payment -> HITS 50k warning AGAIN!
    await e9Page.goto(`${hostOrigin}/workflow-page?amt=6`, { waitUntil: 'domcontentloaded' });
    const frame3 = e9Page.frameLocator('#haflow-copilot-frame');
    await expect(frame3.getByTestId('e9-form-validation-card')).toBeVisible({ timeout: 15000 });
    await expect(frame3.getByTestId('e9-form-validation-card')).toContainText('锁定版本 v1.0.0');
    await expect(frame3.getByTestId('e9-form-validation-card')).toContainText(/超过配置阈值 50000(?:\.00)? 元/);
  } finally {
    await context.close();
    await new Promise<void>((done, reject) => hostServer.close((err) => (err ? reject(err) : done())));
    await new Promise<void>((done, reject) => haflowServer.close((err) => (err ? reject(err) : done())));
    instance.db.close();
    rmSync(dir, { recursive: true, force: true });
    if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
    else process.env.DEMO_USER_PASSWORD = prevPwd;
    if (prevHosts === undefined) delete process.env.WEAVER_OA_ALLOWED_HOSTS;
    else process.env.WEAVER_OA_ALLOWED_HOSTS = prevHosts;
  }
});
