# HAFlow 受控桌面浏览器壳（Electron Controlled Browser Shell）

本目录是解决**内网禁止安装 Chrome/Edge 浏览器插件、老系统带有 `X-Frame-Options: DENY` / 复杂 SSO Cookie 与多层 `iframe`** 场景的独立受控桌面浏览器工程（MIT 协议）。

## 1. 核心架构
- **左侧原生 `WebContentsView`**：独立承载泛微 OA、金蝶云星空、用友 NC/U8C、帆软报表等企业存量 B/S 系统，完整保留企业内网 Cookie 与 SSO 会话，彻底绕开网页 `<iframe>` 嵌套限制。
- **右侧原生 `WebContentsView`**：承载 HAFlow 端侧副驾驶，通过受控 IPC 触发左侧全层级 `iframe`（`webFrameMain.framesInSubtree`）脱水，并对接 HAFlow 指挥中枢 `/api/ai-base/m4/dehydrate-multiframe` 与 `/api/ai-base/hitl/propose`。

## 2. 安全红线（代码级锁死，不可被策略覆盖）
1. **双视图严格隔离**：所有 `WebContentsView` 强制 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`。
2. **域名白名单与协议锁**：`will-navigate` 与 `setWindowOpenHandler` 仅放行 `http:` / `https:` 且命中 `allowedHosts` 的企业内网域名，拒绝 `file:`、`javascript:` 及外网跳转。
3. **密码/UKey 恒定脱敏**：密码框、证书口令框、UKey 字段严禁读取 `.value`、严禁自动回填。
4. **写操作强制 HITL**：提交、审批、过账、审核、付款、删除类按钮严禁自动点击，必须先通过 HAFlow 人工确认卡放行。
5. **零密钥硬编码**：不内嵌任何大模型 API Key 或管理员凭据，运行期使用员工本人的 HAFlow 会话 Bearer Token。

## 3. 策略下发与打包（外部环境待验证）
- 管理员可在 HAFlow **系统管理台 → AI 能力与治理 → 老系统适配器与受控壳 (M4)** 导出 `enterprise-policy.json`，通过内网域控 GPO 或终端软件分发系统下发至客户端。
- 在具备外网依赖镜像与 Windows 代码签名证书的构建机上执行：
  ```bash
  cd desktop/haflow-controlled-browser
  npm install
  npm run build:win
  ```
- **诚实边界声明**：当前 HAFlow 服务端运行于 Linux 容器环境，未在容器内执行 Windows `.exe`/`.msi` 二进制编译与企业代码签名；真实客户域控环境安装包构建与真机签名属于 **「外部环境待验证」** 项。
