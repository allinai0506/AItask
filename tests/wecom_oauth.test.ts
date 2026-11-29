import assert from 'node:assert/strict';
import http from 'node:http';
import type net from 'node:net';
import { describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';

async function startTestServer(options?: Parameters<typeof createHAFlowApp>[0]) {
  const ctx = createHAFlowApp({ dbPath: ':memory:', ...options });
  const srv = http.createServer(ctx.app);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const addr = srv.address() as net.AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    ctx,
    baseUrl,
    close: async () => {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      ctx.db.close();
    },
  };
}

describe('WeCom Real OAuth2 Login Integration', () => {
  it('1. Enforces strict Fail-Closed (503) when WeCom OAuth2 credentials are missing', async () => {
    const prev = {
      WECOM_CORP_ID: process.env.WECOM_CORP_ID,
      WECOM_AGENT_ID: process.env.WECOM_AGENT_ID,
      WECOM_AGENT_SECRET: process.env.WECOM_AGENT_SECRET,
      APP_URL: process.env.APP_URL,
    };
    delete process.env.WECOM_CORP_ID;
    delete process.env.WECOM_AGENT_ID;
    delete process.env.WECOM_AGENT_SECRET;
    process.env.APP_URL = 'https://haflow.example.com';

    const server = await startTestServer();
    try {
      const statusRes = await fetch(`${server.baseUrl}/api/auth/status`);
      assert.equal(statusRes.status, 200);
      const statusData = (await statusRes.json()) as {
        wecomOAuth?: { configured: boolean; missingEnvVars: string[]; callbackUrl: string };
      };
      assert.ok(statusData.wecomOAuth);
      assert.equal(statusData.wecomOAuth.configured, false);
      assert.deepEqual(statusData.wecomOAuth.missingEnvVars, [
        'WECOM_CORP_ID',
        'WECOM_AGENT_ID',
        'WECOM_AGENT_SECRET',
      ]);
      assert.equal(statusData.wecomOAuth.callbackUrl, 'https://haflow.example.com/api/auth/wecom/callback');

      const urlRes = await fetch(`${server.baseUrl}/api/auth/wecom/url`);
      assert.equal(urlRes.status, 503);
      const urlData = (await urlRes.json()) as { code?: string; missingEnvVars?: string[] };
      assert.equal(urlData.code, 'WECOM_OAUTH_NOT_CONFIGURED');
      assert.equal(urlData.missingEnvVars?.length, 3);
    } finally {
      await server.close();
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('2. Executes full WeCom OAuth2 QR flow -> CSRF state check -> qyapi lookup -> single-use exchangeCode -> real Bearer session + audit', async () => {
    const prev = {
      WECOM_CORP_ID: process.env.WECOM_CORP_ID,
      WECOM_AGENT_ID: process.env.WECOM_AGENT_ID,
      WECOM_AGENT_SECRET: process.env.WECOM_AGENT_SECRET,
      APP_URL: process.env.APP_URL,
    };
    process.env.WECOM_CORP_ID = 'ww_real_corp_12345';
    process.env.WECOM_AGENT_ID = '1000042';
    process.env.WECOM_AGENT_SECRET = 'sec_real_wecom_agent_987654';
    process.env.APP_URL = 'https://haflow.example.com';

    const calledUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calledUrls.push(url);
      if (url.startsWith('https://qyapi.weixin.qq.com/cgi-bin/gettoken')) {
        return new Response(
          JSON.stringify({ errcode: 0, errmsg: 'ok', access_token: 'wecom_access_token_xyz' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('https://qyapi.weixin.qq.com/cgi-bin/auth/getuserinfo')) {
        if (url.includes('code=code_unmapped_user')) {
          return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok', userid: 'unknown_outsider_99' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok', userid: 'lin.zy' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('https://qyapi.weixin.qq.com/cgi-bin/user/get')) {
        if (url.includes('userid=unknown_outsider_99')) {
          return new Response(
            JSON.stringify({
              errcode: 0,
              errmsg: 'ok',
              userid: 'unknown_outsider_99',
              name: '外部未知人员',
              email: 'outsider@other.org',
              status: 1,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            errcode: 0,
            errmsg: 'ok',
            userid: 'lin.zy',
            name: '林知远',
            email: 'lin.zy@xinghai.cn',
            status: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const server = await startTestServer({ fetchImpl: mockFetch });
    try {
      // 1. Auth status confirms WeCom OAuth2 is configured
      const statusRes = await fetch(`${server.baseUrl}/api/auth/status`);
      const statusData = (await statusRes.json()) as { wecomOAuth?: { configured: boolean } };
      assert.equal(statusData.wecomOAuth?.configured, true);

      // 2. Request real WeCom QR connect URL + inline embedUrl + opaque pollToken
      const urlRes = await fetch(
        `${server.baseUrl}/api/auth/wecom/url?openerOrigin=${encodeURIComponent('https://haflow.example.com')}`
      );
      assert.equal(urlRes.status, 200);
      const { url, embedUrl, pollToken } = (await urlRes.json()) as {
        url: string;
        embedUrl: string;
        pollToken: string;
      };
      assert.ok(pollToken && pollToken.length >= 32, 'pollToken 必须是高熵随机值');
      const parsed = new URL(url);
      assert.equal(parsed.origin, 'https://open.work.weixin.qq.com');
      assert.equal(parsed.pathname, '/wwopen/sso/qrConnect');
      assert.equal(parsed.searchParams.get('appid'), 'ww_real_corp_12345');
      assert.equal(parsed.searchParams.get('agentid'), '1000042');
      assert.equal(parsed.searchParams.get('redirect_uri'), 'https://haflow.example.com/api/auth/wecom/callback');
      const parsedEmbed = new URL(embedUrl);
      assert.equal(parsedEmbed.searchParams.get('login_type'), 'jssdk');
      assert.equal(parsedEmbed.searchParams.get('self_redirect'), 'true');
      const state = parsed.searchParams.get('state') || '';
      assert.ok(state.length >= 32, 'state 必须是高熵随机值');

      // Poll before callback completes must report pending
      const prePollRes = await fetch(`${server.baseUrl}/api/auth/wecom/poll?pollToken=${encodeURIComponent(pollToken)}`);
      assert.equal(prePollRes.status, 200);
      assert.deepEqual(await prePollRes.json(), { status: 'pending' });

      // 3. Invalid CSRF state must be rejected cleanly
      const badStateRes = await fetch(`${server.baseUrl}/api/auth/wecom/callback?code=any&state=forged_state`);
      assert.equal(badStateRes.status, 400);
      const badStateHtml = await badStateRes.text();
      assert.ok(badStateHtml.includes('WECOM_OAUTH_ERROR'));

      // 4. Valid callback (also testing trailing-slash tolerance) returns HTML with single-use exchangeCode
      const cbRes = await fetch(
        `${server.baseUrl}/api/auth/wecom/callback/?code=valid_wecom_code_1&state=${encodeURIComponent(state)}`
      );
      assert.equal(cbRes.status, 200);
      const cbHtml = await cbRes.text();
      assert.ok(cbHtml.includes('WECOM_OAUTH_CALLBACK'));
      const match = cbHtml.match(/"exchangeCode":"([a-f0-9]+)"/);
      assert.ok(match && match[1], '回调页面必须包含一次性 exchangeCode');
      const exchangeCode = match[1];

      // Poll after callback completes delivers exchangeCode (even when COOP severs window.opener) & is strictly single-use
      const postPollRes = await fetch(`${server.baseUrl}/api/auth/wecom/poll?pollToken=${encodeURIComponent(pollToken)}`);
      assert.equal(postPollRes.status, 200);
      const postPollData = (await postPollRes.json()) as { status: string; exchangeCode?: string };
      assert.equal(postPollData.status, 'success');
      assert.equal(postPollData.exchangeCode, exchangeCode);

      const secondPollRes = await fetch(`${server.baseUrl}/api/auth/wecom/poll?pollToken=${encodeURIComponent(pollToken)}`);
      assert.deepEqual(await secondPollRes.json(), { status: 'expired' });

      // Confirm real WeCom API endpoints were invoked
      assert.ok(calledUrls.some((u) => u.includes('/cgi-bin/gettoken')));
      assert.ok(calledUrls.some((u) => u.includes('/cgi-bin/auth/getuserinfo')));
      assert.ok(calledUrls.some((u) => u.includes('/cgi-bin/user/get')));

      // 5. Replaying the same state must fail
      const replayStateRes = await fetch(
        `${server.baseUrl}/api/auth/wecom/callback?code=valid_wecom_code_1&state=${encodeURIComponent(state)}`
      );
      assert.equal(replayStateRes.status, 400);

      // 6. Exchange one-time code for real server-side Bearer token
      const exchangeRes = await fetch(`${server.baseUrl}/api/auth/wecom/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ exchangeCode }),
      });
      assert.equal(exchangeRes.status, 200);
      const exchangeData = (await exchangeRes.json()) as {
        token: string;
        user: { id: string; email: string; name: string };
        role: { code: string };
      };
      assert.ok(exchangeData.token.length >= 64);
      assert.equal(exchangeData.user.email, 'lin.zy@xinghai.cn');
      assert.equal(exchangeData.role.code, 'DEPT_LEAD');

      // 7. Replaying exchangeCode must be rejected (401)
      const replayExchangeRes = await fetch(`${server.baseUrl}/api/auth/wecom/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ exchangeCode }),
      });
      assert.equal(replayExchangeRes.status, 401);

      // 8. Issued Bearer token authenticates real protected routes & wrote audit log
      const meRes = await fetch(`${server.baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${exchangeData.token}` },
      });
      assert.equal(meRes.status, 200);
      const meData = (await meRes.json()) as { user: { id: string } };
      assert.equal(meData.user.id, exchangeData.user.id);

      const audits = server.ctx.db.getAuditLogs();
      assert.ok(
        audits.some((a) => a.actorId === exchangeData.user.id && a.action.includes('企业微信 OAuth2')),
        '企业微信登录必须写入不可变审计日志'
      );

      // 9. Unmapped WeCom user must be rejected (no auto privilege escalation) and propagated via pollToken
      const urlRes2 = await fetch(`${server.baseUrl}/api/auth/wecom/url`);
      const { url: url2, pollToken: pollToken2 } = (await urlRes2.json()) as { url: string; pollToken: string };
      const state2 = new URL(url2).searchParams.get('state') || '';
      const unmappedCb = await fetch(
        `${server.baseUrl}/api/auth/wecom/callback?code=code_unmapped_user&state=${encodeURIComponent(state2)}`
      );
      assert.equal(unmappedCb.status, 400);
      const unmappedHtml = await unmappedCb.text();
      assert.ok(unmappedHtml.includes('WECOM_USER_NOT_MAPPED'));

      const errPollRes = await fetch(`${server.baseUrl}/api/auth/wecom/poll?pollToken=${encodeURIComponent(pollToken2)}`);
      const errPollData = (await errPollRes.json()) as { status: string; code?: string };
      assert.equal(errPollData.status, 'error');
      assert.equal(errPollData.code, 'WECOM_USER_NOT_MAPPED');
    } finally {
      await server.close();
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
