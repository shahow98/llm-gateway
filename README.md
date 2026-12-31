# llm-gateway

插件化的本地 LLM 网关：把 harness 的请求转发到任意大模型提供商。

- **入站协议**（内置 adapter）：OpenAI Chat Completions、OpenAI Responses、Anthropic Messages
- **上游提供商**（全部插件化，核心不内置）：openai、anthropic、本地模型…… 自行引入或编写
- **统一 IR**：三层设计（Core + Capability + Passthrough），应对协议演进
- **模型获取**：`GET /v1/models` 聚合所有已启用 provider，OpenAI list 格式

## 快速开始

```bash
npm install
node src/cli.ts start            # 后台启动，默认 127.0.0.1:3456
node src/cli.ts status           # 查看运行状态
node src/cli.ts stop             # 停止
```

## CLI

```
llm-gateway serve [--port N] [--host H]   启动服务（前台）
llm-gateway start [--port N] [--host H]   后台启动服务
llm-gateway stop                          停止后台服务
llm-gateway restart [--port N] [--host H] 重启后台服务
llm-gateway status                        查看后台服务状态
llm-gateway config [get|set k v]          查看/修改配置
llm-gateway plugins                       列出已加载插件
llm-gateway login [provider]              登录提供商（无 id 时交互选择）
llm-gateway models                        列出模型
llm-gateway version                       显示当前版本号（也支持 --version / -v）
```

### 后台运行

`start` 以 detached 进程启动服务，日志写入 `~/.llm-gateway/logs/gateway-YYYY-MM-DD.log`（按天切分），运行信息（pid/端口/启动时间）写入 `~/.llm-gateway/gateway.pid`。

- `status` 显示 pid、地址、启动时间、健康检查结果（adapters/providers）
- `stop` 先 SIGTERM，5 秒未退出则 SIGKILL
- `restart` = stop + start
- 前台 `serve` 也会写 pid 文件，同样可被 `status`/`stop` 管理
- 重复 `start` 会检测到已在运行并提示，不会启动第二个实例

## 配置

数据目录 `~/.llm-gateway/`：

```
~/.llm-gateway/
├── config.json        服务配置
├── models.json        模型列表缓存
├── logs/              日志目录（gateway-YYYY-MM-DD.log + errors/ 错误转储）
├── adapters/          外部协议 adapter 插件（*.js / *.mjs 或文件夹）
└── providers/         外部 provider 插件（*.js / *.mjs 或文件夹）
```

`config.json`：

