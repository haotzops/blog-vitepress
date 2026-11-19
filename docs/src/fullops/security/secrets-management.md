# Gitleaks 与 RAM 凭据合规：云上零凭据与防泄密体系

在云计算与 DevOps 的浪潮中，**凭据泄露（Credential Leakage）**始终高居企业安全事件榜首。

研发或运维人员在编写代码、写 Terraform 清单或配置 Helm Chart 时，常常随手将云厂商的 AccessKey ID（如阿里云以 `LTAI` 开头的 AK）和 SecretKey、数据库密码、Git 访问令牌直接粘贴在代码中。一旦推送到 GitHub 或企业公开仓库，黑客自动化扫描器会在数秒内捕获并创建大量高配 GPU 实例进行挖矿，引发数十万元的欠费，甚至导致核心业务数据被勒索抹除。

在 FullOps 体系中，我们通过**代码防泄密双道门禁（Pre-commit + GitLab CI Gitleaks）**、**云原生零凭据设计（阿里云 RAM 实例角色 + CSI 自动 STS）**以及**敏感变量本地模板分离原则**，构建了一套立体化的凭据安全治理体系。

## 1. 凭据防泄密体系全景

## 2. 代码提交防泄密双道门禁

防范凭据泄露的最有效策略是**安全左移（Shift-Left Security）**：在机密离开开发者电脑之前，就将其拦截在萌芽状态。

### 2.1 第一道门禁：本地 Git Hook（Pre-commit）

在 FullOps 根目录的 `.pre-commit-config.yaml` 中，配置了官方 Gitleaks 钩子：

```yaml
repos:
  - repo: https://github.com/gitleaks/gitleaks
    rev: v8.30.1
    hooks:
      - id: gitleaks
```

开发者在本地执行 `git commit` 时，Git 会自动触发该 Hook 对本次暂存区（Staged Changes）进行正则表达式与熵值分析：
- 一旦匹配到 AK/SK、私钥块或密码赋值，commit 操作被物理打断并报错；
- 杜绝“误把包含密码的测试文件提交进本地 Git 历史，事后覆水难收”的问题。

### 2.2 第二道门禁：GitLab CI 流水线强校验

如果某些开发者在本地使用了 `--no-verify` 绕过了本地钩子，GitLab CI 的服务端门禁将作为兜底底线。

在 `.gitlab-ci.yml` 中：
```yaml
workflow:
  rules:
    - if: '$CI_PIPELINE_SOURCE == "merge_request_event"'
    - if: '$CI_COMMIT_BRANCH == "dev" || $CI_COMMIT_BRANCH == "main"'

secret_scan:
  image: zricethezav/gitleaks:v8.24.2
  stage: test
  script:
    - gitleaks detect --source . --redact --no-banner
```
任何 Merge Request 产生或推送分支时，`secret_scan` 容器会自动对全仓库代码进行深度扫描。参数 `--redact` 会在 CI 输出中对发现的密钥进行打码混淆，防止 CI 运行日志变成新的凭据泄露源；如果扫描不通过，流水线判定为失败，合并通道立刻锁死。

### 2.3 严苛且实用的规则库（`.gitleaks.toml`）

FullOps 结合阿里云技术生态定制了专属规则，严防云厂商特有模式：

