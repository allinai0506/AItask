import { test, expect } from '@playwright/test';
import { fetchExpectedRevision } from '../helpers/e9RevisionHelper.ts';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';

const TEST_PWD = process.env.E9_R18_TEST_PWD || 'E9-R18-Playwright-2026!';

async function bootUiServer() {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r18-e2e-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'r18-e2e.sqlite'),
    enabledPacks: 'e9-lite',
    checkStaticAssets: false,
  });

  const distIndex = resolve('dist/index.html');
  instance.app.use(express.static(resolve('dist')));
  instance.app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(distIndex);
  });

  const server = await new Promise<ReturnType<typeof instance.app.listen>>((ready) => {
    const s = instance.app.listen(0, '127.0.0.1', () => ready(s));
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const loginToken = async (identifier: string) => {
    const resp = await fetch(`${origin}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password: TEST_PWD }),
    });
    const body = (await resp.json()) as { token: string };
    return body.token;
  };

  const cleanup = async () => {
    await new Promise<void>((r) => server.close(() => r()));
    instance.db.close();
    rmSync(dir, { recursive: true, force: true });
    if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
    else process.env.DEMO_USER_PASSWORD = prevPwd;
  };

  return { origin, instance, loginToken, cleanup };
}

async function openWorkbenchViaUi(page: import('@playwright/test').Page, origin: string, email: string) {
  await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await page.route('https://fonts.gstatic.com/**', (r) => r.fulfill({ status: 200, contentType: 'font/woff2', body: '' }));
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.locator('input[autocomplete="username"]').fill(email);
  await page.locator('input[type="password"]').first().fill(TEST_PWD);
  await page.getByRole('button', { name: '账号密码登录' }).click();

  const sysBtn = page.getByRole('button', { name: '系统管理与配置中心' }).first();
  const connBtn = page.getByRole('button', { name: /连接器与(系统)?集成/ }).first();
  await expect(sysBtn.or(connBtn)).toBeVisible({ timeout: 15000 });
  if (await sysBtn.isVisible().catch(() => false)) {
    await sysBtn.click();
  }
  await expect(connBtn).toBeVisible({ timeout: 10000 });
  await connBtn.click();
  const extTab = page.getByRole('button', { name: '外部系统' }).first();
  if (await extTab.isVisible().catch(() => false)) {
    await extTab.click();
  }
  await page.getByRole('button', { name: '配置管理' }).first().click();
  await page.getByRole('button', { name: '实施工作台' }).click();
  await expect(page.getByText('泛微 E9 零代码实施工作台')).toBeVisible({ timeout: 15000 });
}

test('Round 18 browser acceptance: delayed /detail race (P0-01), unverified hit rejection (P0-02), INTEGRATION_ADMIN UI (P1-01), and threshold fill_missing (P1-02)', async ({
  browser,
}) => {
  test.setTimeout(120000);
  const { origin, loginToken, cleanup } = await bootUiServer();

  try {
    const adminToken = await loginToken('shen.mz@xinghai.cn');

    // Seed workflow #301 with initial amount unit = yuan and threshold = 50000
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };
    await fetch(`${origin}/api/e9-workbench/inventory/import`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        items: [
          {
            workflowId: '301',
            workflowName: '对公付款审批流程301',
            categoryName: '财务资金',
            formId: '-301',
            isBill: '1',
            e9Status: 'active',
            fields: [
              { fieldId: 'field30101', fieldName: 'amount', fieldLabel: '本次付款金额', fieldType: 'currency' },
              { fieldId: 'field30102', fieldName: 'paytype', fieldLabel: '付款类型', fieldType: 'select' },
              { fieldId: 'field30103', fieldName: 'has_contract', fieldLabel: '是否有合同', fieldType: 'boolean' },
              { fieldId: 'field30104', fieldName: 'contract_amt', fieldLabel: '合同总金额', fieldType: 'currency' },
              { fieldId: 'field30105', fieldName: 'hist_paid', fieldLabel: '历史已付金额', fieldType: 'currency' },
            ],
            nodes: [{ nodeId: 'n_fin', nodeName: '财务复核', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] }],
          },
        ],
      }),
    });
    await fetch(`${origin}/api/e9-workbench/workflows/301/field-mapping`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        expectedRevision: await fetchExpectedRevision(origin, '301', headers, 'mapping'),
        entries: [
          { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'requestname', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
          { semanticKey: 'amount', semanticLabel: '付款金额', physicalFieldId: 'field30101', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
          { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field30102', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
          { semanticKey: 'hasContract', semanticLabel: '是否有合同', physicalFieldId: 'field30103', fieldType: 'boolean', source: 'wfform_main', visibility: 'visible', required: false },
          { semanticKey: 'contractAmountYuan', semanticLabel: '合同总额', physicalFieldId: 'field30104', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false },
          { semanticKey: 'historicalPaidYuan', semanticLabel: '历史已付', physicalFieldId: 'field30105', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false },
        ],
      }),
    });
    await fetch(`${origin}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        formKind: 'expense_payment',
        expectedRevision: await fetchExpectedRevision(origin, '301', headers, 'rules'),
        rules: [
          { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block' },
          { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: true, action: 'must_review' },
          { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额阈值', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold: 50000 } },
        ],
      }),
    });

    // ---- Test 1: P1-01 + P0-01 using INTEGRATION_ADMIN (zhao.kai@xinghai.cn, NO org:manage) ----
    const ctxAdmin = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctxAdmin.newPage();
    page.setDefaultTimeout(15000);
    await openWorkbenchViaUi(page, origin, 'zhao.kai@xinghai.cn');

    // P1-01: verify key workbench action buttons are visible to INTEGRATION_ADMIN
    await expect(page.getByRole('button', { name: '从 E9 自动发现授权流程' })).toBeVisible();
    await page.getByRole('button', { name: '分组、模板与字段映射' }).click();
    await page.getByLabel('选择目标流程').selectOption('301');
    await expect(page.getByRole('button', { name: /应用模板并推荐字段|批量应用模板/ })).toBeVisible();
    await expect(page.getByRole('button', { name: '保存字段映射草稿' })).toBeVisible();

    // P0-01: wait for initial detail load to finish (shows unit = yuan)
    const unitSelect = page.getByLabel('付款金额单位');
    await expect(unitSelect).toBeVisible();
    await expect(unitSelect).toHaveValue('yuan');

    // Intercept next /detail response so we can hold a stale yuan response across the consultant's edit
    let releaseStaleDetail!: () => void;
    let capturedDetailReq = false;
    await page.route('**/api/e9-workbench/workflows/301/detail', async (route) => {
      if (!capturedDetailReq) {
        capturedDetailReq = true;
        const response = await route.fetch();
        const json = await response.json();
        await new Promise<void>((res) => {
          releaseStaleDetail = res;
        });
        await route.fulfill({ response, json });
      } else {
        await route.continue();
      }
    });

    // Also capture the exact unit sent when saving field-mapping
    let savedAmountUnit = '';
    await page.route('**/api/e9-workbench/workflows/301/field-mapping', async (route) => {
      if (route.request().method() === 'POST') {
        const postBody = route.request().postDataJSON() as { entries?: Array<{ semanticKey: string; unit?: string }> };
        savedAmountUnit = postBody.entries?.find((e) => e.semanticKey === 'amount')?.unit || '';
      }
      await route.continue();
    });

    // Trigger a real background /detail reload via dry-run (which invokes loadWorkflowDetail)
    // while simultaneously switching back to mapping and changing amount unit to `wan`.
    await page.getByRole('button', { name: '规则与试跑' }).click();
    await page.getByRole('button', { name: '运行只读试跑' }).click();
    await expect.poll(() => Boolean(releaseStaleDetail)).toBe(true);

    await page.getByRole('button', { name: '分组、模板与字段映射' }).click();
    await unitSelect.selectOption('wan');
    await expect(unitSelect).toHaveValue('wan');
    await expect(page.getByText(/有未保存修改/).first()).toBeVisible();

    // Release the delayed stale /detail response returning unit: 'yuan'
    releaseStaleDetail();
    await page.waitForTimeout(400);

    // Assert delayed /detail did NOT overwrite consultant's choice!
    await expect(unitSelect).toHaveValue('wan');

    // Save mapping and assert POST body sent 'wan' (NOT 'yuan')
    await page.getByRole('button', { name: '保存字段映射草稿' }).click();
    await expect.poll(() => savedAmountUnit).toBe('wan');
    await page.waitForTimeout(300);
    await expect(unitSelect).toHaveValue('wan');

    // ---- Test 2: P1-02 threshold 50k -> 80k + fill_missing passes 18/18 ----
    await page.getByRole('button', { name: '规则与试跑' }).click();
    await page.getByRole('button', { name: '一键生成规则边界用例' }).click();
    await expect(page.getByText('全部已启用规则覆盖完整')).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '运行全部必测验收' }).click();
    const gateCard = page.getByTestId('e9-release-gate-card');
    await expect(gateCard).toContainText('已验收通过，可冻结', { timeout: 10000 });
    await expect(gateCard).toContainText('18/18 通过');

    // Change threshold 50000 -> 80000 and save
    await page.getByLabel('审批阈值(元)').fill('80000');
    await page.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(page.getByRole('button', { name: '一键补齐缺失用例' })).toBeVisible({ timeout: 10000 });

    // Click fill_missing -> run validation -> must pass 18/18 (no stale 50000.01 failure!)
    await page.getByRole('button', { name: '一键补齐缺失用例' }).click();
    await expect(page.getByText('全部已启用规则覆盖完整')).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '运行全部必测验收' }).click();
    await expect(gateCard).toContainText('已验收通过，可冻结', { timeout: 10000 });
    await expect(gateCard).toContainText('18/18 通过');

    // ---- Test 3: P0-02 unverified case with expectedHitRuleCodes=['PAY_CONTRACT_CAP'] is BLOCKED ----
    await page.getByLabel('试跑是否有合同').selectOption('yes');
    await page.getByLabel('历史已付(元，留空=缺失)').fill('');
    await page.getByLabel('用例名称').fill('R18-未核验误命中反例');
    await page.getByLabel('预期触发规则').selectOption('PAY_CONTRACT_CAP');
    await page.getByRole('button', { name: '保存为必测验收用例' }).click();
    await expect(gateCard).toContainText('R18-未核验误命中反例', { timeout: 10000 });

    await page.getByRole('button', { name: '运行全部必测验收' }).click();
    await expect(gateCard).toContainText('验收未通过', { timeout: 10000 });
    await expect(gateCard).toContainText('未核验不得视为命中');
    await expect(gateCard).toContainText('无法核验 PAY_CONTRACT_CAP');

    await ctxAdmin.close();
  } finally {
    await cleanup();
  }
});
