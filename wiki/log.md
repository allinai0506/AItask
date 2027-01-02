---
title: Wiki 演进日志
category: meta
tags: [log, changelog]
updated: 2026-12-09
---

# Wiki 演进日志（append-only）

## [2026-11-29] init | Initial repository analysis

从仓库全量调查建立初始 Wiki（本人精读 schema/七要素/DAG/执行引擎/风险/发现/LLM 客户端 + 三路并行调查 app.ts 路由、连接器栈、安全与数据层）。

确立的信息架构：按「系统如何工作」组织，而非代码目录——

- 系统层：system-overview、architecture
- 业务域：domain-model、work-item-lifecycle、seven-elements-gate、agent-execution、ai-work-discovery、risk-monitoring、connectors-integrations、analytics-dashboards
- 基础设施：data-model、auth-rbac-audit、api-surface
- 开发：testing、frontend、common-change-paths、gotchas

调查发现的主要知识点：

- 七要素门禁覆盖全部 9 类创建/转换入口，服务端强制
- WorkItem 8 状态白名单状态机与 Agent DAG 执行 9 步骤状态机双轨并存
- 诚实 fail-closed 语义贯穿 LLM(503)/连接器(external_env_required)/执行器(等待执行器)/通知(三态)
- 26 条已核实真坑（含 5 处文档口径漂移）
- 反编造门禁、幂等租约、审计哈希链、data_origin 演示隔离四大技术机制

## [2026-11-29] update | 全量逐条核对（verification pass）

应用户要求对全部 20 页逐条反向核对 claim → 真实代码（本人 grep/sed 复核，含此前来自子代理报告的全部高危断言）。

核对结果：约 60 项 claim 逐条验证，发现并修复 4 处漂移——

- `can*` 对象级判定函数 12 → **14**（auth-rbac-audit、common-change-paths）
- Approval 类型 3 → **4**（domain-model，补 `workflow_approval`）
- `strictSignatureMode()` 只认 `NODE_ENV` 不认 `APP_ENV`（connectors-integrations 精确化 + 新增 gotchas #26）
- data-model pragma 清单补 `temp_store=MEMORY`

其余全部吻合（装配顺序、锁定/会话参数、弱密码双名单、reset 26 表、哈希链 rowid 序、租约 30s/1s-300s、退避常量、一致性巡检 8 类、201/200 去重、5 分钟防重放窗唯一属于钉钉、fail-closed 恰 8 个测试文件等）。

## [2026-11-29] update | 修复 Codex 审核 2 个 P2

PR #1 审核发现的 2 处失实表述，逐条对照代码验证后修正：

- agent-execution.md 崩溃恢复：删除「自然续跑」误导表述，明确**恢复只重新入队、不会自动推进**——服务端无执行驱动定时器（runtimeEntry 唯一定时器是 5 分钟风险巡检），续跑需显式 `POST /api/executions/:id/advance` 或前端 auto-run 开关（`autoRunActive` 默认 `false`）。
- analytics-dashboards.md：删除 personal-summary「失败降级路径」的不实 claim——`generatePersonalSummaryWithLLM` 直 await 无 catch，错误经 handleRouteError 原样返回；显式标注其与执行摘要降级模式的差异，防止消费方据不存在路径设计。

两处均先验证属实再修改（runtimeEntry 定时器、WorkItemsView autoRunActive 默认值、analyticsService 无 catch、路由转发）。执行摘要的降级表述（agent-execution.md:21）经核实正确，保留。

## [2026-11-29] update | P1 闭环补齐（迁移 012/013、自定义连接器与分域同步、组织 CRUD 与通讯录落库、规则联动）

同步 data-model.md 与 connectors-integrations.md：补充迁移 `012_extension_and_agent_rules.sql` 与 `013_connector_domain_sync.sql`、自定义连接器注册/删除及 `organization/messaging/approvals` 分域同步策略（`sources.domain_sync_json` / `sources.is_custom`），并记录由 `tests/p1_gaps_closure.test.ts` 验证的新增能力。

## [2026-11-29] update | P2 闭环补齐（看板周期筛选与趋势图、部门/企业 AI 复盘、统一审批通知、看板拖拽/甘特图与移动/PDA 增强）

同步 analytics-dashboards.md：补充四大看板 `period=all|week|month|quarter|custom` 周期筛选、`completionTrend` 6 桶真实趋势序列、`POST /api/analytics/scope-report` 部门/企业 AI 复盘（严格 RBAC 与 503 Fail-Closed）以及 `POST /api/work-items/:id/deliverables` 现场照片（JPG/PNG/WEBP 魔数校验）上传支持；新增 `tests/p2_final_closure.test.ts` 验证。

## [2026-11-29] update | 真实企业微信 OAuth2 扫码登录打通

同步 `auth-rbac-audit.md`、`.env.example`、`README.md` 与 `docs/DEPLOYMENT.md`：新增 `server/security/wecomOAuth.ts` 与 `SecurityService.createSessionForUser`，打通 `GET /api/auth/wecom/url`、`GET /api/auth/wecom/callback`（含尾部斜杠兼容、单次 state 防重放、真实 `qyapi.weixin.qq.com` `gettoken`/`auth/getuserinfo`/`user/get` 调用、60 秒单次 `exchangeCode`）、`POST /api/auth/wecom/exchange` 及登录页弹窗回传，并新增 `tests/wecom_oauth.test.ts` 验证。

## [2026-11-29] update | 一键部署企业演示数据包与首次登录看板即时可视

新增 `server/db/demoPack.ts` 与 `POST /api/admin/deploy-demo-pack`（仅非生产环境 + `org:manage` 权限 + 幂等事务入库 + 只追加审计），一键写入 3 个跨部门项目案例、5 个合规七要素会议纪要任务、4 项战略目标与 12 名成员技能画像，并配套前端首次非生产登录自动预览兜底与 `tests/demo_pack.test.ts` 验证。

## [2026-11-29] update | Cloud Run 免费版抗重启会话恢复与 HttpOnly Cookie 保活

同步 `auth-rbac-audit.md`、`README.md` 与 `docs/DEPLOYMENT.md`：`SecurityService` 升级为 `hf1` HMAC-SHA256 签名会话令牌（支持 `SESSION_SECRET` / `ADMIN_INITIAL_PASSWORD` 派生 / 进程随机密钥兜底），以 `sessions.revoked_at` 墓碑保留严格吊销语义并在无持久盘冷启动时自动水合恢复有效会话；登录与企微换票下发 `HttpOnly` Cookie（含 Cookie 写请求 CSRF 校验）并新增 `GET /api/auth/session` 供前端刷新无感恢复；`Dockerfile` 改为 `CMD ["node", "server.ts"]` 保障 `SIGTERM` 直达；补充 `tests/auth_security.test.ts` 用例 8 与 `tests/frontend_auth_401.test.ts` 刷新恢复测试。

## [2026-11-29] update | 新增「工商业分布式光伏电站投资开发运营演示数据包」一键切换

新增 `server/db/solarDemoPackData.ts` 并扩展 `server/db/demoPack.ts` 与 `POST /api/admin/deploy-demo-pack` 支持 `packId` 白名单切换（`enterprise_general` / `solar_pv_ci`）：切换光伏包时在事务内隔离清理通用 `seed_demo` 业务数据（严禁触碰 `audit_logs`）并写入宁夏 100MW 集中式并网、N 型组件采购与 EPC 对账、华东工商业分布式屋顶集群运维三大跨部门项目、5 条七要素合规任务、1 条待处理 18MW TPO 屋面商机信号、2 条光伏 AI 业务发现、4 项光伏战略目标及 12 名岗位技能画像；看板、侧边栏底部与组织架构页均提供一键切换入口，并补充 `tests/demo_pack.test.ts` 用例 3 验证。

## [2026-12-01] update | 落地一期「企业知识库与规则/模板中心」

新增迁移 `db/migrations/014_enterprise_knowledge_hub.sql`（`knowledge_business_profiles`、`knowledge_documents`、`knowledge_review_rules`、`knowledge_doc_templates`）、`server/knowledge/knowledgeService.ts`、`server/routes/knowledgeRoutes.ts` 与前端 `src/components/modules/KnowledgeHubView.tsx`（接入侧边栏与领导视角入口）：落地 5 类业务档案与别名表（支持 CSV 台账导入）、4 桶知识文档（支持 `.docx`/`.pdf`/`.txt`/`.md`/`.csv` 条款/行级切块与 `现行有效`/`已废止` 硬开关）、自然语言审查规则（支持从历史批注反推规则草稿，未配置 LLM 密钥严格 `503 LLM_NOT_CONFIGURED`）及零幻觉填槽模板预览；全部写操作均走部门范围 RBAC 与哈希链只追加审计，并通过 `tests/knowledge_hub.test.ts` 验证。

## [2026-12-01] update | 落地二期「智能合规审查与文书生成工作台」

新增迁移 `db/migrations/015_smart_doc_studio.sql`（`doc_compliance_reviews`、`doc_generated_drafts`）、`server/docstudio/docStudioService.ts`、`server/routes/docStudioRoutes.ts` 与前端 `src/components/modules/DocStudioView.tsx`（接入侧边栏与领导视角「合规审查与文书」入口）：打通合同/招标/标书上传审查（自动联动知识库已启用规则、现行制度与业务档案别名踩坑提醒；条款采纳/忽略处置；导出意见书；遵循七要素门禁一键转交整改待办）及标书/合同文书生成（支持纯零幻觉台账直填与 AI 定向起草双模式、在线编辑定稿、一键送审合规闭环），未配置大模型密钥严格 `503 LLM_NOT_CONFIGURED`，并通过 `tests/doc_studio.test.ts` 验证。

