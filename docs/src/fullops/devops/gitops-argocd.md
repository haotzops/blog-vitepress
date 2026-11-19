# Argo CD 声明式 GitOps 交付

在现代云原生架构中，**GitOps** 已经成为持续交付（CD）的事实标准。其核心思想是将整个系统的期望状态（Desired State）以声明式配置的形式版本化存储在 Git 仓库中，由集群内的自动化代理持续拉取比对，并主动驱动实际状态（Actual State）向期望状态收敛。

作为 Kubernetes 生态中最主流的 GitOps 控制器，**Argo CD** 的部署方式直接关系到底座平台的健壮度。FullOps 抛弃了黑盒化的 Helm Chart 安装方式，选择采用**固定版本 Kustomize 原生声明式清单**结合 **Server-Side Apply** 进行交付，并实现了**私有云 ACR 镜像拉取密钥的无缝自动绑定**与**从 GitLab 代码推送到集群状态闭环收敛**的完整链路。

## 声明式 GitOps 闭环架构

下图展示了从开发者在本地提交代码，到 GitLab 仓库触发 CI、私有镜像推送，再到 Argo CD 声明式同步集群状态的全流程：

## 为什么选择 Kustomize 原生清单而非 Helm？

在部署 Argo CD 这类平台级基础设施组件时，业界常在 Helm 与 Kustomize 之间做权衡：

| 维度 | Helm 部署方式 | Kustomize 原生声明式 (FullOps 方案) |
| :--- | :--- | :--- |
| **状态依赖** | 强依赖集群内的 Secret/ConfigMap 存储 Release 状态，若 release 元数据损坏或发生漂移极难恢复。 | **无状态原生清单**：所有期望状态纯粹由文件本身定义，直接向 APIServer 声明。 |
| **CRD 处理** | Helm 对超大 CRD（如 Application、AppProject 等）的升级处理一直存在历史包袱（CRD 无法通过 `helm upgrade` 自动修改字段）。 | Kustomize 与 `kubectl apply --server-side` 完美契合，原生支持超大复杂 CRD 的无缝升级与合并。 |
| **镜像重写能力** | 依赖 Chart 提供者是否预留了可配置的 `image.repository` 占位符。 | **声明式 Image 覆写**：Kustomize 原生 `images` 语义，无侵入重定向任何镜像源至内网私有仓库。 |
| **微调与 Patch** | 严重受制于官方 `values.yaml` 是否暴露了对应的配置参数。 | **原生 JSON 6902 / Strategic Merge Patch**：可针对任意资源的任意层级字段注入配置。 |

因此，FullOps 选择官方维护的固定版本原生 YAML 作为 Base，利用 Kustomize 进行内网化定制。

## 深入剖析 Argo CD Kustomize 声明式定制

在 `ansible/roles/gitops/tasks/argo-cd.yml` 中，Ansible 并不在本地硬编码一份庞大的静态清单，而是在运行时动态渲染 `argocd-kustomization.yml.j2`，以极简的代码完成深度定制：

```yaml
# ansible/roles/gitops/templates/argocd-kustomization.yml.j2
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: {{ argocd_namespace }}

resources:
  # 1. 声明式引用官方固化版本的原生安装基准
  - https://raw.githubusercontent.com/argoproj/argo-cd/{{ argocd_version }}/manifests/install.yaml

images:
  # 2. 将海外/外网镜像重写为阿里云私有 ACR 地址
  - name: quay.io/argoproj/argocd
    newName: {{ argocd_acr_prefix }}/argocd
    newTag: {{ argocd_version }}

patches:
  # 3. 对所有 Deployment 和 StatefulSet 注入私有镜像拉取密钥
  - target:
      kind: Deployment|StatefulSet
    patch: |-
      - op: add
        path: /spec/template/spec/imagePullSecrets
        value:
          - name: fullops-acr-pull

  # 4. 生产级安全：强制关闭不安全的明文模式
  - target:
      kind: ConfigMap
      name: argocd-cmd-params-cm
    patch: |-
      - op: add
        path: /data
        value:
          server.insecure: "false"
```

### 关键架构细节解读
1. **网络隔离与镜像拉取加速**：
   Kubernetes 节点运行在私网子网中，若直接拉取 `quay.io` 极易因网络抖动超时甚至遭遇 Docker Hub/Quay 频次限流。通过 Kustomize 的 `images` 指令，优雅地将镜像指向前序步骤已同步完毕的私有云仓库：
   ```
   quay.io/argoproj/argocd:v2.12.3  ==>  registry.cn-hangzhou.aliyuncs.com/fullops/argocd:v2.12.3
   ```
