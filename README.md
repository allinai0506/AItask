# HAFlow — AI Native 企业任务中枢

面向企业级场景的全栈 **AI Native 企业任务中枢**（Node.js 22 + Express + 内置 `node:sqlite` + React），覆盖完整业务闭环：

**企业信息接入 → AI 理解与七要素核验 → 主动工作发现 → 项目与任务组织 → DAG 智能调度 → 人与 Agent 协同执行 → 跨系统事务一致性 → 结果验收 → 组织价值看板**

---

## 一、快速启动与生产部署

### 环境要求
- **Node.js v22.14+**（使用原生 `node:sqlite`，无需额外编译 C++ 驱动或引入外部数据库基础设施）

### 开发模式
```bash
npm install
cp .env.example .env
npm run dev
```
默认监听 `http://0.0.0.0:3000`。所有业务数据、会话、执行状态与只追加审计日志均持久化于服务端 SQLite（`DB_PATH`，默认 `./data/haflow.sqlite`，启用 `WAL`、`foreign_keys=ON`、`synchronous=FULL` 与 `busy_timeout=5000`），重启服务后数据完整保留。

### 生产构建与启动
```bash
npm ci
npm run build
NODE_ENV=production npm start
```
- `npm run build` 同时构建前端静态资源（`dist/`）与生产服务端运行包（`dist/server-runtime.mjs`）。
- `npm start` 执行 `node server.ts`，在生产模式下直接加载 `dist/server-runtime.mjs` 并托管 `dist/`，支持 `SIGTERM` / `SIGINT` 优雅停机与 SQLite WAL Checkpoint 落盘。

### 自动化测试与校验
```bash
npm run lint
npm test
```

---

## 二、核心环境变量（与 `.env.example`、`docs/DEPLOYMENT.md` 统一）

| 分类 | 环境变量 | 默认值 | 说明 |
| --- | --- | --- | --- |
| 运行环境 | `NODE_ENV` / `APP_ENV` | `development` | 设为 `production` 时强制禁用演示账号、禁止演示数据重置与演示看板预览、强制 Webhook 严格验签 |
| 网络端口 | `PORT` / `APP_URL` | `3000` / 空 | 监听端口（默认 3000）与外部访问地址 |
| 数据库持久化 | `DB_PATH` | `./data/haflow.sqlite` | SQLite 持久化文件路径（生产环境严禁 `:memory:`） |
| 数据库备份 | `DB_BACKUP_DIR` / `DB_BACKUP_RETENTION_COUNT` | `./data/backups` / `14` | 在线热备份目录与保留快照份数 |
| 大模型接入 | `LLM_PROVIDER` / `LLM_MODEL` / `GEMINI_API_KEY` | `gemini` / `gemini-4-hydrogen` / 空 | 默认服务端调用 Gemini；未配置密钥时 AI 接口返回 `503`，不伪造结果 |
| 私有模型网关 | `LLM_BASE_URL` / `LLM_API_KEY` | 空 | 当 `LLM_PROVIDER=openai_compatible` 时使用 |
| 会话与认证 | `SESSION_TTL_MINUTES` / `SESSION_IDLE_MINUTES` | `480` / `120` | 服务端会话绝对有效期与空闲超时（分钟） |
| 生产密钥 | `ADMIN_INITIAL_PASSWORD` / `DEMO_USER_PASSWORD` | 空 | 生产高管初始强密码（≥12 位）；`DEMO_USER_PASSWORD` 仅开发测试生效，生产自动忽略 |
| 连接器安全 | `CONNECTOR_INTRANET_ALLOWLIST` / `CONNECTOR_STRICT_WEBHOOK_SIGNATURE` | 空 / `false`（生产强制 `true`） | 出站内网白名单与入站 Webhook 加密验签开关 |
| 外部系统凭据 | `DINGTALK_*`, `FEISHU_*`, `WECOM_*`, `SAP_*`, `YONYOU_*`, `KINGDEE_*`, `WEAVER_*`, `TENCENT_MEETING_*` | 空 | 详见 `.env.example` 与 `docs/DEPLOYMENT.md` |

> 所有密钥仅通过服务端环境变量或运维 Secrets 注入，前端界面不保存、也不暴露任何 API Key 或生产凭证。

---

## 三、SQLite 迁移、在线热备份与恢复

- **自动迁移**：启动时自动按序幂等执行 `/db/migrations/001_initial_schema.sql` 至 `010_dashboard_data_provenance.sql`，并在 `schema_migrations` 表记账。
- **在线热备份**（基于 SQLite `VACUUM INTO`，支持业务写入期间执行并自动校验 SHA-256 与 `PRAGMA integrity_check`）：
  ```bash
  npm run db:backup
  # 或由企业高管调用受控 API：POST /api/admin/db/backup
  ```
- **验证与恢复**（恢复前请先停止服务进程；自动校验快照完整性并对当前库创建 `pre-restore-*.sqlite` 安全快照）：
  ```bash
  npm run db:restore -- ./data/backups/<备份文件名>.sqlite
  ```

---

## 四、健康检查与异常恢复

- `GET /api/health/live`：存活探针（停机排空期间返回 `503`）。
- `GET /api/health/ready`：就绪探针（实测 SQLite 查询、迁移状态与生产静态产物，异常返回 `503`）。
- `GET /api/health`：综合健康摘要（含 SQLite WAL 状态、迁移版本、重启执行恢复计数、大模型状态与安全配置态势，不泄露任何密钥）。
- **异常恢复**：服务重启后自动执行持久化 Agent 运行态恢复（`recoverPersistedExecutions`），并捕获非法 JSON 请求与后台巡检异常，避免单点异常导致主进程崩溃。

---

## 五、模块与文档索引

- `docs/ARCHITECTURE.md`：全栈分层架构与数据流说明
- `docs/DEPLOYMENT.md`：生产私有化部署、密钥管理、备份恢复与运维手册
- `docs/USER_GUIDE.md`：角色视角与核心业务流程指南
- `docs/REQUIREMENTS_MATRIX.md`：功能与工程验收矩阵
