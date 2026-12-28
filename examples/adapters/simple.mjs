/**
 * 示例 adapter 插件：极简自定义协议
 *
 * 演示如何为 llm-gateway 增加一个新的入站协议。
 * 复制到 ~/.llm-gateway/adapters/simple.mjs，并在 config.json 的
 * adapters.enabled 中加入 "simple" 即可。
 *
 * 协议：POST /v1/simple
 *   请求：{ "model": "...", "prompt": "..." }
 *   响应：{ "text": "..." }
 */

export default {
  id: "simple",

  match(path, method) {
    return method === "POST" && path === "/v1/simple";
  },

  parseRequest(body) {
    return {
      irVersion: "1.0",
      model: body.model,
      messages: [{ role: "user", content: [{ type: "text", text: body.prompt ?? "" }] }],
      stream: false,
    };
  },

  encodeResponse(resp) {
    const text = resp.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("");
    return { text };
  },

  encodeStreamEvent() {
    return null;
  },
};
