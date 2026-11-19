# FullOps 介绍

> 构建一套具备真实生产级高可用、深度安全隔离、极致成本优化与全自动化交付的现代云原生底座。

在当今云原生和 DevOps 的技术演进中，很多工程师往往受困于两种极端：要么在本地通过 Minikube、Kind 搭建“玩具级”微缩环境，忽略了公有云真实的跨可用区延迟、云存储挂载限制和网络安全组隔离；要么在公司维护着历史包袱极重、充满手工黑盒与“胶水脚本”的庞大旧系统，缺乏从零推导一套现代化平台工程（Platform Engineering）全貌的机会。

**FullOps** 正是在这种背景下诞生。它以公有云真实工业级生产标准为目标，从物理子网和 IAM 权限算起，端到端推导并落地了一套完整的全栈基础设施。

## 1. 为什么做这个项目（解决什么痛点）

在规划和实施 FullOps 之前，我们深入调研了大量团队在落地基础架构时踩过的深坑，提炼出以下四大核心痛点：

### 痛点 1：“玩具式 Demo”与“工业级落地”的巨大鸿沟
- **现象**：网上的 Kubernetes 教程大多是单机安装、所有 Pod 共享同网段、使用本地 HostPath 存储、Master 节点直接挂公网 IP。
- **代价**：一旦进入公有云生产环境，面对多可用区（Multi-AZ）调度、云盘不能跨可用区挂载（`VolumeAttachment` 挂死）、控制面节点失联导致的 etcd 仲裁丢失等问题，常规认知瞬间瓦解。
- **FullOps 解法**：在阿里云构建真实 3AZ 拓扑，通过 Terraform 编排包含跨区私有子网、双 NLB（私网 API / 公网业务）、NAT 网关与 CSI 拓扑感知调度的完整架构，还原真实企业级云原生现场。

### 痛点 2：“运维黑盒”与“胶水脚本（Glue Scripts）”灾难
- **现象**：项目启动依赖几十个混乱的 Bash 脚本或一层叠一层的 Makefile 套壳，脚本里充斥着写死的私有 IP、隐式的环境变量依赖和无序的命令执行。
- **代价**：脚本执行中途报错无法重入（非幂等），报错信息被 wrapper 管道吞没，难以定位；离职交接时成为没人敢动的“祖传屎山”。
- **FullOps 解法**：奉行**原生命令原则（Native CLI）**与**单一事实来源（Single Source of Truth, SSOT）**。Terraform 原生命令生成结构化动态 Inventory；Ansible 纯原生调用分步 Playbook；版本号统一在单一配置文件声明。无任何中间封装脚本，命令清晰直观，天然幂等。

### 痛点 3：“裸奔式”网络暴露与安全凭据管理失控
- **现象**：为了调试方便，直接给 Master 和 Worker 节点分配公网 IP，kube-apiserver 6443 端口全网监听；甚至把云厂商 AccessKey、Webhook Token 直接写入 Git 代码库或明文 ConfigMap。
- **代价**：主机每天遭受数以万计的公网 SSH 暴力破解与挖矿扫描；配置文件推送到公开仓库导致云资源被盗刷。
- **FullOps 解法**：全集群除 Bastion 跳板机、公网业务 NLB 和 GitLab 实例外，**其余所有节点 0 公网 IP 暴露**。Kubernetes API 访问强制经由 SSH 本地隧道代理至私网 API NLB；结合阿里云 RAM 无密身份机制与 Alertmanager `url_file` 凭据隔离，从源头杜绝敏感信息外泄。

### 痛点 4：传统“冷/热备冗余”带来的高昂成本陷阱
- **现象**：为了追求 99.99% 的高可用，常年在云上开辟 1:1 的热备甚至冷备计算资源，服务器闲置率长期居高不下，每月收到天价云账单。
- **代价**：小团队和初创公司根本无法负担完整的容灾成本，只能牺牲高可用冒险使用单机。
- **FullOps 解法**：践行 **FinOps 哲学**与**声明式快速可恢复性（Fast Recoverability）**。将全量计算节点替换为低廉的**竞价型抢占式实例（Spot Instances）**，通过计算与存储生命周期解耦、自动化快速重构，在节省 **70% ~ 90%** 云主机成本的同时，保障架构的高可用韧性。

## 2. 从 0 到 1 建设全流程

FullOps 严格按照工业级工程交付流水线，划分为 8 个结构化阶段：

1. **阶段 1：网络规划与安全域隔离**
   - 划分阿里云 VPC（`10.0.0.0/16`）及跨 3 可用区的私有子网（`10.0.1.0/24`, `10.0.2.0/24`, `10.0.3.0/24`）。
   - 规划 NAT 网关（SNAT）解决私网节点访问外网镜像与安装包需求。
   - 规划两套独立的阿里云网络负载均衡（NLB）：私网 API NLB 承接 6443 集群流量，公网业务 NLB 承接 80 业务流量。
2. **阶段 2：声明式 IaC 算力编排**
   - 使用 Terraform 定义 Bastion、3 台 Control-Plane、3 台 Worker、GitLab 与 Runner 算力资源。
   - 配置抢占式计费策略（`SpotWithPriceLimit`）与 ESSD Entry / 性能型云盘。
   - 自动创建并绑定阿里云 NLB 专用的服务关联角色（SLR）与 RAM 权限策略。
