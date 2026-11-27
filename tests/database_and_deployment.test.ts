import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { HAFlowDatabase } from '../server/db/database';
import { shiftDate } from '../server/db/seedBootstrap';
import { EnterpriseLLMClient } from '../server/llm/llmClient';
import { validateRuntimeSecurityConfig } from '../server/security/runtimeConfig';

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

async function apiReq(
  baseUrl: string,
  method: string,
  reqPath: string,
  token?: string,
  body?: unknown
): Promise<{ status: number; data: Record<string, unknown>; text: string }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data, text };
}

async function login(baseUrl: string, email: string, password = DEMO_PASSWORD): Promise<string> {
  const res = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, { email, password });
  assert.equal(res.status, 200, `登录 ${email} 应成功，实际 ${res.status}: ${res.text}`);
  return String(res.data.token);
}

async function getFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr !== 'object') {
        srv.close();
        reject(new Error('failed to allocate free port'));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health/ready`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health/ready`);
}

async function stopChildGracefully(child: ChildProcess): Promise<number | null> {
  return await new Promise((resolve) => {
    if (child.exitCode !== null) {
      resolve(child.exitCode);
      return;
    }
    const killTimer = setTimeout(() => {
      child.kill('SIGKILL');
    }, 8000);
    killTimer.unref();
    child.once('exit', (code) => {
      clearTimeout(killTimer);
      resolve(code);
    });
    child.kill('SIGTERM');
  });
}

