# 通用企业 AI 底座与 HAFlow 智能指挥中枢融合架构及 MVP 落地路线图

> **文档状态**：规划与落地蓝图（Blueprint & Implementation Tracker）  
> **诚实边界说明**：本文档明确区分 **「HAFlow 当前仓库已落地能力」** 与 **「待逐步建设的通用 AI 接入与计算底座能力」**。文中标记 `[x]` 为当前仓库已有能力，标记 `[ ]` 为规划待落地项，不将规划能力表述为已上线功能。

---

## 一、定位与核心目标

为企业存量及新建业务软件（ERP、CRM、OA、财务等，覆盖 B/S 与 C/S、有接口与无接口）提供一套**不改老系统源码、可独立私有化部署**的融合体系：

* **上层大脑（HAFlow 智能指挥中枢）**：负责跨系统全局信号感知、统一任务/项目状态机、七要素强制门禁、目标拆解与 DAG 编排、个人审批分身与风控、跨系统事务补偿、四大管理看板与防篡改审计链。
* **下层手脚与计算器（通用企业 AI 接入底座）**：负责非侵入式三路接入（API/只读库、B/S DOM 代理、C/S UIA+固化脚本）、轻语义层锁口径、隔离 Python 沙箱计算、按需文档混合检索，以及统一 AI/MCP 网关与客户端写拦截。

两者结合后同时打通**两条核心闭环**：
1. **被动副驾驶闭环（端侧赋能）**：员工在老系统页面侧边栏问数、查制度或发起表单填充 -> 客户端硬拦截弹出人工确认卡（HITL） -> 放行执行并自动留证写入审计链。
2. **主动指挥中枢闭环（中枢驱动）**：中枢捕获跨系统业务异动/会议信号 -> 主动识别风险与立项（七要素门禁） -> 派发给人或 Agent 经接入层跨系统推进 -> 失败走事务补偿 -> 人工终审验收并刷新四大管理看板。

---

## 二、五层融合架构图

