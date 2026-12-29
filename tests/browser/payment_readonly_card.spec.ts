import { test, expect, type Page } from '@playwright/test';
import express from 'express';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';

const DEMO_PWD = 'Payment-Readonly-E2E-2026!';
const ARTIFACT_DIR = process.env.PAYMENT_DEMO_ARTIFACT_DIR || '';

function buildSyntheticWeaverHostHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>泛微 E9 费用款项支付单（本地合成演示）</title>
  <style>
    body { margin: 0; font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; background: #eef2f7; color: #1e293b; }
    .demo-banner { background: #1e3a8a; color: #fff; font-size: 12px; padding: 6px 16px; display: flex; justify-content: space-between; }
    .layout { display: grid; grid-template-columns: 1fr 440px; gap: 16px; padding: 16px; min-height: calc(100vh - 32px); box-sizing: border-box; }
    .oa-card { background: #fff; border: 1px solid #cbd5e1; border-radius: 10px; padding: 18px; }
    .oa-title { font-size: 17px; font-weight: 700; color: #0f172a; margin: 0 0 12px; }
    .oa-meta { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 12px; font-size: 12.5px; margin-bottom: 14px; }
    .oa-section { margin-top: 14px; font-size: 13px; line-height: 1.7; color: #334155; }
    .oa-section h3 { font-size: 13px; color: #0f172a; margin: 0 0 6px; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; }
    .oa-status { display: inline-block; background: #fef3c7; color: #92400e; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 12px; }
    .long-analysis { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 10px; max-height: 180px; overflow-y: auto; font-size: 12px; color: #475569; }
    .att-list a { color: #1d4ed8; text-decoration: none; }
    .att-list a:hover { text-decoration: underline; }
    .frame-wrap { background: #fff; border: 1px solid #cbd5e1; border-radius: 10px; overflow: hidden; height: 760px; display: flex; flex-direction: column; }
    iframe { border: 0; width: 100%; height: 100%; }
  </style>
</head>
<body>
  <div class="demo-banner">
    <span>本地演示（合成数据）· 泛微 E9 费用款项支付单宿主页面（非真实租户 / 非生产 SSO）</span>
    <span id="host-scenario-tag">待加载</span>
  </div>
  <div class="layout">
    <main class="oa-card">
      <h1 class="oa-title" id="oa-bill-title">费用款项支付申请单</h1>
      <div class="oa-meta">
        <div>单号：<strong id="oa-request-id">-</strong></div>
        <div>流程：<strong id="oa-process-name">费用款项支付</strong></div>
        <div>流程 ID：<strong id="oa-process-id">-</strong></div>
        <div>金额：<strong id="oa-amount">-</strong></div>
        <div>发起人：<strong id="oa-applicant">周经办（行政部）</strong></div>
        <div>OA 状态：<span class="oa-status" id="oa-status">待审批</span></div>
      </div>
      <div class="oa-section">
        <h3>原流程说明与历史流转记录（对照区）</h3>
        <div class="long-analysis" id="oa-legacy-log">
          <p>2026-12-18 09:12 发起申请：提交日常维护费用款项支付，请财务与分管领导审核。</p>
          <p>2026-12-18 11:04 部门初核：已确认费用归属行政运维预算科目，待复核合同付款节点与原始凭证。</p>
          <p>2026-12-18 14:22 预算提示：本年度行政维修预算余额充足，需注意单笔支付仍须核对对应验收凭据及授权签批流程。</p>
          <p>2026-12-19 08:40 备注：系统归档有历史合同扫描件与往期对账单，本次支付对应的具体验收证明版本与当前规则依据请在附件列表与制度库中逐一交叉核对。</p>
        </div>
      </div>
      <div class="oa-section">
        <h3>原单附件列表</h3>
        <ul class="att-list" id="oa-attachments"></ul>
      </div>
    </main>
    <aside class="frame-wrap">
      <iframe id="haflow-card-frame" title="HAFlow 只读付款预审卡" src="/embed/approval-card"></iframe>
    </aside>
  </div>
  <script>
    window.__pushPaymentScenario = function(payload, tagText) {
      document.getElementById('host-scenario-tag').textContent = tagText || '';
      document.getElementById('oa-bill-title').textContent = payload.title || '';
      document.getElementById('oa-request-id').textContent = payload.externalId || '';
      document.getElementById('oa-process-name').textContent = payload.processName || '';
      document.getElementById('oa-process-id').textContent = payload.processId || '（缺失）';
      document.getElementById('oa-amount').textContent = payload.amountYuan != null ? (Number(payload.amountYuan).toLocaleString('zh-CN') + ' 元') : '-';
      document.getElementById('oa-status').textContent = payload.oaStatus || '待审批';
      var attUl = document.getElementById('oa-attachments');
      attUl.textContent = '';
      (payload.evidenceItems || []).forEach(function(item) {
        var li = document.createElement('li');
        if (item.url && item.readStatus === 'ok') {
          var a = document.createElement('a');
          a.href = item.url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.textContent = item.name;
          li.appendChild(a);
        } else {
          li.textContent = item.name + '（状态：' + (item.readStatus || 'unknown') + '）';
        }
        attUl.appendChild(li);
      });
      if ((payload.evidenceItems || []).length === 0) {
        var emptyLi = document.createElement('li');
        emptyLi.textContent = payload.evidenceStatus === 'missing' ? '（业务已确认无验收证明）' : '（暂无返回附件清单）';
        attUl.appendChild(emptyLi);
      }
      var frame = document.getElementById('haflow-card-frame');
      frame.contentWindow.postMessage({ type: 'haflow:approval-context', payload: payload }, window.location.origin);
    };
  </script>
</body>
</html>`;
}

async function addLocalDemoBadge(page: Page, label: string): Promise<void> {
  await page.evaluate((text) => {
    const existing = document.getElementById('demo-watermark-badge');
    if (existing) existing.remove();
    const el = document.createElement('div');
    el.id = 'demo-watermark-badge';
    el.textContent = text;
    el.style.cssText =
      'position:fixed;bottom:10px;left:16px;background:rgba(15,23,42,0.88);color:#fff;padding:4px 10px;border-radius:6px;font-size:11.5px;z-index:9999;pointer-events:none;';
    document.body.appendChild(el);
  }, label);
}

test('Read-only payment pre-review card: 3 acceptance scenarios, 2 controls, read-only guard, and timed comparison', async ({
  browser,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-pay-readonly-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = DEMO_PWD;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'pay-readonly.sqlite'),
    enabledPacks: 'e9-lite',
    embedAllowedOrigins: '',
    checkStaticAssets: false,
  });

  const distIndex = resolve('dist/index.html');
  const hostHtml = buildSyntheticWeaverHostHtml();

  instance.app.use(express.static(resolve('dist')));
  instance.app.get('/mock-oa/payment-bill', (_req, res) => {
    res.type('html').send(hostHtml);
  });
  instance.app.get('/mock-oa/request/:id', (req, res) => {
    res.type('html').send(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>原单 ${req.params.id}</title><body><h1>泛微原单 #${req.params.id}（本地合成演示）</h1><p>当前 OA 状态：待审批（未被 HAFlow 改动）</p></body></html>`);
  });
  // Authorized readable acceptance proof
  instance.app.get('/mock-oa/attachments/accept-proof-e9-pay-001.txt', (_req, res) => {
    res.type('text/plain; charset=utf-8').send(
      '【本地合成演示原件】验收证明\n单号：E9-PAY-20261219-001\n结论：设备维护已于 2026-12-17 验收合格。\n验收人：陈项目\n签署状态：已签字盖章'
    );
  });
  // Unauthorized / forbidden attachment endpoint
  instance.app.get('/mock-oa/attachments/forbidden-proof.txt', (_req, res) => {
    res.status(403).type('text/plain; charset=utf-8').send('无权访问该附件原件');
  });
  instance.app.get('/embed/approval-card', (_req, res) => {
    res.sendFile(distIndex);
  });

  const server = await new Promise<ReturnType<typeof instance.app.listen>>((ready) => {
    const listening = instance.app.listen(0, '127.0.0.1', () => ready(listening));
  });
  const baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const page = await context.newPage();
  const consoleErrors: string[] = [];
  const badResponses: string[] = [];
  const externalFontRequests: string[] = [];

  page.on('request', (req) => {
    const u = req.url();
    if (u.includes('fonts.googleapis.com') || u.includes('fonts.gstatic.com')) {
      externalFontRequests.push(u);
    }
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('response', (res) => {
    if (res.status() >= 400 && !res.url().includes('/auth/session') && !res.url().includes('forbidden-proof')) {
      badResponses.push(`${res.status()} ${res.url()}`);
    }
  });

  if (ARTIFACT_DIR) mkdirSync(ARTIFACT_DIR, { recursive: true });
  const timings: Record<string, unknown> = { baseURL, measuredAt: new Date().toISOString() };

  try {
    // Prepare ready promise before navigation
    await page.goto(`${baseURL}/mock-oa/payment-bill`, { waitUntil: 'networkidle' });
    const frame = page.frameLocator('#haflow-card-frame');

    await frame.locator('#embed-id').fill('shen.mz@xinghai.cn');
    await frame.locator('#embed-pwd').fill(DEMO_PWD);
    await frame.locator('button[type="submit"]').click();
    await expect(frame.getByText('当前审批单据上下文')).toBeVisible({ timeout: 10000 });

    // --- Scenario 1: 材料齐全 (999 元) ---
    const s1Start = Date.now();
    await page.evaluate((origin) => {
      (window as unknown as { __pushPaymentScenario: (p: unknown, t: string) => void }).__pushPaymentScenario(
        {
          sourceSystem: '泛微OA',
          externalId: 'E9-PAY-20261219-001',
          processId: 'wf_expense_pay_001',
          processName: '费用款项支付',
          title: '空调维护费用款项支付申请（999元）',
          content: '支付空调系统例行维护费用 999 元，已附验收证明原件。',
          amountYuan: 999,
          oaStatus: '待审批（预审未改动状态）',
          contactOwner: '林财务',
          returnUrl: `${origin}/mock-oa/request/E9-PAY-20261219-001`,
          evidenceCount: 1,
          evidenceStatus: 'available',
          evidenceItems: [
            {
              id: 'ev-accept-001',
              name: '项目验收证明_E9-PAY-20261219-001.txt',
              category: '验收证明',
              readStatus: 'ok',
              authorized: true,
              url: `${origin}/mock-oa/attachments/accept-proof-e9-pay-001.txt`,
            },
          ],
        },
        '场景1：材料齐全（999元）'
      );
    }, baseURL);

    await expect(frame.getByTestId('payment-readonly-card')).toBeVisible({ timeout: 10000 });
    await expect(frame.getByTestId('payment-verdict-label')).toHaveText('规则核验通过');
    await expect(frame.getByTestId('payment-amount-display')).toContainText('999 元（0.0999 万元）');
    await expect(frame.getByTestId('payment-rule-name')).toBeVisible();
    await expect(frame.getByTestId('payment-rule-version')).toBeVisible();
    await expect(frame.getByTestId('payment-owner-info')).toContainText('林财务');
    await expect(frame.getByTestId('payment-oa-status')).toContainText('待审批');
    timings.scenario1_cardReadyAndBasisVisibleMs = Date.now() - s1Start;

    // Strictly verify verdict label NEVER claims "已审批" & NO write actions exist
    const verdictLabelText = await frame.getByTestId('payment-verdict-label').innerText();
    expect(verdictLabelText).not.toContain('已审批');
    const s1CardText = await frame.getByTestId('payment-readonly-card').innerText();
    expect(s1CardText).toContain('不代表已审批');
    expect(s1CardText).not.toContain('一键回填');
    expect(s1CardText).not.toContain('同意');
    expect(s1CardText).not.toContain('退回');
    expect(await frame.locator('button:has-text("回填"), button:has-text("提交"), button:has-text("付款")').count()).toBe(0);

    // Click original evidence link and verify exact original file opens in new tab
    const [proofPage] = await Promise.all([
      context.waitForEvent('page'),
      frame.getByTestId('payment-evidence-link').click(),
    ]);
    await proofPage.waitForLoadState('domcontentloaded');
    const proofText = await proofPage.locator('body').innerText();
    expect(proofText).toContain('【本地合成演示原件】验收证明');
    expect(proofText).toContain('E9-PAY-20261219-001');
    await proofPage.close();

    // OA host status stays unchanged
    await expect(page.locator('#oa-status')).toHaveText('待审批（预审未改动状态）');
    await addLocalDemoBadge(page, '本地演示（合成数据）· 场景 1：材料齐全 / 999 元 / 规则核验通过（原件可打开、OA 状态未变）');
    if (ARTIFACT_DIR) {
      await page.screenshot({ path: join(ARTIFACT_DIR, 'payment_card_scenario1_complete.png'), fullPage: false });
    }

    // --- Scenario 2: 确认缺验收证明 (1,000 元) ---
    const s2Start = Date.now();
    await page.evaluate((origin) => {
      (window as unknown as { __pushPaymentScenario: (p: unknown, t: string) => void }).__pushPaymentScenario(
        {
          sourceSystem: '泛微OA',
          externalId: 'E9-PAY-20261219-001',
          processId: 'wf_expense_pay_001',
          processName: '费用款项支付',
          title: '空调维护费用款项支付申请（1,000元）',
          content: '支付空调系统例行维护费用 1,000 元，业务确认暂未附验收证明。',
          amountYuan: 1000,
          oaStatus: '待审批（预审未改动状态）',
          contactOwner: '林财务',
          returnUrl: `${origin}/mock-oa/request/E9-PAY-20261219-001`,
          evidenceCount: 0,
          evidenceStatus: 'missing',
          evidenceItems: [],
        },
        '场景2：确认缺验收证明（1,000元）'
      );
    }, baseURL);

    await expect(frame.getByTestId('payment-verdict-label')).toHaveText('待补验收证明', { timeout: 10000 });
    await expect(frame.getByTestId('payment-amount-display')).toContainText('1,000 元（0.1 万元）');
    await expect(frame.getByTestId('payment-next-action')).toContainText('验收证明');
    await expect(frame.getByTestId('payment-owner-info')).toContainText('林财务');
    await expect(frame.getByTestId('payment-evidence-link')).toHaveCount(0);
    timings.scenario2_missingDetectedMs = Date.now() - s2Start;

    await addLocalDemoBadge(page, '本地演示（合成数据）· 场景 2：确认缺验收证明 / 1,000 元 / 待补验收证明');
    if (ARTIFACT_DIR) {
      await page.screenshot({ path: join(ARTIFACT_DIR, 'payment_card_scenario2_missing.png'), fullPage: false });
    }

    // --- Scenario 3: 附件读取失败或无权读取 ---
    const s3Start = Date.now();
    await page.evaluate((origin) => {
      (window as unknown as { __pushPaymentScenario: (p: unknown, t: string) => void }).__pushPaymentScenario(
        {
          sourceSystem: '泛微OA',
          externalId: 'E9-PAY-20261219-001',
          processId: 'wf_expense_pay_001',
          processName: '费用款项支付',
          title: '空调维护费用款项支付申请（附件无权读取）',
          content: '支付空调系统例行维护费用 1,000 元。',
          amountYuan: 1000,
          oaStatus: '待审批（预审未改动状态）',
          returnUrl: `${origin}/mock-oa/request/E9-PAY-20261219-001`,
          evidenceCount: 1,
          evidenceStatus: 'unauthorized',
          evidenceItems: [
            {
              id: 'ev-unauth-001',
              name: '受限验收证明_E9-PAY-20261219-001.pdf',
              category: '验收证明',
              readStatus: 'unauthorized',
              authorized: false,
              url: `${origin}/mock-oa/attachments/forbidden-proof.txt`,
            },
          ],
        },
        '场景3：附件无权读取/失败'
      );
    }, baseURL);

    await expect(frame.getByTestId('payment-verdict-label')).toHaveText('未核验', { timeout: 10000 });
    await expect(frame.getByTestId('payment-verdict-reason')).toContainText('未将其视作缺件');
    await expect(frame.getByTestId('payment-verdict-reason')).toContainText('不建议通过');
    await expect(frame.getByTestId('payment-evidence-link')).toHaveCount(0);
    await expect(frame.getByTestId('payment-evidence-unavailable')).toContainText('无权读取');
    await expect(frame.getByTestId('payment-owner-info')).toContainText('未确认具体责任人');
    timings.scenario3_unverifiedShownMs = Date.now() - s3Start;

    await addLocalDemoBadge(page, '本地演示（合成数据）· 场景 3：附件无权读取 / 未核验（不当作缺件、不建议通过）');
    if (ARTIFACT_DIR) {
      await page.screenshot({ path: join(ARTIFACT_DIR, 'payment_card_scenario3_unverified.png'), fullPage: false });
    }

    // --- Control B: 缺少可信流程 ID（不套用同名流程规则） ---
    await page.evaluate((origin) => {
      (window as unknown as { __pushPaymentScenario: (p: unknown, t: string) => void }).__pushPaymentScenario(
        {
          sourceSystem: '泛微OA',
          externalId: 'E9-PAY-NO-PROC',
          processId: '',
          processName: '费用款项支付',
          title: '费用款项支付单（缺可信流程 ID 对照）',
          content: '测试缺失 processId 时不套用同名流程规则。',
          amountYuan: 999,
          oaStatus: '待审批（预审未改动状态）',
          returnUrl: `${origin}/mock-oa/request/E9-PAY-NO-PROC`,
          evidenceStatus: 'available',
          evidenceItems: [
            {
              id: 'ev-ok-noproc',
              name: '项目验收证明.txt',
              category: '验收证明',
              readStatus: 'ok',
              authorized: true,
              url: `${origin}/mock-oa/attachments/accept-proof-e9-pay-001.txt`,
            },
          ],
        },
        '对照B：缺可信流程ID'
      );
    }, baseURL);

    await expect(frame.getByTestId('payment-verdict-label')).toHaveText('未核验', { timeout: 10000 });
    await expect(frame.getByTestId('payment-verdict-reason')).toContainText('缺少可信流程 ID');
    await expect(frame.getByTestId('payment-rule-empty')).toContainText('未套用同名流程规则');
    await addLocalDemoBadge(page, '本地演示（合成数据）· 对照 B：缺可信流程 ID（未套用同名流程规则）');
    if (ARTIFACT_DIR) {
      await page.screenshot({ path: join(ARTIFACT_DIR, 'payment_card_control_no_process_id.png'), fullPage: false });
      writeFileSync(join(ARTIFACT_DIR, 'payment_card_timings.json'), JSON.stringify(timings, null, 2));
    }

    // --- Verify legacy DOM amount parsing in e9-ecode-snippet.js (999 vs 1,000) ---
    const snippetCode = readFileSync(resolve('deploy/e9-lite/e9-ecode-snippet.js'), 'utf8');
    expect(snippetCode).not.toContain('rawNum >= 1000 ?');

    expect(externalFontRequests).toEqual([]);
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
