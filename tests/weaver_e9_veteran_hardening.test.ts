import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import {
  generateItHandoffGuide,
  generatePrefilledEcodeSnippet,
  parseImportedFieldScan,
  parseImportedUserMappingRows,
} from '../server/connectors/weaverE9SetupAssistant';

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

async function withServer(
  options: { fetchImpl?: typeof fetch },
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const ctx = createHAFlowApp({
    dbPath: ':memory:',
    fetchImpl: options.fetchImpl,
  });
  const server = http.createServer(ctx.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.db.close();
  }
}

async function loginAsAdmin(baseUrl: string): Promise<string> {
  const resp = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: 'shen.mz@xinghai.cn', password: DEMO_PASSWORD }),
  });
  assert.equal(resp.status, 200, `login failed with ${resp.status}`);
  const data = (await resp.json()) as { token: string };
  return data.token;
}

test('WeaverOaService.probeAttachments falls back from HEAD 405 to GET Range bytes=0-0 and stays fail-closed on HTML/302', async () => {
  const prevHosts = process.env.WEAVER_OA_ALLOWED_HOSTS;
  const prevUrl = process.env.WEAVER_OA_API_BASE_URL;
  const prevAppId = process.env.WEAVER_OA_APP_ID;
  process.env.WEAVER_OA_ALLOWED_HOSTS = 'oa.example.test';
  process.env.WEAVER_OA_API_BASE_URL = 'https://oa.example.test';
  process.env.WEAVER_OA_APP_ID = 'test-appid-001';

  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 1024,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  });
  const spkB64 = publicKey.toString('base64');
  const seenMethods: string[] = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    seenMethods.push(`${method} ${url}`);

    if (url.includes('/api/ec/dev/auth/regist')) {
      return new Response(JSON.stringify({ code: 0, spk: spkB64, secrit: 'unit-test-secret' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/ec/dev/auth/applytoken')) {
      return new Response(JSON.stringify({ code: 0, token: 'unit-test-token' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('fileid=101')) {
      if (method === 'HEAD') return new Response(null, { status: 405 });
      const range = new Headers(init?.headers).get('Range');
      assert.equal(range, 'bytes=0-0');
      return new Response('a', {
        status: 206,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Range': 'bytes 0-0/12345',
          'Content-Disposition': 'attachment; filename="acceptance.pdf"',
        },
      });
    }
    if (url.includes('fileid=102')) {
      if (method === 'HEAD') return new Response(null, { status: 501 });
      return new Response('<html>login</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    if (url.includes('fileid=103')) {
      if (method === 'HEAD') return new Response(null, { status: 405 });
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://oa.example.test/login/Login.jsp' },
      });
    }
    return new Response(null, { status: 404 });
  };

  // Suppress unused warning for privateKey generated to form a valid SPKI key pair
  assert.ok(privateKey.length > 0);

  try {
    await withServer({ fetchImpl: mockFetch }, async (baseUrl) => {
      const token = await loginAsAdmin(baseUrl);
      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      };
      const saveCfg = await fetch(`${baseUrl}/api/connectors/weaver-oa/config`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          enabled: true,
          apiBaseUrl: 'https://oa.example.test',
          appId: 'test-appid-001',
          defaultUserId: '1',
          rsaEncoding: 'hex',
          tokenTtlSeconds: 1800,
          skipSession: true,
          sendSpkHeader: false,
          strictUserMapping: false,
        }),
      });
      assert.equal(saveCfg.status, 200);

      const mapUser = await fetch(`${baseUrl}/api/connectors/weaver-oa/user-mappings`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          haflowUserId: 'usr-shen',
          e9UserId: '501',
          e9Workcode: 'shen.mz',
          e9UserName: '沈铭泽',
          active: true,
        }),
      });
      assert.equal(mapUser.status, 200);

      const probeRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/attachments/probe`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ fileIds: ['101', '102', '103'] }),
      });
      assert.equal(probeRes.status, 200);
      const res = (await probeRes.json()) as {
        ok: boolean;
        items: Array<{ fileId: string; status: string; probeMethod?: string; contentLength?: number }>;
      };
      assert.equal(res.ok, true);
      const byId = new Map(res.items.map((it) => [it.fileId, it]));

      assert.equal(byId.get('101')?.status, 'accessible');
      assert.equal(byId.get('101')?.probeMethod, 'GET_RANGE');
      assert.equal(byId.get('101')?.contentLength, 12345);

      assert.equal(byId.get('102')?.status, 'unverified');
      assert.equal(byId.get('102')?.probeMethod, 'GET_RANGE');

      assert.equal(byId.get('103')?.status, 'unverified');
      assert.equal(byId.get('103')?.probeMethod, 'GET_RANGE');
      assert.ok(seenMethods.some((m) => m.startsWith('GET ') && m.includes('f_weaver_belongto_userid=501')));
    });
  } finally {
    if (prevHosts === undefined) delete process.env.WEAVER_OA_ALLOWED_HOSTS;
    else process.env.WEAVER_OA_ALLOWED_HOSTS = prevHosts;
    if (prevUrl === undefined) delete process.env.WEAVER_OA_API_BASE_URL;
    else process.env.WEAVER_OA_API_BASE_URL = prevUrl;
    if (prevAppId === undefined) delete process.env.WEAVER_OA_APP_ID;
    else process.env.WEAVER_OA_APP_ID = prevAppId;
  }
});

test('E9 field-mapping formId fallback, clone-to-new-version, and batch JSON/CSV scan import work end-to-end', async () => {
  await withServer({}, async (baseUrl) => {
    const token = await loginAsAdmin(baseUrl);
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    };

    // 1. Save mapping with formId & isBill
    const saveRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/field-mappings`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        workflowId: '105',
        workflowName: '费用款项支付 V1',
        formId: '-42',
        isBill: '1',
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        attachmentFieldIds: ['field10020'],
        fieldMap: {
          amount: 'field10004',
          paymentType: 'field10005',
          hasContract: 'field10006',
          contractAmountYuan: 'field10007',
          paymentRemark: 'field10009',
        },
      }),
    });
    assert.equal(saveRes.status, 200);
    const saveData = (await saveRes.json()) as { item: { formId?: string; isBill?: string } };
    assert.equal(saveData.item.formId, '-42');
    assert.equal(saveData.item.isBill, '1');

    // 2a. Default runtime request for unmapped workflowId=999 MUST NOT silently apply formId=-42 fallback;
    //     it returns reuseRecommendation only (fail-closed).
    const defaultPreRes = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        sourceSystem: 'weaver_oa_e9',
        externalId: '88001',
        processId: '999',
        formId: '-42',
        isBill: '1',
        title: '供应商季度付款申请',
        autoEnrichFromE9: false,
        formFields: {
          field10004: '12000',
          field10005: '含票付款',
          field10006: '是',
          field10007: '10000',
          field10009: '这是一个特意写得很长很长很长超过二十个字的银企直联付款备注用于触发提醒',
        },
      }),
    });
    assert.equal(defaultPreRes.status, 200);
    const defaultPreData = (await defaultPreRes.json()) as {
      bindingMode?: string;
      appliedFieldMapping?: { workflowId: string };
      reuseRecommendation?: { sourceWorkflowId: string; formId: string };
    };
    assert.equal(defaultPreData.appliedFieldMapping, undefined, 'default must NOT silently apply formId fallback');
    assert.equal(defaultPreData.bindingMode, 'unconfigured');
    assert.equal(defaultPreData.reuseRecommendation?.sourceWorkflowId, '105');

    // 2b. Explicit legacyMode=true opts into legacy_form_fallback transparently
    const preRes = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        sourceSystem: 'weaver_oa_e9',
        externalId: '88001',
        processId: '999',
        formId: '-42',
        isBill: '1',
        legacyMode: true,
        title: '供应商季度付款申请',
        autoEnrichFromE9: false,
        formFields: {
          field10004: '12000',
          field10005: '含票付款',
          field10006: '是',
          field10007: '10000',
          field10009: '这是一个特意写得很长很长很长超过二十个字的银企直联付款备注用于触发提醒',
        },
      }),
    });
    assert.equal(preRes.status, 200);
    const preData = (await preRes.json()) as {
      bindingMode?: string;
      appliedFieldMapping?: { workflowId: string; matchedBy?: string; formId?: string };
      formValidationReport?: { formKind: string; findings: Array<{ code: string; status: string }> };
    };
    assert.equal(preData.bindingMode, 'legacy_form_fallback');
    assert.equal(preData.appliedFieldMapping?.workflowId, '105');
    assert.equal(preData.appliedFieldMapping?.matchedBy, 'form_id_fallback');
    assert.equal(preData.formValidationReport?.formKind, 'expense_payment');
    assert.ok(
      preData.formValidationReport?.findings.some((f) => f.status === 'warning' || f.status === 'missing'),
      'expected form validation finding triggered via explicit legacyMode formId fallback'
    );

    // 3. One-click clone to new workflow version
    const cloneRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/field-mappings/clone`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        sourceWorkflowId: '105',
        targetWorkflowId: '106',
        targetWorkflowName: '费用款项支付 V2',
      }),
    });
    assert.equal(cloneRes.status, 200);
    const cloneData = (await cloneRes.json()) as {
      item: {
        workflowId: string;
        clonedFromWorkflowId?: string;
        formId?: string;
        fieldMap: Record<string, string>;
      };
    };
    assert.equal(cloneData.item.workflowId, '106');
    assert.equal(cloneData.item.clonedFromWorkflowId, '105');
    assert.equal(cloneData.item.formId, '-42');
    assert.equal(cloneData.item.fieldMap.amount, 'field10004');

    // 4. Import scanned JSON skipping sensitive fields
    const importJsonRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/field-mappings/import`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        formKind: 'expense_payment',
        rawInput: JSON.stringify([
          { fieldName: 'field10004', fieldLabel: '本次付款金额' },
          { fieldName: 'field10006', fieldLabel: '是否有合同' },
          { fieldName: 'user_password', fieldLabel: '登录密码' },
          { fieldName: 'ukey_pin', fieldLabel: 'UKey口令' },
        ]),
      }),
    });
    assert.equal(importJsonRes.status, 200);
    const importJsonData = (await importJsonRes.json()) as {
      fields: Array<{ fieldName: string }>;
      suggestions: Record<string, string>;
    };
    assert.equal(importJsonData.fields.length, 2);
    assert.equal(importJsonData.suggestions.amount, 'field10004');
    assert.equal(importJsonData.suggestions.hasContract, 'field10006');

    // 5. Import CSV with BOM & Chinese header via pure helper
    const csvFields = parseImportedFieldScan('\uFEFF字段编号,字段名称\nfield20001,报销金额\nsecret_token,接口令牌\nfield20002,超标原因');
    assert.deepEqual(
      csvFields.map((f) => f.fieldName),
      ['field20001', 'field20002']
    );

    // 6. Setup kit now outputs the single-version thin loader v2.0.0 (no bundled mappings, graylist, rules, or full-DOM scan)
    const kitRes = await fetch(
      `${baseUrl}/api/connectors/weaver-oa/setup-kit?visualPicker=1&mobileAdaptive=1&grayWorkflowIds=105,106&grayUserIds=1,88&ssoProviderUrl=/custom/haflow/embed-ticket-bridge.jsp`,
      { headers: authHeaders }
    );
    assert.equal(kitRes.status, 200);
    const kitData = (await kitRes.json()) as {
      prefilledSnippet: string;
      loaderVersion?: string;
      protocolVersion?: string;
      grayWorkflowIds?: string[];
      grayUserIds?: string[];
    };
    assert.equal(kitData.loaderVersion, '2.0.0');
    assert.equal(kitData.protocolVersion, '2.0');
    assert.deepEqual(kitData.grayWorkflowIds, ['105', '106']);
    assert.deepEqual(kitData.grayUserIds, ['1', '88']);
    assert.ok(kitData.prefilledSnippet.includes('2.0.0'));
    assert.ok(kitData.prefilledSnippet.includes('haflow:locate-request'));
    assert.ok(kitData.prefilledSnippet.includes('/custom/haflow/embed-ticket-bridge.jsp'));
    assert.ok(!kitData.prefilledSnippet.includes('扫描全表字段'), 'thin loader must not include full-DOM field scan');
    assert.ok(!kitData.prefilledSnippet.includes('extractDetailRows'), 'thin loader must not bundle legacy detail extraction');
    assert.ok(!kitData.prefilledSnippet.includes('grayWorkflowIds'), 'thin loader must not bundle graylist');
  });
});

