---
name: db-migration-ops
description: SQLite 持久化、SQL 迁移编写、只追加审计触发器、在线热备恢复及 WAL 损坏排查。在修改数据库 schema、迁移脚本或运维脚本时按需读取。
---

# SQLite 迁移与持久化运维规范

## 1. 持久化不变量（`server/db/database.ts`）
- 启动强制启用 `WAL`、`foreign_keys=ON`、`synchronous=FULL`、`busy_timeout=5000`。
- 生产环境（`NODE_ENV`/`APP_ENV=production`）严禁 `DB_PATH=:memory:`；所有路径解析统一走 `server/security/runtimeConfig.ts`。

## 2. 编写新迁移脚本（`db/migrations/`）
- 按三位递增编号命名（如 `011_<topic>.sql`），严禁修改已落盘的历史迁移文件。
- 所有 DDL 必须幂等（`CREATE TABLE IF NOT EXISTS`、`CREATE INDEX IF NOT EXISTS`）；需新增列时在 `database.ts` 保持兼容检查，避免重复执行报错。
- 涉及管理看板数据源隔离的新业务表，须考虑 `data_origin` 标记（参考 `010_dashboard_data_provenance.sql`），不得将开发演示数据混入真实经营指标。

## 3. `audit_logs` 只追加保护（`007_audit_security_append_only.sql`）
- 数据库级 `BEFORE UPDATE / BEFORE DELETE` 触发器永久阻断篡改与删除。
- 开发模式演示重置必须保留全部历史审计并追加一条重置记录；生产环境重置接口与 DB 方法均须拒绝并审计。

## 4. 在线热备、灾难恢复与 WAL 排障
- 备份/恢复 CLI 参数与约束已下沉至脚本自身，直接运行 `--help` 查看：
  ```bash
  npx tsx scripts/db-backup.ts --help
  npx tsx scripts/db-restore.ts --help
  ```
- 恢复前必须先停服务（`SIGTERM` 优雅停机执行 `wal_checkpoint(TRUNCATE)`）；若存在未清理的 `-wal`/`-shm` 文件，`db-restore.ts` 默认拒绝覆盖（需先停服，或显式传 `--force`）。
- 开发容器异常断电导致 `database disk image is malformed` 时，先将 `data/haflow.sqlite*` 移入隔离目录留档，再重启开发服务重建库。

## 5. 必跑测试
```bash
npx tsx --test tests/audit_security.test.ts tests/database_and_deployment.test.ts
```
