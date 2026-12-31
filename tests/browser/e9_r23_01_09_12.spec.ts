/**
 * R23 regression tests — E9 跨资产并发与联合保存原子性/幂等性（浏览器 UI 层）。
 *
 * 编号对应需求文档 R23-01～R23-09 与 R23-12（10 个用例，各对应一个 test()）：
 *   R23-01 规则先行保存后，映射保存按 scoped CAS 独立基线校验（跨范围变更提醒、不阻塞）
 *   R23-02 映射先行保存后，规则保存按 scoped CAS 独立基线校验（反向交叉提醒、不阻塞）
 *   R23-03 跨资产联合保存冲突范围判定（conflictScope 精确指向资产范围）
 *   R23-04 联合保存冲突时，冲突弹窗同屏展示变更明细与最新配置预览
 *   R23-05 冲突合并面板逐项选择「保留我的/采用最新」后原子提交
 *   R23-06 冲突未决项提示：未逐项选择时确认按钮禁用且提示剩余数量
 *   R23-07 放弃冲突并重载：本地未保存修改被清空、加载最新服务端配置
 *   R23-08 保存草稿冲突后重试：修改仍已保留（skipReload），重新提交不覆盖他人配置
 *   R23-09 联合保存失败回滚后：字段映射与业务规则两个范围的服务端状态均不产生部分写入
 *          （并记录双范围冲突同屏展示/整体合并的已知缺陷，保持红）
 *   R23-12 冲突弹窗提供「放弃本地修改并重载最新」出口，放弃后服务端配置不被本地修改覆盖
 *
 * R23-10/R23-11（后端原子性/幂等性）见 tests/e9_r23_atomic_10_11.test.ts。
 *
 * 预置数据与原型 e9_round22_multiwindow.spec.ts 一致：
 *   流程 301，阈值 50,000 元，金额单位元，双窗口共用同一服务 + 同一 SQLite 数据库，
 *   账号 zhao.kai@xinghai.cn（赵凯）/ shen.mz@xinghai.cn（沈明哲）。
 *   API 仅用于数据初始化与最终结果读取；所有业务操作均通过真实 Playwright UI 完成。
 *
 * 运行方式：npx playwright test tests/browser/e9_r23_01_09_12.spec.ts
 * （浏览器用例必须使用 Playwright runner，不能用 node --test。）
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
const THRESHOLD_MERGE_ROW = `rule:${THRESHOLD_RULE}:threshold`;

// ─── 后端服务（同一服务 + 同一 SQLite 数据库，供双窗口共享） ───────────────────

async function bootUiServer() {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r23-mw-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'r23-mw.sqlite'),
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

// ─── 预置：导入流程 301 + 初始映射（元）+ 初始规则（阈值 50000 元） ───────────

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

// ─── 登录 + 进入实施工作台 ───────────────────────────────────────────────────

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

async function selectMappingTab(page: Page, wfId = WF_ID) {
  await page.getByRole('button', { name: '分组、模板与字段映射' }).click();
  await page.getByLabel('选择目标流程').selectOption(wfId);
  await expect(page.getByLabel('本次付款金额单位')).toBeVisible({ timeout: 10000 });
}

async function selectRulesTab(page: Page) {
  await page.getByRole('button', { name: '规则与试跑' }).click();
  await expect(page.getByLabel('审批阈值(元)')).toBeVisible({ timeout: 10000 });
}

/** 窗口 B：通过 UI 修改阈值并保存规则基线 */
async function bSaveRulesThreshold(page: Page, threshold: number) {
  await selectRulesTab(page);
  await page.getByLabel('审批阈值(元)').fill(String(threshold));
  await page.getByRole('button', { name: '保存规则包草稿' }).first().click();
  await expect(page.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });
}

/** 窗口 B：通过 UI 修改金额单位并保存映射基线 */
async function bSaveMappingUnit(page: Page, unit: string) {
  await selectMappingTab(page);
  await page.getByLabel('本次付款金额单位').selectOption(unit);
  await page.getByRole('button', { name: '保存字段映射草稿' }).first().click();
  await expect(page.getByText(/已保存字段映射/).first()).toBeVisible({ timeout: 10000 });
}

