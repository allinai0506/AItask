# HAFlow — AI Native 企业任务中枢

## 一、项目背景

### 1. 产品是什么
**HAFlow** 是一款面向企业级组织与私有化部署场景的全栈 **AI Native 企业任务中枢**。

它**不替代**企业现有的 IM、OA、ERP、财务或会议软件，而是作为跨系统的统一调度与治理中枢，通过标准化连接器、低代码流程编排、受控 Agent 运行时与关系型持久化底座，将散落在钉钉、飞书、企业微信、SAP、用友、金蝶、泛微 OA、腾讯会议与一线现场的工作信号，闭环转化为可核验、可追踪、可复盘的组织交付结果：

**多源信息接入 → 严格七要素核验 → AI 主动工作发现 → 项目与任务治理 → 真正 DAG 调度与受控工具执行 → 7 类自动风险监控 → 跨系统事务一致性 → 人工终审验收 → 四大真实数据管理看板**

### 2. 核心功能是什么
- **多源信息采集与严格七要素门禁**：支持人工录入、会议纪要上传/转写抽取与外部 Webhook 幂等接入；对目标、责任人、开始时间、截止时间、优先级、交付标准、关联项目执行全入口强制校验，不完整仅允许暂存 `待确认`，禁止静默补齐与编造。
- **AI 主动工作发现与反证治理**：先基于真实 SQLite 数据执行多源关联、重复问题聚类与依赖链图分析，再经大模型综合与防编造门禁（剥离幻觉 ID、构建真实证据链与反证提示），人工审批通过后方可立项或建单。
- **智能责任人匹配与真正 DAG 调度**：5 维度 100 分量化人岗负载匹配（无人胜任或过载时明确返回「无合适人员」，拒绝随机派单）；DAG 引擎严格按 `prerequisites` 前置依赖执行 `serial`（串行）、`parallel`（真并发）与无 `eval` 安全 AST `conditional`（条件分支），支持失败下游阻断与重规划保留已完成节点。
- **受控 Agent 自主执行 Runtime**：实行 LLM 规划、Runtime 调度、白名单工具执行器（`SandboxedToolExecutor`）三层职责分离；禁止任意 Shell/CLI 命令，高风险操作强制人工审批，支持暂停/恢复/超时/重试/重规划/人工接管与服务重启持久化恢复；未配置真实执行器或外部凭据时诚实标记为 `等待执行器`。
- **7 类自动风险监控与通知闭环**：自动巡检延期、阻塞、前置依赖未完、执行失败、交付物缺失、验收退回、成员过载 7 类风险，支持防重、升级、重派、重试、接管及真实连接器催办（诚实记录 `待配置连接器` / `发送失败` / `发送成功`）。
- **企业连接器、低代码编排与跨系统事务一致性**：内置 8 厂商连接器适配架构（加密 Webhook 验签、SSRF 与内网白名单、字段映射测试台）、8 类标准节点低代码流程引擎（显式连线、条件分支、审批挂起、真实补偿）以及跨系统事务一致性管理器（并发原子占位租约、指数退避重试上限、核验式真实补偿与一致性巡检）。
- **四大真实数据管理看板与三端协同**：提供员工个人看板（含 AI 个人价值台账）、部门管理看板、企业战略看板与组织价值诊断看板，全部指标实时取自 SQLite 并公开计算公式、严格隔离演示数据；支持 PC 桌面、Web 移动端与高对比工业 PDA 现场端实时协同。
- **企业级认证、RBAC、只追加审计与热备恢复**：每用户独立随机盐 `scrypt` 密码认证、失败锁定与会话超时吊销、4 角色服务端 RBAC 与跨部门隔离、数据库触发器+哈希链只追加审计日志，以及基于 SQLite `VACUUM INTO` 的在线热备份与校验式灾难恢复。

### 3. 技术栈是什么
| 层级 | 技术选型 |
| --- | --- |
| **前端应用** | React 19、TypeScript、Vite 8、Tailwind CSS v4、Zustand、Lucide React、Motion |
| **后端服务** | Node.js 22（LTS）、Express 4、TypeScript、`tsx`（开发运行）、`esbuild`（生产服务端打包） |
| **持久化与运维** | Node.js 22 原生 `node:sqlite`（WAL + `foreign_keys=ON` + `synchronous=FULL`）、`/db/migrations/` 幂等 SQL 迁移、`VACUUM INTO` 在线热备份与 SHA-256 校验恢复 |
| **AI 与企业集成** | `@google/genai`（默认 `gemini-4-hydrogen`）、OpenAI 兼容私有化模型网关、HTTP/REST/Webhook/SOAP 适配器与安全 AST 条件解析器 |
| **测试与 CI** | Node.js 内置测试运行器（`tsx --test`，`tests/*.test.ts` 全量回归）、`tsc --noEmit`、GitHub Actions（Node.js 22） |

