# HAFlow — 泛微 E9 智能审批 Lite 版部署说明

面向**泛微 Ecology 9（E9）等无原生 AI 的老 OA 客户**，通过单环境变量 `HAFLOW_ENABLED_PACKS=e9-lite` 启动精简版，只保留：

| 能力包 | 状态 | 包含范围 |
| --- | --- | --- |
| `core` | 必选启用 | 认证与企微免登、RBAC/部门隔离、只追加审计、统一 LLM 网关、系统配置与 SQLite 热备 |
| `pack-approval` | 已启用 | 个人审批代理（预审归类 / 批量签批 / 规则编译）+ 泛微 OA E9 原生 RSA / paService 连接器 |
| `pack-knowledge` | 已启用 | 分类制度文档库、业务档案、合规审查与 DocStudio 起草（为审批预审提供制度溯源依据） |
| `pack-tasks` | 已裁剪 | 今日工作台、收件箱、项目与任务、风险催办、主动发现、经营报表（接口返回 `404 CAPABILITY_PACK_DISABLED`） |
| `pack-agents` | 已裁剪 | DAG 智能体调度、AI 专项排查、技能工厂、其余 7 类连接器与低代码工作流 |
| `pack-aibase` | 已裁剪 | 通用企业 AI 底座 M1–M4（MCP 网关 / Python 沙箱 / 语义层 / 多租户 / DOM 适配器） |

> 默认落地页自动切换为 **`我的审批代理`（`approvalagent`）**；左侧导航、顶部「新建任务」按钮、系统管理页签与前端预加载均已自动裁剪，不会产生无效菜单或 404 请求。

## 一、Docker 单容器启动（推荐）

```bash
cd deploy/e9-lite
mkdir -p data

# 可选：通过环境变量或 .env 文件传入模型密钥与泛微 E9 网关地址
# export GEMINI_API_KEY=...
# export WEAVER_OA_URL=https://oa.corp.internal
# export WEAVER_APP_ID=...

docker compose up -d --build
```

启动后验证：

```bash
# 查看就绪探针
curl -fsS http://127.0.0.1:3000/api/health/ready

# 查看当前启用能力包与预设档位
curl -fsS http://127.0.0.1:3000/api/system/capabilities
```

## 二、裸机 / Node.js 22 直接启动

```bash
npm ci
npm run build
NODE_ENV=production HAFLOW_ENABLED_PACKS=e9-lite npm start
```

开发预览：

```bash
HAFLOW_ENABLED_PACKS=e9-lite npm run dev
```

## 三、常用预设与平滑升级

只需修改 `HAFLOW_ENABLED_PACKS` 并重启容器即可无损平滑扩展，SQLite 数据完全兼容：

- `e9-lite`（或 `lite`）：`core,pack-approval,pack-knowledge`（推荐给泛微 E9 审批+制度客户）
- `approval-only`：`core,pack-approval`（纯极简智能审批）
- `knowledge-only`：`core,pack-knowledge`（纯知识库与合规审查）
- `full`（或留空）：全量企业版（启用全部 6 个能力包）
- 逗号组合：例如 `core,pack-approval,pack-knowledge,pack-aibase`
