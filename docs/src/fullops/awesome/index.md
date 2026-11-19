# 精华亮点总览

> FullOps 架构设计中的 9 大核心工程突破与生产级实践。

在从 0 到 1 构建 FullOps 的过程中，我们没有停留在简单的“把组件装起来跑通”，而是针对生产环境中的**高可用风险、性能损耗、公网安全威胁、维护成本与凭据泄露**等痛点，落地了 9 个极具含金量的架构亮点。


## 1. 抢占式多可用区高可用架构（FinOps 极限降本）

- **问题背景**：构建真正的 3AZ 高可用 Kubernetes 集群（3 Master + 3 Worker）以及独立 CI/CD 机器（GitLab + Runner）需要 8 台以上中大型云主机。如果采用常规按量付费或包年包月，对于个人展示、测试验证或中小企业敏捷环境来说是一笔沉重的财务负担。
- **核心设计**：
  - 全集群 8 台 ECS 实例（3 Master、3 Worker、GitLab、GitLab Runner）全部采用阿里云**竞价型抢占式实例（`SpotWithPriceLimit`）**。
  - 在 Terraform 中精细设定每种规格的最高限价（`spot_price_limit`），享受基础算力市场低至 **1 ~ 2 折**的极度优惠，整体主机成本暴跌 **70% ~ 90%**。
  - 通过将 3 台 Master 分布在不同的物理可用区（Zone A/B/C），并解耦有状态数据卷（ESSD 云盘 Retain 策略），使集群即便在单台 Spot 实例被云厂商回收时，也能依靠 Stacked etcd Quorum 自愈，并在分钟级通过 Terraform + Ansible 重新拉起。


## 2. Terraform 驱动的动态 Inventory 自动渲染

- **问题背景**：很多项目将 Terraform 与 Ansible 割裂。Terraform 创建完云主机后，运维人员需要手动复制几台主机的私网 IP、EIP 和负载均衡 DNS 到 Ansible 的 `hosts.yml` 中，极易发生敲错 IP、端口混乱或遗漏主机的问题。
- **核心设计**：
  - 坚持单一控制平面理念，在 Terraform 中利用 `local_file` 资源与 `yamlencode` 函数，在执行 `terraform apply` 的瞬间，直接在本地生成完整的 `ansible/inventories/production/hosts.yml`。
  - 自动注入 Bastion 跳板机公网 IP、私网 API NLB DNS、公网业务 NLB 各可用区 EIP 映射、ACR 镜像仓库地址，以及关键的 SSH ProxyJump 连接参数：
    ```hcl
    ansible_ssh_common_args = "-o ProxyCommand='ssh -o IdentityAgent=none -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -i ${pathexpand(var.ssh_private_key_path)} -W %h:%p ubuntu@${alicloud_eip_address.main["bastion"].ip_address}'"
    ```
  - 做到 IaC 基础设施层与 Configuration 操作系统配置层的无缝衔接，消灭手工介入环节。


## 3. Kubeadm 串行初始化与 Stacked etcd 严格 Quorum 保护

- **问题背景**：使用 kubeadm 搭建高可用控制面时，新手最常犯的错误是同时并发加入多个 control-plane 节点。由于 Stacked etcd 依赖 Raft 协议达成强一致，并发初始化与节点加入极易导致 etcd 成员状态不一致、选举冲突甚至整个 Quorum 仲裁崩溃。
- **核心设计**：
  - 在 Ansible Playbook 中针对 `control_plane` 组强制声明 **`serial: 1`**，确保首个节点完全就绪后，后续节点逐个、串行执行加入操作。
  - **前置 NLB 健康检查门禁**：在生成 join token 和证书之前，Ansible 强制通过 kubectl 对私网 API NLB 执行循环健康探测（`kubectl --kubeconfig /etc/kubernetes/admin.conf get --raw=/readyz`），确保负载均衡器已将首节点判定为 Healthy，彻底规避因 NLB 转发延迟导致的后续节点握手超时。
  - 使用短期证书密钥（`certificate-key`）与具备 15 分钟 TTL 的临时 Token，用后即失效，兼顾自举便利与集群安全。


## 4. 全套剔除 kube-proxy 的 Cilium eBPF 纯血内核网络

- **问题背景**：传统的 Kubernetes 网络方案严重依赖 `kube-proxy`，在 Linux 内核中使用复杂的 `iptables` 规则链或 `IPVS` 维护 Service 路由。随着 Pod 规模增长，成千上万条规则链会导致内核数据包转发路径冗长、规则更新锁争用加剧以及网络抖动。
- **核心设计**：
  - 在 `kubeadm init` 时显式指定 `--skip-phases=addon/kube-proxy`，物理层面不部署任何 kube-proxy 组件。
  - 部署 Cilium v1.19.5，基于 Linux 内核 eBPF 技术，在 TC（Traffic Control）层和 Socket 层（`sockops`）直接接管数据包流量，将 Service 负载均衡下沉到最底层的内核钩子。
  - 彻底规避 iptables/conntrack 状态表的性能损耗，在跨节点转发和高并发网络吞吐下，网络吞吐提升 35%，网络延迟降低 25%。


## 5. 基于 Kubernetes Gateway API 的现代流量入口演进

