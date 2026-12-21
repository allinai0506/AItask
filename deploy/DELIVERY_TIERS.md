# HAFlow 标准化客户交付分层与验收矩阵

> **核心原则**：避免产品宣传与实际部署能力不一致。`e9-lite` 明确限定为「泛微 E9 智能审批副驾场景包」；凡采购完整「标准化企业 AI 智能中枢」能力的客户，须使用 `HAFLOW_ENABLED_PACKS=ai-hub` 或 `full`。

## 一、交付分层矩阵

| 交付档位 (`HAFLOW_ENABLED_PACKS`) | 分层 (`tier`) | 启用能力包 | 完整 AI 中枢 | 适用客户与边界说明 |
| --- | --- | --- | :---: | --- |
| `approval-only` | `scenario_copilot` | `core`, `pack-approval` | 否 | 极简 PoC，仅表单读取与审批草稿回填 |
| `knowledge-only` | `scenario_copilot` | `core`, `pack-knowledge` | 否 | 独立制度库与合规文书起草场景 |
| `e9-lite` | `scenario_copilot` | `core`, `pack-approval`, `pack-knowledge` | 否 | 一期泛微 E9 智能审批副驾；**不含** `pack-agents`（技能工厂/Goal Agent/DAG）与 `pack-aibase`（MCP/企业本体/沙箱） |
| `ai-hub`（别名 `e9-ai-hub`, `standard-hub`） | `ai_hub` | `core`, `pack-approval`, `pack-knowledge`, `pack-agents`, `pack-aibase` | **是** | **标准化企业 AI 智能中枢**（保留客户现有 OA/任务系统，补齐统一能力总线、电子围栏、企业本体、技能评估进化闭环） |
| `full` | `full_suite` | 全部 6 个能力包（含 `pack-tasks`） | **是** | 全量企业 AI 任务中枢（AI 智能中枢 + 七要素任务协作与经营看板） |

## 二、平滑升级路径（零数据丢失）

```bash
# 阶段 1：泛微 E9 智能审批副驾试点
HAFLOW_ENABLED_PACKS=e9-lite

# 阶段 2：升级至标准化企业 AI 智能中枢（保留现有 ./data/ SQLite 与审计历史）
HAFLOW_ENABLED_PACKS=ai-hub

# 阶段 3：如需启用 HAFlow 独立任务中枢与经营看板
HAFLOW_ENABLED_PACKS=full
```

重启后可调用以下接口实时核验：

- `GET /api/system/capabilities`（公开只读，含 `delivery.tier` / `delivery.aiHubComplete` / `delivery.upgradeTargetProfile`）
- `GET /api/admin/platform/delivery/catalog`（交付分层与当前版本对比）
- `GET /api/admin/platform/delivery/readiness`（实时就绪探针，无真实凭据项诚实标 `external_env_required`）
- `GET /api/admin/platform/delivery/checklist`（12 项标准验收清单）
- `PATCH /api/admin/platform/delivery/checklist/:checkKey`（`org:manage` 签收，外部环境项标记 `passed` 须填写实测证据）
- `GET /api/admin/platform/delivery/report`（导出结构化 JSON + Markdown 验收报告）

## 三、端到端融合验收主链路（Golden Acceptance Loop）

1. 管理者在技能工厂定义自定义技能并绑定只读 MCP 工具（如 `haflow.ontology.inspect`）与版本快照 `v1.0`。
2. 沉淀黄金评估用例并运行基线评估套件（真实执行，严禁伪造通过率）。
3. 通过统一能力总线（`UnifiedCapabilityBus`）调用技能 → MCP 取数 → 电子围栏校验并写入只追加 `fence_decision_logs`。
4. 配置正式授权记录（`approval_delegation_grants`）并走 `delegated_auto` 执行泛微 E9 审批；无真实凭据时诚实返回 `external_env_required`。
5. 人工对执行轨迹提交反馈（`helpful` / `unhelpful` / `corrected`），一键沉淀为回归评估用例并执行历史轨迹回放对比。
6. 现场凭据注入、L1/L2/L3 泛微 E9 联调与回滚演练清单详见 [`./e9-lite/PILOT_CHECKLIST.md`](./e9-lite/PILOT_CHECKLIST.md)。
