# Terraform 3AZ 与双 NLB 架构

在构建高可用、生产级的云原生基础设施时，底层的网络拓扑与安全隔离直接决定了上层 Kubernetes 集群与 DevOps 平台的稳定性上限。本项目（FullOps）基于阿里云，通过 Terraform 实现了跨 3 个可用区（3AZ）、双网络负载均衡（双 NLB）、NAT 集中出网及 7 组细粒度安全组的声明式编排。

整个架构贯彻**“零公网暴露”**与**“职责彻底分离”**两大设计原则，所有计算节点均不挂载公网 IP，外网访问与内网管理分别由专职组件承接。

## 总体网络与拓扑架构

下图展示了 FullOps 在阿里云上的整体架构规划，涵盖跨三可用区子网划分、双 NLB 流量接入、NAT 网关 SNAT 出网通道及跳板机（Bastion）运维路径：

## 三可用区（3AZ）VPC 与 VSwitch 规划

在容灾设计中，单可用区故障（如机房供电、光缆中断）不应导致集群不可用。FullOps 在 Terraform 变量中声明了 Primary、Secondary、Tertiary 三个可用区，并在 `10.0.0.0/16` 专用 VPC 下均匀切分子网。

### 子网规划表

| 可用区标识 | 变量名 | 子网 CIDR | 部署资源与角色分配 |
| :--- | :--- | :--- | :--- |
| **Zone A** | `alicloud_zone_primary` | `10.0.1.0/24` | `control-plane-1`, `worker-1`, `bastion`, `gitlab`, Enhanced NAT 网关, NLB Zone Mapping |
| **Zone B** | `alicloud_zone_secondary` | `10.0.2.0/24` | `control-plane-2`, `worker-2`, NLB Zone Mapping |
| **Zone C** | `alicloud_zone_tertiary` | `10.0.3.0/24` | `control-plane-3`, `worker-3`, `gitlab-runner`, NLB Zone Mapping |

### 编排代码实现

在 `terraform/main.tf` 与 `terraform/network.tf` 中，采用 `for_each` 元参数以完全声明式的方式构建 VPC 与子网：

```hcl
# terraform/main.tf (局部)
locals {
  vpc_cidr = "10.0.0.0/16"
  zones = {
    zone_a = var.alicloud_zone_primary
    zone_b = var.alicloud_zone_secondary
    zone_c = var.alicloud_zone_tertiary
  }
  subnets = {
    zone_a = { zone_id = local.zones.zone_a, cidr = "10.0.1.0/24" }
    zone_b = { zone_id = local.zones.zone_b, cidr = "10.0.2.0/24" }
    zone_c = { zone_id = local.zones.zone_c, cidr = "10.0.3.0/24" }
  }
}

# terraform/network.tf
resource "alicloud_vpc" "main" {
  vpc_name   = "${var.project_name}-vpc"
  cidr_block = local.vpc_cidr
  tags       = merge(local.common_tags, { component = "network" })
}

resource "alicloud_vswitch" "main" {
  for_each = local.subnets

  vswitch_name = "${var.project_name}-vsw-${each.key}"
  vpc_id       = alicloud_vpc.main.id
  cidr_block   = each.value.cidr
  zone_id      = each.value.zone_id
  tags         = merge(local.common_tags, { component = "network-${each.key}" })
}
```

### 为什么控制面与数据面均跨 3AZ 拓扑分布？
1. **etcd 奇数法定节点容灾（Quorum）**：Kubernetes 的状态强依赖 etcd。将 3 台 control-plane 节点分散在 3 个物理隔离的可用区，当任意 1 个可用区因不可抗力彻底断网或宕机时，剩余 2 个节点依然满足 `(3/2) + 1 = 2` 的 Quorum 机制，API Server 与 etcd 无缝保持可写，集群平滑自愈。
2. **K8s 拓扑分布约束（Topology Spread Constraints）**：Worker 节点跨 3AZ 分布后，后续调度器可基于 `topology.kubernetes.io/zone` 将有状态服务（如 PostgreSQL/Loki）及微服务无缝打散，天然实现跨机房多活。

## NAT 网关与 SNAT 集中出网设计

为保障私网安全性，所有 Kubernetes 节点、GitLab Runner 严禁分配公网 IP（`internet_max_bandwidth_out = 0`）。但节点初始化（`apt install`）、容器运行时拉取外部镜像（如 Docker Hub、GitHub Release）必须具备出网能力。

