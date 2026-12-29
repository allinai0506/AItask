import { test, expect, type Page } from '@playwright/test';
import express from 'express';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';
import { fetchExpectedRevision } from '../helpers/e9RevisionHelper.ts';

const TEST_PWD = process.env.E9_R22_CONSULTANT_PWD || 'E9-R22-Consultant-2026!';
const SHOT_DIR = resolve('docs/screenshots/e9-r22');

async function bootUiServer() {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r22-consult-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'r22-consult.sqlite'),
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

test('R22 22-step zero-code consultant walkthrough: 300 existing + #301, 50k->99k conflict, publish, runtime parity & dual rollback', async ({ browser }) => {
  test.setTimeout(180000);
  mkdirSync(SHOT_DIR, { recursive: true });
  const { origin, loginToken, cleanup } = await bootUiServer();

  try {
    const tokenA = await loginToken('zhao.kai@xinghai.cn');
    const tokenB = await loginToken('shen.mz@xinghai.cn');
    const headersA = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` };
    const headersB = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` };

    // Step 1: 300 existing workflows + #301 new workflow
    const existing300 = Array.from({ length: 300 }, (_, idx) => ({
      workflowId: String(1001 + idx),
      workflowName: `存量业务审批流程-${1001 + idx}`,
      categoryName: idx % 3 === 0 ? '财务资金' : idx % 3 === 1 ? '行政人事' : '采购供应链',
      formId: `-${1001 + idx}`,
      isBill: '1',
      e9Status: 'active',
      fields: [{ fieldId: `f${1001 + idx}_amt`, fieldName: 'amount', fieldLabel: '金额', fieldType: 'currency' }],
      nodes: [{ nodeId: 'n_rev', nodeName: '审批复核', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] }],
    }));

    const impRes = await fetch(`${origin}/api/e9-workbench/inventory/import`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({
        items: [
          ...existing300,
          {
            workflowId: '301',
            workflowName: '新增第301条对公付款审批',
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
    expect(impRes.status).toBe(200);

    // Step 2: Consultant opens workbench and sees 301 workflows discovered
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    await loginAndOpenWorkbench(page, origin, 'zhao.kai@xinghai.cn');
    await expect(page.getByText(/301/).first()).toBeVisible({ timeout: 10000 });
    await page.screenshot({ path: join(SHOT_DIR, '06-consultant-301-inventory.png'), fullPage: true });

    // Steps 3-5: Configure field mapping & 50k rules via API (simulating template step) and inspect via UI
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
          { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold: 50000 }, policyRef: '2025年财务制度' },
        ],
      }),
    });

    // Steps 6-9: Select workflow 301, validate 50k, freeze & publish v1 (50k)
    await page.getByRole('button', { name: '分组、模板与字段映射' }).click();
    await page.getByLabel('选择目标流程').selectOption('301');
    await page.getByRole('button', { name: '规则与试跑' }).click();
    await expect(page.getByLabel('审批阈值(元)')).toHaveValue('50000');
    await page.getByRole('button', { name: '一键生成规则边界用例' }).click();
    await expect(page.getByText('全部已启用规则覆盖完整')).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '运行全部必测验收' }).click();
    await expect(page.getByTestId('e9-release-gate-card')).toContainText('已验收通过，可冻结', { timeout: 10000 });
    await page.screenshot({ path: join(SHOT_DIR, '07-consultant-50k-gate-passed.png'), fullPage: true });

    await page.getByRole('button', { name: '批次与灰度发布' }).click();
    await page.getByLabel(/新增第301条对公付款审批/).check();
    await page.getByRole('button', { name: '校验并冻结批次' }).click();
    await expect(page.getByTestId('e9-freeze-confirm-modal')).toContainText('50,000 元');
    await page.getByTestId('e9-freeze-confirm-submit').click();
    await expect(page.getByTestId('e9-batch-snapshot-summary').first()).toContainText('50,000 元', { timeout: 10000 });
    await page.getByRole('button', { name: '发布并锁定' }).first().click();
    await expect(page.getByText(/已发布|已锁定/).first()).toBeVisible({ timeout: 10000 });

    // Steps 10-12: Second consultant Window B updates draft 50k -> 99k while Window A is still on 50k
    await page.getByRole('button', { name: '规则与试跑' }).click();
    await expect(page.getByLabel('审批阈值(元)')).toHaveValue('50000');

    const update99 = await fetch(`${origin}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers: headersB,
      body: JSON.stringify({
        formKind: 'expense_payment',
        expectedRevision: await fetchExpectedRevision(origin, '301', headersB, 'rules'),
        rules: [
          { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', policyRef: '财务内控红线' },
          { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: true, action: 'must_review', policyRef: '合同付款管理规定' },
          { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold: 99000 }, policyRef: '2025年财务制度' },
        ],
      }),
    });
    expect(update99.status).toBe(200);

    // Steps 13-15: Consultant A edits policyRef -> conflict -> resolves via 3-way merge -> revalidates 99k
    await page.getByLabel('阈值制度依据').fill('2026年对公付款制度');
    await page.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(page.getByTestId('e9-version-conflict-modal')).toBeVisible({ timeout: 10000 });
    await page.getByTestId('e9-conflict-reapply-merge').click();
    await page.getByTestId('e9-conflict-confirm-merge-save').click();
    await expect(page.getByTestId('e9-version-conflict-modal')).toHaveCount(0, { timeout: 10000 });
    await expect(page.getByLabel('审批阈值(元)')).toHaveValue('99000');

    await page.getByRole('button', { name: '一键生成规则边界用例' }).click();
    await expect(page.getByText('全部已启用规则覆盖完整')).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '运行全部必测验收' }).click();
    await expect(page.getByTestId('e9-release-gate-card')).toContainText('已验收通过，可冻结', { timeout: 10000 });

    // Steps 16-17: Freeze v2 (99k) & publish
    await page.getByRole('button', { name: '批次与灰度发布' }).click();
    await page.getByLabel(/新增第301条对公付款审批/).check();
    await page.getByRole('button', { name: '校验并冻结批次' }).click();
    await expect(page.getByTestId('e9-freeze-confirm-modal')).toContainText('99,000 元');
    await page.getByTestId('e9-freeze-confirm-submit').click();
    await expect(page.getByTestId('e9-freeze-confirm-modal')).toHaveCount(0, { timeout: 10000 });
    const batch99Summary = page.getByTestId('e9-batch-snapshot-summary').filter({ hasText: '99,000 元' }).first();
    await expect(batch99Summary).toBeVisible({ timeout: 10000 });
    const batch99Card = page.locator('[data-testid^="e9-batch-card-"]').filter({ hasText: '99,000 元' }).first();
    await batch99Card.getByRole('button', { name: '发布并锁定' }).click();
    await expect(batch99Card).toContainText(/已发布|已锁定/, { timeout: 10000 });
    await page.screenshot({ path: join(SHOT_DIR, '08-consultant-99k-published.png'), fullPage: true });

    // Steps 18-19: Runtime parity at 99k — 80k does NOT trigger threshold warning; 120k DOES trigger threshold warning
    const runDry = async (amountYuan: number) => {
      const r = await fetch(`${origin}/api/e9-workbench/dry-run`, {
        method: 'POST',
        headers: headersA,
        body: JSON.stringify({
          workflowId: '301',
          mode: 'synthetic',
          targetMode: 'active',
          formKind: 'expense_payment',
          rawFields: {
            requestname: `付款测试-${amountYuan}`,
            field30101: amountYuan,
            field30102: '对公采购付款',
            field30103: '1',
            field30104: 300000,
            field30105: 0,
          },
        }),
      });
      expect(r.status).toBe(200);
      const data = (await r.json()) as { result: { findings: Array<{ code: string; status: string }> } };
      return data.result.findings.find((f) => f.code === 'APPROVAL_THRESHOLD_CHECK' || f.code.includes('THRESHOLD'));
    };

    const f80At99 = await runDry(80000);
    expect(f80At99?.status).toBe('pass');
    const f120At99 = await runDry(120000);
    expect(f120At99?.status).toBe('warning');

    // Step 20: Rollback v2 (99k) -> v1 (50k) — now 80k MUST trigger threshold warning again!
    const rbTo50 = await fetch(`${origin}/api/e9-workbench/workflows/301/rollback`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({}),
    });
    expect(rbTo50.status).toBe(200);
    const f80At50 = await runDry(80000);
    expect(f80At50?.status).toBe('warning');

    // Steps 21-22: Rollback v1 (first release) -> workflow 301 becomes blocked/disabled
    const rbDisable = await fetch(`${origin}/api/e9-workbench/workflows/301/rollback`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({}),
    });
    expect(rbDisable.status).toBe(200);
    const resolveAfter = await fetch(`${origin}/api/e9-workbench/runtime/resolve-manifest`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({ workflowId: '301', nodeId: 'n_fin', formId: '-301' }),
    });
    const manifestAfter = (await resolveAfter.json()) as { allowed: boolean; bindingMode: string };
    expect(manifestAfter.allowed).toBe(false);
    expect(manifestAfter.bindingMode).toBe('blocked');

    await ctx.close();
  } finally {
    await cleanup();
  }
});
