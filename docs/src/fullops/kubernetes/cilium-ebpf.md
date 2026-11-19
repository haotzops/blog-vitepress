
# Cilium eBPF 替代 kube-proxy 实战

在 Kubernetes 诞生以来的很长一段时间里，`kube-proxy` 一直是负责服务发现（Service Discovery）与负载均衡（Load Balancing）的核心组件。从早期的用户态代理（userspace mode），到主流的 `iptables` 模式，再到大规模集群使用的 `IPVS` 模式，网络团队不断逼近 Linux 内核协议栈的性能极限。

然而，随着容器规模走向数千乃至上万 Pod、微服务间每秒产生数十万次短连接调用时，基于 Netfilter 框架的传统网络栈不可避免地遇到了技术天花板。FullOps 在底层构建时彻底抛弃了 `kube-proxy`，全面引入基于 **eBPF（Extended Berkeley Packet Filter）** 技术的 **Cilium v1.19.5** 作为统一的 CNI 与数据面。

本文将从 Linux 内核底层视角剖析传统数据面的局限性、eBPF 数据面革命的核心机理、Cilium 的生产级编排架构以及 Socket LB 与 Host Routing 的极致加速黑科技。

## 1. 传统数据面的困境：iptables 与 IPVS 的技术天花板

在评估为何要用 eBPF 替代 `kube-proxy` 时，我们需要看清传统方案在 Linux 内核层面的物理执行代价。

### 1.1 iptables：$O(N)$ 线性链表与全局锁争用

`kube-proxy` 的 iptables 模式利用 Linux 内核 Netfilter 模块的 `PREROUTING`、`OUTPUT` 等钩子挂载自定义链。对于每一个 Service，它都会在 `KUBE-SERVICES` 链中生成匹配规则；每个 Service 对应的 Endpoint，又会在 `KUBE-SVC-*` 链中生成基于概率的 `statistic` 规则进行轮询。

当集群规模增长时，iptables 暴露了三个难以调和的结构性缺陷：
1. **$O(N)$ 顺序链遍历**：所有的 Service 规则在链中都是线性排列的。如果有 5,000 个 Service 和 40,000 个 Pod，每次数据包到达内核都要逐条顺序比对规则，CPU 软中断（ksoftirqd）大幅飙升，网络延迟随 Service 数量呈线性恶化；
2. **`iptables-restore` 全局内核锁**：iptables 不支持规则粒度的增量更新。任何一个 Pod 发生漂移或重启，`kube-proxy` 都会通过 `iptables-restore` 将全量规则拷贝到内核中进行覆盖。在规则生效的瞬间，内核必须持有整个 Netfilter 表的全局读写锁，导致所有数据平面的数据包排队等待，引发频繁的 TCP 重传和延迟尖峰；
3. **Conntrack 连接跟踪表爆炸**：iptables 重度依赖 Linux 内核的 `nf_conntrack` 模块来维持 NAT 映射状态。在高并发短连接冲击下，conntrack 表一旦被打满（`nf_conntrack: table full, dropping packet`），所有新连接将直接被丢弃。

### 1.2 IPVS：解决了算法复杂度，却没解决内核慢路径

为了解决线性遍历问题，社区推出了 IPVS 模式。IPVS 在内核中使用 Hash 表结构存储虚拟服务，成功将查找时间复杂度降至 $O(1)$。

然而，IPVS 依然只是改良而非革命：
- **依然依赖 iptables 补丁**：IPVS 本身只负责四层转发，无法处理复杂的数据包标记、NodePort 的 SNAT/MASQUERADE 以及 Pod 间发起的访问，因此依然需要维护一套附属的 iptables 规则；
- **全链路内核网络协议栈（慢路径）**：数据包从物理网卡到达 Pod，必须经历分配 `sk_buff` 内存结构体、软中断解包、IP 协议栈校验、Netfilter 挂载点拦截、路由表查询、veth pair 跨网络命名空间（netns）拷贝等极为冗长的内核路径。每一次跨命名空间切换都伴随着 CPU 上下文切换与 TLB 缓存失效。

## 2. eBPF 数据面革命：在内核中运行沙箱字节码

eBPF 是 Linux 内核的一项革命性技术，它允许开发者在不修改内核源码、无需加载第三方内核模块的前提下，向内核特定的挂载点（Hook Points）注入安全、经过验证器（Verifier）核验的高性能 JIT 字节码。

### 2.1 传统网络栈 vs eBPF 处理路径

### 2.2 核心技术支柱