2. **声明式 Patch 注入**：
   无需修改上游官方 `install.yaml` 中的任何一行。利用 `target: kind: Deployment|StatefulSet`，一条规则即可自动给 `argocd-server`、`argocd-repo-server`、`argocd-application-controller` 等所有组件的 Pod 模板注入 `imagePullSecrets`。
3. **安全基线收敛**：
   通过 ConfigMap Patch 显式配置 `server.insecure: "false"`，确保外部通信全程采用 TLS 传输层加密。

## 突破瓶颈：Server-Side Apply 攻克 256KB 注解上限

在执行 `kubectl apply` 安装大型复杂系统（如 Argo CD、Cilium、Prometheus Operator）时，经常会遇到如下恶性报错：

```text
The CustomResourceDefinition "applications.argoproj.io" is invalid:
metadata.annotations[kubectl.kubernetes.io/last-applied-configuration]:
Too long: must have at most 262144 bytes
```

### 根本原因
传统的 Client-Side Apply 会将整个资源的完整定义以 JSON 字符串形式序列化后塞入 `metadata.annotations["kubectl.kubernetes.io/last-applied-configuration"]` 中。但 Kubernetes 的单个 Annotation 字符长度被强制限制在 256KB（262,144 字节）。现代 CRD 的 OpenAPI v3 Schema 动辄数百 KB 甚至超过 1MB，Client-Side Apply 必然因体积超标而惨遭 APIServer 拒绝。

### FullOps 的生产解法：`--server-side --force-conflicts`

在 `ansible/roles/gitops/tasks/argo-cd.yml` 中，明确启用了 Kubernetes 现代化的服务端应用模式：

```yaml
# ansible/roles/gitops/tasks/argo-cd.yml (局部)
- name: 应用 Argo CD 固定版本原生 manifest
  ansible.builtin.command:
    argv:
      - kubectl
      - apply
      - --server-side
      - --force-conflicts
      - -k
      - "{{ argocd_kustomize_dir.path }}"
  register: argocd_apply
  changed_when: "'created' in argocd_apply.stdout or 'configured' in argocd_apply.stdout or 'serverside-applied' in argocd_apply.stdout"
  delegate_to: localhost
  run_once: true
```

#### 技术优势
- **托管字段管理（ManagedFields）**：Server-Side Apply 彻底废弃了臃肿的 `last-applied-configuration` 注解，改由 APIServer 底层的 `managedFields` 跟踪字段所有权，彻底摆脱 256KB 容量桎梏。
- **强制冲突消除（`--force-conflicts`）**：由自动化控制机（Ansible）强行持有字段所有权，保证无论线上如何被外部控制器临时改动，都能以本地 Git 代码为准强制收敛。
- **沙箱化临时渲染目录**：通过 Ansible `tempfile` 在 `/tmp/fullops-argocd-xxxx` 动态创建目录，Apply 完成后立即执行 `state: absent` 彻底删除，不留任何临时垃圾文件。

## 私有 ACR 镜像密钥自动化绑定（`acr-pull-secret` Role）

在企业级私有云环境中，所有镜像均拉取自阿里云企业版或默认版 ACR。若每个 Namespace 或每个 Pod 部署时都要由开发人员重复书写 `imagePullSecrets`，不仅开发体验极差，更会因密码扩散导致安全不可控。

FullOps 设计了独立的 `acr-pull-secret` 角色，负责在任意目标命名空间自动化注水与绑定。

### 1. 动态生成 `.dockerconfigjson` 并创建 Kubernetes Secret

```yaml
# ansible/roles/acr-pull-secret/tasks/main.yml (局部)
- name: 生成 ACR dockerconfigjson
  ansible.builtin.set_fact:
    acr_pull_dockerconfigjson: >-
      {{ {'auths': {acr_pull_registry: {'username': acr_pull_username, 'password': acr_pull_password, 'auth': (acr_pull_username ~ ':' ~ acr_pull_password) | b64encode}}} | to_json | b64encode }}
  no_log: true

- name: 创建或更新 ACR image pull Secret
  ansible.builtin.command:
    argv: [kubectl, apply, -f, -]
    stdin: >-
      {{ {
        'apiVersion': 'v1',
        'kind': 'Secret',
        'metadata': {'name': acr_pull_secret_name, 'namespace': acr_pull_secret_namespace},
        'type': 'kubernetes.io/dockerconfigjson',
        'data': {'.dockerconfigjson': acr_pull_dockerconfigjson}
      } | to_nice_yaml(indent=2) }}
  register: acr_secret_apply
  no_log: true
```

