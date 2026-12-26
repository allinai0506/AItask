import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import { autoMatchOrgUsers, generatePrefilledEcodeSnippet, inferFieldMappingSuggestions } from '../server/connectors/weaverE9SetupAssistant';
import { nowTimestamp } from '../server/db/seedBootstrap';

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

function generateE9KeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 1024,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return {
    spk: publicKey.toString('base64'),
    privateKeyPem: privateKey,
    secret: 'e9-wizard-secret-xyz',
  };
}

function decryptWithPrivateKey(cipherText: string, privateKeyPem: string, encoding: 'hex' | 'base64'): string {
  const buf = Buffer.from(cipherText, encoding);
  return crypto
    .privateDecrypt({ key: privateKeyPem, padding: crypto.constants.RSA_PKCS1_PADDING }, buf)
    .toString('utf8');
}

function startServer(app: ReturnType<typeof createHAFlowApp>['app']): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });
}

test('Weaver E9 setup assistant: auto-match avoids guessing duplicate names, infers fields, and escapes snippet safely', () => {
  const fakeHaflowUsers = [
    { id: 'u1', name: '张三', email: 'zhangsan@corp.cn', title: '主管', departmentId: 'd1', roleId: 'r1', initials: 'ZS', avatarColor: '#000', weeklyCapacityPoints: 40, active: true },
    { id: 'u2', name: '李四', email: 'lisi@corp.cn', title: '经理', departmentId: 'd1', roleId: 'r1', initials: 'LS', avatarColor: '#000', weeklyCapacityPoints: 40, active: true },
    { id: 'u3', name: '王五', email: 'wangwu@corp.cn', title: '专员', departmentId: 'd1', roleId: 'r1', initials: 'WW', avatarColor: '#000', weeklyCapacityPoints: 40, active: true },
  ];
  const fakeE9Users = [
    { e9UserId: '101', workcode: 'zhangsan', name: '张三', departmentName: '财务部' },
    { e9UserId: '102', name: '李四', departmentName: '研发部' },
    { e9UserId: '103', name: '李四', departmentName: '采购部' },
  ];

  const matchRes = autoMatchOrgUsers(fakeHaflowUsers, fakeE9Users, []);
  assert.equal(matchRes.matched.length, 1);
  assert.equal(matchRes.matched[0].haflowUserId, 'u1');
  assert.equal(matchRes.matched[0].e9UserId, '101');
  assert.equal(matchRes.matched[0].matchReason, 'workcode');
  assert.equal(matchRes.ambiguous.length, 1);
  assert.equal(matchRes.ambiguous[0].haflowUserId, 'u2');
  assert.equal(matchRes.ambiguous[0].candidates.length, 2);
  assert.equal(matchRes.unmatchedHaflowUsers.length, 1);
  assert.equal(matchRes.unmatchedHaflowUsers[0].id, 'u3');

  const suggestions = inferFieldMappingSuggestions(
    [
      { fieldName: 'field10004', fieldLabel: '本次付款金额', fieldValue: '30000' },
      { fieldName: 'field10005', fieldLabel: '付款类型', fieldValue: '含票付款' },
      { fieldName: 'field10099', fieldLabel: '收款银行账号', fieldValue: '6222021001001234' },
    ],
    'expense_payment'
  );
  assert.equal(suggestions.amount, 'field10004');
  assert.equal(suggestions.paymentType, 'field10005');
  assert.equal(suggestions.bankAccount, 'field10099');

  const snippet = generatePrefilledEcodeSnippet({
    haflowOrigin: 'https://haflow.example.com',
    visualPickerEnabled: true,
    fieldMappings: [
      {
        workflowId: '105',
        workflowName: '</script>费用款项支付',
        processCode: '',
        formKind: 'expense_payment',
        fieldMap: { amount: 'field10004', note: '</script>' },
        detailTables: {},
        attachmentFieldIds: ['field10020'],
        remarkFieldId: 'remark',
        updatedBy: 'admin',
        updatedAt: nowTimestamp(),
      },
    ],
  });
  assert.ok(snippet.includes('https://haflow.example.com'));
  assert.ok(snippet.includes('2.0.0'), 'Must advertise unified thin loader v2.0.0');
  assert.ok(snippet.includes('haflow:locate-request'), 'Must use postMessage v2 minimal locator handshake');
  assert.ok(!snippet.includes('field10004'), 'Thin loader must NOT bundle workflow field IDs');
  assert.ok(!snippet.includes('VISUAL_FIELD_PICKER'), 'Thin loader must NOT bundle visual DOM picker');
  assert.ok(!snippet.includes('</script>'), 'Must escape </script> inside inline JS config');
});

