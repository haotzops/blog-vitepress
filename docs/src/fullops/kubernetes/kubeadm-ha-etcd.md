
# Kubeadm HA 与 etcd 保护机制

在公有云上构建 Kubernetes 集群时，绝大多数团队会直接采购云厂商托管的容器服务（如阿里云 ACK、AWS EKS）。然而在涉及高密定制、私有化信创交付、安全极端合规或为了将单集群管控成本压制到极致的场景下，**基于裸虚拟机（ECS）完全自建高可用 Kubernetes 控制面** 依然是检验一名全栈 SRE / 云原生架构师内核功底的终极试金石。

FullOps 没有选择一键黑盒脚本，而是基于 **Kubeadm v1.35**、**Stacked etcd** 拓扑与 **阿里云双 NLB 架构**，结合 **Ansible 自动化编排**，打造了一个具备工业级可靠性的生产控制面。本文将深入剖析其拓扑设计、etcd 仲裁保护、健康探测竞争规避及开发机安全接入机制。

## 1. 3 Master 跨可用区高可用拓扑

为了抵御可用区（Availability Zone, AZ）级别的机房断电、光纤切断等灾难，FullOps 将 3 台控制面节点（`fullops-cp-1`, `fullops-cp-2`, `fullops-cp-3`）严格散列部署在阿里云华南 1（深圳）的 3 个物理可用区（Zone A、Zone B、Zone C）。

### 1.1 拓扑架构与流量流向

控制面使用 **Stacked etcd（堆叠式 etcd）** 架构——即每个控制面节点同时运行静态 Pod：`kube-apiserver`、`kube-controller-manager`、`kube-scheduler` 和 `etcd`。各节点上的 API Server 与本机的 etcd 实例通过本地回环（`127.0.0.1:2379`）低延迟通信，而 3 个 etcd 节点之间通过 VPC 内网组成 Raft 一致性集群。

### 1.2 为什么必须跳过 kube-proxy？

在执行首节点初始化时，FullOps 的 Ansible 任务传入了一个极其关键的参数：

```yaml
- name: 执行 kubeadm init
  ansible.builtin.command: >-
    kubeadm init
    --config {{ kubeadm_init_config }}
    --skip-phases=addon/kube-proxy
```

> [!IMPORTANT] 核心原则：不留任何网络残渣
> 很多初学者搭建集群时，习惯先按默认配置装好 `kube-proxy`，后续再通过 `kubectl delete ds kube-proxy -n kube-system` 卸载并部署 Cilium。
>
> 这种做法在生产环境中存在严重隐患：
> 1. **iptables 规则污染**：`kube-proxy` 一旦启动，会在宿主机内核 Netfilter 中注入大量的 `KUBE-SERVICES`、`KUBE-SVC-*`、`KUBE-SEP-*` 自定义链和 NAT 规则。简单的删除 DaemonSet 并不会自动清理内核中残留的 iptables 规则链；
> 2. **Conntrack 竞争**：残留的 NAT 规则会与后续接管内核的 Cilium eBPF 发生抢占与连接跟踪（conntrack）冲突，引发罕见且极难复现的跨节点丢包与长连接偶发超时；
> 3. **原子性部署**：使用 `--skip-phases=addon/kube-proxy`，从集群诞生的第一秒起就彻底杜绝 `kube-proxy` 的载入，为 Cilium 基于 eBPF 的纯内核接管提供最干净的底层环境。

## 2. API NLB DNS 与 controlPlaneEndpoint 机制

在自建高可用集群中，如何向 Worker 节点及集群内部 Pod 暴露 API Server 是架构设计的核心。FullOps 抛弃了传统的 Keepalived + HAProxy 软件虚拟路由冗余（VRRP）方案，采用了云原生基础设施的 **私网网络型负载均衡（NLB）**。

### 2.1 传统 Keepalived 方案 vs 阿里云 API NLB

| 维度 | 传统 Keepalived + HAProxy | 阿里云私网 NLB (FullOps 采用) |
| :--- | :--- | :--- |
| **云上兼容性** | 差。公有云 VPC 普遍限制 ARP 广播与非法的 VIP 漂移，需开通 HAVIP 特性 | 原生整合。与 VPC 深度集成，由 SDN 控制器直接引流 |
| **高可用弹性** | 依赖单台 Master 抢占 VIP，极端情况下存在脑裂与双 VIP 风险 | 跨 3 个可用区部署挂载点，单可用区故障时秒级流量调度 |
| **运维负担** | 需要维护 keepalived、haproxy 进程、VRRP 脚本及死锁监控 | 云托管四层转发，免维护底层实例，提供毫秒级并发转发 |
| **接入配置** | 静态 IP（VIP），一旦网络变动难以平滑迁移 | 采用统一私网 DNS 域名，IP 弹性变化对客户端完全透明 |

