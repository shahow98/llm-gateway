/**
 * HTTP 服务（Hono）
 *
 * 路由：
 *   POST /v1/chat/completions   → openai-chat adapter
 *   POST /v1/responses          → openai-responses adapter
 *   POST /v1/messages           → anthropic-messages adapter
 *   GET  /v1/models             → 聚合所有已启用 provider 的模型（OpenAI list 格式）
 *   GET  /health                → 健康检查
 */

import { Hono } from "hono";
import { collectResponse, runPipeline } from "./core/pipeline.ts";
import type { Registry } from "./core/registry.ts";
import type { ModelInfo } from "./core/ir.ts";

export function createApp(registry: Registry): Hono {
  const app = new Hono();

  app.get("/health", (c) =>
    c.json({
      status: "ok",
      adapters: registry.listAdapters().map((a) => a.id),
      providers: registry.listProviders().map((p) => p.id),
    }),
  );

  app.get("/v1/models", async (c) => {
    const all: ModelInfo[] = [];
    for (const p of registry.listProviders()) {
      try {
        const models = await p.listModels();
        for (const m of models) all.push({ ...m, id: `${p.id}/${m.id}` });
      } catch {
        /* 单个 provider 失败不影响整体 */
      }
    }
    return c.json({
      object: "list",
      data: all.map((m) => ({
        id: m.id,
        object: "model",
        created: 0,
        owned_by: m.id.split("/")[0],
        context_window: m.contextWindow,
        max_tokens: m.maxTokens,
        capabilities: m.capabilities,
      })),
    });
  });

  // 通用协议入口：按 path + method 匹配 adapter
  app.all("*", async (c) => {
    const path = new URL(c.req.url).pathname;
    const method = c.req.method;
    const adapter = registry.matchAdapter(path, method);
    if (!adapter) {
      return c.json({ error: { message: `No adapter for ${method} ${path}`, type: "not_found" } }, 404);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: { message: "Invalid JSON body", type: "invalid_request_error" } }, 400);
    }

    const headers: Record<string, string> = {};
    c.req.raw.headers.forEach((v, k) => (headers[k] = v));
    const ctx = { path, headers } as any;

    try {
      const result = await runPipeline(registry, adapter, body, ctx, c.req.raw.signal);

      if (!result.request.stream) {
        const resp = await collectResponse(result.events, result.modelId);
        return c.json(adapter.encodeResponse(resp, ctx));
      }

      // 流式：把 IR 事件编码为客户端 SSE
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        async start(controller) {
          try {
            for await (const ev of result.events) {
              const text = adapter.encodeStreamEvent(ev, ctx);
              if (text) controller.enqueue(encoder.encode(text));
            }
          } catch (e) {
            const err = `event: error\ndata: ${JSON.stringify({
              type: "error",
              error: { type: "upstream_error", message: e instanceof Error ? e.message : String(e) },
            })}\n\n`;
            controller.enqueue(encoder.encode(err));
          } finally {
            controller.close();
          }
        },
      });

      return new Response(stream, {
        headers: adapter.streamHeaders?.() ?? { "Content-Type": "text/event-stream" },
      });
    } catch (e) {
      return c.json(
        { error: { message: e instanceof Error ? e.message : String(e), type: "gateway_error" } },
        500,
      );
    }
  });

  return app;
}
