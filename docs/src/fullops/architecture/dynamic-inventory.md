# 动态生成 Ansible Inventory

在自动化平台建设中，**基础设施即代码（IaC）工具（如 Terraform）**与**配置管理/应用编排工具（如 Ansible）**的衔接，往往是整个自动化工程中最脆弱的一环。

基础设施创建后，节点的私网 IP、公网 EIP、负载均衡 DNS 域名、跨可用区映射等信息如何精准、自动且安全地传递给 Ansible，直接决定了运维管道是“真正的一键式闭环”还是“充斥手工粘贴的伪自动化”。

本文深入剖析 FullOps 如何利用 Terraform 原生函数 `yamlencode` 搭配 `local_file` 资源，实现零外部胶水脚本、零硬编码、安全可审计的动态 Ansible Inventory 生成机制。

## IaC 衔接痛点与业界方案对比

在处理“从 Terraform 供给资源到 Ansible 部署配置”的过程中，业界常见的衔接方案各有利弊：

| 方案模式 | 典型实现机制 | 存在痛点与隐患 |
| :--- | :--- | :--- |
| **手工编辑静态清单** | 运行完 `terraform apply` 后，人工复制 IP 地址到 `hosts.ini` 或 `hosts.yml` | 效率极低；极易漏改错改；在抢占式实例（Spot）随时被回收替换的场景下完全不可用。 |
| **外部脚本胶水层** | 编写 Bash / Python 脚本解析 `terraform output -json`，重写清单文件 | 增加额外的环境依赖（Python SDK、jq 等）；跨平台兼容性差；CI/CD 流水线中多了一步脆弱的中间脚本维护。 |
| **云厂商动态插件** | 使用 `community.general.alicloud` 动态 inventory 插件在运行时查询 API | **凭据负担重**：Ansible 执行机必须额外挂载高权限 RAM AccessKey；<br>**网络时延大**：每次执行 playbook 都要通过网络遍历全量云资源；<br>**语义断层**：很难将 Terraform 计算出的复合上下文（如私网 NLB DNS、多 AZ 映射、ACR 地址）直接封装进主机变量。 |
| **Terraform 原生 `yamlencode` (FullOps 方案)** | Terraform 在资源收敛阶段原子化生成 `hosts.yml` | **零外部依赖**；严格遵循 Terraform 依赖拓扑图；自动计算 ProxyCommand 与拓扑；权限严格受控（`0600`）。 |

FullOps 摒弃了外部胶水代码，直接将 Inventory 清单视为 Terraform 基础设施生命周期的一部分：**只要 `terraform apply` 成功，Ansible 可直接消费的完整生产级清单即刻就绪。**

## 机制解析：`local_file` 与 `yamlencode` 原生声明

在 `terraform/inventory.tf` 中，核心驱动是一个 `local_file` 资源：

```hcl
# terraform/inventory.tf
resource "local_file" "ansible_inventory" {
  filename        = "${path.module}/../ansible/inventories/production/hosts.yml"
  file_permission = "0600"
  content = yamlencode({
    all = {
      hosts = {
        localhost = { ansible_connection = "local" }
      }
      vars = {
        # 运行时变量注入
        ...
      }
      children = {
        # 分组与代理命令构建
        ...
      }
    }
  })
}
```

### 关键设计优势
1. **原子性生命周期绑定**：`local_file` 的生命周期与 ECS、NLB、EIP 完全同步。执行 `terraform apply` 自动刷新，执行 `terraform destroy` 自动清理（或保留本地上下文）。
2. **严苛的文件权限管理（`file_permission = "0600"`）**：动态生成的 `hosts.yml` 包含了集群内网 IP 矩阵与跳板机访问指令。Terraform 原生将文件权限约束为当前用户只读写（`rw-------`），避免共享服务器上的其他非特权进程窥探拓扑。
3. **原生数据类型映射**：HCL 的 Map、List、String 通过 `yamlencode` 原生转换，无需担心字符串转义、YAML 缩进破坏等常见语法解析 Bug。

## 深入剖析 `hosts.yml` 数据结构

通过 `yamlencode`，Terraform 不仅输出了常规的主机 IP，更向下游注入了一套完整的**全局运行时元数据体系（Runtime Metadata）**与**分层主机组（Hierarchical Groups）**。

### 1. 全局运行时变量注入：`fullops_runtime`

在 `all.vars` 中定义了一个集中的上下文对象 `fullops_runtime`，将所有跨组件共享的架构信息结构化沉淀：