## [2026-12-01] update | 落地企业 Skills 工具池与「目标驱动自主智能体指挥台」

新增迁移 `db/migrations/016_goal_agent_missions.sql`（`agent_goal_missions`）、`server/agents/enterpriseSkills.ts`、`server/agents/goalAgentEngine.ts`、`server/routes/goalAgentRoutes.ts` 与前端 `src/components/modules/GoalAgentView.tsx`（置于领导视角与全量导航首位）：将 5 项企业业务技能（跨系统对账、知识库与别名核验、合同标书合规审查、零幻觉直填起草、高风险动作提案）统一注册进 `SandboxedToolExecutor` 白名单（白名单工具扩充至 12 项），实现「输入业务目标 → 多轮自主调用技能 → 观察真实证据 → 动态重规划追加排查 → 输出证据链专报 → 人工一键批准/驳回执行动作」完整闭环；未配置大模型密钥严格 `503 LLM_NOT_CONFIGURED`，批准任务严格走七要素门禁，未配置外部连接器严格标为「待配置外部连接器」，并通过 `tests/goal_agent.test.ts` 验证。

## [2026-12-01] update | 落地一期「企业 AI 底座与统一系统管理配置中心」

新增迁移 `db/migrations/017_platform_admin_foundation.sql`（`enterprise_custom_skills`、`agent_governance_policies`）、`server/platform/platformAdminService.ts`、`server/routes/platformAdminRoutes.ts` 与前端 `src/components/modules/SystemAdminConsoleView.tsx`（统一收口配置总览、声明式业务技能工厂、智能体治理与审批策略、连接器与流程、组织权限与审计 5 大页签）：支持企业管理员零代码声明式创建/编辑/启停/沙箱试跑自定义企业技能（绑定知识桶、红线场景、档案类型、文书模板与业务指令，无动态代码执行），启用后实时注入 `EnterpriseSkillRegistry` 与 `GoalAgentEngine` 供自主智能体动态发现调用；智能体治理策略实时约束最大自主轮次、单次技能数、金额审批红线、角色技能白名单与全局技能启停（七要素门禁服务端永久锁定开启），全部写操作与沙箱测试严格要求 `org:manage` 权限并记录防篡改审计链，并通过 `tests/platform_admin_foundation.test.ts` 验证。

## [2026-12-01] update | 落地二期「连接器零代码查询/动作模板、技能实时取数绑定与上线就绪度向导」

新增迁移 `db/migrations/018_connector_action_templates.sql`（`connector_action_templates`、`custom_skill_action_bindings`）、`server/platform/connectorActionService.ts`、`/api/admin/platform/action-templates` CRUD 与联调探针路由及前端 `src/components/modules/ConnectorActionTemplatesPanel.tsx`：支持为任意外部连接器零代码声明只读 HTTP 查询与受控写入动作模板（仅引用服务端环境变量名、绝不明文存密钥；所有出站 URL 强制走 `evaluateOutboundUrlPolicy` 防 SSRF 与内网白名单校验；缺少环境变量严格 Fail-Closed `external_env_required`；`write_action` 永久强制人工审批并在自主只读执行时自动拦截）；自定义技能新增 `connector_action_query` 模式并支持绑定多个连接器模板直连取数供 `GoalAgentEngine` 使用；管理后台总览页升级为基于实时库表计算的 5 步上线就绪度检查清单，并通过 `tests/platform_admin_foundation.test.ts` 全量验证。

## [2026-12-04] update | 落地大型企业级 RBAC 权限体系一期（6 档数据域、多级部门树、一人多角色与三员分立）

新增迁移 `db/migrations/022_enterprise_rbac_phase1.sql`（`departments.parent_department_id`、`role_policies.custom_department_ids_json` 与 6 档 `data_scope`、`user_roles` 多对多表），同步升级 `server/security/auditAndRbac.ts`、`server/db/database.ts`、`server/app.ts`、`server/analytics/analyticsService.ts`、各业务路由与前端 `OrganizationView.tsx` / `OrgRolesMatrixPanel.tsx`：修复内置角色修改不生效、`project`/`self` 同部门泄露及自定义全企业角色被硬编码拦截 3 处鉴权缺口；落地 `enterprise`/`dept_and_sub`/`department`/`custom_departments`/`project`/`self` 6 档数据域、多级组织树递归隔离与环校验、一人多角色并集授权（`PATCH /api/users/:id/roles`）、三员分立（`role:manage` 与 `org:manage`/`audit:read` 解耦）及知识库/智能文档/数据导出 37 项细粒度动作权限，通过 `tests/enterprise_rbac_phase1.test.ts` 与既有 7 套安全/业务测试全量验证。

## [2026-12-05] fix | 删除任务后不再复用任务 ID

手工建单、信号转单（单条和批量）、发现转单和项目子任务不再用当前任务数推算新编号。新记录使用 `WI-` 加 UUID，存量 ID 不变。回归见 `tests/workitem_id_regression.test.ts`。

## [2026-12-05] update | 完成企业级 IAM 与 AI 原生护栏 Phase 3（P1 + P2）全栈闭环

同步 `auth-rbac-audit.md`：落地迁移 `025_enterprise_rbac_phase3_p1.sql` 与 `026_enterprise_rbac_phase3_p2.sql`、后端 SoD 三员/自定义互斥硬拦截、组织增强（兼职部门/直属上级防环/外包隔离）与 JML 一键清权、按人绑定角色作用域（Scoped Role Binding）、AI 智能体 OBO 权限继承与密级封顶（覆盖 `/api/executions/start`、`EnterpriseSkillRegistry`、`GoalAgentEngine` 与知识库 RAG 检索）及业务侧 JIT 24h/72h/7d 自助提权审批流；前端落地完整管理界面、动态防泄密页水印/导出水印头与管理后台向导式入口，并通过 `tests/enterprise_rbac_phase3_p1.test.ts` 与 `tests/enterprise_rbac_phase3_p2.test.ts` 验证。

## [2026-12-09] update | 全量代码对账、补齐 4 个核心业务域 Wiki 并完成全库 Wiki Lint

对照当前仓库真实代码（迁移 `001`~`026`、7 个模块化路由、`HotReadResponseCache`、15 个前端模块与 43 个服务端测试 + Playwright 套件）完成系统性刷新与反向 Evidence 核验：

- **新建 4 个业务域页面**：`knowledge-hub.md`（企业知识库/密级/OBO 检索）、`doc-studio.md`（合规审查/零幻觉与 AI 双模式起草/整改转单）、`goal-agent-and-skills.md`（自主排查/自定义技能工厂/AI 治理熔断与模拟器/零代码连接器动作模板）、`personal-approval-agent.md`（个人审批代理三层规则与批量签批红线）。
- **刷新 12 个存量页面并消除口径漂移**：更新 `index.md`、`WIKI.md`、`system-overview.md`、`architecture.md`、`domain-model.md`、`data-model.md`、`api-surface.md`、`connectors-integrations.md`（补泛微 E9 RSA 与腾讯会议原生客户端）、`analytics-dashboards.md`、`frontend.md`（更新至 15 模块/KeepAlive/双模式菜单/apiClient 缓存并核实原 4 个 UNKNOWN 面板真实接通状态）、`testing.md`、`common-change-paths.md`、`gotchas.md`、`seven-elements-gate.md` 与 `auth-rbac-audit.md`（修正 `ALL_PERMISSION_ACTIONS` 实际 38 项及 `/rbac/resource-acls` 复数路径）。

## [2026-12-09] update | 落地自动化 Wiki Lint 硬门禁与 CI 变更同步提醒

新增 `scripts/wiki-lint.ts`（`npm run wiki:lint`）、`tests/wiki_lint.test.ts` 并接入 `.github/workflows/ci.yml`（`npm run wiki:lint -- --check-diff`），同步更新 `wiki/WIKI.md`、`wiki/testing.md` 与 `AGENTS.md`：在本地测试与 CI 中自动强校验 Wiki frontmatter、`[[slug]]` 断链、孤儿页、Evidence 完整性及引用文件路径/`#Symbol` 存在性，并对核心域代码改动遗漏 Wiki 同步输出告警提醒。

## [2026-12-19] update | 落地能力包开关 `HAFLOW_ENABLED_PACKS` 与 E9 智能审批 Lite 版裁剪模式

新增 `src/utils/capabilities.ts`、公开元数据接口 `GET /api/system/capabilities`、服务端能力包路由门禁（禁用包统一返回 `404 CAPABILITY_PACK_DISABLED` 并跳过挂载禁用路由器）、前端动态导航/预加载/系统管理页签裁剪及单容器部署包 `deploy/e9-lite/`；同步更新 `.env.example`、`README.md`、`docs/DEPLOYMENT.md`、`docs/ARCHITECTURE.md`（§6 能力包矩阵、双端裁剪与阶段 2 规划）、`wiki/architecture.md`、`wiki/api-surface.md` 与 `wiki/frontend.md`，并新增 `tests/capability_packs.test.ts` 验证全量、`e9-lite` 与 `approval-only` 模式。

## [2026-12-19] update | 落地阶段 2 去壳嵌入审批副驾 `/embed/approval-card` 与泛微 E9 挂载模板