- **XDP (eXpress Data Path) & TC (Traffic Control)**：在数据包刚进入网卡驱动层尚未分配沉重的 `sk_buff` 之前（XDP），或在通用网络调度队列层（TC），eBPF 程序就能接管报文，以纳秒级延迟完成路由判定与包头重写；
- **BPF Maps（共享内存映射）**：eBPF 在内核空间维护多种高性能数据结构（Hash Map、LPM Trie、SockHash 等），所有服务的映射关系全部常驻内存。路由与 Endpoint 的查找均为确定性的 $O(1)$ 常数时间复杂度，且天然支持无锁（Lockless）并发读取；
- **原子增量更新**：当 Kubernetes 中的 Pod 销毁或扩容时，Cilium 只需调用 `bpf()` 系统调用更新对应 BPF Map 中的单条 Key-Value 记录，耗时通常小于 1 微秒，彻底终结了全量规则重刷导致的锁争用。

## 3. Cilium v1.19.5 架构与 Kustomize 生产级编排

在 FullOps 中，我们对 Cilium 的版本与安装机制做出了高度严谨的工程选型。

### 3.1 为什么拒绝在生产流水线中直接运行 `helm install`？

很多指南推荐使用 `helm install cilium cilium/cilium` 动态安装。但在追求可重现（Reproducible）与确定性的 GitOps 体系中，纯 Helm 动态部署存在以下痛点：
1. **网络与外网依赖**：部署阶段如果现场从公共仓库拉取 Chart，可能受到外网网络波动或上游版本细微变动的影响；
2. **缺乏静态审计证据**：动态渲染出的几千行实际下发的 Kubernetes YAML 很难直观地进行代码审查（Code Review）与安全扫描；
3. **企业私网镜像难以无侵入替换**：直接修改巨大的原始 Chart 极易造成与官方维护断层。

FullOps 采取的最佳实践是：**由官方发行包一次性静态渲染出原汁原味的基础 Manifest，交由 Git 严格纳管；在交付执行时，使用 Kustomize 对企业私网 ACR 镜像路径、API Server Endpoint 进行无侵入覆盖与声明式下发**。

### 3.2 Kustomize 声明式重写结构

在 `ansible/roles/cilium/templates/kustomization.yml.j2` 中：

```yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - manifest.yaml
images:
  - name: quay.io/cilium/cilium
    newName: {{ fullops_runtime.acr.registry }}/{{ fullops_runtime.acr.namespace }}/cilium
    newTag: {{ cilium_image_tag }}
  - name: quay.io/cilium/operator-generic
    newName: {{ fullops_runtime.acr.registry }}/{{ fullops_runtime.acr.namespace }}/cilium-operator-generic
    newTag: {{ cilium_image_tag }}
  - name: quay.io/cilium/cilium-envoy
    newName: {{ fullops_runtime.acr.registry }}/{{ fullops_runtime.acr.namespace }}/cilium-envoy
    newTag: {{ cilium_envoy_image_tag }}
```

### 3.3 核心配置深入拆解

查看 FullOps 下发的 `cilium-config` ConfigMap 关键参数：

```yaml
# 1. 彻底激活 eBPF 替代 kube-proxy 模式
kube-proxy-replacement: "true"

# 2. 路由模式：采用基于 VXLAN 的跨 AZ 隧道通信
routing-mode: "tunnel"
tunnel-protocol: "vxlan"

# 3. 网关与 Envoy 深度集成
enable-gateway-api: "true"
enable-gateway-api-secrets-sync: "true"
gateway-api-hostnetwork-enabled: "true"
gateway-api-secrets-namespace: "cilium-secrets"

# 4. BPF Map 内存开销与容量精准调控
bpf-map-dynamic-size-ratio: "0.0025"
bpf-policy-map-max: "16384"
bpf-lb-map-max: "65536"
preallocate-bpf-maps: "false"

# 5. eBPF 状态持久化挂载路径
bpf-root: "/sys/fs/bpf"
```

> [!NOTE] 调优解析：`preallocate-bpf-maps: "false"`
> 在早期内核版本中，为了防止内存分配延迟，BPF Map 往往会默认预先分配全部内存空间（按照 max-entries 计算）。在大型集群中，这会导致每个 Cilium Agent 启动即霸占数个 G 的宿主机物理内存。
> 将其置为 `false`，结合动态比率 `bpf-map-dynamic-size-ratio`，使 BPF Map 按需使用内存，在确保海量连接承载力的同时最大化压榨节点可用算力。

## 4. Socket LB 与 Host Routing 底层实现机制

全面替代 `kube-proxy` 后，Cilium 依靠两大底层利器将网络延迟压低到了极致：**Socket LB** 与 **eBPF Host Routing**。

### 4.1 Socket LB（套接字层负载均衡）：在 TCP 握手前消除 NAT

传统的网络转发无论怎么优化，其本质都是 **“数据包级 NAT（Packet-level NAT）”**——客户端发送的数据包目标 IP 是 Service 的 VIP，数据包离开应用走到协议栈或宿主机网卡时，通过规则将其改写为后端真实 Pod IP。回包时又必须执行反向的逆 NAT 转换。