> **能力边界与诚实声明**
> - 本仓库所有本地核心能力均已落地并通过全量自动化测试（`npm test` 全部通过）。
> - **外部环境待验证项**：依赖真实企业凭据或外部网络的能力（在线 Gemini / 私有化大模型推理、钉钉/飞书/企微/SAP/用友/金蝶/泛微 OA/腾讯会议真实租户联调与真实消息推送）均已实现完整协议适配、签名校验与防伪造拦截（未配置凭据时明确返回 `503`、`external_env_required`、`待配置连接器` 或 `等待执行器`，绝不伪造成功），需在具备真实密钥与租户环境后完成最终联调。
> - 详细逐项验收状态与代码/测试证据请查阅 [`docs/REQUIREMENTS_MATRIX.md`](./docs/REQUIREMENTS_MATRIX.md)。

---

## 二、快速启动与生产部署

### 环境要求
- **Node.js v22.14+**（使用原生 `node:sqlite`，无需额外编译 C++ 原生模块或引入外部数据库基础设施）

### 开发模式
```bash
npm ci
cp .env.example .env
npm run dev
```
默认监听 `http://0.0.0.0:3000`。所有业务数据、会话、执行状态、事务日志与只追加审计日志均持久化于服务端 SQLite（`DB_PATH`，默认 `./data/haflow.sqlite`），重启服务后数据完整保留。

### 生产构建与启动
```bash
npm ci
npm run build
NODE_ENV=production npm start
```
- `npm run build` 同时构建前端静态资源（`dist/`）与生产服务端运行包（`dist/server-runtime.mjs`）。
- `npm start` 执行 `node server.ts`，生产模式下直接加载 `dist/server-runtime.mjs` 并托管 `dist/`，强制执行密钥/路径安全校验，并支持 `SIGTERM` / `SIGINT` 优雅停机与 SQLite WAL Checkpoint 落盘。

### E9 智能审批 Lite 版极简启动（按需裁剪模式）
面向**泛微 OA E9** 等无原生 AI 的老系统客户，通过 `HAFLOW_ENABLED_PACKS=e9-lite` 仅启用 `core` + `pack-approval` + `pack-knowledge`（默认落地页切换为「我的审批代理」，其余模块服务端 `404 CAPABILITY_PACK_DISABLED` 拦截、前端自动裁剪）：
```bash
# 开发模式
HAFLOW_ENABLED_PACKS=e9-lite npm run dev

# 生产单容器部署
cd deploy/e9-lite && docker compose up -d --build
```
查看当前启用能力包：`GET /api/system/capabilities`；更多预设与升级方式详见 [`deploy/e9-lite/README.md`](./deploy/e9-lite/README.md)。

### 自动化验证与 GitHub Actions CI
本地与 GitHub Actions（`.github/workflows/ci.yml`，Node.js 22）统一执行：
```bash
npm ci
npm run lint
npm run build
npm test
```

---

## 三、核心环境变量（与 `.env.example`、`docs/DEPLOYMENT.md` 统一）

| 分类 | 环境变量 | 默认值 | 说明 |
| --- | --- | --- | --- |
| 运行环境 | `NODE_ENV` / `APP_ENV` | `development` | 设为 `production` 时强制禁用演示账号、禁止演示数据重置与看板演示预览、强制 Webhook 严格验签 |
| 能力包裁剪 | `HAFLOW_ENABLED_PACKS` | `full`（留空即全量） | 支持 `full`、`e9-lite`（泛微 E9 智能审批 Lite 版：`core,pack-approval,pack-knowledge`）、`approval-only`、`knowledge-only` 或逗号分隔的能力包 ID（详见 `deploy/e9-lite/README.md` 与 `GET /api/system/capabilities`） |
| 嵌入式副驾白名单 | `HAFLOW_EMBED_ALLOWED_ORIGINS` | 空（默认仅 `'self'`） | 允许 iframe 嵌入 `/embed/approval-card` 的精确 origin 白名单（逗号分隔，禁止 `*` 通配符）；配合 `deploy/e9-lite/e9-ecode-snippet.js` 挂入泛微 E9 |
| 网络端口 | `PORT` / `APP_URL` | `3000` / 空 | 监听端口（默认 3000）与外部访问地址 |
| 数据库持久化 | `DB_PATH` | `./data/haflow.sqlite` | SQLite 持久化文件路径（生产环境严禁 `:memory:`） |
| 数据库备份 | `DB_BACKUP_DIR` / `DB_BACKUP_RETENTION_COUNT` | `./data/backups` / `14` | 在线热备份目录与保留快照份数 |
| 大模型接入（外部环境待验证） | `LLM_PROVIDER` / `LLM_MODEL` / `GEMINI_API_KEY` | `gemini` / `gemini-4-hydrogen` / 空 | 默认服务端调用 Gemini；未配置密钥时 AI 接口返回 `503`，不伪造结果 |
| 私有模型网关（外部环境待验证） | `LLM_BASE_URL` / `LLM_API_KEY` | 空 | 当 `LLM_PROVIDER=openai_compatible` 时使用 |
| 会话与认证 | `SESSION_TTL_MINUTES` / `SESSION_IDLE_MINUTES` / `SESSION_SECRET`（可选） | `480` / `120` / 进程随机密钥 | 服务端会话绝对有效期与空闲超时（分钟）；配置固定 `SESSION_SECRET`（或 `ADMIN_INITIAL_PASSWORD`）时支持无持久盘容器冷启动后自动续期恢复会话，配合 `HttpOnly` Cookie 抗刷新 |
| 生产密钥 | `ADMIN_INITIAL_PASSWORD` / `DEMO_USER_PASSWORD` | 空 | 生产高管初始强密码（≥12 位）；`DEMO_USER_PASSWORD` 仅开发测试生效，生产自动忽略 |
| 连接器安全 | `CONNECTOR_INTRANET_ALLOWLIST` / `CONNECTOR_STRICT_WEBHOOK_SIGNATURE` | 空 / `false`（生产强制 `true`） | 出站内网白名单与入站 Webhook 加密验签开关 |
| 外部系统凭据（外部环境待验证） | `DINGTALK_*`, `FEISHU_*`, `WECOM_*`（含 `WECOM_CORP_ID`/`WECOM_AGENT_ID`/`WECOM_AGENT_SECRET` 用于企业微信 OAuth2 登录与消息）, `SAP_*`, `YONYOU_*`, `KINGDEE_*`, `WEAVER_*`（含可选 `WEAVER_AUTH_STATE_KEY` 加密持久化密钥、`WEAVER_SSO_SHARED_SECRET` 入站 SSO 断言密钥）, `TENCENT_MEETING_*` | 空 | 详见 `.env.example` 与 `docs/DEPLOYMENT.md`；未配置时连接器与企微 OAuth 均诚实返回待配置，不伪造成功 |

