# 零公网暴露与 Bastion 纵深防御：云原生堡垒机加固实践

在传统运维体系中，为了方便排查问题，很多团队往往习惯性地给集群中的每一台 ECS 节点分配公网 IP（EIP），并在安全组中大开方便之门（如将 22 端口对 `0.0.0.0/0` 开放）。这种做法无异于将生产服务器直接暴露在公网扫描器的枪口之下：每天数万次针对 SSH 的恶意暴力破解、未修补的 OpenSSH 漏洞利用、以及凭据嗅探，都随时可能引发灾难性的系统沦陷。

在 FullOps 体系中，我们恪守**零信任（Zero Trust）**与**纵深防御（Defense-in-Depth）**原则：
- 集群所有工作节点与控制面节点处于**纯内网环境（零公网暴露）**；
- 公网唯一入口仅保留一台经由极致安全加固的 **Bastion 跳板机**；
- 安全组采用**安全组 ID 级精确微隔离**；
- 运维接入基于 **SSH ProxyCommand / ProxyJump 透明穿透**，打通自动化与本地调试体验。

## 1. 架构拓扑：零公网暴露与安全边界

### 1.1 网络访问边界设计

在 FullOps 的整体架构中，基础设施的公网与私网界限泾渭分明：

### 1.2 ECS 零公网 EIP 的 Terraform 声明

在 `terraform/compute.tf` 中，集群节点与 GitLab Runner 均严格配置为零公网带宽：

```hcl
resource "alicloud_instance" "main" {
  for_each = local.node_topology

  host_name                  = each.value.hostname
  instance_name              = "${var.project_name}-${each.key}"
  instance_type              = each.value.instance_type
  vswitch_id                 = alicloud_vswitch.main[each.value.vswitch_key].id
  security_groups            = [alicloud_security_group.main[each.value.role].id]
  private_ip                 = each.value.private_ip

  # 关键设置：公网出入带宽为 0，不分配公网 IP
  internet_max_bandwidth_out = 0
  internet_charge_type       = "PayByTraffic"

  user_data                  = local.common_user_data
  tags                       = merge(local.common_tags, { component = "ecs-${each.value.role}" })
}
```
通过 `internet_max_bandwidth_out = 0`，节点在阿里云层面彻底断绝了直接关联公网 IPv4 的可能性。所有与公网的必要交互（如拉取基础 Ubuntu 软件源）均通过统一部署在私网子网的 NAT 网关单向出站，杜绝外部主动发起的网络连接。

## 2. 安全组精准收敛：基于 SG-ID 的微隔离

许多团队配置安全组时习惯使用 CIDR（如 `10.0.0.0/16`），但同 VPC 内可能存在测试实例、第三方服务甚至被攻破的容器。若使用 CIDR 放通，一旦内网出现跳板，攻击者即可在私网内横向渗透。

### 2.1 依赖安全组 ID（Source Security Group ID）互信

在 FullOps 的 `terraform/network.tf` 中，所有私网节点的 SSH 22 端口，**仅允许源自 `bastion` 安全组 ID 的报文进入**：

```hcl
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
```

#### 为什么这是最高级别的安全收敛？
1. **防 IP 伪造与漂移**：基于安全组对象绑定而非静态私网 IP，即便 Bastion 实例重建更换了私网 IP，策略依然天然生效；
2. **防内网横向穿透**：即使某个 Worker 节点上的容器逃逸或受攻击沦陷，其所在的主机（属于 `worker` 安全组）也无法通过 22 端口横向扫描登录 Control Plane 或其他 Worker，因为它的源安全组不在放通列表中！

## 3. Bastion 跳板机操作系统加固

Bastion 是暴露在公网的唯一防线，必须经过严苛的操作系统基线加固。在 FullOps 中，加固过程通过 Cloud-init 在虚拟机初次启动时以代码化方式注入：

```yaml
#cloud-config
users:
  - name: ubuntu
    groups: [sudo]
    shell: /bin/bash
    sudo: "ALL=(ALL) NOPASSWD:ALL"
    lock_passwd: true
    ssh_authorized_keys:
      - ${var.ssh_public_key}
ssh_pwauth: false
disable_root: true
```

### 3.1 核心加固项深度剖析

1. **`ssh_pwauth: false`（彻底禁用 SSH 密码认证）**：
   从底层禁用 `PasswordAuthentication`，仅接受非对称加密的公私钥对登录。公网攻击者即便使用数亿级字典进行爆破，也会被 OpenSSH 守护进程直接断开，爆破成功率为 0。
2. **`disable_root: true`（禁用 root 直接登录）**：
   禁止使用 root 账号进行 SSH 连接。所有操作必须使用普通用户 `ubuntu`，操作审计日志（`/var/log/auth.log`）中清晰记录执行提权的真实账号身份，杜绝匿名风险。
