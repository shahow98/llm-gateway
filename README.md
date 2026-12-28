# llm-gateway

插件化的本地 LLM 网关：把 harness 的请求转发到任意大模型提供商。

- **入站协议**（内置 adapter）：OpenAI Chat Completions、OpenAI Responses、Anthropic Messages
- **上游提供商**（全部插件化，核心不内置）：openai、anthropic、本地模型…… 自行引入或编写
- **统一 IR**：三层设计（Core + Capability + Passthrough），应对协议演进
- **模型获取**：`GET /v1/models` 聚合所有已启用 provider，OpenAI list 格式

## 快速开始

```bash
npm install
node src/cli.ts serve            # 默认 127.0.0.1:3456
```

## CLI

```
llm-gateway serve [--port N] [--host H]   启动服务
llm-gateway config [get|set k v]          查看/修改配置
llm-gateway plugins                       列出已加载插件
llm-gateway models                        列出模型
```

## 配置

数据目录 `~/.llm-gateway/`：

```
~/.llm-gateway/
├── config.json        服务配置
├── models.json        模型列表缓存
├── adapters/          外部协议 adapter 插件（*.js / *.mjs）
└── providers/         外部 provider 插件（*.js / *.mjs）
```

`config.json`：

```json
{
  "host": "127.0.0.1",
  "port": 3456,
  "adapters": {
    "enabled": ["openai-chat", "openai-responses", "anthropic-messages"],
    "dirs": []
  },
  "providers": {
    "enabled": ["echo"],
    "dirs": []
  }
}
```

环境变量：`LLM_GATEWAY_HOST`、`LLM_GATEWAY_PORT`。

## 引入示例 provider

```bash
mkdir -p ~/.llm-gateway/providers
cp examples/providers/echo.mjs ~/.llm-gateway/providers/
node src/cli.ts config set providers.enabled echo
```

## 编写自己的 provider 插件

`~/.llm-gateway/providers/my-provider.mjs`：

```js
export default {
  id: "my-provider",
  async listModels() {
    return [{ id: "my-model", contextWindow: 128000, maxTokens: 16000,
              capabilities: { vision: false, tools: true, thinking: { switchable: false, efforts: [] } } }];
  },
  async *chat(req, opts) {
    // req 是 IRRequest，yield IREvent
    yield { type: "message_start", id: "x", model: req.model };
    yield { type: "content_block_start", index: 0, block: { type: "text", text: "" } };
    yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hello" } };
    yield { type: "content_block_stop", index: 0 };
    yield { type: "message_delta", stopReason: "end_turn" };
    yield { type: "message_stop" };
  },
};
```

## 编写自己的 adapter 插件

`~/.llm-gateway/adapters/my-proto.mjs`，实现 `ProtocolAdapter` 接口（见 `src/core/registry.ts`）。

## 路由

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/v1/chat/completions` | OpenAI Chat Completions |
| POST | `/v1/responses` | OpenAI Responses |
| POST | `/v1/messages` | Anthropic Messages |
| GET | `/v1/models` | 模型列表（OpenAI list 格式） |
| GET | `/health` | 健康检查 |

模型名支持 `provider/model` 前缀（如 `echo/echo-1`），否则遍历已启用 provider 查找。

## Harness 代理

llm-gateway 可以自动把 harness 的模型配置指向自己，关闭时精确还原。

支持的 harness：`pi`、`dsh`、`claude-code`（其他请提 issue）。

```bash
llm-gateway init                          # 交互式向导：端口 + 选择 harness + 协议
llm-gateway harness list                  # 查看状态
llm-gateway harness enable pi             # 开启代理（默认协议）
llm-gateway harness enable pi --protocol openai-responses
llm-gateway harness enable dsh --profile desktop
llm-gateway harness disable pi            # 关闭代理并还原原配置
llm-gateway harness sync                  # 重新拉模型并刷新所有已开启的 harness
```

### 协议说明

| Harness | 可选协议 | 写入位置 |
|---|---|---|
| pi | `openai-chat` / `openai-responses` / `anthropic-messages` | `~/.pi/agent/models.json` |
| dsh | `openai-chat` / `openai-responses` / `anthropic-messages` | `~/.dsh/profiles/<profile>/cordis.patch.yml` |
| claude-code | `anthropic-messages`（固定） | `~/.claude/settings.json` |

- gateway 侧按 URL path 自动匹配协议，无需配置
- harness 侧需选定协议（决定它发到哪个 path）
- 模型名带 `provider/` 前缀（如 `srdcloud/GLM-5.3-TokenPlan`），gateway 据此路由到对应 provider

### 还原机制

开启代理时把被改字段的原值记录到 `~/.llm-gateway/harness-state.json`，`disable` 时精确还原（原本不存在的字段会被删除）。

### 首次启动 / 升级引导

`config.json` 不存在或 `configVersion` 低于当前版本时，`serve` 会自动进入 `init` 向导。可用 `--no-init` 跳过。