### 架构考量
- 采用阿里云**增强型 NAT 网关（Enhanced NAT Gateway）**，按量付费部署在 Zone A。
- 绑定独立的 100Mbps 弹性公网 IP（`nat-egress`）。
- 通过 `alicloud_snat_entry` 为 VPC 下所有子网（Zone A/B/C）统一配置 SNAT 条目，实现出口 IP 收敛。

```hcl
# terraform/nat.tf
resource "alicloud_nat_gateway" "main" {
  vpc_id           = alicloud_vpc.main.id
  nat_gateway_name = "${var.project_name}-nat-egress"
  payment_type     = "PayAsYouGo"
  vswitch_id       = alicloud_vswitch.main["zone_a"].id
  nat_type         = "Enhanced"

  tags = merge(local.common_tags, { component = "nat-egress" })
}

resource "alicloud_eip_association" "nat_gateway" {
  allocation_id = alicloud_eip_address.main["nat-egress"].id
  instance_id   = alicloud_nat_gateway.main.id
  instance_type = "Nat"
}

resource "alicloud_snat_entry" "private_subnets" {
  for_each = local.subnets

  snat_table_id     = alicloud_nat_gateway.main.snat_table_ids
  source_vswitch_id = alicloud_vswitch.main[each.key].id
  snat_ip           = alicloud_eip_address.main["nat-egress"].ip_address
  snat_entry_name   = "${var.project_name}-snat-${each.key}"

  # 显式依赖：必须等 EIP 关联到 NAT 之后再创建 SNAT 规则，规避并发时因 IP 未就绪而报错
  depends_on = [alicloud_eip_association.nat_gateway]
}
```

> **架构收益**：
> 外部第三方系统（如阿里云 ACR、外部 API）若需配置白名单，运维团队只需提供单个 `nat-egress` EIP 地址，彻底摆脱动态管理多台节点 IP 的混乱局面。

## 双 NLB 架构设计：控制面与业务面彻底解耦

在负载均衡选型上，项目弃用了传统的 SLB（七层 ALB/四层传统型），全量采用阿里云现代化的 **NLB（Network Load Balancer 网络型负载均衡）**。NLB 具备单实例超亿级并发处理能力、微秒级时延以及四层透明穿透特性。

在此基础上，FullOps 采用了**双 NLB 架构**：一个纯私网 NLB，一个多 AZ 公网 NLB。

```
                     +---------------------------------------+
                     |           双 NLB 架构隔离             |
                     +---------------------------------------+
                                        |
                 +----------------------+----------------------+
                 |                                             |
                 v                                             v
     【私网 API NLB】 (Intranet)                   【公网业务 NLB】 (Internet)
  - 实例类型: Intranet                           - 实例类型: Internet (公网)
  - IP 分配: 每个 AZ 自动分配内网 IP             - IP 绑定: 跨 3AZ 分别绑定独立 EIP
  - 监听端口: TCP 6443                           - 监听端口: TCP 80
  - 后端挂载: 3 台 control-plane (6443)          - 后端挂载: 3 台 worker (8080)
  - 健康检查: TCP 6443                           - 健康检查: TCP 8080 (Cilium Gateway)
  - 目标职责: kubeadm HA & controlPlaneEndpoint  - 目标职责: 业务流量入口 (Gateway API)
  - 外部访问: 严禁公网暴露, 仅限 Bastion SSH 隧道 - 外部访问: 公网直接访问
```

### 1. 私网 API NLB 与 kubeadm HA 控制面

#### 设计难点与破局
在无云厂商托管 Master 的自建 Kubernetes（kubeadm）集群中，高可用的死穴在于 `controlPlaneEndpoint` 的选择：
- 若直接绑定第一台 Master IP，Master-1 宕机将导致整个集群无法加入节点或下发指令；
- 若在节点上自建 Keepalived + HAProxy，在公有云 VPC 内常因虚 IP（VIP）无法自由漂移（ARP 广播受限）或跨可用区路由困难而增加复杂度。

#### 解决方案
利用阿里云私网 NLB，挂载全部 3 台 control-plane 节点。NLB 在每个可用区（VSwitch）分配私网 IP，对外统一输出稳定 DNS 域名（如 `fullops-api-nlb.cn-hangzhou.nlb.aliyuncs.com`）。

