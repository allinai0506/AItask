import 'dotenv/config';
import { HAFlowDatabase } from '../server/db/database';
import { resolveBackupDir, resolveDbPath } from '../server/security/runtimeConfig';

function main() {
  const args = process.argv.slice(2);
  let label = 'cli';
  let backupDir: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '--label' || args[i] === '-l') && args[i + 1]) {
      label = args[++i];
    } else if ((args[i] === '--dir' || args[i] === '-d') && args[i + 1]) {
      backupDir = args[++i];
    }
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

main();
