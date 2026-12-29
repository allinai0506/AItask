import { test, expect } from '@playwright/test';
import express from 'express';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';

const DEMO_PWD = 'Weaver-E9-Forms-E2E-2026!';
const ARTIFACT_DIR = process.env.E9_FORMS_ARTIFACT_DIR || '';

test('Real Weaver E9 dual forms (/e9-forms): payment read-only card + live edits + expense backfill to 签字意见', async ({
  browser,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-real-forms-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = DEMO_PWD;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'e9-forms.sqlite'),
    enabledPacks: 'e9-lite',
    embedAllowedOrigins: '',
    checkStaticAssets: false,
  });

  const distIndex = resolve('dist/index.html');
  instance.app.use(express.static(resolve('dist')));
  instance.app.get('/e9-forms', (_req, res) => res.sendFile(distIndex));
  instance.app.get('/embed/approval-card', (_req, res) => res.sendFile(distIndex));

  const server = await new Promise<ReturnType<typeof instance.app.listen>>((ready) => {
    const listening = instance.app.listen(0, '127.0.0.1', () => ready(listening));
  });
  const baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const consoleErrors: string[] = [];
  const badResponses: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('response', (res) => {
    if (res.status() >= 400 && !res.url().includes('/auth/session')) {
      badResponses.push(`${res.status()} ${res.url()}`);
    }
  });

  if (ARTIFACT_DIR) mkdirSync(ARTIFACT_DIR, { recursive: true });

  try {
    // 1. Open 费用款项支付 real form structure
    await page.goto(`${baseURL}/e9-forms?form=payment`, { waitUntil: 'networkidle' });
    await expect(page.getByText('费用款项支付', { exact: true }).first()).toBeVisible();
    await expect(page.getByTestId('payment-total-included')).toHaveText('1,000.00');

    const frame = page.frameLocator('#haflow-e9-real-frame');
    await frame.locator('#embed-id').fill('shen.mz@xinghai.cn');
    await frame.locator('#embed-pwd').fill(DEMO_PWD);
    await frame.locator('button[type="submit"]').click();

    await expect(frame.getByTestId('payment-readonly-card')).toBeVisible({ timeout: 10000 });
    await expect(frame.getByTestId('payment-verdict-label')).toHaveText('规则核验通过');
    await expect(frame.getByTestId('payment-amount-display')).toContainText('1,000 元（0.1 万元）');

    // Open real previewable acceptance proof attachment from card
    const [proofPage] = await Promise.all([
      context.waitForEvent('page'),
      frame.getByTestId('payment-evidence-link').first().click(),
    ]);
    await proofPage.waitForLoadState('domcontentloaded');
    expect(await proofPage.locator('body').innerText()).toContain('项目服务验收证明（本地演示原件）');
    await proofPage.close();

    if (ARTIFACT_DIR) {
      await page.screenshot({ path: join(ARTIFACT_DIR, 'e9_real_payment_form.png'), fullPage: false });
    }

    // Live edit amount from 1000 -> 999 and verify exact update
    await page.getByTestId('payment-amount-input').fill('999');
    await expect(frame.getByTestId('payment-amount-display')).toContainText('999 元（0.0999 万元）', { timeout: 10000 });

    // Switch attachment status -> confirmed missing
    await page.getByLabel('演示附件状态').selectOption('missing');
    await expect(frame.getByTestId('payment-verdict-label')).toHaveText('待补验收证明', { timeout: 10000 });

    // 2. Switch to 员工通用费用报销 real form structure
    await page.getByTestId('switch-e9-expense').click();
    await expect(page.getByText('注意：按财务需求单个出差、用车、外部培训、用餐流程只能被报销流程关联一次')).toBeVisible();
    await expect(page.getByTestId('expense-total-included')).toHaveText('1,605.00');

    // Standard HAFlow approval card loads via v2.1.0 protocol (NO legacy v1 downgrade notice) and backfills real 签字意见
    await expect(frame.locator('#embed-opinion')).toBeVisible({ timeout: 10000 });
    await expect(frame.getByTestId('e9-loader-upgrade-notice')).toHaveCount(0);
    await frame.locator('#embed-opinion').fill('已核对出差申请与两张电子发票（合计 1,605.00 元），同意报销。');
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(page.locator('#e9-sign-opinion')).toHaveValue('已核对出差申请与两张电子发票（合计 1,605.00 元），同意报销。', {
      timeout: 5000,
    });

    // Editing opinion and filling again triggers v2.1.0 single-use overwrite confirmation challenge
    await frame.locator('#embed-opinion').fill('已复核两张电子发票，同意报销并请财务安排付款。');
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(frame.getByRole('button', { name: '确认覆盖' })).toBeVisible({ timeout: 5000 });
    await frame.getByRole('button', { name: '确认覆盖' }).click();
    await expect(page.locator('#e9-sign-opinion')).toHaveValue('已复核两张电子发票，同意报销并请财务安排付款。', {
      timeout: 5000,
    });

    // Wait for adoption receipt sync to settle & verify Ignore button is disabled
    await expect(frame.getByText('修订后的意见草稿已回填并同步更新采纳台账')).toBeVisible({ timeout: 5000 });
    const ignoreBtn = frame.getByRole('button', { name: '忽略' });
    await expect(ignoreBtn).toBeDisabled();

    // Verify isolated demo DB table recorded both operations (rev=2, seq=2) while official table stays empty
    const officialCount = (
      instance.db.db.prepare('SELECT COUNT(*) AS c FROM embed_prereview_ledger').get() as { c: number }
    ).c;
    expect(officialCount).toBe(0);

    const expenseRows = instance.db.db
      .prepare(
        `SELECT id, external_id, feedback_action, final_opinion, adopted_revision, adopted_seq, snapshot_version
         FROM e9_demo_prereview_ledger
         WHERE process_type = '员工通用费用报销'
         ORDER BY created_at DESC`
      )
      .all() as Array<{
      id: string;
      external_id: string;
      feedback_action: string | null;
      final_opinion: string | null;
      adopted_revision: number;
      adopted_seq: number;
      snapshot_version: string;
    }>;
    expect(expenseRows.length).toBeGreaterThanOrEqual(1);
    const latestExpense = expenseRows[0];
    expect(latestExpense.id.startsWith('edl-')).toBe(true);
    expect(latestExpense.snapshot_version).toBe('v2');
    expect(latestExpense.feedback_action === 'adopted_direct' || latestExpense.feedback_action === 'adopted_edited').toBe(true);
    expect(latestExpense.final_opinion).toBe('已复核两张电子发票，同意报销并请财务安排付款。');
    expect(latestExpense.adopted_revision).toBe(2);
    expect(latestExpense.adopted_seq).toBe(2);

    // Direct API check using the iframe's session cookie (via page.request): cannot downgrade to ignored, cannot cross-write official ledger
    const demoLedgerRes = await page.request.get(`${baseURL}/api/demo/e9-forms/ledger`);
    expect(demoLedgerRes.status()).toBe(200);
    const demoLedgerJson = (await demoLedgerRes.json()) as {
      stats: { adoptedDirectCount: number; adoptedEditedCount: number; ignoredCount: number };
      entries: Array<{ id: string }>;
    };
    expect(demoLedgerJson.stats.adoptedDirectCount + demoLedgerJson.stats.adoptedEditedCount).toBe(1);
    expect(demoLedgerJson.stats.ignoredCount).toBe(0);

    const officialLedgerRes = await page.request.get(`${baseURL}/api/approval-agent/embed-ledger`);
    expect(officialLedgerRes.status()).toBe(200);
    const officialLedgerJson = (await officialLedgerRes.json()) as { stats: { totalCount: number } };
    expect(officialLedgerJson.stats.totalCount).toBe(0);

    const downgradeRes = await page.request.post(`${baseURL}/api/demo/e9-forms/ledger/${latestExpense.id}/feedback`, {
      headers: { Origin: baseURL },
      data: { action: 'ignored', requestId: latestExpense.external_id },
    });
    expect(downgradeRes.status()).toBe(409);
    const downgradeBody = (await downgradeRes.json()) as { code?: string };
    expect(downgradeBody.code).toBe('ALREADY_ADOPTED');

    const crossTableRes = await page.request.post(`${baseURL}/api/approval-agent/embed-ledger/${latestExpense.id}/feedback`, {
      headers: { Origin: baseURL },
      data: { action: 'ignored', requestId: latestExpense.external_id },
    });
    expect(crossTableRes.status()).toBe(404);

    if (ARTIFACT_DIR) {
      await page.screenshot({ path: join(ARTIFACT_DIR, 'e9_real_expense_form.png'), fullPage: false });
    }

    expect(consoleErrors).toEqual([]);
    expect(badResponses).toEqual([]);
  } finally {
    await context.close();
    await new Promise<void>((done, reject) => server.close((err) => (err ? reject(err) : done())));
    instance.db.close();
    rmSync(dir, { recursive: true, force: true });
    if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
    else process.env.DEMO_USER_PASSWORD = prevPwd;
  }
});
