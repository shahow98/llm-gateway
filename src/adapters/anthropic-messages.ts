/**
 * 入站 adapter：Anthropic Messages
 *   POST /v1/messages
 */

import type { IREvent, IRMessage, IRRequest, IRResponse, IRTool } from "../core/ir.ts";
import type { AdapterContext, ProtocolAdapter } from "../core/registry.ts";

function parseContent(content: any): IRMessage["content"] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) return [];
  const blocks: IRMessage["content"] = [];
  for (const b of content) {
    if (!b || typeof b !== "object") continue;
    switch (b.type) {
      case "text":
        blocks.push({ type: "text", text: b.text ?? "" });
        break;
      case "image":
        if (b.source?.type === "base64") {
          blocks.push({
            type: "image",
            source: { type: "base64", mediaType: b.source.media_type, data: b.source.data },
          });
        } else if (b.source?.type === "url") {
          blocks.push({ type: "image", source: { type: "url", url: b.source.url } });
        }
        break;
      case "tool_use":
        blocks.push({ type: "tool_use", id: b.id ?? "", name: b.name ?? "", input: b.input ?? {} });
        break;
      case "tool_result":
        blocks.push({
          type: "tool_result",
          toolUseId: b.tool_use_id ?? "",
          content: parseContent(b.content),
          isError: Boolean(b.is_error),
        });
        break;
      case "thinking":
        blocks.push({ type: "thinking", thinking: b.thinking ?? "", signature: b.signature });
        break;
    }
  }
  return blocks;
}

function parseRequest(body: any): IRRequest {
  const messages: IRMessage[] = [];
  for (const m of body.messages ?? []) {
    messages.push({ role: m.role === "assistant" ? "assistant" : "user", content: parseContent(m.content) });
  }

  const system =
    typeof body.system === "string"
      ? body.system
      : Array.isArray(body.system)
        ? body.system.map((b: any) => b.text ?? "").join("\n")
        : undefined;

  const tools: IRTool[] | undefined = Array.isArray(body.tools)
    ? body.tools.map((t: any) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.input_schema ?? { type: "object", properties: {} },
      }))
    : undefined;

  let toolChoice: IRRequest["toolChoice"];
  if (body.tool_choice?.type === "auto") toolChoice = "auto";
  else if (body.tool_choice?.type === "any") toolChoice = "required";
  else if (body.tool_choice?.type === "none") toolChoice = "none";
  else if (body.tool_choice?.type === "tool") toolChoice = { type: "tool", name: body.tool_choice.name };

  // thinking：支持 enabled（固定 budget）与 adaptive（自适应，effort 在 output_config.effort）
  const thinkingType = body.thinking?.type;
  let thinking: IRRequest["thinking"];
  if (thinkingType === "enabled" || thinkingType === "adaptive") {
    // effort 优先取 output_config.effort（low/medium/high/max）；
    // budget_tokens 是 token 数，不是 effort 级别，不直接当 effort 传。
    const effort = body.output_config?.effort;
    thinking = { enabled: true, ...(effort ? { effort } : {}) };
  }

  return {
    irVersion: "1.0",
    model: body.model,
    system,
    messages,
    tools,
    toolChoice,
    maxTokens: body.max_tokens,
    temperature: body.temperature,
    topP: body.top_p,
    stop: body.stop_sequences,
    stream: Boolean(body.stream),
    thinking,
  };
}

function mapStopReason(r: IRResponse["stopReason"]): string {
  switch (r) {
    case "end_turn":
      return "end_turn";
    case "max_tokens":
      return "max_tokens";
    case "tool_use":
      return "tool_use";
    case "stop_sequence":
      return "stop_sequence";
    default:
      return "end_turn";
  }
}

function encodeResponse(resp: IRResponse): unknown {
  const content = resp.content.map((b) => {
    if (b.type === "text") return { type: "text", text: b.text };
    if (b.type === "thinking") return { type: "thinking", thinking: b.thinking };
    if (b.type === "tool_use") return { type: "tool_use", id: b.id, name: b.name, input: b.input };
    return null;
  }).filter(Boolean);

  return {
    id: resp.id,
    type: "message",
    role: "assistant",
    model: resp.model,
    content,
    stop_reason: mapStopReason(resp.stopReason),
    stop_sequence: null,
    usage: {
      input_tokens: resp.usage.inputTokens,
      output_tokens: resp.usage.outputTokens,
      ...(resp.usage.cacheReadTokens ? { cache_read_input_tokens: resp.usage.cacheReadTokens } : {}),
      ...(resp.usage.cacheWriteTokens ? { cache_creation_input_tokens: resp.usage.cacheWriteTokens } : {}),
    },
  };
}

function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function encodeStreamEvent(ev: IREvent): string | null {
  switch (ev.type) {
    case "message_start":
      return sse("message_start", {
        type: "message_start",
        message: {
          id: ev.id,
          type: "message",
          role: "assistant",
          model: ev.model,
          content: [],
          stop_reason: null,
          usage: { input_tokens: ev.usage?.inputTokens ?? 0, output_tokens: 0 },
        },
      });
    case "content_block_start":
      return sse("content_block_start", {
        type: "content_block_start",
        index: ev.index,
        content_block:
          ev.block.type === "tool_use"
            ? { type: "tool_use", id: ev.block.id, name: ev.block.name, input: {} }
            : ev.block.type === "thinking"
              ? { type: "thinking", thinking: "" }
              : { type: "text", text: "" },
      });
    case "content_block_delta":
      if (ev.delta.type === "text_delta") {
        return sse("content_block_delta", {
          type: "content_block_delta",
          index: ev.index,
          delta: { type: "text_delta", text: ev.delta.text },
        });
      }
      if (ev.delta.type === "thinking_delta") {
        return sse("content_block_delta", {
          type: "content_block_delta",
          index: ev.index,
          delta: { type: "thinking_delta", thinking: ev.delta.thinking },
        });
      }
      if (ev.delta.type === "input_json_delta") {
        return sse("content_block_delta", {
          type: "content_block_delta",
          index: ev.index,
          delta: { type: "input_json_delta", partial_json: ev.delta.partialJson },
        });
      }
      return null;
    case "content_block_stop":
      return sse("content_block_stop", { type: "content_block_stop", index: ev.index });
    case "message_delta":
      return sse("message_delta", {
        type: "message_delta",
        delta: { stop_reason: mapStopReason(ev.stopReason ?? "end_turn"), stop_sequence: null },
        usage: {
          output_tokens: ev.usage?.outputTokens ?? 0,
          ...(ev.usage ? { input_tokens: ev.usage.inputTokens } : {}),
          ...(ev.usage?.cacheReadTokens ? { cache_read_input_tokens: ev.usage.cacheReadTokens } : {}),
          ...(ev.usage?.cacheWriteTokens ? { cache_creation_input_tokens: ev.usage.cacheWriteTokens } : {}),
        },
      });
    case "message_stop":
      return sse("message_stop", { type: "message_stop" });
    case "error":
      return sse("error", { type: "error", error: { type: ev.error.type, message: ev.error.message } });
    default:
      return null;
  }
}

export const anthropicMessagesAdapter: ProtocolAdapter = {
  id: "anthropic-messages",
  match: (path, method) => method === "POST" && path === "/v1/messages",
  parseRequest: (body) => parseRequest(body),
  encodeResponse: (resp) => encodeResponse(resp),
  encodeStreamEvent: (ev) => encodeStreamEvent(ev),
  streamHeaders: () => ({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache" }),
};
