
# Kubernetes Gateway API 生产落地实践

在 Kubernetes 集群的外部流量管理领域，经典的 **Ingress** 资源已经服役了近十年。尽管 Ingress 极大简化了 HTTP 路由的声明，但在面向大规模、多团队协同的企业级微服务场景下，其简陋的单一模型逐渐暴露出不可调和的缺陷。

作为 Kubernetes 官方推出的下一代流量标准，**Gateway API**（SIG-Network 孵化）从根本上重塑了服务网格与南北向流量的控制面模型。FullOps 抛弃了传统自建 Nginx-Ingress 或 Traefik 的重度路径，直接基于 **Kubernetes Gateway API v1.4.1 标准** 与 **Cilium v1.19.5 内置的 Envoy 控制器**，结合 **阿里云公网业务 NLB**，构建了一套高性能、多租户强隔离、直达内核的生产级网关。

本文将深入拆解 Gateway API 的设计哲学、Cilium 声明式集成链路、NLB 流量直达主机端口的极简拓扑，以及在 HostNetwork 模式下的关键工程避坑经验。

## 1. 为什么弃用 Ingress？Gateway API 的三层角色分离革命

要理解 Gateway API 的优越性，首先需要正视传统 Ingress 难以解决的结构性矛盾。

### 1.1 传统 Ingress 的致命缺陷

1. **扁平单一结构，多租户权限混乱**：Ingress 是一个扁平的单一体积资源，它将“网关基础设施配置（如监听端口、TLS 证书、对外 IP）”与“业务路由规则（如 `/api`、权重切流）”杂糅在同一个 YAML 中。在实际企业中，基础架构运维团队掌管证书和端口，而业务研发团队只关心路径分发。在 Ingress 模式下，研发若要新增一条路径，运维就必须开放对集群全局 Ingress 的写权限，极易引发越权修改甚至误删证书的严重事故。
2. **缺乏标准进阶能力，严重依赖私有注解（Annotations）**：Ingress 规范只定义了简单的路径和域名匹配。对于现代微服务刚需的 **按 Header/Cookie 分流、金丝雀权重灰度（如 90%/10%）、跨命名空间共享网关、URL Rewrite/Redirect** 等高级功能，官方规范完全空白。各开源网关（Nginx、Traefik、HAProxy）只能各自发明成百上千个专有 Annotations。一旦集群想更换底层网关实现，业务团队必须重写全部 Ingress 配置，造成严重的厂商锁死（Vendor Lock-in）。

### 1.2 Gateway API 的角色分离设计哲学

Gateway API 提出了优雅的 **三层解耦与职责分离模型**：

| 资源对象 | 对应组织角色 | 核心职责 | 业务权限边界 |
| :--- | :--- | :--- | :--- |
| **`GatewayClass`** | 基础设施提供商 / 核心架构师 | 定义集群支持的网关控制器（如 Cilium Envoy、Istio 等）。通常由平台自动部署一次，永不向业务暴露。 | 集群全局作用域（Cluster-Scoped） |
| **`Gateway`** | 网络运维 / SRE 平台团队 | 实例化网关端点，声明对外暴露的 Listener（端口、TLS 证书、绑定的域名），并通过 `allowedRoutes` 显式控制哪些 Namespace 允许接入。 | 独立管控命名空间，由运维把控 |
| **`HTTPRoute` / `GRPCRoute`** | 业务研发 / 应用交付团队 | 声明细粒度的路由逻辑（Path 匹配、Header 过滤、权重切分）。只需声明 `parentRefs` 指向运维提供的 Gateway。 | 仅限业务自身命名空间，零越权风险 |

## 2. Cilium GatewayClass 声明式集成架构

FullOps 利用了 Cilium 深度内嵌的独立 Envoy 进程作为 Gateway API 的数据面。

### 2.1 整体控制平面与数据平面协同链路

当开发者提交 Gateway API 资源后，Cilium 内部的控制回路（Controller Loop）如何工作？

### 2.2 Standard CRD 的严格纳管

在 FullOps 的 Ansible 编排中（`ansible/roles/cilium/tasks/main.yml`），前置任务严格保证了 Gateway API CRD 在 Cilium 启动前的就绪：

```yaml
- name: 安装 Gateway API Standard CRD
  ansible.builtin.command:
    argv:
      - kubectl
      - apply
      - --server-side
      - -f
      - "{{ gateway_api_crds_url }}" # v1.4.1 standard-install.yaml

- name: 等待 Gateway API Standard CRD 全部 Established
  ansible.builtin.command:
    argv:
      - kubectl
      - wait
      - --for=condition=Established
      - --timeout=45s
      - crd/gatewayclasses.gateway.networking.k8s.io
      - crd/gateways.gateway.networking.k8s.io
      - crd/httproutes.gateway.networking.k8s.io
      - crd/referencegrants.gateway.networking.k8s.io
```