新增 `server/security/embedPolicy.ts`（`HAFLOW_EMBED_ALLOWED_ORIGINS` 白名单与 `/embed*` 限定 `frame-ancestors` CSP）、`PersonalApprovalAgentService.evaluateExternalItem` 与 `POST /api/approval-agent/embed-pre-review`（复用三层规则、企业 AI 治理硬护栏、启用 `pack-knowledge` 时的只读制度引用与可选 Fail-Closed AI 研判）、去壳轻路由组件 `src/components/embed/EmbedApprovalCardView.tsx`（严格 `postMessage` 来源校验）及 `deploy/e9-lite/e9-ecode-snippet.js`、`deploy/e9-lite/e9-mock-host.html`；同步更新 `.env.example`、`README.md`、`docs/DEPLOYMENT.md`、`docs/ARCHITECTURE.md`（§6.4）、`deploy/e9-lite/docker-compose.yml`、`deploy/e9-lite/README.md`、`wiki/personal-approval-agent.md`、`wiki/api-surface.md` 与 `wiki/frontend.md`，并新增 `tests/embed_approval_card.test.ts` 验证安全策略、CSP 隔离、预审与能力包门禁。

## [2026-12-19] update | 补齐阶段 2 详版集成手册并完成阶段 3（一次性免登票据 + 伴生插件 v1.5.0）

新增详版集成与协议说明书 `docs/E9_EMBED_INTEGRATION_GUIDE.md`（并在 `README.md`、`docs/DEPLOYMENT.md`、`deploy/e9-lite/README.md` 建立索引）；落地 `server/security/embedTicketService.ts` 与 `POST /api/auth/embed-ticket` / `POST /api/auth/embed-exchange`（SHA-256 索引、60 秒有效、单次原子核销、`purpose` 与 `targetOrigin` 绑定、`Cache-Control: no-store`、审计日志不泄露明文票据）；升级 `EmbedApprovalCardView.tsx` 支持 `?ticket=`（立即从地址栏剥离）与受信任 `haflow:auth-ticket` 免登换票，`deploy/e9-lite/e9-ecode-snippet.js` 新增可选 `EMBED_TICKET_PROVIDER` 钩子；升级 `extensions/haflow-bs-copilot/` 至 `v1.5.0` 新增「智能审批副驾」页签并保留全部 M4 多帧脱水与 HITL 能力；扩展 `tests/embed_approval_card.test.ts` 覆盖阶段 3 票据安全不变量并同步 `docs/ARCHITECTURE.md`、`wiki/api-surface.md` 与 `wiki/personal-approval-agent.md`。

## [2026-12-19] update | 落地外部预审台账、采纳反馈闭环与 ROI 看板

新增迁移 `db/migrations/031_embed_prereview_ledger.sql`（`embed_prereview_ledger` 表），`PersonalApprovalAgentService.evaluateExternalItem` 每次落库并返回 `ledgerId`；新增 `GET /api/approval-agent/embed-ledger`（含透明启发式工时估算公式与企业视角权限门禁）、`POST /api/approval-agent/embed-ledger/:id/feedback`（`adopted_direct / adopted_edited / ignored`，强制归属本人 403 + 审计）及 `POST /api/approval-agent/embed-ledger/:id/distill-rule`（一键沉淀 `distilled` 个人规则）；打通 `EmbedApprovalCardView.tsx` 与 `extensions/haflow-bs-copilot/sidepanel/panel.js` 反馈回传，并在 `PersonalApprovalAgentView.tsx` 新增「副驾预审台账与 ROI」页签（`EmbedPreReviewLedgerPanel.tsx`）；同步更新 `docs/E9_EMBED_INTEGRATION_GUIDE.md`、`wiki/personal-approval-agent.md`、`wiki/api-surface.md`、`wiki/data-model.md` 并扩展 `tests/embed_approval_card.test.ts` 用例 6。

## [2026-12-19] update | 落地去壳原位合规审查卡片 `/embed/docstudio`

新增去壳轻路由组件 `src/components/embed/EmbedDocStudioCardView.tsx`（挂载于 `/embed/docstudio`，沿用 `frame-ancestors` CSP 隔离与 `pack-knowledge` 门禁）；扩展 `EmbedTicketService` 支持 `purpose: 'embed_docstudio'`；新增无大模型依赖的确定性规则与业务档案别名速查 `DocStudioService.runQuickRuleCheck` 与 `POST /api/doc-studio/embed-quick-check`，同时复用严格 Fail-Closed（`503 LLM_NOT_CONFIGURED`）的 `POST /api/doc-studio/reviews/run` 深度 AI 逐条审查、条款处置及意见回填；扩展 `tests/embed_approval_card.test.ts` 用例 7 并同步 `docs/E9_EMBED_INTEGRATION_GUIDE.md`、`deploy/e9-lite/README.md`、`wiki/doc-studio.md` 与 `wiki/api-surface.md`。

## [2026-12-19] update | 升级泛微 E9 双卡协同抽屉、伴生插件联动与 E2E 回归套件

升级 `deploy/e9-lite/e9-ecode-snippet.js` 与 `deploy/e9-lite/e9-mock-host.html` 支持在同一抽屉内切换「审批预审」（`/embed/approval-card`）与「合规审查」（`/embed/docstudio`），自动推断文书场景推送 `haflow:doc-context` 并兼容 `haflow:fill-opinion / haflow:fill-review-opinion` 回填；升级 `extensions/haflow-bs-copilot/` 新增「免登打开合规审查」按钮（签发 `embed_docstudio` 短期票据）；新增 `tests/browser/e9_embed_e2e.spec.ts` 覆盖双卡握手、回填与 ROI 台账端到端回归，并同步 `docs/E9_EMBED_INTEGRATION_GUIDE.md`。

## [2026-12-20] update | 完成泛微 E9 全面审计 P0/P1/P2 对接闭环升级

落地迁移 `db/migrations/032_weaver_e9_integration_state.sql`（`weaver_oa_auth_state` AES-256-GCM 加密状态、`weaver_oa_user_mappings`、`weaver_oa_field_mappings`、`weaver_webhook_nonces` 及 `send_spk_header`/`strict_user_mapping` 配置开关）；升级 `deploy/e9-lite/e9-ecode-snippet.js` 与 `e9-field-probe.js`（接入官方 `window.WfForm` API、SPA 路由变化自动刷新、明细表/附件透传及 `WfForm`/富文本意见回填）；升级 `server/connectors/weaverOaService.ts`（解除 30 字段截断、解析 `workflowDetailTableInfos` 与附件引用、单飞 `regist` 锁、加密持久化、附件权限探测/安全代理下载、已办/办结/我发起/抄送/流转意见/组织人员同步、人工确认受控提退接口及 HMAC 入站 SSO 换票桥接 `/api/auth/weaver-sso/exchange`）；统一 `ConnectorManager` 复用 E9 原生 RSA 鉴权并为 `WeaverOaAdapter` 补齐 ±5 分钟防重放窗口；新增两张真实表单确定性校验规则 `server/agents/weaverE9FormRules.ts` 与前端 `WeaverOaConfigPanel.tsx` 映射/探测/流转意见管理面板；同步 `.env.example`、`README.md`、`docs/DEPLOYMENT.md`（新增可选 `WEAVER_AUTH_STATE_KEY`、`WEAVER_SSO_SHARED_SECRET`），并新增 `tests/weaver_e9_audit_upgrades.test.ts` 验证。

## [2026-12-20] update | 落地泛微 E9 傻瓜式 4 步接入向导、绿灯体检板与预审卡自动串联

新增 `server/connectors/weaverE9SetupAssistant.ts`（语义字段预设与关键词推荐、保守式唯一人员自动配对器、自动转义防 XSS 的预填 Ecode 脚本生成器与可选页面点选识别助手、面向 IT 的一键放行清单生成器）；清理 `server/routes/integrationAndAnalyticsRoutes.ts` 重复路由并新增 `smart-connect`（`hex`/`base64` 与兼容公钥头自动探测）、`diagnostics`（6 项绿黄红体检与可复制白名单值）、`org-users/auto-match`、`field-mappings/infer`、`setup-kit` 与 `sample-preview` 离线沙盒接口；打通 `POST /api/approval-agent/embed-pre-review` 与 `EmbedApprovalCardView.tsx` 自动读取流程字段映射、按需探测真实泛微附件权限并执行报销/付款确定性校验规则；将 `WeaverOaConfigPanel.tsx` 重构为 4 步零门槛向导，并新增 `tests/weaver_e9_wizard_and_pipeline.test.ts` 验证。

## [2026-12-20] update | 补齐泛微 E9 资深实施加固项（灰度回滚、formId 版本回退、Range 探测与免登桥接交付包）

新增迁移 `db/migrations/033_weaver_e9_form_id_and_org_compat.sql`（为 `weaver_oa_field_mappings` 增加 `form_id`/`is_bill`/`cloned_from_workflow_id` 及索引）并在 `HAFlowDatabase` 增加 `findWeaverFieldMappingByFormId`；升级 `WeaverOaService.probeAttachments` 支持 `HEAD 405/501 -> GET Range: bytes=0-0` 降级探测（`401/403/3xx/text/html` 严格保持 `unverified`）及映射用户 `f_weaver_belongto_userid` 透传；升级 `weaverE9SetupAssistant.ts`（新增 `parseImportedFieldScan` 支持 JSON/CSV 并过滤密码/UKey 字段）与 `deploy/e9-lite/e9-ecode-snippet.js`（新增 `ENABLED` 10 秒回滚开关、`GRAY_RELEASE` 灰度白名单、`getSelectShowName` 下拉中文值、`detailTables`/`attachmentFieldIds` 采集、全表字段扫描、可选 SSO 换票钩子与 EM7 窄屏底部抽屉）；新增 `POST /api/connectors/weaver-oa/field-mappings/clone`、`POST /api/connectors/weaver-oa/field-mappings/import`、`embed-pre-review` `formId` 自动回退匹配及交付模板 `deploy/e9-lite/e9-sso-ticket-bridge.jsp.example`、`deploy/e9-lite/E9_EM7_AND_NGINX_GUIDE.md`；同步更新 `WeaverOaConfigPanel.tsx` 并新增 `tests/weaver_e9_veteran_hardening.test.ts` 验证。

