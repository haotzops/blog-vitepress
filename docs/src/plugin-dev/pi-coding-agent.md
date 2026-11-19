# Pi Coding Agent 扩展生态导览

> 打造高度工程化、符合人机工程学的现代终端 AI 编程外骨骼。

[Pi (π)](https://github.com/earendil-works/pi-mono) 是一个以极简、高性能和高度可扩展著称的终端交互式 AI 编程助手（Coding Agent）。与沉重或封闭的图形化 Agent 方案不同，Pi 将控制权完整交还给开发者与终端，并提供了规范且强大的 Package 扩展体系。

为了消除日常编程中的信息黑盒、提高多方案决策效率并打磨更舒适的交互体验，我构建了这套围绕 Pi 的自研扩展矩阵。每个扩展都是一个自包含、符合官方规范的标准 Package，既能独立运行，又能协同构成完整的生产力外骨骼。

## 扩展矩阵总览

| Package | 核心定位 | 解决痛点 | 成果展示 |
| :--- | :--- | :--- | :--- |
| [**`pi-statusline`**](./pi/statusline.md) | 全能交互底栏仪表盘 | 解决上下文黑盒、配额不可知、生成速度与历史消耗无统计的问题 | 实时流式 TPS、双行 13 维像素级 Context 条、多平台配额聚合（Codex/OpenCode/DeepSeek/Tavily/Context7） |
| [**`pi-duel`**](./pi/duel.md) | Ghostty A/B 方案竞技场 | 解决技术选型与复杂重构难以并排直观比对、手工切分支繁琐的痛点 | 一键派生双 Worktree，通过 macOS Accessibility 自动排布 Ghostty 三列等宽分屏，基准零污染 |
| [**`pi-render`**](./pi/render.md) | 紧凑工具调用流渲染 | 解决 Agent 频繁调用工具导致的屏幕爆炸、刷屏丢失思考链的问题 | 单行状态指示灯、折叠态无声静默、展开悬挂缩进 `⎿`，完美保留 `edit` 原生交互式 Diff 预览 |
| [**`pi-luna-reserve`**](./pi/luna.md) | Codex 备用模型解锁器 | 解决 OpenAI Codex 隐藏的 Luna Reserve 备用额度无法直接在 Pi 中调用的问题 | 零凭证冗余，透明包装原生 Provider，无缝注入 `gpt-reserve` 深度思考模型 |

## 生态协同与架构哲学

这四个扩展在设计上贯彻了统一的工程哲学：

```text
  [交互与视觉体验]           [工作流与多方案决策]           [模型与算力底座]
   pi-render (极简输出)       pi-duel (Ghostty A/B 决斗)     pi-luna-reserve (备用推理)
          │                               │                             │
          └───────────────────────────────┼─────────────────────────────┘
                                          ▼
                             [pi-statusline 全能底栏仪表盘]
                         实时 TPS / 跨平台配额 / 双行 Context 条
```

1. **单一职责与高内聚**：每个 Package 都是一个具备独立 `package.json` 的标准模块，安装、卸载互不影响；
2. **零凭据扩散（Zero Credential Sprawl）**：
   - `luna` 绝不另存 API Key，完全继承官方已认证的 OAuth 会话；
   - `statusline` 的敏感凭据与 Cookie 使用 `git-agecrypt` 在仓库中实现透明非对称加密，本地工作区保持明文，Git 对象中始终处于加密状态；
3. **敬畏原生契约（Native Respect）**：
   - `pi-render` 不强行覆盖复杂的 `edit` 差异比对器，且不依赖任何私有 API；
   - `pi-duel` 调度 Ghostty 自动化后，把最终的 Diff 比对与分支合并完整留给标准的 Git 原生工具；
4. **极致性能与无阻塞体验**：
   - Git 状态变更扫描一律异步后台执行；
   - 百兆历史会话 Token 统计采用内存增量缓存与 `size + mtime` 探测，刷新耗时 < 1ms。

## 快速上手

按需安装本地 Package：

```bash
# 1. 终端全能底栏
pi install /path/to/pi-packages/statusline

# 2. A/B 方案分屏决斗
pi install /path/to/pi-packages/duel

# 3. 极简紧凑工具渲染
pi install /path/to/pi-packages/pi-render

# 4. 解锁 Codex 备用模型
pi install /path/to/pi-packages/luna
```

安装完成后，在 Pi 交互界面中输入 `/reload` 即可立即生效。

## 深入探索

欢迎逐一查阅各个扩展的详细技术实现与设计细节：

- [**pi-statusline：终端里的全能 Agent 仪表盘**](./pi/statusline.md)
- [**pi-duel：Ghostty 终端里的 A/B 代码竞技场**](./pi/duel.md)
- [**pi-render：极简优雅的 Agent 工具流渲染**](./pi/render.md)
- [**pi-luna-reserve：Codex 备用模型解锁器**](./pi/luna.md)
