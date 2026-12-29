# HAFlow UI / UX 设计与现代 Web 前端规范

> **定位**：本项目统一 UI 视觉语言、交互模式、无障碍及现代 Web 平台实践的单一规范文档。所有新页面、新组件与存量重构均应遵循本文档，并与仓库代码实现保持一致。

---

## 1. 设计哲学与信息架构

### 1.1 核心原则
1. **直达业务，零冗余装饰**：面向企业管理者与一线执行者的生产力中枢，打开即呈现进度、待办与风险，禁止营销式大横幅、装饰性渐变和无信息增量的视觉噪音。
2. **渐进披露，先总览后精编**：默认以高扫读性摘要行呈现关键信息，点击条目后通过右侧抽屉展开完整上下文与精细编辑（典型范式：`src/components/modules/InboxView.tsx` 批量待办清单 → 右侧 7 要素详情编辑抽屉）。
3. **双模式分层（角色减负）**：
   - **领导极简模式（默认）**：左侧导航仅保留 3 个核心入口（进度总览、会议与消息采集、跨系统任务与项目），降低管理层使用门槛。
   - **专业管理后台**：顶部一键切换，释放全部 10 个治理与系统集成模块（AI 发现、Agent 调度、风险中心、效能分析、连接器、组织权限等）。
4. **业务诚实与 Fail-Closed 表达**：严格七要素缺失、大模型未配置或外部系统未配凭据时，界面必须明确呈现缺失项或待配置状态，严禁静默填默认值或伪造成功反馈。

---

## 2. 视觉基础与 Design Tokens

样式真源位于 `src/index.css`（Tailwind CSS v4 `@theme`），禁止随意在组件内发明零散色值或独立 CSS 文件。

### 2.1 色彩体系：卡门线（Kármán Line · `--altitude-100km`）

全站桌面端与管理端统一采用「卡门线」大气层深蓝色彩体系，彻底消除生硬的纯黑/重灰按钮（`bg-slate-900` / `bg-slate-800`），以清晰的深蓝纵深与冷雾中性面构建克制、沉稳的 2026 企业指挥台视觉秩序（工业 PDA 现场暗黑模式除外）。

#### A. 品牌主梯度与核心色标（Kármán Line 四段主色）
| 梯度节点 | Token / Tailwind 映射 | 色值（HEX / RGB） | 使用规范 |
| :--- | :--- | :--- | :--- |
| `0%` 品牌主蓝 | `--color-karman-0` / `--color-accent` / `bg-blue-600` | `#21569E` (`33, 86, 158`) | 主 CTA、选中态按钮、焦点筛选激活态、核心强调图标 |
| `33%` 悬停/交互蓝 | `--color-karman-33` / `--color-accent-hover` / `bg-blue-700` | `#174A8D` (`23, 74, 141`) | 主按钮悬停态、链接强调、二级高亮控制 |
| `67%` 深交互蓝 | `--color-karman-67` / `bg-blue-800` | `#123E82` (`18, 62, 130`) | 按下态（Active）、进度条渐变尾色、强对比文字链接 |
| `100%` 深空墨蓝 | `--color-karman-100` / `bg-blue-900` | `#0D306F` (`13, 48, 111`) | 品牌字标、页面主标题、用户头像深蓝渐变终点、桌面 Toast 底色 |
| 极光翡翠绿 | `--color-aurora` | `#0D9478` (`13, 148, 120`) | 100% 完工进度条、健康放行与系统就绪点缀 |

> **全局蓝色标重映射**：`src/index.css` 已在 `@theme` 中将 Tailwind `blue-50` 至 `blue-950` 全量重映射为卡门线同源色阶（`#EEF4FB` → `#DCE8F6` → `#B8D0EC` → `#87B0DF` → `#5589CB` → `#336BB3` → `#21569E` → `#174A8D` → `#123E82` → `#0D306F` → `#08204D`），业务组件直接使用标准 `blue-*` 类即可自动保持全站一致。