```hcl
# terraform/nlb.tf (局部)
resource "alicloud_nlb_load_balancer" "api" {
  depends_on         = [alicloud_instance.main, alicloud_resource_manager_service_linked_role.nlb]
  load_balancer_name = "${var.project_name}-api-nlb"
  load_balancer_type = "Network"
  address_type       = "Intranet"
  vpc_id             = alicloud_vpc.main.id
  security_group_ids = [alicloud_security_group.main["api-nlb"].id]

  dynamic "zone_mappings" {
    for_each = local.api_zone_mappings
    content {
      vswitch_id = zone_mappings.value.vswitch_id
      zone_id    = zone_mappings.value.zone_id
    }
  }
}

resource "alicloud_nlb_server_group" "api" {
  server_group_name          = "${var.project_name}-api-sg"
  vpc_id                     = alicloud_vpc.main.id
  server_group_type          = "Instance"
  protocol                   = "TCP"
  scheduler                  = "Wrr"
  preserve_client_ip_enabled = false

  health_check {
    health_check_enabled         = true
    health_check_type            = "TCP"
    health_check_interval        = 5
    healthy_threshold            = 3
    unhealthy_threshold          = 3
    health_check_connect_timeout = 10
  }
}

resource "alicloud_nlb_server_group_server_attachment" "api" {
  for_each = {
    for key, node in local.node_topology : key => node
    if node.role == "control-plane"
  }

  server_group_id = alicloud_nlb_server_group.api.id
  server_id       = alicloud_instance.main[each.key].id
  server_type     = "Ecs"
  port            = 6443
  weight          = 100
}
```

kubeadm 初始化时直接传入该私网 NLB 地址作为 `controlPlaneEndpoint`，由 API NLB 进行四层 TCP 轮询健康分发。当一台 Master 进行滚动升级或物理故障时，NLB 在 15 秒内（5s * 3）自动剔除，保障 API Server 对外调用不中断。

### 2. 公网业务 NLB 与 EIP 跨可用区映射

公网业务 NLB 面向外部终端访问，设计重点在于**多可用区入网容灾**与**与 Cilium Gateway API 的精准对接**：
- 在 3 个可用区各分配 1 个固定公网 EIP（`business-zone_a`、`business-zone_b`、`business-zone_c`），在 `zone_mappings` 中声明映射；
- 监听外部 80 端口，后端服务器组（Server Group）挂载 3 台 worker 节点的 `8080` 端口；
- worker 节点宿主机 8080 端口由集群内部署的 Cilium Gateway 监听。

```hcl
# terraform/nlb.tf (局部)
resource "alicloud_nlb_load_balancer" "business" {
  depends_on         = [alicloud_instance.main, alicloud_resource_manager_service_linked_role.nlb]
  load_balancer_name = "${var.project_name}-business-nlb"
  load_balancer_type = "Network"
  address_type       = "Internet"
  vpc_id             = alicloud_vpc.main.id
  security_group_ids = [alicloud_security_group.main["business-nlb"].id]

  dynamic "zone_mappings" {
    for_each = local.business_zone_mappings
    content {
      vswitch_id    = zone_mappings.value.vswitch_id
      zone_id       = zone_mappings.value.zone_id
      allocation_id = zone_mappings.value.allocation_id
    }
  }
}

resource "alicloud_nlb_server_group_server_attachment" "business" {
  for_each = {
    for key, node in local.node_topology : key => node
    if node.role == "worker"
  }

  server_group_id = alicloud_nlb_server_group.business.id
  server_id       = alicloud_instance.main[each.key].id
  server_type     = "Ecs"
  port            = 8080
  weight          = 100
}
```

## 7 组细粒度安全组策略与内网安全互通

在传统云上运维中，许多团队为了省事采用“Default 安全组内全通”的配置，一旦边缘节点失陷，攻击者即可在整个 VPC 横向渗透。FullOps 实行**最小特权边界（Least Privilege Boundary）**，定义了 7 组专职安全组：

### 7 组安全组职能矩阵

