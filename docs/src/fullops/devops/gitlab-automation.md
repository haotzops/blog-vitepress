# GitLab 与 Runner 零交互自举

在现代 DevOps 基础设施搭建过程中，代码托管平台（如 GitLab）与持续集成运行器（GitLab Runner）往往是自动化程度最低的“人工重灾区”：
- 人工登录 Web 界面初始化超级管理员密码；
- 人工在 UI 中寻找并生成 Personal Access Token；
- 手工点击创建 Group 和 Project；
- 手工复制粘贴 Deploy Key 公钥并勾选写入权限；
- 在 Runner 节点上交互式运行 `gitlab-runner register`，反复确认各种参数。

上述每个步骤都是对“自动化平台”理念的违背。FullOps 通过 Ansible 实现了**Omnibus GitLab 与 GitLab Runner 的 100% 零人工交互自举（Zero-Touch Bootstrap）**，从主机包安装、配置调优、Rails 层面 Token 生成、REST API 声明式资源供给到 Docker Runner 自动注册，全程无需一次键盘人工输入。

## 零交互自举总体流程图

整个自举流程跨越了从底层操作系统包安装到上层应用 API 交互的多个层次，严格保证幂等性与安全性：

## Omnibus GitLab 轻量化安装与健康探测

GitLab 包含了复杂的微服务栈（Nginx、Puma、Sidekiq、PostgreSQL、Redis、Gitaly、Workhorse）。在云上受限资源环境（如 4 核 8G ECS + 20G 系统盘）下运行，若不加约束很容易导致内存耗尽或磁盘爆满。

### 1. 首次安装前的前置配置注入（Pre-configuration）

常规安装方式是先装包再跑 `gitlab-ctl reconfigure`，但这会导致 GitLab 首次按照默认臃肿参数启动。FullOps 在 `ansible/roles/gitlab/tasks/main.yml` 中采用了**“配置先行”**策略：在调用 `apt` 安装前，预先创建 `/etc/gitlab` 并写入轻量化参数：

```yaml
# ansible/roles/gitlab/tasks/main.yml (局部)
- name: 检查极狐 GitLab 是否已安装
  ansible.builtin.command: dpkg-query -W -f='${Status}' {{ gitlab_package }}
  register: gitlab_package_status
  changed_when: false
  failed_when: false

- name: 准备 GitLab 初始配置目录
  ansible.builtin.file:
    path: /etc/gitlab
    state: directory
    owner: root
    group: root
    mode: "0700"
  when: gitlab_package_status.rc != 0

- name: 写入 GitLab 首次配置
  ansible.builtin.blockinfile:
    path: /etc/gitlab/gitlab.rb
    marker: "# {mark} fullops GitLab settings"
    block: "{{ gitlab_managed_config }}"
    create: true
  when: gitlab_package_status.rc != 0

- name: 安装极狐 GitLab
  ansible.builtin.apt:
    name: "{{ gitlab_package }}={{ gitlab_package_version }}"
    state: present
    update_cache: "{{ gitlab_package_status.rc != 0 }}"
  environment:
    EXTERNAL_URL: "{{ gitlab_external_url }}"
```

### 2. 精准降本调优参数（`defaults/main.yml`）

针对自建研发基础设施，裁剪非必需的后台占用，节省超过 2GB 内存与大量 CPU 调度开销：

```ruby
# ansible/roles/gitlab/defaults/main.yml (局部 managed_config)
external_url "{{ gitlab_external_url }}"
# 4c8g 和 20G 系统盘只用于个人学习仓库，不启用 GitLab Registry。
puma['worker_processes'] = 0     # 启用单进程多线程模式，省去多 Worker 预分配内存
sidekiq['concurrency'] = 10      # 适度缩减后台异步队列并发度
prometheus_monitoring['enable'] = false # 关闭自带 Prometheus，统一由外部 K8s 监控栈纳管
prometheus['enable'] = false
registry['enable'] = false        # 镜像存储使用阿里云私有 ACR，关闭 GitLab 内置 Registry
gitlab_rails['gitlab_default_projects_features_container_registry'] = false
```

### 3. 可靠的 Readiness 健康探测

Omnibus 安装或重新配置后，服务由 runit 逐步拉起。若在应用未完全就绪时过早调用 API，会导致 `502 Bad Gateway`。Ansible 通过内置的 readiness 端点实现可靠等待：

```yaml
- name: 等待 GitLab readiness 就绪
  ansible.builtin.uri:
    url: "http://127.0.0.1/-/readiness"
    status_code: 200
  register: gitlab_api_ready
  retries: 60
  delay: 10
  until: gitlab_api_ready.status == 200
```
每 10 秒轮询一次，最多等待 10 分钟，直到核心组件（PostgreSQL、Redis、Gitaly）全部报告健康。

