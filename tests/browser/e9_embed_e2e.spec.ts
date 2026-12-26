import { test, expect } from '@playwright/test';
import express from 'express';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';

const E9_PASSWORD = 'E9-Embed-E2E-Password-2026!';

test('E9 dual-card embed flow: mock host handshake -> approval card backfill -> ROI ledger -> docstudio quick-check backfill', async ({
  browser,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-embed-e2e-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = E9_PASSWORD;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'e9-embed.sqlite'),
    enabledPacks: 'e9-lite',
    embedAllowedOrigins: '',
    checkStaticAssets: false,
  });

  const distIndex = resolve('dist/index.html');
  const mockHostHtml = readFileSync(resolve('deploy/e9-lite/e9-mock-host.html'), 'utf8');

  instance.app.use(express.static(resolve('dist')));
  instance.app.get('/e9-mock-host.html', (_req, res) => {
    res.type('html').send(mockHostHtml);
  });
  instance.app.get('/embed/approval-card', (_req, res) => {
    res.sendFile(distIndex);
  });
  instance.app.get('/embed/docstudio', (_req, res) => {
    res.sendFile(distIndex);
  });

  const server = await new Promise<ReturnType<typeof instance.app.listen>>((ready) => {
    const listening = instance.app.listen(0, '127.0.0.1', () => ready(listening));
  });
  const baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await context.newPage();
  await page.route('https://fonts.googleapis.com/**', (r) =>
    r.fulfill({ status: 200, contentType: 'text/css', body: '' })
  );
  await page.route('https://fonts.gstatic.com/**', (r) =>
    r.fulfill({ status: 200, contentType: 'font/woff2', body: '' })
  );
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

  try {
    // 1. Open mock Weaver E9 host page (same origin for test isolation)
    await page.goto(`${baseURL}/e9-mock-host.html`, { waitUntil: 'networkidle' });
    await expect(page.locator('#frame-status')).toHaveText('已握手', { timeout: 10000 });

    const frame = page.frameLocator('#haflow-copilot-frame');
    await frame.locator('#embed-id').fill('shen.mz@xinghai.cn');
    await frame.locator('#embed-pwd').fill(E9_PASSWORD);
    await frame.locator('button[type="submit"]').click();

    // Auto-pushed legacy v1 approval context runs deterministic pre-review and downgrades to read-only copy mode
    await expect(frame.locator('#embed-opinion')).toBeVisible({ timeout: 10000 });
    await expect(frame.getByTestId('e9-loader-upgrade-notice')).toBeVisible({ timeout: 5000 });
    await expect(frame.getByRole('button', { name: '一键回填到泛微 OA' })).toHaveCount(0);
    await expect(frame.getByRole('button', { name: '复制建议意见（只读降级）' })).toBeVisible({ timeout: 5000 });
    await expect(page.locator('#f-remark')).toHaveValue('');

    // 2. Switch mock host drawer tab to /embed/docstudio and verify doc-context + quick-check + backfill
    await page.locator('#tab-docstudio').click();
    await expect(page.locator('#frame-status')).toHaveText('已握手', { timeout: 10000 });
    await expect(frame.getByRole('button', { name: '规则与档案速查' })).toBeVisible({ timeout: 10000 });
    await frame.getByRole('button', { name: '规则与档案速查' }).click();
    await expect(frame.getByText('确定性速查')).toBeVisible({ timeout: 10000 });
    await frame.getByRole('button', { name: '回填审查意见至宿主 OA' }).click();
    await expect(page.locator('#f-remark')).toHaveValue(/HAFlow 规则速查/, { timeout: 5000 });

    // 3. Verify the legacy v1 approval pre-review persisted as pending feedback (NOT falsely adopted) in ROI Ledger tab
    await page.goto(`${baseURL}/?module=approvalagent`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '副驾预审台账与 ROI' }).click();
    await expect(page.getByText('估算公式：直接采纳')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('tbody').getByText('改写采纳')).toHaveCount(0);
    await expect(page.locator('tbody tr').first()).toBeVisible({ timeout: 10000 });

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
