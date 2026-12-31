/**
 * 原始 R23-01～09、R23-12 业务场景逐项补齐的回归测试（真实 Playwright UI）。
 *
 * 场景定义来源：原始任务书《第一批：跨资产并发与组合保存回归测试（R23-01～12）》
 * 及《R23-01～12 原始业务场景定义》，本文件严格按原文场景与验收要求编写，不重定义验收标准。
 * 统一初始条件：流程 301、审批阈值 50,000 元、付款金额/合同金额单位元；
 * 两个独立浏览器窗口共享同一服务与同一 SQLite 数据库；
 * A = zhao.kai@xinghai.cn，B = shen.mz@xinghai.cn；API 仅用于数据初始化与最终结果读取。
 *
 * 本文件为新增补齐测试；tests/browser/e9_r23_01_09_12.spec.ts 中的现有测试原样保留作为补充测试。
 *
 * 运行：PLAYWRIGHT_CHROMIUM_EXECUTABLE=<chrome> npx playwright test tests/browser/e9_r23_original_01_09_12.spec.ts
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
const THRESHOLD_RULE = 'PARAM_APPROVAL_THRESHOLD';

// ─── 后端服务（双窗口共享同一服务 + 同一 SQLite 数据库） ───────────────────

async function bootUiServer() {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r23-orig-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'r23-orig.sqlite'),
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

// ─── 预置：流程 301 + 初始映射（元）+ 初始规则（阈值 50,000 元） ─────────────

async function seedWorkflow301(origin: string, tokenA: string) {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` };

  const imp = await fetch(`${origin}/api/e9-workbench/inventory/import`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      items: [
        {
          workflowId: WF_ID,
          workflowName: `对公付款审批流程${WF_ID}`,
          categoryName: '财务资金',
          formId: `-${WF_ID}`,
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

  const mapResp = await fetch(`${origin}/api/e9-workbench/workflows/${WF_ID}/field-mapping`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      formKind: 'expense_payment',
      remarkFieldId: 'remark',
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
  });
  expect(mapResp.status).toBe(200);

  const rulesResp = await fetch(`${origin}/api/e9-workbench/workflows/${WF_ID}/rules`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      formKind: 'expense_payment',
      expectedRevision: await fetchExpectedRevision(origin, WF_ID, headers, 'rules'),
      rules: [
        { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', policyRef: '财务内控红线' },
        { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: true, action: 'must_review', policyRef: '合同付款管理规定' },
        { ruleCode: THRESHOLD_RULE, name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold: 50000 }, policyRef: '2025年财务授权表' },
      ],
    }),
  });
  expect(rulesResp.status).toBe(200);
}

// ─── 真实 UI 操作辅助 ───────────────────────────────────────────────────────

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

async function selectMappingTab(page: Page) {
  await page.getByRole('button', { name: '分组、模板与字段映射' }).click();
  await page.getByLabel('选择目标流程').selectOption(WF_ID);
  await expect(page.getByLabel('本次付款金额单位')).toBeVisible({ timeout: 10000 });
}

async function selectRulesTab(page: Page) {
  await page.getByRole('button', { name: '规则与试跑' }).click();
  await expect(page.getByLabel('审批阈值(元)')).toBeVisible({ timeout: 10000 });
}

async function bSaveThreshold(page: Page, threshold: number) {
  await selectRulesTab(page);
  await page.getByLabel('审批阈值(元)').fill(String(threshold));
  await page.getByRole('button', { name: '保存规则包草稿' }).first().click();
  await expect(page.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });
}

async function bSaveAmountUnit(page: Page, unit: string) {
  await selectMappingTab(page);
  await page.getByLabel('本次付款金额单位').selectOption(unit);
  await page.getByRole('button', { name: '保存字段映射草稿' }).first().click();
  await expect(page.getByText(/已保存字段映射/).first()).toBeVisible({ timeout: 10000 });
}

/** 导航未保存守卫 → 「保存并继续」触发组合保存 /drafts */
async function saveAndContinue(page: Page) {
  const overviewTab = page.getByRole('navigation', { name: '系统管理一级导航' }).getByRole('button', { name: '平台总览' });
  await overviewTab.click();
  await expect(page.getByTestId('e9-unsaved-switch-modal')).toBeVisible({ timeout: 10000 });
  await page.getByTestId('e9-switch-save-continue').click();
  const modal = page.getByTestId('e9-version-conflict-modal');
  await expect(modal).toBeVisible({ timeout: 10000 });
  return modal;
}