```json
{
  "host": "127.0.0.1",
  "port": 3456,
  "logging": {
    "level": "info",
    "retentionDays": 7
  },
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

### 日志与错误排查

- `logging.level`：`debug` | `info` | `warn` | `error`，默认 `info`
- `logging.retentionDays`：日志保留天数，默认 `7`；`0` 表示永久保留。启动时及每 6 小时自动清理过期日志和错误转储
- 日志文件：`~/.llm-gateway/logs/gateway-YYYY-MM-DD.log`
- 中转请求失败（无可用 provider、上游报错、流式错误、非法 JSON 等）时，会在 `~/.llm-gateway/logs/errors/` 写入一个 `error-<timestamp>-<rand>.json`，包含完整请求体、请求头（敏感头已脱敏）、provider/model、错误堆栈以及流式场景下已输出的部分响应，日志中会打印对应文件路径
- 客户端主动断开连接（如 harness 取消请求）只记录 `info` 日志，不写错误转储
- provider 抛出的错误如果带有 `status`（或 `statusCode`）字段，gateway 会按该状态码返回：4xx 原样返回并标记为 `invalid_request_error`，5xx 标记为 `upstream_error`；未带状态码的错误返回 500

```bash
llm-gateway config set logging.level debug
llm-gateway config set logging.retentionDays 14
```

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

provider 可以通过在 `Error` 上附加 `status` 字段让 gateway 返回正确的 HTTP 状态码，例如上游 424/429 原样透传，网络错误用 502：

```js
const err = new Error(`upstream HTTP ${resp.status}: ${detail}`);
err.status = resp.status;
throw err;
```

### 提供商鉴权（可选）

provider 可以导出 `auth` 字段，让 gateway 在启动、`init`、`plugins enable`、`models` 时自动检查登录状态并引导登录：

```js
export default {
  id: "my-provider",
  async listModels() { /* ... */ },
  async *chat(req, opts) { /* ... */ },
  auth: {
    // 本地检查凭证是否可用（不要发网络请求）
    status() {
      return { authenticated: true }; // 或 { authenticated: false, message: "not logged in" }
    },
    // 交互式登录流程（如打开浏览器 OAuth）；可选
    async login(opts) { /* opts.stdinPaste === false 时不要监听 stdin */ },
  },
};
```

- 启动 `serve` / `start` 时：未登录会询问是否立即登录（交互终端），登录后自动拉取最新模型并同步到已开启的 harness
- 非交互环境（后台进程、管道）：只打印提示，不阻塞启动
- 手动登录：`llm-gateway login <provider>`
- 模型列表为空时不会覆盖 harness 中已有的模型配置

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

以上路径都支持可选的 harness 前缀：`/{harness}/v1/...`（如 `/pi/v1/chat/completions`、`/dsh/v1/messages`、`/claude-code/v1/models`）。前缀仅识别已支持的 harness id，日志会记录完整路径并附带 `harness=<id>` 标签，错误转储中也会包含 `harness` 字段；不带前缀的 `/v1/...` 仍然兼容。

模型名支持 `provider/model` 前缀（如 `echo/echo-1`），否则遍历已启用 provider 查找。

## Harness 代理

llm-gateway 可以自动把 harness 的模型配置指向自己，关闭时精确还原。

支持的 harness：`pi`、`dsh`、`claude-code`（其他请提 issue）。

```bash
llm-gateway init                          # 交互式向导：端口 + 选择 harness + 协议
llm-gateway harness list                  # 查看状态
llm-gateway harness enable                # 交互式选择 harness / 协议 / profile
llm-gateway harness enable pi             # 开启代理（默认协议）
llm-gateway harness enable pi --protocol openai-responses
llm-gateway harness enable dsh --profile desktop
llm-gateway harness disable               # 交互式选择要关闭的 harness
llm-gateway harness disable pi            # 关闭代理并还原原配置
llm-gateway harness sync                  # 重新拉模型并刷新所有已开启的 harness
llm-gateway harness default               # 交互式切换默认模型 / thinking
llm-gateway harness default pi            # 为 pi 选择默认模型 / thinking
llm-gateway harness default dsh --model srdcloud/DeepSeek-V4.1-Flash-1214-TokenPlan --thinking high
```

### 协议说明

| Harness | 可选协议 | 写入位置 |
|---|---|---|
| pi | `openai-chat` / `openai-responses` / `anthropic-messages` | `~/.pi/agent/models.json` |
| dsh | `openai-chat` / `openai-responses` / `anthropic-messages` | `~/.dsh/profiles/<profile>/cordis.patch.yml` |
| claude-code | `anthropic-messages`（固定） | `~/.claude/settings.json` |

- gateway 侧按 URL path 自动匹配协议，无需配置
- harness 侧需选定协议（决定它发到哪个 path）
- 每个 harness 的 base URL 会带上自己的前缀（如 `http://127.0.0.1:3456/pi`、`http://127.0.0.1:3456/dsh`、`http://127.0.0.1:3456/claude-code`），便于在日志中区分请求来源
- 模型名带 `provider/` 前缀（如 `srdcloud/GLM-5.3-TokenPlan`），gateway 据此路由到对应 provider

### 默认模型与 thinking

`harness enable` / `init` 接入 harness 后会列出当前可用模型，让你选择该 harness 的默认模型和 thinking 级别：

- **pi**：写入 `~/.pi/agent/settings.json` 的 `defaultProvider` / `defaultModel` / `defaultThinkingLevel`；模型能力中的 `effortMap` 会同步为 `models.json` 的 `thinkingLevelMap`
- **dsh**：写入 `agent-default-model` 的 `provider` / `model` / `reasoningEffort`
- **claude-code**：写入 `models.default`（即 `ANTHROPIC_MODEL`）

随时切换默认模型：

```bash
llm-gateway harness default [id] [--model <model-id>] [--thinking <level>]
```

模型列表更新后（`harness sync` 或 `serve` 启动同步），如果之前选择的默认模型已下线，交互终端会重新提示从剩余模型中选择；非交互环境会回退到第一个模型并打印警告，之后可运行 `harness default` 重新选择。

### 还原机制

开启代理时把被改字段的原值记录到 `~/.llm-gateway/harness-state.json`，`disable` 时精确还原（原本不存在的字段会被删除）。

### 首次启动 / 升级引导

`config.json` 不存在或 `configVersion` 低于当前版本时，`serve` 会自动进入 `init` 向导。可用 `--no-init` 跳过。

## 插件目录与示例

`init` 或首次 `serve` 会自动创建（即使为空）：

```
~/.llm-gateway/
├── adapters/     # 自定义入站协议插件（*.mjs 或文件夹）
└── providers/    # 自定义上游 provider 插件（*.mjs 或文件夹）
```

插件既可以是单个文件（`providers/foo.mjs`），也可以是一个文件夹（`providers/foo/`），方便把 provider 和它的登录脚本、辅助模块一起分发。文件夹入口按以下顺序解析：

