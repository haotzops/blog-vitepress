# 全栈监控与日志管道：Prometheus + Loki + Alloy + Grafana 云原生实践

在构建面向生产环境的高可用云原生集群时，监控与日志不仅是“看大盘”的日常工具，更是保障 SLA、容量规划、异常追溯和 FinOps 成本分析的核心中枢。

在 FullOps 体系中，我们拒绝粗暴地堆砌重量级组件，而是以**极简运维、低资源损耗、统一配置范式与 GitOps 自动化**为准则，设计并落地了一套现代云原生可观测性技术栈：**Prometheus 3.13 + Loki 3.5 + Grafana Alloy v1.8 + Grafana 13.1**。

## 1. 架构全景与组件选型

### 1.1 架构拓扑图

整个可观测体系从基础设施、内核网络、Kubernetes 资源到应用日志，形成了分层采集、集中汇总与统一可视化的闭环：

### 1.2 为什么用 Alloy 彻底淘汰 Promtail？

在传统的 Grafana 可观测栈中，日志收集通常采用 Promtail。但在云原生演进中，Grafana 官方已宣布 Promtail 进入维护状态，全面推荐 **Grafana Alloy**。

在 FullOps 中，我们选择 Alloy 的核心原因包括：
1. **统一流式处理引擎**：Alloy 基于 OpenTelemetry Collector 与 Prometheus 统一生态构建，原生支持 Prometheus 指标、OTel Traces 和 Loki 日志的混合流式管道。
2. **声明式组件化配置（Alloy/River 语法）**：Alloy 采用类似 Terraform HCL 的声明式语言，将“发现（Discovery）- 标签重写（Relabel）- 源采集（Source）- 预处理（Process）- 导出（Write）”严格模块化，组件间通过 DAG（有向无环图）直接传递数据流，排错直观。
3. **极低内存占用与优雅背压**：对比 Promtail 在 Pod 频繁创建/销毁时容易出现的文件句柄泄漏和内存陡增，Alloy 的资源开销更加稳定，且具备完善的就绪探针（`/-/ready`）与健康探针（`/-/healthy`）。

## 2. 深入 Prometheus 3.13 指标采集面

在 FullOps 的 `kubernetes/monitoring/prometheus.yaml` 中，Prometheus 以单副本 StatefulSet 运行，采用官方推荐的 `distroless` 镜像版本（`v3.13.0-distroless`），消除所有系统无用工具包，将容器攻击面压减至最低。

### 2.1 针对性监控抓取设计

Prometheus 抓取配置涵盖了自底向上的完整软硬件生态：

#### (1) Node Exporter（主机级）
以 DaemonSet 模式部署在所有集群节点，开启 `hostNetwork: true` 与 `hostPID: true`。关键配置在于**精确过滤无效挂载点**：
```yaml
args:
  - --path.procfs=/host/proc
  - --path.sysfs=/host/sys
  - --path.rootfs=/host/root
  - --collector.filesystem.mount-points-exclude=^/(dev|proc|sys|run/containerd/.+|var/lib/kubelet/.+)($|/)
```
> [!TIP] 避坑经验
> 若不过滤 containerd 和 kubelet 挂载的虚拟文件系统，每个容器挂载的 overlay/shm 都会作为独立指标项暴露，导致 TSDB 序列暴增（高基数），并严重干扰节点磁盘可用率告警。

#### (2) Kubelet 与 cAdvisor（容器与 Pod 级）
Kubelet 本身暴露节点的汇总指标以及 cAdvisor 收集的容器级 CPU、内存、网络 IO。由于集群采用零公网与双向 TLS，Prometheus 通过 ServiceAccount 自动注入的 CA 根证书与 Bearer Token，利用 Kubernetes Service Proxy 进行动态发现：
```yaml
- job_name: cadvisor
  scheme: https
  tls_config:
    ca_file: /var/run/secrets/kubernetes.io/serviceaccount/ca.crt
  bearer_token_file: /var/run/secrets/kubernetes.io/serviceaccount/token
  kubernetes_sd_configs:
    - role: node
  relabel_configs:
    - source_labels: [__address__]
      replacement: kubernetes.default.svc:443
      target_label: __address__
    - source_labels: [__meta_kubernetes_node_name]
      replacement: /api/v1/nodes/$1/proxy/metrics/cadvisor
      target_label: __metrics_path__
    - source_labels: [__meta_kubernetes_node_name]
      target_label: node
```

