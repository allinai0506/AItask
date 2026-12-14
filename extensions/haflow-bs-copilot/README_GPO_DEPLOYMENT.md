# HAFlow B/S 端侧副驾驶浏览器插件（M1）与企业内网分发指南

## 1. 安全设计红线
* **零密钥下发**：插件内不包含也不请求任何大模型 API Key；所有 AI 与 MCP 调用均经 HAFlow 服务端统一 AI/MCP 网关转发。
* **密码框硬屏蔽**：`content/pageAgentDehydrator.js` 硬编码跳过所有 `type="password"`、`autocomplete` 敏感字段及名称/占位符匹配 `password/pwd/secret/pin/cvv/ukey/密码/口令` 的输入框，既不读取值也不允许自动填充。
* **写操作硬拦截（HITL）**：提交、审批、过账、付款、删除等动作必须生成服务端 `HITL-*` 提案卡，经员工在侧边栏人工确认后才可记录留证并放行。

## 2. 开发与试点安装（Chrome / Edge）
1. 打开 `chrome://extensions` 或 `edge://extensions`，开启「开发者模式」。
2. 点击「加载已解压的扩展程序」，选择本仓库目录 `extensions/haflow-bs-copilot`。
3. 在任意老旧 Web 业务系统页面点击扩展图标打开右侧 **AG-UI 侧边栏**，填入 HAFlow 服务端地址与当前员工会话 Token 即可开始使用。

## 3. 企业内网域控 GPO 静默策略分发（解决 EDR/DLP 禁止员工自装插件）
* **Windows AD / GPO（Edge / Chrome）**：
  * 将打包后的 `.crx` 与 `updates.xml` 托管在企业内网 HTTPS 文件服务器；
  * 配置策略 `ExtensionInstallForcelist` = `<EXTENSION_ID>;https://intranet.corp/extensions/haflow-bs-copilot/updates.xml`；
  * 通过 `ExtensionSettings` 仅允许插件在企业指定业务域名（如 `*.erp.corp`、`*.oa.corp`）生效。
* **受控桌面浏览器壳备选方案**：
  * 若客户内网完全禁用第三方浏览器扩展或老系统强制依赖特定内核，可直接使用本仓库 M4 交付的独立受控桌面浏览器壳工程 `desktop/haflow-controlled-browser/`（Electron 双原生 `WebContentsView` 分屏，零 `X-Frame-Options` 冲突）统一分发。
