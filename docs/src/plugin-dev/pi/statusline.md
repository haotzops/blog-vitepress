# pi-statusline：终端里的全能 Agent 仪表盘

> 在终端底部打造高密度的交互底栏：实时生成速度（TPS）、多平台订阅配额、全生命周期 Token 滚动统计，以及像素级可视化的双行上下文构成条。

在重度使用终端 AI Coding Agent（如 [Pi](https://github.com/earendil-works/pi-mono)）的过程中，开发者常常面临一种**“盲盒感”**：
- 模型正在慢悠悠吐字，当前生成速度是多少 TPS？是不是遇到服务降级了？
- 上下文窗口到底被什么占满了？是 System Prompt 太长、挂载的 MCP Tool 太多，还是历史对话里的工具执行输出超标？
- 我的 OpenAI Codex 额度、OpenCode Go 配额、Tavily 搜索和 DeepSeek 账户还剩多少余额？
- 今天、这周、这个月，我在这台机器上的所有 Session 里到底消耗了多少 Token？
- 当前 Git 工作区是干净的吗？AI 刚刚这轮修改新增和删除了多少行代码？

为了彻底告别这种黑盒状态，我开发了 **`pi-statusline`**——一个专为 Pi 设计的原生 Footer 状态扩展。它将关键的系统遥测、上下文构成与多服务配额优雅地聚合在终端底部。

## 成果亮点速览

让我们先来看看它在日常交互中展现的信息密度与视觉表现：

```text
󰉋 blog-vitepress  main ● +42 -12 │  24.8k / 200k (12%) │ 󰓅 58.4 tps │ $0.038 (cache 82%) │ 5h 92% (3h12m) │ wk 84% (4d) │ Tavily 320/1000 │ D: 1.2m W: 6.8m M: 24.5m
██████████████████████████████████████████████████████████████████████████████████████████████████████████
[prompt 3.2k] [systool 1.1k] [mcp 2.4k] [memory 800] [skills 1.5k] │ [user 1.2k] [agent 4.6k] [thinking 3.1k] [output 6.8k]
```

整个状态栏分为**指标信息区**与**双行上下文环绕条**，具备以下核心能力：

1. **瞬时生成速度（Live TPS）**：基于流式 Delta 窗口精准计算，中文（CJK）智能加权，结束时保留最后一次真实瞬时速率；
2. **多平台配额与余额聚合**：
   - **OpenAI Codex**：自动提取 5 小时滚动配额、每周配额及重置倒计时，独家支持识别并展示 **Luna Reserve** 专属额度；
   - **OpenCode Go**：通过 Cookie 自动化获取滚动与按周配额，故障时支持优雅降级标记；
   - **DeepSeek**：自动查询当前 API 账户的实时人民币（CNY）余额；
   - **Tavily / Context7**：实时监控搜索额度与文档检索调用计数。
3. **跨会话历史 Token 聚合（Session Token Totals）**：增量扫描本地全部历史会话，提供 24h / 7d / 30d 滚动消耗总览；
4. **全景上下文解析条（Two-line Visual Context Bar）**：把上下文精准拆解为 13 个色彩分明的细分块，一眼看清 System Prompt、MCP、Memory、Agent Thinking 和 Tool Output 的占比。

## 核心设计与硬核实现

### 1. 像素级上下文拆解：拒绝“糊成一团”

市面上的 Context Bar 大多只是一个单色的百分比进度条。但对重度开发者来说，**“是谁占了上下文”**远比“占了百分之几”更关键。

`pi-statusline` 将上下文划分为两大阵营、13 个独立维度：

```text
┌─────────────────────────────────┬─────────────────────────────────┐
│       Prompt 侧（系统与静态基座）       │       Message 侧（动态会话轨迹）       │
├─────────────────────────────────┼─────────────────────────────────┤
│ • prompt  : 基础系统提示词 Shell   │ • user    : 用户输入内容        │
│ • systool : 内置核心工具定义       │ • agent   : 助理回复正文        │
│ • custool : 自定义扩展工具定义     │ • thinking: 深度思考链内容      │
│ • mcp     : 外部 MCP 工具协议      │ • tcall   : 工具调用参数        │
│ • memory  : AGENTS / 记忆文件   │ • output  : 工具执行结果输出    │
│ • skills  : 技能描述元数据         │ • ext     : 扩展自定义注入消息  │
│                                 │ • compact : 历史压缩摘要        │
└─────────────────────────────────┴─────────────────────────────────┘
```

#### 怎么做到精准分类而不依赖脆弱的正则解析？
在 Pi 中，System Prompt 最终被拼装成一段完整的纯文本。如果直接对最终文本做正则匹配，一旦官方调整了提示词模板或换行，分类就会彻底失效。

`pi-statusline` 采用了**“结构化选项比对 + 原文雕刻（Text Carving）”**的设计：
1. 监听 `before_agent_start` 事件，捕获底层的结构化 `BuildSystemPromptOptions`（包含已激活的 Tools 列表、Memory 文件内容、Skills 元数据等）；
2. 逐一提取各个构件的精确字节并在整体 System Prompt 中寻找匹配区间（Span），将其精准归类；
3. 将所有已识别的区间从整体中“雕刻挖除”，剩下未被认领的部分才归入基础 `prompt` 桶。

这样既能准确分出 MCP 工具与内置工具，又能保证总 Token 统计不多算、不漏算。

#### 解决中文 Token 计算的“4倍偏差”
英文通常按 4 个字符约等于 1 个 Token 计算；但在中文和 CJK 场景下，一个汉字往往占用 1~2 个 Token。如果沿用英文公式，中文 Prompt 会被严重低估 4 倍！

`pi-statusline` 实现了智能的 CJK 字符加权：
```typescript
const CJK = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF\u{20000}-\u{2FA1F}]/u;

export const nanoTokens = (text: string) => {
  let cjk = 0;
  let chars = 0;
  for (const char of text) {
    chars++;
    if (CJK.test(char)) cjk++;
  }
  return Math.ceil(cjk + (chars - cjk) / 4);
};
```
无论会话中充满英文代码还是大段中文需求文档，上下文条的长度和比例都能保持高度准确。

### 2. 跨会话历史 Token 滚动统计：秒级完成百兆会话聚合

你想知道最近 24 小时、最近 7 天、最近 30 天自己在终端里用 AI 写了多少代码？

Pi 的每次对话都会在 `~/.pi/agent/sessions/` 下生成一份 `.jsonl` 文件。随着时间推移，历史目录可能累积数百个文件、体积达数百 MB。如果每次状态刷新都全量重新读取，不仅会卡死终端，还会引发磁盘风暴。

`pi-statusline` 设计了一套**基于 `size + mtime` 的轻量持久化增量缓存**：
- 只有文件修改时间或体积发生变动时，才启动并发 Stream 逐行解析 `message.usage.totalTokens`；
- 缓存只记录最近 30 天内的时间戳与 Token 桶，超出 30 天的数据在下次迭代中自动修剪；
- 滚动窗口推进时，直接基于内存缓存重新计算，整个过程耗时 **< 1ms**。

### 3. 多平台配额的并发调度与安全防御

现代 AI 辅助编程通常会混用多个模型服务和外部工具：
- **OpenAI Codex OAuth**：直接解析会话凭证中的 JWT Token，定时向底层 Usage API 发起认证请求，抓取滑动窗口配额；
- **OpenCode Go**：针对 Web 端控制台进行安全反向探测，读取实时 Quota；
- **DeepSeek**：监听 Provider 切换，自动拉取 API 账户的人民币余额；
- **Context7**：拦截本地工具调用事件（`resolve-library-id`、`query-docs`），在本地以原子文件锁（Lockfile）计数并持久化，**绝不额外消耗宝贵的远程配额接口**。

为了确保多终端窗口并发安全，插件内置了带自动过期的文件排他锁（`withStatusConfigLock`），彻底避免不同 Pi 进程同时写入配置文件导致的冲突。

敏感的凭据和 Cookie 文件，则天然结合仓库的 `git-agecrypt` 实现透明加解密保护，杜绝任何将认证密钥提交到公开仓库的安全隐患。

## 快速安装与配置

在 Pi 中安装本 package 非常简单：

```bash
pi install /path/to/pi-packages/statusline
```

首次运行后，扩展会在 `~/.pi/agent/mystatusline.json` 生成默认配置：

```json
{
  "contextBarWindow": "full",
  "opencodeGo": {
    "cookie": ""
  }
}
```

- `contextBarWindow`：
  - `"full"`：按模型的完整 Context Window（如 200k / 1m）比例绘制；
  - `"used"`：只按当前已使用的 Context 比例填满整条；
  - `"128k"` / `"1m"`：自定义绘制上限。

## 结语

一个好的开发工具，应该像一辆优秀的赛车仪表盘——在你看向它的一瞬间，清晰、沉稳、分毫不差地呈现一切关键信息。`pi-statusline` 正是在这样的理念下被打磨出来的工程实践。