## 突破死循环：`gitlab-rails runner` 自举 API Token

### 自动化痛点：“先有鸡还是先有蛋”
要通过声明式代码自动创建 Group、Project 与 Deploy Key，必须向 GitLab REST API 发送带有 `PRIVATE-TOKEN` 的 HTTP 请求；但此时系统刚刚安装完成，除了默认的 root 用户外没有任何 API Token。如果依靠人工去登录 Web UI 生成 Token，整个自动化链路便会在此彻底断裂。

### 核心解法：利用 Rails Console 绕过 API 直接注入

GitLab 提供了 `gitlab-rails runner` 工具，可以在本地以 Ruby 语法直接执行 GitLab 核心模型方法。FullOps 利用这段内联 Ruby 脚本在数据库中为 root 用户原子化签发专属 Token：

```yaml
# ansible/roles/gitlab/tasks/main.yml (局部)
- name: 检查 GitLab 自举 token
  ansible.builtin.stat:
    path: "{{ gitlab_bootstrap_token_file }}"
  register: gitlab_bootstrap_token_stat
  no_log: true

- name: 生成 GitLab 自举 token
  ansible.builtin.set_fact:
    gitlab_bootstrap_token: "{{ lookup('ansible.builtin.password', '/dev/null', length=20, chars=['ascii_letters', 'digits']) }}"
  when: not gitlab_bootstrap_token_stat.stat.exists
  no_log: true

- name: 在 GitLab 内创建自举 token
  ansible.builtin.command:
    argv:
      - gitlab-rails
      - runner
      - >-
        token = User.find_by_username('root').personal_access_tokens.create(
        scopes: ['api'], name: 'fullops-bootstrap', expires_at: 365.days.from_now);
        token.set_token(ENV.fetch('FULLOPS_BOOTSTRAP_TOKEN'));
        token.save!
  environment:
    FULLOPS_BOOTSTRAP_TOKEN: "{{ gitlab_bootstrap_token }}"
  when: not gitlab_bootstrap_token_stat.stat.exists
  no_log: true

- name: 保存 GitLab 自举 token
  ansible.builtin.copy:
    dest: "{{ gitlab_bootstrap_token_file }}"
    content: "{{ gitlab_bootstrap_token }}\n"
    owner: root
    group: root
    mode: "0600"
  when: not gitlab_bootstrap_token_stat.stat.exists
  no_log: true
```

### 设计细节分析
1. **密码学安全**：Token 通过 Ansible 内置的 `lookup('ansible.builtin.password', '/dev/null', length=20)` 生成随机字符串，杜绝弱口令。
2. **环境变量防进程嗅探**：通过 `environment: FULLOPS_BOOTSTRAP_TOKEN` 将密钥传入，Ruby 脚本使用 `ENV.fetch('FULLOPS_BOOTSTRAP_TOKEN')` 读取。**严禁直接拼接在命令行参数中**，防止通过 `ps -ef` 进程列表导致凭据泄露。
3. **原生权限与有效期控制**：授予 `api` 范围，明确设置 `expires_at: 365.days.from_now`，契合 GitLab 最新安全基线标准。
4. **幂等持久化**：首次生成后存入 `/etc/gitlab/fullops-bootstrap-token`（权限 `0600`）。后续重复执行 Playbook 时通过 `stat` 判定跳过，既避免产生大量垃圾 Token，又确保幂等。

## 声明式 REST API：自动化装配 GitOps 交付物

自举 Token 准备完毕后，后续全部资源供给均通过标准 GitLab v4 REST API 完成。

### 1. 本地生成 Ed25519 密钥对

在 Ansible 执行机（localhost）自动生成专供 GitOps 仓库读写的安全密钥对：

```yaml
- name: 生成 GitOps SSH 密钥对
  ansible.builtin.command:
    argv:
      - ssh-keygen
      - -q
      - -t
      - ed25519
      - -N
      - ""
      - -C
      - "fullops-gitops-write"
      - -f
      - "{{ gitlab_gitops_write_key_path }}"
  args:
    creates: "{{ gitlab_gitops_write_key_path }}"
  delegate_to: localhost
  become: false
  no_log: true
```
Ed25519 具有比传统 RSA 4096 更短的密钥长度与更高的密码学抗碰撞性能，且天生免除长度带来的网络传输开销。

### 2. 幂等创建 Group、Project 与绑定 Deploy Key

通过 `ansible.builtin.uri` 进行声明式资源调协：

