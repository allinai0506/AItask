---
name: release-gate
description: 发布验收、CI 流水线、环境变量文档一致性与需求矩阵维护规范。在准备提交验收、新增环境变量或更新文档状态时按需读取。
---

# 发布与验收门禁规范

## 1. 串行 CI 验收命令（与 `.github/workflows/ci.yml` 一致）
严禁并发执行 `build` 与 `test`，必须按序全部真实通过：
```bash
npm run lint && npm run build && npm test
```
依赖变更时必须同步更新 `package-lock.json` 并运行 `npm audit` 确认无高危漏洞。

## 2. 环境变量三文件锁定规则
任何核心环境变量新增、改名或删除，必须同时同步以下三处（由 `tests/database_and_deployment.test.ts` 自动强校验）：
1. `.env.example`（仅留空值，严禁填示例假密钥字符串）
2. `README.md`
3. `docs/DEPLOYMENT.md`
- 三份文件均**严禁出现已废弃的旧数据库路径变量名**。

## 3. 需求矩阵（`docs/REQUIREMENTS_MATRIX.md`）标注红线
- 每项需求仅允许标注为 **`已完成`**、**`部分完成`** 或 **`未完成`**。
- 标注 **`已完成`** 必须同时附上实际代码路径与真实执行通过的测试文件/用例。
- 凡依赖真实大模型密钥、企业 IM/ERP/OA 租户凭据的能力，必须单独标注 **`外部环境待验证`**，严禁把本地沙箱或模拟网关测试写成已生产验证。
- 文档中避免硬编码容易过期的精确测试条数或表数量，以实际命令输出和 `db/migrations/` 目录为事实源。