```hcl
# terraform/inventory.tf (局部)
vars = {
  ansible_user                 = "ubuntu"
  ansible_ssh_private_key_file = pathexpand(var.ssh_private_key_path)
  alicloud_region              = var.alicloud_region
  fullops_runtime = {
    endpoints = {
      api_nlb      = { dns_name = alicloud_nlb_load_balancer.api.dns_name }
      business_nlb = { dns_name = alicloud_nlb_load_balancer.business.dns_name }
    }
    acr = {
      registry  = var.acr_registry
      namespace = var.acr_namespace
    }
    gitlab = {
      hostname   = alicloud_instance.gitlab_services["gitlab"].host_name
      private_ip = alicloud_instance.gitlab_services["gitlab"].private_ip
      public_ip  = alicloud_eip_address.main["gitlab"].ip_address
    }
    gitlab_runner = {
      hostname   = alicloud_instance.gitlab_services["gitlab-runner"].host_name
      private_ip = alicloud_instance.gitlab_services["gitlab-runner"].private_ip
    }
    bastion = {
      hostname   = alicloud_instance.bastion.host_name
      private_ip = alicloud_instance.bastion.private_ip
      public_ip  = alicloud_eip_address.main["bastion"].ip_address
    }
    business_nlb = {
      public_ips = {
        for zone in keys(local.business_zone_mappings) : zone => local.business_nlb_zone_map[local.zones[zone]].public_ipv4_address
      }
    }
    api_tunnel_port = 16443
  }
}
```

#### 这些变量如何赋能下游 Playbook？
- **Kubeadm 初始化**：Ansible 不需要硬编码 API Server 地址，直接读取 `fullops_runtime.endpoints.api_nlb.dns_name` 作为初始化端点；
- **镜像预热与同步**：`mirror-images.yml` 与 `acr-pull-secret` 角色直接引用 `fullops_runtime.acr.registry` 和 `namespace`，确保推拉镜像统一收敛至私有云仓库；
- **GitLab 远程仓库绑定**：部署机推送代码时，直接通过 `fullops_runtime.gitlab.public_ip` 拼接 SSH 地址，免除人工查询步骤。

### 2. 动态主机组与父子组聚合（Groups Hierarchy）

利用 HCL 的 `for ... in ... if` 表达式，从 `local.node_topology` 中动态过滤角色，分发至目标组：

```hcl
# terraform/inventory.tf (局部)
children = {
  control_plane = {
    hosts = {
      for key, node in local.node_topology : node.hostname => {
        ansible_host            = node.private_ip
        ansible_ssh_common_args = "..."
      } if node.role == "control-plane"
    }
  }
  workers = {
    hosts = {
      for key, node in local.node_topology : node.hostname => {
        ansible_host            = node.private_ip
        ansible_ssh_common_args = "..."
      } if node.role == "worker"
    }
  }
  gitlab = {
    hosts = {
      (alicloud_instance.gitlab_services["gitlab"].host_name) = {
        ansible_host = alicloud_eip_address.main["gitlab"].ip_address
      }
    }
  }
  gitlab_runner = {
    hosts = {
      (alicloud_instance.gitlab_services["gitlab-runner"].host_name) = {
        ansible_host            = alicloud_instance.gitlab_services["gitlab-runner"].private_ip
        ansible_ssh_common_args = "..."
      }
    }
  }
  k8s_cluster = {
    children = {
      control_plane = {}
      workers       = {}
    }
  }
}
```

通过定义 `k8s_cluster` 父组，Ansible 可以一次性对 6 台集群节点执行公共初始化（安装 containerd、配置内核参数、关闭 swap 等），随后分别针对 `control_plane` 和 `workers` 组执行定制化的控制面初始化或节点加入操作。

## Bastion ProxyJump 命令自动化组装

由于所有私网节点均未绑定公网 IP，Ansible 控制机无法通过公网直连节点私网 IP（`10.0.x.x`）。通信必须穿透 Zone A 的 Bastion 跳板机。

### 核心实现代码

在 `inventory.tf` 中，Terraform 为每个私网主机（`control-plane`, `worker`, `gitlab-runner`）动态装配了一段专属的 `ansible_ssh_common_args`：

```hcl
ansible_ssh_common_args = "-o ProxyCommand='ssh -o IdentityAgent=none -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -i ${pathexpand(var.ssh_private_key_path)} -W %h:%p ubuntu@${alicloud_eip_address.main["bastion"].ip_address}'"
```

### 深度参数剖析：为什么如此配置？

1. **`-W %h:%p` 管道模式**：
   - OpenSSH 标准的 `stdio` 端口转发机制。告诉跳板机上的 SSH 进程，将标准输入输出无感知转发到目标主机 `%h`（由 `ansible_host` 动态解析出的私网 IP）的端口 `%p`（22）。
   - 相比旧式的 `nc %h %p`（netcat），完全不需要跳板机额外安装任何网络工具，原生 OpenSSH 即可高效转发。
2. **`-o IdentityAgent=none` 强制隔离本地 Agent**：
   - 生产环境中运维人员本地可能常驻 `ssh-agent` 或 1Password 等密钥管理程序，其中缓存了大量的公司密钥。
   - 当 SSH 尝试连接时，默认会轮流尝试 Agent 中加载的全部 Key。一旦超过 SSH 服务端的 `MaxAuthTries`（默认通常为 6），连接将在尝试目标 Key 之前直接被拒。显式设置 `IdentityAgent=none` 可彻底旁路 Agent，仅使用 `-i` 指定的专用证书。
