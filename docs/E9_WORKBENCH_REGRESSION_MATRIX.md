# 泛微 E9 回归矩阵（156 项验收：64 项显式用例与历史自动化清单）

> 说明：当前工作环境不含 `.git` 目录（`NO_GIT`），无法核对提交 SHA `44cbf762115bfa157679e5bd15756e8486d7ea1e` 的 git diff；所有结果均基于当前工作区实际可执行代码与本次运行输出。

## 一、本次与前序显式验收场景（共 64 项：A01–D06 + E01–G08）

| 组别 | 覆盖编号 | 项数 | 测试文件 | 核心验证点 | 结果 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 金额换算与分值精度 | A01–A12 | 12 | `tests/e9_trial_consistency_and_gate.test.ts` | `wan`/`yuan` 映射下合成样本 `30000` 不重复换算、实机 `6` 万换算 `60000` 元、精确边界 `50000.00`（`gt`/`gte`）、非法/负数/超分精度拒收、显式 `0` vs 缺失 | ✅ 全部通过 |
| 合同勾稽与三态语义 | B01–B12 | 12 | `tests/e9_trial_consistency_and_gate.test.ts` | 未映射合成字段受控放行、已付 `90000` + 本次 `30000` > `100000` 超付 `20000`、零容差 `100000 + 0.01` 超付 `0.01`、三态 `hasContract`、显式 `0` vs 缺失（`unverified`）vs 非法值 | ✅ 全部通过 |
| 验收用例与发布门禁 | C01–C10 | 10 | `tests/e9_trial_consistency_and_gate.test.ts` | 未验收/失败/过期/改阈值/改运算符均返回 `422 BATCH_FREEZE_BLOCKED` 且不生成 `frozen` 批次；历史异常 `frozen` 行（`blocked: 1`）发布拦截 `422 BATCH_HAS_BLOCKERS`；直发 `config-assets` 返 `422`；回滚与急停不受门禁阻断 | ✅ 全部通过 |
| 跨维度交叉与隔离 | D01–D06 | 6 | `tests/e9_trial_consistency_and_gate.test.ts` | 单位+合同+发票+正式数据就绪度交叉校验、多轮试跑零台账写入与隔离 | ✅ 全部通过 |
| 有效预期校验与脏数据拦截 | E01–E08 | 8 | `tests/e9_round17_gate_and_coverage.test.ts` | 拒收空预期（`NO_EFFECTIVE_EXPECTATION`）、`NaN`/负值/`abc`（`INVALID_EXPECTATION`）、未知规则码（`UNKNOWN_EXPECTED_RULE`）、冲突断言（`CONFLICTING_EXPECTATIONS`）；保留合法 `0` 元与 `0` 超付；拦截更新为空预期；DB 注入历史空预期行强制 `passed: false` 且禁重启用 | ✅ 全部通过 |
| 语义规则覆盖与幂等生成 | F01–F08 | 8 | `tests/e9_round17_gate_and_coverage.test.ts` | 仅断言金额覆盖 0/18 项规则场景；删/禁用单条必测用例立即开缺口阻断；阈值 `gt`/`gte` 边界区分；合同 9 槽位与发票 5 槽位（含合成样本验真）；去重不凑数、组合断言可覆盖多槽位；重复生成幂等与 `fill_missing`；未知规则诚实标 `not_derivable` 并阻断 | ✅ 全部通过 |
| 原子冻结阻断与回滚放行 | G01–G08 | 8 | `tests/e9_round17_gate_and_coverage.test.ts` | 失败/空预期/缺覆盖/过期均返 `422 BATCH_FREEZE_BLOCKED` 且 0 条 `frozen`；混批 `[健康, 阻断]` 原子阻断且不提前发布健康流程依赖资产；历史异常 `frozen` 批次强行发布返 `422 BATCH_HAS_BLOCKERS`；正常批次冻结发布；急停/回滚不受草稿故障阻断 | ✅ 全部通过 |

**合计：64 项显式用例（A:12 + B:12 + C:10 + D:6 + E:8 + F:8 + G:8 = 64）+ 历史 92 项自动化对应（R:28 + S:40 + N:24 = 92）= 156 项。**

## 二、历史 92 项回归场景与仓库自动化对应说明

仓库内无独立的「28 + 40 + 24 = 92 项」外部清单文件，以下如实映射当前工作区存在的永久自动化回归套件（**不编造缺失的原始条目编号**）：

- **工作台与规则引擎验收（`tests/e9_workbench_tdd.test.ts`、`tests/e9_workbench_acceptance.test.ts`）**：涵盖 300 流程盘点、漂移停用、RBAC/1:1 映射、万元换算、隐藏字段剥离（`n_fin` 隐藏 `field30005`）、灰度留旧版本、过期批次 `409`、`UNKNOWN_CUSTOM_RULE_99` 诚实标 `not_derivable`、`fr302`/`fr303` 返 `422 BATCH_FREEZE_BLOCKED` 与试跑/正式一致。
- **表单与连接器集成（`tests/weaver_e9_audit_upgrades.test.ts`、`tests/weaver_e9_veteran_hardening.test.ts`、`tests/weaver_e9_wizard_and_pipeline.test.ts`、`tests/e9_four_fixes_acceptance.test.ts`）**：涵盖 RSA 握手、附件 Range 探测、四层发票验真、权威节点校验与发现保留空值字段。
- **快照、加载器与回执可靠性（`tests/e9_round5_acceptance.test.ts` ~ `tests/e9_round16_unit.test.ts`、`tests/e9_ledger_sync_state.test.ts`、`tests/e9_demo_ledger_isolation.test.ts`）**：涵盖快照 v2、附件内容摘要、权威 `WfForm` 回读、精确覆写绑定、`adopted_seq` 乱序保护、补录权限复核、ABA 重绑防护与 `/e9-forms` 隔离演示台账（Round 5 P0-3/P0-4 已接入真实门禁前置步骤与规范规则码 `PAY_TYPE_INVOICE`）。
- **配置资产跨客户流（`tests/config_assets_system.test.ts`、`tests/config_assets_e9_e2e.test.ts`）**：涵盖模板打包、漂移、冲突升级与回滚。
- **真实浏览器 Playwright E2E（`tests/browser/`）**：
  - `e9_zero_code_301_acceptance.spec.ts`（300 存量 + #301 全链路与 8 张实机截图 `docs/screenshots/e9-301/01..08.png`）
  - `e9_workbench_e2e.spec.ts`（零 ID 中文下拉配置、v1.0.0 → v1.0.1 → 回滚 v1.0.0）
  - 其余回归规格：`e9_embed_e2e.spec.ts`、`e9_round16_acceptance.spec.ts`、`payment_readonly_card.spec.ts`、`weaver_e9_forms.spec.ts`、`e9_ledger_sync_reliability.spec.ts`、`e9_round12_n_matrix.spec.ts`、`e9_round13_acceptance.spec.ts`、`e9_round14_acceptance.spec.ts`、`e9_round15_acceptance.spec.ts`

## 三、外部环境待验证

- 客户生产泛微 E9 真实 300+ 流程结构与 `paService` 权限范围：外部环境待验证
- 真实泛微 E9 `WfForm` 宿主事件、EM7 移动壳与内网代理/SSO 桥接：外部环境待验证
- 真实税务发票真伪核验接口接入：外部环境待验证
- 最小权限实施顾问账号专项核验：当前工作台写接口仍要求 `requireConfigAdmin`（`org:manage` 或 `connector:manage`），细粒度实施角色拆分待评估。
