
# 阿里云 CSI 与拓扑感知调度实践

在云原生生产架构中，无状态应用（Stateless Applications）的生命周期管理相对简单，而一旦涉及有状态工作负载（StatefulSet、数据库、Prometheus TSDB、GitLab 存储），持久化卷的动态制备（Provisioning）、安全挂载（Attaching）、快照备份以及多可用区容灾便成为决定系统稳定性的关键底座。

传统的静态挂载或者将云厂商 AccessKey 随意打入集群 Secret 的简陋方案，不仅存在极高的凭据泄露风险，更容易在跨可用区（Multi-AZ）调度时遭遇严重的存储死锁。FullOps 基于 **Alibaba Cloud Disk CSI 1.35.3** 与 **External Snapshotter v8.5.0**，结合 **Terraform ECS 实例 RAM Role** 纳管，实现了一套完全免静态秘钥、具备机房级拓扑感知调度的高可用存储系统。

本文将深入拆解 CSI 控制器与节点组件的分工协同、实例 RAM 角色的零信任鉴权、`WaitForFirstConsumer` 延迟绑定破解 AZ 调度的底层逻辑，以及生产级快照生命周期管理。

## 1. Kubernetes 存储演进与 CSI 双层架构

在早期 Kubernetes 版本中，各种公有云存储的驱动逻辑全部硬编码在 `kube-controller-manager` 与 `kubelet` 内部（即所谓的 In-tree 驱动）。这种方式导致任何一次云厂商驱动的 Bug 修复或 API 升级，都必须伴随整个 Kubernetes 控制面的大版本更新。

**CSI（Container Storage Interface）** 将存储插件从 Kubernetes 核心解耦为标准 gRPC 接口规范。

### 1.1 阿里云 CSI 组件拓扑与职责划分

阿里云 CSI 驱动在集群内部被划分为两个核心角色：**CSI Provisioner（集群控制面）** 与 **CSI Plugin（节点数据面）**。

### 1.2 阶段划分与调用职责表

| 操作阶段 | 对应 CSI 接口 | 负责组件 | 物理行为说明 |
| :--- | :--- | :--- | :--- |
| **卷创建 (Create)** | `CreateVolume` | `csi-provisioner` (Deployment) | 调用阿里云 OpenAPI 创建一块指定规格（如 ESSD PL1）、指定可用区、加密的云盘。 |
| **卷挂载 (Attach)** | `ControllerPublishVolume` | `csi-provisioner` (csi-attacher) | 调用阿里云 OpenAPI 将该云盘挂载（Attach）到目标 ECS 实例的虚拟 PCI 总线上，宿主机系统识别出 `/dev/vdb` 等新块设备。 |
| **设备预处理 (Stage)** | `NodeStageVolume` | `csi-plugin` (DaemonSet) | 运行在目标 Worker 宿主机上，将块设备格式化为指定的全局文件系统（如 `ext4`）并挂载到全局临时挂载点。 |
| **容器挂载 (Publish)** | `NodePublishVolume` | `csi-plugin` (DaemonSet) | 将全局格式化好的卷以 Bind Mount 方式绑定至 Pod 专有的容器根目录（如 `/var/lib/kubelet/pods/<pod-uid>/volumes/...`）。 |

## 2. 零静态凭据：RAM 角色与最小特权安全隔离

很多团队为了让 CSI 正常工作，最常见的偷懒做法就是在集群中创建一个包含阿里云主账号或子账号 `AccessKey_ID` 和 `AccessKey_Secret` 的 Kubernetes Secret。

这种做法存在巨大的安全隐患：
- 一旦集群 RBAC 存在弱权限，或者任意 Pod 发生逃逸，明文 AK/SK 将全量泄露，攻击者可直接控制整个云账号；
- 静态密钥长期不轮换，不符合金融等行业的合规审计标准。

### 2.1 实例 RAM 角色（Instance RAM Role）无感流转

FullOps 在 Terraform 基础设施代码中实践了 **完全零静态凭据** 的安全规范：

### 2.2 Terraform 最小权限策略实现

在 `terraform/ram.tf` 中，FullOps 明确将 CSI 的操作边界限定在 ECS 存储生命周期内，严禁授予超出范围的计算、网络或账单权限：

