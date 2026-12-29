/**
 * 入站 adapter：OpenAI Chat Completions
 *   POST /v1/chat/completions
 */

import { parseThinkingEffort } from "../core/ir.ts";
import type { IREvent, IRMessage, IRRequest, IRResponse, IRTool, IRUsage } from "../core/ir.ts";
import type { AdapterContext, ProtocolAdapter } from "../core/registry.ts";

function parseContent(content: any): IRMessage["content"] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) return [];
  const blocks: IRMessage["content"] = [];
  for (const part of content) {
    if (part?.type === "text" && typeof part.text === "string") {
      blocks.push({ type: "text", text: part.text });
    } else if (part?.type === "image_url" && part.image_url?.url) {
      const url: string = part.image_url.url;
      const m = /^data:([^;]+);base64,(.*)$/.exec(url);
      if (m) {
        blocks.push({ type: "image", source: { type: "base64", mediaType: m[1], data: m[2] } });
      } else {
        blocks.push({ type: "image", source: { type: "url", url } });
      }
    }
  }
  return blocks;
}

function parseRequest(body: any): IRRequest {
  const messages: IRMessage[] = [];
  let system: string | undefined;

  for (const m of body.messages ?? []) {
    if (m.role === "system" || m.role === "developer") {
      const text = typeof m.content === "string" ? m.content : "";
      system = system ? `${system}\n${text}` : text;
      continue;
    }
    if (m.role === "user") {
      messages.push({ role: "user", content: parseContent(m.content) });
    } else if (m.role === "assistant") {
      const content: IRMessage["content"] = [];
      if (typeof m.content === "string" && m.content) {
        content.push({ type: "text", text: m.content });
      } else if (Array.isArray(m.content)) {
        content.push(...parseContent(m.content));
      }
      if (typeof m.reasoning_content === "string" && m.reasoning_content) {
        content.push({ type: "thinking", thinking: m.reasoning_content });
      }
      for (const tc of m.tool_calls ?? []) {
        let input: unknown = {};
        try {
          input = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch {
          input = {};
        }
        content.push({
          type: "tool_use",
          id: tc.id ?? "",
          name: tc.function?.name ?? "",
          input,
        });
      }
      messages.push({ role: "assistant", content });
    } else if (m.role === "tool") {
      messages.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            toolUseId: m.tool_call_id ?? "",
            content: [{ type: "text", text: typeof m.content === "string" ? m.content : "" }],
          },
        ],
      });
    }
  }

  const tools: IRTool[] | undefined = Array.isArray(body.tools)
    ? body.tools.map((t: any) => ({
        name: t.function?.name ?? t.name ?? "",
        description: t.function?.description ?? t.description,
        inputSchema: t.function?.parameters ?? t.parameters ?? { type: "object", properties: {} },
      }))
    : undefined;

  let toolChoice: IRRequest["toolChoice"];
  if (body.tool_choice === "auto" || body.tool_choice === "none" || body.tool_choice === "required") {
    toolChoice = body.tool_choice;
  } else if (body.tool_choice?.type === "function") {
    toolChoice = { type: "tool", name: body.tool_choice.function?.name ?? "" };
  }

  return {
    irVersion: "1.0",
    model: body.model,
    system,
    messages,
    tools,
    toolChoice,
    maxTokens: body.max_tokens ?? body.max_completion_tokens,
    temperature: body.temperature,
    topP: body.top_p,
    stop: typeof body.stop === "string" ? [body.stop] : body.stop,
    stream: Boolean(body.stream),
    thinking: parseThinkingEffort(body.reasoning_effort),
    responseFormat: body.response_format
      ? body.response_format.type === "json_object"
        ? { type: "json_object" }
        : body.response_format.type === "json_schema"
          ? {
              type: "json_schema",
              name: body.response_format.json_schema?.name,
              schema: body.response_format.json_schema?.schema,
              strict: body.response_format.json_schema?.strict,
            }
          : { type: "text" }
      : undefined,
  };
}