## [2026-12-25] update | 落地泛微 E9 零代码实施工作台与单版本薄加载器 v2.0.0

新增迁移 `db/migrations/042_e9_nocode_workbench.sql`、`server/connectors/e9LoaderContract.ts`（单版本薄加载器 `v2.0.0` 与 `postMessage` v2 契约）、`server/connectors/e9WorkbenchService.ts`、`server/routes/e9WorkbenchRoutes.ts` 与前端 `src/components/modules/E9ImplementationWorkbenchPanel.tsx`（挂接 `ConnectorDetailWorkspace.tsx` 泛微 OA 的「实施工作台」页签）；同步 `deploy/e9-lite/e9-ecode-snippet.js` 并由 `weaverE9SetupAssistant.ts#generatePrefilledEcodeSnippet` 统一委托生成；升级 `EmbedApprovalCardView.tsx` 接入 `protocolVersion: '2.0'` 最小定位握手、只读节点禁回填与意见覆写确认（保留 v1 兼容）；加固 `weaverE9FormRules.ts`（`PAY_CONTRACT_CAP` 缺值返 `unverified`、`PAY_TYPE_INVOICE` 仅认核验发票、三层规则评估）、`configValidationEngine.ts`、`personalApprovalRoutes.ts`（移除静默 `formId` 回退、支持隔离试跑）及 `WeaverOaService`（8MB 统一下载上限、1:1 唯一本人映射校验、停止透传客户端 `userId`）；同步 `docs/E9_EMBED_INTEGRATION_GUIDE.md`、`deploy/e9-lite/PILOT_CHECKLIST.md` 与 `wiki/connectors-integrations.md`，并新增 `tests/e9_workbench_tdd.test.ts`、`tests/e9_workbench_acceptance.test.ts` 与 `tests/browser/e9_workbench_e2e.spec.ts`。

## [2026-12-25] update | 修复泛微 E9 零代码实施工作台独立审核 P0/P1 项并完成真实 UI 端到端闭环

修复 `E9ImplementationWorkbenchPanel.tsx` 全部双重 `JSON.stringify` 请求体并重构为零代码工作台（流程自动发现与离线快录、7 类模板库、Schema 下拉字段映射、带 `policyRef`/节点范围的结构化规则构建器、草稿与线上版本展示、真实组织通讯录灰度勾选、逐流程回滚）；统一 `embed-pre-review` 与 `dry-run` (`targetMode: 'active'`) 共享 `E9WorkbenchService.evaluateWithRuleBundle` 执行 `e9_workflow_active_bindings` 不可变锁定快照，忽略客户端自报 `hasVerifiedInvoice: true`；补齐 `POST /api/e9-workbench/inventory/discover`、`GET /api/e9-workbench/org-directory`、`GET /api/e9-workbench/templates`、`POST /api/e9-workbench/templates/apply`、`GET /api/e9-workbench/workflows/:workflowId/detail`，强化手工导入非权威基准、`live_e9_readonly` 503 Fail-Closed、未映射账号阻断、未登记节点只读禁回填、编辑已发布资产自动创建 patch 版本（移除 `process_config` 未知顶级字段 `ruleBundleVersion`）；修正 `EmbedApprovalCardView.tsx` 锁定版本显示避免双 `v` 前缀；重写 `tests/browser/e9_workbench_e2e.spec.ts` 全程通过真实工作台界面完成 `#301 -> v1.0.0(50k) -> v1.0.1(80k) -> 回滚 v1.0.0` 跨域验证，并补充 `tests/e9_workbench_acceptance.test.ts` Acceptance 10。

## [2026-12-25] update | 修复泛微 E9 零代码实施工作台第二轮审核 P0 与能力缺口

完成全部 4 项 P0 与 4 项能力缺口整改：万元单位换算优先级统一并清除 v2 `haflow:field-values` 原始 `amountYuan` 污染；`resolveVerifiedSelfWeaverUserId` 过滤停用映射并在正式预审拉取强制本人 1:1 映射；`resolveRuntimeManifest` 与正式预审双层剔除节点级 `hiddenFieldIds`；灰度升级未命中时保留 `prior_binding_json` 稳定版本；`freezeBatch`/`publishBatch` 按流程严格拦截停用流程、阻断漂移及校验未通过项（HTTP 422）；`live_e9_readonly` 试跑完全隔离实时字段；`discoverAuthorizedWorkflows` 支持分页扫描（20 页 × 50 条）与表单结构尽力补齐；7 类业务模板改为差异化规则并支持工作台多选批量应用；正式预审接入 `verifyAttachmentBufferOrLive` 与三态 `resolveVerifiedInvoiceStatus`（不可读/无权/超时/扫描无 OCR 诚实保持 `unverified`）；更新 `tests/e9_workbench_acceptance.test.ts`（Acceptance 11）、`tests/browser/e9_workbench_e2e.spec.ts`（万元端到端）、`tests/browser/e9_embed_e2e.spec.ts`（离线拦截外链字体）与 `tests/weaver_e9_veteran_hardening.test.ts`。

## [2026-12-25] update | 修复泛微 E9 零代码实施工作台第三轮审核 3 项 P0 与 2 项 P1

完成第三轮审核全部 5 项整改：新增 `analyzeInvoiceAuthenticity` 严格识别结构化发票要素并拒斥合同条款（文件名/字段名仅作候选分类，无法确认保持 `unverified`）；抽离共享 `extractAuthorizedMappedFields` 统一收口正式预审与只读/模拟试跑，剔除节点隐藏字段与未授权字段（不进入评估、返回与 `e9_dry_run_records`）并完成物理字段→语义键映射保障试跑与预审结论一致；`publishBatch` 在 SQLite 事务内校验 `prior_bindings_snapshot_json` 与资产哈希，遇新版本冲突返回 HTTP `409 BATCH_STALE_CONFLICT`；`discoverAuthorizedWorkflows` 扩展多类实例分页与增量并发字段结构补齐（跳过已获取流程、单次上限 350，诚实标注实例发现范围边界）；升级 `E9ImplementationWorkbenchPanel.tsx` 中文字段类型标签与 `tests/browser/e9_workbench_e2e.spec.ts` 零技术 ID 端到端流程，并新增 `tests/e9_workbench_acceptance.test.ts` Acceptance 12。

## [2026-12-26] update | 修复泛微 E9 决策快照 v2、附件摘要复核、权威 WfForm 读回、能力协商与精确覆写绑定

新增迁移 `db/migrations/045_e9_snapshot_v2_and_attempt.sql` 与浏览器安全协议工具 `src/utils/e9Protocol.ts`，升级薄加载器至 `v2.1.0`（`protocolRevision: '2026-12-e9-r7'`，与 `deploy/e9-lite/e9-ecode-snippet.js` 逐字节同步）：绑定未保存页面值基线 `pageBaselineHash`（精确分值规范化）并在回填前、覆写前及 `WfForm.changeFieldValue` 前同步复核；在快照 v2 中绑定授权附件 `contentSha256`、可选 `contentVersion`/`etag`（`WeaverOaService.downloadAttachment` 读取响应头透传）、状态与发票分类，确认时按本人权限复核且保持隐藏附件 0 探测/0 下载，试跑摘要诚实输出 `尝试/成功读取/无权/未核验` 计数；彻底移除 DOM textarea 写入与读回回退，单次 `WfForm.changeFieldValue` 后仅执行 `[0, 100, 250, 450]ms` 有界只读重试 `WfForm.getFieldValue`；宿主仅在内存签发 5 分钟一次性 `overwriteChallengeId` + SHA-256 `overwriteBaselineHash` 精确锁定覆写原文；实施 4 项必需能力协商，未升级旧版加载器（含 v1 旁路移除）在写消息发出前自动降级为只读建议与手动复制；`recordEmbedFeedback` 对 v2 行强制校验 `verifiedReadBack === true`、`attemptId`、`requestId` 与 `opinionHash`（同次幂等、异次 `409 DUPLICATE_ADOPTION`），显式 `verifiedReadBack: false` 一律 HTTP `400 WRITE_NOT_VERIFIED`；同步 `docs/E9_EMBED_INTEGRATION_GUIDE.md`、`wiki/connectors-integrations.md`、`wiki/personal-approval-agent.md` 与 `wiki/data-model.md`，并新增回归测试 `tests/e9_round7_acceptance.test.ts`。

## [2026-12-26] update | 修复泛微 E9 第八轮审核 3 项 P0 与 4 项台账一致性问题

完成第八轮 7 项问题整改：预付款等通用附件失去读取权限（`403`/不可读）显式产出 `ATTACHMENT_EVIDENCE_UNVERIFIED` 并阻断 `suggest_approve`；保留 `12` 探测 / `6` 核验上限并将超出上限附件显式标为 `ATTACHMENT_VERIFICATION_INCOMPLETE`（`status: 'unverified'`）阻断放行；`EmbedApprovalCardView.tsx` 在回填校验期间禁用意见文本框并在两次异步等待后复核 `opinionDraftRef`；`recordEmbedFeedback` 支持显式 `reviseAfterAdoption: true` 原行修订已采纳记录并写入只追加审计日志（默认异次重复仍返 `409 DUPLICATE_ADOPTION`）；禁止将已采纳记录改为 `ignored`（HTTP `409 ALREADY_ADOPTED` 且界面禁用「忽略」按钮）；前后端与薄加载器统一 `E9_MAX_OPINION_LENGTH = 4000`（移除静默 `1000` 字截断，超限返回 `OPINION_TOO_LONG`）；`EmbedApprovalCardView.tsx` 通过 `scheduleAutoReReview` 与 `inFlightReviewKeyRef` 去重消除自动重审双倍台账记录；同步 `deploy/e9-lite/e9-ecode-snippet.js`、`docs/E9_EMBED_INTEGRATION_GUIDE.md`、`wiki/connectors-integrations.md` 与 `wiki/personal-approval-agent.md`，并新增回归测试 `tests/e9_round8_acceptance.test.ts`。