test('generatePrefilledEcodeSnippet safely escapes untrusted script-breaking strings', () => {
  const snippet = generatePrefilledEcodeSnippet({
    haflowOrigin: 'https://haflow.example.com',
    fieldMappings: [
      {
        workflowId: '201',
        workflowName: '</script><img src=x onerror=alert(1)>',
        processCode: 'P201',
        formKind: 'generic',
        fieldMap: { title: 'field1' },
        detailTables: { items: 'detail_1' },
        attachmentFieldIds: ['field9'],
        remarkFieldId: 'remark',
        formId: '-99',
        updatedBy: 'admin',
        updatedAt: '2026-12-20T00:00:00Z',
      },
    ],
    visualPickerEnabled: true,
    grayWorkflowIds: ['201'],
    grayUserIds: ['1'],
    mobileAdaptive: true,
    ssoProviderUrl: 'javascript:alert(1)',
  });
  assert.ok(!snippet.includes('</script>'));
  assert.ok(!snippet.includes('javascript:alert(1)'));
  assert.ok(!snippet.includes('field1'), 'thin loader must not embed field mappings');
  assert.ok(!snippet.includes('"-99"'), 'thin loader must not embed formId mappings');
  assert.ok(snippet.includes('2.0.0'));
});

test('getWorkflowRequest parses formid/isbill and triggers embed-pre-review form_id_fallback automatically', async () => {
  const prevHosts = process.env.WEAVER_OA_ALLOWED_HOSTS;
  process.env.WEAVER_OA_ALLOWED_HOSTS = 'oa.example.test';
  const { publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 1024,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  });
  const spkB64 = publicKey.toString('base64');

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('/api/ec/dev/auth/regist')) {
      return new Response(JSON.stringify({ code: 0, spk: spkB64, secrit: 'unit-test-secret' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/ec/dev/auth/applytoken')) {
      return new Response(JSON.stringify({ code: 0, token: 'unit-test-token' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/workflow/paService/getWorkflowRequest')) {
      return new Response(
        JSON.stringify({
          code: 'SUCCESS',
          data: {
            requestId: '99123',
            requestName: '自动补全跨版本付款单',
            workflowBaseInfo: {
              workflowId: '777',
              workflowName: '费用款项支付 V3',
              formid: '-42',
              isbill: '1',
            },
            workflowMainTableInfo: {
              requestRecords: [
                {
                  workflowRequestTableFields: [
                    { fieldName: 'field10005', fieldValue: '含票付款', fieldShowName: '含票付款' },
                    { fieldName: 'field10006', fieldValue: '1', fieldShowName: '是' },
                    { fieldName: 'field10007', fieldValue: '10000' },
                    { fieldName: 'field10004', fieldValue: '12000' },
                  ],
                },
              ],
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(null, { status: 404 });
  };

  try {
    await withServer({ fetchImpl: mockFetch }, async (baseUrl) => {
      const token = await loginAsAdmin(baseUrl);
      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      };
      await fetch(`${baseUrl}/api/connectors/weaver-oa/config`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          enabled: true,
          apiBaseUrl: 'https://oa.example.test',
          appId: 'test-appid-002',
          defaultUserId: '1',
          rsaEncoding: 'hex',
          tokenTtlSeconds: 1800,
          skipSession: true,
          sendSpkHeader: false,
          strictUserMapping: false,
        }),
      });
      await fetch(`${baseUrl}/api/connectors/weaver-oa/field-mappings`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          workflowId: '105',
          workflowName: '费用款项支付 V1',
          formId: '-42',
          isBill: '1',
          formKind: 'expense_payment',
          remarkFieldId: 'remark',
          fieldMap: {
            amount: 'field10004',
            paymentType: 'field10005',
            hasContract: 'field10006',
            contractAmountYuan: 'field10007',
          },
        }),
      });

      const mapUserRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/user-mappings`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          haflowUserId: 'usr-shen',
          e9UserId: '501',
          e9Workcode: 'shen.mz',
          e9UserName: '沈铭泽',
          active: true,
        }),
      });
      assert.equal(mapUserRes.status, 200);

      const detailRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/workflow-request`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ requestId: '99123' }),
      });
      assert.equal(detailRes.status, 200);
      const detailData = (await detailRes.json()) as { workflow?: { formId?: string; isBill?: string } };
      assert.equal(detailData.workflow?.formId, '-42');
      assert.equal(detailData.workflow?.isBill, '1');

      // Default mode MUST NOT silently apply formId fallback; instead returns reuseRecommendation
      const defaultPreRes = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          sourceSystem: 'weaver_oa_e9',
          externalId: '99123',
          title: '自动补全跨版本付款单',
        }),
      });
      assert.equal(defaultPreRes.status, 200);
      const defaultPreData = (await defaultPreRes.json()) as {
        autoEnrichedFromE9?: boolean;
        appliedFieldMapping?: { workflowId: string; matchedBy?: string; formId?: string } | null;
        reuseRecommendation?: { sourceWorkflowId?: string; formId?: string } | null;
      };
      assert.equal(defaultPreData.autoEnrichedFromE9, true);
      assert.equal(defaultPreData.appliedFieldMapping ?? null, null, 'default mode must not silently fall back by formId');
      assert.equal(defaultPreData.reuseRecommendation?.sourceWorkflowId, '105');

      // Explicit legacyMode: true preserves backward-compatible form_id_fallback
      const preRes = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          sourceSystem: 'weaver_oa_e9',
          externalId: '99123',
          title: '自动补全跨版本付款单',
          legacyMode: true,
        }),
      });
      assert.equal(preRes.status, 200);
      const preData = (await preRes.json()) as {
        autoEnrichedFromE9?: boolean;
        appliedFieldMapping?: { workflowId: string; matchedBy?: string; formId?: string };
        formValidationReport?: { formKind: string };
      };
      assert.equal(preData.autoEnrichedFromE9, true);
      assert.equal(preData.appliedFieldMapping?.workflowId, '105');
      assert.equal(preData.appliedFieldMapping?.matchedBy, 'form_id_fallback');
      assert.equal(preData.appliedFieldMapping?.formId, '-42');
      assert.equal(preData.formValidationReport?.formKind, 'expense_payment');
    });
  } finally {
    if (prevHosts === undefined) delete process.env.WEAVER_OA_ALLOWED_HOSTS;
    else process.env.WEAVER_OA_ALLOWED_HOSTS = prevHosts;
  }
});