#### (3) Kube-State-Metrics（集群对象状态级）
监听 Kubernetes API Server，将 Deployment、StatefulSet、Pod、Node、PVC 等声明式对象的实时状态（如副本数期望与实际差值、CrashLoop 状态、Node 条件等）转化为度量指标。

#### (4) Cilium eBPF 与 Cilium Envoy（云原生网络与网关级）
通过 Pod 标签与 Endpoints 动态发现 Cilium Operator 与 Envoy 代理：
```yaml
- job_name: cilium-operator
  kubernetes_sd_configs:
    - role: pod
      namespaces:
        names: [kube-system]
  relabel_configs:
    - source_labels: [__meta_kubernetes_pod_label_io_cilium_app]
      regex: operator
      action: keep
    - source_labels: [__meta_kubernetes_pod_container_port_name]
      regex: prometheus
      action: keep
```
结合 Cilium 暴露的 eBPF 丢包原因分析（`cilium_drop_count_total`）与网关转发状态，实现应用网络性能的可视化追踪。

### 2.2 TSDB 存储与持久化

Prometheus 采用 `volumeClaimTemplates` 动态申领阿里云 ESSD 磁盘（`fullops-disk-regional`，20Gi）：
- `--storage.tsdb.retention.time=7d`：保留 7 天高精度指标，适配业务周迭代周期。
- `--storage.tsdb.retention.size=16GB`：设置存储容量安全阈值，防止指标激增将磁盘撑爆。
- 非 root 权限运行：`runAsUser: 65534`, `fsGroup: 65534`，符合 Pod 安全标准（Restricted Profile）。

## 3. 日志收集管道：Loki 3.5 + Grafana Alloy

### 3.1 Alloy 声明式管道配置

在 FullOps 的 `kubernetes/monitoring/alloy.yaml` 中，Alloy 统一编排了 Kubernetes Pod 日志收集与投递逻辑：

```hcl
// 日志系统基础设置
logging {
  level = "info"
}

// 1. 服务发现：动态监听集群内所有 Pod
discovery.kubernetes "pods" {
  role = "pod"
}

// 2. 标签重写：从元数据中提取规范化标签（避免高基数）
discovery.relabel "pods" {
  targets = discovery.kubernetes.pods.targets

  rule {
    source_labels = ["__meta_kubernetes_namespace"]
    target_label  = "namespace"
  }
  rule {
    source_labels = ["__meta_kubernetes_pod_name"]
    target_label  = "pod"
  }
  rule {
    source_labels = ["__meta_kubernetes_pod_container_name"]
    target_label  = "container"
  }
  rule {
    source_labels = ["__meta_kubernetes_pod_label_app"]
    target_label  = "app"
  }
}

// 3. 采集源：读取 Pod 日志流
loki.source.kubernetes "pods" {
  targets    = discovery.relabel.pods.output
  forward_to = [loki.process.pods.receiver]
}

// 4. 处理管道：静态注入环境/集群标签
loki.process "pods" {
  stage.static_labels {
    values = {
      cluster = "fullops",
    }
  }
  forward_to = [loki.write.local.receiver]
}

// 5. 远端写入：推送到内网 Loki
loki.write "local" {
  endpoint {
    url = "http://loki.monitoring.svc:3100/loki/api/v1/push"
  }
}
```

### 3.2 Loki 3.5 现代化 TSDB 索引架构

在 `kubernetes/monitoring/loki.yaml` 中，Loki 配置了 3.x 世代强推的 `tsdb` 索引格式与 72 小时生命周期：