只有当所有 CRD 在 API Server 中确立状态（Condition: `Established`）后，Cilium Agent 与 Operator 才能安全启动其内置的 Gateway API 控制器，杜绝了由于 CRD 未注册导致的控制器反序列化报错与崩溃循环。

## 3. 公网业务 NLB 流量直达工作节点 Envoy Listener

在公有云架构中，将公网流量引入 Kubernetes 集群有几种经典模式。FullOps 抛弃了“公网 ALB -> NodePort -> kube-proxy -> Pod”的冗长双重 NAT 模式，选用了 **阿里云公网业务 NLB 直挂 Worker 节点 HostNetwork Envoy Listener** 的极简拓扑。

### 3.1 极速网络拓扑对比

#### 架构优势：
1. **消灭 NodePort 端口范围与双重转发**：NodePort 会在每台机器上开放 `30000-32767` 随机大端口，不仅混乱且每次都要经历节点间的随机跳转（Random Hop）；
2. **极简硬件四层直转发**：公网业务 NLB 监听标准 HTTP 80 端口，后端服务器组（Server Group）直接绑定 3 台 Worker 节点的私网 IP 与专用端口 `8080`；
3. **真实客户端 IP 保留**：四层 NLB 直接将真实数据包推到 Worker 宿主机网卡，Envoy Listener 在宿主机用户态直接拿到原始客户端 IP（或开启 Proxy Protocol），省去了反向代理逐层添加 `X-Forwarded-For` 的篡改隐患。

## 4. HostNetwork 模式适配与工程硬核避坑

在将 Cilium Gateway API 配置为 `HostNetwork` 模式时，FullOps 遇到了一个极其隐蔽且破坏自动化的 Kubernetes 状态机陷阱。

### 4.1 核心配置呈现

在 FullOps 的 `kubernetes/gateway-api/gateway.yaml` 中，平台网关声明如下：

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: platform-gateway
  namespace: gateway-test
spec:
  gatewayClassName: cilium
  listeners:
    - name: http
      protocol: HTTP
      # Gateway 在 worker 主机监听 8080，由公网业务 NLB 暴露为 80。
      port: 8080
      allowedRoutes:
        namespaces:
          from: Selector
          selector:
            matchLabels:
              fullops.io/gateway-access: "true"
