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
- 最小权限实施顾问账号专项核验：系统集成管理员（`INTEGRATION_ADMIN` / `connector:manage`）已通过前后端全链路对齐，更细粒度只读/实施角色拆分待按客户需求评估。

## 四、第十八轮复验整改项（针对 `bbb90ba6` 复验报告 4 项问题）

| 编号 | 级别 | 根因与修复 | 验证测试 |
| :--- | :--- | :--- | :--- |
| R18 P0-01 | P0 | `E9ImplementationWorkbenchPanel.tsx` 缺少详情请求序列保护、回调引用稳定化与脏状态标记，导致迟到 `/detail` 回包覆盖 `wan`/规则草稿。已引入 `detailRequestSeqRef`、`selectedWfIdRef`、`mappingDirtyRef`/`rulesDirtyRef`、`onErrorRef`/`onSuccessRef` 与切流程禁用保护，并展示「有未保存修改」提示。 | `tests/browser/e9_round18_acceptance.spec.ts` |
| R18 P0-02 | P0 | `runWorkflowAcceptanceValidation` 曾把 `status !== 'pass'`（含 `unverified`）一律计入 `actualHitRuleCodes`。已拆分为确认风险命中（`warning`/`missing`）与 `unverified`（无法核验），预期命中或预期不命中遇 `unverified` 均判定失败并给出明确中文提示。 | `tests/e9_round18_fixes.test.ts`、`tests/browser/e9_round18_acceptance.spec.ts` |
| R18 P1-01 | P1 | `IntegrationsView.tsx` 与 `ConnectorDetailWorkspace.tsx` 仅检查 `org:manage`，导致 `INTEGRATION_ADMIN`（`connector:manage`）看不到工作台操作按钮。已对齐后端 `connector:manage \|\| org:manage` 权限矩阵，普通成员仍保持只读且后端返回 `403`。 | `tests/e9_round18_fixes.test.ts`、`tests/browser/e9_round18_acceptance.spec.ts` |
| R18 P1-02 | P1 | `generateAcceptanceCasesFromRules` 的 `fill_missing` 模式仅补增缺失项，未更新旧 `ruleBasisHash` 的过期 `auto_template` 用例（如阈值 50k → 80k 后残留 `50000.01`）。已调整为先按 `ruleBasisHash` 原地刷新过期自动模板用例并移除已禁用规则的废弃自动用例（保留当前哈希用例 ID/版本与全部 `consultant` 手工用例），再补齐缺失槽位。 | `tests/e9_round18_fixes.test.ts`、`tests/browser/e9_round18_acceptance.spec.ts` |

## 五、第十九轮复验整改项（针对 `95af3d41` 复验报告 3 项遗漏）

| 编号 | 级别 | 根因与修复 | 验证测试 |
| :--- | :--- | :--- | :--- |
| R19 P0-01 | P0 | `handleSaveMapping`/`handleSaveRules`/`handleApplyTemplate` 成功后无条件清空脏标记，若保存请求在途期间顾问继续编辑（如 `yuan` → `wan`），旧保存响应回来会清除未保存提示并被后续详情刷新覆盖回 `yuan`。已引入单调编辑版本号 `mappingEditRevRef`/`rulesEditRevRef` 与 `clear*DirtyIfUnchanged`，仅当版本号未变化时才清除脏标记，并同步为 `loadWorkflowDetail` 增加版本号校验；保存期间有新编辑时保留最新值、保持未保存提示并明确警示需再次保存。 | `tests/browser/e9_round19_acceptance.spec.ts` |
| R19 P1-01 | P1 | 存在未保存修改时（如界面阈值改 `95000` 未保存），门禁卡片仍显示 `通过 · 可冻结发布` 且批次页可直接冻结发布旧的 `50000` 版本。已在工作台顶部、门禁卡片、批次流程勾选列表与冻结卡片全链路同步未保存警示，存在未保存修改时撤销「可冻结发布」徽章并禁用「运行全部必测验收」与「校验并冻结批次」（含跳转保存快捷按钮与服务端前防拦截）。 | `tests/browser/e9_round19_acceptance.spec.ts` |
| R19 P1-02 | P1 | `runWorkflowAcceptanceValidation` 的 `expectedNotHitRuleCodes` 此前仅拦截命中与 `unverified`，未拦截规则未配置/未启用/未执行（`statusByCode.get(...) === undefined`）。已统一为仅当对应规则**实际执行且返回 `pass`** 时才允许判定预期不触发通过；未配置、未启用、未执行、`unverified` 或命中风险一律阻断验收与冻结（HTTP `422 BATCH_FREEZE_BLOCKED`）。 | `tests/e9_round19_fixes.test.ts`、`tests/browser/e9_round19_acceptance.spec.ts` |

## 六、第二十轮复验整改项（2 项 P1 问题）