#### B. 大气中性画布与蓝调墨色层级
| 语义角色 | Token / Tailwind 推荐 | 色值 | 使用规范 |
| :--- | :--- | :--- | :--- |
| 页面画布 | `--color-canvas` / `bg-canvas` | `#F4F7FB` | 主工作区极浅冷雾蓝背景 |
| 卡片 / 面板表面 | `--color-surface` / `bg-white` | `#FFFFFF` | 内容容器、抽屉、弹窗底色、分段标签激活滑块 |
| 次级底槽 / 轨道 | `--color-surface-subtle` / `bg-[#E8EFF8]` | `#E8EFF8` | 分段标签凹槽底色、进度条底轨、次级分组底带 |
| 主文字（深蓝墨色） | `--color-ink` / `text-ink` | `#0F2544` | 核心正文、数据指标、高优先级标题 |
| 次级文字 | `--color-ink-muted` | `#465B78` | 说明文案、元信息（满足 WCAG AA 4.5:1） |
| 弱辅助文字 | `--color-ink-subtle` | `#697D9B` | 时间戳、占位说明、辅助提示 |
| 蓝调细分隔线 | `--color-border-hairline` | `#DCE5F2` | 1px 区块边界、分段标签槽位边框（`#D4E1F2`）与列表分隔 |
| 滚动条滑块 | `--scrollbar-thumb` / `--scrollbar-thumb-hover` | `#8EA3C0` / `#5D779B` | 与冷雾画布协调的低噪滚动条 |

#### C. 语义状态色与禁用红线
- **紧急 / 阻塞 / 错误**：`text-red-700`、`bg-red-50`、`border-red-200`（如 P0、逾期、日期冲突、认证失败）
- **警告 / 待确认 / 缺项**：`text-amber-700`、`bg-amber-50`、`border-amber-200`（如 P1、七要素缺失、外部凭据待配置、成员异常负荷）
- **通过 / 完成 / 正常**：`#0D9478`（进度完成）、`text-emerald-700`、`bg-emerald-50`、`border-emerald-200`（如七要素齐全、已通过、已转化）
- **品牌渐变规范**：仅允许在头像徽章（`from-[#21569E] via-[#174A8D] to-[#0D306F]`）、正常进度条（`from-[#21569E] to-[#123E82]` 或 `to-[#0D306F]`）与吸底保存条（`from-[#174A8D] to-[#0D306F]`）三类克制场景使用，禁止大面积营销式渐变。
- **禁用生硬纯黑**：桌面管理端禁止使用 `bg-slate-900` / `bg-slate-800` / `bg-black` 作为按钮、筛选激活态或常规进度条底色（工业 PDA 暗色高对比模式除外）。


### 2.2 字体与排版纪律
- **本地系统字体栈（离线/内网友好）**：`-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Segoe UI", sans-serif`（定义于 `src/index.css`，零外部 CDN 字体依赖）。
- **禁止额外等宽字体（`font-mono`）**：任务编号、金额、百分比、日期、倒计时统一在正文字体上使用 `.tabular-nums`（`font-variant-numeric: tabular-nums`），保持字体家族不超过 2 套且数字列严格对齐。
- **字号底线与层级**：
  - 全站正文与辅助标签**最小 `13px`（`text-[13px]`）**，禁止出现 `< 13px`（如 `10px`、`11px`、`12px`）的微缩文字。
  - 正文区域锁定 3 个尺度：`text-base`（区块标题）、`text-sm`（主内容/输入控件）、`text-[13px]`（元信息/表格/按钮）；通过字重（`font-medium` / `font-semibold`）与文字颜色区分层次。
- **尊重系统字号缩放**：严禁在 `html` 上写死 `font-size: 16px`，保留浏览器默认 `100%` 以兼容操作系统与浏览器无障碍放大设置。

### 2.3 布局、边框与视口适配
- **扁平细线，拒绝卡片套卡片**：容器间优先用 `border border-slate-200 rounded-lg` 与内部 `divide-y divide-slate-200`、留白组织层级，避免多层阴影嵌套。
- **动态视口高度**：全屏容器、侧栏与抽屉一律使用 `min-h-dvh` / `h-dvh` / `max-h-[82dvh]`（禁止使用旧版 `h-screen` / `min-h-screen`），防止移动端与工业 PDA 浏览器地址栏遮挡底部操作区。