### 2.2 Kubeadm 配置与证书 SANs 解析

查看生成的 `/etc/kubernetes/kubeadm-init.yaml`：

```yaml
apiVersion: kubeadm.k8s.io/v1beta4
kind: InitConfiguration
nodeRegistration:
  criSocket: unix:///run/containerd/containerd.sock
  name: "fullops-cp-1"
---
apiVersion: kubeadm.k8s.io/v1beta4
kind: ClusterConfiguration
kubernetesVersion: "v1.35.6"
controlPlaneEndpoint: "nlb-qa29nhgv1juypkz8u3.cn-shenzhen.nlb.aliyuncsslb.com:6443"
imageRepository: registry.aliyuncs.com/google_containers
apiServer:
  certSANs:
    - "nlb-qa29nhgv1juypkz8u3.cn-shenzhen.nlb.aliyuncsslb.com"
networking:
  podSubnet: "10.244.0.0/16"
  serviceSubnet: "10.96.0.0/12"
---
apiVersion: kubelet.config.k8s.io/v1beta1
kind: KubeletConfiguration
cgroupDriver: systemd
```

#### 关键技术点拆解：
1. **`controlPlaneEndpoint`**：写入 NLB 的专用私网 DNS。Kubeadm 初始化后，会在 `kubelet.conf`、`controller-manager.conf`、`scheduler.conf` 及每个节点的 `kubelet` 配置中，将此域名作为与控制面交互的唯一定位标识，彻底解耦单节点 IP。
2. **`apiServer.certSANs`**：`kube-apiserver` 对外提供 HTTPS 服务的证书必须包含此 NLB 域名。若未在 `certSANs` 中预先签入该域名，当客户端通过 NLB 访问 API 时，TLS 握手会抛出 `x509: certificate is valid for ..., not nlb-xxx` 致命校验错误。

## 3. Ansible `serial: 1` 保护 Stacked etcd Quorum

在控制面集群的自动化搭建中，最大的灾难莫过于 **并发初始化或并发 Join 导致 etcd 脑裂或集群仲裁（Quorum）瘫痪**。

### 3.1 Raft 共识机制与多数派仲裁

etcd 采用 Raft 分布式一致性算法。一个包含 $N$ 个节点的 etcd 集群，其容错多数派（Quorum）大小为：

$$\text{Quorum} = \left\lfloor \frac{N}{2} \right\rfloor + 1$$

对于 3 节点集群，$\text{Quorum} = \lfloor 3/2 \rfloor + 1 = 2$。集群最多允许故障 $3 - 2 = 1$ 个节点。

```
3 节点集群：正常状态（3/3 存活） -> 仲裁达成（>=2）
单节点离线：故障状态（2/3 存活） -> 仲裁达成（>=2，系统仍可用）
两节点离线：瘫痪状态（1/3 存活） -> 仲裁失败（<2，集群进入只读并拒绝写入）
```

### 3.2 为什么必须串行加入？

当第二、第三台控制面节点加入集群时（`kubeadm join --control-plane`），其底层实质上执行了两步动作：
1. 本地拉起静态 etcd Pod；
2. 向现存的 etcd 集群发送 `etcdctl member add` 请求，将自身作为新成员注册进 Raft 拓扑。

如果使用 Ansible 并发执行 `kubeadm join`：
- Node 2 和 Node 3 同时向 Node 1 发起 `member add`；
- Raft 协议在处理成员变更（Configuration Change）时，必须一次只允许单步配置变更（Single-Server Changes）或联合共识（Joint Consensus）。若未等 Node 2 同步完毕进入 Healthy 状态，就立即向集群引入 Node 3，整个 Raft 拓扑中“未就绪成员”数量超过法定门槛，会导致 etcd 集群仲裁直接被击穿，甚至引发控制面全量死锁！

### 3.3 Ansible 编排实现与状态断言

FullOps 在 `ansible/playbooks/cluster-nodes.yml` 中明确声明：

```yaml
- name: 初始化 control-plane
  hosts: control_plane
  become: true
  # control-plane 成员必须逐个加入，保护 stacked etcd quorum
  serial: 1
  roles:
    - k8s-control-plane
```

同时，在 `roles/k8s-control-plane/tasks/main.yml` 中建立了严密的状态防护网：

