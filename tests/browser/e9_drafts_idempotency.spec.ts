/**
 * 第二批修复回归（浏览器）：模拟 /drafts 响应丢失后重试，
 * 验证前后两次实际请求使用同一 Idempotency-Key，且数据库仅落库一次、无重复修订与成功审计。
 *
 * 运行：PLAYWRIGHT_CHROMIUM_EXECUTABLE=<chrome> npx playwright test tests/browser/e9_drafts_idempotency.spec.ts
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
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-idem-ui-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;
  const instance = createHAFlowApp({
    dbPath: join(dir, 'r23-idem.sqlite'),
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
  return { origin, instance, loginToken, cleanup };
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

test('浏览器响应丢失后重试: 复用实际请求 Idempotency-Key 且数据库零重复写入', async ({ browser }) => {
  test.setTimeout(120000);
  const ctx = await bootUiServer();
  try {
    const tokenA = await ctx.loginToken('zhao.kai@xinghai.cn');
    await seedWorkflow301(ctx.origin, tokenA);

    const countAudit = (action: string) =>
      (ctx.instance.db.db.prepare(`SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = ? AND result = '成功'`).get(action) as { cnt: number }).cnt;
    const countVersions = () =>
      (ctx.instance.db.db.prepare(`SELECT COUNT(*) AS cnt FROM config_asset_versions`).get() as { cnt: number }).cnt;
    const mapAudits0 = countAudit('保存泛微 E9 字段映射草稿');
    const ruleAudits0 = countAudit('保存泛微 E9 业务规则草稿');
    const versions0 = countVersions();

    const page = await browser.newPage();
    await loginAndOpenWorkbench(page, ctx.origin, 'zhao.kai@xinghai.cn');
    await page.getByRole('button', { name: '分组、模板与字段映射' }).click();
    await page.getByLabel('选择目标流程').selectOption(WF_ID);
    await expect(page.getByLabel('本次付款金额单位')).toBeVisible({ timeout: 10000 });
    await page.getByLabel('本次付款金额单位').selectOption('wan');
    await page.getByRole('button', { name: '规则与试跑' }).click();
    await page.getByLabel('阈值制度依据').fill('2026响应丢失幂等制度');

    const observedKeys: string[] = [];
    let draftsCallCount = 0;
    await page.route('**/api/e9-workbench/workflows/301/drafts', async (route) => {
      const request = route.request();
      observedKeys.push(request.headers()['idempotency-key'] || '');
      draftsCallCount += 1;
      if (draftsCallCount === 1) {
        // 真实转发到服务端完成提交，但中断浏览器响应以模拟响应丢失
        await route.fetch();
        await route.abort('failed');
      } else {
        await route.continue();
      }
    });

    const overviewTab = page.getByRole('navigation', { name: '系统管理一级导航' }).getByRole('button', { name: '平台总览' });
    await overviewTab.click();
    await expect(page.getByTestId('e9-unsaved-switch-modal')).toBeVisible({ timeout: 10000 });
    await page.getByTestId('e9-switch-save-continue').click();
    await expect(page.getByTestId('e9-unsaved-switch-modal')).toBeVisible({ timeout: 10000 });

    // 同一保存操作重试：必须复用原幂等键
    await page.getByTestId('e9-switch-save-continue').click();
    await expect(page.getByTestId('e9-unsaved-switch-modal')).toHaveCount(0, { timeout: 10000 });
    expect(observedKeys.length).toBe(2);
    expect(observedKeys[0]).toBeTruthy();
    expect(observedKeys[1]).toBe(observedKeys[0]);

    const idemRows = ctx.instance.db.db.prepare(
      `SELECT idempotency_key, actor_id, workflow_id, operation FROM e9_drafts_idempotency`
    ).all() as Array<{ idempotency_key: string; actor_id: string; workflow_id: string; operation: string }>;
    expect(idemRows.length).toBe(1);
    expect(idemRows[0].idempotency_key).toBe(observedKeys[0]);
    expect(idemRows[0].actor_id).toBe('usr-zhao');
    expect(idemRows[0].workflow_id).toBe('301');
    expect(idemRows[0].operation).toBe('save_drafts');
    expect(countAudit('保存泛微 E9 字段映射草稿')).toBe(mapAudits0 + 1);
    expect(countAudit('保存泛微 E9 业务规则草稿')).toBe(ruleAudits0 + 1);
    expect(countVersions()).toBe(versions0);

    const detail = await (await fetch(`${ctx.origin}/api/e9-workbench/workflows/301/detail`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    })).json() as {
      mappingEntries: Array<{ semanticKey: string; unit?: string }>;
      rules: Array<{ ruleCode: string; policyRef?: string }>;
      revision: { mappingRevisionSeq: number; ruleRevisionSeq: number };
    };
    expect(detail.mappingEntries.find((e) => e.semanticKey === 'amount')?.unit).toBe('wan');
    expect(detail.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.policyRef).toBe('2026响应丢失幂等制度');
    expect(detail.revision.mappingRevisionSeq).toBe(2);
    expect(detail.revision.ruleRevisionSeq).toBe(2);

    await page.close();
  } finally {
    await ctx.cleanup();
  }
});
