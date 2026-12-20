# HAFlow 企业级 AI 任务调度中枢 — 私有化部署与运维手册

## 1. 运行环境要求

| 组件 | 最低要求 | 推荐生产配置 |
| --- | --- | --- |
| 操作系统 | Linux (Ubuntu 22.04+ / Rocky Linux 9+) | Linux x86_64 / ARM64 容器化环境 |
| Node.js | **Node.js v22.14+**（内置 `node:sqlite`） | Node.js v22 LTS |
| CPU / 内存 | 2 vCPU / 4 GB RAM | 4 vCPU / 8 GB RAM |
| 磁盘存储 | 20 GB SSD（用于 SQLite WAL 文件及备份快照） | 100 GB NVMe + 本地 POSIX 持久卷 + 异地备份 |
| 监听端口 | TCP `3000`（前置 Nginx / Envoy 终止 TLS） | HTTPS `443` 反向代理至 `127.0.0.1:3000` |

> 本系统基于 Node.js 22 内置 `node:sqlite` + WAL 持久化模式，当前面向单实例私有化部署，无需额外部署 PostgreSQL 或外部缓存集群。

---

## 2. 快速安装、构建、CI 验证与生产启动

```bash
# 1. 按锁文件确定性安装依赖
npm ci

# 2. 复制并配置环境变量（严禁将 .env 提交至 Git 仓库）
cp .env.example .env

# 3. 执行类型检查、全栈生产构建与全量自动化回归测试（与 .github/workflows/ci.yml 一致）
npm run lint
npm run build
npm test

# 4. 启动生产服务（监听 0.0.0.0:${PORT:-3000}，自动执行 /db/migrations/001~010.sql 迁移）
NODE_ENV=production npm start
```

开发调试模式运行：
```bash
npm run dev
```

### 2.1 泛微 E9 智能审批 Lite 版极简部署（`HAFLOW_ENABLED_PACKS=e9-lite`）
面向只需**智能审批副驾 + 知识/合规依据**的泛微 Ecology 9（E9）等老系统客户，通过单个环境变量即可极简启动（启用 `core,pack-approval,pack-knowledge`，默认落地页为 `approvalagent`，禁用接口返回 `404 CAPABILITY_PACK_DISABLED`，SQLite 数据与全量版完全兼容可随时平滑扩容）：

```bash
# 开发模式
HAFLOW_ENABLED_PACKS=e9-lite npm run dev

# 裸机生产启动（需先 npm run build）
NODE_ENV=production HAFLOW_ENABLED_PACKS=e9-lite npm start

# 生产单容器部署（配置文件位于 deploy/e9-lite/docker-compose.yml）
cd deploy/e9-lite && docker compose up -d --build

# 验证就绪与当前能力包配置
curl -fsS http://127.0.0.1:3000/api/health/ready
curl -fsS http://127.0.0.1:3000/api/system/capabilities
```
完整预设（`full` / `e9-lite` / `approval-only` / `knowledge-only` / 自定义逗号组合）与容器环境变量说明见 [`deploy/e9-lite/README.md`](../deploy/e9-lite/README.md)。若需将审批副驾卡片原位嵌入泛微 E9，可访问去壳轻路由 `/embed/approval-card` 并使用 `deploy/e9-lite/e9-ecode-snippet.js` 模板（服务端仅对 `/embed` 与 `/embed/*` 路由按 `HAFLOW_EMBED_ALLOWED_ORIGINS` 下发 `Content-Security-Policy: frame-ancestors ...`）；完整 API 契约、`postMessage` 协议与排查指南见 [`docs/E9_EMBED_INTEGRATION_GUIDE.md`](./E9_EMBED_INTEGRATION_GUIDE.md)。

### GitHub Actions CI 流水线
仓库已配置 `.github/workflows/ci.yml`，在 `push`（`main` / `master`）、`pull_request` 及手动触发时自动使用 **Node.js 22** 依次执行：
1. `npm ci`
2. `npm run lint`（`tsc --noEmit`）
3. `npm run build`（Vite 前端构建 + `esbuild` 服务端生产运行包 `dist/server-runtime.mjs`）
4. `npm test`（执行 `tests/*.test.ts` 全量自动化测试）