## [2026-12-26] update | 修复泛微 E9 第九轮审核乱序修订覆盖（P0）、手动重审读旧值（P1）与两项遗留问题

新增迁移 `db/migrations/046_e9_ledger_adoption_revision.sql`（`embed_prereview_ledger.adopted_revision`）与 `HAFlowDatabase.updateEmbedPreReviewFeedbackAtomic`，`recordEmbedFeedback` 校验单调正整数 `revisionSeq` 并通过 SQLite 条件原子更新（`WHERE adopted_revision < ?`）阻断迟到乱序反馈覆盖最新意见（HTTP `409 STALE_REVISION`），同文修订保持幂等不虚增版本；`EmbedApprovalCardView.tsx` 同步递增 `revisionSeq`、忽略 `STALE_REVISION` 不回退界面状态，新增 `handleManualReReview` 让「重新执行规则预审」与「深度 AI 研判」在 `v2.1.0` 宿主内先重读当前页面授权字段（超时/报错 Fail-Closed），并通过 `lastConfirmedBackfillRef` 在页面基线未变且意见相同时跳过重复 `WfForm` 写入与修订；更新 `tests/browser/e9_embed_e2e.spec.ts` 对齐旧版 v1 宿主只读降级断言，新增 `tests/e9_round9_acceptance.test.ts`，同步 `docs/E9_EMBED_INTEGRATION_GUIDE.md`、`wiki/connectors-integrations.md` 与 `wiki/personal-approval-agent.md`。

## [2026-12-26] update | 修复泛微 E9 第十轮审核同文回改乱序覆盖（P0）、重复回填盲判与台账补同步（P1）及配置扫描误报（P2）

新增迁移 `db/migrations/047_e9_ledger_adoption_seq.sql` 将 `adopted_seq`（单调操作序号）与 `adopted_revision`（业务修订次数）解耦，`updateEmbedPreReviewFeedbackAtomic` 新增 `monotonic_seq_only` 模式，同文回改不增业务修订数但原子推进 `adopted_seq` 并写入「确认外部预审操作序号」审计日志，迟到中间请求统一返回 `409 STALE_REVISION`（附 `currentAdoptedSeq`）；薄加载器 `haflow:reread-page-result` 新增无原文 `commentState`（状态/长度/SHA-256 指纹）并逐字节同步 `deploy/e9-lite/e9-ecode-snippet.js`；`EmbedApprovalCardView.tsx` 将重复回填短路移至 `POST /api/e9-workbench/runtime/check-backfill` 通过后并强校验 `commentState.hash` 与 `ledgerSaved`，新增 `pendingLedgerSync` 与 **`重试同步台账`** 按钮（仅重试台账 POST、绝不重写泛微 OA）；`server/configAssets/canonicalJson.ts` 收紧数字 PII 边界并豁免规范 64 位 SHA-256 哈希字段；更新 `tests/e9_round9_acceptance.test.ts`，新增 `tests/e9_round10_acceptance.test.ts`，同步 `docs/E9_EMBED_INTEGRATION_GUIDE.md`、`wiki/connectors-integrations.md` 与 `wiki/personal-approval-agent.md`。

## [2026-12-26] update | 修复泛微 E9 采纳台账可靠补录、跨单据隔离、同文丢响应幂等与加载器逐字节一致

新增纯内存分域状态机 `src/utils/e9LedgerSyncState.ts`（按 `(userId, sourceScope, requestId, ledgerId)` 隔离不可变回执，仅在 `WfForm` 回读确认后分配 `revisionSeq`，单飞锁防双击重发，登出/切账号/`401` 清空，绝不落 `localStorage`/`sessionStorage`/URL）并接入 `EmbedApprovalCardView.tsx`：修复同单双失败乱序覆盖最新意见、切单延迟成功/失败跨单串扰、未同步写入仍可点击「忽略」及重新预审丢失原 `ledgerId` 补录入口（新增 `e9-historical-pending-syncs` 与仅含单号/条数的 `e9-other-bills-pending`）；`server/db/database.ts#updateEmbedPreReviewFeedbackAtomic` 的 `monotonic_seq_only` 同步更新 `adopted_attempt_id`（`first_adoption` 增加 `adopted_seq = 0` 条件），`server/agents/personalApprovalAgent.ts#recordEmbedFeedback` 新增 `409 ATTEMPT_CONFLICT` 与 `409 SEQUENCE_CONFLICT`，使同文丢响应重试返回 `200` 幂等；统一 `deploy/e9-lite/e9-ecode-snippet.js` 与 `generateThinE9LoaderScript()` 原样逐字节一致（单一尾部 `\n`）；新增 `tests/e9_ledger_sync_state.test.ts` 与 `tests/browser/e9_ledger_sync_reliability.spec.ts`（9 项真实 Chromium 用例 + 核心竞态 3 次独立重复验证），更新 `tests/e9_round8_acceptance.test.ts`、`tests/e9_round9_acceptance.test.ts`、`tests/e9_round10_acceptance.test.ts`、`docs/E9_EMBED_INTEGRATION_GUIDE.md`、`wiki/personal-approval-agent.md` 与 `wiki/connectors-integrations.md`。

## [2026-12-27] update | 修复泛微 E9 第十二轮审核预审串单（P0）、补录权限（P1-A）、乱序提示（P1-B）与回执核验（P1-C）

在 `server/connectors/e9WorkbenchService.ts#computeE9DecisionSnapshotV2`、`server/routes/personalApprovalRoutes.ts` 与 `server/agents/personalApprovalAgent.ts#recordEmbedFeedback` 完成双端 `e9UserId` 快照绑定、全路径 E9 映射复核（失权/停用/共享/变更返回 `403` + 拒绝审计且零突变）与 `requestId` 强绑定（`400 REQUEST_ID_REQUIRED` / `REQUEST_ID_MISMATCH`）；在 `src/services/apiClient.ts#apiRequest` 新增可选 `requireJsonBody` 与 `signal`；在 `src/utils/e9LedgerSyncState.ts` 新增 `actionSeq`、`verifyAdoptionFeedbackReceipt`、`verifyIgnoredFeedbackReceipt`、`beginIgnoreAction`、`applyIgnoredSuccess` 与 `applyFeedbackUnverified`（零回退校验空响应/HTML/错字段并保持 `pending_retry`）；在 `src/components/embed/EmbedApprovalCardView.tsx` 引入 `sessionEpochRef`/`contextEpochRef`/`reviewSeqRef`/`AbortController` 与单调 `noticeIdRef` 并移除 `fromUserAction` 跨单提示泄漏；新增 `tests/e9_round12_server_and_receipts.test.ts` 与 `tests/browser/e9_round12_n_matrix.spec.ts`（联合 `e9_ledger_sync_reliability.spec.ts` 完成 3 次独立无重试重复验证），同步更新 `tests/e9_round6_acceptance.test.ts`、`tests/e9_round8_acceptance.test.ts`、`tests/e9_round9_acceptance.test.ts`、`docs/E9_EMBED_INTEGRATION_GUIDE.md`、`wiki/personal-approval-agent.md` 与 `wiki/connectors-integrations.md`。

## [2026-12-28] update | 修复泛微 E9 第十三轮复验 5 项缺陷并同步 package-lock.json

在 `src/components/embed/EmbedApprovalCardView.tsx` 新增显式 `reviewStatus`（`idle | reviewing | ready | failed`）、`invalidateActiveDecision`、`fillOpSeqRef`/`cancelInFlightFill`（重审在途或失败即刻隐藏/禁用旧 `建议通过`、`忽略` 与回填按钮，并把 `e9-historical-pending-syncs`/`e9-other-bills-pending` 移至 `{result && ...}` 之外保持可补录；重审打断 `check-backfill` 不再卡死按钮；`isViewingSameBillForHistorical` 叠合 `reviewSeq` 阻止同单旧记录迟到失败提示串扰新记录）；在 `src/services/apiClient.ts` 引入 `authSessionGeneration` 阻断旧会话迟到 `401` 登出新会话（`submitLedgerOp` 与 `reportLedgerFeedback` 均改为先判会话归属再判 `sessionInvalidated`）；在 `src/utils/e9LedgerSyncState.ts#verifyAdoptionFeedbackReceipt` 强制核验 `op.action` 与 `feedbackAction` 一致（覆盖历史补录无 `opts.suggestedNote` 场景）；新增 `tests/e9_round13_unit.test.ts` 与 `tests/browser/e9_round13_acceptance.spec.ts`（无重试 3× 重复通过，且回归 `e9_round12_n_matrix`、`e9_ledger_sync_reliability`、`e9_embed_e2e`、`e9_workbench_e2e` 全绿）；执行 `npm install --package-lock-only` 同步 `package-lock.json`（`npm ci --dry-run` 通过），并更新 `docs/E9_EMBED_INTEGRATION_GUIDE.md`、`wiki/personal-approval-agent.md` 与 `wiki/connectors-integrations.md`。

## [2026-12-28] update | 修复泛微 E9 延迟回读漏记回执（P1）、迟到忽略失败串扰（P2）与 npm 11 锁文件缺失（P2）