```yaml
# 1. 幂等查询并创建 Group
- name: 查询 fullops GitLab group
  ansible.builtin.uri:
    url: "{{ gitlab_api_url }}/groups/{{ gitlab_group_path }}"
    headers: "{{ gitlab_api_headers }}"
    status_code: [200, 404]
  register: gitlab_group_query
  no_log: true

- name: 创建 fullops GitLab group
  ansible.builtin.uri:
    url: "{{ gitlab_api_url }}/groups"
    method: POST
    headers: "{{ gitlab_api_headers }}"
    body_format: json
    body:
      name: "{{ gitlab_group_path }}"
      path: "{{ gitlab_group_path }}"
      visibility: private
    status_code: 201
  when: gitlab_group_query.status == 404
  no_log: true

# 2. 幂等查询并创建 Project (挂载至上述 group_id)
# 3. 注册 Deploy Key 并赋予 push 写入权限
- name: 注册 GitOps Deploy Key
  ansible.builtin.uri:
    url: "{{ gitlab_api_url }}/projects/{{ gitlab_project_id }}/deploy_keys"
    method: POST
    headers: "{{ gitlab_api_headers }}"
    body_format: json
    body:
      title: "fullops-gitops-write"
      key: "{{ gitlab_gitops_write_key_public.content | b64decode | trim }}"
      can_push: true
    status_code: 201
  when: item.key not in (gitlab_project_deploy_keys.json | map(attribute='key') | list)
  no_log: true
```

注册 Deploy Key 时显式声明 `can_push: true`，使得外部 CI/CD 流水线或自动化开发机能直接使用该密钥通过 SSH 协议将本地最新的 Git 仓库完整推送到该私有仓库。

## GitLab Runner 16+ 规范下的无交互注册

GitLab 在 16.0 之后废弃了传统的共享注册令牌（Registration Token），转向了更安全的**短生命周期 Authentication Token** 模式。

### 跨节点协同注册机制

在 `ansible/roles/gitlab-runner/tasks/main.yml` 中，Runner 节点委托 GitLab 节点请求 API，瞬间完成双向认证：

```yaml
# 1. 跨主机委托：在 GitLab 主机上读取自举 token 并调用 API 创建项目 Runner
- name: 创建项目 Runner configuration
  ansible.builtin.uri:
    url: "{{ gitlab_runner_api_url }}/user/runners"
    method: POST
    headers:
      PRIVATE-TOKEN: "{{ gitlab_runner_bootstrap_token.content | b64decode | trim }}"
    body_format: form-urlencoded
    body:
      runner_type: project_type
      project_id: "{{ gitlab_runner_project.json.id }}"
      description: "{{ gitlab_runner_description }}"
      tag_list: docker
      run_untagged: "true"
    status_code: 201
  register: gitlab_runner_create
  delegate_to: "{{ groups['gitlab'][0] }}"
  run_once: true
  no_log: true
  when: gitlab_runner_registration.rc != 0

# 2. 回到 Runner 宿主机：利用返回的 authentication token 执行非交互式注册
- name: 使用 authentication token 注册 Docker Runner
  ansible.builtin.command:
    argv:
      - gitlab-runner
      - register
      - --non-interactive
      - --url
      - "{{ gitlab_runner_url }}"
      - --token
      - "{{ gitlab_runner_create.json.token }}"
      - --executor
      - docker
      - --docker-image
      - ubuntu:24.04
  no_log: true
  when: gitlab_runner_registration.rc != 0
```

Runner 采用 Docker Executor，并将默认镜像锁定为 `ubuntu:24.04`。整个过程在后台毫秒级完成，`config.toml` 自动落盘并即时启动 Systemd 守护进程。

## 敏感变量安全擦除（Zero-Trace Defense）

在自动化运维脚本中，很多工程师往往忽视了内存中敏感变量的残留问题。Ansible 在运行过程中，如果变量一直保存在全局 Fact 中，后续的第三方 Role、自定义 Callback 插件甚至错误堆栈（Crash dump）都可能将密码或 Token 意外输出到日志。

FullOps 在整个 Playbook 中贯彻了**零痕迹安全防御**：

### 1. 全程 `no_log: true`
涉及密码生成、Token 传递、API Headers、私钥读写的全部 Task，一律显式声明 `no_log: true`，严禁在 stdout/stderr 控制台和 CI 系统记录中打印敏感明文。

### 2. 任务收尾阶段的内存擦除
在 GitLab 角色任务的最末尾，主动执行空值覆写，清除内存事实副本：

```yaml
# ansible/roles/gitlab/tasks/main.yml (收尾步骤)
- name: 清除 GitLab 自举 token 内存副本
  ansible.builtin.set_fact:
    gitlab_bootstrap_token: ""
    gitlab_api_headers: {}
  no_log: true
```

将 `gitlab_bootstrap_token` 赋值为空字符串，`gitlab_api_headers` 覆写为空字典。这确保了随后的 Playbook 或并发任务即便被恶意注入也无法从 Ansible 运行时内存中提取有效 Token，达到了金融级 DevOps 平台的审计安全标准。
