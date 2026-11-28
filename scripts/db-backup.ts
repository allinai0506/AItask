import 'dotenv/config';
import { HAFlowDatabase } from '../server/db/database';
import { resolveBackupDir, resolveDbPath } from '../server/security/runtimeConfig';

const USAGE = `用法:
  npm run db:backup -- [--label <标签>] [--dir <备份目录>]
  npx tsx scripts/db-backup.ts [--label <标签>] [--dir <备份目录>]

参数:
  -l, --label <text>   备份快照标签（默认: cli，仅允许字母/数字/._-）
  -d, --dir <path>     备份输出目录（默认取 DB_BACKUP_DIR 或 DB_PATH 同级 backups）
  -h, --help           显示帮助信息`;

function parseArgs(argv: string[]): { help: boolean; label: string; backupDir?: string } {
  let label = 'cli';
  let backupDir: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      return { help: true, label, backupDir };
    }
    if (arg === '--label' || arg === '-l') {
      const val = argv[++i];
      if (!val || val.startsWith('-')) {
        throw new Error(`参数 ${arg} 缺少取值`);
      }
      if (!/^[a-zA-Z0-9._-]{1,48}$/.test(val)) {
        throw new Error(`--label 仅允许 1~48 位字母、数字、点、下划线或连字符，收到: ${val}`);
      }
      label = val;
    } else if (arg === '--dir' || arg === '-d') {
      const val = argv[++i];
      if (!val || val.startsWith('-')) {
        throw new Error(`参数 ${arg} 缺少取值`);
      }
      backupDir = val;
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }

  return { help: false, label, backupDir };
}

function main() {
  const { help, label, backupDir } = parseArgs(process.argv.slice(2));
  if (help) {
    console.log(USAGE);
    return;
  }

  const dbPath = resolveDbPath();
  if (dbPath === ':memory:') {
    console.error('[db:backup] 错误：DB_PATH 不能为 :memory:，请指定持久化 SQLite 文件路径。');
    process.exit(1);
  }

  const db = new HAFlowDatabase(dbPath);
  try {
    const meta = db.createBackup({ label, backupDir });
    const verification = db.verifyBackup(meta.fileName, resolveBackupDir(dbPath, backupDir));
    if (!verification.valid) {
      console.error('[db:backup] 备份后校验未通过:', verification.errors.join('；'));
      process.exit(1);
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          action: 'backup',
          backupId: meta.backupId,
          fileName: meta.fileName,
          filePath: meta.filePath,
          sizeBytes: meta.sizeBytes,
          sha256: meta.sha256,
          appliedMigrationsCount: meta.appliedMigrationsCount,
          latestMigration: meta.latestMigration,
          auditLogCount: meta.auditLogCount,
          workItemCount: meta.workItemCount,
          integrityOk: verification.integrityOk,
        },
        null,
        2
      )
    );
  } finally {
    db.close();
  }
}

try {
  main();
} catch (err) {
  console.error('[db:backup] 参数或执行错误:', err instanceof Error ? err.message : String(err));
  process.exit(1);
}