```toml
# Gitleaks configuration for fullops
# 针对阿里云 AccessKey ID (LTAI 开头，长度 16~24)
[[rules]]
  id = "alicloud-access-key"
  description = "Alicloud AccessKey ID (LTAI prefix)"
  regex = '''LTAI[A-Za-z0-9]{12,20}'''
  tags = ["key", "alicloud"]

# 针对阿里云 SecretKey
[[rules]]
  id = "alicloud-secret-key"
  description = "Alicloud SecretKey (base64 30-char)"
  regex = '''(?i)alicloud_secret_key["'\s:=]+([A-Za-z0-9/+=]{30})'''
  tags = ["key", "alicloud"]

# 针对 SSH / TLS 私钥块
[[rules]]
  id = "private-key-block"
  description = "Private key block (BEGIN ... PRIVATE KEY)"
  regex = '''-----BEGIN [A-Z ]*PRIVATE KEY-----'''
  tags = ["key", "pem"]

# 针对 Kubernetes Bearer Token
[[rules]]
  id = "kubeconfig-token"
  description = "Kubernetes bearer token"
  regex = '''(?i)token["'\s:=]+([A-Za-z0-9._-]{100,})'''
  tags = ["token", "k8s"]

# 生产级通用密码匹配（带白名单占位符豁免）
[[rules]]
  id = "generic-password-assignment"
  description = "Generic password assignment in shell/yaml"
  regex = '''(?im)^\s*(?:export\s+)?[A-Z0-9_]*(?:password|passwd|pwd)[A-Z0-9_]*\s*[:=]\s*["']?([A-Za-z0-9._~+/=-]{8,})["']?\s*(?:#.*)?$'''
  tags = ["password"]
  [rules.allowlist]
    regexes = [
      '''FILLED_BY_OPERATOR''',
      '''CHANGE_ME''',
      '''changeme''',
      '''example''',
      '''placeholder''',
      '''your-.*-here''',
    ]
```
> [!TIP] 工程白名单设计哲学
> 静态扫描最怕误报。通过在 `allowlist` 中定义标准占位符（如 `FILLED_BY_OPERATOR`、`CHANGE_ME`），既保证了示例文档与模板能够合规通过 CI，又对真实的硬编码明文密码保持高压态势。

## 3. 云上零凭据实践：RAM 实例角色与 CSI 自动化授权

在 Kubernetes 中使用阿里云云盘 CSI 驱动时，存储插件需要频繁调用阿里云 OpenAPI 挂载磁盘、卸载磁盘和创建快照。

### 3.1 传统方案的缺陷（Static AK/SK）
以往的做法是：在阿里云控制台创建一个 RAM 子账号，导出静态的 AccessKey ID 和 AccessKey Secret，再将 Base64 编码后的 Secret 写进 Kubernetes 集群的 Secret 对象中挂载给 CSI Pod。
- **致命缺点**：
  1. 静态凭据永不过期，一旦泄露终身可用；
  2. 运维人员离职或轮转凭证时，必须全量重启集群组件，运维成本巨大；
  3. 违反了金融与合规审计中的“零静态密钥落地”准则。

### 3.2 FullOps 的生产解法：实例 RAM 角色（Instance RAM Role）

FullOps 在 `terraform/ram.tf` 中以纯代码化方式定义了最小权限的云原生角色链条：

#### Step 1：定义 CSI 专用的细粒度最小权限策略
```hcl
resource "alicloud_ram_policy" "csi" {
  policy_name = "${var.project_name}-csi-policy"
  policy_document = jsonencode({
    Version = "1"
    Statement = [{
      Effect = "Allow"
      Action = [
        "ecs:AttachDisk",
        "ecs:CreateDisk",
        "ecs:DeleteDisk",
        "ecs:DescribeDisks",
        "ecs:DetachDisk",
        "ecs:ModifyDiskAttribute",
        "ecs:ResizeDisk",
        "ecs:CreateSnapshot",
        "ecs:DeleteSnapshot",
        "ecs:DescribeSnapshots"
      ]
      Resource = "*"
    }]
  })
}
```
严格限定仅开放云盘与快照相关 Action，绝不赋予如 `ecs:RunInstances`、`ecs:StopInstance` 等可能越权关机或创建额外 VM 的危险权限。

#### Step 2：创建受信给 ECS 服务的 RAM Role
```hcl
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
  force = true
}
```

#### Step 3：将 RAM Role 绑定至所有集群节点
```hcl
resource "alicloud_ecs_ram_role_attachment" "csi" {
  for_each      = local.node_topology
  instance_id   = alicloud_instance.main[each.key].id
  ram_role_name = alicloud_ram_role.csi.role_name
}
```

#### Step 4：CSI 插件自动换取 STS 临时令牌（零感知、免配置）
ECS 实例一旦绑定了 RAM 角色，云底座会为该虚拟机注入专有的链路本地元数据服务（`100.100.100.200`）。
阿里云 CSI 驱动在启动时，检测到宿主机具备 RAM 角色，无需任何 AK/SK 配置文件，直接通过内网 HTTP 请求：
```bash
curl http://100.100.100.200/latest/meta-data/ram/security-credentials/<role-name>
```
元数据服务会返回临时 SecurityToken、AccessKeyId、AccessKeySecret 及有效时长。CSI 驱动利用该临时令牌访问阿里云 OpenAPI，并在过期前由系统守护进程自动静默刷新。

