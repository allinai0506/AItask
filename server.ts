import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { createHAFlowApp } from './server/app';

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  const { app, riskMonitor } = createHAFlowApp();

  // Automated background risk monitor cycle every 5 minutes (unreferenced so clean shutdown works)
  const riskTimer = setInterval(() => {
    try {
      riskMonitor.scanAndFollowUp({ autoRemind: true });
    } catch {
      // Background scan errors are logged internally and must not crash the server
    }
  }, 5 * 60 * 1000);
  riskTimer.unref();

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`HAFlow Enterprise Task Hub running at http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start HAFlow server:', err);
  process.exit(1);
});
