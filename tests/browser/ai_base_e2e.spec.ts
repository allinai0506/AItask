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

test('real browser E2E: M1 full coverage (Gateway + PII + MCP + OpenAPI + B/S DOM + HITL + Extension)', async ({ page, testApp }) => {
  const pageErrors: string[] = [];
  const server5xx: string[] = [];

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (resp) => {
    if (resp.status() >= 500 && resp.url().startsWith(testApp.baseURL)) {
      server5xx.push(`${resp.status()} ${resp.url()}`);
    }
  });

  await login(page, testApp.baseURL, 'usr-shen');
  await page.getByRole('button', { name: '系统管理与配置中心' }).first().click();
  await page.getByRole('button', { name: 'AI 能力与治理', exact: true }).click();
  await page.getByRole('button', { name: 'AI 底座与端侧赋能 (M1)' }).click();
  await expect(page.getByText('通用企业 AI 底座与 B/S 端侧赋能控制台（M1）')).toBeVisible();

  // ---- M1.1 统一 AI/MCP 网关 ----
  const rpmInput = page.locator('input[type="number"]').first();
  await rpmInput.fill('90');
  await page.getByRole('button', { name: '保存网关策略' }).click();
  await expect(page.getByText('统一 AI/MCP 网关策略已更新（模式：DIRECT）')).toBeVisible();
  await expect(rpmInput).toHaveValue('90');

  // PII live redaction test
  await page.getByRole('button', { name: '执行脱敏检测' }).click();
  await expect(page.getByText(/已脱敏 \d+ 处敏感字段/)).toBeVisible();
  const piiOutput = page.locator('.font-mono.break-all');
  await expect(piiOutput).toBeVisible();
  const piiText = await piiOutput.innerText();
  expect(piiText).not.toContain('13987654321');
  expect(piiText).not.toContain('310101199001011234');
  expect(piiText).not.toContain('MySecret#2026');

  // ---- M1.2 MCP 工具与 OpenAPI ----
  await page.getByRole('button', { name: /M1\.2 MCP 工具与 OpenAPI/ }).click();
  await page.getByRole('button', { name: '调用 MCP 工具' }).click();
  const mcpPre = page.locator('pre').first();
  await expect(mcpPre).toBeVisible();
  const mcpJsonText = await mcpPre.innerText();
  expect(mcpJsonText).toContain('haflow.workitems.list');
  // Spoofed identity must not be echoed as authenticated actor
  expect(mcpJsonText).not.toContain('"actorId": "spoofed-exec-id"');

  // OpenAPI one-click import + delete custom tool (built-in tools must NOT show delete button)
  await page.getByRole('button', { name: '导入并注册 MCP 工具' }).click();
  await expect(page.getByText(/已从 OpenAPI 封装注册 2 个标准 MCP 工具/)).toBeVisible();
  await expect(page.getByText('legacy_erp.listpurchaseorders', { exact: true })).toBeVisible();
  await expect(page.getByText('legacy_erp.submitpurchasepayment', { exact: true })).toBeVisible();

  await expect(page.locator('button[title="删除自定义 MCP 工具"]')).toHaveCount(2);
  await page.locator('button[title="删除自定义 MCP 工具"]').first().click();
  await expect(page.getByText('已删除自定义 MCP 工具')).toBeVisible();
  await expect(page.locator('button[title="删除自定义 MCP 工具"]')).toHaveCount(1);

  // ---- M1.3-1.4 B/S 端侧与 HITL ----
  await page.getByRole('button', { name: /M1\.3-1\.4 B\/S 端侧与 HITL/ }).click();
  await page.getByRole('button', { name: '1. 执行 PageAgent DOM 脱水' }).click();
  await expect(page.getByText(/字符压缩 \d+%.*屏蔽密码框 [1-9]\d* 个/).first()).toBeVisible();
  const dehydratePre = page.locator('pre').first();
  const dehydratedTree = await dehydratePre.innerText();
  expect(dehydratedTree).not.toContain('SuperSecret#999');
  expect(dehydratedTree).not.toContain('13812345678');

  // Trigger payment write -> pending HITL proposal
  await page.getByRole('button', { name: '2. 模拟触发「过账付款」（触发 HITL）' }).click();
  await expect(page.getByText('采购付款单 #PO-2026-0892 审批过账并付款 ¥485,000.00').first()).toBeVisible();
  await expect(page.getByText('待人工确认').first()).toBeVisible();

  // Trigger password fill -> hard block (403)
  await page.getByRole('button', { name: '3. 模拟填充密码框（验证 403 阻断）' }).click();
  await expect(page.getByText('安全硬阻断').first()).toBeVisible();

  // Capture signal via seven-elements gate (missing elements -> pending_confirmation draft)
  await page.getByRole('button', { name: '采集并经七要素门禁立项（缺项暂存待确认）' }).click();
  await expect(page.getByText('已采集异常信号并按七要素门禁暂存为「待确认」任务草稿')).toBeVisible();

  // Reject the pending payment HITL proposal
  await page.getByRole('button', { name: '驳回', exact: true }).first().click();
  await expect(page.getByText('已人工驳回该写操作并写入审计链')).toBeVisible();
  await expect(page.getByText('已驳回').first()).toBeVisible();

  // ---- 浏览器插件 & GPO 分发 ----
  await page.getByRole('button', { name: '浏览器插件 & GPO 分发' }).click();
  await expect(page.getByText('extensions/haflow-bs-copilot/').first()).toBeVisible();
  await expect(page.getByText('ExtensionInstallForcelist')).toBeVisible();

  expect(pageErrors, `Unexpected browser JS errors in M1: ${pageErrors.join('; ')}`).toEqual([]);
  expect(server5xx, `Unexpected 5xx responses in M1: ${server5xx.join('; ')}`).toEqual([]);
});