```text
+======================================================================================+
|  L5 统一交互与端侧触达层（员工在哪里办公，AI 就在哪里出现）                              |
|  [HAFlow 指挥驾驶舱 Web/移动/PDA (已落地)]                                            |
|  [老 Web 侧边栏: 企业浏览器插件(PageAgent + AG-UI) / 受控浏览器壳 (规划)]              |
|  [桌面执行代理: UFO² C/S 侧边栏 (标准Win32跑PiP / UKey单实例跑前台辅助 / 专用VM)(规划)] |
|  * 端侧安全硬边界：写操作强制截停 + 密码框屏蔽 + HITL 人工确认卡 + 关键动作留痕        |
+======================================================================================+
                 |  实时协作 / HITL 确认 / DOM&UIA 动作指令        ^  文本 / 图表 / 风险提示
                 v                                                 |
+======================================================================================+
|  L4 智能指挥中枢层（HAFlow 核心大脑 —— 主动感知、任务闭环、风控与治理）[当前仓库主力层] |
|  +-----------------------+  +------------------------+  +--------------------------+ |
|  | 信号摄取 & 主动发现    |  | 统一任务/项目状态机     |  | 个人审批分身 & 风险巡检  | |
|  | (会议/Webhook/异动扫描)|  | + 七要素强制门禁       |  | (预审建议/高危拦截/催办) | |
|  +-----------------------+  +------------------------+  +--------------------------+ |
|  +-----------------------+  +------------------------+  +--------------------------+ |
|  | 目标拆解 & DAG 编排    |  | 跨系统事务 & 补偿回滚  |  | 四大管理看板 & 验收留证  | |
|  | (人机协同/动态重规划)  |  | (幂等键/Saga回滚日志)  |  | (个人/部门/战略/诊断)    | |
|  +-----------------------+  +------------------------+  +--------------------------+ |
+======================================================================================+
                 |  结构化工具调用 / 分析请求 / 证据归档           ^  结构化结果 / 溯源证据
                 v                                                 |
+======================================================================================+
|  L3 认知编排与可信计算层（管住口径、杜绝大模型心算、按需查文档）                       |
|  +---------------------+  +--------------------------+  +--------------------------+ |
|  | 意图路由 & Agent编排 |  | 轻语义层锁口径 (扩展)     |  | 隔离 Python 计算沙箱     | |
|  | (LangGraph / MCP    |  | (Cube Core + Git 规则库) |  | (MVP:无网容器/Pyodide;   | |
|  |  + HAFlow Runtime)  |  |                          |  |  大型KVM集群:E2B沙箱)    | |
|  +---------------------+  +--------------------------+  +--------------------------+ |
|  +---------------------------------------------------------------------------------+ |
|  | [按需挂载] 文档混合检索模块：Docling + PaddleOCR-VL + 向量/BM25 混合召回 + 精排  | |
|  |  * 保留 BBox 溯源 + SHA-256 防版本冲突；跨文档枚举离线抽宽表走 SQL，不上GraphRAG  | |
|  +---------------------------------------------------------------------------------+ |
+======================================================================================+
                 |  统一 MCP 工具协议（不改老系统一行源码）
                 v
+======================================================================================+
|  L2 非侵入式系统接入层（按成本从低到高三路适配，覆盖全量新旧软件）                     |
|  [路径 A · 优先] API 转 MCP (FastMCP / HAFlow 连接器) + 透传用户态查数 + 只读分析同步  |
|  [路径 B · 主力] B/S 无 API 网页 DOM 脱水代理 (PageAgent + 厂商适配器 + WebMCP 预留)  |
|  [路径 C · 兜底] C/S 无 API 桌面引擎 (UFO² UIA/Win32 + 固化脚本 + 视觉模型自愈)       |
+======================================================================================+
                 |  ERP / CRM / OA / 财务 / 钉钉企微 / 泛微 / 金蝶用友 / 自研老系统
+======================================================================================+
|  L1 统一安全、权限与可观测底座（贯穿 L2–L5，全栈 Apache 2.0 / MIT 商用合规）           |
|  * 统一 AI/MCP 网关 (Bifrost 或 Higress 二选一)：密钥收口、限流、PII 脱敏、Fail-Closed |
|  * 双层权限：端侧继承原系统 Session；后端注入不可变租户/ACL + HAFlow RBAC/ABAC/SoD/OBO |
|    (大型复杂矩阵组织按需叠加 OpenFGA 实时二次鉴权)                                     |
|  * 治理闭环：数据库级只追加防篡改审计链 + OpenTelemetry 延迟监控 + RAGAS/越权 CI 门禁  |
+======================================================================================+
```

---

## 三、技术栈选型与开源商用合规边界

> **商用合规硬红线**：对外闭源商业发版全栈锁定 **Apache 2.0 / MIT / PostgreSQL** 等宽松协议，**严禁引入 AGPL 组件**（如 PyMuPDF、ParadeDB、含 AGPL 保留条款的 Wren AI、早期 YOLO AGPL 权重），并剔除存在供应链风险的 LiteLLM 与停更的开源 Portkey。