在 `src/components/embed/EmbedApprovalCardView.tsx` 新增 `dispatchedAttemptsRef`（30s TTL）与 `resetSessionFillState`（仅在登出/切账号/卸载清空，同会话重审/切单/刷新仅将前台等待标为 `detached` 并在非前台回执时自动取消覆盖挑战不打断新视图），确保延迟 `WfForm` 回读完成后的有效回执仍准确入账或保留在 `e9-historical-pending-syncs`；在 `reportLedgerFeedback` 新增 `isIgnoreActionStillCurrent` 抑制已被采纳或更新 `actionSeq` 取代的迟到 `忽略` 错误（`409`/`200 {}`/`Failed to fetch`）；使用 `npm@11` 在隔离临时目录重新生成 `package-lock.json`（311 → 370 条记录、0 缺失，空 `node_modules` 下 `npm@11`/`npm@10 ci --dry-run` 均通过）；更新 `tests/e9_round7_acceptance.test.ts` 匹配 `dispatchedAttemptsRef` 绑定，新增 `tests/browser/e9_round14_acceptance.spec.ts`（3× 无重试全绿，并回归 `e9_round13_acceptance`、`e9_round12_n_matrix`、`e9_ledger_sync_reliability`、`e9_embed_e2e`、`e9_workbench_e2e` 全通过），同步更新 `docs/E9_EMBED_INTEGRATION_GUIDE.md`、`wiki/personal-approval-agent.md` 与 `wiki/connectors-integrations.md`。

## [2026-12-28] update | 修复泛微 E9 第十五轮跨单同文回读误认（P1-1）、迟到回执覆盖新意见（P1-2）与超时后重复写入/残留覆盖按钮（P2）

在 `server/connectors/e9LoaderContract.ts`（逐字节同步 `deploy/e9-lite/e9-ecode-snippet.js`）的 `pollReadBack()` 回读前重查 `readMinimalLocator()`（校验 `requestId`/`workflowId`/`formId`/`nodeId`/`isBill`/`userId`），任一变更或缺失即按原尝试 `receiptBase` 返回 `READBACK_CONTEXT_CHANGED` 拒绝跨单同文误认；在 `src/utils/e9LedgerSyncState.ts` 新增客户端 `allocateDispatchSeq`、`nextDispatchSeq`、`latestConfirmedDispatchSeq` 并于 `registerConfirmedBackfill` 拦截迟到旧派发回执（记 `'superseded'`、`revisionSeq: 0`、不扰动较新意见或 `pending_retry`、不消耗 `revisionSeq`）；在 `src/components/embed/EmbedApprovalCardView.tsx` 接入 `dispatchSeq`、超时后同意见重绑未消费在途尝试（1 次 `WfForm` 写入与 1 次反馈 POST）并在派发单次覆盖确认及同意见成功同步时清理残留「确认覆盖」按钮；新增 `tests/e9_round15_unit.test.ts` 与 `tests/browser/e9_round15_acceptance.spec.ts`（3× 无重试 21/21 全绿），同步对齐 `tests/e9_round6_acceptance.test.ts` 与 `tests/browser/e9_round14_acceptance.spec.ts`（`R14 P1-C` 改为 iframe 内拦截在途回执，3× 无重试 12/12 全绿），更新 `docs/E9_EMBED_INTEGRATION_GUIDE.md`、`wiki/personal-approval-agent.md` 与 `wiki/connectors-integrations.md`。

## [2026-12-28] update | 修复泛微 E9 第十六轮 3 项缺陷、外链字体离线化与 `/e9-forms` v2.1.0 协议演示宿主

完成第十六轮修复：在 `src/utils/e9LedgerSyncState.ts#canReattachDispatchedAttempt` 与 `src/components/embed/EmbedApprovalCardView.tsx` 限制同意见重绑仅限最新未过期派发（阻断 `同意 → 暂缓付款 → 同意` ABA 吞单），在 `gcTimerId` 到期时若仍为前台等待则释放按钮禁用态并提示一次；在 `server/connectors/e9LoaderContract.ts`（逐字节同步 `deploy/e9-lite/e9-ecode-snippet.js`）拦截 `userId` / `isBill` 消失为空返回 `READBACK_CONTEXT_CHANGED`。同步修复 5 项端到端测试失败根因：修正 `tests/browser/e9_round16_acceptance.spec.ts` 按钮选择器为 `一键回填到泛微 OA`；移除 `index.html` 外部 Google Fonts 引用并改用本地系统字体栈（`src/index.css`、`docs/DESIGN_SYSTEM.md`，并在 `tests/browser/payment_readonly_card.spec.ts` 断言零外链字体请求）；将 `/e9-forms`（`src/components/embed/WeaverE9FormPreviewView.tsx`）升级为 `v2.1.0` 薄加载器协议演示宿主（配合 `server/app.ts` 仅限非生产环境、白名单流程 `wf_employee_expense_e9` / `wf_expense_pay_e9` 的演示校验接口，对齐规范 32 位 `pageBaselineHash` 并保留旧版 v1 只读降级机制与覆盖确认交互）。验证通过：`npm run build`、27/27 单元测试、`e9_round16_acceptance`（3/3）、`e9_round15_acceptance`（7/7）、`weaver_e9_forms`（1/1）、`payment_readonly_card`（1/1）与 `e9_embed_e2e`（1/1）。

## [2026-12-28] fix | 隔离 `/e9-forms` 演示台账（P1）并修复 Round 10 动态 `checkUrl` 源码断言（P2）

新增迁移 `db/migrations/048_e9_demo_prereview_ledger.sql`（独立表 `e9_demo_prereview_ledger`）；通过 `server/db/database.ts#resolveEmbedLedgerTable` 与 `server/agents/personalApprovalAgent.ts` 的 `ledgerKind?: 'official' | 'demo'` 参数复用同一套预审、反馈、版本修订、单调 `adopted_seq`、忽略拦截与统计逻辑（生产环境 `403 DEMO_DISABLED_IN_PRODUCTION` 禁用全部 `/api/demo/e9-forms/*` 接口，正式 `embed_prereview_ledger` 零演示污染且继续强校验 1:1 泛微 E9 映射）；在 `server/app.ts` 挂接 `POST /api/demo/e9-forms/pre-review`、`POST /api/demo/e9-forms/ledger/:id/feedback` 与 `GET /api/demo/e9-forms/ledger`，`check-backfill` 改为校验演示表；在 `src/components/embed/EmbedApprovalCardView.tsx` 移除 `meta.demoShowcase ? '' :` 清空逻辑并按 `edl-` 前缀路由至隔离演示台账接口，在 `src/components/embed/WeaverE9FormPreviewView.tsx` 回传 `ledgerId`；修复 `tests/e9_round10_acceptance.test.ts` 对动态 `checkUrl` 调用的断言；新增 `tests/e9_demo_ledger_isolation.test.ts` 并扩展 `tests/browser/weaver_e9_forms.spec.ts` 校验回填后「忽略」禁用、`409 ALREADY_ADOPTED`、跨表 `404` 与正式表 0 条记录。

## [2026-12-28] fix | 修复泛微 E9 试跑金额重复换算（P0-01）、合同信息未入规则（P0-02）与异常结果放行发布（P0-03）

新增迁移 `db/migrations/049_e9_acceptance_cases_and_gate.sql`（`e9_acceptance_cases`、`e9_validation_runs`）并升级 `server/agents/weaverE9FormRules.ts`（纯十进制整数分值换算、零 `+0.01` 容差、三态 `hasContract`、显式 `0`/缺失/非法区分、`operator` 边界校验）、`server/connectors/weaverE9SetupAssistant.ts`、`server/connectors/e9WorkbenchService.ts`（`synthetic` 逻辑验证标准元口径防重复换算、`E9_CANONICAL_SYNTHETIC_SEMANTIC_KEYS` 白名单、正式数据就绪度检查、规则边界用例生成、配置指纹绑定验收、`runWorkflowAcceptanceValidation` 选取隐藏映射字段最少的可写审批节点、`createAndFreezeBatch`/`publishBatch` 事务内强门禁且回滚与停用永不阻断）、`server/routes/e9WorkbenchRoutes.ts`、`server/routes/configAssetRoutes.ts`（阻断直发 `e9.process.*`/`e9.mapping.*`/`e9.rules.*`）及 `src/components/modules/E9ImplementationWorkbenchPanel.tsx`（金额/合同核对明细、保存必测用例、发布前门禁卡片与阻断排查跳转）。新增 `tests/e9_trial_consistency_and_gate.test.ts`（40 项场景 A01–D06）与 `tests/browser/e9_zero_code_301_acceptance.spec.ts`（300 存量 + #301 零代码全链路与 8 张实机截图 `docs/screenshots/e9-301/`），更新历史 E9 测试辅助流程以真实执行门禁（零弱化），并同步文档 `docs/E9_ZERO_CODE_IMPLEMENTATION_MANUAL.md`、`docs/E9_WORKBENCH_VALIDATION_AND_RELEASE.md`、`docs/E9_WORKBENCH_REGRESSION_MATRIX.md`、`docs/E9_EMBED_INTEGRATION_GUIDE.md`、`deploy/e9-lite/PILOT_CHECKLIST.md` 与 `wiki/connectors-integrations.md`。
## [2026-12-28] fix | 修复泛微 E9 实施工作台 JSX 编译阻断（P0-01）、空预期与规则覆盖漏洞（P0-02）、异常冻结批次（P1-01）与 24 项反例回归（P1-02）