3. **阶段 3：动态配置传递（Dynamic Inventory Rendering）**
   - Terraform 执行 `apply` 时，通过 `local_file` 资源自动将云上实际分配的私网 IP、Bastion 公网 EIP、NLB DNS 域名渲染为结构化的 `hosts.yml`。
   - 动态注入 Bastion `ProxyJump` 命令参数，让本地开发机可以无缝直接 SSH 直达任何一台私网私有节点。
4. **阶段 4：DevOps 核心系统自举**
   - 运行独立 Ansible Playbook，部署系统级极狐 GitLab 18.5。
   - 利用 `gitlab-rails runner` 无人工交互生成管理员 API Token、创建系统代码仓、注入 GitOps SSH Deploy Key。
   - 自动化部署并注册具备 Docker-in-Docker 能力的 GitLab Runner 实例。
5. **阶段 5：Kubernetes 高可用集群自举**
   - 初始化 Ubuntu 24.04 宿主机网络与内核参数，安装 containerd 2.2.6。
   - 首个 Control-Plane 节点运行 `kubeadm init`（跳过 kube-proxy 阶段），绑定私网 API NLB 作为高可用端点。
   - 采用 **`serial: 1` 串行机制**依次加入第 2、第 3 个 Control-Plane 节点，严格守护 Stacked etcd 的 Quorum 仲裁。
   - Worker 节点批量加入集群，通过本地 SSH 隧道向开发机吐出安全的 `kubeconfig`。
6. **阶段 6：新一代内核网络与网关构建**
   - 部署 Cilium v1.19.5 eBPF CNI，彻底接管 Pod 路由、Node-to-Node 通信与 Service 负载均衡（Kube-proxy Free）。
   - 落地 Kubernetes Gateway API 标准规范，定义 Gateway 与 HTTPRoute，启用 Cilium Envoy HostNetwork 模式高效直通业务流量。
7. **阶段 7：云原生存储集成与拓扑感知**
   - 安装 Alibaba Cloud CSI 驱动与 Snapshot Controller。
   - 创建具备 `WaitForFirstConsumer` 绑定模式的 StorageClass，实现 ESSD 云盘的 AZ 拓扑感知调度，彻底杜绝“计算与存储跨区挂载”异常。
8. **阶段 8：全栈可观测性与 GitOps 交付**
   - 部署 Prometheus、Loki、Grafana Alloy 与 Grafana，构建全链路可观测体系。
   - 对 Alertmanager 进行凭据安全加固，通过 `url_file` 挂载 Secret 隐藏 Webhook 敏感信息。
   - 部署 Argo CD v3.4.5，配置自动化同步流水线，完成从代码提交到云上运行的全自动化闭环。

## 3. 横向运维能力全景图

FullOps 涵盖了现代基础架构与平台工程工程师必备的 10 大核心横向专业技能：

## 4. 面试官视角看点：为什么这个项目具备极高说服力？

在技术面试与技术展示中，千篇一律的简历和流水账式项目往往很难给面试官留下深刻印象。FullOps 在设计之初，就是从**技术面试官与资深架构师的考察角度**来反推架构决策的：

::: info 面试官核心考点对比
| 考察维度 | 普通候选人常表现的状态 | FullOps 展现的专家级认知 |
| :--- | :--- | :--- |
| **架构全局观** | 只懂容器部署或只写业务 Dockerfile，对公网入口、物理子网、VPC 路由和 NAT 一无所知。 | 从物理 VPC、3 个可用区子网规划、双 NLB 分流一直推导到应用网关，展示对公有云全局 IaaS/PaaS 的宏观驾驭力。 |
| **底层核心原理** | 认为 K8s 网络就是 Flannel/Calico，只知道 Service 是 iptables；不知道大规模下的瓶颈。 | 深度掌握 Cilium eBPF 原理，讲解 eBPF 在套接字层与驱动层的转发表拦截，剖析 kube-proxy 替代方案的内核级收益。 |
| **高可用与一致性** | 认为 kubeadm init 后直接并发 join 就可以搭建 HA，遇到 etcd 脑裂和超时一头雾水。 | 深刻理解 Raft 一致性协议与 Quorum 要求，在 Ansible 中采用 `serial: 1` 逐个加入节点，并引入 API NLB 健康检查做前置门禁。 |
| **生产级安全意识** | 为了图省事，给每个 Node 绑公网 IP，凭据直接明文提交 GitHub，对跳板机协议一知半解。 | 坚持**零公网暴露**，设计 Bastion ProxyJump 安全通道与本地 SSH 隧道；严格治理 Webhook 凭据，使用 `url_file` 防止注解与日志泄露。 |
| **成本与商业权衡** | 张口闭口三地五中心、跨云多活，却无法为中小企业提出具备成本可行性的高可用方案。 | 引入 **FinOps 哲学**，以 Spot 抢占式实例打底，通过无状态编排和数据盘生命周期解耦，将高可用系统成本降低 80% 以上。 |
| **工程交付纯洁度** | 写满了几百行的 Makefile 和复杂 Bash 脚本，报错信息被层层包装，难以调试和维护。 | 坚持**原生命令原则**，没有二次封装，没有 wrapper 干扰，输入明确、输出确定、幂等性强，代码干净整洁。 |
:::

通过 FullOps，你展现给面试官的绝非简单的“组件拼装”，而是一个真正具备**架构推导能力、系统排障深度、生产安全底线与商业成本敬畏**的成熟工程师形象。
