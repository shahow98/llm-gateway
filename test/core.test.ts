import { describe, it, expect } from "vitest";
import { Registry } from "../src/core/registry.ts";
import { collectResponse } from "../src/core/pipeline.ts";
import type { IREvent, IRRequest, ModelInfo } from "../src/core/ir.ts";
import type { Provider } from "../src/core/registry.ts";

const echoProvider: Provider = {
  id: "echo",
  async listModels(): Promise<ModelInfo[]> {
    return [
      {
        id: "echo-1",
        contextWindow: 1000,
        maxTokens: 100,
        capabilities: { vision: false, tools: true, thinking: { switchable: false, efforts: [] } },
      },
    ];
  },
  async *chat(req: IRRequest): AsyncIterable<IREvent> {
    const text = req.messages[0]?.content[0]?.type === "text" ? req.messages[0].content[0].text : "";
    yield { type: "message_start", id: "e1", model: req.model };
    yield { type: "content_block_start", index: 0, block: { type: "text", text: "" } };
    yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: `echo:${text}` } };
    yield { type: "content_block_stop", index: 0 };
    yield { type: "message_delta", stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 2 } };
    yield { type: "message_stop" };
  },
};

describe("registry", () => {
  it("resolves provider by prefix", async () => {
    const r = new Registry();
    r.registerProvider(echoProvider);
    const res = await r.resolveProvider("echo/echo-1");
    expect(res?.provider.id).toBe("echo");
    expect(res?.modelId).toBe("echo-1");
  });

  it("resolves provider by model scan", async () => {
    const r = new Registry();
    r.registerProvider(echoProvider);
    const res = await r.resolveProvider("echo-1");
    expect(res?.provider.id).toBe("echo");
  });

  it("returns null for unknown model", async () => {
    const r = new Registry();
    r.registerProvider(echoProvider);
    expect(await r.resolveProvider("nope")).toBeNull();
  });
});

describe("collectResponse", () => {
  it("aggregates events into IRResponse", async () => {
    const events = echoProvider.chat(
      {
        irVersion: "1.0",
        model: "echo-1",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      },
      {},
    );
    const resp = await collectResponse(events, "echo-1");
    expect(resp.id).toBe("e1");
    expect(resp.content[0]).toEqual({ type: "text", text: "echo:hi" });
    expect(resp.stopReason).toBe("end_turn");
    expect(resp.usage.outputTokens).toBe(2);
  });
});