### 生产启动校验与优雅停机机制
- `npm start` 执行 `node server.ts`。生产模式下直接加载 `dist/server-runtime.mjs` 并托管 `dist/` 静态前端产物（无需在生产运行时依赖 `tsx`）。
- 启动前由 `server/security/runtimeConfig.ts` 自动执行安全与持久化自检：
  - 若 `DB_PATH` 为 `:memory:`，生产启动将直接中止。
  - 若 `ADMIN_INITIAL_PASSWORD` 强度不足（不足 12 位、缺少字母或数字、或属于常见弱密码），生产启动将直接中止。
  - 若任何密钥仍残留 `.env.example` 示例占位符，生产启动将直接中止。
  - 若缺少 `dist/index.html` 构建产物，生产启动将给出明确提示并中止。
- 收到 `SIGTERM` 或 `SIGINT` 时，服务端立即将 `/api/health/ready` 与 `/api/health/live` 切换为 `503 (draining)`、停止后台定时巡检、等待在途 HTTP 请求完成（最长 10 秒），并执行 `PRAGMA wal_checkpoint(TRUNCATE)` 后安全关闭 SQLite 连接，确保重启不丢数据。

---

## 3. 统一环境变量清单（与 `.env.example` / `README.md` 严格一致）

### 3.1 基础运行与存储变量
```env
NODE_ENV="production"
APP_ENV=""
PORT="3000"
APP_URL="https://haflow.corp.internal"

# 能力包裁剪开关：留空或 full 为全量企业版；e9-lite 为泛微 E9 智能审批 Lite 版（core,pack-approval,pack-knowledge）
# 也支持 approval-only、knowledge-only 或逗号分隔的自定义能力包 ID（单容器部署包见 deploy/e9-lite/）
HAFLOW_ENABLED_PACKS=""

# SQLite 持久化文件与在线热备份配置
DB_PATH="./data/haflow.sqlite"
DB_BACKUP_DIR="./data/backups"
DB_BACKUP_RETENTION_COUNT="14"
```

### 3.2 身份认证与生产密钥管理
```env
# 服务端会话有效期与空闲超时（单位：分钟）
SESSION_TTL_MINUTES="480"
SESSION_IDLE_MINUTES="120"

# 可选：固定服务端会话签名密钥（建议 ≥32 位随机字符串，用于 Cloud Run 无持久盘缩容重启后自动恢复有效会话；未配置时若已设 ADMIN_INITIAL_PASSWORD 将自动派生，否则使用进程内随机密钥）
# SESSION_SECRET=""

# 生产高管（shen.mz@xinghai.cn）初始强密码（环境变量注入要求 ≥12 位、含字母与数字且非弱密码）
# 若留空，系统会在首次启动登录页提供一次性「管理员强密码认领」入口，认领后永久锁定
ADMIN_INITIAL_PASSWORD=""

# 仅开发/测试环境有效；生产环境自动忽略且全面拦截所有演示账号登录
DEMO_USER_PASSWORD=""
```
**密钥管理约束**：
- 所有密钥均通过容器环境变量 / Kubernetes Secret / 云平台 Secrets 注入，严禁硬编码在代码或提交至 Git。
- 生产环境强制执行：禁用所有预置演示账号、禁止执行演示数据库重置（`/api/admin/reset` 返回 `403`）、禁止管理看板开启演示数据预览、强制所有入站 Webhook 校验加密签名。
- 服务端任何日志、健康检查响应或错误返回均不得回显明文密钥。

### 3.3 大模型接入配置（外部环境待验证）

#### 方式 A：接入 Google Gemini（默认）
```env
LLM_PROVIDER="gemini"
LLM_MODEL="gemini-4-hydrogen"
GEMINI_API_KEY=""
```

#### 方式 B：内网私有化部署（vLLM / Ollama / OpenAI 兼容网关）
```env
LLM_PROVIDER="openai_compatible"
LLM_BASE_URL="http://10.0.20.15:8000/v1"
LLM_MODEL="Qwen2.5-72B-Instruct"
LLM_API_KEY=""
```
> **防伪造与外部验证说明**：若未配置有效密钥或模型端点不可达，所有 AI 接口明确返回 `HTTP 503` 或 `HTTP 502`，绝不伪造 AI 输出。在线云端 Gemini 与内网私有化模型端点需在真实部署环境注入密钥后进行端到端联调验收。

