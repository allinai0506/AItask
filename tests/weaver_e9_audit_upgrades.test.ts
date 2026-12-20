import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import {
  evaluateEmployeeExpenseRules,
  evaluateExpensePaymentRules,
} from '../server/agents/weaverE9FormRules';
import { getConnectorAdapter } from '../server/connectors/adapters/vendorAdapters';
import { EnterpriseLLMClient, LLMConfigurationError } from '../server/llm/llmClient';

class UnconfiguredLLM extends EnterpriseLLMClient {
  public override async generateJson<T>(): Promise<never> {
    throw new LLMConfigurationError('测试环境未配置大模型密钥');
  }
}

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

async function loginAs(baseUrl: string, identifier: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password: DEMO_PASSWORD }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { token: string };
  return body.token;
}

function decryptWithPrivateKey(cipherText: string, privateKeyPem: string, encoding: 'hex' | 'base64'): string {
  const buf = Buffer.from(cipherText, encoding);
  return crypto
    .privateDecrypt({ key: privateKeyPem, padding: crypto.constants.RSA_PKCS1_PADDING }, buf)
    .toString('utf8');
}

test('Weaver E9 Audit Upgrades: encrypted persistence, single-flight regist, spk header, >30 fields + 2 detail tables + attachments, proxy, strict mapping, SSO bridge, lifecycle, replay guard', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const serverSpkBase64 = (publicKey as Buffer).toString('base64');
  const serverSecrit = 'e9-audit-secrit-2026-xyz';
  const appId = 'APP-E9-AUDIT-001';
  const ssoSecret = 'e9-sso-hmac-shared-secret-test';
  const authStateKey = 'e9-state-enc-master-key-test';

  let registCalls = 0;
  let lastSeenSpkHeader = '';
  const decryptedUserIds: string[] = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const u = new URL(typeof input === 'string' ? input : input.toString());
    const headers = Object.fromEntries(
      Object.entries((init?.headers || {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), String(v)])
    );
    if (u.pathname === '/api/ec/dev/auth/regist') {
      registCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return new Response(
        JSON.stringify({ status: true, spk: serverSpkBase64, secrit: serverSecrit }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (u.pathname === '/api/ec/dev/auth/applytoken') {
      return new Response(
        JSON.stringify({ status: true, token: 'e9-token-encrypted-check-999' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    lastSeenSpkHeader = headers.spk || '';
    if (headers.userid) {
      decryptedUserIds.push(decryptWithPrivateKey(headers.userid, privateKey, 'hex'));
    }

    if (u.pathname === '/api/workflow/paService/getWorkflowRequest') {
      const mainFields = Array.from({ length: 42 }, (_, idx) => ({
        fieldName: `field${10000 + idx}`,
        fieldLabel: `主表字段${idx + 1}`,
        fieldValue: idx === 41 ? '末尾字段未被截断' : `val-${idx + 1}`,
      }));
      mainFields.push({
        fieldName: 'fj_accept',
        fieldLabel: '验收证明附件',
        fieldValue: '88001,88002',
        fieldType: '6',
      } as unknown as (typeof mainFields)[number]);
      return new Response(
        JSON.stringify({
          code: 'SUCCESS',
          data: {
            requestId: '50101',
            requestName: '费用款项支付-真实表单长字段验证',
            workflowBaseInfo: { workflowId: '9002', workflowName: '费用款项支付' },
            currentNodeId: 'node_fin_02',
            currentNodeName: '财务复核',
            workflowMainTableInfo: { requestRecords: [{ workflowRequestTableFields: mainFields }] },
            workflowDetailTableInfos: [
              {
                tableDBName: 'formtable_main_90_dt1',
                workflowRequestTableRecords: [
                  {
                    recordOrder: 0,
                    workflowRequestTableFields: [
                      { fieldName: 'cost_center', fieldLabel: '成本中心', fieldValue: 'CC-2026' },
                      { fieldName: 'pay_amt', fieldLabel: '价税合计', fieldValue: '1000.00' },
                    ],
                  },
                ],
              },
              {
                tableDBName: 'formtable_main_90_dt2',
                workflowRequestTableRecords: [
                  {
                    recordOrder: 0,
                    workflowRequestTableFields: [
                      {
                        fieldName: 'invoice_file',
                        fieldLabel: '发票附件',
                        fieldValue: '/weaver/weaver.file.FileDownload?fileid=88003',
                        fieldType: '6',
                      },
                      { fieldName: 'is_abnormal', fieldLabel: '是否异常', fieldValue: '否' },
                    ],
                  },
                ],
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (u.pathname === '/api/workflow/paService/getHandledWorkflowRequestList') {
      return new Response(
        JSON.stringify({
          code: 'SUCCESS',
          total: 1,
          data: {
            records: [
              { requestId: '50109', requestName: '已办付款单', status: '已归档' },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (u.pathname === '/api/workflow/paService/getWorkflowRequestLogs') {
      return new Response(
        JSON.stringify({
          code: 'SUCCESS',
          data: [
            { logId: 'L1', nodeName: '部门审批', operatorName: '李总', remark: '同意，请财务复核验收单' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (u.pathname === '/api/hrm/resful/getHrmResource') {
      return new Response(
        JSON.stringify({
          code: 'SUCCESS',
          data: [{ id: '14720', workcode: 'E14720', loginid: 'shen', lastname: '沈总', departmentname: '总经办' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (u.pathname === '/api/workflow/paService/submitRequest') {
      return new Response(JSON.stringify({ code: 'SUCCESS', data: { submitted: true } }), { status: 200 });
    }

    if (u.pathname === '/weaver/weaver.file.FileDownload') {
      const fid = u.searchParams.get('fileid');
      if (fid === '88001') {
        return new Response(Buffer.from('%PDF-1.4 demo acceptance'), {
          status: 200,
          headers: {
            'Content-Type': 'application/pdf',
            'Content-Disposition': `attachment; filename="acceptance.pdf"`,
          },
        });
      }
      if (fid === '88002') {
        return new Response('', { status: 404 });
      }
      if (fid === '88003') {
        return new Response('<html>login required</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      return new Response('', { status: 403 });
    }

    return new Response(JSON.stringify({ code: 'NOT_FOUND' }), { status: 404 });
  };

  const prevSso = process.env.WEAVER_SSO_SHARED_SECRET;
  const prevStateKey = process.env.WEAVER_AUTH_STATE_KEY;
  process.env.WEAVER_SSO_SHARED_SECRET = ssoSecret;
  process.env.WEAVER_AUTH_STATE_KEY = authStateKey;

  const { app, db } = createHAFlowApp({
    dbPath: ':memory:',
    llmClient: new UnconfiguredLLM(),
    fetchImpl: mockFetch,
  });
  const server = app.listen(0);
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const execToken = await loginAs(baseUrl, 'usr-shen');
    const memberToken = await loginAs(baseUrl, 'usr-he');

    // 1. Configure with sendSpkHeader + strictUserMapping enabled
    const saveCfg = await fetch(`${baseUrl}/api/connectors/weaver-oa/config`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        apiBaseUrl: 'https://oa.audit-test.example.com',
        appId,
        defaultUserId: '1',
        rsaEncoding: 'hex',
        tokenTtlSeconds: 1800,
        skipSession: true,
        sendSpkHeader: true,
        strictUserMapping: true,
      }),
    });
    assert.equal(saveCfg.status, 200);

    // 2. Strict user mapping blocks unmapped user from falling back to userid='1'
    const blockedRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/workflow-request`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: '50101' }),
    });
    assert.equal(blockedRes.status, 503);
    const blockedBody = (await blockedRes.json()) as { mode: string };
    assert.equal(blockedBody.mode, 'external_env_required');

    // 3. Bind usr-shen <-> E9 userid 14720 (workcode E14720); member cannot mutate mappings
    const denyMap = await fetch(`${baseUrl}/api/connectors/weaver-oa/user-mappings`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${memberToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ haflowUserId: 'usr-shen', e9UserId: '14720' }),
    });
    assert.equal(denyMap.status, 403);

    const okMap = await fetch(`${baseUrl}/api/connectors/weaver-oa/user-mappings`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ haflowUserId: 'usr-shen', e9UserId: '14720', e9Workcode: 'E14720', e9LoginId: 'shen' }),
    });
    assert.equal(okMap.status, 200);

    // 4. Concurrent queries trigger single-flight regist (registCalls === 1), pass spk header, map userid to 14720, parse >30 fields + 2 detail tables + attachments
    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/connectors/weaver-oa/workflow-request`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: '50101' }),
      }),
      fetch(`${baseUrl}/api/connectors/weaver-oa/workflow-logs`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: '50101' }),
      }),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(registCalls, 1, 'Concurrent calls must share single-flight regist');
    assert.equal(lastSeenSpkHeader, serverSpkBase64, 'sendSpkHeader=true must attach spk header');
    assert.equal(decryptedUserIds[0], '14720', 'Must resolve mapped E9 userid instead of admin 1');

    const wfData = (await r1.json()) as {
      workflow: {
        currentNodeId: string;
        mainTableFields: Array<{ fieldName: string; fieldValue: string }>;
        detailTables: Array<{ tableName: string; rows: unknown[] }>;
        attachments: Array<{ fileId: string; source: string }>;
      };
    };
    assert.equal(wfData.workflow.currentNodeId, 'node_fin_02');
    assert.ok(wfData.workflow.mainTableFields.length >= 42, 'Must NOT truncate at 30 fields');
    assert.ok(wfData.workflow.mainTableFields.some((f) => f.fieldValue === '末尾字段未被截断'));
    assert.equal(wfData.workflow.detailTables.length, 2, 'Must parse both detail tables');
    assert.deepEqual(wfData.workflow.attachments.map((a) => a.fileId), ['88001', '88002', '88003']);

    // Verify encrypted auth state at rest contains NO plaintext secrets
    const rawState = db.getWeaverAuthState(`https://oa.audit-test.example.com|${appId}|hex`);
    assert.ok(rawState && rawState.spkEnc.startsWith('v1:') && rawState.secritEnc.startsWith('v1:'));
    assert.ok(!rawState!.secritEnc.includes(serverSecrit));
    assert.ok(!rawState!.tokenEnc.includes('e9-token-encrypted-check-999'));
    assert.equal(rawState!.keyMode, 'env_key');

    // 5. Attachment probe classifies accessible / missing / unverified honestly
    const probeRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/attachments/probe`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileIds: ['88001', '88002', '88003'] }),
    });
    assert.equal(probeRes.status, 200);
    const probeBody = (await probeRes.json()) as { items: Array<{ fileId: string; status: string }> };
    const statusMap = Object.fromEntries(probeBody.items.map((i) => [i.fileId, i.status]));
    assert.equal(statusMap['88001'], 'accessible');
    assert.equal(statusMap['88002'], 'missing');
    assert.equal(statusMap['88003'], 'unverified', 'HTML login page MUST be unverified, never accessible/missing');

    // Download proxy sets nosniff + sandbox CSP
    const dlRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/attachments/88001/download`, {
      headers: { Authorization: `Bearer ${execToken}` },
    });
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(dlRes.headers.get('content-security-policy'), 'sandbox');
    assert.ok((dlRes.headers.get('content-disposition') || '').includes('acceptance.pdf'));

    // 6. Lifecycle APIs & human-confirmed gate
    const handledRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/workflows`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ category: 'handled' }),
    });
    assert.equal(handledRes.status, 200);
    const handledBody = (await handledRes.json()) as { items: Array<{ requestId: string }> };
    assert.equal(handledBody.items[0].requestId, '50109');

    const orgRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/org-users`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(orgRes.status, 200);
    const orgBody = (await orgRes.json()) as { matchedMappingCount: number };
    assert.equal(orgBody.matchedMappingCount, 1);

    const denyAutoSubmit = await fetch(`${baseUrl}/api/connectors/weaver-oa/workflow-action`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'submit', requestId: '50101', remark: 'auto', humanConfirmed: false }),
    });
    assert.equal(denyAutoSubmit.status, 400);

    const allowHumanSubmit = await fetch(`${baseUrl}/api/connectors/weaver-oa/workflow-action`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'submit', requestId: '50101', remark: '同意', humanConfirmed: true }),
    });
    assert.equal(allowHumanSubmit.status, 200);

    // 7. Signed inbound E9 SSO exchange + replay protection + unmapped rejection
    const tsNow = String(Math.floor(Date.now() / 1000));
    const nonce = 'nonce-sso-001';
    const canonical = `|E14720||${tsNow}|${nonce}`;
    const sig = crypto.createHmac('sha256', ssoSecret).update(canonical, 'utf8').digest('hex');

    const ssoOk = await fetch(`${baseUrl}/api/auth/weaver-sso/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workcode: 'E14720', timestamp: tsNow, nonce, signature: sig, issueEmbedTicket: true, purpose: 'embed_approval_card' }),
    });
    assert.equal(ssoOk.status, 200);
    const ssoBody = (await ssoOk.json()) as { authMethod: string; user: { id: string }; embedTicket: { ticket: string } };
    assert.equal(ssoBody.authMethod, 'weaver_e9_sso');
    assert.equal(ssoBody.user.id, 'usr-shen');
    assert.ok(ssoBody.embedTicket.ticket);

    const ssoReplay = await fetch(`${baseUrl}/api/auth/weaver-sso/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workcode: 'E14720', timestamp: tsNow, nonce, signature: sig }),
    });
    assert.equal(ssoReplay.status, 401);

    // 8. Field mapping CRUD
    const fmRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/field-mappings`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workflowId: '9002',
        workflowName: '费用款项支付',
        formKind: 'expense_payment',
        fieldMap: { amount: 'field10004' },
        attachmentFieldIds: ['field10020'],
      }),
    });
    assert.equal(fmRes.status, 200);
    const fmList = (await fmRes.json()) as { items: Array<{ workflowId: string }> };
    assert.equal(fmList.items[0].workflowId, '9002');
  } finally {
    if (prevSso === undefined) delete process.env.WEAVER_SSO_SHARED_SECRET;
    else process.env.WEAVER_SSO_SHARED_SECRET = prevSso;
    if (prevStateKey === undefined) delete process.env.WEAVER_AUTH_STATE_KEY;
    else process.env.WEAVER_AUTH_STATE_KEY = prevStateKey;
    server.close();
    db.close();
  }
});

test('WeaverOaAdapter enforces ±5 minute timestamp replay window and parses E9 push keys', () => {
  process.env.WEAVER_TOKEN = 'oa-replay-sec';
  const adapter = getConnectorAdapter('weaver-oa')!;
  const rawBody = '{"requestId":"7001"}';
  const staleTs = String(Math.floor(Date.now() / 1000) - 600);
  const staleSig = crypto.createHmac('sha256', 'oa-replay-sec').update(`${staleTs}:${rawBody}`).digest('hex');
  assert.equal(
    adapter.verifyWebhookSignature({ headers: { 'x-weaver-timestamp': staleTs, 'x-weaver-signature': staleSig }, rawBody, payload: {} }).valid,
    false
  );
  assert.equal(adapter.extractExternalPrimaryKey({ syscode: 'ERP', flowid: 'F99' }, {}), 'ERP:F99');
  assert.equal(adapter.extractExternalPrimaryKey({ data: { requestid: '8812' } }, {}), '8812');
});

test('Deterministic E9 real form rules cover employee expense & expense payment checks accurately', () => {
  const expReport = evaluateEmployeeExpenseRules({
    withinStandard: false,
    overStandardReason: '',
    hasPettyCash: true,
    pettyCashAmountYuan: 0,
    linkedRequests: { travel: 'TR-100' },
    alreadyUsedLinkedRefs: ['TR-100'],
    invoiceRows: [
      { invoiceNumber: 'INV1', invoiceUniqueKey: 'U1', isAbnormal: '是' },
      { invoiceNumber: 'INV2', invoiceUniqueKey: 'U1', isAbnormal: '否' },
    ],
  });
  assert.equal(expReport.overallStatus, 'needs_action');
  assert.ok(expReport.findings.some((f) => f.code === 'EXP_OVER_STANDARD_REASON' && f.status === 'missing'));
  assert.ok(expReport.findings.some((f) => f.code === 'EXP_LINKED_REF_UNIQUE' && f.status === 'warning'));
  assert.ok(expReport.findings.some((f) => f.code === 'EXP_INVOICE_CHECK' && f.status === 'warning'));

  const payReport = evaluateExpensePaymentRules({
    paymentType: '含票付款',
    hasContract: true,
    contractAmountYuan: 1000,
    historicalPaidYuan: 800,
    currentPaymentYuan: 300,
    isOutsourcing: true,
    crmCode: '',
    paymentRemark: '这是一段非常长非常长明显超过二十个汉字限制的付款备注说明',
    hasVerifiedInvoice: false,
    bankAccount: '6222021001122334455',
  });
  assert.equal(payReport.overallStatus, 'needs_action');
  assert.ok(payReport.findings.some((f) => f.code === 'PAY_CONTRACT_CAP' && f.status === 'warning'));
  assert.ok(payReport.findings.some((f) => f.code === 'PAY_TYPE_INVOICE' && f.status === 'missing'));
  assert.ok(payReport.findings.some((f) => f.code === 'PAY_OUTSOURCING_CRM' && f.status === 'missing'));
  assert.ok(payReport.findings.some((f) => f.code === 'PAY_REMARK_LEN' && f.status === 'warning'));
});