```yaml
- name: 检查已有 control-plane 是否已注册
  ansible.builtin.command:
    argv:
      - kubectl
      - --kubeconfig
      - /etc/kubernetes/admin.conf
      - get
      - node
      - "{{ inventory_hostname }}"
      - -o
      - name
  register: existing_control_plane_node
  changed_when: false
  failed_when: false
  delegate_to: "{{ groups['control_plane'][0] }}"
  when:
    - not is_first_control_plane | bool
    - kubeadm_join_check.stat.exists

- name: 拒绝未完成的 control-plane 加入状态
  ansible.builtin.assert:
    that: existing_control_plane_node.rc == 0
    fail_msg: >-
      {{ inventory_hostname }} 存在 kubelet.conf，但没有在首个 control-plane 注册；
      请先确认节点状态后再重新运行部署。
```

> [!TIP] 防御性编程设计
> 当机器上残留有 `kubelet.conf`（可能来自先前失败的中断执行），Ansible 会先代理到首节点查询该节点在控制面中的实际注册状态。如果发现“本地标记已加入，但控制面无记录”，直接阻断并抛出告警，防止错误覆盖导致集群状态不一致。

## 4. 首节点 API NLB 健康检查竞争规避

在基础设施编排中，经常会出现“组件初始化完成与外部依赖探测未就绪”的时序竞争问题。在 FullOps 中，首节点 `kubeadm init` 成功后，并不意味着 API NLB 可以立即处理流量。

### 4.1 竞争发生的根源

### 4.2 避免竞争的优雅实现

若在初始化完成后直接使用默认的 `/etc/kubernetes/admin.conf`（其 `server` 地址指向 NLB DNS）执行后续的 `upload-certs` 或 `token create`，由于 NLB 健康检查存在滞后窗口（3 次探测 × 5 秒间隔 = 至少 15 秒），Ansible 会因网络连接重置而中断。

FullOps 在代码中增加了主动阻塞轮询逻辑：

```yaml
- name: 等待 API NLB 通过首节点提供就绪 API
  ansible.builtin.command:
    argv:
      - kubectl
      - --kubeconfig
      - /etc/kubernetes/admin.conf
      - get
      - --raw=/readyz
  register: api_nlb_health
  retries: 24
  delay: 5
  until: api_nlb_health.rc == 0
  changed_when: false
```

- **为什么不绕过 NLB 访问本机 IP？** 如果为了图快，将临时命令改成访问 `127.0.0.1:6443`，虽然可以跳过等待，但无法验证 NLB 的转发链路是否真实可用。
- **通过严密轮询真实 NLB 域名**：只有当 NLB 对首节点的健康检查全部打通，真正能够经由 NLB 域名返回 `/readyz` 200 响应时，流程才向下推进，确保后续 Worker 节点 Join 拥有绝对可靠的高可用端点。

## 5. 本地 SSH 隧道 + `tls-server-name` 开发机安全纳管

在零信任（Zero Trust）架构理念下，生产集群的控制面决不允许直接绑定公网 IP，甚至不能暴露在带有公网入口的负载均衡器后。

FullOps 实践了 **控制面零公网暴露**：所有控制面节点仅拥有私网 IP，API NLB 亦为内网负载均衡。然而，SRE 在日常运维或开发机本地需要通过 `kubectl` 对集群进行纳管，该如何安全打通？

### 5.1 SSH 动态端口转发拓扑

我们在网络边界部署了一台配置严格安全组的 Bastion（跳板机，具备公网 EIP），开发机建立一条后台加密 SSH 隧道：

```bash
ssh -i ~/.ssh/id_ed25519 -N \
  -L 127.0.0.1:16443:nlb-qa29nhgv1juypkz8u3.cn-shenzhen.nlb.aliyuncsslb.com:6443 \
  ubuntu@47.106.67.9
```

流量流向如下：
`开发机本地 kubectl` $\to$ `127.0.0.1:16443` $\to$ `SSH 加密隧道` $\to$ `Bastion (47.106.67.9)` $\to$ `VPC 内部 API NLB:6443` $\to$ `Master Node`。

### 5.2 核心痛点：TLS SNI 校验失败与 Go 客户端陷阱

如果此时直接将 `~/.kube/config` 中的 `server` 改为 `https://127.0.0.1:16443`，执行 `kubectl` 将直接报错：

```text
Unable to connect to the server: x509: certificate is valid for kubernetes, kubernetes.default, kubernetes.default.svc, kubernetes.default.svc.cluster.local, nlb-qa29nhgv1juypkz8u3.cn-shenzhen.nlb.aliyuncsslb.com, not 127.0.0.1
```

