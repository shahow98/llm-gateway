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

import { Hono, type Context } from "hono";
import { collectResponse, runPipeline } from "./core/pipeline.ts";
import { collectAllModels } from "./core/models.ts";
import { logger, writeErrorDump } from "./core/logger.ts";
import { errorStatus, errorType, isClientAbort } from "./core/errors.ts";
import { isSupportedHarness } from "./harnesses/index.ts";
import type { Registry } from "./core/registry.ts";
import type { ModelInfo } from "./core/ir.ts";

/**
 * 解析可选的 harness 路径前缀：
 *   /pi/v1/chat/completions → { harness: "pi", path: "/v1/chat/completions" }
 *   /v1/chat/completions    → { path: "/v1/chat/completions" }
 * 仅识别已支持的 harness id，避免误伤其他路由。
 */
function splitHarnessPath(pathname: string): { harness?: string; path: string } {
  const m = /^\/([^/]+)(\/v1(?:\/.*)?)$/.exec(pathname);
  if (m && isSupportedHarness(m[1])) return { harness: m[1], path: m[2] };
  return { path: pathname };
}

export function createApp(registry: Registry): Hono {
  const app = new Hono();

  app.get("/health", (c) =>
    c.json({
      status: "ok",
      adapters: registry.listAdapters().map((a) => a.id),
      providers: registry.listProviders().map((p) => p.id),
    }),
  );

  const listModels = async (c: Context) => {
    const all: ModelInfo[] = await collectAllModels(registry);
    const data = all.map((m) => ({
      id: m.id,
      object: "model",
      created: 0,
      owned_by: m.id.split("/")[0],
      display_name: m.displayName ?? m.id,
      context_window: m.contextWindow,
      max_tokens: m.maxTokens,
      capabilities: m.capabilities,
    }));
    return c.json({
      object: "list",
      data,
      // Anthropic list 格式字段（Claude Code 网关模型发现需要）
      first_id: data[0]?.id ?? null,
      last_id: data[data.length - 1]?.id ?? null,
      has_more: false,
    });
  };

  app.get("/v1/models", listModels);
  app.get("/:harness/v1/models", (c) => {
    if (!isSupportedHarness(c.req.param("harness"))) {
      const path = new URL(c.req.url).pathname;
      return c.json({ error: { message: `No adapter for GET ${path}`, type: "not_found" } }, 404);
    }
    return listModels(c);
  });

  // 通用协议入口：按 path + method 匹配 adapter
  app.all("*", async (c) => {
    const fullPath = new URL(c.req.url).pathname;
    const { harness, path: routePath } = splitHarnessPath(fullPath);
    const path = fullPath;
    const method = c.req.method;
    const adapter = registry.matchAdapter(routePath, method);
    if (!adapter) {
      return c.json({ error: { message: `No adapter for ${method} ${fullPath}`, type: "not_found" } }, 404);
    }
    // 日志里同时保留完整路径和 harness 标签，便于按 harness 过滤
    const pathTag = harness ? `${fullPath} harness=${harness}` : fullPath;

    const headers: Record<string, string> = {};
    c.req.raw.headers.forEach((v, k) => (headers[k] = v));

    let rawBody = "";
    try {
      rawBody = await c.req.text();
    } catch {
      rawBody = "";
    }
    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      const dump = writeErrorDump({
        method,
        path,
        harness,
        headers,
        body: rawBody,
        error: new Error("Invalid JSON body"),
        status: 400,
      });
      logger.warn(`Invalid JSON body: ${method} ${pathTag}${dump ? ` (dump: ${dump})` : ""}`);
      return c.json({ error: { message: "Invalid JSON body", type: "invalid_request_error" } }, 400);
    }

    // 请求日志（model 字段）
    const model = (body as any)?.model ?? "(unknown)";
    const thinking = (body as any)?.thinking;
    const thinkingTag = thinking ? ` thinking=${thinking.type}${thinking.budget_tokens ? `(${thinking.budget_tokens})` : ""}` : "";
    logger.info(`${method} ${pathTag} model=${model}${thinkingTag}`);
    const startedAt = Date.now();

    const ctx = { path: routePath, headers } as any;

    try {
      const result = await runPipeline(registry, adapter, body, ctx, c.req.raw.signal);

      if (!result.request.stream) {
        try {
          const resp = await collectResponse(result.events, result.modelId);
          logger.debug(`${method} ${pathTag} model=${model} completed in ${Date.now() - startedAt}ms`);
          return c.json(adapter.encodeResponse(resp, ctx));
        } catch (e) {
          if (isClientAbort(e, c.req.raw.signal)) {
            logger.info(
              `Request cancelled by client: ${method} ${pathTag} model=${model} after ${Date.now() - startedAt}ms`,
            );
            return c.json({ error: { message: "Client closed request", type: "client_closed" } }, 499 as any);
          }
          const msg = e instanceof Error ? e.message : String(e);
          const status = errorStatus(e);
          const type = errorType(e);
          const dump = writeErrorDump({
            method,
            path,
            harness,
            model,
            provider: result.provider.id,
            modelId: result.modelId,
            status,
            headers,
            body,
            error: e,
          });
          logger.error(
            `Request failed: ${method} ${pathTag} model=${model} provider=${result.provider.id}: ${msg}${dump ? ` (dump: ${dump})` : ""}`,
          );
          return c.json({ error: { message: msg, type } }, status as any);
        }
      }

      // 流式：把 IR 事件编码为客户端 SSE
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        async start(controller) {
          let partial = "";
          const appendPartial = (text: string) => {
            if (partial.length < 200_000) partial += text.slice(0, 200_000 - partial.length);
          };
          try {
            for await (const ev of result.events) {
              if (ev.type === "error") {
                const status = ev.error.type === "invalid_request_error" ? 400 : 500;
                const dump = writeErrorDump({
                  method,
                  path,
                  harness,
                  model,
                  provider: result.provider.id,
                  modelId: result.modelId,
                  status,
                  headers,
                  body,
                  error: new Error(ev.error.message),
                  partialResponse: partial || undefined,
                });
                logger.error(
                  `Stream error: ${method} ${pathTag} model=${model} provider=${result.provider.id}: ${ev.error.message}${dump ? ` (dump: ${dump})` : ""}`,
                );
              }
              const text = adapter.encodeStreamEvent(ev, ctx);
              if (text) {
                appendPartial(text);
                controller.enqueue(encoder.encode(text));
              }
            }
            logger.debug(`${method} ${pathTag} model=${model} stream completed in ${Date.now() - startedAt}ms`);
          } catch (e) {
            if (isClientAbort(e, c.req.raw.signal)) {
              logger.info(
                `Stream cancelled by client: ${method} ${pathTag} model=${model} after ${Date.now() - startedAt}ms`,
              );
              return;
            }
            const msg = e instanceof Error ? e.message : String(e);
            const status = errorStatus(e);
            const type = errorType(e);
            const dump = writeErrorDump({
              method,
              path,
              harness,
              model,
              provider: result.provider.id,
              modelId: result.modelId,
              status,
              headers,
              body,
              error: e,
              partialResponse: partial || undefined,
            });
            logger.error(
              `Stream failed: ${method} ${pathTag} model=${model} provider=${result.provider.id}: ${msg}${dump ? ` (dump: ${dump})` : ""}`,
            );
            const err = `event: error\ndata: ${JSON.stringify({
              type: "error",
              error: { type, message: msg },
            })}\n\n`;
            try {
              controller.enqueue(encoder.encode(err));
            } catch {
              /* 客户端已断开，忽略写入失败 */
            }
          } finally {
            try {
              controller.close();
            } catch {
              /* 客户端已断开，忽略关闭失败 */
            }
          }
        },
      });

      return new Response(stream, {
        headers: adapter.streamHeaders?.() ?? { "Content-Type": "text/event-stream" },
      });
    } catch (e) {
      if (isClientAbort(e, c.req.raw.signal)) {
        logger.info(
          `Request cancelled by client: ${method} ${pathTag} model=${model} after ${Date.now() - startedAt}ms`,
        );
        return c.json({ error: { message: "Client closed request", type: "client_closed" } }, 499 as any);
      }
      const msg = e instanceof Error ? e.message : String(e);
      const status = errorStatus(e);
      const type = errorType(e);
      const dump = writeErrorDump({
        method,
        path,
        harness,
        model,
        status,
        headers,
        body,
        error: e,
      });
      logger.error(
        `Request failed: ${method} ${pathTag} model=${model}: ${msg}${dump ? ` (dump: ${dump})` : ""}`,
      );
      return c.json({ error: { message: msg, type } }, status as any);
    }
  });

  return app;
}
