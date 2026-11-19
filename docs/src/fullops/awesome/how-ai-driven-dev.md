# AI 如何驱动项目 90% 开发

> 平台工程（Platform Engineering）进入 AI-Native 时代：架构师立规、AI 高速产出、人在回路（Human-in-the-Loop）深度纠偏。

在 FullOps 的研发全生命周期中，**超过 90% 的自动化代码**（包括数百行 Terraform HCL、十几个 Ansible Roles/Playbooks、复杂的 Kubernetes CRD 配置及 Prometheus/Loki 规则）均由现代大语言模型（LLM）协同编写完成。

然而，纯靠 AI 绝不可能凭空交付出一套企业级可落地的基础架构。AI 在基础架构和底层内核领域具有极高的“幻觉率”和“模板教条主义”。本文深入剖析：**资深架构师如何通过建立严密的系统契约约束 AI，AI 编码中最常见的 3 大致命失真，以及最具代表性的 Cilium HostNetwork 网关就绪死锁真实排障实战。**

## 1. AI-Native 运维工程实践范式

传统的运维脚本开发是低效且繁琐的：工程师需要翻阅大量云厂商 Provider 文档、Ansible 模块参数、Kubernetes 庞杂的 YAML 规范，并在各类语法细节中消耗大量精力。

在 FullOps 中，我们采用了 **AI-Native 研发范式**：

在这一范式中，**架构师的角色从“低头写语法”变成了“设定系统边界、审视控制回路、在内核深水区进行技术纠偏”**。

## 2. 架构师如何定边界与约束