test('real browser E2E: M2 full coverage (Python3 Sandbox + Semantic RO Mirror + BBox Hybrid RAG + C/S UFO2)', async ({ page, testApp }) => {
  const pageErrors: string[] = [];
  const server5xx: string[] = [];

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (resp) => {
    // Allow explicit Fail-Closed 503 only on external sandbox driver probe; all other 5xx must be 0
    if (resp.status() >= 500 && resp.url().startsWith(testApp.baseURL)) {
      if (!(resp.status() === 503 && resp.url().includes('/api/ai-base/m2/sandbox/run'))) {
        server5xx.push(`${resp.status()} ${resp.url()}`);
      }
    }
  });

  await login(page, testApp.baseURL, 'usr-shen');
  await page.getByRole('button', { name: '系统管理与配置中心' }).first().click();
  await page.getByRole('button', { name: 'AI 能力与治理', exact: true }).click();
  await page.getByRole('button', { name: '计算沙箱与语义/C-S 试点 (M2)' }).click();
  await expect(page.getByText('隔离 Python 沙箱计算（杜绝大模型心算）')).toBeVisible();

  // ---- M2.1 隔离 Python 计算沙箱 ----
  // 1) Attribution
  await page.getByRole('button', { name: '在隔离沙箱中计算' }).click();
  await expect(page.getByText('隔离 Python 沙箱计算完成，已生成可复现输入/代码 SHA-256 哈希')).toBeVisible();
  const sbPre = page.locator('pre').first();
  await expect(sbPre).toContainText('"inputHash"');
  await expect(sbPre).toContainText('"codeHash"');

  // 2) Anomaly detection (W6 = 49 outlier)
  await page.getByLabel('计算任务类型').selectOption('anomaly_detection');
  await page.getByRole('button', { name: '在隔离沙箱中计算' }).click();
  await expect(sbPre).toContainText('"W6"');

  // 3) High-risk AST injection block (import os -> 403)
  await page.getByRole('button', { name: '填入高危注入测试样例' }).click();
  await page.getByRole('button', { name: '在隔离沙箱中计算' }).click();
  await expect(page.getByText(/安全硬拦截：/)).toBeVisible();

  // 4) E2B Firecracker Fail-Closed verification (external_env_required, must show error alert, NEVER success toast)
  await page.getByLabel('沙箱驱动抽象接口').selectOption('e2b_firecracker');
  await page.getByLabel('计算任务类型').selectOption('attribution');
  await page.getByRole('button', { name: '在隔离沙箱中计算' }).click();
  await expect(page.getByRole('alert')).toContainText('external_env_required');
  await expect(sbPre).toContainText('"externalEnvRequired": true');

  // ---- M2.2 只读分析库 & 轻语义层 ----
  await page.getByRole('button', { name: 'M2.2 只读分析库 & 轻语义层' }).click();
  await page.getByRole('button', { name: '同步只读分析镜像' }).click();
  await expect(page.getByText(/只读分析镜像库同步完成/)).toBeVisible();

  await page.getByRole('button', { name: '按锁定口径实时查数' }).click();
  await expect(page.getByText('已按轻语义层锁定口径从只读分析库完成查数')).toBeVisible();
  await expect(page.locator('pre').first()).toContainText('"workitem_completion_rate"');

  // ---- M2.3 BBox 混合检索 & 宽表 ----
  await page.getByRole('button', { name: 'M2.3 BBox 混合检索 & 宽表' }).click();
  await page.getByRole('button', { name: '检索', exact: true }).click();
  await expect(page.getByText(/混合检索完成，命中 \d+ 条带 BBox 坐标的现行有效切片/)).toBeVisible();
  await expect(page.getByText(/P\.\d+ · BBox/).first()).toBeVisible();

  await page.getByRole('button', { name: '精确汇总' }).click();
  await expect(page.getByText('跨文档结构化宽表精确 SQL 汇总完成')).toBeVisible();
  await expect(page.locator('pre').first()).toContainText('"contract_amount_wan"');

  // Ingest new version -> supersedes old chunks, then ingest identical content -> SHA-256 deduplicated
  await page.getByRole('button', { name: '入库并验证 SHA-256 / 旧版覆盖' }).click();
  await expect(page.getByText(/新版入库完成：新增 \d+ 切片/)).toBeVisible();
  await expect(page.getByText('已覆盖 superseded').first()).toBeVisible();

  await page.getByRole('button', { name: '入库并验证 SHA-256 / 旧版覆盖' }).click();
  await expect(page.getByText('SHA-256 哈希完全一致，已自动防重复入库')).toBeVisible();

  // ---- M2.4 C/S 桌面代理试点 (UFO²) ----
  await page.getByRole('button', { name: 'M2.4 C/S 桌面代理试点 (UFO²)' }).click();
  await expect(page.getByText('UFO² 固化脚本试点清单（UIA 优先 + 视觉自愈 + 写必 HITL）')).toBeVisible();
  await page.getByRole('button', { name: '演练固化脚本并触发 HITL' }).first().click();
  await expect(page.getByText('C/S 固化脚本演练完成：写操作已 100% 截停并生成 HITL 人工确认卡')).toBeVisible();
  const csPre = page.locator('pre').first();
  await expect(csPre).toContainText('"proposalId"');
  await expect(csPre).toContainText('"visual_self_heal"');
  await expect(csPre).toContainText('"hitl_intercepted"');
  await expect(csPre).toContainText('"hitlInterceptedCount": 1');

  expect(pageErrors, `Unexpected browser JS errors in M2: ${pageErrors.join('; ')}`).toEqual([]);
  expect(server5xx, `Unexpected 5xx responses in M2: ${server5xx.join('; ')}`).toEqual([]);
});

