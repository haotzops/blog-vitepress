# 插件与扩展开发导览

> 打造顺手、高效且直击痛点的开发者专属工具链。

开发者的工作流往往由日常高频使用的宿主工具所定义——从终端里的交互式 AI Coding Agent，到新一代高性能代码编辑器，再到本地第二大脑知识库。

然而，没有任何开箱即用的软件能够百分之百契合个人的思考习惯与效率追求。**插件与扩展开发**，正是我将通用工具深度定制为“生产力外骨骼”的实践主场。

本专栏聚焦于三大领域的定制扩展实践：

## 1. Pi Coding Agent 扩展生态

围绕现代极简终端 AI 助手 [Pi (π)](https://github.com/earendil-works/pi-mono) 构建的自研扩展矩阵，旨在打磨高密度、低延迟、深度掌控的终端 AI 交互体验：

- [**pi-statusline · 全能终端底栏**](/plugin-dev/pi/statusline)：实时 TPS 测速、多平台订阅配额（Codex / OpenCode / DeepSeek）、全生命周期 Token 滚动统计与 13 维双行上下文可视化条；
- [**pi-duel · Ghostty A/B 竞技场**](/plugin-dev/pi/duel)：一条命令派生双 Worktree，通过 macOS Accessibility 自动化排布 Ghostty 三列等宽分屏，进行沉浸式方案盲测；
- [**pi-render · 极简工具流渲染**](/plugin-dev/pi/render)：消除刷屏噪声，单行紧凑状态灯与悬挂折角缩进，同时完美保留原生交互式有状态 Diff 预览；
- [**pi-luna-reserve · Codex 备用模型**](/plugin-dev/pi/luna)：零凭据冗余与透明包装，在 Pi 中一键激活 OpenAI Codex 的 Luna Reserve 深度推理额度。

查看完整导览：[**Pi Coding Agent 扩展生态总览**](/plugin-dev/pi-coding-agent)

## 2. Zed IDE 插件开发

在现代化高并发 Rust 编辑器 Zed 生态中突破极其有限的扩展接口限制：

- [**在 Zed 刷 LeetCode**](/plugin-dev/zed-ide)：自制轻量 LSP 与 CodeLens 协议桥接，实现“一行注释即开刷”的极简交互体验。

## 3. Obsidian 插件生态

探索本地双链知识库的高阶自动化与自定义工作流：

- [**Obsidian 导览**](/plugin-dev/obsidian)：基于 Markdown 与本地优先哲学的扩展探索。
