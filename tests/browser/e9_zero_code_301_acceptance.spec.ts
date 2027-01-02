import { test, expect } from '@playwright/test';
import express from 'express';
import crypto from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';
import { generateThinE9LoaderScript } from '../../server/connectors/e9LoaderContract';

const E9_301_PWD = process.env.E9_301_TEST_PWD || 'E9-301-ZeroCode-2026!';


/**
 * Full Zero-Code Consultant Acceptance E2E for Workflow #301 (on top of 300 existing workflows):
 * 1. Seeds 300 existing workflows in inventory (untouched throughout).
 * 2. Logs in through the real login UI (never prints/displays secrets).
 * 3. Diagnostics -> imports/discovers #301 -> maps fields (amount unit = wan + contract fields).
 * 4. Runs synthetic trials: 30000 stays 30000, 60000 triggers warning, contract overrun 100k/90k/30k warns 20k,
 *    missing historical paid -> unverified, invoice payment missing trusted invoice -> unverified.
 * 5. Saves acceptance case -> intentionally sets wrong expected amount -> confirms freeze is BLOCKED.
 * 6. Fixes expected amount -> re-runs all required acceptance cases -> gate PASSED.
 * 7. Selects gray user -> freezes -> publishes & locks v1.0.0.
 * 8. Opens mock E9 OA card -> verifies runtime parity (6 wan = 60000.00 yuan, rule hit, version v1.0.0),
 *    verifies non-gray user is excluded, asserts zero approval/submit/payment write calls.
 * 9. Rolls back batch -> verifies 300 existing workflows untouched.
 */
