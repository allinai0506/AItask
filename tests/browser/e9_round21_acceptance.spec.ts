import { test, expect } from '@playwright/test';
import { fetchExpectedRevision } from '../helpers/e9RevisionHelper.ts';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';

const TEST_PWD = process.env.E9_R21_TEST_PWD || 'E9-R21-Playwright-2026!';

async function bootUiServer() {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r21-e2e-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'r21-e2e.sqlite'),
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

  return { origin, loginToken, cleanup };
}

async function enterWorkbenchFromAdmin(page: import('@playwright/test').Page) {
  const connBtn = page.getByRole('button', { name: /连接器与(系统)?集成/ }).first();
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

test('Round 21 browser acceptance: top-level navigation unsaved guard (P1-01) and stale frozen batch disabled with recheck action (P2-01)', async ({
  browser,
}) => {
  test.setTimeout(120000);
  const { origin, loginToken, cleanup } = await bootUiServer();

  try {
    const token = await loginToken('zhao.kai@xinghai.cn');
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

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

    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await page.route('https://fonts.gstatic.com/**', (r) => r.fulfill({ status: 200, contentType: 'font/woff2', body: '' }));
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.locator('input[autocomplete="username"]').fill('zhao.kai@xinghai.cn');
    await page.locator('input[type="password"]').first().fill(TEST_PWD);
    await page.getByRole('button', { name: '账号密码登录' }).click();

    const sysBtn = page.getByRole('button', { name: '系统管理与配置中心' }).first();
    const connBtn = page.getByRole('button', { name: /连接器与(系统)?集成/ }).first();
    await expect(sysBtn.or(connBtn)).toBeVisible({ timeout: 15000 });
    if (await sysBtn.isVisible().catch(() => false)) {
      await sysBtn.click();
    }
    await enterWorkbenchFromAdmin(page);

    // Select workflow 301 & pass 18/18 validation at 50000
    await page.getByRole('button', { name: '分组、模板与字段映射' }).click();
    await page.getByLabel('选择目标流程').selectOption('301');
    await page.getByRole('button', { name: '规则与试跑' }).click();

    const thresholdInput = page.getByLabel('审批阈值(元)');
    await expect(thresholdInput).toHaveValue('50000');

    await page.getByRole('button', { name: '一键生成规则边界用例' }).click();
    await expect(page.getByText('全部已启用规则覆盖完整')).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '运行全部必测验收' }).click();
    await expect(page.getByTestId('e9-release-gate-card')).toContainText('已验收通过，可冻结', { timeout: 10000 });

    // Freeze batch on 50000
    await page.getByRole('button', { name: '批次与灰度发布' }).click();
    await page.getByLabel(/对公付款审批流程301/).check();
    await page.getByRole('button', { name: '校验并冻结批次' }).click();
    await expect(page.getByTestId('e9-freeze-confirm-modal')).toBeVisible({ timeout: 10000 });
    await page.getByTestId('e9-freeze-confirm-submit').click();
    await expect(page.getByText(/已冻结批次/).first()).toBeVisible({ timeout: 10000 });
    const publishBtn = page.getByRole('button', { name: '发布并锁定' }).first();
    await expect(publishBtn).toBeEnabled();

    // ---- P1-01: Top-level System Admin nav ('平台总览') & secondary nav ('外部系统') guard unsaved edits ----
    await page.getByRole('button', { name: '规则与试跑' }).click();
    await thresholdInput.fill('99000');
    await expect(page.getByTestId('e9-global-unsaved-badge')).toBeVisible();

    const modal = page.getByTestId('e9-unsaved-switch-modal');
    const overviewTab = page.getByRole('navigation', { name: '系统管理一级导航' }).getByRole('button', { name: '平台总览' });
    await overviewTab.click();
    await expect(modal).toBeVisible();
    await expect(modal).toContainText('当前流程存在未保存的修改，是否保存后继续？');

    // Cancel keeps us in workbench with 99000 intact
    await page.getByTestId('e9-switch-cancel').click();
    await expect(modal).toHaveCount(0);
    await expect(thresholdInput).toHaveValue('99000');
    await expect(page.getByTestId('e9-global-unsaved-badge')).toBeVisible();

    // Secondary integration nav '外部系统' also triggers modal
    const extSubTab = page.locator('[aria-label="连接器与集成二级导航"]').getByRole('button', { name: /外部系统/ });
    if (await extSubTab.isVisible().catch(() => false)) {
      await extSubTab.click();
      await expect(modal).toBeVisible();
      await page.getByTestId('e9-switch-cancel').click();
      await expect(modal).toHaveCount(0);
      await expect(thresholdInput).toHaveValue('99000');
    }

    // Save & continue via '平台总览' -> saves 99000, leaves to 平台总览, and re-entering preserves 99000!
    await overviewTab.click();
    await expect(modal).toBeVisible();
    await page.getByTestId('e9-switch-save-continue').click();
    await expect(modal).toHaveCount(0);
    await expect(page.getByText('泛微 E9 零代码实施工作台')).toHaveCount(0);

    await enterWorkbenchFromAdmin(page);
    await page.getByRole('button', { name: '分组、模板与字段映射' }).click();
    await page.getByLabel('选择目标流程').selectOption('301');
    await page.getByRole('button', { name: '规则与试跑' }).click();
    await expect(thresholdInput).toHaveValue('99000');

    // ---- P2-01: After saving 99000, old frozen 50000 batch shows '已过期，需重新验收' & disables '发布并锁定' ----
    await page.getByRole('button', { name: '批次与灰度发布' }).click();
    await expect(page.getByTestId('e9-batch-stale-badge')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('e9-batch-stale-badge')).toContainText('已过期，需重新验收');
    await expect(page.getByTestId('e9-batch-stale-reason')).toContainText('过期批次冲突');
    await expect(publishBtn).toBeDisabled();

    // Clicking '重新验收并重新冻结' jumps right back to workflow 301 rules tab
    await page.getByTestId('e9-batch-recheck-btn').click();
    await expect(thresholdInput).toHaveValue('99000');

    // Discard test: edit 99000 -> 77000, leave via '平台总览', click '放弃修改', return -> restored to 99000
    await thresholdInput.fill('77000');
    await expect(page.getByTestId('e9-global-unsaved-badge')).toBeVisible();
    await overviewTab.click();
    await expect(modal).toBeVisible();
    await page.getByTestId('e9-switch-discard').click();
    await expect(modal).toHaveCount(0);

    await enterWorkbenchFromAdmin(page);
    await page.getByRole('button', { name: '分组、模板与字段映射' }).click();
    await page.getByLabel('选择目标流程').selectOption('301');
    await page.getByRole('button', { name: '规则与试跑' }).click();
    await expect(thresholdInput).toHaveValue('99000');

    await ctx.close();
  } finally {
    await cleanup();
  }
});
