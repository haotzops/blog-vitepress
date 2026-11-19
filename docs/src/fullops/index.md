# 快速导览

> 面向云原生与平台工程（Platform Engineering）技术面试的生产级全栈基础设施实战。

FullOps 是一个基于**阿里云真实公有云环境**构建的端到端云原生基础架构项目。它摒弃了本地虚拟化玩具方案，完整覆盖了从底层 IaaS 算力编排、高可用 Kubernetes 集群自举、Cilium eBPF 新一代内核网络、Kubernetes Gateway API 统一流量网关，到极狐 GitLab 自动化 CI/CD、Argo CD 声明式 GitOps、全栈可观测性与零信任安全收敛的完整生命周期。

## 1. 全景架构拓扑

整个集群采用跨 3 个可用区（Zone A / B / C）容灾设计。计算节点全部运行于私有子网中，实现**控制面与工作节点 0 公网 IP 暴露**。外部访问由公网 Bastion 跳板机、公网业务 NLB 和公网 GitLab 实例收敛管理；内部集群通信与 API 访问则由跨 AZ 的私网 API NLB 保障高可用。

::: tip 架构精要
- **控制面高可用（Control-Plane HA）**：采用 3 节点 Stacked etcd 拓扑，通过私网 API NLB 提供永不漂移的集群接入端点（`controlPlaneEndpoint`）。
- **南北向流量解耦**：业务流量直达 Worker 节点的 Cilium HostNetwork Envoy 监听端口，彻底规避 Master 节点参与转发，兼具极致性能与业务隔离。
:::

## 2. 技术栈选型矩阵

FullOps 拒绝追逐无意义的技术概念堆砌，全链路技术栈选型严格遵循**高稳定性、生产级工业标准与去过时技术化**原则：

| 领域 / 层级 | 选用组件 | 生产版本 | 选型权衡与决策依据 |
| :--- | :--- | :--- | :--- |
| **基础算力编排 (IaC)** | **Terraform** | `1.15.7` | 声明式管理 VPC、ECS、NLB、NAT 与 RAM。单 Root 目录设计，直接渲染动态 Ansible Inventory。 |
| **系统自动化 (Config)** | **Ansible** | `2.16+` | 坚持原生命令调用，Playbook 严格分步执行；Control-Plane 初始化引入 `serial: 1` 保护 etcd Quorum。 |
| **底层宿主操作系统** | **Ubuntu Server** | `24.04 LTS` | 采用 Linux 6.8+ 内核，提供对现代 eBPF 特性、BBR 拥塞控制和 cgroup v2 的完美原生支持。 |
| **容器运行时** | **containerd** | `2.2.6` | 现代云原生主流轻量级运行时，集成阿里云容器镜像加速与 Pause 3.10.1 沙箱镜像。 |
| **K8s 核心与生命周期** | **Kubernetes + kubeadm** | `v1.35.6` | 原生声明式初始化，跳过过时的 kube-proxy，以私网 NLB DNS 实现跨 AZ 高可用自举。 |
| **新一代容器网络 (CNI)** | **Cilium eBPF** | `v1.19.5` | 彻底替代 kube-proxy 与 iptables。采用 eBPF tc/sockops 转发，支持 HostNetwork 与网络策略。 |
| **网关与南北向流量** | **Gateway API** | `v1.4.1` | 全面替代传统 Ingress。采用 Gateway、GatewayClass、HTTPRoute 规范标准，由 Cilium Envoy 驱动。 |
| **云原生持久化存储** | **Alibaba Cloud CSI** | `v1.32.1` | 深度集成阿里云 ESSD 云盘，支持跨 3 AZ 拓扑感知调度、卷快照（VolumeSnapshot）与 Retain 保留。 |
| **自建代码托管与 CI** | **极狐 GitLab & Runner** | `18.5.0-jh` | 独立 ECS 部署，结合 `gitlab-rails` 实现零人工交互全自动自举，提供标准化代码库与流水线能力。 |
| **持续交付与 GitOps** | **Argo CD** | `v3.4.5` | 声明式 GitOps 持续交付中枢，自动对接阿里云 ACR 凭据与多环境应用编排。 |
| **指标监控与告警** | **Prometheus + Alertmanager** | `v3.13 / v0.29` | 采集 K8s、Node-Exporter、Cilium 与 Envoy 指标；Webhook 凭据采用 `url_file` 严格脱敏隔离。 |
| **日志采集与可视化** | **Loki + Alloy + Grafana** | `3.5 / 1.8 / 13.1` | 现代化轻量日志采集管道，Alloy 统一日志抓取；Grafana 支持 PromQL 与 LogQL 联合排障大盘。 |

