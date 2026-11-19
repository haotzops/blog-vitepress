# pi-luna-reserve：Codex 备用模型解锁器

> 零凭据冗余，一键唤醒隐藏配额：在 Pi 中优雅接入 OpenAI Codex 的 Luna Reserve 备用推理模型。

如果你经常使用 OpenAI 官方的 Codex / ChatGPT 订阅服务，你可能会注意到一个隐藏福利：除了日常的标准对话配额，平台有时会为特定用户群分配额外的**专用备用配额池（Reserve Quota）**，在底层被称为 `Luna Reserve` 或 `gpt-reserve`。

这些额度拥有极高权重的深度思考能力（Reasoning Effort），且独立于常规速率限制之外。然而，在 Pi Coding Agent 的默认官方模型列表中，并没有预先暴露这个特殊的模型入口。

如果想要用上它，传统方案往往令人头疼：
- 自己写一个全新的 Provider 插件？那意味着你要把 OpenAI 复杂的 OAuth 刷新机制、ChatGPT Responses 协议格式以及会话鉴权重新手写一遍；
- 另外拷贝一份 API Token 或 Cookie？极易引发凭证过期和泄露风险。

**`pi-luna-reserve`** 通过极具巧思的 Provider 装饰器设计，完美化解了这个难题。

## 核心设计：优雅的“借鸡生蛋”

`pi-luna-reserve` 的核心设计哲学是：**绝不重新发明轮子，最大化复用原生能力**。

```text
[Pi 内置 openai-codex Provider]
  ├─ 原生 OAuth 鉴权与自动刷新会话
  ├─ ChatGPT Codex Responses 响应协议
  └─ 基准模型定义：gpt-5.6-luna
        │
        ▼ (透明继承与装饰增强)
[pi-luna-reserve 装饰器]
  ├─ 继承底层通信管道、会话鉴权与计费配置
  ├─ 映射思考深度 thinkingLevelMap (low / med / high / xhigh)
  └─ 注册模型实例：gpt-reserve ("Luna Reserve")
        │
        ▼
[Pi 模型注册中心 (ModelRegistry)]
  └─ 交互式 /model 选择器直接可见并启用 Luna Reserve
```

### 1. 零凭据冗余与零配置

很多插件要求用户在独立配置文件里输入一串 API Key，这不仅繁琐，而且容易打破系统的安全性。

`pi-luna-reserve` 不需要任何额外配置。只要你在 Pi 中正常登录过官方 Codex（`pi /login openai-codex`），它就会直接复用原生 Provider 的所有握手逻辑：
- 相同的 Token 刷新生命周期；
- 相同的 ChatGPT 后端 Responses 协议；
- 相同的计费与会话管道。

整个插件**不创建、不拦截、也不在本地持久化任何明文凭证**。

### 2. 动态模型增强（Provider Decorator）

来看看它是如何用仅仅几十行严谨的代码实现无缝增强的：

```typescript
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { Model, Provider } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const CODEX_PROVIDER_ID = "openai-codex";
const LUNA_MODEL_ID = "gpt-reserve";
const LUNA_MODEL_NAME = "Luna Reserve";

function withLunaReserve(provider: Provider): Provider {
  const models = provider.getModels();
  if (models.some(({ id }) => id === LUNA_MODEL_ID)) return provider;

  // 以现有的 gpt-5.6-luna 作为基准骨架
  const baseModel = models.find(({ id }) => id === "gpt-5.6-luna");
  if (!baseModel) throw new Error("OpenAI Codex provider does not include gpt-5.6-luna");

  const lunaReserve: Model<"openai-codex-responses"> = {
    ...baseModel,
    id: LUNA_MODEL_ID,
    name: LUNA_MODEL_NAME,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    thinkingLevelMap: {
      minimal: "low",
      low: "low",
      medium: "medium",
      high: "high",
      xhigh: "xhigh",
    },
  };

  // 包装 getModels 与 filterModels，注入新模型
  return {
    ...provider,
    getModels: () => [...models, lunaReserve],
    filterModels: (available, credential) => {
      const filtered = provider.filterModels?.(available, credential) ?? available;
      return filtered.some(({ id }) => id === LUNA_MODEL_ID)
        ? filtered
        : [...filtered, lunaReserve];
    },
  };
}

export default function lunaReserveExtension(pi: ExtensionAPI): void {
  const codexProvider = builtinProviders().find(({ id }) => id === CODEX_PROVIDER_ID);
  if (!codexProvider) throw new Error("OpenAI Codex provider is unavailable");
  pi.registerProvider(withLunaReserve(codexProvider));
}
```

通过这种**透明包装模式（Decorator Pattern）**：
1. 提取宿主环境内置的 `openai-codex` Provider；
2. 继承 `gpt-5.6-luna` 健全的上下文大小与通信参数；
3. 将思考深度完整映射到 `low`、`medium`、`high`、`xhigh`；
4. 重新注册回系统，直接生效。

## 使用方式

安装本 package：

```bash
pi install /path/to/pi-packages/luna
```

在 Pi 交互界面中输入：

```text
/model
```

在呼出的 Provider 列表中展开 `openai-codex`，即可看到全新的选项：

```text
> [openai-codex] Luna Reserve (gpt-reserve)
```

选中后，你就可以像使用官方主力模型一样，让其进行深度的多轮推理与复杂代码构思。当账号拥有对应备用配额时，请求将直接命中该独立额度池；若额度耗尽或账号暂未开放，服务端会返回清晰的错误提示，行为完全透明可控。

配合我们的另一个插件 [`pi-statusline`](./statusline.md)，你甚至可以在底栏实时看到 `Luna Reserve` 的配额百分比与下次刷新倒计时！