```hcl
resource "alicloud_ram_policy" "csi" {
  policy_name = "${var.project_name}-csi-policy"
  policy_document = jsonencode({
    Version = "1"
    Statement = [{
      Effect = "Allow"
      Action = [
        "ecs:AddTags",
        "ecs:AttachDisk",
        "ecs:CreateDisk",
        "ecs:CreateSnapshot",
        "ecs:DeleteDisk",
        "ecs:DeleteSnapshot",
        "ecs:DescribeDisks",
        "ecs:DescribeInstanceAttribute",
        "ecs:DescribeInstances",
        "ecs:DescribeSnapshots",
        "ecs:DetachDisk",
        "ecs:ModifyDiskAttribute",
        "ecs:ResizeDisk",
        "ecs:TagResources",
        "ecs:UntagResources"
      ]
      Resource = "*"
    }]
  })
}

# 绑定 ECS 服务承载角色
resource "alicloud_ram_role" "csi" {
  role_name   = "${var.project_name}-csi-role"
  assume_role_policy_document = jsonencode({
    Version = "1"
    Statement = [{
      Action    = "sts:AssumeRole"
      Effect    = "Allow"
      Principal = { Service = ["ecs.aliyuncs.com"] }
    }]
  })
}

# 为集群内所有节点挂载此 RAM 角色
resource "alicloud_ecs_ram_role_attachment" "csi" {
  for_each      = local.node_topology
  instance_id   = alicloud_instance.main[each.key].id
  ram_role_name = alicloud_ram_role.csi.role_name
}
```

通过这一套机制，集群内无需任何存放云凭据的 Secret 配置文件，CSI 驱动直接利用 ECS 内核本地的链路级元数据服务无缝获取短期令牌，彻底杜绝了秘钥泄漏的可能。

## 3. `WaitForFirstConsumer` 破解多可用区调度死锁

在多可用区（Multi-AZ）集群中，存储与计算调度的冲突是初学者最常踩入的“生产大坑”。

### 3.1 物理约束：云盘（EBS）是单可用区绑定的

在公有云底层物理硬件设计中，一块普通的 ESSD 云盘存在严格的物理机房限制：**位于可用区 A（cn-shenzhen-a）的物理云盘，只能挂载给处于同一可用区 A 的物理机或 ECS 实例，绝对无法跨机房、跨可用区挂载给可用区 B 或 C 的机器！**

### 3.2 `Immediate` 绑定模式的死锁灾难

在默认或旧版本的 StorageClass 中，`volumeBindingMode` 往往被设置为 `Immediate`（立即绑定）：

在 `Immediate` 模式下，一旦 PVC 被创建，CSI Provisioner 尚未感知 Pod 会被调度到哪台机器，只能根据自身算法在某一个可用区（比如 Zone A）盲目创建出一块云盘。而随后当 Pod 启动时，如果可用区 A 的节点 CPU 内存不足，或者 Pod 自身配置了反亲和（Anti-Affinity）规则，调度器将 Pod 安排到了可用区 B。此时，Kubelet 发起挂载必定遭遇物理阻断，Pod 将永久卡死！

### 3.3 `WaitForFirstConsumer`（延迟绑定）与拓扑感知救赎

FullOps 在 `kubernetes/storage/storageclasses.yaml` 中，将所有核心存储类的绑定模式强制声明为 **`WaitForFirstConsumer`**：

```yaml
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: fullops-disk
  labels:
    app.kubernetes.io/part-of: fullops-storage
provisioner: diskplugin.csi.alibabacloud.com
parameters:
  type: cloud_essd
  fstype: ext4
  encrypted: "true"
  performanceLevel: PL1
reclaimPolicy: Retain
volumeBindingMode: WaitForFirstConsumer
allowVolumeExpansion: true
---
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: fullops-disk-regional
  labels:
    app.kubernetes.io/part-of: fullops-storage
provisioner: diskplugin.csi.alibabacloud.com
parameters:
  type: cloud_regional_disk_auto
  fstype: ext4
  encrypted: "true"
  performanceLevel: PL1
reclaimPolicy: Retain
volumeBindingMode: WaitForFirstConsumer
allowVolumeExpansion: true
```

#### 底层执行机理剖析：

通过将“创建物理卷”的动作推迟到“调度器做出最终放置决策”之后，CSI 能够 100% 确保创建出的云盘与最终运行 Pod 的计算节点处于同一物理机房，彻底根治了跨可用区调度死锁问题。

> [!NOTE] 区域盘（Regional Disk）选型
> 对于极端高可用场景，FullOps 还预置了 `fullops-disk-regional`，其底层驱动类型为 `cloud_regional_disk_auto`。阿里云区域盘会自动在同地域不同可用区之间同步底层数据副本，允许 Pod 在单可用区故障时漂移到备用可用区节点并重新挂载，实现存储的跨机房容灾。

## 4. VolumeSnapshot 快照控制器与灾难恢复（DR）体系

对于任何承载生产业务的存储系统，若没有经过实战检验的快照与灾备流程，无异于在沙滩上筑城堡。

### 4.1 External Snapshotter 架构集成

FullOps 在部署 CSI 的同时，严格按规范安装了 Kubernetes SIG 官方的 **External Snapshotter v8.5.0** 标准 CRD 体系：
- `VolumeSnapshotClass`：定义快照类（类似 StorageClass，指明快照驱动与删除策略）；
- `VolumeSnapshot`：用户声明的快照请求（类似 PVC）；
- `VolumeSnapshotContent`：集群内部实际与底层阿里云快照关联的物理对象（类似 PV）。