function mapStopReason(r: IRResponse["stopReason"]): string {
  switch (r) {
    case "end_turn":
      return "stop";
    case "max_tokens":
      return "length";
    case "tool_use":
      return "tool_calls";
    case "content_filter":
      return "content_filter";
    default:
      return "stop";
  }
}

function toOpenAIUsage(usage: IRUsage) {
  // OpenAI 的 prompt_tokens 包含缓存命中；IR 的 inputTokens 只放未缓存部分。
  const cacheRead = usage.cacheReadTokens ?? 0;
  const cacheWrite = usage.cacheWriteTokens ?? 0;
  const promptTokens = usage.inputTokens + cacheRead + cacheWrite;
  return {
    prompt_tokens: promptTokens,
    completion_tokens: usage.outputTokens,
    total_tokens: promptTokens + usage.outputTokens,
    ...(cacheRead || cacheWrite
      ? {
          prompt_tokens_details: {
            cached_tokens: cacheRead,
            ...(cacheWrite ? { cache_write_tokens: cacheWrite } : {}),
          },
        }
      : {}),
  };
}

function encodeResponse(resp: IRResponse): unknown {
  const text = resp.content
    .filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("");
  const reasoning = resp.content
    .filter((b): b is Extract<typeof b, { type: "thinking" }> => b.type === "thinking")
    .map((b) => b.thinking)
    .join("");
  const toolCalls = resp.content
    .filter((b): b is Extract<typeof b, { type: "tool_use" }> => b.type === "tool_use")
    .map((b, i) => ({
      id: b.id || `call_${i}`,
      type: "function",
      function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
    }));

  return {
    id: resp.id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: resp.model,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: text || null,
          ...(reasoning ? { reasoning_content: reasoning } : {}),
          ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: mapStopReason(resp.stopReason),
      },
    ],
    usage: toOpenAIUsage(resp.usage),
  };
}

function encodeStreamEvent(ev: IREvent, ctx: AdapterContext): string | null {
  const id = (ctx as any).__id ?? "chatcmpl";
  const model = (ctx as any).__model ?? "";
  const chunk = (delta: any, finish: string | null = null, usage?: IRUsage) =>
    `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(usage ? { usage: toOpenAIUsage(usage) } : {}),
    })}\n\n`;

  switch (ev.type) {
    case "message_start":
      (ctx as any).__id = ev.id;
      (ctx as any).__model = ev.model;
      return chunk({ role: "assistant" });
    case "content_block_start":
      if (ev.block.type === "tool_use") {
        return chunk({
          tool_calls: [
            {
              index: ev.index,
              id: ev.block.id,
              type: "function",
              function: { name: ev.block.name, arguments: "" },
            },
          ],
        });
      }
      return null;
    case "content_block_delta":
      if (ev.delta.type === "text_delta") return chunk({ content: ev.delta.text });
      if (ev.delta.type === "thinking_delta") return chunk({ reasoning_content: ev.delta.thinking });
      if (ev.delta.type === "input_json_delta") {
        return chunk({
          tool_calls: [{ index: ev.index, function: { arguments: ev.delta.partialJson } }],
        });
      }
      return null;
    case "message_delta":
      return chunk({}, mapStopReason(ev.stopReason ?? "end_turn"), ev.usage);
    case "message_stop":
      return "data: [DONE]\n\n";
    case "error":
      return `data: ${JSON.stringify({ error: { message: ev.error.message, type: ev.error.type } })}\n\n`;
    default:
      return null;
  }
}

export const openaiChatAdapter: ProtocolAdapter = {
  id: "openai-chat",
  match: (path, method) => method === "POST" && path === "/v1/chat/completions",
  parseRequest: (body) => parseRequest(body),
  encodeResponse: (resp) => encodeResponse(resp),
  encodeStreamEvent: (ev, ctx) => encodeStreamEvent(ev, ctx),
  streamHeaders: () => ({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache" }),
};
