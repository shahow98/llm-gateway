import { describe, it, expect } from "vitest";
import { openaiChatAdapter } from "../src/adapters/openai-chat.ts";
import { anthropicMessagesAdapter } from "../src/adapters/anthropic-messages.ts";
import { openaiResponsesAdapter } from "../src/adapters/openai-responses.ts";
import type { IRResponse } from "../src/core/ir.ts";

const ctx = { path: "/v1/chat/completions", headers: {} };

describe("openai-chat adapter", () => {
  it("matches POST /v1/chat/completions", () => {
    expect(openaiChatAdapter.match("/v1/chat/completions", "POST")).toBe(true);
    expect(openaiChatAdapter.match("/v1/chat/completions", "GET")).toBe(false);
    expect(openaiChatAdapter.match("/v1/messages", "POST")).toBe(false);
  });

  it("parses request into IR", () => {
    const ir = openaiChatAdapter.parseRequest(
      {
        model: "m1",
        messages: [
          { role: "system", content: "be nice" },
          { role: "user", content: "hi" },
          {
            role: "assistant",
            content: "hello",
            tool_calls: [
              { id: "c1", type: "function", function: { name: "f", arguments: '{"a":1}' } },
            ],
          },
          { role: "tool", tool_call_id: "c1", content: "ok" },
        ],
        tools: [{ type: "function", function: { name: "f", description: "d", parameters: { type: "object" } } }],
        max_tokens: 100,
        temperature: 0.5,
        stream: true,
      },
      ctx,
    );
    expect(ir.model).toBe("m1");
    expect(ir.system).toBe("be nice");
    expect(ir.messages.length).toBe(3);
    expect(ir.messages[1].content[1]).toEqual({ type: "tool_use", id: "c1", name: "f", input: { a: 1 } });
    expect(ir.messages[2].content[0]).toMatchObject({ type: "tool_result", toolUseId: "c1" });
    expect(ir.tools?.[0].name).toBe("f");
    expect(ir.maxTokens).toBe(100);
    expect(ir.temperature).toBe(0.5);
    expect(ir.stream).toBe(true);
  });

  it("encodes response", () => {
    const resp: IRResponse = {
      id: "r1",
      model: "m1",
      content: [
        { type: "text", text: "hi" },
        { type: "tool_use", id: "c1", name: "f", input: { a: 1 } },
      ],
      stopReason: "tool_use",
      usage: { inputTokens: 10, outputTokens: 5 },
    };
    const out: any = openaiChatAdapter.encodeResponse(resp, ctx);
    expect(out.object).toBe("chat.completion");
    expect(out.choices[0].message.content).toBe("hi");
    expect(out.choices[0].message.tool_calls[0].function.name).toBe("f");
    expect(out.choices[0].finish_reason).toBe("tool_calls");
    expect(out.usage.total_tokens).toBe(15);
  });

  it("treats reasoning_effort off/none/disabled as thinking disabled", () => {
    for (const effort of ["off", "none", "disabled", "OFF", " None "]) {
      const ir = openaiChatAdapter.parseRequest(
        { model: "m1", messages: [{ role: "user", content: "hi" }], reasoning_effort: effort },
        ctx,
      );
      expect(ir.thinking).toBeUndefined();
    }
    const enabled = openaiChatAdapter.parseRequest(
      { model: "m1", messages: [{ role: "user", content: "hi" }], reasoning_effort: "high" },
      ctx,
    );
    expect(enabled.thinking).toEqual({ enabled: true, effort: "high" });
  });

  it("encodes stream events", () => {
    const c: any = { path: "/v1/chat/completions", headers: {} };
    const start = openaiChatAdapter.encodeStreamEvent(
      { type: "message_start", id: "r1", model: "m1" },
      c,
    );
    expect(start).toContain("chat.completion.chunk");
    const delta = openaiChatAdapter.encodeStreamEvent(
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } },
      c,
    );
    expect(delta).toContain('"content":"hi"');
    const stop = openaiChatAdapter.encodeStreamEvent({ type: "message_stop" }, c);
    expect(stop).toBe("data: [DONE]\n\n");
  });

  it("includes usage in streaming finish chunk", () => {
    const c: any = { path: "/v1/chat/completions", headers: {} };
    openaiChatAdapter.encodeStreamEvent({ type: "message_start", id: "r1", model: "m1" }, c);
    const out = openaiChatAdapter.encodeStreamEvent(
      {
        type: "message_delta",
        stopReason: "end_turn",
        usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 90 },
      },
      c,
    );
    expect(out).toContain('"finish_reason":"stop"');
    const payload = JSON.parse(out!.replace(/^data: /, "").trim());
    expect(payload.usage).toEqual({
      prompt_tokens: 100,
      completion_tokens: 5,
      total_tokens: 105,
      prompt_tokens_details: { cached_tokens: 90 },
    });
  });

  it("encodes cached usage with OpenAI prompt_tokens semantics", () => {
    const resp: IRResponse = {
      id: "r1",
      model: "m1",
      content: [{ type: "text", text: "hi" }],
      stopReason: "end_turn",
      usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 90 },
    };
    const out: any = openaiChatAdapter.encodeResponse(resp, ctx);
    expect(out.usage).toEqual({
      prompt_tokens: 100,
      completion_tokens: 5,
      total_tokens: 105,
      prompt_tokens_details: { cached_tokens: 90 },
    });
  });
});