修复 `src/components/modules/E9ImplementationWorkbenchPanel.tsx` Tab 1 多余 `</div>` 与 Tab 3 缺失 `</div>` 导致的编译阻断，修正已回滚流程在批次勾选标签误显 `线上 v1.0.0`；新增纯逻辑模块 `server/connectors/e9AcceptanceGate.ts` 并接入 `server/connectors/e9WorkbenchService.ts`、`server/routes/e9WorkbenchRoutes.ts` 与前端工作台，实现全入口有效预期校验（拒收 `NO_EFFECTIVE_EXPECTATION` / `INVALID_EXPECTATION` / `UNKNOWN_EXPECTED_RULE` / `CONFLICTING_EXPECTATIONS`，保留合法 `0` 元与 `0` 超付）、历史空预期行强制判失败、规则语义覆盖完整性校验（阈值 4/合同 9/发票 5/超标 2；未知规则标 `not_derivable`）及幂等 `fill_missing` 用例补齐；升级 `createAndFreezeBatch` 为全量预校验后原子事务冻结（任一流程未通过即返回 HTTP `422 BATCH_FREEZE_BLOCKED`，零 `frozen` 批次写入、零依赖资产提前发布），保留 `publishBatch` 对历史异常冻结批次的 `422 BATCH_HAS_BLOCKERS` 拦截并保持回滚/停用畅通；适配 `tests/e9_round5_acceptance.test.ts`（规范规则码 `PAY_TYPE_INVOICE` 与门禁前置）、`tests/e9_trial_consistency_and_gate.test.ts`（C01–C10）与 `tests/e9_workbench_acceptance.test.ts`（`UNKNOWN_CUSTOM_RULE_99` 阻断、`n_cfo` 可见节点、`fr302`/`fr303` 返 `422`）；新增 `tests/e9_round17_gate_and_coverage.test.ts`（纯单测 + E01–E08 / F01–F08 / G01–G08 共 24 项反例），重跑 `e9_workbench_e2e.spec.ts` 与 `e9_zero_code_301_acceptance.spec.ts` 生成 `docs/screenshots/e9-301/01..08.png`，并同步 `docs/E9_WORKBENCH_REGRESSION_MATRIX.md`、`docs/E9_ZERO_CODE_IMPLEMENTATION_MANUAL.md` 与 `wiki/connectors-integrations.md`。

## [2026-12-28] fix | 修复泛微 E9 第十八轮复验 4 项问题（异步覆盖草稿、未核验误计命中、`INTEGRATION_ADMIN` 按钮不可见、`fill_missing` 保留旧用例）

在 `src/components/modules/E9ImplementationWorkbenchPanel.tsx` 以 `onErrorRef`/`onSuccessRef` 稳定回调、加入 `detailRequestSeqRef`、`selectedWfIdRef`、`mappingDirtyRef`/`rulesDirtyRef` 与切流程禁用保护（P0-01），防止迟到 `/detail` 回包覆盖未保存的 `wan`/规则草稿并显示「有未保存修改」提示；在 `server/connectors/e9WorkbenchService.ts#runWorkflowAcceptanceValidation` 将 `actualHitRuleCodes` 严格限定为 `warning`/`missing`，`unverified` 既不得视为规则命中也不得视为确认未触发，摘要区分「风险命中」与「无法核验」（P0-02）；在 `src/components/modules/IntegrationsView.tsx` 与 `src/components/modules/ConnectorDetailWorkspace.tsx` 透传 `canManageConnector`（`connector:manage`）解锁泛微 E9 配置、实施工作台与腾讯会议配置操作按钮（P1-01，对齐后端权限矩阵，普通成员仍保持只读）；在 `server/connectors/e9WorkbenchService.ts#generateAcceptanceCasesFromRules` 的 `fill_missing` 分支先按 `ruleBasisHash` 原地刷新过期 `auto_template` 用例并删除已废弃自动用例（保留当前哈希用例与全部 `consultant` 用例），再补齐缺失覆盖槽位（P1-02）。新增 `tests/e9_round18_fixes.test.ts` 与 `tests/browser/e9_round18_acceptance.spec.ts`，同步更新 `docs/E9_WORKBENCH_REGRESSION_MATRIX.md` 与 `wiki/connectors-integrations.md`。

## [2026-12-29] fix | 修复泛微 E9 第十九轮复验 3 项遗漏（保存期编辑版本号保护、未保存状态阻断冻结、未执行规则禁判通过）

在 `src/components/modules/E9ImplementationWorkbenchPanel.tsx` 新增单调编辑版本号 `mappingEditRevRef`/`rulesEditRevRef` 与 `clearMappingDirtyIfUnchanged`/`clearRulesDirtyIfUnchanged`（P0-01），覆盖 `handleSaveMapping`、`handleSaveRules`、`handleApplyTemplate` 及 `loadWorkflowDetail`，确保保存/应用模板在途期间顾问的新编辑不会被旧响应清除脏标记或覆盖回旧值（并明确提示需再次保存）；在工作台头部、发布门禁卡片、批次流程标签与冻结卡片全链路同步未保存状态（P1-01），存在未保存修改时撤销「通过 · 可冻结发布」状态并阻断直接运行验收与冻结批次（附跳转保存入口）；在 `server/connectors/e9WorkbenchService.ts#runWorkflowAcceptanceValidation` 对 `expectedNotHitRuleCodes` 严格要求对应规则实际执行且状态为 `pass`（P1-02），未配置、未启用或未产生执行结果一律阻断验收与冻结（返回 `422 BATCH_FREEZE_BLOCKED`）。新增 `tests/e9_round19_fixes.test.ts` 与 `tests/browser/e9_round19_acceptance.spec.ts`，同步更新 `docs/E9_WORKBENCH_REGRESSION_MATRIX.md` 与 `wiki/connectors-integrations.md`。

## [2026-12-29] fix | 修复泛微 E9 第二十轮复验 2 项 P1 问题（切换流程丢失未保存修改、冻结后未保存仍能发布旧版本）

在 `src/components/modules/E9ImplementationWorkbenchPanel.tsx` 拦截全部流程切换入口（清单「配置」、映射/规则目标流程下拉、异常批次重验跳转、离线快录不自动切换），新增 `onLeaveGuardReady` 并接入 `src/components/modules/ConnectorDetailWorkspace.tsx`（返回与页签切换）及 `beforeunload` 页面关闭提示（P1-01）；存在未保存修改时统一弹出三选项确认框（`保存并继续` / `放弃修改` / `取消切换`），仅在明确放弃或保存成功且无并发新编辑后才切换。在发布批次台账中对包含当前未保存流程的冻结批次禁用「发布并锁定」并显示阻断警示（附快捷跳转保存入口），同时在 `handlePublishBatch` 中增加前置拦截（P1-02）。新增 `tests/browser/e9_round20_acceptance.spec.ts`，同步更新 `docs/E9_WORKBENCH_REGRESSION_MATRIX.md` 与 `wiki/connectors-integrations.md`。

## [2026-12-29] fix | 修复泛微 E9 第二十一轮复查 2 项遗漏（全局导航层未保存守卫、过期冻结批次状态与禁发）

新增统一导航守卫模块 `src/utils/unsavedGuard.ts`，由 `src/components/modules/E9ImplementationWorkbenchPanel.tsx` 注册并清理，并接入 `src/components/modules/SystemAdminConsoleView.tsx`（一级导航、二级集成导航、连接器切换）与 `src/store/useAppStore.ts`（`navigate`/`goBack`/`setWorkspaceMode`），确保所有会卸载工作台的正常导航入口均弹出同一套 `保存并继续`/`放弃修改`/`取消切换` 确认框（P1-01）；从 `server/connectors/e9WorkbenchService.ts#publishBatch` 抽离只读校验 `evaluateFrozenBatchStaleness` 并接入 `listBatches`/`getBatchById` 返回 `isStale`/`staleReason`/`staleWorkflowIds`（保留 `publishBatch` 409/422 强拦截），前端批次台账立即将过期冻结批次标注为「已过期，需重新验收」、展示原因、禁用「发布并锁定」并提供「重新验收并重新冻结」入口（捕获并发 `409` 时即时锁定并刷新列表）（P2-01）。新增 `tests/e9_round21_fixes.test.ts` 与 `tests/browser/e9_round21_acceptance.spec.ts`，同步更新 `docs/E9_WORKBENCH_REGRESSION_MATRIX.md` 与 `wiki/connectors-integrations.md`。

## [2026-12-29] update | 完成泛微 E9 工作台 R22 草稿并发控制与配置版本一致性治理

针对基线 `ba661f27086885563aadafc6cab1a356b034fed3` 暴露的 P1-01（旧窗口保存异字段静默覆盖新配置）与 P1-02（过期窗口冻结时悄悄锁定服务端已验证新版本），落地迁移 `db/migrations/050_e9_revision_concurrency.sql`、`server/connectors/e9RevisionControl.ts`、`src/utils/e9RevisionState.ts`，并在 `configAssetService.ts` / `configAssetRoutes.ts` / `e9WorkbenchService.ts` / `e9WorkbenchRoutes.ts` / `apiClient.ts`（`skipCache` 绕过 ETag `304`）/ `E9ImplementationWorkbenchPanel.tsx` 全链路落实 `428`/`409` 乐观锁（禁 `force: true` 绕过）、原子批次冻结绑定、冻结锁定子资产豁免自失效（`preserveUpstreamAssetIds`，共享依赖资产仍失效上游）、`getWorkflowDetail` 显式透出 `testCaseSetFingerprint`、4 选项中文冲突弹窗与三方合并及冻结摘要确认弹窗。新增 `tests/helpers/e9RevisionHelper.ts`、扩展 `tests/e9_round22_revision_consistency.test.ts`（7/7），新增 `tests/browser/e9_round22_multiwindow.spec.ts` 与 `tests/browser/e9_round22_consultant.spec.ts`，同步更新 `docs/E9_EMBED_INTEGRATION_GUIDE.md`、`docs/E9_WORKBENCH_REGRESSION_MATRIX.md`、`deploy/e9-lite/PILOT_CHECKLIST.md`、`docs/E9_ZERO_CODE_IMPLEMENTATION_MANUAL.md` 与 `wiki/connectors-integrations.md`。

## [2026-12-29] fix | 修复泛微 E9 工作台跨资产并发基线污染与冲突默认选中（P1-01 / P1-02 / P2-01）

