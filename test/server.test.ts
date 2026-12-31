import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/server.ts";
import { Registry } from "../src/core/registry.ts";
import { registerBuiltinAdapters } from "../src/core/builtin.ts";
import { configureLogger, getDailyLogFile, resetLogger } from "../src/core/logger.ts";
import { ProviderError } from "../src/core/errors.ts";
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

function makeApp() {
  const registry = new Registry();
  registerBuiltinAdapters(registry, ["openai-chat", "openai-responses", "anthropic-messages"]);
  registry.registerProvider(echoProvider);
  return createApp(registry);
}

describe("server", () => {
  it("GET /health", async () => {
    const app = makeApp();
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.status).toBe("ok");
    expect(body.providers).toContain("echo");
  });

  it("GET /v1/models", async () => {
    const app = makeApp();
    const res = await app.request("/v1/models");
    const body: any = await res.json();
    expect(body.object).toBe("list");
    expect(body.data[0].id).toBe("echo/echo-1");
  });

  it("POST /v1/chat/completions", async () => {
    const app = makeApp();
    const res = await app.request("/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "echo/echo-1", messages: [{ role: "user", content: "hi" }] }),
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.choices[0].message.content).toBe("echo:hi");
  });

  it("POST /v1/messages", async () => {
    const app = makeApp();
    const res = await app.request("/v1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "echo-1", max_tokens: 10, messages: [{ role: "user", content: "hi" }] }),
    });
    const body: any = await res.json();
    expect(body.type).toBe("message");
    expect(body.content[0].text).toBe("echo:hi");
  });

  it("POST /v1/responses", async () => {
    const app = makeApp();
    const res = await app.request("/v1/responses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "echo-1", input: "hi" }),
    });
    const body: any = await res.json();
    expect(body.object).toBe("response");
    expect(body.output[0].content[0].text).toBe("echo:hi");
  });

  it("404 for unknown route", async () => {
    const app = makeApp();
    const res = await app.request("/v1/unknown", { method: "POST" });
    expect(res.status).toBe(404);
  });

  it("500 when no provider for model", async () => {
    const app = makeApp();
    const res = await app.request("/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "nope", messages: [{ role: "user", content: "hi" }] }),
    });
    expect(res.status).toBe(500);
  });

  it("writes full error dump when a request fails", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-server-err-"));
    try {
      configureLogger({ dir: tmp, fileEnabled: true, consoleEnabled: false, level: "error" });
      const app = makeApp();
      const res = await app.request("/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer secret" },
        body: JSON.stringify({ model: "nope", messages: [{ role: "user", content: "hi" }] }),
      });
      expect(res.status).toBe(500);
      const errorsDir = path.join(tmp, "errors");
      const files = fs.readdirSync(errorsDir);
      expect(files.length).toBe(1);
      const dump = JSON.parse(fs.readFileSync(path.join(errorsDir, files[0]), "utf8"));
      expect(dump.method).toBe("POST");
      expect(dump.path).toBe("/v1/chat/completions");
      expect(dump.model).toBe("nope");
      expect(dump.body.messages[0].content).toBe("hi");
      expect(dump.headers.authorization).toBe("[REDACTED]");
      expect(dump.error.message).toContain("No provider found");
    } finally {
      resetLogger();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("writes error dump when streaming provider emits error event", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-server-stream-err-"));
    try {
      configureLogger({ dir: tmp, fileEnabled: true, consoleEnabled: false, level: "error" });
      const registry = new Registry();
      registerBuiltinAdapters(registry, ["openai-chat"]);
      registry.registerProvider({
        id: "bad",
        async listModels() {
          return [];
        },
        async *chat(req: IRRequest): AsyncIterable<IREvent> {
          yield { type: "message_start", id: "e1", model: req.model };
          yield { type: "error", error: { type: "upstream_error", message: "boom" } };
        },
      });
      const app = createApp(registry);
      const res = await app.request("/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "bad/x", stream: true, messages: [{ role: "user", content: "hi" }] }),
      });
      expect(res.status).toBe(200);
      await res.text();
      const errorsDir = path.join(tmp, "errors");
      const files = fs.readdirSync(errorsDir);
      expect(files.length).toBe(1);
      const dump = JSON.parse(fs.readFileSync(path.join(errorsDir, files[0]), "utf8"));
      expect(dump.provider).toBe("bad");
      expect(dump.modelId).toBe("x");
      expect(dump.body.stream).toBe(true);
      expect(dump.error.message).toBe("boom");
    } finally {
      resetLogger();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("returns upstream 4xx status and error type", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-server-4xx-"));
    try {
      configureLogger({ dir: tmp, fileEnabled: true, consoleEnabled: false, level: "error" });
      const registry = new Registry();
      registerBuiltinAdapters(registry, ["openai-chat"]);
      registry.registerProvider({
        id: "limited",
        async listModels() {
          return [];
        },
        async *chat(): AsyncIterable<IREvent> {
          throw new ProviderError("srdcloud HTTP 424: exceeds the context window", { status: 424 });
        },
      });
      const app = createApp(registry);
      const res = await app.request("/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "limited/x", messages: [{ role: "user", content: "hi" }] }),
      });
      expect(res.status).toBe(424);
      const body: any = await res.json();
      expect(body.error.type).toBe("invalid_request_error");
      expect(body.error.message).toContain("exceeds the context window");

      const errorsDir = path.join(tmp, "errors");
      const files = fs.readdirSync(errorsDir);
      expect(files.length).toBe(1);
      const dump = JSON.parse(fs.readFileSync(path.join(errorsDir, files[0]), "utf8"));
      expect(dump.status).toBe(424);
    } finally {
      resetLogger();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("returns 502 for upstream network errors", async () => {
    const registry = new Registry();
    registerBuiltinAdapters(registry, ["openai-chat"]);
    registry.registerProvider({
      id: "net",
      async listModels() {
        return [];
      },
      async *chat(): AsyncIterable<IREvent> {
        throw new ProviderError("fetch failed", { status: 502 });
      },
    });
    const app = createApp(registry);
    const res = await app.request("/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "net/x", messages: [{ role: "user", content: "hi" }] }),
    });
    expect(res.status).toBe(502);
    const body: any = await res.json();
    expect(body.error.type).toBe("upstream_error");
  });

  it("does not write error dump when client aborts stream", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-server-abort-"));
    try {
      configureLogger({ dir: tmp, fileEnabled: true, consoleEnabled: false, level: "info" });
      const registry = new Registry();
      registerBuiltinAdapters(registry, ["openai-chat"]);
      registry.registerProvider({
        id: "abort",
        async listModels() {
          return [];
        },
        async *chat(req: IRRequest): AsyncIterable<IREvent> {
          yield { type: "message_start", id: "e1", model: req.model };
          throw new Error("Client connection prematurely closed.");
        },
      });
      const app = createApp(registry);
      const res = await app.request("/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "abort/x", stream: true, messages: [{ role: "user", content: "hi" }] }),
      });
      expect(res.status).toBe(200);
      await res.text();
      expect(fs.existsSync(path.join(tmp, "errors"))).toBe(false);
      const log = fs.readFileSync(getDailyLogFile(), "utf8");
      expect(log).toContain("Stream cancelled by client");
    } finally {
      resetLogger();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("stream error event uses invalid_request_error for upstream 4xx", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-server-stream-4xx-"));
    try {
      configureLogger({ dir: tmp, fileEnabled: true, consoleEnabled: false, level: "error" });
      const registry = new Registry();
      registerBuiltinAdapters(registry, ["openai-chat"]);
      registry.registerProvider({
        id: "limited",
        async listModels() {
          return [];
        },
        async *chat(): AsyncIterable<IREvent> {
          throw new ProviderError("context window exceeded", { status: 424 });
        },
      });
      const app = createApp(registry);
      const res = await app.request("/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "limited/x", stream: true, messages: [{ role: "user", content: "hi" }] }),
      });
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain('"type":"invalid_request_error"');
      const errorsDir = path.join(tmp, "errors");
      const files = fs.readdirSync(errorsDir);
      expect(files.length).toBe(1);
      const dump = JSON.parse(fs.readFileSync(path.join(errorsDir, files[0]), "utf8"));
      expect(dump.status).toBe(424);
    } finally {
      resetLogger();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("harness path prefix", () => {
  it("routes /{harness}/v1/... to the same adapters", async () => {
    const app = makeApp();
    const cases: Array<[string, string, unknown]> = [
      ["pi", "/v1/chat/completions", { model: "echo/echo-1", messages: [{ role: "user", content: "hi" }] }],
      ["dsh", "/v1/responses", { model: "echo-1", input: "hi" }],
      ["claude-code", "/v1/messages", { model: "echo-1", max_tokens: 10, messages: [{ role: "user", content: "hi" }] }],
    ];
    for (const [prefix, route, body] of cases) {
      const res = await app.request(`/${prefix}${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(200);
    }
  });

  it("serves /{harness}/v1/models", async () => {
    const app = makeApp();
    const res = await app.request("/pi/v1/models");
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.data[0].id).toBe("echo/echo-1");
  });

  it("rejects unknown harness prefix", async () => {
    const app = makeApp();
    const res = await app.request("/unknown/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "echo/echo-1", messages: [] }),
    });
    expect(res.status).toBe(404);
  });

  it("logs harness and records it in error dumps", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-server-harness-"));
    try {
      configureLogger({ dir: tmp, fileEnabled: true, consoleEnabled: false, level: "info" });
      const app = makeApp();
      const res = await app.request("/pi/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "nope", messages: [{ role: "user", content: "hi" }] }),
      });
      expect(res.status).toBe(500);
      const log = fs.readFileSync(getDailyLogFile(), "utf8");
      expect(log).toContain("POST /pi/v1/chat/completions harness=pi model=nope");
      const errorsDir = path.join(tmp, "errors");
      const files = fs.readdirSync(errorsDir);
      expect(files.length).toBe(1);
      const dump = JSON.parse(fs.readFileSync(path.join(errorsDir, files[0]), "utf8"));
      expect(dump.path).toBe("/pi/v1/chat/completions");
      expect(dump.harness).toBe("pi");
    } finally {
      resetLogger();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