describe("anthropic-messages adapter", () => {
  it("matches POST /v1/messages", () => {
    expect(anthropicMessagesAdapter.match("/v1/messages", "POST")).toBe(true);
    expect(anthropicMessagesAdapter.match("/v1/chat/completions", "POST")).toBe(false);
  });

  it("parses request into IR", () => {
    const ir = anthropicMessagesAdapter.parseRequest(
      {
        model: "claude-x",
        system: "sys",
        max_tokens: 200,
        messages: [
          { role: "user", content: [{ type: "text", text: "hi" }] },
          {
            role: "assistant",
            content: [{ type: "tool_use", id: "t1", name: "f", input: { x: 1 } }],
          },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "t1", content: "done" }],
          },
        ],
        tools: [{ name: "f", description: "d", input_schema: { type: "object" } }],
        tool_choice: { type: "tool", name: "f" },
      },
      ctx,
    );
    expect(ir.system).toBe("sys");
    expect(ir.maxTokens).toBe(200);
    expect(ir.messages[1].content[0]).toMatchObject({ type: "tool_use", id: "t1" });
    expect(ir.messages[2].content[0]).toMatchObject({ type: "tool_result", toolUseId: "t1" });
    expect(ir.toolChoice).toEqual({ type: "tool", name: "f" });
  });

  it("parses adaptive thinking with output_config.effort", () => {
    const ir = anthropicMessagesAdapter.parseRequest(
      {
        model: "claude-x",
        max_tokens: 200,
        messages: [{ role: "user", content: "hi" }],
        thinking: { type: "adaptive", display: "omitted" },
        output_config: { effort: "high" },
      },
      ctx,
    );
    expect(ir.thinking).toEqual({ enabled: true, effort: "high" });
  });

  it("parses enabled thinking without treating budget_tokens as effort", () => {
    const ir = anthropicMessagesAdapter.parseRequest(
      {
        model: "claude-x",
        max_tokens: 200,
        messages: [{ role: "user", content: "hi" }],
        thinking: { type: "enabled", budget_tokens: 8000 },
      },
      ctx,
    );
    expect(ir.thinking).toEqual({ enabled: true });
  });

  it("encodes response", () => {
    const resp: IRResponse = {
      id: "r1",
      model: "claude-x",
      content: [{ type: "text", text: "hi" }],
      stopReason: "end_turn",
      usage: { inputTokens: 3, outputTokens: 4 },
    };
    const out: any = anthropicMessagesAdapter.encodeResponse(resp, ctx);
    expect(out.type).toBe("message");
    expect(out.content[0]).toEqual({ type: "text", text: "hi" });
    expect(out.stop_reason).toBe("end_turn");
    expect(out.usage.input_tokens).toBe(3);
  });

  it("encodes stream events", () => {
    const ev = anthropicMessagesAdapter.encodeStreamEvent(
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } },
      ctx,
    );
    expect(ev).toContain("event: content_block_delta");
    expect(ev).toContain('"text":"hi"');
  });
});

describe("openai-responses adapter", () => {
  it("matches POST /v1/responses", () => {
    expect(openaiResponsesAdapter.match("/v1/responses", "POST")).toBe(true);
  });

  it("parses request into IR", () => {
    const ir = openaiResponsesAdapter.parseRequest(
      {
        model: "gpt-x",
        instructions: "sys",
        input: [
          { role: "user", content: [{ type: "input_text", text: "hi" }] },
          { type: "function_call", call_id: "c1", name: "f", arguments: '{"a":1}' },
          { type: "function_call_output", call_id: "c1", output: "ok" },
        ],
        tools: [{ type: "function", name: "f", description: "d", parameters: { type: "object" } }],
        max_output_tokens: 50,
      },
      ctx,
    );
    expect(ir.system).toBe("sys");
    expect(ir.maxTokens).toBe(50);
    expect(ir.messages[1].content[0]).toMatchObject({ type: "tool_use", id: "c1" });
    expect(ir.messages[2].content[0]).toMatchObject({ type: "tool_result", toolUseId: "c1" });
  });

  it("encodes response", () => {
    const resp: IRResponse = {
      id: "r1",
      model: "gpt-x",
      content: [{ type: "text", text: "hi" }],
      stopReason: "end_turn",
      usage: { inputTokens: 1, outputTokens: 2 },
    };
    const out: any = openaiResponsesAdapter.encodeResponse(resp, ctx);
    expect(out.object).toBe("response");
    expect(out.output[0].content[0].text).toBe("hi");
    expect(out.status).toBe("completed");
  });

  it("treats reasoning.effort none as thinking disabled", () => {
    const off = openaiResponsesAdapter.parseRequest(
      { model: "gpt-x", input: "hi", reasoning: { effort: "none" } },
      ctx,
    );
    expect(off.thinking).toBeUndefined();
    const on = openaiResponsesAdapter.parseRequest(
      { model: "gpt-x", input: "hi", reasoning: { effort: "high" } },
      ctx,
    );
    expect(on.thinking).toEqual({ enabled: true, effort: "high" });
  });

  it("includes usage in streaming response.completed", () => {
    const c: any = { path: "/v1/responses", headers: {} };
    openaiResponsesAdapter.encodeStreamEvent({ type: "message_start", id: "r1", model: "gpt-x" }, c);
    openaiResponsesAdapter.encodeStreamEvent(
      {
        type: "message_delta",
        stopReason: "end_turn",
        usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 90 },
      },
      c,
    );
    const out = openaiResponsesAdapter.encodeStreamEvent({ type: "message_stop" }, c);
    expect(out).toContain('"input_tokens":100');
    expect(out).toContain('"cached_tokens":90');
  });
});