test('E9 paService form/json body switching, CSV/Excel user mapping import fallback, and IT handoff guide updates', async () => {
  const prevHosts = process.env.WEAVER_OA_ALLOWED_HOSTS;
  process.env.WEAVER_OA_ALLOWED_HOSTS = '127.0.0.1,localhost';
  const { publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  });
  const serverSpk = (publicKey as Buffer).toString('base64');
  const observedPaRequests: Array<{ path: string; contentType: string; body: string }> = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = (init?.headers || {}) as Record<string, string>;
    const bodyText = typeof init?.body === 'string' ? init.body : '';
    if (url.endsWith('/api/ec/dev/auth/regist')) {
      return new Response(JSON.stringify({ status: true, spk: serverSpk, secrit: 'demo-secrit-123' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/api/ec/dev/auth/applytoken')) {
      return new Response(JSON.stringify({ status: true, token: 'tok-abc' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/workflow/paService/')) {
      const parsedUrl = new URL(url);
      observedPaRequests.push({
        path: parsedUrl.pathname,
        contentType: String(headers['Content-Type'] || headers['content-type'] || ''),
        body: bodyText,
      });
      return new Response(JSON.stringify({ status: true, totalSize: 0, data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/hrm/resful/getHrmResource')) {
      return new Response('Not Found', { status: 404 });
    }
    return new Response(JSON.stringify({ status: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    await withServer({ fetchImpl: mockFetch }, async (baseUrl) => {
      const token = await loginAsAdmin(baseUrl);
      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      };

      // 1. Default mode is form-urlencoded
      const cfgSave1 = await fetch(`${baseUrl}/api/connectors/weaver-oa/config`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          enabled: true,
          apiBaseUrl: 'https://oa.example.test',
          appId: 'APP-FMT-TEST',
          defaultUserId: '1',
          rsaEncoding: 'hex',
          paServiceBodyFormat: 'form',
        }),
      });
      assert.equal(cfgSave1.status, 200);
      const pull1 = await fetch(`${baseUrl}/api/connectors/weaver-oa/pull-todos`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ pageNo: 2, pageSize: 5, workflowId: '105' }),
      });
      assert.equal(pull1.status, 200);
      assert.ok(observedPaRequests[0]?.contentType.includes('application/x-www-form-urlencoded'));
      assert.ok(observedPaRequests[0]?.body.includes('pageNo=2'));

      // 2. Switch to application/json and verify JSON payload encoding
      const cfgSave2 = await fetch(`${baseUrl}/api/connectors/weaver-oa/config`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ paServiceBodyFormat: 'json' }),
      });
      assert.equal(cfgSave2.status, 200);
      const cfgData2 = (await cfgSave2.json()) as { config: { paServiceBodyFormat?: string } };
      assert.equal(cfgData2.config.paServiceBodyFormat, 'json');

      const pull2 = await fetch(`${baseUrl}/api/connectors/weaver-oa/pull-todos`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ pageNo: 3, pageSize: 7, workflowId: '205' }),
      });
      assert.equal(pull2.status, 200);
      const req2 = observedPaRequests[1];
      assert.ok(req2?.contentType.includes('application/json'));
      const parsedBody2 = JSON.parse(req2.body) as { pageNo: number; pageSize: number; conditions: { workflowId: string } };
      assert.equal(parsedBody2.pageNo, 3);
      assert.equal(parsedBody2.pageSize, 7);
      assert.deepEqual(parsedBody2.conditions, { workflowId: '205' });

      // 3. Optional getHrmResource 404 yields honest fallback hint
      const autoRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/org-users/auto-match`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ applyMatched: false }),
      });
      assert.equal(autoRes.status, 400);
      const autoData = (await autoRes.json()) as { ok: boolean; message: string };
      assert.equal(autoData.ok, false);
      assert.ok(autoData.message.includes('CSV / Excel'));
      assert.ok(autoData.message.includes('HrmService'));

      // 4. Parser supports CSV with BOM/quotes/Chinese headers, TSV (Excel copy), and JSON
      const parsedCsv = parseImportedUserMappingRows(
        '\uFEFF泛微人员编号,姓名,工号,部门,密码,本系统邮箱\n201,"王五,财务",E201,财务部,ignore-me,wang@demo.cn\n202,赵六,E202,采购部,secret,'
      );
      assert.equal(parsedCsv.length, 2);
      assert.equal(parsedCsv[0]?.e9UserName, '王五,财务');
      assert.equal(parsedCsv[0]?.haflowRef, 'wang@demo.cn');

      const parsedTsv = parseImportedUserMappingRows('e9UserId\tname\tworkcode\n301\t孙七\tE301');
      assert.equal(parsedTsv.length, 1);
      assert.equal(parsedTsv[0]?.e9UserId, '301');
      assert.equal(parsedTsv[0]?.e9Workcode, 'E301');

      // 5. Bulk import endpoint: direct bind by haflowEmail + duplicate-name ambiguity protection
      const usersRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/user-mappings`, { headers: authHeaders });
      const usersData = (await usersRes.json()) as { haflowUsers: Array<{ id: string; name: string; email: string }> };
      assert.ok(usersData.haflowUsers.length >= 2);
      const u1 = usersData.haflowUsers[0];
      const u2 = usersData.haflowUsers[1];

      const importCsv = [
        'e9UserId,name,workcode,departmentName,haflowEmail',
        `801,${u1.name},WC801,总经办,${u1.email}`,
        `901,${u2.name},WC901,销售部,`,
        `902,${u2.name},WC902,采购部,`,
      ].join('\n');

      const previewRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/org-users/import`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ rawInput: importCsv, applyMatched: false }),
      });
      assert.equal(previewRes.status, 200);
      const previewData = (await previewRes.json()) as {
        ok: boolean;
        mode: string;
        appliedCount: number;
        matched: Array<{ haflowUserId: string; e9UserId: string }>;
        ambiguous: Array<{ haflowUserId: string; candidates: Array<{ e9UserId: string }> }>;
      };
      assert.equal(previewData.ok, true);
      assert.equal(previewData.mode, 'csv_import');
      assert.equal(previewData.appliedCount, 0);
      assert.ok(previewData.matched.some((m) => m.haflowUserId === u1.id && m.e9UserId === '801'));
      assert.ok(previewData.ambiguous.some((a) => a.haflowUserId === u2.id && a.candidates.length === 2));

      const applyRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/org-users/import`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ rawInput: importCsv, applyMatched: true }),
      });
      assert.equal(applyRes.status, 200);
      const applyData = (await applyRes.json()) as {
        appliedCount: number;
        mappings: Array<{ haflowUserId: string; e9UserId: string }>;
      };
      assert.equal(applyData.appliedCount, 1);
      assert.ok(applyData.mappings.some((m) => m.haflowUserId === u1.id && m.e9UserId === '801'));
      assert.ok(!applyData.mappings.some((m) => m.haflowUserId === u2.id));

      // 6. IT handoff guide mentions restart & optional getHrmResource
      const guide = generateItHandoffGuide({
        haflowOrigin: 'https://haflow.example.com',
        oaUrl: 'https://oa.example.com',
        appId: 'APP-001',
        suggestedAllowedOrigins: 'https://oa.example.com',
      });
      assert.ok(guide.includes('重启'));
      assert.ok(guide.includes('/api/hrm/resful/getHrmResource'));
      assert.ok(guide.includes('CSV / Excel'));
    });
  } finally {
    if (prevHosts === undefined) delete process.env.WEAVER_OA_ALLOWED_HOSTS;
    else process.env.WEAVER_OA_ALLOWED_HOSTS = prevHosts;
  }
});