1. `package.json` 的 `main` / `module` / `exports`（字符串形式）
2. `<文件夹名>.mjs` / `<文件夹名>.js`（如 `providers/srdcloud/srdcloud.mjs`）
3. `index.mjs` / `index.js`
4. 都没有时，扫描文件夹顶层 `.js` / `.mjs`，取第一个导出带 `id` 的插件；没有 `id` 的辅助脚本会被静默跳过

例如：

```
~/.llm-gateway/providers/srdcloud/
├── srdcloud.mjs         # 入口（导出 id: "srdcloud"）
└── srdcloud-login.mjs   # 登录脚本，不会被当作插件加载
```

并复制示例插件（**默认不启用**）：

- `providers/echo.mjs` — 最小 provider 示例
- `adapters/simple.mjs` — 最小 adapter 示例

启用方式：编辑 `config.json` 的 `providers.enabled` / `adapters.enabled` 加入对应 id。

## 语言（i18n）

CLI 默认英文。`init` 向导第一步可选 English / 中文，选择结果保存在 `config.json` 的 `language` 字段。

```bash
llm-gateway config set language zh   # 切换为中文
llm-gateway config set language en   # 切换为英文
```

## 插件管理

```bash
llm-gateway plugins list              # 列出已加载插件
llm-gateway plugins enable srdcloud   # 启用 provider（写入 config.json）
llm-gateway plugins disable srdcloud  # 禁用
```

`enable` 会扫描 `~/.llm-gateway/providers/` 和 `adapters/` 找到插件 id，自动判断是 provider 还是 adapter，并写入 `config.json` 的 `enabled` 列表。启用后需重启 `serve` 生效。

无 id 时进入交互式选择：

```bash
$ llm-gateway plugins enable
可用插件：
  1. ○ echo  (providers)
  2. ● srdcloud  (providers)
  3. ○ simple  (adapters)
选择插件（逗号分隔编号） [1]: 1
✓ 已启用 providers: echo
```

`●` 表示已启用，`○` 表示未启用。支持逗号分隔多选（如 `1,3`）。

### Claude Code 模型发现

Claude Code 的网关模型发现（`/model` 选择器列出 gateway 模型）需要：

1. `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1`（`harness enable claude-code` 自动写入）
2. **模型 id 必须包含 `claude`**（大小写不敏感）——Claude Code 会过滤掉不含 `claude` 的模型

因此 `harness enable claude-code` 会自动为每个模型生成 `claude-*` 别名并写入 `config.json` 的 `aliases`：

```json
{
  "aliases": {
    "claude-srdcloud-GLM-5.3-TokenPlan": "srdcloud/GLM-5.3-TokenPlan"
  }
}
```

gateway 收到别名请求时自动解析回真实模型 id。`/v1/models` 同时返回原始 id 和别名。

### Claude Code 上下文窗口

Claude Code 不认识 gateway 的模型 id，默认按 **200k** 估算上下文窗口。`harness enable claude-code` 会用默认模型的真实 `contextWindow`（来自 provider 元数据）写入：

```
CLAUDE_CODE_MAX_CONTEXT_TOKENS=<默认模型的 contextWindow>
```

例如 GLM-5.3 是 256000。这样自动压缩按真实窗口触发。

`CLAUDE_CODE_AUTO_COMPACT_WINDOW` 是手动覆盖压缩阈值，**一般不需要设置**（留空即 `auto`，按模型自动选）。若已设置且低于 100k（Claude Code 硬性下限），harness 会移除它避免启动警告。

### Claude Code 模型槽位映射

Claude Code 有 4 个模型槽位（`ANTHROPIC_MODEL` / `ANTHROPIC_DEFAULT_OPUS_MODEL` / `SONNET` / `HAIKU`）。默认按模型列表顺序自动分配：

| 槽位 | 自动分配 |
|---|---|
| `default`（`ANTHROPIC_MODEL`） | 第 1 个模型 |
| `opus` | 第 1 个模型 |
| `sonnet` | 第 2 个模型 |
| `haiku` | 第 3 个模型 |

可用 `config.json` 的 `harnesses.claude-code.models` 自定义，推荐用交互式命令：

```bash
llm-gateway harness models          # 交互式选择（编号，回车保留当前）
llm-gateway harness sync           # 应用
```

也可直接改 `config.json`：

```json
{
  "harnesses": {
    "claude-code": {
      "enabled": true,
      "models": {
        "haiku": "claude-srdcloud-GLM-5.3-TokenPlan"
      }
    }
  }
}
```

或命令行设置（需写完整路径）：

```bash
llm-gateway config set harnesses.claude-code.models.haiku claude-srdcloud-GLM-5.3-TokenPlan
```

- 未配置的槽位仍按顺序自动分配
- 若自定义的模型 id 已不存在（provider 模型变更），回退到自动分配并打印警告
- `harness sync` / `serve` 启动时重新应用