3. **`-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null` 解决抢占式重建痛点**：
   - 项目全量采用抢占式实例（Spot Instance）。当节点因价格被回收重新拉起后，虽然私网 IP 保留或重新分配，但新实例的 SSH Host Key 必然发生改变。
   - 若开启指纹验证，Ansible 执行将立即报错 `WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! Host key verification failed.`。
   - 将指纹记录抛弃至 `/dev/null`，使得实例销毁重建后，Ansible 的部署流水线依然平滑连通，无需人工清理 `~/.ssh/known_hosts`。
4. **`pathexpand(var.ssh_private_key_path)` 路径自适应**：
   - 允许用户在 `terraform.tfvars` 中输入形如 `~/.ssh/id_ed25519` 的波浪号缩写，Terraform 原生将其展开为系统的绝对路径，防止 Ansible 子进程因环境变量不同而产生文件找不到错误。

## 终态生成的 `hosts.yml` 示例

当 `terraform apply` 完毕后，在 `ansible/inventories/production/hosts.yml` 自动生成的最终文件呈现如下优雅的结构：

```yaml
all:
  children:
    control_plane:
      hosts:
        fullops-cp-1:
          ansible_host: 10.0.1.11
          ansible_ssh_common_args: -o ProxyCommand='ssh -o IdentityAgent=none -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -i /Users/zen1th/.ssh/fullops -W %h:%p ubuntu@47.96.x.x'
        fullops-cp-2:
          ansible_host: 10.0.2.12
          ansible_ssh_common_args: -o ProxyCommand='ssh -o IdentityAgent=none -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -i /Users/zen1th/.ssh/fullops -W %h:%p ubuntu@47.96.x.x'
        fullops-cp-3:
          ansible_host: 10.0.3.13
          ansible_ssh_common_args: -o ProxyCommand='ssh -o IdentityAgent=none -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -i /Users/zen1th/.ssh/fullops -W %h:%p ubuntu@47.96.x.x'
    workers:
      hosts:
        fullops-worker-1:
          ansible_host: 10.0.1.21
          ansible_ssh_common_args: -o ProxyCommand='ssh -o IdentityAgent=none -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -i /Users/zen1th/.ssh/fullops -W %h:%p ubuntu@47.96.x.x'
        fullops-worker-2:
          ansible_host: 10.0.2.22
          ansible_ssh_common_args: -o ProxyCommand='ssh -o IdentityAgent=none -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -i /Users/zen1th/.ssh/fullops -W %h:%p ubuntu@47.96.x.x'
        fullops-worker-3:
          ansible_host: 10.0.3.23
          ansible_ssh_common_args: -o ProxyCommand='ssh -o IdentityAgent=none -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -i /Users/zen1th/.ssh/fullops -W %h:%p ubuntu@47.96.x.x'
    gitlab:
      hosts:
        fullops-gitlab:
          ansible_host: 121.40.x.x
    gitlab_runner:
      hosts:
        fullops-gitlab-runner:
          ansible_host: 10.0.3.202
          ansible_ssh_common_args: -o ProxyCommand='ssh -o IdentityAgent=none -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -i /Users/zen1th/.ssh/fullops -W %h:%p ubuntu@47.96.x.x'
    k8s_cluster:
      children:
        control_plane: {}
        workers: {}
  hosts:
    localhost:
      ansible_connection: local
  vars:
    ansible_ssh_private_key_file: /Users/zen1th/.ssh/fullops
    ansible_user: ubuntu
    fullops_runtime:
      acr:
        namespace: fullops
        registry: registry.cn-hangzhou.aliyuncs.com
      api_tunnel_port: 16443
      bastion:
        hostname: fullops-bastion
        private_ip: 10.0.1.200
        public_ip: 47.96.x.x
      business_nlb:
        dns_name: nlb-xxxx.cn-hangzhou.nlb.aliyuncs.com
        public_ips:
          zone_a: 47.96.y.1
          zone_b: 47.96.y.2
          zone_c: 47.96.y.3
      endpoints:
        api_nlb:
          dns_name: nlb-yyyy.cn-hangzhou.nlb.aliyuncs.com
        business_nlb:
          dns_name: nlb-xxxx.cn-hangzhou.nlb.aliyuncs.com
      gitlab:
        hostname: fullops-gitlab
        private_ip: 10.0.1.201
        public_ip: 121.40.x.x
      gitlab_runner:
        hostname: fullops-gitlab-runner
        private_ip: 10.0.3.202
```

## 零硬编码与安全实践总结

1. **凭据分级解耦**：
   - 阿里云 AK/SK 仅通过环境变量由 Terraform 加载；
   - 镜像仓库密码、Grafana 密码等敏感信息存放在不提交的 `vars.yml`；
   - 生成的 `hosts.yml` 仅包含网络拓扑与主机元数据，不携带任何敏感凭据。
2. **无缝执行体验**：
   运维人员在终端只需要简单两步：
   ```bash
   terraform -chdir=terraform apply -auto-approve
   ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook ansible/playbooks/bootstrap.yml
   ```
   没有任何 IP 的二次提取与配置文件传递，自动化流程如同流水般浑然一体。