| 模块层级 | 技术栈类型 | 主选开源方案（协议） | 备选 / 扩展方案 | 合规与边界说明 |
| :--- | :--- | :--- | :--- | :--- |
| **L5 交互与端侧** | 驾驶舱 + 侧边栏 + 桌面代理 | HAFlow Web/PDA（现有）+ AG-UI 1.0（MIT）+ 受控浏览器壳（Electron/Chromium） | CopilotKit（MIT） | 端侧硬编码写拦截与密码框屏蔽，不依赖 Prompt 防呆 |
| **L4 指挥中枢** | 任务/风控/审批/看板中枢 | HAFlow 核心引擎（Node.js 22 + Express + React 19，现有） | — | 保留七要素门禁、Fail-Closed、防篡改审计链红线 |
| **L3 编排与计算** | 编排 + 轻语义层 + 沙箱 | LangGraph（MIT）+ Cube Core（Apache 2.0/MIT）+ 无网受限 Python 容器 / Pyodide | KVM 集群升级 E2B（Apache 2.0 Firecracker） | 避开 Wren AI（AGPL 保留条款）；MVP 不强依赖 KVM |
| **L3 文档检索（按需）** | 解析 + 向量重排 + 混合存储 | PaddleOCR-VL-1.6 + IBM Docling + Qwen3-Embedding + BGE-Reranker-v2-m3 + PG + Qdrant（全 Apache 2.0） | 极端跨页表用 TextIn xParse；海量向量升级 Milvus 2.5+；低量允许出域用商业 API | 避开 PyMuPDF / ParadeDB（AGPL）；不建重型 GraphRAG |
| **L2 接入（API/库）** | API 转 MCP / 只读分析库 | FastMCP（Apache 2.0）+ HAFlow 现有连接器框架 + DuckDB（MIT） | 超千万行并发分析升级 ClickHouse（Apache 2.0） | AI 严禁直连生产交易库；能用户态透传优先透传 |
| **L2 接入（B/S 无 API）** | 浏览器 DOM 脱水代理 | Alibaba PageAgent（MIT）+ 厂商 DOM 适配器 + W3C WebMCP 预留 | — | 针对国内老系统（iframe/ExtJS/泛微/金蝶）沉淀适配器 |
| **L2 接入（C/S 无 API）** | 混合桌面引擎 + 脚本固化 | 微软 UFO²（MIT，UIA/Win32 + 脚本编译）+ OmniParser（锁定 MIT 权重 `icon_detect_v3`）或 UI-TARS-1.5 | 实在智能等商用 RPA | 避开早期 YOLO AGPL 权重；按双开/UKey 能力分级交付 |
| **L1 网关与安全** | AI/MCP 网关 + 鉴权 + 观测 | Bifrost 或 Higress（二选一，Apache 2.0）+ HAFlow RBAC/ABAC/SoD/OBO + OpenTelemetry + RAGAS | 集团多租户矩阵权限按需叠加 OpenFGA（Apache 2.0） | 剔除 LiteLLM / 停更 Portkey；模型 Key 绝不下发端侧 |

---

## 四、最小可行部署清单（MVP 清单）

为防止私有化交付被十余个中间件拖垮，MVP 强收敛为 **5 个核心运行单元**，满足 **单台普通 Linux 服务器（不依赖宿主机 KVM 嵌套虚拟化）30 分钟内 Docker Compose 一键拉起**：

### 1. MVP 必选运行单元（5 件套）

| 序号 | 运行单元 | MVP 技术落地形态 | 核心职责 | 备注 |
| :--- | :--- | :--- | :--- | :--- |
| **1** | **统一 AI/MCP 网关** | **Bifrost** 或 **Higress**（二选一，单容器） | 模型路由、密钥集中收口、租户 Token 限流、PII 脱敏、故障切换、Fail-Closed 拦截 | 只选一个，不做双网关堆叠 |
| **2** | **HAFlow 指挥中枢 + MCP/编排服务** | **HAFlow Server**（现有）+ **FastMCP / LangGraph 编排边车** | 统一任务状态机、七要素门禁、审批分身、风险巡检、存量 API 转标准 MCP、意图路由 | 优先沿用 HAFlow 现有认证、RBAC 与审计基础设施 |
| **3** | **统一数据底座** | **当前开发期 SQLite WAL（现有）-> 生产标准版 PostgreSQL 16 + 进程内 DuckDB** | 业务状态/防篡改审计链存关系库；只读分析明细由 DuckDB 进程内承接 | 省去早期 ClickHouse 集群运维成本 |
| **4** | **轻量隔离 Python 沙箱** | **无公网、只读文件系统、CPU/内存限额 Python 容器（nsjail/Docker）** 或 **Pyodide** | 承接归因拆解、异常检测、趋势预测与图表数据计算，彻底杜绝大模型心算 | 100% 兼容客户 VMware / 信创虚机 / 普通 K8s |
| **5** | **B/S 端侧交付件** | **企业浏览器插件（PageAgent + AG-UI + 写操作硬拦截）** + **受控桌面浏览器壳备选** | 无 API 老 Web 页面 DOM 脱水、侧边栏问数/填单/风控提示、HITL 人工确认卡 | 配套 Chrome/Edge 域控 GPO 静默分发方案 |

> **MVP 硬件基线**：
> * **允许调用外部合规模型 API**：1 台 **8C 16G–32G Linux 服务器**（纯 CPU，无 GPU）。
> * **数据严格不出域**：在 CPU 节点外增配 1 台私有化推理节点（单卡 24G–48G GPU，或对接客户现有内网模型服务）。

### 2. MVP 明确“先不上”的扩展件（按真实业务触发条件按需挂载）