```yaml
schema_config:
  configs:
    - from: 2024-04-01
      store: tsdb
      object_store: filesystem
      schema: v13
      index:
        prefix: index_
        period: 24h

limits_config:
  retention_period: 72h

compactor:
  working_directory: /loki/compactor
  retention_enabled: true
  delete_request_store: filesystem
```
- **TSDB Schema v13**：显著降低内存中倒排索引的体积，查询吞吐量较旧版 BoltDB 提升数倍。
- **Compactor 自动压缩归并**：在单实例存储场景下由 compactor 执行日志数据的标记与安全清理，杜绝无节制增长。

## 4. Grafana 13.1 统一大盘与 GitOps Provisioning

运维大盘绝不应该通过 Web UI 手工“点点点”创建，否则灾难恢复时配置必然丢失。FullOps 实现 100% 声明式 Provisioning。

### 4.1 数据源与看板自举

通过 ConfigMap `grafana-provisioning` 挂载至 `/etc/grafana/provisioning`：
1. **数据源自动挂载**：启动即自动配置 Prometheus（默认）与 Loki，并指定代理模式（`access: proxy`）走 K8s 内部 CoreDNS 服务发现：
   - Prometheus: `http://prometheus.monitoring.svc:9090`
   - Loki: `http://loki.monitoring.svc:3100`
2. **仪表盘自动导入**：ConfigMap `grafana-dashboards` 包含预置的 `fullops-overview.json`，提供开箱即用的集群大盘：
   - Ready Nodes / Running Pods 关键状态统计
   - 集群与单节点 CPU / 内存水位与趋势折线
   - 按 Namespace 分组的容器资源使用量排行
   - 联动 Loki 的实时结构化日志查询面板

### 4.2 路由反代与子路径暴露

通过环境变量支持灵活的子路径挂载，规避静态资源路径 404：
```yaml
env:
  - name: GF_SERVER_ROOT_URL
    value: http://GRAFANA_PUBLIC_HOST/grafana/
  - name: GF_SERVER_SERVE_FROM_SUB_PATH
    value: "true"
```
结合 Cilium Gateway API HTTPRoute（定义在 `kubernetes/monitoring/route.yaml`）：
```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: grafana
  namespace: monitoring
spec:
  parentRefs:
    - name: platform-gateway
      namespace: gateway-test
      sectionName: http
  rules:
    - matches:
        - path:
            type: PathPrefix
            value: /grafana
      backendRefs:
        - name: grafana
          port: 3000
```
公网流量经由阿里云业务 NLB 抵达集群 Worker 上的 Cilium Envoy 网关（8080），再由 Envoy 精准路由到 `grafana.monitoring.svc:3000`，全程无需在宿主机上暴露 NodePort 或额外安装 Ingress-NGINX 控制器。

## 5. 面试亮点与 SRE 总结

| 考察维度 | 传统初级做法 | FullOps 生产级工程实践 |
| :--- | :--- | :--- |
| **日志收集器** | 使用即将废弃的 Promtail，配置碎片化 | 采用新一代 **Grafana Alloy**，基于 River 声明式 DAG 编排，支持流式处理 |
| **存储安全机制** | 容器 root 权限运行，无资源配额与限额 | 遵循 Restricted 安全规范（`runAsUser: 65534 / 472`），设置 TSDB 时间与容量双重保护 |
| **服务暴露方式** | NodePort 满天飞或 ClusterIP 端口转发 | 基于 **Cilium Gateway API** 标准化路由，统一由 NLB 接入，配置子路径反代 |
| **运维交付形态** | 手工在 UI 上配置图表与数据源 | **100% 声明式 Provisioning**，结合 Ansible Checksum 注入，配置漂移自动重启触发 |

通过这套全栈监控与日志体系，FullOps 在保持极小资源开销（全套组件内存开销控制在 2GB 以内）的前提下，达成了指标抓取毫秒级响应、日志秒级检索和零停机运维能力。
