/**
 * 请求处理管线：客户端请求 → IR → Provider 事件流 → 客户端响应
 */

import type { IREvent, IRRequest, IRResponse, IRUsage } from "./ir.ts";
import type { AdapterContext, ProtocolAdapter, Provider, Registry } from "./registry.ts";

export interface PipelineResult {
  adapter: ProtocolAdapter;
  provider: Provider;
  modelId: string;
  request: IRRequest;
  events: AsyncIterable<IREvent>;
}

export async function runPipeline(
  registry: Registry,
  adapter: ProtocolAdapter,
  body: unknown,
  ctx: AdapterContext,
  signal?: AbortSignal,
): Promise<PipelineResult> {
  const request = adapter.parseRequest(body, ctx);
  const resolved = await registry.resolveProvider(request.model);
  if (!resolved) {
    throw new Error(`No provider found for model "${request.model}"`);
  }
  const { provider, modelId } = resolved;
  const events = provider.chat({ ...request, model: modelId }, { signal });
  return { adapter, provider, modelId, request, events };
}

/** 把事件流聚合成完整 IRResponse（非流式） */
export async function collectResponse(
  events: AsyncIterable<IREvent>,
  fallbackModel: string,
): Promise<IRResponse> {
  let id = "";
  let model = fallbackModel;
  const content: IRResponse["content"] = [];
  let stopReason: IRResponse["stopReason"] = "end_turn";
  let usage: IRUsage = { inputTokens: 0, outputTokens: 0 };
  const toolJson = new Map<number, string>();

  for await (const ev of events) {
    switch (ev.type) {
      case "message_start":
        id = ev.id;
        model = ev.model || model;
        if (ev.usage) usage = ev.usage;
        break;
      case "content_block_start":
        content[ev.index] = ev.block;
        if (ev.block.type === "tool_use") toolJson.set(ev.index, "");
        break;
      case "content_block_delta": {
        const block = content[ev.index];
        if (!block) break;
        if (ev.delta.type === "text_delta" && block.type === "text") {
          block.text += ev.delta.text;
        } else if (ev.delta.type === "thinking_delta" && block.type === "thinking") {
          block.thinking += ev.delta.thinking;
        } else if (ev.delta.type === "input_json_delta" && block.type === "tool_use") {
          toolJson.set(ev.index, (toolJson.get(ev.index) ?? "") + ev.delta.partialJson);
        }
        break;
      }
      case "content_block_stop": {
        const block = content[ev.index];
        if (block && block.type === "tool_use") {
          const raw = toolJson.get(ev.index) ?? "";
          try {
            block.input = raw ? JSON.parse(raw) : {};
          } catch {
            block.input = {};
          }
        }
        break;
      }
      case "message_delta":
        if (ev.stopReason) stopReason = ev.stopReason;
        if (ev.usage) usage = { ...usage, ...ev.usage };
        break;
      case "error":
        throw new Error(ev.error.message);
      default:
        break;
    }
  }

  return {
    id: id || `resp_${Date.now()}`,
    model,
    content: content.filter(Boolean),
    stopReason,
    usage,
  };
}