| 扩展模块 | 组件 | 触发引入的硬条件（不满足不引入） |
| :--- | :--- | :--- |
| **文档混合检索（外部重型版）** | Docling + PaddleOCR-VL + Qdrant + Qwen3-Embedding + BGE-Reranker | HAFlow 现有轻量知识库无法满足大批量复杂版面 PDF/扫描件/跨页表检索时启用 |
| **轻语义层锁口径** | Cube Core + Git 指标规则仓 | 跨表 BI 指标超过 20 个、多部门出现统计口径争议时启用 |
| **海量多维数仓** | ClickHouse | 单表分析明细超千万行或高并发查询导致 DuckDB 出现内存/延迟瓶颈时替换 |
| **微虚拟机级沙箱** | E2B（Firecracker microVM） | 客户具备裸金属或开启 KVM 的 Linux 集群，且存在高并发多租户任意代码执行需求时升级 |
| **C/S 桌面混合代理** | 微软 UFO² + 固化脚本 + OmniParser(MIT) / UI-TARS-1.5 | 必须接入无 API 的老版 SAP GUI / WinForms / Delphi / VB6 客户端时启用 |
| **细粒度关系鉴权** | OpenFGA | 进入集团多子公司、复杂矩阵组织与多层动态共享权限场景时叠加 |

---

## 五、5 大落地高风险点与强制规避策略

1. **私有化沙箱 KVM 不可用风险**：不把 E2B Firecracker 作为唯一沙箱，MVP 必配“无网受限容器 / Pyodide”降级实现，通过统一沙箱抽象接口在有 KVM 环境无缝切 E2B。
2. **企业内网禁止安装浏览器插件 + 老页面畸形 DOM**：同步准备 GPO 企业策略分发与轻量化受控浏览器壳；为国内主流老系统（泛微、金蝶、用友、FineReport、多层 iframe）建立可复用 DOM 适配器库。
3. **C/S 桌面 PiP 后台桌面失效边界**：明确三档交付契约——① 允许双开且无 UKey 的客户端走 PiP 后台桌面；② 强单实例互斥锁/绑定本地 UKey 的财务税控软件走**前台半自动辅助填草稿 + 人工点确认**；③ 大批量无人值守走**专用数字员工虚拟机**。
4. **跨系统权限对齐与同步延迟**：优先用员工当前 Token/Cookie **实时透传调用原系统接口查数**（零权限同步成本）；离线同步入分析库/文档库的数据，初期只承诺“租户 + 部门 + 角色 + 项目”四层标准 ACL，并接入组织/离职变更事件实时失效。
5. **写操作安全与误操作风险**：全产品线坚持“**读自动、写必审**”，客户端硬编码写拦截白名单与密码框屏蔽，所有提交/审批/过账/付款/删除均必须弹出人工确认卡（HITL）并留存日志，无模型密钥或无外部凭据时严格 Fail-Closed。

---

## 六、分阶段逐步落实清单（可追踪 Checklist）

### 阶段 0：HAFlow 现有已落地基线（当前仓库已具备，直接复用）
- [x] **L4 指挥中枢核心**：工作项/项目/依赖/证据模型、七要素全入口门禁（`server/skills/sevenElements.ts`）、动态 DAG 编排与执行 Runtime（`server/agents/`）
- [x] **L4 审批与风控**：个人审批代理与规则蒸馏（`server/agents/personalApprovalAgent.ts`）、7 类自动化风险巡检（`server/agents/riskMonitor.ts`）、四大管理看板（`server/analytics/analyticsService.ts`）
- [x] **L4/L2 事务与基础连接器**：跨系统幂等与事务补偿框架、8 厂商适配器骨架、泛微 E9 RSA / 腾讯会议连接器（`server/connectors/`）
- [x] **L3 轻量知识库与合规文书**：文档解析、知识检索与合规文书生成基础能力（`server/knowledge/`、`server/docstudio/`）
- [x] **L1 安全与治理底座**：服务端 Bearer/Cookie 认证、RBAC/ABAC/ACL/SoD/OBO 治理、数据库级只追加防篡改审计链（`server/security/auditAndRbac.ts`）、Fail-Closed 模型客户端（`server/llm/llmClient.ts`）

---