### 2. 对 ServiceAccount 进行智能增量 Patch

创建了 Secret 之后，如何让该 Namespace 下的所有 Pod 自动拥有拉取权限？答案是**绑定至命名空间的默认 ServiceAccount（如 `default`）**。

在自动化处理已有 ServiceAccount 时，常见的错误是直接使用覆盖性更新，导致先前挂载的其他 Secret 被意外冲掉。FullOps 实现了精密的**分流原子追加机制**：

```yaml
# 1. 查询 ServiceAccount 当前已存在的 imagePullSecrets
- name: 读取指定 ServiceAccount 的 imagePullSecrets
  ansible.builtin.command:
    argv:
      - kubectl
      - get
      - serviceaccount
      - "{{ service_account_name }}"
      - --namespace
      - "{{ acr_pull_secret_namespace }}"
      - -o
      - jsonpath={.imagePullSecrets[*].name}
  register: acr_service_account_secrets
  changed_when: false
  no_log: true

# 2. 情景 A：当前完全为空，使用 strategic merge patch 进行初始化
- name: 为没有 imagePullSecrets 的 ServiceAccount 配置 ACR Secret
  ansible.builtin.command:
    argv:
      - kubectl
      - patch
      - serviceaccount
      - "{{ service_account_secret.service_account_name }}"
      - --namespace
      - "{{ acr_pull_secret_namespace }}"
      - --type=merge
      - --patch
      - "{{ {'imagePullSecrets': [{'name': acr_pull_secret_name}]} | to_json }}"
  when: service_account_secret.stdout | trim == ""
  no_log: true

# 3. 情景 B：当前已有其他 Secret，使用 JSON Patch 6902 原子向数组追加，绝不覆盖旧数据
- name: 向已有 imagePullSecrets 追加 ACR Secret
  ansible.builtin.command:
    argv:
      - kubectl
      - patch
      - serviceaccount
      - "{{ service_account_secret.service_account_name }}"
      - --namespace
      - "{{ acr_pull_secret_namespace }}"
      - --type=json
      - --patch
      - "{{ [{'op': 'add', 'path': '/imagePullSecrets/-', 'value': {'name': acr_pull_secret_name}}] | to_json }}"
  when:
    - service_account_secret.stdout | trim != ""
    - acr_pull_secret_name not in (service_account_secret.stdout | trim).split()
  no_log: true
```

一旦 `default` ServiceAccount 绑定了 `fullops-acr-pull`，该 Namespace 下所有新建的业务 Pod 即使不书写 `imagePullSecrets` 字段，K8s 准入控制器也会在创建时自动为其补全凭据，真正实现**“开箱即拉、无感鉴权”**。

## 交付验证与 Rollout 健康校验

Playbook 的最后一环并非执行完命令就盲目返回成功，而是通过阻塞式健康探测，确保 Argo CD 核心服务已完全达到 Ready 状态：

```yaml
- name: 等待 Argo CD server Ready
  ansible.builtin.command: kubectl rollout status deployment/argocd-server -n {{ argocd_namespace }} --timeout=600s
  changed_when: false
  delegate_to: localhost
  run_once: true

- name: 等待 Argo CD repo-server Ready
  ansible.builtin.command: kubectl rollout status deployment/argocd-repo-server -n {{ argocd_namespace }} --timeout=600s
  changed_when: false
  delegate_to: localhost
  run_once: true
```

通过严格的 600 秒超时间隔保障，一旦有镜像拉取失败、CrashLoopBackOff 或资源不足等异常，Ansible 将立即中断并高亮报错，保障上层交付流水线的极高可靠度。

## 总结

FullOps 的 GitOps 交付设计展示了高级云原生平台的典型架构范式：
- **声明式标准**：使用固定版本 Kustomize 原生清单，规避 Helm 状态黑盒与 CRD 升级痛点；
- **进阶底层运维**：借助 Server-Side Apply 彻底解决 256KB Annotation 字符上限；
- **无感安全体验**：通过 ServiceAccount 智能 JSON Patch，全自动下发 ACR 镜像访问凭据；
- **端到端闭环**：GitLab 触发、Runner 构建、ACR 存储、Argo CD 调协，形成完整高效的声明式交付闭环。
