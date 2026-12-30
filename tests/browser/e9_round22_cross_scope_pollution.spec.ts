/**
 * R22 跨 scope 基线污染复现测试
 * 
 * 测试 P1-01: 保存字段映射污染规则基线
 * 测试 P1-02: 保存规则污染映射基线
 * 
 * 核心问题场景：
 * 1. 用户 A 和 B 同时打开流程 301
 * 2. A 修改 mapping，B 修改 rules
 * 3. B 先保存 rules 成功
 * 4. A 保存 mapping - 应该检测到 B 的修改，但实际可能没有
 * 5. A 的 baseRulesRevisionRef.current 仍然是旧的，导致后续保存 rules 时出错
 */

import { test, expect, type Page } from '@playwright/test';
import express from 'express';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';
import { fetchExpectedRevision } from '../helpers/e9RevisionHelper.ts';

const TEST_PWD = process.env.E9_R22_TEST_PWD || 'E9-R22-Playwright-2026!';
const SHOT_DIR = resolve('docs/screenshots/e9-r22');

async function bootUiServer() {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r22-crossscope-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'r22-crossscope.sqlite'),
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
  const connBtn = page.getByRole('button', { name: /连接器与 (系统)?集成/ }).first();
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

test('R22 P1-01: 保存字段映射不应污染规则基线', async ({ browser }) => {
  test.setTimeout(180000);
  mkdirSync(SHOT_DIR, { recursive: true });
  const { origin, loginToken, cleanup } = await bootUiServer();

  try {
    const tokenA = await loginToken('zhao.kai@xinghai.cn');
    const tokenB = await loginToken('li.ming@xinghai.cn');
    const headersA = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` };
    const headersB = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` };

    // 初始化流程 301：包含字段映射和规则
    await fetch(`${origin}/api/e9-workbench/inventory/import`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({
        items: [
          {
            workflowId: '301',
            workflowName: '对公付款审批流程 301',
            categoryName: '财务资金',
            formId: '-301',
            isBill: '1',
            e9Status: 'active',
            fields: [
              { fieldId: 'field30101', fieldName: 'amount', fieldLabel: '本次付款金额', fieldType: 'currency' },
              { fieldId: 'field30102', fieldName: 'paytype', fieldLabel: '付款类型', fieldType: 'select' },
              { fieldId: 'field30103', fieldName: 'has_contract', fieldLabel: '是否有合同', fieldType: 'boolean' },
            ],
            nodes: [{ nodeId: 'n_fin', nodeName: '财务复核', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] }],
          },
        ],
      }),
    });

    // 创建初始字段映射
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
        ],
      }),
    });

    // 创建初始规则（阈值 50000）
    await fetch(`${origin}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({
        formKind: 'expense_payment',
        expectedRevision: await fetchExpectedRevision(origin, '301', headersA, 'rules'),
        rules: [
          { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold: 50000 }, policyRef: '2025 年财务授权表' },
        ],
      }),
    });

    // 窗口 A 和 B 同时打开工作台面
    const contextA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const contextB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    pageA.setDefaultTimeout(15000);
    pageB.setDefaultTimeout(15000);

    await loginAndOpenWorkbench(pageA, origin, 'zhao.kai@xinghai.cn');
    await loginAndOpenWorkbench(pageB, origin, 'li.ming@xinghai.cn');

    // 两个窗口都选择流程 301
    await pageA.getByLabel('选择目标流程').selectOption('301');
    await pageB.getByLabel('选择目标流程').selectOption('301');

    // 等待两个窗口都加载完成
    await expect(pageA.getByLabel('审批阈值 (元)')).toBeVisible({ timeout: 15000 });
    await expect(pageB.getByLabel('审批阈值 (元)')).toBeVisible({ timeout: 15000 });

    // A 修改字段映射（新增一个字段映射）
    await pageA.getByRole('button', { name: '分组、模板与字段映射' }).click();
    await pageA.getByRole('button', { name: '添加字段映射' }).first().click();
    // 这里假设添加了一个新字段映射...

    // B 修改规则（将阈值改为 80000）
    await pageB.getByRole('button', { name: '规则与试跑' }).click();
    await pageB.getByLabel('审批阈值 (元)').fill('80000');
    await pageB.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(pageB.getByText(/已保存/).first()).toBeVisible({ timeout: 10000 });

    // 关键步骤：A 保存字段映射
    // 此时服务端 rules 已经是 80000，但 A 的基线仍然是 50000
    await pageA.getByRole('button', { name: '分组、模板与字段映射' }).click();
    await pageA.getByRole('button', { name: '保存字段映射草稿' }).first().click();
    
    // 检查是否出现冲突提示
    const hasConflictModal = await pageA.getByText(/配置已发生变化|版本冲突/).isVisible().catch(() => false);
    
    if (hasConflictModal) {
      console.log('✓ 正确检测到跨 scope 冲突');
    } else {
      console.log('✗ 未能检测到跨 scope 冲突 - P1-01 问题复现');
    }

    await pageA.screenshot({ path: join(SHOT_DIR, 'p1-01-cross-scope-check.png'), fullPage: true });

    // 验证：A 的后续保存是否使用了错误的基线
    // 这里需要通过 API 检查 A 的基线状态
    const aCurrentRevision = await fetch(`${origin}/api/e9-workbench/workflows/301/revisions`, {
      headers: headersA,
    });
    const aRevData = await aCurrentRevision.json();
    console.log('A 的当前 revision:', JSON.stringify(aRevData, null, 2));

    await contextA.close();
    await contextB.close();
  } finally {
    await cleanup();
  }
});