### 阶段 1（M1 · 第 1–2 月）：统一网关 + MCP 协议层 + B/S 端侧副驾驶 MVP
> **阶段目标**：打穿“1 套真实老 Web 系统 + 1 套 API/只读数据源”的被动副驾驶与主动指挥双闭环，验证内网部署、DOM 稳定性、权限隔离与写操作硬拦截。

- [x] **M1.1 统一 AI/MCP 网关收口**
  - 已落地 `server/aibase/aiGatewayService.ts` + `db/migrations/027_ai_base_m1.sql` + `server/llm/llmClient.ts` 网关拦截器：支持 `direct / bifrost / higress` 单一收口模式配置（含出站白名单校验）、出站 PII 自动脱敏（手机号/身份证/银行卡/邮箱/密钥/口令）、单用户 RPM 限流与日 Token 配额及严格 Fail-Closed。
- [x] **M1.2 标准化 MCP 工具注册与桥接层（L2 路径 A）**
  - 已落地 `server/aibase/mcpBridgeService.ts` + `POST /api/ai-base/mcp`（标准 MCP JSON-RPC 2.0 `initialize` / `tools/list` / `tools/call`）与 OpenAPI 3.x/Swagger 一键封装导入；强制剥离调用方/模型自填的 `userId/tenantId/departmentId/acl` 并由服务端注入不可变身份上下文，知识库检索严格排除「已废止」文档，外部接口无凭据时严格 Fail-Closed（`external_env_required`），写操作工具 100% 截停转 HITL。
- [x] **M1.3 B/S 无 API 浏览器插件与 AG-UI 侧边栏（L2 路径 B + L5）**
  - 已落地服务端 `server/aibase/bsCopilotService.ts`、管理台内置实景演练台 `src/components/modules/AiBaseM1Panel.tsx`（位于系统管理台 → AI 能力与治理 → `AI 底座与端侧赋能 (M1)`）及可加载 MV3 浏览器扩展工程 `extensions/haflow-bs-copilot/`（含 DOM 脱水、密码框硬屏蔽、写操作硬拦截与 HITL 确认卡、Windows AD/GPO 静默分发及受控浏览器壳指引 `README_GPO_DEPLOYMENT.md`）。
- [x] **M1.4 端侧 <-> 中枢双闭环串联**
  - 已落地 `POST /api/ai-base/bs/capture-signal`：支持从老 Web 页面采集脱敏后的异常上下文送入 HAFlow 收件箱，并按七要素全入口门禁校验立项（缺项严格暂存「待确认」，绝不静默补造责任人/日期/优先级），HITL 放行/驳回同步写入防篡改审计链与证据表。
- [x] **M1.5 M1 退出验收门禁（代码与自动化测试已通过；真实客户内网老系统与真实外部凭据联调标记为「外部环境待验证」）**
  - 已落地 `tests/ai_base_m1.test.ts`：覆盖网关 SSRF 阻断、PII 脱敏、RPM 429 限流、MCP 越权金丝雀 0 泄漏、废止文档 0 召回、密码框 403 硬阻断、写操作 100% 触发 HITL 人工确认卡与七要素门禁双闭环。

---

### 阶段 2（M2 · 第 3–4 月）：可信问数计算沙箱 + 轻语义层 + 首个 C/S 试点
> **阶段目标**：解决“跨系统算准数、不心算”与“无 API 老桌面端”两块硬骨头。

- [x] **M2.1 轻量隔离 Python 沙箱（L3 计算层）**
  - 已落地 `server/aibase/pythonSandboxService.ts` + `db/migrations/028_ai_base_m2.sql` + `POST /api/ai-base/m2/sandbox/run` 与 MCP 工具 `haflow.sandbox.analyze`：统一 `SandboxDriver` 接口，默认跑本地 `python3 -I` 无网/禁写文件/AST 白名单/RLIMIT 隔离沙箱（零 KVM 依赖），内置可复现归因拆解、Z-Score+IQR 异常检测、OLS 趋势预测与分组聚合；保留 `docker_restricted` / `e2b_firecracker` 驱动接口（未配置外部凭据时严格 Fail-Closed 返回 `external_env_required`）。