**整个生命周期中，磁盘上没有任何明文密钥，Git 仓库中没有任何凭据，从源头消灭了泄漏可能！**

## 4. 敏感变量本地化与模板分离原则

在配置管理（Ansible）和基础设施即代码（Terraform）中，并非所有变量都是平台级角色可以解决的（例如企业内部 LDAP 密码、Grafana 初始管理员密码、对外 Webhook 地址等）。

FullOps 确立了严格的**变量分层与模板分离规范**：

```text
fullops/
├── ansible/
│   └── inventories/production/group_vars/all/
│       ├── vars.yml.example     # [入 Git] 结构模板，所有敏感值写 FILLED_BY_OPERATOR
│       └── vars.yml             # [严格 Git 忽略] 本地真实环境凭据，权限 0600
├── terraform/
│   ├── terraform.tfvars.example # [入 Git] IaC 变量模板
│   └── terraform.tfvars         # [严格 Git 忽略] 实际执行变量，存储在安全机密库
└── .gitignore                   # 显式忽略 *.tfvars, vars.yml, *.key, kubeconfig
```

### 4.1 校验机制防穿透
在自动化 Playbook 执行前，Ansible 会显式执行变量断言检查（Assert）：
```yaml
- name: 检查 Alertmanager webhook 配置
  ansible.builtin.assert:
    that:
      - monitoring_alertmanager_webhook_url is string
      - monitoring_alertmanager_webhook_url | trim | length > 0
    fail_msg: "请在 ansible/inventories/production/group_vars/all/vars.yml 中填写 alertmanager_webhook_url。"
    quiet: true
```
如果运维人员直接使用空模板或遗漏配置，流水线会优雅终止并给出明确指引，绝不会尝试向集群写入脏数据。

## 5. 面试高频问题与 SRE 最佳实践

### Q1：研发不小心把阿里云 AK/SK commit 到了公共 GitHub 仓库，即便立即删除了文件再次 push，这样安全吗？你该如何紧急应对？
> **标准回答**：
> 1. **极度不安全**：Git 是按提交快照记录历史的，单纯的新提交删除文件并不会抹除历史 Commit 中的数据；此外，黑客的自动化爬虫在 push 后的几秒内就会拉取该 Commit 并将 AK 存入漏洞利用库。
> 2. **SOP 应急响应四步法**：
>    - **第一步：立即吊销（Revoke Immediately）**：立刻登录阿里云 RAM 控制台，直接“禁用”或“彻底删除”该 AccessKey，使其在云端瞬间失效，掐断攻击窗口；
>    - **第二步：审计追踪（Audit ActionTrail）**：开启阿里云操作审计（ActionTrail），拉取过去 24 小时内使用该 AK 发起的所有 API 调用记录，排查是否被创建了未知 ECS 实例、修改了安全组、添加了后门 RAM 账号或下载了 OSS 桶数据；
>    - **第三步：清理损失与加固**：销毁攻击者恶意拉起的挖矿实例或绑定的后门资源；
>    - **第四步：重写 Git 历史并建立防线**：使用 `git filter-repo` 或 BFG Repo-Cleaner 从本地所有分支和 Tags 中彻底擦除该历史提交记录，强制推送（Force Push）；在项目中立即部署 Pre-commit 与 GitLab CI Gitleaks 静态扫描，杜绝二次发生。

### Q2：使用实例 RAM 角色相比于传统的静态凭据，有哪些架构优势？
> **标准回答**：
> 1. **无静态凭据落地**：虚拟机磁盘和代码仓库中不存放任何持久化 AK/SK，消除了代码泄露和镜像泄露导致凭据丢失的风险；
> 2. **自动轮转与时效控制**：由底层元数据服务下发的 STS 临时令牌有效期短，即便临时 Token 被内存抓取，也会在很短时间内自动失效；
> 3. **生命周期绑定**：权限直接与 ECS 实例挂钩，实例释放时权限自然终止；配合最小权限原则（PoLP），策略变更直接在 RAM 控制台或 Terraform 中生效，无需对容器应用执行侵入式改造。