在 `ansible/roles/alibaba-cloud-csi/tasks/main.yml` 中：

```yaml
- name: 安装 CSI Snapshot CRD
  ansible.builtin.command:
    argv:
      - kubectl
      - apply
      - --server-side
      - --force-conflicts
      - -f
      - "{{ item }}"
  loop:
    - "https://raw.githubusercontent.com/kubernetes-csi/external-snapshotter/{{ external_snapshotter_version }}/client/config/crd/snapshot.storage.k8s.io_volumesnapshotclasses.yaml"
    - "https://raw.githubusercontent.com/kubernetes-csi/external-snapshotter/{{ external_snapshotter_version }}/client/config/crd/snapshot.storage.k8s.io_volumesnapshotcontents.yaml"
    - "https://raw.githubusercontent.com/kubernetes-csi/external-snapshotter/{{ external_snapshotter_version }}/client/config/crd/snapshot.storage.k8s.io_volumesnapshots.yaml"
```

### 4.2 生产级快照备份与还原实战

#### 1. 定义快照类 VolumeSnapshotClass
```yaml
apiVersion: snapshot.storage.k8s.io/v1
kind: VolumeSnapshotClass
metadata:
  name: fullops-snapshot-class
driver: diskplugin.csi.alibabacloud.com
deletionPolicy: Retain
```

#### 2. 对正在运行的有状态卷发起快照声明
```yaml
apiVersion: snapshot.storage.k8s.io/v1
kind: VolumeSnapshot
metadata:
  name: prometheus-tsdb-snapshot
  namespace: monitoring
spec:
  volumeSnapshotClassName: fullops-snapshot-class
  source:
    persistentVolumeClaimName: prometheus-k8s-db-prometheus-k8s-0
```

一旦提交，`csi-snapshotter` 会自动拦截此请求，通过 OpenAPI 在阿里云底层创建快照：
```bash
# 查看快照就绪状态
kubectl get volumesnapshot -n monitoring
# 输出示例:
# NAME                       READYTOUSE   SOURCEPVC                             RESTORESIZE   AGE
# prometheus-tsdb-snapshot   true         prometheus-k8s-db-prometheus-k8s-0   20Gi          45s
```

#### 3. 灾难发生时：从快照重建全新 PVC
当原磁盘由于勒索病毒、人为误删或数据损坏需要恢复时，只需在新建 PVC 时将 `dataSource` 指向该快照：

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: restored-pvc
  namespace: monitoring
spec:
  storageClassName: fullops-disk
  dataSource:
    name: prometheus-tsdb-snapshot
    kind: VolumeSnapshot
    apiGroup: snapshot.storage.k8s.io
  accessModes:
    - ReadWriteOnce
  resources:
    requests:
      storage: 20Gi
```

CSI Provisioner 会自动在阿里云端通过指定的 Snapshot ID 创建一块完全复刻该时间点数据的新云盘，实现分钟级冷灾备还原。

## 5. 存储生命周期管理与 FinOps 成本护栏

在享受云盘带来的敏捷持久化能力时，SRE 还必须严密防范存储成本“黑洞”。

### 5.1 `reclaimPolicy: Retain` 与孤儿盘清理机制

查看 FullOps 的 StorageClass 配置，其回收策略均被显式设为 **`Retain`**：

> [!WARNING] 为什么不使用 `Delete`？
> 在生产环境中，若使用 `reclaimPolicy: Delete`，任何针对 PVC 的误操作（如开发误执行 `kubectl delete pvc`）都会导致 CSI 立即向阿里云下发 `DeleteDisk` 指令，底层的物理数据将被瞬间销毁且无法撤销！
> 
> 设置为 `Retain` 后，即使 PVC 被删除，底层对应的 PV 与阿里云实际的云盘仍会被完整保留（状态变为 `Released`），给运维留出最终的数据挽救空间。

### 5.2 动态在线扩容（Volume Expansion）

业务数据增长往往超出最初的容量规划。FullOps 的 StorageClass 原生开启了 `allowVolumeExpansion: true`。当存储空间不足时，无需停机：
1. 直接编辑 PVC 修改容量：`kubectl patch pvc alertmanager-data -n monitoring -p '{"spec":{"resources":{"requests":{"storage":"40Gi"}}}}'`；
2. CSI 的 `csi-resizer` 会自动调用阿里云底层 `ResizeDisk` 接口在线扩展块设备大小；
3. 随后宿主机节点上的 `csi-plugin` 会调用 `resize2fs` 动态扩展正在挂载的文件系统，整个过程业务完全无感知、零停机。
