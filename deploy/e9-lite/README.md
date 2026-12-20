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
cp .env.e9-lite.example .env
mkdir -p data

# 编辑 .env 填入 HAFLOW_EMBED_ALLOWED_ORIGINS、模型密钥与泛微 E9 网关地址（留空也能先启动验证）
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

## 四、原位嵌入泛微 OA E9（阶段 2：去壳审批副驾卡片）

除独立打开 Lite 工作台外，也可将去壳轻路由 **`/embed/approval-card`** 直接挂进泛微 E9 流程审批页：

1. **配置嵌入来源白名单**：在环境变量中配置精确 origin（逗号分隔，禁止 `*` 通配符），服务端仅对 `/embed` 与 `/embed/*` 下发 `Content-Security-Policy: frame-ancestors 'self' <origins>`：
   ```bash
   export HAFLOW_EMBED_ALLOWED_ORIGINS=https://oa.corp.internal
   ```
2. **挂载 E9 Ecode 模板**：打开 [`./e9-ecode-snippet.js`](./e9-ecode-snippet.js)，修改顶部的 `HAFLOW_BASE_URL` 并按需微调表单字段 DOM 选择器，粘贴至泛微 E9 `Ecode` 或流程自定义代码块。
3. **本地联调仿真**：使用 [`./e9-mock-host.html`](./e9-mock-host.html) 模拟泛微 E9 流程审批页与 `/embed/approval-card` 之间的 `postMessage` 握手、单据推送及意见一键回填。
4. **外部单据预审接口**：`POST /api/approval-agent/embed-pre-review`（需登录认证；复用个人三层审批规则、企业 AI 治理硬护栏、启用 `pack-knowledge` 时的只读制度引用，以及可选 Fail-Closed AI 语义研判）。
5. **原位合规审查轻路由**：启用 `pack-knowledge` 时，也可直接嵌入 **`/embed/docstudio`**（支持 `purpose: 'embed_docstudio'` 一次性免登票据、无大模型密钥可用的 `POST /api/doc-studio/embed-quick-check` 规则与业务档案速查，以及严格 Fail-Closed 的深度 AI 逐条审查）。

> 完整协议字典、API 字段说明、CSP 白名单排查与 E9 字段适配指南见 [`../../docs/E9_EMBED_INTEGRATION_GUIDE.md`](../../docs/E9_EMBED_INTEGRATION_GUIDE.md)。

## 五、客户试点交付工具包

| 文件 | 用途 |
| --- | --- |
| [`./.env.e9-lite.example`](./.env.e9-lite.example) | 单容器生产环境变量模板（复制为 `.env` 后填写，不含真实密钥） |
| [`./e9-field-probe.js`](./e9-field-probe.js) | 泛微 E9 页面只读字段排查脚本（F12 控制台生成 `CONFIG.SELECTORS`，屏蔽密码/UKey 字段） |
| [`./l3-headless-pre-review-example.ts`](./l3-headless-pre-review-example.ts) | L3 无头协议集成模板（服务端调用预审 + 可选字段回写/IM 通知，默认安全预演） |
| [`./e9-sso-ticket-bridge.jsp.example`](./e9-sso-ticket-bridge.jsp.example) | 零二次登录 HMAC 换票 JSP 参考模板（环境变量读取密钥，仅下发 60 秒一次性 `embedTicket`） |
| [`./E9_EM7_AND_NGINX_GUIDE.md`](./E9_EM7_AND_NGINX_GUIDE.md) | 10 秒应急回滚、灰度放量、EM7 移动端适配、Nginx 反代与流程版本升级运维手册 |
| [`./PILOT_CHECKLIST.md`](./PILOT_CHECKLIST.md) | 泛微 E9 真实租户与大模型密钥联调验收清单（含回滚预案与签收表） |

L3 无头模板快速试跑（默认 `--dry-run`，不外发）：
```bash
HAFLOW_URL=http://127.0.0.1:3000 HAFLOW_IDENTIFIER=shen.mz@xinghai.cn HAFLOW_PASSWORD='<密码>' \
  npx tsx deploy/e9-lite/l3-headless-pre-review-example.ts --sample
```


