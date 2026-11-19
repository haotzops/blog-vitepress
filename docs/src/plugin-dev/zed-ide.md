# 在 Zed 刷 LeetCode

Zed 只开发了一个插件，就不搞导览了，做起来还是比较有成就感的，让我用一个 Gif 吸引读者 ↓↓↓↓

## 项目解决了什么问题
项目名为 zed-leetcode，实现了“在 Zed 刷 LeetCode”

本项目的难点在于，zed对插件的支持非常非常弱，目前只支持“语言/主题/图标/LSP/MCP/代码片段”这几种插件，甚至插件都做不到开专属标签页，对比VS Code生态差别太大了。

项目借鉴了两个 VS Code 插件，`ccagml.vscode-leetcode-problem-rating` `leetcode.vscode-leetcode`

本文不深入讲解“在IDE里刷算法题需要什么”，而是从使用者视角讲讲项目的特殊之处，本站是为了**展示**，而不是项目的底层设计剖析，我希望你能在几分钟之内了解我的项目的**亮点**。

## 怎么用的？有什么功能？
为了实现需求，用了很多取巧的方法，先贴视频再讲解，会更容易看懂。

### 一行注释就能用
本项目有两种使用方法，第一个是zed的 codelens。你只需要输入一行 `// @lc id:xx lang:xxx` 就可以开始随地大小解，非常方便，没有任何学习成本。

<video controls src="./media/leetcode-demo.mov"></video> 

一个插件的刚入手使用，你可能要学习很多配置或者快捷键，学习各自交互逻辑，为了简化学习成本，我把这个项目简化成了**只需要一行注释，就可以开始用**，当然，在此之前你需要使用本项目配套的cli来做leetcode账号登录。

codelens就是，可以在编辑区显示按钮，本项目通过自制lsp来检测“@lc”这个标志，读取题目id和解题语言，生成按钮。

你会看到，当我点击初始化，就会自动生成题目，它是靠 LeetCode api 拉取题目信息到本地，放入本地db存储，然后通过一层格式化和template模板，生成实际文件。用户可以通过自定义模板的方式来控制布局，模板长这样。

```bash
~ » leetcode template show golang     
# 内置默认模板
{{! 可用字段和条件块语法：运行 `leetcode template fields` }}
{{marker}}
{{comment}} LeetCode #{{id}} · {{title}}
{{#difficulty}}{{comment}} 难度：{{difficulty}}{{/difficulty}}
{{#tags}}{{comment}} 标签：{{tags}}{{/tags}}
{{#rating}}{{comment}} 评分：{{rating}}{{/rating}}
{{#contest}}{{comment}} 比赛：{{contest}}{{/contest}}

{{#preamble}}{{preamble}}

{{/preamble}}{{description}}

{{code_lens}}
{{code}}

{{examples}}

{{constraints}}
```

如果题目有图片怎么办呢？你可以看到，当我 Hover `// 图片 1` 的时候，出现了预览窗。实际上图片也是通过 api 获取并存储本地，通过lsp读取本题id和图片序号来展示的。当你使用编辑器时，Hover某个函数或者数据结构，就能看到它的信息，其实这和本项目使用的是一个原理。





> 本页面正在建设中，敬请期待。
> 本页面正在建设中，敬请期待。
> 本页面正在建设中，敬请期待。
