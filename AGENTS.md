# AGENTS.md — HAFlow 仓库地图（单一事实源）

> **定位**：常驻上下文导航目录（Table of Contents），只放入口指针与不可自动推导的真坑；详尽流程按需读 `.agents/skills/`。

## 1. 一句话定位
HAFlow 是基于 **Node.js 22 + Express + 原生 `node:sqlite` + React 19** 的全栈 AI Native 企业任务中枢（入口：`server.ts` / `server/app.ts` / `src/App.tsx`；脚本清单见 `package.json`）。

## 2. 事实来源指针（按领域查阅）
- **强制红线**：`RULES.md`（本仓库不可妥协的业务与安全红线）
- **系统知识层（理解系统先读这里）**：`wiki/index.md`（AI 生成的结构化 Wiki：领域模型、状态机、执行与自主智能体、知识库与合规文书、个人审批代理、集成边界、真坑与常见变更路径；维护规则见 `wiki/WIKI.md`；Wiki 结论必须经 Evidence 回溯到代码，冲突时以代码为准）
- **项目与运维文档**：`README.md`、`docs/ARCHITECTURE.md`、`docs/AI_BASE_FUSION_ARCHITECTURE_AND_MVP.md`、`docs/DESIGN_SYSTEM.md`、`docs/DEPLOYMENT.md`、`docs/USER_GUIDE.md`、`docs/REQUIREMENTS_MATRIX.md`
- **后端核心目录**：`server/security/`（认证/企微 OAuth/企业级 RBAC/审计）、`server/db/` + `db/migrations/`（SQLite 与迁移）、`server/skills/`（业务 Skill，**非 Agent 提示词技能**）、`server/agents/`（DAG/执行 Runtime/风控/发现/自主智能体/个人审批代理）、`server/knowledge/` + `server/docstudio/` + `server/platform/`（知识库/合规文书/技能工厂与治理）、`server/connectors/`（8 厂商适配器/泛微 E9 RSA/腾讯会议/工作流/事务）、`server/analytics/` + `server/search/` + `server/http/`（看板/混合检索/热读缓存）
- **前端与测试**：`src/components/modules/`（15 业务模块与双模式工作台）、`src/store/useAppStore.ts`、`tests/*.test.ts`、`tests/browser/`、`.github/workflows/ci.yml`
- **运维与校验脚本（支持 `--help`）**：`scripts/db-backup.ts`、`scripts/db-restore.ts`、`scripts/wiki-lint.ts`（`npm run wiki:lint`）

## 3. 按需技能触发索引（`.agents/skills/`，仅匹配任务时读取）
| 任务场景 | 读取技能 |
| :--- | :--- |
| 非平凡功能开发、缺陷修复或架构重构 | `.agents/skills/ecc-workflow/SKILL.md` |
| 修改表结构、新增迁移 SQL、热备恢复或排查 SQLite | `.agents/skills/db-migration-ops/SKILL.md` |
| 新增/修改企业连接器、Webhook、工作流或跨系统事务 | `.agents/skills/connector-dev/SKILL.md` |
| 发布验收、更新需求矩阵、修改 CI 或环境变量 | `.agents/skills/release-gate/SKILL.md` |

## 4. 不可推导的 8 条“真坑”（修改前必核）
1. **严禁并发执行 `npm run build` 与 `npm test`**：`esbuild` 重写 `dist/server-runtime.mjs` 会与部署测试拉起的 `node server.ts` 冲突；必须串行 `npm run lint && npm run build && npm test`。
2. **环境变量 3 文件测试强锁定**：增删核心环境变量必须同步 `.env.example`、`README.md`、`docs/DEPLOYMENT.md`，且三份文档严禁出现旧数据库路径变量名（见 `tests/database_and_deployment.test.ts` 校验）。
3. **`audit_logs` 数据库级只追加保护**：`007_audit_security_append_only.sql` 触发器禁止 `UPDATE/DELETE`；普通重置不得删审计历史；生产环境（`NODE_ENV`/`APP_ENV=production`）严禁重置且禁用演示账号与看板演示预览。
4. **严格 Fail-Closed（绝不伪造成功）**：无大模型密钥一律 `503 LLM_NOT_CONFIGURED`；无外部凭据时连接器必须返回 `delivered: false (external_env_required)`、风险通知标 `待配置连接器`、Agent 步骤标 `等待执行器`、工作流严禁标 `成功`。
5. **身份与执行安全边界**：身份唯一来自服务端 Bearer Token（忽略 `X-User-Id`/`X-Role`/`body.actorId`）；条件解析仅走 `server/agents/dagConditionParser.ts`（禁 `eval`/`new Function`）；Agent 工具仅走 `server/agents/toolExecutor.ts` 白名单。
6. **七要素全入口门禁**：所有建单/转单/子任务/发现立项均走 `server/skills/sevenElements.ts`，缺项仅可暂存 `待确认`，严禁静默补默认责任人/优先级/日期/项目。
7. **协议与能力诚实边界**：金蝶与泛微 OA 当前为认证 HTTP 网关（非原生 JDBC / 非桌面 RPA），移动与 PDA 为 Web 响应式（非原生硬件 SDK）；凡依赖真实企业凭据项一律标为「外部环境待验证」。
8. **开发期 SQLite WAL 异常排障**：容器异常中断可能导致 `data/haflow.sqlite-wal` 与主库失步报 `database disk image is malformed`，排查时先备份隔离 `data/haflow.sqlite*` 再重启恢复。

## 5. Wiki 同步规则（`wiki/`，AI 生成维护）
- 代码变更涉及**领域模型、状态机、业务规则（七要素等）、DAG/自主智能体/技能工厂/个人审批代理、知识库/合规文书、工作流语义、数据库语义、连接器/Webhook、权限/密级/OBO 模型、风险/通知与缓存语义**时，必须判断：该变更是否使 `wiki/` 中的知识失效？会失效则同步修改对应页面（页面映射表见 `wiki/WIKI.md` §5），并在 `wiki/log.md` 追加一行说明。
- 普通 typo、格式化、局部重构、注释调整**不需要**机械更新 Wiki。
- Wiki 不是事实源：页面结论必须可经 Evidence 回溯到真实代码；发现 Wiki 与代码不一致时，以代码为准并修正 Wiki（典型口径漂移已收录于 `wiki/gotchas.md`）；CI 与 `npm test` 通过 `scripts/wiki-lint.ts` 自动强校验断链、孤儿页及引用路径/符号有效性，并在核心目录变更未同步 Wiki 时给出提醒。
