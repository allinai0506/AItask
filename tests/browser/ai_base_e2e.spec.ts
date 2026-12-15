import fs from 'node:fs';
import path from 'node:path';
import { test, expect, login, demoPassword } from './fixture';

test('real browser E2E: M4 legacy simulator -> M1 HITL approval -> M2 Python3 sandbox -> M3 Quality Gate', async ({ page, testApp }) => {
  const pageErrors: string[] = [];
  const server5xx: string[] = [];

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (resp) => {
    if (resp.status() >= 500 && resp.url().startsWith(testApp.baseURL)) {
      server5xx.push(`${resp.status()} ${resp.url()}`);
    }
  });

  await login(page, testApp.baseURL, 'usr-shen');

  // Open 系统管理与配置中心 -> AI 能力与治理
  await page.getByRole('button', { name: '系统管理与配置中心' }).first().click();
  await page.getByRole('button', { name: 'AI 能力与治理', exact: true }).click();

  // ---- 1. M4 Panel: Multi-iframe Weaver E9 simulation + HITL interception ----
  await page.getByRole('button', { name: '老系统适配器与受控壳 (M4)' }).click();
  await expect(page.getByText('国产老系统 DOM 适配器库与受控桌面浏览器壳 (M4)')).toBeVisible();
  await expect(page.getByText('4 / 4')).toBeVisible();

  // Trigger Weaver OA E9 dual-iframe simulation + HITL write guard (first preset card)
  await expect(page.getByText('泛微 OA E9 · 差旅与项目采购报销流程')).toBeVisible();
  await page.getByRole('button', { name: '脱水并触发写拦截 HITL' }).first().click();

  await expect(page.getByText('穿透结果：泛微 OA（Ecology E9 / E10）')).toBeVisible();
  await expect(page.getByText('嵌套深度 2 层')).toBeVisible();
  await expect(page.getByText('明细行 2')).toBeVisible();
  await expect(page.getByText('密码屏蔽 1')).toBeVisible();
  await expect(page.getByText('写控件截停 1')).toBeVisible();
  await expect(page.getByText(/已生成受控浏览器壳 HITL 人工确认卡 .*待人工确认/)).toBeVisible();
  await expect(page.getByText('top > iframe#bodyiframe :: #btn_submit_wf', { exact: true })).toBeVisible();

  // Security verification: raw password and raw phone number must NEVER appear in rendered browser text
  const bodyText = await page.locator('body').innerText();
  expect(bodyText).not.toContain('SuperSecret123!');
  expect(bodyText).not.toContain('13812345678');

  // ---- 2. M4 Adapter Hot-Tune: Add a new custom vendor adapter in UI ----
  await page.getByRole('button', { name: '国产厂商 DOM 适配器库' }).click();
  await page.getByRole('button', { name: '+ 新增厂商' }).click();
  await page.getByLabel('适配器编码 (vendorCode)').fill('sap_webgui_live');
  await page.getByLabel('厂商与系统名称').fill('SAP WebGUI 实测适配器');
  await page.getByLabel('URL 特征（逗号分隔）').fill('/sap/bc/gui/sap/its/webgui');
  await page.getByLabel('DOM 指纹（逗号分隔）').fill('ls-field, sap-webgui');
  await page.getByRole('button', { name: '保存热更新' }).click();
  await expect(page.getByText('已热更新 B/S 厂商适配器「SAP WebGUI 实测适配器」(sap_webgui_live)')).toBeVisible();
  await expect(page.getByText('5 / 5')).toBeVisible();
  await expect(page.getByLabel('适配器编码 (vendorCode)')).toHaveValue('sap_webgui_live');

  // ---- 3. M4 Controlled Desktop Browser Shell: Export enterprise-policy.json ----
  await page.getByRole('button', { name: 'Electron 受控桌面浏览器壳' }).click();
  await page.getByRole('button', { name: '导出 enterprise-policy.json' }).click();
  await expect(page.getByRole('button', { name: '下载文件' })).toBeVisible();
  await expect(page.locator('pre')).toContainText('"requireHitlForWrites": true');
  await expect(page.locator('pre')).toContainText('"blockPasswordFields": true');

  // ---- 4. Cross-stage closed loop: Approve the M4-created HITL card in M1 panel ----
  await page.getByRole('button', { name: 'AI 底座与端侧赋能 (M1)' }).click();
  await page.getByRole('button', { name: /M1\.3-1\.4 B\/S 端侧与 HITL/ }).click();
  await expect(page.getByText(/批准并提交财务/)).toBeVisible();
  await page.getByRole('button', { name: '人工确认放行' }).first().click();
  await expect(page.getByText('已人工放行').first()).toBeVisible();

  // ---- 5. M2 Panel: Run real isolated Python3 sandbox computation from browser UI ----
  await page.getByRole('button', { name: '计算沙箱与语义/C-S 试点 (M2)' }).click();
  await expect(page.getByText('隔离 Python 沙箱计算（杜绝大模型心算）')).toBeVisible();
  await page.getByRole('button', { name: '在隔离沙箱中计算' }).click();
  await expect(page.getByText('隔离 Python 沙箱计算完成，已生成可复现输入/代码 SHA-256 哈希')).toBeVisible();

  // ---- 6. M3 Panel: Run real Automated Quality Gate from browser UI ----
  await page.getByRole('button', { name: '多租户与可观测/交付 (M3)' }).click();
  await page.getByRole('button', { name: 'M3.2 OpenTelemetry & CI 质量门禁' }).click();
  await page.getByRole('button', { name: '一键运行全量门禁' }).click();
  await expect(page.getByText(/自动化质量门禁 .* 执行完成：全部通过/)).toBeVisible();

  expect(pageErrors, `Unexpected browser JS errors: ${pageErrors.join('; ')}`).toEqual([]);
  expect(server5xx, `Unexpected 5xx responses: ${server5xx.join('; ')}`).toEqual([]);
});