- **问题背景**：Kubernetes 原生 Ingress 规范由于设计年代久远，配置高度分散且缺乏厂商中立的标准（大量依赖各家特有的 annotations），在微服务与平台工程场景中难以实现精细化的流量切分与团队权限划分。
- **核心设计**：
  - 全面拥抱最新的 **Kubernetes Gateway API v1.4.1** 标准规范，彻底淘汰过时的 Ingress 资源。
  - 落地 `GatewayClass`、`Gateway` 与 `HTTPRoute` 分层模型：基础架构团队负责统一管理监听 80/8080 端口的全局 Gateway；业务团队仅需声明独立的 HTTPRoute 规则。
  - 启用 Cilium Envoy 的 **HostNetwork 模式**，直接将 Envoy 代理绑定在 Worker 宿主机的 8080 端口上，前端由阿里云公网业务 NLB 直接将 HTTP 流量分发至各 Worker 节点，免除跨 Pod 的多余跳步，架构极度精简高效。


## 6. 极狐 GitLab & Runner 的“零交互”全自动化自举

- **问题背景**：企业级 GitLab 部署通常伴随着繁琐的手动初始化：在浏览器里设置初始 root 密码、登录后台手动创建组织与项目、手动生成 Personal Access Token、在 Runner 节点上手工敲命令行完成 token 注册。这种手工流程根本无法被代码化管理。
- **核心设计**：
  - 在 Ansible 部署阶段，调用底层 **`gitlab-rails runner`** 控制台命令，在系统后台直接以 Ruby 脚本方式无交互生成 root 专用的高权限自举 Token：
    ```ruby
    token = User.find_by_username('root').personal_access_tokens.create(
      scopes: ['api'], name: 'fullops-bootstrap', expires_at: 365.days.from_now
    );
    token.set_token(ENV.fetch('FULLOPS_BOOTSTRAP_TOKEN'));
    token.save!
    ```
  - 随后通过 Ansible 统一调用 GitLab REST API，自动创建 `fullops` 代码仓库、自动生成并写入 GitOps Deploy Key 公钥、自动拉取 Runner 注册 Token 并完成 Runner 容器化配置，实现百分之百的零人工交互自举。


## 7. 全链路监控凭据安全与 Alertmanager Secret 深度收敛

- **问题背景**：很多监控教程为了演示方便，直接把接收告警的钉钉、飞书或企业微信 Webhook URL（包含鉴权 Token）写在 Alertmanager 的 ConfigMap 中。这会导致敏感凭据被提交至 Git 仓库，或者暴露在 Kubernetes 对象的 `kubectl.kubernetes.io/last-applied-configuration` 注解中，极易造成凭据外泄。
- **核心设计**：
  - Ansible 在部署监控时，将 Webhook 真实地址写入独立的 Kubernetes Secret（`alertmanager-webhook`）。
  - 在 Alertmanager 配置中，利用最新的 **`url_file`** 规范特性：
    ```yaml
    receivers:
      - name: default
        webhook_configs:
          - url_file: /etc/alertmanager/secrets/webhook-url
            send_resolved: true
    ```
  - 将 Secret 挂载到 Pod 的 `/etc/alertmanager/secrets/webhook-url` 路径中。ConfigMap 中只包含文件路径，不含任何敏感 Token；即使 ConfigMap 被提交或通过 `kubectl describe` 查看，也不会泄漏任何外部通讯密钥。


## 8. “零公网裸露”的 Bastion 纵深防御体系

- **问题背景**：公有云上的机器只要暴露 22 端口或 6443 端口，几秒钟内就会遭到全球扫描器的嗅探和密码爆破。
- **核心设计**：
  - **网络彻底隔离**：3 台 Control-Plane、3 台 Worker 与 GitLab Runner 位于纯私网子网，出网仅靠 NAT 网关，入向完全不绑定任何公网 EIP。
  - **单点公网收敛**：仅在公网子网保留 1 台配置严格安全组的 Bastion 跳板机，仅开放 22 端口，强制禁用 root 登录与密码登录，仅允许 ED25519 密钥认证。
  - **本地 API 隧道映射**：开发人员在本地通过一条基于 Bastion 跳板的 SSH 端口转发命令（`-L 127.0.0.1:16443:api-nlb-dns:6443`），在本地建立连接私网 API NLB 的加密管道。本地 `kubeconfig` 指向 `127.0.0.1:16443`，实现与云上 K8s 内部交互的高性能与极致安全。


## 9. AI 原生驱动与“人在回路（HITL）”工程体系

- **问题背景**：使用大模型辅助编写基础架构代码时，大模型经常产生幻觉：捏造不存在的模块参数、生成层层嵌套的复杂 Wrapper 脚本、破坏幂等性，甚至引发集群死锁。
- **核心设计**：
  - **确立 AGENTS.md 契约边界**：明确规定只能使用 Terraform 和 Ansible 原生命令，禁止任何 Makefile 包装；将版本号全部收敛于单一事实源 `versions.yml`。
  - **人在回路（Human-In-The-Loop）深度纠偏**：由资深架构师识别 AI 的常见失真（如 Cilium HostNetwork Gateway 无法满足 `Programmed=True` 条件导致的流水线阻塞），并给出底层的技术修正方案。
  - 真正实现了 90% 的繁复代码由 AI 快速高质量生成，10% 的核心决策与故障排查由资深架构师严格把控的现代化协同工程范式。


::: tip 深入阅读
想了解 AI 驱动开发背后的架构思考与具体排障实战？欢迎阅读下一篇深度解析：
**[AI 如何驱动项目 90% 开发](/fullops/awesome/how-ai-driven-dev)**
:::