/** 按 row id 选择「保留我的」（local）或「采用最新」（remote） */
async function chooseMergeRadio(panel: ReturnType<Page['getByTestId']>, rowId: string, side: 'local' | 'remote') {
  const radios = panel.locator(`input[name="merge-${rowId}"]`);
  await expect(radios).toHaveCount(2);
  await radios.nth(side === 'local' ? 0 : 1).check();
}

// ─── API 仅用于读取最终结果 ─────────────────────────────────────────────────

interface ServerDetail {
  revision?: {
    mappingVersion?: string | null;
    mappingRevisionSeq?: number;
    ruleVersion?: string | null;
    ruleRevisionSeq?: number;
    processVersion?: string | null;
    dependencyGraphHash?: string;
    configFingerprint?: string;
    revisionToken?: string;
  };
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

function thresholdOf(d: ServerDetail) {
  return d.rules?.find((r) => r.ruleCode === THRESHOLD_RULE)?.params?.threshold;
}
function policyRefOf(d: ServerDetail) {
  return d.rules?.find((r) => r.ruleCode === THRESHOLD_RULE)?.policyRef;
}
function unitOf(d: ServerDetail, semanticKey: string) {
  return d.mappingEntries?.find((e) => e.semanticKey === semanticKey)?.unit;
}

// ═══════════════════════════════════════════════════════════════════════════
// R23-01：A 同时修改规则与映射，B 修改阈值为 99,000 元，A 保存并继续
// 验收：不得覆盖 B 的阈值，不得部分保存
// ═══════════════════════════════════════════════════════════════════════════
test('R23-01 [原始场景]: A 同改规则与映射，B 改阈值 99,000，A 保存并继续不得覆盖且不得部分保存', async ({ browser }) => {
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

    await pageA.getByLabel('本次付款金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-01原始制度');
    await bSaveThreshold(pageB, 99000);

    const afterB = await serverDetail(ctx.origin, tokenA);
    expect(thresholdOf(afterB)).toBe(99000);

    await saveAndContinue(pageA);

    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(thresholdOf(finalDetail)).toBe(99000);
    expect(unitOf(finalDetail, 'amount')).toBe('yuan');
    expect(policyRefOf(finalDetail)).toBe('2025年财务授权表');
    expect(finalDetail.revision?.mappingVersion).toBe(afterB.revision?.mappingVersion);
    expect(finalDetail.revision?.mappingRevisionSeq).toBe(afterB.revision?.mappingRevisionSeq);
    expect(finalDetail.revision?.ruleVersion).toBe(afterB.revision?.ruleVersion);
    expect(finalDetail.revision?.ruleRevisionSeq).toBe(afterB.revision?.ruleRevisionSeq);

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-02：A 先保存映射再保存规则，B 已修改阈值
// 验收：保存映射成功，保存规则发生冲突
// ═══════════════════════════════════════════════════════════════════════════
test('R23-02 [原始场景]: A 先保存映射再保存规则且 B 已改阈值 → 映射成功、规则冲突', async ({ browser }) => {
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

    await pageA.getByLabel('本次付款金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-02原始制度');
    await bSaveThreshold(pageB, 99000);

    await selectMappingTab(pageA);
    await pageA.getByRole('button', { name: '保存字段映射草稿' }).first().click();
    await expect(pageA.getByText(/已保存字段映射草稿/).first()).toBeVisible({ timeout: 10000 });
    const afterMapSave = await serverDetail(ctx.origin, tokenA);
    expect(unitOf(afterMapSave, 'amount')).toBe('wan');

    await selectRulesTab(pageA);
    await pageA.getByRole('button', { name: '保存规则包草稿' }).first().click();
    const conflictModal = pageA.getByTestId('e9-version-conflict-modal');
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    await expect(conflictModal.getByText(/该流程业务规则配置/)).toBeVisible({ timeout: 5000 });

    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(thresholdOf(finalDetail)).toBe(99000);
    expect(policyRefOf(finalDetail)).toBe('2025年财务授权表');
    expect(unitOf(finalDetail, 'amount')).toBe('wan');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-03：A 先保存规则再保存映射，B 已修改付款金额单位为万元
// 验收：不得覆盖 B 的万元单位
// ═══════════════════════════════════════════════════════════════════════════
test('R23-03 [原始场景]: A 先保存规则再保存映射且 B 已改万元单位 → 不得覆盖 B 的万元单位', async ({ browser }) => {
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

    await selectRulesTab(pageA);
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-03原始制度');
    await bSaveAmountUnit(pageB, 'wan');

    await selectRulesTab(pageA);
    await pageA.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(pageA.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });

    await selectMappingTab(pageA);
    await pageA.getByLabel('合同总金额单位').selectOption('wan');
    await pageA.getByRole('button', { name: '保存字段映射草稿' }).first().click();

    // 原始验收：不得覆盖 B 的万元单位；A 先保存的规则应成功
    // 观察记录（不作为额外验收标准）：A 保存规则后的后台重载会推进映射基线，
    // 使 A 随后保存映射未弹冲突弹窗而直接成功（此处仅记录，不重定义验收场景）。
    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(unitOf(finalDetail, 'amount')).toBe('wan');
    expect(policyRefOf(finalDetail)).toBe('2026年R23-03原始制度');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-04：A 修改合同金额单位及制度依据，B 修改付款金额单位
// 验收：三项修改经过确认后正确合并
// ═══════════════════════════════════════════════════════════════════════════
test('R23-04 [原始场景]: A 改合同金额单位及制度依据、B 改付款金额单位 → 三项确认后正确合并', async ({ browser }) => {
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

    await pageA.getByLabel('合同总金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-04原始制度');
    await bSaveAmountUnit(pageB, 'wan');

    await selectMappingTab(pageA);
    await pageA.getByRole('button', { name: '保存字段映射草稿' }).first().click();
    const conflictModal = pageA.getByTestId('e9-version-conflict-modal');
    await expect(conflictModal).toBeVisible({ timeout: 10000 });

    await pageA.getByTestId('e9-conflict-reapply-merge').click();
    await expect(pageA.getByTestId('e9-conflict-merge-panel')).toBeVisible({ timeout: 5000 });
    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    await expect(conflictModal).toHaveCount(0, { timeout: 10000 });
    await expect(pageA.getByText(/已按您的合并选择保存字段映射草稿/).first()).toBeVisible({ timeout: 10000 });

    await selectRulesTab(pageA);
    await pageA.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(pageA.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });

    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(unitOf(finalDetail, 'amount')).toBe('wan');
    expect(unitOf(finalDetail, 'contractAmountYuan')).toBe('wan');
    expect(policyRefOf(finalDetail)).toBe('2026年R23-04原始制度');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-05：A 修改规则参数，B 修改付款金额映射，A 单独保存规则
// 验收：不污染映射编辑基线
// ═══════════════════════════════════════════════════════════════════════════
test('R23-05 [原始场景]: A 改规则参数且 B 改付款金额映射，A 单独保存规则不污染映射编辑基线', async ({ browser }) => {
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

    await pageA.getByLabel('合同总金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('审批阈值(元)').fill('60000');
    await bSaveAmountUnit(pageB, 'wan');

    await pageA.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(pageA.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });

    // 映射编辑基线不得被单独保存规则静默推进：A 随后保存映射必须 409 冲突
    await selectMappingTab(pageA);
    await pageA.getByRole('button', { name: '保存字段映射草稿' }).first().click();
    const conflictModal = pageA.getByTestId('e9-version-conflict-modal');
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    await expect(conflictModal.getByText(/该流程字段映射配置/)).toBeVisible({ timeout: 5000 });

    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(thresholdOf(finalDetail)).toBe(60000);
    expect(unitOf(finalDetail, 'amount')).toBe('wan');
    expect(unitOf(finalDetail, 'contractAmountYuan')).toBe('yuan');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-06：A 修改映射和规则，B 修改规则，A 保存映射后后台刷新
// 验收：未保存规则的编辑基线不得静默推进
// ═══════════════════════════════════════════════════════════════════════════
test('R23-06 [原始场景]: A 改映射和规则、B 改规则，A 保存映射后后台刷新不得静默推进未保存规则基线', async ({ browser }) => {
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

    await pageA.getByLabel('本次付款金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-06原始制度');
    await bSaveThreshold(pageB, 99000);

    await selectMappingTab(pageA);
    await pageA.getByRole('button', { name: '保存字段映射草稿' }).first().click();
    await expect(pageA.getByText(/已保存字段映射草稿/).first()).toBeVisible({ timeout: 10000 });

    // 后台刷新：通过真实 UI 的「重新检查最新版本」拉取服务端最新配置
    await expect(pageA.getByTestId('e9-remote-changed-dirty-banner')).toBeVisible({ timeout: 10000 });
    await pageA.getByTestId('e9-remote-changed-dirty-banner').getByRole('button', { name: '重新检查最新版本' }).click();

    await selectRulesTab(pageA);
    await pageA.getByRole('button', { name: '保存规则包草稿' }).first().click();
    const conflictModal = pageA.getByTestId('e9-version-conflict-modal');
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    await expect(conflictModal.getByText(/该流程业务规则配置/)).toBeVisible({ timeout: 5000 });

    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(unitOf(finalDetail, 'amount')).toBe('wan');
    expect(thresholdOf(finalDetail)).toBe(99000);
    expect(policyRefOf(finalDetail)).toBe('2025年财务授权表');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-07：组合保存时映射版本有效、规则版本冲突
// 验收：两个资产均不得部分提交
// ═══════════════════════════════════════════════════════════════════════════
test('R23-07 [原始场景]: 组合保存映射版本有效、规则版本冲突 → 两个资产均不得部分提交', async ({ browser }) => {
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

    await pageA.getByLabel('本次付款金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-07原始制度');
    await bSaveThreshold(pageB, 99000);

    const afterB = await serverDetail(ctx.origin, tokenA);
    await saveAndContinue(pageA);

    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(unitOf(finalDetail, 'amount')).toBe('yuan');
    expect(policyRefOf(finalDetail)).toBe('2025年财务授权表');
    expect(thresholdOf(finalDetail)).toBe(99000);
    expect(finalDetail.revision?.mappingVersion).toBe(afterB.revision?.mappingVersion);
    expect(finalDetail.revision?.mappingRevisionSeq).toBe(afterB.revision?.mappingRevisionSeq);
    expect(finalDetail.revision?.ruleVersion).toBe(afterB.revision?.ruleVersion);
    expect(finalDetail.revision?.ruleRevisionSeq).toBe(afterB.revision?.ruleRevisionSeq);

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-08：组合保存时规则版本有效、映射版本冲突
// 验收：两个资产均不得部分提交
// ═══════════════════════════════════════════════════════════════════════════
test('R23-08 [原始场景]: 组合保存规则版本有效、映射版本冲突 → 两个资产均不得部分提交', async ({ browser }) => {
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

    await pageA.getByLabel('合同总金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-08原始制度');
    await bSaveAmountUnit(pageB, 'wan');

    const afterB = await serverDetail(ctx.origin, tokenA);
    await saveAndContinue(pageA);

    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(unitOf(finalDetail, 'amount')).toBe('wan');
    expect(unitOf(finalDetail, 'contractAmountYuan')).toBe('yuan');
    expect(policyRefOf(finalDetail)).toBe('2025年财务授权表');
    expect(finalDetail.revision?.mappingVersion).toBe(afterB.revision?.mappingVersion);
    expect(finalDetail.revision?.mappingRevisionSeq).toBe(afterB.revision?.mappingRevisionSeq);
    expect(finalDetail.revision?.ruleVersion).toBe(afterB.revision?.ruleVersion);
    expect(finalDetail.revision?.ruleRevisionSeq).toBe(afterB.revision?.ruleRevisionSeq);

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-09：两个资产同时存在版本冲突
// 验收：同时展示全部相关冲突，合并确认后整体保存（已知缺陷，保持红）
// ═══════════════════════════════════════════════════════════════════════════
test('R23-09 [原始场景]: 两资产同时版本冲突 → 同时展示全部冲突，合并确认后整体保存', async ({ browser }) => {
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

    await pageA.getByLabel('本次付款金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-09原始制度');

    // B 同时保存两个资产，使映射与规则基线同时过期
    await bSaveAmountUnit(pageB, 'wan');
    await bSaveThreshold(pageB, 99000);

    const conflictModal = await saveAndContinue(pageA);

    // 必须同时展示映射与规则两个范围的全部相关冲突
    await expect(conflictModal.getByText(/本次付款金额/)).toBeVisible({ timeout: 5000 });
    await expect(conflictModal.getByText(/99,000\s*元/)).toBeVisible({ timeout: 5000 });

    // 合并确认后整体保存两个资产
    await pageA.getByTestId('e9-conflict-reapply-merge').click();
    await expect(pageA.getByTestId('e9-conflict-merge-panel')).toBeVisible({ timeout: 5000 });
    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    await expect(conflictModal).toHaveCount(0, { timeout: 10000 });

    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(unitOf(finalDetail, 'amount')).toBe('wan');
    expect(thresholdOf(finalDetail)).toBe(99000);
    expect(policyRefOf(finalDetail)).toBe('2026年R23-09原始制度');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-12：组合保存发生冲突，点击取消后重新登录
// 验收：服务端不存在部分保存，其他顾问的配置保持正确
// ═══════════════════════════════════════════════════════════════════════════
test('R23-12 [原始场景]: 组合保存冲突后点击取消并重新登录 → 服务端无部分保存、其他顾问配置正确', async ({ browser }) => {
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

    await pageA.getByLabel('本次付款金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-12原始制度');
    await bSaveThreshold(pageB, 99000);

    const afterB = await serverDetail(ctx.origin, tokenA);
    const conflictModal = await saveAndContinue(pageA);
    // 点击冲突弹窗的取消出口「返回当前编辑」，再取消随之重新出现的切换弹窗
    await pageA.getByTestId('e9-conflict-return-edit').click();
    await expect(conflictModal).toHaveCount(0, { timeout: 10000 });
    await expect(pageA.getByTestId('e9-unsaved-switch-modal')).toBeVisible({ timeout: 5000 });
    await pageA.getByTestId('e9-switch-cancel').click();
    await expect(pageA.getByTestId('e9-unsaved-switch-modal')).toHaveCount(0, { timeout: 5000 });

    // 退出登录并重新登录 A
    await pageA.locator('button[aria-haspopup="menu"]').first().click();
    await pageA.getByRole('button', { name: '退出登录' }).click();
    await expect(pageA.getByRole('button', { name: '账号密码登录' })).toBeVisible({ timeout: 10000 });
    await loginAndOpenWorkbench(pageA, ctx.origin, 'zhao.kai@xinghai.cn');
    await selectMappingTab(pageA);
    await expect(pageA.getByLabel('本次付款金额单位')).toHaveValue('yuan', { timeout: 10000 });
    await selectRulesTab(pageA);
    await expect(pageA.getByLabel('审批阈值(元)')).toHaveValue('99000');
    await expect(pageA.getByLabel('阈值制度依据')).toHaveValue('2025年财务授权表');

    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(thresholdOf(finalDetail)).toBe(99000);
    expect(unitOf(finalDetail, 'amount')).toBe('yuan');
    expect(policyRefOf(finalDetail)).toBe('2025年财务授权表');
    expect(finalDetail.revision?.mappingVersion).toBe(afterB.revision?.mappingVersion);
    expect(finalDetail.revision?.ruleVersion).toBe(afterB.revision?.ruleVersion);

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-09 补充：使用能够区分双方贡献的数据验证整体合并
// A：合同金额单位→万元、阈值→60000、制度依据→2026年R23-09-A制度
// B：付款金额单位→万元、阈值→99000
// 合并后四项贡献可逐一归属，验证两个资产整体合并而非单范围覆盖
// ═══════════════════════════════════════════════════════════════════════════
test('R23-09 补充: 使用可区分双方贡献的数据验证整体合并', async ({ browser }) => {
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

    // A 独有贡献：合同总金额单位（yuan→wan）+ 规则阈值 60000 + 制度依据
    await pageA.getByLabel('合同总金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('审批阈值(元)').fill('60000');
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-09-A制度');

    // B 独有贡献：付款金额单位（yuan→wan）+ 规则阈值 99000
    await bSaveAmountUnit(pageB, 'wan');
    await bSaveThreshold(pageB, 99000);

    const conflictModal = await saveAndContinue(pageA);

    // 弹窗必须同时展示两个范围的全部相关冲突（映射金额单位 + 规则阈值 old → new）
    await expect(conflictModal.getByText(/本次付款金额/)).toBeVisible({ timeout: 5000 });
    await expect(conflictModal.getByText(/50,000\s*元\s*→\s*99,000\s*元/)).toBeVisible({ timeout: 5000 });

    // 合并确认：阈值采用 B 的 99,000，同时保留 A 的合同金额单位与制度依据
    await pageA.getByTestId('e9-conflict-reapply-merge').click();
    const panel = await pageA.getByTestId('e9-conflict-merge-panel');
    await expect(panel).toBeVisible({ timeout: 5000 });
    await chooseMergeRadio(panel, 'rule:PARAM_APPROVAL_THRESHOLD:threshold', 'remote');
    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    await expect(conflictModal).toHaveCount(0, { timeout: 10000 });

    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(unitOf(finalDetail, 'amount')).toBe('wan');
    expect(unitOf(finalDetail, 'contractAmountYuan')).toBe('wan');
    expect(thresholdOf(finalDetail)).toBe(99000);
    expect(policyRefOf(finalDetail)).toBe('2026年R23-09-A制度');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});
