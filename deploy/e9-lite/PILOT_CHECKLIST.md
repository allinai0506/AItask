# HAFlow × 泛微 OA E9 真实租户试点与大模型联调验收清单

> **说明**：本文档用于客户现场 IT、泛微 E9 实施顾问与 HAFlow 交付工程师共同执行联调验收。涉及真实企业租户地址、RSA 注册信息及大模型 API Key 的条目在未注入真实凭据前统一标记为**「外部环境待验证」**，严禁伪造通过。

---

## 一、交付包清单（`deploy/e9-lite/`）

| 文件 | 用途 |
| --- | --- |
| `.env.e9-lite.example` | 单容器 Lite 版环境变量模板（复制为 `.env` 填写，严禁提交 Git） |
| `docker-compose.yml` | `HAFLOW_ENABLED_PACKS=e9-lite` 单容器生产编排（SQLite WAL 持久卷 + 健康探针） |
| `e9-field-probe.js` | （可选排查工具）泛微 E9 页面只读字段排查脚本；常规零代码实施工作台无需顾问打开 F12 执行 |
| `e9-ecode-snippet.js` | 单版本薄加载器 `v2.0.0`（`Ecode` 一次安装，不内置映射/规则/密钥/灰度名单，支持 `postMessage` v2 最小定位握手与只读安全回填） |
| `e9-mock-host.html` | 独立泛微 E9 流程审批仿真宿主页（用于本地验证 `postMessage` 双向通信） |
| `l3-headless-pre-review-example.ts` | （遗留参考样例）L3 无头协议集成模板（服务端调用预审接口 + 可选字段回写与 IM Webhook 通知，默认安全预演） |
| `extensions/haflow-bs-copilot/` | Chrome / Edge MV3 伴生插件 `v1.5.0`（L1 端侧审批副驾 + M4 跨帧脱水与 HITL，含 GPO 部署说明） |

---

## 二、阶段 A：容器部署与基础安全自检

- [ ] **准备配置文件**：`cd deploy/e9-lite && cp .env.e9-lite.example .env && mkdir -p data`
- [ ] **设置嵌入来源白名单**：将 `HAFLOW_EMBED_ALLOWED_ORIGINS` 设为泛微 E9 精确 Origin（如 `https://oa.corp.internal`，禁 `*` 通配符）。
- [ ] **管理员强密码**：填入 ≥12 位含字母与数字的 `ADMIN_INITIAL_PASSWORD`（或留空，启动后在登录页完成一次性认领）。
- [ ] **启动容器**：`docker compose up -d --build`
- [ ] **核验就绪探针**：`curl -fsS http://127.0.0.1:3000/api/health/ready` 返回 HTTP `200`。
- [ ] **核验能力包与嵌入白名单**：`curl -fsS http://127.0.0.1:3000/api/system/capabilities`，确认：
  - `profileId === "e9-lite"`
  - `enabledPacks` 为 `["core", "pack-approval", "pack-knowledge"]`
  - `embed.configured === true` 且 `embed.rejectedTokens` 为空数组 `[]`
- [ ] **核验 CSP 作用域隔离**：
  - `curl -sI http://127.0.0.1:3000/embed/approval-card | grep -i content-security-policy` 包含 `frame-ancestors 'self' <E9 Origin>`
  - `curl -sI http://127.0.0.1:3000/ | grep -i frame-ancestors` 为空（不影响主应用）。
- [ ] **核验在线热备**：在容器内或宿主执行 `npm run db:backup` 并确认 `./data/backups/` 生成 `.sqlite` 与 `.meta.json`。

---

## 三、阶段 B：大模型真实密钥联调（外部环境待验证）

- [ ] **Fail-Closed 基线**：未配密钥时，在 `/embed/approval-card` 点击「深度 AI 研判」应诚实提示模型未配置（`aiStatus: 'not_configured'`），绝不伪造 AI 结论。
- [ ] **配置真实密钥**：在 `.env` 中二选一：
  - 云端 Gemini：`LLM_PROVIDER=gemini`、`LLM_MODEL=gemini-4-hydrogen`、`GEMINI_API_KEY=<真实密钥>`
  - 内网私有模型：`LLM_PROVIDER=openai_compatible`、`LLM_BASE_URL=<内网地址>`、`LLM_MODEL=<模型名>`、`LLM_API_KEY=<密钥>`
- [ ] **重启并复测**：`docker compose restart` 后点击「深度 AI 研判」，确认返回真实语义结论（`aiStatus: 'completed'`）且耗时符合现场预期。
- [ ] **规则编译复测**：在 `我的审批代理` 中输入大白话偏好执行 AI 编译，核对生成的规则草稿是否合理。

---

## 四、阶段 C：泛微 OA E9 原生连接器联调（外部环境待验证）

