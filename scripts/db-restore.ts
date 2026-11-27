import 'dotenv/config';
import path from 'node:path';
import { HAFlowDatabase } from '../server/db/database';
import { resolveDbPath } from '../server/security/runtimeConfig';

function main() {
  const args = process.argv.slice(2);
  let backupArg = '';
  let targetDbPath: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '--target' || args[i] === '-t') && args[i + 1]) {
      targetDbPath = args[++i];
    } else if (!args[i].startsWith('-') && !backupArg) {
      backupArg = args[i];
    }
  }

  if (!backupArg) {
    console.error('用法: npm run db:restore -- <备份文件路径或备份文件名> [--target <目标DB路径>]');
    console.error('提示: 执行恢复前请先停止 HAFlow 服务进程，避免覆盖运行中的文件句柄。');
    process.exit(1);
  }

  const resolvedTarget = resolveDbPath(targetDbPath);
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