/** 双范围均 dirty 时，通过导航未保存守卫触发联合保存 /drafts */
async function triggerJointSaveConflict(page: Page) {
  const overviewTab = page.getByRole('navigation', { name: '系统管理一级导航' }).getByRole('button', { name: '平台总览' });
  await overviewTab.click();
  await expect(page.getByTestId('e9-unsaved-switch-modal')).toBeVisible({ timeout: 10000 });
  await page.getByTestId('e9-switch-save-continue').click();
  const conflictModal = page.getByTestId('e9-version-conflict-modal');
  await expect(conflictModal).toBeVisible({ timeout: 10000 });
  return conflictModal;
}

// ─── 服务端配置读取（API 仅用于最终结果校验） ────────────────────────────────

interface ServerDetail {
  mappingEntries?: { semanticKey?: string; semanticLabel?: string; physicalFieldId?: string; unit?: string }[];
  rules?: { ruleCode?: string; name?: string; params?: { threshold?: number }; policyRef?: string }[];
}

async function serverDetail(origin: string, token: string): Promise<ServerDetail> {
  const r = await fetch(`${origin}/api/e9-workbench/workflows/${WF_ID}/detail`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(r.ok).toBeTruthy();
  return (await r.json()) as ServerDetail;
}

function thresholdOf(d: ServerDetail): number | undefined {
  return d.rules?.find((r) => r.ruleCode === THRESHOLD_RULE)?.params?.threshold;
}

function policyRefOf(d: ServerDetail): string | undefined {
  return d.rules?.find((r) => r.ruleCode === THRESHOLD_RULE)?.policyRef;
}

function amountUnitOf(d: ServerDetail): string | undefined {
  return d.mappingEntries?.find((e) => e.semanticKey === 'amount')?.unit;
}

// ─── 冲突合并面板辅助（按 row id 显式选择 radio） ─────────────────────────────

/** 打开冲突合并面板（冲突弹窗已展示后调用） */
async function openMergePanel(page: Page) {
  await page.getByTestId('e9-conflict-reapply-merge').click();
  const panel = page.getByTestId('e9-conflict-merge-panel');
  await expect(panel).toBeVisible({ timeout: 5000 });
  return panel;
}

/** 按 row id 选择「保留我的」（local）或「采用最新」（remote）；radio 顺序 nth(0)=保留我的, nth(1)=采用最新 */
async function chooseMergeRadio(panel: ReturnType<Page['getByTestId']>, rowId: string, side: 'local' | 'remote') {
  const radios = panel.locator(`input[name="merge-${rowId}"]`);
  await expect(radios).toHaveCount(2);
  await radios.nth(side === 'local' ? 0 : 1).check();
}

/** 确认合并保存（所有冲突项已逐项选择后可用） */
async function confirmMergeSave(page: Page) {
  const btn = page.getByTestId('e9-conflict-confirm-merge-save');
  await expect(btn).toBeEnabled({ timeout: 5000 });
  await btn.click();
}

// ═══════════════════════════════════════════════════════════════════════════
// R23-01：规则先行保存后，映射保存按 scoped CAS 独立基线校验
// ═══════════════════════════════════════════════════════════════════════════
test('R23-01: 双窗口并发——B 保存规则后，A 保存映射按独立基线成功并提醒跨范围变更', async ({ browser }) => {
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

    // A：修改映射（金额单位 yuan→wan）与规则制度依据，两个范围同时 dirty
    await pageA.getByLabel('本次付款金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-01规则');

    // B：保存规则（阈值 99000）成功 → 仅规则基线前进，映射基线不变
    await bSaveRulesThreshold(pageB, 99000);
    const afterB = await serverDetail(ctx.origin, tokenA);
    expect(thresholdOf(afterB)).toBe(99000);
    expect(amountUnitOf(afterB)).toBe('yuan');

    // A：切回映射页签保存 → scoped CAS 仅校验映射基线，保存成功并给出跨范围 warning
    await pageA.getByRole('button', { name: '分组、模板与字段映射' }).click();
    await expect(pageA.getByLabel('本次付款金额单位')).toHaveValue('wan');
    await pageA.getByRole('button', { name: '保存字段映射草稿' }).first().click();
    await expect(pageA.getByText(/已保存字段映射草稿.*检测到另一窗口已更新业务规则/).first()).toBeVisible({ timeout: 10000 });
    await expect(pageA.getByTestId('e9-version-conflict-modal')).toHaveCount(0);

    // 服务端：A 的映射已落库，B 的规则未被覆盖，A 未保存的规则修改不落库
    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(amountUnitOf(finalDetail)).toBe('wan');
    expect(thresholdOf(finalDetail)).toBe(99000);
    expect(policyRefOf(finalDetail)).toBe('2025年财务授权表');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-02：映射先行保存后，规则保存按 scoped CAS 独立基线校验
// ═══════════════════════════════════════════════════════════════════════════
test('R23-02: 双窗口并发——B 保存映射后，A 保存规则按独立基线成功并提醒跨范围变更', async ({ browser }) => {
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

    // A：修改映射与规则制度依据，两个范围同时 dirty
    await pageA.getByLabel('本次付款金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-02规则');

    // B：保存映射（金额单位 yuan→wan）成功 → 仅映射基线前进
    await bSaveMappingUnit(pageB, 'wan');
    const afterB = await serverDetail(ctx.origin, tokenA);
    expect(amountUnitOf(afterB)).toBe('wan');
    expect(thresholdOf(afterB)).toBe(50000);

    // A：切回规则页签保存 → scoped CAS 仅校验规则基线，保存成功并给出跨范围 warning
    await pageA.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(pageA.getByText(/已保存 3 层结构化业务规则包.*检测到另一窗口已更新字段映射/).first()).toBeVisible({ timeout: 10000 });
    await expect(pageA.getByTestId('e9-version-conflict-modal')).toHaveCount(0);

    // 服务端：A 的规则已落库，B 的映射未被覆盖
    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(policyRefOf(finalDetail)).toBe('2026年R23-02规则');
    expect(thresholdOf(finalDetail)).toBe(50000);
    expect(amountUnitOf(finalDetail)).toBe('wan');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-03：跨资产联合保存冲突范围判定（conflictScope 精确指向资产范围）
// ═══════════════════════════════════════════════════════════════════════════
test('R23-03: 联合保存（/drafts）冲突范围判定——规则基线过期时 conflictScope 指向 rules', async ({ browser }) => {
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

    // A：两个范围都 dirty（映射 wan + 规则制度依据）
    await pageA.getByLabel('本次付款金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-03规则');

    // B：只保存规则（阈值 88000）→ 规则基线前进，映射基线不变
    await bSaveRulesThreshold(pageB, 88000);

    // A：切换流程触发 dirty 守卫 → 保存并继续 → 联合保存 /drafts
    // 映射基线仍有效（B 未动映射），规则基线已过期（B 动了规则）→ conflictScope 应为 rules
    const conflictModal = await triggerJointSaveConflict(pageA);
    await expect(conflictModal.getByText(/该流程业务规则配置/)).toBeVisible({ timeout: 5000 });
    await expect(conflictModal.getByText(/88,000\s*元/)).toBeVisible({ timeout: 5000 });

    // 服务端：规则保持 B 的 88000，映射保持初始 yuan（A 联合保存整体失败，无部分写入）
    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(thresholdOf(finalDetail)).toBe(88000);
    expect(amountUnitOf(finalDetail)).toBe('yuan');
    expect(policyRefOf(finalDetail)).toBe('2025年财务授权表');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-04：联合保存冲突时，冲突弹窗同屏展示变更明细与最新配置预览
// ═══════════════════════════════════════════════════════════════════════════
test('R23-04: 冲突弹窗同屏展示冲突明细（变更字段 old → new 格式）', async ({ browser }) => {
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

    // A：两个范围都 dirty
    await pageA.getByLabel('本次付款金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-04规则');

    // B：保存规则（阈值 80000）
    await bSaveRulesThreshold(pageB, 80000);

    // A：联合保存触发冲突 → 弹窗必须同屏展示冲突明细
    const conflictModal = await triggerJointSaveConflict(pageA);
    await expect(conflictModal.getByText(/保存已暂停：该流程配置已被其他窗口修改/)).toBeVisible({ timeout: 5000 });
    // 变更字段明细：{ch.label}：{old} → {new}（formatConflictValue 为阈值追加「 元」）
    await expect(conflictModal.getByText(/50,000\s*元\s*→\s*80,000\s*元/)).toBeVisible({ timeout: 5000 });
    await pageA.getByTestId('e9-conflict-view-latest').click();
    await expect(pageA.getByTestId('e9-conflict-latest-preview')).toContainText('80,000 元', { timeout: 5000 });

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-05：冲突合并面板逐项选择后整体保存原子提交
// ═══════════════════════════════════════════════════════════════════════════
test('R23-05: 合并面板逐项选择「保留我的/采用最新」后原子提交（单范围冲突）', async ({ browser }) => {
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

    // A：只 dirty 规则范围（制度依据 + 本地阈值 60000）
    await selectRulesTab(pageA);
    await pageA.getByLabel('审批阈值(元)').fill('60000');
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-05规则');

    // B：保存规则（阈值 80000）→ 同字段冲突
    await bSaveRulesThreshold(pageB, 80000);

    // A：保存规则 → 409 冲突弹窗
    await pageA.getByRole('button', { name: '保存规则包草稿' }).first().click();
    const conflictModal = pageA.getByTestId('e9-version-conflict-modal');
    await expect(conflictModal).toBeVisible({ timeout: 10000 });

    // 逐项选择：阈值行选「保留我的」（local = A 本地的 50000）
    const panel = await openMergePanel(pageA);
    await chooseMergeRadio(panel, THRESHOLD_MERGE_ROW, 'local');
    await confirmMergeSave(pageA);

    await expect(conflictModal).toHaveCount(0, { timeout: 10000 });
    await expect(pageA.getByText(/已按您的合并选择保存规则草稿/).first()).toBeVisible({ timeout: 10000 });

    // 服务端：阈值为 A 选择的 local 值 60000，制度依据为 A 的合并后规则值
    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(thresholdOf(finalDetail)).toBe(60000);
    expect(policyRefOf(finalDetail)).toBe('2026年R23-05规则');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-06：冲突未决项提示（未逐项选择时确认按钮禁用且提示剩余数量）
// ═══════════════════════════════════════════════════════════════════════════
test('R23-06: 冲突未决项提示——未逐项选择时确认按钮禁用且 pending-hint 显示剩余数量', async ({ browser }) => {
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

    // A：只 dirty 规则范围（本地阈值 60000 + 制度依据），与 B 的阈值形成同字段冲突
    await selectRulesTab(pageA);
    await pageA.getByLabel('审批阈值(元)').fill('60000');
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-06规则');

    // B：保存规则（阈值 77000）
    await bSaveRulesThreshold(pageB, 77000);

    // A：保存规则 → 409 冲突弹窗 → 打开合并面板
    await pageA.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(pageA.getByTestId('e9-version-conflict-modal')).toBeVisible({ timeout: 10000 });
    const panel = await openMergePanel(pageA);

    // 未选择任何同字段冲突项时：确认按钮必须禁用，且 pending-hint 显示剩余数量
    const confirmBtn = pageA.getByTestId('e9-conflict-confirm-merge-save');
    await expect(confirmBtn).toBeDisabled();
    const pendingHint = pageA.getByTestId('e9-conflict-pending-hint');
    await expect(pendingHint).toBeVisible({ timeout: 5000 });
    await expect(pendingHint.getByText(/还有\s*\d+\s*项冲突未选择/)).toBeVisible({ timeout: 5000 });
    await expect(panel.getByTestId(`e9-conflict-unselected-${THRESHOLD_MERGE_ROW}`)).toBeVisible();

    // 选择该冲突项后，未决提示消失且确认按钮可用（尚未提交，服务端仍为 B 的 77000）
    await chooseMergeRadio(panel, THRESHOLD_MERGE_ROW, 'local');
    await expect(pendingHint).toHaveCount(0);
    await expect(confirmBtn).toBeEnabled();
    const unchanged = await serverDetail(ctx.origin, tokenA);
    expect(thresholdOf(unchanged)).toBe(77000);
    expect(policyRefOf(unchanged)).toBe('2025年财务授权表');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-07：放弃冲突并重载（本地未保存修改被清空、加载最新服务端配置）
// ═══════════════════════════════════════════════════════════════════════════
test('R23-07: 放弃冲突并重载——本地未保存修改被清空、加载最新服务端配置', async ({ browser }) => {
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

    // A：dirty 两个范围（映射 wan + 规则制度依据）
    await pageA.getByLabel('本次付款金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-07规则');

    // B：保存规则（阈值 66000）
    await bSaveRulesThreshold(pageB, 66000);

    // A：联合保存 → 409 冲突 → 放弃冲突并重载
    const conflictModal = await triggerJointSaveConflict(pageA);
    await pageA.getByTestId('e9-conflict-discard-reload').click();

    await expect(conflictModal).toHaveCount(0, { timeout: 10000 });
    await expect(pageA.getByText(/已放弃本地未保存修改并加载最新服务端配置/).first()).toBeVisible({ timeout: 10000 });

    // 重载后：A 的本地修改被清空，加载最新服务端配置
    await pageA.getByRole('button', { name: '分组、模板与字段映射' }).click();
    await expect(pageA.getByLabel('本次付款金额单位')).toHaveValue('yuan', { timeout: 10000 });
    await selectRulesTab(pageA);
    await expect(pageA.getByLabel('审批阈值(元)')).toHaveValue('66000');
    await expect(pageA.getByLabel('阈值制度依据')).toHaveValue('2025年财务授权表');

    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(thresholdOf(finalDetail)).toBe(66000);
    expect(amountUnitOf(finalDetail)).toBe('yuan');
    expect(policyRefOf(finalDetail)).toBe('2025年财务授权表');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-08：保存草稿冲突后重试（修改仍已保留，重新提交不覆盖他人配置）
// ═══════════════════════════════════════════════════════════════════════════
test('R23-08: 冲突后修改仍已保留（skipReload），重新提交不覆盖他人配置', async ({ browser }) => {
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

    // A：只 dirty 规则范围（本地阈值 60000 + 制度依据）
    await selectRulesTab(pageA);
    await pageA.getByLabel('审批阈值(元)').fill('60000');
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-08规则');

    // B：保存规则（阈值 55000）
    await bSaveRulesThreshold(pageB, 55000);

    // A：保存规则 → 409 冲突（skipReload=true，本地修改仍保留）
    await pageA.getByRole('button', { name: '保存规则包草稿' }).first().click();
    const conflictModal = pageA.getByTestId('e9-version-conflict-modal');
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    await expect(pageA.getByText(/该流程业务规则已被其他窗口修改，为避免覆盖最新配置，您的修改仍已保留/)).toBeVisible({ timeout: 5000 });
    await pageA.getByTestId('e9-conflict-return-edit').click();
    await expect(pageA.getByLabel('阈值制度依据')).toHaveValue('2026年R23-08规则');

    // 重新提交 → 再次冲突，通过合并面板选择「采用最新」（remote = B 的 55000）
    await pageA.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    const panel = await openMergePanel(pageA);
    await chooseMergeRadio(panel, THRESHOLD_MERGE_ROW, 'remote');
    await confirmMergeSave(pageA);

    await expect(conflictModal).toHaveCount(0, { timeout: 10000 });
    await expect(pageA.getByText(/已按您的合并选择保存规则草稿/).first()).toBeVisible({ timeout: 10000 });

    // 服务端：阈值保持 B 的 55000（未覆盖），A 的制度依据合并保存
    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(thresholdOf(finalDetail)).toBe(55000);
    expect(policyRefOf(finalDetail)).toBe('2026年R23-08规则');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-09：联合保存失败回滚后（两个范围均不产生部分写入）
// ═══════════════════════════════════════════════════════════════════════════
test('R23-09: 联合保存失败回滚后——字段映射与业务规则两个范围的服务端状态均不产生部分写入', async ({ browser }) => {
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

    // A：dirty 两个范围（映射 wan + 规则制度依据）
    await pageA.getByLabel('本次付款金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-09规则');

    // B：同时保存映射（wan）与规则（阈值 44000）→ 两个基线均前进
    await bSaveMappingUnit(pageB, 'wan');
    await bSaveRulesThreshold(pageB, 44000);

    // A：联合保存 → /drafts 原子请求 → 映射 409 → tx 整体回滚
    const conflictModal = await triggerJointSaveConflict(pageA);

    // 服务端：A 的修改均未落库，两个范围均保持 B 的最新状态（无部分写入）
    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(amountUnitOf(finalDetail)).toBe('wan');
    expect(thresholdOf(finalDetail)).toBe(44000);
    expect(policyRefOf(finalDetail)).toBe('2025年财务授权表');

    // 缺陷记录（测试保持红，不修复业务代码）：
    // 当前实现中 /drafts 遇 409 只抛出首个失败范围（mapping）的 conflictScope，
    // 弹窗无法同屏展示映射 + 规则双范围冲突明细，也无法通过合并面板原子保存两个范围。
    await expect(conflictModal.getByText(/本次付款金额/)).toBeVisible({ timeout: 5000 });
    await expect(conflictModal.getByText(/44,000\s*元/)).toBeVisible({ timeout: 5000 });

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// R23-12：冲突弹窗提供「放弃本地修改并重载最新」出口（放弃后服务端不被覆盖）
// ═══════════════════════════════════════════════════════════════════════════
test('R23-12: 冲突弹窗「放弃本地修改并重载最新」出口——放弃后服务端配置不被本地修改覆盖', async ({ browser }) => {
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

    // A：dirty 两个范围
    await pageA.getByLabel('本次付款金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('阈值制度依据').fill('2026年R23-12规则');

    // B：保存规则（阈值 33000）
    await bSaveRulesThreshold(pageB, 33000);

    // A：联合保存 → 409 冲突 → 放弃冲突并重载
    const conflictModal = await triggerJointSaveConflict(pageA);
    await pageA.getByTestId('e9-conflict-discard-reload').click();
    await expect(conflictModal).toHaveCount(0, { timeout: 10000 });
    await expect(pageA.getByText(/已放弃本地未保存修改并加载最新服务端配置/).first()).toBeVisible({ timeout: 10000 });
    await pageA.getByRole('button', { name: '分组、模板与字段映射' }).click();
    await expect(pageA.getByLabel('本次付款金额单位')).toHaveValue('yuan', { timeout: 10000 });

    // 退出登录 → 重新登录 A，确认服务端配置未被覆盖
    await pageA.locator('button[aria-haspopup="menu"]').first().click();
    await pageA.getByRole('button', { name: '退出登录' }).click();
    await expect(pageA.getByRole('button', { name: '账号密码登录' })).toBeVisible({ timeout: 10000 });
    await loginAndOpenWorkbench(pageA, ctx.origin, 'zhao.kai@xinghai.cn');
    await selectMappingTab(pageA);
    await expect(pageA.getByLabel('本次付款金额单位')).toHaveValue('yuan', { timeout: 10000 });

    const finalDetail = await serverDetail(ctx.origin, tokenA);
    expect(thresholdOf(finalDetail)).toBe(33000);
    expect(amountUnitOf(finalDetail)).toBe('yuan');
    expect(policyRefOf(finalDetail)).toBe('2025年财务授权表');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});