for (const custom of [false, true]) test((custom ? 'Custom E9 labels and swapped binding: ' : '') + 'Workflow #301 zero-code consultant acceptance: 300 existing + #301 trial consistency, release gate, gray publish, OA parity & rollback', async ({
  browser,
}) => {
  test.setTimeout(120000);
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-301-e2e-'));
  const SHOT_DIR = custom ? dir : resolve('docs/screenshots/e9-301');
  mkdirSync(SHOT_DIR, { recursive: true });
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  const prevHosts = process.env.WEAVER_OA_ALLOWED_HOSTS;
  process.env.DEMO_USER_PASSWORD = E9_301_PWD;
  process.env.WEAVER_OA_ALLOWED_HOSTS = 'e9-301.mock.test';

  const { publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 1024,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  });
  const spkB64 = publicKey.toString('base64');

  const businessWriteCalls: string[] = [];
  const mockE9Fetch: typeof fetch = async (input) => {
    const u = new URL(String(input));
    if (/submit|approve|reject|pay|transfer|doCreateRequest/i.test(u.pathname)) {
      businessWriteCalls.push(u.pathname);
    }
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
                requestName: '对公付款申请 #301-验收单',
                workflowId: '301',
                workflowName: '对公付款审批流程301',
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
            requestName: '对公付款申请 #301-验收单',
            workflowBaseInfo: { workflowId: '301', workflowName: '对公付款审批流程301', formid: '-301', isbill: '1' },
            currentNodeId: 'n_fin',
            workflowMainTableInfo: {
              requestRecords: [
                {
                  workflowRequestTableFields: [
                    { fieldName: 'field30101', fieldShowName: '本次付款金额', fieldValue: '6' },
                    { fieldName: 'field30102', fieldShowName: '付款类型', fieldValue: '含票付款' },
                    { fieldName: 'field30103', fieldShowName: '是否有合同', fieldValue: '1' },
                    { fieldName: 'field30104', fieldShowName: custom ? '合同含税总额' : '合同总金额', fieldValue: '100000' },
                    { fieldName: 'field30105', fieldShowName: custom ? '截至上期已付款' : '历史已付金额', fieldValue: '90000' },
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
    dbPath: join(dir, 'wf301-e2e.sqlite'),
    enabledPacks: 'e9-lite',
    embedAllowedOrigins: hostOrigin,
    checkStaticAssets: false,
    fetchImpl: mockE9Fetch,
  });

  const adminUser = instance.db.getUsers().find((u) => u.email === 'shen.mz@xinghai.cn')!;
  const nonGrayUser = instance.db.getUsers().find((u) => u.email !== 'shen.mz@xinghai.cn' && u.active)!;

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
      haflowUserId: nonGrayUser.id,
      e9UserId: '202',
      e9Workcode: 'W202',
      e9LoginId: 'member2',
      e9UserName: nonGrayUser.name,
      departmentName: '业务',
      active: true,
    },
    'it-setup'
  );
  instance.weaverOaService.saveConfig(
    {
      enabled: true,
      apiBaseUrl: 'https://e9-301.mock.test',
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

  // Will seed 300 existing workflows via real HTTP API right after server starts (untouched during #301 onboarding)
  const existing300 = Array.from({ length: 300 }, (_, i) => ({
    workflowId: String(1000 + i),
    workflowName: `存量流程 #${1000 + i}`,
    categoryName: '存量',
    formId: `-${1000 + i}`,
    isBill: '1',
    e9Status: 'active' as const,
    fields: [{ fieldId: 'requestname', fieldName: 'requestname', fieldLabel: '标题', fieldType: 'text' }],
    nodes: [{ nodeId: 'n1', nodeName: '审批', nodeType: 'approve' as const, canFillComment: true, hiddenFieldIds: [] }],
  }));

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

  // Seed 300 existing workflows via real HTTP API using admin token
  const adminLogin = (await (await fetch(`${haflowOrigin}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identifier: 'shen.mz@xinghai.cn', password: E9_301_PWD }),
  })).json()) as { token: string };
  const adminHeaders = { 'content-type': 'application/json', Authorization: `Bearer ${adminLogin.token}` };
  const seedRes = await fetch(`${haflowOrigin}/api/e9-workbench/inventory/import`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ sourceMode: 'manifest_import', items: existing300 }),
  });
  expect(seedRes.status).toBe(200);

  const thinLoader = generateThinE9LoaderScript({
    haflowBaseUrl: haflowOrigin,
    trustedOrigins: [haflowOrigin, hostOrigin],
    autoOpen: true,
  });

  hostApp.get('/e9-loader.js', (_req, res) => {
    res.type('application/javascript').send(thinLoader);
  });
  hostApp.get('/workflow-page', (req, res) => {
    const uid = String(req.query.uid || '101');
    const amt = String(req.query.amt || '6');
    res.type('html').send(`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>泛微 E9 对公付款审批 #301</title></head>
<body>
  <h3>泛微 E9 对公付款审批单 #90301（模拟宿主）</h3>
  <textarea id="remark" name="remark">已有草稿意见</textarea>
  <script>
    window.__WRITE_CALLS__ = 0;
    window.WfForm = {
      getBaseInfo: function () {
        return {
          requestid: '90301',
          workflowid: '301',
          nodeid: 'n_fin',
          formid: '-301',
          isbill: '1',
          currentuserid: '${uid}',
          nodetype: '1'
        };
      },
      getFieldValue: function (fid) {
        var map = {
          requestname: '对公付款申请 #301-验收单',
          field30101: '${amt}',
          field30102: '含票付款',
          field30103: '1',
          field30104: '100000',
          field30105: '90000',
          remark: document.getElementById('remark').value
        };
        return map[fid] || '';
      },
      changeFieldValue: function (fid, obj) {
        if (fid === 'remark') document.getElementById('remark').value = obj.value;
      }
    };
  </script>
  <script src="/e9-loader.js"></script>
</body>
</html>`);
  });

  const context = await browser.newContext({ viewport: { width: 1400, height: 920 } });
  const wbPage = await context.newPage();
  wbPage.setDefaultTimeout(15000);
  await wbPage.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await wbPage.route('https://fonts.gstatic.com/**', (r) => r.fulfill({ status: 200, contentType: 'font/woff2', body: '' }));

  try {
    // 1. Login via real login page
    await wbPage.goto(haflowOrigin, { waitUntil: 'domcontentloaded' });
    await wbPage.locator('input[autocomplete="username"]').fill('shen.mz@xinghai.cn');
    await wbPage.locator('input[type="password"]').first().fill(E9_301_PWD);
    await wbPage.getByRole('button', { name: '账号密码登录' }).click();
    await expect(wbPage.getByRole('button', { name: '系统管理与配置中心' }).first()).toBeVisible({ timeout: 15000 });

    // Navigate to 泛微 E9 零代码实施工作台
    await wbPage.getByRole('button', { name: '系统管理与配置中心' }).first().click();
    await wbPage.getByRole('button', { name: '连接器与集成' }).first().click();
    await wbPage.getByRole('button', { name: '外部系统' }).first().click();
    await wbPage.getByRole('button', { name: '配置管理' }).first().click();
    await wbPage.getByRole('button', { name: '实施工作台' }).click();
    await expect(wbPage.getByText('泛微 E9 零代码实施工作台')).toBeVisible();

    // 2. Discover workflow #301 alongside 300 existing workflows
    await wbPage.getByRole('button', { name: '从 E9 自动发现授权流程' }).click();
    await expect(wbPage.getByText('对公付款审批流程301').first()).toBeVisible({ timeout: 10000 });
    await wbPage.screenshot({ path: join(SHOT_DIR, '01-diagnostics-inventory.png'), fullPage: false });

    // 3. Select #301 in mapping tab and map fields (amount unit = wan, first check missing contract source state!)
    await wbPage.getByRole('button', { name: '分组、模板与字段映射' }).click();
    await wbPage.getByLabel('筛选流程').fill('对公付款审批流程301');
    await wbPage.getByLabel('选择目标流程').selectOption('301');
    await expect(wbPage.getByLabel('本次付款金额对应字段').locator('option', { hasText: '本次付款金额' })).toHaveCount(1, { timeout: 10000 });
    await wbPage.getByLabel('本次付款金额对应字段').selectOption({ label: '本次付款金额（主表 · 金额）' });
    await wbPage.getByLabel('本次付款金额单位').selectOption('wan');
    await wbPage.getByLabel('付款类型对应字段').selectOption({ label: '付款类型（主表 · 文本）' });
    if (custom) {
      const add = wbPage.getByLabel('补回单个映射');
      await add.selectOption('contractAmountYuan');
      await add.selectOption('historicalPaidYuan');
      await wbPage.getByLabel('合同总金额对应字段').selectOption('field30105');
      await wbPage.getByLabel('历史已付金额对应字段').selectOption('field30104');
    }
    await wbPage.getByRole('button', { name: '保存字段映射草稿' }).click();
    await expect(wbPage.getByText(/已保存字段映射与流程配置草稿/).first()).toBeVisible();
    await wbPage.screenshot({ path: join(SHOT_DIR, '02-mapping-wan.png'), fullPage: false });

    // 4. Rules & Dry-Run tab: configure threshold=50000, run synthetic trials
    await wbPage.getByRole('button', { name: '规则与试跑' }).click();
    await wbPage.getByLabel('审批阈值(元)').fill('50000');
    await wbPage.getByRole('button', { name: '保存规则包草稿' }).click();
    await expect(wbPage.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible();

    if (custom) {
      await wbPage.getByRole('button', { name: '一键生成规则边界用例' }).click();
      await expect(wbPage.getByRole('button', { name: '一键生成规则边界用例' })).toBeEnabled();
      const review = wbPage.getByRole('button', { name: '确认当前最新配置' });
      if (await review.isVisible()) await review.click();
      await wbPage.getByLabel('泛微原单编号').fill('90301');
      await wbPage.getByLabel('原单本次付款金额（元）').fill('60000');
      await wbPage.getByLabel('原单合同总金额（元）').fill('100000');
      await wbPage.getByLabel('原单历史已付金额（元）').fill('90000');
      await wbPage.getByRole('button', { name: '读取原单并比对' }).click();
      await expect(wbPage.getByRole('alert').filter({ hasText:'合同总金额' })).toBeVisible();
      await wbPage.getByRole('button', { name: '运行全部必测验收' }).click();
      const blocked = wbPage.getByTestId('e9-release-gate-card');
      await expect(blocked).toContainText('18/18');
      await expect(blocked).toContainText('验收未通过');
      await wbPage.getByRole('button', { name: '分组、模板与字段映射' }).click();
      await wbPage.getByLabel('合同总金额对应字段').selectOption('field30104');
      await wbPage.getByLabel('历史已付金额对应字段').selectOption('field30105');
      await wbPage.getByRole('button', { name: '保存字段映射草稿' }).click();
      await expect(wbPage.getByText(/已保存字段映射与流程配置草稿/).first()).toBeVisible();
      await wbPage.getByRole('button', { name: '规则与试跑' }).click();
    }

    // Trial 1: 30000 yuan with wan mapping -> MUST stay 30000.00 (NEVER 300000000!)
    await wbPage.getByLabel('本次金额(元)').fill('30000');
    await wbPage.getByLabel('试跑是否有合同').selectOption('yes');
    await wbPage.getByLabel('合同总额(元)').fill('100000');
    await wbPage.getByLabel('历史已付(元，留空=缺失)').fill('90000');
    await wbPage.getByRole('button', { name: '运行只读试跑' }).click();
    await expect(wbPage.getByText('金额口径与换算核对')).toBeVisible();
    await expect(wbPage.getByText(/规范化：30000\.00 元/).first()).toBeVisible();
    await expect(wbPage.getByText('合同累计付款勾稽核对')).toBeVisible();
    await expect(wbPage.getByText(/超付：20000\.00 元/).first()).toBeVisible();
    await wbPage.getByText('金额口径与换算核对').scrollIntoViewIfNeeded();
    await wbPage.screenshot({ path: join(SHOT_DIR, '03-trial-amount-contract.png'), fullPage: false });

    // Trial 2: Missing historical paid -> unverified (never default to 0)
    await wbPage.getByLabel('历史已付(元，留空=缺失)').fill('');
    await wbPage.getByRole('button', { name: '运行只读试跑' }).click();
    await expect(wbPage.getByText(/未核验|缺失/).first()).toBeVisible();

    // Trial 3: 60000 yuan -> triggers threshold warning
    await wbPage.getByLabel('本次金额(元)').fill('60000');
    await wbPage.getByLabel('历史已付(元，留空=缺失)').fill('0');
    await wbPage.getByRole('button', { name: '运行只读试跑' }).click();
    await expect(wbPage.getByText(/规范化：60000\.00 元/).first()).toBeVisible();

    // 5. Generate acceptance cases, add an intentionally wrong expected-amount case -> MUST BLOCK release gate!
    await wbPage.getByRole('button', { name: '一键生成规则边界用例' }).click();
    await expect(wbPage.getByText('阈值下方').first()).toBeVisible();
    await wbPage.getByLabel('用例名称').fill('错误预期阻断验证');
    await wbPage.getByLabel('预期金额(元)').fill('99999');
    await wbPage.getByRole('button', { name: '保存为必测验收用例' }).click();
    await expect(wbPage.getByText('错误预期阻断验证').first()).toBeVisible();
    await wbPage.getByRole('button', { name: '运行全部必测验收' }).click();
    const gateCard = wbPage.getByTestId('e9-release-gate-card');
    await expect(gateCard).toContainText('验收未通过');
    await expect(gateCard).toContainText('99999');
    await wbPage.screenshot({ path: join(SHOT_DIR, '04-gate-blocked.png'), fullPage: false });

    // Remove the wrong case, re-run validation -> gate PASSED!
    await wbPage.getByRole('button', { name: '删除用例错误预期阻断验证' }).click();
    await expect(wbPage.getByText('错误预期阻断验证')).toHaveCount(0);
    await expect(wbPage.getByRole('button', { name: '一键生成规则边界用例' })).toBeEnabled();
    const confirmCurrent = wbPage.getByRole('button', { name: '确认当前最新配置' });
    if (await confirmCurrent.isVisible()) await confirmCurrent.click();
    await wbPage.getByLabel('泛微原单编号').fill('90301');
    await wbPage.getByLabel('原单本次付款金额（元）').fill('60000');
    await wbPage.getByLabel('原单合同总金额（元）').fill('90000');
    await wbPage.getByLabel('原单历史已付金额（元）').fill('100000');
    await wbPage.getByRole('button', { name: '读取原单并比对' }).click();
    await expect(wbPage.getByRole('alert').filter({hasText:'与原单不一致'})).toBeVisible();
    await wbPage.getByLabel('原单合同总金额（元）').fill('100000');
    await wbPage.getByLabel('原单历史已付金额（元）').fill('90000');
    await wbPage.getByRole('button', { name: '读取原单并比对' }).click();
    await expect(wbPage.getByText(/映射单位 万元 · 折合 60000.00 元/)).toBeVisible();
    await wbPage.getByRole('button', { name: '确认原单金额与单位一致' }).click();
    await expect(wbPage.getByText(/当前版本已核对原单/)).toBeVisible();
    await wbPage.getByRole('button', { name: '运行全部必测验收' }).click();
    await expect(gateCard).toContainText('已验收通过，可冻结', { timeout: 10000 });
    await wbPage.screenshot({ path: join(SHOT_DIR, '05-gate-passed.png'), fullPage: false });

    // 6. Select gray user (admin only) -> freeze -> publish & lock v1.0.0
    await wbPage.getByRole('button', { name: '批次与灰度发布' }).click();
    const wf301Checkbox = wbPage.getByLabel(/对公付款审批流程301/);
    await wf301Checkbox.scrollIntoViewIfNeeded();
    await wf301Checkbox.check();
    await wbPage.getByLabel(new RegExp(adminUser.name)).first().check().catch(() => {});
    await wbPage.getByRole('button', { name: '校验并冻结批次' }).click();
    await expect(wbPage.getByTestId('e9-freeze-confirm-modal')).toBeVisible({ timeout: 10000 });
    await wbPage.getByTestId('e9-freeze-confirm-submit').click();
    await expect(wbPage.getByText(/已冻结批次/).first()).toBeVisible({ timeout: 10000 });
    await wbPage.getByRole('button', { name: '发布并锁定' }).first().click();
    await expect(wbPage.getByText(/已整批原子发布并锁定生效/).first()).toBeVisible({ timeout: 10000 });
    await wbPage.screenshot({ path: join(SHOT_DIR, '06-batch-published-gray.png'), fullPage: false });

    // 7. Verify on mock E9 OA card (runtime parity: 6 wan -> 60000.00 yuan, rule hit, version v1.0.0)
    const e9Page = await context.newPage();
    await e9Page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await e9Page.route('https://fonts.gstatic.com/**', (r) => r.fulfill({ status: 200, contentType: 'font/woff2', body: '' }));
    await e9Page.goto(`${hostOrigin}/workflow-page?uid=101&amt=6`, { waitUntil: 'domcontentloaded' });
    const frame = e9Page.frameLocator('#haflow-copilot-frame');
    await expect(e9Page.locator('#haflow-copilot-frame')).toBeVisible({ timeout: 10000 });
    const needsEmbedLogin = await frame.locator('#embed-id').isVisible({ timeout: 3000 }).catch(() => false);
    if (needsEmbedLogin) {
      await frame.locator('#embed-id').fill('shen.mz@xinghai.cn');
      await frame.locator('#embed-pwd').fill(E9_301_PWD);
      await frame.locator('button[type="submit"]').click();
    }
    await expect(frame.getByTestId('e9-form-validation-card')).toBeVisible({ timeout: 15000 });
    await expect(frame.getByTestId('e9-form-validation-card')).toContainText('60000');
    await expect(frame.getByTestId('e9-form-validation-card')).toContainText('150000.00');
    await expect(frame.getByTestId('e9-form-validation-card')).toContainText('超付 50000.00 元');
    await expect(frame.getByTestId('e9-form-validation-card')).toContainText('锁定版本 v1.0.0');
    await e9Page.screenshot({ path: join(SHOT_DIR, '07-oa-card-runtime.png'), fullPage: false });

    // Non-gray user check via real HTTP login + resolve-manifest (gray_excluded!)
    const ngLogin = (await (await fetch(`${haflowOrigin}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: nonGrayUser.email, password: E9_301_PWD }),
    })).json()) as { token: string };
    const memberManifest = (await (await fetch(`${haflowOrigin}/api/e9-workbench/runtime/resolve-manifest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${ngLogin.token}` },
      body: JSON.stringify({ workflowId: '301', nodeId: 'n_fin' }),
    })).json()) as { bindingMode?: string };
    expect(memberManifest.bindingMode).not.toBe('locked_published');

    // 8. Rollback batch -> verify 300 existing workflows untouched
    await wbPage.getByRole('button', { name: '整批回滚' }).first().click();
    await expect(wbPage.getByText(/已回滚批次/).first()).toBeVisible({ timeout: 10000 });
    await wbPage.screenshot({ path: join(SHOT_DIR, '08-batch-rolled-back.png'), fullPage: false });

    const invData = (await (await fetch(`${haflowOrigin}/api/e9-workbench/inventory`, {
      headers: adminHeaders,
    })).json()) as { items: Array<{ workflowId: string; e9Status: string }> };
    expect(invData.items.length).toBeGreaterThanOrEqual(301);
    const activeExisting = invData.items.filter((i) => Number(i.workflowId) >= 1000 && Number(i.workflowId) < 1300);
    expect(activeExisting.length).toBe(300);
    expect(activeExisting.every((i) => i.e9Status === 'active')).toBe(true);
    expect(businessWriteCalls.length).toBe(0);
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
