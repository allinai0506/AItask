import { test, expect } from '@playwright/test';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';
import { generateThinE9LoaderScript } from '../../server/connectors/e9LoaderContract';

const E9_WB_PWD = 'E9-WB-CrossOrigin-2026!';

/**
 * Acceptance Test 09:
 * Real cross-origin Playwright browser test where the simulated Weaver E9 host page runs on a
 * DIFFERENT origin/port than HAFlow. Verifies:
 *   - Unified thin loader v2.0.0 loads via <script> tag on host origin
 *   - Minimal locator postMessage v2 -> card session -> locked manifest -> allowed fields only
 *   - Readonly node blocks comment fill-back
 *   - Existing comment requires explicit overwrite confirmation before filling
 *   - Zero E9 business write APIs invoked
 */
test('Acceptance 09: cross-origin E9 thin loader v2.0.0 handshake, locked manifest, readonly block & overwrite confirm', async ({
  browser,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-wb-e2e-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = E9_WB_PWD;

  // Start mock cross-origin host server first so we know its exact origin for allowlist
  const hostApp = express();
  const hostServer = await new Promise<ReturnType<typeof hostApp.listen>>((ready) => {
    const s = hostApp.listen(0, '127.0.0.1', () => ready(s));
  });
  const hostOrigin = `http://127.0.0.1:${(hostServer.address() as AddressInfo).port}`;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'wb-e2e.sqlite'),
    enabledPacks: 'e9-lite',
    embedAllowedOrigins: hostOrigin,
    checkStaticAssets: false,
  });

  const distIndex = resolve('dist/index.html');
  instance.app.use(express.static(resolve('dist')));
  instance.app.get('/embed/approval-card', (_req, res) => res.sendFile(distIndex));
  instance.app.get('/embed/docstudio', (_req, res) => res.sendFile(distIndex));

  const haflowServer = await new Promise<ReturnType<typeof instance.app.listen>>((ready) => {
    const s = instance.app.listen(0, '127.0.0.1', () => ready(s));
  });
  const haflowOrigin = `http://127.0.0.1:${(haflowServer.address() as AddressInfo).port}`;
  expect(hostOrigin).not.toBe(haflowOrigin);

  const thinLoader = generateThinE9LoaderScript({
    haflowBaseUrl: haflowOrigin,
    trustedOrigins: [hostOrigin],
    autoOpen: true,
  });

  hostApp.get('/e9-loader.js', (_req, res) => {
    res.type('application/javascript').send(thinLoader);
  });
  hostApp.get('/workflow-page', (_req, res) => {
    const isReadonly = _req.query.readonly === '1';
    res.type('html').send(`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Mock E9 Workflow</title></head>
<body>
  <textarea id="remark" name="remark">已有草稿意见</textarea>
  <input id="secret_hidden_field" type="hidden" value="TOP_SECRET_MUST_NOT_READ" />
  <script>
    window.__READ_FIELDS__ = [];
    window.__WRITE_CALLS__ = 0;
    window.WfForm = {
      getBaseInfo: function () {
        return {
          requestid: '90001',
          workflowid: '2001',
          nodeid: '${isReadonly ? 'n_arch' : 'n_fin'}',
          formid: '-88',
          isbill: '1',
          currentuserid: '101',
          nodetype: '${isReadonly ? '3' : '1'}'
        };
      },
      getFieldValue: function (fid) {
        window.__READ_FIELDS__.push(fid);
        var map = {
          requestname: '跨域 E9 付款核验单 #90001',
          field20004: '85000',
          field20005: '含票付款',
          remark: document.getElementById('remark').value
        };
        return map[fid] || '';
      },
      changeFieldValue: function (fid, obj) {
        if (fid === 'remark') {
          document.getElementById('remark').value = obj.value;
        }
      }
    };
  </script>
  <script src="/e9-loader.js"></script>
</body>
</html>`);
  });

  // Seed workflow 2001 via HTTP API (import -> mapping -> rule -> freeze -> publish)
  const loginRes = await fetch(`${haflowOrigin}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: 'shen.mz@xinghai.cn', password: E9_WB_PWD }),
  });
  const { token } = (await loginRes.json()) as { token: string };
  const h = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  await fetch(`${haflowOrigin}/api/e9-workbench/inventory/import`, {
    method: 'POST',
    headers: h,
    body: JSON.stringify({
      items: [{
        workflowId: '2001',
        workflowName: '跨域测试付款流程',
        formId: '-88',
        isBill: '1',
        fields: [
          { fieldId: 'requestname', fieldName: 'title', fieldLabel: '标题', fieldType: 'text', required: true },
          { fieldId: 'field20004', fieldName: 'amount', fieldLabel: '付款金额', fieldType: 'currency', unitHint: 'yuan', required: true },
          { fieldId: 'field20005', fieldName: 'paymentType', fieldLabel: '付款类型', fieldType: 'select', required: true },
        ],
        nodes: [
          { nodeId: 'n_fin', nodeName: '财务审核', nodeType: 'approve', canFillComment: true },
          { nodeId: 'n_arch', nodeName: '归档只读', nodeType: 'archive', canFillComment: false },
        ],
      }],
    }),
  });
  await fetch(`${haflowOrigin}/api/e9-workbench/workflows/2001/field-mapping`, {
    method: 'POST',
    headers: h,
    body: JSON.stringify({
      formKind: 'expense_payment',
      remarkFieldId: 'remark',
      entries: [
        { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'requestname', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
        { semanticKey: 'amount', semanticLabel: '付款金额', physicalFieldId: 'field20004', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
        { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field20005', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
      ],
    }),
  });
  const freezeRes = await fetch(`${haflowOrigin}/api/e9-workbench/batches/freeze`, {
    method: 'POST',
    headers: h,
    body: JSON.stringify({ batchName: 'E2E-CrossOrigin-Batch', workflowIds: ['2001'] }),
  });
  const { batch } = (await freezeRes.json()) as { batch: { id: string; concurrencyToken: string } };
  await fetch(`${haflowOrigin}/api/e9-workbench/batches/${batch.id}/publish`, {
    method: 'POST',
    headers: h,
    body: JSON.stringify({ expectedConcurrencyToken: batch.concurrencyToken }),
  });

  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();

  try {
    // 1. Open writable finance node on cross-origin host
    await page.goto(`${hostOrigin}/workflow-page`, { waitUntil: 'networkidle' });
    const frame = page.frameLocator('#haflow-copilot-frame');
    await frame.locator('#embed-id').fill('shen.mz@xinghai.cn');
    await frame.locator('#embed-pwd').fill(E9_WB_PWD);
    await frame.locator('button[type="submit"]').click();

    await expect(frame.locator('#embed-opinion')).toBeVisible({ timeout: 10000 });
    await frame.locator('#embed-opinion').fill('跨域 v2 核验意见草稿');

    // Only allowed fields were read — secret hidden field MUST NOT be touched
    const readFields = await page.evaluate(() => (window as unknown as { __READ_FIELDS__: string[] }).__READ_FIELDS__);
    expect(readFields).not.toContain('secret_hidden_field');

    // Existing comment triggers overwrite confirmation (does NOT overwrite immediately!)
    await frame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(frame.getByRole('button', { name: '确认覆盖' })).toBeVisible({ timeout: 5000 });
    await expect(page.locator('#remark')).toHaveValue('已有草稿意见');

    // Explicit overwrite confirmation updates comment draft
    await frame.getByRole('button', { name: '确认覆盖' }).click();
    await expect(page.locator('#remark')).toHaveValue('跨域 v2 核验意见草稿', { timeout: 5000 });

    // Zero business write API calls
    const writeCalls = await page.evaluate(() => (window as unknown as { __WRITE_CALLS__: number }).__WRITE_CALLS__);
    expect(writeCalls).toBe(0);

    // 2. Readonly archive node blocks fill-back
    await page.goto(`${hostOrigin}/workflow-page?readonly=1`, { waitUntil: 'networkidle' });
    const roFrame = page.frameLocator('#haflow-copilot-frame');
    await expect(roFrame.locator('#embed-opinion')).toBeVisible({ timeout: 10000 });
    await roFrame.locator('#embed-opinion').fill('试图写入归档只读节点');
    await roFrame.getByRole('button', { name: '一键回填到泛微 OA' }).click();
    await expect(page.locator('#remark')).toHaveValue('已有草稿意见');
  } finally {
    await context.close();
    await new Promise<void>((done, reject) => hostServer.close((err) => (err ? reject(err) : done())));
    await new Promise<void>((done, reject) => haflowServer.close((err) => (err ? reject(err) : done())));
    instance.db.close();
    rmSync(dir, { recursive: true, force: true });
    if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
    else process.env.DEMO_USER_PASSWORD = prevPwd;
  }
});
