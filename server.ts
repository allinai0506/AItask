import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

async function loadRuntimeEntry(): Promise<{ startHAFlowServer: () => Promise<unknown> }> {
  const isProd =
    (process.env.NODE_ENV || '').trim().toLowerCase() === 'production' ||
    (process.env.APP_ENV || '').trim().toLowerCase() === 'production';
  const builtEntry = path.resolve(process.cwd(), 'dist', 'server-runtime.mjs');

  if (isProd && fs.existsSync(builtEntry)) {
    return (await import(pathToFileURL(builtEntry).href)) as {
      startHAFlowServer: () => Promise<unknown>;
    };
  }

  try {
    const tsxApi = (await import('tsx/esm/api')) as {
      tsImport: (specifier: string, parentUrl: string) => Promise<unknown>;
    };
    return (await tsxApi.tsImport('./server/runtimeEntry.ts', import.meta.url)) as {
      startHAFlowServer: () => Promise<unknown>;
    };
  } catch (err) {
    if (fs.existsSync(builtEntry)) {
      return (await import(pathToFileURL(builtEntry).href)) as {
        startHAFlowServer: () => Promise<unknown>;
      };
    }
    throw new Error(
      `无法加载服务端入口：请先运行 "npm run build" 生成 dist/server-runtime.mjs，或在开发环境下安装 tsx。原始错误: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
}

loadRuntimeEntry()
  .then(({ startHAFlowServer }) => startHAFlowServer())
  .catch((err) => {
    console.error('Failed to start HAFlow server:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
