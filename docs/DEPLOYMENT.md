# HAFlow 企业级 AI 任务调度中枢 — 私有化部署与运维手册

## 1. 运行环境要求

| 组件 | 最低要求 | 推荐生产配置 |
| --- | --- | --- |
| 操作系统 | Linux (Ubuntu 22.04+ / Rocky Linux 9+) | Linux x86_64 / ARM64 容器化环境 |
| Node.js | **Node.js v22.14+**（内置 `node:sqlite`） | Node.js v22 LTS |
| CPU / 内存 | 2 vCPU / 4 GB RAM | 4 vCPU / 8 GB RAM |
| 磁盘存储 | 20 GB SSD（用于 SQLite WAL 文件及日志） | 100 GB NVMe + 每日异地快照 |
| 监听端口 | TCP `3000`（前置 Nginx / Envoy 终止 TLS） | HTTPS `443` 反向代理至 `127.0.0.1:3000` |

## 2. 快速安装与启动

```bash
# 1. 安装依赖
npm ci

# 2. 复制并配置环境变量（严禁将 .env 提交至 Git 仓库）
cp .env.example .env

# 3. 执行前端构建（生成 dist/ 静态产物）
npm run build

# 4. 运行自动化单元与端到端回归测试
npm test

# 5. 启动生产服务（监听 0.0.0.0:3000，自动执行 /db/migrations/*.sql 迁移）
NODE_ENV=production npm start
```

开发调试模式运行：
```bash
npm run dev
```

## 3. 大模型接入配置（支持云端 Gemini 与内网私有化模型切换）

所有模型密钥严格通过服务端环境变量注入，前端界面不提供、也不存储任何 API Key。

### 方式 A：接入 Google Gemini（默认）
```env
LLM_PROVIDER="gemini"
LLM_MODEL="gemini-4-hydrogen"
GEMINI_API_KEY="your-gemini-api-key"
```

### 方式 B：内网私有化部署（vLLM / Ollama / 通义千问 / DeepSeek OpenAI 兼容网关）
```env
LLM_PROVIDER="openai_compatible"
LLM_BASE_URL="http://10.0.20.15:8000/v1"
LLM_MODEL="Qwen2.5-72B-Instruct"
LLM_API_KEY="internal-gateway-token"
```

> **防伪造约束**：若未配置上述有效密钥或内网模型端点不可达，所有 AI 接口将明确返回 `HTTP 503 (LLM_NOT_CONFIGURED)` 或 `HTTP 502 (LLM_INVOCATION_FAILED)`，系统绝不会返回伪造或硬编码的 AI 分析结果。

## 4. 企业外部系统连接器与内网白名单配置

在 `.env` 或 Kubernetes Secret 中按需配置以下外部租户凭证（未配置项将诚实保持「待配置外部凭据」与「尚未完成生产联调验证」状态，支持契约测试与字段映射验证，绝不伪造实盘推送）：

- **钉钉**：`DINGTALK_APP_KEY`, `DINGTALK_APP_SECRET`, `DINGTALK_WEBHOOK_URL`（HMAC-SHA256 验签与签名 URL）
- **飞书**：`FEISHU_APP_ID`, `FEISHU_APP_SECRET`, `FEISHU_WEBHOOK_URL`（SHA256/HMAC-SHA256 事件验签与互动卡片）
- **企业微信**：`WECOM_CORP_ID`, `WECOM_AGENT_SECRET`, `WECOM_WEBHOOK_URL`（SHA1 回调验签与 Markdown 推送）
- **SAP S/4HANA**：`SAP_ODATA_URL`, `SAP_CLIENT_ID`, `SAP_API_TOKEN`（SOAP XML Envelope / OData JSON + `X-SAP-Signature`）
- **用友 YonBIP**：`YONYOU_API_URL`, `YONYOU_APP_KEY`, `YONYOU_APP_SECRET`（REST + `X-Yonyou-Signature` HMAC-SHA256）
- **金蝶云·苍穹**：`KINGDEE_API_URL`, `KINGDEE_ACCT_ID`, `KINGDEE_APP_SECRET`（JDBC / K3Cloud REST + `X-Kingdee-Signature`）
- **泛微 OA**：`WEAVER_OA_URL`, `WEAVER_APP_ID`, `WEAVER_TOKEN`（REST / 非侵入式 UI 适配 + `X-Weaver-Signature`）
- **腾讯会议**：`TENCENT_MEETING_API_URL`, `TENCENT_MEETING_SECRET_ID`, `TENCENT_MEETING_SECRET_KEY`（TC3-HMAC-SHA256 验签 + 本地纪要文件上传）

### 企业内网白名单与 Webhook 严格验签
```env
# 允许出站访问的内网 ERP/OA 域名或网段（支持精确主机、通配域名、IPv4 与 CIDR）
# 云元数据地址 (169.254.169.254) 始终被无条件拦截
CONNECTOR_INTRANET_ALLOWLIST="*.xinghai.internal,*.enterprise.internal,10.20.0.0/16"

# 生产环境强制所有入站 Webhook 必须配置密钥并通过厂商加密验签
CONNECTOR_STRICT_WEBHOOK_SIGNATURE="true"
```

## 5. 数据库迁移、备份与恢复

- **数据库路径**：通过 `HAFLOW_DB_PATH` 指定（默认 `./data/haflow.sqlite`，开启 `WAL` 日志模式）。
- **自动迁移**：服务启动时自动按字典序执行 `/db/migrations/001_initial_schema.sql` 与 `002_workflows_and_transactions.sql`，并在 `schema_migrations` 表中幂等记账。
- **在线热备份建议**：
  ```bash
  # 使用 SQLite 在线备份命令（不中断业务写入）
  sqlite3 ./data/haflow.sqlite ".backup '/var/backups/haflow_$(date +%F_%H%M).sqlite'"
  ```
- **备份留存策略**：每日全量热备 + 异地加密归档，审计日志满足等保三级 ≥ 180 天留存要求。

## 6. 反向代理与健康检查

### 健康检查端点
- `GET /api/health`：返回 `{ ok: true, dbPath, serverDate, llm: { provider, model, configured, privateMode } }`，可直接配置为 Kubernetes `livenessProbe` / `readinessProbe`。

### Nginx 反向代理核心配置示例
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

## 7. 运维巡检与故障排查

| 现象 | 排查方式 | 处理建议 |
| --- | --- | --- |
| AI 解析/拆解返回 `503` | 请求 `GET /api/health` 检查 `llm.configured` | 在服务端配置 `GEMINI_API_KEY` 或 `LLM_PROVIDER=openai_compatible` + `LLM_BASE_URL` 后重启 |
| 连接器回写提示 `external_env_required` | 检查对应系统环境变量是否配置 | 按第 4 节注入企业租户 Token/Webhook URL |
| 接口返回 `403` | 在「组织与权限 → 服务端审计日志」筛选 `权限变更` | 核对操作者 RBAC 角色（高风险 Agent/连接器/流程/审计需对应角色授权） |
| 跨系统流程出现「已补偿」状态 | 在「集成与低代码流程 → 事务一致性监控」查看 `transaction_journal` | 核对目标系统网络与幂等键，修复外部接口后使用新幂等键重放 |