- [x] **M2.2 只读分析同步 + 轻语义层锁口径（L2 + L3）**
  - 已落地 `server/aibase/semanticLayerService.ts` + `POST /api/ai-base/m2/semantic/sync` / `query` 与 MCP 工具 `haflow.semantic.query`：只读分析镜像表 `analytics_ro_workitems_snapshot` 彻底解耦 OLTP 交易表（DuckDB 进程内 schema 兼容；ClickHouse 大表扩展标为「外部环境待验证」），内置 6 项 Cube Core + Git 规则仓锁定口径指标并强制执行服务端 RBAC/密级预过滤。
- [x] **M2.3 按需强化版文档混合检索（按客户需求触发）**
  - 已落地 `server/aibase/hybridRagService.ts` + `POST /api/ai-base/m2/hybrid-rag/ingest` / `search` / `wide-query`：兼容 IBM Docling / PaddleOCR-VL 页码与 BBox 坐标溯源（远端 GPU OCR 标为「外部环境待验证」），入库计算 SHA-256 防重并自动将旧版本切片标记 `superseded`（0 废止召回），BM25 + 向量 + RRF 混合召回叠加密级/部门前置过滤，离线抽取结构化宽表支持跨文档精确 SQL 聚合。
- [x] **M2.4 C/S 桌面混合代理试点（L2 路径 C）**
  - 已落地 `server/aibase/csDesktopAgentService.ts` + `GET/POST /api/ai-base/m2/cs-agent/*` 与管理台演练台 `src/components/modules/AiBaseM2Panel.tsx`（位于系统管理台 → AI 能力与治理 → `计算沙箱与语义/C-S 试点 (M2)`）：内置 SAP GUI (ME51N) 与金税/财务 UKey 客户端固化脚本，落实三档交付契约（PiP 后台 / 前台半自动填草稿 / 专用 VM），UIA 优先 + OmniParser(MIT `icon_detect_v3`)/UI-TARS-1.5 视觉自愈，强阻断密码/UKey 控件，写操作 100% 截停走 HITL 人工确认卡（真实 Windows 宿主机 UIA 执行器标为「外部环境待验证」）。
- [x] **M2.5 M2 退出验收门禁（代码与自动化测试已通过；真实 Windows 宿主机、KVM E2B、ClickHouse 与远端 GPU OCR 标为「外部环境待验证」）**
  - 已落地 `tests/ai_base_m2.test.ts`：覆盖沙箱计算 100% 可复现与高危代码 403 硬拦截、轻语义层只读镜像与 RBAC 隔离、SHA-256 去重与 `superseded` 0 召回及 BBox 宽表聚合、C/S 固化脚本 ≥ 96% 准确率、UKey 密码 403 硬阻断与写操作 100% 触发 HITL。

---

### 阶段 3（M3 · 第 5–6 月）：多租户治理、CI 质量门禁与私有化一键交付包
> **阶段目标**：具备跨子公司、多客户快速复制交付能力。

- [x] **M3.1 集团多租户与细粒度权限演进（L1）**
  - 已落地 `server/aibase/multiTenantRebacService.ts` + `db/migrations/029_ai_base_m3.sql` + `/api/ai-base/m3/multitenant/*`：支持多子公司边界管理、OpenFGA 兼容 ReBAC 关系元组授权与默认跨租户拒绝（显式 `deny` 优先；外部独立 OpenFGA 集群标为「外部环境待验证」），并建立 HR 离职/调岗/冻结秒级实时失效管道（原子吊销活跃会话 Session、ReBAC 元组、权限委派并递增 `rbacVersion` 令全站缓存即时失效）。
- [x] **M3.2 可观测与自动化质量门禁（L1 + CI/CD）**
  - 已落地 `server/aibase/telemetryAndGateService.ts` + OpenTelemetry W3C `traceparent` 全链路分阶段耗时追踪中间件 + Prometheus 指标导出（`/api/ai-base/m3/observability/prometheus`，远端 OTLP Collector 标为「外部环境待验证」），实时对标检索 P95 < 200ms、首响应 P95 ≤ 2.0s 红线。
  - 已将 RAGAS 评测 + MCP 越权金丝雀 + 废止文档 0 召回 + 语义层/沙箱口径回归门禁（`tests/ai_base_m1.test.ts`、`tests/ai_base_m2.test.ts`、`tests/ai_base_m3.test.ts`）正式接入 `.github/workflows/ci.yml`，并在管理台提供「多租户与可观测/交付 (M3)」一键评测看板（`src/components/modules/AiBaseM3Panel.tsx`）。
