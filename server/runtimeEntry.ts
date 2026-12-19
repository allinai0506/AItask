import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createHAFlowApp } from './app';
import { isProductionMode, resolveDbPath, validateRuntimeSecurityConfig } from './security/runtimeConfig';

export async function startHAFlowServer() {
  const PORT = Number(process.env.PORT) || 3000;
  const isProd = isProductionMode();
  const dbPath = resolveDbPath();

  // 1. Validate runtime secrets & persistence posture before binding port
  const secReport = validateRuntimeSecurityConfig({
    dbPath,
    strictProduction: isProd,
  });
  for (const warn of secReport.warnings) {
    console.warn(`[HAFlow][Security][WARN] ${warn}`);
  }
  if (!secReport.ok) {
    for (const err of secReport.errors) {
      console.error(`[HAFlow][Security][FATAL] ${err}`);
    }
    throw new Error(`生产安全与密钥配置校验未通过：${secReport.errors.join('；')}`);
  }

  // 2. Verify prebuilt frontend assets exist in production mode
  const distDir = path.resolve(process.cwd(), 'dist');
  const distIndexPath = path.join(distDir, 'index.html');
  if (isProd && !fs.existsSync(distIndexPath)) {
    throw new Error(
      `生产环境缺少前端构建产物 ${distIndexPath}，请先执行 "npm run build" 后再启动生产服务。`
    );
  }

  let shuttingDown = false;
  const { app, db, riskMonitor, recoveryReport, embedPolicy } = createHAFlowApp({
    dbPath,
    isShuttingDown: () => shuttingDown,
    checkStaticAssets: isProd,
  });

  // 3. Automated background risk monitor cycle every 5 minutes (unreferenced for clean shutdown)
  const riskTimer = setInterval(() => {
    if (shuttingDown) return;
    void riskMonitor
      .scanAndFollowUp({ autoRemind: true })
      .then(() => {
        if (!shuttingDown) {
          db.checkpointWal();
        }
      })
      .catch((err) => {
        console.error('[HAFlow][RiskMonitor] 后台风险巡检异常（已隔离，不影响主服务）:', err);
      });
  }, 5 * 60 * 1000);
  riskTimer.unref();

  const server = http.createServer(app);
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  let viteServer: { close: () => Promise<void> } | null = null;
  if (isProd) {
    app.use(express.static(distDir, { index: 'index.html', maxAge: '1h' }));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      if (req.path === '/embed' || req.path.startsWith('/embed/')) {
        res.setHeader('Content-Security-Policy', `frame-ancestors ${embedPolicy.frameAncestorsDirective}`);
      }
      res.sendFile(distIndexPath);
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server },
        allowedHosts: true,
      },
      appType: 'spa',
    });
    viteServer = vite;
    app.use(vite.middlewares);
  }

  let shutdownPromise: Promise<void> | null = null;
  const gracefulShutdown = (signal: string, exitCode = 0) => {
    if (shutdownPromise) return shutdownPromise;
    shuttingDown = true;
    console.log(`[HAFlow] 收到 ${signal}，开始优雅停机（健康探针已切换为 draining，正在刷新 SQLite WAL）...`);
    clearInterval(riskTimer);

    shutdownPromise = new Promise<void>((resolve) => {
      const forceTimer = setTimeout(() => {
        console.error('[HAFlow] 优雅停机超时（10s），强制关闭数据库并退出。');
        try {
          db.close();
        } catch {
          // ignore secondary close error
        }
        process.exit(exitCode || 1);
      }, 10_000);
      forceTimer.unref();

      server.close(async () => {
        try {
          if (viteServer) {
            await viteServer.close();
          }
        } catch {
          // ignore vite close error
        }
        try {
          db.close();
        } catch (err) {
          console.error('[HAFlow] SQLite 关闭与 WAL Checkpoint 异常:', err);
        }
        clearTimeout(forceTimer);
        console.log('[HAFlow] 服务与 SQLite 数据库已安全关闭。');
        resolve();
        process.exit(exitCode);
      });
    });

    return shutdownPromise;
  };

  process.once('SIGTERM', () => {
    void gracefulShutdown('SIGTERM', 0);
  });
  process.once('SIGINT', () => {
    void gracefulShutdown('SIGINT', 0);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[HAFlow][FaultRecovery] 捕获未处理的 Promise 拒绝（服务保持运行）:', reason);
  });
  process.once('uncaughtException', (err) => {
    console.error('[HAFlow][FaultRecovery] 捕获未预期致命异常，执行安全落盘停机:', err);
    void gracefulShutdown('uncaughtException', 1);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, '0.0.0.0', () => {
      server.off('error', reject);
      const diag = db.getPersistenceDiagnostics();
      console.log(
        `HAFlow Enterprise Task Hub running at http://0.0.0.0:${PORT} ` +
          `(env=${isProd ? 'production' : process.env.NODE_ENV || 'development'}, ` +
          `db=${isProd ? diag.dbFileName : db.dbPath}, journal=${diag.journalMode}, ` +
          `migrations=${diag.appliedMigrationsCount}, recoveredExecutions=${recoveryReport.recoveredExecutionIds.length})`
      );
      resolve();
    });
  });

  return { server, db, gracefulShutdown };
}