让 AI 产出高质量基础架构代码的前提，是建立**极其严格、明确且机器可理解的先验约束**。在 FullOps 项目根目录下，我们维护了专属的 [`AGENTS.md`](https://github.com/zen1th/fullops/blob/main/AGENTS.md) 维护准则，并在代码组织上推行严格的设计规范：

### 2.1 AGENTS.md 契约体系
AI 极其喜欢过度设计或自作聪明地引入封装层。我们在契约中明确敲定了 4 条不可逾越的铁律：

```markdown
# fullops 维护规则（节选自 AGENTS.md）

- 根目录只保留 Terraform、Ansible、Kubernetes YAML 和必要的配置模板。
- 部署入口必须是 Terraform 和 Ansible 原生命令，不增加第二层命令路由（严禁套壳 Makefile 或复杂 wrapper）。
- Terraform 使用单一 root `terraform/` 和本地 state；`apply` 负责生成 Ansible inventory。
- Ansible 的版本事实位于 `ansible/inventories/production/group_vars/all/versions.yml`。
- 凭据只存在开发机本地变量文件、阿里云 Provider 共享凭据或环境，不得提交 Git 或传到不需要的远端环境。
```

这几条准则直接切断了 AI 自作主张编写多层胶水脚本的冲动，确保代码结构始终处于最纯粹、最可控的状态。

### 2.2 版本单一事实源（Single Source of Truth, SSOT）
- **痛点**：如果不加约束，AI 会在 Kubernetes YAML 中写 `cilium: v1.18.0`，在 Ansible 中写 `cilium_image_tag: v1.19.1`，在脚本中又引入 `v1.19.5`，导致全集群版本四分五裂。
- **解法**：在 `ansible/inventories/production/group_vars/all/versions.yml` 建立全局唯一版本字典：
  ```yaml
  kubernetes_version: "v1.35.6"
  containerd_version: "2.2.6"
  cilium_image_tag: "v1.19.5"
  gateway_api_version: "v1.4.1"
  argocd_version: "v3.4.5"
  prometheus_image_tag: "v3.13.0-distroless"
  grafana_image_tag: "13.1.0"
  alertmanager_image_tag: "v0.29.0"
  ```
  所有 Ansible Playbook、Kustomize 模板、镜像同步任务均强行引用该文件变量。AI 在修改或扩展任何功能时，必须读取此字典，彻底杜绝了版本漂移。

## 3. AI 编写 IaC/Ansible/K8s 时的常见失真与人工纠偏

在真实落地过程中，未经深度调优的 AI 产物通常存在以下三大典型“失真”现象，必须由资深工程师进行人工纠偏：

### 失真 1：抽象泛滥与“胶水套壳（Wrapper Hell）”
- **AI 倾向**：AI 喜欢在底层工具外封装一层巨大的 Bash 脚本或 Makefile（如 `make deploy-all`、`run-pipeline.sh`），把变量拼接在命令行里。
- **灾难后果**：一旦中间某一环节报错，命令退出码被管道吞没，Ansible 无法定位具体失败的任务行，错误日志一片空白，彻底破坏了系统的幂等性。
- **人工纠偏**：强制推行**原生命令原则**。直接调用 `terraform -chdir=terraform apply`，直接调用 `ansible-playbook ansible/playbooks/cluster-nodes.yml`。所有输入输出透明无遮挡，Ansible 原生任务颗粒度细化到单个命令，天然支持重试与断点续跑。

### 失真 2：公有云生命周期与动态元数据脱节
- **AI 倾向**：AI 常常把在云上动态生成的变量（例如弹性公网 IP、动态分配的私网 IP、自动生成的 NLB DNS 域名）直接硬编码到后续的静态配置文件中。
- **灾难后果**：抢占式实例重建或重新创建 NLB 后，IP 发生变更，整套配置全线崩溃。
- **人工纠偏**：设计 **Terraform 动态 Inventory 机制**。在 Terraform 的 `inventory.tf` 中编写声明式渲染逻辑，直接捕获 Provider 实时返回的资源属性，动态构造带 Bastion ProxyJump 参数的 `hosts.yml`，彻底消除元数据割裂。

### 失真 3：死板套用通用模板导致的等待死锁（Wait Condition Deadlock）
- **AI 倾向**：在编写 Kubernetes 部署等待时，AI 机械地死记文档规则，例如认为“所有 Gateway 部署完后都必须等 `condition=Programmed`”。
- **灾难后果**：在特定的高级网络拓扑下，这一等待条件根本不可能达成，导致流水线无限挂死，最终超时退出。这引出了下面这个最具代表性的真实排障案例。

## 4. 真实案例复盘：Cilium HostNetwork Gateway 就绪排障

这是 FullOps 研发过程中最惊心动魄、也最体现技术深度的一个真实故障。

### 4.1 故障现象与阻断
在自动化部署 Kubernetes Gateway API 平台网关时，AI 编写了如下等待就绪的 Ansible 任务：

```yaml
# AI 初始生成的等待任务
- name: 等待 Gateway Accepted
  ansible.builtin.command: >-
    kubectl wait gateway platform-gateway -n gateway-test
    --for=condition=Accepted --timeout=45s

- name: 等待 Gateway Programmed
  ansible.builtin.command: >-
    kubectl wait gateway platform-gateway -n gateway-test
    --for=condition=Programmed --timeout=90s
```

在执行过程中，`Accepted` 顺利通过，但在 `等待 Gateway Programmed` 任务上，Ansible 持续等待直至 **90 秒超时彻底报错挂起**：

```text
fatal: [localhost]: FAILED! => {"changed": false, "cmd": ["kubectl", "wait", "gateway", "platform-gateway", "-n", "gateway-test", "--for=condition=Programmed", "--timeout=90s"], "delta": "0:01:30.123456", "msg": "timed out waiting for the condition on gateways/platform-gateway", "rc": 1}
```

### 4.2 深入底层原理排查
面对超时，很多人会盲目增加 timeout 时间，但即便改成 10 分钟依然超时。架构师介入后，打印了 Gateway 的底层状态（`kubectl get gateway platform-gateway -n gateway-test -o yaml`）：

```yaml
status:
  conditions:
  - lastTransitionTime: "2026-10-14T09:12:00Z"
    message: Gateway successfully scheduled
    reason: Accepted
    status: "True"
    type: Accepted
  - lastTransitionTime: "2026-10-14T09:12:00Z"
    message: Waiting for controller to assign addresses
    reason: Pending
    status: "False"
    type: Programmed
```

状态明确显示：`Programmed` 条件卡在 `Waiting for controller to assign addresses`！

**为什么 Controller（Cilium）不给 Gateway 分配地址？**
1. **常规云原生场景**：当部署 Gateway API 时，Controller 通常会创建一个 `type: LoadBalancer` 的 Service，等待云厂商（如阿里云 CCM）为其分配公网 IP（`status.loadBalancer.ingress`）。一旦外部 IP 填入，Gateway 的 `status.addresses` 得到填充，状态置为 `Programmed=True`。
2. **FullOps 架构的特殊性**：在 FullOps 中，为了追求极致的性能并降低公网绑定成本，我们在前端直接使用阿里云业务 NLB 跨可用区转发 HTTP 流量至各 Worker 节点的 8080 端口，同时为 Cilium 启用了 **HostNetwork 模式**（`gateway-api-hostnetwork-enabled: true`）。
3. **内核级根因发现**：在 Cilium v1.19.5 的 HostNetwork Gateway 实现中，Cilium Envoy 代理直接以 HostNetwork 方式监听节点的 8080 端口，其关联的 Service 仅仅是一个内部的 **`ClusterIP`** Service！由于它**永远不会去申请云厂商的 LoadBalancer，也永远不会产生外部 Ingress IP**，因此 Cilium 的 Gateway Controller 遵循规范，**永远不会将该 Gateway 的 `Programmed` 状态置为 `True`**！

AI 死板地套用了标准官方文档中的 `wait condition=Programmed` 规则，导致任务逻辑陷入了永久性死锁！

### 4.3 架构师人工纠偏与完美落地
明确了底层机制后，架构师重新设计了校验状态机：
1. 先读取 `cilium-config` 中的 `gateway-api-hostnetwork-enabled` 配置项；
2. 若未启用 HostNetwork，则沿用标准 `Programmed` 探测；
3. 若启用了 HostNetwork，**直接跳过对 Gateway Programmed 的死板检查**，转而利用 `jsonpath` 轮询检查底层 `CiliumEnvoyConfig` 是否成功在节点上分配了监听器（Listener 端口 `8080`）；
4. 同时加入 `rescue` 故障兜底诊断块，以便在出现非预期异常时抓取现场拓扑。

纠偏后的最终生产级 Ansible 代码如下：

```yaml
# 经过架构师深度纠偏与加固后的生产逻辑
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

    # 关键机制纠偏：
    # Cilium v1.19.5 的 host-network Gateway 使用 ClusterIP Service，
    # 不会产生 Service.status.loadBalancer.ingress，因此不能等待 Gateway Programmed=True。
    - name: 等待 Gateway Programmed
      ansible.builtin.command: >-
        kubectl wait gateway {{ platform_gateway_name }}
        -n {{ platform_gateway_namespace }}
        --for=condition=Programmed --timeout=90s
      changed_when: false
      when: cilium_gateway_hostnetwork.stdout | trim != 'true'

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

  rescue:
    - name: 收集 Gateway 阻断状态
      ansible.builtin.shell: |
        set -o pipefail
        kubectl get gateway {{ platform_gateway_name }} -n {{ platform_gateway_namespace }} -o yaml
      args:
        executable: /bin/bash
      register: platform_gateway_diagnostics
      changed_when: false
      failed_when: false

    - name: 中止并显示 Gateway 阻断状态
      ansible.builtin.fail:
        msg: |
          Gateway 未在限定时间内就绪。以下资源状态用于定位 Accepted 和 Programmed：
          {{ platform_gateway_diagnostics.stdout | default('未能读取 Gateway 诊断信息') }}
```

修复后，Ansible 自动化流水线在 15 秒内顺利检测到 Envoy 8080 监听器就绪，部署流畅通过。这一真实案例充分证明：**AI 负责提供敏捷的编码加速度，而架构师对于底层协议与云原生内核的深刻洞察，才是整个系统工程能够真正落地的最终基石。**

## 5. 工程效能提升度量

在引入 AI 驱动与严密架构约束的研发模式后，FullOps 项目取得了令人瞩目的效能收益指标：

| 评估维度 | 传统纯人工开发模式 | AI 协同 + 架构师约束模式 | 效能提升幅度 |
| :--- | :--- | :--- | :--- |
| **首版本交付周期** | 约 10 ~ 15 个工作日 | **2 个工作日** | **加速 500% ~ 700%** |
| **Ansible Playbook 编写** | 逐行手写模块参数，耗时 3 天 | AI 批量生成模板，耗时 2 小时 | **耗时缩短 90%** |
| **架构重构与调优成本** | 牵一发而动全身，通常放弃重构 | 通过单一事实源让 AI 秒级推导重写 | **重构阻力几乎归零** |
| **语法与配置失误率** | 人工打字容易拼错字段、缩进混乱 | 结合 Linter 与类型检查，语法准确率 99% | **低级语法错误彻底绝迹** |
| **核心精力分配** | 80% 精力在写语法，20% 在做设计 | **20% 设定边界规则，80% 攻坚底层与排障** | **工程师价值最大化释放** |