### 3.4 企业外部系统连接器与内网安全策略（外部环境待验证）
- **出站内网白名单**：`CONNECTOR_INTRANET_ALLOWLIST`（逗号分隔主机名、通配域名、IPv4 或 CIDR；云元数据地址 `169.254.169.254` 始终无条件拦截）
- **入站严格验签**：`CONNECTOR_STRICT_WEBHOOK_SIGNATURE`（开发可设 `false`，生产环境强制为 `true`）
- **钉钉**：`DINGTALK_APP_KEY`, `DINGTALK_APP_SECRET`, `DINGTALK_WEBHOOK_URL`
- **飞书**：`FEISHU_APP_ID`, `FEISHU_APP_SECRET`, `FEISHU_WEBHOOK_URL`
- **企业微信**（支持真实 OAuth2 扫码登录 `/api/auth/wecom/callback` 与应用消息推送）：`WECOM_CORP_ID`, `WECOM_AGENT_ID`, `WECOM_AGENT_SECRET`, `WECOM_WEBHOOK_URL`
- **SAP S/4HANA**：`SAP_ODATA_URL`, `SAP_CLIENT_ID`, `SAP_API_TOKEN`
- **用友 YonBIP**：`YONYOU_API_URL`, `YONYOU_APP_KEY`, `YONYOU_APP_SECRET`
- **金蝶云·苍穹**（通过 HTTP/K3Cloud API 网关对接，非原生二进制 JDBC 驱动）：`KINGDEE_API_URL`, `KINGDEE_ACCT_ID`, `KINGDEE_APP_SECRET`
- **泛微 OA**（原生 E9 RSA REST 鉴权 / 认证 HTTP 网关接口对接，非桌面 RPA UI 录制引擎）：`WEAVER_OA_URL`, `WEAVER_APP_ID`, `WEAVER_TOKEN`, `WEAVER_AUTH_STATE_KEY`（可选，AES-256-GCM 持久化密钥）, `WEAVER_SSO_SHARED_SECRET`（可选，入站 SSO 断言 HMAC 密钥）
- **腾讯会议**（支持官方 REST API 签名拉取录制逐字稿/纪要与 Webhook GET 校验 + POST 回调）：`TENCENT_MEETING_API_URL`, `TENCENT_MEETING_APP_ID`, `TENCENT_MEETING_SDK_ID`, `TENCENT_MEETING_OPERATOR_ID`, `TENCENT_MEETING_SECRET_ID`, `TENCENT_MEETING_SECRET_KEY`, `TENCENT_MEETING_WEBHOOK_TOKEN`, `TENCENT_MEETING_WEBHOOK_AES_KEY`

> **外部联调声明**：上述 8 个连接器未配置真实企业租户凭据时，出站回写与通知均诚实返回 `mode: 'external_env_required', delivered: false`（风险通知标记为 `待配置连接器`，Agent 工具节点标记为 `等待执行器`），严禁将本地模拟网关测试等同于真实外部系统生产联调通过。

---

## 4. SQLite 持久化、迁移、备份与恢复

### 4.1 持久化与自动迁移
- 启动时开启 `PRAGMA journal_mode = WAL`、`PRAGMA foreign_keys = ON`、`PRAGMA synchronous = FULL`、`PRAGMA busy_timeout = 5000`。
- 启动时按字典序自动执行 `/db/migrations/` 下全部 SQL 迁移脚本并在 `schema_migrations` 表幂等记账（以 `/db/migrations/` 目录为事实源）。
- 挂载持久卷时请挂载至 `DB_PATH` 所在目录（例如 `./data`），确保 `.sqlite`、`-wal`、`-shm` 位于同一本地 POSIX 文件系统（不建议使用 NFS 挂载 SQLite 文件）。

### 4.2 在线热备份（零外部 CLI 依赖）
内置基于 SQLite `VACUUM INTO` 的原子热备份能力，不中断在线写入，并自动生成 `.meta.json`（含 SHA-256 校验和）及执行 `PRAGMA integrity_check`：
```bash
# 命令行执行热备份（默认输出到 DB_BACKUP_DIR，自动按 DB_BACKUP_RETENTION_COUNT 清理旧快照）
npm run db:backup -- --label nightly
```
也可由企业高管（`EXECUTIVE` / `org:manage` 权限）通过受控 API 触发与核验（全部记录只追加审计日志）：
- `GET /api/admin/db/status`：查询数据库持久化状态、迁移版本、安全态势与备份列表
- `POST /api/admin/db/backup`：触发在线热备份并返回 SHA-256 校验信息
- `POST /api/admin/db/verify-backup`：校验指定备份快照的 SHA-256、SQLite 完整性与核心表结构

