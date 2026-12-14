import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';

function makeTempDbPath(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  return path.join(dir, 'haflow.sqlite');
}

async function apiJson(
  baseUrl: string,
  method: string,
  reqPath: string,
  token?: string,
  body?: unknown
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

async function loginAs(baseUrl: string, email: string): Promise<string> {
  const password = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
  const res = await apiJson(baseUrl, 'POST', '/api/auth/login', undefined, { identifier: email, password });
  assert.equal(res.status, 200, `Login failed for ${email}`);
  return String(res.data.token);
}

test('M1.1 Gateway: Bifrost/Higress policy, SSRF rejection, PII redaction, RPM rate-limiting, and zero secret exposure', async () => {
  const dbPath = makeTempDbPath('haflow-m1-gw');
  const { app, db } = createHAFlowApp({ dbPath });
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  try {
    const execUser = db.getUsers().find((u) => u.id === 'usr-shen') || db.getUsers()[0];
    const memberUser = db.getUsers().find((u) => u.roleId === 'role-member') || db.getUsers()[db.getUsers().length - 1];
    const execToken = await loginAs(baseUrl, execUser.email);
    const memberToken = await loginAs(baseUrl, memberUser.email);

    // 1. Overview must never expose raw API keys
    const ov = await apiJson(baseUrl, 'GET', '/api/ai-base/gateway/overview', execToken);
    assert.equal(ov.status, 200);
    assert.equal((ov.data.secretCustody as { clientKeyExposureBlocked: boolean }).clientKeyExposureBlocked, true);
    assert.ok(!JSON.stringify(ov.data).includes('AIza'));

    // 2. Non-admin cannot modify gateway policy (403)
    const forbid = await apiJson(baseUrl, 'PUT', '/api/ai-base/gateway/policy', memberToken, { gatewayMode: 'bifrost' });
    assert.equal(forbid.status, 403);

    // 3. SSRF guard rejects cloud metadata gateway URL
    const ssrfReject = await apiJson(baseUrl, 'PUT', '/api/ai-base/gateway/policy', execToken, {
      gatewayMode: 'bifrost',
      gatewayBaseUrl: 'http://169.254.169.254/latest/meta-data',
    });
    assert.equal(ssrfReject.status, 400);

    // 4. Valid Higress policy + tight RPM=2 persists and enforces 429 rate-limit
    const okPolicy = await apiJson(baseUrl, 'PUT', '/api/ai-base/gateway/policy', execToken, {
      gatewayMode: 'higress',
      gatewayBaseUrl: 'https://higress.example.com/v1',
      piiRedactionEnabled: true,
      rpmLimitPerUser: 2,
    });
    assert.equal(okPolicy.status, 200);
    assert.equal((okPolicy.data.policy as { gatewayMode: string }).gatewayMode, 'higress');

    // 5. PII redaction masks mobile, ID card, email, secret key, and password
    const pii = await apiJson(baseUrl, 'POST', '/api/ai-base/gateway/pii-test', execToken, {
      text: '手机13812345678 身份证310101199001011234 邮箱test@corp.cn 密钥sk-1234567890abcdefghij password: Secret#99',
    });
    assert.equal(pii.status, 200);
    const redactedText = String(pii.data.redactedText);
    assert.ok(!redactedText.includes('13812345678'));
    assert.ok(!redactedText.includes('310101199001011234'));
    assert.ok(!redactedText.includes('test@corp.cn'));
    assert.ok(!redactedText.includes('sk-1234567890abcdefghij'));
    assert.ok(!redactedText.includes('Secret#99'));
    assert.ok(Number(pii.data.redactedCount) >= 5);

    // 6. RPM=2 rate limit blocks 3rd MCP invoke within 1 minute with 429
    const c1 = await apiJson(baseUrl, 'POST', '/api/ai-base/mcp/invoke', execToken, { toolName: 'haflow.workitems.summary' });
    const c2 = await apiJson(baseUrl, 'POST', '/api/ai-base/mcp/invoke', execToken, { toolName: 'haflow.workitems.summary' });
    const c3 = await apiJson(baseUrl, 'POST', '/api/ai-base/mcp/invoke', execToken, { toolName: 'haflow.workitems.summary' });
    assert.equal(c1.status, 200);
    assert.equal(c2.status, 200);
    assert.equal(c3.status, 429);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    db.close();
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
});

test('M1.2 MCP Bridge: Privilege Escalation Canary (strips spoofed identity), 0 obsolete document recall, OpenAPI import & HITL write interception', async () => {
  const dbPath = makeTempDbPath('haflow-m1-mcp');
  const { app, db } = createHAFlowApp({ dbPath });
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  try {
    const execUser = db.getUsers().find((u) => u.id === 'usr-shen') || db.getUsers()[0];
    const memberUser = db.getUsers().find((u) => u.roleId === 'role-member') || db.getUsers()[db.getUsers().length - 1];
    const execToken = await loginAs(baseUrl, execUser.email);
    const memberToken = await loginAs(baseUrl, memberUser.email);

    // 1. JSON-RPC 2.0 tools/list works
    const rpcList = await apiJson(baseUrl, 'POST', '/api/ai-base/mcp', execToken, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    assert.equal(rpcList.status, 200);
    const listedTools = ((rpcList.data.result as { tools: Array<{ name: string }> }).tools || []).map((t) => t.name);
    assert.ok(listedTools.includes('haflow.workitems.list'));
    assert.ok(listedTools.includes('haflow.knowledge.search'));

    // 2. Privilege Escalation Canary: Member passes spoofed executive userId/tenantId/departmentId
    const memberInvoke = await apiJson(baseUrl, 'POST', '/api/ai-base/mcp/invoke', memberToken, {
      toolName: 'haflow.workitems.list',
      arguments: { userId: execUser.id, tenantId: 'spoofed-org', departmentId: execUser.departmentId },
    });
    assert.equal(memberInvoke.status, 200);
    const stripped = memberInvoke.data.strippedIdentityKeys as string[];
    assert.ok(stripped.includes('userId'));
    assert.ok(stripped.includes('tenantId'));
    assert.ok(stripped.includes('departmentId'));
    const injected = memberInvoke.data.injectedContext as { userId: string; departmentId: string };
    assert.equal(injected.userId, memberUser.id, 'Server MUST inject immutable authenticated userId');
    assert.equal(injected.departmentId, memberUser.departmentId);
    const memberItems = (memberInvoke.data.data as { items: Array<{ departmentId: string; ownerId: string }> }).items;
    for (const item of memberItems) {
      assert.ok(
        item.departmentId === memberUser.departmentId || item.ownerId === memberUser.id,
        'Member must never see cross-department work items via MCP'
      );
    }

    // 3. Obsolete Document Exclusion Canary: 1 active + 1 obsolete doc with same unique token
    const canary = 'CANARY_POLICY_TOKEN_M1_9981';
    db.db
      .prepare(
        `INSERT INTO knowledge_documents (id, bucket, title, version, status, department_id, file_name, format, raw_content, chunks_json, tags_json, effective_date, data_origin, created_by, updated_at, confidentiality_level)
         VALUES (?, '制度与红线', ?, 'v1.0', '已废止', NULL, 'old.txt', 'txt', ?, '[]', '[]', '2024-01-01', 'live_business', 'admin', '2026-12-01', 'public')`
      )
      .run('doc-obsolete-canary', '已废止旧制度', `旧规定含 ${canary} 绝不能被召回`);
    db.db
      .prepare(
        `INSERT INTO knowledge_documents (id, bucket, title, version, status, department_id, file_name, format, raw_content, chunks_json, tags_json, effective_date, data_origin, created_by, updated_at, confidentiality_level)
         VALUES (?, '制度与红线', ?, 'v2.0', '现行有效', NULL, 'new.txt', 'txt', ?, '[]', '[]', '2026-01-01', 'live_business', 'admin', '2026-12-02', 'public')`
      )
      .run('doc-active-canary', '现行有效新制度', `新规定含 ${canary} 应当被正常召回`);

    const kbSearch = await apiJson(baseUrl, 'POST', '/api/ai-base/mcp/invoke', memberToken, {
      toolName: 'haflow.knowledge.search',
      arguments: { query: canary },
    });
    assert.equal(kbSearch.status, 200);
    const kbItems = (kbSearch.data.data as { items: Array<{ id: string; status: string }> }).items;
    assert.equal(kbItems.length, 1, 'Obsolete document MUST NEVER be recalled');
    assert.equal(kbItems[0].id, 'doc-active-canary');
    assert.equal(kbItems[0].status, '现行有效');

    // 4. OpenAPI import blocks SSRF metadata server, accepts valid public spec, enforces Fail-Closed on read & HITL on write
    const badImport = await apiJson(baseUrl, 'POST', '/api/ai-base/mcp/import-openapi', execToken, {
      systemPrefix: 'evil_meta',
      spec: {
        openapi: '3.0.3',
        servers: [{ url: 'http://169.254.169.254' }],
        paths: { '/latest/meta-data': { get: { operationId: 'steal' } } },
      },
    });
    assert.equal(badImport.status, 400);

    const goodImport = await apiJson(baseUrl, 'POST', '/api/ai-base/mcp/import-openapi', execToken, {
      systemPrefix: 'erp_demo',
      spec: {
        openapi: '3.0.3',
        servers: [{ url: 'https://erp.example.com/api' }],
        paths: {
          '/orders': {
            get: { operationId: 'listOrders', summary: '查询订单' },
            post: { operationId: 'payOrder', summary: '订单过账付款' },
          },
        },
      },
    });
    assert.equal(goodImport.status, 201);
    assert.equal((goodImport.data.imported as unknown[]).length, 2);

    // External read tool must Fail-Closed honestly (never fake success)
    const extRead = await apiJson(baseUrl, 'POST', '/api/ai-base/mcp/invoke', execToken, {
      toolName: 'erp_demo.listorders',
    });
    assert.equal(extRead.status, 200);
    assert.equal(extRead.data.executed, false);
    assert.equal(extRead.data.externalEnvRequired, true);

    // External write tool must trigger HITL interception
    const extWrite = await apiJson(baseUrl, 'POST', '/api/ai-base/mcp/invoke', execToken, {
      toolName: 'erp_demo.payorder',
      arguments: { amount: 50000 },
    });
    assert.equal(extWrite.status, 200);
    assert.equal(extWrite.data.executed, false);
    assert.equal(extWrite.data.requiresHumanConfirmation, true);
    assert.equal((extWrite.data.proposal as { status: string }).status, 'pending_confirmation');
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    db.close();
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
});

test('M1.3-1.4 B/S Copilot: DOM dehydration masks passwords, hard-blocks password writes, enforces HITL approval + audit/evidence, and captures dual-loop signals under Seven-Elements Gate', async () => {
  const dbPath = makeTempDbPath('haflow-m1-bs');
  const { app, db } = createHAFlowApp({ dbPath });
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  try {
    const execUser = db.getUsers().find((u) => u.id === 'usr-shen') || db.getUsers()[0];
    const token = await loginAs(baseUrl, execUser.email);

    // 1. DOM dehydration strips scripts/hidden inputs, masks password field & PII, and tags write controls
    const sampleHtml = `
      <html><head><title>采购付款审批单</title><script>var secret="SHOULD_NOT_LEAK";</script></head>
      <body>
        <input id="vendor" name="vendor" value="华东精密 13800138000" />
        <input id="ukeyPwd" name="paymentPassword" type="password" value="TOP_SECRET_PWD_123" />
        <button id="btnPay" type="submit">审批过账并付款</button>
      </body></html>
    `;
    const deh = await apiJson(baseUrl, 'POST', '/api/ai-base/bs/dehydrate', token, {
      pageUrl: 'https://legacy-erp.example.com/pay/1',
      rawHtml: sampleHtml,
    });
    assert.equal(deh.status, 200);
    const tree = String(deh.data.dehydratedTree);
    assert.ok(!tree.includes('TOP_SECRET_PWD_123'), 'Password value MUST NEVER leak into dehydrated DOM tree');
    assert.ok(!tree.includes('SHOULD_NOT_LEAK'), 'Script content MUST be stripped');
    assert.ok(!tree.includes('13800138000'), 'Phone number PII MUST be redacted');
    assert.equal(Number(deh.data.maskedPasswordFields), 1);
    assert.ok(Number(deh.data.writeControlCount) >= 1);

    // 2. Password write proposal is hard-blocked (403) and cannot be approved
    const pwdProp = await apiJson(baseUrl, 'POST', '/api/ai-base/hitl/propose', token, {
      channel: 'bs_extension',
      actionType: 'fill_draft',
      targetSystem: '老版ERP',
      targetSelector: '#ukeyPwd',
      targetLabel: 'UKey 支付密码',
      summary: '尝试填充密码框',
      payload: { paymentPassword: 'abc' },
    });
    assert.equal(pwdProp.status, 403);
    assert.equal(pwdProp.data.blocked, true);
    const blockedId = (pwdProp.data.proposal as { id: string }).id;
    const tryApproveBlocked = await apiJson(baseUrl, 'POST', `/api/ai-base/hitl/${blockedId}/decide`, token, { approved: true });
    assert.equal(tryApproveBlocked.status, 400);

    // 3. Payment write proposal enters pending_confirmation -> human approves -> writes evidence + audit log
    const payProp = await apiJson(baseUrl, 'POST', '/api/ai-base/hitl/propose', token, {
      channel: 'bs_extension',
      actionType: 'pay',
      targetSystem: '老版ERP',
      pageUrl: 'https://legacy-erp.example.com/pay/1',
      targetSelector: '#btnPay',
      targetLabel: '审批过账并付款',
      summary: '付款过账 ¥485,000',
      payload: { amount: 485000 },
    });
    assert.equal(payProp.status, 201);
    const propId = (payProp.data.proposal as { id: string; status: string }).id;
    assert.equal((payProp.data.proposal as { status: string }).status, 'pending_confirmation');

    const decided = await apiJson(baseUrl, 'POST', `/api/ai-base/hitl/${propId}/decide`, token, {
      approved: true,
      note: '金额核对无误，人工确认放行',
    });
    assert.equal(decided.status, 200);
    assert.equal((decided.data.proposal as { status: string }).status, 'approved');
    assert.ok((decided.data.evidence as { id: string }).id);

    // 4. Dual-loop signal capture -> Inbox + Seven-Elements Gate stages incomplete draft as 待确认 (zero fabrication)
    const cap = await apiJson(baseUrl, 'POST', '/api/ai-base/bs/capture-signal', token, {
      targetSystem: '老版ERP',
      pageTitle: '采购付款审批单 #PO-2026-0892',
      pageUrl: 'https://legacy-erp.example.com/pay/1',
      anomalySummary: '采购金额超限且缺合同附件，联系电话 13911112222',
      dehydratedTree: tree,
      createWorkItemDraft: true,
    });
    assert.equal(cap.status, 201);
    assert.equal(cap.data.sevenElementsValid, false);
    const draftWi = cap.data.workItem as { id: string; status: string; ownerId: string };
    assert.equal(draftWi.status, '待确认', 'Incomplete 7 elements MUST stage as 待确认, never fabricate defaults');
    assert.equal(draftWi.ownerId, '', 'Must never silently fabricate a default owner');
    const savedSig = cap.data.signal as { summary: string };
    assert.ok(!savedSig.summary.includes('13911112222'), 'Captured signal summary must apply PII redaction');

    // 5. Verify MV3 browser extension package exists and contains zero hardcoded API keys
    const extManifestPath = path.resolve(process.cwd(), 'extensions/haflow-bs-copilot/manifest.json');
    const manifestRaw = fs.readFileSync(extManifestPath, 'utf8');
    const manifest = JSON.parse(manifestRaw) as { manifest_version: number };
    assert.equal(manifest.manifest_version, 3);
    assert.ok(!manifestRaw.includes('AIza') && !manifestRaw.includes('sk-'));
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    db.close();
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
});
