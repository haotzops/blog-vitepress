# 设计细节总览

> 现代基础架构工程的核心原则：分层清晰、状态隔离、原生命令与安全收敛。

在构建企业级基础设施时，最忌讳的是“为了自动化而自动化”，最终写出一堆耦合严重、不可维护、难以测试的代码。FullOps 在设计之初便确立了四大不可动摇的顶层设计原则：**架构分层原则、状态隔离原则、原生命令原则、安全收敛原则**。

## 1. 架构分层原则（Layered Architecture）

FullOps 将整个复杂的基础架构体系解构为清晰的 6 个层次（L0 ~ L5）。上层严格依赖下层提供的能力与元数据，下层对上层的业务逻辑保持完全透明，禁止跨层反向依赖：

### 各层级职责划分
- **L0 - 云原生基础设施（IaaS）**：通过 Terraform 声明式定义物理拓扑。负责多可用区 VPC、安全组防火墙、弹性公网 IP、NAT 网关、两套负载均衡器（私网 API NLB 与公网业务 NLB）以及 RAM 权限角色。
- **L1 - 动态配置桥接（IaC ↔ Config）**：消灭人肉复制。Terraform 在创建完云资源后，以结构化声明方式直接渲染出 Ansible Inventory（`hosts.yml`），自动打通开发机到私网节点的 Bastion ProxyJump 跳板参数。
- **L2 - 集群编排核心（K8s Runtime）**：在纯私网环境中，通过 Containerd 2.2 构建容器运行时，利用 kubeadm 原生指令以 `serial: 1` 串行模式初始化跨 3 AZ 的 Stacked etcd 高可用控制面。
- **L3 - 平台网络与存储（CNI & CSI）**：剔除陈旧的 `kube-proxy`，部署 Cilium eBPF 作为纯血内核网络插件，提供全套高性能 Service 转发与 Gateway API 流量入口；挂载阿里云 CSI 驱动支持 ESSD 云盘拓扑感知调度。
- **L4 - 持续交付中枢（DevOps）**：通过系统原生服务搭建极狐 GitLab 与 Runner，实现无人工交互的 Token 自动化自举；部署 Argo CD 建立 GitOps 声明式交付管道。
- **L5 - 观测治理层（Observability）**：统一采集指标（Prometheus）、日志（Loki）、流转数据（Alloy），并通过 Grafana 展示综合拓扑；加固 Alertmanager 告警路由凭据。

## 2. 状态隔离原则（State Isolation）

在现代基础架构中，**状态管理（State Management）是系统稳定性的生命线**。很多项目之所以容易陷入“无法 Apply”、“State 锁死”或“误删生产数据”，根本原因在于把不同生命周期的状态混在一起。

FullOps 实行三维状态完全隔离：

### 1. Terraform State 不侵入 Kubernetes 内部资源
- **反面教材**：很多工程师喜欢使用 Terraform 的 `kubernetes` 或 `helm` Provider 在 `terraform apply` 中直接安装各种微服务和 Pod。一旦集群网络抖动或 API NLB 临时不可达，`terraform plan` 将会因频繁探测 K8s API 而卡死数十分钟，甚至导致整个云资源 State 崩溃。
- **FullOps 实践**：Terraform 仅管理到 ECS 实例、云盘和负载均衡级别；Kubernetes 内部的 CNI、CSI、Gateway 及工作负载完全交由原生的 Ansible Playbook、Kustomize 与 Argo CD 管理。两者边界分明，互相独立演进。

### 2. 计算实例生命周期与数据卷生命周期解耦
- 集群中的 ECS 算力节点被视为**无状态的牲畜（Cattle）**，而非精心呵护的宠物（Pets）。
- 关键持久化数据（如 Alertmanager 的 silences 去重状态、GitLab 仓库数据）通过 Alibaba Cloud CSI 驱动挂载至独立的 ESSD 云盘，并配置 `persistentVolumeReclaimPolicy: Retain`。当抢占式 ECS 节点被云厂商回收并重建时，原数据盘依然完好无损，新节点上线后通过 CSI 自动重新挂载，实现数据零丢失。

