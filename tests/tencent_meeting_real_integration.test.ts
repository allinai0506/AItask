import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { afterEach, describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import {
  computeTencentMeetingRestSignature,
  computeTencentMeetingWebhookSha1,
  decodeTencentMeetingWebhookBlob,
} from '../server/connectors/tencentMeetingService';

const ENV_KEYS = [
  'CONNECTOR_INTRANET_ALLOWLIST',
  'TENCENT_MEETING_API_URL',
  'TENCENT_MEETING_APP_ID',
  'TENCENT_MEETING_SDK_ID',
  'TENCENT_MEETING_OPERATOR_ID',
  'TENCENT_MEETING_SECRET_ID',
  'TENCENT_MEETING_SECRET_KEY',
  'TENCENT_MEETING_WEBHOOK_TOKEN',
  'TENCENT_MEETING_WEBHOOK_AES_KEY',
  'GEMINI_API_KEY',
  'LLM_API_KEY',
];

const savedEnv: Record<string, string | undefined> = {};
for (const k of ENV_KEYS) savedEnv[k] = process.env[k];

function restoreEnv() {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
}

async function loginAsExecutive(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: 'usr-shen', password: process.env.DEMO_USER_PASSWORD || 'Haflow@2026' }),
  });
  assert.equal(res.status, 200);
  const json = (await res.json()) as { token: string };
  assert.ok(json.token);
  return json.token;
}

