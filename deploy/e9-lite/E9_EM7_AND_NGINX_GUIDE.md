# 泛微 E9 × HAFlow 上线运维手册（应急回滚、灰度放量、EM7 移动端、Nginx 与版本升级）

> 本文档面向企业 IT 与泛微实施顾问，覆盖第一天上线最容易踩坑的 5 个实操场景。所有操作均保持**只读预审、不改泛微源码与业务表**。

---

## 1. 10 秒应急回滚开关

如果上线后发现任意异常（例如遮挡了客户定制按钮、个别老浏览器报错）：

1. 打开泛微 E9 **Ecode 开发平台 → 对应挂载脚本**。
2. 将最顶部 `CONFIG.ENABLED` 从 `true` 改为 **`false`** 并保存发布。
3. 用户刷新页面后立即彻底隐藏，不留悬浮球、不留侧栏、不触发任何网络请求。

> 排查期间如需停用后端同步，可在 HAFlow「系统管理 → 泛微 OA 配置 → 高级连接参数」取消勾选「启用泛微 E9 对接」。

---

## 2. 灰度放量白名单（强烈建议首周开启）

上线首周不要直接全员放开，在 HAFlow 向导第 4 步填写：

- **仅对指定流程编号显示**（`GRAY_RELEASE.workflowIds`）：先只放开 1~2 条高频流程（如费用款项支付、员工通用费用报销）。
- **仅对指定人员编号显示**（`GRAY_RELEASE.userIds`）：先只对财务复核员、试点审批人和 IT 管理员可见。

待试点跑稳后清空两个输入框并重新复制脚本发布，即可平滑切至全员。

---

## 3. 零二次登录（SSO 换票桥接）

参考模板：`deploy/e9-lite/e9-sso-ticket-bridge.jsp.example`

1. 在泛微服务器环境变量中配置（切勿把密钥写进代码）：
   - `HAFLOW_INTERNAL_BASE_URL`：HAFlow 服务端内网/HTTPS 地址
   - `HAFLOW_OA_PUBLIC_ORIGIN`：员工浏览器访问泛微 E9 的准确协议+域名+端口
   - `WEAVER_SSO_SHARED_SECRET`：与 HAFlow 服务端一致的高强度共享密钥
2. 将模板放到泛微自定义扩展目录（如 `/custom/haflow/embed-ticket-bridge.jsp`）并经内部安全评审上线。
3. 在 HAFlow 向导第 4 步「可选：免登换票接口地址」填入 `/custom/haflow/embed-ticket-bridge.jsp`，复制脚本发布。
4. 浏览器仅拿到 60 秒一次性 `embedTicket`，长期会话令牌不经过前端 JS。

---

## 4. 移动端（EM7 / 企微 / 钉钉内嵌）适配说明

- 脚本已内置 `MOBILE_ADAPTIVE: true`：当视口宽度 `<= 640px` 时，自动从右侧抽屉切换为**底部 78vh 抽屉**，避免把窄屏审批表单挤没。
- 实机验证时请重点核对：
  1. 泛微移动建模/EM7 容器是否允许加载外部 HTTPS `iframe`（CSP / 白名单域名）。
  2. 移动端表单是否暴露 `window.WfForm`；若未暴露，脚本会自动降级为 URL 参数 + DOM 只读读取，并在卡片显式标注来源。
  3. 企业微信 / EM7 WebView 第三方 Cookie 策略：建议走第 3 节的 `embedTicket` 一次性换票，不依赖跨站 Cookie。

---

## 5. Nginx HTTPS 反向代理建议（同域 `/haflow/` 子路径优先）

将 HAFlow 反代在泛微同域名或同父域 HTTPS 下，可最大化减少浏览器 `iframe` / 混合内容 / 跨域拦截：

```nginx
# 泛微 E9 现有 HTTPS server 块中追加
location /haflow/ {
    proxy_pass http://haflow_backend:3000/;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
    proxy_read_timeout 60s;
    proxy_send_timeout 60s;

    # 允许被当前泛微站点通过 iframe 嵌入（务必保持精确域名，禁用 *）
    proxy_hide_header X-Frame-Options;
}
```

同时确保 HAFlow 环境变量配置准确：
- `HAFLOW_EMBED_ALLOWED_ORIGINS=https://oa.company.com`（精确协议+域名+端口）
- `WEAVER_OA_ALLOWED_HOSTS=oa.company.com`

---

## 6. 泛微流程「另存为新版本」升级清单

泛微管理员每次把流程「另存为新版本」，都会生成新的 `workflowid`，而底层 `formid` 通常不变：

1. 在 HAFlow 向导第 3 步录入表单 **`formId`** 与 **`isBill`**（保存后，即使新版本尚未录入，服务端预审卡和 Ecode 脚本也会自动按 `formId` 回退匹配旧映射）。
2. 新版本正式启用后，在第 3 步「已保存的流程」点击该行 **「克隆到新版本」**，填入新 `workflowId` 即可一键继承全部字段、附件、明细表与签批栏配置。
3. 如表单新增了字段，在泛微单据页点一下 **「扫描全表字段」**，回到第 3 步粘贴至「批量导入扫描 JSON / CSV」即可自动补齐下拉选项并重新智能推荐（密码、UKey、密钥字段会被自动跳过）。
4. 若客户泛微版本对 `HEAD` 返回 `405` / `501`，HAFlow 附件探测会自动降级为 `GET + Range: bytes=0-0` 探测真实可读性；若返回登录 HTML 或 `302/401/403`，仍严格标为「未核验」，不会误报缺件。

---

## 7. 仍需客户真实 E9 租户验证的边界

- 客户具体 E9 KB / SP 补丁版本下 `regist`、`applytoken` 与 `getHrmResource` 的字段返回差异；
- `FileDownload` 与 DOC API 在客户内网鉴权策略下的附件可读性与 `f_weaver_belongto_userid` 行为；
- 真实流程的 `workflowid` / `formid` 与物理字段 `fieldXXXX`；
- 真实 EM7 / 企微移动端 WebView 的 `iframe` 白名单与触控体验；
- 真实企业门户 SSO 双向换票握手。