### 4.3 灾难恢复（自动前置保护与完整性校验）
执行恢复前请先停止 HAFlow 服务进程，避免覆盖已打开的文件句柄：
```bash
# 1. 停止当前服务进程（发送 SIGTERM 完成优雅停机）
# 2. 执行校验式恢复（支持传绝对/相对路径，或传 DB_BACKUP_DIR 内的备份文件名）
npm run db:restore -- ./data/backups/bkp-xxxx-nightly.sqlite

# 3. 重新启动生产服务并验证健康探针
NODE_ENV=production npm start
curl -fsS http://127.0.0.1:3000/api/health/ready
```
恢复脚本会依次执行：
1. 校验目标备份的 SHA-256 校验和、`PRAGMA integrity_check` 及核心业务/审计表存在性（受损或被篡改的备份会被立即拒绝）。
2. 自动对现有数据库创建 `pre-restore-*.sqlite` 安全快照，防止误操作不可逆。
3. 清理残留 `-wal` / `-shm` 临时文件并原子替换目标数据库，随后重新只读打开复核完整性。

---

## 5. 健康检查、反向代理与异常恢复

### 5.1 健康检查端点
- `GET /api/health/live`：进程存活探针（`livenessProbe`）；正常返回 `200`，进入优雅停机排空阶段返回 `503`。
- `GET /api/health/ready`：服务就绪探针（`readinessProbe`）；实时验证 SQLite 可查询、迁移加载正常及生产前端构建产物存在，异常或停机期间返回 `503`。
- `GET /api/health`：综合健康与运维诊断接口，返回 SQLite WAL 状态、迁移版本、重启后 Agent 执行恢复统计（`recovery`）、大模型配置状态及安全配置态势摘要。

### 5.2 异常恢复能力
- **执行态崩溃恢复**：每次服务重启时自动调用 `recoverPersistedExecutions()`，扫描持久化的运行中/中断 Agent 执行实例并安全回收未落盘步骤，防止状态卡死或重复执行。
- **全局异常隔离**：Express 全局错误处理中间件捕获畸形 JSON 请求（返回 `400`）与未预期路由异常（生产环境返回脱敏 `500`，不暴露堆栈）；后台风险巡检异常与未处理 Promise 拒绝均被隔离记录，不中断主服务；遇到不可恢复的致命异常时执行安全停机与 WAL 落盘。

### 5.3 Nginx 反向代理核心配置示例
```nginx
server {
    listen 443 ssl http2;
    server_name haflow.corp.internal;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
    }
}
```

---

## 6. 运维巡检与故障排查

| 现象 | 排查方式 | 处理建议 |
| --- | --- | --- |
| 生产启动立即报错退出 | 查看 stderr 中的 `[HAFlow][Security][FATAL]` 或缺失 `dist/index.html` 提示 | 执行 `npm run build`，并检查 `DB_PATH`、`ADMIN_INITIAL_PASSWORD` 及占位符密钥 |
| `GET /api/health/ready` 返回 `503` | 检查响应中的 `status`、`db.ok` 与 `staticAssetsOk` | 确认磁盘权限、SQLite 文件完整性与 `dist/` 产物，或使用 `npm run db:restore` 恢复 |
| AI 解析/拆解返回 `503` | 请求 `GET /api/health` 检查 `llm.configured` | 在服务端配置真实 `GEMINI_API_KEY` 或 `LLM_PROVIDER=openai_compatible` + `LLM_BASE_URL` 后重启 |
| Agent 步骤停留在 `等待执行器` | 查看步骤工具名与连接器诊断状态 | 确认任务步骤绑定了白名单内置工具或已配置对应外部连接器凭据，或执行人工接管 |
| 接口返回 `403` | 在「组织、RBAC 与审计」查看服务端审计日志 | 核对操作者 RBAC 角色与部门数据范围 |
| 跨系统流程出现「已补偿」或「补偿失败」 | 在「连接器与低代码流 → 事务一致性监控」查看 `transaction_journal` 与巡检结果 | 核对目标系统网络与幂等键，修复外部接口后核销或使用新幂等键重放 |
