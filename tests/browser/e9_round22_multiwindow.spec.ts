import { test, expect, type Page } from '@playwright/test';
import express from 'express';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';
import { fetchExpectedRevision, fetchWorkflowDetail } from '../helpers/e9RevisionHelper.ts';

const TEST_PWD = process.env.E9_R22_TEST_PWD || 'E9-R22-Playwright-2026!';
const SHOT_DIR = resolve('docs/screenshots/e9-r22');

async function bootUiServer() {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r22-mw-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'r22-mw.sqlite'),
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

async function selectWorkflowRules(page: Page, wfId: string) {
  await page.getByRole('button', { name: '分组、模板与字段映射' }).click();
  await page.getByLabel('选择目标流程').selectOption(wfId);
  await page.getByRole('button', { name: '规则与试跑' }).click();
  await expect(page.getByLabel('审批阈值(元)')).toBeVisible({ timeout: 10000 });
}

test('R22 multi-window P1-01 & P1-02: conflict modal 4 actions, save-and-continue guard, 3-way merge & stale batch recheck', async ({ browser }) => {
  test.setTimeout(180000);
  mkdirSync(SHOT_DIR, { recursive: true });
  const { origin, loginToken, cleanup } = await bootUiServer();

  try {
    const tokenA = await loginToken('zhao.kai@xinghai.cn');
    const headersA = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` };

    // Seed workflow 301 with standard mapping & rules (50,000)
    await fetch(`${origin}/api/e9-workbench/inventory/import`, {
      method: 'POST',
      headers: headersA,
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

    await fetch(`${origin}/api/e9-workbench/workflows/301/field-mapping`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        expectedRevision: await fetchExpectedRevision(origin, '301', headersA, 'mapping'),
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

    await fetch(`${origin}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({
        formKind: 'expense_payment',
        expectedRevision: await fetchExpectedRevision(origin, '301', headersA, 'rules'),
        rules: [
          { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', policyRef: '财务内控红线' },
          { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: true, action: 'must_review', policyRef: '合同付款管理规定' },
          { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold: 50000 }, policyRef: '2025年财务授权表' },
        ],
      }),
    });

    // Open two truly independent BrowserContexts (Window A & Window B)
    const contextA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const contextB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    pageA.setDefaultTimeout(15000);
    pageB.setDefaultTimeout(15000);

    await loginAndOpenWorkbench(pageA, origin, 'zhao.kai@xinghai.cn');
    await loginAndOpenWorkbench(pageB, origin, 'shen.mz@xinghai.cn');
    await selectWorkflowRules(pageA, '301');
    await selectWorkflowRules(pageB, '301');

    // Both windows start at 50,000
    await expect(pageA.getByLabel('审批阈值(元)')).toHaveValue('50000');
    await expect(pageB.getByLabel('审批阈值(元)')).toHaveValue('50000');

    // Window B changes threshold 50k -> 99k & saves
    await pageB.getByLabel('审批阈值(元)').fill('99000');
    await pageB.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(pageB.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });

    // ---- P1-01: Window A edits ONLY policyRef and saves -> MUST open conflict modal ----
    await pageA.getByLabel('阈值制度依据').fill('2026年财务新规');
    await expect(pageA.getByTestId('e9-global-unsaved-badge')).toBeVisible();
    await pageA.getByRole('button', { name: '保存规则包草稿' }).first().click();

    const conflictModal = pageA.getByTestId('e9-version-conflict-modal');
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    await expect(conflictModal).toContainText('审批阈值');
    await expect(conflictModal).toContainText('99,000');

    // Action 1: 查看最新配置
    await pageA.getByTestId('e9-conflict-view-latest').click();
    await expect(pageA.getByTestId('e9-conflict-latest-preview')).toContainText('99,000 元');
    await pageA.screenshot({ path: join(SHOT_DIR, '01-multiwindow-conflict-modal.png'), fullPage: true });

    // Action 2: 返回当前编辑 — unsaved policyRef MUST remain intact!
    await pageA.getByTestId('e9-conflict-return-edit').click();
    await expect(conflictModal).toHaveCount(0);
    await expect(pageA.getByLabel('阈值制度依据')).toHaveValue('2026年财务新规');
    await expect(pageA.getByTestId('e9-global-unsaved-badge')).toBeVisible();

    // Navigation guard: '保存并继续' MUST also halt on conflict instead of leaving or silently overwriting!
    const overviewTab = pageA.getByRole('navigation', { name: '系统管理一级导航' }).getByRole('button', { name: '平台总览' });
    await overviewTab.click();
    await expect(pageA.getByTestId('e9-unsaved-switch-modal')).toBeVisible();
    await pageA.getByTestId('e9-switch-save-continue').click();
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    await expect(pageA.getByText('泛微 E9 零代码实施工作台')).toBeVisible();

    // Action 3: 确认差异后重新应用我的修改 (3-way merge preserving B's 99,000 and A's 2026年财务新规)
    await pageA.getByTestId('e9-conflict-reapply-merge').click();
    const mergePanel = pageA.getByTestId('e9-conflict-merge-panel');
    await expect(mergePanel).toBeVisible();
    await expect(mergePanel).toContainText('99,000');
    await expect(mergePanel).toContainText('2026年财务新规');
    await pageA.screenshot({ path: join(SHOT_DIR, '02-multiwindow-3way-merge.png'), fullPage: true });
    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    await expect(conflictModal).toHaveCount(0, { timeout: 10000 });
    await expect(pageA.getByLabel('审批阈值(元)')).toHaveValue('99000');
    await expect(pageA.getByLabel('阈值制度依据')).toHaveValue('2026年财务新规');

    // Verify server persisted BOTH changes
    const mergedDetail = await fetchWorkflowDetail(origin, '301', headersA);
    const thrRule = mergedDetail.rules.find((r: { ruleCode: string }) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD');
    expect(thrRule.params.threshold).toBe(99000);
    expect(thrRule.policyRef).toBe('2026年财务新规');

    // ---- Discard-and-reload action ----
    const tokenB = await loginToken('shen.mz@xinghai.cn');
    const headersB = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` };
    const bSave77 = await fetch(`${origin}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers: headersB,
      body: JSON.stringify({
        formKind: 'expense_payment',
        expectedRevision: await fetchExpectedRevision(origin, '301', headersB, 'rules'),
        rules: [
          { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', policyRef: '财务内控红线' },
          { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: true, action: 'must_review', policyRef: '合同付款管理规定' },
          { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold: 77777 }, policyRef: '2026年财务新规' },
        ],
      }),
    });
    expect(bSave77.status).toBe(200);

    await pageA.getByLabel('阈值制度依据').fill('应被放弃的本地修改');
    await pageA.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    await pageA.getByTestId('e9-conflict-discard-reload').click();
    await expect(conflictModal).toHaveCount(0, { timeout: 10000 });
    await expect(pageA.getByLabel('审批阈值(元)')).toHaveValue('77777');
    await expect(pageA.getByLabel('阈值制度依据')).toHaveValue('2026年财务新规');

    // ---- P1-02: Window A validates & freezes 50k; Window B changes to 120k & passes; A tries publish -> 409 -> recheck -> MUST show 120k ----
    await pageA.getByLabel('审批阈值(元)').fill('50000');
    await pageA.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(pageA.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });
    await pageA.getByRole('button', { name: '一键生成规则边界用例' }).click();
    await expect(pageA.getByText('全部已启用规则覆盖完整')).toBeVisible({ timeout: 10000 });
    await pageA.getByRole('button', { name: '运行全部必测验收' }).click();
    await expect(pageA.getByTestId('e9-release-gate-card')).toContainText('已验收通过，可冻结', { timeout: 10000 });

    await pageA.getByRole('button', { name: '批次与灰度发布' }).click();
    await pageA.getByLabel(/对公付款审批流程301/).check();
    await pageA.getByRole('button', { name: '校验并冻结批次' }).click();
    await expect(pageA.getByTestId('e9-freeze-confirm-modal')).toContainText('50,000 元');
    await pageA.getByTestId('e9-freeze-confirm-submit').click();
    await expect(pageA.getByText(/已冻结批次/).first()).toBeVisible({ timeout: 10000 });

    // Window B reloads fresh 50k, updates to 120k, and passes validation
    const bSave120 = await fetch(`${origin}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers: headersB,
      body: JSON.stringify({
        formKind: 'expense_payment',
        expectedRevision: await fetchExpectedRevision(origin, '301', headersB, 'rules'),
        rules: [
          { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', policyRef: '财务内控红线' },
          { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: true, action: 'must_review', policyRef: '合同付款管理规定' },
          { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold: 120000 }, policyRef: '2026年财务新规' },
        ],
      }),
    });
    expect(bSave120.status).toBe(200);
    await fetch(`${origin}/api/e9-workbench/workflows/301/acceptance-cases/generate`, {
      method: 'POST',
      headers: headersB,
      body: JSON.stringify({ mode: 'fill_missing' }),
    });
    const bVal120 = await fetch(`${origin}/api/e9-workbench/workflows/301/validation/run`, {
      method: 'POST',
      headers: headersB,
      body: JSON.stringify({}),
    });
    expect(bVal120.status).toBe(200);

    // Window A clicks publish on stale 50k batch -> blocked as stale with recheck button
    await pageA.getByRole('button', { name: '发布并锁定' }).first().click();
    await expect(pageA.getByTestId('e9-batch-stale-badge').first()).toBeVisible({ timeout: 10000 });
    await expect(pageA.getByTestId('e9-batch-recheck-btn').first()).toBeVisible();
    await pageA.screenshot({ path: join(SHOT_DIR, '03-multiwindow-stale-batch.png'), fullPage: true });

    // Clicking '重新验收并重新冻结' reloads 120,000 and shows amber confirmation banner!
    await pageA.getByTestId('e9-batch-recheck-btn').first().click();
    await expect(pageA.getByLabel('审批阈值(元)')).toHaveValue('120000', { timeout: 10000 });
    await expect(pageA.getByTestId('e9-confirm-latest-config-btn')).toBeVisible({ timeout: 10000 });
    await pageA.screenshot({ path: join(SHOT_DIR, '04-multiwindow-recheck-confirm-banner.png'), fullPage: true });

    // Confirm latest config, re-run validation, freeze — summary MUST show 120,000 元!
    await pageA.getByTestId('e9-confirm-latest-config-btn').click();
    await pageA.getByRole('button', { name: '运行全部必测验收' }).click();
    await expect(pageA.getByTestId('e9-release-gate-card')).toContainText('已验收通过，可冻结', { timeout: 10000 });

    await pageA.getByRole('button', { name: '批次与灰度发布' }).click();
    await pageA.getByLabel(/对公付款审批流程301/).check();
    await pageA.getByRole('button', { name: '校验并冻结批次' }).click();
    await expect(pageA.getByTestId('e9-freeze-confirm-modal')).toContainText('120,000 元');
    await pageA.screenshot({ path: join(SHOT_DIR, '05-multiwindow-freeze-confirm-120k.png'), fullPage: true });
    await pageA.getByTestId('e9-freeze-confirm-submit').click();
    await expect(pageA.getByTestId('e9-freeze-confirm-modal')).toHaveCount(0, { timeout: 10000 });
    await expect(
      pageA.getByTestId('e9-batch-snapshot-summary').filter({ hasText: '120,000 元' }).first()
    ).toBeVisible({ timeout: 10000 });

    await contextA.close();
    await contextB.close();
  } finally {
    await cleanup();
  }
});