- [x] **M3.3 W3C WebMCP 预留适配与标准私有化一键包**
  - 已落地服务端 `GET /.well-known/webmcp.json`、`GET /api/ai-base/m3/webmcp/manifest` 及浏览器扩展 `extensions/haflow-bs-copilot/content/pageAgentDehydrator.js` 的 `navigator.modelContext` / `<meta name="webmcp-manifest">` W3C WebMCP 原生发现探测钩子（老页面自动无感降级 PageAgent DOM 脱水）。
  - 已沉淀标准私有化一键部署包（`deploy/README.md`）：区分 **标准轻量版 5 件套**（`deploy/private-mvp-5pack/docker-compose.yml` + `.env.private.example` + `offline-verify.sh`，零 KVM、无网只读沙箱）与 **大型集团集群扩展版 Helm Chart**（`deploy/helm/haflow-ai-base/`，含 `values.yaml` 与 `values-enterprise.yaml` 按需开关）。

---

### 阶段 4（M4）：国产老系统 B/S DOM 适配器库 + 多层 iframe 穿透 + Electron 受控桌面浏览器壳
> **阶段目标**：解决内网禁止装插件、老系统带 `X-Frame-Options: DENY` / 复杂 SSO Cookie 及多层嵌套 `iframe` 难以精准提取与安全回填的工程顽疾。

- [x] **M4.1 国产老系统可热调优 DOM 适配器库与多帧穿透引擎**
  - 已落地 `db/migrations/030_ai_base_m4.sql`、`server/aibase/vendorDomAdapterService.ts` 与 `server/routes/aiBaseM4Routes.ts`：内置 **泛微 OA (Ecology E9/E10)**、**金蝶云星空 / K3 Cloud**、**用友 NC / U8C / YonBIP**、**帆软 FineReport** 四套语义适配器及通用兜底器；自动按 URL + DOM 指纹匹配厂商、递归穿透多层 `iframe`（记录 `framePath` 与明细表行）、优先锚定 `data-fieldid` / `data-kdfield` / `attrcode` / `widgetname` 语义键、硬屏蔽密码/UKey 框、执行出站 PII 脱敏，并将写控件 100% 路由至 `controlled_browser` HITL 人工确认卡。
- [x] **M4.2 Chrome/Edge MV3 浏览器扩展全层级 iframe 穿透升级**
  - 已升级 `extensions/haflow-bs-copilot/manifest.json`（开启 `"all_frames": true` 与 `webNavigation`）、`content/pageAgentDehydrator.js`（确定性 `framePath` 计算、国产厂商指纹识别与定向帧草稿回填）及 `background/serviceWorker.js`（多帧聚合与定向派发）。
- [x] **M4.3 免插件 Electron 受控桌面浏览器壳（双原生 WebContentsView）**
  - 已落地完整 MIT 源码工程 `desktop/haflow-controlled-browser/`（`package.json`、`src/main.js`、`src/preload-legacy.js`、`src/preload-sidecar.js`、`src/sidecar.html`、`src/sidecar.js`、`enterprise-policy.example.json`、`README.md`）：左侧独立视图原生承载老系统（保留企业 SSO Cookie、零 `X-Frame-Options` / CSP 限制），右侧视图承载 HAFlow 副驾驶；代码级锁死 `contextIsolation: true / nodeIntegration: false / sandbox: true / webSecurity: true`、仅放行 `http:`/`https:` 白名单域名、全帧密码屏蔽与写操作 HITL 截停。
  - **诚实边界声明**：Windows `.exe`/`.msi` 二进制编译、代码签名与真实客户域控现场 DOM 微调标记为 **「外部环境待验证」**。
- [x] **M4.4 管理台老系统仿真演练台与 M4 自动化质量门禁**
  - 已落地 `src/components/modules/AiBaseM4Panel.tsx`（挂载于系统管理台 → AI 能力与治理 → `老系统适配器与受控壳 (M4)`），内置泛微 E9 报销、金蝶 K3 采购单、用友 NCC 付款单三套多层 iframe 仿真演练、适配器热调优编辑器与 `enterprise-policy.json` 导出；已新增 `tests/ai_base_m4.test.ts` 并接入 `.github/workflows/ci.yml`。

