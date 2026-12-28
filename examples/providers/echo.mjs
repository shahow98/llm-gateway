/**
 * 示例 provider 插件：echo
 *
 * 一个最小可运行的 provider，演示如何接入 llm-gateway。
 * 复制到 ~/.llm-gateway/providers/echo.mjs，并在 config.json 的
 * providers.enabled 中加入 "echo" 即可。
 *
 * 真实 provider 只需实现两个方法：
 *   - listModels(): Promise<ModelInfo[]>
 *   - chat(req: IRRequest, opts): AsyncIterable<IREvent>
 */

export default {
  id: "echo",

  async listModels() {
    return [
      {
        id: "echo-1",
        displayName: "Echo 1",
        contextWindow: 128000,
        maxTokens: 16000,
        capabilities: {
          vision: false,
          tools: true,
          thinking: { switchable: false, efforts: [] },
        },
      },
    ];
  },

  async *chat(req, opts) {
    // 把最后一条 user 消息的文本原样回显
    const lastUser = [...req.messages].reverse().find((m) => m.role === "user");
    const text =
      lastUser?.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("") ?? "";

    const id = `echo_${Date.now()}`;
    yield { type: "message_start", id, model: req.model, usage: { inputTokens: 0, outputTokens: 0 } };
    yield { type: "content_block_start", index: 0, block: { type: "text", text: "" } };
    yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: `echo: ${text}` } };
    yield { type: "content_block_stop", index: 0 };
    yield { type: "message_delta", stopReason: "end_turn", usage: { inputTokens: 0, outputTokens: 0 } };
    yield { type: "message_stop" };
  },
};
