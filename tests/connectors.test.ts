import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { afterEach, describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { getConnectorAdapter, listConnectorAdapters } from '../server/connectors/adapters/vendorAdapters';
import { evaluateOutboundUrlPolicy } from '../server/connectors/urlPolicy';

const ENV_KEYS_TO_CLEAN = [
  'CONNECTOR_INTRANET_ALLOWLIST',
  'CONNECTOR_STRICT_WEBHOOK_SIGNATURE',
  'DINGTALK_APP_KEY',
  'DINGTALK_APP_SECRET',
  'DINGTALK_WEBHOOK_URL',
  'FEISHU_APP_ID',
  'FEISHU_APP_SECRET',
  'FEISHU_WEBHOOK_URL',
  'WECOM_CORP_ID',
  'WECOM_AGENT_SECRET',
  'WECOM_WEBHOOK_URL',
  'SAP_ODATA_URL',
  'SAP_CLIENT_ID',
  'SAP_API_TOKEN',
  'YONYOU_API_URL',
  'YONYOU_APP_KEY',
  'YONYOU_APP_SECRET',
  'KINGDEE_API_URL',
  'KINGDEE_ACCT_ID',
  'KINGDEE_APP_SECRET',
  'WEAVER_OA_URL',
  'WEAVER_APP_ID',
  'WEAVER_TOKEN',
  'TENCENT_MEETING_API_URL',
  'TENCENT_MEETING_SECRET_ID',
  'TENCENT_MEETING_SECRET_KEY',
];

const savedEnv: Record<string, string | undefined> = {};
for (const k of ENV_KEYS_TO_CLEAN) savedEnv[k] = process.env[k];

function restoreEnv() {
  for (const k of ENV_KEYS_TO_CLEAN) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
}

describe('Enterprise Connectors - Unified 8-Vendor Adapter Contract & Security Suite', () => {
  afterEach(() => {
    restoreEnv();
  });

  it('registers all 8 required enterprise vendor adapters with distinct protocols & auth schemes', () => {
    const adapters = listConnectorAdapters();
    const codes = adapters.map((a) => a.code).sort();
    assert.deepEqual(codes, [
      'dingtalk',
      'feishu',
      'kingdee',
      'sap',
      'tencent-meeting',
      'weaver-oa',
      'wecom',
      'yonyou',
    ]);

    const authSchemes = new Set(adapters.map((a) => a.authScheme));
    assert.equal(authSchemes.size, 8, 'Every vendor adapter must declare its distinct auth scheme');
    assert.equal(getConnectorAdapter('sap')?.isIntranetSystem, true);
    assert.equal(getConnectorAdapter('yonyou')?.isIntranetSystem, true);
    assert.equal(getConnectorAdapter('kingdee')?.isIntranetSystem, true);
    assert.equal(getConnectorAdapter('weaver-oa')?.isIntranetSystem, true);
    assert.equal(getConnectorAdapter('dingtalk')?.isIntranetSystem, false);
  });

  it('enforces enterprise intranet allowlist (CIDR, wildcard domain, host) while unconditionally blocking cloud metadata', () => {
    // 1. Private/intranet hosts blocked when allowlist is empty
    const blockedIntranet = evaluateOutboundUrlPolicy('https://erp-gw.xinghai.internal/yonbip/v1/reconcile', []);
    assert.equal(blockedIntranet.allowed, false);
    assert.equal(blockedIntranet.targetType, 'blocked');

    const blockedPrivateIp = evaluateOutboundUrlPolicy('http://10.20.5.18:8080/api/sync', []);
    assert.equal(blockedPrivateIp.allowed, false);

    // 2. Explicitly allowlisted intranet hosts, wildcard domains & CIDRs are permitted
    const allowlist = ['*.xinghai.internal', '10.20.0.0/16', '192.168.10.50'];
    const okWildcard = evaluateOutboundUrlPolicy('https://erp-gw.xinghai.internal/yonbip/v1/reconcile', allowlist);
    assert.equal(okWildcard.allowed, true);
    assert.equal(okWildcard.targetType, 'allowlisted_intranet');

    const okCidr = evaluateOutboundUrlPolicy('http://10.20.5.18:8080/api/sync', allowlist);
    assert.equal(okCidr.allowed, true);
    assert.equal(okCidr.targetType, 'allowlisted_intranet');

    const okExactIp = evaluateOutboundUrlPolicy('https://192.168.10.50/sap/odata', allowlist);
    assert.equal(okExactIp.allowed, true);

    // Non-matching private IP stays blocked
    const stillBlocked = evaluateOutboundUrlPolicy('http://10.99.1.5/api', allowlist);
    assert.equal(stillBlocked.allowed, false);

    // 3. Cloud metadata IP is ALWAYS blocked even if someone tries to allowlist it
    const metadataBlocked = evaluateOutboundUrlPolicy('http://169.254.169.254/latest/meta-data/', [
      '169.254.169.254',
      '169.254.0.0/16',
    ]);
    assert.equal(metadataBlocked.allowed, false);
    assert.equal(metadataBlocked.targetType, 'blocked');

    // 4. Public HTTPS endpoint is allowed
    const publicOk = evaluateOutboundUrlPolicy('https://oapi.dingtalk.com/robot/send', []);
    assert.equal(publicOk.allowed, true);
    assert.equal(publicOk.targetType, 'public');
  });

  it('verifies cryptographic webhook signatures across all 8 vendors (accept valid, reject tampered)', () => {
    const rawBody = JSON.stringify({ test: true, id: 'PK-100' });
    const tsMs = String(Date.now());
    const tsSec = String(Math.floor(Date.now() / 1000));
    const nonce = 'nonce-8899';

    // 1. DingTalk HMAC-SHA256
    process.env.DINGTALK_APP_SECRET = 'dt-sec-001';
    const dtSign = crypto.createHmac('sha256', 'dt-sec-001').update(`${tsMs}\ndt-sec-001`).digest('base64');
    assert.equal(
      getConnectorAdapter('dingtalk')!.verifyWebhookSignature({
        headers: { timestamp: tsMs, sign: dtSign },
        rawBody,
        payload: {},
      }).valid,
      true
    );
    assert.equal(
      getConnectorAdapter('dingtalk')!.verifyWebhookSignature({
        headers: { timestamp: tsMs, sign: 'forged-sign' },
        rawBody,
        payload: {},
      }).valid,
      false
    );

    // 2. Feishu SHA256
    process.env.FEISHU_APP_SECRET = 'fs-sec-002';
    const fsSign = crypto.createHash('sha256').update(`${tsSec}${nonce}fs-sec-002${rawBody}`).digest('hex');
    assert.equal(
      getConnectorAdapter('feishu')!.verifyWebhookSignature({
        headers: { 'x-lark-request-timestamp': tsSec, 'x-lark-request-nonce': nonce, 'x-lark-signature': fsSign },
        rawBody,
        payload: {},
      }).valid,
      true
    );
    assert.equal(
      getConnectorAdapter('feishu')!.verifyWebhookSignature({
        headers: { 'x-lark-request-timestamp': tsSec, 'x-lark-request-nonce': nonce, 'x-lark-signature': 'bad' },
        rawBody,
        payload: {},
      }).valid,
      false
    );

    // 3. WeCom SHA1
    process.env.WECOM_AGENT_SECRET = 'wc-token-003';
    const wcSign = crypto.createHash('sha1').update(['wc-token-003', tsSec, nonce, rawBody].sort().join('')).digest('hex');
    assert.equal(
      getConnectorAdapter('wecom')!.verifyWebhookSignature({
        headers: { 'x-wecom-timestamp': tsSec, 'x-wecom-nonce': nonce, 'x-wecom-signature': wcSign },
        rawBody,
        payload: {},
      }).valid,
      true
    );
    assert.equal(
      getConnectorAdapter('wecom')!.verifyWebhookSignature({
        headers: { 'x-wecom-timestamp': tsSec, 'x-wecom-nonce': nonce, 'x-wecom-signature': 'deadbeef' },
        rawBody,
        payload: {},
      }).valid,
      false
    );

    // 4. SAP HMAC-SHA256
    process.env.SAP_API_TOKEN = 'sap-sec-004';
    const sapSign = crypto.createHmac('sha256', 'sap-sec-004').update(rawBody).digest('hex');
    assert.equal(
      getConnectorAdapter('sap')!.verifyWebhookSignature({
        headers: { 'x-sap-signature': sapSign },
        rawBody,
        payload: {},
      }).valid,
      true
    );

    // 5. Yonyou HMAC-SHA256
    process.env.YONYOU_APP_SECRET = 'yy-sec-005';
    const yySign = crypto.createHmac('sha256', 'yy-sec-005').update(`${tsMs}${rawBody}`).digest('hex');
    assert.equal(
      getConnectorAdapter('yonyou')!.verifyWebhookSignature({
        headers: { 'x-yonyou-timestamp': tsMs, 'x-yonyou-signature': yySign },
        rawBody,
        payload: {},
      }).valid,
      true
    );

    // 6. Kingdee HMAC-SHA256
    process.env.KINGDEE_APP_SECRET = 'kd-sec-006';
    const kdSign = crypto.createHmac('sha256', 'kd-sec-006').update(rawBody).digest('hex');
    assert.equal(
      getConnectorAdapter('kingdee')!.verifyWebhookSignature({
        headers: { 'x-kingdee-signature': kdSign },
        rawBody,
        payload: {},
      }).valid,
      true
    );

    // 7. Weaver OA HMAC-SHA256
    process.env.WEAVER_TOKEN = 'oa-sec-007';
    const oaSign = crypto.createHmac('sha256', 'oa-sec-007').update(`${tsSec}:${rawBody}`).digest('hex');
    assert.equal(
      getConnectorAdapter('weaver-oa')!.verifyWebhookSignature({
        headers: { 'x-weaver-timestamp': tsSec, 'x-weaver-signature': oaSign },
        rawBody,
        payload: {},
      }).valid,
      true
    );

    // 8. Tencent Meeting TC3-HMAC-SHA256
    process.env.TENCENT_MEETING_SECRET_KEY = 'tm-sec-008';
    const tmSign = crypto
      .createHmac('sha256', 'tm-sec-008')
      .update(`POST\nX-TC-Timestamp=${tsSec}&X-TC-Nonce=${nonce}\n${rawBody}`)
      .digest('base64');
    assert.equal(
      getConnectorAdapter('tencent-meeting')!.verifyWebhookSignature({
        headers: { 'x-tc-timestamp': tsSec, 'x-tc-nonce': nonce, 'x-tc-signature': tmSign },
        rawBody,
        payload: {},
      }).valid,
      true
    );
  });

  it('HTTP Webhook endpoint enforces 401 on invalid/unsigned anonymous webhooks, preserves external primary key, and deduplicates replays', async () => {
    process.env.YONYOU_APP_SECRET = 'yonyou-test-secret';
    const haflow = createHAFlowApp({ dbPath: ':memory:' });
    const server = http.createServer(haflow.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('bind failed');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const payload = {
        billNo: 'YB-PK-2026-7788',
        billTitle: '用友应收单据差异异常',
        exceptionDesc: '税率 13% 冲红凭证差额 45.20 元',
        severityLevel: '1',
      };
      const rawBody = JSON.stringify(payload);
      const ts = String(Date.now());
      const validSig = crypto.createHmac('sha256', 'yonyou-test-secret').update(`${ts}${rawBody}`).digest('hex');

      // 1. Tampered signature -> 401 WEBHOOK_SIGNATURE_INVALID
      const badResp = await fetch(`${baseUrl}/api/webhooks/yonyou`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Yonyou-Timestamp': ts,
          'X-Yonyou-Signature': 'tampered-hex',
        },
        body: rawBody,
      });
      assert.equal(badResp.status, 401);
      const badJson = (await badResp.json()) as { code: string };
      assert.equal(badJson.code, 'WEBHOOK_SIGNATURE_INVALID');

      // 2. Valid signed external webhook (no user Bearer session needed!) -> 201 + externalPrimaryKey preserved
      const okResp = await fetch(`${baseUrl}/api/webhooks/yonyou`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Yonyou-Timestamp': ts,
          'X-Yonyou-Signature': validSig,
        },
        body: rawBody,
      });
      assert.equal(okResp.status, 201);
      const okJson = (await okResp.json()) as {
        externalPrimaryKey: string;
        deduplicated: boolean;
        signal: { id: string; sourceExternalId: string };
        signatureVerification: { mode: string };
      };
      assert.equal(okJson.externalPrimaryKey, 'YB-PK-2026-7788');
      assert.equal(okJson.signal.sourceExternalId, 'YB-PK-2026-7788');
      assert.equal(okJson.deduplicated, false);
      assert.equal(okJson.signatureVerification.mode, 'verified');

      // 3. Replayed identical webhook -> 200 deduplicated=true, returns same signal ID
      const replayResp = await fetch(`${baseUrl}/api/webhooks/yonyou`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Yonyou-Timestamp': ts,
          'X-Yonyou-Signature': validSig,
        },
        body: rawBody,
      });
      assert.equal(replayResp.status, 200);
      const replayJson = (await replayResp.json()) as { deduplicated: boolean; signal: { id: string } };
      assert.equal(replayJson.deduplicated, true);
      assert.equal(replayJson.signal.id, okJson.signal.id);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('validates vendor outbound protocols (SAP SOAP XML over allowlisted intranet, DingTalk errcode!=0 retry & failure, honest unconfigured mode)', async () => {
    // Configure SAP (intranet) and DingTalk (SaaS)
    process.env.SAP_ODATA_URL = 'https://sap-gw.enterprise.internal/sap/soap/sync';
    process.env.SAP_CLIENT_ID = '800';
    process.env.SAP_API_TOKEN = 'sap-live-token';
    process.env.CONNECTOR_INTRANET_ALLOWLIST = '*.enterprise.internal';

    process.env.DINGTALK_APP_KEY = 'dt-key';
    process.env.DINGTALK_APP_SECRET = 'dt-secret';
    process.env.DINGTALK_WEBHOOK_URL = 'https://oapi.dingtalk.com/robot/send?access_token=abc';

    const capturedRequests: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    let sapAttempts = 0;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = (init?.headers || {}) as Record<string, string>;
      const body = String(init?.body || '');
      capturedRequests.push({ url, headers, body });

      // SAP: fail attempt 1 with HTTP 503, succeed attempt 2 with SOAP envelope
      if (url.includes('sap-gw.enterprise.internal')) {
        sapAttempts += 1;
        if (sapAttempts === 1) {
          return new Response('Service Temporarily Unavailable', { status: 503 });
        }
        return new Response(
          '<soapenv:Envelope><soapenv:Body><Z_HAFLOW_STATUS_SYNCResponse><EV_RESULT>OK</EV_RESULT></Z_HAFLOW_STATUS_SYNCResponse></soapenv:Body></soapenv:Envelope>',
          { status: 200, headers: { 'Content-Type': 'text/xml' } }
        );
      }

      // DingTalk: return HTTP 200 with business errcode 310000 -> MUST be treated as failure & retried!
      if (url.includes('oapi.dingtalk.com')) {
        return new Response(JSON.stringify({ errcode: 310000, errmsg: 'sign not match' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response('{}', { status: 200 });
    };

    const haflow = createHAFlowApp({ dbPath: ':memory:', fetchImpl: mockFetch });

    // 1. SAP SOAP XML over allowlisted intranet succeeds after automatic retry #1
    const sapRes = await haflow.connectorManager.writebackStatus({
      connectorId: 'src-sap',
      entityId: 'SO-2026-9001',
      status: '已完成',
      summary: '交付单验收闭环',
      idempotencyKey: 'sap-contract-001',
      actorId: 'usr-shen',
      actorName: '沈亦舟',
    });
    assert.equal(sapRes.delivered, true);
    assert.equal(sapRes.productionVerified, true);
    assert.equal(sapRes.mode, 'live_http');
    assert.equal(sapRes.urlPolicy?.targetType, 'allowlisted_intranet');
    assert.equal(sapAttempts, 2, 'Should retry transient 503 and succeed on attempt 2');
    const sapReq = capturedRequests.find((r) => r.url.includes('sap-gw.enterprise.internal'))!;
    assert.ok(sapReq.body.includes('<soapenv:Envelope'), 'SAP SOAP adapter must emit SOAP XML envelope');
    assert.equal(sapReq.headers['x-sap-client'], '800');
    assert.ok(sapReq.headers.SOAPAction?.includes('Z_HAFLOW_STATUS_SYNC'));

    // 2. DingTalk HTTP 200 with errcode=310000 MUST fail after retries and record compensation
    await assert.rejects(
      async () => {
        await haflow.connectorManager.sendOutboundMessage({
          connectorId: 'src-dingtalk',
          entityId: 'WI-1001',
          status: '逾期催办',
          summary: '请尽快处理导出超时问题',
          recipient: '赵凯',
          idempotencyKey: 'dt-contract-err-001',
          actorId: 'usr-shen',
          actorName: '沈亦舟',
        });
      },
      /errcode=310000/
    );
    const dtReq = capturedRequests.find((r) => r.url.includes('oapi.dingtalk.com'))!;
    assert.ok(dtReq.url.includes('timestamp=') && dtReq.url.includes('sign='), 'DingTalk outbound URL must include HMAC timestamp & sign');

    // 3. Unconfigured Feishu connector honestly reports external_env_required & productionVerified=false
    const fsRes = await haflow.connectorManager.sendOutboundMessage({
      connectorId: 'src-feishu',
      entityId: 'WI-1002',
      status: '催办通知',
      summary: '请核对等保测试进度',
      idempotencyKey: 'fs-unconfigured-001',
      actorId: 'usr-shen',
      actorName: '沈亦舟',
    });
    assert.equal(fsRes.delivered, false);
    assert.equal(fsRes.productionVerified, false);
    assert.equal(fsRes.mode, 'external_env_required');
    assert.ok((fsRes.missingEnvVars || []).includes('FEISHU_WEBHOOK_URL'));

    // 4. Diagnostics accurately report SAP verified vs Feishu unverified
    const diags = haflow.connectorManager.getDiagnostics();
    const sapDiag = diags.find((d) => d.code === 'sap')!;
    const feishuDiag = diags.find((d) => d.code === 'feishu')!;
    assert.equal(sapDiag.credentialCheck.productionVerified, true);
    assert.equal(sapDiag.connectionStatus, '已连接');
    assert.equal(feishuDiag.credentialCheck.productionVerified, false);
    assert.equal(feishuDiag.connectionStatus, '待配置外部凭据');
  });
});
