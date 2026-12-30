import { test, expect, type Page } from '@playwright/test';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';
import { fetchExpectedRevision, fetchWorkflowDetail } from '../helpers/e9RevisionHelper.ts';

const TEST_PWD = process.env.E9_R22_TEST_PWD || 'E9-R22-Playwright-2026!';

async function bootUiServer() {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-cross-asset-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'cross-asset.sqlite'),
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
    expect(resp.status).toBe(200);
    return ((await resp.json()) as { token: string }).token;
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

async function seedWorkflow301(origin: string, headers: Record<string, string>) {
  const imp = await fetch(`${origin}/api/e9-workbench/inventory/import`, {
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
            { fieldId: 'field30106', fieldName: 'attach', fieldLabel: '发票附件', fieldType: 'attachment' },
          ],
          nodes: [{ nodeId: 'n_fin', nodeName: '财务复核', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] }],
        },
      ],
    }),
  });
  expect(imp.status).toBe(200);

  const mapResp = await fetch(`${origin}/api/e9-workbench/workflows/301/field-mapping`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      formKind: 'expense_payment',
      remarkFieldId: 'remark',
      expectedRevision: await fetchExpectedRevision(origin, '301', headers, 'mapping'),
      entries: [
        { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'requestname', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
        { semanticKey: 'amount', semanticLabel: '本次付款金额', physicalFieldId: 'field30101', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
        { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field30102', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
        { semanticKey: 'hasContract', semanticLabel: '是否有合同', physicalFieldId: 'field30103', fieldType: 'boolean', source: 'wfform_main', visibility: 'visible', required: false },
        { semanticKey: 'contractAmountYuan', semanticLabel: '合同总金额', physicalFieldId: 'field30104', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false },
        { semanticKey: 'historicalPaidYuan', semanticLabel: '历史已付金额', physicalFieldId: 'field30105', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false },
        { semanticKey: 'attachment', semanticLabel: '附件材料', physicalFieldId: 'field30106', fieldType: 'attachment', source: 'attachment_field', visibility: 'visible', required: false },
      ],
    }),
  });
  expect(mapResp.status).toBe(200);

  const ruleResp = await fetch(`${origin}/api/e9-workbench/workflows/301/rules`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      formKind: 'expense_payment',
      expectedRevision: await fetchExpectedRevision(origin, '301', headers, 'rules'),
      rules: [
        { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', policyRef: '财务内控红线' },
        { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: true, action: 'must_review', policyRef: '合同付款管理规定' },
        { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold: 50000 }, policyRef: '2025年财务授权表' },
      ],
    }),
  });
  expect(ruleResp.status).toBe(200);
}

async function loginAndOpenWorkbench(page: Page, origin: string, email: string) {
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

async function selectWorkflowMapping(page: Page, wfId: string) {
  await page.getByRole('button', { name: '分组、模板与字段映射' }).click();
  await page.getByLabel('选择目标流程').selectOption(wfId);
  await expect(page.getByLabel('本次付款金额单位')).toBeVisible({ timeout: 10000 });
}

test('P1-01: saving mapping during 保存并继续 must NOT overwrite concurrent rule edits or leave partial save', async ({ browser }) => {
  test.setTimeout(120000);
  const { origin, loginToken, cleanup } = await bootUiServer();
  try {
    const tokenA = await loginToken('zhao.kai@xinghai.cn');
    const headersA = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` };
    await seedWorkflow301(origin, headersA);

    const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    pageA.setDefaultTimeout(15000);
    pageB.setDefaultTimeout(15000);

    await loginAndOpenWorkbench(pageA, origin, 'zhao.kai@xinghai.cn');
    await loginAndOpenWorkbench(pageB, origin, 'shen.mz@xinghai.cn');
    await selectWorkflowMapping(pageA, '301');
    await selectWorkflowMapping(pageB, '301');

    // Consultant A edits BOTH amount unit (yuan -> wan) and policyRef
    await pageA.getByLabel('本次付款金额单位').selectOption('wan');
    await pageA.getByRole('button', { name: '规则与试跑' }).click();
    await expect(pageA.getByLabel('阈值制度依据')).toBeVisible({ timeout: 10000 });
    await pageA.getByLabel('阈值制度依据').fill('2026年A顾问制度依据');

    // Consultant B edits approval threshold 50000 -> 99000 and saves
    await pageB.getByRole('button', { name: '规则与试跑' }).click();
    await expect(pageB.getByLabel('审批阈值(元)')).toHaveValue('50000');
    await pageB.getByLabel('审批阈值(元)').fill('99000');
    await pageB.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(pageB.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });

    // Consultant A clicks 平台总览 -> 保存并继续
    await pageA.getByRole('navigation', { name: '系统管理一级导航' }).getByRole('button', { name: '平台总览' }).click();
    await expect(pageA.getByTestId('e9-unsaved-switch-modal')).toBeVisible();
    await pageA.getByTestId('e9-switch-save-continue').click();

    // MUST open conflict modal instead of silently overwriting B's 99000!
    const conflictModal = pageA.getByTestId('e9-version-conflict-modal');
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    await expect(conflictModal).toContainText('99,000');

    // Server MUST keep B's threshold=99000 AND MUST NOT have partially saved A's mapping unit=wan!
    const serverDetail = await fetchWorkflowDetail(origin, '301', headersA);
    const thrRule = serverDetail.rules.find((r: { ruleCode: string }) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD');
    const amountMap = serverDetail.mappingEntries.find((e: { semanticKey: string }) => e.semanticKey === 'amount');
    expect(thrRule.params.threshold).toBe(99000);
    expect(amountMap.unit).toBe('yuan');

    await ctxA.close();
    await ctxB.close();
  } finally {
    await cleanup();
  }
});

test('P1-02: saving rules must NOT overwrite concurrent field mapping edits baseline', async ({ browser }) => {
  test.setTimeout(120000);
  const { origin, loginToken, cleanup } = await bootUiServer();
  try {
    const tokenA = await loginToken('zhao.kai@xinghai.cn');
    const headersA = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` };
    await seedWorkflow301(origin, headersA);

    const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    pageA.setDefaultTimeout(15000);
    pageB.setDefaultTimeout(15000);

    await loginAndOpenWorkbench(pageA, origin, 'zhao.kai@xinghai.cn');
    await loginAndOpenWorkbench(pageB, origin, 'shen.mz@xinghai.cn');
    await selectWorkflowMapping(pageA, '301');
    await selectWorkflowMapping(pageB, '301');

    // Consultant B changes payment amount unit yuan -> wan and saves
    await pageB.getByLabel('本次付款金额单位').selectOption('wan');
    await pageB.getByRole('button', { name: '保存字段映射草稿' }).first().click();
    await expect(pageB.getByText(/已保存字段映射/).first()).toBeVisible({ timeout: 10000 });

    // Consultant A modifies contract amount unit (yuan -> wan) AND policyRef
    await pageA.getByLabel('合同总金额单位').selectOption('wan');
    await pageA.getByRole('button', { name: '规则与试跑' }).click();
    await expect(pageA.getByLabel('阈值制度依据')).toBeVisible({ timeout: 10000 });
    await pageA.getByLabel('阈值制度依据').fill('2026年规则先行保存');
    await pageA.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(pageA.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });

    // Now Consultant A goes back to mapping and saves -> MUST hit 409 conflict modal!
    await pageA.getByRole('button', { name: '分组、模板与字段映射' }).click();
    await expect(pageA.getByLabel('合同总金额单位')).toHaveValue('wan');
    await pageA.getByRole('button', { name: '保存字段映射草稿' }).first().click();

    const conflictModal = pageA.getByTestId('e9-version-conflict-modal');
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    await expect(conflictModal).toContainText('本次付款金额');
    await expect(conflictModal).toContainText('万元');

    // Server MUST still keep B's payment amount unit = wan (not overwritten back to yuan!)
    const serverDetail = await fetchWorkflowDetail(origin, '301', headersA);
    const amountMap = serverDetail.mappingEntries.find((e: { semanticKey: string }) => e.semanticKey === 'amount');
    expect(amountMap.unit).toBe('wan');

    await ctxA.close();
    await ctxB.close();
  } finally {
    await cleanup();
  }
});