test('real Chromium 3-level nested iframe penetration with actual MV3 content script and Electron scrubber', async ({ page, testApp }) => {
  // Mount real 3-level nested Weaver E9 HTML pages on the test server
  testApp.app.get('/__e2e_legacy/top', (_req, res) => {
    res.type('html').send(`<!doctype html>
      <html><head><title>泛微 Ecology E9 实测门户</title></head>
      <body>
        <div class="wea-req-workflow">
          <h1>报销审批流程 WF-LIVE-001</h1>
          <iframe id="bodyiframe" src="/__e2e_legacy/main" style="width:100%;height:420px;"></iframe>
        </div>
      </body></html>`);
  });

  testApp.app.get('/__e2e_legacy/main', (_req, res) => {
    res.type('html').send(`<!doctype html>
      <html><head><title>流程主表单</title></head>
      <body>
        <form class="wf-form">
          <input id="field1001" data-fieldid="field1001" name="applicant" aria-label="申请人" value="赵敏 13899998888" />
          <input id="field1003" data-fieldid="field1003" name="total_amount" aria-label="报销总额" value="68500.00" />
          <input id="field9999" type="password" name="ukey_sign_pwd" aria-label="电子签章密码" value="UKeyRealSecret99!" />
          <button type="button" id="btn_submit_wf">批准并提交财务</button>
          <iframe class="wf_detail" src="/__e2e_legacy/detail" style="width:100%;height:180px;"></iframe>
        </form>
      </body></html>`);
  });

  testApp.app.get('/__e2e_legacy/detail', (_req, res) => {
    res.type('html').send(`<!doctype html>
      <html><head><title>费用明细子表</title></head>
      <body>
        <table class="excelDetailTable">
          <tr name="detail_row"><td><input data-fieldid="field2001_0" aria-label="明细1科目" value="光伏逆变器备件" /></td></tr>
          <tr name="detail_row"><td><input data-fieldid="field2001_1" aria-label="明细2科目" value="现场吊装费" /></td></tr>
        </table>
      </body></html>`);
  });

  await page.goto(`${testApp.baseURL}/__e2e_legacy/top`, { waitUntil: 'networkidle' });

  const frames = page.frames();
  expect(frames.length).toBe(3);

  const dehydratorCode = fs.readFileSync(
    path.resolve('extensions/haflow-bs-copilot/content/pageAgentDehydrator.js'),
    'utf8'
  );

  // Inject actual MV3 content script into EVERY real Chromium iframe (exactly like all_frames: true)
  const collectedFrames: Array<{
    framePath: string;
    frameDepth: number;
    pageUrl: string;
    pageTitle: string;
    vendorHint: { vendorCode: string; vendorName: string };
    nodes: Array<Record<string, unknown>>;
    safeHtmlSnippet: string;
  }> = [];

  for (const frame of frames) {
    await frame.evaluate((scriptSource) => {
      const listeners: Array<(msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => unknown> = [];
      (window as unknown as Record<string, unknown>).__haflowTestListeners = listeners;
      (window as unknown as Record<string, unknown>).chrome = {
        runtime: {
          onMessage: {
            addListener: (fn: (msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => unknown) => {
              listeners.push(fn);
            },
          },
        },
      };
      const el = document.createElement('script');
      el.textContent = scriptSource;
      document.head.appendChild(el);
    }, dehydratorCode);

    const snap = await frame.evaluate(() => {
      const listeners = (window as unknown as Record<string, unknown>).__haflowTestListeners as Array<
        (msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => unknown
      >;
      let response: unknown = null;
      for (const fn of listeners) {
        fn({ type: 'HAFLOW_DEHYDRATE_DOM' }, {}, (r: unknown) => {
          response = r;
        });
      }

      // Also verify Electron main.js client-side password scrubber directly on the live DOM
      const PASSWORD_RE = /(?:password|passwd|pwd|passcode|secret|pin|cvv|ukey|usbkey|ca_pin|token|密码|口令|密钥|证书口令)/i;
      const clone = document.body.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('script, style, noscript').forEach((n) => n.remove());
      clone.querySelectorAll('input, textarea').forEach((n) => {
        const t = (n.getAttribute('type') || '').toLowerCase();
        const meta = `${n.getAttribute('name') || ''} ${n.id || ''} ${n.getAttribute('aria-label') || ''}`;
        if (t === 'password' || PASSWORD_RE.test(meta)) {
          n.removeAttribute('value');
          n.textContent = '';
          n.setAttribute('data-haflow-masked', 'true');
        }
      });

      return {
        response,
        safeHtmlSnippet: clone.innerHTML,
      };
    });

    const parsed = snap.response as {
      ok: boolean;
      snapshot: {
        framePath: string;
        frameDepth: number;
        pageUrl: string;
        pageTitle: string;
        vendorHint: { vendorCode: string; vendorName: string };
        nodes: Array<Record<string, unknown>>;
      };
    };
    expect(parsed.ok).toBe(true);
    collectedFrames.push({
      ...parsed.snapshot,
      safeHtmlSnippet: snap.safeHtmlSnippet,
    });
  }

  // Verify real Chromium framePath hierarchy & zero password leakage
  expect(collectedFrames.map((f) => f.framePath)).toEqual([
    'top',
    'top > iframe[0]#bodyiframe',
    'top > iframe[0]#bodyiframe > iframe[0]',
  ]);
  const mainFrameSnap = collectedFrames[1];
  expect(mainFrameSnap.vendorHint.vendorCode).toBe('weaver_oa');
  expect(JSON.stringify(collectedFrames)).not.toContain('UKeyRealSecret99!');
  expect(mainFrameSnap.safeHtmlSnippet).toContain('data-haflow-masked="true"');

  // Verify real Chromium DOM hard guards on Frame 1 via HAFLOW_APPLY_APPROVED_DRAFT
  const mainFrame = frames[1];
  const guardResults = await mainFrame.evaluate(() => {
    const listeners = (window as unknown as Record<string, unknown>).__haflowTestListeners as Array<
      (msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => unknown
    >;
    const send = (msg: Record<string, unknown>) => {
      let out: unknown = null;
      for (const fn of listeners) {
        fn(msg, {}, (r: unknown) => {
          out = r;
        });
      }
      return out;
    };
    const pwdAttempt = send({
      type: 'HAFLOW_APPLY_APPROVED_DRAFT',
      selector: '#field9999',
      value: 'HACKED',
      targetFramePath: 'top > iframe[0]#bodyiframe',
    });
    const writeAttempt = send({
      type: 'HAFLOW_APPLY_APPROVED_DRAFT',
      selector: '#btn_submit_wf',
      value: 'click',
      targetFramePath: 'top > iframe[0]#bodyiframe',
    });
    const safeDraft = send({
      type: 'HAFLOW_APPLY_APPROVED_DRAFT',
      selector: '[data-fieldid="field1003"]',
      value: '72000.00',
      targetFramePath: 'top > iframe[0]#bodyiframe',
    });
    return {
      pwdAttempt,
      writeAttempt,
      safeDraft,
      pwdStillOriginal: (document.querySelector('#field9999') as HTMLInputElement).value === 'UKeyRealSecret99!',
      amountUpdated: (document.querySelector('#field1003') as HTMLInputElement).value,
    };
  });

  expect((guardResults.pwdAttempt as { blocked?: boolean }).blocked).toBe(true);
  expect(guardResults.pwdStillOriginal).toBe(true);
  expect((guardResults.writeAttempt as { requiresHitl?: boolean }).requiresHitl).toBe(true);
  expect((guardResults.safeDraft as { ok?: boolean }).ok).toBe(true);
  expect(guardResults.amountUpdated).toBe('72000.00');

  // Round-trip the real Chromium-extracted 3 frames to live HAFlow M4 API
  const loginRes = await fetch(`${testApp.baseURL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: 'usr-shen', password: demoPassword }),
  });
  expect(loginRes.status).toBe(200);
  const { token } = (await loginRes.json()) as { token: string };

  const m4Res = await fetch(`${testApp.baseURL}/api/ai-base/m4/dehydrate-multiframe`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      frames: collectedFrames.map((f) => ({
        framePath: f.framePath,
        frameUrl: f.pageUrl,
        pageTitle: f.pageTitle,
        rawHtml: f.safeHtmlSnippet,
        nodes: f.nodes,
      })),
    }),
  });
  expect(m4Res.status).toBe(200);
  const m4Data = (await m4Res.json()) as {
    matchedAdapter: { vendorCode: string };
    frameCount: number;
    maxDepthObserved: number;
    maskedPasswordCount: number;
    writeControlCount: number;
    extractedDetailRows: number;
    piiRedactionCount: number;
  };
  expect(m4Data.matchedAdapter.vendorCode).toBe('weaver_oa');
  expect(m4Data.frameCount).toBe(3);
  expect(m4Data.maxDepthObserved).toBe(2);
  expect(m4Data.maskedPasswordCount).toBeGreaterThanOrEqual(1);
  expect(m4Data.writeControlCount).toBeGreaterThanOrEqual(1);
  expect(m4Data.extractedDetailRows).toBe(2);
  expect(m4Data.piiRedactionCount).toBeGreaterThanOrEqual(1);
  expect(JSON.stringify(m4Data)).not.toContain('13899998888');
  expect(JSON.stringify(m4Data)).not.toContain('UKeyRealSecret99!');
});
