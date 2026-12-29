/**
 * 入站 adapter：OpenAI Responses
 *   POST /v1/responses
 */

import { parseThinkingEffort } from "../core/ir.ts";
import type { IREvent, IRMessage, IRRequest, IRResponse, IRTool, IRUsage } from "../core/ir.ts";
import type { AdapterContext, ProtocolAdapter } from "../core/registry.ts";

function parseContent(content: any): IRMessage["content"] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) return [];
  const blocks: IRMessage["content"] = [];
  for (const b of content) {
    if (!b || typeof b !== "object") continue;
    if (b.type === "input_text" || b.type === "output_text" || b.type === "text") {
      blocks.push({ type: "text", text: b.text ?? "" });
    } else if (b.type === "input_image" && b.image_url) {
      const url: string = b.image_url;
      const m = /^data:([^;]+);base64,(.*)$/.exec(url);
      if (m) blocks.push({ type: "image", source: { type: "base64", mediaType: m[1], data: m[2] } });
      else blocks.push({ type: "image", source: { type: "url", url } });
    }
  }
  return blocks;
}

function parseRequest(body: any): IRRequest {
  const messages: IRMessage[] = [];
  let system: string | undefined;

  if (typeof body.instructions === "string") system = body.instructions;

  const input = body.input;
  if (typeof input === "string") {
    messages.push({ role: "user", content: [{ type: "text", text: input }] });
  } else if (Array.isArray(input)) {
    for (const item of input) {
      if (!item || typeof item !== "object") continue;
      if (item.type === "message" || item.role) {
        const role = item.role === "assistant" ? "assistant" : item.role === "system" || item.role === "developer" ? "system" : "user";
        if (role === "system") {
          const text = typeof item.content === "string" ? item.content : (item.content ?? []).map((c: any) => c.text ?? "").join("");
          system = system ? `${system}\n${text}` : text;
        } else {
          messages.push({ role, content: parseContent(item.content) });
        }
      } else if (item.type === "function_call") {
        let inputObj: unknown = {};
        try {
          inputObj = item.arguments ? JSON.parse(item.arguments) : {};
        } catch {
          inputObj = {};
        }
        messages.push({
          role: "assistant",
          content: [{ type: "tool_use", id: item.call_id ?? item.id ?? "", name: item.name ?? "", input: inputObj }],
        });
      } else if (item.type === "function_call_output") {
        messages.push({
          role: "user",
          content: [
            {
              type: "tool_result",
              toolUseId: item.call_id ?? "",
              content: [{ type: "text", text: typeof item.output === "string" ? item.output : JSON.stringify(item.output ?? "") }],
            },
          ],
        });
      }
    }
  }

  const tools: IRTool[] | undefined = Array.isArray(body.tools)
    ? body.tools
        .filter((t: any) => t.type === "function")
        .map((t: any) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.parameters ?? { type: "object", properties: {} },
        }))
    : undefined;

  let toolChoice: IRRequest["toolChoice"];
  if (body.tool_choice === "auto" || body.tool_choice === "none" || body.tool_choice === "required") {
    toolChoice = body.tool_choice;
  } else if (body.tool_choice?.type === "function") {
    toolChoice = { type: "tool", name: body.tool_choice.name ?? "" };
  }

  return {
    irVersion: "1.0",
    model: body.model,
    system,
    messages,
    tools,
    toolChoice,
    maxTokens: body.max_output_tokens,
    temperature: body.temperature,
    topP: body.top_p,
    stream: Boolean(body.stream),
    thinking: parseThinkingEffort(body.reasoning?.effort),
  };
}

function mapStopReason(r: IRResponse["stopReason"]): string {
  switch (r) {
    case "end_turn":
      return "completed";
    case "max_tokens":
      return "incomplete";
    case "tool_use":
      return "completed";
    default:
      return "completed";
  }
}