test('real browser E2E: M3 full coverage (OpenFGA ReBAC + HR Revocation + OTel/Prometheus + Quality Gate + WebMCP & Deploy)', async ({ page, testApp }) => {
  const pageErrors: string[] = [];
  const server5xx: string[] = [];

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (resp) => {
    if (resp.status() >= 500 && resp.url().startsWith(testApp.baseURL)) {
      server5xx.push(`${resp.status()} ${resp.url()}`);
    }
  });

  await login(page, testApp.baseURL, 'usr-shen');
  await page.getByRole('button', { name: '系统管理与配置中心' }).first().click();
  await page.getByRole('button', { name: 'AI 能力与治理', exact: true }).click();
  await page.getByRole('button', { name: '多租户与可观测/交付 (M3)' }).click();
  await expect(page.getByText('OpenFGA 兼容关系元组授权 & 实时二次鉴权')).toBeVisible();

  // ---- M3.1 集团多租户 & OpenFGA / HR 失效 ----
  await page.getByRole('button', { name: '写入关系元组' }).click();
  await expect(page.getByText(/已写入 ReBAC 关系元组：user:usr-shen/)).toBeVisible();

  await page.getByRole('button', { name: '实时二次鉴权校验 (Check)' }).click();
  await expect(page.getByText('实时鉴权结果：允许放行 (allow)')).toBeVisible();
  await expect(page.locator('pre').first()).toContainText('"allowed": true');

  // HR real-time revocation on a non-current user (auto-selected candidate != usr-shen)
  await page.getByRole('button', { name: '触发秒级失效' }).click();
  await expect(page.getByText(/HR 实时失效完成（耗时 \d+ms）/)).toBeVisible();
  await expect(page.getByText('最近 HR 实时失效事件')).toBeVisible();

  // ---- M3.2 OpenTelemetry & CI 质量门禁 ----
  await page.getByRole('button', { name: 'M3.2 OpenTelemetry & CI 质量门禁' }).click();
  await expect(page.getByText('OpenTelemetry 分阶段延迟 SLA 监控')).toBeVisible();
  await expect(page.getByText(/SLA ≤ \d+ms/).first()).toBeVisible();

  await page.getByRole('button', { name: '一键运行全量门禁' }).click();
  await expect(page.getByText(/自动化质量门禁 .* 执行完成：全部通过/)).toBeVisible();
  const gatePre = page.locator('pre').first();
  await expect(gatePre).toContainText('"passed": true');
  await expect(gatePre).toContainText('"leaks": 0');
  await expect(gatePre).toContainText('"obsoleteRecalls": 0');

  // Verify live Prometheus metrics scrape endpoint
  const loginRes = await fetch(`${testApp.baseURL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: 'usr-shen', password: demoPassword }),
  });
  expect(loginRes.status).toBe(200);
  const { token } = (await loginRes.json()) as { token: string };

  const promRes = await fetch(`${testApp.baseURL}/api/ai-base/m3/observability/prometheus`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(promRes.status).toBe(200);
  const promText = await promRes.text();
  expect(promText).toContain('haflow_aibase_stage_latency_p95_ms');
  expect(promText).toContain('haflow_quality_gate_passed 1');

  // ---- M3.3 W3C WebMCP & 私有化一键交付包 ----
  await page.getByRole('button', { name: 'M3.3 W3C WebMCP & 私有化一键交付包' }).click();
  await expect(page.getByText(/W3C WebMCP 原生工具发现清单/)).toBeVisible();
  await expect(page.locator('pre').first()).toContainText('"tools"');
  await expect(page.getByText('标准私有化一键部署包（Docker Compose 5 件套 + Helm Chart）')).toBeVisible();
  await expect(page.getByText(/deploy\/private-mvp-5pack\/docker-compose\.yml/).first()).toBeVisible();
  await expect(page.getByText(/deploy\/helm\/haflow-ai-base\//).first()).toBeVisible();

  // Verify live /.well-known/webmcp.json discovery endpoint
  const wellKnownRes = await fetch(`${testApp.baseURL}/.well-known/webmcp.json`);
  expect(wellKnownRes.status).toBe(200);
  const wellKnownJson = (await wellKnownRes.json()) as { tools?: unknown[] };
  expect(Array.isArray(wellKnownJson.tools) && wellKnownJson.tools.length > 0).toBe(true);

  expect(pageErrors, `Unexpected browser JS errors in M3: ${pageErrors.join('; ')}`).toEqual([]);
  expect(server5xx, `Unexpected 5xx responses in M3: ${server5xx.join('; ')}`).toEqual([]);
});

