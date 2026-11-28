---
name: ecc-workflow
description: Everything Claude Code 四阶段开发流程（plan → tdd → code-review → refactor-clean）。在执行非平凡需求开发、缺陷修复或架构重构前按需读取。
---

# Everything Claude Code 四阶段作业清单

## 阶段 1：`plan`（方案规划）
1. 先按 `AGENTS.md` 定位涉及的源码、迁移 SQL 与对应 `tests/*.test.ts`，禁止凭猜测改动。
2. 明确本次改动影响的：
   - SQLite 表结构变更（是否需新增 `db/migrations/` 编号脚本）
   - API 路由、RBAC 权限动作与跨部门数据范围
   - 只追加审计日志（操作者、时间、对象、动作、结果）
   - Fail-Closed 边界与「外部环境待验证」声明（若涉及 LLM 或外部系统凭据）
3. 核对前端与后端校验规则是否完全一致（例如密码最小长度、七要素校验、状态机枚举）。

## 阶段 2：`tdd`（测试驱动开发）
1. 先在对应的 `tests/*.test.ts` 编写或补充失败用例（红），再编写最小正确实现使其通过（绿）。
2. 安全与状态机改动必须覆盖 4 类用例：
   - 正常路径与数据落盘
   - 未认证 `401` / 越权或跨部门 `403`（含审计记录）
   - 异常 / 并发竞争 / 失败阻断或真实补偿
   - 文件型 SQLite 重启持久化验证（若涉及状态存储）
3. 局部改动先跑定向单测：`npx tsx --test tests/<target>.test.ts`，严禁跳过或弱化断言。

## 阶段 3：`code-review`（自查红线）
逐项核对 `RULES.md`：
- 无 `localStorage`/`sessionStorage` 存业务数据或 Token，无前端密钥；
- 无 `eval`/`new Function`/任意 Shell 工具，无伪造 AI 或连接器成功；
- 所有新增写接口已挂 `security.requireAuth`、`security.requirePermission` 与部门范围检查；
- 关键写操作与越权拒绝均已写入 `audit_logs`；
- 样式与组件写法对齐周边代码，不引入多余依赖。

## 阶段 4：`refactor-clean`（重构与最终验收）
1. 清理死代码、未用导出、临时调试日志与重复逻辑。
2. 若变更环境变量、接口、表结构或需求状态，同步对应文档（见 `.agents/skills/release-gate/SKILL.md`）。
3. **严格串行**执行最终验证（勿并发，避免构建覆盖测试运行包）：
   ```bash
   npm run lint && npm run build && npm test
   ```