```

同时，在关联的业务路由（以 `monitoring` 命名空间下的 Grafana 为例）中：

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

> [!TIP] 跨命名空间访问控制（Cross-Namespace Security）
> 注意 Gateway 中的 `allowedRoutes.namespaces.selector`：只有带有标签 `fullops.io/gateway-access: "true"` 的命名空间，其内部定义的 `HTTPRoute` 才能成功绑定到该网关！未授权的业务命名空间即使伪造 `parentRefs` 也无法抢占网关端口和路径，确保了多租户环境下的安全隔离。

### 4.2 致命陷阱：HostNetwork 下 Gateway 为何无法进入 `Programmed=True`？

在标准的 Gateway API 规范中，当一个 Gateway 成功配置并就绪后，其状态应该满足：
- Condition: `Accepted=True`
- Condition: `Programmed=True`

在通常的公有云模式下，Cilium 会为 Gateway 创建一个 `type: LoadBalancer` 的 Kubernetes Service。当云厂商的 Cloud Controller Manager 为其分配了公网 Ingress IP 并写入 `Service.status.loadBalancer.ingress` 时，Cilium 才会将该 Gateway 标记为 `Programmed=True`。

**但是，在 FullOps 的 HostNetwork 架构中**：
1. 我们开启了 `gateway-api-hostnetwork-enabled: "true"`；
2. 在该模式下，Envoy 直接通过 `hostPort` / HostNetwork 绑定宿主机的 `8080` 端口；
3. Cilium 在此模式下生成的附属 Service 是 **`ClusterIP`** 类型，而非 `LoadBalancer`；
4. 既然是 `ClusterIP`，该 Service 永远不会出现 `status.loadBalancer.ingress` 字段；
5. **后果**：在 Cilium v1.19.5 的逻辑中，由于缺少 LoadBalancer Ingress 地址，Gateway 的状态虽然进入了 `Accepted=True`，但其 `Programmed` 状态将始终保持为 `False`（或附带 `AddressNotAssigned` 提示）！

如果自动化部署流水线依然使用教科书式的命令：
```bash
kubectl wait gateway platform-gateway -n gateway-test --for=condition=Programmed --timeout=90s
```
**Ansible 任务将会 100% 超时爆死！**

### 4.3 优雅破局：Ansible 自动化探测方案

FullOps 在 `ansible/roles/platform-gateway/tasks/main.yml` 中给出了教科书级的防御性检测实现：

```yaml
- name: 验证 Gateway 状态
  block:
    - name: 等待 Gateway Accepted
      ansible.builtin.command: >-
        kubectl wait gateway {{ platform_gateway_name }}
        -n {{ platform_gateway_namespace }}
        --for=condition=Accepted --timeout=45s
      changed_when: false

    - name: 读取 Cilium Gateway API host-network 模式
      ansible.builtin.command: >-
        kubectl get configmap cilium-config -n kube-system
        -o jsonpath='{.data.gateway-api-hostnetwork-enabled}'
      register: cilium_gateway_hostnetwork
      changed_when: false

    # Cilium v1.19.5 的 host-network Gateway 使用 ClusterIP Service，
    # 不会产生 Service.status.loadBalancer.ingress，因此不能等待 Gateway Programmed=True。
    - name: 等待 Gateway Programmed
      ansible.builtin.command: >-
        kubectl wait gateway {{ platform_gateway_name }}
        -n {{ platform_gateway_namespace }}
        --for=condition=Programmed --timeout=90s
      changed_when: false
      when: cilium_gateway_hostnetwork.stdout | trim != 'true'

    # 终极判定：深入底层验证 CiliumEnvoyConfig 的实际监听端口
    - name: 等待 HostNetwork Gateway Envoy listener 就绪
      ansible.builtin.command: >-
        kubectl get ciliumenvoyconfig cilium-gateway-{{ platform_gateway_name }}
        -n {{ platform_gateway_namespace }}
        -o jsonpath='{.spec.resources[?(@.name=="listener")].address.socketAddress.portValue}'
      register: cilium_gateway_envoy_config
      changed_when: false
      retries: 18
      delay: 5
      until:
        - cilium_gateway_envoy_config.rc == 0
        - cilium_gateway_envoy_config.stdout | trim == '8080'
      when: cilium_gateway_hostnetwork.stdout | trim == 'true'
```

#### 逻辑闭环：
- 首先通过标准 API 确保网关通过了语法与准入校验（`Accepted=True`）；
- 智能读取当前的配置模式。如果是 HostNetwork 模式，主动跳过注定无法成功的 `Programmed` 判定；
- **直击底层事实源**：直接向 Kubernetes API 轮询读取 Cilium 专有资源 `CiliumEnvoyConfig`（`cilium-gateway-platform-gateway`），当且仅当其生成的 Envoy Listener 监听地址精确等于 `8080` 时，才宣告网关真实就绪，兼具自动化严密性与工程灵活性。

## 5. 生产验证与端到端流量调试

### 5.1 验证网关与路由拓扑

在完成部署后，运行以下指令确认南北向流量全链路：

```bash
# 1. 检查 Gateway 资源状态
kubectl get gateway -A

# 2. 检查 HTTPRoute 绑定状态
kubectl get httproute -A

# 3. 查看 Cilium Envoy 自动生成的监听配置
kubectl get ciliumenvoyconfig -A
```

预期输出展示：

```text
NAMESPACE      NAME               CLASS    ADDRESS   PROGRAMMED   AGE
gateway-test   platform-gateway   cilium                          2m

NAMESPACE    NAME      HOSTNAMES   AGE
monitoring   grafana               2m
```

### 5.2 外部流量连通性测试

通过浏览器或 `curl` 直接访问阿里云公网业务 NLB 的域名或任意可用区 EIP：

```bash
# 访问业务 NLB 暴露的 Grafana 路径
curl -I http://39.108.224.10/grafana/login
```

返回 HTTP 200 或 302 重定向：
```text
HTTP/1.1 200 OK
content-type: text/html; charset=UTF-8
server: envoy
date: Sun, 18 Oct 2026 09:30:00 GMT
```

响应头中的 `server: envoy` 证明流量已成功经由 **公网 NLB (80)** $\to$ **Worker 宿主机网卡 (8080)** $\to$ **Cilium Envoy DaemonSet** $\to$ **Monitoring Pod (3000)**，整个链路零多余转发跳跃，达到了生产级低延迟与高吞吐的严苛要求。