## 3. 原生命令原则（Native CLI Philosophy）

FullOps 在代码仓库设计上坚决贯彻**原生命令原则（Native CLI）**，严禁引入所谓“简化操作”的 Makefile 套壳或多层 Bash 封装脚本。

::: warning 为什么我们坚决抵制 Wrapper 套壳？
在日常面试与实际生产运维中，很多新人喜欢在根目录写一个巨大的 `Makefile` 或 `deploy.sh`，比如 `make step-1`、`./run.sh --deploy-k8s`。表面上看降低了调用成本，但在生产级工程中却带来了极大的隐患：
1. **吞没错误细节**：Wrapper 脚本通常通过管道或者临时子进程执行底层命令，遇到非零退出码时往往无法给出准确的调用栈，导致工程师无法第一时间判断是网络超时还是权限缺失。
2. **破坏原生工具的幂等性与传参能力**：Terraform 和 Ansible 拥有极其强大的原生参数（如 `-target`、`-step`、`-check`、`--limit` 等）。通过自定义脚本包装会完全剥夺使用这些原生参数的灵活性。
3. **增加无谓的认知负荷**：新接手的团队成员需要先花时间读懂你自创的 Shell 语法规则，打破了行业通用的标准交付认知。
:::

### FullOps 的纯粹命令行调用链
FullOps 的每一项操作均直面工业级标准 CLI，输入参数清晰透明，日志实时流式输出：

```bash
# 1. 基础设施声明式编排
terraform -chdir=terraform init
terraform -chdir=terraform plan
terraform -chdir=terraform apply

# 2. 操作系统与中间件原生自动化
ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook ansible/playbooks/gitlab.yml
ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook ansible/playbooks/cluster-nodes.yml
ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook ansible/playbooks/cluster-cni.yml
ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook ansible/playbooks/monitoring.yml
```

每一条命令都是确定性的，每一个步骤失败都可以直接在当前步骤重试，天然具备最高等级的可调试性与工程洁净度。

## 4. 安全收敛原则（Security Convergence）

安全不是后期缝缝补补的“外挂插件”，而是必须深度固化在底座中的设计约束。FullOps 践行了严苛的安全收敛策略：

1. **绝对零公网裸露（Zero Public Exposure）**：
   - 3 台 Control-Plane 与 3 台 Worker 节点分配在私有子网，入向安全组完全阻断来自互联网的连接，公网流量只能流经具备弹性 IP 的 Bastion 跳板机和业务 NLB。
2. **Kubernetes API 访问安全闭环**：
   - 避免将 kube-apiserver 的 6443 端口暴露在公网。开发人员通过本地端口转发建立加密 SSH 隧道：
     ```bash
     ssh -i /path/to/key -N -L 127.0.0.1:16443:<api-nlb-dns>:6443 ubuntu@<bastion-ip>
     ```
   - 结合开发机专用的 `kubeconfig`，使用 `tls-server-name` 保证 TLS 双向验证与证书 CN 校验完全通过，兼顾极致安全与本地极速调试体验。
3. **RAM 角色与无密身份认证**：
   - ECS 实例在创建时直接绑定阿里云 RAM 角色，CSI 驱动直接通过元数据服务（Instance Metadata Service, IMDS）换取短期临时令牌，无需在任何服务器或配置文件中保存长效 AccessKey/SecretKey。
4. **监控告警敏感信息防护**：
   - 杜绝在 ConfigMap 中保存带 Token 的 Webhook 地址。利用 Alertmanager `url_file` 特性将敏感路径指向从 Secret 挂载的文件，保证 `kubectl describe`、日志输出及 Git 提交物绝对干净。