基于恢复基线 `154ccf6` 修复 3 项问题：在 `src/utils/e9RevisionState.ts` 新增 `mergeRevisionBaselineForScope` 与 `getUnresolvedMergeConflictRows`/`isConflictMergeRow`，并将 `same_field_conflict`/`structural_conflict` 的 `defaultChoice` 设为 `null` 且在合并函数中拒绝未明确选择项（P2-01）；在 `src/components/modules/E9ImplementationWorkbenchPanel.tsx` 将 `baseRevisionRef`/`baseFormKindRef` 拆分为独立的字段映射与规则基线，防止任一作用域保存污染另一作用域基线（P1-01、P1-02），并在合并冲突弹窗中默认不选中任何冲突单选框且禁用提交直至用户逐项选择；在 `server/connectors/e9WorkbenchService.ts` 新增 `saveWorkflowDraftsAtomic` 并暴露 `POST /api/e9-workbench/workflows/:workflowId/drafts`（单事务原子提交，任一 `409`/`428` 整体回滚并在事务外留存审计），由 `保存并继续` 在映射与规则同时有未保存修改时调用。新增 `tests/browser/e9_cross_asset_concurrency.spec.ts` 并扩展 `tests/e9_round22_revision_consistency.test.ts` 验证。

## [2026-12-31] fix | 第一批修复：E9 双范围冲突展示、整体合并保存与冲突审计

基于 `20c5f4e` 修复 `saveWorkflowDraftsAtomic` 双范围冲突：`server/connectors/e9WorkbenchService.ts` 在事务写入前预检字段映射与业务规则版本，双范围均过期时一次返回两范围 `changedFields` 与 `conflictScope=both`，并将事务外冲突审计的 `conflictScope` 从 `unknown` 修正为准确范围（与 HTTP 响应一致）；`src/components/modules/E9ImplementationWorkbenchPanel.tsx` 扩展 `'both'` 冲突状态、同屏展示两范围冲突行并按合并选择通过单次 `/drafts` 事务整体保存，合并期间再次并发修改时重新检测冲突并保留本地编辑。新增 `tests/e9_r23_dual_scope_audit.test.ts` 与 `tests/browser/e9_r23_dual_scope_merge_concurrency.spec.ts`；3 项 R23-09 全部转绿，R23-11 幂等缺陷留待第二批。针对独立复核发现的单范围再次并发修改导致联合保存降级缺陷，在 `ConflictModalState` 独立维护 `saveScope` 与当前 `scope`，联合保存后续任意冲突始终展示两范围合并行并经 `/drafts` 整体提交，补入「仅规则再次并发修改」「仅映射再次并发修改」两项浏览器反例回归。同步 `wiki/connectors-integrations.md`。

## [2026-12-31] fix | 第二批修复：E9 `/drafts` 联合保存幂等性（R23-11 转绿）

基于 `123ce2f` 落地 `/drafts` 幂等：新增迁移 `db/migrations/051_e9_drafts_idempotency.sql` 与持久化表 `e9_drafts_idempotency`（主键 `actor_id`/`workflow_id`/`operation`/`idempotency_key`，存 `request_hash`+`response_json`）；`server/connectors/e9WorkbenchService.ts` 新增 `canonicalizeDraftsBusinessContent`（剥离 `expectedRevision` 与编辑基线）与请求体 SHA-256 指纹，`saveWorkflowDraftsAtomic` 接受 `idempotencyKey`，在版本冲突校验（CAS）之前先行重放判断，命中同键同内容直接返回首次成功结果，同键异内容返 `409 E9_IDEMPOTENCY_CONFLICT` 且零写入，成功结果与幂等记录同事务写入，`UNIQUE`/`SQLITE_BUSY` 竞态回读重放；`server/routes/e9WorkbenchRoutes.ts` 解析 `Idempotency-Key` 请求头；`src/components/modules/E9ImplementationWorkbenchPanel.tsx` 以 `atomicDraftKeyRef`/`mergeDraftKeyRef` 为每次独立保存生成 UUID 并在响应丢失/重复点击重试时复用原键、成功后重置。新增 `tests/e9_drafts_idempotency_regression.test.ts`（7 项后端真实 DB 回归）与 `tests/browser/e9_drafts_idempotency.spec.ts`（响应丢失重试浏览器回归）；3 项 R23-11 由红转绿。同步 `wiki/connectors-integrations.md`。

## [2027-01-01] fix | 第三批修复：E9 幂等键生命周期（同内容重试复用、响应丢失先验证再提交）

基于 `32a0aff` 修正前端两个带键保存流程（`handleSaveAndContinueSwitch` 原子双范围保存、`handleConfirmReapplyMerge` 合并双范围保存）的幂等键生命周期：`src/components/modules/E9ImplementationWorkbenchPanel.tsx` 每流程维护「键 + 业务指纹 + 已发送原始请求体」三元组 ref，指纹经 `draftsBusinessFingerprint` 剥离 `expectedRevision`/`baseEntries`/`baseRemarkFieldId`/`baseFormKind`/`baseRules` 五个基线字段；内容未变重试复用原 `Idempotency-Key`，内容变更且存在待决保存时先经 `verifyLostDraftsSave` 以原键重放原请求体验证服务端结果并阻止再次提交，验证成功仅推进 revision token、清除待决、进入确认横幅，绝不自动重提或静默覆盖本地编辑，确认后重调保存处理器铸新键；重放 `E9_IDEMPOTENCY_CONFLICT` 进入 `error` 阶段单独提示，重放版本冲突走 `openConflictFromError` 并重置 ref，重放网络失败保留 ref 待手动重试；两个 catch 分支移除自动验证改为丢失响应横幅（合并分支保持 `reapplying: false`）。新增 `tests/browser/e9_merge_retry_key.spec.ts` 3 项 Playwright 回归（真实浏览器 + HTTP + SQLite，断言实际请求键、最终配置、revision seq 与成功审计数）：合并流同内容重试复用原键零重复写入、合并流变更内容先验证再确认换新键、原子流响应丢失后真实并发冲突复用原键且 409 保留本地编辑。聚焦集（后端 14 + R23 浏览器 24 + 新增 3）连续 3 轮全绿；全量后端 362 例中 5 例为基线既有失败（干净 `32a0aff` worktree 复现，与本改动无关）；全量浏览器 82/83，唯一失败 `e9_ledger_sync_reliability.spec.ts:1125` 120s 超时同样在干净基线 worktree 复现（该 spec 早于全部幂等批次、属台账同步流，判定基线既有）。同步 `wiki/connectors-integrations.md`。


## [2027-01-02] fix | 第四批修复：E9 保存结果只读验证（POST 重放改 GET 幂等查询，零写入）

基于 `116cca9` 将「响应丢失后的验证」从以原键重放 `POST /drafts`（会产生写入副作用风险）改为只读幂等结果查询：`server/connectors/e9WorkbenchService.ts` 新增 `findDraftsIdempotency`（按 `actor_id`/`workflow_id`/`operation`/`idempotency_key` 单行读取）与 `queryDraftsIdempotencyResult`（缺参 `400`、无记录返回 `found:false`），`server/routes/e9WorkbenchRoutes.ts` 暴露 `GET /api/e9-workbench/workflows/:workflowId/drafts/idempotency-result`（`requireAuth` + `requireConfigAdmin` 权限隔离，`Idempotency-Key` 请求头优先、`key` query 兜底），响应 `{found, requestHash, result, storedRevision, currentRevision}`，全程零写入：不新增幂等记录、不推进修订、不写成功审计、不触碰业务表。前端 `src/components/modules/E9ImplementationWorkbenchPanel.tsx#verifyLostDraftsSave` 改发该只读 GET：`found` 仅将各 revision ref 推进至 `storedRevision` 并清除待决、进入 `verified` 确认横幅（不覆盖本地编辑）；`not-found` 清除待决进入 `confirm` 阶段，保留本地编辑等待用户确认；异常/未知进入 `error` 阶段保留键与指纹允许重查；验证后绝不自动重发。只读验证触发门禁改为「业务内容已变 + 存在待决保存」时触发并阻止本次提交（内容未变重试仍复用原键直发 POST，由服务端幂等重放兜底）；`handleConfirmReapplyMerge` 门禁拦截 `verifying`/`verified` 未决状态，用户确认提交前先清验证态，`found` 场景铸新键后由既有 CAS 校验暴露真实 `409` 版本冲突，完整保留双方编辑、禁止静默覆盖。`tests/browser/e9_merge_retry_key.spec.ts` 由 3 项增至 5 项：新增①「首次请求未到达服务端（neverReach）」——改选阈值触发只读验证（GET not-found→confirm）不确认，断言验证期间仅只读请求、配置/修订/版本/依赖/成功审计/幂等记录全不变，取消或关页后仍零写入；②「A 首次提交成功但响应丢失（99000 最新）、B 真实写入 111000」——A 改选 60000 只读验证（found→verified）并确认提交，检测真实 `409` 版本冲突（仅规则范围），保留 A 本地编辑与 B 的 111000，幂等记录仅首次 1 条。聚焦回归 5/5 连续 3 轮全绿；后端幂等回归 7/7 与 R23 系列全绿未改动；全量串行 `lint && build && test` 362 例中仅 5 例基线既有失败（健康检查超时、400≠200 ×2、RSA_PKCS1_PADDING ×2，干净基线 worktree 已复现）。同步 `wiki/connectors-integrations.md`。

- 2027-01-02 · 泛微 E9 金额映射互斥、字段含义复核与缺失映射恢复，补充双窗口及冻结发布回归。

- 2027-01-02 · E9 原单金额双读核对、版本绑定与发布复核，增加自定义字段对调回归。
