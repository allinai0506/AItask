# HAFlow + 通用企业 AI 底座 私有化一键交付包

本目录严格区分两套私有化部署形态，全栈 **100% Apache 2.0 / MIT / PostgreSQL 商用合规（0 AGPL 组件）**：

## 1. 标准轻量版 5 件套（`deploy/private-mvp-5pack/`）
- **适用规模**：单机 8C 16G–32G 普通 Linux 虚拟机（支持 VMware / 信创虚机，**零 KVM 嵌套虚拟化依赖**），30 分钟内离线拉起。
- **包含运行单元**：
  1. 统一 AI/MCP 网关（Higress 或 Bifrost 二选一单容器）
  2. HAFlow 智能指挥中枢 + MCP 桥接 + 轻语义层 + 混合检索
  3. PostgreSQL 16 + 只读分析镜像库
  4. 无外网只读受限 Python 沙箱（`network_mode: none` + `read_only: true` + `cap_drop: ALL`）
  5. B/S MV3 浏览器扩展与 Windows AD/GPO 静默分发包
- **一键启动与验收**：
  ```bash
  cd deploy/private-mvp-5pack
  cp .env.private.example .env.private   # 填入强随机密钥（严禁提交 Git）
  docker compose --env-file .env.private -f docker-compose.yml up -d
  bash offline-verify.sh http://127.0.0.1:3000
  ```

## 2. 大型集团集群扩展版（`deploy/helm/haflow-ai-base/`）
- **适用规模**：Kubernetes 1.28+ 集群、多子公司矩阵组织（OpenFGA）、超千万行 BI 分析（ClickHouse）、海量复杂 PDF OCR（Qdrant + Docling/PaddleOCR-VL）与全链路 OpenTelemetry Collector。
- **按需启用示例**：
  ```bash
  # 先创建运行时密钥 Secret（不要将真实密钥写入 values 文件）
  kubectl create secret generic haflow-runtime-secrets \
    --from-literal=SESSION_SECRET="$(openssl rand -hex 32)" \
    --from-literal=ADMIN_BOOTSTRAP_PASSWORD="YourStrongPassword!"

  # 轻量版安装
  helm upgrade --install haflow deploy/helm/haflow-ai-base -f deploy/helm/haflow-ai-base/values.yaml

  # 大型集群扩展版安装
  helm upgrade --install haflow deploy/helm/haflow-ai-base \
    -f deploy/helm/haflow-ai-base/values.yaml \
    -f deploy/helm/haflow-ai-base/values-enterprise.yaml
  ```