| 编号 | 级别 | 根因与修复 | 验证测试 |
| :--- | :--- | :--- | :--- |
| R20 P1-01 | P1 | `E9ImplementationWorkbenchPanel.tsx` 切换流程时 `loadWorkflowDetail` 直接清空未保存标记，导致未保存的阈值/映射修改在切出再切回后静默丢失并解除冻结拦截。已收口全部流程切换入口（清单「配置」、映射/规则目标流程下拉、异常批次重验跳转、离线快录不自动切换）、通过 `onLeaveGuardReady` 接入 `ConnectorDetailWorkspace.tsx` 返回与页签切换，并注册 `beforeunload` 提示；存在未保存修改时统一弹出 3 选 1 对话框（`保存并继续` / `放弃修改` / `取消切换`），仅在明确确认或保存成功（且无并发新编辑）后才切换。 | `tests/browser/e9_round20_acceptance.spec.ts` |
| R20 P1-02 | P1 | 冻结批次后再次修改规则/映射草稿（不保存），回到批次页签仍可直接点击「发布并锁定」上线旧冻结版本。已在发布批次台账对包含当前未保存流程的冻结批次禁用「发布并锁定」并显示阻断警示（附快捷跳转保存入口），同时在 `handlePublishBatch` 中增加前置阻断校验，防止误发布旧版本。 | `tests/browser/e9_round20_acceptance.spec.ts` |

## 七、第二十一轮复查整改项（针对 `dacd154` 复查报告 2 项遗漏）

| 编号 | 级别 | 根因与修复 | 验证测试 |
| :--- | :--- | :--- | :--- |
| R21 P1-01 | P1 | `SystemAdminConsoleView.tsx` 一级/二级导航及全局 `useAppStore.ts`（`navigate`/`goBack`/`setWorkspaceMode`）未接入未保存离开保护，从「平台总览」等入口离开仍会静默卸载工作台并丢失修改。已新增统一导航守卫模块 `src/utils/unsavedGuard.ts`，由 `E9ImplementationWorkbenchPanel.tsx` 注册并在卸载时清理，统一拦截系统管理一级/二级导航、连接器切换与全局侧边栏模块跳转，复用同一套 `保存并继续` / `放弃修改` / `取消切换` 三选项对话框。 | `tests/browser/e9_round21_acceptance.spec.ts` |
| R21 P2-01 | P2 | 保存新规则后旧冻结批次仍显示「已冻结 / 通过」且「发布并锁定」可点击，触发 `409 BATCH_STALE_CONFLICT` 后按钮依旧可点。已从 `publishBatch` 抽离只读校验 `evaluateFrozenBatchStaleness` 并接入 `listBatches`/`getBatchById` 输出 `isStale`/`staleReason`/`staleWorkflowIds`；前端批次台账立即将过期冻结批次标注为「已过期，需重新验收」、展示过期原因、禁用「发布并锁定」并提供「重新验收并重新冻结」入口（同时在捕获并发 `409` 时即时锁定该批次并刷新列表）。 | `tests/e9_round21_fixes.test.ts`、`tests/browser/e9_round21_acceptance.spec.ts` |

## 八、第二十二轮复查整改项（多人并发隔离基线与显式三方合并）

> 说明：当前容器不含 `.git` 目录，且工作区未包含外部复查提及的 R22 提交或 40 项矩阵文件；以下并发乐观锁、隔离基线与显式冲突合并均在本工作区直接实现并由新增单测、API 并发测试与双浏览器 Playwright 验收覆盖。

| 编号 | 级别 | 根因与修复 | 验证测试 |
| :--- | :--- | :--- | :--- |
| R22 P1-01 | P1 | 字段映射与业务规则若共用详情快照版本基线，保存映射后会误刷新规则基线，导致继续保存规则时静默覆盖他人刚保存的新阈值（如 `99,000` 元）。已将前后端乐观锁彻底拆分为独立域：后端 `saveWorkflowFieldMappingDraft`/`saveWorkflowRuleBundleDraft` 在事务内仅校验各自资产的 `expectedVersion`/`expectedContentHash`（冲突返 `409 CONFIG_VERSION_CONFLICT` + `scope` + `latest`，禁 `force: true` 返 `400 FORCE_OVERRIDE_FORBIDDEN`）；前端 `E9ImplementationWorkbenchPanel.tsx` 维护严格隔离的 `mappingBaseRef` 与 `rulesBaseRef`（保存映射绝不更新 `rulesBaseRef`），覆盖手动保存与「保存并继续」两条路径。 | `tests/e9_round22_concurrency.test.ts`、`tests/browser/e9_round22_concurrency.spec.ts` |
| R22 P1-02 | P1 | 反向场景：先保存业务规则再保存字段映射时，若规则保存污染映射基线，可能把他人刚改的 `amount.unit='wan'` 静默覆盖回 `'yuan'`（万元/元 10,000 倍金额误差）。通过 `rulesBaseRef` 与 `mappingBaseRef` 严格隔离及服务端映射资产独立哈希校验，拦截陈旧映射提交并打开字段映射冲突合并弹窗，保留双方无冲突单位修改。 | `tests/e9_round22_concurrency.test.ts`、`tests/browser/e9_round22_concurrency.spec.ts` |
| R22 P2-01 | P2 | 同字段/结构增删冲突时严禁默认选中「采用最新」。纯逻辑模块 `src/utils/e9ConflictMerge.ts` 将所有冲突项的初始 `choice` 固定为 `null`，未全部显式选择前 `allConflictsResolved` 返回 `false` 且 `apply*MergePlan` 抛错；冲突合并弹窗初始不勾选任一单选框并禁用「确认合并保存」，直至实施顾问逐项明确选择「保留我的」或「采用最新」。 | `tests/e9_round22_concurrency.test.ts`、`tests/browser/e9_round22_concurrency.spec.ts` |