而 Cilium 提出了颠覆性的 **Socket LB**：

#### 技术突破点：
1. **零 NAT 开销**：客户端应用程序在调用 `connect()` 或 `sendmsg()` 时，请求在通过系统调用进入内核套接字层的瞬间，Cilium 注入的 cgroup eBPF 程序便直接将套接字的目标地址指针（`sk->sk_daddr` 和 `sk->sk_dport`）改写为实际选中的 Backend Pod。
2. **彻底消灭 Conntrack 跟踪**：既然发出去的第一个 SYN 包目标就是后端真实 IP，内核网络栈层面根本感知不到 Service VIP 的存在，NAT 状态机与 conntrack 连接跟踪完全无需记录此条连接，从物理上杜绝了 conntrack 表爆满的可能！

### 4.2 eBPF Host Routing：绕过完整的 Linux 协议栈

在同主机不同 Pod 或 Pod 访问宿主机的场景中，传统网络必须通过一对 veth pair 将数据包推入宿主机网络协议栈，触发软中断重新解析。

Cilium 通过 eBPF Host Routing 技术（利用内核支持的 `bpf_redirect_peer` 和 `bpf_redirect_neigh` 原语）：
- 数据包从 Pod 的虚拟接口出来后，直接由 TC 层面的 eBPF 程序拦截；
- 直接在物理网卡或对端容器的队列缓存之间进行内存指针对调重定向；
- **跳过整个宿主机 Netfilter 框架、跳过内核路由层慢路径**，实现近乎本机内存拷贝（IPC 级）的网络传输效率。

## 5. 性能收益分析与运维排错全景

### 5.1 性能测试收益对比（业界典型压测基准）

基于 10,000 个 Service 场景下的基准压测对比：

| 指标 | kube-proxy (iptables) | kube-proxy (IPVS) | Cilium eBPF (FullOps 采用) |
| :--- | :--- | :--- | :--- |
| **规则更新延迟 (10k Services)** | ~5,000 ms (全量重刷) | ~200 ms | **< 1 ms (BPF Map 原子更新)** |
| **短连接建立延迟 (P99)** | 1.8 ms | 0.8 ms | **0.25 ms (降低 ~70%)** |
| **TCP 吞吐量 (Gbps)** | 8.2 Gbps | 9.1 Gbps | **9.8 Gbps (接近物理线速)** |
| **规则刷新时 CPU 软中断抖动** | 剧烈飙升至 80%+ | 偶尔轻微抖动 | **平稳无感 (< 2% CPU 波动)** |
| **Conntrack 满丢包概率** | 高危 | 较高 | **无（Socket LB 绕过 NAT）** |

### 5.2 生产级运维与排错实战指南

抛弃了 `iptables` 后，我们如何查看集群当前的负载均衡表与转发规则？Cilium 提供了功能极其强大的底层探针工具集。

在部署了 Cilium 的节点上执行以下排障指令：

#### 1. 查看 Cilium 整体内核与组件健康度
```bash
kubectl exec -n kube-system ds/cilium -- cilium-dbg status --verbose
```
输出中可重点核对：
- `KubeProxyReplacement: Strict`（是否完全接管并关闭默认代理）
- `Host Routing: BPF`（是否激活 eBPF 快速路径）
- `Datapath: Redirect`

#### 2. 直接查询内核中的 BPF 负载均衡转发表
```bash
# 查看所有的虚拟 Service 与对应的后端 Pod Endpoint
kubectl exec -n kube-system ds/cilium -- cilium-dbg bpf lb list
```
输出片段展示：
```text
SERVICE ADDRESS       BACKEND ADDRESS
10.96.0.1:443         1) 10.0.1.10:6443 (active)
                      2) 10.0.2.10:6443 (active)
                      3) 10.0.3.10:6443 (active)
10.96.0.10:53         1) 10.244.1.15:53 (active)
                      2) 10.244.2.22:53 (active)
```

#### 3. 类似 `tcpdump` 的内核级实时数据流捕获：`cilium-dbg monitor`
当发生跨节点通信异常或安全策略拦截时，传统的 `tcpdump` 在 veth 接口上可能看不到被 eBPF 优化的流量。此时使用 `cilium-dbg monitor` 可直接监听 eBPF datapath 的动作：

```bash
# 实时捕获丢包事件（Drop notifications）
kubectl exec -n kube-system ds/cilium -- cilium-dbg monitor --type drop

# 实时查看连接追踪和转发决策
kubectl exec -n kube-system ds/cilium -- cilium-dbg monitor -vv --related-to 10.244.1.25
```

通过这套基于 eBPF 的现代数据面架构，FullOps 不仅彻底消除了传统架构在大规模集群下的性能退化，更为后续落地基于 Envoy 的现代 Gateway API 提供了坚实可靠的高性能底座。