---

## 3. 组件与反噪点规范

### 3.1 零装饰性微胶囊纪律
- **禁止**在列表/表格内堆砌彩色 `rounded-full` 胶囊标签、无意义彩色状态圆点及 `animate-pulse` 呼吸动画。
- **状态与优先级统一复用** `src/components/shared/StatusLabels.tsx`：
  - `PriorityText`（`P0 紧急` / `P1 高优` / `P2 常规` / `P3 低优`）
  - `WorkItemStatusText` / `SignalStatusText`（`14px` 语义图标 + 纯文字）
  - `AssigneeDisplay`（人员缩写块 / Agent 图标 + 名称）
  - `SourceBadge`、`AgentStatusBadge`、`SeverityBadge`
- 列表行内多维元信息使用 `·`（`aria-hidden="true" className="text-slate-300"`）串联，保持单行高扫读性。

### 3.2 列表与编辑交互范式
- **摘要行 + 右侧抽屉**：面对多字段待办（如会议纪要 1:N 拆解清单），列表行仅呈现勾选框、序号、标题、优先级、完整性状态、目标/原文预览及核心元数据条；点击整行弹出右侧抽屉完成完整表单编辑、智能选人与规则护栏操作。
- **单行行内操作互斥**：可点击列表行内的勾选框、跳转链接、删除按钮必须调用 `e.stopPropagation()`，避免误触打开抽屉。

---

## 4. 弹窗与抽屉统一规范（原生 `<dialog>`）

全站**禁止**手写 `<div class="fixed inset-0 z-50">` 弹窗或抽屉，一律使用公共原语 `src/components/shared/NativeDialog.tsx`（基于 HTML 原生 `<dialog>` + `showModal()` Top Layer）。

### 4.1 变体选型表
| 变体 (`variant`) | 适用场景 | 典型实例 |
| :--- | :--- | :--- |
| `center` | 标准表单弹窗、确认与配置弹窗 | 新建工作事项、上传纪要、角色/成员编辑、SSO、修改密码、PDA 扫码 |
| `top` | 命令面板与全局检索 | 全局 AI 语义检索 (`⌘K` / `Ctrl+K`) |
| `drawer-right` | 详情查看、多要素精编、消息与审批流 | 待办详情与七要素编辑抽屉、统一审批与消息通知中心 |
| `drawer-left` | 移动端主导航侧滑菜单 | `AppShell` 移动端侧边栏 |
| `bottom-sheet` | 移动端底部快捷录入面板 | 移动端快捷语音 / 拍照采集 |

### 4.2 关闭策略与防滚动穿透
- **关闭策略（`closedBy`）**：
  - 查询面板、预览、侧边抽屉：使用 `closedBy="any"`（支持点击遮罩、`Esc` 与手势返回轻关闭；`NativeDialog` 已内置兼容旧浏览器的点击外部回退逻辑）。
  - 含较多人工输入的表单弹窗（新建任务、上传纪要、编辑角色、改密）：使用 `closedBy="closerequest"`（禁止点击外部误关丢失编辑，保留 `Esc` 与显式关闭/取消按钮）。
- **防滚动穿透（已全局配置于 `src/index.css`）**：
  - `dialog.haflow-dialog` 设置 `overscroll-behavior: contain`。
  - `dialog.haflow-dialog::backdrop` 必须同时设置 `overflow: hidden` 与 `overscroll-behavior: contain`。
- **无障碍与焦点**：`NativeDialog` 必须传入有意义的 `ariaLabel` 或 `ariaLabelledBy`；依赖原生 `showModal()` 自动实现焦点锁定、背景 `inert` 及关闭后焦点回退至触发按钮。

---

## 5. 反馈、无障碍（A11y）与中文输入规范

