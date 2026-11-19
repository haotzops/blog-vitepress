# pi-duel：Ghostty 终端里的 A/B 代码竞技场

> 一条命令派生平行宇宙：从当前会话与 Git HEAD 自动创建双 Worktree，通过 macOS Accessibility 自动化排布 Ghostty 三列等宽分屏，进行沉浸式 A/B 方案盲测与决斗。

在软件工程中，很多关键决策并不是简单的“对与错”，而是两种完全不同的技术权衡：
- **方案 A**：采用激进的零拷贝重构，性能更高但代码复杂度增加；
- **方案 B**：沿用既有设计模式平滑演进，向后兼容性极好，但留有部分技术债务；
- 或者，你想用两个不同的思考提示词、甚至让两个不同的底层模型来各自给出一版完整实现，现场对比二者的代码质量、测试覆盖与工程细节。

在过去，想要做这种对比极其折腾：你需要手动切分支、创建 Git Worktree、新开两个终端标签页、把刚刚在 Agent 里的对话上下文手工整理一份复制过去，再分别输入任务提示词……等比对完，还要手动清理临时分支与目录。

**`pi-duel`** 就是为了彻底抹平这一流程而生。

## 怎么用？一睹为快

在现代终端 **Ghostty** 中运行 Pi 时，当你在主会话里完成了前序需求讨论，只需敲入一行：

```text
/duel 用原生 fetch 替换 axios，补齐失败重试与超时控制
```

刹那之间，整个 Ghostty 窗口会自动向右连切两次分屏，并将整个屏幕等分成三列：

```text
┌─────────────────────────┬─────────────────────────┬─────────────────────────┐
│       Main Session      │         Worker A        │         Worker B        │
│                         │                         │                         │
│ Duel 20261018-a8f1 已启动│ [duel/20261018-a8f1/a]  │ [duel/20261018-a8f1/b]  │
│ 共同基准: 7e2f91a        │                         │                         │
│ A: branch=duel/.../a    │ 正在分析网络模块...       │ 正在设计重试策略...       │
│ B: branch=duel/.../b    │ 编写测试用例...          │ 编写单元测试...          │
│                         │                         │                         │
│ 等待 A/B 给出实现方案... │                         │                         │
└─────────────────────────┴─────────────────────────┴─────────────────────────┘
```

左侧是你的**控制主会话**，中间是 **候选 Worker A**，右侧是 **候选 Worker B**。两个 Worker 各自携带着主会话截至目前为止的完整上下文快照，在隔离的临时分支和工作目录中并驾齐驱！

## 核心设计与执行架构

整个 `pi-duel` 的执行流水线可以分为三个核心阶段：

```text
[用户输入 /duel <任务>] 
  │
  ├─ 1. 会话快照：提取当前 session 历史思考与上下文 (Seed Session)
  ├─ 2. 状态锁定：读取当前 Git HEAD 作为唯一干净基准 (baseCommit)
  │
  ├─ 3. Worktree 派生：创建 ~/.pi/agent/duels/<id>/a 与 b 两个物理隔离工作区
  ├─ 4. 自动化分屏：AppleScript 驱动 Ghostty (Cmd+D 两次 + Cmd+Ctrl+= 等宽排布)
  │
  └─ 5. 裁判交割：主会话持久化 duel-context，等待 A/B 给出方案并使用标准 Git 工具合并
```

### 1. 干净基准保证：不受工作区未提交脏代码污染

一个常见的困扰是：我在主工作区里已经改了一半代码、甚至有一些未跟踪的临时文件，这时派生出来的 A/B 候选会不会被污染？

`pi-duel` 的设计原则是：**绝对干净的基准隔离**。
- 派生分支 `duel/<id>/a` 和 `duel/<id>/b` 严格从当前的 `HEAD` 提交派生；
- 主工作区中 staged、unstaged 或 untracked 的任何修改，**一概不带入候选 Worktree**；
- 候选工作区完全独立，两套代码互不干扰，即使双方在各自分支上执行了任意代码编译、增删依赖甚至 `git reset`，都绝不会波及主工作区。

### 2. 上下文继承：不是从零开始，而是踩在巨人的肩膀上

在 `pi-duel` 派生时，Worker 不是冷启动的“陌生人”。

扩展会读取当前主会话的会话文件（`sourceSessionFile`）与当前叶子节点（`sourceLeafId`），通过会话裁剪算法提取出当前会话截至上一轮助理回复为止的所有思考、决策与探索历史，作为 `seedSessionFile` 灌入 Worker A 与 Worker B。

两个 Worker 都知道前面的项目背景与规范，省去了重新解释业务逻辑的巨大认知成本。

### 3. AppleScript 操控 Ghostty：把键盘自动化玩到极致

如何无缝在当前终端窗口里切出三列并排的交互式进程？

Ghostty 拥有极致的终端性能和现代化的分屏快捷键支持。`pi-duel` 借力 macOS 系统级的 `System Events`（需授予辅助功能权限 Accessibility），用一段精密的 AppleScript 实现了拟人化交互调度：

```applescript
on run argv
  set workerA to item 1 of argv
  set workerB to item 2 of argv
  
  tell application "Ghostty" to activate
  tell application "System Events"
    tell process "ghostty"
      -- 1. 触发快捷键 Cmd+D (向右切分分屏)
      key code 2 using {command down}
      delay 0.4
      
      -- 2. 粘贴 workerA 启动脚本并回车启动
      -- ...
      
      -- 3. 再次触发 Cmd+D 形成第三列
      key code 2 using {command down}
      delay 0.4
      
      -- 4. 粘贴 workerB 启动脚本并回车启动
      -- ...
      
      -- 5. 触发 Cmd+Ctrl+= (Ghostty equalize_splits 自动等宽平衡)
      key code 24 using {command down, control down}
    end tell
  end tell
end run
```

整个过程不到 1 秒钟，行云流水，没有任何窗口弹跳。如果运行环境不是 Ghostty 或未开启辅助功能，插件也会优雅降级，打印出独立的启动脚本路径供用户手动运行。

### 4. 决策与合并：Unix 哲学，主会话化身裁判官

Duel 启动后，主会话会收到一份结构化的上下文总结：

```text
Duel 20261018-a8f1 已启动。

任务：用原生 fetch 替换 axios，补齐失败重试与超时控制
共同基准：7e2f91a
控制工作区：/path/to/project
A：branch=duel/20261018-a8f1/a worktree=.../a session=...
B：branch=duel/20261018-a8f1/b worktree=.../b session=...

A/B 是同一任务的两个独立实现；
你可以使用普通文件与 Git 工具处理以上分支：
  git diff 7e2f91a..duel/20261018-a8f1/a
  git diff 7e2f91a..duel/20261018-a8f1/b
```

当两边 Worker 完成编码后，你不必凭感觉猜测谁更好。你只需要在主会话对 Agent 说：
> “请比较分支 A 和分支 B 的实现差异，重点关注边界异常处理和测试覆盖率，把最优的方案合并进来。”

主 Agent 即可使用普通的 `git diff`、`git merge` 或挑选提交，把胜出者的成果无缝收割回主干！

## 快速安装

```bash
pi install /path/to/pi-packages/duel
```

配置好 Ghostty 快捷键映射（`Cmd+D` 映射为 `new_split:right`，`Cmd+Ctrl+=` 映射为 `equalize_splits`），即可开启全新的双轨探索体验。
