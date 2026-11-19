# pi-render：极简优雅的 Agent 工具流渲染

> 告别冗长滚屏与噪声方块：为终端 Coding Agent 打造高信噪比的单行紧凑工具调用流，智能折叠静默成功结果，并完美保留复杂 Diff 交互。

在日常使用终端 Coding Agent 时，你是否经常被这种场景困扰？
- Agent 为了找一个文件，连续执行了 5 次 `find` 和 `grep`，终端瞬间被五六个带有粗边框、多行元数据的庞大“工具卡片”塞满；
- 执行一个简单的 `ls` 或 `git status`，成功的输出占了整整一屏，把上一条关键的用户提问和模型的深度思考链硬生生顶出了可视区；
- 但如果粗暴地把所有工具调用都隐藏起来，你又无法获知 Agent 究竟跑了什么命令、检查了哪个文件范围、是不是卡在了某个死循环指令上；
- 更糟的是，一些自定义主题插件为了“好看”，把最核心的 `edit` 差异对比（Diff）也简化成普通文本，丢失了语法高亮、增删行号和交互式折叠能力。

为了兼顾**“极致的信息紧凑度”**与**“关键上下文的无损呈现”**，我开发了 **`pi-render`**。

## 视觉对比：从“屏奴”到“沉浸”

先来看看在真实开发场景下的视觉对比：

### 优化前（原生多行冗余卡片）

```text
┌─ bash ────────────────────────────────────────────────────────┐
│ $ pnpm test:unit --run                                        │
│                                                               │
│ pass src/core.test.ts (12 tests) 24ms                         │
│ pass src/utils.test.ts (8 tests) 15ms                         │
│ Test Files  2 passed (2)                                      │
│      Tests  20 passed (20)                                    │
│   Duration  1.42s                                             │
└───────────────────────────────────────────────────────────────┘
┌─ read ────────────────────────────────────────────────────────┐
│ Path: src/config.ts                                           │
│ Lines: 1-120                                                  │
└───────────────────────────────────────────────────────────────┘
```
仅仅两个常规操作，就占据了 20 多行终端高度。

### 优化后（pi-render 紧凑单行流）

```text
● $ pnpm test:unit --run Took 1.4s
● read src/config.ts :1-120
● grep /DATABASE_URL/ in .env.example
● write src/services/db.ts (84 lines)
```
不仅垂直高度被压缩到了原来的 **1/5**，关键的执行状态（状态圆点）、命令主体、定位参数（行号、检索词、行数）和真实耗时全部一览无余！

## 核心设计与巧思

整个 `pi-render` 遵循三大核心原则：

```text
Agent 发起工具调用
  │
  ├─ 是否属于紧凑工具集 (read / bash / write / grep / find / ls)？
  │    ├─ 否 (如 edit) ──> 完全放行，保留原生交互式有状态 Diff 预览器
  │    └─ 是 ───────────> 应用 pi-render 单行紧凑布局
  │
  └─ 执行状态处理：
       ├─ 运行中 ──> 黄色脉冲 ● 与关键参数单行摘要
       ├─ 成功 ────> 绿色 ● 与耗时统计，折叠态输出完全静默不占高度
       ├─ 失败 ────> 红色 ● 与错误堆栈高亮展示
       └─ 展开 ────> 通过 HangingText 渲染 ⎿ 缩进输出与超长截断提示
```

### 1. 成功即静默，展开即精美

对于 `read`、`find`、`grep`、`write` 以及成功的 `bash` 命令，当它们顺利完成时，**没有消息就是最好的消息**。`pi-render` 将成功的输出结果在折叠态下直接静默为 `emptyResult`，不留任何多余的空白行。

而当用户需要审视细节（按下展开快捷键或开启审查）时，`pi-render` 专门设计了 `HangingText`（悬挂缩进文本组件）：

```text
● $ git status -s Took 0.2s
  ⎿ M  docs/src/plugin-dev/pi/render.md
    ?? docs/src/plugin-dev/pi/luna.md
    [Truncated: showing 2 of 2 lines]
```

- 首行带有微雕般的 `⎿ ` 引导折角符号；
- 后续行自动 ANSI/宽字符感知对齐到缩进列；
- 如果输出超长被裁剪，末尾会自动附带醒目的 `[Truncated: showing X of Y lines]` 提示标签。

### 2. 精准外科手术：为什么唯独放过 `edit`？

在 Pi 的生态中，`edit` 工具是体验的灵魂：它包含了一个极其精巧的、具备有状态（Stateful）的终端 Shell 差异预览器，能够在命令行里像 GitHub PR 一样高亮对比修改前后的代码行、处理多块变更和上下文折叠。

如果为了追求统一的“紧凑”，把 `edit` 也强行抹成单行，代码审查的体验将大打折扣。

`pi-render` 展现了极强的克制与敬畏：
```typescript
const COMPACT_TOOLS = new Set([
  "read",
  "bash",
  "powershell",
  "write",
  "grep",
  "find",
  "ls",
]);

export default function piRenderExtension(pi: ExtensionAPI) {
  pi.registerToolRenderer((toolName, next) => {
    // 遇到非目标工具（特别是 edit），直接返回原始 next()，零侵入
    if (!COMPACT_TOOLS.has(toolName)) {
      return next();
    }
    // ...
  });
}
```
这种针对性的裁剪，让终端既获得了极简的信息密度，又完整保留了最高价值的代码审查能力。

### 3. 零私有 API 依赖：健壮且可持续升级

很多 CLI 美化插件喜欢走捷径：直接通过相对路径 `import` 宿主程序的内部私有未导出模块。一旦宿主程序小版本迭代、重构内部目录，插件就会瞬间崩溃。

`pi-render` 严格基于 Pi 官方公开的稳定扩展契约：
- 渲染挂载使用公共的 `pi.registerToolRenderer()`；
- UI 绘制基于通用的 `@earendil-works/pi-tui`（`Container`、`Text`、`visibleWidth`、`wrapTextWithAnsi`）；
- 兼容所有 Pi 原生事件流（流式输出、`Ctrl+E` 全局展开、终端鼠标滚轮支持）。

这种纯粹的黑盒契约设计，保证了在未来 Pi 无论怎么升级，`pi-render` 都能坚如磐石。

## 快速安装与体验

单次运行调试：
```bash
pi -e /path/to/pi-packages/pi-render
```

持久化安装到个人配置：
```bash
pi install /path/to/pi-packages/pi-render
```

修改代码后，在 Pi 交互界面中输入 `/reload` 即可无感刷新。
