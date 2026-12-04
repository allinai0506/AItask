import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import {
  encryptWeaverRsa,
  normalizeWeaverSpkPem,
} from '../server/connectors/weaverOaService';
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
    .privateDecrypt(
      { key: privateKeyPem, padding: crypto.constants.RSA_PKCS1_PADDING },
      buf
    )
    .toString('utf8');
}

test('Weaver E9 RSA Crypto: PKCS1 encrypts raw Base64 SPKI spk cleanly in both hex and base64 modes', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const rawSpk = (publicKey as Buffer).toString('base64');
  assert.ok(normalizeWeaverSpkPem(rawSpk).includes('BEGIN PUBLIC KEY'));

  const hexCipher = encryptWeaverRsa('e9-secrit-2026', rawSpk, 'hex');
  assert.match(hexCipher, /^[0-9a-f]+$/i);
  assert.equal(decryptWithPrivateKey(hexCipher, privateKey, 'hex'), 'e9-secrit-2026');

  const b64Cipher = encryptWeaverRsa('14720', rawSpk, 'base64');
  assert.equal(decryptWithPrivateKey(b64Cipher, privateKey, 'base64'), '14720');
});

test('Weaver Ecology 9 Real Integration: Full 3-Step RSA Handshake, Token Cache & 401 Refresh, paService Queries, Idempotent Inbox Pull, Action Template Execution, RBAC & SSRF', async () => {
  // Real 2048-bit RSA keypair representing the remote Weaver E9 server
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const serverSpkBase64 = (publicKey as Buffer).toString('base64');
  const serverSecrit = 'weaver-e9-secrit-9f3a2b1c';
  const expectedAppId = 'EEAA5436-7577-4BE0-8C6C-89E9D88805EA';
  let currentEncoding: 'hex' | 'base64' = 'hex';
  let registCallCount = 0;
  let applyTokenCallCount = 0;
  let validToken = '';
  let failNextWorkflowCallWith401 = false;
  const decryptedUserIds: string[] = [];

  const mockWeaverFetch: typeof fetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    const u = new URL(urlStr);
    const headers = Object.fromEntries(
      Object.entries((init?.headers || {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), String(v)])
    );

    // Step 1: POST /api/ec/dev/auth/regist
    if (u.pathname === '/api/ec/dev/auth/regist') {
      registCallCount += 1;
      assert.equal(init?.method, 'POST');
      assert.equal(headers.appid, expectedAppId);
      assert.ok(headers.cpk && headers.cpk.length > 64, 'cpk must be a valid RSA public key');
      return new Response(
        JSON.stringify({ status: true, code: '0', spk: serverSpkBase64, secrit: serverSecrit }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Step 2: POST /api/ec/dev/auth/applytoken
    if (u.pathname === '/api/ec/dev/auth/applytoken') {
      applyTokenCallCount += 1;
      assert.equal(init?.method, 'POST');
      assert.equal(headers.appid, expectedAppId);
      assert.ok(headers.secret, 'applytoken must send RSA-encrypted secret header');
      const plainSecret = decryptWithPrivateKey(headers.secret, privateKey, currentEncoding);
      assert.equal(plainSecret, serverSecrit, 'Server must decrypt secret back to exact secrit');
      validToken = `weaver-live-token-v${applyTokenCallCount}`;
      return new Response(
        JSON.stringify({ status: true, token: validToken }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Step 3: Verify standard E9 business headers (appid, token, skipsession, RSA-encrypted userid)
    assert.equal(headers.appid, expectedAppId);
    assert.equal(headers.skipsession, '1');
    if (failNextWorkflowCallWith401) {
      failNextWorkflowCallWith401 = false;
      return new Response(
        JSON.stringify({ status: false, code: 'TOKEN_INVALID', msg: 'token已过期' }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    }
    assert.equal(headers.token, validToken, 'Business API must carry latest active E9 token');
    assert.ok(headers.userid, 'Business API must carry RSA-encrypted userid header');
    const plainUserId = decryptWithPrivateKey(headers.userid, privateKey, currentEncoding);
    decryptedUserIds.push(plainUserId);

    if (u.pathname === '/api/workflow/paService/getToDoWorkflowRequestList') {
      assert.equal(init?.method, 'POST');
      assert.ok(String(headers['content-type'] || '').includes('application/x-www-form-urlencoded'));
      return new Response(
        JSON.stringify({
          code: 'SUCCESS',
          errMsg: '',
          totalSize: 2,
          data: [
            {
              requestId: '289303',
              requestName: '100MW光伏EPC总包合同用印审批',
              status: '审批中',
              currentNodeName: '法务风控复核',
              creatorId: '14720',
              creatorName: '张工',
              createTime: '2026-12-03 09:30:00',
              workflowBaseInfo: { workflowId: '481', workflowName: '合同审批流程' },
            },
            {
              requestId: '289304',
              requestName: '逆变器首批到货款付款申请',
              status: '待财务复核',
              currentNodeName: '财务总监审批',
              creatorId: '14721',
              creatorName: '李经理',
              createTime: '2026-12-03 11:00:00',
              workflowBaseInfo: { workflowId: '482', workflowName: '付款审批流程' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (u.pathname === '/api/workflow/paService/getWorkflowRequest') {
      const reqId = u.searchParams.get('requestId');
      return new Response(
        JSON.stringify({
          code: 'SUCCESS',
          errMsg: '',
          data: {
            requestId: reqId,
            requestName: '100MW光伏EPC总包合同用印审批',
            status: '审批中',
            currentNodeName: '法务风控复核',
            creatorId: '14720',
            creatorName: '张工',
            createTime: '2026-12-03 09:30:00',
            workflowBaseInfo: { workflowId: '481', workflowName: '合同审批流程' },
            workflowMainTableInfo: {
              requestRecords: [
                {
                  workflowRequestTableFields: [
                    { fieldName: 'htje', fieldLabel: '合同金额', fieldValue: '6800万元' },
                    { fieldName: 'zbq', fieldLabel: '质保期', fieldValue: '5年' },
                  ],
                },
              ],
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ code: 'NOT_FOUND' }), { status: 404 });
  };

  const prevUrl = process.env.WEAVER_OA_URL;
  const prevAppId = process.env.WEAVER_APP_ID;
  const prevSpk = process.env.WEAVER_OA_SPK;
  const prevSecret = process.env.WEAVER_OA_SECRET;
  delete process.env.WEAVER_OA_URL;
  delete process.env.WEAVER_APP_ID;
  delete process.env.WEAVER_OA_SPK;
  delete process.env.WEAVER_OA_SECRET;

  const { app, db } = createHAFlowApp({
    dbPath: ':memory:',
    llmClient: new UnconfiguredLLM(),
    fetchImpl: mockWeaverFetch,
  });
  const server = app.listen(0);
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const execToken = await loginAs(baseUrl, 'usr-shen');
    const memberToken = await loginAs(baseUrl, 'usr-he');

    // 1. Fail-Closed when unconfigured (503 external_env_required)
    const unconfTest = await fetch(`${baseUrl}/api/connectors/weaver-oa/test-connection`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(unconfTest.status, 503);
    const unconfBody = (await unconfTest.json()) as { ok: boolean; mode: string };
    assert.equal(unconfBody.ok, false);
    assert.equal(unconfBody.mode, 'external_env_required');

    // 2. Non-admin member cannot update config or test connection (403 RBAC)
    const deniedSave = await fetch(`${baseUrl}/api/connectors/weaver-oa/config`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${memberToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiBaseUrl: 'https://oa.example.com', appId: expectedAppId }),
    });
    assert.equal(deniedSave.status, 403);

    // 3. SSRF block on cloud metadata address
    const ssrfSave = await fetch(`${baseUrl}/api/connectors/weaver-oa/config`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiBaseUrl: 'http://169.254.169.254', appId: expectedAppId }),
    });
    assert.equal(ssrfSave.status, 400);

    // 4. Save valid Weaver E9 config (hex RSA encoding)
    const saveRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/config`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        apiBaseUrl: 'https://oa.solar-corp.example.com',
        appId: expectedAppId,
        defaultUserId: '14720',
        rsaEncoding: 'hex',
        tokenTtlSeconds: 1800,
        skipSession: true,
      }),
    });
    assert.equal(saveRes.status, 200);

    // 5. Run live handshake test: executes regist (1) -> applytoken (1) -> paService probe (userid decrypted to "14720")
    const testRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/test-connection`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(testRes.status, 200);
    const testBody = (await testRes.json()) as {
      ok: boolean;
      mode: string;
      registMode: string;
      tokenObtained: boolean;
      todoProbeOk: boolean;
      todoSampleCount: number;
    };
    assert.equal(testBody.ok, true);
    assert.equal(testBody.mode, 'live_http');
    assert.equal(testBody.registMode, 'fresh_regist');
    assert.equal(testBody.tokenObtained, true);
    assert.equal(testBody.todoProbeOk, true);
    assert.equal(testBody.todoSampleCount, 2);
    assert.equal(registCallCount, 1);
    assert.equal(applyTokenCallCount, 1);
    assert.equal(decryptedUserIds[0], '14720');

    // Never leak secrit / token in config response
    const cfgAfter = await (
      await fetch(`${baseUrl}/api/connectors/weaver-oa/config`, {
        headers: { Authorization: `Bearer ${execToken}` },
      })
    ).text();
    assert.ok(!cfgAfter.includes(serverSecrit));
    assert.ok(!cfgAfter.includes(validToken));

    // 6. Query workflow detail with simulated 401 token expiry -> auto refreshes token without re-calling regist!
    failNextWorkflowCallWith401 = true;
    const wfRes = await fetch(`${baseUrl}/api/connectors/weaver-oa/workflow-request`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: '289303' }),
    });
    assert.equal(wfRes.status, 200);
    const wfBody = (await wfRes.json()) as {
      ok: boolean;
      workflow: { requestId: string; requestName: string; currentNodeName: string; mainTableFields: Array<{ fieldName: string; fieldValue: string }> };
    };
    assert.equal(wfBody.ok, true);
    assert.equal(wfBody.workflow.requestId, '289303');
    assert.equal(wfBody.workflow.requestName, '100MW光伏EPC总包合同用印审批');
    assert.equal(wfBody.workflow.currentNodeName, '法务风控复核');
    assert.equal(wfBody.workflow.mainTableFields.length, 2);
    assert.equal(registCallCount, 1, 'Token refresh must NOT re-call regist and invalidate existing keys');
    assert.equal(applyTokenCallCount, 2, 'Expired 401 must automatically refresh token once');

    // 7. Pull To-Do workflows into Unified Inbox idempotently
    const pull1 = await fetch(`${baseUrl}/api/connectors/weaver-oa/pull-todos`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ingestToInbox: true, pageSize: 10 }),
    });
    assert.equal(pull1.status, 200);
    const pull1Body = (await pull1.json()) as { ok: boolean; items: unknown[]; ingestedCount: number; deduplicatedCount: number };
    assert.equal(pull1Body.ok, true);
    assert.equal(pull1Body.items.length, 2);
    assert.equal(pull1Body.ingestedCount, 2);
    assert.equal(pull1Body.deduplicatedCount, 0);

    // Second pull must deduplicate 100%
    const pull2 = await fetch(`${baseUrl}/api/connectors/weaver-oa/pull-todos`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ingestToInbox: true, pageSize: 10 }),
    });
    assert.equal(pull2.status, 200);
    const pull2Body = (await pull2.json()) as { ingestedCount: number; deduplicatedCount: number };
    assert.equal(pull2Body.ingestedCount, 0);
    assert.equal(pull2Body.deduplicatedCount, 2);

    // 8. Preset Action Template `weaver_oa_contract_approval_query` executes live via native weaver_e9_rsa_env!
    const installRes = await fetch(`${baseUrl}/api/admin/platform/action-templates/presets`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ slugs: ['weaver_oa_contract_approval_query'] }),
    });
    assert.equal(installRes.status, 201);
    const { created } = (await installRes.json()) as { created: Array<{ id: string; authMode: string }> };
    assert.equal(created.length, 1);
    assert.equal(created[0].authMode, 'weaver_e9_rsa_env');

    const tplProbe = await fetch(`${baseUrl}/api/admin/platform/action-templates/${created[0].id}/test`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ params: { requestId: '289303' } }),
    });
    assert.equal(tplProbe.status, 200);
    const tplBody = (await tplProbe.json()) as {
      delivered: boolean;
      mode: string;
      extractedFields: Record<string, unknown>;
    };
    assert.equal(tplBody.delivered, true);
    assert.equal(tplBody.mode, 'live_http');
    assert.equal(tplBody.extractedFields['data.requestName'], '100MW光伏EPC总包合同用印审批');
    assert.equal(tplBody.extractedFields['data.currentNodeName'], '法务风控复核');
    assert.equal(tplBody.extractedFields['data.status'], '审批中');

    // 9. Switch RSA encoding to base64 and verify server decrypts base64 ciphertexts seamlessly
    currentEncoding = 'base64';
    const b64Save = await fetch(`${baseUrl}/api/connectors/weaver-oa/config`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ rsaEncoding: 'base64' }),
    });
    assert.equal(b64Save.status, 200);

    const b64Test = await fetch(`${baseUrl}/api/connectors/weaver-oa/test-connection`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: '9981' }),
    });
    assert.equal(b64Test.status, 200);
    assert.equal(decryptedUserIds[decryptedUserIds.length - 1], '9981');
  } finally {
    if (prevUrl === undefined) delete process.env.WEAVER_OA_URL;
    else process.env.WEAVER_OA_URL = prevUrl;
    if (prevAppId === undefined) delete process.env.WEAVER_APP_ID;
    else process.env.WEAVER_APP_ID = prevAppId;
    if (prevSpk === undefined) delete process.env.WEAVER_OA_SPK;
    else process.env.WEAVER_OA_SPK = prevSpk;
    if (prevSecret === undefined) delete process.env.WEAVER_OA_SECRET;
    else process.env.WEAVER_OA_SECRET = prevSecret;
    server.close();
    db.close();
  }
});