3. **`lock_passwd: true`（锁死系统本地密码）**：
   将 `/etc/shadow` 中账号密码哈希置为 `!` 或 `*`，任何试图通过本地终端登录或使用交互密码提权的行为均被禁用。
4. **`ssh_authorized_keys` 仅下发指定公钥**：
   仅将受控的管理员公钥写入 `~/.ssh/authorized_keys`，文件权限严格限制为 `0600`，宿主目录为 `0700`。

## 4. 自动化接入透明穿透：ProxyCommand 与 ProxyJump

私网机器没有公网 IP，Ansible 如何自动化批量部署？开发机如何无感执行 `kubectl` 和 SSH 调试？

### 4.1 Terraform 动态编排 Ansible 代理转发

在 `terraform/inventory.tf` 中，Terraform 会动态读取创建好的 Bastion EIP 与私钥路径，为所有私网节点注入 `ansible_ssh_common_args`：

```hcl
ansible_ssh_common_args = "-o ProxyCommand='ssh -o IdentityAgent=none -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -i ${pathexpand(var.ssh_private_key_path)} -W %h:%p ubuntu@${alicloud_eip_address.main["bastion"].ip_address}'"
```

通过内置的 `-W %h:%p`，SSH 客户端在连接到 Bastion 之后，立即在标准输入输出间建立到目标私网 IP 和端口（`%h:%p`）的 TCP 转发流。Ansible 无需登录 Bastion 并在其上安装任何 Python 运行环境，所有执行过程均直接在开发机与私网目标节点间透明完成！

### 4.2 隐蔽大坑排查：为什么必须显式配置 `IdentityAgent=none`？

> [!WARNING] 生产偶发故障排查（Too many authentication failures）
> 在很多开发机（尤其是 macOS 或长期使用的 Linux）上，`ssh-agent` 会默认缓存开发者所有的历史私钥（如 GitHub、GitLab、AWS、公司跳板机等，往往多达数十个）。

#### 故障现场：
当未加 `-o IdentityAgent=none` 时，SSH 连接 Bastion 会优先向 SSH Agent 索取密钥并逐一尝试。OpenSSH 服务端的 `MaxAuthTries` 默认通常限制为 6 次。当尝试到第 6 个密钥仍未匹配时，服务端会直接拒绝连接并抛出致命错误：
`Received disconnect from 198.51.100.40 port 22:2: Too many authentication failures for ubuntu`。

此时，即便你在命令行显式指定了 `-i ~/.ssh/fullops_key`，也会因为 Agent 的排队尝试而在到达该私钥前被掐断！

#### 根治方案：
在 ProxyCommand 中显式指定 `-o IdentityAgent=none`，强行告诉本地 SSH 客户端：“**忽略本地缓存的所有密钥，仅使用 `-i` 指定的集群唯一密钥**”。彻底消除了因本地开发机密钥过多引发的认证偶发中断。

### 4.3 运维人员的一行命令无感直连

对于日常排障与登录，SRE 无需手动分步两级跳转，直接利用 OpenSSH 的 `ProxyJump` 特性：

```bash
# 直接登录内网 Worker 1 (10.0.1.20)
ssh -i ~/.ssh/fullops-key \
    -J ubuntu@<BASTION_EIP> \
    ubuntu@10.0.1.20
```
或者在本地 `~/.ssh/config` 中配置极简别名：
```text
Host fullops-bastion
    HostName <BASTION_EIP>
    User ubuntu
    IdentityFile ~/.ssh/fullops-key
    IdentityAgent none

Host 10.0.*.*
    User ubuntu
    IdentityFile ~/.ssh/fullops-key
    ProxyJump fullops-bastion
    IdentityAgent none
```
配置完成后，在开发机直接执行 `ssh 10.0.1.20`，底层自动经由 Bastion 安全隧道穿透，体验如同局域网直连。

## 5. 面试亮点与 SRE 总结

| 考查维度 | 传统不成熟架构 | FullOps 零信任架构 |
| :--- | :--- | :--- |
| **暴露面收敛** | 所有节点分配 EIP，公网直连 | **100% 节点纯内网**，EIP 为 0；仅 Bastion 单点接入 |
| **安全组策略** | `0.0.0.0/0` 或 VPC CIDR 粗放放通 | **安全组 ID 级精确微隔离**，仅受信跳板组可入站 22 |
| **操作系统加固** | 弱密码、保留 root 远程登录 | **Cloud-init 自动化黄金镜像**：锁死密码、禁 root、仅公钥 |
| **自动化运维** | 在跳板机手工挂载私钥跳转 | **Terraform 动态注入 ProxyCommand**，配规避 Agent 冲突的防御性参数 |

这套以 Bastion 为核心的纵深防御体系，不仅经受住了公网每时每刻的黑客探测与端口扫描，更将整个集群的攻击面收缩至极限，展现了生产级企业架构对安全的极致追求。