describe('Official Tencent Meeting Open API & Webhook Integration', () => {
  afterEach(() => {
    restoreEnv();
  });

  it('1. Enforces strict Fail-Closed (503) when credentials are missing & persists non-secret config in SQLite', async () => {
    for (const k of ENV_KEYS) delete process.env[k];

    const haflow = createHAFlowApp({ dbPath: ':memory:' });
    const server = http.createServer(haflow.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('bind failed');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const token = await loginAsExecutive(baseUrl);

      // 1a. Config GET shows restApiReady=false without exposing secrets
      const cfgRes = await fetch(`${baseUrl}/api/connectors/tencent-meeting/config`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(cfgRes.status, 200);
      const cfgJson = (await cfgRes.json()) as {
        envStatus: { restApiReady: boolean; webhookReady: boolean; missingForRestPull: string[] };
      };
      assert.equal(cfgJson.envStatus.restApiReady, false);
      assert.equal(cfgJson.envStatus.webhookReady, false);
      assert.ok(cfgJson.envStatus.missingForRestPull.length >= 2);

      // 1b. Save persistent non-secret config via PUT
      const saveRes = await fetch(`${baseUrl}/api/connectors/tencent-meeting/config`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          enabled: true,
          apiBaseUrl: 'https://api.meeting.qq.com',
          appId: '200012345',
          sdkId: '2400001',
          defaultOperatorId: 'ceo_chenming',
          operatorIdType: 1,
          defaultLookbackDays: 21,
          autoPullOnWebhook: true,
          autoAnalyzeOnSync: false,
        }),
      });
      assert.equal(saveRes.status, 200);
      const savedJson = (await saveRes.json()) as {
        config: { appId: string; defaultOperatorId: string; defaultLookbackDays: number };
      };
      assert.equal(savedJson.config.appId, '200012345');
      assert.equal(savedJson.config.defaultOperatorId, 'ceo_chenming');
      assert.equal(savedJson.config.defaultLookbackDays, 21);

      // 1c. Pull minutes strictly returns 503 external_env_required when SecretId/SecretKey unset
      const pullRes = await fetch(`${baseUrl}/api/connectors/tencent-meeting/pull-minutes`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ meetingCode: '123-456-789' }),
      });
      assert.equal(pullRes.status, 503);
      const pullJson = (await pullRes.json()) as { ok: boolean; mode: string; missingItems: string[] };
      assert.equal(pullJson.ok, false);
      assert.equal(pullJson.mode, 'external_env_required');
      assert.ok(pullJson.missingItems.some((m) => m.includes('TENCENT_MEETING_SECRET_ID')));

      // 1d. GET Webhook handshake returns 503 when TENCENT_MEETING_WEBHOOK_TOKEN is unset
      const getWhRes = await fetch(`${baseUrl}/api/webhooks/tencent-meeting?check_str=aGVsbG8=`);
      assert.equal(getWhRes.status, 503);
    } finally {
      server.close();
      haflow.db.close();
    }
  });

  it('2. Executes official HMAC-SHA256 hex->base64 signature, GET check_str handshake (Base64 & AES-256-CBC), 3-step pull-minutes, deduplication, and POST two-stage recording webhook', async () => {
    const secretId = 'TM_SECRET_ID_TEST_01';
    const secretKey = 'TM_SECRET_KEY_TEST_99';
    const appId = '200088899';
    const sdkId = '2500012';
    const webhookToken = 'tm_webhook_token_abc';

    // Generate valid 43-char Base64 EncodingAESKey (32 raw bytes)
    const rawAesKey = crypto.randomBytes(32);
    const encodingAesKey = rawAesKey.toString('base64').replace(/=+$/, '');

    // Spin up a real local mock Tencent Meeting REST API server that verifies official HMAC-SHA256 headers!
    let verifiedRestCalls = 0;
    const mockTmServer = http.createServer((req, res) => {
      const method = (req.method || 'GET').toUpperCase();
      const uriWithQuery = req.url || '/';
      const tcKey = String(req.headers['x-tc-key'] || '');
      const tcTs = String(req.headers['x-tc-timestamp'] || '');
      const tcNonce = String(req.headers['x-tc-nonce'] || '');
      const tcSig = String(req.headers['x-tc-signature'] || '');
      const hdrAppId = String(req.headers['appid'] || '');
      const hdrSdkId = String(req.headers['sdkid'] || '');
      const hdrReg = String(req.headers['x-tc-registered'] || '');

      const expectedSig = computeTencentMeetingRestSignature({
        method,
        uriWithQuery,
        bodyString: '',
        secretId,
        secretKey,
        timestamp: tcTs,
        nonce: tcNonce,
      });

      if (
        tcKey !== secretId ||
        hdrAppId !== appId ||
        hdrSdkId !== sdkId ||
        hdrReg !== '1' ||
        tcSig !== expectedSig
      ) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error_info: { error_code: 401001, message: 'Invalid official signature' } }));
        return;
      }

      verifiedRestCalls += 1;

      if (uriWithQuery.startsWith('/v1/records/transcripts/details')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            more: false,
            minutes: {
              keywords: ['ERP限流', '等保回归'],
              paragraphs: [
                {
                  pid: '1',
                  start_time: 12000,
                  speaker_info: { userid: 'ceo_chen', username: '陈明' },
                  sentences: [
                    { words: [{ text: '赵凯本周五前完成用友导出网关限流改造，' }, { text: '验收标准为50并发零超时。' }] },
                  ],
                },
                {
                  pid: '2',
                  start_time: 48000,
                  speaker_info: { userid: 'cto_zhao', username: '赵凯' },
                  sentences: [{ words: [{ text: '收到，明天提交压测报告。' }] }],
                },
              ],
            },
          })
        );
        return;
      }

      if (uriWithQuery.startsWith('/v1/records')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            total_count: 1,
            record_meetings: [
              {
                meeting_id: 'MT-99887766',
                meeting_code: '654321987',
                subject: 'Q4 供应链与 ERP 性能攻坚例会',
                record_files: [{ record_file_id: 'REC-FILE-20261201' }],
              },
            ],
          })
        );
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error_info: { error_code: 404, message: 'not found' } }));
    });

    await new Promise<void>((resolve) => mockTmServer.listen(0, '127.0.0.1', () => resolve()));
    const tmAddr = mockTmServer.address();
    if (!tmAddr || typeof tmAddr === 'string') throw new Error('mock tm bind failed');
    const mockTmBaseUrl = `http://127.0.0.1:${tmAddr.port}`;

    process.env.CONNECTOR_INTRANET_ALLOWLIST = '127.0.0.1';
    process.env.TENCENT_MEETING_SECRET_ID = secretId;
    process.env.TENCENT_MEETING_SECRET_KEY = secretKey;
    process.env.TENCENT_MEETING_WEBHOOK_TOKEN = webhookToken;
    process.env.TENCENT_MEETING_WEBHOOK_AES_KEY = encodingAesKey;
    delete process.env.GEMINI_API_KEY;
    delete process.env.LLM_API_KEY;

    const haflow = createHAFlowApp({ dbPath: ':memory:' });
    const server = http.createServer(haflow.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('haflow bind failed');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const token = await loginAsExecutive(baseUrl);

      // 2a. Save config pointing to our local verified mock Tencent Meeting gateway
      const saveRes = await fetch(`${baseUrl}/api/connectors/tencent-meeting/config`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          apiBaseUrl: mockTmBaseUrl,
          appId,
          sdkId,
          defaultOperatorId: 'ceo_chen',
          operatorIdType: 1,
          defaultLookbackDays: 14,
          autoPullOnWebhook: true,
          autoAnalyzeOnSync: false,
        }),
      });
      assert.equal(saveRes.status, 200);

      // 2b. Live connectivity test passes with real signature verification
      const testRes = await fetch(`${baseUrl}/api/connectors/tencent-meeting/test-connection`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(testRes.status, 200);
      const testJson = (await testRes.json()) as { ok: boolean; mode: string; recordsSampleCount: number };
      assert.equal(testJson.ok, true);
      assert.equal(testJson.mode, 'live_http');
      assert.equal(testJson.recordsSampleCount, 1);

      // 2c. Pull minutes by 9-digit hyphenated meetingCode (`654-321-987`)
      const pullRes = await fetch(`${baseUrl}/api/connectors/tencent-meeting/pull-minutes`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ meetingCode: '654-321-987', autoAnalyze: false }),
      });
      assert.equal(pullRes.status, 201);
      const pullJson = (await pullRes.json()) as {
        ok: boolean;
        deduplicated: boolean;
        paragraphCount: number;
        signal: { id: string; sourceSystem: string; rawContent: string };
      };
      assert.equal(pullJson.ok, true);
      assert.equal(pullJson.deduplicated, false);
      assert.equal(pullJson.paragraphCount, 2);
      assert.equal(pullJson.signal.sourceSystem, '腾讯会议');
      assert.ok(pullJson.signal.rawContent.includes('陈明：赵凯本周五前完成用友导出网关限流改造'));

      // 2d. Pulling same meeting recording again deduplicates cleanly
      const pullAgainRes = await fetch(`${baseUrl}/api/connectors/tencent-meeting/pull-minutes`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ meetingCode: '654321987', autoAnalyze: false }),
      });
      assert.equal(pullAgainRes.status, 200);
      const pullAgainJson = (await pullAgainRes.json()) as { deduplicated: boolean; signal: { id: string } };
      assert.equal(pullAgainJson.deduplicated, true);
      assert.equal(pullAgainJson.signal.id, pullJson.signal.id);

      // 2e. Official GET Webhook URL handshake (both Base64 plaintext & AES-256-CBC encrypted check_str)
      const ts = String(Math.floor(Date.now() / 1000));
      const nonce = '987654';
      const plainCheck = 'tencent_meeting_verify_ok_2026';
      const b64Check = Buffer.from(plainCheck, 'utf8').toString('base64');
      const sigB64 = computeTencentMeetingWebhookSha1(webhookToken, ts, nonce, b64Check);

      const getOk = await fetch(
        `${baseUrl}/api/webhooks/tencent-meeting?check_str=${encodeURIComponent(b64Check)}`,
        { headers: { timestamp: ts, nonce, signature: sigB64 } }
      );
      assert.equal(getOk.status, 200);
      assert.equal(await getOk.text(), plainCheck);

      // Reject tampered signature with 401
      const getBad = await fetch(
        `${baseUrl}/api/webhooks/tencent-meeting?check_str=${encodeURIComponent(b64Check)}`,
        { headers: { timestamp: ts, nonce, signature: '0000000000000000000000000000000000000000' } }
      );
      assert.equal(getBad.status, 401);

      // Verify AES-256-CBC envelope decryption directly
      const random16 = crypto.randomBytes(16);
      const msgBuf = Buffer.from(plainCheck, 'utf8');
      const lenBuf = Buffer.alloc(4);
      lenBuf.writeUInt32BE(msgBuf.length, 0);
      const tail = Buffer.from(appId, 'utf8');
      const rawPlain = Buffer.concat([random16, lenBuf, msgBuf, tail]);
      const blockSize = 32;
      const padLen = blockSize - (rawPlain.length % blockSize);
      const padded = Buffer.concat([rawPlain, Buffer.alloc(padLen, padLen)]);
      const cipher = crypto.createCipheriv('aes-256-cbc', rawAesKey, rawAesKey.subarray(0, 16));
      cipher.setAutoPadding(false);
      const encryptedB64 = Buffer.concat([cipher.update(padded), cipher.final()]).toString('base64');
      assert.equal(decodeTencentMeetingWebhookBlob(encryptedB64, encodingAesKey), plainCheck);

      // 2f. Official POST two-stage recording.trans-completed Webhook triggers real REST pull
      const whEvent = {
        event: 'recording.trans-completed',
        payload: [
          {
            meeting_info: {
              meeting_id: 'MT-99887766',
              meeting_code: '654321987',
              subject: 'Q4 供应链与 ERP 性能攻坚例会',
            },
            recording_files: [{ record_file_id: 'REC-FILE-WEBHOOK-02' }],
          },
        ],
      };
      const encodedPayload = Buffer.from(JSON.stringify(whEvent), 'utf8').toString('base64');
      const postSig = computeTencentMeetingWebhookSha1(webhookToken, ts, nonce, encodedPayload);
      const whPostRes = await fetch(`${baseUrl}/api/webhooks/tencent-meeting`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          timestamp: ts,
          nonce,
          signature: postSig,
        },
        body: JSON.stringify({ payload: encodedPayload }),
      });
      assert.equal(whPostRes.status, 200);
      const whPostJson = (await whPostRes.json()) as {
        code: number;
        event: string;
        pullResult: { ok: boolean; recordFileId: string; paragraphCount: number };
      };
      assert.equal(whPostJson.code, 0);
      assert.equal(whPostJson.event, 'recording.trans-completed');
      assert.equal(whPostJson.pullResult.ok, true);
      assert.equal(whPostJson.pullResult.recordFileId, 'REC-FILE-WEBHOOK-02');
      assert.equal(whPostJson.pullResult.paragraphCount, 2);
      assert.ok(verifiedRestCalls >= 4, 'Mock Tencent Meeting server must have verified official REST signatures');
    } finally {
      server.close();
      mockTmServer.close();
      haflow.db.close();
    }
  });
});