## 3. 核心技术指标与收益

FullOps 项目通过深度的架构重构与工程调优，在公有云成本、系统性能和运维自愈能力上取得了极佳的量化成果：

<div class="tip custom-block" style="padding-top: 8px">

### FinOps 成本压降：70% ~ 90%
集群中 3 台 Master、3 台 Worker、GitLab 以及 Runner 全部采用阿里云**竞价型抢占式实例（Spot Instance）**。配合自动化脚本与无状态化恢复机制，将传统包月/按量高昂的云主机成本削减 **80% 以上**。

### 零公网暴露与纵深防御：0 Master/Worker 公网 IP
集群所有节点均处于私网子网，没有任何公网 IP 绑定。外部管理员通过 100Mbps 弹性公网 IP 的 Bastion 跳板机经由 ProxyJump 和本地 SSH 隧道访问私网 API NLB（`127.0.0.1:16443`），彻底阻断公网端口嗅探与扫描。

### eBPF 网络性能飞跃：吞吐 +35%，延迟 -25%
通过 Cilium eBPF 彻底绕过内核 netfilter 和浩瀚的 iptables 规则链，直接在套接字层（sockops）和网络驱动层处理 Service 转发，在大规模 Pod 通信和跨节点转发中获得显著的性能提升。

### 分钟级确定性自举与重建：5 ~ 10 分钟
无需人工登录服务器敲击安装命令。从空的阿里云账号开始，仅需 `terraform apply` 配合一条有序的 Ansible Playbook 调用链，**10 分钟内**即可从零重构出一套包含高可用 K8s、网络、网关、GitLab 与监控平台的完整环境。

</div>

## 4. 专栏导览索引

本专栏按照资深架构师的思考脉络，拆分为五大核心模块。建议按照以下顺序深入阅读：

1. **[导览与设计哲学](/fullops/)**
   - [FullOps 项目介绍与建设全景](/fullops/introduction)：痛点剖析、横向能力矩阵与面试官考察要点。
   - [9 大核心技术亮点精选](/fullops/awesome/)：架构高光与核心工程突破。
   - [AI 如何驱动项目 90% 开发](/fullops/awesome/how-ai-driven-dev)：AI-Native 运维范式、约束设计与 Cilium HostNetwork 真实纠偏案例。
   - [设计细节与工程原则总览](/fullops/design/)：分层原则、状态隔离、原生命令原则与安全收敛。
   - [可恢复性与 FinOps 哲学](/fullops/design/recoverable)：深入对比高成本热备与分钟级快速恢复，揭秘 Spot 实例架构解耦实战。

2. **[基础设施与自动化](/fullops/architecture/cloud-iac)**
   - Terraform 3AZ 与双 NLB 架构设计、动态 Ansible Inventory 渲染、GitLab 自动化自举与 Argo CD 交付。

3. **[云原生内核与网络](/fullops/kubernetes/kubeadm-ha-etcd)**
   - Kubeadm HA 与 Stacked etcd 保护、Cilium eBPF 替代 kube-proxy、Gateway API 生产落地与阿里云 CSI 拓扑调度。

4. **[可观测性与 SRE 实践](/fullops/observability/monitoring-stack)**
   - 全栈 Prometheus/Loki/Alloy 监控、Alertmanager 凭据安全治理与 Webhook `url_file` 隔离实战。

5. **[安全生产与实战排坑](/fullops/security/bastion-zero-trust)**
   - 零公网 Bastion 纵深防御、RAM 细粒度授权与 Gitleaks 防护、生产级硬核故障排坑实录。