- [ ] **泛微后台授权**：确认客户泛微 Ecology 9 的 `ECOLOGY_BIZ_EC` 表已完成 HAFlow `WEAVER_APP_ID` 注册（或已取得预置 `WEAVER_OA_SPK` / `WEAVER_OA_SECRET` / `WEAVER_OA_CPK`）。
- [ ] **内网白名单放行**：将泛微 E9 主机名或网段加入 `CONNECTOR_INTRANET_ALLOWLIST`（例：`oa.corp.internal,10.20.0.0/16`）。
- [ ] **RSA 握手与待办拉取**：在 HAFlow 管理后台「泛微 OA E9」连接器页面执行连通性测试，确认 RSA 注册成功并能拉取指定用户的真实待办列表（`WEAVER_OA_DEFAULT_USER_ID`）。
- [ ] **制度文档导入**：在知识文档库上传至少 1 份客户现行《合同与付款审批制度》并启用 1–3 条核心红线审查规则，用于副驾引用溯源。

---

## 五、阶段 D：三档嵌入形态现场验收

### L1 · 浏览器伴生插件（`extensions/haflow-bs-copilot/` v1.5.0）
- [ ] 试点电脑加载插件（或按 `README_GPO_DEPLOYMENT.md` 通过 AD/GPO 静默下发），填入 HAFlow 地址并使用 Token 或一次性票据换票登录。
- [ ] 打开一张真实泛微 E9 审批单，切换到「智能审批副驾」页签点击「读取当前页面」，确认：标题/金额/发起人识别正确、密码/UKey 字段未被读取。
- [ ] 点击「规则预审」→ 核对风险标签与命中制度依据 → 点击「回填至当前页意见框」，确认文字写入泛微原生签批框且**未自动点击提交**。

### L2 · 泛微 E9 `Ecode` 原位抽屉（`/embed/approval-card`）
- [ ] 在真实泛微 E9 审批单按 `F12` 打开控制台，粘贴并执行 `e9-field-probe.js`，获取准确的 `SELECTORS` JSON。
- [ ] 将 `SELECTORS` 与真实 `HAFLOW_BASE_URL` 填入 `e9-ecode-snippet.js`，粘贴到泛微 E9 `Ecode` 灰度发布（建议先仅对 1 条采购/合同流程生效）。
- [ ] （可选）对接企业 SSO 时，在 `CONFIG.EMBED_TICKET_PROVIDER` 接入后端调用 `POST /api/auth/embed-ticket` 返回 60 秒单次票据，验证抽屉免输密码直登且地址栏不留票据。
- [ ] 用 1 张高额合同单（应提示 `必须亲审`）与 1 张常规小额单分别验证风险提示、制度引用与「一键回填到泛微 OA」。

### L3 · 无头协议集成（`l3-headless-pre-review-example.ts`）
- [ ] 先运行安全预演模式（不带 `--apply`），核对输出的 `preReview` 与 `writebackPayload` 字段符合泛微自定义字段或 IM 卡片契约：
  ```bash
  HAFLOW_URL=https://haflow.corp.internal HAFLOW_TOKEN='<临时会话>' \
    npx tsx deploy/e9-lite/l3-headless-pre-review-example.ts --sample
  ```
- [ ] 配置真实 `WEAVER_WRITEBACK_URL` / `IM_WEBHOOK_URL` 后加 `--apply` 联调，确认真实返回 HTTP `200` 且未配置项如实返回 `external_env_required`。

---

## 六、回滚与卸载预案

- **停用 L2 抽屉**：在泛微 E9 `Ecode` 中禁用或删除粘贴的脚本即可瞬间恢复原样，不影响任何泛微原生表单、数据或历史审批记录。
- **停用 L1 插件**：在 Chrome/Edge 策略移除对应 `ExtensionInstallForcelist` 条目即可。
- **数据保留与备份**：停止 HAFlow 容器后保留 `./data` 卷即可无损留存审批规则、知识库文档与只追加审计日志；如需扩容全量版，仅需修改 `HAFLOW_ENABLED_PACKS=full` 并重启容器。

---

## 七、现场签收记录

| 验收项 | 预期结果 | 实测状态 | 负责人 / 日期 |
| --- | --- | --- | --- |
| Lite 容器启动与 `frame-ancestors` 隔离 | `/api/health/ready` 200；仅 `/embed*` 下发 CSP | 待验收 | |
| 大模型真实推理联调 | `aiStatus: completed` | 外部环境待验证 | |
| 泛微 E9 RSA 注册与待办拉取 | 连通成功并返回真实待办 | 外部环境待验证 | |
| L1 插件 `v1.5.0` 读取与安全回填 | 不读密码框、不自动提交 | 待验收 | |
| L2 `Ecode` 抽屉与（可选）免登票据 | 握手成功、意见回填正常 | 待验收 | |
| 零代码实施工作台验收门禁（新增第 301 条流程） | 试跑口径核对一致、全部必测用例通过且正式数据源就绪后方可冻结发布；回滚不受门禁阻断 | 已本地模拟验证（客户现场待验证） | |
| 多窗口并发与冻结版本一致性（R22） | 双窗口编辑冲突弹窗不覆盖他人修改、`保存并继续` 遇冲突暂停、缺版本返 `428`/过期返 `409`、冻结确认弹窗准确显示待冻结阈值 | 已本地模拟验证（客户现场待验证） | |
| L3 无头预审脚本与回写/通知 | `--apply` 真实回执 200 | 外部环境待验证 | |