**为什么会这样？**
Kubernetes API Server 使用双向 TLS（mTLS）认证。Go 语言的 `crypto/tls` 标准库在握手时，会检查服务器证书的 Subject Alternative Name（SAN）是否与请求的主机名相匹配。开发机访问的是 `127.0.0.1`，而集群证书中并不包含（也不应该包含）随意的本地回环 IP。

有些工程师为了绕过这个错误，会使用 `insecure-skip-tls-verify: true`，但这将使整个通信失去防范中间人攻击（MITM）的能力，严重破坏生产合规。

### 5.3 终极解法：Ansible 自动化下发 `tls-server-name`

Kubernetes 的客户端规范原生支持 `tls-server-name` 字段。它显式指定了在 TLS 握手过程中 ClientHello 发送的 SNI 标识以及证书校验的合法主机名。

FullOps 在 `ansible/roles/k8s-control-plane/tasks/main.yml` 中，将自动生成合规的本地 kubeconfig：

```yaml
- name: 写入开发机 kubeconfig（server = 本地 API SSH 隧道）
  ansible.builtin.copy:
    dest: "{{ kubeconfig_local_path }}"
    content: >-
      {{ admin_conf.content | b64decode | regex_replace(
        'server: https://.*',
        'server: https://127.0.0.1:' ~ (fullops_runtime.api_tunnel_port | string) ~
        '\n    tls-server-name: ' ~ fullops_runtime.endpoints.api_nlb.dns_name
      ) }}
    mode: "0600"
  delegate_to: localhost
  become: false
  run_once: true
```

生成后的开发机 `~/.kube/config` 结构呈现：

```yaml
clusters:
- cluster:
    certificate-authority-data: LS0tLS1CRUdJTi...
    server: https://127.0.0.1:16443
    tls-server-name: nlb-qa29nhgv1juypkz8u3.cn-shenzhen.nlb.aliyuncsslb.com
  name: kubernetes
```

这样，本地开发机既享受了 **零公网暴露** 的极高安全性，又确保了 **TLS 强校验完整性**，实现了丝滑且严谨的工程闭环。

## 6. 生产验证与灾难演练指南

### 6.1 集群健康度全景核验

在本地终端保持 SSH 隧道激活状态下，执行以下巡检指令：

```bash
# 1. 验证控制面节点就绪情况及角色标注
kubectl get nodes -l node-role.kubernetes.io/control-plane

# 2. 检查静态控制面组件 Pod 状态
kubectl get pods -n kube-system -o wide -l tier=control-plane

# 3. 深入 etcd 内部验证成员健康度与 Leader 分配
kubectl exec -n kube-system etcd-fullops-cp-1 -- \
  etcdctl \
  --cacert=/etc/kubernetes/pki/etcd/ca.crt \
  --cert=/etc/kubernetes/pki/etcd/server.crt \
  --key=/etc/kubernetes/pki/etcd/server.key \
  endpoint status --cluster -w table
```

预期输出示例：

```text
+------------------------+------------------+---------+---------+-----------+------------+-----------+------------+--------------------+--------+
|        ENDPOINT        |        ID        | VERSION | DB SIZE | IS LEADER | IS LEARNER | RAFT TERM | RAFT INDEX | RAFT APPLIED INDEX | ERRORS |
+------------------------+------------------+---------+---------+-----------+------------+-----------+------------+--------------------+--------+
| https://10.0.1.10:2379 | d8a9f24301c238b1 |  3.5.15 |   18 MB |      true |      false |         2 |        142 |                142 |        |
| https://10.0.2.10:2379 | 9cb128913ac89104 |  3.5.15 |   18 MB |     false |      false |         2 |        142 |                142 |        |
| https://10.0.3.10:2379 | e54c120489b32912 |  3.5.15 |   18 MB |     false |      false |         2 |        142 |                142 |        |
+------------------------+------------------+---------+---------+-----------+------------+-----------+------------+--------------------+--------+
```

### 6.2 控制面单 AZ 容灾模拟

为了验证 3AZ 的真正自愈能力，可以在阿里云控制台主动停止可用区 A 的 `fullops-cp-1` 实例：
1. **仲裁保持**：Node 2 与 Node 3 依然维持 2 个多数派节点，集群 Raft 重新推举 Leader，读写请求正常；
2. **NLB 故障剔除**：API NLB 在 15 秒内判定 Node 1 离线，自动将流量分发给 Node 2 和 Node 3；
3. **节点恢复**：开机拉起 Node 1 后，本地 etcd 通过 WAL 日志增量同步自动追平状态，重新入列，全程业务无感知。
