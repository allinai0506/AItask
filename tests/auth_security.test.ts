import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { DEV_DEMO_PASSWORD, hashLegacyPassword } from '../server/db/seedBootstrap';
import { EnterpriseLLMClient } from '../server/llm/llmClient';

async function apiReq(
  baseUrl: string,
  method: string,
  urlPath: string,
  token?: string,
  body?: unknown
): Promise<{ status: number; data: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const resp = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await resp.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { raw: text };
  }
  return { status: resp.status, data };
}

describe('P0 Authentication Security & Session Hardening Suite', () => {
  let tmpDir: string;
  let server: http.Server;
  let baseUrl: string;
  let haflow: ReturnType<typeof createHAFlowApp>;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-auth-test-'));
    const dbPath = path.join(tmpDir, 'auth-test.sqlite');
    const offlineLlm = new EnterpriseLLMClient();
    haflow = createHAFlowApp({ dbPath, llmClient: offlineLlm });

    server = http.createServer(haflow.app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    haflow.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. Rejects passwordless login by userId alone and protects /api/auth/directory', async () => {
    const noPwd = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, { userId: 'usr-lin' });
    assert.equal(noPwd.status, 400);
    assert.equal(noPwd.data.code, 'PASSWORD_REQUIRED');

    const emptyPwd = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
      identifier: 'lin.zy@xinghai.cn',
      password: '',
    });
    assert.equal(emptyPwd.status, 400);
    assert.equal(emptyPwd.data.code, 'PASSWORD_REQUIRED');

    const unauthDir = await apiReq(baseUrl, 'GET', '/api/auth/directory');
    assert.equal(unauthDir.status, 401);
  });

  it('2. Stores passwords using per-user unique random Salt + scrypt hash', async () => {
    const u1 = haflow.db.getUserWithPasswordByIdOrEmail('usr-shen');
    const u2 = haflow.db.getUserWithPasswordByIdOrEmail('usr-lin');
    assert.ok(u1 && u2);
    assert.match(u1.passwordHash, /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
    assert.match(u2.passwordHash, /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
    // Same dev password must produce completely different salted hashes
    assert.notEqual(u1.passwordHash, u2.passwordHash);
    const salt1 = u1.passwordHash.split('$')[1];
    const salt2 = u2.passwordHash.split('$')[1];
    assert.notEqual(salt1, salt2);
  });

  it('3. Transparently migrates legacy static-salt password hashes on successful login', async () => {
    // Simulate a legacy DB user record hashed with the old static salt
    const legacyHash = hashLegacyPassword('legacyPass99');
    haflow.db.updateUserPasswordHash('usr-chen', legacyHash);

    const beforeRow = haflow.db.getUserWithPasswordByIdOrEmail('usr-chen');
    assert.equal(beforeRow?.passwordHash, legacyHash);
    assert.ok(!beforeRow?.passwordHash.startsWith('scrypt$'));

    const loginRes = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
      identifier: 'chen.mo@xinghai.cn',
      password: 'legacyPass99',
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.data.passwordMigrated, true);
    assert.ok(typeof loginRes.data.token === 'string' && loginRes.data.token.length > 20);

    const afterRow = haflow.db.getUserWithPasswordByIdOrEmail('usr-chen');
    assert.ok(afterRow);
    assert.match(afterRow.passwordHash, /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
    assert.notEqual(afterRow.passwordHash, legacyHash);

    // Subsequent login works against migrated salted hash without re-migration
    const secondLogin = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
      identifier: 'chen.mo@xinghai.cn',
      password: 'legacyPass99',
    });
    assert.equal(secondLogin.status, 200);
    assert.equal(secondLogin.data.passwordMigrated, false);
  });

  it('4. Enforces login failure rate-limiting / lockout after 5 consecutive wrong passwords', async () => {
    for (let i = 1; i <= 4; i++) {
      const fail = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
        identifier: 'he.sm@xinghai.cn',
        password: 'WrongPassword1',
      });
      assert.equal(fail.status, 401);
      assert.equal(fail.data.code, 'INVALID_CREDENTIALS');
      assert.equal(fail.data.remainingAttempts, 5 - i);
    }

    // 5th failed attempt locks the account
    const fifth = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
      identifier: 'he.sm@xinghai.cn',
      password: 'WrongPassword1',
    });
    assert.equal(fifth.status, 429);
    assert.equal(fifth.data.code, 'AUTH_LOCKED');

    // Even the correct password must be rejected while locked
    const duringLock = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
      identifier: 'he.sm@xinghai.cn',
      password: DEV_DEMO_PASSWORD,
    });
    assert.equal(duringLock.status, 429);
    assert.equal(duringLock.data.code, 'AUTH_LOCKED');

    const lockAudits = haflow.db.getAuditLogs(20).filter((e) => e.action === '连续登录失败触发账号锁定');
    assert.ok(lockAudits.length >= 1);
  });

  it('5. Supports real logout revocation, absolute expiration, idle timeout, and password rotation', async () => {
    const login1 = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
      identifier: 'lin.zy@xinghai.cn',
      password: DEV_DEMO_PASSWORD,
    });
    assert.equal(login1.status, 200);
    const token1 = String(login1.data.token);

    const me1 = await apiReq(baseUrl, 'GET', '/api/auth/me', token1);
    assert.equal(me1.status, 200);

    // Explicit logout immediately revokes token
    const logoutRes = await apiReq(baseUrl, 'POST', '/api/auth/logout', token1);
    assert.equal(logoutRes.status, 200);

    const afterLogout = await apiReq(baseUrl, 'GET', '/api/auth/me', token1);
    assert.equal(afterLogout.status, 401);

    // Test password change revokes other concurrent sessions
    const sessionA = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
      identifier: 'lin.zy@xinghai.cn',
      password: DEV_DEMO_PASSWORD,
    });
    const sessionB = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
      identifier: 'lin.zy@xinghai.cn',
      password: DEV_DEMO_PASSWORD,
    });
    const tokenA = String(sessionA.data.token);
    const tokenB = String(sessionB.data.token);

    const changeRes = await apiReq(baseUrl, 'POST', '/api/auth/change-password', tokenA, {
      currentPassword: DEV_DEMO_PASSWORD,
      newPassword: 'EnterpriseNew#2027',
    });
    assert.equal(changeRes.status, 200);

    // Current sessionA remains valid; other sessionB is revoked
    assert.equal((await apiReq(baseUrl, 'GET', '/api/auth/me', tokenA)).status, 200);
    assert.equal((await apiReq(baseUrl, 'GET', '/api/auth/me', tokenB)).status, 401);

    // Old password no longer works
    const oldPwdLogin = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
      identifier: 'lin.zy@xinghai.cn',
      password: DEV_DEMO_PASSWORD,
    });
    assert.equal(oldPwdLogin.status, 401);

    // Simulate idle timeout on tokenA by backdating last_active_at in SQLite
    const oldIdleIso = new Date(Date.now() - 180 * 60 * 1000).toISOString();
    haflow.db.db.prepare('UPDATE sessions SET last_active_at = ? WHERE user_id = ?').run(oldIdleIso, 'usr-lin');
    const afterIdle = await apiReq(baseUrl, 'GET', '/api/auth/me', tokenA);
    assert.equal(afterIdle.status, 401);
  });

  it('6. Production mode disables demo accounts, weak passwords, and demo DB reset, and supports one-time admin claim', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevAdminPwd = process.env.ADMIN_INITIAL_PASSWORD;
    process.env.NODE_ENV = 'production';
    delete process.env.ADMIN_INITIAL_PASSWORD;

    const prodDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-prod-auth-'));
    const prodApp = createHAFlowApp({
      dbPath: path.join(prodDir, 'prod.sqlite'),
      llmClient: new EnterpriseLLMClient(),
    });
    const prodServer = http.createServer(prodApp.app);
    await new Promise<void>((resolve) => prodServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = prodServer.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind prod test server');
    const prodUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // Auth status in production must NOT expose demo accounts and must require admin claim
      const statusRes = await apiReq(prodUrl, 'GET', '/api/auth/status');
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.data.mode, 'production');
      assert.equal(statusRes.data.allowTestAccounts, false);
      assert.equal(statusRes.data.requiresAdminClaim, true);
      assert.equal(statusRes.data.demoAccounts, undefined);

      // Demo accounts & default weak password are blocked in production
      const demoAttempt = await apiReq(prodUrl, 'POST', '/api/auth/login', undefined, {
        identifier: 'lin.zy@xinghai.cn',
        password: DEV_DEMO_PASSWORD,
      });
      assert.equal(demoAttempt.status, 403);
      assert.equal(demoAttempt.data.code, 'DEMO_ACCOUNT_DISABLED_IN_PRODUCTION');

      // Weak password rejected during admin claim
      const weakClaim = await apiReq(prodUrl, 'POST', '/api/auth/claim-admin', undefined, {
        newPassword: 'haflow123',
      });
      assert.equal(weakClaim.status, 400);

      // Strong password claim succeeds once
      const strongClaim = await apiReq(prodUrl, 'POST', '/api/auth/claim-admin', undefined, {
        newPassword: 'ProdAdmin!9876Strong',
      });
      assert.equal(strongClaim.status, 201);
      assert.equal(strongClaim.data.adminEmail, 'shen.mz@xinghai.cn');

      // Second claim attempt is permanently locked (403)
      const secondClaim = await apiReq(prodUrl, 'POST', '/api/auth/claim-admin', undefined, {
        newPassword: 'AnotherStrong!9999',
      });
      assert.equal(secondClaim.status, 403);

      // Claimed admin can log in with the new strong password
      const adminLogin = await apiReq(prodUrl, 'POST', '/api/auth/login', undefined, {
        identifier: 'shen.mz@xinghai.cn',
        password: 'ProdAdmin!9876Strong',
      });
      assert.equal(adminLogin.status, 200);
      const adminToken = String(adminLogin.data.token);

      // Production MUST block demo DB reset even for EXECUTIVE
      const resetAttempt = await apiReq(prodUrl, 'POST', '/api/admin/reset', adminToken);
      assert.equal(resetAttempt.status, 403);
    } finally {
      await new Promise<void>((resolve) => prodServer.close(() => resolve()));
      prodApp.db.close();
      fs.rmSync(prodDir, { recursive: true, force: true });
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevAdminPwd === undefined) delete process.env.ADMIN_INITIAL_PASSWORD;
      else process.env.ADMIN_INITIAL_PASSWORD = prevAdminPwd;
    }
  });

  it('7. Blocks identity impersonation via forged headers (X-User-Id/X-Role) or spoofed body actorId/userId', async () => {
    // 1. Forged executive headers WITHOUT valid Bearer token MUST be rejected with 401
    const spoofedUnauth = await fetch(`${baseUrl}/api/audit-logs`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-User-Id': 'usr-shen',
        'X-Role': 'EXECUTIVE',
        'X-Actor-Id': 'usr-shen',
      },
    });
    assert.equal(spoofedUnauth.status, 401, '伪造身份请求头不得绕过服务端令牌认证');

    // 2. Forged Bearer token MUST be rejected with 401
    const fakeTokenRes = await apiReq(baseUrl, 'GET', '/api/auth/me', 'forged-executive-token-000000');
    assert.equal(fakeTokenRes.status, 401);

    // 3. Authenticated MEMBER (usr-sun) sending forged X-User-Id=usr-shen & body actorId=usr-shen
    //    MUST still be resolved strictly as usr-sun, denied privileged endpoints (403), and audited as usr-sun!
    const memberLogin = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
      identifier: 'sun.yue@xinghai.cn',
      password: DEV_DEMO_PASSWORD,
    });
    assert.equal(memberLogin.status, 200);
    const memberToken = String(memberLogin.data.token);

    const escalatedAuditAttempt = await fetch(`${baseUrl}/api/audit-logs`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${memberToken}`,
        'X-User-Id': 'usr-shen',
        'X-Role': 'EXECUTIVE',
      },
    });
    assert.equal(escalatedAuditAttempt.status, 403, '普通员工伪造高管请求头仍必须被拦截 403');

    // Spoofing userId=usr-shen on personal summary endpoint MUST be blocked with 403
    const spoofSummary = await apiReq(baseUrl, 'POST', '/api/analytics/personal-summary', memberToken, {
      userId: 'usr-shen',
      actorId: 'usr-shen',
    });
    assert.equal(spoofSummary.status, 403, '普通员工不得冒充读取企业高管个人数据');

    // Spoofing actorId/actorName when submitting a signal MUST record real authenticated user (usr-sun), NOT usr-shen
    const spoofSignalResp = await fetch(`${baseUrl}/api/signals/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${memberToken}`,
        'X-User-Id': 'usr-shen',
      },
      body: JSON.stringify({
        title: '身份冒充防伪造信号验证',
        rawContent: '验证服务端仅信任会话令牌绑定的真实操作者身份',
        sourceSystem: '人工提交',
        actorId: 'usr-shen',
        actorName: '沈明哲',
      }),
    });
    assert.equal(spoofSignalResp.status, 201);
    const createdSig = (await spoofSignalResp.json()) as { id: string };
    const sigAudit = haflow.db
      .getAuditLogs(20)
      .find((ev) => ev.entityType === 'Signal' && ev.entityId === createdSig.id);
    assert.ok(sigAudit, '提交信号必须落盘审计记录');
    assert.equal(sigAudit.actorId, 'usr-sun', '审计记录中的操作者必须为真实认证用户 usr-sun，绝非伪造的 usr-shen');
    assert.notEqual(sigAudit.actorName, '沈明哲');
  });

  it('8. Recovers HMAC-signed sessions across fresh ephemeral DB cold starts and supports HttpOnly cookie auth with CSRF guard', async () => {
    const prevSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = 'test-cloud-run-session-secret-0123456789abcdef';

    const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-coldstart-a-'));
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-coldstart-b-'));
    const appA = createHAFlowApp({ dbPath: path.join(dirA, 'a.sqlite'), llmClient: new EnterpriseLLMClient() });
    const appB = createHAFlowApp({ dbPath: path.join(dirB, 'b.sqlite'), llmClient: new EnterpriseLLMClient() });
    const srvA = http.createServer(appA.app);
    const srvB = http.createServer(appB.app);
    await new Promise<void>((resolve) => srvA.listen(0, '127.0.0.1', () => resolve()));
    await new Promise<void>((resolve) => srvB.listen(0, '127.0.0.1', () => resolve()));
    const addrA = srvA.address();
    const addrB = srvB.address();
    if (!addrA || typeof addrA === 'string' || !addrB || typeof addrB === 'string') {
      throw new Error('Failed to bind cold-start test servers');
    }
    const urlA = `http://127.0.0.1:${addrA.port}`;
    const urlB = `http://127.0.0.1:${addrB.port}`;

    try {
      // 1. Login on instance A -> receives signed hf1 token + HttpOnly cookie (HTTPS proxy sets Secure; SameSite=None; Partitioned)
      const loginResp = await fetch(`${urlA}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-Proto': 'https',
        },
        body: JSON.stringify({ identifier: 'shen.mz@xinghai.cn', password: DEV_DEMO_PASSWORD }),
      });
      assert.equal(loginResp.status, 200);
      const setCookie = loginResp.headers.get('set-cookie') || '';
      assert.match(setCookie, /^haflow_session=/);
      assert.ok(setCookie.includes('HttpOnly'), '会话 Cookie 必须标记 HttpOnly');
      assert.ok(setCookie.includes('Secure'), 'HTTPS 代理下必须标记 Secure');
      assert.ok(setCookie.includes('SameSite=None'), 'HTTPS 代理下必须标记 SameSite=None');
      assert.ok(setCookie.includes('Partitioned'), 'HTTPS 代理下必须标记 Partitioned');

      const loginData = (await loginResp.json()) as { token: string };
      assert.ok(loginData.token.startsWith('hf1.'), '签发的令牌应为 hf1 签名格式');
      const cookiePair = setCookie.split(';')[0];

      // 2. Simulate Cloud Run scale-to-zero cold start: send cookie to brand-new instance B (empty sessions table!)
      const restoreResp = await fetch(`${urlB}/api/auth/session`, {
        method: 'GET',
        headers: { Cookie: cookiePair },
      });
      assert.equal(restoreResp.status, 200);
      const restoreData = (await restoreResp.json()) as {
        authenticated: boolean;
        token?: string;
        user?: { id: string };
      };
      assert.equal(restoreData.authenticated, true, '新容器冷启动后应通过签名令牌自动恢复会话');
      assert.equal(restoreData.user?.id, 'usr-shen');
      assert.equal(restoreData.token, loginData.token);

      // 3. Cookie-authenticated GET works on instance B
      const meByCookie = await fetch(`${urlB}/api/auth/me`, {
        method: 'GET',
        headers: { Cookie: cookiePair },
      });
      assert.equal(meByCookie.status, 200);

      // 4. CSRF guard blocks cross-origin or headerless cookie-authenticated mutations (403)
      const csrfBadOrigin = await fetch(`${urlB}/api/signals/ingest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
          Origin: 'https://evil.example.com',
        },
        body: JSON.stringify({ title: 'csrf', rawContent: 'csrf', sourceSystem: '人工提交' }),
      });
      assert.equal(csrfBadOrigin.status, 403, '跨站 Origin 的 Cookie 写请求必须被 403 拦截');

      const csrfNoHeader = await fetch(`${urlB}/api/signals/ingest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
        },
        body: JSON.stringify({ title: 'csrf', rawContent: 'csrf', sourceSystem: '人工提交' }),
      });
      assert.equal(csrfNoHeader.status, 403, '缺少 Origin 与 X-Requested-With 的 Cookie 写请求必须被 403 拦截');

      // Same-origin / X-Requested-With cookie mutation succeeds
      const csrfValid = await fetch(`${urlB}/api/signals/ingest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
          'X-Requested-With': 'HAFlow',
        },
        body: JSON.stringify({ title: '同源 Cookie 写入验证', rawContent: '验证通过', sourceSystem: '人工提交' }),
      });
      assert.equal(csrfValid.status, 201);

      // 5. Tampered signed token is strictly rejected with 401
      const parts = loginData.token.split('.');
      const tamperedToken = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -4)}AAAA`;
      const tamperedRes = await apiReq(urlB, 'GET', '/api/auth/me', tamperedToken);
      assert.equal(tamperedRes.status, 401);

      // 6. Logout on instance B revokes session tombstone AND clears HttpOnly cookie
      const logoutResp = await fetch(`${urlB}/api/auth/logout`, {
        method: 'POST',
        headers: {
          Cookie: cookiePair,
          'X-Requested-With': 'HAFlow',
        },
      });
      assert.equal(logoutResp.status, 200);
      const clearHeader = logoutResp.headers.get('set-cookie') || '';
      assert.ok(clearHeader.includes('haflow_session=') && clearHeader.includes('Max-Age=0'));

      // Replaying revoked signed token on instance B MUST fail with 401 (cannot re-hydrate revoked tombstone)
      const replayAfterLogout = await apiReq(urlB, 'GET', '/api/auth/me', loginData.token);
      assert.equal(replayAfterLogout.status, 401);
    } finally {
      await new Promise<void>((resolve) => srvA.close(() => resolve()));
      await new Promise<void>((resolve) => srvB.close(() => resolve()));
      appA.db.close();
      appB.db.close();
      fs.rmSync(dirA, { recursive: true, force: true });
      fs.rmSync(dirB, { recursive: true, force: true });
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });
});
