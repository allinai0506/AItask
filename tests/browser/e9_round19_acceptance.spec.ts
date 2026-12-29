import { test, expect } from '@playwright/test';
import { fetchExpectedRevision } from '../helpers/e9RevisionHelper.ts';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';

const TEST_PWD = process.env.E9_R19_TEST_PWD || 'E9-R19-Playwright-2026!';

async function bootUiServer() {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r19-e2e-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'r19-e2e.sqlite'),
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

async function openWorkbench(page: import('@playwright/test').Page, origin: string, email: string) {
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

test('Round 19 browser acceptance: save-in-flight edit race (P0-01), unsaved edits block gate & freeze (P1-01), and unconfigured not-hit rule rejected (P1-02)', async ({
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
    await openWorkbench(page, origin, 'zhao.kai@xinghai.cn');

    // ---- P0-01 Part A: edit unit to `wan` WHILE mapping save POST (`yuan`) is pending ----
    await page.getByRole('button', { name: '分组、模板与字段映射' }).click();
    await page.getByLabel('选择目标流程').selectOption('301');
    const unitSelect = page.getByLabel('付款金额单位');
    await expect(unitSelect).toHaveValue('yuan');

    const postedUnits: string[] = [];
    let releaseFirstMapPost!: () => void;
    let heldFirstMapPost = false;
    await page.route('**/api/e9-workbench/workflows/301/field-mapping', async (route) => {
      if (route.request().method() === 'POST') {
        const postBody = route.request().postDataJSON() as { entries?: Array<{ semanticKey: string; unit?: string }> };
        postedUnits.push(postBody.entries?.find((e) => e.semanticKey === 'amount')?.unit || '');
        if (!heldFirstMapPost) {
          heldFirstMapPost = true;
          const resp = await route.fetch();
          const json = await resp.json();
          await new Promise<void>((resolveHold) => {
            releaseFirstMapPost = resolveHold;
          });
          await route.fulfill({ response: resp, json });
          return;
        }
      }
      await route.continue();
    });

    // Click save (sending 'yuan') -> wait until POST is in flight -> switch to 'wan' -> release 'yuan' response
    await page.getByRole('button', { name: '保存字段映射草稿' }).click();
    await expect.poll(() => Boolean(releaseFirstMapPost)).toBe(true);
    await unitSelect.selectOption('wan');
    await expect(unitSelect).toHaveValue('wan');
    releaseFirstMapPost();

    // After 'yuan' response returns: MUST keep 'wan' AND keep unsaved warning visible!
    await expect(page.getByText(/保存期间您又有新的未保存修改/)).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(400);
    await expect(unitSelect).toHaveValue('wan');
    await expect(page.getByTestId('e9-global-unsaved-badge')).toBeVisible();
    expect(postedUnits[0]).toBe('yuan');

    // Save again -> MUST send 'wan' and clear unsaved badge!
    await page.getByRole('button', { name: '保存字段映射草稿' }).click();
    await expect.poll(() => postedUnits[1]).toBe('wan');
    await expect(page.getByTestId('e9-global-unsaved-badge')).toHaveCount(0);
    await expect(unitSelect).toHaveValue('wan');

    // ---- P0-01 Part B: edit threshold to 80000 WHILE rules save POST (50000) is pending ----
    await page.getByRole('button', { name: '规则与试跑' }).click();
    const thresholdInput = page.getByLabel('审批阈值(元)');
    await expect(thresholdInput).toHaveValue('50000');

    const postedThresholds: number[] = [];
    let releaseFirstRulePost!: () => void;
    let heldFirstRulePost = false;
    await page.route('**/api/e9-workbench/workflows/301/rules', async (route) => {
      if (route.request().method() === 'POST') {
        const postBody = route.request().postDataJSON() as { rules?: Array<{ ruleCode: string; params?: { threshold?: number } }> };
        const th = Number(postBody.rules?.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.params?.threshold ?? 0);
        postedThresholds.push(th);
        if (!heldFirstRulePost) {
          heldFirstRulePost = true;
          const resp = await route.fetch();
          const json = await resp.json();
          await new Promise<void>((resolveHold) => {
            releaseFirstRulePost = resolveHold;
          });
          await route.fulfill({ response: resp, json });
          return;
        }
      }
      await route.continue();
    });

    await page.getByRole('button', { name: '保存规则包草稿' }).click();
    await expect.poll(() => Boolean(releaseFirstRulePost)).toBe(true);
    await thresholdInput.fill('80000');
    releaseFirstRulePost();

    await expect(page.getByText(/保存期间您又有新的未保存修改/)).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(400);
    await expect(thresholdInput).toHaveValue('80000');
    await expect(page.getByTestId('e9-global-unsaved-badge')).toBeVisible();
    expect(postedThresholds[0]).toBe(50000);

    // Save again -> sends 80000 and clears unsaved badge
    await page.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect.poll(() => postedThresholds[1]).toBe(80000);
    await expect(page.getByTestId('e9-global-unsaved-badge')).toHaveCount(0);

    // Generate 18 cases & pass validation on saved 80000 config
    await page.getByRole('button', { name: '一键生成规则边界用例' }).click();
    await expect(page.getByText('全部已启用规则覆盖完整')).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '运行全部必测验收' }).click();
    const gateCard = page.getByTestId('e9-release-gate-card');
    await expect(gateCard).toContainText('已验收通过，可冻结', { timeout: 10000 });
    await expect(gateCard).toContainText('18/18 通过');

    // ---- P1-01: change threshold 80000 -> 95000 WITHOUT saving ----
    await thresholdInput.fill('95000');
    await expect(gateCard).not.toContainText('已验收通过，可冻结');
    await expect(gateCard).toContainText('存在未保存修改');
    await expect(page.getByTestId('e9-gate-unsaved-warning')).toBeVisible();
    await expect(page.getByRole('button', { name: '运行全部必测验收' })).toBeDisabled();

    // Switch to Batch Publish tab -> freeze MUST be blocked with clear warning
    await page.getByRole('button', { name: '批次与灰度发布' }).click();
    await expect(page.getByTestId('e9-freeze-unsaved-warning')).toBeVisible();
    await expect(page.getByRole('button', { name: '校验并冻结批次' })).toBeDisabled();

    // Jump back, save 95000, refill missing cases, validate -> ready to freeze again!
    await page.getByRole('button', { name: '前往保存规则' }).click();
    await page.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(page.getByTestId('e9-global-unsaved-badge')).toHaveCount(0);
    await page.getByRole('button', { name: '一键补齐缺失用例' }).click();
    await expect(page.getByText('全部已启用规则覆盖完整')).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '运行全部必测验收' }).click();
    await expect(gateCard).toContainText('已验收通过，可冻结', { timeout: 10000 });

    // ---- P1-02: add unconfigured rule in expectedNotHitRuleCodes -> UI displays blocked ----
    const addBad = await fetch(`${origin}/api/e9-workbench/workflows/301/acceptance-cases`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'R19-未配置备用金规则不触发',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 20000, paymentType: '预付款', hasContract: false },
        expectedNotHitRuleCodes: ['EXP_PETTY_CASH'],
        required: true,
      }),
    });
    expect(addBad.status).toBe(200);
    await page.getByRole('button', { name: '运行全部必测验收' }).click();
    await expect(gateCard).toContainText('R19-未配置备用金规则不触发', { timeout: 10000 });
    const confirmBtn = page.getByTestId('e9-confirm-latest-config-btn');
    if (await confirmBtn.isVisible().catch(() => false)) {
      await confirmBtn.click();
    }
    await expect(gateCard).toContainText('验收未通过', { timeout: 10000 });
    await expect(gateCard).toContainText('未配置或未启用该规则');
    await expect(gateCard).toContainText('未执行不得视为验收通过');

    await ctx.close();
  } finally {
    await cleanup();
  }
});