| 安全组标识 | 所属组件 | 暴露对象 | 开放端口与协议 | 设计意图 |
| :--- | :--- | :--- | :--- | :--- |
| `bastion` | 跳板机 ECS | 公网 `0.0.0.0/0` | TCP `22` | 全网唯一对外暴露的 SSH 入口，强口令/证书认证 |
| `gitlab` | GitLab 代码平台 | 公网 `0.0.0.0/0` | TCP `80`, `22` | Web 控制台与代码克隆推送端口 |
| `business-nlb` | 业务网络入口 | 公网 `0.0.0.0/0` | TCP `80` | 面向用户的 HTTP 入口 |
| `api-nlb` | K8s API 负载均衡 | 仅 VPC 内网 `10.0.0.0/16` | TCP `6443` | 阻断公网扫描，仅允许 VPC 内节点与 Bastion 转发访问 |
| `control-plane`| K8s 控制面节点 | 仅限 VPC 互信与 Bastion | 6443, 2379-2380 (etcd), 10250 (kubelet), 10257, 10259, 4240, 4244, 8472 (VXLAN) | 仅对 VPC 网段开放 Kubernetes 组件互通 |
| `worker` | K8s 数据面节点 | 仅限 VPC 互信与 NLB | 10250 (kubelet), 4240, 4244, 8472 (VXLAN), **8080** | 业务容器承载环境，8080 专供 business-nlb 转发 |
| `gitlab-runner`| 独立 CI 运行器 | **零公网入站** (仅出网) | 出网全通, 入网仅接收 Bastion 的 22 端口 | 无需任何业务入站端口，主动向 GitLab 轮询任务 |

### 安全组跨组互通与零信任实践

最能体现架构安全水平的是**基于安全组 ID（`source_security_group_id`）的定向赋权**，而非盲目放开网段：

```hcl
# terraform/network.tf (局部)

# 1. 节点 22 端口只接收来自 bastion 安全组的连接，阻断私网横向跨组访问
resource "alicloud_security_group_rule" "private_ssh" {
  for_each = toset(["control-plane", "worker", "gitlab-runner"])

  type                     = "ingress"
  ip_protocol              = "tcp"
  port_range               = "22/22"
  security_group_id        = alicloud_security_group.main[each.key].id
  source_security_group_id = alicloud_security_group.main["bastion"].id
  nic_type                 = "intranet"
  policy                   = "accept"
  priority                 = 1
  description              = "Bastion to private ECS SSH"
}

# 2. worker 节点的 8080 端口只接收来自 business-nlb 安全组的转发
resource "alicloud_security_group_rule" "business_gateway" {
  for_each = toset(["worker"])

  type                     = "ingress"
  ip_protocol              = "tcp"
  port_range               = "8080/8080"
  security_group_id        = alicloud_security_group.main[each.key].id
  source_security_group_id = alicloud_security_group.main["business-nlb"].id
  nic_type                 = "intranet"
  policy                   = "accept"
  priority                 = 1
  description              = "Business NLB to Cilium Gateway"
}
```

即使某台 worker 节点上的业务容器意外遭到 RCE 漏洞渗透，由于其安全组在四层网络上根本没有放行对其他 worker 或 Runner 的 22 端口访问，攻击者亦无法在内网通过 SSH 横向扩散。

## 算力成本优化与云原生 RAM 鉴权

在计算节点配置上，基础设施深度结合了成本优化策略与原生安全权限：

1. **抢占式实例（Spot Instance）高性价比实践**：
   - 全量 Kubernetes 控制面和工作面实例均配置 `spot_strategy = "SpotWithPriceLimit"`，并设定严格的价格保护上限（`spot_price_limit`）。
   - 系统盘选用高效经济的 `cloud_essd_entry`，结合 3AZ 多节点冗余，在大幅压降云端账单（单月支出压降 70% 以上）的同时保持集群高韧性。
2. **免 AccessKey 凭据注入的 ECS RAM 角色（`terraform/ram.tf`）**：
   - 彻底告别在节点中以环境变量明文写入 `ALICLOUD_ACCESS_KEY` 的高风险做法。
   - 使用 Terraform 创建专职 RAM 角色 `fullops-csi-role`，授予 Alibaba Cloud CSI 驱动生命周期管理策略（云盘 Attach/Detach/Create/Resize 等操作）。
   - 通过 `alicloud_ecs_ram_role_attachment` 将角色直接绑定至全部 ECS 实例。Kubernetes CSI 组件在 Pod 内通过底层元数据服务（Instance Metadata Service 100.100.100.200）获取短期 STS 凭据，实现完全声明式的云凭据合规。

## 架构总结

通过 Terraform 的全量代码化交付，FullOps 在阿里云上实现了：
- **3AZ 跨机房容灾**：网络、计算、负载均衡全链路多活；
- **控制面与数据面解耦**：内网 API NLB 提供永续的 kubeadm 访问端点，公网 NLB 提供弹性业务入口；
- **最小化攻击面**：零公网 IP 计算节点、NAT 统一出网、Bastion 单点运维、7 组安全组严格按角色白名单联动。

这套基础设施为后序 Ansible 自动化配置、Kubernetes 高可用部署与 GitOps 流水线落地奠定了稳固坚实的基石。