function toResponsesUsage(usage: IRUsage) {
  const cacheRead = usage.cacheReadTokens ?? 0;
  const cacheWrite = usage.cacheWriteTokens ?? 0;
  const inputTokens = usage.inputTokens + cacheRead + cacheWrite;
  return {
    input_tokens: inputTokens,
    output_tokens: usage.outputTokens,
    total_tokens: inputTokens + usage.outputTokens,
    ...(cacheRead || cacheWrite
      ? {
          input_tokens_details: {
            cached_tokens: cacheRead,
            ...(cacheWrite ? { cache_write_tokens: cacheWrite } : {}),
          },
        }
      : {}),
  };
}

function encodeResponse(resp: IRResponse): unknown {
  const output: any[] = [];
  for (const b of resp.content) {
    if (b.type === "text") {
      output.push({
        type: "message",
        id: `msg_${Date.now()}`,
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text: b.text, annotations: [] }],
      });
    } else if (b.type === "tool_use") {
      output.push({
        type: "function_call",
        id: `fc_${b.id}`,
        call_id: b.id,
        name: b.name,
        arguments: JSON.stringify(b.input ?? {}),
        status: "completed",
      });
    }
  }
  return {
    id: resp.id,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    status: mapStopReason(resp.stopReason),
    model: resp.model,
    output,
    usage: toResponsesUsage(resp.usage),
  };
}

function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function encodeStreamEvent(ev: IREvent, ctx: AdapterContext): string | null {
  const state = ctx as any;
  switch (ev.type) {
    case "message_start":
      state.__id = ev.id;
      state.__model = ev.model;
      return sse("response.created", {
        type: "response.created",
        response: { id: ev.id, object: "response", status: "in_progress", model: ev.model, output: [] },
      });
    case "content_block_start":
      if (ev.block.type === "text") {
        state.__textIndex = ev.index;
        return sse("response.output_item.added", {
          type: "response.output_item.added",
          output_index: ev.index,
          item: { type: "message", id: `msg_${ev.index}`, status: "in_progress", role: "assistant", content: [] },
        });
      }
      if (ev.block.type === "tool_use") {
        return sse("response.output_item.added", {
          type: "response.output_item.added",
          output_index: ev.index,
          item: { type: "function_call", id: `fc_${ev.block.id}`, call_id: ev.block.id, name: ev.block.name, arguments: "", status: "in_progress" },
        });
      }
      return null;
    case "content_block_delta":
      if (ev.delta.type === "text_delta") {
        return sse("response.output_text.delta", {
          type: "response.output_text.delta",
          output_index: ev.index,
          content_index: 0,
          delta: ev.delta.text,
        });
      }
      if (ev.delta.type === "input_json_delta") {
        return sse("response.function_call_arguments.delta", {
          type: "response.function_call_arguments.delta",
          output_index: ev.index,
          delta: ev.delta.partialJson,
        });
      }
      return null;
    case "content_block_stop":
      return sse("response.output_item.done", {
        type: "response.output_item.done",
        output_index: ev.index,
      });
    case "message_delta":
      if (ev.usage) state.__usage = ev.usage;
      return null;
    case "message_stop":
      return sse("response.completed", {
        type: "response.completed",
        response: {
          id: state.__id ?? "",
          object: "response",
          status: "completed",
          model: state.__model ?? "",
          output: [],
          ...(state.__usage ? { usage: toResponsesUsage(state.__usage) } : {}),
        },
      });
    case "error":
      return sse("error", { type: "error", error: { type: ev.error.type, message: ev.error.message } });
    default:
      return null;
  }
}

export const openaiResponsesAdapter: ProtocolAdapter = {
  id: "openai-responses",
  match: (path, method) => method === "POST" && path === "/v1/responses",
  parseRequest: (body) => parseRequest(body),
  encodeResponse: (resp) => encodeResponse(resp),
  encodeStreamEvent: (ev, ctx) => encodeStreamEvent(ev, ctx),
  streamHeaders: () => ({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache" }),
};