test('P2-01: same-field conflict must NOT pre-select a default value and must block submit until explicitly chosen', async ({ browser }) => {
  test.setTimeout(120000);
  const { origin, loginToken, cleanup } = await bootUiServer();
  try {
    const tokenA = await loginToken('zhao.kai@xinghai.cn');
    const headersA = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` };
    await seedWorkflow301(origin, headersA);

    const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    pageA.setDefaultTimeout(15000);
    pageB.setDefaultTimeout(15000);

    await loginAndOpenWorkbench(pageA, origin, 'zhao.kai@xinghai.cn');
    await loginAndOpenWorkbench(pageB, origin, 'shen.mz@xinghai.cn');
    await selectWorkflowMapping(pageA, '301');
    await selectWorkflowMapping(pageB, '301');
    await pageA.getByRole('button', { name: '规则与试跑' }).click();
    await pageB.getByRole('button', { name: '规则与试跑' }).click();

    // Consultant B changes threshold 50000 -> 99000 and saves
    await pageB.getByLabel('审批阈值(元)').fill('99000');
    await pageB.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(pageB.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });

    // Consultant A changes the SAME field threshold 50000 -> 80000 and saves
    await pageA.getByLabel('审批阈值(元)').fill('80000');
    await pageA.getByRole('button', { name: '保存规则包草稿' }).first().click();

    const conflictModal = pageA.getByTestId('e9-version-conflict-modal');
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    await pageA.getByTestId('e9-conflict-reapply-merge').click();

    const mergePanel = pageA.getByTestId('e9-conflict-merge-panel');
    await expect(mergePanel).toBeVisible();

    const radios = mergePanel.locator('input[name="merge-rule:PARAM_APPROVAL_THRESHOLD:threshold"]');
    await expect(radios).toHaveCount(2);
    // Neither radio may be checked by default!
    await expect(radios.nth(0)).not.toBeChecked();
    await expect(radios.nth(1)).not.toBeChecked();

    // Confirm button MUST be disabled until user chooses explicitly
    const confirmBtn = pageA.getByTestId('e9-conflict-confirm-merge-save');
    await expect(confirmBtn).toBeDisabled();

    // Explicitly select "保留我的：80,000 元" -> confirm button becomes enabled and saves 80000
    await radios.nth(0).check();
    await expect(radios.nth(0)).toBeChecked();
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    await expect(conflictModal).toHaveCount(0, { timeout: 10000 });
    await expect(pageA.getByLabel('审批阈值(元)')).toHaveValue('80000');

    const serverDetail = await fetchWorkflowDetail(origin, '301', headersA);
    const thrRule = serverDetail.rules.find((r: { ruleCode: string }) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD');
    expect(thrRule.params.threshold).toBe(80000);

    await ctxA.close();
    await ctxB.close();
  } finally {
    await cleanup();
  }
});
