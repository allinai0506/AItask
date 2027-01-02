/**
 * 第一批修复新增回归：合并期间第三次并发修改。
 *
 * A 与 B 在映射、规则两个范围均产生版本冲突后，A 打开合并面板并逐项选择；
 * 在 A 点击「确认合并并保存」之前，B 再次修改并保存规则（第三次并发修改）。
 * 系统必须重新检测冲突、禁止静默覆盖、保留 A 的本地编辑；
 * A 基于最新差异再次确认后，通过单次 /drafts 事务整体保存双方贡献。
 *
 * 运行：PLAYWRIGHT_CHROMIUM_EXECUTABLE=<chrome> npx playwright test tests/browser/e9_r23_dual_scope_merge_concurrency.spec.ts
 */

import { test, expect, type Page } from '@playwright/test';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';
import { fetchExpectedRevision } from '../helpers/e9RevisionHelper.ts';

const TEST_PWD = process.env.E9_R23_TEST_PWD || 'E9-R23-Playwright-2026!';
const WF_ID = '301';

async function bootUiServer() {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-dual-merge-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;
  const instance = createHAFlowApp({
    dbPath: join(dir, 'r23-dual.sqlite'),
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

async function seedWorkflow301(origin: string, tokenA: string) {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` };
  expect((await fetch(`${origin}/api/e9-workbench/inventory/import`, {
    method: 'POST', headers,
    body: JSON.stringify({
      items: [{
        workflowId: WF_ID, workflowName: `对公付款审批流程${WF_ID}`, categoryName: '财务资金', formId: `-${WF_ID}`, isBill: '1', e9Status: 'active',
        fields: [
          { fieldId: 'field30101', fieldName: 'amount', fieldLabel: '本次付款金额', fieldType: 'currency' },
          { fieldId: 'field30102', fieldName: 'paytype', fieldLabel: '付款类型', fieldType: 'select' },
          { fieldId: 'field30103', fieldName: 'has_contract', fieldLabel: '是否有合同', fieldType: 'boolean' },
          { fieldId: 'field30104', fieldName: 'contract_amt', fieldLabel: '合同总金额', fieldType: 'currency' },
          { fieldId: 'field30105', fieldName: 'hist_paid', fieldLabel: '历史已付金额', fieldType: 'currency' },
          { fieldId: 'field30106', fieldName: 'attach', fieldLabel: '发票附件', fieldType: 'attachment' },
        ],
        nodes: [{ nodeId: 'n_fin', nodeName: '财务复核', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] }],
      }],
    }),
  })).status).toBe(200);
  expect((await fetch(`${origin}/api/e9-workbench/workflows/${WF_ID}/field-mapping`, {
    method: 'POST', headers,
    body: JSON.stringify({
      formKind: 'expense_payment', remarkFieldId: 'remark',
      expectedRevision: await fetchExpectedRevision(origin, WF_ID, headers, 'mapping'),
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
  })).status).toBe(200);
  expect((await fetch(`${origin}/api/e9-workbench/workflows/${WF_ID}/rules`, {
    method: 'POST', headers,
    body: JSON.stringify({
      formKind: 'expense_payment',
      expectedRevision: await fetchExpectedRevision(origin, WF_ID, headers, 'rules'),
      rules: [
        { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', policyRef: '财务内控红线' },
        { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: true, action: 'must_review', policyRef: '合同付款管理规定' },
        { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold: 50000 }, policyRef: '2025年财务授权表' },
      ],
    }),
  })).status).toBe(200);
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
  if (await sysBtn.isVisible().catch(() => false)) await sysBtn.click();
  await expect(connBtn).toBeVisible({ timeout: 10000 });
  await connBtn.click();
  const extTab = page.getByRole('button', { name: '外部系统' }).first();
  if (await extTab.isVisible().catch(() => false)) await extTab.click();
  await page.getByRole('button', { name: '配置管理' }).first().click();
  await page.getByRole('button', { name: '实施工作台' }).click();
  await expect(page.getByText('泛微 E9 零代码实施工作台')).toBeVisible({ timeout: 15000 });
}

async function selectMappingTab(page: Page) {
  await page.getByRole('button', { name: '分组、模板与字段映射' }).click();
  await page.getByLabel('选择目标流程').selectOption(WF_ID);
  await expect(page.getByLabel('本次付款金额单位')).toBeVisible({ timeout: 10000 });
}
async function selectRulesTab(page: Page) {
  await page.getByRole('button', { name: '规则与试跑' }).click();
  await expect(page.getByLabel('审批阈值(元)')).toBeVisible({ timeout: 10000 });
}
async function saveAndContinue(page: Page) {
  await page.getByRole('navigation', { name: '系统管理一级导航' }).getByRole('button', { name: '平台总览' }).click();
  await expect(page.getByTestId('e9-unsaved-switch-modal')).toBeVisible({ timeout: 10000 });
  await page.getByTestId('e9-switch-save-continue').click();
  const modal = page.getByTestId('e9-version-conflict-modal');
  await expect(modal).toBeVisible({ timeout: 10000 });
  return modal;
}
async function chooseThresholdRemote(panel: ReturnType<Page['getByTestId']>) {
  const radios = panel.locator('input[name="merge-rule:PARAM_APPROVAL_THRESHOLD:threshold"]');
  await expect(radios).toHaveCount(2);
  await radios.nth(1).check();
}
interface ServerDetail {
  mappingEntries?: Array<{ semanticKey?: string; unit?: string }>;
  rules?: Array<{ ruleCode?: string; params?: { threshold?: number }; policyRef?: string }>;
}
async function serverDetail(origin: string, token: string): Promise<ServerDetail> {
  const r = await fetch(`${origin}/api/e9-workbench/workflows/${WF_ID}/detail`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(r.ok).toBeTruthy();
  return (await r.json()) as ServerDetail;
}
const unitOf = (d: ServerDetail, key: string) => d.mappingEntries?.find((e) => e.semanticKey === key)?.unit;
const thresholdOf = (d: ServerDetail) => d.rules?.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.params?.threshold;
const policyRefOf = (d: ServerDetail) => d.rules?.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.policyRef;

test('双范围合并期间第三次并发修改: 重新检测冲突、保留本地编辑、禁止静默覆盖', async ({ browser }) => {
  test.setTimeout(120000);
  const ctx = await bootUiServer();
  try {
    const tokenA = await ctx.loginToken('zhao.kai@xinghai.cn');
    await seedWorkflow301(ctx.origin, tokenA);

    const pageA = await browser.newPage();
    const pageB = await browser.newPage();
    await loginAndOpenWorkbench(pageA, ctx.origin, 'zhao.kai@xinghai.cn');
    await loginAndOpenWorkbench(pageB, ctx.origin, 'shen.mz@xinghai.cn');
    await selectMappingTab(pageA);
    await selectMappingTab(pageB);

    // A 修改映射与规则
    await pageA.getByLabel('合同总金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('审批阈值(元)').fill('60000');
    await pageA.getByLabel('阈值制度依据').fill('2026合并并发A制度');

    // B 同时保存两个资产 → 双范围版本冲突
    await pageB.getByLabel('本次付款金额单位').selectOption('wan');
    await pageB.getByRole('button', { name: '保存字段映射草稿' }).first().click();
    await expect(pageB.getByText(/已保存字段映射/).first()).toBeVisible({ timeout: 10000 });
    await selectRulesTab(pageB);
    await pageB.getByLabel('审批阈值(元)').fill('99000');
    await pageB.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(pageB.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });

    const conflictModal = await saveAndContinue(pageA);
    await expect(conflictModal.getByText(/50,000\s*元\s*→\s*99,000\s*元/)).toBeVisible({ timeout: 5000 });
    await pageA.getByTestId('e9-conflict-reapply-merge').click();
    const panel = await pageA.getByTestId('e9-conflict-merge-panel');
    await expect(panel).toBeVisible({ timeout: 5000 });
    await chooseThresholdRemote(panel);

    // 第三次并发修改：B 在 A 确认合并前同时改动映射（付款金额单位 wan→yuan）与规则（阈值 99000→111000）
    await selectMappingTab(pageB);
    await pageB.getByLabel('本次付款金额单位').selectOption('yuan');
    await pageB.getByRole('button', { name: '保存字段映射草稿' }).first().click();
    await expect(pageB.getByText(/已保存字段映射/).first()).toBeVisible({ timeout: 10000 });
    await selectRulesTab(pageB);
    await pageB.getByLabel('审批阈值(元)').fill('111000');
    await pageB.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(pageB.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });

    // A 确认合并 → 必须再次 409 并刷新最新差异，不得静默覆盖 B 的第三次修改
    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    await expect(pageA.getByText(/合并保存期间又检测到新的版本更新/).first()).toBeVisible({ timeout: 5000 });
    await expect(conflictModal.getByText(/99,000\s*元\s*→\s*111,000\s*元/)).toBeVisible({ timeout: 5000 });
    await expect(conflictModal.getByText(/本次付款金额/)).toBeVisible({ timeout: 5000 });

    const duringMerge = await serverDetail(ctx.origin, tokenA);
    expect(thresholdOf(duringMerge)).toBe(111000);
    expect(unitOf(duringMerge, 'amount')).toBe('yuan');
    expect(unitOf(duringMerge, 'contractAmountYuan')).toBe('yuan');
    expect(policyRefOf(duringMerge)).toBe('2025年财务授权表');

    // A 的本地编辑仍完整保留；基于最新差异重新选择并整体合并保存
    await expect(pageA.getByLabel('阈值制度依据')).toHaveValue('2026合并并发A制度');
    await pageA.getByTestId('e9-conflict-reapply-merge').click();
    const panel2 = await pageA.getByTestId('e9-conflict-merge-panel');
    await expect(panel2).toBeVisible({ timeout: 5000 });
    await chooseThresholdRemote(panel2);
    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    await expect(conflictModal).toHaveCount(0, { timeout: 10000 });

    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(thresholdOf(finalDetail)).toBe(111000);
    expect(unitOf(finalDetail, 'amount')).toBe('yuan');
    expect(unitOf(finalDetail, 'contractAmountYuan')).toBe('wan');
    expect(policyRefOf(finalDetail)).toBe('2026合并并发A制度');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

/** 双范围冲突 + A 进入合并面板并预选阈值采用最新 */
async function prepareDualScopeMerge(pageA: Page, pageB: Page, ctx: Awaited<ReturnType<typeof bootUiServer>>, tokenA: string) {
  await seedWorkflow301(ctx.origin, tokenA);
  await loginAndOpenWorkbench(pageA, ctx.origin, 'zhao.kai@xinghai.cn');
  await loginAndOpenWorkbench(pageB, ctx.origin, 'shen.mz@xinghai.cn');
  await selectMappingTab(pageA);
  await selectMappingTab(pageB);

  await pageA.getByLabel('合同总金额单位').selectOption('wan');
  await selectRulesTab(pageA);
  await pageA.getByLabel('审批阈值(元)').fill('60000');
  await pageA.getByLabel('阈值制度依据').fill('2026合并单范围并发A制度');

  await pageB.getByLabel('本次付款金额单位').selectOption('wan');
  await pageB.getByRole('button', { name: '保存字段映射草稿' }).first().click();
  await expect(pageB.getByText(/已保存字段映射/).first()).toBeVisible({ timeout: 10000 });
  await selectRulesTab(pageB);
  await pageB.getByLabel('审批阈值(元)').fill('99000');
  await pageB.getByRole('button', { name: '保存规则包草稿' }).first().click();
  await expect(pageB.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });

  const conflictModal = await saveAndContinue(pageA);
  await expect(conflictModal.getByText(/50,000\s*元\s*→\s*99,000\s*元/)).toBeVisible({ timeout: 5000 });
  await pageA.getByTestId('e9-conflict-reapply-merge').click();
  const panel = await pageA.getByTestId('e9-conflict-merge-panel');
  await expect(panel).toBeVisible({ timeout: 5000 });
  await chooseThresholdRemote(panel);
  return conflictModal;
}

/** 反例一：合并期间其他顾问只修改规则，整体合并不得退化为 /rules 单独保存 */
test('双范围合并期间仅规则再次并发修改: 仍须 /drafts 整体保存两范围', async ({ browser }) => {
  test.setTimeout(120000);
  const ctx = await bootUiServer();
  try {
    const tokenA = await ctx.loginToken('zhao.kai@xinghai.cn');
    const pageA = await browser.newPage();
    const pageB = await browser.newPage();
    const conflictModal = await prepareDualScopeMerge(pageA, pageB, ctx, tokenA);
    // 第三次并发修改仅涉及规则
    await pageB.getByLabel('审批阈值(元)').fill('111000');
    await pageB.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(pageB.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });

    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    await expect(pageA.getByText(/合并保存期间又检测到新的版本更新/).first()).toBeVisible({ timeout: 5000 });
    await expect(conflictModal).toBeVisible({ timeout: 10000 });

    await pageA.getByTestId('e9-conflict-reapply-merge').click();
    const panel2 = await pageA.getByTestId('e9-conflict-merge-panel');
    await expect(panel2).toBeVisible({ timeout: 5000 });
    await chooseThresholdRemote(panel2);
    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    await expect(conflictModal).toHaveCount(0, { timeout: 10000 });

    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(unitOf(finalDetail, 'amount')).toBe('wan');
    expect(unitOf(finalDetail, 'contractAmountYuan')).toBe('wan');
    expect(thresholdOf(finalDetail)).toBe(111000);
    expect(policyRefOf(finalDetail)).toBe('2026合并单范围并发A制度');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

/** 反例二：合并期间其他顾问只修改映射，整体合并不得退化为 /field-mapping 单独保存 */
test('双范围合并期间仅映射再次并发修改: 仍须 /drafts 整体保存两范围', async ({ browser }) => {
  test.setTimeout(120000);
  const ctx = await bootUiServer();
  try {
    const tokenA = await ctx.loginToken('zhao.kai@xinghai.cn');
    const pageA = await browser.newPage();
    const pageB = await browser.newPage();
    const conflictModal = await prepareDualScopeMerge(pageA, pageB, ctx, tokenA);

    // 第三次并发修改仅涉及映射
    await selectMappingTab(pageB);
    await pageB.getByLabel('本次付款金额单位').selectOption('yuan');
    await pageB.getByRole('button', { name: '保存字段映射草稿' }).first().click();
    await expect(pageB.getByText(/已保存字段映射/).first()).toBeVisible({ timeout: 10000 });

    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    await expect(pageA.getByText(/合并保存期间又检测到新的版本更新/).first()).toBeVisible({ timeout: 5000 });
    await expect(conflictModal).toBeVisible({ timeout: 10000 });

    await pageA.getByTestId('e9-conflict-reapply-merge').click();
    const panel2 = await pageA.getByTestId('e9-conflict-merge-panel');
    await expect(panel2).toBeVisible({ timeout: 5000 });
    await chooseThresholdRemote(panel2);
    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    await expect(conflictModal).toHaveCount(0, { timeout: 10000 });

    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(unitOf(finalDetail, 'amount')).toBe('yuan');
    expect(unitOf(finalDetail, 'contractAmountYuan')).toBe('wan');
    expect(thresholdOf(finalDetail)).toBe(99000);
    expect(policyRefOf(finalDetail)).toBe('2026合并单范围并发A制度');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});