> 所有密钥仅通过服务端环境变量或运维 Secrets 注入，前端界面不保存、也不暴露任何 API Key 或生产凭证。

---

## 四、SQLite 迁移、在线热备份与恢复

- **自动迁移**：启动时按字典序幂等执行 `/db/migrations/*.sql` 全部迁移脚本，并在 `schema_migrations` 表记账。
- **在线热备份**（基于 SQLite `VACUUM INTO`，自动校验 SHA-256 与 `PRAGMA integrity_check`）：
  ```bash
  npm run db:backup
  # 或由企业高管调用受控 API：POST /api/admin/db/backup
  ```
- **验证与恢复**（恢复前请先停止服务进程；自动校验快照完整性并创建 `pre-restore-*.sqlite` 安全快照）：
  ```bash
  npm run db:restore -- ./data/backups/<备份文件名>.sqlite
  ```

---

## 五、健康检查与异常恢复

- `GET /api/health/live`：存活探针（停机排空期间返回 `503`）。
- `GET /api/health/ready`：就绪探针（实测 SQLite 查询、迁移状态与生产静态产物，异常返回 `503`）。
- `GET /api/health`：综合健康摘要（含 SQLite WAL 状态、迁移版本、重启执行恢复计数、大模型配置状态与安全配置态势，不泄露任何密钥）。
- **异常恢复**：服务重启后自动执行持久化 Agent 运行态恢复（`recoverPersistedExecutions`），并捕获畸形 JSON 与后台巡检异常，避免单点异常拖垮主进程。

---

## 六、项目文档与规范索引

- [`AGENTS.md`](./AGENTS.md)（含 [`CLAUDE.md`](./CLAUDE.md) / [`GEMINI.md`](./GEMINI.md) 桥接）：AI 上下文单一事实源导航地图与真坑索引
- [`RULES.md`](./RULES.md) & `.agents/skills/`：仓库强制红线与按需加载的模块化技能树（含 Everything Claude Code 四阶段 SOP）
- [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md)：全栈四层架构、数据表、DAG 调度、执行引擎与安全治理说明
- [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md)：私有化部署、统一环境变量、密钥管理、热备恢复与 CI 运维手册
- [`deploy/e9-lite/README.md`](./deploy/e9-lite/README.md)：泛微 E9 智能审批 Lite 版单容器精简部署说明与平滑升级指南
- [`docs/E9_EMBED_INTEGRATION_GUIDE.md`](./docs/E9_EMBED_INTEGRATION_GUIDE.md)：泛微 OA E9 原位嵌入审批副驾详细集成、API 契约、CSP 白名单与 `postMessage` 协议说明书
- [`docs/USER_GUIDE.md`](./docs/USER_GUIDE.md)：登录认证、角色权限、三端切换与核心业务闭环操作指南
- [`docs/REQUIREMENTS_MATRIX.md`](./docs/REQUIREMENTS_MATRIX.md)：全量需求追踪矩阵（状态分类、代码与测试证据、外部环境待验证清单）
