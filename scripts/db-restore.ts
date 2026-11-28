import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { HAFlowDatabase } from '../server/db/database';
import { resolveDbPath } from '../server/security/runtimeConfig';

const USAGE = `用法:
  npm run db:restore -- <备份文件路径或备份文件名> [--target <目标DB路径>] [--force]
  npx tsx scripts/db-restore.ts <备份文件路径或备份文件名> [--target <目标DB路径>] [--force]

参数:
  -t, --target <path>  目标 SQLite 文件路径（默认取 DB_PATH）
  -f, --force          跳过活跃 WAL/SHM 文件存在性拦截（仅在确认服务已停止后使用）
  -h, --help           显示帮助信息

说明:
  执行恢复前请先通过 SIGTERM 优雅停止 HAFlow 服务，避免覆盖运行中的文件句柄。`;

function parseArgs(argv: string[]): {
  help: boolean;
  backupArg: string;
  targetDbPath?: string;
  force: boolean;
} {
  let backupArg = '';
  let targetDbPath: string | undefined;
  let force = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      return { help: true, backupArg, targetDbPath, force };
    }
    if (arg === '--target' || arg === '-t') {
      const val = argv[++i];
      if (!val || val.startsWith('-')) {
        throw new Error(`参数 ${arg} 缺少取值`);
      }
      targetDbPath = val;
    } else if (arg === '--force' || arg === '-f') {
      force = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    } else if (!backupArg) {
      backupArg = arg;
    } else {
      throw new Error(`多余的位置参数: ${arg}（使用 --help 查看用法）`);
    }
  }

  return { help: false, backupArg, targetDbPath, force };
}

function assertNoActiveWalSidecar(resolvedTarget: string, force: boolean) {
  if (force) return;
  const walPath = `${resolvedTarget}-wal`;
  const shmPath = `${resolvedTarget}-shm`;
  const activeSidecars = [walPath, shmPath].filter((p) => {
    try {
      return fs.existsSync(p) && fs.statSync(p).size > 0;
    } catch {
      return false;
    }
  });
  if (activeSidecars.length > 0) {
    throw new Error(
      `检测到目标库存在未清理的 WAL/SHM 文件（${activeSidecars.map((p) => path.basename(p)).join(', ')}），` +
        `可能仍有 HAFlow 服务进程正在写入。请先优雅停止服务，或确认停服后附加 --force 再执行恢复。`
    );
  }
}

function main() {
  const { help, backupArg, targetDbPath, force } = parseArgs(process.argv.slice(2));
  if (help) {
    console.log(USAGE);
    return;
  }

  if (!backupArg) {
    console.error(USAGE);
    process.exit(1);
  }

  const resolvedTarget = resolveDbPath(targetDbPath);
  if (resolvedTarget === ':memory:') {
    throw new Error('目标 DB_PATH 不能为 :memory:');
  }
  assertNoActiveWalSidecar(resolvedTarget, force);

  const looksLikePath = backupArg.includes(path.sep) || backupArg.includes('/');
  const result = HAFlowDatabase.restoreFromBackup(
    looksLikePath
      ? { backupPath: backupArg, targetDbPath: resolvedTarget }
      : { backupFileName: backupArg, targetDbPath: resolvedTarget }
  );

  console.log(JSON.stringify(result, null, 2));
}

try {
  main();
} catch (err) {
  console.error('[db:restore] 恢复失败:', err instanceof Error ? err.message : String(err));
  process.exit(1);
}