describe('Database Persistence, Migrations, Backup/Restore, Secrets & Production Deployment', () => {
  it('1. Enforces SQLite WAL durability pragmas and applies all 10 migrations idempotently', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-mig-'));
    const dbFile = path.join(tmpDir, 'haflow.sqlite');
    try {
      const db1 = new HAFlowDatabase(dbFile);
      const diag1 = db1.getPersistenceDiagnostics({ runIntegrityCheck: true });
      assert.equal(diag1.ok, true);
      assert.equal(diag1.persistenceMode, 'sqlite_file');
      assert.equal(diag1.journalMode.toLowerCase(), 'wal');
      assert.equal(diag1.foreignKeys, true);
      assert.equal(diag1.synchronousMode, 2, 'synchronous 应为 FULL (2)');
      assert.ok(diag1.busyTimeoutMs >= 5000, 'busy_timeout 应至少 5000ms');
      assert.equal(diag1.integrityOk, true);

      const migrationFiles = fs
        .readdirSync(path.resolve(process.cwd(), 'db', 'migrations'))
        .filter((f) => f.endsWith('.sql'))
        .sort();
      assert.equal(diag1.appliedMigrationsCount, migrationFiles.length);
      assert.deepEqual(diag1.appliedMigrations, migrationFiles);
      assert.equal(diag1.latestMigration, migrationFiles[migrationFiles.length - 1]);
      db1.close();

      // Re-opening must be strictly idempotent without re-running migrations or duplicating seed rows
      const db2 = new HAFlowDatabase(dbFile);
      const diag2 = db2.getPersistenceDiagnostics({ runIntegrityCheck: true });
      assert.equal(diag2.appliedMigrationsCount, migrationFiles.length);
      assert.equal(diag2.integrityOk, true);
      assert.equal(db2.getUsers().length, 12);
      db2.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('2. Preserves business data, active SQLite sessions, and append-only audit chain across server restarts', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-restart-'));
    const dbFile = path.join(tmpDir, 'persist.sqlite');
    try {
      // Boot 1
      const ctx1 = createHAFlowApp({ dbPath: dbFile });
      const srv1 = http.createServer(ctx1.app);
      await new Promise<void>((resolve) => srv1.listen(0, '127.0.0.1', () => resolve()));
      const addr1 = srv1.address() as net.AddressInfo;
      const url1 = `http://127.0.0.1:${addr1.port}`;

      const execToken = await login(url1, 'shen.mz@xinghai.cn');
      const prjRes = await apiReq(url1, 'POST', '/api/projects', execToken, {
        name: '重启持久化核验专项',
        objective: '验证项目、任务、会话与审计链在服务重启后零丢失',
        ownerId: 'usr-shen',
        departmentId: 'dept-prod',
        memberIds: ['usr-shen', 'usr-lin'],
        startDate: shiftDate(-2),
        endDate: shiftDate(10),
        priority: 'P1',
      });
      assert.equal(prjRes.status, 201);
      const projectId = String(prjRes.data.id);

      const wiRes = await apiReq(url1, 'POST', '/api/workitems', execToken, {
        title: '持久化重启校验任务',
        description: '用于验证 SQLite WAL 重启落盘',
        objective: '确保重启后记录和审计链完全一致',
        ownerId: 'usr-shen',
        assigneeType: 'human',
        assigneeId: 'usr-lin',
        departmentId: 'dept-prod',
        startDate: shiftDate(-1),
        dueDate: shiftDate(5),
        priority: 'P1',
        acceptanceCriteria: '重启后可完整读取该任务且审计完整性为 ok',
        projectId,
      });
      assert.equal(wiRes.status, 201);
      const workItemId = String(wiRes.data.id);
      const auditCountBeforeRestart = ctx1.db.getAuditLogCount();

      await new Promise<void>((resolve) => srv1.close(() => resolve()));
      ctx1.db.close(); // Runs WAL checkpoint + clean close

      // Boot 2 against same SQLite file
      const ctx2 = createHAFlowApp({ dbPath: dbFile });
      const srv2 = http.createServer(ctx2.app);
      await new Promise<void>((resolve) => srv2.listen(0, '127.0.0.1', () => resolve()));
      const addr2 = srv2.address() as net.AddressInfo;
      const url2 = `http://127.0.0.1:${addr2.port}`;

      // Existing session token must remain valid after restart!
      const meRes = await apiReq(url2, 'GET', '/api/auth/me', execToken);
      assert.equal(meRes.status, 200, '重启后原有 SQLite 会话应继续有效');
      assert.equal((meRes.data.user as { id: string }).id, 'usr-shen');

      const wiCheck = await apiReq(url2, 'GET', `/api/workitems/${workItemId}`, execToken);
      assert.equal(wiCheck.status, 200);
      assert.equal(wiCheck.data.title, '持久化重启校验任务');
      assert.equal(wiCheck.data.projectId, projectId);

      assert.ok(ctx2.db.getAuditLogCount() >= auditCountBeforeRestart);
      const integrity = ctx2.db.verifyAuditLogIntegrity();
      assert.equal(integrity.chainValid, true, '重启后只追加审计哈希链必须保持完整');
      assert.equal(integrity.appendOnlyProtected, true, '只追加审计触发器保护必须有效');

      await new Promise<void>((resolve) => srv2.close(() => resolve()));
      ctx2.db.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('3. Performs real online SQLite backup (VACUUM INTO), RBAC & path-traversal guards, tamper detection, and verified restore', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-bkp-'));
    const dbFile = path.join(tmpDir, 'prod.sqlite');
    const prevBackupDir = process.env.DB_BACKUP_DIR;
    const backupDir = path.join(tmpDir, 'backups');
    process.env.DB_BACKUP_DIR = backupDir;

    try {
      const ctx = createHAFlowApp({ dbPath: dbFile });
      const srv = http.createServer(ctx.app);
      await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
      const addr = srv.address() as net.AddressInfo;
      const url = `http://127.0.0.1:${addr.port}`;

      const execToken = await login(url, 'shen.mz@xinghai.cn');
      const memberToken = await login(url, 'he.sm@xinghai.cn');
      const leadToken = await login(url, 'lin.zy@xinghai.cn');

      // RBAC check: MEMBER & DEPT_LEAD must be denied 403
      assert.equal((await apiReq(url, 'POST', '/api/admin/db/backup', memberToken, { label: 'bad' })).status, 403);
      assert.equal((await apiReq(url, 'POST', '/api/admin/db/backup', leadToken, { label: 'bad' })).status, 403);
      assert.equal((await apiReq(url, 'GET', '/api/admin/db/status', memberToken)).status, 403);

      // Create critical business item BEFORE backup
      const prjRes = await apiReq(url, 'POST', '/api/projects', execToken, {
        name: '备份恢复核验项目',
        objective: '验证备份快照能精确恢复历史业务数据',
        ownerId: 'usr-shen',
        departmentId: 'dept-prod',
        memberIds: ['usr-shen'],
        startDate: shiftDate(-2),
        endDate: shiftDate(10),
        priority: 'P0',
      });
      assert.equal(prjRes.status, 201);
      const prjId = String(prjRes.data.id);

      const wiRes = await apiReq(url, 'POST', '/api/workitems', execToken, {
        title: '备份前核心业务任务',
        description: '必须通过恢复找回',
        objective: '验证灾难恢复',
        ownerId: 'usr-shen',
        assigneeType: 'human',
        assigneeId: 'usr-shen',
        departmentId: 'dept-prod',
        startDate: shiftDate(-1),
        dueDate: shiftDate(5),
        priority: 'P0',
        acceptanceCriteria: '恢复后标题与ID完整还原',
        projectId: prjId,
      });
      assert.equal(wiRes.status, 201);
      const wiId = String(wiRes.data.id);

      // Trigger online hot backup via EXECUTIVE API
      const bkpRes = await apiReq(url, 'POST', '/api/admin/db/backup', execToken, { label: 'pre_disaster' });
      assert.equal(bkpRes.status, 201);
      const backupFileName = String(bkpRes.data.fileName);
      assert.equal(bkpRes.data.integrityOk, true);
      assert.ok(String(bkpRes.data.sha256).length === 64);

      // Verify valid backup via API
      const verifyRes = await apiReq(url, 'POST', '/api/admin/db/verify-backup', execToken, {
        fileName: backupFileName,
      });
      assert.equal(verifyRes.status, 200);
      assert.equal(verifyRes.data.valid, true);
      assert.equal(verifyRes.data.checksumMatched, true);

      // Path traversal attempt must be rejected with 400
      const traversalRes = await apiReq(url, 'POST', '/api/admin/db/verify-backup', execToken, {
        fileName: '../../etc/passwd',
      });
      assert.equal(traversalRes.status, 400);

      // Simulate accidental deletion after backup
      const delRes = await apiReq(url, 'DELETE', `/api/workitems/${wiId}`, execToken);
      assert.equal(delRes.status, 200);
      assert.equal((await apiReq(url, 'GET', `/api/workitems/${wiId}`, execToken)).status, 404);

      // Stop service before offline restore
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      ctx.db.close();

      // Test tamper detection on a corrupted copy
      const tamperedName = 'tampered-copy.sqlite';
      const tamperedPath = path.join(backupDir, tamperedName);
      fs.copyFileSync(path.join(backupDir, backupFileName), tamperedPath);
      fs.copyFileSync(path.join(backupDir, `${backupFileName}.meta.json`), `${tamperedPath}.meta.json`);
      fs.appendFileSync(tamperedPath, 'CORRUPTED_BYTES');
      assert.throws(
        () =>
          HAFlowDatabase.restoreFromBackup({
            backupFileName: tamperedName,
            targetDbPath: dbFile,
            backupDir,
          }),
        /SHA-256|完整性/
      );

      // Perform real verified restore from intact backup
      const restoreRes = HAFlowDatabase.restoreFromBackup({
        backupFileName,
        targetDbPath: dbFile,
        backupDir,
      });
      assert.equal(restoreRes.ok, true);
      assert.equal(restoreRes.integrityOk, true);
      assert.ok(restoreRes.preRestoreBackupPath && fs.existsSync(restoreRes.preRestoreBackupPath));

      // Re-open DB and confirm deleted task is cleanly restored!
      const restoredDb = new HAFlowDatabase(dbFile);
      const restoredWi = restoredDb.getWorkItems().find((w) => w.id === wiId);
      assert.ok(restoredWi, '恢复后必须找回误删的核心任务');
      assert.equal(restoredWi.title, '备份前核心业务任务');
      restoredDb.close();
    } finally {
      if (prevBackupDir === undefined) delete process.env.DB_BACKUP_DIR;
      else process.env.DB_BACKUP_DIR = prevBackupDir;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('4. Validates production secrets, rejects placeholders/weak admin passwords, and never leaks secrets', () => {
    const snapshot = {
      NODE_ENV: process.env.NODE_ENV,
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      ADMIN_INITIAL_PASSWORD: process.env.ADMIN_INITIAL_PASSWORD,
      DEMO_USER_PASSWORD: process.env.DEMO_USER_PASSWORD,
    };

    try {
      process.env.NODE_ENV = 'production';
      process.env.GEMINI_API_KEY = 'MY_GEMINI_API_KEY';
      process.env.ADMIN_INITIAL_PASSWORD = 'Haflow@2026';
      process.env.DEMO_USER_PASSWORD = 'dev-only-password';

      // Placeholder key must NOT mark LLM as configured
      const llmStatus = new EnterpriseLLMClient().getStatus();
      assert.equal(llmStatus.configured, false, '示例占位符 MY_GEMINI_API_KEY 不应被视为已配置');

      const report = validateRuntimeSecurityConfig({ dbPath: ':memory:', strictProduction: true });
      assert.equal(report.ok, false);
      assert.ok(report.summary.placeholderSecretsDetected.includes('GEMINI_API_KEY'));
      assert.ok(report.errors.some((e) => e.includes('占位符')));
      assert.ok(report.errors.some((e) => e.includes('ADMIN_INITIAL_PASSWORD')));
      assert.ok(report.errors.some((e) => e.includes(':memory:')));
      assert.ok(report.warnings.some((w) => w.includes('DEMO_USER_PASSWORD')));

      // Serialized report must NEVER contain actual secret strings
      const serialized = JSON.stringify(report);
      assert.ok(!serialized.includes('MY_GEMINI_API_KEY'));
      assert.ok(!serialized.includes('Haflow@2026'));
      assert.ok(!serialized.includes('dev-only-password'));

      // Valid production config passes cleanly
      process.env.GEMINI_API_KEY = '';
      process.env.ADMIN_INITIAL_PASSWORD = 'ProdStrong#2026Key';
      delete process.env.DEMO_USER_PASSWORD;
      const validReport = validateRuntimeSecurityConfig({
        dbPath: '/tmp/valid-prod.sqlite',
        strictProduction: true,
      });
      assert.equal(validReport.ok, true, `合规生产配置应通过校验，errors=${validReport.errors.join(';')}`);
      assert.equal(validReport.summary.adminInitialPasswordConfigured, true);
      assert.equal(validReport.summary.strictWebhookSignature, true);
      assert.equal(validReport.summary.demoAccountsDisabled, true);
    } finally {
      for (const [k, v] of Object.entries(snapshot)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('5. Health probes reflect live/draining states and global fault middleware isolates malformed JSON', async () => {
    let draining = false;
    const ctx = createHAFlowApp({ dbPath: ':memory:', isShuttingDown: () => draining });
    const srv = http.createServer(ctx.app);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.address() as net.AddressInfo;
    const url = `http://127.0.0.1:${addr.port}`;

    try {
      const live = await apiReq(url, 'GET', '/api/health/live');
      assert.equal(live.status, 200);
      assert.equal(live.data.ok, true);

      const ready = await apiReq(url, 'GET', '/api/health/ready');
      assert.equal(ready.status, 200);
      assert.equal(ready.data.ok, true);

      // Malformed JSON should return 400 cleanly without crashing the server
      const badJsonRes = await fetch(`${url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json',
      });
      assert.equal(badJsonRes.status, 400);

      // Server remains healthy after bad request
      assert.equal((await apiReq(url, 'GET', '/api/health')).status, 200);

      // During graceful shutdown drain, probes return 503
      draining = true;
      assert.equal((await apiReq(url, 'GET', '/api/health/live')).status, 503);
      assert.equal((await apiReq(url, 'GET', '/api/health/ready')).status, 503);
      assert.equal((await apiReq(url, 'GET', '/api/health')).status, 503);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      ctx.db.close();
    }
  });

  it('6. Production start command (NODE_ENV=production node server.ts) boots, serves health & SPA, and survives SIGTERM restart', async () => {
    const distIndex = path.resolve(process.cwd(), 'dist', 'index.html');
    const distServer = path.resolve(process.cwd(), 'dist', 'server-runtime.mjs');
    if (!fs.existsSync(distIndex) || !fs.existsSync(distServer)) {
      // Ensure dist artifacts exist before testing production `node server.ts`
      const buildProc = spawn('npm', ['run', 'build'], {
        cwd: process.cwd(),
        stdio: 'pipe',
      });
      const buildCode = await new Promise<number | null>((resolve) => buildProc.once('exit', resolve));
      assert.equal(buildCode, 0, 'npm run build 必须成功');
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-prod-spawn-'));
    const dbFile = path.join(tmpDir, 'prod-e2e.sqlite');
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const prodPassword = 'ProdExec#2026StrongPass';

    const spawnProd = () =>
      spawn(process.execPath, ['server.ts'], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          NODE_ENV: 'production',
          PORT: String(port),
          DB_PATH: dbFile,
          ADMIN_INITIAL_PASSWORD: prodPassword,
          GEMINI_API_KEY: '',
          DEMO_USER_PASSWORD: '',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

    let child1: ChildProcess | null = null;
    let child2: ChildProcess | null = null;
    try {
      // Boot 1 via actual `node server.ts`
      child1 = spawnProd();
      await waitForHealth(baseUrl);

      const health1 = await apiReq(baseUrl, 'GET', '/api/health');
      assert.equal(health1.status, 200);
      assert.equal(health1.data.ok, true);
      assert.equal(health1.data.env, 'production');
      assert.equal(health1.data.dbPath, 'prod-e2e.sqlite', '生产环境健康接口不得暴露完整服务器磁盘路径');

      // SPA HTML served in production
      const spaRes = await fetch(`${baseUrl}/`);
      assert.equal(spaRes.status, 200);
      const spaHtml = await spaRes.text();
      assert.ok(spaHtml.includes('<!doctype html>') || spaHtml.includes('<html'));

      // Authenticate as production executive and write a real project
      const execToken = await login(baseUrl, 'shen.mz@xinghai.cn', prodPassword);
      const prjRes = await apiReq(baseUrl, 'POST', '/api/projects', execToken, {
        name: '生产进程重启存活项目',
        objective: '验证真实 node server.ts 进程在 SIGTERM 重启后数据不丢失',
        ownerId: 'usr-shen',
        departmentId: 'dept-prod',
        memberIds: ['usr-shen'],
        startDate: shiftDate(-1),
        endDate: shiftDate(7),
        priority: 'P1',
      });
      assert.equal(prjRes.status, 201);
      const prjId = String(prjRes.data.id);

      // Graceful SIGTERM shutdown
      const exitCode1 = await stopChildGracefully(child1);
      child1 = null;
      assert.equal(exitCode1, 0, '收到 SIGTERM 后应优雅退出 (code 0)');

      // Boot 2 via actual `node server.ts` against same DB_PATH
      child2 = spawnProd();
      await waitForHealth(baseUrl);

      // Verify session & project survived real OS process restart
      const projectsAfter = await apiReq(baseUrl, 'GET', '/api/projects', execToken);
      assert.equal(projectsAfter.status, 200);
      const list = projectsAfter.data.projects as Array<{ id: string; name: string }>;
      assert.ok(
        list.some((p) => p.id === prjId && p.name === '生产进程重启存活项目'),
        '真实生产进程重启后项目必须完整保留'
      );

      const exitCode2 = await stopChildGracefully(child2);
      child2 = null;
      assert.equal(exitCode2, 0);
    } finally {
      if (child1) await stopChildGracefully(child1);
      if (child2) await stopChildGracefully(child2);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('7. Keeps environment variable names unified across .env.example, README.md, and docs/DEPLOYMENT.md', () => {
    const envExample = fs.readFileSync(path.resolve(process.cwd(), '.env.example'), 'utf8');
    const readme = fs.readFileSync(path.resolve(process.cwd(), 'README.md'), 'utf8');
    const deployDoc = fs.readFileSync(path.resolve(process.cwd(), 'docs', 'DEPLOYMENT.md'), 'utf8');

    // No stale HAFLOW_DB_PATH in any doc or template
    assert.ok(!envExample.includes('HAFLOW_DB_PATH'), '.env.example 不得包含旧变量名 HAFLOW_DB_PATH');
    assert.ok(!readme.includes('HAFLOW_DB_PATH'), 'README.md 不得包含旧变量名 HAFLOW_DB_PATH');
    assert.ok(!deployDoc.includes('HAFLOW_DB_PATH'), 'docs/DEPLOYMENT.md 不得包含旧变量名 HAFLOW_DB_PATH');

    // No placeholder dummy secrets in .env.example that could trip truthy checks
    assert.ok(!envExample.includes('MY_GEMINI_API_KEY'));
    assert.ok(!envExample.includes('MY_PRIVATE_LLM_API_KEY'));

    const canonicalCoreVars = [
      'NODE_ENV',
      'APP_ENV',
      'PORT',
      'APP_URL',
      'DB_PATH',
      'DB_BACKUP_DIR',
      'DB_BACKUP_RETENTION_COUNT',
      'LLM_PROVIDER',
      'LLM_MODEL',
      'GEMINI_API_KEY',
      'LLM_BASE_URL',
      'LLM_API_KEY',
      'SESSION_TTL_MINUTES',
      'SESSION_IDLE_MINUTES',
      'ADMIN_INITIAL_PASSWORD',
      'DEMO_USER_PASSWORD',
      'CONNECTOR_INTRANET_ALLOWLIST',
      'CONNECTOR_STRICT_WEBHOOK_SIGNATURE',
    ];

    for (const key of canonicalCoreVars) {
      assert.ok(envExample.includes(`${key}=`), `.env.example 缺少统一变量 ${key}`);
      assert.ok(readme.includes(key), `README.md 缺少统一变量 ${key}`);
      assert.ok(deployDoc.includes(key), `docs/DEPLOYMENT.md 缺少统一变量 ${key}`);
    }
  });
});
