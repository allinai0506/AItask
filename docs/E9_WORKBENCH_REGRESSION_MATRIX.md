# 泛微 E9 回归矩阵（40 项新用例与历史自动化清单）

> 说明：当前工作环境不含 `.git` 目录（`NO_GIT`），无法核对提交 SHA `d38718ae` 的 git diff；所有结果均基于当前工作区实际可执行代码与本次运行输出。

## 一、本次新增 40 项场景（`tests/e9_trial_consistency_and_gate.test.ts`）

| 组别 | 覆盖编号 | 核心验证点 | 结果 |
| :--- | :--- | :--- | :--- |
| 金额换算与分值精度 | A01–A12 | `wan`/`yuan` 映射下合成样本 `30000` 不重复换算、实机 `6` 万换算 `60000` 元、精确边界 `50000.00`（`gt`/`gte`）、非法/负数/超分精度拒收、显式 `0` vs 缺失 | ✅ 全部通过（组 1/4） |
| 合同勾稽与三态语义 | B01–B12 | 未映射合成字段受控放行、已付 `90000` + 本次 `30000` > `100000` 超付 `20000`、零容差 `100000 + 0.01` 超付 `0.01`、三态 `hasContract`、显式 `0` vs 缺失（`unverified`）vs 非法值 | ✅ 全部通过（组 2/4） |
| 验收用例与发布门禁 | C01–C10 | 规则边界自动生成、错预期/缺用例/配置变更失效拦截、直接调 `config-assets/:id/publish` 返 `422`、忽略伪造 `passed`/`forcePublish`、回滚与紧急停用不受门禁阻断 | ✅ 全部通过（组 3/4） |
| 跨维度交叉与隔离 | D01–D06 | 单位+合同+发票+正式数据就绪度交叉校验、多轮试跑零台账写入与隔离 | ✅ 全部通过（组 4/4） |

## 二、历史 92 项回归场景与仓库自动化对应说明

仓库内无独立的「28 + 40 + 24 = 92 项」外部清单文件，以下如实映射当前工作区存在的永久自动化回归套件（**不编造缺失的原始条目编号**）：

- **工作台与规则引擎验收（`tests/e9_workbench_tdd.test.ts`、`tests/e9_workbench_acceptance.test.ts`）**：涵盖 300 流程盘点、漂移停用、RBAC/1:1 映射、万元换算、隐藏字段剥离、灰度留旧版本、过期批次 `409` 与试跑/正式一致。
- **表单与连接器集成（`tests/weaver_e9_audit_upgrades.test.ts`、`tests/weaver_e9_veteran_hardening.test.ts`、`tests/weaver_e9_wizard_and_pipeline.test.ts`、`tests/e9_four_fixes_acceptance.test.ts`）**：涵盖 RSA 握手、附件 Range 探测、四层发票验真、权威节点校验与发现保留空值字段。
- **快照、加载器与回执可靠性（`tests/e9_round5_acceptance.test.ts` ~ `tests/e9_round16_unit.test.ts`、`tests/e9_ledger_sync_state.test.ts`、`tests/e9_demo_ledger_isolation.test.ts`）**：涵盖快照 v2、附件内容摘要、权威 `WfForm` 回读、精确覆写绑定、`adopted_seq` 乱序保护、补录权限复核、ABA 重绑防护与 `/e9-forms` 隔离演示台账。
- **配置资产跨客户流（`tests/config_assets_system.test.ts`、`tests/config_assets_e9_e2e.test.ts`）**：涵盖模板打包、漂移、冲突升级与回滚。
- **真实浏览器 Playwright E2E（`tests/browser/`）**：
  - `e9_zero_code_301_acceptance.spec.ts`（本次新增：300 存量 + #301 全链路与 8 张实机截图）
  - `e9_workbench_e2e.spec.ts`（更新适配发布门禁）
  - `e9_embed_e2e.spec.ts`、`e9_round16_acceptance.spec.ts`、`payment_readonly_card.spec.ts`、`weaver_e9_forms.spec.ts`
  - `e9_ledger_sync_reliability.spec.ts`、`e9_round12_n_matrix.spec.ts`、`e9_round13_acceptance.spec.ts`、`e9_round14_acceptance.spec.ts`、`e9_round15_acceptance.spec.ts`（已同步接入真实门禁前置步骤）

## 三、外部环境待验证

- 客户生产泛微 E9 真实 300+ 流程结构与 `paService` 权限范围：外部环境待验证
- 真实泛微 E9 `WfForm` 宿主事件、EM7 移动壳与内网代理/SSO 桥接：外部环境待验证
- 真实税务发票真伪核验接口接入：外部环境待验证