test('Weaver E9 foolproof onboarding APIs: smart-connect auto-fallback, diagnostics, auto-match, setup-kit, sandbox & embed-pre-review pipeline', async () => {
  const keys = generateE9KeyPair();
  const prevEmbedOrigins = process.env.HAFLOW_EMBED_ALLOWED_ORIGINS;
  process.env.HAFLOW_EMBED_ALLOWED_ORIGINS = '';

  const mockFetch: typeof fetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const u = new URL(urlStr);
    const headers = (init?.headers || {}) as Record<string, string>;
    const getH = (name: string) =>
      Object.entries(headers).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1] || '';

    if (u.pathname === '/api/ec/dev/auth/regist') {
      return new Response(JSON.stringify({ status: true, spk: keys.spk, secrit: keys.secret }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u.pathname === '/api/ec/dev/auth/applytoken') {
      // Only accept BASE64 RSA encoding to prove smart-connect auto-adapts from hex -> base64!
      const encSecret = getH('secret');
      let decrypted = '';
      try {
        decrypted = decryptWithPrivateKey(encSecret, keys.privateKeyPem, 'base64');
      } catch {
        return new Response(JSON.stringify({ status: false, msg: 'invalid rsa encoding' }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (decrypted !== keys.secret) {
        return new Response(JSON.stringify({ status: false, msg: 'secret mismatch' }), { status: 401 });
      }
      return new Response(JSON.stringify({ status: true, token: 'tok-wizard-base64' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u.pathname === '/api/workflow/paService/getToDoWorkflowRequestList') {
      return new Response(JSON.stringify({ status: true, data: { totalSize: 0, list: [] } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u.pathname === '/api/workflow/paService/getWorkflowRequest') {
      return new Response(
        JSON.stringify({
          status: true,
          data: {
            requestId: '777888',
            workflowId: '105',
            workflowName: '费用款项支付',
            requestName: '云服务季度账单付款申请',
            currentNodeName: '财务审核',
            status: '审批中',
            workflowMainTableInfo: {
              requestRecords: [
                {
                  workflowRequestTableFields: [
                    { fieldName: 'field10004', fieldValue: '80000', fieldShowName: '本次付款金额' },
                    { fieldName: 'field10005', fieldValue: '含票付款', fieldShowName: '付款类型' },
                    { fieldName: 'field10006', fieldValue: '是', fieldShowName: '是否有合同' },
                    { fieldName: 'field10007', fieldValue: '50000', fieldShowName: '合同金额' },
                    { fieldName: 'field10020', fieldValue: '99101', fieldShowName: '发票附件' },
                  ],
                },
              ],
            },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (u.pathname === '/weaver/weaver.file.FileDownload') {
      return new Response(Buffer.from('%PDF-1.4 invoice-ok'), {
        status: 200,
        headers: { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="invoice.pdf"' },
      });
    }
    if (u.pathname === '/api/hrm/resful/getHrmResource') {
      return new Response(
        JSON.stringify({
          status: true,
          data: [
            { id: '501', workcode: 'shen.mz', loginid: 'shen.mz', lastname: '沈铭泽', departmentname: '总经办', email: 'shen.mz@xinghai.cn' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ status: false, msg: `unexpected ${u.pathname}` }), { status: 404 });
  };

  const { app, db } = createHAFlowApp({ dbPath: ':memory:', fetchImpl: mockFetch });
  const srv = await startServer(app);

  try {
    // Sign in as admin
    const loginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'shen.mz@xinghai.cn', password: DEMO_PASSWORD }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = (await loginRes.json()) as { token: string };
    const authHeaders = { Authorization: `Bearer ${token}`, 'content-type': 'application/json' };

    // 1. Smart connect auto-falls back from hex -> base64 and persists working combo
    const smartRes = await fetch(`${srv.baseUrl}/api/connectors/weaver-oa/smart-connect`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ apiBaseUrl: 'https://oa.wizard-test.example.com', appId: 'WIZARD-APP-01' }),
    });
    assert.equal(smartRes.status, 200);
    const smartData = (await smartRes.json()) as { ok: boolean; chosenRsaEncoding: string; attempts: unknown[] };
    assert.equal(smartData.ok, true);
    assert.equal(smartData.chosenRsaEncoding, 'base64');
    assert.ok(smartData.attempts.length >= 2);

    // 2. Diagnostics honestly flags missing embed whitelist with exact copyable value
    const diagRes = await fetch(`${srv.baseUrl}/api/connectors/weaver-oa/diagnostics`, { headers: authHeaders });
    assert.equal(diagRes.status, 200);
    const diag = (await diagRes.json()) as { checks: Array<{ id: string; status: string; copyValue?: string }> };
    const wlCheck = diag.checks.find((c) => c.id === 'embed_whitelist');
    assert.ok(wlCheck);
    assert.equal(wlCheck.status, 'fail');
    assert.equal(wlCheck.copyValue, 'https://oa.wizard-test.example.com');

    // 3. Auto-match org users applies exact match
    const matchRes = await fetch(`${srv.baseUrl}/api/connectors/weaver-oa/org-users/auto-match`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ applyMatched: true }),
    });
    assert.equal(matchRes.status, 200);
    const matchBody = (await matchRes.json()) as { ok: boolean; appliedCount: number; matched: Array<{ e9UserId: string }> };
    assert.equal(matchBody.ok, true);
    assert.equal(matchBody.appliedCount, 1);
    assert.equal(matchBody.matched[0].e9UserId, '501');

    // 4. Save visual field mapping for workflow 105
    const saveMapRes = await fetch(`${srv.baseUrl}/api/connectors/weaver-oa/field-mappings`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        workflowId: '105',
        workflowName: '费用款项支付',
        formKind: 'expense_payment',
        fieldMap: {
          amount: 'field10004',
          paymentType: 'field10005',
          hasContract: 'field10006',
          contractAmountYuan: 'field10007',
        },
        attachmentFieldIds: ['field10020'],
      }),
    });
    assert.equal(saveMapRes.status, 200);

    // 5. Setup kit returns the single-version thin loader v2.0.0 (no bundled field mappings) and generates IT handoff checklist
    const kitRes = await fetch(`${srv.baseUrl}/api/connectors/weaver-oa/setup-kit?visualPicker=1`, { headers: authHeaders });
    assert.equal(kitRes.status, 200);
    const kit = (await kitRes.json()) as { prefilledSnippet: string; itHandoffText: string; loaderVersion?: string };
    assert.equal(kit.loaderVersion, '2.0.0');
    assert.ok(!kit.prefilledSnippet.includes('field10004'), 'thin loader v2.0.0 must not bundle field mappings');
    assert.ok(kit.prefilledSnippet.includes('haflow:locate-request'));
    assert.ok(kit.itHandoffText.includes('WIZARD-APP-01'));
    assert.ok(kit.itHandoffText.includes('https://oa.wizard-test.example.com'));

    // 6. Embed pre-review auto-enriches from live E9, probes attachment, applies mapping 105, and runs expense payment rules!
    const preRes = await fetch(`${srv.baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        sourceSystem: 'weaver_oa_e9',
        externalId: '777888',
        title: '云服务季度账单付款申请',
      }),
    });
    assert.equal(preRes.status, 200);
    const pre = (await preRes.json()) as {
      autoEnrichedFromE9?: boolean;
      appliedFieldMapping?: { workflowId: string };
      formValidationReport?: { formKind: string; overallStatus: string; findings: Array<{ code: string; status: string }> };
    };
    assert.equal(pre.autoEnrichedFromE9, true);
    assert.equal(pre.appliedFieldMapping?.workflowId, '105');
    assert.equal(pre.formValidationReport?.formKind, 'expense_payment');
    assert.equal(pre.formValidationReport?.overallStatus, 'unverified');
    const capFinding = pre.formValidationReport?.findings.find((f) => f.code === 'PAY_CONTRACT_CAP');
    assert.equal(capFinding?.status, 'unverified', 'missing historicalPaidYuan must fail-closed as unverified instead of defaulting to 0');

    // 7. Offline sandbox preview runs real deterministic rules
    const sbRes = await fetch(`${srv.baseUrl}/api/connectors/weaver-oa/sample-preview`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ scenario: 'expense_over_standard' }),
    });
    assert.equal(sbRes.status, 200);
    const sb = (await sbRes.json()) as { isOfflineSample: boolean; report: { formKind: string; overallStatus: string } };
    assert.equal(sb.isOfflineSample, true);
    assert.equal(sb.report.formKind, 'employee_expense');
    assert.equal(sb.report.overallStatus, 'needs_action');
  } finally {
    if (prevEmbedOrigins === undefined) delete process.env.HAFLOW_EMBED_ALLOWED_ORIGINS;
    else process.env.HAFLOW_EMBED_ALLOWED_ORIGINS = prevEmbedOrigins;
    db.close();
    await srv.close();
  }
});