### 5.1 实时播报区域与全局 Toast
- **阻塞与认证错误**（如登录失败、改密失败、初始化密码报错）：使用 `role="alert" aria-live="assertive"`。
- **动态校验与非阻塞状态**（如七要素实时核验条、模块懒加载占位、普通 Toast）：使用 `role="status" aria-live="polite" aria-atomic="true"`；警告类 Toast 升级为 `role="alert" aria-live="assertive"`。
- **全局 Toast 行为**（`src/components/layout/AppShell.tsx`）：
  - 鼠标悬停（`onMouseEnter`）或键盘聚焦（`onFocus`）进入 Toast 时**必须暂停**自动消失计时器，离开后再恢复。
  - 关闭按钮必须提供明确 `aria-label="关闭提示"`。

### 5.2 键盘、焦点与中文 IME 安全
- **中文输入法守卫**：凡自定义 `onKeyDown` 监听 `Enter`、空格或快捷键（如 `Cmd/Ctrl+K`、列表行回车激活），必须校验 `!e.isComposing`（React 合成事件用 `!e.nativeEvent.isComposing`），避免拼音选词按回车时误提交或误跳转。
- **披露态属性**：触发弹窗、抽屉或下拉菜单的按钮必须声明 `aria-haspopup="dialog" | "menu"` 及 `aria-expanded={isOpen}`。
- **表单自动填充**：所有登录、改密与账号表单必须使用语义化 `<form>`、关联 `<label htmlFor>` 与标准 `autoComplete`（`username`、`current-password`、`new-password`）。

### 5.3 动效与滚动条
- **动效节制**：严禁使用 `transition-all`，仅对明确属性过渡（`transition-colors`、`transition-transform`、`transition-[width]`）；所有动效与 `@starting-style` 弹窗淡入均受 `src/index.css` 内 `@media (prefers-reduced-motion: reduce)` 兜底。
- **跨浏览器标准滚动条**：优先使用 `scrollbar-width: thin` 与 `scrollbar-color`（滑块颜色 `#64748B` 满足 WCAG 1.4.11 >= 3:1 非文本对比度）；旧版 `::-webkit-scrollbar*` 规则必须包裹在 `@supports not (scrollbar-color: auto)` 中作为降级回退。

---

## 6. 前端性能与现代 Web 工程约束

- **模块级按需拆包**：`src/App.tsx` 中所有业务模块一律采用 `React.lazy()` + `<Suspense>` 动态导入，保持登录页与极简模式主入口轻量化（禁止在 `App.tsx` 同步静态导入大型业务视图）。
- **折下重内容优化**：大型日志表、长卡片列表可复用 `src/index.css` 中的 `.cv-auto`（`content-visibility: auto; contain-intrinsic-size: auto 320px;`）降低首屏布局与 INP 成本。
- **现代 JS API 与静态规范**：`tsconfig.json` `lib` 保持 `ES2024`，优先使用原生非破坏性数组与分组方法（`findLast()`、`toSorted()`、`toReversed()`、`Object.groupBy()`），避免手写浅拷贝翻转与冗余分组循环。
- **安全边界**：禁止使用 `dangerouslySetInnerHTML`、废弃的 `document.execCommand` 及 `window.alert` / `window.open`；剪贴板统一使用 `navigator.clipboard.writeText()`。

---

## 7. 新页面 / PR 交付自检清单

提交前端改动前，逐项核对：
- [ ] **视觉统一**：未引入 `< 13px` 文字、`font-mono`、`transition-all`、`animate-pulse` 或装饰性微胶囊；状态与优先级已复用 `StatusLabels.tsx`。
- [ ] **视口与滚动**：全屏/侧栏使用 `dvh` 而非 `vh`；未新增裸 `::-webkit-scrollbar` 规则。
- [ ] **弹窗与抽屉**：所有模态弹窗与滑出抽屉均基于 `NativeDialog.tsx`，正确区分 `closedBy="any"` 与 `closedBy="closerequest"`，并提供 `ariaLabel`。
- [ ] **无障碍与 IME**：错误/校验提示具备 `role="alert"` 或 `role="status"`；触发按钮具备 `aria-haspopup`/`aria-expanded`；自定义 `Enter`/快捷键已加 `!isComposing` 守卫。
- [ ] **性能与构建校验**：新增业务一级模块已通过 `React.lazy()` 拆包；串行通过 `npm run lint`、`npm run build`，且 `npx -y modern-web-guidance@latest legacy-scan src` 保持 0 遗留项。
