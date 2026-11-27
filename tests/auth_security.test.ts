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
});
